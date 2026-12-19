"""CURRICULUM_V2 §11 の 3・§15.5：旧 ③ の着順の予測（mjrl.stage3 の RankNet、局の始まり → 最終の着順・pt）の点検。
旧ルールの生データ（runs/start_states_oldrule/rows.jsonl.gz、最終の着順つき）に当てて、較正と区分ごとの当たりを見る（CPU だけ）。

    （mahjong-project で）CUDA_VISIBLE_DEVICES=-1 python -X utf8 <mahjong-learn>/tools/rank_pred_audit.py --json <json> \
        --ckpt runs/s3/ckpt/u0000560.pt --ckpt runs/s3d3/ckpt/u0000450.pt

- 予測：席ごとの着順の確率 P(着順 = k)（6 通りの並びの分布から）と、天鳳の順位点（正規化）の期待値 V。比べる物：版 0（今の持ち点の順位、
  `RuleRankPredictor`）と、区切りの平均（同じ局・同じ点の区切りの本当の割合。生データの半分で作り、残りの半分で測る。上限の目安）
- 測り：席ごとの 1 着・3 着の確率の較正（10 区切りの ECE）、着順の Brier（席ごと 3 着順の和）、対数損失（6 並び）、V の偏りと二乗誤差
- 区分：局（E1〜W）、自分と 1 つ上・下の点差、本場、自分の今の順位
- 学ばせた対局と生データの対局は別（学習の見本・配信・評価の牌譜）。旧ルールのまま測るので、数は形を見るためだけ（§15.5）
"""

from __future__ import annotations

import argparse
import collections
import gzip
import json
import sys
import zlib
from pathlib import Path

import numpy as np
import torch

WIND = {"E": 0, "S": 1, "W": 2, "N": 3}
# 天鳳三麻の順位点を正規化した値（1 着・2 着・3 着の符号と比だけを見る。旧の rank_points の形 [+, 0, −]）
N = 3


def load(path: Path) -> list[dict]:
    with gzip.open(path, "rt", encoding="utf-8") as f:
        rows = [json.loads(line) for line in f]
    return [r for r in rows if r["rules_tag"].get("length") == "hanchan" and r.get("final_ranks")]


def kstates(rows):
    from mjrl.stage3 import KState

    return [KState(tuple(int(x) for x in r["scores"]), WIND[r["bakaze"]], int(r["kyoku"]), int(r["honba"]), int(r["kyotaku"]), int(r["oya"]))
            for r in rows]


def seat_rank_probs(pp: np.ndarray) -> np.ndarray:
    """6 並びの分布 → 席ごとの着順の確率 (B, 席, 着順)"""
    from mjrl.stage3 import perms

    P = np.array(perms(N))  # (6, 席) の着順（0 始まり）
    out = np.zeros((len(pp), N, N))
    for j, p in enumerate(P):
        for s in range(N):
            out[:, s, p[s]] += pp[:, j]
    return out


def ece(p: np.ndarray, y: np.ndarray, bins: int = 10) -> float:
    e = 0.0
    idx = np.minimum((p * bins).astype(int), bins - 1)
    for b in range(bins):
        m = idx == b
        if m.any():
            e += m.mean() * abs(p[m].mean() - y[m].mean())
    return float(e)


def calib_table(p: np.ndarray, y: np.ndarray, bins: int = 10) -> list[list[float]]:
    idx = np.minimum((p * bins).astype(int), bins - 1)
    return [[int((idx == b).sum()), float(p[idx == b].mean()), float(y[idx == b].mean())] for b in range(bins) if (idx == b).any()]


def metrics(pr: np.ndarray, Y: np.ndarray, perm_p: np.ndarray | None, yperm: np.ndarray, rp: np.ndarray) -> dict:
    """pr (B, 席, 着順)、Y (B, 席, 着順) の one-hot"""
    v_pred = (pr * rp).sum(-1)
    v_true = (Y * rp).sum(-1)
    out = {"n": int(len(pr)),
           "brier_rank": float(((pr - Y) ** 2).sum(-1).mean()),
           "ece_top": ece(pr[:, :, 0].ravel(), Y[:, :, 0].ravel()),
           "ece_last": ece(pr[:, :, 2].ravel(), Y[:, :, 2].ravel()),
           "v_bias": float((v_pred - v_true).mean()),
           "v_rmse": float(np.sqrt(((v_pred - v_true) ** 2).mean())),
           "exp_rank_mae": float(np.abs((pr * np.arange(1, 4)).sum(-1) - (Y * np.arange(1, 4)).sum(-1)).mean())}
    if perm_p is not None:
        out["logloss_perm"] = float(-np.log(np.clip(perm_p[np.arange(len(yperm)), yperm], 1e-9, None)).mean())
    return out


def gap_bucket(sc, s):
    """自分の点と、自分のすぐ上（上の順位）・すぐ下の人との差の小さい方（点差の近さ）"""
    o = sorted((x for j, x in enumerate(sc) if j != s), reverse=True)
    d = min(abs(sc[s] - x) for x in o)
    for e in (2000, 5000, 10000, 20000):
        if d <= e:
            return f"≤{e}"
    return ">20000"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--rows", default="runs/start_states_oldrule/rows.jsonl.gz")
    ap.add_argument("--ckpt", action="append", required=True)
    ap.add_argument("--json", required=True)
    a = ap.parse_args()
    from mjrl.stage3 import RankNet, RuleRankPredictor, NetRankPredictor, perms, rule_ranks

    rows = load(Path(a.rows))
    st = kstates(rows)
    plist = perms(N)
    ranks0 = np.array([[int(x) - 1 for x in r["final_ranks"]] for r in rows])
    yperm = np.array([plist.index(tuple(x)) for x in ranks0])
    Y = np.zeros((len(rows), N, N))
    for s in range(N):
        Y[np.arange(len(rows)), s, ranks0[:, s]] = 1
    rp = np.array([1.0, 0.0, -1.0])  # 符号と比（天鳳三麻の順位点の形）。V はこの単位
    keys = {"kyoku": [f"{r['bakaze']}{r['kyoku']}" for r in rows]}
    preds = {}
    rule = RuleRankPredictor(N).predict(st)[0]
    preds["版 0（今の持ち点の順位）"] = (seat_rank_probs(rule), rule)
    for ck in a.ckpt:
        d = torch.load(ck, map_location="cpu", weights_only=False)
        s3 = d["stage3"]
        net = RankNet(N, int(s3["hidden"]))
        net.load_state_dict(s3["net"])
        sp = int(d["config"]["stage3"]["start_points"])
        pp = np.concatenate([NetRankPredictor(net, N, sp, "x").predict(st[i : i + 20000])[0] for i in range(0, len(st), 20000)])
        preds[f"{Path(ck).parent.parent.name}@{Path(ck).stem}（版 {s3.get('last_retrain')}）"] = (seat_rank_probs(pp), pp)
    # 区切りの平均（上限の目安）：局・親からの点（5,000 区切り）・本場の区切り。game の偶奇で作る半分と測る半分
    cell = [(r["bakaze"], r["kyoku"], tuple(int(x) // 5000 for x in r["scores"]), min(int(r["honba"]), 3)) for r in rows]
    half = np.array([zlib.crc32(f"{r['src']}/{r['game_id']}".encode()) % 2 for r in rows])
    acc = collections.defaultdict(lambda: np.zeros((N, N)))
    for i in np.nonzero(half == 0)[0]:
        acc[cell[i]] += Y[i]
    emp = np.array([(acc[c] + 1.0 / 3) / (acc[c].sum(-1, keepdims=True) + 1.0) if c in acc else np.full((N, N), 1 / 3) for c in cell])
    test = half == 1
    res = {"rows": len(rows), "test_rows": int(test.sum()), "models": {}}
    for name, (pr, pp) in list(preds.items()) + [("区切りの平均（半分で作り半分で測る）", (emp, None))]:
        m = test if pp is None else np.ones(len(rows), bool)
        out = {"all": metrics(pr[m], Y[m], None if pp is None else pp[m], yperm[m], rp)}
        out["calib_top"] = calib_table(pr[m][:, :, 0].ravel(), Y[m][:, :, 0].ravel())
        out["calib_last"] = calib_table(pr[m][:, :, 2].ravel(), Y[m][:, :, 2].ravel())
        if pp is not None:
            # 測る半分だけの値も（区切りの平均と同じ行で比べる）
            out["test_half"] = metrics(pr[test], Y[test], pp[test], yperm[test], rp)
            by = collections.defaultdict(list)
            for i, k in enumerate(keys["kyoku"]):
                by[k].append(i)
            out["by_kyoku"] = {k: metrics(pr[v], Y[v], pp[v], yperm[v], rp) for k, v in by.items() if len(v) >= 300}
            # 席ごとの区分（点差の近さ・本場・今の順位）
            seat_rows = collections.defaultdict(list)
            for i, r in enumerate(rows):
                cur = rule_ranks(tuple(int(x) for x in r["scores"]))
                for s in range(N):
                    seat_rows[("gap", gap_bucket(r["scores"], s))].append((i, s))
                    seat_rows[("honba", str(min(int(r["honba"]), 4)))].append((i, s))
                    seat_rows[("now_rank", str(cur[s] + 1))].append((i, s))
                    if r["bakaze"] == "S" and int(r["kyoku"]) == 3:
                        seat_rows[("S3_gap", gap_bucket(r["scores"], s))].append((i, s))
            seg = {}
            for (kind, b), v in sorted(seat_rows.items()):
                ii = np.array([x[0] for x in v])
                ss = np.array([x[1] for x in v])
                p_ = pr[ii, ss]
                y_ = Y[ii, ss]
                seg.setdefault(kind, {})[b] = {"n": len(v), "brier_rank": float(((p_ - y_) ** 2).sum(-1).mean()),
                                               "ece_top": ece(p_[:, 0], y_[:, 0]), "ece_last": ece(p_[:, 2], y_[:, 2]),
                                               "v_bias": float(((p_ - y_) * rp).sum(-1).mean())}
            out["by_seat_segment"] = seg
        res["models"][name] = out
        print(name, json.dumps(out["all"], ensure_ascii=False), flush=True)
    Path(a.json).write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8", newline="\n")
    print("wrote", a.json)


if __name__ == "__main__":
    sys.exit(main())
