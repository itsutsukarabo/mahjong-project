"""§11.5 の (A)（オーナー 2026-12-14、D-145）：recheck.target_center = "now"（案 (iv)）。

今まで（"old"）の目標は作った時点の π_old を中心にしているので、KL(目標 ‖ π_θ) の logits についての勾配は (π_θ − π_old) − 動き。
前の項は、PPO が方策を動かした分を π_old へ引き戻す（錨）。"now" は目標を「今の π_θ（勾配を流さない）＋ 作った時点の動き（目標 − π_old）」にするので、
勾配はちょうど −動き で π_θ によらず、ぶれだけ（動きの平均が 0）なら目標の平均は今の π_θ（錨がない）
"""

from __future__ import annotations

import types

import numpy as np
import pytest
import torch
from test_recheck_always import IDX, make
from test_recheck_shift import pending

import mjrl.rollout as rollout
from mjrl.recheck_train import center_now, recheck_loss, repeat_batch, take_batch


def _kl_grad(target_fn, logits):
    z = logits.clone().requires_grad_(True)
    logp = torch.log_softmax(z, -1)
    t = target_fn(logp)
    kl = (t * (torch.log(t.clamp(min=1e-12)) - logp)).masked_fill(t <= 0, 0.0).sum()
    kl.backward()
    return z.grad


def _shift(p, g):
    """和 0、p ＋ shift が 0 未満にならない小さな動き"""
    s = g.normal(size=p.shape) * 0.02 * p
    return s - p * s.sum(-1, keepdims=True) / p.sum(-1, keepdims=True)


def test_gradient_is_minus_the_shift_and_has_no_anchor():
    g = np.random.default_rng(0)
    logits = torch.from_numpy(g.normal(size=(5, 6)))
    pi = torch.softmax(logits, -1).numpy()
    p_old = np.stack([np.roll(x, 1) for x in pi])  # 作った時点の方策（今の方策と違う）
    sh = torch.from_numpy(_shift(p_old, g))
    now = _kl_grad(lambda lp: center_now(lp, sh), logits)
    assert torch.allclose(now, -sh, atol=1e-10)
    old = _kl_grad(lambda lp: torch.from_numpy(p_old) + sh, logits)
    assert torch.allclose(old, torch.from_numpy(pi - p_old) - sh, atol=1e-10), "今までは π_old へ引き戻す項 (π_θ − π_old) が付く"


def test_noise_only_targets_average_to_the_current_policy():
    g = np.random.default_rng(1)
    logits = torch.from_numpy(g.normal(size=(4, 5)))
    pi = torch.softmax(logits, -1)
    p_old = np.stack([np.roll(x, 2) for x in pi.numpy()])
    sh = torch.from_numpy(_shift(p_old, g))
    # ぶれだけ：同じ大きさの動きが 0 について対称に出る
    t_now = (center_now(torch.log(pi), sh) + center_now(torch.log(pi), -sh)) / 2
    assert torch.allclose(t_now, pi, atol=1e-10)
    t_old = (torch.from_numpy(p_old) + sh + torch.from_numpy(p_old) - sh) / 2
    assert not torch.allclose(t_old, pi, atol=1e-3), "今までの中心は π_old"


def test_negative_entries_are_cut_and_renormalised():
    lp = torch.log(torch.tensor([[0.7, 0.2, 0.1]], dtype=torch.float64))
    t = center_now(lp, torch.tensor([[0.2, -0.05, -0.15]], dtype=torch.float64))
    assert torch.allclose(t, torch.tensor([[0.9, 0.15, 0.0]], dtype=torch.float64) / 1.05)


def _done(center):
    rc, _ = make([])
    rc.rc.target_center = center
    rc.rc.weight_once = True
    d = [IDX["dahai:1p"], IDX["dahai:2p"], IDX["dahai:3p"]]
    p_old = {d[0]: 0.6, d[1]: 0.3, d[2]: 0.1}
    pe = pending("discard", d, p_old, [0.0, 0.0, 0.5])
    rc.pending[0] = pe
    rc._complete(0, pe)
    return rc, pe


def test_batch_carries_the_shift_only_when_asked():
    rc, pe = _done("old")
    b = rc.batch(0, torch.device("cpu"))
    assert "shift" not in b and rc.done[0].p_old is None
    rc, pe = _done("now")
    b = rc.batch(0, torch.device("cpu"))
    want = b["target"][0].double() - torch.from_numpy(pe.p_old / pe.p_old.sum())
    assert torch.allclose(b["shift"][0].double(), want, atol=1e-6)
    assert abs(float(b["shift"].sum())) < 1e-6
    assert float(b["shift"][0, IDX["dahai:3p"]]) > 0
    # ミニバッチに分けても付いてくる
    assert "shift" in take_batch(b, torch.tensor([0]), 1.0)
    assert all("shift" in q for q in repeat_batch(b, 3, 1, torch.Generator().manual_seed(0)))


def test_unknown_center_is_an_error():
    rc, _ = _done("bogus")
    with pytest.raises(ValueError, match="target_center"):
        rc.batch(0, torch.device("cpu"))


def test_loss_gradient_with_center_now(monkeypatch):
    """recheck_loss が shift のある行で center_now を使う（勾配 ＝ −重み × 動き ／ 重みの和）。shift がなければ今までどおり"""
    g = np.random.default_rng(2)
    logits = torch.from_numpy(g.normal(size=(3, 4))).float().requires_grad_(True)
    monkeypatch.setattr(rollout, "forward", lambda model, t, bf16, critic=False: types.SimpleNamespace(logits=logits, pred=None))
    pi = torch.softmax(logits, -1).detach().double().numpy()
    sh = torch.from_numpy(_shift(pi, g)).float()
    w = torch.tensor([1.0, 2.0, 0.5])
    tgt = torch.full((3, 4), 0.25)
    rt = {"t": {}, "target": tgt, "weight": w, "shift": sh}
    recheck_loss(None, rt, False).backward()
    assert torch.allclose(logits.grad, -(w[:, None] * sh) / w.sum(), atol=1e-6)
    logits.grad = None
    del rt["shift"]
    recheck_loss(None, rt, False).backward()
    assert torch.allclose(logits.grad, w[:, None] * (torch.softmax(logits, -1) - tgt) / w.sum(), atol=1e-6)


def test_center_now_needs_weight_once():
    rc, _ = _done("now")
    rc.rc.weight_once = False
    with pytest.raises(ValueError, match="weight_once"):
        rc.batch(0, torch.device("cpu"))
