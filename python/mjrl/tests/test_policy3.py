"""s3b（2026-12-11、オーナーの判断）：予測の材料を全部読む候補ごとの項 pred_policy3 のテスト（D-145）"""

from __future__ import annotations

from pathlib import Path

import mj_py
import numpy as np
import pytest
import torch

from mjrl.config import load
from mjrl.model import MjModel, dims_of
from mjrl.rank_contrib import POLICY3_FEATS, policy3_features
from mjrl.rollout import RANK_KEYS, TENSOR_KEYS, forward, row_keys, to_device

CONFIGS = Path(__file__).resolve().parents[1] / "configs"


def cfg_s3(p3: bool):
    from mjrl.config import from_dict

    cfg = load(CONFIGS / "tiny-test.toml")
    d = cfg.to_dict()
    for k in ("predict", "cand_head", "cand_v2", "cand_kan", "predict_v2"):
        d["model"][k] = True
    d["model"]["opp_fact_width"] = 76
    d["model"]["yakuhai_fixed"] = True
    d["model"]["pred_policy3"] = p3
    d["env"]["length"] = "hanchan"
    d["reward"]["stage"] = "3"
    d["samples"]["every"] = 0
    d["stage3"]["retrain_every"] = 1
    d["stage3"]["min_states"] = 10
    d["stage3"]["epochs"] = 1
    return from_dict(d)


def batch(cfg, steps: int = 40):
    e = cfg.env
    env = mj_py.VecEnv(rules=e.rules, num_tables=16, seed=4, reward=e.reward, overrides=e.overrides())
    rng = np.random.default_rng(4)
    b = env.observe()
    for _ in range(steps):
        b = env.step(b["decision_id"], np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]]))
    return env, b


def models(seed: int = 0):
    c0, c3 = cfg_s3(False), cfg_s3(True)
    env, b = batch(c3)
    torch.manual_seed(seed)
    m0 = MjModel(c0.model, dims_of(env))
    with torch.no_grad():
        for p_ in m0.parameters():
            p_.add_(torch.randn_like(p_) * 0.05)
    m3 = MjModel(c3.model, dims_of(env))
    missing, unexpected = m3.load_state_dict(m0.state_dict(), strict=False)
    assert not unexpected and all(k.startswith(("pred_policy3.", "p3_h.", "rank_net")) for k in missing)
    return m0.eval(), m3.eval(), b, c3


def test_config_fills_rank_env_and_row_keys_only_for_policy3():
    c3 = cfg_s3(True)
    assert c3.model.rank_rules == "tenhou-sanma-v1" and c3.model.rank_overrides == c3.env.overrides()  # 半荘はプリセットの既定なので空
    assert set(RANK_KEYS) <= set(row_keys(c3))
    assert not set(RANK_KEYS) & set(row_keys(cfg_s3(False))), "今までの設定の学習の行は変えない（D-147）"
    assert set(RANK_KEYS) <= set(TENSOR_KEYS)


def test_policy3_starts_identical_to_the_model_without_it():
    """最後の層が 0 なので、足した直後の方策は元と同じ（着順の予測が版 0 でも、学ばせた版でも）"""
    m0, m3, b, _ = models()
    t = to_device(b, TENSOR_KEYS, torch.device("cpu"))
    with torch.no_grad():
        a = forward(m0, t, False, critic=False).logits
        c = forward(m3, t, False, critic=False).logits
        assert torch.equal(a, c)
        m3.rank_net_ready.fill_(True)
        c2 = forward(m3, t, False, critic=False).logits
    assert torch.equal(a, c2)


def test_policy3_features_are_sane_and_the_term_moves_logits():
    m0, m3, b, _ = models(1)
    t = to_device(b, TENSOR_KEYS, torch.device("cpu"))
    with torch.no_grad():
        out = m3(t["policy"], t["events"], t["events_len"], t["mask"], None, t["cand_x"], t["cand_waits"], t["opp_facts"], t["table_facts"],
                 t["opp_facts_ext"])
        x = policy3_features(m3, out, t)
    assert x.shape == (len(out.pred["rows"]), POLICY3_FEATS) and torch.isfinite(x).all()
    rp = x[:, 23:32].reshape(-1, 3, 3)
    assert torch.allclose(rp.sum(-1), torch.ones(1), atol=1e-4), "席ごとの着順の確率の合計 1"
    with torch.no_grad():
        m3.pred_policy3[-1].bias.fill_(0.5)
        moved = forward(m3, t, False, critic=False).logits
        base = forward(m0, t, False, critic=False).logits
    legal = t["mask"]
    assert not torch.equal(moved[legal], base[legal])
    # 合法手でない行動は変わらない
    assert torch.equal(moved[~legal], base[~legal])


def test_missing_rank_keys_raise():
    _, m3, b, _ = models()
    t = to_device(b, [k for k in TENSOR_KEYS if k != "kyotaku_now"], torch.device("cpu"))
    with pytest.raises(ValueError, match="pred_policy3 needs"):
        forward(m3, t, False, critic=False)


def test_training_runs_and_syncs_the_rank_net(tmp_path):
    from mjrl.stats import read_jsonl
    from mjrl.train import Trainer

    cfg = cfg_s3(True)
    cfg.ppo.steps_per_update = 48
    # 分岐の学び直し（大明槓の抜き取りも）を入れて、その学習の通り道でも局の後の材料が要ることを確かめる
    cfg.recheck.enabled = True
    cfg.recheck.frac = 0.2
    cfg.recheck.reps = 2
    cfg.recheck.always_kinds = ["daiminkan"]
    cfg.recheck.always_per_update = 4
    torch.manual_seed(0)
    tr = Trainer(cfg, tmp_path / "r")
    tr.train(max_updates=3, log_every=0)
    st = read_jsonl(tmp_path / "r" / "stats.jsonl")
    assert len(st) == 3
    assert sum((s.get("recheck") or {}).get("completed", 0) for s in st) > 0, "分岐の学び直しの損失まで通った"
    if tr.collector.s3["net"] is not None:
        assert bool(tr.model.rank_net_ready)
        for a_, b_ in zip(tr.model.rank_net.state_dict().values(), tr.collector.s3["net"].state_dict().values()):
            assert torch.equal(a_.cpu(), b_.cpu())


def test_s3b_init_keeps_the_policy_and_copies_the_rank_net(tmp_path):
    from mjrl.s3b_init import build
    from mjrl.stage3 import RankNet

    m0, _, b, c3 = models(2)
    net = RankNet(3, c3.model.rank_hidden)
    ck = tmp_path / "u.pt"
    torch.save({"model": m0.state_dict(), "update": 560, "stage3": {"net": net.state_dict(), "hidden": c3.model.rank_hidden, "last_retrain": 550}}, ck)
    e = c3.env
    probe = mj_py.VecEnv(rules=e.rules, num_tables=1, seed=0, reward=e.reward, overrides=e.overrides())
    m3, info = build(c3, ck, dims_of(probe))
    assert info["rank_net"] and bool(m3.rank_net_ready)
    t = to_device(b, TENSOR_KEYS, torch.device("cpu"))
    with torch.no_grad():
        assert torch.equal(forward(m0, t, False, critic=False).logits, forward(m3.eval(), t, False, critic=False).logits)


def test_export_refuses_policy3(tmp_path):
    from mjrl.export_onnx import export_model

    _, m3, _, c3 = models()
    with pytest.raises(ValueError, match="pred_policy3"):
        export_model(m3, c3, tmp_path / "x", {"checkpoint": "t"}, rows=10, seed=1)


def test_s3b_and_s3c_differ_only_in_policy3_and_start():
    """s3b（材料を全部入れる）と s3c（何も足さない続き）は、名前・出発点・pred_policy3・基準だけが違う"""
    import tomllib

    def flat(d, p=""):
        out = {}
        for k, v in d.items():
            out |= flat(v, f"{p}{k}.") if isinstance(v, dict) else {f"{p}{k}": v}
        return out

    a = flat(tomllib.loads((CONFIGS / "s3b.toml").read_text(encoding="utf-8")))
    b = flat(tomllib.loads((CONFIGS / "s3c.toml").read_text(encoding="utf-8")))
    diff = {k for k in set(a) | set(b) if a.get(k) != b.get(k)}
    assert diff == {"name", "purpose", "init_from", "model.pred_policy3", "eval.reference"}, diff
    for n in ("s3b", "s3c"):
        c = load(CONFIGS / f"{n}.toml")
        assert c.stop_at_update == 300 and not c.eval.stop_training_on_gate and c.stage3.init_net_from.endswith("u0000560.pt")
        assert c.ckpt.model_snapshots == (25, 50, 100, 150, 200, 250, 300)



def test_s3b_init_writes_a_model_file_the_evaluator_can_load(tmp_path):
    """評価の基準に使えるよう、model_cfg・dims 付きのモデルのファイルを書く（s3b の出発点・s3c の基準の両方）"""
    from mjrl.s3b_init import write
    from mjrl.train import load_model_file

    m0, _, b, _ = models(3)
    ck = tmp_path / "u.pt"
    torch.save({"model": m0.state_dict(), "update": 560}, ck)
    t = to_device(b, TENSOR_KEYS, torch.device("cpu"))
    with torch.no_grad():
        want = forward(m0, t, False, critic=False).logits
    for p3 in (True, False):
        cfg = cfg_s3(p3)
        e = cfg.env
        probe = mj_py.VecEnv(rules=e.rules, num_tables=1, seed=0, reward=e.reward, overrides=e.overrides())
        out = tmp_path / f"{p3}.pt"
        write(cfg, ck, out, dims_of(probe))
        m = load_model_file(out, torch.device("cpu"))
        assert (m.pred_policy3 is not None) == p3
        with torch.no_grad():
            assert torch.equal(forward(m, t, False, critic=False).logits, want)


def test_s3b_init_takes_the_rank_net_from_another_checkpoint(tmp_path):
    from mjrl.s3b_init import build
    from mjrl.stage3 import RankNet

    m0, _, _, c3 = models(4)
    ck = tmp_path / "head.pt"
    torch.save({"model": m0.state_dict(), "update": 0}, ck)  # 頭を学ばせ直したファイル（stage3 なし）
    rk = tmp_path / "u560.pt"
    net = RankNet(3, c3.model.rank_hidden)
    torch.save({"model": m0.state_dict(), "update": 560, "stage3": {"net": net.state_dict(), "hidden": c3.model.rank_hidden, "last_retrain": 550}}, rk)
    e = c3.env
    probe = mj_py.VecEnv(rules=e.rules, num_tables=1, seed=0, reward=e.reward, overrides=e.overrides())
    m3, info = build(c3, ck, dims_of(probe))
    assert not info["rank_net"] and not bool(m3.rank_net_ready)
    m3, info = build(c3, ck, dims_of(probe), rk)
    assert info["rank_net"] and bool(m3.rank_net_ready)
    assert torch.equal(m3.rank_net.state_dict()["phi.0.weight"], net.state_dict()["phi.0.weight"])
