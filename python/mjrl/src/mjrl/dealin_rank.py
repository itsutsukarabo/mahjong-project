"""放銃で着順が変わった割合（D-137 の記録の 4）。最終確認（D-098）と同じ牌山（`eval.final_seed`、`eval.final_walls` × 席の並び 6 通り、
対 RuleBot）を牌譜付きで打ち、放銃（ロンされた hora）ごとに「その和了の点の移動（`hora.deltas`）だけを取り消したら、放銃者の最終の着順が変わったか」を数える。

- 取り消した後の点は `game_end.scores − hora.deltas`。その後の局の進み（連荘・飛びで終わったこと）は変えない、点だけの見積もり
- 着順の付け方は同点なら起家に近い席が上（`game_end.ranks` と突き合わせて一致を確かめる。合わない対局の数を残す）
- ダブロンは 1 回の放銃として数え、両方の和了の点の移動をまとめて取り消す（`stats.deal_in` と同じ数え方）
- 牌山と卓の作り方は `mjrl.final_check`（`evaluate.play_duplicate`）と同じ（`VecEnv` の seed も `eval.seed`）。放銃の数が最終確認の `counts.deal_in` と合うことで確かめる
- 1 局戦（`env.length = "single"`）では取り消した後の点が全員同じ（配給原点）に戻り、着順は席だけで決まる。その場合の「変わった割合」は
  放銃者が最後の席でなかった割合とほぼ同じ意味しかない。放銃者の着順の分け方（`final_rank_*`）の方を読む
- 再開できる：モデル × 打ち方ごとに `--out` の json に足し、済んだ組は飛ばす

uv run python -m mjrl.dealin_rank --run runs/s2b-A --models s1b5/u1050=runs/s1b5/best.pt,s2b-A/u300=runs/s2b-A/ckpt/u0000300.pt --out runs/dealin_rank/d137.json
"""

from __future__ import annotations

import argparse
import json
import time
from collections import Counter
from pathlib import Path

import mj_py
import numpy as np
import torch

from . import cpu_threads
from .config import from_dict
from .diagnose import load_any
from .evaluate import ARRANGEMENTS_3, eval_seed
from .model import dims_of, x_env_kw
from .rollout import TENSOR_KEYS, forward, to_device


def ranks_of(scores: list[int]) -> list[int]:
    """1 始まりの着順。同点は席の番号が小さい方（起家に近い方）が上"""
    order = sorted(range(len(scores)), key=lambda s: (-scores[s], s))
    r = [0] * len(scores)
    for k, s in enumerate(order):
        r[s] = k + 1
    return r


def play(cfg, model, walls: int, greedy: bool, dev: torch.device, seed: int) -> list[dict]:
    arr = ARRANGEMENTS_3
    sched = [(w * len(arr) + ai, eval_seed(cfg.eval.final_seed, w), [not x for x in pat]) for w in range(walls) for ai, pat in enumerate(arr)]
    e = cfg.env
    env = mj_py.VecEnv(rules=e.rules, num_tables=cfg.eval.tables, seed=cfg.eval.seed, threads=e.threads or cpu_threads.env_threads(), reward=e.reward,
                       max_events=e.max_events, overrides=e.overrides(), schedule=sched, record_logs=True, **x_env_kw(cfg, model))
    gen = torch.Generator(device=dev).manual_seed(seed)
    b = env.observe()
    fins = list(b["finished"])
    while not env.is_done:
        t = to_device(b, TENSOR_KEYS, dev)
        with torch.no_grad():
            o = forward(model, t, cfg.ppo.bf16, critic=False)
            if greedy:
                a = o.logits.float().argmax(-1)
            else:
                a = torch.multinomial(torch.softmax(o.logits.float(), -1), 1, generator=gen).squeeze(1)
        b = env.step(b["decision_id"], a.cpu().numpy().astype(np.int64))
        fins += b["finished"]
    assert len({f["game_id"] for f in fins}) == len(sched)
    return fins


def count(fins: list[dict]) -> dict:
    c = {side: Counter() for side in ("ai", "rulebot")}
    rank_mismatch = 0
    for f in fins:
        bots = f["bots"]
        evs = [json.loads(x) for x in f["log_jsonl"].splitlines()]
        end = next(e for e in evs if e["type"] == "game_end")
        final = list(end["scores"])
        if ranks_of(final) != list(end["ranks"]):
            rank_mismatch += 1
            continue
        rons: dict = {}
        for e in evs:
            if e["type"] == "hora" and e["actor"] != e["target"]:
                rons.setdefault((e["kyoku_idx"], e["target"]), []).append(e["deltas"])
        for (_, d), ds in rons.items():
            side = "rulebot" if bots[d] else "ai"
            cf = [final[s] - sum(x[s] for x in ds) for s in range(len(final))]
            r0, r1 = end["ranks"][d], ranks_of(cf)[d]
            k = c[side]
            k["deal_ins"] += 1
            k["points_paid"] += -sum(x[d] for x in ds)
            k["double_ron"] += len(ds) > 1
            k["rank_changed"] += r0 != r1
            k["rank_gain_sum"] += r0 - r1
            k[f"final_rank_{r0}"] += 1
            k[f"final_rank_{r0}_changed"] += r0 != r1
            k[f"change_{r0}_to_{r1}"] += r0 != r1
        for s in range(len(final)):
            c["rulebot" if bots[s] else "ai"]["seat_games"] += 1
    out: dict = {"games": len(fins), "rank_mismatch_games": rank_mismatch}
    for side, k in c.items():
        n = k["deal_ins"]
        out[side] = dict(k) | {
            "changed_share": k["rank_changed"] / n if n else None,
            "unchanged_share": 1 - k["rank_changed"] / n if n else None,
            "avg_rank_cost_per_deal_in": k["rank_gain_sum"] / n if n else None,
            "avg_rank_cost_per_game": k["rank_gain_sum"] / k["seat_games"] if k["seat_games"] else None,
            "avg_points_per_deal_in": k["points_paid"] / n if n else None,
        }
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True, help="設定（config.json）を読む実験")
    ap.add_argument("--models", required=True, help="名前=パス のカンマ区切り")
    ap.add_argument("--walls", type=int, default=0, help="0 なら eval.final_walls")
    ap.add_argument("--modes", default="greedy,sample")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    cfg = from_dict(json.loads((Path(a.run) / "config.json").read_text(encoding="utf-8")))
    walls = a.walls or cfg.eval.final_walls
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    res = json.loads(out.read_text(encoding="utf-8")) if out.exists() else {"final_seed": cfg.eval.final_seed, "walls": walls, "rows": []}
    assert res["walls"] == walls and res["final_seed"] == cfg.eval.final_seed, "out の牌山が違う"
    done = {(r["model"], r["mode"]) for r in res["rows"]}
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    for item in a.models.split(","):
        name, path = item.split("=")
        pp = Path(path)
        rd = pp.parent.parent if pp.parent.name in ("models", "ckpt", "memorial") else pp.parent
        mcfg = from_dict(json.loads((rd / "config.json").read_text(encoding="utf-8"))) if (rd / "config.json").exists() else cfg
        m = None
        for mode in a.modes.split(","):
            if (name, mode) in done:
                continue
            if m is None:
                m, _ = load_any(pp, mcfg, dims_of(probe))
                m.to(dev).eval()
            t = time.time()
            r = {"model": name, "path": path, "mode": mode, **count(play(cfg, m, walls, mode == "greedy", dev, cfg.eval.final_seed + 1))}
            r["seconds"] = round(time.time() - t, 1)
            res["rows"].append(r)
            out.write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
            print(name, mode, f"ai {r['ai']['rank_changed']}/{r['ai']['deal_ins']} = {r['ai']['changed_share']:.3f}",
                  f"rulebot {r['rulebot']['rank_changed']}/{r['rulebot']['deal_ins']} = {r['rulebot']['changed_share']:.3f}",
                  f"mismatch {r['rank_mismatch_games']} ({r['seconds']:.0f}s)", flush=True)


if __name__ == "__main__":
    main()
