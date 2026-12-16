"""和了と見送りを打ち比べる調べ（mjrl.probes.win_pass）のテスト：候補の選び方・場面の分け方・得の計算、分岐の道具の on_end が今までの値を変えないこと"""

import numpy as np
from test_random_regret import FRAC, REPS, SEED, run
from test_stage3_watch import cfg_s3, tiny_model

from mjrl.probes import random_regret as rr
from mjrl.probes import win_pass as wp
from mjrl.probes.common import NAMES
from mjrl.stage3 import RuleRankPredictor

WINS = [i for i in range(len(NAMES)) if rr.WIN[i]]
PASS = NAMES.index("pass")
DISCARD = next(i for i, n in enumerate(NAMES) if n.startswith("dahai"))


def test_the_pair_is_the_best_win_and_the_best_other_action():
    p = np.zeros(len(NAMES))
    p[[WINS[0], PASS, DISCARD]] = 0.9, 0.04, 0.06
    assert wp.pair(p, np.array([DISCARD, WINS[0], PASS])) == [WINS[0], DISCARD]
    assert wp.pair(p, np.array([WINS[0], PASS])) == [WINS[0], PASS]
    assert wp.pair(p, np.array([DISCARD, PASS])) == [] and wp.pair(p, np.array([WINS[0]])) == []


def scene(val, end, start=3, oya=False):
    return {"val": val, "end": end, "rank_start": start, "oya": oya, "tier": "haneman", "win": [[1, 1], [0, 1]], "deal_in": [[0, 0], [1, 0]],
            "p_not_win": {"driver": 0.25}}


def test_scenes_are_split_by_whether_the_win_ends_the_game_and_by_the_rank():
    ends = scene([[-1.0, -1.0], [-1.0, 0.0]], [[[True, 3], [True, 3]], [[True, 3], [False, 2]]])
    cont = scene([[0.2, 0.2], [0.1, 0.1]], [[[False, 3], [False, 3]], [[True, 3], [True, 3]]], oya=True)
    mixed = scene([[0.0, 0.0], [0.0, 0.0]], [[[True, 2], [False, 3]], [[True, 2], [True, 2]]], start=2)
    assert [wp.group(s) for s in (ends, cont, mixed)] == ["ends|rank3", "continues|rank3", "mixed|rank_mixed"]
    assert wp.gain(ends) == 0.5 and abs(wp.gain(cont) + 0.1) < 1e-12
    out = wp.summarize({"a": ends, "b": cont, "c": mixed}, {"win": 7}, 10)
    a = out["start3|ends|rank3"]
    assert a["n"] == 1 and a["per_1000_games"] == 100.0 and a["pass_gain"][0] == 0.5
    assert a["after_pass"] == {"won_again": 0.5, "deal_in": 0.5, "rank": {1: 0.0, 2: 0.5, 3: 0.5}}
    assert "start3|continues|rank3|same_rank|oya" in out and "start2|mixed|rank_mixed" in out


def test_on_end_sees_every_branch_and_does_not_change_the_values():
    cfg = cfg_s3()
    m = tiny_model(cfg)

    def both(sid, row, legal, act, p):
        return [int(legal[0]), int(legal[-1])]

    a, seen = run(m, cfg, both), []
    b = rr.play(m, cfg, RuleRankPredictor(3), range(2), SEED, FRAC, REPS, 2, both, on_end=lambda *x: seen.append(x))
    assert a == b
    assert sorted((s, c, r) for s, c, r, _ in seen) == sorted((s, c, r) for s in a for c in range(2) for r in range(REPS))
    assert all(f["kyoku_end"] is not None for *_, f in seen)
