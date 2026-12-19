"""OBS_V3_DESIGN §D.3（オーナー 2026-12-18 の決定、2026-12-20 に新① の前に入れる）：model.call_terms_v3 のテスト（D-145）

鳴き・槓・北抜きの枠（act_x3）の行動の項の入力に、段 A の牌ごとの放銃の確率 p（deal_in_kind、止めた値）から
(a) 切れる牌の印の中の p の最小・(b) 形を保つ牌の印の p を足す。
1. (a)・(b) の値が、印と p から手で数えた値と同じ（印が全部 0 の枠は 0）。本物の観測（mj-py の act_x3）の印で確かめる
2. 方策の損失の勾配が予測の頭（predict2）に入らない。足した 2 欄には勾配が来る（つながっている）
3. 印が全部 0 なら、call_terms_v3 のないモデル（重みを写したもの）と同じ出力
"""

from __future__ import annotations

from pathlib import Path

import mj_py
import numpy as np
import pytest
import torch

from mjrl.config import load
from mjrl.model import CALL_TERMS, X_ACT_X3_MARKS, MjModel, NUM_KINDS, call_terms, dims_of, x_env_kw
from mjrl.rollout import TENSOR_KEYS, forward, to_device

CONFIGS = Path(__file__).resolve().parents[1] / "configs"

if not hasattr(mj_py.VecEnv, "obs_x3_dims"):
    pytest.skip("mj_py without OBS_V3 (obs_x3_dims)", allow_module_level=True)

MARKS = slice(X_ACT_X3_MARKS, X_ACT_X3_MARKS + 2 * NUM_KINDS)


def cfg_of(terms: bool):
    cfg = load(CONFIGS / "tiny-test.toml")
    for k in ("predict", "cand_head", "cand_v2", "cand_kan", "predict_v2", "obs_v3"):
        setattr(cfg.model, k, True)
    cfg.model.opp_fact_width = 76
    cfg.model.call_terms_v3 = terms
    return cfg


def batch(steps: int = 120):
    """無作為の自己対戦の判断（16 卓）"""
    cfg = cfg_of(True)
    env = mj_py.VecEnv(rules=cfg.env.rules, num_tables=16, seed=13, overrides=cfg.env.overrides(), **x_env_kw(cfg))
    rng = np.random.default_rng(13)
    b = env.observe()
    seen = []
    for _ in range(steps):
        seen.append(b)
        b = env.step(b["decision_id"], np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]]))
    keys = [k for k in seen[0] if isinstance(seen[0][k], np.ndarray) and seen[0][k].ndim >= 1 and len(seen[0][k]) == len(seen[0]["decision_id"])]
    cat = {k: np.concatenate([x[k] for x in seen if len(x["decision_id"])]) for k in keys}
    return env, to_device(cat, TENSOR_KEYS, torch.device("cpu"))


def by_hand(ax: np.ndarray, p: np.ndarray) -> np.ndarray:
    out = np.zeros(ax.shape[:2] + (CALL_TERMS,), np.float64)
    for i in range(ax.shape[0]):
        for s in range(ax.shape[1]):
            cut = [k for k in range(NUM_KINDS) if ax[i, s, X_ACT_X3_MARKS + k] > 0.5]
            keep = [k for k in range(NUM_KINDS) if ax[i, s, X_ACT_X3_MARKS + NUM_KINDS + k] > 0.5]
            out[i, s, 0] = min(p[i, k] for k in cut) if cut else 0.0
            out[i, s, 1] = sum(p[i, k] for k in keep)
    return out


def test_terms_match_the_marks_by_hand():
    env, t = batch()
    ax = t["act_x3"].float()
    marked = (ax[..., MARKS] != 0).any(-1)
    assert int(marked.sum()) >= 10, int(marked.sum())
    # 形を保つ牌の印がある枠（ポン）も入っている
    assert bool((ax[..., X_ACT_X3_MARKS + NUM_KINDS : X_ACT_X3_MARKS + 2 * NUM_KINDS] != 0).any())
    g = torch.Generator().manual_seed(1)
    p = torch.rand(ax.shape[0], NUM_KINDS, generator=g)
    got = call_terms(ax, p).numpy()
    want = by_hand(ax.numpy(), p.numpy())
    np.testing.assert_allclose(got, want, rtol=0, atol=1e-6)
    assert (got[~marked.numpy()] == 0).all()
    # (b) は (a) 以上（形を保つ牌は切れる牌の中にある）
    keep_any = (ax[..., X_ACT_X3_MARKS + NUM_KINDS : X_ACT_X3_MARKS + 2 * NUM_KINDS] != 0).any(-1).numpy()
    assert (got[keep_any, 1] >= got[keep_any, 0] - 1e-7).all()


def test_policy_gradient_does_not_reach_the_prediction_heads():
    env, t = batch()
    torch.manual_seed(0)
    m = MjModel(cfg_of(True).model, dims_of(env)).train()
    out = forward(m, t, False)
    legal = t["mask"]
    out.logits.masked_fill(~legal, 0).sum().backward()
    leaked = [n for n, p in m.predict2.named_parameters() if p.grad is not None and float(p.grad.abs().sum()) > 0]
    assert not leaked, leaked[:5]
    # 足した 2 欄（x_act の最初の層の最後の 2 列）には勾配が来る
    w = m.x_act[0].weight.grad
    assert w is not None and float(w[:, -CALL_TERMS:].abs().sum()) > 0
    # p を変えると、印のある枠の行動の項だけが変わる（段 A の値がつながっている）
    m.eval()
    x = {k: t[k] for k in ("tile_x3", "tile_ids3", "act_x3")}
    p = torch.rand(len(t["mask"]), NUM_KINDS, generator=torch.Generator().manual_seed(2))
    with torch.no_grad():
        a = m.x_logits(x, p)
        b = m.x_logits(x, torch.zeros_like(p))
    rows = (t["act_x3"][..., MARKS] != 0).any(-1).any(-1)
    assert not torch.equal(a[rows], b[rows]) and torch.equal(a[~rows], b[~rows])


def test_zero_marks_give_the_same_output_as_without_the_terms():
    env, t = batch(40)
    d = dims_of(env)
    torch.manual_seed(0)
    old = MjModel(cfg_of(False).model, d).eval()
    new = MjModel(cfg_of(True).model, d).eval()
    sd = old.state_dict()
    w_old = sd.pop("x_act.0.weight")
    new.load_state_dict(sd, strict=False)
    with torch.no_grad():
        new.x_act[0].weight[:, : w_old.shape[1]] = w_old
        new.x_act[0].weight[:, w_old.shape[1] :] = torch.randn(w_old.shape[0], CALL_TERMS)
    assert {k for k in new.state_dict()} == {k for k in old.state_dict()}
    t0 = dict(t)
    ax = t["act_x3"].clone()
    ax[..., MARKS] = 0
    t0["act_x3"] = ax
    with torch.no_grad():
        a = forward(old, t0, False)
        b = forward(new, t0, False)
    assert torch.allclose(a.logits, b.logits, atol=1e-5) and torch.allclose(a.value, b.value)
    # 印があれば違う（新しい欄が効いている）
    with torch.no_grad():
        c = forward(new, t, False)
    rows = (t["act_x3"][..., MARKS] != 0).any(-1).any(-1)
    assert not torch.allclose(c.logits[rows], forward(old, t, False).logits[rows])


def test_needs_obs_v3_and_predict_v2():
    env, _ = batch(2)
    c = cfg_of(True)
    c.model.obs_v3 = False
    with pytest.raises(ValueError):
        MjModel(c.model, dims_of(env))
    c = cfg_of(True)
    c.model.predict_v2 = False
    with pytest.raises(ValueError):
        MjModel(c.model, dims_of(env))
