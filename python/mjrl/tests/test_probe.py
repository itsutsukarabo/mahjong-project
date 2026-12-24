"""止める決まりの見張り（決まった仕事を短く回す形。オーナー 2026-12-24、CURRICULUM_V2 §17.8.15）
1. 決まった仕事は毎回同じ量（行・判断・学びの行の数が同じ。重みは最初に書いた probe_weights.pt を読む）
2. 判定：基準は重ならない最初の 5 回の中央値、1.2 倍を 2 回続けて超えたら止める、重なった回は判定しない・数えない、再開で取り直す
3. 測る形と測らない形で、学習の結果（重み・記録）が 1 ビットも同じ（CPU の小さい設定）
4. STOP の書き出しは止める決まり（stop_rule）"""
import json
from types import SimpleNamespace

import pytest
import torch

from mjrl.config import ProbeCfg
from mjrl.probe import ProbeJudge, ProbeWork
from mjrl.train import stop_reason_of
from test_mjrl import run_updates, tiny

mj_py = pytest.importorskip("mj_py")


def small_probe(cfg, every=0):
    cfg.probe.every = every
    cfg.probe.tables = 8
    cfg.probe.steps = 12
    cfg.probe.train_minibatches = 2
    cfg.probe.minibatch = 16
    return cfg


def test_fixed_work_is_the_same_amount_every_time(tmp_path):
    from mjrl.model import dims_of
    from mjrl.train import build_model

    cfg = small_probe(tiny())
    env = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    torch.manual_seed(0)
    m = build_model(cfg, dims_of(env), torch.device("cpu"))
    w1 = ProbeWork(cfg, tmp_path, m, torch.device("cpu"))
    r1, r2 = w1.run(), w1.run()
    assert (tmp_path / "probe_weights.pt").exists()
    # 重みが変わった後（学習が進んだ・再開した）でも、決まった重みを読む
    with torch.no_grad():
        for p in m.parameters():
            p.add_(0.5)
    r3 = ProbeWork(cfg, tmp_path, m, torch.device("cpu")).run()
    keys = ("rows", "decisions", "train_rows")
    assert r1["rows"] > 0 and r1["train_rows"] == 2 * 16
    assert [r1[k] for k in keys] == [r2[k] for k in keys] == [r3[k] for k in keys]
    assert all(r1[k] > 0 for k in ("env_s", "infer_s", "train_s"))


def judge_seq(vals, overlaps=None):
    j = ProbeJudge(ProbeCfg())
    out = []
    for i, v in enumerate(vals):
        out.append(j.judge(v, bool(overlaps and overlaps[i])))
    return j, out


def test_judge_base_is_median_of_first_five_clean():
    j, out = judge_seq([10, 11, 9, 50, 10, 12], overlaps=[0, 0, 0, 1, 0, 0])
    assert [o["state"] for o in out] == ["base", "base", "base", "overlap", "base", "base"]
    assert j.base == 10  # 10・11・9・10・12 の中央値（重なった 50 は入れない）


def test_judge_two_consecutive_slow_stops():
    j, out = judge_seq([10] * 5 + [12.5, 12.5])
    assert [o["state"] for o in out[5:]] == ["slow", "slow"] and out[6]["stop"] and not out[5]["stop"]


def test_judge_single_slow_or_11pct_does_not_stop():
    _, out = judge_seq([10] * 5 + [12.5, 11.0, 12.5, 11.9, 12.0])
    assert not any(o["stop"] for o in out)
    assert [o["state"] for o in out[5:]] == ["slow", "ok", "slow", "ok", "ok"]  # 12.0 は 1.2 倍ちょうど：超えていない


def test_judge_overlap_is_not_judged_and_does_not_count():
    _, out = judge_seq([10] * 5 + [12.5, 30.0, 12.5], overlaps=[0] * 5 + [0, 1, 0])
    assert out[6]["state"] == "overlap" and out[6]["ratio"] is None
    assert out[7]["stop"]  # 重なりを挟んでも、遅い 2 回は続いている（重なりは数えない・切らない）


def test_restart_takes_a_new_base():
    j1, _ = judge_seq([10] * 5)
    j2, out = judge_seq([20] * 5 + [21])
    assert j1.base == 10 and j2.base == 20 and out[5]["state"] == "ok"


def test_training_is_the_same_with_and_without_the_probe(tmp_path):
    a = run_updates(tmp_path / "a", small_probe(tiny(samples__every=0), every=0), 6)
    b = run_updates(tmp_path / "b", small_probe(tiny(samples__every=0), every=2), 6)
    rows = [json.loads(x) for x in (tmp_path / "b" / "probe.jsonl").read_text(encoding="utf-8").splitlines()]
    assert [r["update"] for r in rows if r["event"] == "probe"] == [2, 4, 6]
    assert not (tmp_path / "b" / "STOP").exists()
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


def test_stop_text_is_a_stop_rule(tmp_path):
    from mjrl.probe import Probe

    p = Probe.__new__(Probe)
    p.cfg = SimpleNamespace(probe=SimpleNamespace(every=1))
    p.run = tmp_path
    p.log = tmp_path / "probe.jsonl"
    p.judge = ProbeJudge(ProbeCfg())
    p.judge.base, p.judge.streak = 10.0, 1
    p.work = SimpleNamespace(run=lambda: {"env_s": 6.0, "infer_s": 4.0, "train_s": 3.0, "total_s": 13.0, "rows": 1, "decisions": 1, "train_rows": 1})
    import mjrl.probe as P

    orig = P.push_busy
    P.push_busy = lambda root=None: False
    try:
        row = p.maybe(7)
    finally:
        P.push_busy = orig
    assert row["stop"] and (tmp_path / "STOP").exists()
    text = (tmp_path / "STOP").read_text(encoding="utf-8")
    assert text.startswith("probe_stopwatch: ") and stop_reason_of(text) == "stop_rule"
