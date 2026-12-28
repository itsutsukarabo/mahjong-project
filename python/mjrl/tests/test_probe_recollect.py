"""RECHECK_CORRECT_PLAN §8.13（オーナー 2026-12-28 17:50）：保存した局面を、打ち直しなしで取り直して debug_analysis の [286, 320)（立直した後の b_nuki）を読む。
- 取り直しは保存した局面と同じ判断に戻り（番号・宣言牌・立直の確率・fever_reach が一致）、外す局面がない
- 保存した局面と違う判断の番号を渡すと、その局面は外され（穴埋めしない）、訳が残る
- G-a・G-b・G-c の分け方・符号の入れ替えの両向き・線の判定（G-a が 100 に届かない・外した局面が 1 割を越える時は判定しない）
- 牌譜からの数え直し（見えている 1m・フィ萬・バ萬、抜いた牌）と、その数だけでの「届くか」"""
import json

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


@pytest.fixture(scope="module")
def setup():
    cfg = load(CONFIGS / "r6b_cur_h.toml")
    m = cfg.model
    m.layers, m.d_model, m.heads, m.ff, m.cand_hidden = 1, 32, 2, 64, 16
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    torch.manual_seed(3)
    model = MjModel(cfg.model, dims_of(probe)).eval()
    acts = rb.acts_for(probe)
    states, br = rp.collect_branch(model, cfg, GAMES, SEED, acts, probe.policy_layout, 6, REPS, torch.device("cpu"), 8192, lambda s: None, 256,
                                   group="dama_yaku")
    saved = [{k: v for k, v in s.items() if k != "inputs"} for s in states]
    return cfg, model, acts, saved, rp.marks(states, br["results"], REPS)


def test_recollect_returns_to_the_same_states(setup):
    cfg, model, acts, saved, _ = setup
    rc = rp.recollect(model, cfg, GAMES, SEED, acts, torch.device("cpu"), saved, 256, "dama_yaku", log=lambda s: None)
    assert rc["bad"] == {} and [x["i"] for x in rc["got"]] == list(range(len(saved)))
    for x in rc["got"]:
        assert 0 <= x["b_nuki"] <= rp.UNREACHABLE
        assert x["p_riichi_diff"] == 0.0
        assert sum(x["hand"]) % 3 == 2
        assert x["seen"] is not None
        # 牌譜からの手の中の枚数は、エンジンの手（debug_hand）と同じ
        assert [x["seen"]["hand"][nm] for nm in ("1m", "Fm", "Bm")] == [x["hand"][k] for k in (0, 2, 4)]
        # 抜きの牌の数だけで決まる判定と b_nuki の 9 が一致する
        assert rp.nuki_reachable(x["seen"], int(saved[x["i"]]["seat"])) == (x["b_nuki"] != rp.UNREACHABLE)


def test_a_moved_state_is_dropped_not_filled(setup):
    cfg, model, acts, saved, _ = setup
    moved = [dict(s) for s in saved]
    moved[1]["key"] = [moved[1]["key"][0], moved[1]["key"][1] + 1000, moved[1]["key"][2]]
    moved[2]["p_riichi"] = moved[2]["p_riichi"] * 0.5 + 0.01
    rc = rp.recollect(model, cfg, GAMES, SEED, acts, torch.device("cpu"), moved, 256, "dama_yaku", log=lambda s: None)
    assert set(rc["bad"]) == {"1", "2"}
    assert "moved" in rc["bad"]["1"] and "p_riichi" in rc["bad"]["2"]
    assert [x["i"] for x in rc["got"]] == [0, 3, 4, 5]


def _ms(n, fever_reach, shift, seed):
    rng = np.random.default_rng(seed)
    out = []
    for i in range(n):
        r = rng.normal(0, 1, 16)
        d1 = r + shift + rng.normal(0, 0.3, 16)
        m, t = rp.mark_of(d1 - r)
        out.append({"i": i, "fever_reach": fever_reach(i), "mark": m, "r": r.tolist(), "d1": d1.tolist(), "mark_fever_score": m})
    return out


def test_split_table_and_judge():
    ms = _ms(300, lambda i: 1 if i >= 250 else 0, 0.0, 1)
    bn = {i: (rp.UNREACHABLE if i < 120 else 3) for i in range(300)}
    tab = rp.split_table(ms, bn)
    assert (tab["G-a"]["n"], tab["G-b"]["n"], tab["G-c"]["n"]) == (120, 130, 50)
    for g in ("G-a", "G-b", "G-c"):
        x = tab[g]
        assert x["D"] + x["R"] + x["N"] + x["X"] == x["n"]
        assert x["perm_D_obs"] == x["D"] and x["perm_R_obs"] == x["R"]
        assert 0 < x["p_D"] <= 1 and 0 < x["p_R"] <= 1
        lo, hi = x["ci95"]
        assert lo <= x["mean_dama_minus_riichi"] <= hi
    j = rp.judge_813(tab, 300, 0)
    assert j["judged"] and j["riichi_not_significantly_better"]
    # 立直が良い（差がマイナス）と線を満たさない
    ms2 = _ms(300, lambda i: 0, -0.5, 2)
    j2 = rp.judge_813(rp.split_table(ms2, {i: rp.UNREACHABLE for i in range(300)}), 300, 0)
    assert j2["judged"] and not j2["cond_ci_upper_ge_0"] and not j2["riichi_not_significantly_better"]
    # 判定しない時
    assert not rp.judge_813(rp.split_table(ms, {i: rp.UNREACHABLE for i in range(99)}), 300, 0)["judged"]
    assert not rp.judge_813(tab, 300, 31)["judged"]
    assert rp.judge_813(tab, 300, 30)["judged"]


def test_seen_from_log_counts_the_nuki_tiles():
    ev = [
        {"kyoku_idx": 0, "event_idx": 0, "type": "kyoku_start", "dora_indicator": "1m",
         "tehais": [["1m", "Fm", "2p"], ["1m", "Bm"], ["9s"]]},
        {"kyoku_idx": 0, "event_idx": 1, "type": "tsumo", "actor": 0, "pai": "1m"},
        {"kyoku_idx": 0, "event_idx": 2, "type": "kita", "actor": 0, "pai": "Fm", "tsumogiri": False},
        {"kyoku_idx": 0, "event_idx": 3, "type": "kita", "actor": 1, "pai": "1m", "tsumogiri": False},
        {"kyoku_idx": 0, "event_idx": 4, "type": "kita", "actor": 1, "pai": "Bm", "tsumogiri": False},
        {"kyoku_idx": 0, "event_idx": 5, "type": "dahai", "actor": 2, "pai": "Bm", "tsumogiri": True},
        {"kyoku_idx": 0, "event_idx": 6, "type": "dahai", "actor": 0, "pai": "1m", "tsumogiri": True},  # 判断のイベント（数えない）
    ]
    s = rp.seen_from_log("\n".join(json.dumps(e) for e in ev), 0, 6, 0)
    assert s["hand"] == {"1m": 2, "Fm": 0, "Bm": 0}
    assert s["nuki"][0] == {"1m": 0, "Fm": 1, "Bm": 0} and s["nuki"][1] == {"1m": 1, "Fm": 0, "Bm": 1}
    # 見えている：1m ＝ 表示牌 1 ＋ 他家の抜き 1 ＋ 手 2、フィ萬 ＝ 自分の抜き 1、バ萬 ＝ 他家の抜き 1 ＋ 河 1
    assert s["visible_with_hand"] == {"1m": 4, "Fm": 1, "Bm": 2}
    # バ萬が 2 枚とも見えている → 届かない
    assert not rp.nuki_reachable(s, 0)
    s2 = dict(s, visible_with_hand={"1m": 4, "Fm": 1, "Bm": 1})
    assert rp.nuki_reachable(s2, 0)  # 1m は手に 2 枚、フィ萬は抜いた、バ萬は 1 枚残り
    s3 = dict(s2, hand={"1m": 1, "Fm": 0, "Bm": 0})
    assert not rp.nuki_reachable(s3, 0)  # 1m は手に 1 枚・残り 0
