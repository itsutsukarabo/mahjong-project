"""プリセット fever-sanma を名前で選べる（段 F1-5a の 1、オーナー 2026-12-16）。学習の環境は広い卓の形（行動 370・fever_x）で受け付ける
（CURRICULUM_V2 §17.2、オーナー 2026-12-21）。"""

import mj_py
import pytest


def test_fever_preset_works_by_name_outside_the_environment():
    # ノーテン罰符は場に 10 点（天鳳三麻は 2000 点）
    assert mj_py.noten_deltas("fever-sanma", "", [True, False, False]) == [10, -5, -5]
    assert mj_py.noten_deltas("tenhou-sanma", "", [True, False, False]) == [2000, -1000, -1000]
    with pytest.raises(ValueError, match="unknown rules"):
        mj_py.noten_deltas("fever", "", [True, False, False])


def test_the_environment_takes_fever_rules_with_the_wide_ids():
    env = mj_py.VecEnv("fever-sanma", 2, obs_x=3)
    assert env.wide and env.num_actions == 370 and len(env.env_action_names()) == 370
    # 0〜324 は今の表と同じ
    assert env.env_action_names()[:325] == mj_py.action_names()
    b = env.observe()
    n = len(b["decision_id"])
    assert b["mask"].shape == (n, 370) and b["fever_x"].shape == (n, 128)
    # 版 2 の足した配列は広い卓の形を返さないので断る
    with pytest.raises(ValueError, match="obs_x version 2 does not support wide tables"):
        mj_py.VecEnv("fever-sanma", 1, obs_x=2)


def test_the_environment_keeps_the_narrow_ids_for_other_rules():
    env = mj_py.VecEnv("tenhou-sanma", 1)
    assert not env.wide and env.num_actions == 325 == mj_py.NUM_ACTIONS
    assert "fever_x" not in env.observe()


def test_the_environment_refuses_fever_without_the_wide_tiles():
    # 名前でなく上書きで発動の条件だけを足した卓は、フィーバーの観測がないので断る
    with pytest.raises(ValueError, match="fever rules without the wide tile set"):
        mj_py.VecEnv("tenhou-sanma", 1, overrides="[fever]\ntrigger_sevens = 3")
