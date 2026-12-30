"""run のプロセスの木が消えるのを見張る（読むだけで何も止めない。2026-12-29、runs/fever2b の 06:06 の件の後。前の形は runs/fever2b_deathwatch.py）。

1 秒ごとに Toolhelp のスナップショットで全部のプロセス（PID・親・名前）を取り、新しく現れたプロセスを `<run>/deathwatch.jsonl` に書く。
見張る木のプロセスが消えたら、消えた PID と直前 10 秒に現れたプロセス（とその親の名前）を書く。根と見張る木が全部消えたら終わる。

PID の照合（オーナー 2026-12-29 21:35。前の形は使い回された PID・消えた親の PID を木に数えた：10:42 の msedge、21:22 の 3348）：
- 根：`launch_pids.jsonl` の記録（名前で一番新しいもの）の作られた時刻と、今のその PID の作られた時刻が 0.01 秒の内で合う時だけ見張る。合わなければ何もせずに終わる
- 子：親が見張る木にいて、その親が今もいて作られた時刻が覚えた時刻と合い、子の作られた時刻が親より後の時だけ数える
- 見張るプロセスの PID が別のプロセスに使い回されたら（作られた時刻が覚えた時刻と違う）、消えたとして書く
- 根の親（2026-12-30、オーナー）：記録に `parent`・`parent_created`（launch_hidden.py が 12-30 から書く）があれば、その番号を
  ほかのプロセス（作られた時刻が記録と違う生きているプロセス）が使い始めた時に `root_parent_reused` を書く（同じプロセスは 1 回だけ）。
  その番号のプロセスが親の番号でたどる止め方で止められると、根が巻き込まれうる（12/29 06:06 の件）。launch_hidden.py が根に親の入れ物を
  残すハンドルを継がせるので、直した後の起動では出ないはず

使い方：python -X utf8 -m mjrl.deathwatch --run runs/fever2b --pids runs/launch_pids.jsonl --name fever2b_r3
"""

from __future__ import annotations

import argparse
import ctypes
import json
import sys
import time
from collections import deque
from pathlib import Path
from typing import Callable

TOL_S = 0.01  # 作られた時刻の照合の幅（launch_hidden.py の same_process と同じ）


class _PE32(ctypes.Structure):
    _fields_ = [("dwSize", ctypes.c_uint32), ("cntUsage", ctypes.c_uint32), ("th32ProcessID", ctypes.c_uint32),
                ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", ctypes.c_uint32), ("cntThreads", ctypes.c_uint32),
                ("th32ParentProcessID", ctypes.c_uint32), ("pcPriClassBase", ctypes.c_long), ("dwFlags", ctypes.c_uint32),
                ("szExeFile", ctypes.c_wchar * 260)]  # fmt: skip


def snap() -> dict[int, tuple[int, str]]:
    """今のプロセスの一覧 {PID: (親の PID, 名前)}（Windows だけ）"""
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateToolhelp32Snapshot.restype = ctypes.c_void_p
    k.Process32FirstW.argtypes = [ctypes.c_void_p, ctypes.POINTER(_PE32)]
    k.Process32NextW.argtypes = [ctypes.c_void_p, ctypes.POINTER(_PE32)]
    k.CloseHandle.argtypes = [ctypes.c_void_p]
    h = k.CreateToolhelp32Snapshot(0x2, 0)  # TH32CS_SNAPPROCESS
    d: dict[int, tuple[int, str]] = {}
    try:
        e = _PE32()
        e.dwSize = ctypes.sizeof(_PE32)
        ok = k.Process32FirstW(h, ctypes.byref(e))
        while ok:
            d[int(e.th32ProcessID)] = (int(e.th32ParentProcessID), e.szExeFile)
            ok = k.Process32NextW(h, ctypes.byref(e))
    finally:
        k.CloseHandle(h)
    return d


def created_at(pid: int) -> float | None:
    """プロセスの作られた時刻（UNIX 秒）。いない・終わっている・読めなければ None（Windows だけ。launch_hidden.py と同じ）"""
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.OpenProcess.restype = ctypes.c_void_p
    k.GetProcessTimes.argtypes = [ctypes.c_void_p] + [ctypes.POINTER(ctypes.c_uint64)] * 4
    k.GetExitCodeProcess.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32)]
    k.CloseHandle.argtypes = [ctypes.c_void_p]
    h = k.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not h:
        return None
    try:
        code = ctypes.c_uint32()
        if not k.GetExitCodeProcess(h, ctypes.byref(code)) or code.value != 259:  # STILL_ACTIVE
            return None
        t = [ctypes.c_uint64() for _ in range(4)]
        if not k.GetProcessTimes(h, *(ctypes.byref(x) for x in t)):
            return None
        return t[0].value / 1e7 - 11644473600
    finally:
        k.CloseHandle(h)


def latest_record(pids: Path, name: str) -> dict | None:
    """launch_pids.jsonl の、その名前の一番新しい記録"""
    recs = [r for r in (json.loads(x) for x in pids.read_text(encoding="utf-8").splitlines() if x.strip()) if r.get("name") == name]
    return recs[-1] if recs else None


def same_time(a: float | None, b: float | None) -> bool:
    return a is not None and b is not None and abs(a - b) < TOL_S


class Watch:
    """見張りの中身（snap・created・write を差し替えてテストする）。watched：{PID: (作られた時刻, 名前)}"""

    def __init__(self, rec: dict, write: Callable[[dict], None], snap_fn=snap, created_fn=created_at, window_s: float = 10.0):
        self.rec, self.write, self.snap, self.created, self.window_s = rec, write, snap_fn, created_fn, window_s
        self.root = int(rec["pid"])
        self.watched: dict[int, tuple[float, str]] = {}
        self.recent: deque = deque()
        self.prev: dict[int, tuple[int, str]] = {}
        self.done = False
        self.parent = rec.get("parent")
        self.parent_created = rec.get("parent_created")
        self.parent_seen: set[float] = set()  # 根の親の番号を使った、別のプロセスの作られた時刻

    def start(self) -> bool:
        """根の照合。通らなければ (False) 何も見張らない"""
        cur = self.snap()
        c0 = self.created(self.root)
        ok = same_time(c0, self.rec.get("created"))
        self.write({"event": "start", "root": self.root, "root_at": self.rec.get("at"), "root_ok": ok,
                    "root_created_now": c0, "root_created_rec": self.rec.get("created")})
        if not ok:
            self.write({"event": "end", "reason": "root does not match the launch record (gone or PID reused)"})
            self.done = True
            return False
        if self.parent is not None:
            self.write({"event": "root_parent", "pid": self.parent, "created_rec": self.parent_created,
                        "root_parent_now": cur.get(self.root, (None, "?"))[0], "held": self.rec.get("parent_held")})
        self.watched[self.root] = (c0, cur.get(self.root, (0, "?"))[1])
        self.write({"event": "watch", "pid": self.root, "parent": cur.get(self.root, (0, "?"))[0], "name": self.watched[self.root][1]})
        self.prev = cur
        self.step(cur=cur, now=time.time(), log_new=False)
        return True

    def _alive_same(self, pid: int) -> bool:
        """見張る PID が今も覚えた時と同じプロセスか"""
        return pid in self.watched and same_time(self.created(pid), self.watched[pid][0])

    def step(self, cur: dict[int, tuple[int, str]] | None = None, now: float | None = None, log_new: bool = True) -> None:
        cur = self.snap() if cur is None else cur
        now = time.time() if now is None else now
        # 1. 消えた（または PID が使い回された）見張りのプロセス
        gone = [(pid, nm) for pid, (_, nm) in self.watched.items() if pid not in cur or not self._alive_same(pid)]
        # 2. 新しく木に入れる子：親が見張る木の同じプロセスで、子が親より後に作られた時だけ（木の下の方まで 1 回でたどる）
        added = True
        gone_set = {pid for pid, _ in gone}
        while added:
            added = False
            for pid, (pp, nm) in cur.items():
                if pid in self.watched or pid == pp or pp not in self.watched or pp in gone_set:
                    continue
                cc, cp = self.created(pid), self.watched[pp][0]
                if cc is None or cc < cp:
                    continue  # 親の PID が使い回される前の別のプロセスの子、または読めない
                self.watched[pid] = (cc, nm)
                self.write({"event": "watch", "pid": pid, "parent": pp, "name": nm, "created": cc})
                added = True
        if log_new:
            new = [(pid, cur[pid][0], cur[pid][1], cur.get(cur[pid][0], (0, "?"))[1]) for pid in cur.keys() - self.prev.keys()]
            for x in new:
                self.recent.append((now, x))
                self.write({"event": "new", "pid": x[0], "parent": x[1], "name": x[2], "parent_name": x[3]})
        self._check_parent(cur)
        while self.recent and now - self.recent[0][0] > self.window_s:
            self.recent.popleft()
        if gone:
            self.write({"event": "gone", "pids": gone, "new_in_last_10s": [x for _, x in self.recent]})
            for pid, _ in gone:
                self.watched.pop(pid, None)
            if not self.watched:
                self.write({"event": "end", "reason": "root and all watched are gone"})
                self.done = True
        self.prev = cur


    def _check_parent(self, cur: dict[int, tuple[int, str]]) -> None:
        """根の親の番号を、別の生きているプロセスが使っていれば書く（作られた時刻が記録と違うもの。同じプロセスは 1 回）"""
        if self.parent is None or self.parent not in cur:
            return
        c = self.created(self.parent)
        if c is None or same_time(c, self.parent_created) or c in self.parent_seen:
            return
        self.parent_seen.add(c)
        pp, nm = cur[self.parent]
        self.write({"event": "root_parent_reused", "pid": self.parent, "name": nm, "parent": pp, "created": c,
                    "created_rec": self.parent_created, "root": self.root})


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--run", required=True)
    ap.add_argument("--pids", required=True, help="launch_hidden.py の記録（launch_pids.jsonl）")
    ap.add_argument("--name", required=True, help="見張る根の launch_hidden の名前（一番新しい記録）")
    ap.add_argument("--interval", type=float, default=1.0)
    a = ap.parse_args(argv)
    out = Path(a.run) / "deathwatch.jsonl"

    def write(row: dict) -> None:
        row = {"time": time.time(), "at": time.strftime("%Y-%m-%d %H:%M:%S"), **row}
        with open(out, "a", encoding="utf-8") as f:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")

    rec = latest_record(Path(a.pids), a.name)
    if rec is None:
        print(f"記録がない：{a.name}", file=sys.stderr)
        return 2
    w = Watch(rec, write)
    if not w.start():
        print(f"根の照合が通らない：{a.name} PID {rec['pid']}（{rec.get('at')} 起動）", file=sys.stderr)
        return 1
    while not w.done:
        time.sleep(a.interval)
        w.step()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
