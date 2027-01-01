"""学習のループ（PPO、RL_TRAINING）。

uv run mjrl-train --config python/mjrl/configs/s1a.toml [--run-dir runs/<name>] [--max-updates N] [--max-minutes M] [--no-resume]

- runs/<name>/ にチェックポイント（ckpt/）・統計（stats.jsonl）・評価用のモデル（models/）・プール（pool/）・
  記念のチェックポイント（memorial/）・自己対戦の牌譜と注釈（samples/）を書く
- 同じ run-dir で起動し直すと、最新のチェックポイントから再開する（D-058）
- 止め方：Ctrl+C、または runs/<name>/STOP を置く（どちらもチェックポイントを書いてから終わる）
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import os
import random
import shutil
import signal
import time
from collections import deque
from pathlib import Path

import numpy as np
import torch

from . import checkpoint
from .config import Config, apply_sets, from_dict, load
from .model import Dims, MjModel, dims_of, num_params, upgrade_state_dict
from .pool import Pool
from .ppo import update as ppo_update


def watch_stop(run, hits: list[dict]) -> None:
    """recheck.push_watch（§11.5、オーナー 2026-12-15）：押しが見張りの値を超えた判断の中身を runs/<name>/recheck_watch.jsonl に書き、STOP を置く
    （学習はこの更新を recheck なしで済ませ、チェックポイントを書いて終わる。例外で落とすと watchdog が起動し直すので使わない）"""
    import json

    with open(run / "recheck_watch.jsonl", "a", encoding="utf-8") as f:
        for h in hits:
            f.write(json.dumps(h, ensure_ascii=False, default=float) + "\n")
    (run / "STOP").write_text("recheck.push_watch\n", encoding="utf-8")
from .rollout import Collector, adv_split, gae, take_terminal, take_terminal_by_cat
from .samples import play_and_write
from .stats import Accum, JsonlLog, read_jsonl
from .timing import Gpu, GpuSampler, Timer


# 広い卓の番号のない合法手の数え（mj_py.VecEnv.idless_totals の順。オーナー 2026-12-25、案 2）
IDLESS_KEYS = ("dropped_decisions", "dropped_actions", "auto_played")


def build_model(cfg: Config, dims: Dims, dev: torch.device, fresh: bool = True, source: str = "") -> MjModel:
    """fresh：新しく作るモデル（rules_x3 の列の一覧が空なら今の一覧で作る）。重みを読むためなら False（一覧が空ならエラー、MjModel）"""
    return MjModel(cfg.model, dims, fresh=fresh, source=source).to(dev)


def saved_rules_x3_keys(d: dict) -> list[str]:
    """読み込んだ中身（チェックポイント・モデルのファイル）に、重みと一緒に残した rules_x3 の列の一覧（なければ空）"""
    keys = (d.get("model_cfg") or {}).get("rules_x3_keys") or ((d.get("config") or {}).get("model") or {}).get("rules_x3_keys")
    return list(keys or [])


def model_file(model: MjModel, cfg: Config, update: int, weights: dict | None = None) -> dict:
    """評価・プール用のモデルだけのファイル。weights を渡すとその重み（EMA、CURRICULUM_V2 §8.2）で書き、印 ema_decay を付ける"""
    d = model.dims
    out = {
        "update": update,
        "model": model.state_dict() if weights is None else weights,
        "model_cfg": cfg.to_dict()["model"],
        "dims": dataclasses.asdict(d),
        "name": cfg.name,
    }
    if weights is not None:
        out["ema_decay"] = cfg.eval.ema_decay
    return out


def ema_init(model: MjModel) -> dict[str, torch.Tensor]:
    """EMA の重みの始まり（今の重みの写し）"""
    return {k: v.detach().clone() for k, v in model.state_dict().items()}


@torch.no_grad()
def ema_step(ema: dict[str, torch.Tensor], model: MjModel, decay: float) -> None:
    """EMA ← decay × EMA ＋ (1 − decay) × 今の重み。浮動小数でない値（数の記録など）は今の値を写す"""
    for k, v in model.state_dict().items():
        e = ema[k]
        if v.is_floating_point():
            e.mul_(decay).add_(v.detach().to(e.dtype), alpha=1.0 - decay)
        else:
            e.copy_(v)


# OBS_V2 の足した欄を読む層の名前の始まり（model.py の x_state・x_event・x_tile・x_tile_riichi・x_act）
X_PREFIX = ("x_state.", "x_event.", "x_tile.", "x_tile_riichi.", "x_act.")


def build_optimizer(model: MjModel, cfg: Config) -> torch.optim.Optimizer:
    """Adam。s3b（pred_policy3）では、候補ごとの項だけを別の組にする（学習率 ppo.p3_lr）。着順の予測の写し rank_net は学習しない。
    それ以外のモデルは今までと同じ 1 つの組（学習の結果は 1 ビットも変わらない）"""
    if cfg.ppo.x_lr > 0:
        # 2026-12-17：OBS_V2 の足した欄を読む層（x_*）だけを別の組にする（学習率 ppo.x_lr）
        x = [p for n, p in model.named_parameters() if n.startswith(X_PREFIX)]
        if not x or getattr(model, "pred_policy3", None) is not None:
            raise ValueError("ppo.x_lr needs model.obs_v2 = true (and no pred_policy3)")
        return torch.optim.Adam([{"params": [p for n, p in model.named_parameters() if not n.startswith(X_PREFIX)], "name": "base"},
                                 {"params": x, "name": "x", "lr": cfg.ppo.x_lr}], lr=cfg.ppo.lr, eps=1e-5)
    if getattr(model, "pred_policy3", None) is None:
        return torch.optim.Adam(model.parameters(), lr=cfg.ppo.lr, eps=1e-5)
    base, p3 = [], []
    for name, p in model.named_parameters():
        if name.startswith("rank_net."):
            continue
        (p3 if name.startswith(("pred_policy3.", "p3_h.")) else base).append(p)
    return torch.optim.Adam([{"params": base, "name": "base"}, {"params": p3, "name": "p3", "lr": cfg.ppo.p3_lr}], lr=cfg.ppo.lr, eps=1e-5)


def continue_optimizer(opt: torch.optim.Optimizer, model: MjModel, ckpt: Path) -> dict:
    """チェックポイントの最適化の状態（Adam のモーメントと step）を、名前と形の同じ重みに写す（続きの実験。2026-12-11）。
    チェックポイントの重みの並びは、その時のモデルの named_parameters の並び（state_dict のうち重みのキーの並び）"""
    src = torch.load(ckpt, map_location="cpu", weights_only=False)
    old_sd = upgrade_state_dict(src["model"])
    st = src["optimizer"]
    old_ids = [i for g in st["param_groups"] for i in g["params"]]
    params = dict(model.named_parameters())
    # 前のモデルの重みの名前（state_dict の並びのうち重みのもの。前のモデルは 1 つの組）
    old_names = [k for k in old_sd if k in params or k.startswith(("predict.", "pred_policy."))]
    if [g.get("name") for g in st["param_groups"]] == ["base", "x"]:
        # ppo.x_lr の実験：重みの番号は組の順（本体、x_* の層）
        old_names.sort(key=lambda k: k.startswith(X_PREFIX))
    if len(old_names) != len(old_ids):
        # 前のモデルにあって今はない重み（OLD_KEYS など）を数え違えないよう、形で確かめる
        raise ValueError(f"optimizer state has {len(old_ids)} params but checkpoint has {len(old_names)} weights")
    new_index = {}
    i = 0
    for g in opt.param_groups:
        for p in g["params"]:
            new_index[id(p)] = i
            i += 1
    copied, skipped = 0, 0
    new_state = opt.state_dict()
    for oid, name in zip(old_ids, old_names):
        p = params.get(name)
        s = st["state"].get(oid)
        if p is None or s is None or id(p) not in new_index or s["exp_avg"].shape != p.shape:
            skipped += 1
            continue
        new_state["state"][new_index[id(p)]] = {k: (v.clone() if torch.is_tensor(v) else v) for k, v in s.items()}
        copied += 1
    opt.load_state_dict(new_state)
    return {"copied": copied, "skipped": skipped, "new_without_state": sum(1 for g in opt.param_groups for p in g["params"]) - copied}


# G4：band_to の後に帯を確かめる間隔（方策の更新の数。柱の 25 更新と同じ）
BAND_WATCH_EVERY = 25


def load_model_file(path: Path, dev: torch.device) -> MjModel:
    from .config import ModelCfg

    d = torch.load(path, map_location=dev, weights_only=False)
    m = MjModel(ModelCfg(**d["model_cfg"]), Dims(**d["dims"]), source=f"model_cfg of {path}").to(dev)
    m.load_state_dict(upgrade_state_dict(d["model"]))
    m.eval()
    return m


def save_picks(run: Path, log: JsonlLog, rc) -> None:
    """recheck.record_picks：選んだ判断の行と、押しの大きい判断の入力（npz）・牌譜を書く"""
    for r in rc.picks:
        log.append(r)
    for name, data in rc.pick_files.items():
        p = run / "recheck_picks" / name
        p.parent.mkdir(exist_ok=True)
        if isinstance(data, str):
            p.write_text(data, encoding="utf-8")
        else:
            np.savez_compressed(p, **data)
    rc.picks, rc.pick_files = [], {}


class Trainer:
    def __init__(self, cfg: Config, run_dir: Path, resume: bool = True):
        self.cfg = cfg
        self.run = run_dir
        run_dir.mkdir(parents=True, exist_ok=True)
        if cfg.gpu.alloc_conf:
            # D-129：GPU のメモリを最初に確保するより前に
            os.environ["PYTORCH_CUDA_ALLOC_CONF"] = cfg.gpu.alloc_conf
        self.dev = torch.device(cfg.device if (cfg.device != "cuda" or torch.cuda.is_available()) else "cpu")
        if self.dev.type == "cuda":
            torch.cuda.set_per_process_memory_fraction(cfg.gpu.memory_fraction)
        random.seed(cfg.seed)
        np.random.seed(cfg.seed)
        torch.manual_seed(cfg.seed)
        self.gen = torch.Generator().manual_seed(cfg.seed)
        self.stats_log = JsonlLog(run_dir / "stats.jsonl")
        self.events_log = JsonlLog(run_dir / "events.jsonl")
        self.picks_log = JsonlLog(run_dir / "recheck_picks.jsonl")
        self.pool = Pool(cfg.pool, cfg.seed)
        self.update_idx = 0
        self.elapsed = 0.0
        self.totals = {"games": 0, "kyokus": 0, "decisions": 0, "train_rows": 0}
        self.overflow_total = 0
        # 広い卓の番号のない合法手（オーナー 2026-12-25、案 2。mj_py.VecEnv.idless_totals）：累計（再開をまたぐ）と、env の前に読んだ値
        self.idless_total = dict.fromkeys(IDLESS_KEYS, 0)
        self.idless_seen = (0, 0, 0)
        self.stage = cfg.reward.stage
        first_game_index = 0
        ck = checkpoint.latest(run_dir / "ckpt") if resume else None
        self.state = checkpoint.load(ck, self.dev) if ck else None
        if self.state is None:
            if self.stats_log.lines():
                raise RuntimeError(f"{run_dir} has stats but no checkpoint; use a new run dir")
        else:
            first_game_index = self.state["env"]["next_game_index"]
        self.collector = Collector(cfg, self.pool, self.dev, first_game_index)
        env = self.collector.env
        self.dims = dims_of(env)
        # rules_x3 の列の一覧（CURRICULUM_V2 §16 の 1）：再開は読むチェックポイント、init_from はその重みのファイルに残した一覧で作る
        # （設定の toml の一覧は空。2027-01-01 まで、空なら今の一覧で作ったので、列が増えた後の再開で重みと合わなくなる形だった）
        src = torch.load(cfg.init_from, map_location=self.dev, weights_only=False) if self.state is None and cfg.init_from else None
        from_d, where = (self.state, str(ck)) if self.state is not None else (src, cfg.init_from) if src is not None else (None, "")
        if from_d is not None and getattr(cfg.model, "rules_x3", False) and not cfg.model.rules_x3_keys:
            cfg.model.rules_x3_keys = saved_rules_x3_keys(from_d)
        self.model = build_model(cfg, self.dims, self.dev, fresh=self.state is None, source=where or "a new run")
        if self.state is None:
            # モデルが rules_x3 の列の一覧を埋めた後に書く（2027-01-01 まで、埋める前に書いたので config.json の一覧は空だった）
            (run_dir / "config.json").write_text(json.dumps(cfg.to_dict(), ensure_ascii=False, indent=1), encoding="utf-8")
        self.model.set_grad_checkpoint(cfg.gpu.grad_checkpoint)
        if getattr(self.model, "predict", None) is not None or getattr(self.model, "predict2", None) is not None:
            self.model.predict_branch_coef = cfg.predict_loss.branch
        self.opt = build_optimizer(self.model, cfg)
        self.opponents: dict[int, MjModel] = {}
        # CURRICULUM_V2 §8.2：評価だけに使う EMA の重み（eval.ema_decay = 0 なら持たない）
        self.ema: dict[str, torch.Tensor] | None = None
        if self.state is not None:
            self._restore(self.state, ck)
            self._extend(run_dir / "config.json")
        elif cfg.init_from:
            self.model.load_state_dict(upgrade_state_dict(src["model"]))
            self.events_log.append(
                {"event": "init_from", "path": cfg.init_from, "source_update": src.get("update"), "source_name": src.get("name"), "time": time.time()}
            )
            if cfg.ppo.init_optimizer_from:
                info = continue_optimizer(self.opt, self.model, Path(cfg.ppo.init_optimizer_from))
                self.events_log.append({"event": "init_optimizer_from", "path": cfg.ppo.init_optimizer_from, **info, "time": time.time()})
        if cfg.eval.ema_decay > 0 and self.ema is None:
            # 新しい実験（init_from の重みを含む）は今の重みから始める。再開は _restore で読んだ値
            self.ema = ema_init(self.model)
        self.gpu = Gpu()
        self.sampler = GpuSampler(self.gpu)
        self.timer = Timer()
        self.accum = Accum()
        self.stop_requested = False
        # 直近の1更新の時間（秒）。直近の平均の SLOW_FACTOR 倍を超えたら警告を記録する（VRAM のあふれなどに気づくため）
        self.recent: deque[float] = deque(maxlen=SLOW_WINDOW)
        # オーナー 2026-12-29：評価を待っている間の記録（eval.wait_lag_updates。0 なら使わない）
        self.eval_wait: dict | None = None
        self.eval_wait_pending = 0.0
        e = cfg.eval
        if self.state is None and e.scheme == "pillars" and e.p1_start_update == 0 and not e.p1_start_ckpt:
            # CURRICULUM_V2 §17.8.4（新③）：新しい段の出発点（u0）を最初の「前の採用」にするとき、柱 3 の後戻りの先になる完全なチェックポイント
            # （出発点の重み・まだ空の Adam・EMA）。評価のプロセスの Pillars がこれを使う
            (self.run / "ckpt_eval").mkdir(exist_ok=True)
            checkpoint.atomic_save(self.state_dict(), self.run / "ckpt_eval" / "u0000000.pt")

    def _restore(self, s: dict, path: Path) -> None:
        self.model.load_state_dict(s["model"])
        self.opt.load_state_dict(s["optimizer"])
        checkpoint.set_rng_state(s["rng"])
        self.gen.set_state(s["gen"].cpu())
        self.pool.load_state(s["pool"])
        self.update_idx = s["update"]
        self.elapsed = s["elapsed"]
        self.totals = s["totals"]
        self.overflow_total = s["overflow_total"]
        self.idless_total = {k: int(s.get("idless_total", {}).get(k, 0)) for k in IDLESS_KEYS}
        self.stage = s["stage"]
        self.stats_log.truncate(s["stats_lines"])
        # Q-学習-4（オーナー 2026-12-31）：切り詰める行（チェックポイントの後に書いた行。止めた時の stop の行など）を、
        # いつ・どのチェックポイントで切ったかと一緒に events.truncated.jsonl に残してから切る（events.jsonl の中身は前と同じ）
        self.events_log.truncate(s["events_lines"], keep=self.run / "events.truncated.jsonl",
                                 info={"checkpoint": str(path), "checkpoint_update": int(s["update"])})
        if "picks_lines" in s:
            self.picks_log.truncate(s["picks_lines"])
        if "stage3" in s and self.collector.s3 is not None:
            self.collector.s3_load(s["stage3"])
        if s.get("ema") is not None and self.cfg.eval.ema_decay > 0:
            self.ema = {k: v.to(self.dev) for k, v in s["ema"].items()}
        self.events_log.append({"event": "resume", "update": self.update_idx, "from": str(path), "time": time.time()})

    def _rollback(self) -> None:
        """CURRICULUM_V2 §17.8 の柱 3：評価のプロセスが書いた ROLLBACK（JSON）の、最後に採用した更新の完全なチェックポイントから、重み・Adam・EMA だけを戻す。
        更新の番号・乱数・プール・記録の行は続きのまま（記録を更新の番号で突き合わせられるように）"""
        p = self.run / "ROLLBACK"
        rb = json.loads(p.read_text(encoding="utf-8"))
        s = checkpoint.load(Path(rb["ckpt"]), self.dev)
        if int(s["update"]) != int(rb["to_update"]):
            raise ValueError(f"ROLLBACK: checkpoint {rb['ckpt']} is u{s['update']}, expected u{rb['to_update']}")
        self.model.load_state_dict(s["model"])
        self.opt.load_state_dict(s["optimizer"])
        if self.ema is not None:
            if s.get("ema") is None:
                raise ValueError(f"ROLLBACK: checkpoint {rb['ckpt']} has no EMA")
            self.ema = {k: v.to(self.dev) for k, v in s["ema"].items()}
        self.events_log.append({"event": "rollback", "update": self.update_idx, "to_update": int(rb["to_update"]), "ckpt": rb["ckpt"],
                                "at_eval": rb.get("at_eval"), "time": time.time()})
        p.replace(self.run / f"ROLLBACK.done_u{self.update_idx:07d}.json")
        print(f"rollback at u{self.update_idx}: weights, Adam and EMA from u{rb['to_update']}", flush=True)

    def _extend(self, path: Path) -> None:
        """実験の長さを変えて再開したとき、config.json の stop_at_update だけを書き直す（見張り・評価は config.json を読んで、学習が終わったかを決める）。
        学習率の下げ方が変わらないよう、total_updates を決めてある実験だけ"""
        d = json.loads(path.read_text(encoding="utf-8"))
        old, new = int(d.get("stop_at_update", 0)), int(self.cfg.stop_at_update)
        if old == new:
            return
        if not self.cfg.ppo.total_updates:
            raise ValueError(f"stop_at_update {old} -> {new}: the schedule follows stop_at_update (ppo.total_updates = 0)")
        d["stop_at_update"] = new
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(d, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(path)
        self.events_log.append({"event": "stop_at_update_changed", "update": self.update_idx, "from": old, "to": new, "time": time.time()})

    def state_dict(self) -> dict:
        return {
            "update": self.update_idx,
            "model": self.model.state_dict(),
            "optimizer": self.opt.state_dict(),
            "rng": checkpoint.rng_state(),
            "gen": self.gen.get_state(),
            "env": {"next_game_index": self.collector.env.next_game_index},
            "pool": self.pool.state(),
            "stats_lines": self.stats_log.lines(),
            "events_lines": self.events_log.lines(),
            **({"picks_lines": self.picks_log.lines()} if self.cfg.recheck.record_picks else {}),
            "totals": self.totals,
            "overflow_total": self.overflow_total,
            "idless_total": self.idless_total,
            "elapsed": self.elapsed,
            "stage": self.stage,
            **({"stage_name": self.cfg.reward.stage_name} if self.cfg.reward.stage_name else {}),
            "config": self.cfg.to_dict(),
            "git": checkpoint.git_commit(),
            # ③：着順の予測の仕組みの今の版（再開したら、これから始まる対局はこの版。学ばせるデータは持ち越さない）
            **({"stage3": self.collector.s3_state()} if self.collector.s3 is not None else {}),
            **({"ema": self.ema} if self.ema is not None else {}),
        }

    def save(self) -> Path:
        with self.timer("checkpoint"):
            return checkpoint.save(self.run / "ckpt", self.update_idx, self.state_dict(), self.cfg.ckpt.keep)

    def _opponents(self) -> None:
        """プールの窓の中のモデルを読み込む（使わなくなったものは外す）"""
        want = {e.version: e for e in self.pool.window()}
        for v in list(self.opponents):
            if v not in want and not (self.collector.seat_model == v).any():
                del self.opponents[v]
        for v, e in want.items():
            if v not in self.opponents:
                self.opponents[v] = load_model_file(Path(e.path), self.dev)

    def periodic(self) -> None:
        c = self.cfg
        u = self.update_idx
        models = self.run / "models"
        light = bool(c.eval.light_every) and u % c.eval.light_every == 0
        due = u % c.eval.every == 0 or light
        if due or u % c.pool.save_every == 0 or u % c.pool.memorial_every == 0:
            models.mkdir(parents=True, exist_ok=True)
            mf = models / f"u{u:07d}.pt"
            checkpoint.atomic_save(model_file(self.model, c, u), mf)
            if u % c.pool.save_every == 0 and not c.pool.self_only:
                self.pool.add(u, mf, self.run / "pool")
            if u % c.pool.memorial_every == 0:
                self.pool.add_memorial(u, mf, self.run / "memorial", "interval")
                self.events_log.append({"event": "memorial", "update": u, "reason": "interval", "time": time.time()})
            if due and self.ema is not None:
                # CURRICULUM_V2 §8.2：評価に出すのは EMA の重み（プール・記念の写しは今の重みのまま）
                checkpoint.atomic_save(model_file(self.model, c, u, self.ema), mf)
            if due and c.eval.scheme == "pillars" and u % c.eval.p1_every == 0:
                # CURRICULUM_V2 §17.8 の柱 3：採用したら戻れるよう、評価に出す更新の完全なチェックポイントを残す（評価のプロセスが、採用しなければ消す）。
                # 待ち行列に入れる前に書く（評価が採用を決めたときに必ずある）
                checkpoint.atomic_save(self.state_dict(), self.run / "ckpt_eval" / f"u{u:07d}.pt")
            if not due:
                mf.unlink()
            else:
                # 評価のプロセスが読む（読んだら消すか、最良のモデルとして残す）
                q = self.run / "eval_queue"
                q.mkdir(exist_ok=True)
                shutil.move(str(mf), q / mf.name)
        if u in c.ckpt.model_snapshots:
            snap = models / f"snap_u{u:07d}.pt"
            if not snap.exists():
                checkpoint.atomic_save(model_file(self.model, c, u, self.ema), snap)
        if c.samples.every and u % c.samples.every == 0:
            # プールに入れたばかりの版が席に座ることがあるので、牌譜の前に相手のモデルを読み直す
            self._opponents()
            with self.timer("samples"):
                rnd = u // c.samples.every
                play_and_write(c, self.model, self.dev, self.run / "samples" / f"u{u:07d}", rnd, f"{c.name}@u{u}", self.pool, self.opponents)
        if u % c.ckpt.every == 0:
            self.save()

    def take_idless(self, env) -> dict:
        """この更新の間に、番号のない手を外した判断・外した手・方策に渡さずに打った判断の数と、その累計（stats.jsonl の `idless`）"""
        now = tuple(int(x) for x in getattr(env, "idless_totals", (0, 0, 0)))
        if any(a < b for a, b in zip(now, self.idless_seen)):
            self.idless_seen = (0, 0, 0)  # 集めの env を作り直した（累計が 0 から）
        d = {k: n - p for k, n, p in zip(IDLESS_KEYS, now, self.idless_seen)}
        self.idless_seen = now
        for k in IDLESS_KEYS:
            self.idless_total[k] += d[k]
        return {**d, "total": dict(self.idless_total)}

    def step(self) -> dict:
        c = self.cfg
        t0 = time.perf_counter()
        wait = self.gpu.wait_cool(c.gpu.temp_limit, c.gpu.temp_resume)
        self.timer.add("gpu_thermal_wait", wait)
        self._opponents()
        col = self.collector
        g0, k0, d0 = col.games, col.kyokus, col.decisions
        col.update_idx = self.update_idx
        rows = col.collect(self.model, self.opponents, self.timer, self.sampler, self.accum)
        # D-138 の調べ（2026-12-19）：この更新の、集め終わるまでの GPU の最大（学習の前。全体の最大は torch_max_allocated_mb）
        collect_peak = torch.cuda.max_memory_allocated() / 2**20 if self.dev.type == "cuda" else 0.0
        with self.timer("gae"):
            value = rows.t["value"].float().cpu().numpy().astype(np.float64)
            adv, ret, train = gae(rows, value, c.ppo.gamma, c.ppo.lam)
        with self.timer("train"):
            # recheck.strength = "info"：判断ごとの強さに、この更新の利得の標準偏差（ppo の adv_norm = "batch" と同じ数え方）を掛ける
            sig = float(adv[train].std()) + 1e-8 if train.any() else None
            rb = col.recheck.batch(self.update_idx, self.dev, sig_adv=sig, model=self.model) if col.recheck is not None else None
            split = None
            if c.watch.adv_split_at and self.update_idx == c.watch.adv_split_at and col.recheck is not None and getattr(col.recheck, "kvar", None) is not None:
                # CURRICULUM_V2 §9.2 の G：q は種類ごとの打ち比べの平均[A²]（最後の 1 つは全体で、種類のない行に）
                from .recheck_train import stratum_of, strata_tables

                m = rows.t["mask"].cpu().numpy()
                kind = stratum_of(m, strata_tables(m.shape[1]))
                split = adv_split(rows, adv, train, kind, np.asarray(col.recheck.kvar[: len(col.recheck.kvar) - 1]), c.ppo.gamma, c.ppo.lam)
            if rb is not None and c.watch.recheck:
                # CURRICULUM_V2 §9.2 の E：この更新で初めて使う判断の選ばなかった候補の段 B の当たり（学ぶ前の予測で。測るだけ）
                col.recheck.stage_b_check(self.model, rb, c.ppo.bf16)
            if col.recheck is not None and c.recheck.record_picks:
                # 見張りで止める前に書く（止まった判断も残るように）
                save_picks(self.run, self.picks_log, col.recheck)
            if col.recheck is not None and col.recheck.watch_hits:
                watch_stop(self.run, col.recheck.watch_hits)
            losses = ppo_update(
                c, self.model, self.opt, rows, adv, ret, train, self.update_idx, col.num_players, self.gen, recheck=rb,
                pred_extra=getattr(col, "pred_ready", None),
                pred_new=getattr(col, "pred_new", None),
            )
            if self.ema is not None:
                ema_step(self.ema, self.model, self.cfg.eval.ema_decay)
            if self.dev.type == "cuda":
                torch.cuda.synchronize()
        self.sampler.sample()
        with self.timer("bookkeeping"):
            col.split_carry(rows)
        self.update_idx += 1
        el = time.perf_counter() - t0
        self.elapsed += el
        games, kyokus, decs = col.games - g0, col.kyokus - k0, col.decisions - d0
        self.totals["games"] += games
        self.totals["kyokus"] += kyokus
        self.totals["decisions"] += decs
        self.totals["train_rows"] += int(train.sum())
        self.overflow_total = col.env.overflow_total
        idless = self.take_idless(col.env)
        play = self.accum.take()
        timing = self.timer.take()
        timing["total"] = el
        row = {
            "update": self.update_idx,
            "time": time.time(),
            "elapsed": self.elapsed,
            "stage": self.stage,
            **({"stage_name": self.cfg.reward.stage_name} if self.cfg.reward.stage_name else {}),
            "totals": dict(self.totals),
            "next_game_index": col.env.next_game_index,
            "events_overflow_total": self.overflow_total,
            "events_overflow_finished_rows": col.overflow_rows,
            "idless": idless,
            "reward": {
                "terminal_mean_latest": take_terminal(col),
                "terminal_by_outcome": take_terminal_by_cat(col),
                "step_reward_mean": float(rows.reward[train].mean()) if train.any() else None,
                "adv_mean": float(adv[train].mean()) if train.any() else None,
                "return_mean": float(ret[train].mean()) if train.any() else None,
                "value_mean": float(value[train].mean()) if train.any() else None,
            },
            "train": losses,
            "play": play,
            "discard": col.discard.take(),
            # D-099：抜き取り再検証（枝分かれさせた判断・作った卓・完了・学習に使った数）
            "recheck": col.recheck.take_stats() if col.recheck is not None else None,
            # CURRICULUM_V2 §9.2：予測の項の効き（watch.term_effect、測るだけ）
            **({"watch": {"term_effect": col.take_term_watch()}} if c.watch.term_effect else {}),
            **({"adv_split": split} if split is not None else {}),
            **({"stage3": col.s3_stats()} if col.s3 is not None else {}),
            # CURRICULUM_V2 §5：外した 3 着確定の和了（env.skip_win）
            **({"skip_win": col.take_skip_watch()} if c.env.skip_win else {}),
            "timing": timing,
            "gpu": self.sampler.take(),
            "throughput": {
                "decisions_per_s": decs / el,
                "train_rows_per_s": float(train.sum()) / el,
                "kyokus_per_s": kyokus / el,
                "games_this_update": games,
            },
        }
        if self.dev.type == "cuda":
            row["gpu"]["torch_max_allocated_mb"] = torch.cuda.max_memory_allocated() / 2**20
            row["gpu"]["torch_max_allocated_collect_mb"] = collect_peak
            row["gpu"]["torch_max_reserved_mb"] = torch.cuda.max_memory_reserved() / 2**20
            # D-138 の a の確かめ（オーナー 2026-12-19）：上限に当たって手元の分を手放して取り直した回数・メモリ不足の回数（始めからの累計）
            ms = torch.cuda.memory_stats()
            row["gpu"]["num_alloc_retries"] = int(ms.get("num_alloc_retries", 0))
            row["gpu"]["num_ooms"] = int(ms.get("num_ooms", 0))
            torch.cuda.reset_peak_memory_stats()
        # 2026-12-10：PC 本体のメモリ（学習のプロセスと PC の空き、GB）
        from .hostmem import free_gb, process_gb

        pm = process_gb()
        row["host_mem"] = {"process_gb": round(pm["rss"], 2), "process_peak_gb": round(pm["peak"], 2), "free_gb": round(free_gb(), 2)}
        row["slow_update"] = self._check_slow(el, timing)
        # G4（RECHECK_CORRECT_PLAN §8、オーナー 2026-12-26）：target_kl で 1 更新の途中で止めたか（epochs_run ＜ ppo.epochs）。記録だけ
        if isinstance(losses, dict) and losses.get("epochs_run") is not None:
            losses["kl_early_stop"] = bool(int(losses["epochs_run"]) < int(self.cfg.ppo.epochs))
        if self.cfg.eval.wait_lag_updates > 0:
            # この更新の前に評価を待った秒（更新の秒 timing.total・slow_update の外。オーナー 2026-12-29）
            row["eval_wait_s"] = round(self.eval_wait_pending, 1)
            self.eval_wait_pending = 0.0
        self.stats_log.append(row)
        self._check_band()
        self.periodic()
        return row

    def _check_band(self) -> None:
        """CURRICULUM_V2 §8.1（オーナー 2026-12-18）：方策を学ぶ更新の band_from〜band_to の近似 KL・クリップの割合の中央値が、学習率ごとの帯の外なら
        自動で直さず STOP を置いて止まる（設定の誤り〔学習率の桁など〕を捕まえるだけ）。帯が空なら見ない。確かめるのは band_to の更新の後の 1 回"""
        p = self.cfg.ppo
        if not (p.kl_band or p.clip_band):
            return
        from .ppo import policy_update_index

        # stats の update は学んだ後の番号（1 から）。方策の更新の番号は学んだ更新の番号（0 から）で数える
        pu = policy_update_index(self.cfg, self.update_idx - 1)
        fl = p.band_floor_make
        if fl and pu == int(fl[1]):
            self._make_floor_band(int(fl[0]), int(fl[1]))
        if pu > p.band_to and (pu - p.band_to) % BAND_WATCH_EVERY == 0:
            if fl and int(fl[0]) <= pu <= int(fl[1]):
                return  # 下限の段の帯を作る窓の中は見ない
            self._watch_band(pu)
            return
        if pu != p.band_to:
            return
        rows = [r for r in read_jsonl(self.run / "stats.jsonl")
                if r.get("train", {}).get("phase") != "value_only" and p.band_from <= policy_update_index(self.cfg, int(r["update"]) - 1) <= p.band_to]
        out = {}
        for key, band in (("approx_kl", p.kl_band), ("clip_frac", p.clip_band)):
            xs = [r["train"][key] for r in rows if r.get("train", {}).get(key) is not None]
            if not band or not xs:
                continue
            med = float(np.median(xs))
            out[key] = {"median": med, "band": list(band), "rows": len(xs), "ok": band[0] <= med <= band[1]}
        bad = [k for k, v in out.items() if not v["ok"]]
        self.events_log.append({"event": "band_check", "update": self.update_idx, "result": out, "stop": bool(bad), "time": time.time()})
        if bad:
            (self.run / "STOP").write_text(f"ppo band: {', '.join(bad)} out of band\n", encoding="utf-8")
            print(f"STOP u{self.update_idx}: {', '.join(bad)} out of band {out}", flush=True)

    def _make_floor_band(self, lo: int, hi: int) -> None:
        """Q-学習-3 の a：下限の段の帯を、方策の更新の窓 [lo, hi] の近似 KL・クリップの割合の最小の 1/2 〜 最大の 2 倍（4 桁に丸める）で作る"""
        from .ppo import policy_update_index

        rows = [r for r in read_jsonl(self.run / "stats.jsonl")
                if r.get("train", {}).get("phase") != "value_only" and lo <= policy_update_index(self.cfg, int(r["update"]) - 1) <= hi]
        out = {"window": [lo, hi], "rows": len(rows)}
        for key, name in (("approx_kl", "kl_band"), ("clip_frac", "clip_band")):
            xs = [float(r["train"][key]) for r in rows if r.get("train", {}).get(key) is not None]
            if xs:
                out[name] = [float(f"{min(xs) / 2:.4g}"), float(f"{max(xs) * 2:.4g}")]
                out[key] = {"min": min(xs), "max": max(xs), "median": float(np.median(xs))}
        (self.run / "band_floor.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
        self.events_log.append({"event": "band_floor_made", "update": self.update_idx, "result": out, "time": time.time()})
        print(f"band floor made u{self.update_idx}: {out}", flush=True)

    def _bands_for(self, pu: int) -> tuple[list, list, str]:
        """見張りの窓の終わり pu で使う帯（kl, clip, どの段か）。下限の段の帯は band_floor.json から読む（再開しても同じ）"""
        p = self.cfg.ppo
        fl = p.band_floor_make
        if fl and pu > int(fl[1]):
            f = self.run / "band_floor.json"
            if f.exists():
                d = json.loads(f.read_text(encoding="utf-8"))
                return d.get("kl_band", []), d.get("clip_band", []), "floor"
            return [], [], "floor_missing"
        return p.kl_band, p.clip_band, "main"

    def _watch_band(self, pu: int) -> None:
        """G4（RECHECK_CORRECT_PLAN §8、オーナー 2026-12-26）：band_to の後も BAND_WATCH_EVERY 更新ごとに、直近 BAND_WATCH_EVERY 回の方策の更新の
        近似 KL・クリップの割合の中央値が帯の中かを確かめ、外れたら知らせるだけ（events.jsonl の band_watch と標準出力。STOP は置かない。学習率の決め方は変えない）。
        その窓で target_kl によって途中で止めた回数（train.kl_early_stop）も書く"""
        from .ppo import policy_update_index

        rows = [r for r in read_jsonl(self.run / "stats.jsonl")
                if r.get("train", {}).get("phase") != "value_only" and pu - BAND_WATCH_EVERY < policy_update_index(self.cfg, int(r["update"]) - 1) <= pu]
        out = {}
        kl_b, clip_b, stage = self._bands_for(pu)
        for key, band in (("approx_kl", kl_b), ("clip_frac", clip_b)):
            xs = [r["train"][key] for r in rows if r.get("train", {}).get(key) is not None]
            if not band or not xs:
                continue
            med = float(np.median(xs))
            out[key] = {"median": med, "band": list(band), "rows": len(xs), "ok": band[0] <= med <= band[1]}
        early = sum(1 for r in rows if r.get("train", {}).get("kl_early_stop"))
        bad = [k for k, v in out.items() if not v["ok"]]
        ev = {"event": "band_watch", "update": self.update_idx, "policy_update": pu, "result": out, "kl_early_stops": early,
              "rows": len(rows), "out_of_band": bad, "time": time.time()}
        if self.cfg.ppo.band_floor_make:
            ev["band_stage"] = stage
        self.events_log.append(ev)
        if bad:
            print(f"WARNING band watch u{self.update_idx}: {', '.join(bad)} out of band {out} (no STOP; G4)", flush=True)

    def _check_slow(self, el: float, timing: dict) -> bool:
        """1更新の時間が直近の平均の SLOW_FACTOR 倍を超えたら events.jsonl に警告を書く（その更新は平均に入れない）"""
        slow = len(self.recent) >= SLOW_MIN and el > SLOW_FACTOR * (sum(self.recent) / len(self.recent))
        if slow:
            mean = sum(self.recent) / len(self.recent)
            top = sorted(((k, v) for k, v in timing.items() if k != "total"), key=lambda kv: -kv[1])[:3]
            self.events_log.append(
                {
                    "event": "slow_update",
                    "update": self.update_idx,
                    "seconds": round(el, 2),
                    "recent_mean": round(mean, 2),
                    "ratio": round(el / mean, 2),
                    "top_timing": {k: round(v, 2) for k, v in top},
                    "time": time.time(),
                }
            )
            print(f"WARNING slow update u{self.update_idx}: {el:.1f}s vs recent mean {mean:.1f}s", flush=True)
        else:
            self.recent.append(el)
        return slow

    def last_pillar2(self) -> int:
        """最後に終わった柱 2 の点の更新（pillar2.jsonl と、後戻りで飛ばした柱 2 の更新 pillars/skipped.jsonl。どちらもなければ 0）"""
        e = self.cfg.eval
        done = [0]
        for path, only_p2 in ((self.run / "pillar2.jsonl", False), (self.run / "pillars" / "skipped.jsonl", True)):
            try:
                rows = read_jsonl(path)
            except (OSError, ValueError):
                rows = []  # 評価のプロセスが書いている途中の行：次の見回りで読み直す
            done += [int(r["update"]) for r in rows if not only_p2 or int(r["update"]) % e.p2_every == 0]
        return max(done)

    def _eval_behind(self) -> bool:
        """オーナー 2026-12-29（評価の遅れ）：今の更新の番号が、最後に終わった柱 2 の点より eval.wait_lag_updates 以上先なら、
        EVAL_WAIT_POLL_S 秒待って True を返す（呼ぶ側は STOP・ROLLBACK・時間を見直してからまた呼ぶ）。追いついたら False。
        待つ間：GPU の掴んでいるだけのメモリを返し（empty_cache）、runs/<name>/EVAL_WAIT に見回りの時刻を書く（watchdog が止まったと読まない）、
        events.jsonl に eval_wait_start・eval_wait_end、待った秒は次の stats の eval_wait_s"""
        e = self.cfg.eval
        if e.wait_lag_updates <= 0 or e.scheme != "pillars":
            return False
        last = self.last_pillar2()
        beat = self.run / "EVAL_WAIT"
        if self.update_idx - last < e.wait_lag_updates:
            if self.eval_wait is not None:
                sec = time.time() - self.eval_wait["since"]
                self.eval_wait_pending += sec
                self.events_log.append({"event": "eval_wait_end", "update": self.update_idx, "last_pillar2": last, "seconds": round(sec, 1),
                                        "time": time.time()})
                print(f"eval caught up (u{last}) after {sec:.0f}s, continuing at u{self.update_idx}", flush=True)
                self.eval_wait = None
                _retry_fs(lambda: beat.unlink(missing_ok=True))
            return False
        now = time.time()
        if self.eval_wait is None:
            mem = {}
            if self.dev.type == "cuda":
                before = torch.cuda.memory_reserved() / 2**20
                torch.cuda.empty_cache()
                mem = {"gpu_allocated_mb": round(torch.cuda.memory_allocated() / 2**20, 1), "gpu_reserved_before_mb": round(before, 1),
                       "gpu_reserved_after_mb": round(torch.cuda.memory_reserved() / 2**20, 1)}
            self.eval_wait = {"since": now, "update": self.update_idx, "last_pillar2": last}
            self.events_log.append({"event": "eval_wait_start", "update": self.update_idx, "last_pillar2": last, "lag": self.update_idx - last,
                                    "wait_lag_updates": e.wait_lag_updates, **mem, "time": now})
            print(f"waiting for the evaluation: u{self.update_idx}, last pillar 2 at u{last} (lag >= {e.wait_lag_updates})", flush=True)
        tmp = beat.with_suffix(".tmp")

        def put():
            tmp.write_text(json.dumps({**self.eval_wait, "beat": now, "last_pillar2_now": last}), encoding="utf-8")
            os.replace(tmp, beat)

        _retry_fs(put)
        time.sleep(self.EVAL_WAIT_POLL_S)
        return True

    EVAL_WAIT_POLL_S = 20.0

    def train(self, max_updates: int | None = None, max_seconds: float | None = None, log_every: int = 1) -> None:
        start = time.perf_counter()
        done = 0
        if self.update_idx == 0:
            self.events_log.append({"event": "start", "update": 0, "time": time.time(), "params": num_params(self.model)})
            self.periodic()
        prev = signal.signal(signal.SIGINT, self._on_sigint)
        # 止めた理由（events.jsonl の stop の reason。length_end〔長さの終わり〕・manual・stop_rule・pillar2_plateau・gate・error）
        why: dict = {"reason": "error"}
        try:
            while True:
                if max_updates is not None and done >= max_updates:
                    why = {"reason": "length_end", "by": "max_updates"}
                    break
                if max_seconds is not None and time.perf_counter() - start >= max_seconds:
                    why = {"reason": "length_end", "by": "max_seconds"}
                    break
                if self.stop_requested:
                    why = {"reason": "manual", "by": "sigint"}
                    break
                if (self.run / "STOP").exists():
                    try:
                        text = (self.run / "STOP").read_text(encoding="utf-8")
                    except OSError:
                        text = ""
                    why = {"reason": stop_reason_of(text), "by": "STOP", "stop_text": text.strip().splitlines()[0][:300] if text.strip() else ""}
                    break
                if (self.run / "ROLLBACK").exists():
                    self._rollback()
                if self.cfg.stop_at_update and self.update_idx >= self.cfg.stop_at_update:
                    self.events_log.append({"event": "stop_at_update", "update": self.update_idx, "time": time.time()})
                    why = {"reason": "length_end", "by": "stop_at_update"}
                    break
                if self._eval_behind():
                    continue
                row = self.step()
                done += 1
                if self.cfg.probe.every:
                    # §17.8.15：決まった仕事を短く回す見張り（更新の秒の外で測る。学習の乱数・状態には触らない）
                    if getattr(self, "probe", None) is None:
                        from .probe import Probe

                        self.probe = Probe(self.cfg, self.run, self.model, self.dev)
                    self.probe.maybe(self.update_idx)
                if log_every and self.update_idx % log_every == 0:
                    lat = row["play"].get("latest", {})
                    print(
                        f"u{self.update_idx} hora={fmt(lat.get('hora_rate'))} deal_in={fmt(lat.get('deal_in_rate'))} "
                        f"riichi={fmt(lat.get('riichi_rate'))} call={fmt(lat.get('call_rate'))} "
                        f"pg={row['train'].get('loss_policy', 0):.4f} vf={row['train'].get('loss_value', 0):.4f} "
                        f"ent={row['train'].get('entropy', 0):.3f} kl={row['train'].get('approx_kl', 0):.4f} "
                        f"dec/s={row['throughput']['decisions_per_s']:.0f} t={row['timing']['total']:.1f}s",
                        flush=True,
                    )
        finally:
            signal.signal(signal.SIGINT, prev)
            if self.eval_wait is not None:
                # 待っている間に止まった（STOP・時間・Ctrl+C）：待った秒を残す
                sec = time.time() - self.eval_wait["since"]
                self.events_log.append({"event": "eval_wait_end", "update": self.update_idx, "last_pillar2": self.last_pillar2(),
                                        "seconds": round(sec, 1), "stopped": True, "time": time.time()})
                self.eval_wait = None
            _retry_fs(lambda: (self.run / "EVAL_WAIT").unlink(missing_ok=True))
            c = self.cfg
            if done and c.samples.every and self.update_idx % c.samples.every != 0:
                # 終わりの時点の自己対戦の牌譜も残す（途中の分は periodic が書く）
                u = self.update_idx
                self._opponents()
                with self.timer("samples"):
                    play_and_write(c, self.model, self.dev, self.run / "samples" / f"u{u:07d}", 10_000 + u, f"{c.name}@u{u}", self.pool, self.opponents)
            p = self.save()
            self.events_log.append({"event": "stop", "update": self.update_idx, "checkpoint": str(p), "time": time.time(), **why})

    def _on_sigint(self, *_):
        self.stop_requested = True


# オーナー 2026-12-23：events.jsonl の stop に止めた理由を書く（配信が段の様子を出す）。STOP の 1 行目の書き出しで分ける
STOP_RULE_PREFIXES = ("ppo band", "D-117", "recheck.push_watch", "new1_stopwatch", "new2_stopwatch", "new3_stopwatch")


def stop_reason_of(text: str) -> str:
    """STOP のファイルの中身 → 止めた理由。pillar2_plateau（柱 2 の止め時）・gate（門に届いた、段の終わり）・stop_rule（止める決まり：
    学習のぶれの帯・見張り〔*_stopwatch〕・D-117・recheck の見張り）・manual（手で止めた：watchdog の中断・中身のない STOP・知らない書き出し）"""
    t = text.strip()
    if t.startswith("pillar 2 plateau"):
        return "pillar2_plateau"
    if t.startswith("gate reached"):
        return "gate"
    if t.startswith(STOP_RULE_PREFIXES) or t.split(":", 1)[0].endswith("_stopwatch"):
        return "stop_rule"
    return "manual"


SLOW_WINDOW = 20
SLOW_MIN = 5
SLOW_FACTOR = 2.0


def _retry_fs(fn, tries: int = 20, wait_s: float = 0.1) -> None:
    """EVAL_WAIT を書く・消す（Windows ではほかのプロセスが開いている間は置き換え・消しができない：少し待ってやり直す）"""
    for i in range(tries):
        try:
            fn()
            return
        except PermissionError:
            if i == tries - 1:
                raise
            time.sleep(wait_s)


def fmt(x) -> str:
    return "-" if x is None else f"{x:.3f}"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--run-dir")
    ap.add_argument("--max-updates", type=int)
    ap.add_argument("--max-minutes", type=float)
    ap.add_argument("--no-resume", action="store_true")
    ap.add_argument("--set", action="append", default=[], help="上書き：section.key=value（TOML の値）")
    a = ap.parse_args()
    cfg = load(a.config)
    if a.set:
        cfg = from_dict(apply_sets(cfg.to_dict(), a.set))
    run = Path(a.run_dir or f"runs/{cfg.name}")
    if cfg.env.torch_threads > 0:
        # 新しい ② の T1・T2（オーナー 2026-12-28 20:30）：torch と卓のスレッドを決める。env.threads が 0 なら卓も torch と同じ数
        from . import cpu_threads

        ct = cpu_threads.apply_split(cfg.env.torch_threads, cfg.env.threads or cfg.env.torch_threads)
        print(f"cpu_threads {ct}", flush=True)
    tr = Trainer(cfg, run, resume=not a.no_resume)
    print(f"run={run} device={tr.dev} params={num_params(tr.model)} update={tr.update_idx}", flush=True)
    tr.train(max_updates=a.max_updates, max_seconds=a.max_minutes * 60 if a.max_minutes else None)


if __name__ == "__main__":
    main()
