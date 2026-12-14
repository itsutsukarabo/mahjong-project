"""§11.5 の 3（オーナー 2026-12-14、D-145）：recheck.weight_once なら、1 つの判断の重みの合計（全部のエポック・全部の使い回し・持っておく
keep_updates ＋ 1 回の更新を足したもの）が、1 回だけ学ぶときの重み（1 つのミニバッチで 1 回、今までと同じ数え方の大きさ）になる"""

from __future__ import annotations

import numpy as np
import torch
from test_recheck_always import make

from mjrl.recheck_train import Done, once_scale, repeat_batch, split_batch, take_batch


def coef(q: dict) -> torch.Tensor:
    """部分 q の中の判断ごとの、損失 Σ w KL ／ weight_sum での係数"""
    return q["weight"] / q["weight_sum"]


def lifetime(rt: dict, life: int, epochs: int, make_parts) -> np.ndarray:
    """判断ごとに、持っておく life 回の更新 × epochs 回のエポックで使うたびの係数を足したもの"""
    tot = np.zeros(len(rt["weight"]))
    for _ in range(life * epochs):
        for q in once_scale(make_parts(), rt, epochs):
            if q is not None:
                np.add.at(tot, q["ix"].numpy(), coef(q).numpy())
    return tot


def test_the_total_weight_of_a_decision_is_one_use():
    # n を k で割り切れる数にする（割り切れないと、1 回りの残りに何度も当たってあるエポックで 1 回も使われない判断がまれにあり、その分は足りない。
    # 本 2 の数（734 判断・192 ミニバッチ・32 個）では 1 エポック 8.7 回りなので、ほぼ起きない）
    n, parts, k, epochs, life = 48, 12, 8, 2, 5
    g = torch.Generator().manual_seed(0)
    w = torch.rand(n, generator=g) + 0.5
    w = w / w.mean()
    rt = {"t": {"row": torch.arange(n)}, "target": torch.ones(n, 2) / 2, "weight": w, "life": torch.full((n,), float(life))}
    # 使い回す形：1 回分 ＝ 1 つのミニバッチで 1 回 ＝ w ／ k（repeat_batch の weight_sum は k）
    tot = lifetime(rt, life, epochs, lambda: repeat_batch(rt, parts, k, g))
    assert np.allclose(tot, (w / k).numpy(), rtol=1e-5)
    # 分けるだけの形：1 回分 ＝ w ／ (全部の重み ／ ミニバッチの数)
    tot = lifetime(rt, life, epochs, lambda: split_batch(rt, parts, g))
    assert np.allclose(tot, (w * parts / w.sum()).numpy(), rtol=1e-5)
    # spread なし（全部をエポックの最初のミニバッチに）：1 回分 ＝ w ／ 全部の重み
    tot = lifetime(rt, life, epochs, lambda: [take_batch(rt, torch.arange(n), 1.0)] + [None] * (parts - 1))
    assert np.allclose(tot, (w / w.sum()).numpy(), rtol=1e-5)
    # 今まで（weight_once なし）は、使い回しの形で約 parts × k ÷ n × epochs × life 倍
    old = np.zeros(n)
    for _ in range(life * epochs):
        for q in repeat_batch(rt, parts, k, g):
            np.add.at(old, q["ix"].numpy(), coef(q).numpy())
    assert abs(float((old / (w / k).numpy()).mean()) - parts * k / n * epochs * life) < 0.5


def test_life_counts_the_updates_left_from_the_first_use():
    """完了が遅れて、作られた更新より後に初めて使う判断は、残りの更新の数で割る（足すと 1 回分）"""
    rc, _ = make([])
    mk = lambda u: Done(t={"x": torch.zeros(1, 1)}, target=np.ones(2, np.float32) / 2, weight=1.0, update=u, cands=[0, 1],
                        winner=np.zeros((2, 2)), deltas=np.zeros((2, 2, 3)))
    rc.done = [mk(10)]
    seen = {}
    for u in range(10, 20):
        if u == 12:
            rc.done.append(mk(10))  # 更新 10 に作られ、12 で初めて使う
        b = rc.batch(u, torch.device("cpu"))
        if b is not None:
            seen[u] = b["life"].tolist()
    assert seen[10] == [5.0] and seen[12] == [5.0, 3.0] and seen[14] == [5.0, 3.0] and 15 not in seen
    # どちらの判断も、使った更新の数 × (1 ／ life) ＝ 1
    assert sum(1 / v[0] for v in seen.values()) == 1.0 and sum(1 / v[1] for v in seen.values() if len(v) > 1) == 1.0


def test_training_with_weight_once_scales_the_recheck_rows(tmp_path):
    """学習のループで weight_once なら、recheck の損失に入る重みが使う回数で割られる（既定では割らない）"""
    import mjrl.recheck_train as rtm
    from test_learning_checks import tiny
    from test_mjrl import run_updates

    seen: dict[bool, list[float]] = {}
    orig = rtm.recheck_loss
    for once in (False, True):
        got: list[float] = []

        def rec(model, batch, bf16):
            got.append(float((batch["weight"] / batch["weight_sum"]).max()))
            return orig(model, batch, bf16)

        cfg = tiny(recheck__enabled=True, recheck__frac=0.05, recheck__reps=2, recheck__max_per_step=2, recheck__spread=True, samples__every=0,
                   ppo__minibatch=64, recheck__rows_per_minibatch=3, recheck__weight_once=once)
        rtm.recheck_loss = rec
        try:
            assert run_updates(tmp_path / str(once), cfg, 4) is not None
        finally:
            rtm.recheck_loss = orig
        assert got
        seen[once] = got
    assert max(seen[True]) < max(seen[False]), "使う回数で割るので、1 回ごとの重みは小さい"
