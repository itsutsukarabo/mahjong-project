"""CURRICULUM_V2 §7（オーナー 2026-12-18）：網羅型の打ち比べ。選択肢が 2 つ以上ある判断から同じ確率で選び、選んだ判断では合法手を全部打つ。
強さ K は全部の判断に 1 つ（strength = "single"）。既定（selection = "conf"・cands = "top"）は今までの道のまま"""

import json

import numpy as np
import pytest
import torch
from test_mjrl import run_updates, tiny
from test_recheck_always import IDX, batch, make, probs_for
from test_recheck_shift import pending


D1, D2, PASS = IDX["dahai:1p"], IDX["dahai:2p"], IDX["pass"]
SINGLE = dict(strength="single", target_center="now", weight_once=True, target_form="linear", rows_per_minibatch=4)


def uniform(**over):
    rc, env = make([])
    for k, v in dict(selection="uniform", cands="all", max_per_step=1000).items():
        setattr(rc.rc, k, v)
    for k, v in over.items():
        setattr(rc.rc, k, v)
    return rc, env


def wide_batch(n: int, seed: int = 0):
    """打牌の判断（合法手の数がばらばら）。0 番の判断は 5 枚から"""
    g = np.random.default_rng(seed)
    b = batch(n, set())
    tiles = [IDX[f"dahai:{k}{s}"] for s in "ps" for k in range(1, 10)]
    for i in range(n):
        b["mask"][i] = False
        for t in g.choice(tiles, 2 + i % 7, replace=False):
            b["mask"][i, t] = True
    return b


def test_all_legal_actions_are_candidates_and_the_chosen_one_is_first():
    b = wide_batch(40)
    rc, env = uniform(frac=1.0)
    acts = np.array([int(np.nonzero(m)[0][-1]) for m in b["mask"]])
    rc.select(b, np.arange(40), probs_for(b), acts, np.zeros((40, 3), np.int64), update=0)
    assert len(env.calls) == 40
    for did, cands in env.calls:
        i = did - 100
        assert cands[0] == acts[i] and sorted(cands) == sorted(np.nonzero(b["mask"][i])[0].tolist())


def test_selection_does_not_prefer_confident_decisions():
    """確信している判断（一番の確率 ≥ 0.9）も、そうでない判断も同じ確率で選ぶ（今までの conf_boost は使わない）"""
    n = 4000
    b = wide_batch(n, 1)
    p = b["mask"].astype(np.float32)
    conf = np.arange(n) % 2 == 0
    for i in np.nonzero(conf)[0]:
        j = np.nonzero(p[i])[0][0]
        p[i] *= 0.01 / max(p[i].sum() - 1, 1)
        p[i, j] = 0.99
    probs = torch.from_numpy(p / p.sum(1, keepdims=True))
    rc, env = uniform(frac=0.25)
    rc.select(b, np.arange(n), probs, np.zeros(n, np.int64) + D1, np.zeros((n, 3), np.int64), update=0)
    got = np.array([did - 100 for did, _ in env.calls])
    a, c = conf[got].sum(), (~conf[got]).sum()
    assert 800 < a + c < 1200 and abs(a - c) < 120, (a, c)


def test_per_update_sets_the_rate_from_the_eligible_count():
    """2 回目の更新からは q ＝ per_update ÷ 選べる判断の数（前の更新の数）。最初の更新は frac"""
    rc, env = uniform(frac=0.0, per_update=50)
    b = wide_batch(500, 2)
    rc.select(b, np.arange(500), probs_for(b), np.zeros(500, np.int64) + D1, np.zeros((500, 3), np.int64), update=0)
    assert not env.calls
    rc.select(b, np.arange(500), probs_for(b), np.zeros(500, np.int64) + D1, np.zeros((500, 3), np.int64), update=1)
    assert rc.elig_ema == 500 and 25 < len(env.calls) < 80
    assert rc.take_stats()["eligible_ema"] == 500


def test_call_decisions_wait_for_the_pon_pairs():
    """ポン・大明槓のできる判断は「ポン＋切る牌」の組で打つ（区切り 5）。組の口ができるまで選ばず、数を記録する"""
    b = batch(6, {1, 4, 5})
    rc, env = uniform(frac=1.0)
    rc.select(b, np.arange(6), probs_for(b), np.zeros(6, np.int64) + D1, np.zeros((6, 3), np.int64), update=0)
    assert {did - 100 for did, _ in env.calls} == {0, 2, 3}
    assert rc.take_stats()["call_skipped"] == 3
    from mjrl.recheck_train import Rechecker

    cfg = rc.cfg
    cfg.recheck.call_pairs, cfg.recheck.selection = True, "conf"
    with pytest.raises(ValueError):
        Rechecker(cfg, env, 3, 1)


def test_pon_pairs_are_weighted_by_the_policy_after_the_pon_and_feed_the_discard_answer():
    """ポンの値 ＝ Σ π_old(切る牌｜ポンの後) × 値(ポン, 切る牌)。ポンの後の打牌の判断も答えになる。見張りは繰り返しを半分に分けた一番の値との差"""
    from mjrl.recheck_train import STRATA, Pending

    rc, _ = uniform(call_pairs=True, **SINGLE)
    PON, D3 = IDX["pon:C,C"], IDX["dahai:3p"]
    pp = np.zeros(len(IDX))
    pp[D1], pp[D3] = 0.25, 0.75
    pairs = [(PASS, -1), (PON, D1), (PON, D3)]
    vals = np.array([[0.1] * 4, [0.2] * 4, [0.0] * 4])
    po = np.zeros(len(IDX))
    po[PASS], po[PON] = 0.5, 0.5
    p = Pending(seat=0, cands=[PASS, PON], q=0.5, p_old=po, t={"x": torch.zeros(1, 2)}, models=np.zeros(3), update=0, vals=vals,
                got=np.ones((3, 4), bool), winner=np.zeros((3, 4), np.int64), deltas=np.zeros((3, 4, 3), np.float32), kind=STRATA.index("pon"),
                pairs=pairs, follow={PON: ({"x": torch.ones(1, 2)}, np.array([D1, D3]), pp)})
    rc.pending[5] = p
    rc._complete_pairs(5, p)
    assert not rc.pending and len(rc.done) == 2
    main, sub = rc.done
    assert main.cands == [PASS, PON] and np.allclose(main.diag["vals"], [[0.1] * 4, [0.05] * 4])
    assert main.weight == pytest.approx(2.0) and sub.weight == pytest.approx(2.0)
    assert sub.cands == [D1, D3] and sub.kind == STRATA.index("discard") and torch.equal(sub.t["x"], torch.ones(1, 2))
    assert sub.target[D1] > 0.25 * 1.0 and sub.target[D3] < 0.75
    st = rc.take_stats()
    assert st["pair_gap"]["n"] == 1 and st["pair_gap"]["values"][0] == pytest.approx(0.15) and st["follow_completed"] == 1


def test_single_strength_is_one_k_for_every_kind():
    """強さは全部の判断に 1 つの v（全体の平均[A²]）。種類の違う判断でも同じ v"""
    rc, _ = uniform(**SINGLE)
    cands = [D1, D2]
    for did, (kind, gap) in enumerate([("discard", 0.4), ("riichi", 0.02), ("discard", 0.3)]):
        p = pending(kind, cands, {D1: 0.5, D2: 0.5}, [gap, 0.0])
        p.t, p.update = {"x": torch.zeros(1, 2)}, 0
        rc.pending[did] = p
        rc._complete(did, p)
    rc.batch(0, torch.device("cpu"), sig_adv=0.2)
    # 次の判断の強さは、前の判断の全部（種類によらない）から
    p = pending("riichi", cands, {D1: 0.5, D2: 0.5}, [0.1, 0.0])
    p.t, p.update = {"x": torch.zeros(1, 2)}, 1
    rc.pending[9] = p
    rc._complete(9, p)
    rc.batch(1, torch.device("cpu"), sig_adv=0.2)
    e2 = [(g / 2) ** 2 for g in (0.4, 0.02, 0.3)]
    v = (sum(e2) + rc.rc.kind_prior_n * rc.rc.kind_var0) / (3 + rc.rc.kind_prior_n)
    d = rc.done[-1]
    assert d.diag["var_a"] == pytest.approx(v, rel=1e-2) and d.unit_tilt == pytest.approx(d.tau / (rc.cfg.ppo.minibatch * d.diag["var_a"]))
    assert rc.take_stats()["kind_k"]["all"] == pytest.approx(0.2**2 / v, rel=1e-2)


def test_learning_with_uniform_all_and_single(tmp_path, monkeypatch):
    """学習が回り、打ち比べた判断の候補が全部の合法手で、K が記録される"""
    import mjrl.recheck_train as rt

    real = rt.kind_answer
    monkeypatch.setattr(rt, "kind_answer", lambda p, v: real(p, v + 0.1 * np.arange(len(p))[:, None]))
    cfg = tiny(ppo__steps_per_update=64)
    over = dict(enabled=True, selection="uniform", cands="all", frac=0.05, per_update=6, reps=2, max_per_step=4, record_picks=True, **SINGLE)
    for k, v in over.items():
        setattr(cfg.recheck, k, v)
    run_updates(tmp_path / "a", cfg, 3)
    st = [json.loads(x) for x in (tmp_path / "a" / "stats.jsonl").read_text(encoding="utf-8").splitlines()]
    assert sum(x["recheck"]["completed"] for x in st) > 0
    assert st[-1]["recheck"]["kind_k"]["all"] > 0 and st[-1]["recheck"]["eligible_ema"] > 0
    rows = [json.loads(x) for x in (tmp_path / "a" / "recheck_picks.jsonl").read_text(encoding="utf-8").splitlines()]
    assert rows and all(r["kind"] not in ("pon", "daiminkan") for r in rows)
    assert all(len(r["acts"]) == len(set(r["acts"])) >= 2 for r in rows)


def test_learning_with_pon_pairs(tmp_path, monkeypatch):
    """ポンの組の打ち比べで学習が回り、ポンの判断・ポンの後の打牌の判断が完了し、見張りが書かれる（実際の mj_py の follow_observe・branch_then）"""
    import mjrl.recheck_train as rt

    real = rt.kind_answer
    monkeypatch.setattr(rt, "kind_answer", lambda p, v: real(p, v + 0.1 * np.arange(len(p))[:, None]))
    calls = []
    real_pairs = rt.Rechecker._branch_pairs
    monkeypatch.setattr(rt.Rechecker, "_branch_pairs", lambda self, *a, **k: (calls.append(1), real_pairs(self, *a, **k))[1])
    cfg = tiny(ppo__steps_per_update=64)
    over = dict(enabled=True, selection="uniform", cands="all", call_pairs=True, frac=0.3, per_update=40, reps=2, max_per_step=8, **SINGLE)
    for k, v in over.items():
        setattr(cfg.recheck, k, v)
    run_updates(tmp_path / "a", cfg, 3)
    st = [json.loads(x) for x in (tmp_path / "a" / "stats.jsonl").read_text(encoding="utf-8").splitlines()]
    assert calls, "ポンのできる判断を選んだ"
    assert all("pair_gap" in x["recheck"] for x in st) and all(x["recheck"]["call_skipped"] == 0 for x in st)
    assert sum(x["recheck"]["follow_completed"] for x in st) > 0
    assert sum(x["recheck"]["pair_gap"]["n"] for x in st) > 0
