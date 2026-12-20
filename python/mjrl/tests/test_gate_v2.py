"""新①・新② の門（CURRICULUM_V2 §9.3・§9.4、オーナー 2026-12-18・12-19）：過去の自分（前の最良）と比べ、gate_streak 回続けて勝てず、
最短の更新が済んだら reached。gate のある行の became_best は gate.won。RuleBot の門は使わない"""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from mjrl.evaluate import EXTREME, GATE_METRIC, Evaluator, gate_of, gate_streak
from mjrl.stats import JsonlLog, read_jsonl


def test_metric_per_stage_follows_section_9_3():
    # f1：フィーバーの①（CURRICULUM_V2 §17.2、オーナー 2026-12-21）
    assert GATE_METRIC == {"1a": "hora_rate", "1b": "reward_1b", "f1": "fever_reward"}


def test_gate_of():
    res = {"u25": {"metrics": {"hora_rate": {"diff": 0.02, "ci95": [0.005, 0.035]}}}}
    g = gate_of("u25", "hora_rate", res)
    assert g == {"kind": "vs_past_best", "metric": "hora_rate", "best": "u25", "diff": 0.02, "ci95": [0.005, 0.035], "won": True}
    res["u25"]["metrics"]["hora_rate"]["ci95"] = [-0.001, 0.04]
    assert gate_of("u25", "hora_rate", res)["won"] is False
    # 段の始め（前の最良がない）は出発点として置く
    assert gate_of(None, "hora_rate", {}) == {"kind": "vs_past_best", "metric": "hora_rate", "best": None, "diff": None, "ci95": None, "won": True}


def test_streak_counts_only_trailing_losses_of_gate_rows():
    w = {"gate": {"won": True}}
    lo = {"gate": {"won": False}}
    assert gate_streak([]) == 0
    assert gate_streak([w, lo, lo]) == 2
    assert gate_streak([lo, lo, w]) == 0
    assert gate_streak([w, lo, {"became_best": False}, lo]) == 2  # gate のない行（旧）は数えない


@pytest.mark.parametrize("streak,update,min_upd,reached", [
    (3, 175, 100, True),
    (2, 175, 100, False),
    (3, 75, 100, False),   # 最短の更新が済んでいない
    (4, 200, 200, True),
])
def test_curriculum_reached_by_the_gate_only(tmp_path, streak, update, min_upd, reached):
    hist = [{"update": 0, "best_before": None, "gate": {"won": True}, "became_best": True}] + [{"update": 25 * (i + 1), "best_before": "u0", "gate": {"won": False}, "became_best": False} for i in range(streak)]
    (tmp_path / "eval.jsonl").write_text("".join(json.dumps(h) + "\n" for h in hist), encoding="utf-8")
    m = {k: {"a": (lo + hi) / 2, "b": (lo + hi) / 2, "ci95": [-1.0, 1.0]} for k, (lo, hi) in EXTREME.items()}
    # RuleBot に大きく負けていても門には関係ない
    m["hora_rate"] = {"a": 0.1, "b": 0.3, "diff": -0.2, "ci95": [-0.25, -0.15]}
    fake = SimpleNamespace(cfg=SimpleNamespace(reward=SimpleNamespace(stage="1a", stage_name="新①"),
                                               eval=SimpleNamespace(stop_training_on_gate=False, gate="vs_past_best", gate_streak=3,
                                                                    gate_min_updates=min_upd)),
                           run=tmp_path, cur_log=JsonlLog(tmp_path / "curriculum.jsonl"))
    Evaluator.curriculum(fake, {"update": update, "candidate": f"u{update}", "results": {"rulebot": {"metrics": m}}})
    row = read_jsonl(tmp_path / "curriculum.jsonl")[-1]
    assert row["reached"] is reached and row["target"] == "1b" and row["stage_name"] == "新①"
    assert row["conditions"]["no_win_streak"] == streak and row["conditions"]["min_updates_done"] is (update >= min_upd)


def test_evaluator_writes_the_gate_and_replaces_the_best_only_on_a_win(tmp_path):
    """小さな学習で評価を 2 回：1 回目（u0）は出発点、2 回目は前の最良（u0）と比べた gate を書き、became_best が gate.won と同じ"""
    from test_mjrl import run_updates

    from mjrl.config import load
    from test_obs_v3_model import CONFIGS

    cfg = load(CONFIGS / "tiny-test.toml")
    cfg.reward.stage_name = "新①"
    cfg.eval.gate, cfg.eval.gate_min_updates, cfg.eval.every = "vs_past_best", 4, 2
    cfg.eval.modes = ("sample",)
    run_updates(tmp_path / "r", cfg, 2)
    ev = Evaluator(tmp_path / "r", walls=2)
    rows = [ev.evaluate(p) for p in ev.pending()]
    rows = [r for r in rows if r is not None]
    assert len(rows) == 2
    g0, g1 = rows[0]["gate"], rows[1]["gate"]
    assert g0["best"] is None and g0["won"] is True and rows[0]["became_best"] is True
    assert g1["best"] == rows[0]["candidate"] and g1["metric"] == "hora_rate" and len(g1["ci95"]) == 2
    assert rows[1]["became_best"] is g1["won"] and rows[1]["stage_name"] == "新①"
    best = json.loads((tmp_path / "r" / "best.json").read_text(encoding="utf-8"))
    assert best["name"] == (rows[1]["candidate"] if g1["won"] else rows[0]["candidate"])
    cur = read_jsonl(tmp_path / "r" / "curriculum.jsonl")
    assert cur[-1]["conditions"]["no_win_streak"] == (0 if g1["won"] else 1) and cur[-1]["conditions"]["min_updates_done"] is False
    assert cur[-1]["reached"] is False and cur[-1]["stage_name"] == "新①"
