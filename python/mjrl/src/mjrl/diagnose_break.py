"""対子・暗刻を崩す打牌の「機会あたり」の確率（CPU）。

uv run python -m mjrl.diagnose_break --run runs/s1a-night1 --models ckpt/u0002114.pt,... --games 1000

他家の立直がない打牌の判断で、手の中に牌の種類 k の対子（2枚）・暗刻（3枚）があり k を切れる（打牌の候補）とき、
その k を切る確率（方策の確率の和）と、そのうち普通の手のシャンテン数が悪化する場合を、牌の種類の区分ごとに数える。
手とシャンテン数はエンジンの値（`debug_obs`）。
"""

from __future__ import annotations

import argparse
import json
from collections import defaultdict
from pathlib import Path

import mj_py
import numpy as np
import torch

from . import cpu_threads
from .config import from_dict
from .diagnose import SLOT_KIND, Names, kind_class, load_any
from .model import Dims, dims_of, x_env_kw
from .rollout import TENSOR_KEYS, forward, to_device


def run(model, cfg, layout, games: int, seed: int, nm: Names) -> dict:
    e = cfg.env
    env = mj_py.VecEnv(rules=e.rules, num_tables=min(128, games), seed=seed, threads=cpu_threads.env_threads(), reward=e.reward, max_events=e.max_events,
                       overrides=e.overrides(), schedule=[(i, mj_py.game_seed(seed, i), [False] * 3) for i in range(games)], debug_obs=True, **x_env_kw(cfg, model))
    off = {n: o for n, o, _ in layout}
    so = off["seats"]
    gen = torch.Generator().manual_seed(seed)
    # (区分, 形, 悪化するか) → [機会, 確率の和, 一番確率の高い行動で崩した数]
    acc = defaultdict(lambda: [0, 0.0, 0])
    b = env.observe()
    # 打牌の行動の番号 → 牌の種類
    while not env.is_done:
        n = len(b["decision_id"])
        if n == 0:
            break
        t = to_device(b, TENSOR_KEYS, torch.device("cpu"))
        with torch.no_grad():
            pr = torch.softmax(forward(model, t, False, critic=False).logits.float(), -1).numpy()
        a = torch.multinomial(torch.from_numpy(pr), 1, generator=gen).squeeze(1).numpy()
        g = pr.argmax(-1)
        pol = b["policy"]
        riichi = np.zeros(n, bool)
        for r in (1, 2):
            riichi |= pol[:, so + r * 7 + 3] > 0.5
        dh, dstd = b["debug_hand"], b["debug_cand_shanten_std"]
        for i in np.nonzero(~riichi & (dstd != -2).any(1))[0]:
            best = dstd[i][dstd[i] != -2].min()
            legal = b["mask"][i] & nm.is_dahai
            for k in np.nonzero((dh[i] == 2) | (dh[i] == 3))[0]:
                if dstd[i, k] == -2:
                    continue
                acts = legal & (nm.tile == k)
                shp = "pair" if dh[i, k] == 2 else "triplet"
                key = (kind_class(int(k)), shp, bool(dstd[i, k] > best))
                acc[key][0] += 1
                acc[key][1] += float(pr[i][acts].sum())
                acc[key][2] += int(acts[g[i]])
        b = env.step(b["decision_id"], a.astype(np.int64))
    out = {}
    for (cls, shp, worse), (opp, ps, gb) in sorted(acc.items()):
        out[f"{cls}|{shp}|{'worsens_std' if worse else 'keeps_std'}"] = {"opportunities": opp, "p_break_mean": ps / opp, "greedy_break_rate": gb / opp}
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--models", required=True)
    ap.add_argument("--games", type=int, default=1000)
    ap.add_argument("--seed", type=int, default=31337)
    a = ap.parse_args()
    run_dir = Path(a.run)
    cfg = from_dict(json.loads((run_dir / "config.json").read_text(encoding="utf-8")))
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    dims = dims_of(probe)
    nm = Names()
    res = {}
    for rel in a.models.split(","):
        m, upd = load_any(run_dir / rel, cfg, dims)
        res[rel] = {"update": upd, **run(m, cfg, probe.policy_layout, a.games, a.seed, nm)}
        print(rel, json.dumps(res[rel], ensure_ascii=False), flush=True)
    (run_dir / "diagnose" / "break.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
