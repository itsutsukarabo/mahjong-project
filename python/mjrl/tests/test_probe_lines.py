"""6b の線 A・B・C の数え方（mjrl.probe_lines、RECHECK_CORRECT_PLAN §8.1）"""
from __future__ import annotations

import json
import math

import numpy as np
import pytest

from mjrl import probe_lines as pl


def test_binom_sf():
    assert pl.binom_sf(0, 10) == pytest.approx(1.0)
    assert pl.binom_sf(10, 10) == pytest.approx(0.5**10)
    assert pl.binom_sf(15, 20) == pytest.approx(sum(math.comb(20, i) for i in range(15, 21)) / 2**20)


def _res(p):
    return {"perm_null": {"D": 0, "p": p, "null_mean": 1.0, "null_q95": 3.0, "n_perm": 10, "seed": 1}}


def test_lines_pass_and_fail():
    rng = np.random.default_rng(0)
    marks = np.array(["D"] * 40 + ["N"] * 400 + ["R"] * 100)
    dl = np.concatenate([rng.normal(1.0, 0.5, 40), rng.normal(0.0, 0.5, 400), rng.normal(-0.5, 0.5, 100)])
    r = pl.run_lines(dl, marks, _res(0.001), h2=0.5)
    assert r["counts"]["D"] == 40 and r["A"]["pass"] and r["B"]["pass"] and r["C"]["pass"]
    # 偶然と見分けられない（入れ替えの p が大きい）と線 A を越えない
    assert not pl.run_lines(dl, marks, _res(0.2), h2=0.5)["A"]["pass"]
    # D の数が MIN_N に足りない
    m2 = marks.copy()
    m2[15:40] = "X"
    assert not pl.run_lines(dl, m2, _res(0.001), h2=0.5)["A"]["pass"]
    # D が N と同じ動き（全体の流れ）なら線 B を越えない
    dl3 = dl.copy()
    dl3[:440] = rng.normal(1.0, 0.5, 440)
    assert not pl.run_lines(dl3, marks, _res(0.001), h2=0.5)["B"]["pass"]
    # R がダマへ大きく動くと線 C を越えない
    dl4 = dl.copy()
    dl4[440:] = rng.normal(1.0, 0.5, 100)
    assert not pl.run_lines(dl4, marks, _res(0.001), h2=0.5)["C"]["pass"]


def test_diff_ci_matches_formula():
    a, b = np.array([1.0, 2.0, 3.0, 4.0]), np.array([0.0, 1.0, 0.5])
    m, lo, hi = pl.diff_ci(a, b)
    h = 1.96 * math.sqrt(a.var(ddof=1) / 4 + b.var(ddof=1) / 3)
    assert m == pytest.approx(a.mean() - b.mean()) and lo == pytest.approx(m - h) and hi == pytest.approx(m + h)


def test_check_keys_rejects_mismatch(tmp_path):
    states = [{"key": [0, 5, 1], "game": 3, "seat": 1}, {"key": [0, 7, 2], "game": 4, "seat": 2}]
    p = tmp_path / "x"
    np.savez(str(p) + "_inputs.npz", meta_key=np.array([[0, 5, 1], [0, 7, 2]]), meta_game=np.array([3, 4]), meta_seat=np.array([1, 2]))
    pl.check_keys(states, p)
    np.savez(str(p) + "_inputs.npz", meta_key=np.array([[0, 7, 2], [0, 5, 1]]), meta_game=np.array([4, 3]), meta_seat=np.array([2, 1]))
    with pytest.raises(AssertionError):
        pl.check_keys(states, p)


def test_count_winners_orders_by_time(tmp_path):
    """mjrl.count_winners：2 人が和了した局で、時の順の 1 人目（W1）と席の番号の小さい人が違う局を数える"""
    from mjrl import count_winners as cw

    ev = [{"game_id": "g", "kyoku_idx": 0, "event_idx": 0, "type": "kyoku_start", "scores": [0, 0, 0]},
          {"game_id": "g", "kyoku_idx": 0, "event_idx": 5, "type": "hora", "actor": 2},
          {"game_id": "g", "kyoku_idx": 0, "event_idx": 9, "type": "hora", "actor": 0},
          {"game_id": "g", "kyoku_idx": 0, "event_idx": 10, "type": "kyoku_end", "scores": [30, -40, 10]},
          {"game_id": "g", "kyoku_idx": 1, "event_idx": 0, "type": "kyoku_start", "scores": [0, 0, 0]},
          {"game_id": "g", "kyoku_idx": 1, "event_idx": 3, "type": "hora", "actor": 1},
          {"game_id": "g", "kyoku_idx": 1, "event_idx": 4, "type": "kyoku_end", "scores": [-5, 10, -5]}]
    p = tmp_path / "a.mjlog.jsonl"
    p.write_text("\n".join(json.dumps(e) for e in ev) + "\n", encoding="utf-8")
    r = cw.count([p])
    assert r == {"files": 1, "kyoku": 2, "kyoku_with_hora": 2, "two_or_more_seats": 1, "two_or_more_hora": 1, "now_ne_w1": 1, "w3_ne_w1": 1}
