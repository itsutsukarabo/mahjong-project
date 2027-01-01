"""Q-学習-5 の答え（オーナー 2026-12-31）：フィーバーの観測の版 2（相手の抜きでの昇格の近さ `fever_opp`）。
- mj-py は `fever_opp=True` のときだけ `fever_opp` を返し、ほかの配列（今の版の観測）は 1 ビットも変わらない。広い卓でなければ断る
- model.fever_opp のモデルだけが読む。今の版のモデル（fever_opp なし）の重みの並び・初めの値・入力は変わらない
- x_env_kw は fever_opp のモデル・設定があるときだけ fever_opp=True を渡す。ONNX の入力は fever_opp のモデルだけに足す（対戦の u800 の manifest は変わらない）"""
from __future__ import annotations

import numpy as np
import pytest
import torch

mj_py = pytest.importorskip("mj_py")
pytestmark = pytest.mark.skipif(not hasattr(mj_py, "fever_opp_sections"), reason="mj_py without fever_opp (rebuild mj-py)")


def _cfg(fever_opp: bool):
    from mjrl.config import from_dict

    return from_dict({
        "env": {"rules": "fever-sanma", "length": "single", "tables": 8},
        "model": {"layers": 1, "d_model": 32, "heads": 2, "ff": 64, "cand_head": True, "cand_hidden": 16, "cand_v2": True, "cand_kan": True,
                  "predict": True, "predict_v2": True, "predict_hidden": 32, "opp_fact_width": 76, "obs_v3": True, "han_step_head": True,
                  "call_terms_v3": True, "fever_x": True, "rules_x3": True, "fever_opp": fever_opp},
    })


def _play(env, steps: int) -> list[dict]:
    out = []
    b = env.observe()
    for _ in range(steps):
        out.append(b)
        a = np.array([int(np.flatnonzero(m)[0]) for m in b["mask"]], dtype=np.int64)
        b = env.step(b["decision_id"], a)
    return out


def test_sections_and_width():
    assert sum(w for _, w in mj_py.fever_opp_sections()) == 24
    assert [n for n, _ in mj_py.fever_opp_sections()] == ["nuki_short", "nuki_short_unseen"]


def test_env_returns_fever_opp_only_when_asked_and_nothing_else_changes():
    kw = dict(rules="fever-sanma", num_tables=4, seed=7, threads=1, obs_x=3, reward="none")
    old = _play(mj_py.VecEnv(**kw), 40)
    new = _play(mj_py.VecEnv(**kw, fever_opp=True), 40)
    saw = 0
    for a, b in zip(old, new):
        assert "fever_opp" not in a
        assert set(b) == set(a) | {"fever_opp"}
        for k in a:
            if isinstance(a[k], np.ndarray):
                assert np.array_equal(a[k], b[k]), k
        fo = b["fever_opp"]
        assert fo.shape == (len(b["decision_id"]), 24) and fo.dtype == np.float32
        assert ((fo >= 0) & (fo <= 1)).all()
        saw += int((fo[:, :12] > 0).any())
    # 条件（1m・1m・Fm・Bm）は局の始めは全部足りないので、足りない枚数の欄は 0 でない
    assert saw > 0


def test_env_refuses_fever_opp_on_a_plain_table():
    with pytest.raises(ValueError, match="fever_opp"):
        mj_py.VecEnv(rules="tenhou-sanma", num_tables=1, seed=0, fever_opp=True)


def test_model_without_fever_opp_is_unchanged_and_with_it_reads_the_array():
    from mjrl.model import MjModel, dims_of, x_env_kw
    from mjrl.rollout import TENSOR_KEYS, forward, to_device

    env = mj_py.VecEnv(rules="fever-sanma", num_tables=2, seed=0, threads=1, obs_x=3, reward="none", fever_opp=True)
    d = dims_of(env)
    torch.manual_seed(0)
    m0 = MjModel(_cfg(False).model, d, fresh=True)
    torch.manual_seed(0)
    m1 = MjModel(_cfg(True).model, d, fresh=True)
    s0, s1 = m0.state_dict(), m1.state_dict()
    # 今の版のモデルには足した層がない（fever_opp なしでは層を作らず、乱数も使わないので、今の版の初めの値は前と同じ）
    assert not any(k.startswith("x_fever_opp") for k in s0)
    assert {k for k in s1 if k not in s0} and all(k.startswith("x_fever_opp") for k in s1 if k not in s0)
    assert set(s0) <= set(s1)
    assert not m0.fever_opp and m1.fever_opp
    # x_env_kw：読むモデル・設定があるときだけ
    assert "fever_opp" not in x_env_kw(m0) and "fever_opp" not in x_env_kw(_cfg(False))
    assert x_env_kw(m1)["fever_opp"] and x_env_kw(_cfg(True))["fever_opp"] and x_env_kw(m0, m1)["fever_opp"]
    b = env.observe()
    t = to_device(b, TENSOR_KEYS, torch.device("cpu"))
    m0.eval(), m1.eval()
    with torch.no_grad():
        lg0 = forward(m0, t, False, critic=False).logits
        lg1 = forward(m1, t, False, critic=False).logits
        # 足した配列は効く（0 にすると値が変わる）
        t2 = dict(t)
        t2["fever_opp"] = torch.zeros_like(t["fever_opp"])
        lg2 = forward(m1, t2, False, critic=False).logits
    assert lg0.shape == lg1.shape
    assert not torch.equal(lg1, lg2)
    # fever_opp を読むモデルに配列がなければ、黙って読まずに断る
    del t["fever_opp"]
    with pytest.raises(ValueError, match="fever_opp"):
        forward(m1, t, False, critic=False)


def test_needs_fever_x():
    from mjrl.config import from_dict
    from mjrl.model import MjModel, dims_of

    cfg = _cfg(True).to_dict()
    cfg["model"]["fever_x"] = False
    env = mj_py.VecEnv(rules="fever-sanma", num_tables=1, seed=0, threads=1, obs_x=3, reward="none")
    with pytest.raises(ValueError, match="fever_x"):
        MjModel(from_dict(cfg).model, dims_of(env), fresh=True)


def test_onnx_inputs_grow_only_for_fever_opp_models():
    from mjrl.export_onnx import policy_inputs, x_inputs
    from mjrl.model import MjModel, X3_KEYS, dims_of

    env = mj_py.VecEnv(rules="fever-sanma", num_tables=1, seed=0, threads=1, obs_x=3, reward="none")
    m0 = MjModel(_cfg(False).model, dims_of(env), fresh=True)
    m1 = MjModel(_cfg(True).model, dims_of(env), fresh=True)
    assert x_inputs(m0) == [*X3_KEYS, "fever_x"]
    assert x_inputs(m1) == [*X3_KEYS, "fever_x", "fever_opp"]
    assert policy_inputs(m0)[-1] == "fever_x" and policy_inputs(m1)[-1] == "fever_opp"
