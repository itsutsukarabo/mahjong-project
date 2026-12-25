"""立直だけの打ち直し（riichi_branch、D-089）をフィーバーの広い卓で回す P0（オーナー 2026-12-26）の確かめ。
天鳳三麻では表が前と同じ（フィーバーの欄・分け方を足さない。前のコードとの一致は報告の sha256 で確かめた）。フィーバーの② では行動の表が 370 から作られ、
物差しに fever_score（レーキの後の点の差 ÷ score_scale）、分け方にダマの翻 × フィーバーの条件の有無が入る"""

from __future__ import annotations

from pathlib import Path

import mj_py
import numpy as np
import pytest
import torch

from mjrl import riichi_branch as rb
from mjrl.config import load
from mjrl.model import dims_of
from mjrl.train import build_model

CFGS = Path(__file__).resolve().parents[1] / "configs"


def _setup(name: str):
    cfg = load(CFGS / f"{name}.toml")
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    torch.manual_seed(0)
    m = build_model(cfg, dims_of(probe), torch.device("cpu")).eval()
    return cfg, probe, m


def _run(name: str, games: int = 12, states: int = 6, reps: int = 2):
    cfg, probe, m = _setup(name)
    acts = rb.acts_for(probe)
    st = rb.collect(m, cfg, games, 4242, acts, probe.policy_layout)
    assert st, "no riichi state"
    st = st[:states]
    br = rb.branch(m, cfg, st, 4242, reps, acts)
    assert br["mismatch"] == 0
    return cfg, acts, st, br, rb.summarize(st, br["results"], reps, fever=rb.is_f2(cfg))


def test_acts_come_from_the_table_size():
    for name, n in (("s3d3", 325), ("fever2", 370)):
        _, probe, _ = _setup(name)
        a = rb.acts_for(probe)
        assert probe.num_actions == n and len(a.is_reach) == n
    # 広い卓の名前の表（mj_py.wide_action_names）の立直の行動と同じ
    names = mj_py.wide_action_names()
    assert {i for i, x in enumerate(names) if x.startswith("reach:")} == set(np.nonzero(rb.acts_for(_setup("fever2")[1]).is_reach)[0])


def test_fever_table_has_the_score_and_the_splits():
    cfg, acts, st, br, table = _run("fever2")
    assert rb.is_f2(cfg)
    assert all("fever_score" in r for r in br["results"].values())
    for r in br["results"].values():
        assert r["fever_score"] == pytest.approx(r["delta"] / cfg.reward.score_scale)
    row = table["all=all"]
    assert {"fever_score_R", "fever_score_R-D1", "fever_score_R-D2", "fever_score_R-D1_p0", "fever_score_R-D2_p0"} <= set(row)
    # 区間の幅は局面が 2 つ以上で決まる（小さい卓では立直の局面が 1 つのことがある）ので、作った局面の test_p0_interval_is_the_bonferroni_width で確かめる
    # 分け方：ダマの翻 × フィーバーの条件の有無。全部の局面がどれか 1 つに入る
    han = {k: v["states"] for k, v in table.items() if k.startswith("dama_han=")}
    fev = {k: v["states"] for k, v in table.items() if k.startswith("fever=")}
    cross = {k: v["states"] for k, v in table.items() if k.startswith("fever×dama_han=")}
    assert sum(han.values()) == sum(fev.values()) == sum(cross.values()) == len(st)
    assert set(han) <= {"dama_han=no_yaku", "dama_han=one_han", "dama_han=two_plus"}
    assert all(s["fever_ready"] is not None and s["dama_one_han"] is not None for s in st)
    # 立直の行動は、その局面で立直の候補（370 の表の番号）
    assert all(acts.is_reach[s["reach_action"]] and not acts.is_reach[s["dahai_action"]] for s in st)


def test_tenhou_table_has_no_fever_parts():
    cfg, _, st, br, table = _run("s3d3")
    assert not rb.is_f2(cfg)
    assert all("fever_score" not in r for r in br["results"].values())
    assert not any(k.startswith(("dama_han=", "fever=", "fever×")) for k in table)
    assert not any("fever_score" in c for r in table.values() for c in r)


def _fake_state(dama_rem: float, one: float, ready: bool) -> dict:
    return {"dama_yaku": dama_rem > 0, "wait": 4, "dama_mangan": False, "turn": 6,
            "dama_rem": dama_rem, "dama_one_han": one, "fever_ready": ready}


def test_p0_interval_is_the_bonferroni_width():
    # 作った 4 局面 × 2 回：R・D1・D2 の fever_score を決めて、_p0 の区間が 95% の区間の幅 × Z_P0 / 1.96 で、真ん中が同じこと
    st = [_fake_state(0, 0, False), _fake_state(4, 3, True), _fake_state(4, 1, False), _fake_state(6, 3, True)]
    rng = np.random.default_rng(0)
    results = {}
    for si in range(len(st)):
        for v in rb.VARIANTS:
            for r in range(2):
                fs = float(rng.normal())
                results[(si, v, r)] = {"fever_score": fs, "delta": fs * 20, "hora": 0, "tsumo": 0, "deal_in": 0,
                                       "reward_1b": 0.0, "hora_points": None, "riichi": 0}
    t = rb.summarize(st, results, 2, fever=True)
    for other in ("D1", "D2"):
        m, lo, hi = t["all=all"][f"fever_score_R-{other}"]
        m2, lo2, hi2 = t["all=all"][f"fever_score_R-{other}_p0"]
        assert np.isfinite(hi - lo) and m == m2 and (hi2 - lo2) == pytest.approx((hi - lo) * rb.Z_P0 / 1.96)
    # 分け方：待ちの残り 0 は役なし、1 翻の待ちが半分以上なら 1 翻、ほかは 2 翻以上
    assert t["dama_han=no_yaku"]["states"] == 1 and t["dama_han=one_han"]["states"] == 2 and t["dama_han=two_plus"]["states"] == 1
    assert t["fever=fever_ready"]["states"] == 2 and t["fever×dama_han=fever_ready|one_han"]["states"] == 2
    assert t["fever×dama_han=no_fever|two_plus"]["states"] == 1
    # 天鳳の形（fever=False）には fever_score の欄も分け方もない
    t0 = rb.summarize(st, results, 2)
    assert not any("fever_score" in c for r in t0.values() for c in r) and not any(k.startswith("dama_han=") for k in t0)
