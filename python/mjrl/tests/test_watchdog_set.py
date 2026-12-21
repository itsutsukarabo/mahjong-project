"""再開の時の `--set` が評価のプロセスにも届くこと（CURRICULUM_V2 §17.8、オーナー 2026-12-22）。

新②の柱の試し（2026-12-21）で、再開の時に学習へ渡した評価の設定が、config.json を読む評価のプロセスに届かなかった。
見張り役（mjrl.watchdog）が、学習と評価を起動する前に config.json へ上書きを書く
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from mjrl.config import apply_sets, from_dict

CONFIGS = Path(__file__).resolve().parents[1] / "configs"


def test_apply_sets_reads_toml_values_and_keeps_the_input():
    d = {"eval": {"p2_eps": 0.0123, "gate": "vs_past_best"}, "stop_at_update": 5}
    out = apply_sets(d, ["eval.p2_eps=0.5", 'eval.gate=""', 'eval.p2_opponents=["a=x.pt", "b=y.pt"]', "pool.active_k=3"])
    assert out["eval"] == {"p2_eps": 0.5, "gate": "", "p2_opponents": ["a=x.pt", "b=y.pt"]}
    assert out["pool"] == {"active_k": 3}
    assert d["eval"] == {"p2_eps": 0.0123, "gate": "vs_past_best"}  # 元の辞書は変えない
    with pytest.raises(ValueError, match="unknown config key eval.no_such_key"):
        from_dict(apply_sets(d, ["eval.no_such_key=1"]))


def _env() -> dict:
    return {**os.environ, "CUDA_VISIBLE_DEVICES": "-1"}


def test_watchdog_resume_writes_sets_to_config_json_for_the_evaluator(tmp_path):
    run = tmp_path / "r"
    r = subprocess.run([sys.executable, "-m", "mjrl.train", "--config", str(CONFIGS / "tiny-test.toml"), "--run-dir", str(run),
                        "--max-updates", "2"], capture_output=True, text=True, timeout=600, env=_env())
    assert r.returncode == 0, r.stderr[-2000:]
    before = json.loads((run / "config.json").read_text(encoding="utf-8"))
    assert before["eval"]["p2_eps"] != 0.5
    # 再開：学習の時間はほぼ 0（すぐに終わる）。評価の設定を 2 つと、学習だけの設定を 1 つ変える
    sets = ["eval.p2_eps=0.5", "eval.p1_walls=123", f"ppo.lr={before['ppo']['lr']}"]
    args = [sys.executable, "-m", "mjrl.watchdog", "--config", str(CONFIGS / "tiny-test.toml"), "--run-dir", str(run), "--hours", "0.0001",
            "--no-eval", "--gpu-log-s", "0"]
    for s in sets:
        args += ["--set", s]
    r = subprocess.run(args, capture_output=True, text=True, timeout=600, env=_env())
    assert r.returncode == 0, r.stdout[-2000:] + r.stderr[-2000:]
    after = json.loads((run / "config.json").read_text(encoding="utf-8"))
    assert after["eval"]["p2_eps"] == 0.5 and after["eval"]["p1_walls"] == 123
    # 上書きしていない値はそのまま
    rest = lambda d: {k: v for k, v in d.items() if k != "eval"} | {"eval": {k: v for k, v in d["eval"].items() if k not in ("p2_eps", "p1_walls")}}
    assert rest(after) == rest(before)
    ev = [json.loads(x) for x in (run / "watchdog.jsonl").read_text(encoding="utf-8").splitlines()]
    cs = [e for e in ev if e["event"] == "config_set"]
    assert len(cs) == 1
    assert cs[0]["changed"] == {"eval.p2_eps": [before["eval"]["p2_eps"], 0.5], "eval.p1_walls": [before["eval"]["p1_walls"], 123]}
    assert json.loads((run / cs[0]["backup"]).read_text(encoding="utf-8")) == before
    # config_set は学習・評価の起動より前
    kinds = [e["event"] for e in ev]
    assert kinds.index("config_set") < kinds.index("start")
    # 評価のプロセスが読む設定（Evaluator は config.json から作る）
    from mjrl.evaluate import Evaluator

    e = Evaluator(run)
    assert e.cfg.eval.p2_eps == 0.5 and e.cfg.eval.p1_walls == 123
    # 同じ --set で再開し直しても、もう変わらない（記録も足さない）
    r = subprocess.run(args, capture_output=True, text=True, timeout=600, env=_env())
    assert r.returncode == 0
    ev2 = [json.loads(x) for x in (run / "watchdog.jsonl").read_text(encoding="utf-8").splitlines()]
    assert sum(e["event"] == "config_set" for e in ev2) == 1


def test_watchdog_refuses_unknown_keys_before_starting(tmp_path):
    run = tmp_path / "r"
    run.mkdir()
    (run / "config.json").write_text(json.dumps(from_dict({}).to_dict()), encoding="utf-8")
    r = subprocess.run([sys.executable, "-m", "mjrl.watchdog", "--config", str(CONFIGS / "tiny-test.toml"), "--run-dir", str(run), "--hours", "0.0001",
                        "--no-eval", "--gpu-log-s", "0", "--set", "eval.no_such_key=1"], capture_output=True, text=True, timeout=120, env=_env())
    assert r.returncode != 0 and "unknown config key eval.no_such_key" in r.stderr
    ev = [json.loads(x)["event"] for x in (run / "watchdog.jsonl").read_text(encoding="utf-8").splitlines()]
    assert "start" not in ev
