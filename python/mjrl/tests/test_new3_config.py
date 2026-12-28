"""新③ の設定の案（configs/new3.toml）が CURRICULUM_V2 §2・§5・§8・§13・§17.4・§17.8.4 の決めた形か。
学習は小さいモデル・小さい袋で 2 更新だけ CPU で回す（袋・3 着の決まり・着順の予測・柱の u0 のチェックポイントがつながるか）"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest

from mjrl.config import load
from mjrl.ppo import schedule, value_only

CFG = Path(__file__).resolve().parents[1] / "configs" / "new3.toml"


@pytest.fixture(scope="module")
def cfg():
    return load(CFG)


def test_decided_values(cfg):
    assert cfg.init_from == "runs/new2/models/snap_u0000900.pt"  # §17.8.4：新② の u900
    assert (cfg.env.rules, cfg.env.length, cfg.env.overrides()) == ("tenhou-sanma", "hanchan", "")
    assert cfg.env.start_bag == "runs/bags/new3_s3.jsonl.gz" and cfg.env.skip_win
    assert (cfg.reward.stage, cfg.reward.stage_name) == ("3", "新③")
    assert cfg.ppo.init_optimizer_from == ""  # §8.1 の 3：Adam を捨てる
    assert all(value_only(cfg, i) for i in range(20)) and not value_only(cfg, 20)
    assert schedule(cfg, 29)[0] == pytest.approx(1e-4) and schedule(cfg, 500)[0] == pytest.approx(1e-5)
    assert cfg.ppo.ent_coef == cfg.ppo.ent_coef_final == 0.0003  # §13.5
    assert cfg.eval.ema_decay == 0.95  # §13.6
    assert (cfg.pool.self_only, cfg.pool.latest_frac, cfg.pool.active_k) == (False, 0.5, 3)  # §13.2・§17.4
    e = cfg.eval
    assert (e.scheme, e.gate, e.every) == ("pillars", "", 25)
    assert (e.p1_every, e.p1_walls, e.p1_start_update, e.p1_start_ckpt) == (25, 3300, 0, "")
    # 止め時は直近 8 点の傾き（オーナー 2026-12-28。前の runs/new3 は 6 点で回した）。span・ε・間かく・相手・牌山の数は変えない
    assert e.p2_every == 50 and e.p2_walls == 2000 and e.p2_rulebot and e.p2_points == 8 and e.p2_points != 6
    assert e.p2_span == 200 and e.p2_eps == pytest.approx(0.0133)
    assert [s.split("=")[0] for s in e.p2_opponents] == ["new2_u900", "new2_u600", "new2_u400", "new2_u225"]
    assert e.p3_after == 2
    # 種の名前空間は新② の柱と重ならない
    assert e.p1_seed != 40_900_001 and e.p2_seed != 45_900_001 and cfg.env.seed != 20261221 and cfg.seed not in (11, 12)


def test_two_updates_on_cpu(tmp_path):
    """小さいモデル・小さい袋で 2 更新：始まりは南 3 局、着順の予測の版 0、3 着の決まりの記録、柱 3 の u0 のチェックポイント"""
    from mjrl import start_bag as sb
    from mjrl.config import from_dict
    from mjrl.train import Trainer
    from test_mjrl import tiny

    rows = sb.w1_rows(300, 1, 3, 2, np.random.default_rng(0))
    bag = tmp_path / "bag.jsonl.gz"
    sb.write(bag, {"kind": "start_bag", "rules": "tenhou-sanma", "overrides": "", "total": len(rows)}, rows)
    d = load(CFG).to_dict()
    small = tiny().to_dict()
    d["model"] = small["model"]
    d["gpu"] = small["gpu"]
    d["device"] = "cpu"
    d["init_from"] = ""
    d["env"].update(tables=8, start_bag=str(bag))
    d["ppo"].update(steps_per_update=16, minibatch=64)
    d["recheck"]["enabled"] = False
    d["predict_loss"] = small["predict_loss"]
    d["stage3"]["min_states"] = 10
    d["eval"]["p1_start"] = str(tmp_path / "unused.pt")
    cfg = from_dict(d)
    run = tmp_path / "r"
    tr = Trainer(cfg, run)
    assert (run / "ckpt_eval" / "u0000000.pt").exists()
    assert tr.collector.s3 is not None
    tr.train(max_updates=2, log_every=0)
    st = [json.loads(x) for x in (run / "stats.jsonl").read_text(encoding="utf-8").splitlines()]
    assert len(st) == 2 and "skip_win" in st[-1] and "stage3" in st[-1]
    assert set(st[-1]["skip_win"]) == {"tsumo", "ron", "kita_ron", "chankan"}
