"""局の点の移動の予測の単位（model.delta_scale、オーナー 2026-12-24、CURRICULUM_V2 §17.8.16）
1. 天鳳・雀魂の設定：単位の値は前の決まった値と同じビット（供託 0.1・聴牌料はそのまま・割る数 10000）。前の決まった値で作ったモデルと、
   方策の出力・予測・損失・D-117 の見張り・枝分かれの損失・注釈が 1 ビットも同じ
2. フィーバーの設定（割る数 20）：割る数が損失・D-117 の見張り・枝分かれの損失・注釈・着順の場合分けの全部に効いている（式と合う）
3. フィーバーの決まった分：立直して流局・聴牌料のある流局・ふつうの和了で、段 B の決まった分（供託・聴牌料）が本当の点の移動と合う
4. 列を 0 にする（mjrl.delta_fix）：学習の重み・Adam・EMA の列 5〜7 だけが 0 になり、ほかは 1 ビットも同じ
5. D-117 の頭ごとの数え始め（eval.heads_start）"""
from pathlib import Path

import numpy as np
import pytest
import torch
import torch.nn.functional as F

from mjrl.config import from_dict, load
from mjrl.model import MjModel, dims_of, x_env_kw
from mjrl.predict_v2 import delta_units, predict_losses_v2
from mjrl.rollout import forward, row_keys, to_device

mj_py = pytest.importorskip("mj_py")
CONFIGS = Path(__file__).resolve().parents[1] / "configs"
CPU = torch.device("cpu")


def tenhou_cfg(delta_rules=None):
    d = load(CONFIGS / "tiny-test.toml").to_dict()
    for k in ("predict", "cand_head", "cand_v2", "cand_kan", "predict_v2"):
        d["model"][k] = True
    d["samples"]["every"] = 0
    if delta_rules is not None:
        d["model"]["delta_rules"] = delta_rules
    cfg = from_dict(d)
    if delta_rules == "":
        cfg.model.delta_rules = ""  # 前の決まった値（from_dict は空なら env から入れるので、後から空にする）
    return cfg


def fever_cfg(scale=20.0):
    from test_mjrl import tiny

    d = load(CONFIGS / "fever1.toml").to_dict()
    small = tiny().to_dict()
    for k in ("layers", "d_model", "heads", "ff", "cand_hidden", "predict_hidden"):
        d["model"][k] = small["model"][k]
    d["model"]["delta_scale"] = scale
    d["gpu"] = small["gpu"]
    d["device"] = "cpu"
    d["env"].update(tables=8)
    d["samples"]["every"] = 0
    return from_dict(d)


def make(cfg, seed=0):
    env = mj_py.VecEnv(rules=cfg.env.rules, num_tables=12, seed=7, overrides=cfg.env.overrides(), **x_env_kw(cfg))
    torch.manual_seed(seed)
    m = MjModel(cfg.model, dims_of(env), fresh=True)
    m.eval()
    return m, env


def batch(cfg, env, steps=30):
    rng = np.random.default_rng(1)
    b = env.observe()
    for _ in range(steps):
        b = env.step(b["decision_id"], np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]]))
    return to_device(b, row_keys(cfg), CPU)


def with_outcome(t, out, scale_pts):
    """選んだ手（各行の最初の候補）と、決まった答え（和了する人・点の移動、点）を足す"""
    rows, acts = out.pred["rows"], out.pred["acts"]
    n = len(t["mask"])
    first = torch.full((n,), -1, dtype=torch.long)
    for r, a in zip(rows.tolist()[::-1], acts.tolist()[::-1]):
        first[r] = a
    t = dict(t)
    t["action"] = first.clamp(min=0)
    t["outcome_ok"] = first >= 0
    g = torch.Generator().manual_seed(3)
    t["winner_rel"] = torch.randint(0, 4, (n,), generator=g)
    t["delta_rel"] = (torch.randint(-3, 4, (n, 3), generator=g) * scale_pts).to(torch.int32)
    return t


def test_tenhou_units_are_the_old_literals():
    for r in ("tenhou-sanma", "mjsoul-sanma", "tenhou-sanma-v1", "mjsoul-sanma-v1"):
        stick, mul = delta_units(r, "", 10000.0)
        assert stick == 0.1 and mul == 1.0, r  # 前のコードの 0.1 と同じビット、聴牌料は掛けない
    assert delta_units("", "", 10000.0) == (0.1, 1.0)
    assert delta_units("fever-sanma", "", 20.0) == (0.0, 5.0)
    with pytest.raises(ValueError):
        delta_units("", "", 20.0)


def test_tenhou_everything_is_bit_identical_to_the_old_units():
    from mjrl.heads_check import head_report
    from mjrl.predict import annotation
    from mjrl.recheck_train import branch_loss

    new_cfg, old_cfg = tenhou_cfg(), tenhou_cfg("")
    assert new_cfg.model.delta_rules == new_cfg.env.rules and old_cfg.model.delta_rules == ""
    m_new, env = make(new_cfg)
    m_old, _ = make(old_cfg)
    m_old.load_state_dict(m_new.state_dict())
    assert m_new.predict2.stick == m_old.predict2.stick and m_new.predict2.noten_mul == 1.0
    t = batch(new_cfg, env)
    with torch.no_grad():
        o_new, o_old = forward(m_new, t, False), forward(m_old, t, False)
    assert torch.equal(o_new.logits, o_old.logits) and torch.equal(o_new.value, o_old.value)
    for k in o_old.pred["b"]:
        assert torch.equal(o_new.pred["b"][k], o_old.pred["b"][k]), k
    tl = with_outcome(t, o_new, 1000)
    keys = ("yaku", "winner", "delta")  # deal_in は delta の単位を使わない
    l_new, l_old = predict_losses_v2(o_new.pred, tl, 3, keys), predict_losses_v2(o_old.pred, tl, 3, keys)
    assert l_new.keys() == l_old.keys() and "delta" in l_new
    assert all(torch.equal(l_new[k], l_old[k]) for k in l_new)
    # 前のコードの式（10000 で割る）と同じビット
    m = (o_old.pred["acts"] == tl["action"][o_old.pred["rows"]]) & tl["outcome_ok"][o_old.pred["rows"]]
    r = o_old.pred["rows"][m]
    dl, w, b = tl["delta_rel"][r].float(), tl["winner_rel"][r], o_old.pred["b"]
    d = F.mse_loss(b["delta"][m], dl / 10000.0) + F.mse_loss(b["delta_log"][m], torch.sign(dl) * torch.log1p(dl.abs() / 10000.0))
    won = w < 3
    d = d + F.mse_loss(b["delta_given_winner"][m][won, w[won]], dl[won] / 10000.0)
    assert torch.equal(l_new["delta"], d)
    assert head_report(o_new, tl, None, 3) == head_report(o_old, tl, None, 3)
    names = mj_py.action_names()
    for li in range(len(t["mask"])):
        ch = int(o_new.pred["acts"][o_new.pred["rows"] == li][0])
        assert annotation(o_new, li, ch, 3, names, True) == annotation(o_old, li, ch, 3, names, True)
    rt = branch_rt(o_new, tl)
    with torch.no_grad():
        assert torch.equal(branch_loss(m_new, o_new, rt), branch_loss(m_old, o_old, rt))


def branch_rt(out, t):
    k = min(20, len(out.pred["rows"]))
    g = torch.Generator().manual_seed(5)
    return {"t": t, "cand_rows": out.pred["rows"][:k], "cand_acts": out.pred["acts"][:k],
            "cand_winner": torch.randint(0, 4, (k, 2), generator=g), "cand_deltas": torch.randint(-40, 41, (k, 2, 3), generator=g)}


def test_fever_scale_reaches_every_use():
    from mjrl.heads_check import head_report
    from mjrl.predict import annotation
    from mjrl.rank_forecast import forecast_cases
    from mjrl.recheck_train import branch_loss
    from mjrl.stage3 import KState

    cfg = fever_cfg(20.0)
    m, env = make(cfg)
    assert m.predict2.delta_scale == 20.0 and m.predict2.stick == 0.0 and m.predict2.noten_mul == 5.0
    t = batch(cfg, env)
    with torch.no_grad():
        out = forward(m, t, False)
    assert out.pred["delta_scale"] == 20.0
    tl = with_outcome(t, out, 5)
    b = out.pred["b"]
    mm = (out.pred["acts"] == tl["action"][out.pred["rows"]]) & tl["outcome_ok"][out.pred["rows"]]
    r = out.pred["rows"][mm]
    dl, w = tl["delta_rel"][r].float(), tl["winner_rel"][r]
    want = F.mse_loss(b["delta"][mm], dl / 20.0) + F.mse_loss(b["delta_log"][mm], torch.sign(dl) * torch.log1p(dl.abs() / 20.0))
    won = w < 3
    want = want + F.mse_loss(b["delta_given_winner"][mm][won, w[won]], dl[won] / 20.0)
    assert torch.allclose(predict_losses_v2(out.pred, tl, 3, ("delta",))["delta"], want, rtol=0, atol=0)
    rep = head_report(out, tl, None, 3)["delta"]
    assert rep["loss"] == float(F.mse_loss(b["delta"][mm].float(), dl / 20.0))
    assert rep["base"] == float(((dl / 20.0 - (dl / 20.0).mean(0)) ** 2).mean())
    rt = branch_rt(out, tl)
    with torch.no_grad():
        bb = m.predict2.stage_b(out.pred["h"], out.pred["a"], tl["cand_x"], tl["table_facts"], rt["cand_rows"], rt["cand_acts"],
                                m.discard_kind_t, m.cf_index_t)
        lw = -torch.log(bb["winner_prob"].repeat_interleave(2, 0).gather(1, rt["cand_winner"].reshape(-1, 1)).clamp(min=1e-12)).mean()
        assert torch.equal(branch_loss(m, out, rt), lw + F.mse_loss(bb["delta"], rt["cand_deltas"].float().mean(1) / 20.0))
    # 配信の注釈の点：段 B の値 × 20 を丸めた点
    names = mj_py.wide_action_names()
    seen = 0
    for li in range(len(t["mask"])):
        js = torch.nonzero(out.pred["rows"] == li).flatten().tolist()
        a = annotation(out, li, int(out.pred["acts"][js[0]]), 3, names, True)
        for j, c in zip(js, a["candidates"]):
            assert c["delta"] == [int(round(float(x) * 20.0)) for x in b["delta"][j].float()]
            assert c["delta_given_winner"] == [[int(round(float(x) * 20.0)) for x in row] for row in b["delta_given_winner"][j].float()]
            seen += 1
    assert seen > 0
    # 着順の場合分け：点に戻す数（天鳳のルールで、同じ点の移動なら割る数によらず同じ場合分け）
    st = KState((35000, 35000, 35000), 0, 1, 0, 0, 0)
    dgw = np.array([[0.8, -0.4, -0.4], [-0.4, 0.8, -0.4], [-0.4, -0.4, 0.8]])
    dd, dt, wp = np.array([0.2, -0.1, -0.1]), np.array([0.5, 0.5, 0.5]), np.array([0.2, 0.2, 0.2, 0.4])
    a10k = forecast_cases("tenhou-sanma", "", st, 0, 0, wp, dgw, dd, dt, 3)
    a20 = forecast_cases("tenhou-sanma", "", st, 0, 0, wp, dgw * 500.0, dd * 500.0, dt, 3, 20.0)
    assert a10k == a20


def stage_b_fixed(m, cfg, env, tenpai, own_riichi, opp_riichi, start_kyotaku):
    """段 B の決まった分：答えの席の流局の聴牌（0/1）・立直・局の始めの供託を手で入れて、draw_delta と和了した人ごとの移動を出す"""
    t = batch(cfg, env, steps=4)
    with torch.no_grad():
        out = forward(m, t, False)
        a = {k: v.clone() for k, v in out.pred["a"].items()}
        a["draw_tenpai"] = torch.tensor([tenpai], dtype=torch.float32).expand(len(t["mask"]), 3).clone()
        a["riichi"] = torch.tensor([opp_riichi + [0.0]], dtype=torch.float32).expand(len(t["mask"]), 3).clone()
        tf = t["table_facts"].clone()
        tf[:, 1] = float(own_riichi)
        tf[:, 3] = float(start_kyotaku)
        rows, acts = out.pred["rows"], out.pred["acts"]
        b = m.predict2.stage_b(out.pred["h"], a, t["cand_x"], tf, rows, acts, m.discard_kind_t, m.cf_index_t)
    return b, tf


@pytest.mark.parametrize("rules,scale", [("fever-sanma", 20.0), ("tenhou-sanma", 10000.0)])
def test_fixed_parts_match_the_engine(rules, scale):
    if rules == "fever-sanma":
        cfg = fever_cfg(scale)
    else:
        cfg = tenhou_cfg()
    m, env = make(cfg)
    deposit = 0 if rules == "fever-sanma" else 1000
    # 観測の聴牌料の合計（tf[:, 2]）は本当の合計 ÷ points_scale
    noten_total = max(mj_py.noten_deltas(rules, "", [True, False, False]))
    # 聴牌料のある流局（自分だけ聴牌・自分と相手 1 が聴牌）と、立直して流局（自分と相手 1 が立直、自分だけ聴牌）
    for tenpai, own_r, opp_r in (([1, 0, 0], 0, [0.0, 0.0]), ([1, 1, 0], 0, [0.0, 0.0]), ([1, 0, 0], 1, [1.0, 0.0])):
        b, tf = stage_b_fixed(m, cfg, env, tenpai, own_r, opp_r, 0)
        assert torch.allclose(tf[:, 2] * {20.0: 5.0, 10000.0: 1.0}[scale], torch.full_like(tf[:, 2], noten_total / scale))
        truth = np.array(mj_py.noten_deltas(rules, "", [bool(x) for x in tenpai]), dtype=np.float64)
        truth -= deposit * np.array([own_r, opp_r[0], opp_r[1]])
        got = b["draw_delta"].double().numpy() * scale
        assert np.allclose(got, truth[None, :], atol=1e-3 * max(1.0, abs(truth).max())), (tenpai, own_r, got[0], truth)
    # ふつうの和了：和了した人の受け取り − ほかの人の払い ＝ 局の始めの供託（フィーバーは 0）
    b, _ = stage_b_fixed(m, cfg, env, [0, 0, 0], 0, [0.0, 0.0], 2)
    rowsum = b["delta_given_winner"].sum(-1).double().numpy() * scale
    assert np.allclose(rowsum, 2 * deposit, atol=1e-3 * max(1, deposit))


def test_zero_delta_cols_touches_only_the_delta_columns():
    import copy

    from mjrl.delta_fix import KEY, zero_delta_cols
    from mjrl.train import build_optimizer, ema_init

    cfg = fever_cfg(20.0)
    m, _ = make(cfg)
    m.train()
    opt = build_optimizer(m, cfg)
    loss = sum(p.float().pow(2).sum() for p in m.parameters())
    loss.backward()
    opt.step()
    state = {"model": copy.deepcopy(m.state_dict()), "optimizer": copy.deepcopy(opt.state_dict()), "ema": ema_init(m)}
    before = copy.deepcopy(state)
    names = [k for k, _ in m.named_parameters()]
    info = zero_delta_cols(state, names, 3)
    assert info["cols"] == [5, 7] and info["model_abs_mean_before"] > 0
    i = before["optimizer"]["param_groups"][0]["params"][names.index(KEY)]
    for part in ("model", "ema"):
        for k, v in before[part].items():
            got = state[part][k]
            if k == KEY:
                assert torch.count_nonzero(got[:, 5:8]) == 0 and torch.equal(got[:, :5], v[:, :5]) and torch.equal(got[:, 8:], v[:, 8:])
            else:
                assert torch.equal(got, v), (part, k)
    for j, s in before["optimizer"]["state"].items():
        for k, v in s.items():
            got = state["optimizer"]["state"][j][k]
            if j == i and k in ("exp_avg", "exp_avg_sq"):
                assert torch.count_nonzero(got[:, 5:8]) == 0 and torch.equal(got[:, :5], v[:, :5]) and torch.equal(got[:, 8:], v[:, 8:])
            else:
                assert torch.equal(got, v), (j, k)


def test_heads_start_counts_delta_from_u125():
    from mjrl.heads_check import should_stop

    def row(u, bad):
        return {"update": u, "heads": {"delta": {"worse_than_base": bad}, "deal_in": {"worse_than_base": False}}}

    hist = [row(50, True), row(75, True), row(100, True)]
    assert should_stop(hist, 50) == ["delta"]  # 今までの数え方
    per = {"delta": 125}
    assert should_stop(hist, 50, per) == []  # u100 は記録だけ
    assert should_stop([*hist, row(125, True)], 50, per) == []
    assert should_stop([*hist, row(125, True), row(150, True)], 50, per) == ["delta"]
    assert should_stop([*hist, row(125, True), row(150, False)], 50, per) == []
    # ほかの頭は今までどおり
    h2 = [{"update": u, "heads": {"delta": {"worse_than_base": False}, "deal_in": {"worse_than_base": True}}} for u in (75, 100)]
    assert should_stop(h2, 50, per) == ["deal_in"]
