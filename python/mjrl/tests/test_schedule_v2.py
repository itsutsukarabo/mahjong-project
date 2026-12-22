"""CURRICULUM_V2 §8.1・§13.5（オーナー 2026-12-18）：新しい段の学習率・エントロピーの形、価値だけの期間、KL・クリップの帯の見張り。
既定（ppo.schedule_form = "linear"）は今までと同じ"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import torch

from mjrl.config import load
from mjrl.ppo import policy_update_index, schedule, value_only

CONFIGS = Path(__file__).resolve().parents[1] / "configs"


def cfg_v2(**ppo):
    cfg = load(CONFIGS / "tiny-test.toml")
    cfg.ppo.schedule_form = "warmup_floor"
    cfg.ppo.lr, cfg.ppo.lr_final = 3e-4, 3e-5
    cfg.ppo.total_updates = 200
    for k, v in ppo.items():
        setattr(cfg.ppo, k, v)
    return cfg


def test_linear_is_unchanged():
    """既定の形は D-136 の式のまま（旧の段の設定の動きを変えない）"""
    cfg = load(CONFIGS / "tiny-test.toml")
    assert cfg.ppo.schedule_form == "linear" and cfg.ppo.value_only_updates == 0
    p = cfg.ppo
    for u in (0, 1, 37, 100, 150):
        f = min((u + p.schedule_offset) / p.total_updates, 1.0)
        assert schedule(cfg, u) == (p.lr + (p.lr_final - p.lr) * f, p.ent_coef + (p.ent_coef_final - p.ent_coef) * f)
        assert not value_only(cfg, u)


def test_warmup_then_three_quarters_then_floor():
    """最初の 10 更新で 0 から lr、予定の長さの 3/4（150）で lr_final、以後は lr_final のまま"""
    cfg = cfg_v2()
    lr = [schedule(cfg, u)[0] for u in range(260)]
    assert lr[0] == pytest.approx(3e-5) and lr[9] == pytest.approx(3e-4) and lr[10] == pytest.approx(3e-4)
    assert all(a < b for a, b in zip(lr[:9], lr[1:10]))
    assert all(a > b for a, b in zip(lr[10:150], lr[11:151]))
    assert lr[150] == pytest.approx(3e-5) and all(x == pytest.approx(3e-5) for x in lr[150:])
    # 中ほど：10 → 150 の線形
    assert lr[80] == pytest.approx(3e-4 + (3e-5 - 3e-4) * 70 / 140)


def test_value_only_period_comes_first_and_shifts_the_schedule():
    """価値だけの期間（20 更新）は段の始めの lr。方策の更新の番号はその後から 0 で、ウォームアップも後ろにずれる"""
    cfg = cfg_v2(value_only_updates=20)
    assert [value_only(cfg, u) for u in (0, 19, 20)] == [True, True, False]
    assert schedule(cfg, 0) == (3e-4, 0.0) and schedule(cfg, 19) == (3e-4, 0.0)
    assert policy_update_index(cfg, 20) == 0
    assert schedule(cfg, 20)[0] == pytest.approx(3e-5) and schedule(cfg, 29)[0] == pytest.approx(3e-4)
    assert schedule(cfg, 170)[0] == pytest.approx(3e-5)


def test_entropy_hold_then_decay_then_floor():
    """§13.5 の案の形：最初の 50 更新は ent_coef、150 までに ent_coef_final へ線形、以後は一定。ent_decay_end が 0 なら一定"""
    cfg = cfg_v2(ent_coef=0.01, ent_coef_final=0.001, ent_hold=50, ent_decay_end=150)
    e = [schedule(cfg, u)[1] for u in range(200)]
    assert e[0] == e[49] == 0.01
    assert e[100] == pytest.approx(0.0055)
    assert e[150] == pytest.approx(0.001) and e[199] == pytest.approx(0.001)
    cfg = cfg_v2(ent_coef=0.001, ent_coef_final=0.001)
    assert {schedule(cfg, u)[1] for u in range(0, 200, 7)} == {0.001}


def test_warmup_floor_needs_planned_length():
    cfg = cfg_v2(total_updates=0)
    with pytest.raises(ValueError):
        schedule(cfg, 0)


def _params(model):
    return {k: v.detach().clone() for k, v in model.state_dict().items()}


def test_value_only_moves_only_the_value_head(tmp_path):
    """価値だけの期間は value_head・critic_in だけが動き、幹・方策の頭・補助の頭は 1 ビットも変わらない。期間の後は全体が動く"""
    from mjrl.train import Trainer

    cfg = cfg_v2(value_only_updates=2, total_updates=10)
    cfg.samples.every = 0
    tr = Trainer(cfg, tmp_path / "run")
    before = _params(tr.model)
    tr.train(max_updates=2, log_every=0)
    mid = _params(tr.model)
    moved = {k for k in before if not torch.equal(before[k], mid[k])}
    assert moved and all(k.startswith(("value_head.", "critic_in.")) for k in moved), moved
    assert any(k.startswith("value_head.") for k in moved)
    tr.train(max_updates=1, log_every=0)
    after = _params(tr.model)
    assert any(not torch.equal(mid[k], after[k]) for k in after if k.startswith(("encoder.", "policy_head.")))


def test_value_only_trunk_moves_the_trunk_but_not_the_heads(tmp_path):
    """CURRICULUM_V2 §17.8.7 の案 2：価値だけの期間に幹（埋め込み・状態トークン・Transformer・LayerNorm）も動き、方策の頭・補助の頭は 1 ビットも変わらない。
    幹が動いて方策も動くので、その期間の近似 KL を stats に残す（帯の判定は価値だけの期間の行を数えない）"""
    from mjrl.stats import read_jsonl
    from mjrl.train import Trainer

    cfg = cfg_v2(value_only_updates=2, total_updates=10, value_only_trunk=True)
    cfg.samples.every = 0
    tr = Trainer(cfg, tmp_path / "run")
    before = _params(tr.model)
    trunk = {id(p) for p in tr.model.trunk_parameters()}
    trunk_names = {k for k, p in tr.model.named_parameters() if id(p) in trunk}
    tr.train(max_updates=2, log_every=0)
    mid = _params(tr.model)
    moved = {k for k in before if not torch.equal(before[k], mid[k])}
    allowed = trunk_names | {k for k in before if k.startswith(("value_head.", "critic_in."))}
    assert moved <= allowed, moved - allowed
    assert any(k.startswith("value_head.") for k in moved) and moved & trunk_names
    assert not any(k.startswith("policy_head.") for k in moved)
    st = read_jsonl(tmp_path / "run" / "stats.jsonl")
    assert all(r["train"]["phase"] == "value_only" and r["train"]["value_only_trunk"] for r in st)
    assert all(np.isfinite(r["train"]["approx_kl"]) and r["train"]["approx_kl"] >= 0 for r in st)
    # 既定（案 2 でない）の価値だけの期間の行には KL を書かない（今までの記録と同じ）
    cfg0 = cfg_v2(value_only_updates=1, total_updates=10)
    cfg0.samples.every = 0
    Trainer(cfg0, tmp_path / "run0").train(max_updates=1, log_every=0)
    r0 = read_jsonl(tmp_path / "run0" / "stats.jsonl")[0]["train"]
    assert "approx_kl" not in r0 and "value_only_trunk" not in r0


def test_band_check_stops_and_reports(tmp_path):
    """帯の外なら STOP を置き、events.jsonl に band_check を書く（自動で直さない）。帯の中なら止めない"""
    from mjrl.stats import read_jsonl
    from mjrl.train import Trainer

    for band, stop in (([0.0, 1e9], False), ([1e8, 1e9], True)):
        cfg = cfg_v2(total_updates=10, kl_band=band, band_from=0, band_to=1)
        cfg.samples.every = 0
        run = tmp_path / f"run{stop}"
        tr = Trainer(cfg, run)
        tr.train(max_updates=3, log_every=0)
        ev = [e for e in read_jsonl(run / "events.jsonl") if e["event"] == "band_check"]
        assert len(ev) == 1 and ev[0]["stop"] == stop
        assert ev[0]["result"]["approx_kl"]["rows"] == 2
        assert (run / "STOP").exists() == stop
        # 帯の外：band_to の後の更新で止まり、それ以上は学ばない
        st = read_jsonl(run / "stats.jsonl")
        assert len(st) == (2 if stop else 3)
        assert np.isfinite(st[-1]["train"]["approx_kl"])


def test_ema_is_for_evaluation_only(tmp_path):
    """CURRICULUM_V2 §8.2・§13.6：評価の待ち行列に書くモデルは EMA の重み、プールの相手は今の重み。再開しても EMA は続く。既定（0）なら今の重み"""
    from mjrl.train import Trainer

    cfg = load(CONFIGS / "tiny-test.toml")
    cfg.samples.every = 0
    cfg.eval.ema_decay = 0.5
    cfg.pool.save_every = 2
    cfg.pool.self_only = False
    run = tmp_path / "run"
    tr = Trainer(cfg, run)
    w = [_params(tr.model)]
    for _ in range(2):
        tr.train(max_updates=1, log_every=0)
        w.append(_params(tr.model))
    want = {k: v.float() for k, v in w[0].items() if v.is_floating_point()}
    for i in (1, 2):
        want = {k: 0.5 * want[k] + 0.5 * w[i][k].float() for k in want}
    q = torch.load(run / "eval_queue" / "u0000002.pt", weights_only=False)
    assert q["ema_decay"] == 0.5
    for k, v in want.items():
        assert torch.allclose(q["model"][k].float(), v, atol=1e-6), k
    assert any(not torch.equal(q["model"][k], w[2][k]) for k in want)
    pool = torch.load(run / "pool" / "v0000002.pt", weights_only=False)
    assert "ema_decay" not in pool and all(torch.equal(pool["model"][k], w[2][k]) for k in w[2])
    # 再開：チェックポイント（ckpt.every = 2）から EMA を読む
    tr2 = Trainer(cfg, run)
    assert tr2.ema is not None and all(torch.allclose(tr2.ema[k].float(), v, atol=1e-6) for k, v in want.items())
    # 既定：評価のファイルは今の重み・印なし
    cfg0 = load(CONFIGS / "tiny-test.toml")
    cfg0.samples.every = 0
    tr0 = Trainer(cfg0, tmp_path / "run0")
    tr0.train(max_updates=2, log_every=0)
    q0 = torch.load(tmp_path / "run0" / "eval_queue" / "u0000002.pt", weights_only=False)
    assert tr0.ema is None and "ema_decay" not in q0
    assert all(torch.equal(q0["model"][k], v) for k, v in _params(tr0.model).items())
