"""配信より学習を優先する守り（オーナー 2026-12-16・2026-12-17）：PC の空きが足りないとき、配信の牌譜を作るサーバー（stream_gen serve）だけを止め、
空きが十分に戻ったら起動し直す。学習の watchdog は空き 8 GB で学習を止める（D-167）ので、その前に配信を落とす。

  python tools/stream_guard.py --name stream8793 --log runs/launch_logs/stream8793 --pids runs/launch_pids.jsonl --cwd DIR -- <サーバーのコマンド...>

この道具そのものは tools/launch_hidden.py で起動する。サーバーはこの道具が起動する（--name の一番新しい記録のプロセスが生きていて、コマンドも同じなら、起動せずに受け持つ）。
- 止める：空きが --stop-gb を 2 回続けて下回ったとき。止めるのは自分の記録のプロセス（PID と作られた時刻が同じ）の木だけ
- 起動し直す：**自分が止めたときだけ**。空きが --resume-gb 以上のまま --hold 秒続いたら起動する（止める線より高い。サーバーは約 3.5 GB 使うので、起動しても止める線まで余りが残る値）。
  PID・起動した時刻は --pids に 1 行足す（launch_hidden と同じ形）
- 何もしない：ポート（コマンドの --port）を別のプロセスが使っているとき。止めも起動もせず、空くのを待つ
- 終わる：サーバーが自分の止めた以外で終わったとき（`stream_gen stop` や手で止めたとき）。勝手に起こし直さない。止めている間にやめたいときは、この道具を記録の PID で止める
"""

from __future__ import annotations

import argparse
import ctypes
import json
import socket
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from launch_hidden import ALLOWED_NAMES, CREATE_NO_WINDOW, check_names, created_at, launch, processes, same_process, tree  # noqa: E402

STOP_GB, RESUME_GB, HOLD = 10.0, 18.0, 300.0


def free_gb() -> float:
    class M(ctypes.Structure):
        _fields_ = [("n", ctypes.c_ulong), ("load", ctypes.c_ulong)] + [(k, ctypes.c_ulonglong) for k in ("total", "avail", "a", "b", "c", "d", "e")]

    m = M()
    m.n = ctypes.sizeof(m)
    if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m)):
        raise OSError("GlobalMemoryStatusEx failed")
    return m.avail / 2**30


def _taskkill(pid: int) -> int:
    """PID 1 つだけを止める（/T は付けない：SESSION_RULES §6 8 版）"""
    return subprocess.run(["taskkill", "/PID", str(pid), "/F"], capture_output=True, check=False, creationflags=CREATE_NO_WINDOW).returncode


def kill_tree(rec: dict, kill=_taskkill) -> bool:
    """記録のプロセスの木を止める。止まったら True。tools/launch_hidden.py の stop と同じ考え（SESSION_RULES §6 8 版、オーナー 2027-01-01）：
    根は記録と照合し（PID と作られた時刻。PID の使い回しなら触らない）、子は「親の番号が木の中の PID で、作られた時刻が親より後」のものだけを
    たどる（`tree`）。決まった名前以外のプロセスが木にあれば止めない。親から先に 1 つずつ taskkill /F で止め、止める間に生まれた子も見回して止める。
    前は taskkill /T（親の番号だけでたどる）で、親が終わって番号が使い回されると、ほかのセッションのプロセスまで止めるおそれがあった"""
    if not same_process(rec):
        return True
    t, _ = tree(rec)
    if t is None or check_names(t, ALLOWED_NAMES):
        return not same_process(rec)
    known = {pid: cc for pid, cc, _ in t}
    for pid, cc, _ in t:
        if (c := created_at(pid)) is not None and abs(c - cc) < 0.01:
            kill(pid)
    for _ in range(20):
        late = [(pid, c) for pid, ppid, nm in processes() if ppid in known and pid not in known and nm in ALLOWED_NAMES and (c := created_at(pid)) is not None and c >= known[ppid]]
        if not late:
            break
        for pid, c in late:
            known[pid] = c
            kill(pid)
        time.sleep(0.2)
    for _ in range(50):
        if not same_process(rec):
            return True
        time.sleep(0.1)
    return False


def port_of(cmd: list[str]) -> int | None:
    return int(cmd[cmd.index("--port") + 1]) if "--port" in cmd else None


def port_used(port: int | None) -> bool:
    if port is None:
        return False
    with socket.socket() as s:
        s.settimeout(1.0)
        return s.connect_ex(("127.0.0.1", port)) == 0


def last_record(pids: Path, name: str) -> dict | None:
    if not pids.exists():
        return None
    r = [x for x in map(json.loads, filter(None, pids.read_text(encoding="utf-8").splitlines())) if x["name"] == name]
    return r[-1] if r else None


class Guard:
    """守りの判断。step を一定の間隔で呼ぶ。start() は起動して記録を返す、alive(記録)・kill(記録)・busy()（ポートが使われているか）は外から渡す"""

    def __init__(self, start, alive, kill, busy, say, rec=None, stop_gb=STOP_GB, resume_gb=RESUME_GB, hold=HOLD):
        if resume_gb <= stop_gb:
            raise ValueError("起動し直す線は、止める線より高くする")
        self.start, self.alive, self.kill, self.busy, self.say = start, alive, kill, busy, say
        self.stop_gb, self.resume_gb, self.hold = stop_gb, resume_gb, hold
        self.rec, self.low, self.since, self.waiting_port = rec, 0, None, False

    def step(self, free: float, now: float) -> bool:
        """1 回ぶん。続けるなら True、終わるなら False"""
        if self.rec is not None:
            if not self.alive(self.rec):
                self.say(f"サーバー {self.rec['pid']} は、この守り以外で終わった。起こし直さずに終わる")
                return False
            self.low = self.low + 1 if free < self.stop_gb else 0
            if self.low >= 2:
                ok = self.kill(self.rec)
                self.say(f"空き {free:.1f} GB < {self.stop_gb}：サーバー {self.rec['pid']} を止めた" + ("" if ok else "（まだ生きている。次の回でもう一度）"))
                if ok:
                    self.rec, self.since = None, None
                    self.low = 0
            return True
        if free < self.resume_gb:
            self.since = None
            return True
        if self.since is None:
            self.since = now
        if now - self.since < self.hold:
            return True
        if self.busy():
            if not self.waiting_port:
                self.say("ポートを別のプロセスが使っている。触らずに、空くのを待つ")
            self.waiting_port = True
            return True
        self.waiting_port = False
        self.rec = self.start()
        self.say(f"空き {free:.1f} GB ≥ {self.resume_gb} が {self.hold:.0f} 秒続いた：サーバーを起動した PID {self.rec['pid']}（{self.rec['at']}）")
        return True


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--name", required=True)
    ap.add_argument("--log", required=True, type=Path)
    ap.add_argument("--pids", required=True, type=Path)
    ap.add_argument("--cwd", type=Path)
    ap.add_argument("--stop-gb", type=float, default=STOP_GB)
    ap.add_argument("--resume-gb", type=float, default=RESUME_GB)
    ap.add_argument("--hold", type=float, default=HOLD, help="空きが戻ってから起動し直すまでの秒数")
    ap.add_argument("--every", type=float, default=3.0)
    ap.add_argument("cmd", nargs=argparse.REMAINDER)
    a = ap.parse_args()
    cmd = a.cmd[1:] if a.cmd[:1] == ["--"] else a.cmd
    if not cmd:
        ap.error("コマンドがない")

    def say(s: str) -> None:
        print(time.strftime("%Y-%m-%d %H:%M:%S"), s, flush=True)

    rec = last_record(a.pids, a.name)
    if rec is not None and not (rec["cmd"] == cmd and same_process(rec)):
        rec = None
    say(f"守り始め：止める線 {a.stop_gb} GB、起動し直す線 {a.resume_gb} GB が {a.hold:.0f} 秒。" + (f"動いているサーバー {rec['pid']} を受け持つ" if rec else "サーバーはまだない"))
    # 配信は GPU を使わない（cpu=True）
    g = Guard(lambda: launch(a.name, cmd, a.log.resolve(), a.pids.resolve(), a.cwd, cpu=True), same_process, kill_tree, lambda: port_used(port_of(cmd)), say, rec,
              a.stop_gb, a.resume_gb, a.hold)
    if rec is None:
        g.since = float("-inf")  # 最初の起動は待たない（空きが線より上なら）
    while g.step(free_gb(), time.monotonic()):
        time.sleep(a.every)
    return 0


if __name__ == "__main__":
    sys.exit(main())
