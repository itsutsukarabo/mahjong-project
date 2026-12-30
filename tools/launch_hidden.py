"""長い処理（学習・調べ・配信）を、端末のタブに残らない別のプロセスとして起動する（docs/research/DEV_SETUP.md §7）。

  python tools/launch_hidden.py --name stream8790 --log runs/stream_logs/8790 --pids runs/launch_pids.jsonl [--cwd DIR] [--cpu] -- <exe> <引数...>
  python tools/launch_hidden.py --stop stream8790 --pids runs/launch_pids.jsonl      # 照合が通ったときだけ、木ごと止める
  python tools/launch_hidden.py --priority recollect idle --pids runs/launch_pids.jsonl   # 照合が通ったときだけ、木ごと優先度を変える

- フラグは CREATE_NO_WINDOW だけ。DETACHED_PROCESS と一緒に渡すと CREATE_NO_WINDOW は Windows に無視され、venv の python.exe が起こす
  子の python.exe が新しいコンソールを開く。それが Windows Terminal のタブになり、タブの復元で再起動の後に勝手に起き直す（2026-12-12 の件）
- 出力は <log>.out.log・<log>.err.log に足す
- PID・起動時刻・コマンドを --pids に 1 行の JSON で足す。PC の再起動の後は PID が別のプロセスを指しうるので、止める前に
  `same_process`（PID とプロセスの作られた時刻）で確かめる。古い記録の PID では止めない。止めるのは `--stop` で行う：その名前のいちばん新しい
  記録と照合し、通らなければ何も止めずに終了コード 1（2026-12-17、照合を別の書き方でして失敗したまま止めた件）
- 木（`tree`）は親の番号だけでたどらない（2026-12-28 19:13、オーナーの決め）：根がもう終わっていて、その PID が起動の時の古いプロセスの親の番号と
  重なり、親の番号でたどった優先度の変え方が csrss・wininit の下の 43 個を Idle にした。`taskkill /T` も親の番号だけでたどるので使わない。
  根は記録と照合し（PID と作られた時刻）、子は「親の番号が親の PID で、作られた時刻が親より後」のものだけをたどる。木の中に決まった名前
  （`ALLOWED_NAMES`、`--allow-name` で足せる）以外のプロセスがあれば、何も変えず・止めずに知らせる
- 根の親の番号を守る（2026-12-30、オーナー。12/29 06:06 に runs/fever2b の木が消えた件）：この python はすぐ終わるので、前は根の親の
  PID がすぐ空き、ほかのプロセスに使い回された（fever2b_r3 の根の親 27748 は、起動の後の 12 時間で 12 回）。その番号のプロセスが
  親の番号でたどる止め方（`taskkill /T`、Git for Windows の terminate_process_tree など）で止められると、根も子として巻き込まれる。
  Windows のプロセスの入れ物は、最後のハンドルが閉じるまで残り、その間は PID が使い回されない。そこで自分を指す継がれるハンドルを開き、
  `handle_list` で根にだけ継がせる（ほかのハンドルは継がせない）。根が生きている間（根がそのハンドルを開いている間）、根の親の番号は
  終わったこの python の入れ物を指したまま。記録には根の親（`parent`・`parent_created`）も書く
"""

from __future__ import annotations

import argparse
import ctypes
import json
import os
import subprocess
import sys
import time
from pathlib import Path

CREATE_NO_WINDOW = 0x08000000
CREATE_NEW_PROCESS_GROUP = 0x00000200
DETACHED_PROCESS = 0x00000008
FLAGS = CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP

# 木の中にあってよい名前（自分が起動するもの）。ほかの名前があれば、何も変えない
ALLOWED_NAMES = frozenset({"python.exe", "conhost.exe", "cargo.exe", "rustc.exe", "uv.exe", "maturin.exe", "bash.exe", "sh.exe", "node.exe",
                           "cmd.exe", "powershell.exe", "nvidia-smi.exe", "link.exe", "git.exe", "pnpm.exe"})
PRIORITIES = {"idle": 0x40, "below_normal": 0x4000, "normal": 0x20}


class _PE32(ctypes.Structure):
    _fields_ = [("dwSize", ctypes.c_uint32), ("cntUsage", ctypes.c_uint32), ("th32ProcessID", ctypes.c_uint32),
                ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", ctypes.c_uint32), ("cntThreads", ctypes.c_uint32),
                ("th32ParentProcessID", ctypes.c_uint32), ("pcPriClassBase", ctypes.c_long), ("dwFlags", ctypes.c_uint32),
                ("szExeFile", ctypes.c_wchar * 260)]  # fmt: skip


def processes() -> list[tuple[int, int, str]]:
    """今のプロセスの一覧（PID, 親の PID, 実行ファイルの名前〔小文字〕）。Windows だけ"""
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateToolhelp32Snapshot.restype = ctypes.c_void_p
    k.Process32FirstW.argtypes = [ctypes.c_void_p, ctypes.POINTER(_PE32)]
    k.Process32NextW.argtypes = [ctypes.c_void_p, ctypes.POINTER(_PE32)]
    k.CloseHandle.argtypes = [ctypes.c_void_p]
    h = k.CreateToolhelp32Snapshot(0x2, 0)  # TH32CS_SNAPPROCESS
    out = []
    try:
        e = _PE32()
        e.dwSize = ctypes.sizeof(_PE32)
        ok = k.Process32FirstW(h, ctypes.byref(e))
        while ok:
            out.append((int(e.th32ProcessID), int(e.th32ParentProcessID), e.szExeFile.lower()))
            ok = k.Process32NextW(h, ctypes.byref(e))
    finally:
        k.CloseHandle(h)
    return out


def tree(rec: dict, procs=None, created=None) -> tuple[list[tuple[int, float, str]] | None, str]:
    """記録 `rec` の根から、作られた時刻が親より後の子だけをたどった木（PID, 作られた時刻, 名前）。根の照合が通らなければ (None, 訳)。
    procs・created はテストで差し替える（既定は今のプロセスの一覧と created_at）"""
    procs = processes() if procs is None else procs
    created = created_at if created is None else created
    c0 = created(rec["pid"])
    if c0 is None or rec.get("created") is None or abs(c0 - rec["created"]) >= 0.01:
        return None, f"PID {rec['pid']}（{rec.get('at')} 起動）が今いないか、作られた時刻が記録と違う"
    names = {pid: nm for pid, _, nm in procs}
    kids: dict[int, list[int]] = {}
    for pid, ppid, _ in procs:
        if pid != ppid:
            kids.setdefault(ppid, []).append(pid)
    out = [(rec["pid"], c0, names.get(rec["pid"], "?"))]
    i = 0
    while i < len(out):
        pid, cp, _ = out[i]
        for ch in kids.get(pid, []):
            cc = created(ch)
            # 親より前に作られた子は、親の PID が使い回される前の別のプロセスの子（たどらない）
            if cc is not None and cc >= cp and all(ch != x[0] for x in out):
                out.append((ch, cc, names.get(ch, "?")))
        i += 1
    return out, "ok"


def check_names(t: list[tuple[int, float, str]], allow: frozenset[str] = ALLOWED_NAMES) -> list[str]:
    """木の中の、決まった名前以外のプロセス（"PID 名前"）"""
    return [f"{pid} {nm}" for pid, _, nm in t if nm not in allow]


def set_priority(rec: dict, level: str, allow: frozenset[str] = ALLOWED_NAMES, procs=None, created=None, setter=None) -> tuple[bool, str]:
    """記録のプロセスの木の優先度を変える。根が終わっている・照合が通らない・決まった名前以外がある時は、何も変えずに (False, 訳)"""
    t, why = tree(rec, procs, created)
    if t is None:
        return False, f"変えていない：{why}"
    bad = check_names(t, allow)
    if bad:
        return False, f"変えていない：木の中に決まった名前以外のプロセスがある：{bad}"
    setter = setter or _set_priority_class
    done = [f"{pid} {nm}" for pid, _, nm in t if setter(pid, PRIORITIES[level])]
    return len(done) == len(t), f"{level}：{len(done)}/{len(t)} 個（{done}）"


def _set_priority_class(pid: int, cls: int) -> bool:
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.OpenProcess.restype = ctypes.c_void_p
    k.SetPriorityClass.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
    k.CloseHandle.argtypes = [ctypes.c_void_p]
    h = k.OpenProcess(0x0200 | 0x1000, False, pid)  # PROCESS_SET_INFORMATION | QUERY_LIMITED
    if not h:
        return False
    try:
        return bool(k.SetPriorityClass(h, cls))
    finally:
        k.CloseHandle(h)


def latest(name: str, pids: Path) -> dict | None:
    recs = [r for r in (json.loads(x) for x in pids.read_text(encoding="utf-8").splitlines() if x.strip()) if r.get("name") == name]
    return recs[-1] if recs else None


def created_at(pid: int) -> float | None:
    """プロセスの作られた時刻（UNIX 秒）。いなければ None（Windows だけ）"""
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


def _self_handle() -> int:
    """自分のプロセスを指す、継がれるハンドル（SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION）"""
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.OpenProcess.restype = ctypes.c_void_p
    h = k.OpenProcess(0x00100000 | 0x1000, True, os.getpid())
    if not h:
        raise OSError(ctypes.get_last_error(), "OpenProcess（自分）")
    return int(h)


def _close(h: int) -> None:
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CloseHandle.argtypes = [ctypes.c_void_p]
    k.CloseHandle(h)


def object_created(pid: int) -> tuple[float, bool] | None:
    """PID のプロセスの入れ物の（作られた時刻, まだ動いているか）。終わっていても、誰かがハンドルを開いていれば入れ物は残る。なければ None"""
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
        t = [ctypes.c_uint64() for _ in range(4)]
        if not k.GetExitCodeProcess(h, ctypes.byref(code)) or not k.GetProcessTimes(h, *(ctypes.byref(x) for x in t)):
            return None
        return t[0].value / 1e7 - 11644473600, code.value == 259
    finally:
        k.CloseHandle(h)


def same_process(rec: dict) -> bool:
    """記録のプロセスが今も同じものか（PID が使い回されていれば False）"""
    c = created_at(rec["pid"])
    return c is not None and rec.get("created") is not None and abs(c - rec["created"]) < 0.01


def launch(name: str, cmd: list[str], log: Path, pids: Path, cwd: Path | None = None, cpu: bool = False, hold_parent: bool = True) -> dict:
    """起動して記録する。hold_parent：根の親（この python）の番号を守るハンドルを根に継がせる（Windows だけ。False はテストで落ちることを見るため）"""
    hold_parent = hold_parent and sys.platform == "win32"
    log.parent.mkdir(parents=True, exist_ok=True)
    pids.parent.mkdir(parents=True, exist_ok=True)
    env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
    if cpu:
        env["CUDA_VISIBLE_DEVICES"] = ""
    keep = _self_handle() if hold_parent else None
    try:
        si = subprocess.STARTUPINFO(lpAttributeList={"handle_list": [keep]}) if keep else None
        with Path(f"{log}.out.log").open("ab") as out, Path(f"{log}.err.log").open("ab") as err:
            p = subprocess.Popen(cmd, cwd=cwd, stdin=subprocess.DEVNULL, stdout=out, stderr=err, env=env, creationflags=FLAGS, startupinfo=si)
    finally:
        if keep:
            _close(keep)  # 自分の側の写しは閉じる（根の側の写しが入れ物を残す）
    rec = {"name": name, "pid": p.pid, "created": created_at(p.pid), "at": time.strftime("%Y-%m-%d %H:%M:%S"),
           "parent": os.getpid(), "parent_created": created_at(os.getpid()), "parent_held": bool(keep),
           "cwd": str(cwd or Path.cwd()), "cmd": cmd, "log": str(log)}  # fmt: skip
    with pids.open("a", encoding="utf-8", newline="\n") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")
    return rec


def stop(name: str, pids: Path, allow: frozenset[str] = ALLOWED_NAMES) -> tuple[bool, str]:
    """`name` のいちばん新しい記録のプロセスを、照合が通ったときだけ木ごと止める。（止めたか, 説明）。
    木は `tree`（作られた時刻が親より後の子だけ）で、親から先に 1 つずつ taskkill /F（/T は使わない。親の番号だけでたどるため）。止める間に生まれた子も見回して止める"""
    rec = latest(name, pids)
    if rec is None:
        return False, f"止めていない：{name} の記録がない"
    t, why = tree(rec)
    if t is None:
        return False, f"止めていない：{why}"
    bad = check_names(t, allow)
    if bad:
        return False, f"止めていない：木の中に決まった名前以外のプロセスがある：{bad}"
    # 親から先に止める（2026-12-28 20:28：葉から止めたら、まだ生きていた親が、その間に次の子を起こした）。止めた後も、止めた木の PID を親に持ち、
    # 作られた時刻がその親より後のプロセスが残っていれば（止める間に生まれた子）、見回して止める
    codes = []
    known = {pid: cc for pid, cc, _ in t}
    for pid, cc, _ in t:
        if (c := created_at(pid)) is not None and abs(c - cc) < 0.01:
            codes.append(subprocess.run(["taskkill", "/PID", str(pid), "/F"], capture_output=True, check=False).returncode)
    for _ in range(20):
        late = []
        for pid, ppid, nm in processes():
            if ppid in known and pid not in known and (c := created_at(pid)) is not None and c >= known[ppid]:
                late.append((pid, c, nm))
        if not late:
            break
        bad = [f"{pid} {nm}" for pid, _, nm in late if nm not in allow]
        if bad:
            return False, f"止めている途中で、決まった名前以外の子が生まれた（止めていない）：{bad}"
        for pid, c, _ in late:
            known[pid] = c
            codes.append(subprocess.run(["taskkill", "/PID", str(pid), "/F"], capture_output=True, check=False).returncode)
        time.sleep(0.2)
    for _ in range(50):
        if not same_process(rec) and all((c := created_at(pid)) is None or abs(c - cc) >= 0.01 for pid, cc in known.items()):
            return True, f"止めた：{name} PID {rec['pid']}（{rec['at']} 起動、照合 OK、木の {len(known)} 個）"
        time.sleep(0.1)
    return False, f"止まっていない：PID {rec['pid']}（taskkill の終了コード {codes}）"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--stop", metavar="NAME", help="この名前のいちばん新しい記録のプロセスを、照合が通ったときだけ木ごと止める")
    ap.add_argument("--priority", nargs=2, metavar=("NAME", "LEVEL"), help="この名前のいちばん新しい記録の木の優先度を変える（idle・below_normal・normal）")
    ap.add_argument("--allow-name", action="append", default=[], help="木の中にあってよい名前を足す（例 obs_x3.exe）")
    ap.add_argument("--name")
    ap.add_argument("--log", type=Path)
    ap.add_argument("--pids", required=True, type=Path)
    ap.add_argument("--cwd", type=Path)
    ap.add_argument("--cpu", action="store_true", help="GPU を見せない（CUDA_VISIBLE_DEVICES を空にする）")
    ap.add_argument("cmd", nargs=argparse.REMAINDER)
    a = ap.parse_args()
    allow = ALLOWED_NAMES | {x.lower() for x in a.allow_name}
    if a.stop:
        ok, msg = stop(a.stop, a.pids.resolve(), allow)
        print(msg)
        return 0 if ok else 1
    if a.priority:
        nm, level = a.priority
        if level not in PRIORITIES:
            ap.error(f"LEVEL は {sorted(PRIORITIES)}")
        rec = latest(nm, a.pids.resolve())
        ok, msg = (False, f"変えていない：{nm} の記録がない") if rec is None else set_priority(rec, level, allow)
        print(msg)
        return 0 if ok else 1
    if not a.name or not a.log:
        ap.error("--name と --log が要る")
    cmd = a.cmd[1:] if a.cmd[:1] == ["--"] else a.cmd
    if not cmd:
        ap.error("コマンドがない")
    print(json.dumps(launch(a.name, cmd, a.log.resolve(), a.pids.resolve(), a.cwd, a.cpu), ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
