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
    assert ys.pon_keys({**base, "from_triplet": False}, False, yakuhai=True) == ["yakuhai_pair_pon"]
    assert ys.pon_keys(base, True, yakuhai=True) == ["honor_triplet_pon"], "暗刻は対子の物差しに入らない"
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
        if x["key"] in ys.NO_P:
            assert x["bands"] == []
        else:
            assert sum(q["n"] for q in x["bands"]) == x["n"] and sum(q["chosen"] for q in x["bands"]) == x["chosen"]
            assert all(q["lo"] - 1e-6 <= q["p_mean"] <= q["hi"] + 1e-6 for q in x["bands"] if q["n"])
    # 字牌の暗刻で 4 枚目が出たとき：ポン・大明槓・見送りの 3 つで全部、ポンは項目の数と同じ
    x = r["items"][0]
    assert x["key"] == "honor_triplet_pon" and x["n"] > 0 and set(x["split"]) == {"pon", "daiminkan", "pass"}
    assert sum(v["chosen"] for v in x["split"].values()) == x["n"] and x["split"]["pon"]["chosen"] == x["chosen"]
    assert abs(sum(v["p_mean"] for v in x["split"].values()) - 1) < 1e-3 and abs(x["split"]["pon"]["p_mean"] - x["p_mean"]) < 1e-9
    assert all("split" not in y for y in r["items"][1:])


def test_bands_cover_every_probability():
    assert [ys.band_of(p) for p in (0.0, 0.0999, 0.1, 0.5, 0.8999, 0.9, 1.0, 1.0000001)] == [0, 0, 1, 2, 2, 3, 3, 3]


def test_cheap_wins_need_mangan_and_the_end_of_the_game(monkeypatch):
    rec = {"won": True, "kyoku_idx": 7, "tier": "haneman", "scores": [50000, 30000, 25000], "oya_seat": 2, "honba": 0, "kyotaku": 0, "seat": 1,
           "final_same": True, "dealt_in": False}
    log = "\n".join(json.dumps({"type": "kyoku_start", "kyoku_idx": k}, separators=(",", ":")) for k in (6, 7))
    rows = [rec, {**rec, "tier": "below_mangan"}, {**rec, "kyoku_idx": 6}, {**rec, "won": False}, {**rec, "final_same": False}]
    monkeypatch.setattr(ys, "analyze_game", lambda *a: rows)
    monkeypatch.setattr(ys, "drop_tier", lambda *a: "none")
    assert ys.cheap_wins(log, "r", "") == (2, 1, 0, 0)
    monkeypatch.setattr(ys, "drop_tier", lambda *a: "noten")
    assert ys.cheap_wins(log, "r", "") == (0, 0, 0, 0), "着順を守る意味のある場面は数えない"


def test_deal_ins_from_a_tenpai_that_cannot_raise_the_rank(monkeypatch):
    rec = {"won": False, "dealt_in": True, "kyoku_idx": 6, "tier": "below_mangan", "scores": [50000, 30000, 25000], "oya_seat": 2, "honba": 0,
           "kyotaku": 0, "seat": 1, "deal_in_tenpai": True, "deal_in_would_raise": False}
    log = json.dumps({"type": "kyoku_start", "kyoku_idx": 7}, separators=(",", ":"))
    monkeypatch.setattr(ys, "analyze_game", lambda *a: [rec, {**rec, "deal_in_would_raise": True}, {**rec, "deal_in_tenpai": False}])
    monkeypatch.setattr(ys, "drop_tier", lambda *a: "none")
    assert ys.cheap_wins(log, "r", "") == (0, 0, 2, 1), "ノーテンからの放銃は数えない"


def test_obs_v2_models_skip_branch_answers_without_the_new_arrays():
    """本 3 の u0 で、見張りが KeyError: 'state_x' で止まった（2026-12-16）。古い枝の答えは飛ばし、ほかの物差しは測る"""
    import mj_py

    from mjrl.model import MjModel, dims_of

    cfg = cfg_s3()
    cfg.model.obs_v2 = True
    m = MjModel(cfg.model, dims_of(mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides()))).eval()
    r = ys.measure(m, cfg, 2, 7, ref={"items": [], "diff": [], "t": {}, "regret": {}})
    assert r["branch_ref_skipped"] and "riichi_regret" not in r and set(r["items"][0]["split"]) == {"pon", "daiminkan", "pass"}


def test_branch_answers_are_split_by_the_measured_models_own_probability():
    """枝の答え：値は固定、帯はモデルの確率で決まる。物差しの帯の横に付く"""
    import torch

    from mjrl import branch_ref

    a, b = IDX["reach:1p"], IDX["dahai:1p"]
    logit = torch.full((4, len(NAMES)), -20.0)
    logit[:, b] = 0.0
    logit[:, a] = torch.tensor([-10.0, -10.0, 10.0, 10.0])  # 立直の確率 ほぼ 0 が 2 つ、ほぼ 1 が 2 つ

    class Fake:
        pred_policy3 = None

        def __call__(self, policy, *x, **k):
            return type("O", (), {"logits": logit[policy[:, 0].long()]})()

    m = torch.zeros(4, len(NAMES), dtype=torch.bool)
    m[:, [a, b]] = True
    ref = {"items": ["oorasu_third_riichi"] * 4, "diff": [0.1, 0.3, -0.1, -0.3],
           "t": {"policy": torch.arange(4.0)[:, None], "events": torch.zeros(4, 192, 6), "events_len": torch.ones(4, dtype=torch.long), "mask": m,
                 "cand_x": torch.zeros(4, 1), "cand_waits": torch.zeros(4, 1)}}
    r = branch_ref.bands(Fake(), ref)["oorasu_third_riichi"]
    assert [(x["n"], x["diff"]) for x in r] == [(2, 0.2), (0, None), (0, None), (2, -0.2)]


def test_branch_ref_item_and_value():
    from mjrl.branch_ref import item_and_diff

    s = {"cands": ["reach:1p", "dahai:1p"], "group": "oorasu", "rank_now": 3, "val": [[1.0, 0.0], [0.0, 0.0]]}
    assert item_and_diff(s) == ("oorasu_third_riichi", 0.5)
    assert item_and_diff({**s, "rank_now": 2}) is None and item_and_diff({**s, "group": "other"}) is None
    p = {"kind": "yakuhai_pair", "x_names": ["dahai:1m", "dahai:9p"], "invalid": [False, False], "model_x": "dahai:9p",
         "labels": ["pon+x0", "pon+x1", "pass"], "val": [[9.0], [1.0], [0.25]]}
    assert item_and_diff(p) == ("yakuhai_pair_pon", 0.75)
    assert item_and_diff({**p, "kind": "tanyao"}) is None


def test_riichi_regret_on_fixed_scenes():
    """後悔・今のモデルとの差・帯ごとの 立直 − ダマ。値のない手を選んだ場面は missing"""
    import torch

    from mjrl import branch_ref

    a, b, c = IDX["reach:1p"], IDX["dahai:1p"], IDX["dahai:2p"]
    pick = [a, b, c]

    class Fake:
        pred_policy3 = None

        def __call__(self, policy, *x, **k):
            z = torch.full((len(policy), len(NAMES)), -20.0)
            z[range(len(policy)), [pick[int(i)] for i in policy[:, 0]]] = 0.0
            return type("O", (), {"logits": z})()

    m = torch.zeros(3, len(NAMES), dtype=torch.bool)
    m[:, pick] = True
    val = np.array([[0.0] * 4, [1.0] * 4])  # ダマ（driver の手）0、立直 1
    rg = {"sid": ["x", "y", "z"], "acts": [[b, a]] * 3, "val": [val] * 3,
          "t": {"policy": torch.arange(3.0)[:, None], "events": torch.zeros(3, 192, 6), "events_len": torch.ones(3, dtype=torch.long), "mask": m,
                "cand_x": torch.zeros(3, 1), "cand_waits": torch.zeros(3, 1)}}
    r = branch_ref.riichi_regret(Fake(), rg)
    assert (r["n"], r["missing"]) == (2, 1)
    assert r["regret"]["mean"] == 0.5 and r["driver_regret"]["mean"] == 1.0 and r["gain"]["mean"] == 0.5
    assert [(x["n"], x["diff"]) for x in r["bands"]] == [(2, 1.0), (0, None), (0, None), (1, None)]


def test_random_rows_match_their_scenes_by_id(tmp_path, monkeypatch):
    """場面の組を作り、打ち直した行が同じ場面になる（手が違えば止まる）"""
    import pytest

    from mjrl import branch_ref
    from mjrl.probes import random_regret as rr

    cfg = cfg_s3()
    model = tiny_model(cfg).eval()
    layout = {n: (o, d) for n, o, d in __import__("mj_py").VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, overrides=cfg.env.overrides()).policy_layout}
    monkeypatch.setattr("mjrl.probes.common.load", lambda *a: (cfg, model, 0, layout))
    base = {}

    def want(sid, row, legal, act, pr):
        c = rr.candidates(pr, legal, act, 0.5)
        base[sid] = {"kind": rr.kind_of(row["mask"][0]), "driver": act, "legal": [int(x) for x in legal], "acts": c, "val": [[float(j)] * 2 for j in range(len(c))]}
        return []

    rr.play(model, cfg, None, range(4), 5, 0.3, 2, 2, want)
    (tmp_path / "set.json").write_text(json.dumps({"run": "r", "ckpt": "c", "seed": 5, "games": 4, "block": 4, "frac": 0.3, "reps": 2}), encoding="utf-8")
    (tmp_path / "scenes_0000.json").write_text(json.dumps(base), encoding="utf-8")
    _, ri = branch_ref.random_rows(tmp_path, 2)
    assert ri["sid"] == [k for k, s in base.items() if s["kind"] == "riichi"]
    if ri["sid"]:
        assert branch_ref.riichi_regret(model, ri)["n"] == len(ri["sid"]), "同じモデルなら、手は必ず候補にある"
    k = next(iter(base))
    base[k]["driver"] = next(x for x in base[k]["legal"] if x != base[k]["driver"])
    (tmp_path / "scenes_0000.json").write_text(json.dumps(base), encoding="utf-8")
    with pytest.raises(ValueError, match="does not match"):
        branch_ref.random_rows(tmp_path, 2)
