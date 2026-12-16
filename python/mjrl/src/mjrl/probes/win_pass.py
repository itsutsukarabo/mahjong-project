"""オーラス・延長戦の和了できる判断で、和了と見送りを打ち比べる（オーナー 2026-12-16、本 3 の前の確かめ。STAGE3_PLAN §11.2）。

場面：driver（最大確率で自己対戦）の、局の始まりに 1 位でない席の、和了できて和了以外の手もある判断の全部（割合で選ばない。`random_regret.play`）。
候補：driver の確率が一番高い和了の手と、和了以外で一番高い手（ロンなら見送り、ツモなら打牌など）。局の終わりまで --reps 回、同じ山・同じ乱数で driver が確率どおりに打つ。
値：その席に抽選されたプリセットの順位点の報酬（正規化、1 位 − 最下位 ＝ 2。`common.branch_value`：半荘が終われば最終の報酬、続けば V(次の局の始まり)）。
分けて数える：和了で半荘が終わる（全部の繰り返しで終わる ends・全部続く continues・裏ドラで変わる mixed）× 和了した後の順位 × 局の始まりの順位 × 着順を上げるのに要る打点。
--models の各モデルには同じ場面の観測だけを見せ、和了以外を選ぶ確率を記録する（見送りが学習で試されるか）。count は判断の種類ごとの数（recheck が拾う割合の計算）。
注意：見送った後の打ち方は driver のもの。driver は見送った後にまた安い和了をするので、見送りの得は、見送りを生かせる打ち手の得より小さく出うる。

  python -m mjrl.probes.win_pass run --run runs/s3 --ckpt runs/s3/ckpt/u0000560.pt --games 1500 --models s3d1=runs/s3d1:runs/s3d1/models/snap_u0000300.pt --out DIR
  python -m mjrl.probes.win_pass summary DIR
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np

from ..stage3 import rule_ranks
from .common import load, mean_ci, policy
from .comeback_q1 import group_of, required, scene_tier
from .random_regret import ORDER, WIN, blocks, play, write

N = 3


def pair(p: np.ndarray, legal: np.ndarray) -> list[int]:
    """（一番確率の高い和了の手, 和了以外で一番確率の高い手）。どちらかがなければ空"""
    w, o = [int(x) for x in legal if WIN[x]], [int(x) for x in legal if not WIN[x]]
    return [max(w, key=lambda x: p[x]), max(o, key=lambda x: p[x])] if w and o else []


def run(a) -> None:
    import torch

    from ..stream_gen import load_ranker

    torch.set_num_threads(a.threads)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    meta = {"run": a.run, "ckpt": a.ckpt, "seed": a.seed, "games": a.games, "reps": a.reps, "block": a.block, "models": a.models}
    mp = out / "set.json"
    assert not mp.exists() or json.loads(mp.read_text(encoding="utf-8")) == meta, "同じフォルダに別の設定の場面がある"
    write(mp, meta)
    cfg, driver, _, _ = load(Path(a.run), Path(a.ckpt))
    ranker = load_ranker(Path(a.ckpt), cfg, N)
    others = {}
    for x in a.models:
        name, rest = x.split("=")
        r, c = rest.split(":", 1)
        others[name] = load(Path(r), Path(c))[1]
    rules, ov = cfg.env.rules, cfg.env.overrides()
    frac = {k: float(k == "win") for k in (*(k for k, _ in ORDER), "other")}
    for bi, gs in enumerate(blocks(a.games, a.block)):
        p = out / f"scenes_{bi:04d}.json"
        if p.exists():
            continue
        t0, info, ends, count = time.time(), {}, {}, {}

        def want(sid, row, legal, act, pr):
            seat = int(sid.split("-")[3])
            si = [int(x) for x in row["kyoku_start_info"][0]]
            sc = tuple(int(x) for x in row["kyoku_start_scores"][0][:N])
            grp, r0 = group_of(si[0], si[1]), rule_ranks(sc)[seat]
            c = pair(pr, legal)
            if grp is None or r0 == 0 or not c:
                return []
            oya = si[4]
            q = {"driver": pr, **{n: policy(m, row)[0][0] for n, m in others.items()}}
            info[sid] = {"group": grp, "rank_start": r0 + 1, "oya": seat == oya, "start_scores": sc, "start_info": si, "act": act,
                         "tier": scene_tier(required(rules, ov, sc, oya, si[2], si[3], seat)),
                         "p_not_win": {n: float(x[legal][~WIN[legal]].sum()) for n, x in q.items()}}
            ends[sid] = [[None] * a.reps for _ in c]
            return c

        def on_end(sid, cand, rep, f):
            rec, seat = f["kyoku_end"], int(sid.split("-")[3])
            ends[sid][cand][rep] = [bool(rec["game_over"]), rule_ranks(tuple(int(x) for x in rec["scores_after"][:N]))[seat] + 1]

        r = play(driver, cfg, ranker, gs, a.seed, frac, a.reps, a.env_threads, want, count=count, on_end=on_end)
        write(p, {"count": count, "scenes": {k: {**info[k], **r[k], "end": ends[k]} for k in r}})
        print(f"block {bi} scenes {len(r)} {time.time() - t0:.0f}s", flush=True)


def group(s: dict) -> str:
    """和了の枝の結果で分ける：半荘が終わるか × 和了した後の順位（繰り返しで変わるときは mixed）"""
    over, rank = {e[0] for e in s["end"][0]}, {e[1] for e in s["end"][0]}
    how = "mixed" if len(over) > 1 else ("ends" if over == {True} else "continues")
    return f"{how}|rank{rank.pop() if len(rank) == 1 else '_mixed'}"


def gain(s: dict) -> float:
    """見送りの得 ＝ 見送りの値 − 和了の値（同じ繰り返しの対の差の平均）"""
    v = np.array(s["val"], float)
    return float((v[1] - v[0]).mean())


def summarize(S: dict[str, dict], count: dict[str, int], games: int) -> dict:
    out: dict = {"games": games, "scenes": len(S), "decisions": count}
    g: dict[str, list[dict]] = {}
    for s in S.values():
        k = f"start{s['rank_start']}|{group(s)}"
        cheap = "same_rank" if all(e[1] == s["rank_start"] for e in s["end"][0]) else "other_rank"
        for key in (k, f"{k}|{cheap}|{'oya' if s['oya'] else 'ko'}", f"{k}|{s['tier']}"):
            g.setdefault(key, []).append(s)
    for k, ss in sorted(g.items()):
        x = np.array([gain(s) for s in ss])
        e = np.array([[y[1] for y in s["end"][1]] for s in ss])
        out[k] = {"n": len(ss), "per_1000_games": round(1000 * len(ss) / games, 1), "pass_gain": mean_ci(x),
                  "share_positive": round(float((x > 0).mean()), 4), "win_value": round(float(np.mean([np.mean(s["val"][0]) for s in ss])), 4),
                  "after_pass": {"won_again": round(float(np.mean([np.mean(s["win"][1]) for s in ss])), 4),
                                 "deal_in": round(float(np.mean([np.mean(s["deal_in"][1]) for s in ss])), 4),
                                 "rank": {r: round(float((e == r).mean()), 4) for r in (1, 2, 3)}},
                  "p_not_win": {m: {"mean": float(np.mean([s["p_not_win"][m] for s in ss])), "median": float(np.median([s["p_not_win"][m] for s in ss])),
                                    "max": float(np.max([s["p_not_win"][m] for s in ss]))} for m in ss[0]["p_not_win"]}}
    return out


def read(d: Path) -> tuple[dict[str, dict], dict[str, int], int]:
    meta = json.loads((d / "set.json").read_text(encoding="utf-8"))
    S, count, games = {}, {}, 0
    for bi, gs in enumerate(blocks(meta["games"], meta["block"])):
        p = d / f"scenes_{bi:04d}.json"
        if not p.exists():
            continue
        o = json.loads(p.read_text(encoding="utf-8"))
        assert not S.keys() & o["scenes"].keys()
        S |= o["scenes"]
        games += len(gs)
        for k, v in o["count"].items():
            count[k] = count.get(k, 0) + v
    return S, count, games


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--run", required=True)
    r.add_argument("--ckpt", required=True)
    r.add_argument("--models", nargs="*", default=[], help="名前=実験のフォルダ:重み")
    r.add_argument("--games", type=int, default=1500)
    r.add_argument("--reps", type=int, default=32)
    r.add_argument("--seed", type=int, default=20261217)
    r.add_argument("--block", type=int, default=50)
    r.add_argument("--threads", type=int, default=3)
    r.add_argument("--env-threads", type=int, default=1)
    r.add_argument("--out", required=True)
    s = sub.add_parser("summary")
    s.add_argument("dir")
    a = ap.parse_args()
    if a.cmd == "run":
        run(a)
    else:
        print(json.dumps(summarize(*read(Path(a.dir))), ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
