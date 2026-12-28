"""①-b の報酬（D-073・D-074）の分布を、短い試しの対局で記録する（CPU）。

uv run python -m mjrl.reward_dist --run runs/s1a2 --model models/snap_u0000300.pt --games 2000 --out runs/s1a2/reward_dist

- 自己対戦（3 席ともモデル）と、モデル 1 席 ＋ RuleBot 2 席の両方。行動は抽選
- 局ごと・席ごとの点数の移動 Δ（局の始めと終わりの持ち点の差。和了・立直棒・聴牌料・本場・供託を含む、D-073）と、
  報酬 符号(Δ) × log(1 + |Δ| ÷ 10,000)（D-074）のヒストグラム・分位点・和了／放銃／それ以外ごとの平均
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import mj_py  # noqa: E402
import numpy as np  # noqa: E402
import torch  # noqa: E402

from . import cpu_threads
from .config import from_dict  # noqa: E402
from .diagnose import load_any  # noqa: E402
from .model import dims_of, x_env_kw  # noqa: E402
from .rollout import TENSOR_KEYS, forward, to_device  # noqa: E402

plt.rcParams["font.family"] = ["Yu Gothic", "Meiryo", "DejaVu Sans"]


def play(cfg, model, games: int, seed: int, bots_seats: tuple[int, ...]) -> dict[str, np.ndarray]:
    e = cfg.env
    sched = [(i, mj_py.game_seed(seed, i), [s in bots_seats for s in range(3)]) for i in range(games)]
    env = mj_py.VecEnv(rules=e.rules, num_tables=min(256, games), seed=seed, threads=cpu_threads.env_threads(), reward=e.reward,
                       max_events=e.max_events, overrides=e.overrides(), schedule=sched, **x_env_kw(cfg, model))
    gen = torch.Generator().manual_seed(seed)
    fins = []
    b = env.observe()
    fins += b["finished"]
    while not env.is_done:
        t = to_device(b, TENSOR_KEYS, torch.device("cpu"))
        with torch.no_grad():
            pr = torch.softmax(forward(model, t, False, critic=False).logits.float(), -1)
        a = torch.multinomial(pr, 1, generator=gen).squeeze(1).numpy()
        b = env.step(b["decision_id"], a.astype(np.int64))
        fins += b["finished"]
    keep = [s for s in range(3) if s not in bots_seats]
    delta = np.array([[f["stats"]["score_delta"][s] for s in keep] for f in fins]).ravel()
    hora = np.array([[f["stats"]["hora"][s] for s in keep] for f in fins]).ravel()
    deal = np.array([[f["stats"]["deal_in"][s] for s in keep] for f in fins]).ravel()
    riichi = np.array([[f["stats"]["riichi"][s] for s in keep] for f in fins]).ravel()
    return {"delta": delta, "hora": hora, "deal_in": deal, "riichi": riichi}


def summarize(d: dict[str, np.ndarray], scale: float) -> dict:
    v = d["delta"].astype(np.float64)
    r = np.sign(v) * np.log1p(np.abs(v) / scale)
    q = [0.0, 0.01, 0.05, 0.25, 0.5, 0.75, 0.95, 0.99, 1.0]
    out = {
        "seat_kyokus": int(len(v)),
        "delta_quantiles": {str(x): float(np.quantile(v, x)) for x in q},
        "reward_quantiles": {str(x): float(np.quantile(r, x)) for x in q},
        "reward_mean": float(r.mean()),
        "reward_std": float(r.std()),
        "delta_mean": float(v.mean()),
        "zero_frac": float((v == 0).mean()),
    }
    for name, m in (("hora", d["hora"] > 0), ("deal_in", d["deal_in"] > 0), ("other", (d["hora"] == 0) & (d["deal_in"] == 0))):
        out[name] = {"frac": float(m.mean()), "delta_mean": float(v[m].mean()) if m.any() else None,
                     "reward_mean": float(r[m].mean()) if m.any() else None}
    out["riichi_no_hora"] = {"frac": float(((d["riichi"] > 0) & (d["hora"] == 0)).mean()),
                             "delta_mean": float(v[(d["riichi"] > 0) & (d["hora"] == 0)].mean()) if ((d["riichi"] > 0) & (d["hora"] == 0)).any() else None}
    return out, v, r


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--games", type=int, default=2000)
    ap.add_argument("--seed", type=int, default=424242)
    ap.add_argument("--scale", type=float, default=10000.0)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    run = Path(a.run)
    cfg = from_dict(json.loads((run / "config.json").read_text(encoding="utf-8")))
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    model, upd = load_any(run / a.model, cfg, dims_of(probe))
    out_dir = Path(a.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    res = {"model": a.model, "update": upd, "scale": a.scale, "games": a.games}
    fig, axs = plt.subplots(2, 2, figsize=(13, 8))
    for col, (label, bots) in enumerate((("self_play", ()), ("vs_rulebot_x2", (1, 2)))):
        s, v, r = summarize(play(cfg, model, a.games, a.seed, bots), a.scale)
        res[label] = s
        axs[0, col].hist(v, bins=np.arange(-50000, 50001, 1000), color="#4878a8")
        axs[0, col].set_title(f"{label}：局の点数の移動 Δ（{len(v)} 席・局）")
        axs[0, col].set_xlabel("Δ（点）")
        axs[1, col].hist(r, bins=np.linspace(-2.5, 2.5, 101), color="#c0603c")
        axs[1, col].set_title(f"{label}：報酬 符号(Δ)·log(1+|Δ|/{int(a.scale)})")
        axs[1, col].set_xlabel("報酬")
        print(label, json.dumps(s, ensure_ascii=False), flush=True)
    fig.tight_layout()
    fig.savefig(out_dir / "reward_dist.png", dpi=100)
    (out_dir / "reward_dist.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
