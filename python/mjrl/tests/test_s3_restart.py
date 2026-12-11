"""s3b・s3c の始め直し（オーナーの判断 2026-12-11）：続きの学習率の位置・最適化の状態の引き継ぎ・候補ごとの項の別の学習率と幹の勾配を止める・
聴牌の専用の出力（①）のテスト（D-145）"""

from __future__ import annotations

from pathlib import Path

import mj_py
import numpy as np
import torch

from mjrl.config import from_dict, load
from mjrl.model import MjModel, dims_of
from mjrl.ppo import schedule
from mjrl.rollout import TENSOR_KEYS, forward, to_device

CONFIGS = Path(__file__).resolve().parents[1] / "configs"


def cfg_v2(p3: bool = False, tenpai_bce: bool = False):
    d = load(CONFIGS / "tiny-test.toml").to_dict()
    for k in ("predict", "cand_head", "cand_v2", "cand_kan", "predict_v2"):
        d["model"][k] = True
    d["model"]["opp_fact_width"] = 76
    d["model"]["yakuhai_fixed"] = True
    d["model"]["pred_policy3"] = p3
    d["model"]["tenpai_bce"] = tenpai_bce
    d["env"]["length"] = "hanchan"
    d["reward"]["stage"] = "3"
    d["samples"]["every"] = 0
    return from_dict(d)


def batch(cfg, steps=40):
    e = cfg.env
    env = mj_py.VecEnv(rules=e.rules, num_tables=16, seed=4, reward=e.reward, overrides=e.overrides())
    rng = np.random.default_rng(4)
    b = env.observe()
    for _ in range(steps):
        b = env.step(b["decision_id"], np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]]))
    return env, b


def test_schedule_offset_continues_from_the_position():
    cfg = load(CONFIGS / "s3.toml")
    lr560, ent560 = schedule(cfg, 560)
    cfg.ppo.schedule_offset = 560
    assert schedule(cfg, 0) == (lr560, ent560)
    assert abs(schedule(cfg, 0)[0] - 1.6e-5) < 1e-9
    assert abs(schedule(cfg, 100)[0] - cfg.ppo.lr_final) < 1e-12, "600 を過ぎたら下限"


def test_tenpai_head_is_separate_and_riichi_is_one():
    cfg = cfg_v2(tenpai_bce=True)
    env, b = batch(cfg)
    torch.manual_seed(0)
    m = MjModel(cfg.model, dims_of(env))
    assert m.predict2.tenpai_head is not None
    t = to_device(b, TENSOR_KEYS, torch.device("cpu"))
    out = forward(m, t, False, critic=False)
    tp = torch.sigmoid(out.tenpai[:, :2])
    riichi = t["opp_facts"][:, :2, 34] > 0.5
    assert torch.allclose(tp[riichi], torch.ones(1), atol=1e-5) if riichi.any() else True
    # 聴牌の出力を動かすと、シャンテン数の分類は変わらず聴牌だけが変わる
    with torch.no_grad():
        m.predict2.tenpai_head.bias.add_(2.0)
    out2 = forward(m, t, False, critic=False)
    assert torch.equal(out.shanten, out2.shanten)
    nr = ~riichi
    assert (torch.sigmoid(out2.tenpai[:, :2])[nr] > tp[nr]).all()
    # 損失が聴牌の出力に流れる
    from mjrl.predict_v2 import read_losses

    m.zero_grad()
    read_losses(out2.pred, t, 3)["opp_tenpai"].backward()
    assert m.predict2.tenpai_head.weight.grad is not None and m.predict2.tenpai_head.weight.grad.abs().sum() > 0


def test_old_models_have_no_tenpai_head():
    cfg = cfg_v2()
    env, _ = batch(cfg, 1)
    assert MjModel(cfg.model, dims_of(env)).predict2.tenpai_head is None


def test_p3_param_group_and_lr_and_trunk_gets_no_gradient_from_the_term():
    from mjrl.rank_contrib import add_policy3
    from mjrl.train import build_optimizer

    cfg = cfg_v2(p3=True)
    cfg.ppo.p3_lr = 7e-4
    env, b = batch(cfg)
    torch.manual_seed(1)
    m = MjModel(cfg.model, dims_of(env))
    opt = build_optimizer(m, cfg)
    names = [g.get("name") for g in opt.param_groups]
    assert names == ["base", "p3"]
    ids_p3 = {id(p) for p in opt.param_groups[1]["params"]}
    assert ids_p3 == {id(p) for n, p in m.named_parameters() if n.startswith(("pred_policy3.", "p3_h."))}
    assert not any(id(p) in {id(q) for q in m.rank_net.parameters()} for g in opt.param_groups for p in g["params"])
    # 項の勾配は幹に流れない（案 C）
    t = to_device(b, TENSOR_KEYS, torch.device("cpu"))
    with torch.no_grad():
        m.pred_policy3[-1].bias.fill_(0.3)
        m.pred_policy3[-1].weight.normal_(0, 0.1)
    out = m(t["policy"], t["events"], t["events_len"], t["mask"], None, t["cand_x"], t["cand_waits"], t["opp_facts"], t["table_facts"], t["opp_facts_ext"])
    import dataclasses

    base = out.logits.detach().clone()
    # 項だけの勾配を見る（元の logits は止める）
    o2 = add_policy3(m, dataclasses.replace(out, logits=base), t)
    m.zero_grad()
    (o2.logits - base).masked_fill(~t["mask"], 0).sum().backward()
    assert m.p3_h.weight.grad is not None and m.p3_h.weight.grad.abs().sum() > 0
    trunk = [p for n, p in m.named_parameters() if n.startswith(("encoder", "policy_head", "trunk", "input"))]
    assert trunk and all(p.grad is None or p.grad.abs().sum() == 0 for p in trunk)


def test_ppo_sets_p3_lr_proportionally(tmp_path):
    from mjrl.train import Trainer

    cfg = cfg_v2(p3=True)
    cfg.ppo.steps_per_update = 32
    cfg.ppo.schedule_offset = 3
    cfg.ppo.p3_lr = 5e-4
    torch.manual_seed(0)
    tr = Trainer(cfg, tmp_path / "r")
    tr.train(max_updates=2, log_every=0)
    g = {x["name"]: x["lr"] for x in tr.opt.param_groups}
    lr, _ = schedule(cfg, tr.update_idx - 1)
    lr0, _ = schedule(cfg, 0)
    assert abs(g["base"] - lr) < 1e-12 and abs(g["p3"] - 5e-4 * lr / lr0) < 1e-12


def test_continue_optimizer_copies_moments_by_name(tmp_path):
    from mjrl.train import build_optimizer, continue_optimizer

    c0 = cfg_v2()
    env, b = batch(c0)
    torch.manual_seed(2)
    m0 = MjModel(c0.model, dims_of(env))
    o0 = build_optimizer(m0, c0)
    t = to_device(b, TENSOR_KEYS, torch.device("cpu"))
    forward(m0, t, False, critic=False).logits.masked_fill(~t["mask"], 0).sum().backward()
    o0.step()
    ck = tmp_path / "u.pt"
    torch.save({"model": m0.state_dict(), "optimizer": o0.state_dict(), "update": 560}, ck)
    c3 = cfg_v2(p3=True, tenpai_bce=True)
    m3 = MjModel(c3.model, dims_of(env))
    m3.load_state_dict(m0.state_dict(), strict=False)
    o3 = build_optimizer(m3, c3)
    info = continue_optimizer(o3, m3, ck)
    n_old = len(o0.state)  # 状態があるのは勾配のあった重みだけ
    assert info["copied"] == n_old
    assert info["new_without_state"] == sum(1 for g in o3.param_groups for _ in g["params"]) - n_old
    # 同じ名前の重みのモーメントが同じ
    p_old = dict(m0.named_parameters())["policy_head.0.weight"] if "policy_head.0.weight" in dict(m0.named_parameters()) else next(iter(m0.parameters()))
    name = next(n for n, p in m0.named_parameters() if p is p_old)
    p_new = dict(m3.named_parameters())[name]
    assert torch.equal(o3.state[p_new]["exp_avg"], o0.state[p_old]["exp_avg"])
