"""主の物差し（mjrl.probes.random_regret）のテスト：場面が固定であること・打ち足しが同じ山と乱数であること・後悔の計算（D-170）"""

import numpy as np
from test_stage3_watch import cfg_s3, tiny_model

from mjrl.probes import random_regret as rr
from mjrl.stage3 import RuleRankPredictor

SEED, FRAC, REPS = 5, 0.03, 2


def run(model, cfg, want, games=range(2)):
    return rr.play(model, cfg, RuleRankPredictor(3), games, SEED, FRAC, REPS, 2, want)


def test_scenes_do_not_depend_on_the_order_and_extra_actions_use_the_same_tiles():
    cfg = cfg_s3()
    m = tiny_model(cfg)
    info = {}

    def both(sid, row, legal, act, p):
        info[sid] = [int(x) for x in legal]
        return [int(legal[0]), int(legal[-1])]

    a = run(m, cfg, both)
    assert len(a) >= 3 and all(len(x["val"]) == 2 and len(x["val"][0]) == REPS for x in a.values())
    # 候補を減らして（枝の数・判断の番号が変わる）打ち直しても、同じ場面・同じ手の値は同じ
    b = run(m, cfg, lambda sid, row, legal, act, p: [int(legal[-1])])
    assert a.keys() == b.keys()
    for k in a:
        assert b[k]["val"][0] == a[k]["val"][1] and b[k]["win"][0] == a[k]["win"][1]
    # 1 半荘ずつ回しても同じ（区画の切り方によらない）
    c = run(m, cfg, both, range(1, 2))
    assert c and all(c[k]["val"] == a[k]["val"] for k in c) and set(c) == {k for k in a if k.startswith("1-")}


def test_picking_ignores_the_decision_and_has_the_wanted_share():
    ks = [(g, k, e, s) for g in range(20) for k in range(5) for e in range(20) for s in range(3)]
    x = np.mean([rr.picked(1, k, 0.1) for k in ks])
    assert 0.08 < x < 0.12


def test_candidates_have_no_duplicates():
    p = np.array([0.0, 0.1, 0.5, 0.2, 0.15, 0.05])
    legal = np.array([1, 2, 3, 4, 5])
    assert rr.candidates(p, legal, 2, 0.0) == [2, 3, 4, 1]
    assert rr.candidates(p, legal, 5, 0.999) == [5, 2, 3, 4]
    assert rr.candidates(p, np.array([1, 2]), 1, 0.5) == [1, 2]


def test_cross_regret_is_zero_on_average_without_a_real_difference():
    g = np.random.default_rng(0)
    v = g.normal(size=(4000, 4, 16))
    x = [rr.cross_regret(y, 0) for y in v]
    assert abs(np.mean(x)) < 4 * np.std(x) / len(x) ** 0.5, "ぶれだけなら 0（素朴な最大は正に出る）"
    assert np.mean(v.mean(2).max(1) - v.mean(2)[:, 0]) > 0.2
    v[:, 2] += 1.0
    assert 0.9 < np.mean([rr.cross_regret(y, 0) for y in v]) < 1.1


def test_summary_uses_extra_actions():
    base = {"0-0-1-0": {"kind": "pon", "driver": 7, "acts": [7, 9], "val": [[0.0] * 4, [1.0] * 4]}}
    d = rr.summarize(base, None)["all"]
    assert d["regret"][0] == 1.0 and d["gain"][0] == 0.0
    c = rr.summarize(base, {"0-0-1-0": {"act": 11, "extra": {"acts": [11], "val": [[3.0] * 4]}}})["pon"]
    assert c["gain"][0] == 3.0 and c["regret"][0] == 0.0 and c["same_as_driver"] == 0.0


def test_stratified_set_contains_the_uniform_one_and_counts_the_population():
    """層別：種類ごとの割合で選ぶ。割合の小さい組の場面は必ず含まれ、分岐の値も同じ。もとの判断の数を種類ごとに数える"""
    cfg = cfg_s3()
    m = tiny_model(cfg)
    kinds = {}

    def want(sid, row, legal, act, p):
        kinds[sid] = rr.kind_of(row["mask"][0])
        return [int(legal[0])]

    plain = run(m, cfg, want)
    fr = {**{k: FRAC for k in rr.parse_fracs("", 0.0)}, "kita": 0.5}
    count: dict[str, int] = {}
    strat = rr.play(m, cfg, RuleRankPredictor(3), range(2), SEED, fr, REPS, 2, want, count=count)
    assert set(plain) <= set(strat) and all(strat[k] == plain[k] for k in plain)
    more = set(strat) - set(plain)
    assert more and all(kinds[k] == "kita" for k in more), "割合を上げた種類だけが増える"
    n = sum(kinds[k] == "kita" for k in strat)
    assert 0.2 < n / count["kita"] < 0.8 and sum(count.values()) > 100


def test_parse_fracs_rejects_unknown_kinds():
    import pytest

    assert rr.parse_fracs("riichi=0.1", 0.02) | {"riichi": 0.02} == rr.parse_fracs("", 0.02)
    with pytest.raises(ValueError):
        rr.parse_fracs("reach=0.1", 0.02)


def test_weighted_value_goes_back_to_the_population_mean():
    """立直を 10 倍多く選んだ組でも、全体の平均と誤差の大きさは、もとの割合に戻る"""
    g = np.random.default_rng(1)
    count = {"riichi": 500, "discard": 9500}
    est = []
    for _ in range(300):
        x = {"riichi": g.normal(0.04, 0.2, 400), "discard": g.normal(0.0, 0.05, 400)}
        est.append(rr.weighted(x, count))
    est = np.array(est)
    assert abs(est[:, 0].mean() - 0.002) < 3e-4, "0.05 × 0.04"
    half = (est[:, 2] - est[:, 0]).mean()
    assert 0.85 < 1.96 * est[:, 0].std() / half < 1.15
