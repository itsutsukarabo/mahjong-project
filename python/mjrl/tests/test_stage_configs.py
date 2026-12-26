"""文書で決めた値と段の設定の突き合わせ（学習の穴の洗い出し G3、オーナー 2026-12-26）。

1. configs/decided_values.toml の決めの 1 行ずつ：当てはまる段の設定（configs/<名前>.toml を読んだ Config）の値が決めと同じ。
   known_deviation の印がある決めは、その段が本当に違っていること（直したら印を外す。新しい違いは印がないので落ちる）
2. 守りと見張りが「その段の評価の形（門・柱）で記録のファイルを書く」こと：小さい設定（tiny-test）を門の形で 1 回回し、
   打ち方の指標（behavior.jsonl）・極端な値の見張り（extreme.jsonl）・D-055 の判定（curriculum.jsonl）が書かれる。
   柱の形は tests/test_pillars.py の test_pillars_run_the_gate_side_watches_and_the_extreme_watch
"""

from __future__ import annotations

import tomllib
from pathlib import Path

import pytest

from mjrl.config import load
from mjrl.stats import read_jsonl

CONFIGS = Path(__file__).resolve().parents[1] / "configs"
DECIDED = CONFIGS / "decided_values.toml"


def decided() -> list[dict]:
    with open(DECIDED, "rb") as f:
        return tomllib.load(f)["decided"]


def value_of(cfg, key: str):
    x = cfg
    for p in key.split("."):
        x = getattr(x, p)
    return x


def holds(op: str, got, want) -> bool:
    if op == "eq":
        return got == pytest.approx(want) if isinstance(want, float) else got == want
    if op == "gt":
        return got > want
    raise ValueError(f"unknown op {op!r}")


CASES = [(i, name) for i, d in enumerate(decided()) for name in d["configs"]]


def test_the_table_is_well_formed():
    rows = decided()
    assert rows
    for d in rows:
        assert set(d) <= {"configs", "key", "op", "value", "source", "known_deviation"}, d
        assert d["configs"] and d["source"] and d["op"] in ("eq", "gt"), d
        for name in d["configs"]:
            assert (CONFIGS / f"{name}.toml").exists(), name


@pytest.mark.parametrize(("i", "name"), CASES, ids=[f"{decided()[i]['key']}-{n}" for i, n in CASES])
def test_stage_configs_follow_the_decided_values(i, name):
    d = decided()[i]
    cfg = load(CONFIGS / f"{name}.toml")
    got = value_of(cfg, d["key"])
    ok = holds(d["op"], got, d["value"])
    if "known_deviation" in d:
        # 分かっている違い：まだ違っていること（直したら decided_values.toml の印を外す）
        assert not ok, f"{name}: {d['key']} = {got!r} now follows {d['source']}; remove known_deviation"
    else:
        assert ok, f"{name}: {d['key']} = {got!r}, decided {d['op']} {d['value']!r} ({d['source']})"


def test_gate_scheme_writes_the_watch_records(tmp_path):
    """門の形（新しいフィーバーの① の形）で 1 回評価すると、打ち方の指標・極端な値の見張り・D-055 の判定が書かれる。
    D-117 の頭の見張り（heads_eval.jsonl）は、学習の記録に頭の損失がある時だけ書く"""
    from test_mjrl import run_updates
    from mjrl.evaluate import Evaluator

    cfg = load(CONFIGS / "tiny-test.toml")
    e = cfg.eval
    assert e.scheme == "" and not e.gate
    e.every, e.modes, e.rating_mode, e.walls = 2, ("greedy",), "greedy", 2
    e.behavior_games = 6
    run = tmp_path / "r"
    run_updates(run, cfg, 2)
    ev = Evaluator(run)
    pend = ev.pending()
    assert pend
    for p in pend:
        ev.evaluate(p)
    ups = [r["update"] for r in read_jsonl(run / "eval.jsonl")]
    assert ups and [r["update"] for r in read_jsonl(run / "behavior.jsonl")] == ups
    ex = read_jsonl(run / "extreme.jsonl")
    assert [r["update"] for r in ex] == ups and all("decision_flags" in r and "kyoku_flags" in r for r in ex)
    assert [r["update"] for r in read_jsonl(run / "curriculum.jsonl")] == ups
    heads_rows = any(k.startswith("heads_fresh_") for s in read_jsonl(run / "stats.jsonl") for k in s.get("train", {}))
    assert (run / "heads_eval.jsonl").exists() == heads_rows
    assert not (run / "STOP").exists() or "gate reached" in (run / "STOP").read_text(encoding="utf-8")
