"""③ の注釈：候補ごとの「半荘の最後の着順の予測」（2026-12-10、オーナーの判断 案 A。LOG_FORMAT §6.1 の `rank`）。

作り方（注釈を作るときの計算だけ。学習・評価・方策の観測は変えない）：
1. 予測の頭（predict_v2 の段 B）の「この局の終わり方」の場合分け：和了する人ごと（winner_prob）と流局
2. 場合ごとの局の後の持ち点 ＝ 局の始まりの持ち点 ＋ 点数の移動（和了は delta_given_winner、流局は draw_delta〔聴牌料の期待値 − 立直棒〕）。
   流局は、親が聴牌か不聴かでさらに分ける（draw_tenpai の親の確率で混ぜる）
3. 場合ごとに、エンジン（mj_py.after_kyoku）で次の局の始まりの状態か半荘の終わりを出す（ルールは Python に書かない）
4. 次の局があれば ③ の着順の予測（mjrl.stage3、その対局で使っている版）の並びの確率から席ごとの着順の確率、半荘が終わればエンジンの順位
5. 場合の確率で混ぜる。出すのは相対の席の順（自分 0・下家 1・…）の 1 位〜n 位の確率と、期待の着順（1 始まり）
6. あわせて（2026-12-10、オーナーの指示 4）：判断した席の V（mjrl.stage3.value と同じ定義：Σ P(着順) × 順位点 ＋ 係数 ×（持ち点の期待値 − 基準点）。
   半荘が終われば本当の報酬と同じ式）の、局の後の見込み（場合の確率で混ぜる）と、局の始まりの V からの変化。
   各相手との点差の変化の期待値（自分の点数の移動 − その相手の点数の移動、この局の期待値。予測の頭の delta から）

近似（推測を含む）：和了の点数の移動は予測の期待値（打点の幅は見ない）、途中流局は流局に含めて荒牌流局として扱う、
流局の次の局の供託は判断のときの供託（この後の立直は見ない）、ダブロンは見ない
"""

from __future__ import annotations

import mj_py
import numpy as np

from .stage3 import KState, Preset, value, value_from


def rank_marginals(p_perm: np.ndarray, perm_list: list[tuple[int, ...]], n: int) -> np.ndarray:
    """並びの確率 (B, P) → 席ごとの着順の確率 (B, n 席, n 着順)"""
    pl = np.array(perm_list)  # (P, n)：席 i の着順（0 始まり）
    oh = np.eye(n)[pl]  # (P, n, n)
    return np.einsum("bp,psk->bsk", p_perm, oh)


def forecast_cases(rules: str, overrides: str, start: KState, seat: int, kyotaku_now: int, winner_prob: np.ndarray, dgw: np.ndarray,
                   draw_delta: np.ndarray, draw_tenpai: np.ndarray, n: int, delta_scale: float = 10000.0) -> list[tuple[float, dict]]:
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
        d = absolute(np.rint(dgw[w] * delta_scale).astype(np.int64))
        winner_abs = (seat + w) % n
        res = mj_py.after_kyoku(rules, overrides, sd, [int(x) for x in base + np.array(d)], 0, True, winner_abs == start.oya)
        out.append((p, res))
    p_draw = float(winner_prob[n])
    if p_draw > 0:
        d = absolute(np.rint(draw_delta * delta_scale).astype(np.int64))
        after = [int(x) for x in base + np.array(d)]
        q = float(draw_tenpai[(start.oya - seat) % n])
        for flag, pq in ((True, q), (False, 1.0 - q)):
            if pq > 0:
                out.append((p_draw * pq, mj_py.after_kyoku(rules, overrides, sd, after, int(kyotaku_now), False, flag)))
    return out


def mix(cases_by_cand: list[list[tuple[float, dict]]], predictor, seat: int, n: int, preset: Preset | None = None,
        v_start: float | None = None, presets_all: list[Preset] | None = None) -> list[dict]:
    """候補ごとの場合分けを混ぜる。次の局の状態はまとめて着順の予測にかける。
    返り値：候補ごとに {"rank": {"probs", "expected"}, "value": {"expected", "change"}}（preset がなければ value は None）。
    presets_all（席の番号の順の、全員の報酬のプリセット）があれば、value に全員の V の見込み "seats"（相対の席の順、0 ＝ 自分。同じ式）も（2026-12-11）"""
    states, where = [], []
    for ci, cases in enumerate(cases_by_cand):
        for k, (_, res) in enumerate(cases):
            if not res["game_over"]:
                states.append(KState.from_dict(res["next"]))
                where.append((ci, k))
    marg, vals, vals_all = {}, {}, {}
    if states:
        p_perm, sc = predictor.predict(states)
        m = rank_marginals(np.asarray(p_perm, dtype=np.float64), predictor.perm_list, n)
        marg = {w: m[i] for i, w in enumerate(where)}
        if preset is not None:
            v = value_from(p_perm, sc, predictor.perm_list, n, [seat] * len(states), [preset] * len(states))
            vals = {w: float(v[i]) for i, w in enumerate(where)}
        if presets_all is not None:
            va = np.stack([value_from(p_perm, sc, predictor.perm_list, n, [s] * len(states), [presets_all[s]] * len(states)) for s in range(n)], 1)
            vals_all = {w: va[i] for i, w in enumerate(where)}
    out = []
    for ci, cases in enumerate(cases_by_cand):
        tot = np.zeros((n, n))
        vsum = 0.0
        vall = np.zeros(n)
        mass = 0.0
        for k, (p, res) in enumerate(cases):
            if res["game_over"]:
                r = np.zeros((n, n))
                for s, rk in enumerate(res["ranks"]):
                    r[s, int(rk) - 1] = 1.0
                if preset is not None:
                    # 半荘の終わり：本当の報酬と同じ式（順位点 ＋ 係数 ×（終局の持ち点 − 基準点））
                    v = preset.rank_points[int(res["ranks"][seat]) - 1] + preset.coef * (float(res["scores"][seat]) - preset.base)
                if presets_all is not None:
                    va = np.array([presets_all[s].rank_points[int(res["ranks"][s]) - 1] + presets_all[s].coef * (float(res["scores"][s]) - presets_all[s].base)
                                   for s in range(n)])
            else:
                r = marg[(ci, k)]
                v = vals.get((ci, k), 0.0)
                va = vals_all.get((ci, k))
            tot += p * r
            if preset is not None:
                vsum += p * v
            if presets_all is not None:
                vall += p * va
            mass += p
        tot /= max(mass, 1e-12)
        rel = tot[[(seat + o) % n for o in range(n)]]  # 相対の席の順
        item = {"rank": {"probs": [[round(float(x), 4) for x in row] for row in rel],
                         "expected": [round(float((row * np.arange(1, n + 1)).sum()), 3) for row in rel]},
                "value": None}
        if preset is not None:
            ve = vsum / max(mass, 1e-12)
            item["value"] = {"expected": round(ve, 4), "change": round(ve - v_start, 4) if v_start is not None else None}
            # 丸める前の値（rank_annotation が選んだ手との差 vs_chosen_pt に使う。注釈には書かない）
            item["_expected_raw"] = ve
            if presets_all is not None:
                # 全員の V の見込み（相対の席の順、小数 4 桁。自分の分は expected と同じ値）
                item["value"]["seats"] = [round(ve, 4)] + [round(float(vall[(seat + o) % n] / max(mass, 1e-12)), 4) for o in range(1, n)]
        out.append(item)
    return out


def vs_chosen(fc: dict[int, dict], chosen: int) -> dict[int, float]:
    """2026-12-12（オーナーの決定、D-166 の 4）：候補ごとの「選んだ手との差」（pt、行動の番号 → その候補の expected_pt − 選んだ行動の expected_pt）。
    丸める前の値どうしで引き、最後に小数 1 桁にする（選んだ行動と同じ候補は 0.0）。選んだ行動の pt がなければ空"""
    base = fc.get(chosen, {}).get("_expected_pt_raw")
    if base is None:
        return {}
    return {j: round(r["_expected_pt_raw"] - base, 1) + 0.0 for j, r in fc.items() if r.get("_expected_pt_raw") is not None}


def points_annotation(out, li: int, n: int, moved: float | None) -> dict[int, dict]:
    """フィーバーの②（オーナー 2026-12-25）：着順の予測を通さず、点のまま value_outlook と同じ形の注釈（行動の番号 → {"value", "gap"}）。
    予測の頭の段 B の候補ごとの局の点の移動 delta（1 局戦では局の終わりの持ち点 − 局の始め、レーキの後。② の報酬 × score_scale と同じもの）×
    delta_scale の自分の分を expected_pt に、change_pt は「これからの見込み」＝ expected_pt − moved（この局で今までに動いた点）。
    単位は点（value.unit = "points"。③ の行は unit を書かないので pt）。gap は rank_annotation と同じ式。予測の頭（predict_v2）がなければ空。
    丸める前の値 `_expected_pt_raw` も返す（vs_chosen が選んだ手との差に使う。注釈には書かない）"""
    pd = getattr(out, "pred", None)
    if pd is None or not pd.get("v2"):
        return {}
    b = pd["b"]
    js = [int(j) for j in np.nonzero(pd["rows"].cpu().numpy() == li)[0]]
    sc = float(pd.get("delta_scale", 10000.0))
    res: dict[int, dict] = {}
    for j in js:
        d = b["delta"][j].float().cpu().numpy().astype(np.float64) * sc
        raw = float(d[0])
        res[int(pd["acts"][j])] = {"value": {"unit": "points", "expected_pt": round(raw, 1) + 0.0, "change_pt": round(raw - float(moved), 1) + 0.0 if moved is not None else None},
                                   "gap": [int(round(float(d[0] - d[o]))) for o in range(1, n)], "_expected_pt_raw": raw}
    return res


def preset_of(p: dict, n: int) -> Preset:
    """mj_py.reward_presets の 1 つ（割ってそろえる前の pt）から、正規化した Preset（③ の V の式に使う形）"""
    s = p["scale"]
    return Preset(tuple(x / s for x in p["rank_points"][:n]) + (0.0,) * (4 - n), p["score_coef"] / s, p["score_base"])


def match_preset(preset: Preset, n: int = 3) -> dict | None:
    """行の報酬の設定（正規化した順位点・係数・基準点）から、プリセット（id・正規化の幅 scale）を探す（2026-12-11、注釈の pt）。見つからなければ None"""
    for p in _presets(n):
        s = p["scale"]
        if (abs(p["score_base"] - preset.base) == 0 and abs(p["score_coef"] / s - preset.coef) < 1e-6
                and all(abs(r / s - x) < 1e-4 for r, x in zip(p["rank_points"], preset.rank_points[:n]))):
            return p
    return None


_PRESETS: dict[int, list] = {}


def _presets(n: int) -> list:
    if n not in _PRESETS:
        _PRESETS[n] = mj_py.reward_presets(n)
    return _PRESETS[n]


def rank_annotation(out, li: int, start: KState, seat: int, kyotaku_now: int, rules: str, overrides: str, predictor, n: int,
                    preset: Preset | None = None, preset_ids: list[int] | None = None) -> dict[int, dict]:
    """forward の出力 out の行 li の合法な候補ごとの注釈（行動の番号 → {"rank", "value", "gap"}）。予測の頭（predict_v2）がなければ空。
    gap：各相手（相対の席 1〜n−1）との点差の変化の期待値（点、自分の点数の移動 − その相手の点数の移動）"""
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
                                    b["delta_given_winner"][j].float().cpu().numpy(), b["draw_delta"][j].float().cpu().numpy(), draw_t, n,
                                    pd.get("delta_scale", 10000.0)))
    v_start = float(value(predictor, [start], [seat], [preset])[0]) if preset is not None else None
    # 2026-12-11（オーナーの依頼 2）：全員の想定ポイント。preset_ids は席の番号の順の、mj_py.reward_presets の添え字（行の reward_preset_ids）
    table = _presets(n)
    seat_tab = [table[int(i)] for i in preset_ids[:n]] if preset is not None and preset_ids is not None and all(0 <= int(i) < len(table) for i in preset_ids[:n]) else None
    res = mix(cases, predictor, seat, n, preset, v_start, [preset_of(p, n) for p in seat_tab] if seat_tab else None)
    mp = match_preset(preset, n) if preset is not None else None
    for r in res:
        raw = r.pop("_expected_raw", None)
        if raw is not None and mp is not None:
            # 丸める前の expected_pt（vs_chosen で選んだ手との差を出すため。rank・value・gap だけを注釈に写すので、この欄は書かれない）
            r["_expected_pt_raw"] = raw * mp["scale"]
        if r["value"] is not None and mp is not None:
            # 2026-12-11（オーナーの指示 7）：その席の段位のプリセットの pt（割ってそろえる前の値。V × 正規化の幅）
            r["value"]["preset"] = mp["id"]
            r["value"]["expected_pt"] = round(r["value"]["expected"] * mp["scale"], 1)
            r["value"]["change_pt"] = round(r["value"]["change"] * mp["scale"], 1) if r["value"]["change"] is not None else None
        if r["value"] is not None:
            seats_v = r["value"].pop("seats", None)
            if seats_v is not None and mp is not None:
                # 全員（相対の席の順、0 ＝ 自分）の想定ポイント（その席のプリセットの pt）と、その席のプリセットの id
                rel = [seat_tab[(seat + o) % n] for o in range(n)]
                r["value"]["seats_expected_pt"] = [round(v * q["scale"], 1) for v, q in zip(seats_v, rel)]
                r["value"]["seats_preset"] = [q["id"] for q in rel]
    for j, r in zip(js, res):
        d = b["delta"][j].float().cpu().numpy() * pd.get("delta_scale", 10000.0)
        r["gap"] = [int(round(float(d[0] - d[o]))) for o in range(1, n)]
    return {int(pd["acts"][j]): r for j, r in zip(js, res)}
