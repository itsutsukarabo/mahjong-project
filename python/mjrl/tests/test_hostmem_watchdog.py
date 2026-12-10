"""PC 本体のメモリ（mjrl.hostmem）と、見張り役が空きの少ないときに学習を止めること（2026-12-10、D-145）"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from mjrl.hostmem import free_gb, process_gb

CONFIGS = Path(__file__).resolve().parents[1] / "configs"


def test_free_and_process_memory_are_plausible():
    f = free_gb()
    p = process_gb()
    assert 0 < f < 4096
    assert 0 < p["rss"] <= p["peak"] < 4096


def test_watchdog_stops_training_when_free_memory_is_below_the_limit(tmp_path):
    """空きの下限を PC のメモリより大きくすると、学習を落として low_memory で終わる（再開しない）"""
    run = tmp_path / "r"
    r = subprocess.run([sys.executable, "-m", "mjrl.watchdog", "--config", str(CONFIGS / "tiny-test.toml"), "--run-dir", str(run),
                        "--hours", "0.05", "--no-eval", "--min-free-gb", "100000"], capture_output=True, text=True, timeout=300)
    assert r.returncode == 1
    ev = [json.loads(x) for x in (run / "watchdog.jsonl").read_text(encoding="utf-8").splitlines()]
    kinds = [e["event"] for e in ev]
    assert "low_memory" in kinds and "restart" not in kinds
    assert ev[-1]["event"] == "watchdog_end" and ev[-1]["status"] == "low_memory"
    low = next(e for e in ev if e["event"] == "low_memory")
    assert low["free_gb"] < low["min_free_gb"] == 100000
