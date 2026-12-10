"""学びでしか守れない予測の決まりの検品（mjrl.learned_audit、2026-12-07）のテスト（D-145）"""

from __future__ import annotations

import tempfile
from pathlib import Path

import numpy as np
import torch

from mjrl.learned_audit import dyed_suit, meld_kinds, passed_tiles, suji_kinds, tile_kind, yakuhai_labels


def ev(*rows):
    """イベント列のトークン（種類, 相対の席, 牌の番号, 付加1, 付加2, 位置）"""
    return np.array([list(r) + [i] if len(r) == 5 else list(r) for i, r in enumerate(rows)], dtype=np.int16)


def test_tile_kind_maps_tile_numbers_to_kinds():
    assert [tile_kind(x) for x in (0, 4, 5, 9, 10, 14, 15, 19, 20, 24, 29, 30, 33, 36)] == [0, 4, 4, 8, 9, 13, 13, 17, 18, 22, 26, 27, 30, 33]


def test_passed_tiles_only_after_the_last_hand_change_and_only_tsumogiri_since():
    P5 = 15  # 5p の牌の番号
    S3 = 22  # 3s
    e = ev(
        (3, 1, 30, 0, 0),  # 下家（相対 1）が手出し → 手の変化
        (3, 0, P5, 0, 0),  # 自分が 5p を切る（下家は見逃した）
        (3, 2, S3, 1, 0),  # 上家が 3s を切る
        (3, 1, 31, 1, 0),  # 下家はツモ切り（手は変わらない）
    )
    got = passed_tiles(e, 1)
    assert got == {13: False, 20: False}, "5p・3s が下家に通った（その後下家は立直していない）"
    # 下家がその後に手出しをしたら、通った牌は数えない
    e2 = ev(*[tuple(r[:5]) for r in e], (3, 1, 32, 0, 0))
    assert passed_tiles(e2, 1) == {}
    # その後に下家が立直した（ツモ切りの立直）
    e3 = ev(*[tuple(r[:5]) for r in e], (4, 1, 38, 0, 0), (3, 1, 33, 1, 1))
    assert passed_tiles(e3, 1) == {13: True, 20: True}
    # 下家自身が切った牌は「ほかの人に通った」ではない
    assert 27 not in passed_tiles(ev((3, 1, 30, 1, 0)), 1)


def test_meld_kinds_and_dyed_suit():
    e = ev((7, 1, 12, 0, 2), (7, 1, 17, 0, 2), (7, 2, 31, 0, 1))  # 下家：3p ポン・7p ポン、上家：白ポン
    assert meld_kinds(e, 1) == [11, 15]
    assert dyed_suit([11, 15]) == 1, "筒子の染め手"
    assert dyed_suit([11, 31]) == 1, "字牌はあってよい"
    assert dyed_suit([11, 22]) is None, "2 色"
    assert dyed_suit([31, 32]) is None, "字牌だけ"
    assert dyed_suit([11]) is None, "副露 1 つ"


def test_yakuhai_labels_for_dragons_round_and_seat_wind():
    assert yakuhai_labels(31, 1) == ["yakuhai_haku"]
    assert yakuhai_labels(27, 0) == ["yakuhai_bakaze", "yakuhai_jikaze"], "親の東"
    assert yakuhai_labels(27, 2) == ["yakuhai_bakaze"]
    assert yakuhai_labels(28, 1) == ["yakuhai_jikaze"], "南家の南"
    assert yakuhai_labels(28, 2) == []
    assert yakuhai_labels(30, 1) == [], "北は数えない"

    # 半荘（2026-12-10）：南場の場風は南、自風は親から数えた席の風
    assert yakuhai_labels(28, 2, bakaze=1, oya=1) == ["yakuhai_bakaze", "yakuhai_jikaze"], "南場・親が席 1 のとき席 2 は南家"
    assert yakuhai_labels(27, 2, bakaze=1, oya=2) == ["yakuhai_jikaze"], "南場の東は場風ではない。親の自風は東"
    assert yakuhai_labels(27, 0, bakaze=1, oya=1) == [], "南場・親が席 1 のとき席 0 は西家"


def test_suji_kinds_from_genbutsu():
    p = lambda n: 9 + n - 1  # noqa: E731
    s = lambda n: 18 + n - 1  # noqa: E731
    got = suji_kinds({p(4)})
    assert p(1) in got and p(7) in got, "4p の筋の 1p・7p"
    assert p(4) not in got, "現物そのものは含めない"
    assert p(5) not in got
    # 4s・6s が現物：1s（4s）・7s（4s、10 は外）・3s（6s、0 は外）・9s（6s）が筋
    assert suji_kinds({s(4), s(6)}) == {s(1), s(3), s(7), s(9)}
    assert all(k >= 9 for k in suji_kinds({0, 8})), "萬子は数えない"


def test_audit_play_records_learned_rules_for_predict_v2():
    """案 1 のモデルの検品（D-156）に、学びでしか守れない決まりの表（L1〜L5）が入る。今の 17 の決まりの結果は同じ形のまま"""
    from mjrl.config import load
    from mjrl.predict_audit import RULES, audit_play
    from mjrl.train import Trainer

    cfg = load(Path(__file__).resolve().parents[1] / "configs" / "tiny-test.toml")
    for k in ("predict", "cand_head", "cand_v2", "cand_kan", "predict_v2"):
        setattr(cfg.model, k, True)
    cfg.samples.every = 0
    cfg.ckpt.every = 1
    torch.manual_seed(0)
    run = Path(tempfile.mkdtemp()) / "run"
    Trainer(cfg, run).train(max_updates=1, log_every=0)
    res = audit_play(run, sorted((run / "ckpt").glob("u*.pt"))[-1], 24, 5, 1, "sample")
    assert set(res["strict"]) == set(RULES)
    lt = res["learned"]
    assert set(lt) == {"L1|dead", "L1|live", "L2", "L3", "L4|suji", "L4|non_suji", "L5|plain", "L5|riichi_after", "L5|live0",
                       "L6|no_gain_loss|riichi", "L6|gain|riichi", "L6|other|riichi", "L6b"}
    assert all(isinstance(v["n"], int) for v in lt.values())
    assert lt["L5|plain"]["n"] > 0, "前に通った牌の場面は 24 局で出る"


def test_l6_rank_aware_scenes_in_oorasu():
    """L6（2026-12-11）：オーラス（南 3 局、親は席 2）。席 0 は 1 位（40000）、席 1 は 38000。
    自分の和了（＋3000）では着順が変わらず、席 1 の和了（自分 −5000）で 2 位に下がる →「上がらず・下がる」の場面"""
    from mjrl.learned_audit import LearnedTally

    ov = "[table]\nlength = 'hanchan'"
    start = ((40000, 38000, 27000), 1, 3, 0, 0, 2)
    dgw = [[3000, -1500, -1500], [-5000, 5000, 0], [-2000, 0, 2000]]
    reach = {"name": "reach:3s", "p": 0.6, "dgw": dgw, "deal_in": 0.2}
    safe = {"name": "dahai:3s", "p": 0.1, "dgw": dgw, "deal_in": 0.2}
    gen = {"name": "dahai:E", "p": 0.3, "dgw": dgw, "deal_in": 0.005}
    t = LearnedTally(3)
    t.add_rank(start, 0, [reach, safe, gen], "reach:3s", True, "tenhou-sanma", ov)
    t.add_rank(start, 0, [reach, safe, gen], "dahai:3s", True, "tenhou-sanma", ov)
    t.add_rank(start, 0, [reach, safe, gen], "dahai:E", True, "tenhou-sanma", ov)
    tab = t.table()
    assert tab["L6|no_gain_loss|riichi"]["n"] == 3 and abs(tab["L6|no_gain_loss|riichi"]["share"] - 1 / 3) < 1e-9
    # L6b：安全な打牌（0.005）があるのに 0.2 の打牌を選んだ（2 回目）。立直（1 回目）も 0.2 なので数える
    assert tab["L6b"]["n"] == 3 and abs(tab["L6b"]["share"] - 2 / 3) < 1e-9
    # 3 位（席 2、27000）の和了で着順が上がる場面は「上がる」
    t2 = LearnedTally(3)
    dgw2 = [[15000, -7500, -7500], [-2000, 2000, 0], [-2000, 0, 2000]]
    t2.add_rank(start, 2, [{"name": "reach:3s", "p": 0.5, "dgw": dgw2, "deal_in": 0.1}], "reach:3s", False, "tenhou-sanma", ov)
    assert t2.table()["L6|gain|riichi"]["n"] == 1
    # 東場では数えない
    t3 = LearnedTally(3)
    t3.add_rank(((35000,) * 3, 0, 1, 0, 0, 0), 0, [reach], "reach:3s", False, "tenhou-sanma", ov)
    assert t3.table()["L6|no_gain_loss|riichi"]["n"] == 0
