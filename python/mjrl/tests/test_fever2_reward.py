"""フィーバーの② の報酬（CURRICULUM_V2 §17.7 の 1、オーナー 2026-12-21）：局の報酬 ＝ レーキの後の点の差 ÷ score_scale（log をかけない）。

1. 手で組んだ局（mj-py の finished の stats と同じ形）で、terminal_reward が式と同じ値を出す：
   ふつうの和了・フィーバーで何回か和了・放銃・レーキのある局・流局（聴牌料）・途中流局
2. 本物のフィーバー三麻の局（席 0 は最初の合法手・席 1・2 は RuleBot、牌譜を記録）で、stats の score_delta が 牌譜の kyoku_end.scores − kyoku_start.scores
   （レーキの後）と同じで、報酬がその ÷ score_scale になる。レーキのある局・フィーバーで続く和了・放銃・流局が 1 回以上あること
3. 設定：score_scale と shanten_coef を書かない f2 の設定は読み込みで落ちる（数はオーナーが決める。§17.7）
"""
from __future__ import annotations

import json
import math

import mj_py
import numpy as np
import pytest

from mjrl.config import RewardCfg, from_dict
from mjrl.pillars import metric_name, seat_value
from mjrl.rollout import terminal_reward
from mjrl.stats import COUNTS, finished_arrays

SCALE = 20.0  # テストの値（本番の割る数は未決、§17.7 の 2）


def game(score_delta, hora=(0, 0, 0), deal_in=(0, 0, 0), exhaustive=False) -> dict:
    st = {k: [0, 0, 0] for k in COUNTS}
    st["kyokus"] = [1, 1, 1]
    st["hora"] = list(hora)
    st["deal_in"] = list(deal_in)
    st["score_delta"] = list(score_delta)
    st["exhaustive"] = [int(exhaustive)] * 3
    return {"stats": st, "ranks": [1, 2, 3], "table": 0, "game_id": 0, "overflow": 0}


# score_delta は局の終わりの持ち点（レーキの後）− 局の始め。レーキ（rules/fever-sanma.toml：収入 ÷ 10、最低 1・最高 4、フィーバーは和了の回数 × 2・最高 10）は
# 和了者の分から引かれ、払った分はだれも受け取らない（合計は −レーキ）
CASES = {
    # ふつうの和了：席 0 が席 1 から 20 点のロン、レーキ 2 → ＋18・−20・0
    "normal_win_with_rake": game((18, -20, 0), hora=(1, 0, 0), deal_in=(0, 1, 0)),
    # 小さい和了：ロン 8 点、レーキは最低の 1 → ＋7・−8・0
    "small_win_min_rake": game((7, -8, 0), hora=(1, 0, 0), deal_in=(0, 1, 0)),
    # フィーバーで 3 回和了（席 2。ツモ 3 回で席 0・1 が 10 点ずつ × 3）、レーキは 3 × 2 ＝ 6 → −30・−30・＋54
    "fever_three_wins": game((-30, -30, 54), hora=(0, 0, 3)),
    # 放銃：席 1 が席 2 に 40 点の放銃、レーキ 4（最高）→ 0・−40・＋36
    "deal_in": game((0, -40, 36), hora=(0, 0, 1), deal_in=(0, 1, 0)),
    # 流局の聴牌料（席 0 だけ聴牌）、レーキは収入 2 ÷ 10 → 最低の 1 → ＋1・−1・−1
    "exhaustive_draw_tenpai": game((1, -1, -1), exhaustive=True),
    # 途中流局：点は動かない
    "abortive_draw": game((0, 0, 0)),
}


def test_f2_reward_is_the_score_after_rake_over_the_scale():
    rc = RewardCfg(stage="f2", score_scale=SCALE)
    games = list(CASES.values())
    got = terminal_reward(rc, finished_arrays(games))
    for (name, g), row in zip(CASES.items(), got):
        want = [v / SCALE for v in g["stats"]["score_delta"]]
        assert row.tolist() == pytest.approx(want, abs=0, rel=1e-12), name


def test_f2_reward_is_not_compressed():
    """log1p をかけない：16 点と 8 点の和了の報酬の比は 2（§17.7 の 1 の例）。符号もそのまま"""
    rc = RewardCfg(stage="f2", score_scale=SCALE)
    r = terminal_reward(rc, finished_arrays([game((16, -16, 0)), game((8, -8, 0))]))
    assert r[0, 0] / r[1, 0] == pytest.approx(2.0)
    assert r[0, 1] == -r[0, 0]
    assert not math.isclose(r[0, 0], math.log1p(16 / SCALE))


def test_pillar_metric_is_the_same_value():
    cfg = from_dict({"reward": {"stage": "f2", "score_scale": SCALE, "shanten_coef": 0.0}, "env": {"rules": "fever-sanma", "reward": "none"}})
    assert metric_name(cfg) == "fever_score"
    g = CASES["fever_three_wins"]
    assert [seat_value(cfg, g, s) for s in range(3)] == pytest.approx([-30 / SCALE, -30 / SCALE, 54 / SCALE])


@pytest.mark.parametrize("missing", ["score_scale", "shanten_coef"])
def test_f2_needs_the_owner_values_written_in_the_config(missing):
    rew = {"stage": "f2", "score_scale": SCALE, "shanten_coef": 0.0}
    del rew[missing]
    with pytest.raises(ValueError, match=missing):
        from_dict({"reward": rew})
    with pytest.raises(ValueError, match="score_scale"):
        from_dict({"reward": {"stage": "f2", "score_scale": 0.0, "shanten_coef": 0.0}})


def _selfplay_rulebot(games: int):
    """席 0 は最初の合法手、席 1・2 は RuleBot（RuleBot だけの卓は作れない）"""
    sched = [(i, mj_py.game_seed(17, i), [False, True, True]) for i in range(games)]
    env = mj_py.VecEnv(rules="fever-sanma", num_tables=64, seed=17, reward="none", schedule=sched, record_logs=True)
    fins = []
    b = env.observe()
    fins += b["finished"]
    while not env.is_done:
        b = env.step(b["decision_id"], np.argmax(b["mask"], 1).astype(np.int64))
        fins += b["finished"]
    return fins


def test_f2_reward_matches_the_log_on_real_fever_kyoku():
    fins = _selfplay_rulebot(400)
    assert len(fins) == 400
    rc = RewardCfg(stage="f2", score_scale=SCALE)
    got = terminal_reward(rc, finished_arrays(fins))
    seen = {"rake": 0, "fever_multi_win": 0, "deal_in": 0, "ryukyoku": 0}
    for f, row in zip(fins, got):
        evs = [json.loads(x) for x in f["log_jsonl"].splitlines() if x.strip()]
        ks = [e for e in evs if e.get("type") == "kyoku_start"]
        ke = [e for e in evs if e.get("type") == "kyoku_end"]
        assert len(ks) == 1 and len(ke) == 1  # 1 局戦
        start, end = ks[0]["scores"], ke[0]["scores"]
        delta = [e - s for s, e in zip(start, end)]
        assert list(f["stats"]["score_delta"]) == delta
        assert row.tolist() == pytest.approx([d / SCALE for d in delta], rel=1e-12)
        rake = ke[0].get("rake") or [0, 0, 0]
        assert sum(delta) == -sum(rake)  # レーキの後：合計は −レーキ
        hs = [e for e in evs if e.get("type") == "hora"]
        seen["rake"] += sum(rake) > 0
        seen["fever_multi_win"] += any(c >= 2 for c in f["stats"]["hora"])
        seen["deal_in"] += any(h["actor"] != h["target"] for h in hs)
        seen["ryukyoku"] += any(e.get("type") == "ryukyoku" for e in evs)
    assert all(v > 0 for v in seen.values()), seen
