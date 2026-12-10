"""学びでしか守れない予測の決まりの検品（2026-12-07、オーナーの指示。D-156 の検品に足す）。

案 1（`model.predict_v2`）では、PREDICT_CONSISTENCY の 17 の決まりは作りで守られるので、学びの進み具合が測れない。そこで、本当の値
（全情報から作る答え：他家の待ち・所持牌・ロンできるか）と比べて、読みが学ぶべきことを学べているかを数値で見る。決まりで 0 にする（蓋をする）
ためのものではない。どれも相手ごと（相対の席 1・2 …）に数える。

| 決まり | 場面 | 見るもの（破れの基準） |
|---|---|---|
| L1 死んだ待ちの立直者 | 立直している相手の待ちの牌が全部、自分の手以外で 4 枚とも見えている（河・副露・表示牌・抜きドラ。だれの手にもない） | その相手の和了の予測（選んだ行動の winner）。待ちが生きている立直者と並べる（> 0.05） |
| L2 染め手の気配 | 副露が 2 つ以上で、全部が 1 つの色（と字牌）の相手 | 所持牌の予測のうちその色と字牌の割合と、本当の割合（予測が本当より 0.2 以上少ない） |
| L3 役牌の副露と役の予測 | 役牌（三元牌・場風・その相手の自風）をポン・槓した相手 | その相手が和了したときの役の予測のその役牌（< 0.9） |
| L4 立直者の筋 | 立直している相手に、両面待ちでは当たらない数牌（筋。その相手の現物でない） | 待ちの予測と本当の待ちの割合を、筋と筋でない数牌で並べる（筋の予測が筋でないより高い場面） |
| L5 前に通った牌 | 牌 X が相手 j の最後の手の変化（手出し・鳴き・北抜き・槓）の後にほかの人に切られて通り、その後 j はツモ切りだけ。今 X を切る候補（j の安全の事実が 0 のもの。その後 j が立直した・ツモ山の残りが 0 は分ける） | j への deal_in_by と、j がロンできるか（予測 ≥ 0.02） |
"""

from __future__ import annotations

from collections import defaultdict

import numpy as np

NUM_KINDS = 34
HONORS = range(27, 34)
SUIT_OF = {k: k // 9 for k in range(27)}
# 牌の番号 37（ACTION_SPACE §2）→ 種類 34


def tile_kind(ti: int) -> int:
    suit, r = divmod(ti, 10) if ti < 30 else (3, ti - 30)
    if suit == 3:
        return 27 + r
    return suit * 9 + (4 if r == 4 else (r if r < 4 else r - 1))


# イベント列のトークン（OBSERVATION §3）：0 種類・1 相対の席・2 牌・3 付加1（打牌：ツモ切りか）・4 付加2・5 位置
DAHAI, REACH = 3, 4
HAND_CHANGE_CALLS = (6, 7, 8, 9, 10, 11)  # チー・ポン・大明槓・暗槓・加槓・北抜き
MELD_TYPES = (6, 7, 8, 9, 10)


def passed_tiles(ev: np.ndarray, rel: int) -> dict[int, bool]:
    """相対の席 rel の相手について：最後の手の変化（手出し・鳴き・北抜き・槓）の後に、ほかの人が切って通った牌の種類 → その後その相手が立直したか"""
    last = -1
    for i, (t, s, _tile, x1, _x2, _pos) in enumerate(ev):
        if s == rel and ((t == DAHAI and x1 == 0) or t in HAND_CHANGE_CALLS):
            last = i
    out: dict[int, bool] = {}
    for i in range(last + 1, len(ev)):
        t, s, tile, *_ = ev[i]
        if t == DAHAI and s != rel and tile < 37:
            k = tile_kind(int(tile))
            later_riichi = bool(((ev[i + 1 :, 0] == REACH) & (ev[i + 1 :, 1] == rel)).any())
            out[k] = out.get(k, False) or later_riichi
    return out


def meld_kinds(ev: np.ndarray, rel: int) -> list[int]:
    """相対の席 rel の副露（チー・ポン・槓）の牌の種類（鳴いた牌・加えた牌）"""
    return [tile_kind(int(tile)) for t, s, tile, *_ in ev if s == rel and t in MELD_TYPES and tile < 37]


def dyed_suit(kinds: list[int]) -> int | None:
    """副露が 2 つ以上で、数牌が全部 1 つの色（字牌はあってよい）ならその色（0 萬・1 筒・2 索）。字牌だけなら None"""
    if len(kinds) < 2:
        return None
    suits = {SUIT_OF[k] for k in kinds if k < 27}
    return suits.pop() if len(suits) == 1 else None


def yakuhai_labels(k: int, opp_abs_seat: int, bakaze: int = 0, oya: int = 0, n: int = 3) -> list[str]:
    """役牌の副露 k から付く役（三元牌・場風・自風。三麻の北は北の扱いのキーによるので数えない）。
    場風はその局の場風（0 ＝ 東）、自風は親から数えた席の風（2026-12-10：前は 1 局戦の形〔東場・席 0 が親〕に決めていて、
    半荘の南場・親が席 0 でない局で役を取り違え、③ の L3 が 0.87 に見えていた）"""
    out = []
    if k in (31, 32, 33):
        out.append(("yakuhai_haku", "yakuhai_hatsu", "yakuhai_chun")[k - 31])
    if k == 27 + bakaze:
        out.append("yakuhai_bakaze")
    if k == 27 + (opp_abs_seat - oya) % n:
        out.append("yakuhai_jikaze")
    return out


def suji_kinds(genbutsu: set[int]) -> set[int]:
    """筋：両面待ちでは当たらない数牌（その牌を待つ両面の 2 つの形が、どちらも現物で否定される。端の外側はないものとする）。
    萬子は三麻では 1・9 しかないので数えない（両面がない）。現物そのものは含めない"""
    out = set()
    for suit in (1, 2):
        for n in range(1, 10):
            k = suit * 9 + n - 1
            if k in genbutsu:
                continue
            lo = n - 3 < 1 or (k - 3) in genbutsu  # n−3・n（n−2, n−1 の両面）
            hi = n + 3 > 9 or (k + 3) in genbutsu  # n・n+3（n+1, n+2 の両面）
            if lo and hi:
                out.add(k)
    return out


class LearnedTally:
    """学びでしか守れない決まりの数え上げ（相手ごと）"""

    def __init__(self, n: int):
        self.n = n
        self.acc: dict[str, list] = defaultdict(list)

    def add(self, b: dict, i: int, a: dict, winner_chosen: np.ndarray | None, discard_kinds: list[int], aux_cols: dict, visible_idx: int) -> None:
        """b：環境の行（numpy）、a：段 A の出力（行 i の numpy：tenpai (3,)・waits (3,34)・p_ron (3,34)・hand_exp (3,34)・yaku (3,46)）、
        winner_chosen：選んだ行動の和了する人の確率（人数 ＋ 1）、discard_kinds：打牌の候補の牌の種類"""
        from .predict import YAKU_NAMES

        k_opp = self.n - 1
        ev = b["events"][i][: int(b["events_len"][i])]
        aux = b["aux"][i]
        hand_true = aux[aux_cols["hand"]].reshape(3, NUM_KINDS)
        waits_true = aux[aux_cols["waits"]].reshape(3, NUM_KINDS)
        of = b["opp_facts"][i]
        safe, riichi = of[:, :NUM_KINDS], of[:, NUM_KINDS]
        my_hand = np.rint(b["policy"][i, :NUM_KINDS] * 4)
        visible = np.rint(b["policy"][i, visible_idx : visible_idx + NUM_KINDS] * 4)
        public = visible - my_hand
        live = float(b["policy"][i, 189 + 14]) * 70  # table 区画：ツモ山の残り / 70
        seat = int(b["seat"][i])
        for o in range(k_opp):
            rel = o + 1
            # L1
            if riichi[o] > 0.5:
                w = np.nonzero(waits_true[o] > 0.5)[0]
                if len(w) and winner_chosen is not None:
                    dead = bool((public[w] >= 4).all())
                    self.acc["L1|dead" if dead else "L1|live"].append(float(winner_chosen[rel]))
            # L2
            mk = meld_kinds(ev, rel)
            suit = dyed_suit(mk)
            if suit is not None:
                ks = list(range(suit * 9, suit * 9 + 9)) + list(HONORS)
                ht = hand_true[o]
                if ht.sum() > 0:
                    pred = float(a["hand_exp"][o][ks].sum() / max(a["hand_exp"][o].sum(), 1e-9))
                    true = float(ht[ks].sum() / ht.sum())
                    self.acc["L2"].append((pred, true))
            # L3
            for k in set(mk):
                info = b["kyoku_start_info"][i] if "kyoku_start_info" in b else (0, 1, 0, 0, 0)
                for lab in yakuhai_labels(k, (seat + rel) % self.n, int(info[0]), int(info[4]), self.n):
                    self.acc["L3"].append(float(a["yaku"][o][YAKU_NAMES.index(lab)]))
            # L4
            if riichi[o] > 0.5:
                gen = {k for k in range(NUM_KINDS) if safe[o, k] > 0.5}
                suji = suji_kinds(gen)
                for k in [k for k in range(9, 27) if k not in gen]:
                    cat = "L4|suji" if k in suji else "L4|non_suji"
                    self.acc[cat].append((float(a["waits"][o][k]), float(waits_true[o][k])))
            # L5
            passed = passed_tiles(ev, rel)
            for k in discard_kinds:
                if k in passed and safe[o, k] < 0.5:
                    sub = "L5|riichi_after" if passed[k] else ("L5|live0" if live < 0.5 else "L5|plain")
                    self.acc[sub].append((float(a["p_ron"][o][k]), float(b["label_ron_by"][i][o][k])))

    def add_rank(self, start: tuple, seat: int, cands: list[dict], chosen: str, opp_riichi: bool, rules: str, overrides: str) -> None:
        """L6（2026-12-11、オーナーの指示 5-3。半荘だけ）：半荘が終わりうる局（南 3 局・西場）の、立直できる判断。
        予測の頭の「和了した人ごとの点数の移動」から、エンジン（mj_py.after_kyoku）で局の後を出し、
        自分が和了しても着順が上がらず（立直の候補で）、相手の和了で着順が下がる場面（「上がらず・下がる」）を選ぶ。
        L6a：その場面で立直を選んだ割合。L6b：その場面で他家が立直しているとき、放銃の予測 ≤ 0.01 の打牌があるのに ≥ 0.05 の打牌を選んだ割合。
        局が続く場合の着順は局の後の持ち点の順位（着順の予測は使わない）。相手の和了の点数の移動はツモとロンの期待値（ロンだけより小さい）"""
        import mj_py

        from .stage3 import rule_ranks

        scores, bakaze, kyoku, honba, kyotaku, oya = start
        if not (bakaze >= 2 or (bakaze == 1 and kyoku == self.n)):
            return
        reach = [c for c in cands if c["name"].startswith("reach:")]
        if not reach:
            return
        n = self.n
        sd = {"scores": list(scores[:n]), "bakaze": bakaze, "kyoku": kyoku, "honba": honba, "kyotaku": kyotaku, "oya": oya}
        rank_now = rule_ranks(tuple(scores[:n]))[seat] + 1

        def rank_after(dgw_row, winner_abs: int) -> int:
            after = [int(scores[a] + round(dgw_row[(a - seat) % n])) for a in range(n)]
            res = mj_py.after_kyoku(rules, overrides, sd, after, 0, True, winner_abs == oya)
            return int(res["ranks"][seat]) if res["game_over"] else rule_ranks(tuple(after))[seat] + 1

        best = max(reach, key=lambda c: c["p"])
        gain = rank_after(best["dgw"][0], seat) < rank_now
        loss = any(rank_after(best["dgw"][o], (seat + o) % n) > rank_now for o in range(1, n))
        key = "L6|no_gain_loss" if (not gain and loss) else ("L6|gain" if gain else "L6|other")
        self.acc[key + "|riichi"].append(float(chosen.startswith("reach:")))
        if key == "L6|no_gain_loss" and opp_riichi:
            ds = [c for c in cands if c["deal_in"] is not None]
            if ds and min(c["deal_in"] for c in ds) <= 0.01:
                ch = next((c for c in ds if c["name"] == chosen), None)
                if ch is not None:
                    self.acc["L6b"].append(float(ch["deal_in"] >= 0.05))

    def table(self) -> dict:
        out = {}
        for key in ("L6|no_gain_loss|riichi", "L6|gain|riichi", "L6|other|riichi", "L6b"):
            v = np.array(self.acc.get(key, []), float)
            out[key] = {"n": int(len(v)), "share": float(v.mean()) if len(v) else None}
        for key in ("L1|dead", "L1|live"):
            v = np.array(self.acc.get(key, []), float)
            out[key] = {"n": int(len(v)), "pred_winner_mean": float(v.mean()) if len(v) else None,
                        "violated_share": float((v > 0.05).mean()) if len(v) and key == "L1|dead" else None}
        v = np.array(self.acc.get("L2", []), float).reshape(-1, 2)
        out["L2"] = {"n": int(len(v)), "pred_share_mean": float(v[:, 0].mean()) if len(v) else None, "true_share_mean": float(v[:, 1].mean()) if len(v) else None,
                     "abs_diff_mean": float(np.abs(v[:, 0] - v[:, 1]).mean()) if len(v) else None,
                     "violated_share": float((v[:, 0] < v[:, 1] - 0.2).mean()) if len(v) else None}
        v = np.array(self.acc.get("L3", []), float)
        out["L3"] = {"n": int(len(v)), "pred_mean": float(v.mean()) if len(v) else None, "violated_share": float((v < 0.9).mean()) if len(v) else None}
        for key in ("L4|suji", "L4|non_suji"):
            v = np.array(self.acc.get(key, []), float).reshape(-1, 2)
            out[key] = {"n": int(len(v)), "pred_wait_mean": float(v[:, 0].mean()) if len(v) else None, "true_wait_rate": float(v[:, 1].mean()) if len(v) else None}
        for key in ("L5|plain", "L5|riichi_after", "L5|live0"):
            v = np.array(self.acc.get(key, []), float).reshape(-1, 2)
            out[key] = {"n": int(len(v)), "pred_mean": float(v[:, 0].mean()) if len(v) else None, "can_ron_rate": float(v[:, 1].mean()) if len(v) else None,
                        "violated_share": float((v[:, 0] >= 0.02).mean()) if len(v) and key == "L5|plain" else None}
        return out
