"""§11.5（オーナー 2026-12-14、D-145）：recheck の目標の式の形（recheck.target_form・target_gate・target_floor_split）。

今までの式 π_old × exp(A/τ) を和 1 に戻す形は、信号がない（候補の本当の差が 0 で、値がぶれるだけの）ときの目標の平均が π_old にならず、
平らになる（和 1 に戻す計算がまっすぐでないので、一番の手の確率の高い分布をでたらめに傾けて平均すると一番の手が下がる）。
新しい形（一次の傾け・縮めてから一次・S と E に分ける）は、ぶれが 0 について対称なら平均がちょうど π_old になる
"""

from __future__ import annotations

from dataclasses import replace

import numpy as np
import pytest
from test_recheck_always import IDX, make
from test_recheck_shift import pending

import mjrl.recheck_train as rtm
from mjrl.config import RecheckCfg
from mjrl.recheck_train import cand_target, shrink, tilt

BASE = RecheckCfg()
FORMS = {
    "exp": replace(BASE),
    "exp_floor": replace(BASE, target_floor=0.05),
    "linear": replace(BASE, target_form="linear"),
    "shrink_linear": replace(BASE, target_form="shrink_linear"),
    "gate": replace(BASE, target_form="shrink_linear", target_gate=True),
    "shrink_linear_B": replace(BASE, target_form="shrink_linear", target_floor=0.05, target_floor_split=True),
    # s3d2b の形（案 B の S の選びは 3 SE）
    "s3d2b": replace(BASE, target_form="shrink_linear", target_floor=0.05, target_floor_split=True, target_floor_se=3.0),
}
PS = [np.array([0.9, 0.07, 0.03]), np.array([0.6, 0.3, 0.1]), np.array([0.97, 0.02, 0.005, 0.005])]


def null_mean(p: np.ndarray, rc, n: int = 4000, seed: int = 1) -> np.ndarray:
    """本当の差がない候補（同じ繰り返しの共通の部分 ＋ 候補ごとのぶれ）で作った目標の平均"""
    g = np.random.default_rng(seed)
    return np.mean([cand_target(p, g.normal(size=(1, 16)) + g.normal(size=(len(p), 16)), rc)[0] for _ in range(n)], 0)


# 許す差：4,000 回の平均の |平均 − π_old| の和（L1）。新しい形の実測は 0.0002 以下（一次だけは 0.0025 まで）、今の式は 0.0076〜0.023
TOL = 0.004


@pytest.mark.parametrize("name", ["s3d2b", "shrink_linear", "gate", "linear"])
def test_noise_only_targets_average_to_pi_old(name):
    for p in PS:
        m = null_mean(p, FORMS[name])
        assert np.abs(m - p).sum() < TOL, (name, p, m)


@pytest.mark.parametrize("name", ["exp", "exp_floor"])
def test_the_old_formula_fails_the_same_check(name):
    """今の式（本 1・本 2）は同じ確かめに落ちる。一番の手が下がる向き（平らになる）"""
    for p in PS:
        m = null_mean(p, FORMS[name])
        assert np.abs(m - p).sum() > TOL and m[0] < p[0] - 0.003, (name, p, m)


def test_case_b_bias_is_small_but_not_zero_by_construction():
    """案 B（下限まで上げる）は上げるだけなので、ぶれだけでも S がまれに選ぶ分だけ平均は π_old からずれうる（0 にはできない。§11.5）。
    この作りの数では (a′)（16 回で選んで上げる）の 1/5 より小さい"""
    for p in PS:
        b = np.abs(null_mean(p, FORMS["shrink_linear_B"]) - p).sum()
        a = np.abs(null_mean(p, FORMS["exp_floor"]) - p).sum()
        assert b < a / 5, (p, a, b)


def test_linear_tilt_is_exactly_symmetric():
    """一次の傾けは A と −A の目標を足すとちょうど 2 π_old（λ が A の符号で変わらない）。0 未満にならず、和は 1"""
    g = np.random.default_rng(0)
    for _ in range(200):
        k = int(g.integers(2, 6))
        p = g.dirichlet(np.ones(k) * 0.3)
        a = g.normal(size=k) * float(g.choice([0.01, 1.0, 10.0]))
        for alpha in (1.0, 2.0):
            q1, q2 = tilt(p, a, 0.1, "linear", alpha), tilt(p, -a, 0.1, "linear", alpha)
            assert (q1 >= 0).all() and abs(q1.sum() - 1) < 1e-12
            assert np.allclose(q1 + q2, 2 * p, atol=1e-12)
    # exp はそうならない
    p = np.array([0.9, 0.1])
    a = np.array([0.5, -0.5])
    assert (tilt(p, a, 1.0, "exp") + tilt(p, -a, 1.0, "exp"))[0] < 2 * 0.9 - 0.01


def test_shrink_flips_with_the_values():
    """縮めの倍率は値の符号を変えても同じ（縮めた A も符号が変わるだけ）なので、縮めてから一次でも、対称なぶれの平均は π_old"""
    g = np.random.default_rng(2)
    for _ in range(100):
        v = g.normal(size=(3, 16)) + g.normal(size=(1, 16))
        assert np.allclose(shrink(-v), -shrink(v))
        p = g.dirichlet(np.ones(3))
        rc = FORMS["shrink_linear"]
        assert np.allclose(cand_target(p, v, rc)[0] + cand_target(p, -v, rc)[0], 2 * p, atol=1e-12)
    # 信号が強ければほとんど縮めない
    v = np.array([[0.0] * 16, [5.0] * 16]) + g.normal(size=(2, 16)) * 0.1
    a = v.mean(1) - v.mean()
    assert np.allclose(shrink(v), a, rtol=0.01)


def test_default_and_s3d2_forms_do_not_use_the_new_function(monkeypatch):
    """既定（本 1）と (a′)（本 2）の形は、今までの計算のまま（cand_target を通らない）。新しい形は cand_target の目標になる"""
    d = [IDX["dahai:1p"], IDX["dahai:2p"], IDX["dahai:3p"]]
    p_old = {d[0]: 0.9, d[1]: 0.07, d[2]: 0.03}
    calls = []
    orig = rtm.cand_target
    monkeypatch.setattr(rtm, "cand_target", lambda *a: (calls.append(1), orig(*a))[1])
    g = np.random.default_rng(0)
    vals = g.normal(size=(3, 16))
    vals[2] += 1.0
    for floor in (0.0, 0.05):
        rc, _ = make([])
        rc.rc.target_floor = floor
        pe = pending("discard", d, p_old, [0.0] * 3)
        pe.vals = vals.copy()
        rc.pending[0] = pe
        rc._complete(0, pe)
    assert not calls
    rc, _ = make([])
    rc.rc.target_form = "shrink_linear"
    pe = pending("discard", d, p_old, [0.0] * 3)
    pe.vals = vals.copy()
    rc.pending[0] = pe
    rc._complete(0, pe)
    assert calls
    want, _ = orig(np.array(list(p_old.values())), vals, rc.rc)
    assert np.allclose(rc.done[-1].target[d], want, atol=1e-6)


def test_unknown_form_is_an_error():
    with pytest.raises(ValueError, match="target_form"):
        cand_target(np.array([0.5, 0.5]), np.zeros((2, 16)) + np.arange(16), replace(BASE, target_form="bogus"))
