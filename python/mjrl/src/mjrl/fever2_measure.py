"""フィーバーの② を始める前に測るもの（CURRICULUM_V2 §17.7 の 2・§17.8.4、オーナー 2026-12-23）。フィーバーの① が終わった後に回す。GPU は評価と同じ程度。

1. `r1`：割る数（score_scale）の案 R1（FEVER_RULES_PLAN §4.4）の材料。フィーバーの① の最良のモデル（3 席とも）の自己対戦（1 局戦、最大確率）で、
   和了した局のレーキの後の点の差（局の終わりの持ち点 − 始め、mj-bots の score_delta）の分布の表。区分ごとの数・平均・中央値・上の端（p90・p99・最大）。
   区分：和了者（全部・ツモ・ロン・1 回・2 回以上〔フィーバーで続けて〕）、放銃者、ツモの払い、流局（聴牌・ノーテン）、全部の席の絶対値
2. `combos`：§17.8.4 の表（柱 2 の点の数 6・8・10 × 相手ごとの牌山の数 2,000・4,000 × ε ＝ sd × 0.02・0.03・0.05 の、傾きの区間の幅と評価の時間）。
   候補（フィーバーの① の最良）を、相手（① の snap など）と RuleBot に、柱 2 と同じ 1 対 1・6 通りの席・最大確率で打たせ、牌山ごとの差の sd を測る。
   点の値は割る前の点（score_scale ＝ 1）。sd・ε・区間の幅は同じ倍率で縮むので、割る数が決まったらその値で割ればよい。
   `--cand2` を渡すと、2 つの候補の同じ牌山での差の相関 ρ を測る（傾きの式に入る。③ の柱 2 の区間の幅は ρ ≈ 0 でよく合う）

傾きの区間の幅（評価の点が p2_every 更新ずつ k 点、pillars.slope_boot と同じ span 更新あたり）：
  牌山 w の傾き ＝ span × Σ xc_i y_iw ÷ Sxx（Sxx ＝ Σ xc_i²）。y_iw ＝ c_w ＋ e_iw（牌山に共通の分 c_w は Σ xc_i ＝ 0 で消える）とすると
  Var ＝ span² σ²(1 − ρ) ÷ Sxx、平均の傾きの se ＝ span σ √((1 − ρ) ÷ Sxx) ÷ √W、95% の半幅 ＝ 1.96 se。
  σ は 4 つの相手の平均の線（self_avg）の牌山 1 つあたりの sd。本当の傾きが 0 の時に止まる見込み ＝ Φ(ε ÷ se − 1.96)

使い方（フィーバーの① の後。runs/fever1 の config.json を読み、報酬だけ f2・score_scale 1 に替える）：
  python -m mjrl.fever2_measure r1 --run runs/fever1 --model runs/fever1/best.pt --games 6000 --out runs/fever1/fever2_r1.json
  python -m mjrl.fever2_measure combos --run runs/fever1 --cand runs/fever1/best.pt --cand2 runs/fever1/models/snap_u0000200.pt \
      --opp f1_u150=runs/fever1/models/snap_u0000150.pt --opp f1_u100=... --walls 1000 --out runs/fever1/fever2_combos.json
"""

from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path

import numpy as np
import torch

from . import pillars
from .config import Config, from_dict
from .evaluate import eval_seed, load_model
from .rollout import TENSOR_KEYS, to_device

POINTS = (6, 8, 10)
WALLS = (2000, 4000)
EPS_FACTORS = (0.02, 0.03, 0.05)
R1_SEED = 70_900_001  # 柱の名前空間（40〜65_900_001）と重ならない


def f2_config(run: Path, tables: int | None = None) -> Config:
    """フィーバーの① の設定（runs/<run>/config.json）の、報酬だけを f2（割る前の点：score_scale 1）にしたもの"""
    d = json.loads((run / "config.json").read_text(encoding="utf-8"))
    d["reward"].update(stage="f2", score_scale=1.0, shanten_coef=0.0)
    cfg = from_dict(d)
    if tables:
        cfg.eval.tables = tables
    return cfg


def quantiles(v) -> dict:
    a = np.asarray(v, dtype=np.float64)
    if a.size == 0:
        return {"n": 0}
    return {"n": int(a.size), "mean": float(a.mean()), "median": float(np.median(a)), "p10": float(np.quantile(a, 0.1)),
            "p90": float(np.quantile(a, 0.9)), "p99": float(np.quantile(a, 0.99)), "min": float(a.min()), "max": float(a.max())}


def r1_table(fins: list[dict]) -> dict:
    """終わった 1 局戦の list → 区分ごとのレーキの後の点の差の分布"""
    cats: dict[str, list[float]] = {k: [] for k in ("winner", "winner_tsumo", "winner_ron", "winner_1", "winner_2plus", "deal_in", "tsumo_payer",
                                                     "draw_tenpai", "draw_noten", "abs_all")}
    rake_total = 0
    for f in fins:
        st = f["stats"]
        d = st["score_delta"]
        rake_total += -int(sum(d))
        win = [s for s in range(3) if st["hora"][s] > 0]
        for s in range(3):
            cats["abs_all"].append(abs(d[s]))
            if st["hora"][s] > 0:
                cats["winner"].append(d[s])
                cats["winner_1" if st["hora"][s] == 1 else "winner_2plus"].append(d[s])
                cats["winner_tsumo" if st["tsumo"][s] > 0 else "winner_ron"].append(d[s])
            elif st["deal_in"][s] > 0:
                cats["deal_in"].append(d[s])
            elif win and any(st["tsumo"][w] > 0 for w in win):
                cats["tsumo_payer"].append(d[s])
            elif not win and st["exhaustive"][s] > 0:
                cats["draw_tenpai" if st["exhaustive_tenpai"][s] > 0 else "draw_noten"].append(d[s])
    return {"games": len(fins), "rake_total": rake_total, "categories": {k: quantiles(v) for k, v in cats.items()}}


def play_self(cfg: Config, model, games: int, base: int, dev) -> list[dict]:
    """3 席とも同じモデル、最大確率、1 局戦（牌山は eval_seed(base, i)）"""
    sched = [(i, eval_seed(base, i), [False] * 3) for i in range(games)]
    env = pillars._env(cfg, sched, [model])
    fins: list[dict] = []
    b = env.observe()
    fins += b["finished"]
    while not env.is_done:
        t = to_device(b, TENSOR_KEYS, dev)
        with torch.no_grad():
            actions = pillars._greedy(model, t, np.arange(len(b["game_id"])), cfg, dev)
        b = env.step(b["decision_id"], actions.astype(np.int64))
        fins += b["finished"]
    assert len({f["game_id"] for f in fins}) == games
    return fins


def slope_halfwidth(sd: float, rho: float, k: int, walls: int, every: int, span: int) -> float:
    xc = (np.arange(k) - (k - 1) / 2) * every
    sxx = float((xc**2).sum())
    return 1.96 * span * sd * math.sqrt(max(1.0 - rho, 0.0) / sxx) / math.sqrt(walls)


def combos_table(sd_self: float, sd_opp: float, rho: float, sec_per_wall_all: float, every: int, span: int) -> list[dict]:
    """§17.8.4 の表。sd_opp（相手ごとの sd の平均）で ε を決め、sd_self（4 つの平均の線の sd）で区間の幅を出す"""
    out = []
    for k in POINTS:
        for w in WALLS:
            hw = slope_halfwidth(sd_self, rho, k, w, every, span)
            se = hw / 1.96
            for fct in EPS_FACTORS:
                eps = fct * sd_opp
                out.append({"points": k, "walls": w, "eps_factor": fct, "eps": eps, "halfwidth": hw,
                            "p_stop_if_flat": 0.5 * (1 + math.erf((eps / se - 1.96) / math.sqrt(2))),
                            "first_decision_update": k * every, "eval_seconds": sec_per_wall_all * w})
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("r1")
    a.add_argument("--run", required=True)
    a.add_argument("--model", required=True)
    a.add_argument("--games", type=int, default=6000)
    a.add_argument("--tables", type=int, default=512)
    a.add_argument("--out", required=True)
    c = sub.add_parser("combos")
    c.add_argument("--run", required=True)
    c.add_argument("--cand", required=True)
    c.add_argument("--cand2", default="")
    c.add_argument("--opp", action="append", default=[], help="名前=モデルのファイル（柱 2 の過去の自分の相手）")
    c.add_argument("--walls", type=int, default=1000)
    c.add_argument("--tables", type=int, default=512)
    c.add_argument("--every", type=int, default=50)
    c.add_argument("--span", type=int, default=200)
    c.add_argument("--out", required=True)
    args = ap.parse_args()
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    cfg = f2_config(Path(args.run), args.tables)
    t0 = time.time()
    if args.cmd == "r1":
        m = load_model(Path(args.model), dev)
        fins = play_self(cfg, m, args.games, R1_SEED, dev)
        out = {"model": args.model, "mode": "greedy", "seed_base": R1_SEED, **r1_table(fins), "seconds": time.time() - t0}
    else:
        cand = load_model(Path(args.cand), dev)
        base = R1_SEED + 1
        per, secs, diffs = {}, {}, {}
        for spec in args.opp + ["rulebot"]:
            name, path = (spec.split("=", 1) + [None])[:2] if spec != "rulebot" else ("rulebot", None)
            opp = load_model(Path(path), dev) if path else None
            t1 = time.time()
            aw, bw = pillars.play_h2h(cfg, cand, opp, base, args.walls, dev)
            secs[name] = (time.time() - t1) / args.walls
            d = aw - bw
            diffs[name] = d
            per[name] = {"diff": float(d.mean()), "sd_per_wall": float(d.std(ddof=1)), "sec_per_wall": secs[name]}
        selfs = [n for n in diffs if n != "rulebot"]
        sd_opp = float(np.mean([per[n]["sd_per_wall"] for n in selfs])) if selfs else float("nan")
        sd_self = float(np.mean([diffs[n] for n in selfs], axis=0).std(ddof=1)) if selfs else float("nan")
        rho = 0.0
        if args.cand2 and selfs:
            c2 = load_model(Path(args.cand2), dev)
            o = load_model(Path(args.opp[0].split("=", 1)[1]), dev)
            a2, b2 = pillars.play_h2h(cfg, c2, o, base, args.walls, dev)
            rho = float(np.corrcoef(diffs[selfs[0]], a2 - b2)[0, 1])
        out = {"cand": args.cand, "cand2": args.cand2, "walls_measured": args.walls, "opponents": per, "sd_opp_mean": sd_opp, "sd_self_avg": sd_self,
               "rho": rho, "sec_per_wall_all_opponents": float(sum(secs.values())), "every": args.every, "span": args.span,
               "table": combos_table(sd_self, sd_opp, rho, float(sum(secs.values())), args.every, args.span), "seconds": time.time() - t0,
               "note": "points before score_scale (score_scale = 1); divide sd, eps and halfwidth by the decided score_scale"}
    Path(args.out).write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({k: v for k, v in out.items() if k != "table"}, ensure_ascii=False)[:2000])


if __name__ == "__main__":
    main()
