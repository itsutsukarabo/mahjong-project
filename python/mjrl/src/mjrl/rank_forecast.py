"""③ の注釈：候補ごとの「半荘の最後の着順の予測」（2026-12-10、オーナーの判断 案 A。LOG_FORMAT §6.1 の `rank`）。

作り方（注釈を作るときの計算だけ。学習・評価・方策の観測は変えない）：
1. 予測の頭（predict_v2 の段 B）の「この局の終わり方」の場合分け：和了する人ごと（winner_prob）と流局
2. 場合ごとの局の後の持ち点 ＝ 局の始まりの持ち点 ＋ 点数の移動（和了は delta_given_winner、流局は draw_delta〔聴牌料の期待値 − 立直棒〕）。
   流局は、親が聴牌か不聴かでさらに分ける（draw_tenpai の親の確率で混ぜる）
3. 場合ごとに、エンジン（mj_py.after_kyoku）で次の局の始まりの状態か半荘の終わりを出す（ルールは Python に書かない）
4. 次の局があれば ③ の着順の予測（mjrl.stage3、その対局で使っている版）の並びの確率から席ごとの着順の確率、半荘が終わればエンジンの順位
5. 場合の確率で混ぜる。出すのは相対の席の順（自分 0・下家 1・…）の 1 位〜n 位の確率と、期待の着順（1 始まり）

近似（推測を含む）：和了の点数の移動は予測の期待値（打点の幅は見ない）、途中流局は流局に含めて荒牌流局として扱う、
流局の次の局の供託は判断のときの供託（この後の立直は見ない）、ダブロンは見ない
"""

from __future__ import annotations

import mj_py
import numpy as np

from .stage3 import KState


def rank_marginals(p_perm: np.ndarray, perm_list: list[tuple[int, ...]], n: int) -> np.ndarray:
    """並びの確率 (B, P) → 席ごとの着順の確率 (B, n 席, n 着順)"""
    pl = np.array(perm_list)  # (P, n)：席 i の着順（0 始まり）
    oh = np.eye(n)[pl]  # (P, n, n)
    return np.einsum("bp,psk->bsk", p_perm, oh)


def forecast_cases(rules: str, overrides: str, start: KState, seat: int, kyotaku_now: int, winner_prob: np.ndarray, dgw: np.ndarray,
                   draw_delta: np.ndarray, draw_tenpai: np.ndarray, n: int) -> list[tuple[float, dict]]:
    """1 つの候補の場合分け：[(確率, mj_py.after_kyoku の結果)]。予測の値は相対の席の順（自分 0）、点数の移動は 1 万点単位"""
    sd = {"scores": list(start.scores[:n]), "bakaze": start.bakaze, "kyoku": start.kyoku, "honba": start.honba, "kyotaku": start.kyotaku,
          "oya": start.oya}
    absolute = lambda rel: [int(rel[(a - seat) % n]) for a in range(n)]  # noqa: E731  相対の席の並び → 席の並び
    base = np.array(start.scores[:n], dtype=np.int64)
    out = []
    for w in range(n):
        p = float(winner_prob[w])
        if p <= 0:
            continue
        d = absolute(np.rint(dgw[w] * 10000.0).astype(np.int64))
        winner_abs = (seat + w) % n
        res = mj_py.after_kyoku(rules, overrides, sd, [int(x) for x in base + np.array(d)], 0, True, winner_abs == start.oya)
        out.append((p, res))
    p_draw = float(winner_prob[n])
    if p_draw > 0:
        d = absolute(np.rint(draw_delta * 10000.0).astype(np.int64))
        after = [int(x) for x in base + np.array(d)]
        q = float(draw_tenpai[(start.oya - seat) % n])
        for flag, pq in ((True, q), (False, 1.0 - q)):
            if pq > 0:
                out.append((p_draw * pq, mj_py.after_kyoku(rules, overrides, sd, after, int(kyotaku_now), False, flag)))
    return out


def mix(cases_by_cand: list[list[tuple[float, dict]]], predictor, seat: int, n: int) -> list[dict]:
    """候補ごとの場合分けを混ぜる。次の局の状態はまとめて着順の予測にかける"""
    states, where = [], []
    for ci, cases in enumerate(cases_by_cand):
        for k, (_, res) in enumerate(cases):
            if not res["game_over"]:
                states.append(KState.from_dict(res["next"]))
                where.append((ci, k))
    marg = {}
    if states:
        p_perm, _ = predictor.predict(states)
        m = rank_marginals(np.asarray(p_perm, dtype=np.float64), predictor.perm_list, n)
        marg = {w: m[i] for i, w in enumerate(where)}
    out = []
    for ci, cases in enumerate(cases_by_cand):
        tot = np.zeros((n, n))
        mass = 0.0
        for k, (p, res) in enumerate(cases):
            if res["game_over"]:
                r = np.zeros((n, n))
                for s, rk in enumerate(res["ranks"]):
                    r[s, int(rk) - 1] = 1.0
            else:
                r = marg[(ci, k)]
            tot += p * r
            mass += p
        tot /= max(mass, 1e-12)
        rel = tot[[(seat + o) % n for o in range(n)]]  # 相対の席の順
        out.append({"probs": [[round(float(x), 4) for x in row] for row in rel],
                    "expected": [round(float((row * np.arange(1, n + 1)).sum()), 3) for row in rel]})
    return out


def rank_annotation(out, li: int, start: KState, seat: int, kyotaku_now: int, rules: str, overrides: str, predictor, n: int) -> dict[int, dict]:
    """forward の出力 out の行 li の合法な候補ごとの `rank`（行動の番号 → {"probs", "expected"}）。予測の頭（predict_v2）がなければ空"""
    pd = getattr(out, "pred", None)
    if pd is None or not pd.get("v2"):
        return {}
    b = pd["b"]
    js = [int(j) for j in np.nonzero(pd["rows"].cpu().numpy() == li)[0]]
    if not js:
        return {}
    draw_t = pd["a"]["draw_tenpai"][li].float().cpu().numpy()
    cases = []
    for j in js:
        cases.append(forecast_cases(rules, overrides, start, seat, kyotaku_now, b["winner_prob"][j].float().cpu().numpy(),
                                    b["delta_given_winner"][j].float().cpu().numpy(), b["draw_delta"][j].float().cpu().numpy(), draw_t, n))
    res = mix(cases, predictor, seat, n)
    return {int(pd["acts"][j]): r for j, r in zip(js, res)}
