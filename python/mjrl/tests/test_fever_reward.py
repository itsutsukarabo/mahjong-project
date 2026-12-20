"""フィーバーの① の報酬（CURRICULUM_V2 §17.2、オーナー 2026-12-21）：局の報酬 ＝ 和了の回数 × 1 ＋（荒牌流局で聴牌なら 1）。
途中流局は 0、放銃・点数・フィーバー立直そのものは入れない。

ここは手で組んだ局の数（mj-py の finished の stats と同じ形：hora は和了ごとに 1、exhaustive_tenpai は荒牌流局で聴牌の席）から、
terminal_reward が式と同じ値を出すことを確かめる。エンジンの自己対戦の局で、牌譜のイベントから数えた値と同じになることは、
mj-py がフィーバーのルールを受け付けた後に足す（test_fever_reward_selfplay）。
"""
from __future__ import annotations

import numpy as np

from mjrl.config import RewardCfg
from mjrl.rollout import terminal_reward
from mjrl.stats import COUNTS, finished_arrays


def game(hora, exhaustive, tenpai, deal_in=(0, 0, 0), score_delta=(0, 0, 0)) -> dict:
    """1 局戦の終わった対局 1 つ（席 3）。tenpai は荒牌流局のときの聴牌の印"""
    st = {k: [0, 0, 0] for k in COUNTS}
    st["kyokus"] = [1, 1, 1]
    st["hora"] = list(hora)
    st["deal_in"] = list(deal_in)
    st["score_delta"] = list(score_delta)
    st["exhaustive"] = [int(exhaustive)] * 3
    st["exhaustive_tenpai"] = [int(exhaustive and t) for t in tenpai]
    return {"stats": st, "ranks": [1, 2, 3], "table": 0, "game_id": 0, "overflow": 0}


CASES = {
    # ふつうの和了（席 0 が席 1 からロン）：和了 1 回、放銃・点は入れない
    "normal_win": (game((1, 0, 0), False, (0, 0, 0), deal_in=(0, 1, 0), score_delta=(8, -8, 0)), [1, 0, 0]),
    # フィーバーで 3 回和了（席 2、局が続く和了の後に最後の和了で局が終わる）
    "fever_three_wins": (game((0, 0, 3), False, (0, 0, 0), score_delta=(-30, -30, 60)), [0, 0, 3]),
    # フィーバーで 2 回和了の後、聴牌のまま荒牌流局（席 1）。ほかに聴牌の席 0 も ＋1
    "fever_wins_then_tenpai_draw": (game((0, 2, 0), True, (1, 1, 0)), [1, 3, 0]),
    # ノーテンの流局（全員ノーテン）
    "noten_draw": (game((0, 0, 0), True, (0, 0, 0)), [0, 0, 0]),
    # 途中流局（九種九牌など）：聴牌でも 0
    "abortive_draw": (game((0, 0, 0), False, (1, 1, 1)), [0, 0, 0]),
    # ダブロン（席 0 と席 2 が席 1 からロン）：和了した 2 人がそれぞれ ＋1
    "double_ron": (game((1, 0, 1), False, (0, 0, 0), deal_in=(0, 1, 0)), [1, 0, 1]),
    # 流し役満（荒牌流局として扱う。`is_exhaustive` に入る。オーナー 2026-12-21）：流した人（席 0）が聴牌なら ＋1、流しそのものの加点はない。
    # 点数は入れないので、流しの精算（役満のツモと同じ払い）があっても値は同じ
    "nagashi_tenpai": (game((0, 0, 0), True, (1, 0, 1), score_delta=(96, -48, -48)), [1, 0, 1]),
    # 流し役満で、流した人（席 0）がノーテン：0
    "nagashi_noten": (game((0, 0, 0), True, (0, 1, 0), score_delta=(96, -48, -48)), [0, 1, 0]),
}


def test_fever_reward_matches_the_formula_on_hand_built_kyoku():
    rc = RewardCfg(stage="f1")
    games = [g for g, _ in CASES.values()]
    got = terminal_reward(rc, finished_arrays(games))
    want = np.array([w for _, w in CASES.values()], dtype=np.float64)
    for (name, _), g_row, w_row in zip(CASES.items(), got, want):
        assert list(g_row) == list(w_row), name


def test_points_and_deal_in_do_not_change_the_fever_reward():
    rc = RewardCfg(stage="f1")
    a = game((1, 0, 0), False, (0, 0, 0), deal_in=(0, 1, 0), score_delta=(8, -8, 0))
    b = game((1, 0, 0), False, (0, 0, 0), deal_in=(0, 0, 0), score_delta=(80000, -40000, -40000))
    ra, rb = terminal_reward(rc, finished_arrays([a])), terminal_reward(rc, finished_arrays([b]))
    assert (ra == rb).all()
