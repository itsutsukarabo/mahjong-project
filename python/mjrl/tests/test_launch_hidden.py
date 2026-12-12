"""tools/launch_hidden.py：長い処理を端末のタブに残らない形で起動する（2026-12-12、PC の再起動の後にタブの復元で調べが勝手に起き直した件）"""

from __future__ import annotations

import importlib.util
import json
import sys
import time
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location("launch_hidden", Path(__file__).resolve().parents[3] / "tools" / "launch_hidden.py")
lh = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lh)

# 子と孫のコンソールの窓（なければ 0）と、孫が子と同じコンソールにいるかを書き出す
CHILD = """
import ctypes, json, subprocess, sys
k = ctypes.windll.kernel32
g = subprocess.run([sys.executable, "-c", "import ctypes;print(ctypes.windll.kernel32.GetConsoleWindow())"], capture_output=True, text=True)
print(json.dumps({"child": k.GetConsoleWindow(), "grandchild": int(g.stdout), "cp": k.GetConsoleCP()}), flush=True)
import time; time.sleep(2)
"""


def test_detached_is_not_used():
    """DETACHED_PROCESS と一緒だと CREATE_NO_WINDOW は無視される"""
    assert lh.FLAGS & lh.CREATE_NO_WINDOW
    assert not lh.FLAGS & lh.DETACHED_PROCESS


@pytest.mark.skipif(sys.platform != "win32", reason="Windows のプロセスの起動")
def test_launch_has_no_console_window_and_is_recorded(tmp_path):
    pids = tmp_path / "pids.jsonl"
    rec = lh.launch("t", [sys.executable, "-c", CHILD], tmp_path / "logs" / "t", pids, cwd=tmp_path, cpu=True)
    assert json.loads(pids.read_text(encoding="utf-8")) == rec
    assert lh.same_process(rec)
    # 同じ PID でも、作られた時刻が違えば別のプロセス（再起動の後の古い記録）
    assert not lh.same_process({**rec, "created": rec["created"] - 100})
    assert not lh.same_process({**rec, "created": None})
    out = tmp_path / "logs" / "t.out.log"
    end = time.time() + 60
    while time.time() < end and not (out.read_text() and not lh.same_process(rec)):
        time.sleep(0.2)
    got = json.loads(out.read_text())
    assert got["child"] == 0 and got["grandchild"] == 0
    assert got["cp"] != 0  # コンソールそのものはある（孫が新しく開かずに引き継ぐ）
    assert not lh.same_process(rec)  # 終わったプロセス
