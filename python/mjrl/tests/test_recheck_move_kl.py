"""§11.5 の (A) の (c)（オーナー 2026-12-14、D-145）：recheck.log_move_kl なら、更新ごとに recheck の判断の行と PPO の行の方策の動き
（学ぶ前と後の KL）とその比を stats に記録する（見張りだけ）。既定では測らない。あわせて、target_center = "now" ＋ weight_once の学習が回ること"""

from __future__ import annotations

import json

import torch
from test_learning_checks import tiny
from test_mjrl import run_updates

from mjrl.recheck_train import move_kl


def test_move_kl_is_zero_for_the_same_policy_and_positive_otherwise():
    lp = torch.log_softmax(torch.tensor([[1.0, 0.0, float("-inf")], [0.5, 0.2, 0.1]]), -1)
    assert move_kl(lp, lp) == 0.0
    lq = torch.log_softmax(torch.tensor([[0.0, 1.0, float("-inf")], [0.5, 0.2, 0.1]]), -1)
    assert move_kl(lp, lq) > 0


def _train(tmp_path, **over):
    cfg = tiny(recheck__enabled=True, recheck__frac=0.05, recheck__reps=2, recheck__max_per_step=2, recheck__spread=True, samples__every=0,
               ppo__minibatch=64, recheck__rows_per_minibatch=3, **over)
    run_updates(tmp_path, cfg, 4)
    return [json.loads(x) for x in (tmp_path / "stats.jsonl").read_text(encoding="utf-8").splitlines()]


def test_stats_have_the_move_only_when_asked(tmp_path):
    st = _train(tmp_path / "off")
    assert not any("recheck_move_kl" in s["train"] for s in st)
    st = _train(tmp_path / "on", recheck__log_move_kl=True, recheck__weight_once=True, recheck__target_center="now",
                recheck__target_form="shrink_linear", recheck__target_floor=0.05, recheck__target_floor_split=True, recheck__target_floor_t=True)
    rows = [s["train"] for s in st if s["train"].get("recheck_rows")]
    assert rows, "recheck の行のある更新がある"
    for t in rows:
        assert t["recheck_move_kl"] >= 0 and t["ppo_rows_move_kl"] >= 0
        assert t["recheck_move_kl_ratio"] is None or t["recheck_move_kl_ratio"] >= 0
