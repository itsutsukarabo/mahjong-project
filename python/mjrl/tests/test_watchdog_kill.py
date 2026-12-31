"""watchdog の kill_tree（SESSION_RULES 8 版 §6、オーナー 2027-01-01）：taskkill /T を使わず、tools/launch_hidden.py --stop と同じ止め方で木ごと止める。
- 子（uv の python.exe の形：子がさらに python.exe を起こす）と孫が両方止まり、taskkill の呼び出しに /T がない
- 記録の作られた時刻が合わなければ（PID の使い回しの形）止めない"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

from mjrl import watchdog as wd

pytestmark = pytest.mark.skipif(os.name != "nt", reason="Windows の止め方（launch_hidden）")

# 孫の python を起こし、孫の PID を書いてから待つ子
CHILD = """
import subprocess, sys, time, pathlib
g = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"])
pathlib.Path(sys.argv[1]).write_text(str(g.pid))
time.sleep(120)
"""


def _start(tmp_path: Path) -> tuple[wd.Child, int]:
    log = wd.Log(tmp_path / "events.jsonl")
    c = wd.Child("train", tmp_path, log)
    gp = tmp_path / "grandchild.pid"
    c.start(["-c", CHILD, str(gp)])
    for _ in range(200):
        if gp.exists() and gp.read_text().strip():
            break
        time.sleep(0.05)
    return c, int(gp.read_text())


def _alive(pid: int) -> bool:
    return wd.launch_hidden().created_at(pid) is not None


def test_kill_tree_stops_child_and_grandchild_without_slash_t(tmp_path, monkeypatch):
    c, g = _start(tmp_path)
    assert _alive(c.p.pid) and _alive(g)
    calls: list[list[str]] = []
    real = subprocess.run

    def run(args, *a, **k):
        if isinstance(args, (list, tuple)) and args and str(args[0]).lower().startswith("taskkill"):
            calls.append([str(x) for x in args])
        return real(args, *a, **k)

    monkeypatch.setattr(subprocess, "run", run)
    wd.kill_tree(c)
    for _ in range(50):
        if not _alive(c.p.pid) and not _alive(g):
            break
        time.sleep(0.1)
    assert not _alive(c.p.pid) and not _alive(g)
    assert calls, "taskkill が呼ばれていない"
    assert all("/T" not in x and "/t" not in x for x in calls), calls
    ev = [json.loads(x) for x in (tmp_path / "events.jsonl").read_text(encoding="utf-8").splitlines()]
    k = [e for e in ev if e.get("event") == "kill_tree"]
    assert k and k[-1]["ok"] is True, k


def test_kill_tree_refuses_when_created_time_does_not_match(tmp_path):
    c, g = _start(tmp_path)
    try:
        rec = json.loads(c.pids_file.read_text(encoding="utf-8").splitlines()[-1])
        with open(c.pids_file, "a", encoding="utf-8") as f:
            f.write(json.dumps({**rec, "created": rec["created"] - 100}) + "\n")
        wd.kill_tree(c)
        assert _alive(c.p.pid) and _alive(g)
        ev = [json.loads(x) for x in (tmp_path / "events.jsonl").read_text(encoding="utf-8").splitlines()]
        assert [e for e in ev if e.get("event") == "kill_tree"][-1]["ok"] is False
    finally:
        with open(c.pids_file, "a", encoding="utf-8") as f:
            f.write(json.dumps(rec) + "\n")
        wd.kill_tree(c)
        assert not _alive(c.p.pid) and not _alive(g)
