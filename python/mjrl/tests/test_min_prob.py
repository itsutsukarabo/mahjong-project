"""線 F の道具（mjrl.min_prob、CURRICULUM_V2 §18.6.4 の 3）：判断ごとの合法手の一番小さい確率、0.001 以上の割合の 候補 − 相手、
牌山ごとに組んだ引き直しの 95% の区間、上の端 ≤ ＋0.02"""

from __future__ import annotations

from pathlib import Path

import mj_py
import numpy as np
import pytest
import torch

from mjrl import min_prob
from mjrl.config import load
from mjrl.measure import Acts
from mjrl.model import dims_of
from mjrl.train import build_model

CFGS = Path(__file__).resolve().parents[1] / "configs"


def test_min_legal_is_over_legal_actions_only_and_needs_two():
    p = np.array([[0.7, 0.2, 0.1, 0.0], [0.5, 0.5, 0.0, 0.0], [1.0, 0.0, 0.0, 0.0]])
    m = np.array([[1, 1, 0, 0], [1, 1, 1, 0], [1, 0, 0, 0]], dtype=bool)
    r = min_prob.min_legal(p, m)
    assert r[0] == pytest.approx(0.2) and r[1] == 0.0 and np.isnan(r[2])


def test_the_fixed_line_numbers():
    assert (min_prob.LINE_P, min_prob.LINE_UPPER) == (0.001, 0.02)


def test_fraction_difference_and_paired_interval():
    # 牌山 0・1：候補は判断 2 つのうち 1 つが 0.001 以上、相手は 0
    cand = [(0, "discard", 0.002), (0, "discard", 0.0005), (1, "riichi", 0.01), (1, "pon", 1e-6)]
    ref = [(0, "discard", 1e-5), (0, "discard", 1e-5), (1, "riichi", 1e-4), (1, "pon", 1e-6)]
    f = min_prob.compare(cand, ref, 2, 200, 1)
    assert (f["cand_frac"], f["ref_frac"], f["diff"]) == (0.5, 0.0, 0.5)
    assert f["ci95"] == [0.5, 0.5] and f["line_ok"] is False
    same = min_prob.compare(ref, ref, 2, 200, 1)
    assert same["diff"] == 0.0 and same["ci95"] == [0.0, 0.0] and same["line_ok"] is True
    assert f["cand_by_kind"]["discard"]["n"] == 2 and f["cand_by_kind"]["all"]["ge_0.001"] == 0.5


def test_the_interval_pairs_walls():
    """同じ牌山の番号を 2 つの重みで一緒に引く：牌山ごとの差が全部同じなら、区間の幅は 0"""
    cand = [(g, "discard", 0.01) for g in range(20)] + [(g, "discard", 1e-6) for g in range(20) for _ in range(g)]
    ref = [(g, "discard", 1e-6) for g in range(20)] + [(g, "discard", 1e-6) for g in range(20) for _ in range(g)]
    f = min_prob.compare(cand, ref, 20, 300, 2)
    assert f["ci95"][0] < f["diff"] < f["ci95"][1]
    nc, kc = min_prob.per_wall(cand, 20)
    assert list(nc) == [1 + g for g in range(20)] and kc.sum() == 20


def test_selfplay_rows_are_per_wall_and_the_same_again():
    cfg = load(CFGS / "fever1u.toml")
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    torch.manual_seed(0)
    m = build_model(cfg, dims_of(probe), torch.device("cpu"), fresh=True).eval()
    acts = Acts(probe.num_actions)
    r1 = min_prob.selfplay(m, cfg, 3, 4242, acts, torch.device("cpu"))
    r2 = min_prob.selfplay(m, cfg, 3, 4242, acts, torch.device("cpu"))
    assert r1 == r2 and len(r1) > 50
    assert {g for g, _, _ in r1} == {0, 1, 2}
    assert all(0.0 < v <= 0.5 for _, _, v in r1)
    assert {k for _, k, _ in r1} <= set(min_prob.KINDS) and "discard" in {k for _, k, _ in r1}
