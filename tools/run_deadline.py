#!/usr/bin/env python3
"""コマンドを時間の上限つきで回す（check.sh の pytest の組。Q-フィーバー-22 の答え a、オーナー 2027-01-01 18:50）。

  python -I -X utf8 tools/run_deadline.py --seconds 3600 --name pytest-3 -- <コマンド> [引数...]

- 上限の内に終われば、そのコマンドの終了コードで終わる（出力はそのまま。何も足さない）
- 上限を越えたら「<名前>: TIMEOUT」を標準エラーに書き、このツールが起動したコマンドの木を止めて、終了コード 124 で終わる
  - 止めるのは、起動した時に記録した PID と作られた時刻が今も合うものと、その子孫だけ。子は「親の PID を持ち、作られた時刻が親より後」の物だけを
    たどる（PID の使い回しを子と数えない）。木は、止める前に一度に写して、親から先に 1 つずつ止める（`taskkill /T` は使わない。決まりの文書 8 版 §6）
  - 止める直前に、その PID の作られた時刻が写した時と同じかを、止めるのと同じハンドルで確かめる。確かめられない物は止めずに、ログに残す
- 止まったテストの名前は、pytest の `-o faulthandler_timeout`（check.sh が付ける）の traceback でログに出る。このツールは何も回し直さない

標準ライブラリだけ（Windows は ctypes、Linux は /proc）。
"""
import argparse
import os
import subprocess
import sys

TIMEOUT_RC = 124


def log(msg):
    print(msg, file=sys.stderr, flush=True)


if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes

    _k = ctypes.WinDLL("kernel32", use_last_error=True)
    TH32CS_SNAPPROCESS = 0x2
    PROCESS_TERMINATE = 0x1
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    INVALID_HANDLE = ctypes.c_void_p(-1).value

    class PROCESSENTRY32W(ctypes.Structure):
        _fields_ = [
            ("dwSize", wintypes.DWORD),
            ("cntUsage", wintypes.DWORD),
            ("th32ProcessID", wintypes.DWORD),
            ("th32DefaultHeapID", ctypes.c_void_p),
            ("th32ModuleID", wintypes.DWORD),
            ("cntThreads", wintypes.DWORD),
            ("th32ParentProcessID", wintypes.DWORD),
            ("pcPriClassBase", ctypes.c_long),
            ("dwFlags", wintypes.DWORD),
            ("szExeFile", ctypes.c_wchar * 260),
        ]

    _k.CreateToolhelp32Snapshot.restype = ctypes.c_void_p
    _k.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    _k.Process32FirstW.argtypes = [ctypes.c_void_p, ctypes.POINTER(PROCESSENTRY32W)]
    _k.Process32NextW.argtypes = [ctypes.c_void_p, ctypes.POINTER(PROCESSENTRY32W)]
    _k.OpenProcess.restype = ctypes.c_void_p
    _k.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    _k.GetProcessTimes.argtypes = [ctypes.c_void_p] + [ctypes.POINTER(wintypes.FILETIME)] * 4
    _k.TerminateProcess.argtypes = [ctypes.c_void_p, wintypes.UINT]
    _k.CloseHandle.argtypes = [ctypes.c_void_p]

    def _ctime_of_handle(h):
        c, e, k, u = (wintypes.FILETIME() for _ in range(4))
        if not _k.GetProcessTimes(h, ctypes.byref(c), ctypes.byref(e), ctypes.byref(k), ctypes.byref(u)):
            return None
        return (c.dwHighDateTime << 32) | c.dwLowDateTime

    def ctime(pid):
        """作られた時刻（比べるだけの数）。読めなければ None"""
        h = _k.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if not h:
            return None
        try:
            return _ctime_of_handle(h)
        finally:
            _k.CloseHandle(h)

    def table():
        """[(pid, 親の pid, 名前)]"""
        snap = _k.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
        if snap in (None, INVALID_HANDLE):
            return []
        out = []
        try:
            e = PROCESSENTRY32W()
            e.dwSize = ctypes.sizeof(e)
            ok = _k.Process32FirstW(snap, ctypes.byref(e))
            while ok:
                out.append((e.th32ProcessID, e.th32ParentProcessID, e.szExeFile))
                ok = _k.Process32NextW(snap, ctypes.byref(e))
        finally:
            _k.CloseHandle(snap)
        return out

    def kill_checked(pid, want):
        """作られた時刻が want と同じときだけ止める（確かめと止めるのは同じハンドル）。(止めたか, 理由)"""
        h = _k.OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if not h:
            return False, "開けない（もう終わったか、権限がない）"
        try:
            now = _ctime_of_handle(h)
            if now != want:
                return False, "作られた時刻が写した時と違う（使い回しの PID）"
            if not _k.TerminateProcess(h, TIMEOUT_RC):
                return False, f"止められない（誤り {ctypes.get_last_error()}）"
            return True, ""
        finally:
            _k.CloseHandle(h)

else:

    def _stat(pid):
        try:
            with open(f"/proc/{pid}/stat", encoding="utf-8", errors="replace") as f:
                s = f.read()
        except OSError:
            return None
        name = s[s.index("(") + 1 : s.rindex(")")]
        rest = s[s.rindex(")") + 2 :].split()
        return int(rest[1]), int(rest[19]), name  # 親の pid、作られた時刻（起動からの tick）、名前

    def ctime(pid):
        st = _stat(pid)
        return st[1] if st else None

    def table():
        out = []
        for d in os.listdir("/proc"):
            if d.isdigit():
                st = _stat(int(d))
                if st:
                    out.append((int(d), st[0], st[2]))
        return out

    def kill_checked(pid, want):
        if ctime(pid) != want:
            return False, "作られた時刻が写した時と違う（使い回しの PID）か、もう終わった"
        try:
            os.kill(pid, 9)
        except OSError as e:
            return False, f"止められない（{e}）"
        return True, ""


def tree(root, root_ctime):
    """root から親→子の順（幅の順）の [(pid, 作られた時刻, 名前)]。子は、親の PID を持ち、作られた時刻が親より後の物だけ"""
    rows = table()
    times = {pid: ctime(pid) for pid, _, _ in rows}
    names = {pid: name for pid, _, name in rows}
    out, seen, todo = [], {root}, [(root, root_ctime)]
    while todo:
        pid, t = todo.pop(0)
        out.append((pid, t, names.get(pid, "?")))
        for c, p, _ in rows:
            ct = times.get(c)
            if p == pid and c not in seen and ct is not None and t is not None and ct >= t:
                seen.add(c)
                todo.append((c, ct))
    return out


def stop_tree(root, root_ctime):
    """木を写してから、親から先に 1 つずつ止める。止めた物・残した物をログに書く"""
    now = ctime(root)
    if now != root_ctime:
        log(f"止めずに残した：PID {root}（作られた時刻が起動した時と違う、またはもう終わった）")
        return
    for pid, t, name in tree(root, root_ctime):
        ok, why = kill_checked(pid, t)
        log(f"止めた：PID {pid} {name}" if ok else f"止めずに残した：PID {pid} {name}（{why}）")


def main(argv):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--seconds", type=float, required=True)
    ap.add_argument("--name", required=True)
    ap.add_argument("cmd", nargs=argparse.REMAINDER)
    a = ap.parse_args(argv)
    cmd = a.cmd[1:] if a.cmd[:1] == ["--"] else a.cmd
    if not cmd:
        ap.error("コマンドがありません（-- の後に書く）")
    p = subprocess.Popen(cmd)
    t0 = ctime(p.pid)
    try:
        return p.wait(timeout=a.seconds)
    except subprocess.TimeoutExpired:
        pass
    log(f"{a.name}: TIMEOUT（{a.seconds:.0f} 秒を越えた。起動したコマンドの木を止めます。回し直しはしない）")
    stop_tree(p.pid, t0)
    try:
        p.wait(timeout=30)
    except subprocess.TimeoutExpired:
        log(f"注意：PID {p.pid} が 30 秒たっても終わりません")
    return TIMEOUT_RC


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
