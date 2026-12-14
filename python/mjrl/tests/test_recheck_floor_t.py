"""§11.5 の (B)（オーナー 2026-12-14、D-145）：(a′)・案 B の選び（proven：差の平均 > k × SD/√n）が、本当の差が 0 のときに通る割合。

SD を n 回から見積もるので、通る割合は正規分布ではなく t 分布（自由度 n − 1）の上側。S の 8 回で k ＝ 3 なら、正規の見込み 0.135% に対して 1.0%。
recheck.target_floor_t は閾値を同じ割合の t 分布の点（8 回なら 4.53）に直す。どの判断の種類にも同じに効く
"""

from __future__ import annotations

from dataclasses import replace
from math import erfc, sqrt

import numpy as np
import pytest

from mjrl.config import RecheckCfg
from mjrl.recheck_train import cand_target, floor_k, proven, t_point

NORMAL3 = 0.5 * erfc(3 / sqrt(2))


def test_t_points():
    assert t_point(3.0, 7) == pytest.approx(4.530, abs=2e-3)
    assert t_point(2.0, 7) == pytest.approx(2.429, abs=2e-3)
    assert t_point(3.0, 1000) == pytest.approx(3.0, abs=0.01)
    assert t_point(3.0, 0) == float("inf"), "選びが 1 回では SD が出ないので通さない"
    rc = RecheckCfg(target_floor_se=3.0)
    assert floor_k(rc, 8) == 3.0
    assert floor_k(replace(rc, target_floor_t=True), 8) == pytest.approx(4.53, abs=2e-3)


def _null_pass_rate(k: float, n: int = 400_000, reps: int = 8) -> float:
    """本当の差が 0（正規のぶれ）の候補が、一番の手（値 0）より良いと判定される割合"""
    g = np.random.default_rng(0)
    vals = np.vstack([np.zeros((1, reps)), g.normal(size=(n, reps))])
    p = np.full(n + 1, 0.5 / n)
    p[0] = 0.5
    return float(proven(p, vals, k)[1:].mean())


def test_three_se_on_eight_reps_passes_about_seven_times_too_often():
    r = _null_pass_rate(3.0)
    assert r == pytest.approx(0.00997, rel=0.1), "t 分布（自由度 7）の上側"
    assert r > 5 * NORMAL3


def test_the_t_point_gives_the_normal_rate():
    assert _null_pass_rate(t_point(3.0, 7)) == pytest.approx(NORMAL3, rel=0.2)


def test_case_b_selection_uses_the_t_point_only_when_asked():
    """S の 8 回の t が 3 と 4.53 の間の候補：今までは下限まで上がり、target_floor_t では上がらない"""
    d = np.array([1.0, 2.0, 0.1, 1.5, 0.4, 1.8, 0.2, 1.2])
    t = d.mean() / (d.std(ddof=1) / sqrt(8))
    assert 3.0 < t < 4.53
    vals = np.zeros((3, 16))
    vals[1, 0::2] = d  # S（偶数番）
    vals[1, 1::2] = 1.0 + 0.1 * np.arange(8)  # E（奇数番）もはっきり良い
    vals[2] = 0.01 * np.arange(16)
    p = np.array([0.9, 0.01, 0.09])
    rc = RecheckCfg(target_form="shrink_linear", target_floor=0.05, target_floor_split=True, target_floor_se=3.0)
    assert cand_target(p, vals, rc)[1][1]
    assert not cand_target(p, vals, replace(rc, target_floor_t=True))[1][1]
