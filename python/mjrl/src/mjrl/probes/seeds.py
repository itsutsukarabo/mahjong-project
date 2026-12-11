"""役満の芽・ドラの場面の定義（懸念 2・ドラの追記、2026-12-11。runs/s3_probe/yaku_probe.py・seed_branch.py から移した、定義は同じ）。

手は方策の観測の hand 区画、副露はイベント列の自分のポン・槓、見えている枚数は tiles 区画から読む。
  大三元：三元牌のうち 2 種以上を 2 枚以上持つ（ポン・槓を含む）で、残りの三元牌を自分の手の外で 1 枚も見ていない。崩す打牌 ＝ 三元牌
  国士無双：門前、自分の打牌 5 枚以下、手の么九牌が 9 種以上。崩す打牌 ＝ 手に 1 枚の么九牌
  四暗刻：門前、手の中に 3 枚以上の種類が 3 つ以上。崩す打牌 ＝ 3 枚以上ある種類
  ドラ：自分の打牌が max_discards 枚未満で、手にドラ（表示牌のドラ・槓ドラの種類、赤 5。北は除く）がある。切る打牌 ＝ ドラの種類・赤 5
"""

from __future__ import annotations

from collections import Counter

import numpy as np

from .common import DAHAI, NAMES

DRAGONS = (31, 32, 33)
YAOCHU = (0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33)
# 牌の番号（37、赤 5 がふつうの 5 の前）→ 種類（34）
TILE_KIND = [0, 1, 2, 3, 4, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 22, 23, 24, 25, 26] + list(range(27, 34))
TILE_NAMES = ["1m", "2m", "3m", "4m", "5mr", "5m", "6m", "7m", "8m", "9m", "1p", "2p", "3p", "4p", "5pr", "5p", "6p", "7p", "8p", "9p",
              "1s", "2s", "3s", "4s", "5sr", "5s", "6s", "7s", "8s", "9s", "E", "S", "W", "N", "P", "F", "C"]
assert len(TILE_KIND) == 37 == len(TILE_NAMES)
_FROM_NAME = {n: i for i, n in enumerate(TILE_NAMES)}
# イベント列のトークンの種類（mj_features::obs）：3 打牌、7 ポン、8 大明槓、9 暗槓、10 加槓
EV_DAHAI, EV_PON, EV_DAIMINKAN, EV_ANKAN, EV_KAKAN = 3, 7, 8, 9, 10


def kind_of_action(a: int) -> int | None:
    """打牌の行動の牌の種類（34）。打牌でなければ None"""
    nm = NAMES[a]
    if not nm.startswith("dahai:"):
        return None
    return TILE_KIND[_FROM_NAME[nm.split(":")[1]]]


def own_melds(events: np.ndarray, ev_len: int) -> tuple[Counter, int, int]:
    """自分の副露の牌の種類ごとの枚数、門前を崩した副露（ポン・大明槓）の数、自分の打牌の数（イベント列の自分の行、相対の席 0）"""
    ev = events[:ev_len]
    own = ev[ev[:, 1] == 0]
    melded = Counter()
    opened = 0
    for typ, _, tile, *_ in own:
        if typ in (EV_PON, EV_DAIMINKAN, EV_ANKAN, EV_KAKAN) and tile < 37:
            melded[TILE_KIND[tile]] += 3 if typ == EV_PON else 4
            opened += int(typ in (EV_PON, EV_DAIMINKAN))
        # 加槓はポンの後なので数え直さない（近似）
    return melded, opened, int((own[:, 0] == EV_DAHAI).sum())


def seeds_of(row_policy: np.ndarray, events: np.ndarray, ev_len: int, layout: dict) -> dict[str, set[int]]:
    """手番の行の芽（大三元・国士・四暗刻）と、崩す打牌の種類の集合"""
    o, _ = layout["hand"]
    hand = np.rint(row_policy[o:o + 34] * 4).astype(int)
    ot, _ = layout["tiles"]
    visible = np.rint(row_policy[ot + 34:ot + 68] * 4).astype(int)
    melded, opened, own_discards = own_melds(events, ev_len)
    closed = opened == 0
    out = {}
    have = {k: hand[k] + melded[k] for k in DRAGONS}
    pairs = [k for k in DRAGONS if have[k] >= 2]
    if len(pairs) >= 2:
        third = [k for k in DRAGONS if k not in pairs]
        if not third or visible[third[0]] - hand[third[0]] == 0:
            out["daisangen"] = set(DRAGONS)
    if closed and own_discards <= 5 and sum(hand[k] > 0 for k in YAOCHU) >= 9:
        out["kokushi"] = {k for k in YAOCHU if hand[k] == 1}
    if closed and sum(hand >= 3) >= 3:
        out["suuankou"] = {k for k in range(34) if hand[k] >= 3}
    return out


def dora_scene(pol: np.ndarray, ev: np.ndarray, layout: dict, legal: np.ndarray, max_discards: int) -> set[int] | None:
    """ドラの場面なら、ドラを切る打牌の行動番号の集合（ev は長さで切ったイベント列）"""
    own = ev[ev[:, 1] == 0]
    if int((own[:, 0] == EV_DAHAI).sum()) >= max_discards:
        return None
    oh, _ = layout["hand"]
    ot, _ = layout["tiles"]
    hand = np.rint(pol[oh:oh + 34] * 4)
    dora = np.rint(pol[ot:ot + 34] * 4)
    dora[30] = 0  # 北は抜くので除く
    reds = pol[oh + 34:oh + 37].sum()
    if (hand * dora).sum() + reds < 1:
        return None
    cut = set()
    for j in np.nonzero(legal & DAHAI)[0]:
        t = NAMES[int(j)].split(":")[1]
        if t.endswith("r") or dora[kind_of_action(int(j))] > 0:
            cut.add(int(j))
    return cut
