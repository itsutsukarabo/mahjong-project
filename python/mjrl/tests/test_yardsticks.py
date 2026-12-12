"""物差し（mjrl.yardsticks、手順 ⓪）のテスト：場面の分け方と、書き出す形"""

import json

import numpy as np
from test_stage3_watch import cfg_s3, tiny_model

from mjrl import yardsticks as ys
from mjrl.probes.common import NAMES

IDX = {n: i for i, n in enumerate(NAMES)}


def mask(*names):
    m = np.zeros(len(NAMES), bool)
    m[[IDX[n] for n in names]] = True
    return m


def test_riichi_scenes_are_oorasu_first_and_third_without_a_win():
    m = mask("reach:1p", "dahai:1p")
    sc, south3 = np.array([40000, 35000, 30000, 0]), np.array([1, 3, 0, 0, 2])
    assert [ys.riichi_key(m, sc, south3, s) for s in range(3)] == ["oorasu_first_riichi", None, "oorasu_third_riichi"]
    assert ys.riichi_key(m, sc, np.array([1, 2, 0, 0, 1]), 0) is None, "南 2 局は入らない"
    assert ys.riichi_key(mask("reach:1p", "dahai:1p", "tsumo"), sc, south3, 0) is None, "和了できる判断は入らない"
    assert ys.riichi_key(mask("dahai:1p"), sc, south3, 0) is None


def test_pon_scenes():
    base = {"kind": 33, "from_triplet": True, "post_shanten": 1, "post_tenpai_yaku_any": None, "meaningless_no_shape": False}
    assert ys.pon_keys(base, True) == ["honor_triplet_pon"]
    assert ys.pon_keys({**base, "from_triplet": False}, False) == [], "対子のポンは暗刻の物差しに入らない"
    assert ys.pon_keys({**base, "kind": 12}, True) == [], "数牌の暗刻は入らない"
    t = {**base, "kind": 12, "from_triplet": False, "post_shanten": 0}
    assert ys.pon_keys({**t, "post_tenpai_yaku_any": "kuitan"}, False) == ["kuitan_tenpai_pon"]
    assert ys.pon_keys({**t, "post_tenpai_yaku_any": "none", "meaningless_no_shape": True}, False) == ["meaningless_pon"]


def test_measure_gives_every_item_in_the_screen_shape():
    cfg = cfg_s3()
    r = ys.measure(tiny_model(cfg), cfg, 3, 7)
    json.dumps(r)  # そのまま JSON に書ける
    assert r["games"] == 3 and r["kyokus"] > 3 and r["mode"] == "greedy"
    assert [x["key"] for x in r["items"]] == [k for k, _, _ in ys.ITEMS]
    for x in r["items"]:
        assert 0 <= x["chosen"] <= x["n"]
        assert (x["share"] is None) == (x["n"] == 0)
        assert x["better"] in ("low", "high") and x["label"]
        if x["key"] == "comeback_cheap_win":
            assert x["bands"] == []
        else:
            assert sum(q["n"] for q in x["bands"]) == x["n"] and sum(q["chosen"] for q in x["bands"]) == x["chosen"]
            assert all(q["lo"] - 1e-6 <= q["p_mean"] <= q["hi"] + 1e-6 for q in x["bands"] if q["n"])


def test_bands_cover_every_probability():
    assert [ys.band_of(p) for p in (0.0, 0.0999, 0.1, 0.5, 0.8999, 0.9, 1.0, 1.0000001)] == [0, 0, 1, 2, 2, 3, 3, 3]


def test_cheap_wins_need_mangan_and_the_end_of_the_game(monkeypatch):
    rec = {"won": True, "kyoku_idx": 7, "tier": "haneman", "scores": [50000, 30000, 25000], "oya_seat": 2, "honba": 0, "kyotaku": 0, "seat": 1,
           "final_same": True}
    log = "\n".join(json.dumps({"type": "kyoku_start", "kyoku_idx": k}, separators=(",", ":")) for k in (6, 7))
    rows = [rec, {**rec, "tier": "below_mangan"}, {**rec, "kyoku_idx": 6}, {**rec, "won": False}, {**rec, "final_same": False}]
    monkeypatch.setattr(ys, "analyze_game", lambda *a: rows)
    monkeypatch.setattr(ys, "drop_tier", lambda *a: "none")
    assert ys.cheap_wins(log, "r", "") == (2, 1)
    monkeypatch.setattr(ys, "drop_tier", lambda *a: "noten")
    assert ys.cheap_wins(log, "r", "") == (0, 0), "着順を守る意味のある場面は数えない"
