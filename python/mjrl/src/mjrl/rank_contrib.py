"""候補ごとの「着順への寄与」をまとめて出す（2026-12-11、オーナーの指示 5-4。s3b の下ごしらえ：学習の中で出すときの重さを測る）。

中身は注釈の `value_outlook.change`（mjrl.rank_forecast）と同じ：予測の頭の局の終わり方（和了する人ごと・流局は親の聴牌・不聴）ごとに、
局の後の持ち点からエンジン（mj_py.after_kyoku_batch）で次の局か半荘の終わりを出し、V（mjrl.stage3.value と同じ定義）を場合の確率で混ぜ、
局の始まりの V を引く。違いは、全部の候補・場合を 1 回のエンジンの呼び出しと 1 回の着順の予測（GPU でも）でまとめて出すこと。
学習・評価・方策の観測は変えない（この段では測るだけ）
"""

from __future__ import annotations

import mj_py
import numpy as np
import torch

from .stage3 import perms


def state_features_batch(info: np.ndarray, scores: np.ndarray, n: int, start_points: int, dev) -> tuple[torch.Tensor, torch.Tensor]:
    """stage3.state_features をまとめて（info：行 × [場風, 何局目, 本場, 供託, 親]、scores：行 × 人数）"""
    b = len(info)
    info_t = torch.as_tensor(info, dtype=torch.float32, device=dev)
    sc = torch.as_tensor(scores[:, :n], dtype=torch.float32, device=dev)
    seat = torch.zeros(b, n, 2 + n, device=dev)
    seat[:, :, 0] = (sc - start_points) / 10000.0
    seat[:, :, 1] = (torch.arange(n, device=dev).unsqueeze(0) == info_t[:, 4:5]).float()
    seat[:, :, 2:] = torch.eye(n, device=dev).unsqueeze(0)
    table = torch.zeros(b, 8, device=dev)
    table[torch.arange(b, device=dev), info_t[:, 0].clamp(max=3).long()] = 1.0
    table[:, 4] = info_t[:, 1] / 4.0
    table[:, 5] = info_t[:, 2] / 10.0
    table[:, 6] = info_t[:, 3] / 10.0
    table[:, 7] = (info_t[:, 0] * n + info_t[:, 1] - 1) / (2 * n)
    return seat, table


@torch.no_grad()
def batch_value(net, info: np.ndarray, scores: np.ndarray, seats: np.ndarray, rank_points: np.ndarray, coef: np.ndarray, base: np.ndarray,
                n: int, start_points: int, dev, marginals: bool = False):
    """V(状態, 席) をまとめて（net が None なら版 0：今の持ち点の順位と持ち点）。marginals なら席ごとの着順の確率 (B, n 席, n 着順) も"""
    pl = np.array(perms(n))  # (P, n)
    if net is None:
        from .stage3 import rule_ranks

        rks = np.array([rule_ranks(tuple(int(x) for x in s[:n])) for s in scores]).reshape(-1, n)
        rk = rks[np.arange(len(rks)), seats]
        v = rank_points[np.arange(len(rk)), rk] + coef * (scores[np.arange(len(rk)), seats] - base)
        return (v, np.eye(n)[rks]) if marginals else v
    seat_f, table_f = state_features_batch(info, scores, n, start_points, dev)
    pl_logit, adj = net(seat_f, table_f)
    p = torch.softmax(pl_logit.float(), -1)  # (B, P)
    seats_t = torch.as_tensor(seats, device=dev).long()
    rp = torch.as_tensor(rank_points[:, :n], dtype=torch.float32, device=dev)  # (B, n)
    pl_t = torch.as_tensor(pl, device=dev).long()  # (P, n)
    rank_of_seat = pl_t[:, seats_t].T  # (B, P)：並びごとのその席の着順
    v_rank = (p * torch.gather(rp, 1, rank_of_seat)).sum(1)
    exp_score = torch.as_tensor(scores[:, :n], dtype=torch.float32, device=dev) + adj.float() * 10000.0
    v_score = torch.as_tensor(coef, dtype=torch.float32, device=dev) * (exp_score[torch.arange(len(seats), device=dev), seats_t]
                                                                        - torch.as_tensor(base, dtype=torch.float32, device=dev))
    v = (v_rank + v_score).double().cpu().numpy()
    if not marginals:
        return v
    onehot = torch.nn.functional.one_hot(pl_t, n).float()  # (P, n 席, n 着順)
    return v, torch.einsum("bp,psk->bsk", p, onehot).double().cpu().numpy()


def contributions(rows: np.ndarray, winner_prob: np.ndarray, dgw: np.ndarray, draw_delta: np.ndarray, draw_tenpai: np.ndarray, b: dict,
                  rules: str, overrides: str, net, n: int, start_points: int, dev, delta_scale: float = 10000.0) -> dict[str, np.ndarray]:
    """候補 j（行 rows[j]）ごとの {"value": 局の後の V の見込み, "change": − 局の始まりの V}。
    winner_prob (P, n+1)、dgw (P, n, n)（相対の席、1 万点単位）、draw_delta (P, n)、draw_tenpai (P, n)（その候補の行の、相対の席ごとの流局の聴牌）"""
    P = len(rows)
    seat = b["seat"][rows].astype(np.int64)
    info = b["kyoku_start_info"][rows].astype(np.int32)
    start = b["kyoku_start_scores"][rows][:, :n].astype(np.int64)
    oya = info[:, 4].astype(np.int64)
    rel_to_abs = (seat[:, None] + np.arange(n)[None, :]) % n  # (P, n)：相対の席 r → 席
    # 相対の並びの点数の移動を席の並びに
    def to_abs(d_rel):  # (P, n) → (P, n)
        out = np.zeros_like(d_rel)
        np.put_along_axis(out, rel_to_abs, d_rel, axis=1)
        return out

    K = n + 2
    after = np.zeros((P, K, n), np.int64)
    prob = np.zeros((P, K))
    hora = np.zeros((P, K), np.int32)
    flag = np.zeros((P, K), np.int32)
    kt = np.zeros((P, K), np.int32)
    for w in range(n):
        after[:, w] = start + to_abs(np.rint(dgw[:, w] * delta_scale).astype(np.int64))
        prob[:, w] = winner_prob[:, w]
        hora[:, w] = 1
        flag[:, w] = ((seat + w) % n == oya).astype(np.int32)
    q_oya = draw_tenpai[np.arange(P), (oya - seat) % n]
    da = start + to_abs(np.rint(draw_delta * delta_scale).astype(np.int64))
    for k, (f, pq) in enumerate(((1, q_oya), (0, 1.0 - q_oya))):
        after[:, n + k] = da
        prob[:, n + k] = winner_prob[:, n] * pq
        flag[:, n + k] = f
        kt[:, n + k] = b["kyotaku_now"][rows]
    flat = lambda x: x.reshape(P * K, *x.shape[2:])  # noqa: E731
    res = mj_py.after_kyoku_batch(rules, overrides, np.repeat(info, K, axis=0), np.repeat(start, K, axis=0).astype(np.int32),
                                  flat(after).astype(np.int32), flat(kt), flat(hora), flat(flag))
    over = res["game_over"].astype(bool)
    rp = np.repeat(b["reward_rank_points"][rows][:, :n].astype(np.float64), K, axis=0)
    coef = np.repeat(b["reward_coef"][rows].astype(np.float64), K)
    base = np.repeat(b["reward_base"][rows].astype(np.float64), K)
    st_seat = np.repeat(seat, K)
    v = np.zeros(P * K)
    marg = np.zeros((P * K, n, n))
    if over.any():
        ro = res["ranks"][over].astype(np.int64) - 1
        marg[over] = np.eye(n)[ro]
        rk = res["ranks"][over][np.arange(int(over.sum())), st_seat[over]] - 1
        v[over] = rp[over][np.arange(len(rk)), rk] + coef[over] * (res["next_scores"][over][np.arange(len(rk)), st_seat[over]] - base[over])
    nx = ~over
    if nx.any():
        v[nx], marg[nx] = batch_value(net, res["next_info"][nx], res["next_scores"][nx].astype(np.float64), st_seat[nx], rp[nx], coef[nx], base[nx],
                                      n, start_points, dev, marginals=True)
    v = v.reshape(P, K)
    mass = np.maximum(prob.sum(1), 1e-12)
    ve = (prob * v).sum(1) / mass
    m_abs = (prob[:, :, None, None] * marg.reshape(P, K, n, n)).sum(1) / mass[:, None, None]  # (P, 席, 着順)
    m_rel = np.take_along_axis(m_abs, rel_to_abs[:, :, None].repeat(n, 2), axis=1)  # 相対の席の順
    v0 = batch_value(net, info, start.astype(np.float64), seat, b["reward_rank_points"][rows][:, :n].astype(np.float64),
                     b["reward_coef"][rows].astype(np.float64), b["reward_base"][rows].astype(np.float64), n, start_points, dev)
    return {"value": ve, "change": ve - v0, "rank_probs": m_rel}


# 2026-12-11（s3b）：方策の候補ごとの項（model.pred_policy3）が読む材料の数。並び：放銃 1・相手ごとの放銃 2・和了する人 4・
# 和了した人ごとの点の動き 9（1 万点単位）・この局の点の動き 3・各相手との点差の変化 2・待ちの残り 2・局の後の着順の確率 9（相対の席 × 着順）・
# 期待の着順 3（÷ 3）・局の後の V の見込み 1・着順への寄与（V の変化 × 10）1
POLICY3_FEATS = 37


def policy3_features(model, out, t: dict) -> torch.Tensor:
    """forward の出力 out（予測の頭）と行の材料 t から、候補ごとの材料 (P, POLICY3_FEATS)。予測は止めた値（勾配を流さない）"""
    n = 3
    pd = out.pred
    bb = pd["b"]
    rows = pd["rows"]
    missing = [k for k in ("seat", "kyoku_start_scores", "kyoku_start_info", "kyotaku_now", "reward_rank_points", "reward_coef", "reward_base")
               if k not in t]
    if missing:
        raise ValueError(f"pred_policy3 needs {missing} in the batch (rollout.TENSOR_KEYS, mj-py 2026-12-10)")
    rows_np = rows.cpu().numpy()
    b = {k: t[k].cpu().numpy() for k in ("seat", "kyoku_start_scores", "kyoku_start_info", "kyotaku_now", "reward_rank_points", "reward_coef",
                                           "reward_base")}
    rules, overrides, start_points = model.rank_env
    net = model.rank_net if bool(model.rank_net_ready) else None
    wp = bb["winner_prob"].detach().float()
    dgw = bb["delta_given_winner"].detach().float()
    delta = bb["delta"].detach().float()
    c = contributions(rows_np, wp.cpu().numpy(), dgw.cpu().numpy(), bb["draw_delta"].detach().float().cpu().numpy(),
                      pd["a"]["draw_tenpai"][rows].detach().float().cpu().numpy(), b, rules, overrides, net, n, start_points, wp.device,
                      pd.get("delta_scale", 10000.0))
    dev = wp.device
    rp = torch.as_tensor(c["rank_probs"], dtype=torch.float32, device=dev)  # (P, n, n)
    exp_rank = (rp * torch.arange(1, n + 1, device=dev).float()).sum(-1) / n
    gap = delta[:, :1] - delta[:, 1:]
    x = torch.cat([bb["deal_in_prob"].detach().float().unsqueeze(-1), bb["deal_in_by"].detach().float(), wp, dgw.reshape(len(rows_np), -1), delta, gap,
                   pd["wait_wall"].detach().float().unsqueeze(-1), pd["wait_visible"].detach().float().unsqueeze(-1), rp.reshape(len(rows_np), -1), exp_rank,
                   torch.as_tensor(c["value"], dtype=torch.float32, device=dev).unsqueeze(-1),
                   torch.as_tensor(c["change"] * 10.0, dtype=torch.float32, device=dev).unsqueeze(-1)], -1)
    assert x.shape[1] == POLICY3_FEATS, x.shape
    return x


def add_policy3(model, out, t: dict):
    """候補ごとの項 pred_policy3（材料 ＋ 幹の状態の写し）を logits に足した Output"""
    import dataclasses

    pd = out.pred
    if pd is None or len(pd["rows"]) == 0:
        return out
    x = policy3_features(model, out, t)
    # 2026-12-11（オーナーの判断 案 C）：幹の状態の写しは勾配を止める（予測は読みとして育て、判断はそれを使う。方策の項が幹を動かさない）
    hp = model.p3_h(pd["h"][pd["rows"]].float().detach())
    term = model.pred_policy3(torch.cat([x, hp], -1)).squeeze(-1).float()
    logits = out.logits.index_put((pd["rows"], pd["acts"]), term, accumulate=True)
    return dataclasses.replace(out, logits=logits)
