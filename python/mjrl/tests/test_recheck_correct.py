"""RECHECK_CORRECT_PLAN §7（オーナー 2026-12-26 の了解の 1 回目）：寄りきった間違いを後から正せる打ち比べの目標（案 L・S/E の分け・β の測り・見張りと記録）。
(i)〜(iv) は作った局面で、案 L・案 M（CPI に近い形、単体テストだけ）・今の式を比べる。新しい鍵の既定では、今までの動きが変わらない"""

import json
from types import SimpleNamespace

import numpy as np
import pytest
import torch
from test_mjrl import run_updates, tiny

from mjrl.config import Config, load
from mjrl.recheck_train import (beta_of, cpi_target, kind_answer, logit_shift, se_kind_answer, se_parts, sigma_ref_of,
                                take_batch)

RC = SimpleNamespace(sigma_ref=1.0, se_gate_k=2.0, logit_eta=0.09, logit_delta_max=0.18, logit_a_max=2.0, se_sign_agree=False)
NOISE = np.array([0.3, -0.2, 0.1, -0.25, 0.15, -0.1, 0.05, -0.05])  # 8 回の打ち直しの、候補に共通のぶれ（共通の乱数）


def vals_of(*gaps, spread=0.05):
    """候補ごとの 8 回の値：共通のぶれ ＋ 候補の本当の差 ＋ 小さな候補ごとのぶれ（回ごとに符号が替わる）"""
    out = []
    for i, g in enumerate(gaps):
        wob = spread * np.array([1, -1, 1, -1, -1, 1, -1, 1]) * (1 if i % 2 else -1) * (0.5 + 0.25 * i)
        out.append(NOISE + g + wob)
    return np.array(out)


def current_push(p, vals):
    """今の式の押し（kind_answer の q − p）。強さ unit_tilt は全部の候補に同じなので、向きと比だけ見る"""
    q, _, _ = kind_answer(p, vals)
    return q - p


def test_i_minority_that_is_clearly_better_rises_even_at_p_near_zero():
    p = np.array([1 - 1e-4, 1e-4])
    v = vals_of(0.0, 5.0)
    z, move = logit_shift(p, v, RC)
    # Â は ±a_max で切られ（少ない方 2、多い方 ほぼ 0）、候補の中で平均 0 にそろえて η を掛けた動き：±η
    assert move[1] and z[1] == pytest.approx(RC.logit_eta, rel=1e-3) and z[0] == pytest.approx(-RC.logit_eta, rel=1e-3)
    # 今の式の押しは p_c に比例する（p ＝ 1e−4 では五分の時の約 1／5,000）。案 L の動きは p に依らない
    half = np.array([0.5, 0.5])
    cur, cur_half = current_push(p, v), current_push(half, v)
    assert 0 < cur[1] < 1e-3 * cur_half[1]
    # 案 L の動きは p を掛けない（p が変えるのは基準 Σ p 平均 だけ。五分では両方の候補の Â が ±a_max に切られて ±δ_max）
    z_half, _ = logit_shift(half, v, RC)
    assert z_half[1] == pytest.approx(RC.logit_delta_max) and z[1] >= 0.5 * z_half[1]
    # 案 M も確率がほぼ 0 の手を上げる（混ぜる割合 α の分）
    q = cpi_target(p, v, RC.se_gate_k, 0.1)
    assert q[1] - p[1] == pytest.approx(0.1, abs=1e-4)


def test_ii_differences_inside_the_noise_do_not_move():
    p = np.array([0.7, 0.3])
    v = vals_of(0.0, 0.0, spread=0.2)
    _, move, t, _ = se_parts(p, v, RC.se_gate_k)
    assert not move.any() and np.all(np.abs(t) <= RC.se_gate_k)
    z, _ = logit_shift(p, v, RC)
    assert np.all(z == 0)
    assert np.allclose(cpi_target(p, v, RC.se_gate_k, 0.1), p)
    q, _, _ = se_kind_answer(p, v, RC.se_gate_k)
    assert np.allclose(q, p)


def test_iii_when_the_majority_is_better_the_minority_is_not_raised():
    p = np.array([1 - 1e-4, 1e-4])
    v = vals_of(1.0, 0.0)
    z, move = logit_shift(p, v, RC)
    assert z[1] <= 0 and z[0] >= 0
    assert cpi_target(p, v, RC.se_gate_k, 0.1)[1] <= p[1]
    q, _, _ = se_kind_answer(p, v, RC.se_gate_k)
    assert q[1] <= p[1]


def null_pushes(n, agree, seed=0):
    """本当の差が 0 の局面を n 個（候補 3、8 回、候補ごとに独り立ちの正規分布）。S の平均で選んだ候補への押し（案 L）と、
    分けない形（全部の回で選び、全部の回の平均で押す）の押し"""
    rng = np.random.default_rng(seed)
    rc = SimpleNamespace(**(vars(RC) | {"se_sign_agree": agree}))
    p = np.array([0.5, 0.3, 0.2])
    split, naive = [], []
    for _ in range(n):
        v = rng.standard_normal((3, 8))
        z, _ = logit_shift(p, v, rc)
        split.append(z[int(np.argmax(v[:, 0::2].mean(1)))])
        m = v.mean(1)
        ah = np.clip(m - p @ m, -RC.logit_a_max, RC.logit_a_max)
        naive.append(float(RC.logit_eta * (ah - ah.mean())[np.argmax(m)]))
    return np.array(split), np.array(naive)


def ci95(x):
    h = 1.96 * x.std(ddof=1) / np.sqrt(len(x))
    return x.mean() - h, x.mean() + h


def test_iv_no_winners_curse_when_the_true_difference_is_zero():
    split, naive = null_pushes(20000, agree=False)
    lo, hi = ci95(split)
    assert lo < 0 < hi, (lo, hi)
    # 分けない形は、選んだ手を押しすぎる（正に偏る）
    assert ci95(naive)[0] > 0
    # S と E の向きをそろえる形（se_sign_agree）は、E の向きで選び直すので正に偏る（§3.2 の前の書き方を既定にしない理由）
    agree, _ = null_pushes(20000, agree=True)
    assert ci95(agree)[0] > 0


def test_logit_shift_is_centered_and_capped():
    p = np.array([0.6, 0.3, 0.1])
    v = vals_of(0.0, 3.0, -3.0)
    z, move = logit_shift(p, v, RC)
    assert move.all() and abs(z.sum()) < 1e-12 and np.abs(z).max() == pytest.approx(RC.logit_delta_max)
    assert z[1] > 0 > z[2]
    with pytest.raises(ValueError, match="sigma_ref"):
        logit_shift(p, v, SimpleNamespace(**(vars(RC) | {"sigma_ref": 0.0})))


def test_beta_is_the_standard_error_of_the_e_half_over_sigma_adv():
    # 対の差の標準偏差が 0.4 と 0.8 の候補が半々 → 中央値 0.6（0 の候補は除く）
    p = np.array([1.0, 0.0])
    d1 = 0.4 * np.array([1, -1, 1, -1, 1, -1, 1, -1]) * np.sqrt(7 / 8)
    d2 = 2 * d1
    ps = [p, p]
    valss = [np.array([NOISE, NOISE + d1]), np.array([NOISE, NOISE + d2])]
    s = sigma_ref_of(ps, valss)
    assert s == pytest.approx(0.6)
    assert beta_of(s, 2.0, 4) == pytest.approx(0.6 / 2 / 2.0)
    with pytest.raises(ValueError):
        beta_of(s, 0.0, 4)


def test_logit_loss_gradient_is_minus_the_shift_on_candidates_only(monkeypatch):
    """recheck_loss の logit の項：候補のロジットへの勾配は −重み × 動き、候補でない行動は 0、全部のロジットに同じ数を足しても損失は同じ"""
    import mjrl.rollout as ro
    from mjrl.recheck_train import recheck_loss

    logits = torch.tensor([[2.0, -1.0, 0.5, -30.0], [0.0, 1.0, 3.0, 0.0]], requires_grad=True)
    monkeypatch.setattr(ro, "forward", lambda m, t, bf16, critic=False: SimpleNamespace(logits=logits, pred=None))
    shift = torch.tensor([[0.18, -0.09, -0.09, 0.0], [0.0, -0.1, 0.1, 0.0]])
    mask = torch.tensor([[True, True, True, False], [False, True, True, False]])
    rt = {"t": {}, "target": torch.zeros(2, 4), "weight": torch.tensor([1.0, 0.5]), "logit_shift": shift, "logit_mask": mask}
    loss = recheck_loss(None, rt, False)
    loss.backward()
    want = -(torch.tensor([1.0, 0.5])[:, None] * shift)
    assert torch.allclose(logits.grad, want, atol=1e-6) and float(loss) == pytest.approx(0.5 * (0.18**2 + 2 * 0.09**2) + 0.25 * (0.1**2 + 0.1**2))
    # 部分に分けても鍵が付いていく
    sub = take_batch(rt, torch.tensor([1]), 1.0)
    assert torch.equal(sub["logit_shift"], shift[1:]) and torch.equal(sub["logit_mask"], mask[1:])


def test_new_keys_default_to_the_old_behaviour():
    r = Config().recheck
    assert (r.se_split, r.se_sign_agree, r.record_all, r.sigma_ref) == (False, False, False, 0.0)
    assert (r.se_gate_k, r.logit_eta, r.logit_delta_max, r.logit_a_max) == (2.0, 0.09, 0.18, 2.0)
    from pathlib import Path

    for name in ("fever2", "fever1", "new3"):
        c = load(str(Path(__file__).resolve().parents[1] / "configs" / f"{name}.toml")).recheck
        assert (c.se_split, c.record_all) == (False, False) and c.strength != "logit", name


def correct_cfg(**over):
    cfg = tiny(ppo__steps_per_update=64)
    base = dict(enabled=True, selection="uniform", cands="all", frac=0.05, per_update=6, reps=4, max_per_step=4, strength="single",
                target_center="now", weight_once=True, target_form="linear", rows_per_minibatch=4, se_split=True)
    for k, v in (base | over).items():
        setattr(cfg.recheck, k, v)
    cfg.watch.recheck = True
    return cfg


@pytest.mark.parametrize("strength", ["single", "logit"])
def test_se_split_path_is_counted_by_the_contrary_watch(tmp_path, strength):
    """S/E の道で完了した判断も、watch.recheck の contrary_by_kind に数えられる（§5 の _watch_contrary の b）"""
    cfg = correct_cfg(strength=strength, sigma_ref=0.1)
    run_updates(tmp_path / "a", cfg, 3)
    st = [json.loads(x) for x in (tmp_path / "a" / "stats.jsonl").read_text(encoding="utf-8").splitlines()]
    done = sum(x["recheck"]["completed"] for x in st)
    counted = sum(v["completed"] for x in st if x["recheck"].get("watch") for v in x["recheck"]["watch"]["contrary_by_kind"].values())
    assert done > 0 and counted == done


def test_record_all_keeps_line_input_and_log_for_every_decision(tmp_path):
    """record_picks ＋ record_all：記録した全部の判断に、行・入力（npz）・牌譜がそろう（§5.1）。押しが 0 の判断（S の門を通らない）も残る"""
    cfg = correct_cfg(strength="logit", sigma_ref=0.1, record_picks=True, record_all=True)
    tr = run_updates(tmp_path / "a", cfg, 4)
    waiting = tr.collector.recheck.pick_want
    rows = [json.loads(x) for x in (tmp_path / "a" / "recheck_picks.jsonl").read_text(encoding="utf-8").splitlines()]
    d = tmp_path / "a" / "recheck_picks"
    assert rows
    npz = {f.name for f in d.glob("*.npz")}
    logs = {f.name for f in d.glob("*.mjlog.jsonl")}
    assert all(f"{r['game_id']}-{r['kyoku_idx']}-{r['event_idx']}-{r['seat']}.npz" in npz for r in rows)
    assert any(r["push"] == 0 for r in rows)
    # 牌譜は対局が終わった時に書かれる（小さな設定では 1 対局が何回もの更新にまたがる）：どの判断の対局も、牌譜があるか、まだ終わっていない（待っている）か。
    # なくなった牌譜はない
    assert logs and all(f"{r['game_id']}.mjlog.jsonl" in logs or r["game_id"] in waiting for r in rows)


def test_logit_needs_the_split_and_a_measured_sigma(tmp_path):
    with pytest.raises(ValueError, match="se_split"):
        run_updates(tmp_path / "a", correct_cfg(strength="logit", sigma_ref=0.1, se_split=False), 2)
    with pytest.raises(ValueError, match="sigma_ref"):
        run_updates(tmp_path / "b", correct_cfg(strength="logit", sigma_ref=0.0), 2)
    with pytest.raises(ValueError, match="reps"):
        run_updates(tmp_path / "c", correct_cfg(reps=3), 2)


def test_contrary_watch_picks_the_best_on_s_and_tests_it_on_e():
    """_watch_contrary の S/E の形（§5 の a）：S でだけ良く出た手は「逆」に数えるが、E で確かめると 2 SE を越えない（勝者の呪いを数えない）。
    今までの形（全部の回の平均で選び、同じ平均で測る）は、同じ局面で 2 SE を越えたと数える"""
    from mjrl.recheck_train import STRATA, Rechecker

    # S（偶数番）では 1.5 ずつ良く、E（奇数番）では平均 0（±0.1）
    s_only = np.array([NOISE, NOISE + np.array([1.5, 0.1, 1.5, -0.1, 1.5, 0.1, 1.5, -0.1])])
    p = SimpleNamespace(kind=0, cands=[0, 1], vals=s_only)
    po = np.zeros(4)
    po[0], po[1] = 0.99, 0.01
    rows = {}
    for split in (True, False):
        me = SimpleNamespace(contrary=np.zeros((len(STRATA), 4), np.int64), rc=SimpleNamespace(conf_threshold=0.9, se_split=split))
        Rechecker._watch_contrary(me, p, po, np.array([0, 1]), s_only.mean(1))
        rows[split] = me.contrary[0].tolist()
    assert rows[True] == [1, 1, 1, 0] and rows[False] == [1, 1, 1, 1]
