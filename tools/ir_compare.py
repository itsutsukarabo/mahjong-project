"""速さの線を命令の数で決める（段 2 の T2〜T7。Q-フィーバー-16 の答え a、オーナー 2027-01-01。線と測り方は CUSTOM_TILES_PLAN §11）。

物差しは valgrind の cachegrind の Ir（命令の数、`--cache-sim=no`）。同じ bin・同じ入力なら数は揺れないので、1 回ずつ比べる。
  1. 揺れの確かめ：前の側の bin を、ベンチごとに 2 回回す。Ir の差が 0.1% を超える・出力が違う → 「判定しない」（unstable）で止まる
  2. 後の側を 1 回回し、ベンチごとに「後の Ir ÷ 前の Ir（1 回目）」が 1.02 以下で、出力（時間の数を伏せた後）が同じなら通る
  3. 通らなかったベンチは、cg_annotate の関数ごとの数の上位を前・後とも書き残す（どの道が増えたかの見立て用）
子には RAYON_NUM_THREADS・OMP_NUM_THREADS・MKL_NUM_THREADS を 1 で渡す。valgrind 自身の文は出力の比べに入れない（別のファイル）。

使い方（WSL の Ubuntu の中で）：
  python3 tools/ir_compare.py run --before DIR --after DIR --out DIR \\
    --bench "obs-tenhou=obs_bench --rules tenhou-sanma --games 20 --seed 1" ...
  --bench は「名前=コマンド」。コマンドの先頭は DIR の中の実行ファイルの名前（{bin} を書けば DIR に置き換える）。
終了コード：0 通る、1 通らない、2 判定しない（揺れ・時間切れ）、3 誤り。最後の行は END <verdict>。"""

import argparse
import json
import os
import shlex
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from speed_compare import DEFAULT_MASKS, masked, parse_bench, side_argv  # noqa: E402

LINE = 0.02  # 後 ÷ 前 が 1.02 以下なら通る
STABLE = 0.001  # 同じ bin の 2 回の差が 0.1% 以下
EPS = 1e-12
THREAD_ENV = {"RAYON_NUM_THREADS": "1", "OMP_NUM_THREADS": "1", "MKL_NUM_THREADS": "1"}


class Deadline(Exception):
    pass


def parse_ir(text):
    """cachegrind の出力ファイルから Ir（命令の数）。events: の並びと summary: の行を合わせて読む"""
    events = summary = None
    for line in text.splitlines():
        if line.startswith("events:"):
            events = line.split()[1:]
        elif line.startswith("summary:"):
            summary = [int(x) for x in line.split()[1:]]
    if events is None or summary is None or "Ir" not in events or len(summary) < len(events):
        raise ValueError("cachegrind の出力に events: と summary: の Ir がありません")
    return summary[events.index("Ir")]


def stable(ir1, ir2, limit=STABLE):
    """同じ bin の 2 回の Ir の差が limit 以下か"""
    return abs(ir2 - ir1) / ir1 <= limit + EPS


def judge_bench(before_ir, after_ir, same_output, line=LINE):
    ratio = after_ir / before_ir
    ok = same_output and ratio <= 1 + line + EPS
    return {"ratio": ratio, "same_output": same_output, "verdict": "pass" if ok else "fail"}


def judge_all(results):
    return "pass" if all(r["verdict"] == "pass" for r in results) else "fail"


def run_ir(valgrind, argv, out_dir, tag, until):
    """valgrind の cachegrind で argv を回し、(Ir, 出力の文)。出力は <tag>.txt、valgrind の文は <tag>.vg.txt、cachegrind の数は <tag>.cg"""
    cg = out_dir / f"{tag}.cg"
    out, vg = out_dir / f"{tag}.txt", out_dir / f"{tag}.vg.txt"
    cmd = [*valgrind, "--tool=cachegrind", "--cache-sim=no", f"--cachegrind-out-file={cg}", f"--log-file={vg}", *argv]
    env = os.environ | THREAD_ENV
    with open(out, "wb") as f:
        p = subprocess.Popen(cmd, stdout=f, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, env=env)
        try:
            rc = p.wait(timeout=max(0.0, until - time.monotonic()))
        except subprocess.TimeoutExpired:
            p.kill()  # 自分が起動した子
            p.wait()
            raise Deadline()
    if rc != 0:
        raise RuntimeError(f"{tag}: 終了コード {rc}（{out}・{vg}）")
    return parse_ir(cg.read_text(encoding="utf-8", errors="replace")), out.read_text(encoding="utf-8", errors="replace")


def annotate(cg_annotate, cg, dest, top=30):
    """関数ごとの数の上位（cg_annotate の出力の頭）を dest に書く。取れなくても判定は変えない"""
    try:
        r = subprocess.run([*cg_annotate, str(cg)], capture_output=True, text=True, timeout=600)
        dest.write_text("\n".join(r.stdout.splitlines()[: top + 40]) + "\n", encoding="utf-8")
    except (OSError, subprocess.SubprocessError) as e:
        dest.write_text(f"cg_annotate に失敗：{e}\n", encoding="utf-8")


def cmd_run(a):
    before, after, out = Path(a.before), Path(a.after), Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    benches = [parse_bench(b) for b in a.bench]
    for d in (before, after):
        for name, argv in benches:
            exe = Path(side_argv(argv, d)[0])
            if not exe.is_file():
                print(f"error: {exe} がありません（{name}）")
                print("END error")
                return 3
    valgrind, cg_annotate = shlex.split(a.valgrind), shlex.split(a.cg_annotate)
    until = time.monotonic() + a.deadline
    masks = DEFAULT_MASKS + list(a.mask)
    print(f"ir line={a.line} stable={STABLE} start={time.strftime('%Y-%m-%d %H:%M:%S')} threads=1")
    results, summary = [], {"line": a.line, "stable": STABLE, "benches": []}
    try:
        for name, argv in benches:
            b1, t1 = run_ir(valgrind, side_argv(argv, before), out, f"{name}_before_1", until)
            b2, t2 = run_ir(valgrind, side_argv(argv, before), out, f"{name}_before_2", until)
            same_twice = masked(t1, masks) == masked(t2, masks)
            print(f"stable {name} before_1={b1} before_2={b2} diff={abs(b2 - b1) / b1:.6f} same_output={same_twice}")
            if not (stable(b1, b2) and same_twice):
                summary["benches"].append({"name": name, "before_1": b1, "before_2": b2, "same_output_twice": same_twice})
                summary["verdict"] = "unstable"
                (out / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
                print(f"unstable {name}: 同じ bin の 2 回が合わない。判定に進まない")
                print("END unstable")
                return 2
            ai, ta = run_ir(valgrind, side_argv(argv, after), out, f"{name}_after", until)
            r = judge_bench(b1, ai, masked(t1, masks) == masked(ta, masks), a.line)
            r |= {"name": name, "before_1": b1, "before_2": b2, "after": ai}
            results.append(r)
            summary["benches"].append(r)
            print(f"bench {name} before={b1} after={ai} ratio={r['ratio']:.6f} same_output={r['same_output']} verdict={r['verdict']}")
            if r["verdict"] != "pass":
                for side in ("before_1", "after"):
                    annotate(cg_annotate, out / f"{name}_{side}.cg", out / f"{name}_{side}.top.txt")
    except Deadline:
        summary["verdict"] = "no_judge"
        (out / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"deadline {a.deadline}s passed")
        print("END no_judge")
        return 2
    except (RuntimeError, ValueError) as e:
        print(f"error: {e}")
        print("END error")
        return 3
    summary["verdict"] = judge_all(results)
    (out / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"END {summary['verdict']}")
    return 0 if summary["verdict"] == "pass" else 1


def main(argv):
    sys.stdout.reconfigure(encoding="utf-8")  # Windows の既定（cp932）でも同じ字で書く
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--before", required=True)
    r.add_argument("--after", required=True)
    r.add_argument("--out", required=True)
    r.add_argument("--bench", action="append", required=True)
    r.add_argument("--line", type=float, default=LINE)
    r.add_argument("--mask", action="append", default=[])
    r.add_argument("--valgrind", default="valgrind")
    r.add_argument("--cg-annotate", default="cg_annotate")
    r.add_argument("--deadline", type=float, default=10800)
    a = ap.parse_args(argv)
    return cmd_run(a)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
