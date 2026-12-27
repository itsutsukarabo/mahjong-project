"""RECHECK_CORRECT_PLAN §2.1 の H（recheck.logit_stop、オーナー 2026-12-27）：案 L の押しを、候補の中で平均を引いたロジットが判断を作った時から
動き s の向きに |s| まで届いたら止める。戻す力はかけない。前の形（logit_stop なし）は 6b の 1 本目で、押しが弱まらずロジットの幅が広がった（§8.7）"""
from types import SimpleNamespace

import numpy as np
import pytest
import torch

from mjrl import recheck_train as R
from mjrl.recheck_train import once_scale, recheck_loss, repeat_batch

S = torch.tensor([[0.18, -0.12, -0.06, 0.0]])  # 候補の中で平均 0、上限 δ_max 0.18
MASK = torch.tensor([[True, True, True, True]])


class Tiny(torch.nn.Module):
    """ロジット ＝ k × (x W)。k はロジットの感じやすさ（∂z/∂θ の大きさ）"""

    def __init__(self, k: float, dim: int = 8, seed: int = 0):
        super().__init__()
        g = torch.Generator().manual_seed(seed)
        self.W = torch.nn.Parameter(torch.randn(dim, 4, generator=g) * 0.1)
        self.k = k

    def logits(self, x):
        return self.k * (x @ self.W)


@pytest.fixture(autouse=True)
def fake_forward(monkeypatch):
    import mjrl.rollout as ro

    monkeypatch.setattr(ro, "forward", lambda model, t, bf16, critic=False: SimpleNamespace(logits=model.logits(t["x"]), pred=None))


def centered(z, m=MASK):
    mf = m.float()
    return (z - (z * mf).sum(-1, keepdim=True) / mf.sum(-1, keepdim=True)) * mf


def rt_of(model, x, w=1.0, stop=True):
    rt = {"t": {"x": x}, "weight": torch.full((len(x),), w), "logit_shift": S.expand(len(x), -1).clone(), "logit_mask": MASK.expand(len(x), -1).clone()}
    if stop:
        with torch.no_grad():
            rt["logit_old"] = centered(model.logits(x))
    return rt


def pos(model, x, rt):
    """候補ごとの、s の向きに測った今の位置 − |s|（正なら s を越えた）"""
    with torch.no_grad():
        d = centered(model.logits(x)) - rt["logit_old"]
    return torch.sign(S) * d - S.abs()


X = torch.tensor([[1.0, 0.5, -0.3, 0.2, 0.7, -0.4, 0.1, 0.9]])


def run_sgd(k, lr, steps, stop=True):
    m = Tiny(k)
    rt = rt_of(m, X, stop=stop)
    ref = rt_of(m, X)  # 位置を測るための z̃_old（stop=False でも同じ始まり）
    for _ in range(steps):
        m.zero_grad()
        recheck_loss(m, rt, False, branch=False).backward()
        with torch.no_grad():
            m.W -= lr * m.W.grad
    return m, rt, ref


def test_stops_within_s_after_200_uses():
    m, rt, _ = run_sgd(1.0, 0.05, 200)
    over = pos(m, X, rt)
    moving = S != 0
    print("H: over s after 200 uses", over[moving].tolist())
    # 届いて止まる：越える量は 1 歩の動き（SGD 0.05 × k² × |x|² × |s| 程度）より小さい
    step = 0.05 * float((X ** 2).sum()) * 0.18
    assert float(over[moving].max()) <= step
    # 着いた後の勾配は 0
    m.zero_grad()
    recheck_loss(m, rt, False, branch=False).backward()
    assert float(m.W.grad.abs().max()) == 0.0
    # 前の形（logit_stop なし）は同じ 200 回で s を大きく越える（押しが弱まらない）
    m0, _, ref = run_sgd(1.0, 0.05, 200, stop=False)
    over0 = pos(m0, X, ref)
    print("old form: over s after 200 uses", over0[moving].tolist())
    assert float(over0[moving].max()) > 10 * 0.18


@pytest.mark.parametrize("k", [1.0, 10.0])
def test_bound_does_not_grow_with_sensitivity(k):
    """感じやすさ k を 10 倍にしても、上限は |s| ＋ 1 歩分のまま（前の形の 1 回分は k² 倍に動いた）。1 歩が小さい学習率で"""
    lr = 1e-3 / k ** 2  # どちらも 1 歩の動きが同じ大きさになる学習率
    m, rt, _ = run_sgd(k, lr, 4000)
    over = pos(m, X, rt)[S != 0]
    step = lr * k ** 2 * float((X ** 2).sum()) * 0.18
    print(f"k={k}: max over {float(over.max()):.5f} (one step {step:.5f})")
    assert float(over.max()) <= step + 1e-6
    assert float(over.min()) >= -1e-6 - 0.18  # 動かす候補はどれも始まりより s の向きに動いた（届いたか、届く途中）


@pytest.mark.parametrize("k", [1.0, 10.0, 100.0])
def test_adam_overshoot_one_and_few_steps(k):
    """1 の a（オーナー）：感じやすさが大きい時、Adam で 1 歩・数歩進めて s をどれだけ越えるか。Adam の 1 歩はパラメータごとにほぼ lr 動くので、
    ロジットの動きは lr × k × Σ|x|。越える量はこの 1 歩の動きまで（止まった後は勾配 0 で、Adam の慣性の分だけ進む）。数は記録して見る"""
    m = Tiny(k)
    rt = rt_of(m, X)
    opt = torch.optim.Adam(m.parameters(), lr=2.582e-4)
    res = []
    for step in range(1, 21):
        opt.zero_grad()
        recheck_loss(m, rt, False, branch=False).backward()
        opt.step()
        if step in (1, 5, 20):
            res.append((step, float(pos(m, X, rt)[S != 0].max())))
    one = 2.582e-4 * k * float(X.abs().sum()) * 4  # 1 歩のロジットの動きの上の見込み（4 列）
    print(f"Adam k={k}: over s at steps {res}, one-step move bound {one:.4f}")
    # 越える量は、1 歩の動きの見込み × 歩の数（止まった後の慣性を含む、20 歩）より小さい
    assert all(o <= one * 20 for _, o in res)


def test_with_weight_once_move_is_bounded_by_s():
    """1 の b：weight_once（持っておく 4 更新 × epoch 2 × repeat_batch）と組んだ時の、1 つの判断の局面のロジットの動き。
    自分の押しは |s| で止まるが、重みを共有するほかの判断の押し（ここでは 200 の判断がみな同じ向き）で s を越えることがある（記録、§8.7）。
    前の形より小さいこと、1 回分の重みが小さい時は届かない（押しすぎない）ことを確かめる"""
    keep, epochs, mbs, rows = 4, 2, 64, 32
    n = 200
    res = {}
    for lr in (40.0, 0.05):
        for stop in (True, False):
            m = Tiny(1.0)
            x = torch.randn(n, 8, generator=torch.Generator().manual_seed(1))
            rt = rt_of(m, x, stop=stop) | {"life": torch.full((n,), float(keep)), "target": torch.zeros(n, 4)}
            with torch.no_grad():
                z0 = centered(m.logits(x), rt["logit_mask"])
            gen = torch.Generator().manual_seed(0)
            for _u in range(keep):
                for _e in range(epochs):
                    for q in once_scale(repeat_batch(rt, mbs, rows, gen), rt, epochs):
                        m.zero_grad()
                        recheck_loss(m, q, False, branch=False).backward()
                        with torch.no_grad():
                            m.W -= lr / n * m.W.grad
            with torch.no_grad():
                d = centered(m.logits(x), rt["logit_mask"]) - z0
            over = (torch.sign(rt["logit_shift"]) * d - rt["logit_shift"].abs())[:, :3]
            res[(lr, stop)] = (float(over.max()), float(over.median()))
            print(f"weight_once lr={lr} stop={stop}: max over s {res[(lr, stop)][0]:.4f}, median {res[(lr, stop)][1]:.4f}")
    assert res[(40.0, True)][0] < res[(40.0, False)][0] / 2  # 大きい重みでは、H は前の形よりずっと越えない
    assert res[(0.05, True)][1] < -0.05  # 1 回分が小さい時は届かない


def test_old_form_unchanged_without_key():
    """logit_stop なし（前の形の設定、fever2・r6b の前の 1 本目）：logit_old を足さず、損失は前の式のまま"""
    m = Tiny(1.0)
    rt = rt_of(m, X, stop=False)
    lg = m.logits(X).float()
    mf = MASK.float()
    zc = centered(lg)
    s = S * mf
    want = (0.5 * ((zc - zc.detach() - s) ** 2 * mf).sum(-1)).sum()
    assert torch.allclose(recheck_loss(m, rt, False, branch=False), want)
    assert "logit_old" not in rt


def test_logit_old_from_p_old_matches_centered_logits():
    """Rechecker.batch の z̃_old：log π_old を候補の中で平均を引いたものは、候補の中で平均を引いたロジットと同じ（合法手全部の logsumexp は消える）"""
    z = torch.tensor([2.0, -1.0, 0.5, 3.0, -4.0])
    lm = np.array([True, True, False, True, False])
    po = torch.softmax(z, -1).numpy().astype(np.float64)
    lo = np.where(lm, np.log(po), 0.0)
    lo = np.where(lm, lo - lo.sum() / lm.sum(), 0.0)
    zz = z.numpy()
    want = np.where(lm, zz - zz[lm].mean(), 0.0)
    assert np.allclose(lo, want, atol=1e-6)


def test_logit_stop_needs_logit_strength():
    rc = SimpleNamespace(logit_stop=True, strength="coef", keep_updates=4, se_split=False)
    rk = R.Rechecker.__new__(R.Rechecker)
    rk.rc = rc
    rk.done = []
    with pytest.raises(ValueError, match="logit_stop needs"):
        R.Rechecker.batch(rk, update=1, dev=torch.device("cpu"))


def test_logit_spread_watch_in_stats(tmp_path, monkeypatch):
    """1 の c：watch.logit_spread で stats の train.logit_spread に種類ごとのロジットの幅（collapse_probe と同じ物差し）。既定の false では書かない"""
    import importlib

    import mjrl.rollout as ro

    importlib.reload(ro)  # fake_forward を外す（本物の forward で回す）
    from mjrl.stats import read_jsonl
    from mjrl.train import Trainer
    from test_schedule_v2 import cfg_v2

    for on in (True, False):
        cfg = cfg_v2(total_updates=10)
        cfg.samples.every = 0
        cfg.watch.logit_spread = on
        run = tmp_path / f"run{on}"
        Trainer(cfg, run).train(max_updates=1, log_every=0)
        t = read_jsonl(run / "stats.jsonl")[0]["train"]
        if on:
            ls = t["logit_spread"]
            assert ls["all"]["n"] > 0 and ls["all"]["range_p50"] >= 0 and "seconds" in ls
            assert sum(v["n"] for k, v in ls.items() if k not in ("all", "seconds")) == ls["all"]["n"]
        else:
            assert "logit_spread" not in t


def _done_for_overshoot():
    lg_old = torch.tensor([[1.0, 0.0, -1.0, 0.5]])
    p_old = torch.softmax(lg_old, -1)[0].numpy().astype(np.float32)
    d = R.Done(t={"x": torch.zeros(1, 8)}, target=p_old, weight=1.0, update=0, first=1, p_old=p_old,
               logit_shift=np.array([0.18, -0.12, -0.06, 0.0], np.float32), logit_mask=np.array([True, True, True, False]))
    now = SimpleNamespace(logits=lambda x: torch.tensor([[1.3, -0.2, -1.1, 0.5]]).expand(len(x), -1))
    return d, now


def test_end_overshoot_matches_hand_values():
    """2（オーナー 2026-12-27）：一生を終えた判断の越える量。候補の中で平均を引くと 作った時 [1, 0, −1]・今 [1.3, −0.2, −1.1]、
    動き [0.3, −0.2, −0.1]、s の向きに [0.3, 0.2, 0.1]、越える量 ＝ − |s| で [0.12, 0.08, 0.04]"""
    d, now = _done_for_overshoot()
    o = R.end_overshoot(now, [d], torch.device("cpu"))
    assert o["decisions"] == 1 and o["cands"] == 3
    assert abs(o["max"] - 0.12) < 1e-4 and abs(o["p50"] - 0.08) < 1e-4
    assert abs(o["p90"] - float(np.percentile([0.04, 0.08, 0.12], 90))) < 1e-4
    assert o["reached_frac"] == 1.0 and o["seconds"] >= 0


def test_batch_writes_overshoot_for_decisions_leaving_the_buffer():
    d, now = _done_for_overshoot()
    rk = R.Rechecker.__new__(R.Rechecker)
    rk.rc = SimpleNamespace(keep_updates=4, logit_stop=True, strength="logit", se_split=True, target_floor=0, target_gate=False,
                            target_floor_split=False, sigma_ref=0.05, reps=8)
    rk.done, rk.stats, rk.watch = [d], {}, False
    R.Rechecker.batch(rk, update=5, dev=torch.device("cpu"), model=now)  # 外れる（5 − 0 ＞ 4）
    assert abs(rk.stats["overshoot"]["max"] - 0.12) < 1e-4 and rk.done == []
