"""stream_gen stop（SESSION_RULES 8 版 §6、オーナー 2027-01-01）：taskkill /T を使わず、tools/launch_hidden.py --stop と同じ止め方で
見張り役と子を止める。pids.json に作られた時刻がない（直しの前に起動した）ときは止めない"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

from mjrl import stream_gen
from mjrl.watchdog import launch_hidden

pytestmark = pytest.mark.skipif(os.name != "nt", reason="Windows の止め方（launch_hidden）")

# 見張り役の代わり：子（サーバー本体の代わり）を起こし、子の PID を書いて待つ
SUPERVISOR = """
import subprocess, sys, time, pathlib
c = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"])
pathlib.Path(sys.argv[1]).write_text(str(c.pid))
time.sleep(120)
"""


def _start(tmp_path: Path, with_created: bool) -> tuple[int, int]:
    lh = launch_hidden()
    cp = tmp_path / "child.pid"
    s = subprocess.Popen([sys.executable, "-c", SUPERVISOR, str(cp)])
    for _ in range(200):
        if cp.exists() and cp.read_text().strip():
            break
        time.sleep(0.05)
    c = int(cp.read_text())
    rec = {"supervisor": s.pid, "child": c, "started_at": "t", "port": 0}
    if with_created:
        rec |= {"supervisor_created": lh.created_at(s.pid), "child_created": lh.created_at(c)}
    (tmp_path / "pids.json").write_text(json.dumps(rec), encoding="utf-8")
    return s.pid, c


def _alive(pid: int) -> bool:
    return launch_hidden().created_at(pid) is not None


def test_stop_stops_supervisor_and_child_without_slash_t(tmp_path, monkeypatch):
    s, c = _start(tmp_path, True)
    calls: list[list[str]] = []
    real = subprocess.run

    def run(args, *a, **k):
        if isinstance(args, (list, tuple)) and args and str(args[0]).lower().startswith("taskkill"):
            calls.append([str(x) for x in args])
        return real(args, *a, **k)

    monkeypatch.setattr(subprocess, "run", run)
    assert stream_gen.stop_cmd(argparse.Namespace(out=str(tmp_path))) is True
    for _ in range(50):
        if not _alive(s) and not _alive(c):
            break
        time.sleep(0.1)
    assert not _alive(s) and not _alive(c)
    assert calls and all("/T" not in x and "/t" not in x for x in calls), calls
    assert not (tmp_path / "pids.json").exists()


def test_stop_refuses_without_created_time(tmp_path):
    s, c = _start(tmp_path, False)
    lh = launch_hidden()
    try:
        assert stream_gen.stop_cmd(argparse.Namespace(out=str(tmp_path))) is False
        assert _alive(s) and _alive(c)
        assert (tmp_path / "pids.json").exists()
    finally:
        f = tmp_path / "cleanup.jsonl"
        f.write_text(json.dumps({"name": "s", "pid": s, "created": lh.created_at(s), "at": "t"}) + "\n", encoding="utf-8")
        assert lh.stop("s", f)[0]
        for _ in range(50):
            if not _alive(s) and not _alive(c):
                break
            time.sleep(0.1)
        assert not _alive(s) and not _alive(c)
