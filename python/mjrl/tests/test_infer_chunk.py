"""案 2（オーナー 2026-12-24 の決定、フィーバーの② から）：集めの推論を ppo.infer_chunk 行ずつ区切る。
1. infer_chunk 以下の step は、今の形と同じ呼び方（forward を 1 回、同じ入力の dict で）。GPU でも 1 ビットも同じ
2. 大きな step は区切られる（forward の呼ばれた行の数）
3. CPU の bf16（フィーバーの設定と同じ）では、区切っても行の数によらず 1 ビットも同じ（推論の出力、2 更新の学習の結果）。
   CPU の fp32 では同じにならない（2026-12-24 に分かった。1 行ずつに区切ると値が変わる）ので、fp32 は違いが小さいことだけを見る"""
import json

import numpy as np
import pytest
import torch

from mjrl import rollout
from mjrl.rollout import chunked_forward, infer_spans, row_keys, to_device
from test_mjrl import run_updates, tiny

mj_py = pytest.importorskip("mj_py")


def test_infer_spans():
    assert infer_spans(10, 0) == [(0, 10)]
    assert infer_spans(10, 10) == [(0, 10)]
    assert infer_spans(4096, 4096) == [(0, 4096)]
    assert infer_spans(4097, 4096) == [(0, 4096), (4096, 4097)]
    assert infer_spans(10, 4) == [(0, 4), (4, 8), (8, 10)]
    assert infer_spans(0, 4) == [(0, 0)]


def batch_and_model(cfg, rows: int, dev: torch.device):
    from mjrl.model import dims_of
    from mjrl.train import build_model

    env = mj_py.VecEnv(rules=cfg.env.rules, num_tables=64, seed=3, reward=cfg.env.reward, overrides=cfg.env.overrides())
    torch.manual_seed(0)
    m = build_model(cfg, dims_of(env), dev).eval()
    keys = row_keys(cfg)
    got, n = [], 0
    b = env.observe()
    rng = np.random.default_rng(0)
    while n < rows:
        if len(b["decision_id"]):
            got.append({k: b[k].copy() for k in keys if k in b})
            n += len(b["decision_id"])
        a = (rng.random(b["mask"].shape) * b["mask"]).argmax(1).astype(np.int64) if len(b["decision_id"]) else np.zeros(0, np.int64)
        b = env.step(b["decision_id"], a)
    big = {k: np.concatenate([x[k] for x in got])[:rows] for k in got[0]}
    return m, to_device(big, keys, dev)


def spy_forward(monkeypatch):
    calls = []
    real = rollout.forward

    def f(model, t, bf16, critic=True):
        calls.append((id(t), len(t["events_len"])))
        return real(model, t, bf16, critic=critic)

    monkeypatch.setattr(rollout, "forward", f)
    return calls


@pytest.mark.parametrize("dev", ["cpu", pytest.param("cuda", marks=pytest.mark.skipif(not torch.cuda.is_available(), reason="no cuda"))])
def test_small_steps_are_the_same_call_and_bits(monkeypatch, dev):
    cfg = tiny()
    d = torch.device(dev)
    m, t = batch_and_model(cfg, 300, d)
    with torch.no_grad():
        ref = rollout.forward(m, t, cfg.ppo.bf16)
        calls = spy_forward(monkeypatch)
        lg, v = chunked_forward(m, t, cfg.ppo.bf16, 4096)
    assert calls == [(id(t), 300)]  # 区切らない：同じ dict を 1 回
    assert torch.equal(lg, ref.logits) and torch.equal(v, ref.value)


def test_large_steps_are_split(monkeypatch):
    cfg = tiny()
    m, t = batch_and_model(cfg, 300, torch.device("cpu"))
    calls = spy_forward(monkeypatch)
    seen = []
    with torch.no_grad():
        chunked_forward(m, t, cfg.ppo.bf16, 128, on_out=lambda out, s0, s1, part: seen.append((s0, s1, len(out.logits))))
    assert [n for _, n in calls] == [128, 128, 44]
    assert seen == [(0, 128, 128), (128, 256, 128), (256, 300, 44)]


def test_cpu_bf16_bits_do_not_depend_on_the_chunk():
    bf16 = True
    cfg = tiny()
    cfg.ppo.bf16 = bf16
    m, t = batch_and_model(cfg, 300, torch.device("cpu"))
    with torch.no_grad():
        ref_lg, ref_v = chunked_forward(m, t, bf16, 0)
        for c in (1, 7, 64, 299):
            lg, v = chunked_forward(m, t, bf16, c)
            assert torch.equal(lg, ref_lg) and torch.equal(v, ref_v), c
        lg, v = chunked_forward(m, t, bf16, 7, critic=False)
        assert torch.equal(lg, ref_lg) and v is None


def test_cpu_fp32_differences_are_tiny():
    cfg = tiny()
    assert cfg.ppo.bf16 is False
    m, t = batch_and_model(cfg, 300, torch.device("cpu"))
    with torch.no_grad():
        ref_lg, ref_v = chunked_forward(m, t, False, 0)
        for c in (1, 7, 64):
            lg, v = chunked_forward(m, t, False, c)
            ok = ref_lg > -1e8
            assert (lg[ok] - ref_lg[ok]).abs().max() < 1e-4 and (v - ref_v).abs().max() < 1e-4


def test_cpu_training_is_the_same_with_and_without_chunks(tmp_path):
    """CPU の小さい設定（bf16）で 2 更新：infer_chunk 0 と 3（ほとんどの step が区切られる）で、学習の記録と重みが 1 ビットも同じ"""
    over = dict(samples__every=0, ppo__bf16=True)
    a = run_updates(tmp_path / "a", tiny(**over), 2)
    cb = tiny(**over)
    cb.ppo.infer_chunk = 3
    b = run_updates(tmp_path / "b", cb, 2)
    sa, sb = a.model.state_dict(), b.model.state_dict()
    assert all(torch.equal(sa[k], sb[k]) for k in sa)

    def strip(p):
        out = []
        for x in (p / "stats.jsonl").read_text(encoding="utf-8").splitlines():
            r = json.loads(x)
            for k in ("time", "elapsed", "timing", "throughput", "gpu", "host_mem", "slow_update"):
                r.pop(k, None)
            out.append(r)
        return out

    assert strip(tmp_path / "a") == strip(tmp_path / "b")
