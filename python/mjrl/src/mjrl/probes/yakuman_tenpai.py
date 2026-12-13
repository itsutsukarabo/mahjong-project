"""役満の和了と、和了しなかった役満の聴牌の数（懸念 2 の追加、2026-12-11。runs/s3_probe/yakuman_tenpai.py から移した）。読むだけ。
自己対戦（最大確率）の局の終わりの記録（mj-py kyoku_ends の yaku_label：和了した席は和了の役、和了しなかった席は聴牌ならその形でつく役〔D-100〕）から、
役満の役ごとに「和了」「和了しなかったが聴牌（流局・他家の和了）」を数える。
使い方：python -m mjrl.probes.yakuman_tenpai --run runs/s3 --ckpt runs/s3/ckpt/u0000560.pt --games 1000 --out <dir>"""

from __future__ import annotations

import argparse
import json
import time
from collections import Counter
from pathlib import Path

import mj_py
import numpy as np

from ..predict import YAKU_NAMES
from .common import load, policy
from ..model import x_env_kw

N = 3
YAKUMAN = [i for i, n in enumerate(YAKU_NAMES) if i >= YAKU_NAMES.index("tenhou")]


def count_kyoku_ends(recs: list[dict], won: Counter, tenpai_only: Counter) -> int:
    """局の終わりの記録から、役満の和了・和了しなかった役満の聴牌を数える。数えた局の数を返す"""
    for r in recs:
        for s in range(N):
            lab = r["yaku_label"][s]
            if lab is None:
                continue
            for i in YAKUMAN:
                if lab[i]:
                    (won if s in r["winners"] else tenpai_only)[YAKU_NAMES[i]] += 1
    return len(recs)


def run(a) -> dict:
    import torch

    torch.set_num_threads(a.threads)
    cfg, model, upd, _ = load(Path(a.run), Path(a.ckpt), "cpu")
    e = cfg.env
    sched = [(g, mj_py.game_seed(a.seed, g), [False] * N) for g in range(a.games)]
    env = mj_py.VecEnv(rules=e.rules, num_tables=a.tables, seed=e.seed, threads=a.threads, reward=e.reward, max_events=e.max_events,
                       overrides=e.overrides(), schedule=sched, **x_env_kw(cfg, model))
    won, tenpai_only, kyoku = Counter(), Counter(), 0
    t0 = time.time()
    b = env.observe()
    while True:
        kyoku += count_kyoku_ends(b.get("kyoku_ends", []), won, tenpai_only)
        if env.is_done:
            break
        probs, _ = policy(model, b)
        acts = probs.argmax(1) if len(probs) else np.zeros(0, np.int64)
        b = env.step(b["decision_id"], acts.astype(np.int64))
    res = {"ckpt": str(a.ckpt), "update": upd, "games": a.games, "kyoku": kyoku, "seconds": round(time.time() - t0),
           "yakuman_won": dict(won), "yakuman_tenpai_not_won": dict(tenpai_only)}
    Path(a.out).mkdir(parents=True, exist_ok=True)
    (Path(a.out) / "yakuman_tenpai.json").write_text(json.dumps(res, ensure_ascii=False), encoding="utf-8")
    print(json.dumps(res, ensure_ascii=False), flush=True)
    return res


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--ckpt", required=True)
    ap.add_argument("--games", type=int, default=1000)
    ap.add_argument("--seed", type=int, default=20261214)
    ap.add_argument("--tables", type=int, default=64)
    ap.add_argument("--threads", type=int, default=4)
    ap.add_argument("--out", required=True)
    run(ap.parse_args())


if __name__ == "__main__":
    main()
