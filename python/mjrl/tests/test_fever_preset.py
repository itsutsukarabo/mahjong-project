"""プリセット fever-sanma を名前で選べる（段 F1-5a の 1、オーナー 2026-12-16）。点数・局の進みの関数では使え、学習の環境は F1-5b まで断る。"""

import mj_py
import pytest


def test_fever_preset_works_by_name_outside_the_environment():
    # ノーテン罰符は場に 10 点（天鳳三麻は 2000 点）
    assert mj_py.noten_deltas("fever-sanma", "", [True, False, False]) == [10, -5, -5]
    assert mj_py.noten_deltas("tenhou-sanma", "", [True, False, False]) == [2000, -1000, -1000]
    with pytest.raises(ValueError, match="unknown rules"):
        mj_py.noten_deltas("fever", "", [True, False, False])


def test_the_environment_refuses_fever_rules():
    with pytest.raises(ValueError, match="fever rules are not supported by the environment yet"):
        mj_py.VecEnv("fever-sanma", 1)
    # 名前でなく上書きで発動の条件を足しても断る
    with pytest.raises(ValueError, match="fever rules are not supported by the environment yet"):
        mj_py.VecEnv("tenhou-sanma", 1, overrides="[fever]\ntrigger_sevens = 3")
