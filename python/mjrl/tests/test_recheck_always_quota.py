"""D-163（オーナー 2026-12-10、D-161 ② の直し）：大明槓ができる判断から 1 更新あたり決まった数を、でたらめに選んで必ず抜き取るテスト（D-145）"""

from __future__ import annotations

from pathlib import Path

import mj_py
import numpy as np
import torch

from mjrl.config import load
from mjrl.recheck_train import Rechecker

CONFIGS = Path(__file__).resolve().parents[1] / "configs"
NAMES = mj_py.action_names()
DAIMINKAN = NAMES.index("daiminkan")
PASS = NAMES.index("pass")
DISCARDS = [i for i, n in enumerate(NAMES) if n.split(":")[0] == "discard"][:5]
N = 20


class FakeEnv:
    def __init__(self):
        self.calls: list[tuple[int, list]] = []

    def branch(self, did, cands, reps, seed):
        self.calls.append((did, list(cands)))
        return len(cands) * reps


def rechecker(nmax: int = N):
    cfg = load(CONFIGS / "tiny-test.toml")
    rc = cfg.recheck
    rc.enabled = True
    rc.frac = 0.0
    rc.per_kind_min = 0
    rc.max_per_step = 10_000
    rc.reps = 2
    rc.always_kinds = ["daiminkan"]
    rc.always_per_update = nmax
    env = FakeEnv()
    return Rechecker(cfg, env, 3, 7), env


def run(rate: float, updates: int = 30, steps: int = 40, rows: int = 50, seed: int = 0, nmax: int = N):
    """更新ごとに steps 回、rows 行の判断（大明槓ができる判断の割合 rate、局の中の進み phase はでたらめ）を流す。
    返り値：更新ごとの（大明槓の場面の数, 選んだ数）、選んだ場面と全部の場面の phase と step の位置"""
    rk, env = rechecker(nmax)
    rng = np.random.default_rng(seed)
    did = 0
    per, phase_all, phase_sel, pos_all, pos_sel = [], [], [], [], []
    for u in range(updates):
        n_scene = 0
        before = len(env.calls)
        info = {}
        for st in range(steps):
            mask = np.zeros((rows, len(NAMES)), bool)
            mask[:, DISCARDS] = True
            dk = rng.random(rows) < rate
            mask[dk, :] = False
            mask[dk, DAIMINKAN] = True
            mask[dk, PASS] = True
            ids = np.arange(did, did + rows)
            did += rows
            ph = rng.random(rows)
            for i in np.nonzero(dk)[0]:
                info[int(ids[i])] = (ph[i], st / steps)
                if u >= 1:
                    phase_all.append(ph[i])
                    pos_all.append(st / steps)
            n_scene += int(dk.sum())
            b = {"mask": mask, "decision_id": ids, "seat": np.zeros(rows, np.int64)}
            probs = torch.full((rows, len(NAMES)), 1.0 / len(NAMES))
            rk.select(b, np.arange(rows), probs, np.zeros(rows, np.int64), np.zeros((rows, 3), np.int64), u)
        sel = [d for d, c in env.calls[before:]]
        for d in sel:
            assert d in info, "大明槓ができる判断だけを選ぶ（ほかの抜き取りは frac 0）"
            if u >= 1:
                phase_sel.append(info[d][0])
                pos_sel.append(info[d][1])
        per.append((n_scene, len(sel)))
        rk.take_stats()
    return per, np.array(phase_all), np.array(phase_sel), np.array(pos_all), np.array(pos_sel), env


def test_never_more_than_the_quota_and_close_to_it():
    per, *_ = run(rate=0.1)  # 1 更新 約 200 場面
    assert all(sel <= N for _, sel in per)
    steady = [sel for _, sel in per[3:]]
    assert np.mean(steady) >= 0.8 * N, per


def test_all_scenes_are_taken_when_fewer_than_the_quota():
    per, *_ = run(rate=0.004)  # 1 更新 約 8 場面
    assert all(sel == n for n, sel in per if n <= N), per


def test_selection_is_not_biased_by_kyoku_phase_or_step_order():
    """選んだ場面の局の中の進み（phase）と、更新の中の step の位置が、全部の場面と同じ分布（上限で後の場面が落ちない）"""
    _, ph_all, ph_sel, pos_all, pos_sel, _ = run(rate=0.1, updates=60, seed=3)
    assert len(ph_sel) > 800
    for a, s in ((ph_all, ph_sel), (pos_all, pos_sel)):
        assert abs(s.mean() - a.mean()) < 0.04
        # 後ろの 4 分の 1 の割合も同じくらい
        q = np.quantile(a, 0.75)
        assert abs((s > q).mean() - 0.25) < 0.05


def test_selected_scenes_always_have_daiminkan_as_a_candidate_and_zero_means_all():
    *_, env = run(rate=0.1, updates=3)
    assert env.calls and all(DAIMINKAN in c for _, c in env.calls)
    per, *_ = run(rate=0.05, updates=2, nmax=0)  # 0 なら全部（始めの形）
    assert all(sel == n for n, sel in per)
