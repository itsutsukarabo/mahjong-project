"""RECHECK_CORRECT_PLAN §3.3（オーナー 2026-12-26、案 a）：枝分かれの卓の行を recheck.branch_chunk 行ずつ推論する。
集めの GPU の最大は枝分かれの推論 1 回の活性（u0 の測り、runs/recheck0/memprobe_u0）なので、組を小さくして順に流す。
CPU の小さい設定（bf16）で 2 更新：分けない（chunk 10⁹）と、2 通りの分け方（64・17）で、
打ち直しの値（各候補・各回の和了した人と点数の移動）・学習の答え（目標・ロジットの動き・候補の印）・重み・学習の記録が 1 ビットも同じ。
わざと壊した形（組の境の 1 行の推論を落とし、合法手の中で同じ確率にする）では違いが出る（このテストが見分けられる）。
既定（0 ＝ BRANCH_CHUNK）で BRANCH_CHUNK 行ずつに分けることは test_stage3_rollout.test_branch_rows_are_inferred_in_chunks が見る"""
import json

import numpy as np
import pytest
import torch

from mjrl import rollout
from test_mjrl import run_updates, tiny

pytest.importorskip("mj_py")


def cfg_branch(chunk: int):
    cfg = tiny(samples__every=0, ppo__bf16=True)
    cfg.ppo.steps_per_update = 48
    r = cfg.recheck
    r.enabled = True
    r.selection = "uniform"
    r.frac = 0.3
    r.reps = 8
    r.cands = "all"
    r.max_per_step = 16
    r.branch_chunk = chunk
    return cfg


def fingerprint(tr) -> list:
    out = []
    for d in tr.collector.recheck.done:
        out.append((d.update, tuple(d.cands), d.winner.tobytes(), d.deltas.tobytes(), np.asarray(d.target).tobytes(),
                    None if d.logit_shift is None else d.logit_shift.tobytes(), None if d.logit_mask is None else d.logit_mask.tobytes()))
    return out


def strip(p):
    out = []
    for x in (p / "stats.jsonl").read_text(encoding="utf-8").splitlines():
        r = json.loads(x)
        for k in ("time", "elapsed", "timing", "throughput", "gpu", "host_mem", "slow_update"):
            r.pop(k, None)
        out.append(r)
    return out


def run(tmp_path, name, chunk):
    torch.manual_seed(7)
    return run_updates(tmp_path / name, cfg_branch(chunk), UPDATES)


def spy_sizes(monkeypatch):
    seen = []
    real = rollout.branch_probs

    def f(m, t, oi, bf16, dev, chunk):
        seen.append((len(oi), chunk))
        return real(m, t, oi, bf16, dev, chunk)

    monkeypatch.setattr(rollout, "branch_probs", f)
    return seen


UNSPLIT = 10**9
UPDATES = 2


@pytest.fixture(scope="module")
def ref(tmp_path_factory):
    p = tmp_path_factory.mktemp("ref")
    a = run(p, "a", UNSPLIT)
    return p / "a", fingerprint(a), {k: v.clone() for k, v in a.model.state_dict().items()}


def test_branch_chunk_does_not_change_results(tmp_path, monkeypatch, ref):
    pa, fa, sa = ref
    assert len(fa) > 0
    seen = spy_sizes(monkeypatch)
    for chunk in (64, 17):
        seen.clear()
        b = run(tmp_path, f"b{chunk}", chunk)
        assert {c for _, c in seen} == {chunk}
        assert any(n > chunk for n, _ in seen), "分かれた step がある"
        assert fingerprint(b) == fa, chunk
        sb = b.model.state_dict()
        assert all(torch.equal(sa[k], sb[k]) for k in sa), chunk
        assert strip(pa) == strip(tmp_path / f"b{chunk}"), chunk


def test_broken_split_is_detected(tmp_path, monkeypatch, ref):
    """組の境の 1 行（2 つ目からの組の先頭）の推論を落として、合法手の中で同じ確率にすると、打ち直しの値か学習の答えが変わる"""
    _, fa, sa = ref
    real = rollout.branch_probs
    hit = []

    def broken(m, t, oi, bf16, dev, chunk):
        pr = real(m, t, oi, bf16, dev, chunk)
        at = np.arange(chunk, len(oi), chunk)
        if len(at):
            # t は rollout.row_putter の返す関数（行の番号 → その行の dict。§18.5.6 の b）
            mk = t(oi[at])["mask"].float().cpu().numpy()
            pr[at] = mk / mk.sum(1, keepdims=True)
            hit.append(len(at))
        return pr

    monkeypatch.setattr(rollout, "branch_probs", broken)
    b = run(tmp_path, "b", 64)
    assert sum(hit) > 0
    sb = b.model.state_dict()
    same = fingerprint(b) == fa and all(torch.equal(sa[k], sb[k]) for k in sa)
    assert not same
