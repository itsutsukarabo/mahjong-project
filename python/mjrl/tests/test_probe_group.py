"""RECHECK_CORRECT_PLAN §8.11（オーナー 2026-12-28 の 5）：確かめの局面の組の、答えのわかっている組（--group）。
- any は前の取り方のまま（引数なしと同じ局面・打ち直しの値・印）
- empty_wait：立直で切った後の待ちの見えない枚数が 0 の局面だけ。dama_yaku：立直しなくてもロンで役が付く待ちの見えない枚数が 1 以上の局面だけ。
  条件に合う立直の候補の中で確率が一番大きいものを R にし、その牌のダマの打牌は合法
- 差のまとめ（ダマ − 立直の平均と区間、σ、要る回の数の見込み）と、フィーバーの発動の有無の表"""
import math

import numpy as np
import pytest
import torch

mj_py = pytest.importorskip("mj_py")

from pathlib import Path

from mjrl import recheck_probe as rp
from mjrl import riichi_branch as rb
from mjrl.config import load
from mjrl.model import MjModel, dims_of

CONFIGS = Path(__file__).resolve().parents[1] / "configs"
GAMES, SEED, REPS = 300, 781099, 4
W = rp.W


@pytest.fixture(scope="module")
def setup():
    cfg = load(CONFIGS / "r6b_cur_h.toml")
    m = cfg.model
    m.layers, m.d_model, m.heads, m.ff, m.cand_hidden = 1, 32, 2, 64, 16
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    torch.manual_seed(3)
    model = MjModel(cfg.model, dims_of(probe), fresh=True).eval()
    return cfg, model, rb.acts_for(probe), probe.policy_layout


def collect(setup, n, **kw):
    cfg, model, acts, layout = setup
    return rp.collect_branch(model, cfg, GAMES, SEED, acts, layout, n, REPS, torch.device("cpu"), 8192, lambda s: None, 1024, **kw)


def fp(states, br):
    st = [(s["game"], s["seat"], tuple(s["key"]), s["reach_action"], s["dahai_action"], s["p_riichi"]) for s in states]
    return st, sorted((k, v["reward"], v["fever_score"]) for k, v in br["results"].items())


def test_group_ok_reads_the_wait_columns():
    row = np.zeros(rp.W * 34 + 200, np.float32)
    k = 7
    row[k * W] = 0.0
    assert rp.group_ok("empty_wait", row, k)
    row[k * W] = 3.0
    assert not rp.group_ok("empty_wait", row, k)
    row[k * W] = -1.0  # 聴牌でない
    assert not rp.group_ok("empty_wait", row, k)
    row[k * W + 2] = 0.0
    assert not rp.group_ok("dama_yaku", row, k)
    row[k * W + 2] = 1.0
    assert rp.group_ok("dama_yaku", row, k)
    assert rp.group_ok("any", row, k)


def test_any_is_the_old_way(setup):
    a = fp(*collect(setup, 6))
    b = fp(*collect(setup, 6, group="any"))
    assert a == b and len(a[0]) == 6
    states, _ = collect(setup, 6)
    assert "group" not in states[0] and "fever_reach" not in states[0]


def test_dama_yaku_takes_only_states_with_a_yaku_wait(setup):
    cfg, model, acts, layout = setup
    states, br = collect(setup, 4, group="dama_yaku")
    assert len(states) == 4
    for s in states:
        assert s["group"] == "dama_yaku" and s["dama_rem"] >= 1
        assert s["fever_reach"] in (0, 1, 2)
        assert int(acts.dahai_of_reach[s["reach_action"]]) == s["dahai_action"]
    assert len(br["results"]) == 4 * 2 * REPS
    # 対局と席ごとに 1 つ
    assert len({(s["game"], s["seat"]) for s in states}) == 4
    ms = rp.marks(states, br["results"], REPS)
    tab = rp.count_table(ms)
    assert sum(v["n"] for k, v in tab.items() if k.startswith("fever_reach=")) == 4


def test_empty_wait_takes_only_states_without_tiles_left(setup):
    states, _ = collect(setup, 2, group="empty_wait")
    for s in states:
        assert s["wait_remaining"] == 0.0 and s["wait"] == 0.0


def test_diff_summary_numbers():
    reps = 16
    rng = np.random.default_rng(0)
    ms = []
    for i in range(50):
        r = rng.normal(0.0, 1.0, reps)
        d1 = r + 0.5 + rng.normal(0.0, 0.2, reps)
        m, _ = rp.mark_of(d1 - r)
        ms.append({"mark": m, "mark_fever_score": m, "r": r.tolist(), "d1": d1.tolist()})
    s = rp.diff_summary(ms)
    d = np.array([np.array(x["d1"]) - np.array(x["r"]) for x in ms])
    assert s["n"] == 50 and s["reps"] == reps
    assert s["mean_dama_minus_riichi"] == pytest.approx(d.mean(1).mean())
    assert s["ci95"][0] < s["mean_dama_minus_riichi"] < s["ci95"][1]
    sig = float(np.median(d.std(1, ddof=1)))
    assert s["sigma_per_state"]["median"] == pytest.approx(sig)
    assert s["reps_needed"]["from_group_mean_and_median_sigma"] == 2 * math.ceil((2.0 * sig / abs(s["mean_dama_minus_riichi"])) ** 2)
    assert s["marks_reward"]["D"] == sum(x["mark"] == "D" for x in ms) > 40
