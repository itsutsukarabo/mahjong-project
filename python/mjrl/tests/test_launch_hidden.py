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


@pytest.mark.skipif(sys.platform != "win32", reason="Windows のプロセスの停止")
def test_stop_needs_a_matching_record(tmp_path):
    """照合が通らないときは何も止めない。通れば子も含めて止める（2026-12-17、照合なしで画面のサーバーを止めた件）"""
    pids = tmp_path / "pids.jsonl"
    child = "import subprocess, sys; p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)']); print(p.pid, flush=True); p.wait()"
    rec = lh.launch("s", [sys.executable, "-c", child], tmp_path / "s", pids, cwd=tmp_path, cpu=True)
    try:
        out = tmp_path / "s.out.log"
        end = time.time() + 60
        while time.time() < end and not out.read_text().strip():
            time.sleep(0.1)
        kid = int(out.read_text())
        assert not lh.stop("ほか", pids)[0]
        old = tmp_path / "old.jsonl"
        old.write_text(json.dumps({**rec, "created": rec["created"] - 100}) + "\n", encoding="utf-8")
        assert not lh.stop("s", old)[0]
        assert lh.same_process(rec)  # 照合が通らない間は生きている
        assert lh.stop("s", pids)[0]
        assert not lh.same_process(rec)
        assert lh.created_at(kid) is None
        assert not lh.stop("s", pids)[0]  # もういない
    finally:
        if lh.same_process(rec):
            lh.stop("s", pids)


# 木のたどり方（2026-12-28 19:13 の件：根が終わった後、その PID が古いプロセスの親の番号と重なり、親の番号でたどって系のプロセスを Idle にした）

def _fake(created_map):
    return lambda pid: created_map.get(pid)


def test_tree_skips_children_older_than_the_parent():
    rec = {"pid": 100, "created": 1000.0, "at": "t"}
    procs = [(100, 4, "python.exe"), (101, 100, "python.exe"), (102, 101, "conhost.exe"), (200, 100, "csrss.exe"), (201, 200, "svchost.exe")]
    t, why = lh.tree(rec, procs, _fake({100: 1000.0, 101: 1001.0, 102: 1002.0, 200: 500.0, 201: 501.0}))
    assert why == "ok" and [x[0] for x in t] == [100, 101, 102]
    calls = []
    ok, _ = lh.set_priority(rec, "idle", procs=procs, created=_fake({100: 1000.0, 101: 1001.0, 102: 1002.0, 200: 500.0, 201: 501.0}),
                            setter=lambda pid, c: calls.append(pid) or True)
    assert ok and calls == [100, 101, 102]


@pytest.mark.parametrize("now", [None, 2000.0])
def test_nothing_changes_when_the_root_is_gone_or_reused(now):
    """根が終わった（None）・同じ PID の別のプロセス（作られた時刻が違う）なら、何も変えない。古い子（csrss）もたどらない"""
    rec = {"pid": 100, "created": 1000.0, "at": "t"}
    procs = [(100, 4, "searchhost.exe"), (200, 100, "csrss.exe")] if now else [(200, 100, "csrss.exe")]
    calls = []
    ok, msg = lh.set_priority(rec, "idle", procs=procs, created=_fake({100: now, 200: 500.0}), setter=lambda pid, c: calls.append(pid) or True)
    assert not ok and calls == [] and "変えていない" in msg


def test_nothing_changes_when_a_foreign_name_is_in_the_tree():
    rec = {"pid": 100, "created": 1000.0, "at": "t"}
    procs = [(100, 4, "python.exe"), (101, 100, "searchhost.exe")]
    calls = []
    ok, msg = lh.set_priority(rec, "idle", procs=procs, created=_fake({100: 1000.0, 101: 1001.0}), setter=lambda pid, c: calls.append(pid) or True)
    assert not ok and calls == [] and "searchhost.exe" in msg
    ok, _ = lh.set_priority(rec, "idle", allow=lh.ALLOWED_NAMES | {"searchhost.exe"}, procs=procs, created=_fake({100: 1000.0, 101: 1001.0}),
                            setter=lambda pid, c: calls.append(pid) or True)
    assert ok and calls == [100, 101]


def _prio(pid):
    import ctypes

    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.OpenProcess.restype = ctypes.c_void_p
    k.GetPriorityClass.argtypes = [ctypes.c_void_p]
    k.CloseHandle.argtypes = [ctypes.c_void_p]
    h = k.OpenProcess(0x1000, False, pid)
    try:
        return k.GetPriorityClass(h)
    finally:
        k.CloseHandle(h)


@pytest.mark.skipif(sys.platform != "win32", reason="Windows のプロセス")
def test_a_reused_pid_of_another_live_process_is_not_touched(tmp_path):
    """根が終わった後、記録の PID に同じ番号の別のプロセスがいる形をわざと作る（終わった根の記録に、生きている別のプロセスの PID を入れる）。
    優先度も変えず、止めもしない。照合が通る本物の木は、根も子も変わる"""
    import subprocess

    pids = tmp_path / "pids.jsonl"
    gone = lh.launch("gone", [sys.executable, "-c", "pass"], tmp_path / "g", pids, cwd=tmp_path, cpu=True)
    end = time.time() + 30
    while time.time() < end and lh.same_process(gone):
        time.sleep(0.1)
    assert not lh.same_process(gone)
    other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    try:
        before = _prio(other.pid)
        fake = {**gone, "name": "reused", "pid": other.pid}  # 作られた時刻は終わった根のまま
        pids.write_text(pids.read_text(encoding="utf-8") + json.dumps(fake) + "\n", encoding="utf-8")
        ok, msg = lh.set_priority(lh.latest("reused", pids), "idle")
        assert not ok and "変えていない" in msg and _prio(other.pid) == before
        assert not lh.stop("reused", pids)[0] and other.poll() is None
    finally:
        other.kill()
    child = "import subprocess, sys; p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)']); print(p.pid, flush=True); p.wait()"
    rec = lh.launch("live", [sys.executable, "-c", child], tmp_path / "l", pids, cwd=tmp_path, cpu=True)
    try:
        out = tmp_path / "l.out.log"
        end = time.time() + 60
        while time.time() < end and not out.read_text().strip():
            time.sleep(0.1)
        kid = int(out.read_text())
        ok, msg = lh.set_priority(lh.latest("live", pids), "idle")
        assert ok, msg
        assert _prio(rec["pid"]) == 0x40 and _prio(kid) == 0x40
    finally:
        assert lh.stop("live", pids)[0]
        assert lh.created_at(kid) is None


@pytest.mark.skipif(sys.platform != "win32", reason="Windows のプロセス")
def test_stop_also_stops_children_born_while_stopping(tmp_path):
    """子が終わるたびに次の子を起こす親（測りの台本の形）を止めても、何も残らない（2026-12-28 20:28、葉から止めて親が次の子を起こした件）"""
    mark = f"lh_respawn_{time.time_ns()}"
    loop = ("import subprocess, sys\n"
            f"while True: subprocess.run([sys.executable, '-c', 'import time; time.sleep(60)', '{mark}'])\n")
    pids = tmp_path / "pids.jsonl"
    rec = lh.launch("loop", [sys.executable, "-c", loop], tmp_path / "loop", pids, cwd=tmp_path, cpu=True)
    end = time.time() + 30
    while time.time() < end and not any(nm == "python.exe" and pp != rec["pid"] for _, pp, nm in lh.processes() if pp in {rec["pid"]}):
        time.sleep(0.1)
    time.sleep(2)
    ok, msg = lh.stop("loop", pids)
    assert ok, msg
    time.sleep(2)
    import subprocess

    left = subprocess.run(["powershell", "-NoProfile", "-Command",
                           f"(Get-CimInstance Win32_Process | Where-Object {{ $_.CommandLine -match '{mark}' }}).Count"],
                          capture_output=True, text=True).stdout.strip()
    assert left in ("", "0"), left


# launch_hidden の python と同じく、起動して記録したらすぐ終わる親（tools/launch_hidden.py の main と同じ形で launch を呼ぶ）
LAUNCHER = """
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("lh", sys.argv[1]); lh = importlib.util.module_from_spec(spec); spec.loader.exec_module(lh)
from pathlib import Path
d = Path(sys.argv[2])
rec = lh.launch("root", [sys.executable, "-c", "import time; time.sleep(60)"], d / "root", d / "pids.jsonl", cwd=d, cpu=True,
                hold_parent=sys.argv[3] == "1")
print(json.dumps(rec))
"""


def _launch_from_short_parent(tmp_path, hold: bool) -> dict:
    import gc
    import subprocess

    r = subprocess.run([sys.executable, "-c", LAUNCHER, spec.origin, str(tmp_path), "1" if hold else "0"], capture_output=True, text=True, check=True)
    del r
    gc.collect()  # この試しの側の、親へのハンドル（Popen）を閉じる
    return lh.latest("root", tmp_path / "pids.jsonl")


@pytest.mark.skipif(sys.platform != "win32", reason="Windows のプロセスの入れ物")
def test_the_parent_pid_of_the_root_is_kept_after_the_launcher_ends(tmp_path):
    """2026-12-30（12/29 06:06 の件）：すぐ終わる親の PID が使い回されると、その番号を親の番号でたどる止め方で根が巻き込まれる。
    根が親を指す継がれるハンドルを持つので、親が終わった後も入れ物が残り（作られた時刻が記録と合う）、番号は使い回されない。根が終わると入れ物も消える"""
    rec = _launch_from_short_parent(tmp_path, hold=True)
    try:
        assert rec["parent_held"] is True and rec["parent"] != rec["pid"]
        assert lh.same_process(rec)
        time.sleep(1)
        got = lh.object_created(rec["parent"])
        assert got is not None, "根の親の入れ物が残っていない（番号が空いた）"
        created, alive = got
        assert not alive  # 親（launch_hidden の python）は終わっている
        assert abs(created - rec["parent_created"]) < 0.01  # 同じ入れ物（使い回されていない）
        assert lh.created_at(rec["parent"]) is None  # 生きているプロセスとしてはいない
    finally:
        assert lh.stop("root", tmp_path / "pids.jsonl")[0]
    end = time.time() + 10
    while time.time() < end and lh.object_created(rec["parent"]) is not None and abs(lh.object_created(rec["parent"])[0] - rec["parent_created"]) < 0.01:
        time.sleep(0.1)
    got = lh.object_created(rec["parent"])
    assert got is None or abs(got[0] - rec["parent_created"]) >= 0.01  # 入れ物を残していたのは根のハンドルだけ


@pytest.mark.skipif(sys.platform != "win32", reason="Windows のプロセスの入れ物")
def test_without_the_handle_the_parent_pid_is_freed(tmp_path):
    """ハンドルを継がせない前の形では、親が終わると入れ物が消え、番号が空く（上のテストの確かめが、この形では落ちる）"""
    rec = _launch_from_short_parent(tmp_path, hold=False)
    try:
        assert rec["parent_held"] is False
        end = time.time() + 10
        while time.time() < end and (g := lh.object_created(rec["parent"])) is not None and abs(g[0] - rec["parent_created"]) < 0.01:
            time.sleep(0.1)
        g = lh.object_created(rec["parent"])
        assert g is None or abs(g[0] - rec["parent_created"]) >= 0.01
    finally:
        assert lh.stop("root", tmp_path / "pids.jsonl")[0]
