#!/usr/bin/env python3
"""前と後の 2 つの組み立ての速さを比べる（段 2 の速さの線。Q-フィーバー-12 の答え、オーナー 2026-12-31）。

  python -I -X utf8 tools/speed_compare.py run --before DIR --after DIR --out DIR \\
      --bench "obs-tenhou=obs_bench.exe --rules tenhou-sanma --games 200 --seed 1" [--bench ...] \\
      [--pairs 7] [--cpu N] [--line 0.02] [--spread 0.02] [--mask REGEX ...]

測り方（測る前に固定した。変えるのは決めの線の変更なので、オーナーに聞く）：
  1. 物差しは、測るプロセスの CPU 時間。壁の時計ではない。Windows は QueryProcessCycleTime（プロセスのスレッドが CPU を使った間の、
     一定の速さの数え。GetProcessTimes の user ＋ kernel は 15.6 ms 刻みで、2 秒の測りで ±0.8% になるため。参考に記録へ並べる）、
     ほかの OS は wait4 の user ＋ kernel。数えるのは直に起動した 1 つのプロセスだけ（その子は数えない。venv の python.exe のような入口を測らない）
  2. 測るプロセスを、決まった 1 つの論理 CPU（＝1 つの物理コアの上）に固定する。自分の affinity を先に決め、子はそれを受け継ぐ
  3. 前と後を交互に `--pairs` 組（既定 7）回す（組ごとに前・後の順を入れ替える）。組ごとの「後 ÷ 前」の中央値で決める
  4. 先に使えるかを確かめる：同じ側どうしの幅（最大 ÷ 最小 − 1）が、前・後のどちらかで `--spread`（既定 2%）を超えたら
     「判定しない」（線の内とも外とも決めない。時間をおいて測り直す。3 回続けて判定できなければ、測り直さずに数を報告する）
  5. 線：中央値が 1 ＋ `--line`（既定 2%）以下で、出力（`--mask` で時間の数を伏せた後）が前と後で同じなら「線の内」

上限 `--deadline`（秒、既定 5400）を越えたら、回している測りを止めて「判定しない」で終わる（Idle の優先度で 1 つの CPU に固定すると、
ほかの重い処理で CPU が 100% の間は少しも進まない。2026-12-31 15:35〜16:00 に 1 回目も終わらなかった）。

結果は `--out` の summary.json と、標準出力（1 行ずつ：組ごとの比・中央値・幅・判定）。最後の行は `END <判定>`。
終了コード：0 線の内、1 線の外、2 判定しない、3 使い方・起動の誤り。

`--bench` の ARGS の最初の語は、--before・--after のフォルダの中の実行ファイルの名前。ARGS に `{bin}` があれば、
最初の語をフォルダの中と見なさず、`{bin}` をその側のフォルダに置き換える（例：`py=python {bin}/work.py`）。標準ライブラリだけ。
"""
import argparse
import json
import os
import re
import shlex
import statistics
import subprocess
import sys
import time
from pathlib import Path

DEFAULT_MASKS = [r"[0-9.]+ us each", r"elapsed=[0-9.]+s", r"kyoku/s=[0-9.]+", r"steps/s=[0-9.]+"]

INSIDE, OUTSIDE, NO_JUDGE = "inside", "outside", "no_judge"


# ---- 決め（純粋な関数。テストはここを確かめる） ----

def spread(xs):
    """同じ側どうしの幅：最大 ÷ 最小 − 1"""
    return max(xs) / min(xs) - 1.0


EPS = 1e-9  # 浮動小数の丸めで、ちょうど線・幅の上の値を外にしない


def judge_bench(before, after, same_output, line=0.02, max_spread=0.02):
    """1 つの測り（before[i]・after[i] は組 i の CPU 時間）の判定。dict を返す"""
    if len(before) != len(after) or not before:
        raise ValueError("before and after need the same number of pairs (>= 1)")
    if min(before) <= 0 or min(after) <= 0:
        raise ValueError("cpu time must be > 0")
    ratios = [a / b for b, a in zip(before, after)]
    med = statistics.median(ratios)
    sb, sa = spread(before), spread(after)
    if not same_output:
        verdict = OUTSIDE  # 動きが変わった。速さによらず外
    elif sb > max_spread + EPS or sa > max_spread + EPS:
        verdict = NO_JUDGE
    elif med <= 1.0 + line + EPS:
        verdict = INSIDE
    else:
        verdict = OUTSIDE
    return {"ratios": ratios, "median": med, "spread_before": sb, "spread_after": sa,
            "same_output": same_output, "verdict": verdict}


def judge_all(results):
    """全部の測りの判定：出力が違う・使える測りで線の外 → 外。それ以外で判定しないものが 1 つでも → 判定しない。全部内 → 内"""
    vs = [r["verdict"] for r in results]
    if any(r["verdict"] == OUTSIDE and not r["same_output"] for r in results):
        return OUTSIDE
    if NO_JUDGE in vs:
        return NO_JUDGE
    return OUTSIDE if OUTSIDE in vs else INSIDE


def masked(text, masks):
    for m in masks:
        text = re.sub(m, "_", text)
    return text


def pair_order(i):
    """組 i（0 から）の順：偶数は 前→後、奇数は 後→前"""
    return ("before", "after") if i % 2 == 0 else ("after", "before")


# ---- 測り（OS に頼る所） ----

def pin_self(cpu):
    """自分を論理 CPU `cpu` に固定する（子は受け継ぐ）。固定した後の CPU の集合を返す"""
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes
        k = ctypes.WinDLL("kernel32", use_last_error=True)
        k.GetCurrentProcess.restype = wintypes.HANDLE
        k.SetProcessAffinityMask.argtypes = [wintypes.HANDLE, ctypes.c_size_t]
        k.SetProcessAffinityMask.restype = wintypes.BOOL
        if not k.SetProcessAffinityMask(k.GetCurrentProcess(), 1 << cpu):
            raise OSError(ctypes.get_last_error(), "SetProcessAffinityMask")
        return affinity_of_self()
    os.sched_setaffinity(0, {cpu})
    return sorted(os.sched_getaffinity(0))


def affinity_of_self():
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes
        k = ctypes.WinDLL("kernel32", use_last_error=True)
        k.GetCurrentProcess.restype = wintypes.HANDLE
        proc, sysm = ctypes.c_size_t(), ctypes.c_size_t()
        k.GetProcessAffinityMask.argtypes = [wintypes.HANDLE, ctypes.POINTER(ctypes.c_size_t), ctypes.POINTER(ctypes.c_size_t)]
        if not k.GetProcessAffinityMask(k.GetCurrentProcess(), ctypes.byref(proc), ctypes.byref(sysm)):
            raise OSError(ctypes.get_last_error(), "GetProcessAffinityMask")
        return [i for i in range(64) if proc.value >> i & 1]
    return sorted(os.sched_getaffinity(0))


def default_cpu():
    """既定の論理 CPU：一番後ろの物理コアの、最初の論理 CPU（割り込みの多い 0 番を避ける）［推測：論理 2k・2k+1 が同じ物理コア］"""
    n = os.cpu_count() or 1
    return max(0, n - 2) if n >= 2 else 0


class Deadline(Exception):
    pass


def run_cpu_time(argv, out_path, until=None):
    """argv を回し、(物差しの CPU 時間, 終了コード, 参考の user ＋ kernel の秒)。出力（標準出力と標準エラー）は out_path へ。
    物差しは Windows では QueryProcessCycleTime の数（単位は数え。比だけを使う）、ほかでは秒"""
    with open(out_path, "wb") as out:
        p = subprocess.Popen(argv, stdout=out, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
        if sys.platform != "win32":
            # POSIX では子を刈り取る wait4 が CPU 時間を返す。先に p.wait() で刈り取ると wait4 が子を見つけられない
            # （ChildProcessError。2026-12-31 の CI run 52932671352、ubuntu）。期限までは WNOHANG で見る
            while True:
                pid, status, ru = os.wait4(p.pid, os.WNOHANG if until is not None else 0)
                if pid != 0:
                    break
                if time.monotonic() >= until:
                    p.kill()  # 自分が起動した子
                    os.wait4(p.pid, 0)
                    p.returncode = -9
                    raise Deadline()
                time.sleep(0.05)
            p.returncode = os.waitstatus_to_exitcode(status)
            t = ru.ru_utime + ru.ru_stime
            return t, p.returncode, t
        if until is not None:
            try:
                p.wait(timeout=max(0.0, until - time.monotonic()))
            except subprocess.TimeoutExpired:
                p.kill()  # 自分が起動した子（開いたハンドルで止める）
                p.wait()
                raise Deadline()
        rc = p.wait()
        import ctypes
        from ctypes import wintypes
        k = ctypes.WinDLL("kernel32", use_last_error=True)
        ft = [wintypes.FILETIME() for _ in range(4)]
        k.GetProcessTimes.argtypes = [wintypes.HANDLE] + [ctypes.POINTER(wintypes.FILETIME)] * 4
        h = int(p._handle)
        if not k.GetProcessTimes(h, *[ctypes.byref(f) for f in ft]):
            raise OSError(ctypes.get_last_error(), "GetProcessTimes")
        cyc = ctypes.c_uint64()
        k.QueryProcessCycleTime.argtypes = [wintypes.HANDLE, ctypes.POINTER(ctypes.c_uint64)]
        if not k.QueryProcessCycleTime(h, ctypes.byref(cyc)):
            raise OSError(ctypes.get_last_error(), "QueryProcessCycleTime")
        def secs(f):
            return ((f.dwHighDateTime << 32) | f.dwLowDateTime) / 1e7
        return float(cyc.value), rc, secs(ft[2]) + secs(ft[3])


def uses_bin(argv):
    return any("{bin}" in x for x in argv)


def side_argv(argv, d):
    """その側のフォルダ d で回す argv"""
    if uses_bin(argv):
        return [x.replace("{bin}", str(d)) for x in argv]
    return [str(d / argv[0])] + argv[1:]


def parse_bench(s):
    name, sep, args = s.partition("=")
    if not sep or not name or not args.strip():
        raise argparse.ArgumentTypeError(f"--bench wants NAME=EXE ARGS..., got {s!r}")
    return name, shlex.split(args)


def cmd_run(a):
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    sides = {"before": Path(a.before), "after": Path(a.after)}
    for name, argv in a.bench:
        for side, d in sides.items():
            if not uses_bin(argv) and not (d / argv[0]).is_file():
                print(f"missing {side} binary: {d / argv[0]}", flush=True)
                print("END error")
                return 3
    cpu = default_cpu() if a.cpu is None else a.cpu
    pinned = pin_self(cpu)
    print(f"pinned cpu={cpu} affinity={pinned} pairs={a.pairs} line={a.line} spread={a.spread} start={time.strftime('%Y-%m-%d %H:%M:%S')}", flush=True)
    until = time.monotonic() + a.deadline
    times = {name: {"before": [], "after": []} for name, _ in a.bench}
    secs = {name: {"before": [], "after": []} for name, _ in a.bench}
    outputs = {name: {"before": set(), "after": set()} for name, _ in a.bench}
    for i in range(a.pairs):
        for side in pair_order(i):
            for name, argv in a.bench:
                path = out / f"{name}_{side}_{i + 1}.txt"
                try:
                    t, rc, sec = run_cpu_time(side_argv(argv, sides[side]), path, until)
                except Deadline:
                    print(f"deadline {a.deadline}s passed at {name} {side} {i + 1} {time.strftime('%H:%M:%S')}", flush=True)
                    (out / "summary.json").write_text(json.dumps({"verdict": NO_JUDGE, "deadline": a.deadline}), encoding="utf-8")
                    print(f"END {NO_JUDGE}")
                    return 2
                if rc != 0:
                    print(f"{name} {side} {i + 1} exited with {rc} (see {path})", flush=True)
                    print("END error")
                    return 3
                times[name][side].append(t)
                secs[name][side].append(sec)
                outputs[name][side].add(masked(path.read_text(encoding="utf-8", errors="replace"), a.mask))
                print(f"run {name} {side} {i + 1} {time.strftime('%H:%M:%S')} cpu={t:.0f} cpu_s={sec:.4f}", flush=True)
    results = []
    for name, _ in a.bench:
        o = outputs[name]
        same = len(o["before"]) == 1 and o["before"] == o["after"]
        r = judge_bench(times[name]["before"], times[name]["after"], same, a.line, a.spread)
        r.update(name=name, before=times[name]["before"], after=times[name]["after"],
                 before_user_kernel_s=secs[name]["before"], after_user_kernel_s=secs[name]["after"])
        results.append(r)
        print(f"bench {name} ratios=[{', '.join(f'{x:.4f}' for x in r['ratios'])}] median={r['median']:.4f} "
              f"spread_before={r['spread_before']:.4f} spread_after={r['spread_after']:.4f} same_output={same} verdict={r['verdict']}", flush=True)
    total = judge_all(results)
    (out / "summary.json").write_text(json.dumps({"cpu": cpu, "affinity": pinned, "pairs": a.pairs, "line": a.line,
                                                 "spread": a.spread, "verdict": total, "benches": results}, indent=1),
                                      encoding="utf-8")
    print(f"END {total}")
    return {INSIDE: 0, OUTSIDE: 1, NO_JUDGE: 2}[total]


def main(argv):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--before", required=True)
    r.add_argument("--after", required=True)
    r.add_argument("--out", required=True)
    r.add_argument("--bench", action="append", type=parse_bench, required=True)
    r.add_argument("--pairs", type=int, default=7)
    r.add_argument("--cpu", type=int, default=None)
    r.add_argument("--line", type=float, default=0.02)
    r.add_argument("--spread", type=float, default=0.02)
    r.add_argument("--mask", action="append", default=None)
    r.add_argument("--deadline", type=float, default=5400.0)
    a = ap.parse_args(argv)
    if a.mask is None:
        a.mask = list(DEFAULT_MASKS)
    if a.pairs < 1:
        ap.error("--pairs must be >= 1")
    return cmd_run(a)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
