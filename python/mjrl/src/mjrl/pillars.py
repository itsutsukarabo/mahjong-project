"""評価の新しい形（柱 1〜3。CURRICULUM_V2 §17.8、オーナー 2026-12-21）。`eval.scheme = "pillars"` のとき、門（gate）の代わりに Evaluator が使う。

- 柱 1（採用）：`p1_every` 更新ごとに、最新（候補）・前に採用したモデル・相手 X の 3 人を同じ卓に、6 通りの席の並びで、最大確率で打たせる。
  牌山は毎回新しい組（`eval_seed(p1_seed + 更新, w)`）。相手 X は牌山ごとに、過去の版（`p1_versions_every` 更新ごとの snap、更新が候補より前）から
  一様に選ぶ（種 `p1_seed + 更新` で決め、記録に残す）。差（最新 − 前の採用、reward_1b）の 95% 区間の上端が 0 より下の時だけ「有意に弱い」で採用しない。
  それ以外は採用（`pillars/adopted.pt`・`best.pt`・`best.json` を置き換える）
- 柱 3（後戻り）：柱 1 で `p3_after` 回続けて有意に弱いと出たら、最後に採用した更新の完全なチェックポイント（`ckpt_eval/`。重み・Adam・EMA）を
  `ROLLBACK`（JSON）に書く。学習のプロセスが次の更新の前に読み、重み・Adam・EMA だけを戻して続ける（更新の番号・乱数・プール・記録は続きのまま）
- 柱 2（伸びと忘れの見張り、止め時）：`p2_every` 更新ごとに、決まった相手（`p2_opponents`、名前=モデルのファイル）と RuleBot に、1 対 1、6 通りの席、
  最大確率で、毎回同じ牌山の組（`eval_seed(p2_seed, w)`）で打たせる。過去の自分の相手（RuleBot 以外）の平均の線の、直近 `p2_points` 点の傾き
  （`p2_span` 更新あたり）の 95% 区間（牌山を選び直すブートストラップ。同じ牌山の組なので相手どうし・評価どうしの相関も入る）の上端が `p2_eps` より
  下になったら STOP を置く。柱 2 は採用には使わない
- 後戻りを決めた評価より後で、学習が戻す前に書いた候補（捨てた流れ）は評価せず、`pillars/skipped.jsonl` に残す（続けて弱いの数に入れない）
記録：`pillar1.jsonl`・`pillar2.jsonl`（1 行 1 評価）、`pillars/state.json`（今の採用・続けて弱いの回数）、`pillars/p1_u*.npz`・`pillars/p2_u*.npz`（牌山ごとの値）
"""

from __future__ import annotations

import itertools
import json
import math
import shutil
import time
from pathlib import Path

import mj_py
import numpy as np
import torch

from . import cpu_threads
from .evaluate import eval_seed, load_model
from .model import x_env_kw
from .rollout import TENSOR_KEYS, forward, take, to_device

PERMS3 = list(itertools.permutations(range(3)))  # 席 s には打ち手 PERMS3[i][s]（0 最新・1 前の採用・2 相手 X）
ARR_H2H = [(True, True, False), (True, False, True), (False, True, True), (True, False, False), (False, True, False), (False, False, True)]


def r1b(v: float) -> float:
    """局の収支の log 圧縮（評価の reward_1b と同じ）"""
    return math.copysign(math.log1p(abs(v) / 10000.0), v)


def metric_name(cfg) -> str:
    """柱の物差し：①② は局の収支の log 圧縮（reward_1b）、③ 以降は本物の最終 pt（評価の reward と同じ rewards_normalized）、
    フィーバーの② は学習の報酬と同じ レーキの後の点の差 ÷ score_scale（fever_score、CURRICULUM_V2 §17.7）"""
    if cfg.reward.stage == "f2":
        return "fever_score"
    return "reward_1b" if cfg.reward.stage == "1b" else "reward"


def seat_value(cfg, f: dict, s: int) -> float:
    if cfg.reward.stage == "f2":
        return float(f["stats"]["score_delta"][s]) / cfg.reward.score_scale
    if cfg.reward.stage == "1b":
        return r1b(f["stats"]["score_delta"][s])
    return float(f["rewards_normalized"][s])


def start_indices(n_bag: int, base: int, walls: int) -> np.ndarray:
    """牌山ごとの始まりの状態の番号（牌山の種の名前空間から。同じ base なら同じ組）"""
    return np.random.default_rng([base, 0x57A7]).integers(0, n_bag, size=walls)


def _env(cfg, sched, models, starts=None):
    e = cfg.env
    kw = {"starts": starts} if starts is not None else {}
    return mj_py.VecEnv(rules=e.rules, num_tables=cfg.eval.tables, seed=cfg.eval.seed, threads=e.threads or cpu_threads.env_threads(), reward=e.reward,
                        max_events=e.max_events, overrides=e.overrides(), schedule=sched, **kw, **x_env_kw(cfg, *models))


def _greedy(m, t, idx, cfg, dev) -> np.ndarray:
    o = forward(m, take(t, torch.from_numpy(idx).to(dev)), cfg.ppo.bf16, critic=False)
    return o.logits.float().argmax(-1).cpu().numpy()


def play_three(cfg, latest, adopted, xs: dict[int, torch.nn.Module], xw: np.ndarray, base: int, dev, starts: list | None = None) -> np.ndarray:
    """柱 1：牌山ごとの 3 人（最新・前の採用・相手 X）の物差し（metric_name）の平均（6 通りの席の並び）。形 (牌山, 3)。
    starts は牌山ごとの始まりの状態（None なら東 1 局から）"""
    walls = len(xw)
    # 相手 X の版の順に並べて打つ（同時に打つ卓の X がそろい、1 手あたりの推論の回数が減る。対局の ID は牌山の番号のまま）
    order = sorted(range(walls), key=lambda w: (int(xw[w]), w))
    sched = [(w * 6 + pi, eval_seed(base, w), [False] * 3) for w in order for pi in range(6)]
    env = _env(cfg, sched, [latest], None if starts is None else [starts[g // 6] for g, _, _ in sched])
    P = np.array(PERMS3)
    fins: list[dict] = []
    b = env.observe()
    fins += b["finished"]
    while not env.is_done:
        gid = b["game_id"]
        who = P[gid % 6, b["seat"].astype(np.int64)]
        wall = gid // 6
        actions = np.zeros(len(gid), np.int64)
        t = to_device(b, TENSOR_KEYS, dev)
        groups = [(np.nonzero(who == 0)[0], latest), (np.nonzero(who == 1)[0], adopted)]
        is_x = who == 2
        for v in np.unique(xw[wall[is_x]]):
            groups.append((np.nonzero(is_x & (xw[wall] == v))[0], xs[int(v)]))
        with torch.no_grad():
            for idx, m in groups:
                if len(idx):
                    actions[idx] = _greedy(m, t, idx, cfg, dev)
        b = env.step(b["decision_id"], actions)
        fins += b["finished"]
    by = {f["game_id"]: f for f in fins}
    assert len(by) == len(sched), (len(by), len(sched))
    r = np.zeros((walls, 3))
    for w in range(walls):
        for pi, p in enumerate(PERMS3):
            f = by[w * 6 + pi]
            assert f["game_id"] == w * 6 + pi
            for s in range(3):
                r[w, p[s]] += seat_value(cfg, f, s) / 6
    return r


def play_h2h(cfg, cand, opp, base: int, walls: int, dev, starts: list | None = None) -> tuple[np.ndarray, np.ndarray]:
    """柱 2：1 対 1（opp が None なら RuleBot）、6 通りの席、最大確率。牌山ごとの (候補の席の平均, 相手の席の平均)"""
    sched = [(w * 6 + ai, eval_seed(base, w), [(not x) and opp is None for x in pat]) for w in range(walls) for ai, pat in enumerate(ARR_H2H)]
    env = _env(cfg, sched, [cand] + ([opp] if opp is not None else []), None if starts is None else [starts[g // 6] for g, _, _ in sched])
    A = np.array(ARR_H2H)
    fins: list[dict] = []
    b = env.observe()
    fins += b["finished"]
    while not env.is_done:
        gid = b["game_id"]
        is_a = A[gid % 6, b["seat"].astype(np.int64)]
        actions = np.zeros(len(gid), np.int64)
        t = to_device(b, TENSOR_KEYS, dev)
        with torch.no_grad():
            for idx, m in ((np.nonzero(is_a)[0], cand), (np.nonzero(~is_a)[0], opp)):
                if len(idx):
                    assert m is not None, "RuleBot seats are played in Rust"
                    actions[idx] = _greedy(m, t, idx, cfg, dev)
        b = env.step(b["decision_id"], actions)
        fins += b["finished"]
    by = {f["game_id"]: f for f in fins}
    assert len(by) == len(sched), (len(by), len(sched))
    a_w, b_w = np.zeros(walls), np.zeros(walls)
    for w in range(walls):
        pa, pb = [], []
        for ai, pat in enumerate(ARR_H2H):
            f = by[w * 6 + ai]
            for s in range(3):
                (pa if pat[s] else pb).append(seat_value(cfg, f, s))
        a_w[w], b_w[w] = np.mean(pa), np.mean(pb)
    return a_w, b_w


def ci95(d: np.ndarray) -> tuple[float, float, float, float]:
    """平均・95% 区間（正規近似）・牌山 1 つあたりの sd"""
    m, sd = float(d.mean()), float(d.std(ddof=1))
    h = 1.96 * sd / math.sqrt(len(d))
    return m, m - h, m + h, sd


def slope_boot(ups: list[int], lines: np.ndarray, span: int, boot: int, seed: int) -> dict:
    """直近の点の傾き（span 更新あたり）と、牌山を選び直すブートストラップの 95% 区間。lines は形 (点, 牌山)（同じ牌山の組の値）"""
    x = np.asarray(ups, float)
    xc = x - x.mean()
    sxx = float((xc**2).sum())
    per_wall = (xc[:, None] * (lines - lines.mean(0))).sum(0) / sxx * span  # 牌山ごとの傾き
    m = float(per_wall.mean())
    rng = np.random.default_rng(seed)
    n = per_wall.size
    bs = np.array([per_wall[rng.integers(0, n, n)].mean() for _ in range(boot)])
    return {"points": [int(u) for u in ups], "slope": m, "ci95": [float(np.quantile(bs, 0.025)), float(np.quantile(bs, 0.975))],
            "ci95_normal": [m - 1.96 * float(per_wall.std(ddof=1)) / math.sqrt(n), m + 1.96 * float(per_wall.std(ddof=1)) / math.sqrt(n)]}


class Pillars:
    def __init__(self, ev) -> None:
        self.ev = ev
        self.run: Path = ev.run
        self.cfg = ev.cfg
        self.dir = self.run / "pillars"
        self.dir.mkdir(exist_ok=True)
        self.state_path = self.dir / "state.json"
        self.p1_log = self.run / "pillar1.jsonl"
        self.p2_log = self.run / "pillar2.jsonl"
        self._x: dict[int, torch.nn.Module] = {}
        # 柱の対局の始まりの状態の袋（新③）。なければ東 1 局から
        self.bag: list[dict] | None = None
        bag_path = self.cfg.eval.start_bag or self.cfg.env.start_bag
        if bag_path:
            from .start_bag import as_env_bag, load

            self.bag_head, rows = load(bag_path)
            self.bag = as_env_bag(rows)
        self.extra = [s.split("=", 1) for s in self.cfg.eval.p1_x_extra]
        self._p2: dict[str, torch.nn.Module] = {}
        if not self.state_path.exists():
            e = self.cfg.eval
            ck = self.run / "ckpt_eval" / f"u{e.p1_start_update:07d}.pt"
            # 新しい段（p1_start_update 0）で p1_start_ckpt が空なら、学習が始めに書いた ckpt_eval/u0000000.pt を使う
            if not e.p1_start or not (e.p1_start_ckpt or (e.p1_start_update == 0 and ck.exists())):
                raise ValueError("eval.scheme = 'pillars' needs eval.p1_start (model file) and eval.p1_start_ckpt (full checkpoint) for the first adopted model")
            ck.parent.mkdir(exist_ok=True)
            if not ck.exists():
                shutil.copyfile(e.p1_start_ckpt, ck)
            shutil.copyfile(e.p1_start, self.dir / "adopted.pt")
            self._save_state({"adopted": {"name": f"u{e.p1_start_update:07d}", "update": e.p1_start_update, "ckpt": str(ck)}, "weak_streak": 0})

    # ---- 状態
    def state(self) -> dict:
        return json.loads(self.state_path.read_text(encoding="utf-8"))

    def _save_state(self, s: dict) -> None:
        tmp = self.state_path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(s, ensure_ascii=False), encoding="utf-8")
        tmp.replace(self.state_path)

    @staticmethod
    def _append(path: Path, row: dict) -> None:
        with open(path, "a", encoding="utf-8", newline="\n") as f:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")

    def _done(self, path: Path, upd: int) -> bool:
        if not path.exists():
            return False
        return any(json.loads(x)["update"] == upd for x in path.read_text(encoding="utf-8").splitlines() if x.strip())

    def x_versions(self, upd: int) -> list[int]:
        """相手 X の候補：snap（models/snap_u*.pt）のうち、p1_versions_every の倍数で、更新が候補より前。
        その数が p1_x_extra_until 個になるまでは、p1_x_extra のモデルも入れる（番号 -1, -2, …）"""
        out = []
        for p in sorted((self.run / "models").glob("snap_u*.pt")):
            v = int(p.stem[6:])
            if v < upd and v % self.cfg.eval.p1_versions_every == 0:
                out.append(v)
        if len(out) < self.cfg.eval.p1_x_extra_until:
            out = [-(i + 1) for i in range(len(self.extra))] + out
        return out

    def _xmodel(self, v: int):
        if v not in self._x:
            path = Path(self.extra[-v - 1][1]) if v < 0 else self.run / "models" / f"snap_u{v:07d}.pt"
            self._x[v] = load_model(path, self.ev.dev)
        return self._x[v]

    def starts(self, base: int, walls: int) -> tuple[list | None, np.ndarray | None]:
        if self.bag is None:
            return None, None
        idx = start_indices(len(self.bag), base, walls)
        return [self.bag[int(i)] for i in idx], idx

    # ---- 柱 1・柱 3
    def pillar1(self, cand_model, cand_path: Path, upd: int) -> dict:
        e = self.cfg.eval
        t0 = time.time()
        st = self.state()
        ad = st["adopted"]
        adopted = load_model(self.dir / "adopted.pt", self.ev.dev)
        vers = self.x_versions(upd)
        if not vers:
            raise ValueError(f"pillar 1 at u{upd}: no past snapshot for the opponent X")
        base = e.p1_seed + upd
        rng = np.random.default_rng(base)
        xw = rng.choice(np.array(vers), size=e.p1_walls)
        xs = {int(v): self._xmodel(int(v)) for v in np.unique(xw)}
        if self.ev.dev.type == "cuda":
            torch.cuda.reset_peak_memory_stats(self.ev.dev)
        st_w, st_i = self.starts(base, e.p1_walls)
        r = play_three(self.cfg, cand_model, adopted, xs, xw, base, self.ev.dev, starts=st_w)
        np.savez(self.dir / f"p1_u{upd:07d}.npz", r=r, xw=xw, **({"start_idx": st_i} if st_i is not None else {}))
        m, lo, hi, sd = ci95(r[:, 0] - r[:, 1])
        weaker = hi < 0
        adopt = not weaker
        streak = 0 if adopt else int(st["weak_streak"]) + 1
        rollback = None
        name = f"u{upd:07d}"
        ck_new = self.run / "ckpt_eval" / f"{name}.pt"
        if adopt:
            shutil.copyfile(cand_path, self.dir / "adopted.pt")
            shutil.copyfile(cand_path, self.run / "best.pt")
            (self.run / "best.json").write_text(json.dumps({"name": name, "update": upd}), encoding="utf-8")
            old = Path(ad["ckpt"])
            if not ck_new.exists():
                raise FileNotFoundError(f"pillar 1: the full checkpoint {ck_new} of the adopted model is missing (the trainer writes it at eval.p1_every)")
            st["adopted"] = {"name": name, "update": upd, "ckpt": str(ck_new)}
            if old.exists() and old != ck_new and old.parent == ck_new.parent:
                old.unlink()  # 前に採用したモデルの完全なチェックポイント（もう戻らない）
        else:
            ck_new.unlink(missing_ok=True)  # 採用しなかった候補の完全なチェックポイント
            if streak >= e.p3_after:
                rollback = {"to_update": ad["update"], "ckpt": ad["ckpt"], "at_eval": upd, "time": time.time()}
                (self.run / "ROLLBACK").write_text(json.dumps(rollback), encoding="utf-8")
                streak = 0
        st["weak_streak"] = streak
        self._save_state(st)
        cnt = {int(v): int((xw == v).sum()) for v in np.unique(xw)}
        row = {
            "update": upd, "candidate": name, "adopted_before": ad["name"], "time": time.time(), "seconds": round(time.time() - t0, 1),
            "walls": int(e.p1_walls), "wall_base": int(base), "mode": "greedy", "metric": metric_name(self.cfg),
            "diff": m, "ci95": [lo, hi], "sd_per_wall": sd, "weaker": bool(weaker), "adopted": bool(adopt), "weak_streak": streak,
            "p3_after": int(e.p3_after),  # オーナー 2026-12-23：何回続けて弱いと後戻りするか（配信が読む）
            "rollback": rollback, "means": {"latest": float(r[:, 0].mean()), "adopted": float(r[:, 1].mean()), "x": float(r[:, 2].mean())},
            "x_versions": vers, "x_counts": cnt,
            **({"x_extra": {str(-(i + 1)): n for i, (n, _) in enumerate(self.extra)}} if any(v < 0 for v in vers) else {}),
            **({"start_bag": self.cfg.eval.start_bag or self.cfg.env.start_bag} if self.bag is not None else {}),
            **({"peak_gpu_mb": round(torch.cuda.max_memory_allocated(self.ev.dev) / 2**20)} if self.ev.dev.type == "cuda" else {}),
            **({"stage_name": self.cfg.reward.stage_name} if self.cfg.reward.stage_name else {}),
            **({"watch": w} if (w := self.watch(upd)) else {}),
        }
        self._append(self.p1_log, row)
        return row

    def watch(self, upd: int) -> dict:
        """CURRICULUM_V2 §17.8.7 の 3（オーナー 2026-12-22）：評価ごとに並べて残す見張り（判定には使わない）。stats.jsonl の update ≤ upd の行から、
        価値の頭の説明できた分散（その更新と直近 25 更新の平均）と、着順の予測の最後の学び直しの当たり・Brier（今の持ち点の順位で決めるだけのものと並べて）"""
        path = self.run / "stats.jsonl"
        if not path.exists():
            return {}
        rows = []
        for line in path.read_text(encoding="utf-8").splitlines():
            try:
                r = json.loads(line)
            except json.JSONDecodeError:
                continue
            if r.get("update", 0) <= upd:
                rows.append(r)
        if not rows:
            return {}
        out: dict = {"stats_update": rows[-1]["update"]}
        ev = [r["train"]["explained_variance"] for r in rows[-25:] if "explained_variance" in r.get("train", {})]
        if ev:
            out["explained_variance"] = rows[-1].get("train", {}).get("explained_variance")
            out["explained_variance_mean25"] = float(np.mean(ev))
        lr = rows[-1].get("stage3", {}).get("last_retrain") or {}
        if lr:
            out["rank_predictor"] = {k: lr[k] for k in ("update", "version", "val_accuracy", "rule_accuracy", "val_brier", "rule_brier") if k in lr}
        return out

    # ---- 柱 2
    def _p2model(self, name: str, path: str):
        if name not in self._p2:
            self._p2[name] = load_model(Path(path), self.ev.dev)
        return self._p2[name]

    def opponents2(self) -> list[tuple[str, str | None]]:
        out: list[tuple[str, str | None]] = []
        for s in self.cfg.eval.p2_opponents:
            n, p = s.split("=", 1)
            out.append((n, p))
        if self.cfg.eval.p2_rulebot:
            out.append(("rulebot", None))
        return out

    def pillar2(self, cand_model, upd: int) -> dict:
        e = self.cfg.eval
        t0 = time.time()
        res: dict = {}
        arrs: dict[str, np.ndarray] = {}
        st_w, st_i = self.starts(e.p2_seed, e.p2_walls)
        if st_i is not None:
            arrs["start_idx"] = st_i
        for n, p in self.opponents2():
            opp = None if p is None else self._p2model(n, p)
            a, b = play_h2h(self.cfg, cand_model, opp, e.p2_seed, e.p2_walls, self.ev.dev, starts=st_w)
            arrs[f"{n}_a"], arrs[f"{n}_b"] = a, b
            m, lo, hi, sd = ci95(a - b)
            res[n] = {"diff": m, "ci95": [lo, hi], "sd_per_wall": sd, "a": float(a.mean()), "b": float(b.mean())}
        np.savez(self.dir / f"p2_u{upd:07d}.npz", **arrs)
        selfs = [n for n, p in self.opponents2() if p is not None]
        avg = np.mean([arrs[f"{n}_a"] - arrs[f"{n}_b"] for n in selfs], axis=0)
        m, lo, hi, sd = ci95(avg)
        row: dict = {"update": upd, "time": time.time(), "walls": int(e.p2_walls), "wall_base": int(e.p2_seed), "mode": "greedy",
                     "metric": metric_name(self.cfg), "opponents": res, "self_avg": {"opponents": selfs, "diff": m, "ci95": [lo, hi], "sd_per_wall": sd},
                     **({"start_bag": self.cfg.eval.start_bag or self.cfg.env.start_bag} if self.bag is not None else {})}
        # 直近 p2_points 点の傾き（今の点を含む。前の点は記録の牌山ごとの値から）
        ups = [int(r["update"]) for r in self._rows(self.p2_log)] + [upd]
        ups = sorted(set(ups))[-e.p2_points:]
        if len(ups) >= e.p2_points:
            lines = []
            for u in ups:
                z = np.load(self.dir / f"p2_u{u:07d}.npz") if u != upd else arrs
                lines.append(np.mean([z[f"{n}_a"] - z[f"{n}_b"] for n in selfs], axis=0))
            sl = slope_boot(ups, np.array(lines), e.p2_span, e.p2_boot, e.p2_seed + upd)
            sl["eps"] = e.p2_eps
            # オーナー 2026-12-23：傾きの単位（何更新あたりか）も残す（配信が読む）
            sl["span"] = int(e.p2_span)
            sl["stop"] = sl["ci95"][1] < e.p2_eps
            row["slope"] = sl
            # 相手ごとの線（忘れの見張り。記録だけ）
            per = {}
            for n, _ in self.opponents2():
                ln = []
                for u in ups:
                    z = np.load(self.dir / f"p2_u{u:07d}.npz") if u != upd else arrs
                    ln.append(z[f"{n}_a"] - z[f"{n}_b"])
                s1 = slope_boot(ups, np.array(ln), e.p2_span, e.p2_boot, e.p2_seed + upd + 1)
                per[n] = {"slope": s1["slope"], "ci95": s1["ci95"]}
            row["slope_by_opponent"] = per
            if sl["stop"] and not (self.run / "STOP").exists():
                (self.run / "STOP").write_text(f"pillar 2 plateau at u{upd}: slope upper {sl['ci95'][1]:.4f} < eps {e.p2_eps}\n", encoding="utf-8")
                print(f"*** wrote STOP (pillar 2 plateau) at u{upd} ***", flush=True)
        row["seconds"] = round(time.time() - t0, 1)
        if self.cfg.reward.stage_name:
            row["stage_name"] = self.cfg.reward.stage_name
        self._append(self.p2_log, row)
        return row

    @staticmethod
    def _rows(path: Path) -> list[dict]:
        if not path.exists():
            return []
        return [json.loads(x) for x in path.read_text(encoding="utf-8").splitlines() if x.strip()]

    def before_rollback(self, upd: int) -> dict | None:
        """候補 u{upd} が、後戻りを決めた評価（at_eval）より後で、学習が戻す（ROLLBACK.done_u{N}.json の N）までに書かれたものなら、その後戻りを返す。
        ROLLBACK がまだ残っている（学習が読む前）なら、at_eval より後の候補はどれも捨てた流れ"""
        p = self.run / "ROLLBACK"
        if p.exists():
            rb = json.loads(p.read_text(encoding="utf-8"))
            if upd > int(rb["at_eval"]):
                return {"at_eval": int(rb["at_eval"]), "applied_at": None}
        for d in self.run.glob("ROLLBACK.done_u*.json"):
            n = int(d.stem.split("_u")[1])
            rb = json.loads(d.read_text(encoding="utf-8"))
            if int(rb["at_eval"]) < upd <= n:
                return {"at_eval": int(rb["at_eval"]), "applied_at": n}
        return None

    # ---- まとめ
    def evaluate(self, cand_model, cand_path: Path, upd: int) -> None:
        e = self.cfg.eval
        if upd <= e.p1_start_update:
            # 出発点（最初の採用）とそれより前の版は評価しない。出発点より前の完全なチェックポイントは要らない
            if upd < e.p1_start_update:
                (self.run / "ckpt_eval" / f"u{upd:07d}.pt").unlink(missing_ok=True)
            return
        why = self.before_rollback(upd)
        if why is not None:
            # 後戻りを決めた後、学習が戻す前に書いた候補（捨てた流れのモデル）は評価しない。続けて弱いの数にも入れない（§17.8 の柱 3 の確かめ、2026-12-22）
            (self.run / "ckpt_eval" / f"u{upd:07d}.pt").unlink(missing_ok=True)
            self._append(self.dir / "skipped.jsonl", {"update": upd, "reason": "before_rollback", **why, "time": time.time()})
            print(f"pillars u{upd}: skipped (written before the rollback of eval u{why['at_eval']} was applied)", flush=True)
            return
        if upd % e.p1_every == 0 and not self._done(self.p1_log, upd):
            r = self.pillar1(cand_model, cand_path, upd)
            print(f"pillar1 u{upd}: diff={r['diff']:+.4f} ci=[{r['ci95'][0]:+.4f},{r['ci95'][1]:+.4f}] adopted={r['adopted']} "
                  f"streak={r['weak_streak']} rollback={r['rollback'] is not None} ({r['seconds']:.0f}s)", flush=True)
        if upd % e.p2_every == 0 and not self._done(self.p2_log, upd):
            r = self.pillar2(cand_model, upd)
            sl = r.get("slope")
            print(f"pillar2 u{upd}: self_avg={r['self_avg']['diff']:+.4f}"
                  + (f" slope={sl['slope']:+.4f} ci=[{sl['ci95'][0]:+.4f},{sl['ci95'][1]:+.4f}] stop={sl['stop']}" if sl else "")
                  + f" ({r['seconds']:.0f}s)", flush=True)
