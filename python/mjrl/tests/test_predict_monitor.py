"""予測の精度の見張り（mjrl.predict_monitor、オーナーの指示 2026-12-11 の 4）のテスト（D-145）"""

from __future__ import annotations

from pathlib import Path

import mj_py
import numpy as np
import torch

from mjrl import predict_monitor as pm
from mjrl.predict_card import auc as slow_auc

CONFIGS = Path(__file__).resolve().parents[1] / "configs"


def test_fast_auc_matches_the_card():
    rng = np.random.default_rng(0)
    p = np.round(rng.random(500), 2)  # 同じ値を多く含む
    y = (rng.random(500) < p).astype(float)
    assert abs(pm.auc(p, y) - slow_auc(p, y)) < 1e-12
    assert pm.auc(p, np.zeros(500)) is None


def test_ece_and_alerts():
    assert abs(pm.ece(np.array([0.1, 0.1, 0.9, 0.9]), np.array([0, 0, 1, 1])) - 0.1) < 1e-12
    base = {m: {"splits": {"all": {"tenpai_ece_no_riichi": 0.01, "waits_auc": 0.8}, "round=oorasu": {"gap_bias": 50.0}}, "ci95": {}} for m in ("sample", "greedy", "fixed")}
    cur = {m: {"splits": {"all": {"tenpai_ece_no_riichi": 0.03, "waits_auc": 0.8}, "round=oorasu": {"gap_bias": 400.0}},
               "ci95": {"tenpai_ece_no_riichi": [0.025, 0.035], "waits_auc": [0.79, 0.81], "oorasu_gap_bias": [200.0, 600.0]}} for m in ("sample", "greedy", "fixed")}
    al = pm.alerts([{"metrics": cur}], base)
    assert any("tenpai_ece_no_riichi worse" in x for x in al) and any("oorasu gap_bias grew" in x for x in al)
    assert not any("waits_auc worse" in x for x in al)


def test_measure_on_a_tiny_model_gives_all_metrics(tmp_path):
    from mjrl.config import from_dict, load
    from mjrl.model import MjModel, dims_of

    d = load(CONFIGS / "tiny-test.toml").to_dict()
    for k in ("predict", "cand_head", "cand_v2", "cand_kan", "predict_v2"):
        d["model"][k] = True
    d["model"]["opp_fact_width"] = 76
    d["env"]["length"] = "hanchan"
    d["reward"]["stage"] = "3"
    cfg = from_dict(d)
    e = cfg.env
    probe = mj_py.VecEnv(rules=e.rules, num_tables=1, seed=0, reward=e.reward, overrides=e.overrides())
    torch.manual_seed(0)
    m = MjModel(cfg.model, dims_of(probe)).eval()
    res = pm.measure(m, m, cfg, 3, 5, torch.device("cpu"), None)
    for mode in ("sample", "greedy", "fixed"):
        a = res[mode]["splits"]["all"]
        for k in ("tenpai_auc", "tenpai_ece_no_riichi", "shanten_acc", "hand_mae", "deal_in_ece", "deal_in_by1_ece", "winner_ce", "gap_bias",
                  "rank_brier", "v_change_corr"):
            assert k in a, (mode, k)
        assert set(res[mode]["splits"]) >= {"round=east", "rank=1", "riichi_any=no"}
        assert "winner_ce" in res[mode]["ci95"]


def test_oorasu_alert_needs_the_interval_to_exclude_the_baseline():
    base = {m: {"splits": {"all": {}, "round=oorasu": {"gap_bias": 300.0}}, "ci95": {}} for m in ("sample", "greedy", "fixed")}
    cur = {m: {"splits": {"all": {}, "round=oorasu": {"gap_bias": 500.0}}, "ci95": {"oorasu_gap_bias": [100.0, 900.0]}} for m in ("sample", "greedy", "fixed")}
    assert not pm.alerts([{"metrics": cur}], base), "区間に出発点の値が入っていれば知らせない（揺れ）"


def test_sampling_is_seeded(tmp_path):
    """同じモデル・同じ種なら抽選の対局も同じ（出発点と比べるときの揺れを減らす）"""
    from mjrl.config import from_dict, load
    from mjrl.model import MjModel, dims_of

    d = load(CONFIGS / "tiny-test.toml").to_dict()
    for k in ("predict", "cand_head", "cand_v2", "cand_kan", "predict_v2"):
        d["model"][k] = True
    d["env"]["length"] = "hanchan"
    d["reward"]["stage"] = "3"
    cfg = from_dict(d)
    e = cfg.env
    probe = mj_py.VecEnv(rules=e.rules, num_tables=1, seed=0, reward=e.reward, overrides=e.overrides())
    torch.manual_seed(0)
    m = MjModel(cfg.model, dims_of(probe)).eval()
    a = pm.summarize(pm.collect(m, m, cfg, 2, 9, "sample", torch.device("cpu"), None))
    b = pm.summarize(pm.collect(m, m, cfg, 2, 9, "sample", torch.device("cpu"), None))
    import json

    assert json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)  # nan どうしも同じとみなす
