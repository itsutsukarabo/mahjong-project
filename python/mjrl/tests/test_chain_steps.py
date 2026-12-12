"""tools/chain_steps.py：調べの段の記録（2026-12-12、落ちた段があるのに chain2_done が成功になり、済んだ Q1 を回し直した件）"""

from __future__ import annotations

import importlib.util
import json
import os
from pathlib import Path

spec = importlib.util.spec_from_file_location("chain_steps", Path(__file__).resolve().parents[3] / "tools" / "chain_steps.py")
cs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cs)


def last(log: Path) -> dict:
    return json.loads(log.read_text(encoding="utf-8").splitlines()[-1])


def test_failed_step_is_not_reported_as_success_and_only_it_is_rerun(tmp_path):
    log = tmp_path / "c.jsonl"
    ran: list[str] = []

    def run(codes: dict[str, int]) -> bool:
        ran.clear()
        c = cs.Chain(log)
        for name, code in codes.items():
            c.step("r", name, lambda name=name, code=code: ran.append(name) or code)
        return c.finish("done")

    # 0xC0000142：PC を閉じている途中に起動した段の終了コード（14:25 の件）
    assert not run({"a": 0, "b": 0xC0000142, "c": 0})
    assert ran == ["a", "b", "c"]
    assert last(log)["ok"] is False and last(log)["failed"] == ["r/b"]
    assert run({"a": 0, "b": 0, "c": 0})
    assert ran == ["b"]  # 済んだ段は飛ばす
    assert last(log)["ok"] is True and "failed" not in last(log)


def test_latest_record_decides_and_truncated_line_is_not_done(tmp_path):
    log = tmp_path / "c.jsonl"
    c = cs.Chain(log)
    c.note("r", "a", True)
    c.note("r", "a", False)
    assert c.todo("r", "a")
    with log.open("ab") as f:
        f.write(b'{"run": "r", "step": "b", "ok": tr')
    assert c.todo("r", "b")
    c.note("r", "a", True)  # 書きかけの行につながらない
    assert not c.todo("r", "a")
    assert not c.finish("done")
    assert last(log)["failed"] == ["r/b"]


def test_output_done(tmp_path):
    mem, out = tmp_path / "mem.json", tmp_path / "q1.json"
    ck = "runs/s3c/ckpt/u0000300.pt"

    def write(status="done", ckpt="C:/x/runs/s3c/ckpt/u0000300.pt", body="{}"):
        mem.write_text(json.dumps({"args": ["run", "--ckpt", ckpt, "--games", "1500"], "status": status}), encoding="utf-8")
        out.write_text(body, encoding="utf-8")

    assert not cs.output_done(mem, out, ck)  # まだない
    write()
    assert cs.output_done(mem, out, ck)
    os.utime(mem, (1000, 1000))
    assert not cs.output_done(mem, out, ck, since=2000)  # 前に回したときの結果
    write(status="guard_stop")
    assert not cs.output_done(mem, out, ck)
    write(ckpt="runs/s3b/ckpt/u0000300.pt")
    assert not cs.output_done(mem, out, ck)
    write(body='{"scenes": [')
    assert not cs.output_done(mem, out, ck)
