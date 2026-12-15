"""STAGE3_PLAN §11.5（オーナー 2026-12-15、D-145）：枝分かれの結果で予測の頭を学ぶ項（D-100）の 1 更新の重みの合計は、predict_loss.branch_per_update で決まり、
recheck の強さの設定（coef・spread・rows_per_minibatch・strength〔K〕・weight_once）につられない。

重みは設定の値から計算せず、損失に実際に掛かった分を測る：枝分かれの損失（重みなし）と頭の本来の delta の損失に、戻ってくる勾配（＝ 掛かった重み）を足す。"""

from __future__ import annotations

import copy

import pytest
import torch
from test_predict_v2 import v2_cfg

import mjrl.predict_v2 as pv2
import mjrl.recheck_train as rtm
from mjrl import ppo
from mjrl.config import RecheckCfg
from mjrl.train import Trainer, build_optimizer

INFO = {"strength": "info", "target_center": "now", "weight_once": True, "target_form": "shrink_linear", "target_floor": 0.05, "target_floor_se": 3.0,
        "target_floor_split": True, "spread": True, "rows_per_minibatch": 3}
# recheck の強さの設定：本 1 の形と、1 つずつ・全部変えた形
FORMS = {
    "s3d1": {},
    "coef": {"coef": 2.0},
    "spread": {"spread": True},
    "rows_per_minibatch": {"spread": True, "rows_per_minibatch": 3},
    "weight_once": {"spread": True, "rows_per_minibatch": 3, "weight_once": True},
    "K": {**INFO, "coef": 1.0},
    "K_coef": {**INFO, "coef": 3.0},
}


@pytest.fixture(scope="module")
def data(tmp_path_factory):
    """1 更新のデータ（学習の行・持っておく判断・ためた対局）。対局集めは 1 回だけで、どの形も同じデータ・同じモデルから 1 更新する"""
    import mjrl.train as train

    cfg = v2_cfg()
    cfg.samples.every = 0
    cfg.recheck.enabled, cfg.recheck.frac, cfg.recheck.reps, cfg.recheck.max_per_step = True, 0.3, 8, 4
    for k, v in INFO.items():
        setattr(cfg.recheck, k, v)
    cfg.ppo.minibatch, cfg.ppo.epochs, cfg.ppo.grad_share_minibatches, cfg.ppo.target_kl = 12, 1, 0, 1e9
    torch.manual_seed(0)
    tr = Trainer(cfg, tmp_path_factory.mktemp("branch"))
    got = {}

    def capture(c, model, opt, rows, adv, ret, train_, u, n, gen, recheck=None, pred_extra=None, pred_new=None):
        got.update(rows=rows, adv=adv, ret=ret, train=train_, u=u, n=n, recheck=recheck, pred_extra=pred_extra, pred_new=pred_new,
                   sig=float(adv[train_].std()) + 1e-8)
        return {}

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(train, "ppo_update", capture)
        for _ in range(8):
            tr.step()
            if got["recheck"] is not None and len(got["recheck"]["weight"]) >= 4 and got["pred_extra"] is not None:
                break
    assert len(got["recheck"]["weight"]) >= 4 and len(got["recheck"]["cand_rows"]), "recheck の判断が学習に入る"
    return cfg, tr, got


def learn(data, monkeypatch, form: dict, own: float, epochs: int = 1):
    """1 更新して、（枝分かれの項に実際に掛かった重みの合計、頭の本来の delta の損失に掛かった重みの合計、stats の train、学んだ後のモデル）"""
    cfg0, tr, d = data
    cfg = copy.deepcopy(cfg0)
    cfg.recheck = RecheckCfg(enabled=True, frac=cfg0.recheck.frac, reps=cfg0.recheck.reps, **form)
    cfg.predict_loss.branch_per_update, cfg.ppo.epochs = own, epochs
    rc = tr.collector.recheck
    monkeypatch.setattr(rc, "rc", cfg.recheck)
    batch = rc.batch(d["u"], tr.dev, sig_adv=d["sig"])
    model = copy.deepcopy(tr.model)
    acc = {"branch": 0.0, "own": 0.0}

    def tap(x, key):
        x.register_hook(lambda g: acc.__setitem__(key, acc[key] + float(g)))
        return x

    b0, o0 = rtm.branch_loss, pv2.predict_losses_v2

    def losses(*a, **k):
        r = o0(*a, **k)
        if "delta" in r:
            tap(r["delta"], "own")
        return r

    with monkeypatch.context() as mp:
        mp.setattr(rtm, "branch_loss", lambda *a: tap(b0(*a), "branch"))
        mp.setattr(pv2, "predict_losses_v2", losses)
        t = ppo.update(cfg, model, build_optimizer(model, cfg), d["rows"], d["adv"], d["ret"], d["train"], d["u"], d["n"],
                       torch.Generator().manual_seed(0), recheck=batch, pred_extra=d["pred_extra"], pred_new=d["pred_new"])
    assert acc["own"] > 0 and t["minibatches"] > 3 and t["nonfinite_skipped"] == 0
    # 記録の値は、実際に掛かった重みと同じ
    assert t["branch_weight_sum"] == pytest.approx(acc["branch"], rel=1e-4) and t["outcome_delta_weight_sum"] == pytest.approx(acc["own"], rel=1e-4)
    return acc["branch"], acc["own"], t, model


@pytest.mark.parametrize("epochs", [1, 2])
@pytest.mark.parametrize("name", list(FORMS))
def test_branch_weight_per_update_does_not_follow_the_recheck_strength(data, monkeypatch, name, epochs):
    assert learn(data, monkeypatch, FORMS[name], 0.05, epochs)[0] == pytest.approx(0.05, rel=1e-5)


def test_the_old_form_follows_the_recheck_strength(data, monkeypatch):
    """既定（branch_per_update = 0）は今までの形のまま：coef と使い回しにつられて合計が変わる（上のテストは、この形では落ちる）"""
    got = {}
    for name in FORMS:
        b, _, t, _ = learn(data, monkeypatch, FORMS[name], 0.0)
        got[name] = b, b / t["minibatches"]
    assert got["s3d1"][0] == pytest.approx(0.05, rel=1e-5), "本 1 の形は 0.5 × 0.1 × 1 回"
    assert got["coef"][0] == pytest.approx(0.2, rel=1e-5)
    # 使い回す形は、どのミニバッチにも係数の全部が掛かる（weight_once でも割られない）
    for name, per in (("rows_per_minibatch", 0.05), ("weight_once", 0.05), ("K", 0.1), ("K_coef", 0.3)):
        assert got[name][1] == pytest.approx(per, rel=0.5) and got[name][0] > 0.1, name


def test_the_fixed_weight_learns_the_same_as_the_s3d1_form(data, monkeypatch):
    """本 1 の recheck の設定で合計 0.05 に固定すると、今までの形と同じ重みになる（同じ判断・同じ時・同じ量）。頭の本来の損失との比も同じ"""
    b0, o0, _, m0 = learn(data, monkeypatch, {}, 0.0)
    b1, o1, _, m1 = learn(data, monkeypatch, {}, 0.05)
    assert b0 / o0 == pytest.approx(b1 / o1, rel=1e-5)
    # s3d2d と同じ recheck の形でも、比は本 1 と同じ
    b2, o2, _, _ = learn(data, monkeypatch, FORMS["K"], 0.05)
    assert b0 / o0 == pytest.approx(b2 / o2, rel=1e-5)
    sa, sb = m0.state_dict(), m1.state_dict()
    for k in sa:
        if sa[k].is_floating_point():
            assert torch.allclose(sa[k], sb[k], atol=2e-5), k
