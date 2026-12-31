"""tools/ir_compare.py（段 2 の速さの線を命令の数で決める。Q-フィーバー-16 の答え a、オーナー 2027-01-01）のテスト。

決めの関数（Ir の読み方・比・線・揺れの確かめ）は数で確かめ、全体は偽の valgrind（子を回し、子の出力の「ir N」を
cachegrind の形で書く python の台本）で回す。本物の valgrind は WSL の Ubuntu の中だけにあるので、ここでは使わない。"""

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
TOOL = ROOT / "tools" / "ir_compare.py"
sys.path.insert(0, str(ROOT / "tools"))
spec = importlib.util.spec_from_file_location("ir_compare", TOOL)
ic = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ic)

# cachegrind 3.22 の出力の形（--cache-sim=no）
CG = """# callgrind format
version: 1
creator: callgrind-3.22.0
pid: 1
cmd:  ./obs_bench --rules tenhou-sanma
part: 1
desc: I1 cache:
positions: line
events: Ir
summary: 123456789
fl=src/x.rs
fn=main
1 10
"""


def test_parse_ir_reads_the_summary_of_the_ir_event():
    assert ic.parse_ir(CG) == 123456789
    # ほかの事象が並んでいても Ir の列を読む
    assert ic.parse_ir("events: Dr Ir Dw\nsummary: 5 77 9\n") == 77
    with pytest.raises(ValueError):
        ic.parse_ir("events: Dr\nsummary: 5\n")
    with pytest.raises(ValueError):
        ic.parse_ir("events: Ir\n")


def test_line_is_after_over_before_at_most_1_02_with_the_same_output():
    assert ic.judge_bench(1_000_000, 1_020_000, True)["verdict"] == "pass"  # ちょうど 1.02 は通る
    assert ic.judge_bench(1_000_000, 1_020_001, True)["verdict"] == "fail"
    assert ic.judge_bench(1_000_000, 900_000, True)["verdict"] == "pass"
    assert ic.judge_bench(1_000_000, 1_000_000, False)["verdict"] == "fail"  # 出力が違えば外
    assert ic.judge_bench(200, 201, True)["ratio"] == pytest.approx(1.005)
    assert ic.judge_all([{"verdict": "pass"}, {"verdict": "pass"}]) == "pass"
    assert ic.judge_all([{"verdict": "pass"}, {"verdict": "fail"}]) == "fail"


def test_stable_allows_at_most_0_1_percent():
    assert ic.stable(1_000_000, 1_000_000)
    assert ic.stable(1_000_000, 1_001_000)  # ちょうど 0.1%
    assert not ic.stable(1_000_000, 1_001_001)
    assert ic.stable(1_000_000, 999_000)
    assert not ic.stable(1_000_000, 998_999)


FAKE_VG = """import re, subprocess, sys
a = sys.argv[1:]
assert a[0] == "--tool=cachegrind" and a[1] == "--cache-sim=no", a
cg = a[2].split("=", 1)[1]
log = a[3].split("=", 1)[1]
r = subprocess.run(a[4:], capture_output=True, text=True)
# 本物の bin は ir の行を書かない：数は cachegrind のファイルだけに出し、子の出力からは外して渡す
sys.stdout.write("".join(x for x in r.stdout.splitlines(True) if not x.startswith("ir ")))
open(log, "w").write("==1== Cachegrind, a cache and branch-prediction profiler\\n")
n = int(re.search(r"^ir (\\d+)$", r.stdout, re.M).group(1))
open(cg, "w").write(f"events: Ir\\nsummary: {n}\\nfn=work\\n1 {n}\\n")
sys.exit(r.returncode)
"""
FAKE_ANNOTATE = """import sys
print("Ir  file:function")
print(open(sys.argv[1]).read())
"""
# ir の数は台本に書く。COUNTER があれば回すたびに 1 ずつ増やす（揺れる bin）
WORK = """import os, sys
from pathlib import Path
n = IR
c = Path(__file__).with_name("count")
if WOBBLE:
    k = int(c.read_text()) if c.exists() else 0
    c.write_text(str(k + 1))
    n += k * 10_000
print("digest", DIGEST, "elapsed=0.12s")
print("ir", n)
print("threads", os.environ.get("RAYON_NUM_THREADS"), os.environ.get("OMP_NUM_THREADS"), os.environ.get("MKL_NUM_THREADS"))
"""


def _side(tmp, name, ir, digest="d", wobble=False):
    d = tmp / name
    d.mkdir()
    (d / "work.py").write_text(WORK.replace("IR", str(ir)).replace("DIGEST", repr(digest)).replace("WOBBLE", str(wobble)), encoding="utf-8")
    return d


def _run(tmp, before, after):
    py = Path(sys.executable).as_posix()
    (tmp / "vg.py").write_text(FAKE_VG, encoding="utf-8")
    (tmp / "ann.py").write_text(FAKE_ANNOTATE, encoding="utf-8")
    out = tmp / "out"
    p = subprocess.run([sys.executable, "-I", "-X", "utf8", str(TOOL), "run", "--before", str(before), "--after", str(after),
                        "--out", str(out), "--valgrind", f"{py} -I {(tmp / 'vg.py').as_posix()}",
                        "--cg-annotate", f"{py} -I {(tmp / 'ann.py').as_posix()}",
                        "--bench", f"w={py} -I {{bin}}/work.py"],
                       capture_output=True, text=True, encoding="utf-8", timeout=300)
    return p, out


def test_run_passes_inside_the_line_and_writes_the_summary(tmp_path):
    p, out = _run(tmp_path, _side(tmp_path, "b", 1_000_000), _side(tmp_path, "a", 1_015_000))
    assert p.returncode == 0, p.stdout + p.stderr
    lines = p.stdout.splitlines()
    assert lines[-1] == "END pass"
    assert "stable w before_1=1000000 before_2=1000000 diff=0.000000 same_output=True" in lines
    assert any(x.startswith("bench w before=1000000 after=1015000 ratio=1.015000 same_output=True verdict=pass") for x in lines)
    s = json.loads((out / "summary.json").read_text(encoding="utf-8"))
    assert s["verdict"] == "pass" and s["benches"][0]["after"] == 1_015_000
    # 子は 1 スレッドの値を受け取る。valgrind 自身の文は出力の比べに入らない（別のファイル）
    assert "threads 1 1 1" in (out / "w_after.txt").read_text(encoding="utf-8")
    assert "Cachegrind" not in (out / "w_after.txt").read_text(encoding="utf-8")
    assert "Cachegrind" in (out / "w_after.vg.txt").read_text(encoding="utf-8")


def test_run_fails_over_the_line_and_keeps_the_top_functions(tmp_path):
    p, out = _run(tmp_path, _side(tmp_path, "b", 1_000_000), _side(tmp_path, "a", 1_030_000))
    assert p.returncode == 1 and p.stdout.splitlines()[-1] == "END fail", p.stdout + p.stderr
    for side in ("before_1", "after"):
        assert "fn=work" in (out / f"w_{side}.top.txt").read_text(encoding="utf-8")


def test_run_fails_when_the_output_differs(tmp_path):
    p, out = _run(tmp_path, _side(tmp_path, "b", 1_000_000, "d1"), _side(tmp_path, "a", 1_000_000, "d2"))
    assert p.returncode == 1 and p.stdout.splitlines()[-1] == "END fail", p.stdout + p.stderr
    assert json.loads((out / "summary.json").read_text(encoding="utf-8"))["benches"][0]["same_output"] is False


def test_run_stops_without_judging_when_the_same_bin_is_not_stable(tmp_path):
    # 前の側が回すたびに 1% 増える：判定に進まず、後の側は回さない
    p, out = _run(tmp_path, _side(tmp_path, "b", 1_000_000, wobble=True), _side(tmp_path, "a", 1_000_000))
    assert p.returncode == 2 and p.stdout.splitlines()[-1] == "END unstable", p.stdout + p.stderr
    assert not (out / "w_after.txt").exists()
    assert json.loads((out / "summary.json").read_text(encoding="utf-8"))["verdict"] == "unstable"


def test_missing_binary_is_an_error(tmp_path):
    (tmp_path / "b").mkdir()
    (tmp_path / "a").mkdir()
    p = subprocess.run([sys.executable, "-I", str(TOOL), "run", "--before", str(tmp_path / "b"), "--after", str(tmp_path / "a"),
                        "--out", str(tmp_path / "o"), "--bench", "x=nothing --rules y"],
                       capture_output=True, text=True, encoding="utf-8", timeout=60)
    assert p.returncode == 3 and p.stdout.splitlines()[-1] == "END error"
