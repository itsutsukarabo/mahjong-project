"""3 本の比べ（STAGE3_PLAN §11.2）の設定と、実験を途中から延ばす仕組み"""

from __future__ import annotations

import json
import tomllib
from pathlib import Path

import pytest

from mjrl.config import load
from mjrl.ppo import schedule
from mjrl.train import Trainer

CONFIGS = Path(__file__).resolve().parents[1] / "configs"


def flat(name: str) -> dict:
    def go(d, p=""):
        out = {}
        for k, v in d.items():
            out |= go(v, f"{p}{k}.") if isinstance(v, dict) else {f"{p}{k}": v}
        return out

    return go(tomllib.loads((CONFIGS / f"{name}.toml").read_text(encoding="utf-8")))


# §11.2 の延ばす決まりで、u300 の続きから延ばした実験（オーナー 2026-12-16）。ほかの実験との比べは、始めたときの長さ（300）で見る
EXTENDED = {"s3d1": 450, "s3d2d": 450}


def diff(a: str, b: str) -> dict:
    x, y = flat(a), flat(b)
    for n, d in ((a, x), (b, y)):
        if n in EXTENDED:
            assert d["stop_at_update"] == EXTENDED[n]
            d["stop_at_update"] = 300
    return {k: (x.get(k), y.get(k)) for k in set(x) | set(y) if x.get(k) != y.get(k)}


def test_s3d1_is_s3c_with_another_schedule_only():
    d = diff("s3c", "s3d1")
    assert d.pop("name") == ("s3c", "s3d1")
    d.pop("purpose")
    d.pop("ckpt.model_snapshots")
    assert d == {"ppo.schedule_offset": (560, 0), "ppo.lr": (1e-4, 3e-5), "ppo.ent_coef": (0.003, 0.0003), "ppo.total_updates": (600, 300)}
    c = load(CONFIGS / "s3d1.toml")
    assert schedule(c, 0) == pytest.approx((3e-5, 0.0003)) and schedule(c, 300) == pytest.approx((1e-5, 0.0003))
    # 延ばしたときは下限のまま
    assert schedule(c, 450) == pytest.approx((1e-5, 0.0003))


def test_extended_runs_have_the_same_length_and_keep_the_schedule_floor():
    """本 1 と本 2（s3d2d）は同じ 450 まで延ばす（§11.2）。学習率は u300 で下限に着き、その後は下限のまま（total_updates は変えない）。u350・u400・u450 の版が残る"""
    a, b = load(CONFIGS / "s3d1.toml"), load(CONFIGS / "s3d2d.toml")
    assert a.stop_at_update == b.stop_at_update == 450 and a.ppo.total_updates == b.ppo.total_updates == 300
    for c in (a, b):
        assert all(schedule(c, u) == schedule(c, 300) for u in range(300, 451))
        assert {350, 400, 450} <= set(c.ckpt.model_snapshots)


def test_s3d2_differs_from_s3d1_only_in_how_recheck_is_learned():
    d = diff("s3d1", "s3d2")
    assert d.pop("name") == ("s3d1", "s3d2")
    d.pop("purpose")
    assert d == {"recheck.spread": (None, True), "recheck.rows_per_minibatch": (None, 32), "recheck.coef": (None, 0.2),
                 "recheck.target_floor": (None, 0.05), "recheck.target_floor_se": (None, 2.0)}
    r = load(CONFIGS / "s3d1.toml").recheck
    assert (r.spread, r.rows_per_minibatch, r.coef, r.target_floor, r.grad_cap) == (False, 0, 0.5, 0.0, 0.0), "本 1 は今までの形のまま"


def test_a_run_can_be_extended_by_a_larger_stop_at_update(tmp_path):
    """stop_at_update だけを大きくして再開すると、続きを学び、見張りが読む config.json も同じ長さになる。ほかの欄は変わらない"""
    def cfg(stop: int, total: int = 2):
        c = load(CONFIGS / "tiny-test.toml")
        c.samples.every, c.stop_at_update, c.ppo.total_updates = 0, stop, total
        return c

    run = tmp_path / "r"
    Trainer(cfg(2), run).train(log_every=0)
    old = json.loads((run / "config.json").read_text(encoding="utf-8"))
    tr = Trainer(cfg(3), run)
    assert tr.update_idx == 2
    tr.train(log_every=0)
    new = json.loads((run / "config.json").read_text(encoding="utf-8"))
    assert tr.update_idx == 3 and new.pop("stop_at_update") == 3 and old.pop("stop_at_update") == 2 and new == old
    ev = [json.loads(x) for x in (run / "events.jsonl").read_text(encoding="utf-8").splitlines()]
    assert [(e["from"], e["to"]) for e in ev if e["event"] == "stop_at_update_changed"] == [(2, 3)]
    # 学習率が stop_at_update で決まる実験は、延ばすと下げ方が変わるので止める
    with pytest.raises(ValueError, match="schedule follows"):
        Trainer(cfg(4, total=0), run)


def test_s3d2b_differs_from_s3d1_only_in_how_recheck_is_learned():
    """本 2 のやり直しの案（STAGE3_PLAN §11.5）：s3d1 との差は recheck の学び方だけ。s3d2 との差は目標の式の形・案 B（選びの厳しさ 3 SE）・weight_once だけ"""
    d = diff("s3d1", "s3d2b")
    assert d.pop("name") == ("s3d1", "s3d2b")
    d.pop("purpose")
    assert d == {"recheck.spread": (None, True), "recheck.rows_per_minibatch": (None, 32), "recheck.coef": (None, 0.2),
                 "recheck.target_floor": (None, 0.05), "recheck.target_floor_se": (None, 3.0),
                 "recheck.target_form": (None, "shrink_linear"), "recheck.target_floor_split": (None, True), "recheck.weight_once": (None, True)}
    d = diff("s3d2", "s3d2b")
    d.pop("name"), d.pop("purpose")
    assert d == {"recheck.target_form": (None, "shrink_linear"), "recheck.target_floor_split": (None, True), "recheck.weight_once": (None, True),
                 "recheck.target_floor_se": (2.0, 3.0)}
    r = load(CONFIGS / "s3d2b.toml").recheck
    assert (r.target_form, r.target_floor_split, r.weight_once, r.target_gate) == ("shrink_linear", True, True, False)
    r = load(CONFIGS / "s3d1.toml").recheck
    assert (r.target_form, r.target_gate, r.target_floor_split, r.weight_once) == ("exp", False, False, False), "本 1 は今までの形のまま"


def test_s3d1r_differs_from_s3d1_only_in_seed_and_length():
    """本 1 の種違いの 2 本目（§11.5、オーナー 2026-12-14）：行動の抜き取りの種だけが違う（長さは 30 で一度止め、オーナー 2026-12-17 に 300 へ延ばした）。下げ方は total_updates で決まるので u300 まで同じ"""
    d = diff("s3d1", "s3d1r")
    assert d.pop("name") == ("s3d1", "s3d1r")
    d.pop("purpose")
    assert d == {"seed": (3, 4)}
    a, b = load(CONFIGS / "s3d1.toml"), load(CONFIGS / "s3d1r.toml")
    assert a.env.seed == b.env.seed
    assert b.stop_at_update == 300 and all(schedule(a, u) == schedule(b, u) for u in range(0, 301))


def test_s3d2c_differs_from_s3d1_only_inside_recheck():
    """本 2 のやり直しの形（§11.5、オーナー 2026-12-14・12-15）。s3d1 との差は recheck の中だけ。強さは判断ごと（strength = "info"）で coef は全体の倍数 1"""
    d = diff("s3d2b", "s3d2c")
    assert d.pop("name") == ("s3d2b", "s3d2c")
    d.pop("purpose")
    assert d == {"recheck.target_center": (None, "now"), "recheck.target_floor_t": (None, True), "recheck.log_move_kl": (None, True),
                 "recheck.coef": (0.2, 1.0), "recheck.strength": (None, "info"), "recheck.push_watch": (None, 20.0)}
    d = diff("s3d1", "s3d2c")
    d.pop("name"), d.pop("purpose")
    assert all(k.startswith("recheck.") for k in d), sorted(k for k in d if not k.startswith("recheck."))
    assert d == {"recheck.spread": (None, True), "recheck.rows_per_minibatch": (None, 32), "recheck.coef": (None, 1.0),
                 "recheck.target_floor": (None, 0.05), "recheck.target_floor_se": (None, 3.0), "recheck.target_form": (None, "shrink_linear"),
                 "recheck.target_floor_split": (None, True), "recheck.weight_once": (None, True), "recheck.target_center": (None, "now"),
                 "recheck.target_floor_t": (None, True), "recheck.log_move_kl": (None, True), "recheck.strength": (None, "info"),
                 "recheck.push_watch": (None, 20.0)}
    d = diff("s3d2", "s3d2c")
    d.pop("name"), d.pop("purpose")
    assert d == {"recheck.target_form": (None, "shrink_linear"), "recheck.target_floor_split": (None, True), "recheck.weight_once": (None, True),
                 "recheck.target_floor_se": (2.0, 3.0), "recheck.target_center": (None, "now"), "recheck.target_floor_t": (None, True),
                 "recheck.log_move_kl": (None, True), "recheck.coef": (0.2, 1.0), "recheck.strength": (None, "info"), "recheck.push_watch": (None, 20.0)}
    r = load(CONFIGS / "s3d2c.toml").recheck
    assert (r.target_center, r.weight_once, r.strength, r.coef, r.push_watch) == ("now", True, "info", 1.0, 20.0)
    assert (r.var_prior_d0, r.var_prior_s0, r.sel_prior_d0, r.sel_prior_s0, r.prior_min_n) == (1.67, 0.0112, 1.181, 0.01203, 512), "事前の値は v2 から"
    assert "仮" not in (CONFIGS / "s3d2c.toml").read_text(encoding="utf-8"), "coef はもう仮ではない"
    r = load(CONFIGS / "s3d1.toml").recheck
    assert (r.target_center, r.target_floor_t) == ("old", False), "本 1 は今までの形のまま"


def test_s3d2d_is_s3d2c_with_the_branch_term_fixed_and_differs_from_s3d1_only_inside_recheck_and_that_term():
    """s3d2c を u0 からやり直す形（§11.5、オーナー 2026-12-15）：枝分かれの結果で予測の頭を学ぶ項の 1 更新の合計を、本 1 と同じ 0.05 に固定する"""
    d = diff("s3d2c", "s3d2d")
    assert d.pop("name") == ("s3d2c", "s3d2d")
    d.pop("purpose")
    assert d == {"predict_loss.branch_per_update": (None, 0.05)}
    d = diff("s3d1", "s3d2d")
    d.pop("name"), d.pop("purpose")
    assert d.pop("predict_loss.branch_per_update") == (None, 0.05)
    assert all(k.startswith("recheck.") for k in d), sorted(k for k in d if not k.startswith("recheck."))
    a, b = load(CONFIGS / "s3d1.toml"), load(CONFIGS / "s3d2d.toml")
    # 本 1 の 1 更新の合計：recheck の係数 × 枝分かれの重み × 1 回（spread でないので、最初のミニバッチだけ。エポックは 1）
    assert not a.recheck.spread and a.ppo.epochs == 1 and a.predict_loss.branch_per_update == 0.0
    assert a.recheck.coef * a.predict_loss.branch == pytest.approx(b.predict_loss.branch_per_update)


def test_s3d3_is_s3d2d_with_the_new_observation_only():
    """本 3（§11.2、オーナー 2026-12-16）：s3d2d との差は OBS_V2 だけ。出発点は、u560_h に足した層（最後の層は 0）を足したもの"""
    x, y = flat("s3d2d"), flat("s3d3")
    d = {k: (x.get(k), y.get(k)) for k in set(x) | set(y) if x.get(k) != y.get(k)}
    d.pop("purpose")
    assert d == {"name": ("s3d2d", "s3d3"), "model.obs_v2": (None, True), "init_from": ("runs/s3_ref/u560_h.pt", "runs/s3_ref/u560_h_x.pt")}
    a, b = load(CONFIGS / "s3d2d.toml"), load(CONFIGS / "s3d3.toml")
    assert a.stop_at_update == b.stop_at_update == 450 and (a.model.obs_v2, b.model.obs_v2) == (False, True)
    assert a.predict_loss == b.predict_loss, "打点の区分の頭の重みは既定のまま"
