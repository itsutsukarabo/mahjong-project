"""新② の設定（configs/new2.toml、オーナー 2026-12-20）が CURRICULUM_V2 §8.1・§9.3 の決めた形になっているか。
学習を回さず、設定と学習率・エントロピーの下げ方（ppo.schedule）だけを確かめる"""
from __future__ import annotations

from pathlib import Path

import pytest

from mjrl.config import load
from mjrl.ppo import policy_update_index, schedule, value_only

CFG = Path(__file__).resolve().parents[1] / "configs" / "new2.toml"


@pytest.fixture(scope="module")
def cfg():
    return load(CFG)


def test_value_only_first_20(cfg):
    # stats の update u は、学んだ更新の番号 u − 1（0 から）の後に書かれる
    assert all(value_only(cfg, i) for i in range(20))
    assert not value_only(cfg, 20)
    assert schedule(cfg, 0) == (1e-4, 0.0)


def test_warmup_then_floor_at_u200(cfg):
    # ウォームアップ：u21〜u30（学んだ更新の番号 20〜29）で 1e-5 → 1e-4
    assert schedule(cfg, 20)[0] == pytest.approx(1e-5)
    assert schedule(cfg, 29)[0] == pytest.approx(1e-4)
    # u200 の更新（番号 199）でほぼ下限（1.05e-5）、u200 の後（番号 200 ＝ u201）から下限のまま。最長 1,050 まで下限
    assert schedule(cfg, 199)[0] == pytest.approx(1e-5, rel=0.06)
    for i in (200, 500, 1049):
        assert schedule(cfg, i)[0] == pytest.approx(1e-5)
    assert schedule(cfg, 150)[0] > 1e-5
    # 下げきる所を門の最短にそろえた（§9.3）
    assert cfg.ppo.value_only_updates + cfg.ppo.decay_frac * cfg.ppo.total_updates == cfg.eval.gate_min_updates == 200
    assert cfg.stop_at_update == 1050


def test_entropy_constant(cfg):
    assert {schedule(cfg, i)[1] for i in range(20, 1050)} == {0.001}


def test_band_window_is_updates_31_to_71(cfg):
    # 判定の行は、方策の更新の番号 band_from〜band_to（train._check_band）＝ stats の update 31〜71
    ups = [u for u in range(1, 1051) if cfg.ppo.band_from <= policy_update_index(cfg, u - 1) <= cfg.ppo.band_to]
    assert (ups[0], ups[-1]) == (31, 71)
    assert cfg.ppo.kl_band == [0.0004, 0.0048] and cfg.ppo.clip_band == [0.0035, 0.042]


def test_reward_pool_gate(cfg):
    assert (cfg.reward.stage, cfg.reward.stage_name, cfg.reward.shanten_coef) == ("1b", "新②", 0.0)
    assert not cfg.pool.self_only and cfg.pool.latest_frac == 0.5
    assert cfg.init_from == "runs/new1/best.pt" and not cfg.ppo.init_optimizer_from
    e = cfg.eval
    assert (e.gate, e.adopt, e.walls, e.gate_streak, e.every, e.ema_decay) == ("vs_past_best", "significant", 2200, 4, 25, 0.9)
    assert cfg.watch.term_effect
    assert set(range(25, 1051, 25)) <= set(cfg.ckpt.model_snapshots)


def test_gate_four_losses_new1_new2(cfg):
    """門は 4 回続けて勝てなければ終わり（オーナー 2026-12-28。前の runs/new1・runs/new2 は 3 回で回した）。
    最短（gate_min_updates）・最長（stop_at_update）・評価の間かく（25 更新ごと）は変えない"""
    new1 = load(CFG.parent / "new1.toml")
    for c, min_upd, stop in ((new1, 100, 240), (cfg, 200, 1050)):
        e = c.eval
        assert e.gate_streak == 4 and e.gate_streak != 3
        assert (e.gate_min_updates, c.stop_at_update, e.every, e.gate) == (min_upd, stop, 25, "vs_past_best")


def test_same_model_as_new1(cfg):
    new1 = load(CFG.parent / "new1.toml")
    assert cfg.model == new1.model
    assert cfg.recheck == new1.recheck and cfg.predict_loss == new1.predict_loss and cfg.aux == new1.aux
