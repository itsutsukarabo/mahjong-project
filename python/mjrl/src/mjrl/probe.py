"""止める決まりの見張り：決まった仕事を短く回して、その秒を基準と比べる（オーナー 2026-12-24、フィーバーの② から。CURRICULUM_V2 §17.8.15）。

- 決まった仕事：牌山の種を固定した probe.tables 卓で probe.steps step の集め（推論 ＋ 卓を進める）と、その行での probe.train_minibatches 回の
  前向き・逆向き（重みは更新しない）。重みは「決まった重み」：その実験で最初に見張りを作った時の重みの写し（run/probe_weights.pt）。
  再開しても同じ重みを読む
- 学習の乱数・卓の番号・重み・最適化の状態には触らない（乱数は自分の torch.Generator だけ。テスト test_probe.py で、測る形と測らない形の
  学習の結果が 1 ビットも同じことを確かめる）
- 判定（ProbeJudge）：始めと再開の後、重ならない最初の base_n 回の合計の秒の中央値が基準。基準の slow 倍を超えた回が consecutive 回
  続いたら止める（STOP の書き出し "probe_stopwatch: "、stop_reason_of は stop_rule）。重なった回（評価の待ち行列・push の検査）は判定しない・数えない
- 記録：run/probe.jsonl に 1 回 1 行（env・推論・学びの秒、行の数、重なり、状態）。更新ごとの秒は今までどおり stats.jsonl に残る
"""

from __future__ import annotations

import copy
import json
import os
import statistics
import time
from pathlib import Path

import numpy as np
import torch

from .model import x_env_kw
from .rollout import forward, row_keys, to_device

_ROOT = Path(os.environ.get("MJ_SW_PUSH_ROOT") or Path.home())


def push_busy(root: Path | None = None) -> bool:
    """push.sh の鍵か検査の印があるか（見張り v5 と同じ見方）"""
    r = root or _ROOT
    lock, checks = r / ".mj-push-lock", r / ".mj-push-lock.checks"
    try:
        return lock.is_dir() or (checks.is_dir() and any(p.is_dir() for p in checks.iterdir()))
    except OSError:
        return True


def eval_busy(run: Path) -> bool:
    q = run / "eval_queue"
    return (q.exists() and any(q.glob("u*.pt"))) or (run / "fixed_eval.busy").exists()


def _sync(dev: torch.device) -> None:
    if dev.type == "cuda":
        torch.cuda.synchronize(dev)


class ProbeWork:
    """決まった仕事を回して秒を測る"""

    def __init__(self, cfg, run: Path, model, dev: torch.device):
        import mj_py

        self.mj_py = mj_py
        self.cfg = cfg
        self.dev = dev
        self.keys = row_keys(cfg)
        wf = run / "probe_weights.pt"
        if not wf.exists():
            tmp = wf.with_suffix(".pt.tmp")
            torch.save({k: v.detach().cpu() for k, v in model.state_dict().items()}, tmp)
            tmp.replace(wf)
        self.model = copy.deepcopy(model)
        self.model.load_state_dict(torch.load(wf, map_location=dev, weights_only=True))
        self.model.eval()
        for p in self.model.parameters():
            p.requires_grad_(True)

    def run(self) -> dict:
        c, p = self.cfg, self.cfg.probe
        e = c.env
        env = self.mj_py.VecEnv(rules=e.rules, num_tables=p.tables, seed=p.seed, threads=e.threads, reward=e.reward,
                                max_events=e.max_events, overrides=e.overrides(), **x_env_kw(c, self.model))
        g = torch.Generator(device=self.dev).manual_seed(p.seed)
        t_env = t_inf = 0.0
        rows = decisions = 0
        keep: list[dict] = []
        need = p.train_minibatches * p.minibatch
        _sync(self.dev)
        t0 = time.perf_counter()
        b = env.observe()
        t_env += time.perf_counter() - t0
        for _ in range(p.steps):
            n = len(b["decision_id"])
            t1 = time.perf_counter()
            if n:
                with torch.no_grad():
                    t = to_device(b, self.keys, self.dev)
                    out = forward(self.model, t, c.ppo.bf16, critic=True)
                    probs = torch.softmax(out.logits.float(), -1)
                    a = torch.multinomial(probs, 1, generator=g).squeeze(1)
                    if sum(len(x["events_len"]) for x in keep) < need:
                        t["action"] = a
                        keep.append(t)
                    acts = a.cpu().numpy()
            else:
                acts = np.zeros(0, np.int64)
            _sync(self.dev)
            t2 = time.perf_counter()
            t_inf += t2 - t1
            rows += n
            decisions += int(np.count_nonzero(b["mask"].sum(1) >= 2)) if n else 0
            b = env.step(b["decision_id"], acts)
            t_env += time.perf_counter() - t2
        # 学び：前向き・逆向き（重みは更新しない、勾配は毎回捨てる）
        t3 = time.perf_counter()
        train_rows = 0
        if keep:
            allk = {k: torch.cat([x[k] for x in keep]) for k in keep[0]}
            total = len(allk["events_len"])
            for i in range(p.train_minibatches):
                s0 = (i * p.minibatch) % max(total, 1)
                part = {k: v[s0:s0 + p.minibatch] for k, v in allk.items()}
                out = forward(self.model, part, c.ppo.bf16, critic=True)
                lp = torch.log_softmax(out.logits.float(), -1).gather(1, part["action"][:, None]).squeeze(1)
                loss = -lp.mean() + out.value.float().pow(2).mean()
                loss.backward()
                self.model.zero_grad(set_to_none=True)
                train_rows += len(part["events_len"])
            del allk
        _sync(self.dev)
        t_train = time.perf_counter() - t3
        del keep
        return {"env_s": t_env, "infer_s": t_inf, "train_s": t_train, "total_s": t_env + t_inf + t_train,
                "rows": rows, "decisions": decisions, "train_rows": train_rows}


class ProbeJudge:
    """基準・遅い・止める の判定（数は cfg.probe。始めと再開の後に作り直す＝基準を取り直す）"""

    def __init__(self, pc):
        self.pc = pc
        self.base_vals: list[float] = []
        self.base: float | None = None
        self.streak = 0

    def judge(self, total_s: float, overlap: bool) -> dict:
        pc = self.pc
        if overlap:
            return {"state": "overlap", "base_s": self.base, "ratio": None, "streak": self.streak, "stop": False}
        if self.base is None:
            self.base_vals.append(total_s)
            if len(self.base_vals) == pc.base_n:
                self.base = statistics.median(self.base_vals)
            return {"state": "base", "base_s": self.base, "ratio": None, "streak": 0, "stop": False}
        ratio = total_s / self.base
        if ratio > pc.slow:
            self.streak += 1
        else:
            self.streak = 0
        return {"state": "slow" if ratio > pc.slow else "ok", "base_s": self.base, "ratio": ratio, "streak": self.streak,
                "stop": self.streak >= pc.consecutive}


class Probe:
    """学習のプロセスの中で、probe.every 更新ごとに決まった仕事を回し、判定して run/probe.jsonl に書く。止める時は STOP を書く"""

    def __init__(self, cfg, run: Path, model, dev: torch.device):
        self.cfg = cfg
        self.run = run
        self.work = ProbeWork(cfg, run, model, dev)
        self.judge = ProbeJudge(cfg.probe)
        self.log = run / "probe.jsonl"
        self._note({"event": "start", "time": time.time(), "probe": dict(vars(cfg.probe))})

    def _note(self, d: dict) -> None:
        with open(self.log, "a", encoding="utf-8") as f:
            f.write(json.dumps(d, ensure_ascii=False) + "\n")

    def maybe(self, update: int) -> dict | None:
        if not self.cfg.probe.every or update % self.cfg.probe.every:
            return None
        before = eval_busy(self.run) or push_busy()
        r = self.work.run()
        overlap = before or eval_busy(self.run) or push_busy()
        j = self.judge.judge(r["total_s"], overlap)
        row = {"event": "probe", "update": update, "time": time.time(), **{k: (round(v, 4) if isinstance(v, float) else v) for k, v in r.items()},
               "overlap": overlap, **{k: (round(v, 4) if isinstance(v, float) else v) for k, v in j.items()}}
        self._note(row)
        if j["stop"] and not (self.run / "STOP").exists():
            hit = {"rule": "probe_slow", "update": update, "total_s": round(r["total_s"], 3), "base_s": round(j["base_s"], 3),
                   "ratio": round(j["ratio"], 4), "streak": j["streak"]}
            (self.run / "STOP").write_text("probe_stopwatch: " + json.dumps([hit], ensure_ascii=False) + "\n", encoding="utf-8")
        return row
