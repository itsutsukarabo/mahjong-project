"""STAGE3_PLAN §13.2（オーナー 2026-12-17）：丸めの残りを 0 とみなす（var_zero）、強さを種類ごとに 1 つ（strength = "kind"）、
選んだ判断の記録（record_picks）、OBS_V2 の欄の学習率（ppo.x_lr）。どれも既定では今までの道のまま"""

import json

import numpy as np
import pytest
import torch
from test_mjrl import run_updates, tiny
from test_recheck_always import IDX, batch, make, probs_for
from test_recheck_info import V2_SEL, V2_VAR, _done_with
from test_recheck_shift import pending

from mjrl.config import Config, RecheckCfg
from mjrl.recheck_train import STRATA, Done, kind_answer, kind_vars, recheck_loss, smyth_prior


# ---- a：丸めの残り
def spread(n=700, seed=0):
    g = np.random.default_rng(seed)
    return 1.7 * 0.011 / g.chisquare(1.7, n) * g.chisquare(21, n) / 21


def test_a_rounding_residue_does_not_move_the_prior():
    s2 = spread()
    base = smyth_prior(s2, 21, 1e-12)
    assert base == smyth_prior(s2, 21), "本物の分散だけなら、線を引いても同じ"
    assert smyth_prior(np.append(s2, 3e-33), 21, 1e-12) == base
    low = smyth_prior(np.append(s2, 3e-33), 21)
    assert low[0] * low[1] / (low[0] + 21) < 0.5 * base[0] * base[1] / (base[0] + 21), "今まで：1 つ混ざると分散の下限が半分より下がる"


def test_a_small_real_variance_is_kept():
    s2 = spread()
    assert smyth_prior(np.append(s2, 1e-8), 21, 1e-12) == smyth_prior(np.append(s2, 1e-8), 21) != smyth_prior(s2, 21)


def test_all_zero_variances_fall_back_to_the_config_values():
    rc, _ = make([])
    rc.rc.var_zero, rc.rc.prior_min_n = 1e-12, 4
    rc.vpri, rc.spri, rc.prior_src = (9.0, 9.0), (9.0, 9.0), "buffer"
    rc.done = [_done_with(3e-33, [3e-33]) for _ in range(5)]
    rc.refit_priors()
    assert (rc.vpri, rc.spri, rc.prior_src) == (V2_VAR, V2_SEL, "config")


# ---- d：種類ごとの強さ
def kind_rc(**over):
    rc, env = make([])
    for k, v in dict(strength="kind", target_center="now", weight_once=True, target_form="linear", rows_per_minibatch=4).items():
        setattr(rc.rc, k, v)
    for k, v in over.items():
        setattr(rc.rc, k, v)
    return rc, env


def complete(rc, did, kind, cands, po, vals, update=0):
    p = pending(kind, cands, po, vals)
    p.t, p.update = {"x": torch.zeros(1, 2)}, update
    rc.pending[did] = p
    rc._complete(did, p)
    return p


D1, D2, D3, PON, PASS = (IDX[x] for x in ("dahai:1p", "dahai:2p", "dahai:3p", "pon:C,C", "pass"))


def test_the_push_is_k_ppo_rows_of_p_times_the_advantage():
    """押し ＝ K／(N σ) × mass × p ⊙ (A − p·A)、K ＝ σ²／v。値のぶれ・候補の数・τ によらない"""
    rc, _ = kind_rc()
    p = complete(rc, 1, "discard", [D1, D2, D3], {D1: 0.5, D2: 0.3, D3: 0.1, PASS: 0.1}, [0.0, 0.4, -2.5])
    rt = rc.batch(0, torch.device("cpu"), sig_adv=0.2)
    push = (rt["s_lift"][:, None] * rt["shift_lift"] + rt["s_tilt"][:, None] * rt["shift_tilt"])[0].numpy()
    m, q = p.vals.mean(1), np.array([0.5, 0.3, 0.1]) / 0.9
    want = 0.2 / (rc.cfg.ppo.minibatch * rc.rc.kind_var0) * 0.9 * q * (m - q @ m)
    assert np.allclose(push[[D1, D2, D3]], want, rtol=1e-4) and abs(push.sum()) < 1e-6 and push[PASS] == 0
    assert not rt["s_lift"].any()


def test_equal_weight_inside_a_kind_whatever_the_noise():
    """同じ答え（平均）なら、16 回がそろっていてもばらついていても、押しは同じ（案 1 の形は K が違う）"""
    out = []
    for sd in (0.0, 0.3):
        rc, _ = kind_rc()
        p = pending("pon", [PON, PASS], {PON: 0.6, PASS: 0.4}, [0.0, 0.1])
        z = np.random.default_rng(1).normal(0, 1, (2, 16))
        p.vals = np.array([[0.0], [0.1]]) + sd * (z - z.mean(1, keepdims=True))
        p.t = {"x": torch.zeros(1, 2)}
        rc.pending[1] = p
        rc._complete(1, p)
        rt = rc.batch(0, torch.device("cpu"), sig_adv=0.2)
        out.append((rt["s_tilt"][:, None] * rt["shift_tilt"]).numpy())
    assert np.allclose(out[0], out[1], atol=1e-7) and out[0][0, PASS] > 0


def test_kind_variances_shrink_rare_kinds_to_the_whole():
    k = np.array([0] * 5000 + [1] * 2)
    e = np.array([0.01] * 5000 + [1.0] * 2)
    v = kind_vars(k, e, 0.02, 50.0, 3)
    assert v[0] == pytest.approx(0.01, rel=0.02)
    assert v[1] == pytest.approx((2.0 + 50 * v[-1]) / 52) and v[2] == pytest.approx(v[-1]), "数のない種類は全体"
    assert np.allclose(kind_vars(np.zeros(0, int), np.zeros(0), 0.02, 50.0, 3), 0.02), "判断がまだなければ設定の値"


def test_the_strength_uses_only_earlier_decisions_and_stays_fixed():
    """初めて使う判断の強さに自分の答えは入らない。次の更新で v が変わっても、決めた強さは変えない"""
    rc, _ = kind_rc()
    complete(rc, 1, "discard", [D1, D2], {D1: 0.5, D2: 0.5}, [0.0, 2.0])
    a = rc.batch(0, torch.device("cpu"), sig_adv=0.2)["s_tilt"].clone()
    assert rc.kvar[STRATA.index("discard")] == pytest.approx(rc.rc.kind_var0)
    complete(rc, 2, "discard", [D1, D2], {D1: 0.5, D2: 0.5}, [0.0, 0.1], update=1)
    b = rc.batch(1, torch.device("cpu"), sig_adv=0.2)["s_tilt"]
    assert rc.kvar[STRATA.index("discard")] > 1.5 * rc.rc.kind_var0, "1 つ目の大きい答えが、2 つ目から効く"
    assert float(b[0]) == float(a[0])
    st = rc.take_stats()
    assert st["kind_k"]["discard"] == pytest.approx(0.2**2 / rc.kvar[STRATA.index("discard")])
    assert st["push_max_by_kind"]["discard"] > 0


def test_the_gradient_is_minus_weight_times_push(monkeypatch):
    """recheck_loss を通した logits の勾配 ＝ −重み × 押し（info と同じ道）"""
    import types

    import mjrl.rollout as ro

    rc, _ = kind_rc()
    po = {D1: 0.5, D2: 0.3, D3: 0.2}
    complete(rc, 1, "discard", [D1, D2, D3], po, [0.0, 0.2, -0.1])
    rt = rc.batch(0, torch.device("cpu"), sig_adv=0.2)
    logits = torch.full((1, len(IDX)), -1e9)
    for a, v in po.items():
        logits[0, a] = float(np.log(v))
    logits.requires_grad_(True)
    monkeypatch.setattr(ro, "forward", lambda *a, **k: types.SimpleNamespace(logits=logits, pred=None))
    recheck_loss(None, rt, False).backward()
    want = -(rt["weight"][:, None] * rt["s_tilt"][:, None] * rt["shift_tilt"])
    assert torch.allclose(logits.grad, want, atol=1e-6) and want.abs().max() > 1e-4


def test_kind_refuses_the_parts_it_replaces():
    for bad in (dict(target_floor=0.05), dict(target_gate=True), dict(target_floor_split=True), dict(target_form="exp"), dict(target_center="old"), dict(weight_once=False)):
        rc, _ = kind_rc()
        complete(rc, 1, "discard", [D1, D2], {D1: 0.5, D2: 0.5}, [0.0, 0.1])
        for k, v in bad.items():
            setattr(rc.rc, k, v)
        with pytest.raises(ValueError):
            rc.batch(0, torch.device("cpu"), sig_adv=0.2)


def test_a_decision_without_mass_does_not_push():
    rc, _ = kind_rc()
    complete(rc, 1, "discard", [D1, D2], {D3: 1.0}, [0.0, 0.1])
    rt = rc.batch(0, torch.device("cpu"), sig_adv=0.2)
    assert float(rt["s_tilt"][0]) == 0 and not rt["shift_tilt"].any()


# ---- b：選んだ判断の記録
def test_every_picked_decision_is_written_once_with_its_ids_and_big_ones_keep_the_log():
    rc, _ = kind_rc(record_picks=True, record_push=1e-9)
    b = batch(3, {0, 1, 2}) | {"game_id": np.array([7, 8, 8]), "kyoku_idx": np.array([2, 0, 0]), "event_idx": np.array([31, 5, 9]), "seat": np.array([1, 0, 2])}
    rc.rc.always_kinds = ["daiminkan"]
    rc.select(b, np.arange(3), probs_for(b), np.full(3, PASS), np.zeros((3, 3), np.int64), update=0)
    assert rc.pick_open == {7: 1, 8: 2}
    rc.games_finished([{"game_id": 7, "log_jsonl": "seven"}, {"game_id": 9, "log_jsonl": "nine"}])
    assert rc.pick_logs == {7: "seven"}, "選んだ判断のない対局の牌譜は持たない"
    for did, p in list(rc.pending.items()):
        p.vals[:] = np.arange(len(p.cands))[:, None] * 0.1
        rc._complete(did, p)
    rc.batch(0, torch.device("cpu"), sig_adv=0.2)
    assert [(r["game_id"], r["kyoku_idx"], r["event_idx"], r["seat"]) for r in rc.picks] == [(7, 2, 31, 1), (8, 0, 5, 0), (8, 0, 9, 2)]
    r = rc.picks[0]
    assert r["kind"] == "daiminkan" and len(r["acts"]) == len(r["p"]) == len(r["mean"]) and r["push"] > 0 and json.dumps(rc.picks)
    assert set(rc.pick_files) == {"7-2-31-1.npz", "8-0-5-0.npz", "8-0-9-2.npz", "7.mjlog.jsonl"} and not rc.pick_open and not rc.pick_logs
    rc.games_finished([{"game_id": 8, "log_jsonl": "eight"}])
    assert rc.pick_files["8.mjlog.jsonl"] == "eight" and not rc.pick_want, "終わっていない対局の牌譜は、終わったときに"
    rc.batch(1, torch.device("cpu"), sig_adv=0.2)
    assert len(rc.picks) == 3, "使い回す更新では書かない"


def learn(run, **over):
    # 局が終わって分岐が完了するまで進むように、1 更新を長くする
    cfg = tiny(ppo__steps_per_update=64)
    cfg.recheck.enabled, cfg.recheck.frac, cfg.recheck.reps, cfg.recheck.max_per_step = True, 0.05, 2, 1
    for k, v in over.items():
        setattr(cfg.recheck, k, v)
    return cfg, run_updates(run, cfg, 3)


KIND = dict(strength="kind", target_center="now", weight_once=True, target_form="linear", rows_per_minibatch=4)


def test_learning_with_kind_strength_and_records(tmp_path, monkeypatch):
    import mjrl.recheck_train as rt

    # 始めの重みでは誰も和了せず、値が全部 0（押しも 0）になるので、候補ごとに差を付ける
    real = rt.kind_answer
    monkeypatch.setattr(rt, "kind_answer", lambda p, v: real(p, v + 0.1 * np.arange(len(p))[:, None]))
    _, tr = learn(tmp_path / "a", **KIND, record_picks=True, record_push=1e-9)
    rows = [json.loads(x) for x in (tmp_path / "a" / "recheck_picks.jsonl").read_text(encoding="utf-8").splitlines()]
    st = [json.loads(x) for x in (tmp_path / "a" / "stats.jsonl").read_text(encoding="utf-8").splitlines()]
    assert rows and len(rows) == sum(x["recheck"]["completed"] for x in st)
    assert st[-1]["recheck"]["kind_k"]["all"] > 0 and st[-1]["train"]["loss_recheck"] is not None
    logs = list((tmp_path / "a" / "recheck_picks").glob("*.mjlog.jsonl"))
    assert logs and list((tmp_path / "a" / "recheck_picks").glob("*.npz"))
    # 牌譜の中の場所が、記録した ID と合う（その出来事の次が、その席の判断）
    by = {(r["game_id"], r["kyoku_idx"], r["event_idx"]) for r in rows}
    ev = [json.loads(x) for x in logs[0].read_text(encoding="utf-8").splitlines() if x.strip()]
    g = int(logs[0].name.split(".")[0])
    have = {(g, e.get("kyoku_idx"), e.get("event_idx")) for e in ev}
    assert any(x in have for x in by if x[0] == g)
    # 記録は学習を変えない
    _, t2 = learn(tmp_path / "b", **KIND)
    assert all(torch.equal(x, y) for x, y in zip(tr.model.state_dict().values(), t2.model.state_dict().values()))


# ---- c：OBS_V2 の欄の学習率
def test_x_lr_changes_only_the_new_layers_and_follows_the_same_schedule(tmp_path):
    from test_policy3 import cfg_s3

    from mjrl.ppo import schedule
    from mjrl.train import X_PREFIX, Trainer, continue_optimizer

    def cfg(x_lr, obs=True):
        c = cfg_s3(False)
        c.model.obs_v2, c.ppo.x_lr = obs, x_lr
        return c

    c = cfg(1e-4)
    tr = run_updates(tmp_path / "a", c, 2)
    names = {id(p): n for n, p in tr.model.named_parameters()}
    base, x = tr.opt.param_groups
    assert all(names[id(p)].startswith(X_PREFIX) for p in x["params"]) and not any(names[id(p)].startswith(X_PREFIX) for p in base["params"])
    assert len(base["params"]) + len(x["params"]) == len(names)
    assert {n.split(".")[0] for n in names.values() if n.startswith("x_")} == {q[:-1] for q in X_PREFIX}, "x_ で始まる層は全部この組"
    lr = schedule(c, 1)[0]
    assert base["lr"] == lr and x["lr"] == pytest.approx(1e-4 * lr / schedule(c, 0)[0])
    assert float(tr.model.state_dict()["x_tile.2.weight"].abs().sum()) > 0
    # 再開しても組のまま続く。続きの実験に、名前どおりの重みへ最適化の状態を写せる
    tr.save()
    t2 = Trainer(c, tmp_path / "a")
    assert [g["name"] for g in t2.opt.param_groups] == ["base", "x"]
    t3 = Trainer(cfg(0.0), tmp_path / "b")
    assert len(t3.opt.param_groups) == 1, "0 なら今までどおり 1 つの組"
    got = continue_optimizer(t3.opt, t3.model, sorted((tmp_path / "a" / "ckpt").glob("*.pt"))[-1])
    assert got["copied"] == len(tr.opt.state) > 100, "勾配の来ない重みのほかは全部写す"
    a, b = dict(tr.model.named_parameters()), dict(t3.model.named_parameters())
    assert all(torch.equal(tr.opt.state[a[n]]["exp_avg"], t3.opt.state[b[n]]["exp_avg"]) for n in a if a[n] in tr.opt.state)
    with pytest.raises(ValueError, match="obs_v2"):
        Trainer(cfg(1e-4, obs=False), tmp_path / "c")


def test_defaults_do_not_use_any_of_this():
    r, c = RecheckCfg(), Config()
    assert (r.strength, r.var_zero, r.record_picks, r.record_push, c.ppo.x_lr) == ("coef", 0.0, False, 0.0, 0.0)
    assert smyth_prior.__defaults__ == (0.0,)
    assert Done(t={}, target=np.zeros(1), weight=1.0, update=0).ids is None
    assert kind_answer(np.array([1.0]), np.zeros((1, 16)))[2] == 0.0
