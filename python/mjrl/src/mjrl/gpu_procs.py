"""D-138 の調べ（オーナー 2026-12-19 の 2）：GPU 全体と、プロセスごとの GPU のメモリの使用量を一度に取る。見張り役（watchdog）が一定の間隔で
runs/<name>/gpu_procs.jsonl に残す。

この PC（Windows・WDDM）で確かめたこと（2026-12-19）：
- `nvidia-smi --query-gpu=memory.used`：GPU 全体は取れる
- `nvidia-smi --query-compute-apps`：WDDM ではどのプロセスも used_memory が [N/A]（CUDA のプロセスも）。使えない
- Windows の性能カウンタ `\\GPU Adapter Memory(*)\\Dedicated Usage`：GPU 全体。nvidia-smi と合う（2,239 MB と 2,215 MiB）
- `\\GPU Process Memory(*)\\Dedicated Usage`：プロセスごと。CUDA のプロセスは置いた量と合う（1.5 GiB を置いて 1,764 MB）。
  ただし画面を描くプロセス（dwm.exe）は 8.7 GB と出て、プロセスごとの合計（10.5 GB）が全体（2.2 GB）を越える。
  ほかのプロセスの描く面を dwm の側でも数えている［推測］ので、画面を描くアプリのプロセスごとの値は当てにならない
- そこで、学習の側のプロセス（見張り役が起動した木）の値を足し、「全体 − 学習の側」を学習の外の使用量として残す

Windows 以外では nvidia-smi の全体だけを残す（プロセスごとは空）。

学習を回さずに記録だけを回す（オーナー 2026-12-19 の 2）：
  python -m mjrl.gpu_procs --out runs/gpu_log_<日付>/gpu_procs.jsonl --interval-s 60 --start 08:00 --hours 12
（`tools/launch_hidden.py` で起動して PID と起動の時刻を残す）。この時は学習の側がないので、outside_mb は GPU 全体と同じ。
1 回ごとに、かかった時間（took_s）と PowerShell の CPU の時間（ps_cpu_s）を残す（記録の重さを見るため。WMI の側の分は入らない）。
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import subprocess
import sys
import time
from pathlib import Path

MB = 1024 * 1024

# 性能カウンタのプロセスごとの値・プロセスの名前・親のプロセスを、PowerShell の 1 回の呼び出しで取る
_PS = r"""
$ErrorActionPreference = 'SilentlyContinue'
$a = (Get-Counter -Counter '\GPU Adapter Memory(*)\Dedicated Usage').CounterSamples | ForEach-Object { @{ n = $_.InstanceName; v = $_.CookedValue } }
$p = (Get-Counter -Counter '\GPU Process Memory(*)\Dedicated Usage').CounterSamples | Where-Object { $_.CookedValue -gt 0 } | ForEach-Object { @{ n = $_.InstanceName; v = $_.CookedValue } }
$w = Get-CimInstance Win32_Process | ForEach-Object { @{ pid = $_.ProcessId; ppid = $_.ParentProcessId; name = $_.Name } }
@{ adapters = @($a); procs = @($p); tree = @($w); cpu_s = (Get-Process -Id $PID).TotalProcessorTime.TotalSeconds } | ConvertTo-Json -Depth 4 -Compress
"""


def whole_mb() -> float | None:
    """nvidia-smi の GPU 全体（MiB）。取れなければ None"""
    try:
        r = subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"], capture_output=True, text=True,
                           timeout=20)
        return float(r.stdout.strip().splitlines()[0])
    except (OSError, ValueError, IndexError, subprocess.TimeoutExpired):
        return None


def descendants(tree: list[dict], roots: list[int]) -> set[int]:
    """roots とその子・孫のプロセスの番号（venv の python.exe は本体を子として起動するので、木ごとに数える）"""
    kids: dict[int, list[int]] = {}
    for t in tree:
        kids.setdefault(int(t["ppid"]), []).append(int(t["pid"]))
    out, todo = set(), list(roots)
    while todo:
        x = todo.pop()
        if x in out:
            continue
        out.add(x)
        todo += kids.get(x, [])
    return out


def parse(raw: dict, own: dict[str, int], top: int = 8) -> dict:
    """PowerShell の答え（`_PS`）から記録の行を作る。own：名前 → 見張り役が起動したプロセスの番号"""
    adapters = {a["n"]: a["v"] / MB for a in raw.get("adapters") or []}
    by_pid: dict[int, float] = {}
    for p in raw.get("procs") or []:
        try:
            pid = int(str(p["n"]).split("_")[1])
        except (IndexError, ValueError):
            continue
        by_pid[pid] = by_pid.get(pid, 0.0) + p["v"] / MB
    tree = raw.get("tree") or []
    names = {int(t["pid"]): t["name"] for t in tree}
    own_mb = {k: round(sum(by_pid.get(x, 0.0) for x in descendants(tree, [pid])), 1) for k, pid in own.items()}
    # 一番大きいアダプタが NVIDIA の GPU（この PC にはほかに使っていないアダプタがある）
    adapter = max(adapters.values()) if adapters else None
    learning = sum(own_mb.values())
    others = sorted(((v, pid) for pid, v in by_pid.items() if pid not in set().union(*(descendants(tree, [p]) for p in own.values()))),
                    reverse=True)[:top]
    return {
        "adapter_mb": None if adapter is None else round(adapter, 1),
        "own_mb": own_mb,
        "outside_mb": None if adapter is None else round(adapter - learning, 1),
        "top_others": [{"pid": pid, "name": names.get(pid, "?"), "mb": round(v, 1)} for v, pid in others],
    }


def snapshot(own: dict[str, int]) -> dict:
    """GPU 全体（nvidia-smi と性能カウンタ）・学習の側のプロセスごと・学習の外（全体 − 学習の側）・ほかの大きい順のプロセス"""
    row: dict = {"nvidia_smi_mb": whole_mb()}
    if sys.platform != "win32":
        return row
    try:
        r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", _PS], capture_output=True, text=True, timeout=60)
        raw = json.loads(r.stdout)
        row |= parse(raw, own)
        if isinstance(raw.get("cpu_s"), (int, float)):
            row["ps_cpu_s"] = round(raw["cpu_s"], 2)
    except (OSError, ValueError, subprocess.TimeoutExpired) as e:
        row["error"] = repr(e)[:200]
    return row


def start_time(hhmm: str | None, now: dt.datetime) -> dt.datetime:
    """--start の時刻（HH:MM）の次に来る時。None なら今"""
    if not hhmm:
        return now
    h, m = (int(x) for x in hhmm.split(":"))
    t = now.replace(hour=h, minute=m, second=0, microsecond=0)
    return t if t >= now else t + dt.timedelta(days=1)


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description="学習を回さずに GPU の記録だけを回す（gpu_procs.jsonl と同じ形）")
    ap.add_argument("--out", required=True)
    ap.add_argument("--interval-s", type=float, default=60.0)
    ap.add_argument("--start", default=None, help="始める時刻 HH:MM（なければ今から）")
    ap.add_argument("--hours", type=float, default=12.0)
    a = ap.parse_args(argv)
    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    begin = start_time(a.start, dt.datetime.now())
    while dt.datetime.now() < begin:
        time.sleep(min(60.0, max(1.0, (begin - dt.datetime.now()).total_seconds())))
    end = time.time() + a.hours * 3600
    while time.time() < end:
        t0 = time.time()
        row = {"time": round(t0, 1), "at": dt.datetime.now().isoformat(timespec="seconds"), "standalone": True} | snapshot({})
        row["took_s"] = round(time.time() - t0, 2)
        with open(out, "a", encoding="utf-8", newline="\n") as f:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
        time.sleep(max(0.0, a.interval_s - (time.time() - t0)))


if __name__ == "__main__":
    main()
