"""評価を立ち上げ直すのをやめた時に、学習も止める（オーナー 2026-12-25）。
runs/fever2_trial で評価が u25 の柱 1 で 4 回落ちて立ち上げ直しをやめた後、学習だけが評価なしで u71 まで進んだ。
見張り役（mjrl.watchdog）は、学習と同じ数え方（--crash-window-min の中で --max-crashes を超えて落ちた）で評価をやめた時、
STOP（書き出し "watchdog_eval_stopwatch: "、学習の stop_reason_of では stop_rule）を書き、学習はチェックポイントを書いて終わる"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

from mjrl.train import stop_reason_of

CONFIGS = Path(__file__).resolve().parents[1] / "configs"


def _run(tmp_path: Path, *extra: str) -> tuple[Path, subprocess.CompletedProcess]:
    run = tmp_path / "r"
    # 評価だけが必ず落ちる設定：柱の形で最初の採用（p1_start）がない → 最初の評価（u2）で ValueError
    r = subprocess.run([sys.executable, "-m", "mjrl.watchdog", "--config", str(CONFIGS / "tiny-test.toml"), "--run-dir", str(run),
                        "--hours", "0.25", "--max-crashes", "1", "--restart-delay", "1", "--set", 'eval.scheme="pillars"',
                        "--set", 'eval.gate=""', *extra],
                       capture_output=True, text=True, timeout=900, env={**os.environ, "CUDA_VISIBLE_DEVICES": "-1"})
    return run, r


def _events(run: Path) -> list[dict]:
    return [json.loads(x) for x in (run / "watchdog.jsonl").read_text(encoding="utf-8").splitlines()]


def test_eval_give_up_writes_stop_and_ends_the_training(tmp_path):
    run, r = _run(tmp_path)
    ev = _events(run)
    kinds = [e["event"] for e in ev]
    assert kinds.count("restart") == 1, kinds  # 1 回は立ち上げ直し、2 回目の落ちで（--max-crashes 1 を超えて）やめる
    give = next(e for e in ev if e["event"] == "give_up")
    assert give["proc"] == "eval" and give["crashes_in_window"] == 2 and give["window_min"] == 30.0
    assert "stop_training" in kinds and kinds.index("stop_training") > kinds.index("give_up")
    text = (run / "STOP").read_text(encoding="utf-8")
    assert text.startswith("watchdog_eval_stopwatch: ") and stop_reason_of(text) == "stop_rule"
    assert json.loads(text.split(": ", 1)[1])["reason"].startswith("ValueError: eval.scheme = 'pillars'")
    # 学習は落ちずに STOP で終わる（再開しない）。見張り役は eval_gave_up で終わる（終了コード 1）
    assert "train_finished" in kinds and not any(e["event"] == "restart" and e["proc"] == "train" for e in ev)
    assert ev[-1]["event"] == "watchdog_end" and ev[-1]["status"] == "eval_gave_up" and r.returncode == 1
    stop = [json.loads(x) for x in (run / "events.jsonl").read_text(encoding="utf-8").splitlines() if '"stop"' in x][-1]
    assert stop["by"] == "STOP" and stop["reason"] == "stop_rule"
    # 時間（--hours 0.25 ＝ 15 分）より前に終わる
    start = next(e for e in ev if e["event"] == "watchdog_start")
    assert ev[-1]["time"] - start["time"] < 0.25 * 3600 - 60


def test_eval_give_up_continue_keeps_the_old_behaviour(tmp_path):
    """--eval-give-up continue：前の形（評価なしで学習を続ける）。STOP は書かない"""
    run, r = _run(tmp_path, "--eval-give-up", "continue", "--set", "stop_at_update=6")
    ev = _events(run)
    kinds = [e["event"] for e in ev]
    assert "give_up" in kinds and "stop_training" not in kinds and not (run / "STOP").exists()
    assert ev[-1]["status"] == "done" and r.returncode == 0
