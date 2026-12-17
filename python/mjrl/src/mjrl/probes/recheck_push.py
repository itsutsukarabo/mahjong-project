"""recheck の押しの大きさを、固定の場面の組（random_regret の v2）で見積もる（STAGE3_PLAN §13.2。CPU、学習は変えない）。
学習と同じ関数（recheck_train の info_target・kind_answer・kind_vars）に、場面の前半 16 回の値と、測るモデルの確率を入れる。

    python -X utf8 -m mjrl.probes.recheck_push --set runs/random_regret/v2 --choice s3d3_u300 --config runs/s3d3/config.json --sigma 0.1935677

押しは、候補の中の確率の動き 0.5 × Σ|強さ × 動き| × rows_per_minibatch（学習の stats の push と同じ単位）。1 行目は strength = "info"、2 行目は "kind"。
"kind" の v はこの組の判断の平均（寄せなし）と、学習の始め（寄せの先だけ）の 2 通り
"""

from __future__ import annotations

import argparse
import glob
import json
from pathlib import Path

import numpy as np

from ..config import from_dict
from ..recheck_train import STRATA, info_target, kind_answer, kind_vars


def load(pat: str) -> dict:
    out: dict = {}
    for f in sorted(glob.glob(pat)):
        out |= json.loads(Path(f).read_text(encoding="utf-8"))
    return out


def pushes(scenes: dict, choice: dict, rc, minibatch: int, sigma: float, reps: int = 16) -> dict:
    """場面ごとの (種類, info の押し・K, A² の平均, kind の動きの大きさ)"""
    rows = []
    rep = max(rc.rows_per_minibatch, 1)
    for k, d in scenes.items():
        pl = choice[k]["p"]
        p = np.array([pl[d["legal"].index(a)] for a in d["acts"]], float)
        if p.sum() <= 0 or len(p) < 2:
            continue
        p = p / p.sum()
        v = np.array(d["val"], float)[:, :reps]
        i = info_target(p, v, rc, (rc.var_prior_d0, rc.var_prior_s0), (rc.sel_prior_d0, rc.sel_prior_s0), minibatch)
        a = 0.5 * np.abs(sigma * i["unit_lift"] * (i["pl"] - p) + sigma * i["unit_tilt"] * (i["q"] - i["pl"])).sum() * rep
        q, tau, e2 = kind_answer(p, v)
        rows.append((d["kind"], a, sigma**2 / i["var_a"], e2, 0.5 * np.abs(q - p).sum() * tau * sigma / minibatch * rep))
    return {"kind": np.array([r[0] for r in rows]), **{n: np.array([r[j] for r in rows]) for j, n in enumerate(("info", "k_info", "e2", "unit"), 1)}}


def summary(x: np.ndarray) -> dict:
    return {"mean": round(float(x.mean()), 4), "p99": round(float(np.quantile(x, 0.99)), 3), "max": round(float(x.max()), 3)}


def report(r: dict, sigma: float, v0: float, n0: float) -> dict:
    names = sorted(set(r["kind"]))
    ki = np.array([names.index(k) for k in r["kind"]])
    raw = kind_vars(ki, r["e2"], v0, 1e-9, len(names))
    used = kind_vars(ki, r["e2"], v0, n0, len(names))
    out = {"decisions": len(ki), "e2_all": float(r["e2"].mean()), "push_info": summary(r["info"]), "push_kind": summary(r["unit"] / raw[ki]),
           "push_kind_shrunk": summary(r["unit"] / used[ki]), "push_kind_at_start": summary(r["unit"] / v0), "by_kind": {}}
    for j, n in enumerate(names):
        m = ki == j
        out["by_kind"][n] = {"n": int(m.sum()), "K_info_median": round(float(np.median(r["k_info"][m])), 1), "K_info_max": round(float(r["k_info"][m].max()), 1),
                             "K_kind": round(sigma**2 / float(raw[j]), 2), "K_kind_shrunk": round(sigma**2 / float(used[j]), 2),
                             "push_info": summary(r["info"][m]), "push_kind": summary((r["unit"] / raw[ki])[m])}
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--set", required=True)
    ap.add_argument("--choice", required=True, help="測るモデルの確率（choice_<名前>_*.json）")
    ap.add_argument("--config", required=True, help="実験の config.json（recheck の設定とミニバッチの大きさ）")
    ap.add_argument("--sigma", type=float, required=True, help="利得の標準偏差 σ_adv")
    a = ap.parse_args()
    cfg = from_dict(json.loads(Path(a.config).read_text(encoding="utf-8")))
    r = pushes(load(f"{a.set}/scenes_*.json"), load(f"{a.set}/choice_{a.choice}_[0-9]*.json"), cfg.recheck, cfg.ppo.minibatch, a.sigma)
    out = report(r, a.sigma, cfg.recheck.kind_var0, cfg.recheck.kind_prior_n)
    by = out.pop("by_kind")
    for k, v in out.items():
        print(k, v)
    for k in sorted(by, key=lambda x: (STRATA.index(x) if x in STRATA else 99)):
        print(" ", k, by[k])


if __name__ == "__main__":
    main()
