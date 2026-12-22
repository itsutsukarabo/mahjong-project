"""3 着確定の和了を AI の手から外す（CURRICULUM_V2 §5）：mj-py の skip_win の印と、方策から外す所（rollout.forward・skip_wins）"""

from __future__ import annotations

import mj_py
import numpy as np
import pytest
import torch

from mjrl import start_bag as sb
from mjrl.model import Output, x_env_kw
from mjrl.rollout import ACT_RON, ACT_TSUMO, skip_wins

KEYS = ("policy", "events", "mask", "decision_id", "seat", "game_id")


def _bag(n=400, seed=0):
    return sb.as_env_bag(sb.w1_rows(n, 1, 3, 2, np.random.default_rng(seed)))  # 南 3 局（親は席 2）


# 三麻の南 3 局はオーラス。席 0 は 3 着で上と 37,500 点離れているので、役満でない和了はほとんど 3 着のまま半荘が終わる（外す場面）
LAST = {"scores": [10000, 47500, 47500], "bakaze": 1, "kyoku": 3, "honba": 0, "kyotaku": 0, "oya": 2}


def _env(skip: bool, seed=7, tables=32):
    kw = {"skip_win": True} if skip else {}
    return mj_py.VecEnv(rules="tenhou-sanma", num_tables=tables, seed=seed, threads=1, start_bag=_bag(100) + [LAST] * 100, **kw)


def _first_win_or_first(env, b):
    """和了できるならいつも和了する（外す場面を多く出す）。ほかは RuleBot の手（一様な手では和了がほとんど出ない）"""
    m = b["mask"]
    a = np.asarray(env.bot_actions(b["decision_id"], False), np.int64)
    a[m[:, ACT_TSUMO]] = ACT_TSUMO
    a[m[:, ACT_RON]] = ACT_RON
    return a


def test_action_ids_of_tsumo_and_ron():
    names = mj_py.action_names()
    assert names[ACT_TSUMO] == "tsumo" and names[ACT_RON] == "ron"


def test_skip_win_marks_only_wins_and_changes_nothing_else():
    """同じ行動の列なら、skip_win の有無で policy・events・mask・判断の並びが 1 ビットも同じ（D-147）。印はその和了が合法な行だけ"""
    a_env, b_env = _env(False), _env(True)
    a, b = a_env.observe(), b_env.observe()
    assert "skip_win" not in a and "skip_win" in b
    kinds = np.zeros(5, np.int64)
    wins = 0
    steps = 0
    while steps < 800:  # 袋から始め続ける卓は終わらないので、回数で切る
        for k in KEYS:
            assert np.array_equal(a[k], b[k]), k
        c = b["skip_win"]
        assert c.dtype == np.int8 and c.shape == (len(b["mask"]),)
        assert np.all(b["mask"][c == 1, ACT_TSUMO]) and np.all(b["mask"][(c >= 2), ACT_RON])
        np.add.at(kinds, c.astype(np.int64), 1)
        wins += int(b["mask"][:, ACT_TSUMO].sum() + b["mask"][:, ACT_RON].sum())
        act = _first_win_or_first(a_env, a)
        a = a_env.step(a["decision_id"], act)
        b = b_env.step(b["decision_id"], act)
        steps += 1
    assert kinds[1] + kinds[2] > 0, kinds  # 南 3 局から和了を必ず選ぶと、3 着確定の和了は出る
    assert kinds[1:].sum() < wins


def test_skip_wins_removes_the_action_from_the_policy_and_keeps_the_probability():
    logits = torch.zeros(3, 325)
    logits[:, ACT_TSUMO] = 2.0
    logits[:, ACT_RON] = 1.0
    out = Output(logits=logits, value=torch.zeros(3), hand=torch.zeros(3, 3, 34, 5), shanten=torch.zeros(3, 3, 10), tenpai=torch.zeros(3, 3),
                 waits=torch.zeros(3, 3, 34))
    o = skip_wins(out, torch.tensor([0, 1, 2], dtype=torch.int8))
    p_t = torch.softmax(logits[1], -1)[ACT_TSUMO]
    p_r = torch.softmax(logits[2], -1)[ACT_RON]
    assert torch.isnan(o.skip_p[0]) and torch.isclose(o.skip_p[1], p_t) and torch.isclose(o.skip_p[2], p_r)
    assert torch.equal(o.logits[0], logits[0])
    assert o.logits[1, ACT_TSUMO] < -1e8 and o.logits[1, ACT_RON] == 1.0
    assert o.logits[2, ACT_RON] < -1e8 and o.logits[2, ACT_TSUMO] == 2.0


def test_rulebot_seats_do_not_take_skipped_wins():
    """RuleBot の席：skip_win のときは、外す和了を選ばない（評価の比べが偏らないように）。和了を選ぶ席は学習の席（Python）と同じ形で数える"""
    bag = _bag(200, 1)
    sched = [(g, mj_py.game_seed(99, g), [True, True, False]) for g in range(200)]
    res = {}
    for skip in (False, True):
        kw = {"skip_win": True} if skip else {}
        env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=64, seed=99, threads=1, schedule=sched,
                           starts=[bag[g] for g in range(200)], **kw)
        b = env.observe()
        fins = list(b["finished"])
        rng = np.random.default_rng(3)
        while not env.is_done:
            a = np.array([rng.choice(np.nonzero(r)[0]) for r in b["mask"]], np.int64)
            # 学習の席（席 2）は和了を見送る（ボットの和了だけを数える）
            a[b["mask"][:, 323] & (b["mask"][:, ACT_TSUMO] | b["mask"][:, ACT_RON])] = 323
            b = env.step(b["decision_id"], a)
            fins += b["finished"]
        res[skip] = sorted((f["game_id"], tuple(f["ranks"])) for f in fins)
    # 外したボットは、外す場面で 3 着のまま終わる和了をしない：3 着の席がボットで、その和了で終わった半荘が減る［数は対局ごとに変わる］
    assert len(res[True]) == len(res[False]) == 200
    assert res[True] != res[False]


def test_x_env_kw_turns_on_skip_win_from_the_config():
    from test_mjrl import tiny

    assert "skip_win" not in x_env_kw(tiny())
    assert x_env_kw(tiny(env__skip_win=True))["skip_win"] is True
