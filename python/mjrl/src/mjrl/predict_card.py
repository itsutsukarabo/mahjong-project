"""D-134：判断の材料の予測の答え合わせ（予測の通信簿）。

uv run python -m mjrl.predict_card --run runs/s1b5 --model runs/s1b5/best.pt --games 3000 --branch-per-kind 300 --reps 32 --out runs/predict_card/s1b5_u1050

自己対戦（抽選、全席同じモデル）の判断ポイントごとに、モデルの予測と本当の値を並べ、どの項目も「何も読まない場合」と比べる。
- 切る前の読み（他家ごと。全情報版の本当の値）：シャンテン数・待ち（聴牌の他家）・和了役（その他家が和了した局）・所持牌と山の残り
- 候補ごとの予測：
  - 放銃の確率：全部の打牌の候補で、その時点の他家の待ち・役・フリテンから計算した答え（`label_deal_in`）と比べる
  - 選んだ候補：和了する人・点数の移動・和了した人ごとの点数の移動を、その局の実際の結果と比べる（区切りごとの平均）
  - 選ばなかった候補：局面を複製し、見えていない牌を混ぜ直して打った結果（D-093、繰り返し `--reps` 回）の平均と比べる。
    運で説明できない部分の上限（同じ局面・同じ行動の繰り返しのばらつき）も並べる
- 条件で選んだ答えのはっきりした局面（自己対戦から選ぶ。手で組んだ牌山ではない）：立直者全員に現物の打牌の放銃の予測（答えはほぼ 0）、
  待ちの牌が全部見えている聴牌の他家（空聴）の和了の予測（ほかの聴牌の他家より低いはず）

`card(...)` は評価のプロセスからも呼ぶ（D-134：評価のたびに predict_card.jsonl に書く。小さめの設定で）
"""

from __future__ import annotations

import argparse
import json
import time
from collections import defaultdict
from pathlib import Path

import mj_py
import numpy as np
import torch

from . import cpu_threads
from .model import AUX_HAND, AUX_SHANTEN, AUX_TENPAI, AUX_WAITS, NUM_KINDS, SHANTEN_CLASSES, x_env_kw
from .predict import POLICY_TILES_VISIBLE, YAKU_LABELS, ece
from .recheck_train import STRATA, crn_u, sample_with, strata_tables, stratum_of
from .rollout import TENSOR_KEYS, forward, to_device

CAND_PER_TILE = 11
JUNME_BINS = (0, 4, 8, 12, 99)


def auc(p: np.ndarray, y: np.ndarray) -> float | None:
    """順位から出す AUC（同順位は半分）"""
    pos, neg = y > 0.5, y < 0.5
    if not pos.any() or not neg.any():
        return None
    r = np.argsort(np.argsort(p, kind="stable"), kind="stable").astype(np.float64)
    # 同じ値には平均の順位
    order = np.argsort(p, kind="stable")
    ps = p[order]
    ranks = np.empty(len(p))
    i = 0
    while i < len(p):
        j = i
        while j + 1 < len(p) and ps[j + 1] == ps[i]:
            j += 1
        ranks[order[i : j + 1]] = (i + j) / 2.0
        i = j + 1
    del r
    return float((ranks[pos].sum() - pos.sum() * (pos.sum() - 1) / 2.0) / (pos.sum() * neg.sum()))


def bins(pred: np.ndarray, actual: np.ndarray, edges=(0, 0.02, 0.05, 0.1, 0.2, 0.3, 0.5, 0.7, 1.0001)) -> list[dict]:
    out = []
    for lo, hi in zip(edges[:-1], edges[1:]):
        m = (pred >= lo) & (pred < hi)
        if m.sum():
            out.append({"range": [lo, min(hi, 1.0)], "n": int(m.sum()), "pred": float(pred[m].mean()), "actual": float(actual[m].mean())})
    return out


def qbins(pred: np.ndarray, actual: np.ndarray, q: int = 10) -> list[dict]:
    """予測の分位で区切った、予測の平均と実際の平均（点数の移動のような連続の値）"""
    if len(pred) < q:
        return []
    e = np.quantile(pred, np.linspace(0, 1, q + 1))
    out = []
    for i in range(q):
        m = (pred >= e[i]) & ((pred < e[i + 1]) if i < q - 1 else (pred <= e[i + 1]))
        if m.sum():
            out.append({"n": int(m.sum()), "pred": float(pred[m].mean()), "actual": float(actual[m].mean())})
    return out


def brier(p: np.ndarray, y: np.ndarray) -> float:
    return float(((p - y) ** 2).mean())


def collect(model, cfg, games: int, seed: int, dev, branch_per_kind: int, reps: int, rng) -> dict:
    """自己対戦で判断ポイントごとの予測と本当の値を集める。選ばなかった候補は局面を複製して打つ"""
    e = cfg.env
    n = 3 if "sanma" in e.rules else 4
    k = n - 1
    sched = [(i, mj_py.game_seed(seed, i), [False] * n) for i in range(games)]
    env = mj_py.VecEnv(rules=e.rules, num_tables=min(256, games), seed=seed, threads=cpu_threads.env_threads(), reward=e.reward,
                       max_events=e.max_events, overrides=e.overrides(), schedule=sched, **x_env_kw(cfg, model))
    from . import predict as P

    if not len(P.DISCARD_KIND):
        P._init_discard_kind()
    dk_all = P.DISCARD_KIND.numpy()
    names = mj_py.action_names()
    tables = strata_tables()
    R = defaultdict(list)  # 判断ごと（行）
    C = defaultdict(list)  # 候補ごと
    taken = np.zeros(len(STRATA), np.int64)
    branch: dict[int, dict] = {}
    bres = defaultdict(dict)
    outcome: dict[int, tuple] = {}
    b = env.observe()
    while not env.is_done:
        nrow = len(b["decision_id"])
        isb = b["branch_of"] >= 0
        acts = np.zeros(nrow, np.int64)
        for s0 in range(0, nrow, 512):
            sl = slice(s0, min(s0 + 512, nrow))
            sub = {kk: b[kk][sl] for kk in (*TENSOR_KEYS, "label_deal_in") if kk in b}
            t = to_device(sub, TENSOR_KEYS, dev)
            with torch.no_grad():
                out = forward(model, t, cfg.ppo.bf16, critic=False)
            pr = torch.softmax(out.logits.float(), -1).cpu().numpy()
            ib = isb[sl]
            a = np.zeros(len(pr), np.int64)
            nb = np.nonzero(~ib)[0]
            bb = np.nonzero(ib)[0]
            if len(nb):
                a[nb] = sample_with(pr[nb], rng.random(len(nb)))
            if len(bb):
                g = np.arange(s0, s0 + len(pr))[bb]
                a[bb] = sample_with(pr[bb], crn_u(b["branch_of"][g], b["branch_rep"][g], b["kyoku_idx"][g], b["event_idx"][g], b["seat"][g]))
            acts[sl] = a
            if not len(nb):
                continue
            pd = out.pred
            shp = torch.softmax(out.shanten.float(), -1).cpu().numpy()[:, :k]
            tnp = torch.sigmoid(out.tenpai.float()).cpu().numpy()[:, :k]
            wtp = torch.sigmoid(out.waits.float()).cpu().numpy()[:, :k]
            # 相手の所持牌の期待値（predict_v2 は段 A の配り方。D-151）
            hexp = out.hand_exp.float().cpu().numpy()[:, :k]
            yk = pd["a"]["yaku"].float().cpu().numpy()[:, :k]
            aux = sub["aux"]
            rows_p, acts_p = pd["rows"].cpu().numpy(), pd["acts"].cpu().numpy()
            bp = {kk: v.float().cpu() for kk, v in pd["b"].items()}
            dl = torch.sigmoid(bp["deal_in"]).numpy()
            wn = torch.softmax(bp["winner"], -1).numpy()
            dgw = bp["delta_given_winner"].numpy() * pd.get("delta_scale", 10000.0)
            dlt = bp["delta"].numpy() * pd.get("delta_scale", 10000.0)
            kinds = stratum_of(sub["mask"], tables)
            for li in nb:
                i = s0 + li
                did = int(b["decision_id"][i])
                gid, seat = int(b["game_id"][i]), int(b["seat"][i])
                front = env.wall_progress(did)[0]
                R["gid"].append(gid)
                R["seat"].append(seat)
                R["junme"].append(front // n)
                R["kind"].append(int(kinds[li]))
                R["shanten_true"].append((aux[li, AUX_SHANTEN].astype(np.int64) + 1).clip(0, SHANTEN_CLASSES - 1)[:k])
                R["shanten_pred"].append(shp[li])
                # D-152：聴牌の答えはルールの聴牌（mj-py が出すとき）
                R["tenpai_true"].append(sub["label_tenpai_rule"][li][:k] if "label_tenpai_rule" in sub else aux[li, AUX_TENPAI][:k])
                R["tenpai_pred"].append(tnp[li])
                R["waits_true"].append(aux[li, AUX_WAITS].reshape(3, NUM_KINDS)[:k])
                R["waits_pred"].append(wtp[li])
                R["hand_true"].append(aux[li, AUX_HAND].reshape(3, NUM_KINDS)[:k])
                R["hand_pred"].append(hexp[li])
                R["yaku_pred"].append(yk[li])
                R["unseen"].append(4.0 - sub["policy"][li, POLICY_TILES_VISIBLE : POLICY_TILES_VISIBLE + NUM_KINDS] * 4.0)
                cx = sub["cand_x"][li]
                for j in np.nonzero(rows_p == li)[0]:
                    act = int(acts_p[j])
                    d_ = int(dk_all[act])
                    C["row"].append(len(R["gid"]) - 1)
                    C["act"].append(act)
                    C["chosen"].append(act == int(a[li]))
                    C["deal_in_pred"].append(float(dl[j]))
                    C["deal_in_label"].append(float(sub["label_deal_in"][li, d_]) if d_ >= 0 else np.nan)
                    C["genbutsu"].append(bool(d_ >= 0 and cx[d_ * CAND_PER_TILE + 7] > 0 and cx[d_ * CAND_PER_TILE + 8] > 0.5) if d_ >= 0 else False)
                    C["winner_pred"].append(wn[j])
                    C["delta_pred"].append(dlt[j])
                    C["dgw_pred"].append(dgw[j])
                # 選ばなかった候補の答え：局面を複製して打つ（種類ごとに branch_per_kind まで。候補は選んだ行動・確率の上位 2 つ・でたらめ 1 つ）
                kk = int(kinds[li])
                legal = np.nonzero(sub["mask"][li])[0]
                if branch_per_kind and len(legal) >= 2 and taken[kk] < branch_per_kind and rng.random() < (1.0 if kk < STRATA.index("pon") else 0.05):
                    order = legal[np.argsort(-pr[li][legal])]
                    cands = [int(a[li])] + [int(x) for x in order if int(x) != int(a[li])][:2]
                    rest = [int(x) for x in legal if int(x) not in cands]
                    if rest:
                        cands.append(int(rng.choice(rest)))
                    env.branch(did, cands, reps, int(rng.integers(1 << 62)))
                    branch[did] = {"row": len(R["gid"]) - 1, "seat": seat, "cands": cands, "kind": kk,
                                   "pred": {c: (wn[j], dlt[j]) for j in np.nonzero(rows_p == li)[0] for c in [int(acts_p[j])] if c in cands}}
                    taken[kk] += 1
        b = env.step(b["decision_id"], acts)
        for f in b["finished"]:
            st = f["stats"]
            ws = [s_ for s_ in range(n) if st["hora"][s_] > 0]
            if f.get("branch") is None:
                outcome[int(f["game_id"])] = (ws[0] if ws else -1, [int(x) for x in st["score_delta"][:n]], f.get("yaku_label"))
            else:
                parent, seat, cand, rep = f["branch"]
                bres[int(parent)][(int(cand), int(rep))] = (ws[0] if ws else -1, [int(x) for x in st["score_delta"][:n]])
    R = {kk: np.array(v) for kk, v in R.items()}
    C = {kk: np.array(v) for kk, v in C.items()}
    return {"R": R, "C": C, "outcome": outcome, "branch": branch, "bres": bres, "n": n, "taken": dict(zip(STRATA, taken.tolist()))}


def rel(outcome_w: int, seat: int, n: int) -> int:
    return n if outcome_w < 0 else (outcome_w - seat) % n


def summarize(d: dict) -> dict:
    R, C, n = d["R"], d["C"], d["n"]
    k = n - 1
    out: dict = {"decisions": int(len(R["gid"])), "candidates": int(len(C["row"])), "branched_by_kind": d["taken"]}
    jb = np.digitize(R["junme"], JUNME_BINS[1:-1])
    jnames = [f"{JUNME_BINS[i]}-{JUNME_BINS[i + 1] - 1}" for i in range(len(JUNME_BINS) - 1)]

    # ---- 切る前の読み：シャンテン数（他家ごと）
    st = R["shanten_true"].reshape(-1)
    sp = R["shanten_pred"].reshape(-1, SHANTEN_CLASSES)
    jj = np.repeat(jb, k)
    pred = sp.argmax(1)
    base = np.zeros_like(sp)
    for b_ in np.unique(jj):
        m = jj == b_
        base[m] = np.bincount(st[m], minlength=SHANTEN_CLASSES) / m.sum()
    ce = lambda p: float(-np.log(np.clip(p[np.arange(len(st)), st], 1e-9, 1)).mean())  # noqa: E731
    conf = np.zeros((SHANTEN_CLASSES, SHANTEN_CLASSES), np.int64)
    np.add.at(conf, (st, pred), 1)
    out["shanten"] = {"classes": "シャンテン数 + 1（0 = 和了形、1 = 聴牌、2 = 1シャンテン …）", "rows": int(len(st)),
                      "accuracy": float((pred == st).mean()), "accuracy_base": float((base.argmax(1) == st).mean()),
                      "cross_entropy": ce(sp), "cross_entropy_base": ce(base),
                      "accuracy_by_junme": {jnames[b_]: {"model": float((pred[jj == b_] == st[jj == b_]).mean()), "base": float((base[jj == b_].argmax(1) == st[jj == b_]).mean()),
                                                         "rows": int((jj == b_).sum())} for b_ in np.unique(jj)},
                      "confusion_true_x_pred": conf[1:7, 1:7].tolist(), "confusion_axes": "行 = 本当（1..6）、列 = 予測（1..6）"}
    # 聴牌の予測
    tt, tp = R["tenpai_true"].reshape(-1), R["tenpai_pred"].reshape(-1)
    out["tenpai"] = {"rows": int(len(tt)), "auc": auc(tp, tt), "brier": brier(tp, tt), "brier_base": brier(np.full_like(tt, tt.mean()), tt),
                     "ece": ece(tp, tt), "calibration": bins(tp, tt)}

    # ---- 待ち（聴牌している他家）
    wt = R["waits_true"].reshape(-1, NUM_KINDS)
    wp = R["waits_pred"].reshape(-1, NUM_KINDS)
    ten = tt > 0.5
    wt_, wp_, jt = wt[ten], wp[ten], jj[ten]
    base_w = np.zeros_like(wp_)
    for b_ in np.unique(jt):
        m = jt == b_
        base_w[m] = wt_[m].mean(0)
    top3 = np.argsort(-wp_, 1)[:, :3]
    top3b = np.argsort(-base_w, 1)[:, :3]
    hit = lambda tp_: float(np.mean([wt_[i, tp_[i]].max() > 0.5 for i in range(len(wt_))])) if len(wt_) else None  # noqa: E731
    out["waits"] = {"rows_tenpai_opponents": int(ten.sum()), "auc_pooled": auc(wp_.reshape(-1), wt_.reshape(-1)), "auc_pooled_base": auc(base_w.reshape(-1), wt_.reshape(-1)),
                    "top3_contains_a_wait": hit(top3), "top3_contains_a_wait_base": hit(top3b),
                    "note": "auc_pooled：聴牌の他家の行 × 牌の種類 34 をまとめた AUC。base は巡目の区切りごとの待ちの牌の割合"}

    # ---- 和了役（その他家が和了した局の行で）
    ys, yp, ybase = [], [], None
    for i in range(len(R["gid"])):
        o = d["outcome"].get(int(R["gid"][i]))
        if o is None or o[2] is None:
            continue
        for j in range(1, n):
            yl = o[2][(int(R["seat"][i]) + j) % n]
            if yl is not None:
                ys.append(np.array(yl, np.float64))
                yp.append(R["yaku_pred"][i, j - 1])
    if ys:
        ys, yp = np.array(ys), np.array(yp)
        ybase = np.broadcast_to(ys.mean(0), ys.shape)
        per = {}
        from .predict import yaku_names

        nm = yaku_names()
        for c in np.argsort(-ys.mean(0))[:12]:
            per[nm[c] if c < len(nm) else str(c)] = {"rate": float(ys[:, c].mean()), "brier": brier(yp[:, c], ys[:, c]), "brier_base": brier(ybase[:, c], ys[:, c]),
                                                    "auc": auc(yp[:, c], ys[:, c])}
        out["yaku"] = {"rows": int(len(ys)), "brier_all": brier(yp, ys), "brier_all_base": brier(ybase, ys), "calibration_all": bins(yp.reshape(-1), ys.reshape(-1)),
                       "top_yaku": per, "note": "その他家が実際に和了した局の行だけ（答えがあるのはそこだけ）。base は役ごとの割合"}

    # ---- 所持牌と山の残り（種類ごとの枚数）
    ht, hp = R["hand_true"], R["hand_pred"]  # (rows, k, 34)
    unseen = R["unseen"]
    opp_n = ht.sum(2)  # 他家の手の枚数（見えている）
    hb = unseen[:, None, :] * (opp_n[:, :, None] / np.maximum(unseen.sum(1), 1)[:, None, None])
    wall_true = np.clip(unseen - ht.sum(1), 0, None)
    wall_pred = np.clip(unseen - hp.sum(1), 0, None)
    wall_base = np.clip(unseen - hb.sum(1), 0, None)
    out["hand_and_wall"] = {"hand_mae_per_kind": float(np.abs(hp - ht).mean()), "hand_mae_per_kind_base": float(np.abs(hb - ht).mean()),
                            # D-151：相手ごとの所持牌の期待値の合計と本当の門前の枚数の差（作りで守るなら 0）
                            "hand_count_mae": float(np.abs(hp.sum(-1) - ht.sum(-1)).mean()),
                            "wall_mae_per_kind": float(np.abs(wall_pred - wall_true).mean()), "wall_mae_per_kind_base": float(np.abs(wall_base - wall_true).mean()),
                            "wall_mae_per_kind_unseen_count": float(np.abs(unseen - wall_true).mean()),
                            "note": "base は見えている牌だけから数えた場合（見えていない枚数を他家の手と山に枚数の割合で分ける）。unseen_count は見えていない枚数をそのまま山の残りとした場合"}

    # ---- 候補ごと：放銃の確率（全部の打牌の候補、その時点の答え）
    m = ~np.isnan(C["deal_in_label"])
    p_, y_ = C["deal_in_pred"][m], C["deal_in_label"][m]
    out["deal_in_all_candidates"] = {"pairs": int(m.sum()), "label_rate": float(y_.mean()), "ece": ece(p_, y_), "brier": brier(p_, y_), "brier_base": brier(np.full_like(y_, y_.mean()), y_),
                                     "auc": auc(p_, y_), "calibration": bins(p_, y_)}
    for nm_, mm in (("chosen", C["chosen"][m]), ("not_chosen", ~C["chosen"][m])):
        out["deal_in_all_candidates"][nm_] = {"pairs": int(mm.sum()), "pred": float(p_[mm].mean()), "label": float(y_[mm].mean()), "ece": ece(p_[mm], y_[mm])}

    # ---- 選んだ候補：和了する人・点数の移動（実際の結果）
    ch = np.nonzero(C["chosen"])[0]
    wl, dl_, wpred, dpred, gpred = [], [], [], [], []
    for c in ch:
        r = int(C["row"][c])
        o = d["outcome"].get(int(R["gid"][r]))
        if o is None:
            continue
        s = int(R["seat"][r])
        wl.append(rel(o[0], s, n))
        dl_.append([o[1][(s + j) % n] for j in range(n)])
        wpred.append(C["winner_pred"][c])
        dpred.append(C["delta_pred"][c])
        gpred.append(C["dgw_pred"][c])
    wl, dl_, wpred, dpred, gpred = np.array(wl), np.array(dl_, np.float64), np.array(wpred), np.array(dpred), np.array(gpred)
    labels = ["自分", "下家", "対面（三麻は上家）", "上家", "流局"][: n] + ["流局"]
    labels = [*labels[:n], "流局"]
    wcal = {}
    for c in range(n + 1):
        yy = (wl == c).astype(float)
        wcal[labels[c]] = {"rate": float(yy.mean()), "ece": ece(wpred[:, c], yy), "brier": brier(wpred[:, c], yy), "brier_base": brier(np.full_like(yy, yy.mean()), yy),
                           "calibration": bins(wpred[:, c], yy)}
    ce_w = float(-np.log(np.clip(wpred[np.arange(len(wl)), wl], 1e-9, 1)).mean())
    freq = np.bincount(wl, minlength=n + 1) / len(wl)
    out["winner_chosen"] = {"rows": int(len(wl)), "cross_entropy": ce_w, "cross_entropy_base": float(-np.log(np.clip(freq[wl], 1e-9, 1)).mean()), "by_player": wcal}
    dcal = {}
    for j in range(n):
        dcal[labels[j]] = {"mae": float(np.abs(dpred[:, j] - dl_[:, j]).mean()), "mae_base": float(np.abs(dl_[:, j].mean() - dl_[:, j]).mean()),
                           "by_prediction_decile": qbins(dpred[:, j], dl_[:, j])}
    out["delta_chosen"] = {"rows": int(len(wl)), "unit": "点", "by_player": dcal,
                           "note": "局全体の点数の移動（聴牌料・立直棒を含む）。1 局ずつは運でぶれるので、予測の分位で区切った平均で見る"}
    gw = {}
    for w in range(n):
        mm = wl == w
        if mm.sum() < 20:
            continue
        gw[labels[w]] = {"rows": int(mm.sum()), **{labels[j]: {"pred_mean": float(gpred[mm, w, j].mean()), "actual_mean": float(dl_[mm, j].mean()),
                                                                "mae": float(np.abs(gpred[mm, w, j] - dl_[mm, j]).mean()),
                                                                "mae_base": float(np.abs(dl_[mm, j].mean() - dl_[mm, j]).mean())} for j in range(n)}}
    out["delta_given_winner_chosen"] = {"by_winner": gw, "note": "その人が実際に和了した局で、和了したと仮定した全員の点数の移動の予測と実際"}

    # ---- 選ばなかった候補：複製して打った平均と比べる
    rows_b = []
    noise = []
    for did, info in d["branch"].items():
        res = d["bres"].get(did, {})
        s = info["seat"]
        for ci, c in enumerate(info["cands"]):
            got = [res[(ci, r)] for r in range(1_000) if (ci, r) in res]
            if len(got) < 4 or c not in info["pred"]:
                continue
            wins = np.array([rel(g[0], s, n) for g in got])
            dels = np.array([[g[1][(s + j) % n] for j in range(n)] for g in got], np.float64)
            wp0, dp0 = info["pred"][c]
            rows_b.append({"kind": STRATA[info["kind"]], "chosen": ci == 0, "w_pred": wp0, "w_mean": np.bincount(wins, minlength=n + 1) / len(wins),
                           "d_pred": dp0, "d_mean": dels.mean(0)})
            noise.append(dels[:, 0].var(ddof=1) / len(dels))
    if rows_b:
        bk = {}
        for kind in sorted({r_["kind"] for r_ in rows_b}):
            for ch_ in (True, False):
                g = [r_ for r_ in rows_b if r_["kind"] == kind and r_["chosen"] == ch_]
                if len(g) < 10:
                    continue
                wp_ = np.array([r_["w_pred"] for r_ in g])
                wm_ = np.array([r_["w_mean"] for r_ in g])
                dp_ = np.array([r_["d_pred"] for r_ in g])
                dm_ = np.array([r_["d_mean"] for r_ in g])
                bk[f"{kind}|{'chosen' if ch_ else 'not_chosen'}"] = {
                    "candidates": len(g), "self_win_pred": float(wp_[:, 0].mean()), "self_win_branch": float(wm_[:, 0].mean()),
                    "self_win_mae": float(np.abs(wp_[:, 0] - wm_[:, 0]).mean()),
                    "self_win_mae_base": float(np.abs(wm_[:, 0].mean() - wm_[:, 0]).mean()),
                    "own_delta_mae": float(np.abs(dp_[:, 0] - dm_[:, 0]).mean()), "own_delta_mae_base": float(np.abs(dm_[:, 0].mean() - dm_[:, 0]).mean()),
                    "own_delta_corr": float(np.corrcoef(dp_[:, 0], dm_[:, 0])[0, 1]) if len(g) > 2 else None}
        out["not_chosen_by_branch"] = {"reps": d.get("reps"), "by_kind": bk,
                                       "noise_sd_of_branch_mean_own_delta": float(np.sqrt(np.mean(noise))) if noise else None,
                                       "note": "答え＝局面を複製して見えていない牌を混ぜ直して打った結果の平均（繰り返し reps 回）。noise は、その平均自体の運のぶれ（SE）。"
                                               "own_delta_mae がこの値より大きく小さくならないのは運のため"}

    # ---- 条件で選んだ答えのはっきりした局面
    g_ = C["genbutsu"] & ~np.isnan(C["deal_in_label"])
    out["checks"] = {"genbutsu_vs_all_riichi": {"pairs": int(g_.sum()), "pred_mean": float(C["deal_in_pred"][g_].mean()) if g_.any() else None,
                                                 "label_mean": float(C["deal_in_label"][g_].mean()) if g_.any() else None,
                                                 "note": "立直している他家全員に現物の打牌。立直者には当たらない（答えが 0 でないのは、立直していない聴牌の他家への放銃）"}}
    # 空聴：聴牌の他家で、待ちの牌がすべて見えている（見えていない枚数 0）
    kara_p, other_p = [], []
    for c in np.nonzero(C["chosen"])[0]:
        r = int(C["row"][c])
        for j in range(k):
            if R["tenpai_true"][r, j] < 0.5:
                continue
            w_ = R["waits_true"][r, j] > 0.5
            if not w_.any():
                continue
            (kara_p if R["unseen"][r][w_].sum() == 0 else other_p).append(C["winner_pred"][c][j + 1])
    out["checks"]["karaten_opponent_win_pred"] = {"karaten_rows": len(kara_p), "karaten_mean": float(np.mean(kara_p)) if kara_p else None,
                                                   "other_tenpai_rows": len(other_p), "other_tenpai_mean": float(np.mean(other_p)) if other_p else None,
                                                   "note": "待ちの牌が全部見えている聴牌の他家（空聴）の和了の予測は、ほかの聴牌の他家より低いはず"}
    return out


def card(model, cfg, games: int, seed: int, dev, branch_per_kind: int = 0, reps: int = 16) -> dict:
    t0 = time.time()
    d = collect(model, cfg, games, seed, dev, branch_per_kind, reps, np.random.default_rng(seed))
    d["reps"] = reps
    return {"games": games, "seconds": time.time() - t0, **summarize(d)}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--games", type=int, default=3000)
    ap.add_argument("--branch-per-kind", type=int, default=300)
    ap.add_argument("--reps", type=int, default=32)
    ap.add_argument("--seed", type=int, default=134_001)
    ap.add_argument("--memory-fraction", type=float, default=0.1)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    from .config import from_dict
    from .diagnose import load_any
    from .model import dims_of

    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    if dev.type == "cuda":
        torch.cuda.set_per_process_memory_fraction(a.memory_fraction)
    cfg = from_dict(json.loads((Path(a.run) / "config.json").read_text(encoding="utf-8")))
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    model, upd = load_any(Path(a.model), cfg, dims_of(probe))
    model.to(dev).eval()
    res = {"model": Path(a.model).name, "update": upd, **card(model, cfg, a.games, a.seed, dev, a.branch_per_kind, a.reps)}
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "predict_card.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    print("wrote", out / "predict_card.json", round(res["seconds"]), "s")


if __name__ == "__main__":
    main()
