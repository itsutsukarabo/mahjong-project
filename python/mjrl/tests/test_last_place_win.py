"""最下位のまま半荘が終わる和了の場面の数（recheck.last_place_win、STAGE3_PLAN §11.2 の測り 2）：記録だけで、選び方・乱数は変わらない"""

import numpy as np
from test_recheck_always import batch, make, probs_for

from mjrl.recheck_train import last_place_win


def act_x(rows):
    """行ごとの（枠, 終わるか, 局の後の順位, 順位の変化）。None は和了できない行"""
    x = np.zeros((len(rows), 12, 14), np.float16)
    for i, r in enumerate(rows):
        if r:
            x[i, r[0], [0, 9, 10, 11]] = [1, r[1], r[2] / 4, r[3] / 3]
    return x


ROWS = [None, (0, 1, 3, 0), (1, 1, 3, 0), (0, 0, 3, 0), (0, 1, 2, 1), (1, 1, 1, 2)]


def test_only_a_win_that_ends_the_game_in_the_same_last_place_counts():
    assert last_place_win(act_x(ROWS), 3).tolist() == [False, True, True, False, False, False]
    assert not last_place_win(act_x(ROWS), 4).any(), "四麻の 3 位は最下位でない"


def test_the_count_is_a_record_only_and_resets_every_update():
    li, acts = np.arange(6), np.zeros(6, np.int64)
    b = batch(6, {1, 4, 5})
    acts[:] = b["mask"].argmax(1)
    rc0, env0 = make(["daiminkan"])
    rc0.select(b, li, probs_for(b), acts, np.zeros((6, 3), np.int64), update=0)
    assert "last_place_win" not in rc0.take_stats(), "足した配列のない観測では書かない"
    rc1, env1 = make(["daiminkan"])
    rc1.select(b | {"act_x": act_x(ROWS)}, li, probs_for(b), acts, np.zeros((6, 3), np.int64), update=0)
    assert env1.calls == env0.calls and rc1.rng.random() == rc0.rng.random(), "選ぶ場面も乱数も同じ"
    assert rc1.take_stats()["last_place_win"] == {"seen": 2, "picked": 1}
    assert rc1.take_stats()["last_place_win"] == {"seen": 0, "picked": 0}
