"""mjrl.probes（seeds・seed_branch・yakuman_tenpai・pon・common）のテスト（D-145、2026-12-12）：場面の定義と、小さなモデルで最後まで回りまとめが出ること"""

from __future__ import annotations

import types
from collections import Counter

import mj_py
import numpy as np
import pytest

from mjrl.probes import common, pon, seed_branch, seeds, yakuman_tenpai
from mjrl.stage3 import KState

KIND = {n: i for i, n in enumerate([f"{d}m" for d in range(1, 10)] + [f"{d}p" for d in range(1, 10)] + [f"{d}s" for d in range(1, 10)] + list("ESWNPFC"))}


@pytest.fixture(scope="module")
def layout():
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=1, seed=0)
    return {n: (o, d) for n, o, d in env.policy_layout}, env.observe()


def row_with(layout, hand: dict, visible: dict | None = None, dora: dict | None = None):
    lay, b = layout
    pol = np.zeros(b["policy"].shape[1], np.float32)
    o, _ = lay["hand"]
    ot, _ = lay["tiles"]
    for t, c in hand.items():
        pol[o + KIND[t]] = c / 4
    for t, c in (visible or {}).items():
        pol[ot + 34 + KIND[t]] = c / 4
    for t, c in (dora or {}).items():
        pol[ot + KIND[t]] = c / 4
    ev = np.zeros((4, b["events"].shape[2]), np.int16)
    return pol, ev


def test_kind_and_tile_index_of_actions():
    for a, nm in enumerate(common.NAMES):
        if nm.startswith("dahai:"):
            t = nm.split(":")[1]
            assert seeds.kind_of_action(a) == KIND[t.rstrip("r")]
            assert seeds.TILE_NAMES[common.tile_index_of_action(a)] == t
        elif nm.startswith("reach:"):
            assert seeds.TILE_NAMES[common.tile_index_of_action(a)] == nm.split(":")[1]
        else:
            assert seeds.kind_of_action(a) is None and common.tile_index_of_action(a) is None


def test_seeds_of(layout):
    lay, _ = layout
    # 大三元：白・發の対子、中は見えていない
    pol, ev = row_with(layout, {"P": 2, "F": 2, "1p": 3, "2s": 1, "3s": 1, "4s": 1, "9p": 3})
    s = seeds.seeds_of(pol, ev, 0, lay)
    assert s["daisangen"] == {31, 32, 33} and "kokushi" not in s and "suuankou" not in s, s
    # 中が手の外で 1 枚見えていれば芽ではない
    pol, ev = row_with(layout, {"P": 2, "F": 2, "1p": 3}, visible={"C": 1})
    assert "daisangen" not in seeds.seeds_of(pol, ev, 0, lay)
    # 国士：么九牌 9 種以上
    pol, ev = row_with(layout, {t: 1 for t in ["1m", "9m", "1p", "9p", "1s", "9s", "E", "S", "W"]} | {"5p": 2, "6p": 2})
    assert seeds.seeds_of(pol, ev, 0, lay)["kokushi"] == {KIND[t] for t in ["1m", "9m", "1p", "9p", "1s", "9s", "E", "S", "W"]}
    # 四暗刻：3 枚以上が 3 種
    pol, ev = row_with(layout, {"2p": 3, "5s": 3, "W": 3, "7p": 1})
    assert seeds.seeds_of(pol, ev, 0, lay)["suuankou"] == {KIND["2p"], KIND["5s"], KIND["W"]}


def test_dora_scene(layout):
    lay, b = layout
    legal = np.zeros(len(common.NAMES), bool)
    for t in ["2p", "7s", "E"]:
        legal[common.NAMES.index(f"dahai:{t}")] = True
    pol, ev = row_with(layout, {"2p": 1, "7s": 1, "E": 1}, dora={"7s": 1})
    assert seeds.dora_scene(pol, ev, lay, legal, 8) == {common.NAMES.index("dahai:7s")}
    pol, ev = row_with(layout, {"2p": 1, "7s": 1, "E": 1}, dora={"N": 1})
    assert seeds.dora_scene(pol, ev, lay, legal, 8) is None, "北のドラは数えない"


def test_pon_shapes_and_yakuhai():
    h = np.zeros(34, int)
    for t, c in {"3p": 2, "4p": 1, "5p": 1, "6s": 2, "7s": 1, "8s": 1, "4s": 2}.items():
        h[KIND[t]] = c
    sp = pon.shapes(h, {}, KIND["3p"])
    assert sp["tanyao"] and not sp["honitsu"]
    h2 = np.zeros(34, int)
    for t, c in {"2p": 2, "3p": 1, "4p": 1, "7p": 3, "E": 2, "W": 1, "1s": 1}.items():
        h2[KIND[t]] = c
    assert pon.shapes(h2, {}, KIND["2p"])["honitsu"]
    st = KState((35000, 35000, 35000), 1, 1, 0, 0, 0)  # 南場、親は席 0
    assert pon.yakuhai_kinds(st, 1) == {31, 32, 33, KIND["S"]}
    assert pon.yakuhai_kinds(st, 2) == {31, 32, 33, KIND["S"], KIND["W"]}


@pytest.fixture(scope="module")
def tiny_run(tmp_path_factory):
    from test_rank_forecast import tiny_s3_run

    return tiny_s3_run(tmp_path_factory.mktemp("probes"))


def test_seed_branch_runs_and_summarizes(tiny_run, tmp_path):
    a = types.SimpleNamespace(run=str(tiny_run), ckpt=str(tiny_run / "ckpt" / "u0000005.pt"), games=4, seed=1, reps=2, min_p=0.0, seed_min_p=0.0,
                              dora_prob=1.0, dora_max_discards=8, cap=3, tables=4, threads=2, device="cpu", memory_fraction=0.1, out=str(tmp_path / "sb"))
    r = seed_branch.run(a)
    assert r["scenes"] and all(len(s["val"]) == 2 and len(s["val"][0]) == 2 for s in r["scenes"])
    s = seed_branch.summarize(r)
    assert any(k.endswith("|all") for k in s)


def test_yakuman_tenpai_counts(tiny_run, tmp_path):
    won, ten = Counter(), Counter()
    lab = [0] * 46
    i = yakuman_tenpai.YAKU_NAMES.index("daisangen")
    lab[i] = 1
    n = yakuman_tenpai.count_kyoku_ends([{"yaku_label": [lab, lab, None], "winners": [0]}], won, ten)
    assert n == 1 and won == {"daisangen": 1} and ten == {"daisangen": 1}
    a = types.SimpleNamespace(run=str(tiny_run), ckpt=str(tiny_run / "ckpt" / "u0000005.pt"), games=3, seed=1, tables=3, threads=2, out=str(tmp_path / "ym"))
    r = yakuman_tenpai.run(a)
    assert r["kyoku"] >= 3 and r["update"] == 5


def test_pon_probe_runs_and_summarizes(tiny_run, tmp_path):
    a = types.SimpleNamespace(run=str(tiny_run), ckpt=str(tiny_run / "ckpt" / "u0000005.pt"), games=6, seed=2, reps=2, cap=4, prob=1.0,
                              tables=6, threads=2, out=str(tmp_path / "pon"))
    r = pon.run(a)
    assert r["rows"], "ポンできる判断がある"
    for x in r["rows"]:
        assert x["meaningless"] == (not x["pon_yakuhai"] and not x["pass_flag"] and not x["yakuhai_anko"])
        # ポン側の印 ＝ ポンする牌が役牌か、副露に役牌（見送り側の印）
        assert x["pon_flag"] == (x["pon_yakuhai"] or x["pass_flag"])
        # エンジンのポンの先読みの詳しい版（debug_analysis）：聴牌なら役の付く待ちの区分、1 シャンテンならタンヤオの形
        if x["post_shanten"] == 0:
            assert x["post_tenpai_yaku"] in ("yakuhai", "kuitan", "other", "none") and x["post_1shanten_tanyao"] is None
            assert (x["post_tenpai_yaku"] == "yakuhai") == x["pon_flag"]
            assert x["tenpai_discards"] >= 1
            # 一番良い打牌で役が付くなら、どれかの打牌でも付く
            assert x["post_tenpai_yaku"] == "none" or x["post_tenpai_yaku_any"] != "none"
        else:
            assert x["post_tenpai_yaku"] is None and x["tenpai_discards"] == 0
            assert (x["post_1shanten_tanyao"] is None) == (x["post_shanten"] != 1)
    s = pon.summarize(r)
    assert s["all"]["n"] == len(r["rows"]) and "flags(pon,pass)" in s
    assert "post_tenpai_yaku" in s and "post_1shanten_tanyao" in s


def test_yaku_wait_labels():
    assert pon.yaku_wait(True, 0, False) == "yakuhai"
    assert pon.yaku_wait(False, 3, True) == "kuitan"
    assert pon.yaku_wait(False, 3, False) == "other"
    assert pon.yaku_wait(False, 0, True) == "none"
