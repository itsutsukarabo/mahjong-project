"""合法手の一様な分布との KL(一様 ‖ π)（CURRICULUM_V2 §18.6、B、Q-学習-9。オーナー 2027-01-01 22:50）。

- 向き：KL(一様 ‖ π) ＝ Σ_a (1/m) log((1/m) / π(a)) ＝ −(1/m) Σ_a log π(a) − log m（合法手 m 個）
- ロジット c についての勾配は p_c − 1/m（損失を下げる向きの押しは β (1/m − p_c)。p_c ≈ 0 の手にも β/m が残る）。合法手の外は 0
- β が 0（ppo.kl_uniform = 0、既定）の時は項を作らず、学習が今と 1 ビットも同じ
- β の形：hold まで β0、その後 β0 (hold/u)^power、zero_at から 0
"""

from __future__ import annotations

import json
import math

import numpy as np
import pytest
import torch

from mjrl.config import from_dict
from mjrl.ppo import kl_uniform_coef, kl_uniform_rows

pytest.importorskip("mj_py")


def test_the_value_and_the_gradient_follow_the_formula():
    torch.manual_seed(3)
    z = torch.randn(3, 7, dtype=torch.float64)
    mask = torch.tensor([[1, 1, 1, 0, 0, 1, 0], [1, 0, 0, 0, 0, 0, 0], [1, 1, 1, 1, 1, 1, 1]], dtype=torch.bool)
    z = z.masked_fill(~mask, -1e9).requires_grad_(True)
    logp = torch.log_softmax(z, -1)
    kl = kl_uniform_rows(logp, mask)
    p = logp.exp().detach()
    for i in range(3):
        m = int(mask[i].sum())
        want = sum((1 / m) * math.log((1 / m) / float(p[i, a])) for a in range(7) if mask[i, a])
        assert abs(float(kl[i].detach()) - want) < 1e-12
    assert float(kl[1].detach()) == 0.0  # 合法手が 1 つ
    kl.sum().backward()
    m = mask.sum(-1, keepdim=True).double()
    want_g = torch.where(mask, p - 1 / m, p)
    assert torch.allclose(z.grad, want_g, atol=1e-12)
    # 押し（−勾配）は β (1/m − p_c)：一番小さい確率の手の押しが一番大きく、正
    i = 2
    c = int(p[i].argmin())
    assert -float(z.grad[i, c]) == pytest.approx(1 / 7 - float(p[i, c]))
    assert -float(z.grad[i, c]) > 0


def _cfg(**ppo):
    from test_mjrl import tiny

    d = tiny().to_dict()
    d["ppo"].update(ppo)
    return from_dict(d)


def test_the_schedule():
    c = _cfg(kl_uniform=0.1, kl_uniform_hold=10, kl_uniform_power=0.5, kl_uniform_zero_at=200)
    assert [kl_uniform_coef(c, u) for u in (0, 5, 9)] == [0.1] * 3
    assert kl_uniform_coef(c, 10) == pytest.approx(0.1)
    assert kl_uniform_coef(c, 40) == pytest.approx(0.05)
    assert kl_uniform_coef(c, 199) == pytest.approx(0.1 * (10 / 199) ** 0.5)
    assert kl_uniform_coef(c, 200) == 0.0
    assert kl_uniform_coef(_cfg(), 0) == 0.0


def _train(tmp_path, name, **ppo):
    from mjrl.train import Trainer

    torch.manual_seed(0)
    np.random.seed(0)
    tr = Trainer(_cfg(**ppo), tmp_path / name)
    tr.train(max_updates=2, log_every=0)
    st = [json.loads(x)["train"] for x in (tmp_path / name / "stats.jsonl").read_text(encoding="utf-8").splitlines()]
    return tr, st


def _no_seconds(d):
    if isinstance(d, dict):
        return {k: _no_seconds(v) for k, v in d.items() if k != "seconds" and not k.endswith("_s")}
    return d


def test_zero_weight_is_the_current_learning(tmp_path, monkeypatch):
    base, st0 = _train(tmp_path, "a")
    import mjrl.ppo as P

    def never(*a, **k):
        raise AssertionError("kl_uniform_rows must not run when the weight is 0")

    monkeypatch.setattr(P, "kl_uniform_rows", never)
    same, st1 = _train(tmp_path, "b", kl_uniform=0.0, kl_uniform_hold=7, kl_uniform_power=2.0, kl_uniform_zero_at=50)
    for k, v in base.model.state_dict().items():
        assert torch.equal(v, same.model.state_dict()[k]), k
    assert _no_seconds(st0) == _no_seconds(st1)
    assert all("kl_uniform" not in s and "kl_uniform_coef" not in s for s in st1)


def test_a_positive_weight_changes_the_learning_and_is_recorded(tmp_path):
    base, _ = _train(tmp_path, "a")
    kl, st = _train(tmp_path, "c", kl_uniform=0.1)
    assert any(not torch.equal(v, kl.model.state_dict()[k]) for k, v in base.model.state_dict().items())
    assert all(s["kl_uniform_coef"] == pytest.approx(0.1) and s["kl_uniform"] > 0 for s in st)
