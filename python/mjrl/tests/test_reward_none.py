"""報酬なし（env.reward ＝ "none"。オーナー 2026-12-23、CURRICULUM_V2 §17.2・§17.7）：観測の reward 区画は 0、終わりの報酬の値は持たない
（mj-py の dict に鍵がなく、読むと KeyError）、評価の reward・reward_2 は記録しない。固定のプリセットは前と同じ"""

from __future__ import annotations

import mj_py
import numpy as np
import pytest

from mjrl.config import RewardCfg
from mjrl.evaluate import ARRANGEMENTS_3, METRICS, Player, metrics_for, summarize
from mjrl.rollout import terminal_reward
from mjrl.stats import finished_arrays


def _play_ai(rules: str, reward: str, games: int = 4):
    """AI の席で打つ（全員が最初の合法手）。RuleBot だけの卓は判断の行を返さない"""
    sched = [(i, mj_py.game_seed(7, i), [False, True, True]) for i in range(games)]
    env = mj_py.VecEnv(rules=rules, num_tables=games, seed=7, reward=reward, schedule=sched)
    off = {n: (o, w) for n, o, w in env.policy_layout}
    rows, fins = [], []
    b = env.observe()
    fins += b["finished"]
    while not env.is_done:
        rows.append(b["policy"])
        a = np.argmax(b["mask"], 1).astype(np.int64)
        b = env.step(b["decision_id"], a)
        fins += b["finished"]
    return off, np.concatenate(rows), fins


@pytest.mark.parametrize("rules", ["fever-sanma", "tenhou-sanma"])
def test_none_has_a_zero_reward_section_and_no_end_rewards(rules):
    off, pol, fins = _play_ai(rules, "none")
    o, w = off["reward"]
    assert len(pol) > 0 and w == 6
    assert np.all(pol[:, o : o + w] == 0.0)
    assert fins and all("rewards" not in f and "rewards_normalized" not in f for f in fins)
    assert all(f["presets"] == ["none"] * 3 for f in fins)
    # 固定のプリセットは前と同じ（区画は 0 でない、終わりの報酬の値がある）
    off2, pol2, fins2 = _play_ai(rules, "tenhou-sanma-7dan-tonnan")
    assert np.any(pol2[:, o : o + w] != 0.0)
    assert all(len(f["rewards_normalized"]) == 3 for f in fins2)


def test_reading_end_rewards_with_none_fails():
    _, _, fins = _play_ai("fever-sanma", "none")
    fa = finished_arrays(fins)
    assert "rewards_normalized" not in fa
    # 終わりの報酬を読む段（② と ③）は KeyError で落ちる
    for stage in ("2", "3"):
        with pytest.raises(KeyError):
            terminal_reward(RewardCfg(stage=stage), fa)
    # フィーバーの① の報酬は読まない
    r = terminal_reward(RewardCfg(stage="f1"), fa)
    assert r.shape == (len(fins), 3)
    # 評価：reward・reward_2 を記録する量に入れると KeyError、"none" の量（metrics_for）なら記録しない
    assert "reward" not in metrics_for("none") and "reward_2" not in metrics_for("none")
    assert metrics_for("tenhou-sanma-7dan-tonnan") == METRICS
    n = len(ARRANGEMENTS_3)
    six = [dict(f, game_id=i) for i, f in enumerate((fins * n)[:n])]
    with pytest.raises(KeyError):
        summarize(six, [Player("x", None)], 1, ARRANGEMENTS_3, 3, METRICS)
    res = summarize(six, [Player("x", None)], 1, ARRANGEMENTS_3, 3, metrics_for("none"))
    assert "reward" not in res["x"]["metrics"] and "fever_reward" in res["x"]["metrics"]
