"""長い処理（学習・調べ・配信）を、端末のタブに残らない別のプロセスとして起動する（docs/research/DEV_SETUP.md §7）。

  python tools/launch_hidden.py --name stream8790 --log runs/stream_logs/8790 --pids runs/launch_pids.jsonl [--cwd DIR] [--cpu] -- <exe> <引数...>
  python tools/launch_hidden.py --stop stream8790 --pids runs/launch_pids.jsonl      # 照合が通ったときだけ、木ごと止める

- フラグは CREATE_NO_WINDOW だけ。DETACHED_PROCESS と一緒に渡すと CREATE_NO_WINDOW は Windows に無視され、venv の python.exe が起こす
  子の python.exe が新しいコンソールを開く。それが Windows Terminal のタブになり、タブの復元で再起動の後に勝手に起き直す（2026-12-12 の件）
- 出力は <log>.out.log・<log>.err.log に足す
- PID・起動時刻・コマンドを --pids に 1 行の JSON で足す。PC の再起動の後は PID が別のプロセスを指しうるので、止める前に
  `same_process`（PID とプロセスの作られた時刻）で確かめる。古い記録の PID では止めない。止めるのは `--stop` で行う：その名前のいちばん新しい
  記録と照合し、通らなければ何も止めずに終了コード 1（2026-12-17、照合を別の書き方でして失敗したまま止めた件）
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


def same_process(rec: dict) -> bool:
    """記録のプロセスが今も同じものか（PID が使い回されていれば False）"""
    c = created_at(rec["pid"])
    return c is not None and rec.get("created") is not None and abs(c - rec["created"]) < 0.01


def launch(name: str, cmd: list[str], log: Path, pids: Path, cwd: Path | None = None, cpu: bool = False) -> dict:
    log.parent.mkdir(parents=True, exist_ok=True)
    pids.parent.mkdir(parents=True, exist_ok=True)
    env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
    if cpu:
        env["CUDA_VISIBLE_DEVICES"] = ""
    with Path(f"{log}.out.log").open("ab") as out, Path(f"{log}.err.log").open("ab") as err:
        p = subprocess.Popen(cmd, cwd=cwd, stdin=subprocess.DEVNULL, stdout=out, stderr=err, env=env, creationflags=FLAGS)
    rec = {"name": name, "pid": p.pid, "created": created_at(p.pid), "at": time.strftime("%Y-%m-%d %H:%M:%S"),
           "cwd": str(cwd or Path.cwd()), "cmd": cmd, "log": str(log)}  # fmt: skip
    with pids.open("a", encoding="utf-8", newline="\n") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")
    return rec


def stop(name: str, pids: Path) -> tuple[bool, str]:
    """`name` のいちばん新しい記録のプロセスを、照合が通ったときだけ木ごと止める。（止めたか, 説明）"""
    recs = [r for r in (json.loads(x) for x in pids.read_text(encoding="utf-8").splitlines() if x.strip()) if r.get("name") == name]
    if not recs:
        return False, f"止めていない：{name} の記録がない"
    rec = recs[-1]
    if not same_process(rec):
        return False, f"止めていない：PID {rec['pid']}（{rec['at']} 起動）が今いないか、作られた時刻が記録と違う"
    r = subprocess.run(["taskkill", "/PID", str(rec["pid"]), "/T", "/F"], capture_output=True, check=False)
    for _ in range(50):
        if not same_process(rec):
            return True, f"止めた：{name} PID {rec['pid']}（{rec['at']} 起動、照合 OK）"
        time.sleep(0.1)
    return False, f"止まっていない：PID {rec['pid']}（taskkill の終了コード {r.returncode}）"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--stop", metavar="NAME", help="この名前のいちばん新しい記録のプロセスを、照合が通ったときだけ木ごと止める")
    ap.add_argument("--name")
    ap.add_argument("--log", type=Path)
    ap.add_argument("--pids", required=True, type=Path)
    ap.add_argument("--cwd", type=Path)
    ap.add_argument("--cpu", action="store_true", help="GPU を見せない（CUDA_VISIBLE_DEVICES を空にする）")
    ap.add_argument("cmd", nargs=argparse.REMAINDER)
    a = ap.parse_args()
    if a.stop:
        ok, msg = stop(a.stop, a.pids.resolve())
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
