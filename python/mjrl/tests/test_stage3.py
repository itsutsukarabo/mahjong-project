"""③ の着順の予測の仕組みと局ごとの報酬の帳簿（mjrl.stage3）のテスト（D-145）。オーナーの指示（2026-12-10）：局ごとの予測値の差を足し合わせると、
半荘の最後の報酬と必ず一致すること（予測がどう学んでも）。予測を学ばせ直しても一致が崩れないこと"""

from __future__ import annotations

import itertools
import random

import numpy as np
import torch

from mjrl.stage3 import (KState, Ledger, NetRankPredictor, Preset, PredictorBank, RankData, RankNet, RuleRankPredictor, perms, rule_ranks,
                         state_features, train_rank_net, value)

N = 3
START = 35000
PRESET = Preset((135 / 135, 0.0, -135 / 135, 0.0), 0.0, 0)
JANSOUL = Preset((1.0, 0.0, -1.0, 0.0), 1 / 1000 / 15, 35000)


def rand_state(rng: random.Random, k: int) -> KState:
    sc = [rng.randrange(-200, 900) * 100 for _ in range(N)]
    return KState(tuple(sc), k // N, k % N + 1, rng.randrange(0, 3), rng.randrange(0, 3), k % N)


def rand_net(seed: int) -> NetRankPredictor:
    torch.manual_seed(seed)
    net = RankNet(N, 16)
    with torch.no_grad():
        for p in net.parameters():
            p.add_(torch.randn_like(p) * 0.5)
    return NetRankPredictor(net, N, START, f"net{seed}")


def test_rewards_sum_to_the_final_reward_whatever_the_predictor_and_retraining():
    """席ごとに Σ 報酬 ＋ V(最初の行の局の始まり) ＝ 本当の最終の報酬。行のない局があっても、対局の途中で予測を学ばせ直しても（版を固定する）"""
    for trial in range(30):
        rng = random.Random(trial)
        bank = PredictorBank(RuleRankPredictor(N) if trial % 2 else rand_net(100 + trial))
        led = Ledger(bank)
        games = [0, 1]
        kyokus = {g: [rand_state(rng, k) for k in range(rng.randrange(1, 9))] for g in games}
        rewards = {(g, s): [] for g in games for s in range(N)}
        first_v = {}
        idx = 0
        for g in games:
            presets = [PRESET if s != 1 else JANSOUL for s in range(N)]
            for k, st in enumerate(kyokus[g]):
                if k == 2:
                    # 対局の途中で学ばせ直した版を足す（この対局は始めの版のまま）
                    bank.add(rand_net(1000 + trial))
                for s in range(N):
                    for _ in range(rng.randrange(0, 3)):  # 行のない局もある
                        key = g * 10 + s
                        if (g, s) not in first_v:
                            first_v[(g, s)] = float(value(bank.for_game(g), [st], [s], [presets[s]])[0])
                        r = led.row(key, idx, g, k, st, s, presets[s])
                        if r is not None:
                            rewards[(g, s)].append(r[1])
                        idx += 1
            final = [rng.uniform(-1, 1) for _ in range(N)]
            for s in range(N):
                r = led.finish(g * 10 + s, g, final[s])
                if r is not None:
                    rewards[(g, s)].append(r[1])
                    assert abs(sum(rewards[(g, s)]) + first_v[(g, s)] - final[s]) < 1e-9, (trial, g, s)
            bank.release(g)


def test_pinned_version_is_kept_and_new_games_use_the_new_version():
    bank = PredictorBank(RuleRankPredictor(N))
    assert bank.version_of(5) == 0
    v = bank.add(rand_net(1))
    assert bank.version_of(5) == 0 and bank.version_of(6) == v
    bank.release(5)
    assert 0 not in bank.versions, "使われなくなった版は捨てる"


def test_rank_net_is_symmetric_in_seats():
    """席を入れ替えた入力（起家からの距離の特徴も一緒に）で、並びの確率と持ち点の期待値が同じように入れ替わる"""
    pred = rand_net(3)
    rng = random.Random(3)
    s = rand_state(rng, 4)
    seat, table = state_features([s], N, START)
    pl = perms(N)
    for sigma in itertools.permutations(range(N)):
        seat2 = seat[:, list(sigma)]
        p1, a1 = pred.net(seat, table)
        p2, a2 = pred.net(seat2, table)
        # 入れ替えた席 j（＝もとの席 sigma[j]）の着順の並び
        q1 = torch.softmax(p1, -1)[0]
        q2 = torch.softmax(p2, -1)[0]
        for i, perm in enumerate(pl):
            perm2 = tuple(perm[sigma[j]] for j in range(N))
            assert torch.isclose(q1[i], q2[pl.index(perm2)], atol=1e-6)
        assert torch.allclose(a1[0][list(sigma)], a2[0], atol=1e-6)


def test_rule_predictor_and_value():
    assert rule_ranks((35000, 35000, 35000)) == (0, 1, 2), "同点は起家に近い席が上"
    assert rule_ranks((20000, 50000, 35000)) == (2, 0, 1)
    s = KState((20000, 50000, 35000), 0, 1, 0, 0, 0)
    v = value(RuleRankPredictor(N), [s, s, s], [0, 1, 2], [PRESET, PRESET, JANSOUL])
    assert np.allclose(v, [-1.0, 1.0, 0.0 + JANSOUL.coef * 0])
    v2 = value(RuleRankPredictor(N), [s], [1], [JANSOUL])
    assert np.isclose(v2[0], 1.0 + JANSOUL.coef * (50000 - 35000))


def test_train_rank_net_learns_and_reports_against_the_rule_version():
    rng = random.Random(0)
    data = RankData(N)
    for g in range(400):
        sts = [rand_state(rng, k) for k in range(4)]
        for s in sts:
            data.add_state(g, s)
        last = sts[-1]
        data.finish(g, last.scores, rule_ranks(last.scores))
    net, rep = train_rank_net(data, START, epochs=5)
    assert rep["val_states"] > 0 and rep["train_states"] > 0
    assert rep["val_accuracy"] > 1 / 6, "でたらめ（6 通り）より当たる"
    for k in ("val_logloss", "val_brier", "rule_brier", "rule_accuracy"):
        assert k in rep


def test_ledger_remap_on_carry():
    bank = PredictorBank(RuleRankPredictor(N))
    led = Ledger(bank)
    s = KState((35000,) * 3, 0, 1, 0, 0, 0)
    led.row(1, 7, 0, 0, s, 0, PRESET)
    m = np.full(10, -1)
    m[7] = 0
    led.remap(m)
    assert led.open[1].idx == 0
