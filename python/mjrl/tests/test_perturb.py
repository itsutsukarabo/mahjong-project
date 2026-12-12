"""揺さぶりの試し（mjrl.probes.perturb）：元の行との突き合わせと、赤 5 をふつうの 5 と見る比べ方"""

import numpy as np

from mjrl.probes.common import NAMES
from mjrl.probes.perturb import merge_red, moves

IDX = {n: i for i, n in enumerate(NAMES)}


def test_merge_red_maps_every_red_action_to_the_plain_one():
    to = merge_red()
    assert NAMES[to[IDX["dahai:5pr:tsumogiri"]]] == "dahai:5p:tsumogiri" and NAMES[to[IDX["reach:5sr"]]] == "reach:5s"
    assert not any(q.endswith("r") for i, j in enumerate(to) if i != j for q in NAMES[j].replace(":", ",").split(","))
    assert to[IDX["dahai:1m"]] == IDX["dahai:1m"] and to[IDX["pass"]] == IDX["pass"] and to[IDX["reach:1m"]] == IDX["reach:1m"]


def test_moves_compare_with_the_base_row_of_the_same_decision():
    p = np.zeros((4, len(NAMES)))
    a, b, red, plain = IDX["dahai:1p"], IDX["dahai:2p"], IDX["dahai:5pr"], IDX["dahai:5p"]
    p[0, [a, b]] = 0.75, 0.25  # 判断 0 の元
    p[1, red] = 1.0  # 判断 1 の元
    p[2, [a, b]] = 0.25, 0.75  # 判断 0 を変えた
    p[3, plain] = 1.0  # 判断 1 の赤を替えた：赤を見なければ同じ手
    head = np.array([[0, 0, 0, 5], [1, 0, 1, 5], [0, 1, 0, 5], [1, 1, 1, 5]])
    r = moves(head, p, ["base", "x"], ["pon", "discard"])
    assert r == {"x": {"all": [2, 0.25, 0.5], "pon": [1, 0.5, 1.0], "discard": [1, 0.0, 0.0]}}
