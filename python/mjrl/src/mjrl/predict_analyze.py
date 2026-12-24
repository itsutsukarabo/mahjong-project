"""作業 17 の 1〜3：D-100 の予測の頭の当たり具合を調べる（学習済みの頭 `heads.pt`、学習に使っていない牌山の自己対戦）。

uv run python -m mjrl.predict_analyze --run runs/s1a3 --model runs/s1a3/best.pt --heads runs/predict/s1a3_u150/heads.pt --games 4000 --out runs/predict/s1a3_u150/analyze

1. 放銃の予測の言いすぎ：実際に切った牌について、答え（その時点で他家がロンできたか）と実際（その場でロンされたか）の食い違い
   （ロンできたのにロンされなかった＝見逃し・ロンを選ばなかった割合）、選ばれ方の偏り（切った人のシャンテン数ごと）、
   直し方の案（実際の結果に合わせた較正の層：Platt の当てはめを半分で作り、残りの半分で較正の表）
2. 点数の移動の予測の区切りごとの較正（自分・他家それぞれ、和了した人ごとの予測は実際に和了した人について）。
   運のぶれ：同じ局面・同じ行動を混ぜ直しで何度も打ったとき（枝分かれ、繰り返し `--reps`）の結果のばらつきが、全体のばらつきに占める割合
   （予測で説明できない部分の下限の目安）
3. 槓の判断の「誰が和了するか」の較正誤差：同じ数の打牌の行をでたらめに取ったときの較正誤差の分布と比べる（数の少なさで説明できるか）
"""

from __future__ import annotations

import argparse
import json
from collections import defaultdict
from pathlib import Path

import mj_py
import numpy as np
import torch

from .config import from_dict
from .diagnose import load_any
from .model import dims_of
from .predict import PredictHeads, calib_table, discard_kind, ece
from .predict_train import attach_outcomes, play_chunk


def predict_rows(heads, model, r, dev):
    """選んだ行動について：放銃の確率・和了する人の確率・全員の点数の移動・和了した人ごとの点数の移動"""
    out = defaultdict(list)
    n = len(r["action"])
    with torch.no_grad():
        for s in range(0, n, 4096):
            idx = np.arange(s, min(n, s + 4096))
            h = r["h"][idx].to(dev).float()
            a = heads.stage_a(model, h)
            b = heads.stage_b(h, a, r["cand_x"][idx].to(dev), torch.arange(len(idx), device=dev), torch.from_numpy(r["action"][idx]).to(dev))
            out["deal"].append(torch.sigmoid(b["deal_in"]).cpu().numpy())
            out["deal_logit"].append(b["deal_in"].cpu().numpy())
            out["winner"].append(torch.softmax(b["winner"], -1).cpu().numpy())
            out["delta"].append(b["delta"].cpu().numpy() * float(getattr(model, "delta_scale", 10000.0)))
            out["dgw"].append(b["delta_given_winner"].cpu().numpy() * float(getattr(model, "delta_scale", 10000.0)))
    return {k: np.concatenate(v) for k, v in out.items()}


def binned(pred: np.ndarray, actual: np.ndarray, q: int = 10) -> list[dict]:
    """予測を区切り（分位）、区切りごとに予測の平均と実際の平均"""
    if len(pred) == 0:
        return []
    edges = np.unique(np.quantile(pred, np.linspace(0, 1, q + 1)))
    b = np.clip(np.searchsorted(edges, pred, side="right") - 1, 0, len(edges) - 2)
    return [{"n": int((b == i).sum()), "pred_mean": float(pred[b == i].mean()), "actual_mean": float(actual[b == i].mean()),
             "actual_se": float(actual[b == i].std(ddof=1) / np.sqrt((b == i).sum())) if (b == i).sum() > 1 else None}
            for i in range(len(edges) - 1) if (b == i).any()]


def logistic(x: np.ndarray, y: np.ndarray, iters: int = 200) -> np.ndarray:
    """p = σ(x · w)（x に定数の列を含める）を最尤で当てはめる（ニュートン法）"""
    w = np.zeros(x.shape[1])
    for _ in range(iters):
        p = 1 / (1 + np.exp(-(x @ w)))
        g = x.T @ (p - y)
        hm = (x * (p * (1 - p))[:, None]).T @ x + 1e-6 * np.eye(x.shape[1])
        step = np.linalg.solve(hm, g)
        w -= step
        if np.abs(step).max() < 1e-9:
            break
    return w


def platt(logit: np.ndarray, y: np.ndarray, iters: int = 500) -> tuple[float, float]:
    """p = σ(a × logit + b) を最尤で当てはめる（ニュートン法）"""
    a, b = 1.0, 0.0
    x = logit
    for _ in range(iters):
        p = 1 / (1 + np.exp(-(a * x + b)))
        g = np.array([((p - y) * x).sum(), (p - y).sum()])
        w = p * (1 - p)
        hm = np.array([[(w * x * x).sum(), (w * x).sum()], [(w * x).sum(), w.sum()]]) + 1e-9 * np.eye(2)
        step = np.linalg.solve(hm, g)
        a, b = a - step[0], b - step[1]
        if np.abs(step).max() < 1e-9:
            break
    return float(a), float(b)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--heads", required=True)
    ap.add_argument("--games", type=int, default=4000)
    ap.add_argument("--branch-frac", type=float, default=0.005)
    ap.add_argument("--reps", type=int, default=8)
    ap.add_argument("--seed", type=int, default=100_003)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    cfg = from_dict(json.loads((Path(a.run) / "config.json").read_text(encoding="utf-8")))
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    model, upd = load_any(Path(a.model), cfg, dims_of(probe))
    model.to(dev).eval()
    n = 3 if "sanma" in cfg.env.rules else 4
    heads = PredictHeads(model.hand_head.in_features, n).to(dev)
    heads.load_state_dict(torch.load(a.heads, map_location=dev))
    heads.eval()
    rng = np.random.default_rng(a.seed)
    ch = play_chunk(model, cfg, a.seed, 0, a.games, dev, a.branch_frac, a.reps, rng)
    r = attach_outcomes(ch)
    P = predict_rows(heads, model, r, dev)
    res: dict = {"model": a.model, "games": a.games, "rows": int(len(r["action"]))}

    # ---- 1. 放銃
    dk = discard_kind()
    cd = dk[r["action"]] >= 0
    lab = np.where(cd, r["label_deal_in"][np.arange(len(cd)), np.maximum(dk[r["action"]], 0)], 0) > 0.5
    act = r["actual_deal_in"]
    pr = P["deal"]
    res["deal_in_label_vs_actual"] = {
        "chosen_discards": int(cd.sum()),
        "label_1": int((cd & lab).sum()), "label_1_actual_1": int((cd & lab & act).sum()), "label_1_actual_0": int((cd & lab & ~act).sum()),
        "label_0_actual_1": int((cd & ~lab & act).sum()),
        "ron_taken_when_possible": float((cd & lab & act).sum() / max((cd & lab).sum(), 1)),
    }
    # 予測の区切りごとに：答えの割合（ロンできた）と実際の割合（ロンされた）
    bins = []
    for lo, hi in ((0, 0.1), (0.1, 0.2), (0.2, 0.3), (0.3, 0.4), (0.4, 1.01)):
        m = cd & (pr >= lo) & (pr < hi)
        if m.any():
            bins.append({"bin": f"{lo:.1f}-{min(hi, 1):.1f}", "n": int(m.sum()), "pred": float(pr[m].mean()), "label_rate": float(lab[m].mean()),
                         "actual_rate": float(act[m].mean()), "ron_taken_given_label": float((act & lab)[m].sum() / max(lab[m].sum(), 1))})
    res["deal_in_by_pred_bin_chosen"] = bins
    # 選ばれ方の偏り：切った人のシャンテン数ごと
    sh = r["shanten"]
    res["deal_in_by_own_shanten"] = [
        {"own_shanten": s_, "n": int((cd & (sh == s_)).sum()), "pred_mean": float(pr[cd & (sh == s_)].mean()),
         "label_rate": float(lab[cd & (sh == s_)].mean()), "actual_rate": float(act[cd & (sh == s_)].mean()),
         "high_pred_n": int((cd & (sh == s_) & (pr >= 0.3)).sum())}
        for s_ in (0, 1, 2, 3) if (cd & (sh == s_)).any()]
    # 直し方の案：実際の結果に合わせた較正の層（半分で当てはめ、残りで確かめる）
    ci = np.nonzero(cd)[0]
    rng.shuffle(ci)
    fit, test = ci[: len(ci) // 2], ci[len(ci) // 2 :]
    pa, pb = platt(P["deal_logit"][fit], act[fit].astype(float))
    p_cal = 1 / (1 + np.exp(-(pa * P["deal_logit"][test] + pb)))
    # 案 2：選んだ確率も使う較正（選ばれ方の偏り：方策が危なそうな牌をあえて切るのは、何か分かっているとき）
    def feats(i):
        lp = np.log(np.clip(r["p_chosen"][i], 1e-6, 1))
        return np.stack([P["deal_logit"][i], lp, P["deal_logit"][i] * lp, np.ones(len(i))], 1)
    w2 = logistic(feats(fit), act[fit].astype(float))
    p_cal2 = 1 / (1 + np.exp(-(feats(test) @ w2)))
    res["deal_in_recalibration_with_policy_prob"] = {
        "weights": w2.tolist(), "after": {"ece": ece(p_cal2, act[test].astype(float)), "brier": float(((p_cal2 - act[test]) ** 2).mean()),
                                          "table": calib_table(p_cal2, act[test].astype(float))}}
    res["deal_in_recalibration"] = {
        "platt": {"a": pa, "b": pb}, "test_rows": int(len(test)),
        "before": {"ece": ece(pr[test], act[test].astype(float)), "brier": float(((pr[test] - act[test]) ** 2).mean()), "table": calib_table(pr[test], act[test].astype(float))},
        "after": {"ece": ece(p_cal, act[test].astype(float)), "brier": float(((p_cal - act[test]) ** 2).mean()), "table": calib_table(p_cal, act[test].astype(float))},
    }

    # ---- D-108：全部の打牌の候補（選ばれた牌・選ばれなかった牌）で、答え（その時点の待ち・役・フリテン）と比べた較正
    from .predict_train import pairs_of

    pr_ = pairs_of(r, ch, 10**9, rng)["deal"]
    preds = []
    with torch.no_grad():
        for s0 in range(0, len(pr_["rows"]), 8192):
            sl = slice(s0, s0 + 8192)
            ru = np.unique(pr_["rows"][sl])
            loc = {int(x): i for i, x in enumerate(ru)}
            h = r["h"][ru].to(dev).float()
            a_ = heads.stage_a(model, h)
            bb = heads.stage_b(h, a_, r["cand_x"][ru].to(dev), torch.tensor([loc[int(x)] for x in pr_["rows"][sl]], device=dev),
                               torch.from_numpy(pr_["acts"][sl]).to(dev))
            preds.append(torch.sigmoid(bb["deal_in"]).cpu().numpy())
    pa = np.concatenate(preds)
    ya = pr_["y"].astype(float)
    chosen = r["action"][pr_["rows"]] == pr_["acts"]
    def table(m):
        p_, y_ = pa[m], ya[m]
        out = []
        for lo, hi in ((0, 0.1), (0.1, 0.2), (0.2, 0.3), (0.3, 0.4), (0.4, 0.5), (0.5, 0.7), (0.7, 1.01)):
            mm = (p_ >= lo) & (p_ < hi)
            if mm.any():
                se = float(np.sqrt(y_[mm].mean() * (1 - y_[mm].mean()) / mm.sum()))
                out.append({"bin": f"{lo:.1f}-{min(hi, 1):.1f}", "n": int(mm.sum()), "pred": float(p_[mm].mean()), "label": float(y_[mm].mean()), "label_se": se})
        return {"pairs": int(m.sum()), "ece": ece(p_, y_), "brier": float(((p_ - y_) ** 2).mean()), "table": out}
    # 直し方の案（D-108）：全部の候補の答えで較正（Platt。対局の半分で当てはめ、残りの半分で確かめる）
    g_ = r["game_id"][pr_["rows"]]
    fit_m = (g_ % 2) == 0
    lg = np.log(np.clip(pa, 1e-6, 1 - 1e-6) / np.clip(1 - pa, 1e-6, 1))
    ca, cb = platt(lg[fit_m], ya[fit_m])
    pa_cal = 1 / (1 + np.exp(-(ca * lg + cb)))
    def table_with(p_all, m):
        p_, y_ = p_all[m], ya[m]
        out = []
        for lo, hi in ((0, 0.1), (0.1, 0.2), (0.2, 0.3), (0.3, 0.4), (0.4, 0.5), (0.5, 0.7), (0.7, 1.01)):
            mm = (p_ >= lo) & (p_ < hi)
            if mm.any():
                out.append({"bin": f"{lo:.1f}-{min(hi, 1):.1f}", "n": int(mm.sum()), "pred": float(p_[mm].mean()), "label": float(y_[mm].mean())})
        return {"pairs": int(m.sum()), "ece": ece(p_, y_), "table": out}
    res["deal_in_recalibration_all_candidates_d108"] = {
        "platt": {"a": ca, "b": cb}, "fit": "game_id が偶数の対局の全部の候補",
        "test_all": table_with(pa_cal, ~fit_m), "test_chosen": table_with(pa_cal, ~fit_m & chosen), "test_not_chosen": table_with(pa_cal, ~fit_m & ~chosen),
        "test_all_before": table_with(pa, ~fit_m)}
    res["deal_in_all_candidates_d108"] = {"all": table(np.ones(len(pa), bool)), "chosen": table(chosen), "not_chosen": table(~chosen),
                                          "note": "答えはその時点の他家の待ち・役・フリテンから計算したもの（全部の打牌の候補で同じ作り方）"}

    # ---- 2. 点数の移動の区切りごとの較正
    d_act = r["delta_rel"]
    res["delta_calibration"] = {f"rel_seat_{s_}": binned(P["delta"][:, s_], d_act[:, s_]) for s_ in range(n)}
    w = r["winner_rel"]
    res["delta_given_winner_calibration"] = {}
    for wi in range(n):
        m = w == wi
        res["delta_given_winner_calibration"][f"winner_rel_{wi}"] = {f"rel_seat_{s_}": binned(P["dgw"][m, wi, s_], d_act[m, s_]) for s_ in range(n)}
    # 運のぶれ：枝分かれ（同じ局面・同じ行動を混ぜ直しで繰り返し）での結果のばらつき
    groups = defaultdict(list)
    for row, act_, winner, deltas in ch["branches"]:
        s0 = int(r["seat"][row])
        groups[(row, act_)].append(deltas[s0])
    gv = [np.var(v, ddof=1) for v in groups.values() if len(v) >= 2]
    tot = float(np.var(d_act[:, 0]))
    res["luck"] = {"branch_groups": len(gv), "reps": a.reps, "mean_within_var_self_delta": float(np.mean(gv)) if gv else None,
                   "total_var_self_delta": tot, "unexplainable_share_lower_bound": float(np.mean(gv) / tot) if gv else None,
                   "note": "同じ局面・同じ行動でも、見えていない牌と他の人の行動の乱数で結果がばらつく。そのばらつきの平均が全体のばらつきに占める割合は、どんな予測でも説明できない部分の目安（R² の上限 ≒ 1 − この割合）"}

    # ---- D-105：山の残りの予測（種類ごと）。実際＝見えていない枚数 − 他家の実際の手。予測＝見えていない枚数 − 段 A の他家の手の期待値
    from .model import AUX_HAND, NUM_KINDS

    k_ = n - 1
    unseen = r["unseen"].astype(np.float64)
    opp_actual = r["aux"][:, AUX_HAND].reshape(-1, 3, NUM_KINDS)[:, :k_].sum(1)
    hand_pred = []
    with torch.no_grad():
        for s in range(0, len(unseen), 4096):
            h = r["h"][s : s + 4096].to(dev).float()
            hand_pred.append(heads.stage_a(model, h)["hand_exp"][:, :k_].sum(1).cpu().numpy())
    opp_pred = np.concatenate(hand_pred)
    actual_wall = np.clip(unseen - opp_actual, 0, None)
    pred_wall = np.clip(unseen - opp_pred, 0, None)
    # 見えている牌だけから数えた場合：見えていない枚数そのもの（今の「待ちの残り」の数え方）と、他家の手の枚数（見えている）の分を一様に引いたもの
    opp_n = opp_actual.sum(1, keepdims=True)  # 他家の手の枚数は見えている（副露の数から決まる）
    scaled = unseen * np.clip(1 - opp_n / np.maximum(unseen.sum(1, keepdims=True), 1), 0, 1)
    def mae(x):
        return float(np.abs(x - actual_wall).mean())
    res["wall_remaining_d105"] = {
        "rows": int(len(unseen)), "actual_wall_tiles_mean": float(actual_wall.sum(1).mean()),
        "mae_per_kind": {"unseen_count": mae(unseen), "unseen_scaled_by_hand_sizes": mae(scaled), "stage_a_prediction": mae(pred_wall)},
        "note": "種類ごとの山（王牌を含む）に残っている枚数の、行・種類の平均の絶対誤差。unseen_count は見えている牌だけから数えた残り（今の候補ごとの特徴の数え方）",
    }

    # ---- 3. 槓の判断の「誰が和了するか」
    kind = r["kind"]
    wp = P["winner"]
    def top_ece(m):
        return ece(wp[m].max(1), (wp[m].argmax(1) == w[m]).astype(float))
    km = kind == "kan"
    dm = np.nonzero(kind == "discard")[0]
    sub = [top_ece(np.isin(np.arange(len(kind)), rng.choice(dm, int(km.sum()), replace=False))) for _ in range(200)]
    boot = [top_ece(np.isin(np.arange(len(kind)), rng.choice(np.nonzero(km)[0], int(km.sum()), replace=True))) for _ in range(200)]
    res["kan_winner_ece"] = {"kan_rows": int(km.sum()), "kan_ece": top_ece(km), "kan_ece_bootstrap_90": [float(np.quantile(boot, 0.05)), float(np.quantile(boot, 0.95))],
                             "discard_subsample_same_n_ece_mean": float(np.mean(sub)), "discard_subsample_90": [float(np.quantile(sub, 0.05)), float(np.quantile(sub, 0.95))],
                             "discard_all_ece": top_ece(kind == "discard"), "kan_self_win_rate": float((w[km] == 0).mean()), "kan_self_win_pred": float(wp[km][:, 0].mean())}
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "analyze.json").write_text(json.dumps(res, ensure_ascii=False, indent=1, default=float), encoding="utf-8")
    print("wrote", out / "analyze.json", flush=True)


if __name__ == "__main__":
    main()
