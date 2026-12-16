"""tools/stream_guard.py：空きが足りないとき配信のサーバーだけを止め、十分に戻ったら起動し直す（オーナー 2026-12-17）"""

from __future__ import annotations

import importlib.util
import json
import socket
import subprocess
import sys
import time
from pathlib import Path

import pytest

TOOL = Path(__file__).resolve().parents[3] / "tools" / "stream_guard.py"
spec = importlib.util.spec_from_file_location("stream_guard", TOOL)
sg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sg)


class World:
    """見せかけのプロセス：start のたびに新しい PID"""

    def __init__(self, running=True):
        self.n, self.live, self.killed, self.said, self.used = 0, set(), [], [], False
        rec = self.start() if running else None
        self.g = sg.Guard(self.start, lambda r: r["pid"] in self.live, self.kill, lambda: self.used, self.said.append, rec, 10, 18, 300)

    def start(self):
        self.n += 1
        self.live.add(self.n)
        return {"pid": self.n, "at": "t"}

    def kill(self, rec):
        self.live.discard(rec["pid"])
        self.killed.append(rec["pid"])
        return True


def test_stops_below_the_line_and_restarts_only_after_memory_stays_back():
    w = World()
    assert w.g.step(9.0, 0) and w.live == {1}  # 1 回だけの落ち込みでは止めない
    assert w.g.step(11.0, 3) and w.g.step(9.0, 6) and w.live == {1}
    assert w.g.step(9.0, 9) and w.killed == [1] and not w.live
    w.g.step(17.9, 12)  # 止める線より上でも、戻りの線より下では起動しない
    w.g.step(17.9, 1000)
    w.g.step(19.0, 1003)
    w.g.step(19.0, 1300)
    assert not w.live
    w.g.step(17.0, 1301)  # 途中で割れたら数え直し
    w.g.step(19.0, 1302)
    w.g.step(19.0, 1601)
    assert not w.live
    w.g.step(19.0, 1602)
    assert w.live == {2} and w.g.rec["pid"] == 2
    w.g.step(9.0, 1605)
    w.g.step(9.0, 1608)
    assert w.killed == [1, 2]  # 起動し直したものも同じように守る


def test_a_server_stopped_by_someone_else_is_not_restarted():
    w = World()
    w.live.clear()
    assert not w.g.step(30.0, 0) and w.n == 1 and w.killed == []


def test_a_port_used_by_another_process_is_left_alone():
    w = World(running=False)
    w.g.since, w.used = float("-inf"), True
    assert w.g.step(30.0, 0) and w.g.step(30.0, 3)
    assert w.n == 0 and w.killed == [] and len(w.said) == 1
    w.used = False
    assert w.g.step(30.0, 6) and w.live == {1}


def test_the_restart_line_must_be_above_the_stop_line():
    with pytest.raises(ValueError):
        sg.Guard(None, None, None, None, None, None, 10, 10)


def test_port_is_read_from_the_command():
    assert sg.port_of(["x", "--port", "8793"]) == 8793 and sg.port_of(["x"]) is None
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        s.listen()
        p = s.getsockname()[1]
        assert sg.port_used(p)
    assert not sg.port_used(p) and not sg.port_used(None)


@pytest.mark.skipif(sys.platform != "win32", reason="Windows のプロセスの起動")
def test_real_processes_are_stopped_restarted_and_recorded(tmp_path):
    """本物のプロセス：止めるのは自分の記録の木だけ、起動し直しは新しい PID と時刻で記録、ほかのプロセスは残る"""
    pids, cmd = tmp_path / "pids.jsonl", [sys.executable, "-c", "import time; time.sleep(120)"]
    start = lambda: sg.launch("s", cmd, tmp_path / "s", pids, tmp_path, cpu=True)  # noqa: E731
    other = subprocess.Popen(cmd, creationflags=sg.CREATE_NO_WINDOW)
    g = sg.Guard(start, sg.same_process, sg.kill_tree, lambda: False, print, start(), 10, 18, 0)
    try:
        first = g.rec
        g.step(5.0, 0)
        g.step(5.0, 3)
        assert g.rec is None and not sg.same_process(first)
        g.step(20.0, 6)
        assert g.rec["pid"] != first["pid"] and sg.same_process(g.rec)
        assert [json.loads(x) for x in pids.read_text(encoding="utf-8").splitlines()] == [first, g.rec] and sg.last_record(pids, "s") == g.rec
        # PID が同じでも作られた時刻が違えば触らない
        assert sg.kill_tree({**g.rec, "created": g.rec["created"] - 100}) and sg.same_process(g.rec)
        assert other.poll() is None
        assert sg.free_gb() > 0
    finally:
        other.kill()
        if g.rec:
            sg.kill_tree(g.rec)
        time.sleep(0.2)
