"""測りの道具の CPU のスレッドの数（cpu_threads、オーナー 2026-12-28）：合わせて 12 以下を torch と卓に半分ずつ、interop 1、
VecEnv(threads=0) をやめる、CPU の使う量の記録。watchdog の集めの GPU の見張り（memwatch）"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

from mjrl import cpu_threads, watchdog

SRC = Path(cpu_threads.__file__).resolve().parent


def test_split_halves_the_total():
    assert cpu_threads.split(12) == (6, 6)
    assert cpu_threads.split(13) == (6, 7)
    assert cpu_threads.split(2) == (1, 1)
    assert sum(cpu_threads.split(12)) == 12
    with pytest.raises(ValueError):
        cpu_threads.split(1)


def _child(code: str, env: dict | None = None) -> dict:
    import os

    r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=300,
                       env={**os.environ, "CUDA_VISIBLE_DEVICES": "-1", **(env or {})})
    assert r.returncode == 0, r.stderr[-2000:]
    return json.loads(r.stdout.strip().splitlines()[-1])


def test_apply_sets_torch_rayon_env_and_interop_in_a_fresh_process():
    got = _child("import json,os,torch\nfrom mjrl import cpu_threads\nb=cpu_threads.env_threads()\nct=cpu_threads.apply(12)\n"
                 "print(json.dumps({'before': b, 'ct': ct, 'torch': torch.get_num_threads(), 'interop': torch.get_num_interop_threads(),"
                 "'env': [os.environ[k] for k in ('OMP_NUM_THREADS','MKL_NUM_THREADS','RAYON_NUM_THREADS')], 'after': cpu_threads.env_threads()}))",
                 {"OMP_NUM_THREADS": "", "RAYON_NUM_THREADS": ""})
    assert got["before"] == 6  # 呼ぶ前も論理コアの数（0）ではなく 12 の半分
    assert got["torch"] == 6 and got["interop"] == 1 and got["after"] == 6
    assert got["env"] == ["6", "6", "6"]
    assert got["ct"] == {"total": 12, "torch": 6, "interop": 1, "rayon": 6}


def test_no_vecenv_with_threads_zero_in_the_tools():
    """測りの道具に VecEnv(threads=0)（rayon の既定 ＝ 論理コアの数）が残っていない"""
    left = [str(p.relative_to(SRC)) for p in SRC.rglob("*.py") if "threads=0," in p.read_text(encoding="utf-8")]
    assert left == []
    for f in ("pillars.py", "dealin_rank.py"):
        assert "threads=e.threads or cpu_threads.env_threads()" in (SRC / f).read_text(encoding="utf-8")
    for f in ("recheck.py", "riichi_branch.py"):
        assert "threads=THREADS or cpu_threads.env_threads()" in (SRC / f).read_text(encoding="utf-8")


def test_measure_tools_split_the_total(monkeypatch):
    """柱 2・打ち直し・0 の測りは --threads を合わせての数として cpu_threads.apply に渡す（前は torch と卓の両方に同じ数）"""
    for f in ("pillar2_pair.py", "recheck_probe.py", "recheck_zero.py"):
        s = (SRC / f).read_text(encoding="utf-8")
        assert "cpu_threads.apply(a.threads)" in s and "torch.set_num_threads(a.threads)" not in s, f
    for f in ("recheck.py", "riichi_branch.py"):
        assert 'THREADS = ct["rayon"]' in (SRC / f).read_text(encoding="utf-8")


def test_cpu_meter_counts_all_threads():
    m = cpu_threads.CpuMeter()
    x = 0
    for i in range(2_000_000):
        x += i
    r = m.result()
    assert set(r) == {"wall_s", "cpu_s", "cpu_pct"} and r["cpu_pct"] > 0


def _run(tmp_path: Path, peaks: list[float], frac: float = 0.45) -> Path:
    run = tmp_path / "run"
    run.mkdir(parents=True)
    (run / "config.json").write_text(json.dumps({"gpu": {"memory_fraction": frac}}), encoding="utf-8")
    rows = [{"update": u + 1, "gpu": {"torch_max_allocated_collect_mb": mb, "vram_total_mb_max": 16303.0}} for u, mb in enumerate(peaks)]
    (run / "stats.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
    return run


def test_watchdog_mem_check_line_is_90pct_of_the_fraction(tmp_path):
    """線は 0.45 × 16,303 × 0.90 ＝ 6,602.7 MiB（前の fever2_memwatch.py と同じ）。越えた最初の行で止め、見た行は 2 回書かない"""
    run = _run(tmp_path, [2961.0, 6602.0, 6700.0, 6800.0])
    told: set = set()
    rows, hit = watchdog.mem_check(run, 0.90, told)
    assert [r["update"] for r in rows] == [1, 2, 3, 4]
    assert rows[0]["line_mib"] == pytest.approx(6602.7, abs=0.1) and rows[0]["limit_mib"] == pytest.approx(7336.4, abs=0.1)
    assert hit is not None and hit["update"] == 3 and hit["rule"] == "collect_mem_line"
    assert watchdog.mem_check(run, 0.90, told) == ([], None)
    assert watchdog.mem_check(_run(tmp_path / "b", [6000.0]), 0.90, set())[1] is None
    assert watchdog.mem_check(run, 0.0, set()) == ([], None)


def test_watchdog_runs_the_mem_check_by_default():
    """memwatch は run ごとに手で起動しない：watchdog の既定で回る（--collect-mem-line 0.90）。STOP の書き出しは _stopwatch で終わる"""
    s = (SRC / "watchdog.py").read_text(encoding="utf-8")
    assert '"--collect-mem-line", type=float, default=0.90' in s
    assert '"watchdog_mem_stopwatch: "' in s
    from mjrl.train import stop_reason_of

    assert stop_reason_of("watchdog_mem_stopwatch: [{}]") == "stop_rule"


def test_apply_split_for_the_training_run():
    """新しい ② の T2（torch 4・卓 8）：別々の数を決める（2026-12-28 20:30）"""
    got = _child("import json,os,torch\nfrom mjrl import cpu_threads\nct=cpu_threads.apply_split(4, 8)\n"
                 "print(json.dumps({'ct': ct, 'torch': torch.get_num_threads(), 'env': [os.environ[k] for k in ('OMP_NUM_THREADS','MKL_NUM_THREADS','RAYON_NUM_THREADS')],"
                 "'vec': cpu_threads.env_threads()}))")
    assert got["ct"] == {"total": 12, "torch": 4, "interop": 1, "rayon": 8}
    assert got["torch"] == 4 and got["env"] == ["4", "4", "8"] and got["vec"] == 8


def test_train_applies_the_threads_only_when_set():
    """train.py は env.torch_threads が 1 以上の時だけ決める（0 は前のまま。D-147 の学習の hash の数は 12 で固定されたまま）"""
    src = (Path(__file__).resolve().parents[1] / "src" / "mjrl" / "train.py").read_text(encoding="utf-8")
    assert "if cfg.env.torch_threads > 0:" in src and "apply_split(cfg.env.torch_threads, cfg.env.threads or cfg.env.torch_threads)" in src
    from mjrl.config import EnvCfg

    assert EnvCfg().torch_threads == 0
