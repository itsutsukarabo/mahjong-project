"""立直者への放銃の数え方（mjrl.measure.deal_in_to_riichi_counts）のテスト（2026-12-10：半荘で 100% を超えていた。D-145）"""

from __future__ import annotations

import json

from mjrl.measure import deal_in_to_riichi_counts


def log(*evs) -> str:
    return "".join(json.dumps(e) + "\n" for e in evs)


def test_counts_per_kyoku_and_resets_riichi_seats():
    ks = {"type": "kyoku_start"}
    text = log(
        # 局 1：席 1 が立直、席 0 が放銃
        ks, {"type": "reach_accepted", "actor": 1}, {"type": "hora", "actor": 1, "target": 0},
        # 局 2：立直なし。席 1 が席 0 から和了（立直者への放銃ではない。前の局の立直を持ち越さない）
        ks, {"type": "hora", "actor": 1, "target": 0},
        # 局 3：席 2 が立直、流局
        ks, {"type": "reach_accepted", "actor": 2}, {"type": "ryukyoku"},
    )
    c = deal_in_to_riichi_counts(text, [False, False, True])
    # 分母：局 1 の席 0・2（席 1 から見た他家の立直はない）、局 3 の席 0・1 → ai 3（席 0 ×2・席 1）・rulebot 1（席 2）
    assert c == {"ai": [3, 1], "rulebot": [1, 0]}


def test_rate_never_exceeds_one_on_many_kyoku():
    ks = {"type": "kyoku_start"}
    evs = []
    for _ in range(10):
        evs += [ks, {"type": "reach_accepted", "actor": 1}, {"type": "hora", "actor": 1, "target": 0}]
    c = deal_in_to_riichi_counts(log(*evs), [False, False, False])
    assert c["ai"][1] <= c["ai"][0] and c["ai"] == [20, 10]
