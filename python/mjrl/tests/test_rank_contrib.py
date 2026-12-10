"""まとめて出す着順への寄与（mjrl.rank_contrib・mj_py.after_kyoku_batch、2026-12-11、オーナーの指示 5-4）のテスト（D-145）"""

from __future__ import annotations

import random

import mj_py
import numpy as np
import torch

from mjrl.rank_contrib import contributions
from mjrl.rank_forecast import forecast_cases, mix
from mjrl.stage3 import KState, NetRankPredictor, Preset, RankNet, value

OV = "[table]\nlength = 'hanchan'"
N = 3


def test_after_kyoku_batch_matches_the_single_call():
    rng = random.Random(0)
    info, ss, sa, kt, ho, fl, want = [], [], [], [], [], [], []
    for _ in range(300):
        st = {"scores": [rng.randrange(-50, 700) * 100 for _ in range(N)], "bakaze": rng.randrange(0, 3), "kyoku": rng.randrange(1, 4),
              "honba": rng.randrange(0, 3), "kyotaku": rng.randrange(0, 3), "oya": rng.randrange(0, 3)}
        after = [s + rng.randrange(-120, 120) * 100 for s in st["scores"]]
        h, f, k = rng.random() < 0.6, rng.random() < 0.5, rng.randrange(0, 4)
        info.append([st["bakaze"], st["kyoku"], st["honba"], st["kyotaku"], st["oya"]])
        ss.append(st["scores"])
        sa.append(after)
        kt.append(k)
        ho.append(int(h))
        fl.append(int(f))
        want.append(mj_py.after_kyoku("tenhou-sanma", OV, st, after, k, h, f))
    a = lambda x: np.array(x, np.int32)  # noqa: E731
    got = mj_py.after_kyoku_batch("tenhou-sanma", OV, a(info), a(ss), a(sa), a(kt), a(ho), a(fl))
    assert got["game_over"].sum() > 0 and (got["game_over"] == 0).sum() > 0
    for i, w in enumerate(want):
        assert bool(got["game_over"][i]) == w["game_over"]
        if w["game_over"]:
            assert list(got["ranks"][i]) == list(w["ranks"]) and list(got["next_scores"][i]) == list(w["scores"])
        else:
            nx = w["next"]
            assert list(got["next_info"][i]) == [nx["bakaze"], nx["kyoku"], nx["honba"], nx["kyotaku"], nx["oya"]]
            assert list(got["next_scores"][i]) == nx["scores"]


def test_contributions_match_the_annotation_path():
    """まとめた計算が、注釈の value_outlook（rank_forecast の場合分けと stage3.value）と同じ値"""
    torch.manual_seed(0)
    net = RankNet(N, 16)
    with torch.no_grad():
        for p_ in net.parameters():
            p_.add_(torch.randn_like(p_) * 0.3)
    pred = NetRankPredictor(net, N, 35000, "t")
    rng = np.random.default_rng(1)
    B = 40
    b = {"seat": rng.integers(0, N, B), "kyoku_start_info": np.stack([rng.integers(0, 3, B), rng.integers(1, 4, B), rng.integers(0, 3, B),
                                                                       rng.integers(0, 2, B), rng.integers(0, N, B)], 1),
         "kyoku_start_scores": np.concatenate([rng.integers(50, 600, (B, N)) * 100, np.zeros((B, 1), int)], 1),
         "kyotaku_now": rng.integers(0, 3, B), "reward_rank_points": np.tile([1.0, 0.0, -1.0, 0.0], (B, 1)),
         "reward_coef": np.full(B, 0.00002), "reward_base": np.full(B, 35000)}
    b["kyotaku_now"] = np.maximum(b["kyotaku_now"], b["kyoku_start_info"][:, 3])
    rows = np.repeat(np.arange(B), 2)
    P = len(rows)
    wp = rng.dirichlet(np.ones(N + 1), P)
    dgw = rng.normal(0, 0.5, (P, N, N))
    dd = rng.normal(0, 0.1, (P, N))
    dt = rng.uniform(0, 1, (P, N))
    got = contributions(rows, wp, dgw, dd, dt, b, "tenhou-sanma", OV, net, N, 35000, torch.device("cpu"))
    for j, r in enumerate(rows):
        st = KState.from_row(b["kyoku_start_scores"][r], b["kyoku_start_info"][r], N)
        pre = Preset(tuple(b["reward_rank_points"][r]), float(b["reward_coef"][r]), int(b["reward_base"][r]))
        seat = int(b["seat"][r])
        cs = forecast_cases("tenhou-sanma", OV, st, seat, int(b["kyotaku_now"][r]), wp[j], dgw[j], dd[j], dt[j], N)
        v0 = float(value(pred, [st], [seat], [pre])[0])
        want = mix([cs], pred, seat, N, pre, v0)[0]["value"]
        assert abs(got["value"][j] - want["expected"]) < 2e-4, (j, got["value"][j], want)
        assert abs(got["change"][j] - want["change"]) < 2e-4
