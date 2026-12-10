"""PC 本体のメモリ（2026-12-10、オーナーの指示：③ の始めで学習のプロセスが 34GB になり空きが 3.8GB まで減った）。

- free_gb：PC 全体の空きの物理メモリ（GB）
- process_gb：今のプロセスの使っている物理メモリ（ワーキングセット）とその最大（GB）
psutil を使わない（Windows は kernel32・psapi、ほかは /proc）
"""

from __future__ import annotations

import ctypes
import os
import sys

GB = 1024**3


def free_gb() -> float:
    if sys.platform == "win32":
        class MemStatus(ctypes.Structure):
            _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong), ("ullTotalPhys", ctypes.c_ulonglong),
                        ("ullAvailPhys", ctypes.c_ulonglong), ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                        ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                        ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]

        st = MemStatus()
        st.dwLength = ctypes.sizeof(MemStatus)
        ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st))
        return st.ullAvailPhys / GB
    with open("/proc/meminfo", encoding="ascii") as f:
        for ln in f:
            if ln.startswith("MemAvailable:"):
                return int(ln.split()[1]) * 1024 / GB
    return float("nan")


def process_gb() -> dict[str, float]:
    """今のプロセスの物理メモリ（rss）と、プロセスが始まってからの最大（peak）"""
    if sys.platform == "win32":
        class Counters(ctypes.Structure):
            _fields_ = [("cb", ctypes.c_ulong), ("PageFaultCount", ctypes.c_ulong), ("PeakWorkingSetSize", ctypes.c_size_t),
                        ("WorkingSetSize", ctypes.c_size_t), ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                        ("QuotaPagedPoolUsage", ctypes.c_size_t), ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                        ("QuotaNonPagedPoolUsage", ctypes.c_size_t), ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t)]

        c = Counters()
        c.cb = ctypes.sizeof(Counters)
        k32 = ctypes.windll.kernel32
        k32.GetCurrentProcess.restype = ctypes.c_void_p  # 疑似ハンドル -1 を 64 ビットのまま渡す
        gpmi = ctypes.windll.psapi.GetProcessMemoryInfo
        gpmi.argtypes = [ctypes.c_void_p, ctypes.POINTER(Counters), ctypes.c_ulong]
        gpmi(k32.GetCurrentProcess(), ctypes.byref(c), c.cb)
        return {"rss": c.WorkingSetSize / GB, "peak": c.PeakWorkingSetSize / GB}
    out = {"rss": float("nan"), "peak": float("nan")}
    with open(f"/proc/{os.getpid()}/status", encoding="ascii") as f:
        for ln in f:
            if ln.startswith("VmRSS:"):
                out["rss"] = int(ln.split()[1]) * 1024 / GB
            elif ln.startswith("VmHWM:"):
                out["peak"] = int(ln.split()[1]) * 1024 / GB
    return out
