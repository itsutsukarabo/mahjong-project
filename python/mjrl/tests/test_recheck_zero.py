"""RECHECK_CORRECT_PLAN §8 の 0 の測りの道具（recheck_zero・recheck_probe）と ppo.grad_share_all"""

import json

import numpy as np
import pytest
from test_mjrl import run_updates, tiny

from mjrl.recheck_probe import binom_sf, mark_of, need_d


def test_need_d_matches_the_fixed_lines():
    # §8.1 の表：n ＝ 500・1,000・2,000・3,000 で 17・30・55・79
    assert [need_d(n) for n in (500, 1000, 2000, 3000)] == [17, 30, 55, 79]
    p0 = 0.04283 / 2
    assert binom_sf(79, 3000, p0) < 0.05 <= binom_sf(78, 3000, p0)


def test_marks_split_s_and_e():
    s_good = np.array([1.0, 0.5, 1.2, 0.4, 0.9, 0.6, 1.1, 0.3, 1.0, 0.2, 0.8, 0.5, 1.3, 0.1, 0.9, 0.4])
    assert mark_of(s_good)[0] == "D"
    assert mark_of(-s_good)[0] == "R"
    e_wrong = s_good.copy()
    e_wrong[1::2] *= -1
    assert mark_of(e_wrong)[0] == "X"
    assert mark_of(np.zeros(16))[0] == "N"


def test_grad_share_all_records_the_trunk_total(tmp_path):
    cfg = tiny(ppo__grad_share_minibatches=2, ppo__grad_share_all=True)
    run_updates(tmp_path / "a", cfg, 2)
    st = [json.loads(x) for x in (tmp_path / "a" / "stats.jsonl").read_text(encoding="utf-8").splitlines()]
    tr = st[-1]["train"]
    assert tr["grad_trunk_all"] > 0
    # 全体の勾配は項の和なので、方策の項だけより小さいこともあるが、全部の項の大きさの和は越えない
    terms = sum(v for k, v in tr.items() if k.startswith("grad_trunk_") and k not in ("grad_trunk_all", "grad_trunk_recheck_over_all"))
    assert tr["grad_trunk_all"] <= terms * (1 + 1e-4)
    cfg0 = tiny(ppo__grad_share_minibatches=2)
    run_updates(tmp_path / "b", cfg0, 1)
    st0 = json.loads((tmp_path / "b" / "stats.jsonl").read_text(encoding="utf-8").splitlines()[-1])["train"]
    assert "grad_trunk_all" not in st0


def test_recheck_zero_runs_end_to_end_without_writing_the_source(tmp_path):
    """小さな卓で：σ_ref・β・coef の比べ（主と参考）・記録の大きさが出て、もとの重みのファイルは変わらない"""
    import hashlib

    from mjrl import checkpoint
    from mjrl.recheck_zero import main

    src = tmp_path / "src"
    cfg = tiny(ppo__steps_per_update=64, ppo__kl_band=[0.0, 0.05], ppo__clip_band=[0.0, 0.5])
    for k, v in dict(enabled=True, selection="uniform", cands="all", per_update=6, max_per_step=4, strength="single", target_center="now",
                     weight_once=True, target_form="linear", rows_per_minibatch=4).items():
        setattr(cfg.recheck, k, v)
    run_updates(src, cfg, 2)
    ck = checkpoint.latest(src / "ckpt")
    h0 = hashlib.sha256(ck.read_bytes()).hexdigest()
    out = tmp_path / "zero"
    main(["--src-run", str(src), "--model", str(ck), "--run", str(out), "--optimizer-ref", str(ck), "--updates-a", "2", "--updates-b", "2",
          "--coefs", "0,0.1,1.0", "--threads", "2", "--frac", "0.05", "--grad-minibatches", "2"])
    res = json.loads((out / "recheck_zero.json").read_text(encoding="utf-8"))
    assert res["sigma_ref"] > 0 and res["beta"] > 0
    assert [r["coef"] for r in res["sweep"]] == [0.0, 0.1, 1.0] and [r["coef"] for r in res["sweep_ref"]] == [0.0, 0.1, 1.0]
    for r in res["sweep"]:
        assert r["approx_kl"] is not None and r["rho"]["n"] >= 0 and r["grad_trunk_all"] > 0
    # coef 0 は打ち比べの勾配が 0
    assert res["sweep"][0]["grad_trunk_recheck"] == 0
    assert res["updates"][-1]["phase"] == "B" and res["sweep_rows"]["recheck_decisions"] > 0
    assert sum(u["picks_delta"]["lines"] for u in res["updates"]) > 0
    assert hashlib.sha256(ck.read_bytes()).hexdigest() == h0
