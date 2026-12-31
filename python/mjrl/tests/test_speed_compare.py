"""tools/speed_compare.py（段 2 の速さの線の測り方。Q-フィーバー-12 の答え、オーナー 2026-12-31）のテスト。

決めの関数（組ごとの比・中央値・幅・判定）は数で確かめ、測りの全体は、小さな python の台本を前・後に置いて回す
（CPU 時間が数えられる・固定した CPU を子が受け継ぐ・出力が違えば外・重い後は比が大きい・記録の形）。"""

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
TOOL = ROOT / "tools" / "speed_compare.py"
spec = importlib.util.spec_from_file_location("speed_compare", TOOL)
sc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sc)


def test_spread_is_max_over_min_minus_one():
    assert sc.spread([1.0, 1.01, 1.02]) == pytest.approx(0.02)
    assert sc.spread([2.0, 2.0]) == 0.0


def test_median_of_pair_ratios_decides_the_line():
    before = [1.00, 1.00, 1.00, 1.00, 1.00, 1.00, 1.00]
    # 組ごとの比 1.000・1.010・1.019・1.019・1.019・1.019・1.019 → 中央値 1.019 ≤ 1.02：内
    after = [1.000, 1.010, 1.019, 1.019, 1.019, 1.019, 1.019]
    r = sc.judge_bench(before, after, True)
    assert r["median"] == pytest.approx(1.019)
    assert r["verdict"] == sc.INSIDE
    # 中央値ちょうど 1.02 は内、1.021 は外（線は中央値で ＋2% 以内）。幅の確かめは広くして線だけを見る
    wide = {"max_spread": 1.0}
    assert sc.judge_bench([1.0] * 3, [1.0, 1.02, 1.02], True, **wide)["verdict"] == sc.INSIDE
    assert sc.judge_bench([1.0] * 3, [1.0, 1.0, 1.021], True, **wide)["verdict"] == sc.INSIDE  # 中央値 1.0
    assert sc.judge_bench([1.0] * 3, [1.0, 1.021, 1.021], True, **wide)["verdict"] == sc.OUTSIDE
    with pytest.raises(ValueError):
        sc.judge_bench([0.0], [1.0], True)


def test_ratios_are_taken_per_pair_not_from_side_medians():
    # 前の中央値・後の中央値の比なら 1.0。組ごとの比の中央値は 1.01
    before = [1.00, 1.01, 1.00]
    after = [1.01, 1.0201, 1.01]
    r = sc.judge_bench(before, after, True)
    assert r["ratios"] == pytest.approx([1.01, 1.01, 1.01])
    assert r["median"] == pytest.approx(1.01)


def test_wide_spread_on_either_side_is_no_judge():
    ok = [1.000, 1.005, 1.010, 1.015, 1.020, 1.010, 1.000]  # 幅 2.0% ちょうど：使える
    wide = [1.000, 1.005, 1.010, 1.015, 1.021, 1.010, 1.000]  # 幅 2.1%：使えない
    assert sc.judge_bench(ok, ok, True)["verdict"] == sc.INSIDE
    for before, after in [(wide, ok), (ok, wide)]:
        r = sc.judge_bench(before, after, True)
        assert r["verdict"] == sc.NO_JUDGE
        assert max(r["spread_before"], r["spread_after"]) == pytest.approx(0.021)
    # 線の外の速さでも、幅が広ければ判定しない（内とも外とも決めない）
    assert sc.judge_bench(wide, [x * 1.10 for x in ok], True)["verdict"] == sc.NO_JUDGE


def test_different_output_is_outside_whatever_the_speed():
    r = sc.judge_bench([1.0] * 7, [0.5] * 7, False)
    assert r["verdict"] == sc.OUTSIDE


def test_judge_all():
    i = {"verdict": sc.INSIDE, "same_output": True}
    o = {"verdict": sc.OUTSIDE, "same_output": True}
    n = {"verdict": sc.NO_JUDGE, "same_output": True}
    d = {"verdict": sc.OUTSIDE, "same_output": False}
    assert sc.judge_all([i, i]) == sc.INSIDE
    assert sc.judge_all([i, o]) == sc.OUTSIDE
    assert sc.judge_all([i, n]) == sc.NO_JUDGE
    assert sc.judge_all([o, n]) == sc.NO_JUDGE  # 使えない測りがあれば決めない
    assert sc.judge_all([n, d]) == sc.OUTSIDE  # 出力が違うのは、速さによらず外


def test_pairs_alternate_the_order():
    assert [sc.pair_order(i) for i in range(4)] == [("before", "after"), ("after", "before")] * 2


def test_masks_hide_only_the_time_numbers():
    obs = "observe(): 64860 observations, 595.18 us each (1 thread), digest 682ece151beb8c7f cand_x digest bf2a911e5c86bae8\n"
    bot = "elapsed=2.10s kyoku/s=95 steps/s=3389\nrare: double_ron=9\n"
    assert sc.masked(obs, sc.DEFAULT_MASKS) == "observe(): 64860 observations, _ (1 thread), digest 682ece151beb8c7f cand_x digest bf2a911e5c86bae8\n"
    assert sc.masked(bot, sc.DEFAULT_MASKS) == "_ _ _\nrare: double_ron=9\n"
    assert sc.masked(obs.replace("682e", "682f"), sc.DEFAULT_MASKS) != sc.masked(obs, sc.DEFAULT_MASKS)


WORK = """import sys
sys.path.insert(0, sys.argv[3])
import speed_compare
n = int(sys.argv[1])
s = 0
for i in range(n):
    s += i * i % 7
print("digest", sys.argv[2], "elapsed=0.12s")
print("affinity", speed_compare.affinity_of_self())
"""


def _side(tmp, name, n, digest):
    d = tmp / name
    d.mkdir()
    (d / "work.py").write_text(WORK.replace("int(sys.argv[1])", str(n)).replace("sys.argv[2]", repr(digest)), encoding="utf-8")
    return d


def _run(tmp, before, after, pairs=2, extra=()):
    # 測るのは直のプロセスだけ。venv の python.exe は本物の python を子に起動する入口なので、元の python を使う
    py = Path(getattr(sys, "_base_executable", sys.executable)).as_posix()
    tools = (ROOT / "tools").as_posix()
    out = tmp / "out"
    p = subprocess.run([sys.executable, "-I", "-X", "utf8", str(TOOL), "run", "--before", str(before), "--after", str(after),
                        "--out", str(out), "--pairs", str(pairs), "--cpu", "0",
                        "--bench", f"w={py} -I {{bin}}/work.py x x {tools}", *extra],
                       capture_output=True, text=True, encoding="utf-8", timeout=600)
    return p, out


def test_run_measures_cpu_time_on_the_pinned_cpu_and_writes_the_summary(tmp_path):
    before = _side(tmp_path, "b", 200_000, "same")
    after = _side(tmp_path, "a", 1_500_000, "same")
    p, out = _run(tmp_path, before, after)
    lines = p.stdout.splitlines()
    assert lines[-1].startswith("END "), p.stdout + p.stderr
    s = json.loads((out / "summary.json").read_text(encoding="utf-8"))
    assert s["affinity"] == [0] and s["pairs"] == 2
    (b,) = s["benches"]
    assert len(b["before"]) == len(b["after"]) == 2 and all(t > 0 for t in b["before"] + b["after"])
    assert len(b["before_user_kernel_s"]) == 2  # 参考の user ＋ kernel の秒も並べる
    assert b["same_output"] is True
    # 後は 7.5 倍の仕事：python の起動の分を見込んでも、比は 1.5 より大きい
    assert b["median"] > 1.5, b
    # 子は固定した CPU を受け継ぐ
    for f in out.glob("w_*_*.txt"):
        assert "affinity [0]" in f.read_text(encoding="utf-8")
    # 1 組ごとの比・中央値・幅・判定を、標準出力に出す
    bench = [x for x in lines if x.startswith("bench w ")]
    assert len(bench) == 1 and "median=" in bench[0] and "spread_before=" in bench[0] and "verdict=" in bench[0]
    assert len([x for x in lines if x.startswith("run w ")]) == 4
    assert p.returncode == {"inside": 0, "outside": 1, "no_judge": 2}[s["verdict"]]


def test_run_is_outside_when_the_output_differs(tmp_path):
    before = _side(tmp_path, "b", 1000, "d1")
    after = _side(tmp_path, "a", 1000, "d2")
    p, out = _run(tmp_path, before, after)
    assert p.returncode == 1, p.stdout + p.stderr
    assert p.stdout.splitlines()[-1] == "END outside"
    s = json.loads((out / "summary.json").read_text(encoding="utf-8"))
    assert s["benches"][0]["same_output"] is False


def test_missing_binary_is_an_error(tmp_path):
    (tmp_path / "b").mkdir()
    (tmp_path / "a").mkdir()
    p = subprocess.run([sys.executable, "-I", str(TOOL), "run", "--before", str(tmp_path / "b"), "--after", str(tmp_path / "a"),
                        "--out", str(tmp_path / "o"), "--bench", "x=nothing.exe --rules y"],
                       capture_output=True, text=True, encoding="utf-8", timeout=60)
    assert p.returncode == 3 and p.stdout.splitlines()[-1] == "END error"


def test_deadline_stops_the_running_measure_and_does_not_judge(tmp_path):
    before = _side(tmp_path, "b", 10**12, "same")  # 終わらない仕事
    after = _side(tmp_path, "a", 1000, "same")
    t0 = __import__("time").monotonic()
    p, out = _run(tmp_path, before, after, extra=("--deadline", "3"))
    assert p.returncode == 2 and p.stdout.splitlines()[-1] == "END no_judge", p.stdout + p.stderr
    assert any(x.startswith("deadline 3.0s passed at w before 1 ") for x in p.stdout.splitlines())
    assert __import__("time").monotonic() - t0 < 60
    assert json.loads((out / "summary.json").read_text(encoding="utf-8"))["verdict"] == "no_judge"
