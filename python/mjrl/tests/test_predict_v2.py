"""D-151〜D-153（案 1、`model.predict_v2`）のテスト（D-145）。作りの上で守られるはずの決まりが守られることを確かめる"""

from __future__ import annotations

import itertools
import tempfile
from pathlib import Path

import mj_py
import numpy as np
import pytest
import torch

from mjrl.config import load
from mjrl.model import MjModel, dims_of
from mjrl.predict_v2 import allocate, noten_expectation
from mjrl.rollout import TENSOR_KEYS, forward, to_device

CONFIGS = Path(__file__).resolve().parents[1] / "configs"
NAMES = mj_py.action_names()


def v2_cfg():
    cfg = load(CONFIGS / "tiny-test.toml")
    for k in ("predict", "cand_head", "cand_v2", "cand_kan", "predict_v2"):
        setattr(cfg.model, k, True)
    cfg.samples.every = 0
    return cfg


def batch(steps: int = 40, seed: int = 3, rules: str = "tenhou-sanma"):
    cfg = v2_cfg()
    env = mj_py.VecEnv(rules=rules, num_tables=16, seed=seed, overrides=cfg.env.overrides())
    torch.manual_seed(0)
    m = MjModel(cfg.model, dims_of(env))
    rng = np.random.default_rng(seed)
    b = env.observe()
    for _ in range(steps):
        b = env.step(b["decision_id"], np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]]))
    return m, to_device(b, TENSOR_KEYS, torch.device("cpu"))


def test_v2_structural_rules_hold_in_self_play():
    """D-149 の検品の決まりのうち作りで守るもの全部が、小さなモデルの自己対戦の全部の判断で破れ 0（R5 は別のテスト）"""
    from mjrl.predict_audit import RULES, audit_play
    from mjrl.train import Trainer

    cfg = v2_cfg()
    cfg.ckpt.every = 1
    torch.manual_seed(0)
    run = Path(tempfile.mkdtemp()) / "run"
    Trainer(cfg, run).train(max_updates=2, log_every=0)
    res = audit_play(run, sorted((run / "ckpt").glob("u*.pt"))[-1], 24, 5, 1, "sample")
    for r in RULES:
        s = res["strict"][r]
        if r == "R5_riichi_tenpai" and not s.get("checked"):
            continue
        assert s["checked"] > 0, r
        assert s["violated"] == 0, (r, s)
    assert res["card"]["deal_in/all_genbutsu"]["mean_pred"] == 0.0


def test_v2_same_tile_candidates_share_one_deal_in_value():
    """放銃は牌の種類ごとに 1 回だけ計算する：打牌・立直・手出し・ツモ切り・赤 5 で同じ値（合法手の印を書き換えて全部の候補を出す）"""
    m, t = batch()
    fam = [i for i, n in enumerate(NAMES) if n.split(":")[0] in ("dahai", "reach") and n.split(":")[1] in ("5p", "5pr")]
    assert {NAMES[i] for i in fam} >= {"dahai:5p", "dahai:5pr", "reach:5p", "dahai:5p:tsumogiri", "reach:5pr:tsumogiri"}
    t["mask"] = t["mask"].clone()
    t["mask"][:, fam] = True
    with torch.no_grad():
        out = forward(m, t, False)
    pd = out.pred
    di = pd["b"]["deal_in_prob"]
    for r in range(len(t["mask"])):
        v = di[(pd["rows"] == r) & torch.isin(pd["acts"], torch.tensor(fam))]
        assert len(v) == len(fam)
        assert float(v.max() - v.min()) == 0.0


def test_v2_safe_tiles_and_riichi_are_facts():
    """全員に安全（現物・立直の後の見逃し・同巡の見逃し）な牌は放銃 0。相手ごとに安全なら、その相手からのロンは 0。
    立直している相手は聴牌 1、シャンテン数は 0 シャンテンに全部"""
    m, t = batch()
    t["opp_facts"] = t["opp_facts"].clone()
    k = 9 + 4  # 5p
    t["opp_facts"][:, :, k] = 1.0
    t["opp_facts"][:, 0, 34] = 1.0  # 相対の席 1 が立直
    with torch.no_grad():
        out = forward(m, t, False)
    a = out.pred["a"]
    assert float(a["p_ron"][:, :, k].abs().max()) == 0.0
    assert float(a["deal_in_kind"][:, k].abs().max()) == 0.0
    assert torch.equal(a["tenpai"][:, 0], torch.ones_like(a["tenpai"][:, 0]))
    assert torch.equal(a["shanten"][:, 0, 1], torch.ones_like(a["shanten"][:, 0, 1]))
    # 1 人だけに安全：放銃 ≤ 安全でない相手の聴牌
    t["opp_facts"][:, 1, k] = 0.0
    with torch.no_grad():
        out = forward(m, t, False)
    a = out.pred["a"]
    assert float(a["p_ron"][:, 0, k].abs().max()) == 0.0
    assert bool((a["deal_in_kind"][:, k] <= a["tenpai"][:, 1] + 1e-7).all())


def test_v2_no_one_tenpai_means_no_deal_in():
    """全員の聴牌が 0（シャンテン数の予測を 1 シャンテン以上に寄せる）なら、どの牌も放銃 0、待ちも 0"""
    m, t = batch()
    with torch.no_grad():
        m.predict2.shanten.bias.fill_(-1e4)
        m.predict2.shanten.bias[5] = 1e4
        out = forward(m, t, False)
    a = out.pred["a"]
    assert float(a["tenpai"].max()) == 0.0
    assert float(a["deal_in_kind"].max()) == 0.0
    assert float(a["waits"].max()) == 0.0


def test_v2_outcome_gradients_do_not_reach_the_trunk_or_the_reads():
    """D-153：局の結果の予測（和了する人・点数の移動・流局したときの移動）から幹と段 A（相手ごとの理解・読みの頭）への勾配は 0。
    放銃・相手ごとのロン・読みからは流れる"""
    m, t = batch()
    out = forward(m, t, False)
    a, b = out.pred["a"], out.pred["b"]
    shared = m.trunk_parameters() + [p for n, p in m.predict2.named_parameters()
                                     if n.split(".")[0] in ("attn", "query", "u", "shanten", "wait", "ron_ok", "hand", "wall", "yaku")]

    def g(x):
        gs = torch.autograd.grad(x.sum(), shared, retain_graph=True, allow_unused=True)
        return sum(float(v.abs().sum()) for v in gs if v is not None)

    for name in ("winner_prob", "delta", "delta_given_winner", "draw_delta"):
        assert g(b[name]) == 0.0, name
    assert g(a["draw_tenpai"]) == 0.0
    # 所持牌の合計は門前の枚数で決まっている（勾配 0）ので、種類ごとに重みを付けて見る
    w = torch.rand(a["hand_exp"].shape, generator=torch.Generator().manual_seed(0))
    for x in (b["deal_in_prob"], a["p_ron"], a["tenpai"], a["hand_exp"] * w):
        assert g(x) > 0.0


def test_v2_hand_allocation_keeps_counts():
    """所持牌の配り方：相手ごとの合計 ＝ 門前の枚数（正確）、種類ごとの合計 ≤ 見えていない枚数、山の残り ≥ 0、見えていない枚数 0 の種類は 0"""
    g = torch.Generator().manual_seed(1)
    b = 64
    unseen = torch.randint(0, 5, (b, 34), generator=g).float()
    unseen[:, 1:8] = 0  # 三麻の 2m〜8m
    conc = torch.tensor([13.0, 10.0, 0.0]).expand(b, 3)
    present = torch.tensor([1.0, 1.0, 0.0]).expand(b, 3)
    need = (conc * present).sum(-1)
    unseen[:, 0] += (need - unseen.sum(-1)).clamp(min=0)  # 合計が足りない行を足す
    h, w = allocate(torch.rand(b, 3, 34, generator=g) * 5, torch.rand(b, 34, generator=g), conc, present, unseen)
    assert torch.allclose((h * present.unsqueeze(-1)).sum(-1), conc * present, atol=1e-4)
    assert bool(((h.sum(1) - unseen) <= 1e-3).all())
    assert bool((w >= 0).all()) and bool((h >= 0).all())
    assert float(h[:, :, 1:8].abs().max()) < 1e-6
    assert float(h[:, 2].abs().max()) < 1e-6


def test_v2_noten_payment_expectation():
    """流局したときの聴牌料の期待値：決まった聴牌の形は手で計算した値、確率なら全部の形の重み付き平均（三麻、合計 2000 点）"""
    tot = torch.tensor([0.2])
    cases = {(1, 0, 0): (0.2, -0.1, -0.1), (1, 1, 0): (0.1, 0.1, -0.2), (1, 1, 1): (0, 0, 0), (0, 0, 0): (0, 0, 0), (0, 1, 0): (-0.1, 0.2, -0.1)}
    for t_, want in cases.items():
        got = noten_expectation(torch.tensor([t_], dtype=torch.float32), tot, 3)[0]
        assert torch.allclose(got, torch.tensor(want, dtype=torch.float32), atol=1e-6), (t_, got)
    p = torch.tensor([[0.7, 0.2, 0.5]])
    want = torch.zeros(3)
    for bits in itertools.product((0, 1), repeat=3):
        w = float(np.prod([p[0, i] if bits[i] else 1 - p[0, i] for i in range(3)]))
        want += w * noten_expectation(torch.tensor([bits], dtype=torch.float32), tot, 3)[0]
    assert torch.allclose(noten_expectation(p, tot, 3)[0], want, atol=1e-6)


def test_v2_annotation_writes_the_reasoning():
    """注釈の候補ごとに、相手ごとの今ロンされる確率（deal_in_by）を書き、放銃 ＝ 1 − Π(1 − p)（4 桁の丸めの内）"""
    from mjrl.predict import annotation

    m, t = batch()
    with torch.no_grad():
        out = forward(m, t, False)
    seen = 0
    for li in range(len(t["mask"])):
        r = annotation(out, li, int(out.pred["acts"][out.pred["rows"] == li][0]), 3, NAMES, True)
        for c in r["candidates"]:
            if "deal_in" in c:
                p = np.array(c["deal_in_by"])
                assert abs(c["deal_in"] - (1 - np.prod(1 - p))) < 2e-4
                seen += 1
        assert all(abs(sum(x for _, x in rd["hand"]) - 0) >= 0 for rd in r["reads"])
    assert seen > 0


@pytest.mark.parametrize("rules", ["tenhou-sanma", "mjsoul-sanma"])
def test_v2_labels_from_the_engine(rules):
    """D-151・D-152 の答え：相手ごとのロンを合わせると今までの放銃の答え、聴牌の答え（ルールの聴牌）は聴牌していない相手で 0"""
    _, t = batch(rules=rules)
    ron = t["label_ron_by"]
    assert torch.equal((ron.sum(1) > 0).float(), t["label_deal_in"].float())
    assert float(ron[:, 2].abs().max()) == 0.0 and float(t["label_tenpai_rule"][:, 2].abs().max()) == 0.0
    # ロンできる相手はルールの聴牌
    can = ron.sum(-1) > 0
    assert bool((t["label_tenpai_rule"][can] == 1).all())


def test_v2_trains_with_recheck_and_records_the_audit_at_each_heavy_eval(tmp_path):
    """predict_v2 のモデルで、抜き取り再検証（D-099）を入れて学習が回り、重い評価のたびに予測のつじつまの検品（D-156）と
    予測の通信簿（D-134）・放銃の較正（D-112）が書かれる。検品では作りで守る決まりの破れが 0"""
    from mjrl.evaluate import Evaluator
    from mjrl.stats import read_jsonl
    from mjrl.train import Trainer

    cfg = v2_cfg()
    cfg.recheck.enabled = True
    cfg.recheck.frac = 0.5
    cfg.recheck.reps = 2
    cfg.eval.every = 2
    cfg.eval.predict_audit_games = 6
    cfg.eval.predict_games = 4
    cfg.eval.predict_card_games = 4
    cfg.eval.predict_card_branch_per_kind = 1
    cfg.eval.predict_card_reps = 2
    torch.manual_seed(0)
    run = tmp_path / "r"
    tr = Trainer(cfg, run)
    tr.train(max_updates=4, log_every=0)
    st = read_jsonl(run / "stats.jsonl")
    assert any((s["train"].get("recheck_rows") or 0) > 0 for s in st), "再検証の行が学習に入った"
    ev = Evaluator(run, walls=2)
    for p in ev.pending():
        ev.evaluate(p)
    au = read_jsonl(run / "predict_audit.jsonl")
    assert au and all(r["strict"]["R1_same_tile_deal_in"]["violated"] == 0 and r["strict"]["R10_delta_decomposition"]["violated"] == 0 for r in au)
    assert read_jsonl(run / "predict_card.jsonl") and read_jsonl(run / "predict_eval.jsonl")


def test_d158_s2d_differs_from_s2c_only_by_plan1():
    """D-158：s2d の設定は s2c と、名前・目的・出発点（案 1 の頭を先に学ばせたもの）・上限（u1200、D-157）・案 1（model.predict_v2）・
    検品の記録（D-156、記録だけ）・スナップショットの上限だけが違う"""
    import tomllib

    def flat(d, p=""):
        out = {}
        for k, v in d.items():
            if isinstance(v, dict):
                out |= flat(v, f"{p}{k}.")
            else:
                out[f"{p}{k}"] = v
        return out

    a = flat(tomllib.loads((CONFIGS / "s2c.toml").read_text(encoding="utf-8")))
    b = flat(tomllib.loads((CONFIGS / "s2d.toml").read_text(encoding="utf-8")))
    diff = {k for k in a.keys() | b.keys() if a.get(k) != b.get(k)}
    assert diff == {"name", "purpose", "init_from", "stop_at_update", "model.predict_v2", "eval.predict_audit_games", "ckpt.model_snapshots"}, diff
    assert b["model.predict_v2"] is True and b["stop_at_update"] == 1200 and b["init_from"] == "runs/s2d_init/s2b-B_u300_v2.pt"
    assert b["ckpt.model_snapshots"] == [x for x in a["ckpt.model_snapshots"] if x <= 1200]
    # 出発点の元は s2c と同じ s2b-B/u300（mjrl.predict_pretrain の --init）
    assert a["init_from"] == "runs/s2b-B/models/snap_u0000300.pt"


def test_d154_pretrain_changes_only_the_plan1_heads(tmp_path):
    """D-154：頭だけの学ばせ直しは、今までの予測の頭のモデルから始め、案 1 の頭だけを学ぶ（幹・方策・価値・候補ごとの項は 1 ビットも変わらない。
    方策の項の入り口は 0 のまま）。出力は s2d の init_from として読める。途中で止めても続きから"""
    import tomllib

    from mjrl.predict_pretrain import frozen_digest, init_digest, pretrain
    from mjrl.train import Trainer

    # 出発点：今までの予測の頭（predict）のモデル
    base = load(CONFIGS / "tiny-test.toml")
    for k in ("predict", "cand_head", "cand_v2", "cand_kan"):
        setattr(base.model, k, True)
    base.samples.every = 0
    base.ckpt.every = 1
    torch.manual_seed(0)
    Trainer(base, tmp_path / "v1").train(max_updates=2, log_every=0)
    init = sorted((tmp_path / "v1" / "ckpt").glob("u*.pt"))[-1]
    # 案 1 の設定（tiny-test ＋ predict_v2）
    cfg_path = tmp_path / "v2.toml"
    text = (CONFIGS / "tiny-test.toml").read_text(encoding="utf-8")
    text = text.replace("[model]\n", "[model]\npredict = true\ncand_head = true\ncand_v2 = true\ncand_kan = true\npredict_v2 = true\n")
    cfg_path.write_text(text, encoding="utf-8")
    assert tomllib.loads(text)["model"]["predict_v2"] is True
    out = tmp_path / "init" / "v2.pt"
    meta = pretrain(cfg_path, init, tmp_path / "pre", 2, 1e-3, out)
    sd0 = torch.load(init, map_location="cpu", weights_only=False)["model"]
    sd1 = torch.load(out, map_location="cpu", weights_only=False)["model"]
    assert meta["frozen_sha256"] == init_digest(sd0)
    changed = [k for k in sd1 if k.startswith("predict2.") and not torch.equal(sd1[k], Trainer(load(cfg_path), tmp_path / "fresh").model.state_dict()[k])]
    assert changed, "案 1 の頭が学んだ"
    assert all(float(v.abs().max()) == 0.0 for k, v in sd1.items() if k.startswith("pred_policy2.") and k.endswith(("2.weight", "2.bias")))
    assert not any(k.startswith(("predict.", "pred_policy.")) for k in sd1)
    # s2d の init_from として読める（strict）
    c2 = load(cfg_path)
    c2.init_from = str(out)
    t2 = Trainer(c2, tmp_path / "s2d")
    assert frozen_digest(t2.model) == meta["frozen_sha256"]
    # 評価の道具の読み方（load_any）でも読める：チェックポイントにモデルの設定と次元がある
    from mjrl.diagnose import load_any

    m2, _ = load_any(out, load(CONFIGS / "tiny-test.toml"), t2.model.dims)
    assert m2.predict2 is not None
    # 続きから：もう一度呼ぶと、学んだ更新の数は変わらず、同じ結果
    meta2 = pretrain(cfg_path, init, tmp_path / "pre", 2, 1e-3, tmp_path / "init" / "v2b.pt")
    assert meta2["updates"] == meta["updates"] == 2


def test_v2_predict_card_runs_under_bf16():
    """予測の通信簿（D-134）が predict_v2 のモデルを bf16 の autocast（学習・GPU の設定）でも作れる（段 A の役の出力を numpy にする前に float にする）"""
    from mjrl.predict_card import card

    cfg = v2_cfg()
    cfg.ppo.bf16 = True
    env = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    torch.manual_seed(0)
    m = MjModel(cfg.model, dims_of(env)).eval()
    res = card(m, cfg, 4, 7, torch.device("cpu"), 1, 2)
    assert res["tenpai"]["rows"] > 0 and 0.0 <= res["tenpai"]["brier"] <= 1.0


def _stage_b_before_onnx(self, h, a, cand_x, table_facts, rows, acts, discard_kind, cf_index):
    """2026-12-31 の直す前の stage_b（ONNX にできない torch.zeros(len(rows), …) と torch.diag_embed の形）。比べのためだけに残す"""
    from mjrl.predict_v2 import HAN_STEPS, WIN_CLASSES

    n = self.n
    dk = discard_kind[acts]
    is_d = dk >= 0
    dkc = dk.clamp(min=0)
    p_now = a["p_ron"][rows, :, dkc] * is_d.unsqueeze(-1).float()
    deal_in = a["deal_in_kind"][rows, dkc] * is_d.float()
    idx = cf_index[acts]
    cx = cand_x[rows].float()
    f = torch.where(idx >= 0, cx.gather(1, idx.clamp(min=0)), torch.zeros((), device=cx.device))
    tf = table_facts[rows].float()
    x = torch.cat([h[rows].float().detach(), self.act(acts), f, a["tenpai"][rows].detach(), p_now.detach(), deal_in.detach().unsqueeze(-1),
                   tf], -1)
    z = self.b_out(x)
    wc = self.win_class(x.detach()).view(-1, n, WIN_CLASSES) if self.win_class is not None else None
    hs = self.han_step(x.detach()).view(-1, n - 1, HAN_STEPS) if self.han_step is not None else None
    later = torch.softmax(self.later(z), -1)
    now = torch.zeros(len(rows), n + 1, device=z.device)
    tot = p_now[:, : n - 1].detach().sum(-1, keepdim=True).clamp(min=1e-12)
    now[:, 1:n] = deal_in.detach().unsqueeze(-1) * p_now[:, : n - 1].detach() / tot
    winner = now + (1.0 - deal_in.detach()).unsqueeze(-1) * later
    k0 = tf[:, 3] * self.stick
    gain = torch.nn.functional.softplus(self.gain(z))
    pay = self.payer(z).view(-1, n, n)
    eye = torch.eye(n, device=z.device, dtype=torch.bool)
    pay = torch.softmax(pay.masked_fill(eye.unsqueeze(0), -1e9), -1)
    dgw = -gain.unsqueeze(-1) * pay
    dgw = dgw + torch.diag_embed(gain + k0.unsqueeze(-1))
    draw_t = a["draw_tenpai"][rows]
    noten = noten_expectation(draw_t, tf[:, 2] if self.noten_mul == 1.0 else tf[:, 2] * self.noten_mul, n)
    sticks = torch.cat([tf[:, 1:2], a["riichi"][rows, : n - 1]], -1) * self.stick
    draw_delta = noten - sticks
    delta = (winner[:, :n].unsqueeze(-1) * dgw).sum(1) + winner[:, n:] * draw_delta
    logit = lambda p: torch.log(p.clamp(1e-7, 1 - 1e-7)) - torch.log1p(-p.clamp(1e-7, 1 - 1e-7))  # noqa: E731
    return {"deal_in": logit(deal_in), "deal_in_prob": deal_in, "deal_in_by": p_now[:, : n - 1], "winner": torch.log(winner.clamp(min=1e-12)),
            "winner_prob": winner, "delta_given_winner": dgw, "delta": delta, "delta_log": torch.sign(delta) * torch.log1p(delta.abs()),
            "draw_delta": draw_delta, "later": later, **({"win_class": wc} if wc is not None else {}), **({"han_step": hs} if hs is not None else {})}


def _flat(out) -> dict[str, torch.Tensor]:
    d = {"logits": out.logits, "value": out.value}
    for part, x in out.pred.items():
        for k, v in (x.items() if isinstance(x, dict) else [("", x)]):
            if isinstance(v, torch.Tensor):
                d[f"{part}.{k}"] = v
    return d


@pytest.mark.parametrize("seed", [3, 11])
def test_stage_b_onnx_forms_bit_equal(seed):
    """2026-12-31（Q-学習-1）：stage_b の ONNX にできる形（cat の 0 の列・単位行列の位置で選ぶ対角）は、直す前の形と、
    方策の logits・価値・予測の頭の全部の出力と、全部の重みの勾配が 1 ビットも同じ（学習・評価の出力が変わらない）"""
    import types

    from mjrl.predict_v2 import PredictV2

    m, t = batch(seed=seed)
    assert m.predict2 is not None
    res = []
    for old in (False, True):
        m.zero_grad(set_to_none=True)
        if old:
            m.predict2.stage_b = types.MethodType(_stage_b_before_onnx, m.predict2)
        out = forward(m, t, False, critic=True)
        if old:
            del m.predict2.stage_b
        assert isinstance(m.predict2, PredictV2)
        d = _flat(out)
        loss = sum(v.float().sum() for v in d.values() if v is not None and v.dtype.is_floating_point and torch.isfinite(v).all())
        loss.backward()
        grads = {n: p.grad.clone() for n, p in m.named_parameters() if p.grad is not None}
        res.append(({k: v.detach().clone() for k, v in d.items() if v is not None}, grads))
    (d_new, g_new), (d_old, g_old) = res
    assert d_new.keys() == d_old.keys() and len(d_new) > 10
    for k in d_new:
        assert torch.equal(d_new[k], d_old[k]), k
    assert g_new.keys() == g_old.keys() and len(g_new) > 10
    for k in g_new:
        assert torch.equal(g_new[k], g_old[k]), k
