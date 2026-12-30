"""mjrl.deathwatch：PID の照合（オーナー 2026-12-29 21:35）。使い回された PID・消えた親の PID を数えず、正しい根と子は数える"""

from __future__ import annotations

import subprocess
import sys
import time

import pytest

from mjrl import deathwatch as dw


class Fake:
    """作ったプロセスの一覧：procs {PID: (親, 名前, 作られた時刻)}"""

    def __init__(self, procs: dict[int, tuple[int, str, float]]):
        self.procs = dict(procs)
        self.rows: list[dict] = []

    def snap(self):
        return {pid: (pp, nm) for pid, (pp, nm, _) in self.procs.items()}

    def created(self, pid):
        p = self.procs.get(pid)
        return None if p is None else p[2]

    def watch(self, root: int, rec_created: float | None = None) -> dw.Watch:
        rec = {"pid": root, "created": self.procs[root][2] if rec_created is None else rec_created, "at": "x"}
        return dw.Watch(rec, self.rows.append, self.snap, self.created)

    def events(self, kind: str) -> list[dict]:
        return [r for r in self.rows if r["event"] == kind]


def tree_procs():
    # 根 100（t=1000）→ watchdog 101 → 学習 102・評価 103 → 孫 104
    return {1: (0, "explorer.exe", 10.0), 100: (1, "python.exe", 1000.0), 101: (100, "python.exe", 1001.0),
            102: (101, "python.exe", 1002.0), 103: (101, "python.exe", 1002.5), 104: (102, "python.exe", 1003.0)}


def test_root_and_children_are_counted():
    f = Fake(tree_procs())
    w = f.watch(100)
    assert w.start()
    assert set(w.watched) == {100, 101, 102, 103, 104}
    # 後から生まれた子も数える
    f.procs[105] = (101, "powershell.exe", 1500.0)
    w.step(now=1500.0)
    assert 105 in w.watched
    # 子が終われば gone、全部が終われば end
    del f.procs[105]
    w.step(now=1501.0)
    assert f.events("gone")[-1]["pids"] == [(105, "powershell.exe")]
    for pid in (104, 103, 102, 101, 100):
        del f.procs[pid]
    w.step(now=1502.0)
    assert w.done and f.events("end")[-1]["reason"] == "root and all watched are gone"


def test_root_mismatch_refuses():
    """根の PID が使い回されている（作られた時刻が記録と違う）なら何も見張らない（21:22 の 3348 の形）"""
    f = Fake(tree_procs())
    w = f.watch(100, rec_created=999.0)
    assert not w.start()
    assert w.done and w.watched == {}
    assert f.events("start")[0]["root_ok"] is False


def test_root_gone_refuses():
    f = Fake(tree_procs())
    w = dw.Watch({"pid": 555, "created": 1.0}, f.rows.append, f.snap, f.created)
    assert not w.start() and w.watched == {}


def test_child_created_before_parent_is_not_counted():
    """親の PID の数を親に持つが、親より前に作られたプロセス（親の PID が使い回される前の別のプロセスの子）は数えない"""
    p = tree_procs()
    p[200] = (101, "msedge.exe", 900.0)  # 101 が watchdog になる前の、同じ数の PID の子
    f = Fake(p)
    w = f.watch(100)
    w.start()
    assert 200 not in w.watched
    assert 102 in w.watched


def test_child_of_dead_parent_is_not_counted():
    """親が消えた後、その PID の数を親として持つプロセスは数えない（10:42 の msedge の形）"""
    p = tree_procs()
    p[300] = (100, "bash.exe", 1100.0)
    f = Fake(p)
    w = f.watch(100)
    w.start()
    assert 300 in w.watched
    del f.procs[300]  # 親の bash が終わる
    w.step(now=2000.0)
    assert 300 not in w.watched
    f.procs[301] = (300, "msedge.exe", 2001.0)  # 消えた親の PID を親として持つ
    w.step(now=2001.0)
    assert 301 not in w.watched


def test_reused_parent_pid_is_not_followed():
    """見張りの PID が別のプロセスに使い回されたら、消えたとして書き、その子も数えない"""
    p = tree_procs()
    p[400] = (101, "powershell.exe", 1200.0)
    f = Fake(p)
    w = f.watch(100)
    w.start()
    assert 400 in w.watched
    # 400 が終わり、すぐ別のプロセスが 400 を使う（1 秒の間に起きて、一覧では PID が残って見える）
    f.procs[400] = (7, "msedge.exe", 3000.0)
    f.procs[401] = (400, "msedge.exe", 3000.5)
    w.step(now=3001.0)
    assert 400 not in w.watched and 401 not in w.watched
    assert (400, "powershell.exe") in [tuple(x) for x in f.events("gone")[-1]["pids"]]


def test_reused_pid_is_not_counted_by_number_only():
    """前の形（親の数だけでたどる）なら数えてしまう形を、作られた時刻で外す：子の作られた時刻が読めない時も数えない"""
    p = tree_procs()
    p[500] = (101, "x.exe", None)  # 作られた時刻が読めない
    f = Fake(p)
    w = f.watch(100)
    w.start()
    assert 500 not in w.watched


@pytest.mark.skipif(sys.platform != "win32", reason="Windows のプロセスの一覧と作られた時刻")
def test_real_process_tree():
    """本物のプロセス：自分を根の記録にして、作った子を数え、終われば gone を書く"""
    import os

    rows: list[dict] = []
    me = os.getpid()
    w = dw.Watch({"pid": me, "created": dw.created_at(me), "at": "now"}, rows.append)
    assert w.start()
    ch = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(5)"])
    try:
        for _ in range(30):
            w.step()
            if ch.pid in w.watched:
                break
            time.sleep(0.1)
        assert ch.pid in w.watched
    finally:
        ch.kill()
        ch.wait()
    w.step()
    assert ch.pid not in w.watched
    assert any(r["event"] == "gone" and ch.pid in [x[0] for x in r["pids"]] for r in rows)


def test_reuse_of_the_root_parent_pid_is_written():
    """2026-12-30：根の親（すぐ終わる launch_hidden の python、PID 50・t=999）の番号を、別のプロセスが使い始めたら 1 回だけ書く。
    同じ入れ物（作られた時刻が記録と合う）・番号がいない時・記録に親がない時は書かない"""
    f = Fake(tree_procs())
    rec = {"pid": 100, "created": 1000.0, "at": "x", "parent": 50, "parent_created": 999.0, "parent_held": True}
    w = dw.Watch(rec, f.rows.append, f.snap, f.created)
    assert w.start()
    assert f.events("root_parent")[0]["pid"] == 50 and not f.events("root_parent_reused")
    f.procs[50] = (1, "python.exe", 999.0)  # 根が残している親の入れ物（同じもの）
    w.step(now=1100.0)
    assert not f.events("root_parent_reused")
    f.procs[50] = (7, "node.exe", 2000.0)  # 使い回し
    w.step(now=2001.0)
    w.step(now=2002.0)
    got = f.events("root_parent_reused")
    assert len(got) == 1 and got[0]["name"] == "node.exe" and got[0]["created"] == 2000.0 and got[0]["root"] == 100
    f.procs[50] = (8, "bash.exe", 3000.0)  # 次の使い回し
    w.step(now=3001.0)
    assert [r["name"] for r in f.events("root_parent_reused")] == ["node.exe", "bash.exe"]
    assert 50 not in w.watched  # 親の番号は木に数えない


def test_old_records_without_the_parent_write_nothing_about_it():
    f = Fake(tree_procs())
    w = f.watch(100)
    assert w.start()
    f.procs[50] = (7, "node.exe", 2000.0)
    w.step(now=2001.0)
    assert not f.events("root_parent") and not f.events("root_parent_reused")
