"""CURRICULUM_V2 §18.5 の b（オーナー 2027-01-01）：集めの行を推論 1 回分ずつ GPU に移す（ppo.h2d_rows、rollout.row_putter）。
- 結果を変えない：同じ種なら、h2d_rows のありとなしで、学習の行・統計・重みが 1 ビットも同じ
- メモリ：一度に GPU に移す行が、推論 1 回分（学ぶ席・相手の席の行、打ち直しの卓は branch_chunk ずつ）を越えない。
  前の形（step の行を全部移す）は、打ち直しの卓が増えるとこれを越える（runs/fever1a_trial32 の u3 で GPU のメモリが足りなくなった形）"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import torch

from mjrl.config import from_dict, load

pytest.importorskip("mj_py")

CONFIGS = Path(__file__).resolve().parents[1] / "configs"
TABLES = 8
CHUNK = 8
LEARN_MAX = 3 * TABLES


def _cfg(h2d_rows: bool):
    from test_mjrl import tiny

    d = load(CONFIGS / "fever1a.toml").to_dict()
    small = tiny().to_dict()
    for k in ("layers", "d_model", "heads", "ff", "cand_hidden", "predict_hidden"):
        d["model"][k] = small["model"][k]
    d["gpu"] = small["gpu"]
    d["device"] = "cpu"
    d["env"].update(tables=TABLES, torch_threads=0, threads=2)
    d["ppo"].update(steps_per_update=16, minibatch=64, h2d_rows=h2d_rows)
    d["recheck"].update(per_update=16, max_per_step=4, reps=4, branch_chunk=CHUNK)
    d["predict_loss"] = small["predict_loss"]
    d["eval"].update(every=1000)
    return from_dict(d)


def _run(tmp_path: Path, h2d_rows: bool, updates: int = 2, record=None):
    from mjrl import rollout
    from mjrl.train import Trainer

    torch.manual_seed(0)
    np.random.seed(0)
    tr = Trainer(_cfg(h2d_rows), tmp_path / f"r{int(h2d_rows)}")
    if record is not None:
        to_dev, putter = rollout.to_device, rollout.row_putter

        def to_device(b, keys, dev):
            record.append(len(b["events_len"]))
            return to_dev(b, keys, dev)

        def row_putter(b, keys, dev, rows):
            put = putter(b, keys, dev, rows)
            if not rows:
                return put

            def rec(idx):
                record.append(len(idx))
                return put(idx)

            return rec

        rollout.to_device, rollout.row_putter = to_device, row_putter
    try:
        tr.train(max_updates=updates, log_every=0)
    finally:
        if record is not None:
            rollout.to_device, rollout.row_putter = to_dev, putter
    return tr


def _no_seconds(d):
    """かかった秒（seconds・*_s）を除く（値は回すたびに違う）"""
    if isinstance(d, dict):
        return {k: _no_seconds(v) for k, v in d.items() if k != "seconds" and not k.endswith("_s")}
    return d


def test_same_rows_and_weights_with_and_without_h2d_rows(tmp_path):
    a = _run(tmp_path, False)
    b = _run(tmp_path, True)
    sa, sb = a.model.state_dict(), b.model.state_dict()
    assert sa.keys() == sb.keys()
    for k in sa:
        assert torch.equal(sa[k], sb[k]), k
    ra = (tmp_path / "r0" / "stats.jsonl").read_text(encoding="utf-8").splitlines()
    rb = (tmp_path / "r1" / "stats.jsonl").read_text(encoding="utf-8").splitlines()
    import json

    drop = ("time", "elapsed", "timing", "throughput", "gpu", "host_mem", "cpu", "dec_per_s")
    for x, y in zip(ra, rb, strict=True):
        dx, dy = json.loads(x), json.loads(y)
        for k in drop:
            dx.pop(k, None)
            dy.pop(k, None)
        assert dx["recheck"]["branch_rows"] == dy["recheck"]["branch_rows"]
        assert _no_seconds(dx["train"]) == _no_seconds(dy["train"])
        assert _no_seconds(dx["recheck"]) == _no_seconds(dy["recheck"])


def test_one_transfer_is_at_most_one_inference(tmp_path):
    rec: list[int] = []
    _run(tmp_path, True, record=rec)
    assert rec, "no transfer recorded"
    # 打ち直しの卓が推論 1 回分（CHUNK）より多く並ぶ step がある（でなければこの確かめは意味がない）
    import json

    rows = [json.loads(x) for x in (tmp_path / "r1" / "stats.jsonl").read_text(encoding="utf-8").splitlines()]
    assert sum(r["recheck"]["branch_tables"] for r in rows) > LEARN_MAX * 4, [r["recheck"]["branch_tables"] for r in rows]
    # 学ぶ席の行は 1 卓で多くて 3 席（鳴きの判断が重なる時）、打ち直しの卓の行は CHUNK ずつ
    assert max(rec) <= max(LEARN_MAX, CHUNK), max(rec)
