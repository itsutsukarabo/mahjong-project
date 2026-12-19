"""CURRICULUM_V2 §11 の 1(a)・2(b) の材料：旧ルールの生データ（runs/start_states_oldrule/rows.jsonl.gz）の局の始まりの状態の分布と、
広い分布の候補がそれをどれだけ覆うか、全部の行を TableState::check にかけた結果（§14 の袋を作る時）。

    （mahjong-project で）PYTHONPATH=<§14 の口のある mj_py> python -X utf8 <mahjong-learn>/tools/start_states_report.py \
        --rows runs/start_states_oldrule/rows.jsonl.gz --out <md> --json <json>

- 半荘の行（rules_tag.length = hanchan）だけを使う。席は起家（chiicha）を席 0 に回して TableState にする（§14：起家は席 0）
- 点数は「親・下家・上家」の順に並べ、5,000 点の区切りで数える（覆いの区切り）
- 覆い：その局（場風・局）の候補の分布から 200,000 個引き、生データの行が入る区切りに候補が 5 個以上（2.5e-5 以上）あれば「覆われた」。
  もう 1 つ、区切りごとの割合の重なり Σ min(p_生, p_候補)
- 学習の流れの代わり（物差し B の見積もり）：古いモデルの出どころ（s3d2d・s3d3 u100〜u250・s3 u560）の行を「前の段の始まり」、新しいモデル
  （s3d3 u300〜u450）の行を「次の段で境目に来た状態」と見て、覆いを測る
"""

from __future__ import annotations

import argparse
import collections
import gzip
import json
import sys
import time
from pathlib import Path

import numpy as np

WIND = {"E": 0, "S": 1, "W": 2, "N": 3}
TOTAL = 105_000
DEPOSIT = 1_000
BIN = 5_000
OLD_SRC = ("third_s3d2d_u450", "third_s3d3_u100", "third_s3d3_u150", "third_s3d3_u200", "third_s3d3_u250", "react_u560")
NEW_SRC = ("third_s3d3_u300", "third_s3d3_u350", "third_s3d3_u400", "third_s3d3_u450")


def load(path: Path) -> list[dict]:
    with gzip.open(path, "rt", encoding="utf-8") as f:
        rows = [json.loads(line) for line in f]
    return [r for r in rows if r["rules_tag"].get("length") == "hanchan"]


def table_state(r: dict, fix: bool) -> dict:
    """起家を席 0 に回した、§14 の starts の dict（kyoku は 1 始まり）"""
    c = int(r["chiicha"])
    sc = [int(x) for x in r["scores"]]
    if fix:
        sc = [s - int(h) for s, h in zip(sc, r["honba_surplus"])]
    rot = [sc[(i + c) % 3] for i in range(3)]
    return {"scores": rot, "bakaze": WIND[r["bakaze"]], "kyoku": int(r["kyoku"]), "honba": int(r["honba"]), "kyotaku": int(r["kyotaku"]),
            "oya": (int(r["oya"]) - c) % 3}


def check_all(rows: list[dict], fix: bool) -> dict:
    """全部の行を mj-py（§14 の口）の TableState::check にかける。同じ状態は 1 回だけ。理由は最初の言葉で数える"""
    import mj_py

    over = "[table]\nlength = 'hanchan'"
    seen: dict[tuple, str] = {}
    reasons: collections.Counter = collections.Counter()
    examples: dict[str, dict] = {}
    for r in rows:
        st = table_state(r, fix)
        key = (tuple(st["scores"]), st["bakaze"], st["kyoku"], st["honba"], st["kyotaku"], st["oya"])
        if key not in seen:
            try:
                mj_py.VecEnv(rules="tenhou-sanma", num_tables=1, seed=0, threads=1, overrides=over, start_bag=[st])
                seen[key] = "ok"
            except ValueError as e:
                msg = str(e).split(": ", 1)[1]
                kind = " ".join(w for w in msg.split() if not any(ch.isdigit() for ch in w))[:60]
                seen[key] = kind
                examples.setdefault(kind, {"state": st, "message": msg})
        reasons[seen[key]] += 1
    return {"rows": len(rows), "unique": len(seen), "by_reason": dict(reasons.most_common()), "examples": examples}


def rel_scores(r: dict) -> tuple[int, int, int]:
    """親・下家・上家の点数（今の行の持ち点のまま）"""
    o = int(r["oya"])
    return tuple(int(r["scores"][(o + i) % 3]) for i in range(3))


def bucket(v: int, edges) -> str:
    for e in edges:
        if v <= e:
            return str(e) if e == edges[0] else f"≤{e}"
    return f">{edges[-1]}"


def dist_tables(rows: list[dict]) -> dict:
    by_k = collections.defaultdict(list)
    for r in rows:
        by_k[(r["bakaze"], int(r["kyoku"]))].append(r)
    out = {}
    for k in sorted(by_k, key=lambda x: (WIND[x[0]], x[1])):
        rs = by_k[k]
        sc = np.array([sorted(r["scores"], reverse=True) for r in rs])
        top2 = sc[:, 0] - sc[:, 1]
        sec3 = sc[:, 1] - sc[:, 2]
        oya_rank = [sorted(r["scores"], reverse=True).index(r["scores"][int(r["oya"])]) + 1 for r in rs]
        out[f"{k[0]}{k[1]}"] = {
            "rows": len(rs),
            "honba": dict(collections.Counter(min(int(r["honba"]), 4) for r in rs)),
            "kyotaku": dict(collections.Counter(min(int(r["kyotaku"]), 3) for r in rs)),
            "top_minus_2nd_pct": np.percentile(top2, [10, 25, 50, 75, 90]).round().tolist(),
            "2nd_minus_3rd_pct": np.percentile(sec3, [10, 25, 50, 75, 90]).round().tolist(),
            "top_minus_last_pct": np.percentile(sc[:, 0] - sc[:, 2], [10, 50, 90, 99]).round().tolist(),
            "last_score_pct": np.percentile(sc[:, 2], [1, 10, 50]).round().tolist(),
            "oya_rank": dict(collections.Counter(oya_rank)),
            "surplus_max_mean": float(np.mean([max(abs(int(x)) for x in r["honba_surplus"]) for r in rs])),
        }
    return out


# ---- 広い分布の候補（その局の始まりを n 個引く。点数は親・下家・上家の順、合計 = 105,000 − 供託 × 1,000、100 点単位）


def draw_honba_kyotaku(rng, n):
    honba = rng.geometric(0.5, n) - 1  # 0 本場 50%・1 本場 25%・…
    honba = np.minimum(honba, 6)
    kyotaku = rng.choice([0, 1, 2], n, p=[0.75, 0.18, 0.07])
    return honba, kyotaku


def simplex(rng, n, alpha: float):
    """Dirichlet(alpha, alpha, alpha) で合計を分ける（alpha 1 は一様）。0 点未満は出ない"""
    honba, kyo = draw_honba_kyotaku(rng, n)
    tot = (TOTAL - kyo * DEPOSIT) // 100
    w = rng.dirichlet([alpha] * 3, n)
    s = np.floor(w * tot[:, None]).astype(np.int64)
    s[:, 0] += tot - s.sum(1)
    return s * 100, honba, kyo


def jitter(rng, n, raw_sc: np.ndarray, raw_hk: np.ndarray, sigma: float):
    """生データの行を 1 つ選び、合計を保つ点の移し（席の組ごとに N(0, sigma)）を足す。0 点未満は引き直す"""
    out = np.empty((n, 3), np.int64)
    hk = np.empty((n, 2), np.int64)
    filled = 0
    while filled < n:
        m = (n - filled) * 2
        i = rng.integers(0, len(raw_sc), m)
        d = rng.normal(0, sigma, (m, 3))
        moves = np.stack([d[:, 0] - d[:, 2], d[:, 1] - d[:, 0], d[:, 2] - d[:, 1]], 1)
        s = raw_sc[i] + (np.round(moves / 100) * 100).astype(np.int64)
        ok = (s >= 0).all(1)
        take = np.nonzero(ok)[0][: n - filled]
        out[filled : filled + len(take)] = s[take]
        hk[filled : filled + len(take)] = raw_hk[i[take]]
        filled += len(take)
    return out, hk[:, 0], hk[:, 1]


CANDIDATES = {
    "W1 一様（Dirichlet 1）": lambda rng, n, sc, hk: simplex(rng, n, 1.0),
    "W2 均等寄り（Dirichlet 4）": lambda rng, n, sc, hk: simplex(rng, n, 4.0),
    "W3 生データ＋揺さぶり（σ 8,000）": lambda rng, n, sc, hk: jitter(rng, n, sc, hk, 8000.0),
}


def cells(sc: np.ndarray, honba: np.ndarray | None = None, kyo: np.ndarray | None = None) -> np.ndarray:
    b = np.clip(sc // BIN, 0, 30)
    key = b[:, 0] * 10_000 + b[:, 1] * 100 + b[:, 2]
    if honba is not None:
        key = key * 100 + np.minimum(honba, 3) * 10 + np.minimum(kyo, 2)
    return key


def coverage(raw_keys: np.ndarray, cand_keys: np.ndarray, min_count: int = 5) -> tuple[float, float]:
    ck, cc = np.unique(cand_keys, return_counts=True)
    dense = set(ck[cc >= min_count].tolist())
    cov = float(np.mean([k in dense for k in raw_keys.tolist()]))
    rk, rc = np.unique(raw_keys, return_counts=True)
    pr = dict(zip(rk.tolist(), (rc / rc.sum()).tolist()))
    pc = dict(zip(ck.tolist(), (cc / cc.sum()).tolist()))
    overlap = float(sum(min(p, pc.get(k, 0.0)) for k, p in pr.items()))
    return cov, overlap


def arrays(rs: list[dict]):
    sc = np.array([rel_scores(r) for r in rs], np.int64)
    hk = np.array([[int(r["honba"]), int(r["kyotaku"])] for r in rs], np.int64)
    return sc, hk


def coverage_tables(rows: list[dict], n: int, seed: int) -> dict:
    rng = np.random.default_rng(seed)
    by_k = collections.defaultdict(list)
    for r in rows:
        by_k[(r["bakaze"], int(r["kyoku"]))].append(r)
    out = {}
    for k in sorted(by_k, key=lambda x: (WIND[x[0]], x[1])):
        rs = by_k[k]
        if len(rs) < 500:
            continue
        sc, hk = arrays(rs)
        res = {"rows": len(rs)}
        for name, fn in CANDIDATES.items():
            csc, ch, ckk = fn(rng, n, sc, hk)
            c3, o3 = coverage(cells(sc), cells(csc))
            c5, o5 = coverage(cells(sc, hk[:, 0], hk[:, 1]), cells(csc, ch, ckk))
            res[name] = {"cov_scores": c3, "overlap_scores": o3, "cov_full": c5, "overlap_full": o5}
        out[f"{k[0]}{k[1]}"] = res
    return out


def drift_tables(rows: list[dict], n: int, seed: int) -> dict:
    """物差し B の見積もり：古いモデルの行（＋広い分布を 30% 混ぜた物）を前の段の始まり、新しいモデルの行を境目に来た状態と見る"""
    rng = np.random.default_rng(seed)
    out = {}
    for k in (("S", 1), ("S", 2), ("S", 3), ("E", 2), ("E", 3)):
        old = [r for r in rows if r["src"] in OLD_SRC and (r["bakaze"], int(r["kyoku"])) == k]
        new = [r for r in rows if r["src"] in NEW_SRC and (r["bakaze"], int(r["kyoku"])) == k]
        osc, ohk = arrays(old)
        nsc, nhk = arrays(new)
        res = {"old_rows": len(old), "new_rows": len(new)}
        # 生データだけ（古い行から n 個を引き直す）
        i = rng.integers(0, len(osc), n)
        res["生データだけ"] = {"cov_scores": coverage(cells(nsc), cells(osc[i]))[0],
                           "cov_full": coverage(cells(nsc, nhk[:, 0], nhk[:, 1]), cells(osc[i], ohk[i, 0], ohk[i, 1]))[0]}
        for name, fn in CANDIDATES.items():
            m = int(n * 0.3)
            csc, ch, ckk = fn(rng, m, osc, ohk)
            j = rng.integers(0, len(osc), n - m)
            msc = np.concatenate([osc[j], csc])
            mh = np.concatenate([ohk[j, 0], ch])
            mk = np.concatenate([ohk[j, 1], ckk])
            res[f"生 70% ＋ {name} 30%"] = {"cov_scores": coverage(cells(nsc), cells(msc))[0],
                                          "cov_full": coverage(cells(nsc, nhk[:, 0], nhk[:, 1]), cells(msc, mh, mk))[0]}
        out[f"{k[0]}{k[1]}"] = res
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--rows", default="runs/start_states_oldrule/rows.jsonl.gz")
    ap.add_argument("--json", required=True)
    ap.add_argument("--samples", type=int, default=200_000)
    ap.add_argument("--seed", type=int, default=20261219)
    ap.add_argument("--skip-check", action="store_true")
    a = ap.parse_args()
    t0 = time.time()
    rows = load(Path(a.rows))
    res = {"rows": len(rows), "games": len({(r["src"], r["game_id"]) for r in rows}),
           "chiicha": dict(collections.Counter(int(r["chiicha"]) for r in rows)),
           "sources": dict(collections.Counter(r["src"] for r in rows))}
    res["dist"] = dist_tables(rows)
    res["coverage"] = coverage_tables(rows, a.samples, a.seed)
    res["drift"] = drift_tables(rows, a.samples, a.seed + 1)
    print(f"dist/coverage done {time.time() - t0:.0f}s", flush=True)
    if not a.skip_check:
        res["check_raw"] = check_all(rows, fix=False)
        print(f"check raw done {time.time() - t0:.0f}s", flush=True)
        res["check_fixed"] = check_all(rows, fix=True)
        print(f"check fixed done {time.time() - t0:.0f}s", flush=True)
    Path(a.json).write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8", newline="\n")
    print("wrote", a.json, f"{time.time() - t0:.0f}s")


if __name__ == "__main__":
    sys.exit(main())
