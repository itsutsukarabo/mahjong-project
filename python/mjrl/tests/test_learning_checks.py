"""手順 ⓪「データと計算の検証」（docs/spec/LEARNING_SYSTEM.md）のテスト。

観測 → 報酬と収益 → recheck → 最適化 → 選び方 の順。`xfail(strict=True)` は、見つけた誤り・限界（直すかはオーナーが決める）。
直すと XPASS で失敗するので、そのとき印を外す。"""

from __future__ import annotations

import json

import mj_py
import numpy as np
import pytest
import torch
from test_mjrl import env_batch, tiny
from test_recheck_always import IDX, NAMES, make
from test_recheck_shift import pending

from mjrl.model import MjModel, dims_of
from mjrl.recheck_train import recheck_loss
from mjrl.rollout import Rows, gae

KINDS = [f"{n}{s}" for s in "mps" for n in range(1, 10)] + list("ESWNPFC")


def kind_of(tile: str) -> int:
    return KINDS.index(tile.rstrip("r").replace("0", "5"))


def mask_of(*names: str) -> np.ndarray:
    m = np.zeros(len(NAMES), bool)
    m[[IDX[n] for n in names]] = True
    return m


# ---- (1) 観測


def pon_rows(want: int = 400) -> dict:
    """ポンできる判断の行（でたらめな打ち手の実際の対局）。鳴ける牌の種類と、手にある枚数を付ける"""
    env = mj_py.VecEnv(num_tables=64, seed=11)
    rng = np.random.default_rng(0)
    pon = np.array([n.startswith("pon") for n in NAMES])
    kind = np.array([kind_of(n.split(":")[1].split(",")[0]) if n.startswith("pon") else -1 for n in NAMES])
    b = env.observe()
    out: dict[str, list] = {"cand_x": [], "kind": [], "held": []}
    for _ in range(4000):
        for i in np.nonzero((b["mask"] & pon).any(1))[0]:
            k = int(kind[np.nonzero(b["mask"][i] & pon)[0][0]])
            out["cand_x"].append(b["cand_x"][i].copy())
            out["kind"].append(k)
            out["held"].append(int(round(float(b["policy"][i, k]) * 4)))
        if len(out["kind"]) >= want:
            break
        b = env.step(b["decision_id"], (rng.random(b["mask"].shape) * b["mask"]).argmax(1).astype(np.int64))
    return {k: np.array(v) for k, v in out.items()}


def call_features(x: np.ndarray) -> np.ndarray:
    """方策のポンの頭・見送りの頭が読む欄（model.py の cand_bias：CAND_CALL × 2）"""
    from mjrl.model import CAND_CALL, CAND_PER_TILE

    o = 37 * CAND_PER_TILE
    return x[:, o : o + 2 * CAND_CALL]


@pytest.mark.xfail(strict=True, reason="LEARNING_SYSTEM §1 の誤り 1：鳴ける牌の種類も、手にある枚数（2 枚か 3 枚か）も、ポン・見送りの頭の入力にない")
def test_call_heads_can_tell_which_tile_and_how_many_are_held():
    r = pon_rows()
    assert {2, 3} <= set(r["held"].tolist())
    groups: dict[bytes, set] = {}
    for f, k, h in zip(call_features(r["cand_x"]), r["kind"], r["held"]):
        groups.setdefault(f.tobytes(), set()).add((int(k), int(h)))
    assert all(len(g) == 1 for g in groups.values()), "同じ入力なのに、鳴ける牌か手の枚数が違う場面がある"


# ---- (2) 報酬と収益


def test_shanten_potential_cancels_when_the_critic_knows_it():
    """シャンテンの報酬（γΦ' − Φ）は、価値がちょうど Φ のぶん低ければアドバンテージを 1 つも変えない（＝ ずれは価値の誤差からだけ来る）"""
    rng = np.random.default_rng(1)
    n, g, lam = 60, 0.995, 0.95
    done = np.zeros(n, bool)
    done[[19, 39, 59]] = True
    nxt = np.where(done, -1, np.arange(n) + 1)
    phi, v, r = -0.1 * rng.integers(0, 6, n), rng.normal(size=n), rng.normal(size=n)
    shaped = r + np.where(done, 0.0, g * phi[np.minimum(np.arange(n) + 1, n - 1)]) - phi
    mk = lambda x: Rows(step=np.arange(n), next=nxt, done=done, reward=x, table=np.zeros(n, np.int64))  # noqa: E731
    a0, _, t0 = gae(mk(r), v, g, lam)
    a1, _, t1 = gae(mk(shaped), v - phi, g, lam)
    assert t0.all() and t1.all()
    np.testing.assert_allclose(a0, a1, atol=1e-12)


# ---- (3) recheck


def complete(p_old: dict[str, float], vals: list[float]):
    rc, _ = make([])
    c = [IDX[k] for k in p_old]
    rc.pending[7] = pending("pon", c, {IDX[k]: v for k, v in p_old.items()}, vals)
    rc._complete(7, rc.pending[7])
    return rc.done[0]


def test_recheck_target_is_on_the_right_actions_and_keeps_the_rest():
    d = complete({"pon:C,C": 0.6, "pass": 0.3, "daiminkan": 0.1}, [0.0, 0.3, -0.3])
    t = d.target
    assert t[IDX["pass"]] > 0.3 and t[IDX["pon:C,C"]] < 0.6 and t[IDX["daiminkan"]] < 0.1
    others = np.ones(len(t), bool)
    others[[IDX["pon:C,C"], IDX["pass"], IDX["daiminkan"]]] = False
    assert t[others].sum() == 0 and abs(t.sum() - 1) < 1e-6


def floor_target(floor: float, vals: np.ndarray, p: tuple[float, float] = (0.9995, 0.0005)) -> tuple[float, float]:
    """立直しない手（確率 p[0]）と立直（p[1]）の 2 つの候補の目標"""
    rc, _ = make([])
    rc.rc.tau_min, rc.rc.target_floor = 0.05, floor
    a, b = IDX["reach:1p"], IDX["dahai:1p"]
    rc.pending[7] = pending("riichi", [b, a], {b: p[0], a: p[1]}, [0.0, 0.1])
    rc.pending[7].vals = vals
    rc._complete(7, rc.pending[7])
    return float(rc.done[0].target[b]), float(rc.done[0].target[a])


def test_recheck_target_floor_moves_a_confident_losing_choice_only_with_evidence():
    """手順 ⓪ の誤り 3 の直し（案 (a′)、recheck.target_floor。既定は使わない）"""
    rng = np.random.default_rng(0)
    same = rng.normal(0, 0.3, 16)  # 同じ繰り返しは全部の候補で同じ山：共通のぶれは差に出ない
    z = np.tile([1.0, -1.0], 8)  # 平均 0 のぶれ
    clear = np.stack([same, same + 0.1 + 0.05 * z])  # 差 0.1、標準誤差 約 0.013
    noisy = np.stack([same, same + 0.1 + 0.6 * z])  # 差は同じ 0.1、標準誤差 約 0.15
    d = noisy[1] - noisy[0]
    assert 0 < d.mean() < 2 * d.std(ddof=1) / 4, "この確かめの前提：良く見えるが、誤差の 2 倍に届かない"
    assert floor_target(0.0, clear)[1] < 0.01, "今までの式では、はっきり負けていても動かない（誤り 3）"
    assert floor_target(0.05, clear)[1] > 0.05
    assert floor_target(0.05, noisy) == floor_target(0.0, noisy), "証拠のない候補は今までの式のまま"
    assert floor_target(0.05, clear, (0.7, 0.3)) == floor_target(0.0, clear, (0.7, 0.3)), "下限より高い確率は変えない"
    assert floor_target(0.05, clear[::-1]) == floor_target(0.0, clear[::-1]), "今の一番の手が良いなら変えない"
    assert abs(sum(floor_target(0.05, clear)) - 1) < 1e-6


def test_recheck_loss_moves_the_logits_of_the_branched_actions_toward_the_target():
    """損失の勾配が、目標の高い手の logit を上げ、低い手を下げる。候補でない手・合法でない手には掛からない"""
    logits = torch.zeros(1, len(NAMES), requires_grad=True)
    mask = torch.from_numpy(mask_of("pon:C,C", "pass", "daiminkan"))[None]

    class M:
        pass

    import mjrl.rollout as ro

    out = type("O", (), {"logits": logits.masked_fill(~mask, -1e9), "pred": None})()
    old, ro.forward = ro.forward, lambda *a, **k: out
    try:
        tgt = torch.zeros(1, len(NAMES))
        tgt[0, IDX["pass"]], tgt[0, IDX["pon:C,C"]], tgt[0, IDX["daiminkan"]] = 0.8, 0.1, 0.1
        recheck_loss(M(), {"t": {}, "target": tgt, "weight": torch.ones(1)}, False).backward()
    finally:
        ro.forward = old
    g = logits.grad[0]
    assert g[IDX["pass"]] < 0 and g[IDX["pon:C,C"]] > 0 and g[IDX["daiminkan"]] > 0
    assert (g[~mask[0]] == 0).all()


def test_branch_plays_the_candidate_it_is_named_after():
    """枝分かれの候補の番号と、その枝で実際に打たれた手が同じ：和了の候補の枝では、その席が必ず和了で終わる（見送りの枝は必ずではない）"""
    env = mj_py.VecEnv(num_tables=64, seed=3)
    rng = np.random.default_rng(0)
    win = np.array([n in ("ron", "tsumo") for n in NAMES])
    want: dict[int, tuple[int, list[int]]] = {}
    seen = {True: 0, False: 0}
    reps = 2
    b = env.observe()
    for step in range(6000):
        a = (rng.random(b["mask"].shape) * b["mask"]).argmax(1).astype(np.int64)
        if len(want) < 12:
            for i in np.nonzero((b["mask"] & win).any(1) & (b["branch_of"] < 0))[0]:
                c = [int(np.nonzero(b["mask"][i] & win)[0][0])]
                c.append(int(np.nonzero(b["mask"][i] & ~win)[0][0]))
                env.branch(int(b["decision_id"][i]), c, reps, 5)
                want[int(b["decision_id"][i])] = (int(b["seat"][i]), c)
        b = env.step(b["decision_id"], a)
        for f in b["finished"]:
            if f.get("branch") is None:
                continue
            parent, seat, cand, _ = f["branch"]
            assert want[int(parent)][0] == seat
            first = int(cand) == 0
            seen[first] += 1
            if first:
                assert f["stats"]["hora"][seat] > 0, "和了の候補の枝なのに、その席が和了していない"
        if len(want) >= 12 and seen[True] >= 12 * reps and seen[False] >= 12 * reps:
            break
    assert seen[True] >= 12 * reps and seen[False] > 0


# ---- (4) 最適化


def test_one_update_toward_a_target_moves_the_probability_that_way():
    """recheck の目標を 1 つの判断に置いて実際に Adam で更新すると、その手の確率が目標の方へ動く（モデル全体を通して）"""
    cfg = tiny()
    torch.manual_seed(0)
    m = MjModel(cfg.model, dims_of(mj_py.VecEnv(num_tables=1, seed=0, overrides="[table]\nlength = 'single'")))
    b = env_batch(64)
    i = int(torch.nonzero(b["mask"].sum(1) >= 2)[0])
    t = {k: v[i : i + 1] for k, v in b.items()}
    from mjrl.rollout import forward

    act = int(torch.nonzero(t["mask"][0])[1])
    p = lambda: float(torch.softmax(forward(m, t, False, critic=False).logits, -1)[0, act].detach())  # noqa: E731
    before = p()
    tgt = torch.zeros(1, len(NAMES))
    tgt[0, act] = 1.0
    opt = torch.optim.Adam(m.parameters(), lr=1e-4)
    recheck_loss(m, {"t": t, "target": tgt, "weight": torch.ones(1)}, False).backward()
    opt.step()
    assert p() > before


# ---- (5) 選び方


def test_model_outputs_one_logit_per_action_name():
    """行動の番号の表が 1 つ（mj_py.action_names）：重複がなく、モデルの出力の数・マスクの幅と同じ"""
    from mjrl.rollout import forward

    assert len(set(NAMES)) == len(NAMES)
    b = env_batch(8)
    cfg = tiny()
    m = MjModel(cfg.model, dims_of(mj_py.VecEnv(num_tables=1, seed=0, overrides="[table]\nlength = 'single'")))
    assert forward(m, b, False, critic=False).logits.shape[1] == len(NAMES) == b["mask"].shape[1]


def recheck_batch(n: int, seed: int = 0) -> tuple:
    """小さなモデルと、でたらめな目標・重みの完了した判断 n 個"""
    cfg = tiny()
    torch.manual_seed(seed)
    m = MjModel(cfg.model, dims_of(mj_py.VecEnv(num_tables=1, seed=0, overrides="[table]\nlength = 'single'")))
    t = env_batch(n)
    g = torch.Generator().manual_seed(seed)
    tgt = torch.rand(t["mask"].shape, generator=g) * t["mask"]
    return m, {"t": t, "target": tgt / tgt.sum(1, keepdim=True), "weight": 0.1 + torch.rand(n, generator=g)}


@pytest.mark.parametrize("parts", [1, 5, 40])
def test_spread_recheck_uses_every_decision_once_and_averages_to_the_whole_loss(parts):
    """D-170（誤り 2）：分けた部分の損失の平均と勾配の平均が、分けない損失と同じ。判断が部分より少なくてもよい"""
    from mjrl.recheck_train import split_batch

    m, rt = recheck_batch(30)
    rt["t"]["row"] = torch.arange(30)
    sub = split_batch(rt, parts, torch.Generator().manual_seed(3))
    assert len(sub) == parts
    assert sorted(i for q in sub if q is not None for i in q["t"]["row"].tolist()) == list(range(30))
    par = [q for q in m.parameters() if q.requires_grad]
    strip = lambda q: {**q, "t": {k: v for k, v in q["t"].items() if k != "row"}}  # noqa: E731
    whole = recheck_loss(m, strip(rt), False)
    gw = torch.autograd.grad(whole, par, allow_unused=True)
    loss = sum(recheck_loss(m, strip(q), False) for q in sub if q is not None) / parts
    gs = torch.autograd.grad(loss, par, allow_unused=True)
    assert abs(float(whole.detach()) - float(loss.detach())) < 1e-5
    assert max(float((a - b).abs().max()) for a, b in zip(gw, gs) if a is not None) < 1e-5


def test_spread_keeps_candidate_results_with_their_decision():
    from mjrl.recheck_train import split_batch

    n = 7
    cr = torch.tensor([i for i in range(n) for _ in range(3)])
    rt = {"t": {"row": torch.arange(n)}, "target": torch.ones(n, 2), "weight": torch.ones(n), "cand_rows": cr, "cand_acts": cr * 10,
          "cand_winner": cr[:, None].repeat(1, 2), "cand_deltas": cr[:, None, None].repeat(1, 2, 3)}
    parts = split_batch(rt, 3, torch.Generator().manual_seed(0))
    for q in parts:
        own = q["t"]["row"][q["cand_rows"]]
        assert torch.equal(q["cand_acts"], own * 10) and torch.equal(q["cand_winner"][:, 0], own) and torch.equal(q["cand_deltas"][:, 0, 0], own)
        assert len(own) == 3 * len(q["weight"])
    assert abs(sum(q["cand_share"] for q in parts) / 3 - 1) < 1e-6


def test_training_with_spread_puts_recheck_in_many_minibatches(tmp_path):
    """学習のループで、spread なら recheck の損失が 2 つ以上のミニバッチに入る。既定は 1 エポックに 1 回"""
    import mjrl.recheck_train as rt
    from test_mjrl import run_updates

    calls: list[int] = []
    orig = rt.recheck_loss

    def count(model, batch, bf16):
        calls.append(len(batch["weight"]))
        return orig(model, batch, bf16)

    n: dict[tuple, list[int]] = {}
    for spread, rows in ((False, 0), (True, 0), (True, 3)):
        calls.clear()
        cfg = tiny(recheck__enabled=True, recheck__frac=0.05, recheck__reps=2, recheck__max_per_step=2, recheck__spread=spread, samples__every=0,
                   ppo__minibatch=64, recheck__rows_per_minibatch=rows)
        rt.recheck_loss = count
        try:
            tr = run_updates(tmp_path / f"{spread}{rows}", cfg, 4)
        finally:
            rt.recheck_loss = orig
        assert calls and tr is not None
        n[spread, rows] = list(calls)
    assert len(n[False, 0]) <= 4 * cfg.ppo.epochs, "既定は 1 エポックに 1 回"
    assert len(n[True, 0]) > len(n[False, 0]), "分けると、もっと多くのミニバッチに入る"
    assert len(n[True, 3]) >= len(n[True, 0]) and max(n[True, 3]) <= 3, "使い回すと、recheck のある更新のどのミニバッチにも入る"


@pytest.mark.parametrize("p3", [False, True])
def test_recheck_rows_give_back_the_probabilities_they_were_taken_from(p3):
    """手順 ⓪ の誤り 9：recheck がためる行をモデルに通すと、抜き取ったときの確率 p_old に戻る（cand_waits が抜けていて、候補ごとの待ちの残り枚数の項が 0 になっていた）"""
    from types import SimpleNamespace

    from mjrl.pool import Pool
    from mjrl.rollout import Collector, forward
    from mjrl.stats import Accum
    from mjrl.timing import Timer
    from test_policy3 import cfg_s3

    cfg = cfg_s3(p3)
    cfg.recheck.enabled, cfg.recheck.frac, cfg.recheck.reps, cfg.recheck.max_per_step = True, 0.2, 2, 4
    col = Collector(cfg, Pool(cfg.pool, 0), torch.device("cpu"))
    torch.manual_seed(0)
    m = MjModel(cfg.model, dims_of(col.env))
    with torch.no_grad():  # 0 で始まる項も効かせる
        for q in m.parameters():
            q.add_(0.02 * torch.randn_like(q))
        for q in m.pred_policy2.parameters():
            q.add_(0.5 * torch.randn_like(q))
    seen = []
    import mjrl.recheck_train as rt

    orig = rt.Pending
    try:
        rt.Pending = lambda **k: seen.append(k) or orig(**k)
        col.collect(m, {}, Timer(), SimpleNamespace(sample=lambda: None), Accum())
    finally:
        rt.Pending = orig
    assert len(seen) >= 10 and "cand_waits" in seen[0]["t"]
    t = {k: torch.cat([s["t"][k] for s in seen]) for k in seen[0]["t"]}
    with torch.no_grad():
        q = torch.softmax(forward(m, t, False, critic=False).logits.float(), -1).numpy()
        z = torch.softmax(forward(m, {**t, "cand_waits": torch.ones_like(t["cand_waits"])}, False, critic=False).logits.float(), -1).numpy()
    old = np.stack([s["p_old"] for s in seen])
    assert abs(q - old).max() < 1e-4
    assert abs(z - old).max() > 1e-4, "モデルは cand_waits を読んでいる（抜けると、待ちの付く候補のある場面でずれる）"


def _same_inputs(rollout_t: dict, recheck_t: dict) -> None:
    """ふつうの行と recheck の行で、モデルに渡る欄の名前・1 行の形・型が同じ。違えば AssertionError"""
    from mjrl.rollout import ANSWER_KEYS, LABEL_KEYS

    made = {"action", "logp", "value", *LABEL_KEYS}  # 集めるときに付ける、その行動と結果の記録（観測ではない）
    a = {k: (tuple(v.shape[1:]), v.dtype) for k, v in rollout_t.items() if k not in made and k not in ANSWER_KEYS}
    b = {k: (tuple(v.shape[1:]), v.dtype) for k, v in recheck_t.items()}
    assert a == b, f"ふつうの行だけ：{sorted(a.keys() - b.keys())}、recheck の行だけ：{sorted(b.keys() - a.keys())}、違い：{[k for k in a.keys() & b.keys() if a[k] != b[k]]}"


def test_recheck_keeps_only_its_own_row():
    """取っておく行は写し：切り出したままだと、その行を持っている間、ステップの全部の行がメモリに残る（本 3 の最初の起動で +20 GB、2026-12-16）"""
    from types import SimpleNamespace

    from mjrl import rollout
    from mjrl.pool import Pool
    from mjrl.stats import Accum
    from mjrl.timing import Timer
    from test_policy3 import cfg_s3

    cfg = cfg_s3(False)
    cfg.recheck.enabled, cfg.recheck.frac, cfg.recheck.reps, cfg.recheck.max_per_step = True, 0.2, 2, 4
    col = rollout.Collector(cfg, Pool(cfg.pool, 0), torch.device("cpu"))
    orig, n = col.recheck.select, []

    def select(b, *a, **k):
        before = set(col.recheck.pending)
        orig(b, *a, **k)
        for did in set(col.recheck.pending) - before:
            n.append(did)
            assert not any(np.shares_memory(v.numpy(), b[q]) for q, v in col.recheck.pending[did].t.items())

    col.recheck.select = select
    torch.manual_seed(0)
    col.collect(MjModel(cfg.model, dims_of(col.env)), {}, Timer(), SimpleNamespace(sample=lambda: None), Accum())
    assert n


@pytest.mark.parametrize("p3", [False, True, "obs_v2"])
def test_recheck_rows_have_exactly_the_model_inputs_of_the_rollout_rows(p3):
    """手順 ⓪ の誤り 9 の再発防止：名前・形・型が全部同じ。モデルに実際に渡る引数も、ふつうの行・recheck の行（貯めたもの・分けたもの）で同じ"""
    from types import SimpleNamespace

    from mjrl import rollout
    from mjrl.pool import Pool
    from mjrl.recheck_train import recheck_loss, split_batch
    from mjrl.stats import Accum
    from mjrl.timing import Timer
    from test_policy3 import cfg_s3

    cfg = cfg_s3(p3 is True)
    # OBS_V2：足した配列（state_x・events_x・tile_x・act_x）も、ふつうの行と recheck の行で同じ
    cfg.model.obs_v2 = p3 == "obs_v2"
    # 今のカリキュラムの ③ の設定で入っている欄を全部使う（足した事実 opp_facts_ext も）
    cfg.model.opp_fact_width, cfg.model.yakuhai_fixed = 76, True
    cfg.recheck.enabled, cfg.recheck.frac, cfg.recheck.reps, cfg.recheck.max_per_step = True, 0.2, 2, 4
    col = rollout.Collector(cfg, Pool(cfg.pool, 0), torch.device("cpu"))
    torch.manual_seed(0)
    m = MjModel(cfg.model, dims_of(col.env))
    seen: list[list] = []
    orig = m.forward
    # 足した配列はキーワード引数 obs_x（events_x の長さは出来事の列と同じく、まとまりで決まるので型だけ）
    m.forward = lambda *a, **k: seen.append([None if x is None else (tuple(x.shape[1:]), x.dtype) for x in a]
                                            + [(q, x.dtype if q == "events_x" else (tuple(x.shape[1:]), x.dtype)) for q, x in sorted((k.get("obs_x") or {}).items())]
                                            ) or orig(*a, **k)
    rows = col.collect(m, {}, Timer(), SimpleNamespace(sample=lambda: None), Accum())
    rt = None
    for _ in range(6):
        rt = col.recheck.batch(0, torch.device("cpu"))
        if rt is not None and len(rt["weight"]) >= 4:
            break
        rows = col.collect(m, {}, Timer(), SimpleNamespace(sample=lambda: None), Accum())
    assert rt is not None and len(rt["weight"]) >= 4 and "opp_facts_ext" in rt["t"]
    from mjrl.model import X_KEYS

    assert (set(X_KEYS) <= set(rt["t"])) == (p3 == "obs_v2") and (set(X_KEYS) <= set(rows.t)) == (p3 == "obs_v2")
    _same_inputs(rows.t, rt["t"])
    for part in split_batch(rt, 2, torch.Generator().manual_seed(0)):
        _same_inputs(rows.t, part["t"])
    seen.clear()
    rollout.forward(m, rows.t, False, critic=False)
    recheck_loss(m, rt, False)
    a, b = seen
    a[1] = b[1] = None  # 出来事の列の長さだけは、まとまりの中の一番長い行で決まる
    assert a == b and sum(x is None for x in a) == 2, "モデルの引数（出来事の列・価値の入力のほか）が、片方だけ None・違う形・違う型"
    # この確かめが効くこと：どの欄を 1 つ抜いても、形や型を変えても落ちる
    for k in rt["t"]:
        with pytest.raises(AssertionError):
            _same_inputs(rows.t, {q: v for q, v in rt["t"].items() if q != k})
        with pytest.raises(AssertionError):
            _same_inputs({q: v for q, v in rows.t.items() if q != k}, rt["t"])
    with pytest.raises(AssertionError):
        _same_inputs(rows.t, {**rt["t"], "cand_x": rt["t"]["cand_x"][:, :-1]})
    with pytest.raises(AssertionError):
        _same_inputs(rows.t, {**rt["t"], "cand_waits": rt["t"]["cand_waits"].int()})


@pytest.mark.parametrize("size", [0.1, 100.0])
def test_capped_backward_limits_the_added_gradient_and_keeps_the_rest(size):
    """D-172：recheck の勾配だけを、ほかの勾配の cap 倍までに縮める。小さければそのまま、ほかの勾配と recheck の向きは変わらない"""
    from mjrl.ppo import capped_backward

    m = torch.nn.Linear(3, 1, bias=False)
    x, y = torch.tensor([[3.0, 4.0, 0.0]]), torch.tensor([[0.0, 0.0, size]])
    m(x).sum().backward()
    f = float(capped_backward(m, m(y).sum(), 0.5))
    assert f == pytest.approx(min(1.0, 2.5 / size))
    assert torch.allclose(m.weight.grad, torch.tensor([[3.0, 4.0, min(size, 2.5)]]))


def test_training_records_the_recheck_gradient_cap(tmp_path):
    """学習のループ：grad_cap を使うと倍率が記録され、上限がとても小さければ倍率も小さい。既定では記録しない"""
    from test_mjrl import run_updates, tiny

    for cap in (0.0, 1e-4):
        cfg = tiny(recheck__enabled=True, recheck__frac=0.05, recheck__reps=2, recheck__max_per_step=2, recheck__spread=True, samples__every=0,
                   recheck__grad_cap=cap)
        run = tmp_path / str(cap)
        run_updates(run, cfg, 4)
        rows = [json.loads(x)["train"] for x in (run / "stats.jsonl").read_text(encoding="utf-8").splitlines()]
        got = [r["recheck_grad_scale"] for r in rows if "recheck_grad_scale" in r]
        assert all(0 <= r["grad_clipped_frac"] <= 1 for r in rows)
        assert (got == []) if cap == 0 else (got and max(got) < 0.5)


def test_repeated_recheck_rows_are_used_evenly_and_keep_the_size_of_the_loss():
    """D-172：どのミニバッチにも同じ数の判断が重なりなしで入り、使う回数がそろう。1 回りの平均は、分けない損失と同じ大きさ"""
    from mjrl.recheck_train import repeat_batch

    m, rt = recheck_batch(30)
    rt["t"]["row"] = torch.arange(30)
    strip = lambda q: {**q, "t": {k: v for k, v in q["t"].items() if k != "row"}}  # noqa: E731
    sub = repeat_batch(rt, 12, 10, torch.Generator().manual_seed(3))
    assert len(sub) == 12 and all(len(set(q["t"]["row"].tolist())) == 10 for q in sub)
    assert np.bincount(torch.cat([q["t"]["row"] for q in sub]).numpy(), minlength=30).tolist() == [4] * 30
    with torch.no_grad():
        whole = float(recheck_loss(m, strip(rt), False))
        assert abs(sum(float(recheck_loss(m, strip(q), False)) for q in sub) / 12 - whole) < 1e-5
        few = repeat_batch(rt, 3, 100, torch.Generator().manual_seed(3))
        assert [len(q["weight"]) for q in few] == [30] * 3 and abs(float(recheck_loss(m, strip(few[0]), False)) - whole) < 1e-5


def test_repeated_rows_keep_candidate_results_with_their_decision():
    from mjrl.recheck_train import repeat_batch

    n = 7
    cr = torch.tensor([i for i in range(n) for _ in range(3)])
    rt = {"t": {"row": torch.arange(n)}, "target": torch.ones(n, 2), "weight": torch.ones(n), "cand_rows": cr, "cand_acts": cr * 10,
          "cand_winner": cr[:, None].repeat(1, 2), "cand_deltas": cr[:, None, None].repeat(1, 2, 3)}
    for q in repeat_batch(rt, 5, 3, torch.Generator().manual_seed(0)):
        own = q["t"]["row"][q["cand_rows"]]
        assert torch.equal(q["cand_acts"], own * 10) and len(own) == 9 and q["cand_share"] == pytest.approx(1.0)
