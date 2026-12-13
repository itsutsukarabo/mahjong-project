"""予測の精度の見張り（オーナーの指示 2026-12-11 の 4。s3b・s3c）：重い評価（eval.jsonl の行）ごとに、その更新のモデルの予測の当たり方を測って
runs/<実験>/predict_monitor.jsonl に書く。学習・評価の外側の別のプロセス（優先度を下げて動かす）。学習・評価のファイルは読むだけ。

打ち方を 3 つ：
  sample  そのモデルが抽選で自己対戦（予測の頭が学ぶ対局と同じ）
  greedy  そのモデルが最大確率で自己対戦（配信・対戦モード・評価と同じ）
  fixed   決まったモデル（u560）が最大確率で同じ牌山を打ち、その局面でこのモデルが予測する（局面の分布が変わったせいかを分ける）
測るもの（場面：局〔東場・南 1〜2 局・オーラス・西場〕・今の着順・点差の大きさ・他家の立直の有無ごとに）：
  聴牌（AUC・Brier・ECE、立直あり・なし）、待ち（AUC・上位 3 に待ち）、シャンテン数の正解率、所持牌の誤差、放銃（AUC・Brier・ECE）、
  相手ごとの放銃 deal_in_by の ECE、和了する人の交差エントロピー・ECE、点差（gap）の偏り、着順の確率の Brier・ECE、
  想定ポイントへの寄与（予測した V の変化と本当の局の後の V の変化）の偏り・相関、
  OBS_V2 §4：打点の区分の頭（model.obs_v2 のモデルだけ）の区分ごとの ECE・対数損失と、「全体の割合を言うだけの予測」の対数損失（D-117 と同じ決まり）。
  役満・三倍満は数が少ないので、倍満以上をまとめた値も出す
V と着順の答えには、決まった着順の予測の仕組み（u560 の版）を使う（予測の頭だけを比べるため）。L1〜L6 は検品（mjrl.predict_audit）で別に測る。
知らせ：出発点（baseline）より、主な指標が有意に悪い（ブートストラップの 95% 区間が出発点の値を超える）・3 回続けて伸びない・オーラスの点差の偏りが大きくなった。

使い方（mahjong-project で）：python -m mjrl.predict_monitor --run runs/s3b --baseline runs/s3b_init/u560_p3.pt --fixed-model runs/s3_ref/u560.pt
  --ranker-ckpt runs/s3/ckpt/u0000560.pt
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

from .stats import JsonlLog, read_jsonl

N = 3
KEY_METRICS = ("tenpai_ece_no_riichi", "tenpai_auc", "waits_auc", "deal_in_ece", "deal_in_auc", "winner_ce", "rank_brier", "v_change_corr")
LOWER_IS_BETTER = {"tenpai_ece_no_riichi", "deal_in_ece", "winner_ce", "rank_brier"}


def auc(p: np.ndarray, y: np.ndarray) -> float | None:
    """順位から出す AUC（同じ値は平均の順位。predict_card.auc と同じ値を、行の多いときに速く）"""
    pos = y > 0.5
    npos, nneg = int(pos.sum()), int((~pos).sum())
    if npos == 0 or nneg == 0:
        return None
    _, inv, cnt = np.unique(p, return_inverse=True, return_counts=True)
    start = np.cumsum(cnt) - cnt
    ranks = (start + (cnt - 1) / 2.0)[inv]
    return float((ranks[pos].sum() - npos * (npos - 1) / 2.0) / (npos * nneg))


def ece(p: np.ndarray, y: np.ndarray, bins: int = 10) -> float | None:
    if len(p) == 0:
        return None
    idx = np.minimum((p * bins).astype(int), bins - 1)
    return float(sum((idx == b).mean() * abs(p[idx == b].mean() - y[idx == b].mean()) for b in range(bins) if (idx == b).any()))


def round_group(info) -> str:
    bakaze, kyoku = int(info[0]), int(info[1])
    if bakaze >= 2:
        return "west"
    if bakaze == 1 and kyoku == N:
        return "oorasu"
    return "east" if bakaze == 0 else "south12"


def gap_bucket(scores, seat: int) -> str:
    g = min(abs(int(scores[seat]) - int(scores[(seat + o) % N])) for o in range(1, N))
    return "<4000" if g < 4000 else ("4000-12000" if g < 12000 else ">=12000")


def collect(model, behavior, cfg, games: int, seed: int, mode: str, dev, ranker_net, frac: float = 0.3) -> dict:
    """行ごとの予測と答えを集める。behavior が打つ（mode：sample・greedy）、model が予測する（behavior が model なら同じ）"""
    from .rank_contrib import contributions
    from .rollout import TENSOR_KEYS, forward, to_device
    from .stage3 import KState, Preset, rule_ranks
    from .rank_contrib import batch_value

    from .model import obs_x_of

    e = cfg.env
    # OBS_V2：足した配列を読むモデル（予測するモデルか打つモデル）があれば、足した配列も作る（今のモデルは読まない）
    want_x = any(bool(getattr(m_, "obs_v2", False)) for m_ in (model, behavior)) or obs_x_of(cfg)
    env = mj_py.VecEnv(rules=e.rules, num_tables=min(64, games), seed=e.seed, threads=2, reward=e.reward, max_events=e.max_events,
                       overrides=e.overrides(), schedule=[(g, mj_py.game_seed(seed, g), [False] * N) for g in range(games)],
                       **({"obs_x": True} if want_x else {}))
    rng = np.random.default_rng(seed)
    # 抽選は種を決める（同じモデルなら同じ対局。出発点と比べるときの揺れを減らす）
    gen = torch.Generator(device=dev).manual_seed(int(seed))
    R = defaultdict(list)  # 種類 → 行（dict）
    pend_k = defaultdict(list)  # (対局, 局) → 選んだ行動の行
    pend_g = defaultdict(list)  # 対局 → 選んだ行動の行（着順）
    kyoku_rec, final = {}, {}
    from . import predict as P

    if not len(P.DISCARD_KIND):
        P._init_discard_kind()
    dk_all = P.DISCARD_KIND.numpy()
    b = env.observe()
    while not env.is_done:
        n_ = len(b["decision_id"])
        if n_ == 0:
            break
        t = to_device(b, TENSOR_KEYS, dev)
        with torch.no_grad():
            o = forward(model, t, False, critic=False)
            ob = o if behavior is model else forward(behavior, t, False, critic=False)
        pr = torch.softmax(ob.logits.float(), -1)
        acts = (pr.argmax(-1) if mode == "greedy" else torch.multinomial(pr, 1, generator=gen).squeeze(-1)).cpu().numpy()
        pd = o.pred
        rows, aa = pd["rows"].cpu().numpy(), pd["acts"].cpu().numpy()
        bb = pd["b"]
        tp = torch.sigmoid(o.tenpai[:, : N - 1].float()).cpu().numpy()
        wt = torch.sigmoid(o.waits[:, : N - 1].float()).cpu().numpy()
        sh = o.shanten[:, : N - 1].float().argmax(-1).cpu().numpy()
        he = o.hand_exp[:, : N - 1].float().cpu().numpy()
        di = bb["deal_in_prob"].float().cpu().numpy()
        dby = bb["deal_in_by"].float().cpu().numpy()
        sel = np.nonzero(rng.random(n_) < frac)[0]
        chosen_j = []
        for i in sel:
            info = b["kyoku_start_info"][i]
            sc = b["kyoku_start_scores"][i][:N]
            seat = int(b["seat"][i])
            riichi = b["opp_facts"][i][:, 34] > 0.5
            scene = {"round": round_group(info), "rank": int(rule_ranks(tuple(int(x) for x in sc))[seat] + 1), "gap": gap_bucket(sc, seat),
                     "riichi_any": "yes" if riichi.any() else "no"}
            aux = b["aux"][i]
            hand_t = aux[0 : 3 * 34].reshape(3, 34)
            sh_t = aux[3 * 34 : 3 * 34 + 3]
            waits_t = aux[3 * 34 + 6 : 6 * 34 + 6].reshape(3, 34)
            for oo in range(N - 1):
                y = float(b["label_tenpai_rule"][i][oo])
                R["tenpai"].append({**scene, "p": float(tp[i, oo]), "y": y, "riichi": bool(riichi[oo])})
                cls = 1 if y > 0.5 else (2 if int(sh_t[oo]) == 0 else min(int(sh_t[oo]) + 1, 9))
                R["shanten"].append({**scene, "ok": float(int(sh[i, oo]) == cls)})
                R["hand"].append({**scene, "mae": float(np.abs(he[i, oo] - hand_t[oo]).mean())})
                if y > 0.5:
                    R["waits"].append({**scene, "p": wt[i, oo].copy(), "y": waits_t[oo].copy()})
            js = np.nonzero(rows == i)[0]
            for j in js:
                k = int(dk_all[aa[j]])
                if k < 0:
                    continue
                R["deal_in"].append({**scene, "p": float(di[j]), "y": float(b["label_deal_in"][i][k])})
                for oo in range(N - 1):
                    R["deal_in_by"].append({**scene, "o": oo + 1, "p": float(dby[j][oo]), "y": float(b["label_ron_by"][i][oo][k])})
            jc = js[aa[js] == acts[i]] if len(js) else js
            if len(jc):
                chosen_j.append((i, int(jc[0]), scene))
        if chosen_j:
            ii = np.array([x[0] for x in chosen_j])
            jj = np.array([x[1] for x in chosen_j])
            bnp = {k: b[k] for k in ("seat", "kyoku_start_scores", "kyoku_start_info", "kyotaku_now", "reward_rank_points", "reward_coef", "reward_base")}
            c = contributions(ii, bb["winner_prob"].float().cpu().numpy()[jj], bb["delta_given_winner"].float().cpu().numpy()[jj],
                              bb["draw_delta"].float().cpu().numpy()[jj], pd["a"]["draw_tenpai"][torch.as_tensor(ii, device=dev)].float().cpu().numpy(),
                              bnp, e.rules, e.overrides(), ranker_net, N, cfg.stage3.start_points, dev)
            wp = bb["winner_prob"].float().cpu().numpy()[jj]
            wcp = torch.softmax(bb["win_class"].float(), -1).cpu().numpy()[jj] if "win_class" in bb else None
            dl = bb["delta"].float().cpu().numpy()[jj] * 10000.0
            for q, (i, j, scene) in enumerate(chosen_j):
                seat = int(b["seat"][i])
                rec = {**scene, "seat": seat, "winner": wp[q], "delta": dl[q], "v_change": float(c["change"][q]), "v_start": float(c["value"][q] - c["change"][q]),
                       "rank_probs": c["rank_probs"][q], "info": b["kyoku_start_info"][i].copy(), "preset": (b["reward_rank_points"][i][:N].copy(),
                                                                                                         float(b["reward_coef"][i]), float(b["reward_base"][i]))}
                if wcp is not None:
                    rec["win_class_p"] = wcp[q]
                pend_k[(int(b["game_id"][i]), int(b["kyoku_idx"][i]))].append(rec)
                pend_g[int(b["game_id"][i])].append(rec)
        b = env.step(b["decision_id"], acts.astype(np.int64))
        for r in b["kyoku_ends"]:
            kyoku_rec[(int(r["game_id"]), int(r["kyoku_idx"]))] = r
        for f in b["finished"]:
            if f.get("branch") is None:
                final[int(f["game_id"])] = ([int(x) for x in f["ranks"][:N]], [float(x) for x in f["rewards_normalized"][:N]])
    # 答えを付ける
    for (g, k), recs in pend_k.items():
        r = kyoku_rec.get((g, k))
        if r is None:
            continue
        for x in recs:
            s = x["seat"]
            w = r["winners"]
            x["winner_y"] = (w[0] - s) % N if w else N
            x["gap_pred"] = [x["delta"][0] - x["delta"][o] for o in (1, 2)]
            if "win_class_p" in x and "win_class" in r:
                # OBS_V2 §4：和了した人（相対の席）ごとの区分の答え（ダブロンは両方）。選んだ行動の行だけ（学習の答えと同じ）
                for o in range(N):
                    y = int(r["win_class"][(s + o) % N])
                    if y >= 0:
                        R["win_class"].append({**{k_: x[k_] for k_ in ("round", "rank", "gap", "riichi_any")}, "rel": o,
                                               "p": x["win_class_p"][o].copy(), "y": y})
            x["gap_true"] = [r["deltas"][s] - r["deltas"][(s + o) % N] for o in (1, 2)]
            if r["game_over"]:
                x["v_after"] = final.get(g, (None, [None] * N))[1][s]
            else:
                nx = r["next"]
                info = np.array([[nx["bakaze"], nx["kyoku"], nx["honba"], nx["kyotaku"], nx["oya"]]], np.int32)
                rp, coef, base = x["preset"]
                x["v_after"] = float(batch_value(ranker_net, info, np.array([nx["scores"][:N]], np.float64), np.array([s]), rp[None, :],
                                                 np.array([coef]), np.array([base]), N, cfg.stage3.start_points, dev)[0])
            R["chosen"].append(x)
    for g, recs in pend_g.items():
        if g in final:
            for x in recs:
                x["final_rel"] = [final[g][0][(x["seat"] + o) % N] for o in range(N)]
    R["chosen"] = [x for x in R["chosen"] if x.get("v_after") is not None and "final_rel" in x]
    return R


def summarize(R: dict, rows_filter=lambda x: True) -> dict:
    out = {}
    T = [x for x in R["tenpai"] if rows_filter(x)]
    if T:
        p, y = np.array([x["p"] for x in T]), np.array([x["y"] for x in T])
        nr = np.array([not x["riichi"] for x in T])
        out |= {"tenpai_auc": auc(p, y), "tenpai_brier": float(((p - y) ** 2).mean()), "tenpai_ece": ece(p, y),
                "tenpai_ece_no_riichi": ece(p[nr], y[nr]), "tenpai_pred_no_riichi": float(p[nr].mean()) if nr.any() else None,
                "tenpai_true_no_riichi": float(y[nr].mean()) if nr.any() else None, "n_tenpai_rows": len(T)}
    W = [x for x in R["waits"] if rows_filter(x)]
    if W:
        p = np.concatenate([x["p"] for x in W])
        y = np.concatenate([x["y"] for x in W])
        top3 = np.mean([float(x["y"][np.argsort(-x["p"])[:3]].sum() > 0) for x in W])
        out |= {"waits_auc": auc(p, y), "waits_top3": float(top3)}
    S = [x["ok"] for x in R["shanten"] if rows_filter(x)]
    if S:
        out["shanten_acc"] = float(np.mean(S))
    H = [x["mae"] for x in R["hand"] if rows_filter(x)]
    if H:
        out["hand_mae"] = float(np.mean(H))
    D = [x for x in R["deal_in"] if rows_filter(x)]
    if D:
        p, y = np.array([x["p"] for x in D]), np.array([x["y"] for x in D])
        out |= {"deal_in_auc": auc(p, y), "deal_in_brier": float(((p - y) ** 2).mean()), "deal_in_ece": ece(p, y)}
    DB = [x for x in R["deal_in_by"] if rows_filter(x)]
    for o in (1, 2):
        q = [x for x in DB if x["o"] == o]
        if q:
            out[f"deal_in_by{o}_ece"] = ece(np.array([x["p"] for x in q]), np.array([x["y"] for x in q]))
    C = [x for x in R["chosen"] if rows_filter(x)]
    if C:
        wp = np.stack([x["winner"] for x in C])
        wy = np.array([x["winner_y"] for x in C])
        out["winner_ce"] = float(-np.log(np.clip(wp[np.arange(len(C)), wy], 1e-9, 1)).mean())
        out["winner_ece"] = float(np.mean([ece(wp[:, c], (wy == c).astype(float)) for c in range(N + 1)]))
        gp = np.array([x["gap_pred"] for x in C], float)
        gt = np.array([x["gap_true"] for x in C], float)
        out["gap_bias"] = float((gp - gt).mean())
        out["gap_corr"] = float(np.corrcoef(gp.ravel(), gt.ravel())[0, 1]) if len(C) > 2 else None
        rp = np.stack([x["rank_probs"] for x in C])  # (B, 席, 着順)
        ry = np.zeros_like(rp)
        for q, x in enumerate(C):
            for s, rk in enumerate(x["final_rel"]):
                ry[q, s, rk - 1] = 1.0
        out["rank_brier"] = float(((rp - ry) ** 2).sum(-1).mean())
        out["rank_ece"] = ece(rp.ravel(), ry.ravel())
        vp = np.array([x["v_change"] for x in C])
        vt = np.array([x["v_after"] - x["v_start"] for x in C])
        out["v_change_bias"] = float((vp - vt).mean())
        out["v_change_corr"] = float(np.corrcoef(vp, vt)[0, 1]) if len(C) > 2 else None
        out["n_chosen"] = len(C)
    WC = [x for x in R.get("win_class", []) if rows_filter(x)]
    if WC:
        out |= win_class_metrics(np.stack([x["p"] for x in WC]), np.array([x["y"] for x in WC]))
    return out


WIN_CLASS_NAMES = ("under_mangan", "mangan", "haneman", "baiman", "sanbaiman", "yakuman")


def win_class_metrics(p: np.ndarray, y: np.ndarray) -> dict:
    """OBS_V2 §4：打点の区分の頭の較正。p は (行, 6) の確率、y は答えの区分。比べる相手は「全体の割合を言うだけの予測」
    （同じ行の区分の割合。答えから作るので、相手に少し有利［推測：外の割合を使うより厳しい比べ］）"""
    k = p.shape[1]
    freq = np.bincount(y, minlength=k) / len(y)
    ll = float(-np.log(np.clip(p[np.arange(len(y)), y], 1e-9, 1)).mean())
    ll_base = float(-np.log(np.clip(freq[y], 1e-9, 1)).mean())
    out = {"win_class_rows": int(len(y)), "win_class_logloss": ll, "win_class_logloss_base": ll_base,
           "win_class_logloss_gain": ll_base - ll}
    for c in range(k):
        out[f"win_class_ece_{WIN_CLASS_NAMES[c]}"] = ece(p[:, c], (y == c).astype(float))
        out[f"win_class_rate_{WIN_CLASS_NAMES[c]}"] = float(freq[c])
    # 倍満以上（3〜5）をまとめた 2 値
    pb = p[:, 3:].sum(1)
    yb = (y >= 3).astype(float)
    fb = float(yb.mean())
    bin_ll = lambda q: float(-(yb * np.log(np.clip(q, 1e-9, 1)) + (1 - yb) * np.log(np.clip(1 - q, 1e-9, 1))).mean())  # noqa: E731
    out |= {"win_class_baiman_plus_ece": ece(pb, yb), "win_class_baiman_plus_logloss": bin_ll(pb),
            "win_class_baiman_plus_logloss_base": bin_ll(np.full_like(pb, fb)), "win_class_baiman_plus_rate": fb}
    return out


SPLITS = {"all": lambda x: True}
for _g in ("east", "south12", "oorasu", "west"):
    SPLITS[f"round={_g}"] = lambda x, _g=_g: x["round"] == _g
for _r in (1, 2, 3):
    SPLITS[f"rank={_r}"] = lambda x, _r=_r: x["rank"] == _r
for _b in ("<4000", "4000-12000", ">=12000"):
    SPLITS[f"gap={_b}"] = lambda x, _b=_b: x["gap"] == _b
for _a in ("yes", "no"):
    SPLITS[f"riichi_any={_a}"] = lambda x, _a=_a: x["riichi_any"] == _a


def bootstrap(R: dict, keys=KEY_METRICS, reps: int = 30, seed: int = 0) -> dict:
    """主な指標の 95% 区間（対局ではなく行のブートストラップ。行の間の相関は見ないので、区間はやや狭い［推測］）。オーラスの点差の偏り oorasu_gap_bias も"""
    rng = np.random.default_rng(seed)
    vals = defaultdict(list)
    oorasu = SPLITS["round=oorasu"]
    for _ in range(reps):
        Rb = {k: [v[i] for i in rng.integers(0, len(v), len(v))] if v else [] for k, v in R.items()}
        s = summarize(Rb)
        for k in keys:
            if s.get(k) is not None:
                vals[k].append(s[k])
        g = summarize({"tenpai": [], "waits": [], "shanten": [], "hand": [], "deal_in": [], "deal_in_by": [], "chosen": Rb["chosen"]}, oorasu).get("gap_bias")
        if g is not None:
            vals["oorasu_gap_bias"].append(g)
    return {k: [float(np.quantile(v, 0.025)), float(np.quantile(v, 0.975))] for k, v in vals.items() if v}


def measure(model, behavior_fixed, cfg, games: int, seed: int, dev, ranker_net) -> dict:
    out = {}
    for mode in ("sample", "greedy", "fixed"):
        R = collect(model, behavior_fixed if mode == "fixed" else model, cfg, games, seed + {"sample": 0, "greedy": 1, "fixed": 2}[mode],
                    "greedy" if mode == "fixed" else mode, dev, ranker_net)
        out[mode] = {"splits": {k: summarize(R, f) for k, f in SPLITS.items()}, "ci95": bootstrap(R)}
    return out


def alerts(rows: list[dict], base: dict) -> list[str]:
    """知らせ：出発点より有意に悪い（区間が出発点の値を超える）・3 回続けて伸びない・オーラスの点差の偏りが大きくなった（greedy と sample）"""
    out = []
    if not rows:
        return out
    cur = rows[-1]["metrics"]
    for mode in ("sample", "greedy", "fixed"):
        b = base[mode]["splits"]["all"]
        c = cur[mode]["splits"]["all"]
        ci = cur[mode]["ci95"]
        for k in KEY_METRICS:
            if b.get(k) is None or k not in ci:
                continue
            lo, hi = ci[k]
            if (k in LOWER_IS_BETTER and lo > b[k]) or (k not in LOWER_IS_BETTER and hi < b[k]):
                out.append(f"{mode}:{k} worse than baseline ({c.get(k):.4f} vs {b[k]:.4f}, ci {lo:.4f}..{hi:.4f})")
        bo = (base[mode]["splits"].get("round=oorasu") or {}).get("gap_bias")
        co = (cur[mode]["splits"].get("round=oorasu") or {}).get("gap_bias")
        cio = ci.get("oorasu_gap_bias")
        # オーラスの点差の偏りが大きくなった：区間が出発点の値を外れ、出発点より 0 から遠い（揺れが大きいので区間で見る）
        if bo is not None and co is not None and cio is not None and abs(co) > abs(bo) and not (cio[0] <= bo <= cio[1]):
            out.append(f"{mode}:oorasu gap_bias grew ({co:.0f} vs baseline {bo:.0f}, ci {cio[0]:.0f}..{cio[1]:.0f})")
    if len(rows) >= 3:
        for mode in ("sample", "fixed"):
            for k in ("tenpai_ece_no_riichi", "waits_auc", "deal_in_ece"):
                seq = [r["metrics"][mode]["splits"]["all"].get(k) for r in rows[-3:]] + [None]
                prev = [r["metrics"][mode]["splits"]["all"].get(k) for r in rows[-4:-3]]
                if prev and prev[0] is not None and all(v is not None for v in seq[:3]):
                    better = [(v < prev[0]) if k in LOWER_IS_BETTER else (v > prev[0]) for v in seq[:3]]
                    if not any(better):
                        out.append(f"{mode}:{k} no improvement in 3 evals")
    return out


def load_ranker_net(ckpt: Path, n: int, dev):
    from .stage3 import RankNet

    st = torch.load(ckpt, map_location="cpu", weights_only=False)["stage3"]
    net = RankNet(n, st["hidden"])
    net.load_state_dict(st["net"])
    return net.to(dev).eval()


def model_for(run: Path, upd: int, cfg) -> Path | None:
    p = run / "models" / f"snap_u{upd:07d}.pt"
    if p.exists():
        return p
    if upd == 0 and cfg.init_from and Path(cfg.init_from).exists():
        return Path(cfg.init_from)
    return None


def main() -> None:
    from .config import from_dict
    from .train import load_model_file

    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--baseline", required=True, help="出発点（u560）のモデルのファイル")
    ap.add_argument("--fixed-model", required=True, help="固定の局面を打つモデル（u560）")
    ap.add_argument("--ranker-ckpt", required=True, help="答えの V・着順に使う着順の予測の仕組み（u560 のチェックポイント）")
    ap.add_argument("--games", type=int, default=150)
    ap.add_argument("--seed", type=int, default=20261211)
    ap.add_argument("--memory-fraction", type=float, default=0.08)
    ap.add_argument("--poll", type=float, default=120.0)
    ap.add_argument("--once", action="store_true")
    a = ap.parse_args()
    run = Path(a.run)
    while not (run / "config.json").exists():
        time.sleep(a.poll)
    cfg = from_dict(json.loads((run / "config.json").read_text(encoding="utf-8")))
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    if dev.type == "cuda":
        torch.cuda.set_per_process_memory_fraction(a.memory_fraction)
    torch.set_num_threads(2)
    log = JsonlLog(run / "predict_monitor.jsonl")
    ranker = load_ranker_net(Path(a.ranker_ckpt), N, dev)
    fixed = load_model_file(Path(a.fixed_model), dev)
    rows = read_jsonl(run / "predict_monitor.jsonl")
    base = next((r["metrics"] for r in rows if r["update"] == "baseline"), None)
    if base is None:
        t0 = time.time()
        base = measure(load_model_file(Path(a.baseline), dev), fixed, cfg, a.games, a.seed, dev, ranker)
        log.append({"update": "baseline", "model": str(a.baseline), "seconds": round(time.time() - t0), "time": time.time(), "metrics": base})
    last_activity = time.time()
    while True:
        rows = read_jsonl(run / "predict_monitor.jsonl")
        done = {r["update"] for r in rows}
        todo = [int(r["update"]) for r in read_jsonl(run / "eval.jsonl") if int(r["update"]) not in done]
        for upd in todo:
            p = model_for(run, upd, cfg)
            if p is None:
                log.append({"update": upd, "skipped": "no snapshot", "time": time.time()})
                continue
            t0 = time.time()
            m = measure(load_model_file(p, dev), fixed, cfg, a.games, a.seed, dev, ranker)
            hist = [r for r in read_jsonl(run / "predict_monitor.jsonl") if isinstance(r["update"], int) and "metrics" in r] + [{"metrics": m}]
            al = alerts(hist, base)
            log.append({"update": upd, "model": str(p), "seconds": round(time.time() - t0), "time": time.time(), "metrics": m, "alerts": al})
            last_activity = time.time()
            print(f"predict_monitor u{upd}: {len(al)} alerts", flush=True)
        if a.once:
            break
        stop = (run / "STOP").exists() or any(e.get("event") == "watchdog_end" for e in read_jsonl(run / "watchdog.jsonl"))
        if stop and time.time() - last_activity > 3600:
            break
        time.sleep(a.poll)


if __name__ == "__main__":
    main()
