"""2026-12-10（調査 ④B・L3、③ から使う）：相手ごとの事実に足した「通った牌」「役牌の副露」を読む予測の頭のテスト（D-145）"""

from __future__ import annotations

from pathlib import Path

import mj_py
import numpy as np
import torch

from mjrl.config import load
from mjrl.model import MjModel, dims_of
from mjrl.predict import YAKU_NAMES
from mjrl.predict_pretrain import widen_fact_inputs
from mjrl.predict_v2 import OPP_FACT_FULL, OPP_FACT_WIDTH, YAKUHAI_FACT_LABELS
from mjrl.rollout import TENSOR_KEYS, forward, to_device

CONFIGS = Path(__file__).resolve().parents[1] / "configs"


def cfg_v2(width: int = OPP_FACT_WIDTH, fixed: bool = False):
    cfg = load(CONFIGS / "tiny-test.toml")
    for k in ("predict", "cand_head", "cand_v2", "cand_kan", "predict_v2"):
        setattr(cfg.model, k, True)
    cfg.model.opp_fact_width = width
    cfg.model.yakuhai_fixed = fixed
    return cfg


def batch(steps: int = 30):
    cfg = cfg_v2()
    env = mj_py.VecEnv(rules=cfg.env.rules, num_tables=16, seed=4, overrides=cfg.env.overrides())
    rng = np.random.default_rng(4)
    b = env.observe()
    for _ in range(steps):
        b = env.step(b["decision_id"], np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]]))
    return env, to_device(b, TENSOR_KEYS, torch.device("cpu"))


def model(cfg, env, seed=0):
    torch.manual_seed(seed)
    m = MjModel(cfg.model, dims_of(env))
    with torch.no_grad():
        for p in m.parameters():
            p.add_(torch.randn_like(p) * 0.05)
    return m.eval()


def run(m, t):
    with torch.no_grad():
        return forward(m, t, False, critic=False)


def test_observation_keeps_d151_facts_and_adds_a_separate_array():
    """D-151 の事実（36）は形を変えず（今までのモデル・ONNX・WASM の入力）、足した事実は別の配列 opp_facts_ext（40）"""
    env, t = batch(5)
    assert t["opp_facts"].shape[1:] == (3, OPP_FACT_WIDTH) == (3, 36)
    assert t["opp_facts_ext"].shape[1:] == (3, OPP_FACT_FULL - OPP_FACT_WIDTH) == (3, 40)


def test_models_trained_on_36_facts_ignore_the_added_columns():
    """s2d までのモデル（幅 36）は、足した列（通った牌・役牌の副露）の中身によらず同じ出力（今のモデルは 1 ビットも変わらない）"""
    env, t = batch()
    m = model(cfg_v2(), env)
    a = run(m, t)
    t2 = dict(t)
    t2["opp_facts_ext"] = torch.rand_like(t["opp_facts_ext"]).round()
    b = run(m, t2)
    assert torch.equal(a.logits, b.logits)
    assert torch.equal(a.pred["a"]["p_ron"], b.pred["a"]["p_ron"])


def test_widened_head_starts_identical_to_the_36_wide_head():
    """幅 36 の頭を幅 76 のモデルに読み込むと（足した列の重みは 0）、読み込んだ直後の方策と読みは元と同じ"""
    env, t = batch()
    old = model(cfg_v2(), env)
    new = MjModel(cfg_v2(OPP_FACT_FULL).model, dims_of(env)).eval()
    sd = widen_fact_inputs(old.state_dict(), new.state_dict())
    new.load_state_dict(sd)
    a, b = run(old, t), run(new, t)
    assert torch.allclose(a.logits, b.logits, atol=1e-5)
    assert torch.allclose(a.pred["a"]["p_ron"], b.pred["a"]["p_ron"], atol=1e-6)
    assert torch.equal(new.state_dict()["predict2.u.0.weight"][:, -(OPP_FACT_FULL - OPP_FACT_WIDTH):], torch.zeros(new.state_dict()["predict2.u.0.weight"].shape[0], 40))


def test_yakuhai_fixed_sets_the_yaku_of_a_yakuhai_meld_to_one():
    env, t = batch()
    learn = model(cfg_v2(OPP_FACT_FULL, False), env)
    fixed = MjModel(cfg_v2(OPP_FACT_FULL, True).model, dims_of(env)).eval()
    fixed.load_state_dict(learn.state_dict())
    t2 = dict(t)
    f = t["opp_facts_ext"].clone()
    f[..., 34:] = 0
    f[:, 0, 34 + 0] = 1  # 相対の席 1：白の副露
    f[:, 1, 34 + 4] = 1  # 相対の席 2：自風の副露
    t2["opp_facts_ext"] = f
    y_l, y_f = run(learn, t2).pred["a"]["yaku"], run(fixed, t2).pred["a"]["yaku"]
    haku, jikaze = YAKU_NAMES.index("yakuhai_haku"), YAKU_NAMES.index("yakuhai_jikaze")
    assert (y_f[:, 0, haku] == 1).all() and (y_f[:, 1, jikaze] == 1).all()
    assert (y_l[:, 0, haku] < 1).all(), "学ぶ形（固定しない）では 1 にならない"
    # 事実のない役・相手は、固定しない頭と同じ
    others = [i for i in range(y_f.shape[-1]) if i not in (haku, jikaze)]
    assert torch.equal(y_f[:, :, others], y_l[:, :, others])
    assert torch.equal(y_f[:, 0, jikaze], y_l[:, 0, jikaze]) and torch.equal(y_f[:, 1, haku], y_l[:, 1, haku])
    assert set(YAKUHAI_FACT_LABELS) <= set(YAKU_NAMES)


def test_passed_tile_fact_does_not_zero_the_prediction():
    """通った牌の印は安全の事実ではない：印が立っていても、その相手のロンの予測は作りで 0 にならない（ツモ切りの立直・河底・見逃しでロンされうる）。
    重みは頭が学ぶ（印で予測が変わりうる）"""
    env, t = batch()
    m = model(cfg_v2(OPP_FACT_FULL), env)
    f = t["opp_facts"].clone()
    f[:, :, :34] = 0  # 安全の事実なし
    f[:, :, 34] = 1  # 立直（聴牌 1）
    t0, t1 = dict(t), dict(t)
    t0["opp_facts"] = t1["opp_facts"] = f
    e0, e1 = t["opp_facts_ext"].clone(), t["opp_facts_ext"].clone()
    e0[:, :, :34] = 0
    e1[:, :, :34] = 1
    t0["opp_facts_ext"], t1["opp_facts_ext"] = e0, e1
    p0, p1 = run(m, t0).pred["a"]["p_ron"][:, :2], run(m, t1).pred["a"]["p_ron"][:, :2]
    assert (p1 > 0).all(), "印があっても 0 にしない"
    assert not torch.equal(p0, p1), "印は頭の入力として効く"


def test_a_model_reading_the_added_facts_trains_with_recheck(tmp_path):
    """足した事実を読むモデル（幅 76・役牌の固定）で、学習の行に opp_facts_ext が入り、分岐の学び直し（大明槓を必ず抜き取る）を入れて学習が回る"""
    from mjrl.rollout import row_keys
    from mjrl.stats import read_jsonl
    from mjrl.train import Trainer

    cfg = cfg_v2(OPP_FACT_FULL, True)
    cfg.samples.every = 0
    cfg.recheck.enabled = True
    cfg.recheck.frac = 0.5
    cfg.recheck.reps = 2
    cfg.recheck.always_kinds = ["daiminkan"]
    assert "opp_facts_ext" in row_keys(cfg)
    assert "opp_facts_ext" not in row_keys(cfg_v2()), "今までの設定の学習の行には入れない"
    torch.manual_seed(0)
    Trainer(cfg, tmp_path / "r").train(max_updates=2, log_every=0)
    st = read_jsonl(tmp_path / "r" / "stats.jsonl")
    assert len(st) == 2
