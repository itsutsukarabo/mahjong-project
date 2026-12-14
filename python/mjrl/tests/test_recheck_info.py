"""§11.5（オーナー 2026-12-15、D-145）：recheck.strength = "info"（判断ごとに PPO の行 K 本分の強さ、(オ-1)・(カ)・D (ii)・見張り）。

- (オ-1)：判断で 1 つの分散 s² を、事前の値 (d₀, s₀²) の方へ寄せる（s² ＝ 0 でも K と λ_JS が有限）。(d₀, s₀²) は Smyth のモーメント法で、
  持っておく判断が 512 に届くまでは v2 の値
- (カ)：案 B の選びは、候補ごとの差の分散を寄せた moderated t（閾値 t_point(3, 7 ＋ d₀)）。差が全部同じでも、小さい差は通らない
- D (ii)：傾けはいつも E の回。持ち上げのない部分は、対の引き（符号の並びとその反対）でぶれだけの押しの平均がちょうど 0。
  選ばれたかどうかで回を変える形（切り替え）は 0 にならない。持ち上げは λ_JS で割らない（K·coef_a）
- 見張り：押し（s×TV）が push_watch を超えたら中身を書いて止める
"""

from __future__ import annotations

import json
import math
from types import SimpleNamespace

import numpy as np
import pytest
import torch
from test_learning_checks import tiny
from test_mjrl import run_updates
from test_recheck_always import IDX, make
from test_recheck_shift import pending

from mjrl.recheck_train import Done, info_target, pool_var, proven, proven_mod, smyth_prior
from mjrl.train import watch_stop

V2_VAR, V2_SEL = (1.67, 0.0112), (1.181, 0.01203)


def rc_info(**over):
    """s3d2c の recheck の設定（info_target が読むもの）"""
    base = dict(target_floor=0.05, target_floor_se=3.0, target_alpha=1.0, tau_min=0.02, tau_mult=2.0)
    return SimpleNamespace(**(base | over))


def push_of(info, p):
    """σ_adv ＝ 1 の押し（候補の中）：持ち上げ × (p_l − p) ＋ 傾け × (q − p_l)"""
    return info["unit_lift"] * (info["pl"] - p) + info["unit_tilt"] * (info["q"] - info["pl"])


def flip(v, top, sg):
    """ぶれだけ：一番の手との差を候補ごとに中心に寄せ、回ごとの符号を掛ける（§11.5 の M1）"""
    dd = v - v[top]
    dd = dd - dd.mean(1, keepdims=True)
    return v[top][None, :] + dd * sg[None, :]


def scenes(n, seed):
    """判断の形（候補 2〜4、一番の手の確率が高い、候補ごとにぶれの大きさが違う、同じ回は全部の候補で共通のぶれ）"""
    g = np.random.default_rng(seed)
    out = []
    for _ in range(n):
        c = int(g.integers(2, 5))
        p = np.r_[0.9, g.dirichlet(np.ones(c - 1)) * 0.1]
        sd = g.uniform(0.02, 0.4, c)
        v = g.normal(0, 0.2, 16)[None, :] + g.normal(0, 1, (c, 16)) * sd[:, None] + g.normal(0, 0.05, (c, 1))
        out.append((p, v))
    return out


def m1(sc, rc, pairs=20, **kw):
    """対の引きの、一番の手の押しの平均（判断ごと）と押しの大きさ（s×TV、σ_adv ＝ 1）の平均"""
    tops, size = [], []
    for i, (p, v) in enumerate(sc):
        g = np.random.default_rng(1000 + i)
        t, z = [], []
        for _ in range(pairs):
            sg = g.choice([-1.0, 1.0], 16)
            for x in (sg, -sg):
                P = push_of(info_target(p, flip(v, 0, x), rc, V2_VAR, V2_SEL, 512, **kw), p)
                t.append(P[0])
                z.append(0.5 * np.abs(P).sum())
        tops.append(np.mean(t))
        size.append(np.mean(z))
    return np.array(tops), float(np.mean(size))


# ---- (オ-1)：寄せた分散
def test_pooled_variance_is_finite_for_zero_variance_and_moves_with_d0():
    assert pool_var(0.0, 7, (1.67, 0.0112)) > 0
    assert pool_var(0.5, 7, (1e9, 0.01)) == pytest.approx(0.01, rel=1e-6), "d₀ が大きいと全体の分散"
    assert pool_var(0.5, 7, (1e-9, 0.01)) == pytest.approx(0.5, rel=1e-6), "d₀ が小さいと自分の分散"
    assert pool_var(0.5, 7, (float("inf"), 0.01)) == 0.01
    # 16 回の値がほぼ全部同じ判断（§11.5 の 403-4-109-2 の形）：寄せなしなら Var(A) ≈ 0 で K が 10⁷、寄せれば有限
    v = np.array([[0.2183] * 16, [0.3081] * 16, [0.3081] * 16, [0.2183] * 16])
    v[1, 6] = v[2, 6] = 0.2815
    info = info_target(np.array([0.87, 0.09, 0.035, 0.005]), v, rc_info(), V2_VAR, V2_SEL, 512)
    k = 0.1846**2 / info["var_a"]
    assert math.isfinite(k) and k < 5000 and math.isfinite(info["ljs"]) and 0 <= info["ljs"] <= 1


def test_smyth_prior_recovers_the_generating_values():
    g = np.random.default_rng(0)
    d0, s0, d = 4.0, 0.02, 7
    sig2 = d0 * s0 / g.chisquare(d0, 40000)
    s2 = sig2 * g.chisquare(d, 40000) / d
    e0, es = smyth_prior(s2, d)
    assert e0 == pytest.approx(d0, rel=0.15) and es == pytest.approx(s0, rel=0.1)
    e0, es = smyth_prior(np.full(5000, 0.03) * g.chisquare(d, 5000) / d, d)  # どの判断も同じ分散
    assert e0 > 50 and es == pytest.approx(0.03, rel=0.05)


def _done_with(s2, sel_s2):
    return Done(t={}, target=np.zeros(3), weight=1.0, update=0, tilt_s2=s2, tilt_d=21, sel_s2=np.array(sel_s2), sel_d=7)


def test_priors_stay_at_the_v2_values_until_512_decisions():
    rc, _ = make([])
    assert (rc.vpri, rc.spri, rc.prior_src) == (V2_VAR, V2_SEL, "config")
    g = np.random.default_rng(1)
    rc.done = [_done_with(float(0.05 * g.chisquare(21) / 21), list(0.08 * g.chisquare(7, 2) / 7)) for _ in range(511)]
    rc.refit_priors()
    assert (rc.vpri, rc.spri, rc.prior_src) == (V2_VAR, V2_SEL, "config")
    rc.done.append(_done_with(0.05, [0.08, 0.08]))
    rc.refit_priors()
    assert rc.prior_src == "buffer" and rc.vpri[1] == pytest.approx(0.05, rel=0.2) and rc.spri[1] == pytest.approx(0.08, rel=0.2)


# ---- (カ)：候補ごとの寄せた選び
def test_selection_with_zero_sd_passes_only_a_large_difference():
    p = np.array([0.97, 0.03])
    small = np.array([[0.0] * 8, [0.001] * 8])
    large = np.array([[0.0] * 8, [0.5] * 8])  # §11.5 の 27-0-60-0 の形（8 回とも同じ大きな差）
    assert proven(p, small, 4.53)[1], "今まで：SD 0 ならどんなに小さい差でも通る"
    assert not proven_mod(p, small, 3.0, V2_SEL)[0][1]
    assert proven_mod(p, large, 3.0, V2_SEL)[0][1]


def test_null_pass_rate_per_candidate_is_near_the_normal_tail():
    """本当の差がないとき：候補ごとの σ² を事前の分布から、8 回の差を正規から。事前の値はその分散の列から見積もる（学習と同じ）"""
    g = np.random.default_rng(2)
    n, d0, s0 = 300000, 3.0, 0.02
    sig2 = d0 * s0 / g.chisquare(d0, n)
    diffs = g.normal(0, 1, (n, 8)) * np.sqrt(sig2)[:, None]
    prior = smyth_prior(diffs.var(1, ddof=1), 7)
    vals = np.vstack([np.zeros((1, 8)), diffs])  # 一番の手（行 0）との差がそのまま diffs
    ok, _ = proven_mod(np.r_[1.0, np.full(n, 1e-6)], vals, 3.0, prior)
    rate = ok[1:].mean()
    a = 0.5 * math.erfc(3 / math.sqrt(2))  # 0.135%
    assert abs(rate - a) < 0.25 * a, (rate, a)


# ---- D (ii)：ぶれだけの押しの平均
def test_noise_only_push_without_the_lift_is_exactly_zero_and_switching_is_not():
    sc = scenes(150, 3)
    rc = rc_info(target_floor_se=0.5)  # 選びを多くして、切り替えの偏りを見えるように
    t, _ = m1(sc, rc, lift=False)
    assert np.abs(t).max() < 1e-12, "傾けがいつも E の回なら、符号の並びとその反対で押しは打ち消し合う"
    t, _ = m1(sc, rc, lift=False, switch=True)
    z = t.mean() / (t.std(ddof=1) / math.sqrt(len(t)))
    assert z > 4, f"選ばれたときだけ E にする形は、一番の手を上げる向きに偏る（z = {z:.2f}）"


def test_noise_only_bias_of_the_lift_is_under_one_percent_of_the_push():
    sc = scenes(300, 4)
    for cut in ((2, 3), (3, 4), (4, 5)):  # 候補の数ごと（種類の代わり）
        part = [x for x in sc if cut[0] <= len(x[0]) < cut[1]]
        t, size = m1(part, rc_info(), pairs=10)
        assert abs(t.mean()) < 0.01 * size, (cut, t.mean(), size)


def test_the_lift_strength_does_not_grow_when_lambda_js_is_small():
    """S で通り、E の差が小さく λ_JS が小さい判断：持ち上げの押しは K·coef_a で、K／λ_JS を掛けた形（形 A）より桁で小さい"""
    rc = rc_info()
    hit = None
    for seed in range(400):
        g = np.random.default_rng(seed)
        v = g.normal(0, 0.3, (3, 16))
        v[1, 0::2] = 0.8  # S では候補 1 がはっきり良い（SD 0）
        v[1, 1::2] = 0.25 + g.normal(0, 0.3, 8)  # E でも少し良い（持ち上げは起きる）が、ぶれに比べて差は小さい
        info = info_target(np.array([0.96, 0.02, 0.02]), v, rc, V2_VAR, V2_SEL, 512)
        if info["lifted"].any() and 0 < info["ljs"] < 0.05:
            hit = info
            break
    assert hit is not None
    tv_lift = 0.5 * np.abs(hit["pl"] - np.array([0.96, 0.02, 0.02])).sum()
    new, old = hit["unit_lift"] * tv_lift, hit["unit_tilt"] * tv_lift
    assert old > 20 * new, "λ_JS で割ると持ち上げの分が膨らむ"
    assert 32 * 0.1846 * new < 20, "持ち上げの押しは見張りの値より十分小さい"


# ---- 見張り
def _rechecker_info(**over):
    rc, _ = make([])
    for k, v in (dict(strength="info", target_center="now", weight_once=True, target_form="shrink_linear", target_floor_split=True,
                      target_floor=0.05, push_watch=20.0, rows_per_minibatch=32) | over).items():
        setattr(rc.rc, k, v)
    d = [IDX["dahai:1p"], IDX["dahai:2p"], IDX["dahai:3p"]]
    pe = pending("discard", d, {d[0]: 0.6, d[1]: 0.3, d[2]: 0.1}, [0.0, 0.0, 0.5])
    pe.vals = pe.vals + np.random.default_rng(5).normal(0, 0.2, pe.vals.shape)
    pe.t = {"x": torch.zeros(1, 2)}
    rc.pending[0] = pe
    rc._complete(0, pe)
    return rc


def test_watch_stops_on_a_large_push_and_records_the_decision(tmp_path):
    rc = _rechecker_info()
    b = rc.batch(0, torch.device("cpu"), sig_adv=0.18)
    assert b is not None and not rc.watch_hits and {"s_lift", "s_tilt", "shift_lift", "shift_tilt"} <= set(b)
    rc.done[0].first = -1
    rc.done[0].unit_tilt *= 1e6  # わざと押しを大きく
    assert rc.batch(0, torch.device("cpu"), sig_adv=0.18) is None
    assert len(rc.watch_hits) == 1
    watch_stop(tmp_path, rc.watch_hits)
    assert (tmp_path / "STOP").exists()
    rec = json.loads((tmp_path / "recheck_watch.jsonl").read_text(encoding="utf-8").splitlines()[0])
    assert rec["push"] > 20
    for k in ("vals", "s2", "s2_pooled", "var_prior", "sel_prior", "K", "lambda_js", "cands"):
        assert k in rec, k
    assert len(rec["vals"]) == 3 and len(rec["vals"][0]) == 16


def test_info_needs_the_now_center_and_sigma():
    rc = _rechecker_info()
    with pytest.raises(ValueError, match="sig_adv"):
        rc.batch(0, torch.device("cpu"))
    rc = _rechecker_info(target_center="old")
    with pytest.raises(ValueError, match="target_center"):
        rc.batch(0, torch.device("cpu"), sig_adv=0.18)


def test_training_runs_and_writes_the_priors_and_pushes(tmp_path):
    cfg = tiny(recheck__enabled=True, recheck__frac=0.05, recheck__reps=4, recheck__max_per_step=2, recheck__spread=True, samples__every=0,
               ppo__minibatch=64, recheck__rows_per_minibatch=3, recheck__weight_once=True, recheck__target_center="now",
               recheck__target_form="shrink_linear", recheck__target_floor=0.05, recheck__target_floor_split=True, recheck__strength="info",
               recheck__coef=1.0, recheck__push_watch=1e9)
    run_updates(tmp_path, cfg, 4)
    st = [json.loads(x) for x in (tmp_path / "stats.jsonl").read_text(encoding="utf-8").splitlines()]
    rcs = [s["recheck"] for s in st]
    assert all("var_prior" in r and "sel_prior" in r and "push_max" in r for r in rcs)
    assert any(s["train"].get("recheck_rows") for s in st), "recheck の行のある更新がある"
    assert all(math.isfinite(s["train"]["loss_recheck"]) for s in st if s["train"].get("loss_recheck") is not None)
    assert not (tmp_path / "STOP").exists()
