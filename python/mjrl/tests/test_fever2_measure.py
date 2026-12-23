"""mjrl.fever2_measure（フィーバーの② の前に測る脚本、CURRICULUM_V2 §17.7 の 2・§17.8.4）の確かめ"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest
import torch

from mjrl import fever2_measure as fm
from mjrl import pillars
from mjrl.stats import COUNTS

mj_py = pytest.importorskip("mj_py")


def fin(score_delta, hora=(0, 0, 0), tsumo=(0, 0, 0), deal_in=(0, 0, 0), exhaustive=False, tenpai=(0, 0, 0)) -> dict:
    st = {k: [0, 0, 0] for k in COUNTS}
    st.update(score_delta=list(score_delta), hora=list(hora), tsumo=list(tsumo), deal_in=list(deal_in),
              exhaustive=[int(exhaustive)] * 3, exhaustive_tenpai=[int(exhaustive and t) for t in tenpai])
    return {"stats": st}


def test_r1_table_sorts_the_seats_into_the_categories():
    fins = [
        fin((18, -20, 0), hora=(1, 0, 0), deal_in=(0, 1, 0)),  # ロン 20 点・レーキ 2
        fin((-30, -30, 54), hora=(0, 0, 3), tsumo=(0, 0, 3)),  # フィーバーでツモ 3 回・レーキ 6
        fin((1, -1, -1), exhaustive=True, tenpai=(1, 0, 0)),  # 流局の聴牌料・レーキ 1
    ]
    t = fm.r1_table(fins)
    c = t["categories"]
    assert t["games"] == 3 and t["rake_total"] == 2 + 6 + 1
    assert c["winner"]["n"] == 2 and c["winner"]["median"] == pytest.approx(36.0)
    assert (c["winner_1"]["n"], c["winner_2plus"]["n"], c["winner_ron"]["n"], c["winner_tsumo"]["n"]) == (1, 1, 1, 1)
    assert c["deal_in"]["n"] == 1 and c["deal_in"]["max"] == -20
    assert c["tsumo_payer"]["n"] == 2 and c["tsumo_payer"]["median"] == -30
    assert (c["draw_tenpai"]["n"], c["draw_noten"]["n"]) == (1, 2)
    assert c["abs_all"]["n"] == 9


def test_slope_halfwidth_matches_the_bootstrap_of_the_pillars():
    """柱 2 の止め時（pillars.slope_boot）の区間の幅と、式の幅が近い（牌山に共通の分があっても消える）"""
    rng = np.random.default_rng(0)
    k, walls, every, span, sd = 6, 2000, 50, 200, 0.16
    ups = [every * (i + 1) for i in range(k)]
    common = rng.normal(0, sd * 0.6, walls)
    lines = np.stack([common + rng.normal(0, sd * 0.8, walls) for _ in ups])  # ρ ＝ 0.36
    b = pillars.slope_boot(ups, lines, span, 2000, 1)
    hw_boot = (b["ci95"][1] - b["ci95"][0]) / 2
    hw = fm.slope_halfwidth(sd, 0.36, k, walls, every, span)
    assert hw == pytest.approx(hw_boot, rel=0.12)
    # ρ ＝ 0 なら共通の分の分だけ広い
    assert fm.slope_halfwidth(sd, 0.0, k, walls, every, span) > hw


def test_combos_table_has_every_combination():
    t = fm.combos_table(0.16, 0.26, 0.0, 0.5, 50, 200)
    assert len(t) == 3 * 2 * 3
    assert {(r["points"], r["walls"], r["eps_factor"]) for r in t} == {(k, w, f) for k in (6, 8, 10) for w in (2000, 4000) for f in (0.02, 0.03, 0.05)}
    r = next(x for x in t if (x["points"], x["walls"], x["eps_factor"]) == (6, 2000, 0.05))
    assert r["eps"] == pytest.approx(0.013) and r["first_decision_update"] == 300 and r["eval_seconds"] == pytest.approx(1000)
    # 点・牌山が多いほど幅は狭く、止まる見込みは高い
    w = {(x["points"], x["walls"]): x["halfwidth"] for x in t}
    assert w[(10, 4000)] < w[(8, 2000)] < w[(6, 2000)]


def test_self_play_on_the_fever_table_with_a_tiny_model(tmp_path):
    from mjrl.config import load
    from mjrl.model import dims_of
    from mjrl.train import build_model
    from test_mjrl import tiny

    d = load(Path(__file__).resolve().parents[1] / "configs" / "fever1.toml").to_dict()
    small = tiny().to_dict()
    for k in ("layers", "d_model", "heads", "ff", "cand_hidden", "predict_hidden"):
        d["model"][k] = small["model"][k]
    d["device"] = "cpu"
    run = tmp_path / "fever1"
    run.mkdir()
    (run / "config.json").write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
    cfg = fm.f2_config(run, tables=8)
    assert (cfg.reward.stage, cfg.reward.score_scale, pillars.metric_name(cfg)) == ("f2", 1.0, "fever_score")
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward="none", overrides=cfg.env.overrides())
    m = build_model(cfg, dims_of(probe), torch.device("cpu")).eval()
    fins = fm.play_self(cfg, m, 12, fm.R1_SEED, torch.device("cpu"))
    t = fm.r1_table(fins)
    assert t["games"] == 12 and t["categories"]["abs_all"]["n"] == 36
    # 割る前の点（score_scale 1）なので、柱の物差しは score_delta そのもの
    assert pillars.seat_value(cfg, fins[0], 0) == fins[0]["stats"]["score_delta"][0]
