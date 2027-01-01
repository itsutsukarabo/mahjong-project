"""CURRICULUM_V2 §18.5 の陽性対照（オーナー 2027-01-01、RECHECK_CORRECT_PLAN §8.12.4）：recheck_probe の --positions（collect_branch の saved）。
- 保存した局面と同じ判断だけに戻り、同じ種・同じ回の数なら打ち直しの値も保存した時と 1 ビットも同じ（元の対局の乱数は打ち直しの数に依らない）
- 回の数を増やしても同じ局面に戻る。打ち直しの種（branch_seed）を替えると、打ち直しの値は替わる
- 保存した局面と合わない局面は外し（穴埋めしない）、訳を残す
- 線（D が符号の入れ替えより p < .05 で多く、かつ局面の数の 25% 以上）"""

from pathlib import Path

import numpy as np
import pytest
import torch

mj_py = pytest.importorskip("mj_py")

from mjrl import recheck_probe as rp
from mjrl import riichi_branch as rb
from mjrl.config import load
from mjrl.model import MjModel, dims_of

CONFIGS = Path(__file__).resolve().parents[1] / "configs"
GAMES, SEED, REPS = 300, 781099, 4
CPU = torch.device("cpu")


@pytest.fixture(scope="module")
def setup():
    cfg = load(CONFIGS / "r6b_cur_h.toml")
    m = cfg.model
    m.layers, m.d_model, m.heads, m.ff, m.cand_hidden = 1, 32, 2, 64, 16
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    torch.manual_seed(3)
    model = MjModel(cfg.model, dims_of(probe), fresh=True).eval()
    acts = rb.acts_for(probe)
    states, br = rp.collect_branch(model, cfg, GAMES, SEED, acts, probe.policy_layout, 6, REPS, CPU, 8192, lambda s: None, 256, group="dama_yaku")
    saved = [{k: v for k, v in s.items() if k != "inputs"} for s in states]
    return cfg, model, acts, probe.policy_layout, saved, rp.marks(states, br["results"], REPS)


def _pos(setup, saved, reps, branch_seed=None):
    cfg, model, acts, layout, _, _ = setup
    return rp.collect_branch(model, cfg, GAMES, SEED, acts, layout, len(saved), reps, CPU, 8192, lambda s: None, 256, group="dama_yaku",
                             saved=saved, branch_seed=branch_seed)


def test_positions_return_to_the_same_states_and_values(setup):
    *_, saved, ms = setup
    # 保存した並びを逆にしても、局面は saved_i で突き合わさる
    rev = saved[::-1]
    states, br = _pos(setup, rev, REPS)
    assert br["bad"] == {}
    got = {st["saved_i"]: st for st in states}
    assert sorted(got) == list(range(len(rev)))
    m2 = rp.marks(states, br["results"], REPS)
    for st, m in zip(states, m2):
        orig = ms[len(saved) - 1 - st["saved_i"]]
        assert (st["game"], st["key"]) == (saved[len(saved) - 1 - st["saved_i"]]["game"], saved[len(saved) - 1 - st["saved_i"]]["key"])
        assert m["r"] == orig["r"] and m["d1"] == orig["d1"] and m["mark"] == orig["mark"]


def test_more_reps_same_states_and_branch_seed_changes_values(setup):
    *_, saved, ms = setup
    s8, b8 = _pos(setup, saved, 8)
    assert b8["bad"] == {} and [st["saved_i"] for st in s8] == list(range(len(saved)))
    assert all(len(m["r"]) == 8 for m in rp.marks(s8, b8["results"], 8))
    s4, b4 = _pos(setup, saved, REPS, branch_seed=SEED + 1)
    assert b4["bad"] == {}
    m4 = rp.marks(s4, b4["results"], REPS)
    assert any(a["r"] != b["r"] or a["d1"] != b["d1"] for a, b in zip(m4, ms))


def test_a_mismatched_state_is_dropped_not_filled(setup):
    *_, saved, _ = setup
    bad = [dict(s) for s in saved]
    bad[1]["reach_action"] = int(bad[1]["reach_action"]) + 1
    bad[2]["key"] = [bad[2]["key"][0], bad[2]["key"][1] + 1000, bad[2]["key"][2]]
    states, br = _pos(setup, bad, REPS)
    assert set(br["bad"]) == {1, 2}
    assert "reach_action" in br["bad"][1] and br["bad"][2] == "not reached"
    assert sorted(st["saved_i"] for st in states) == [0, 3, 4, 5]


def test_judge_positive():
    j = rp.judge_positive({"D": 58, "p": 0.0001}, 230)
    assert j["need_D"] == 58 and j["visible"] is True
    assert rp.judge_positive({"D": 57, "p": 0.0001}, 230)["visible"] is False
    assert rp.judge_positive({"D": 100, "p": 0.06}, 230)["visible"] is False
