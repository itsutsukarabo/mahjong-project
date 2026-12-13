"""本 2（s3d2）の止めた後の確かめ（オーナー 2026-12-14 の 2 の (2)・(3)、D-145）：recheck の行が何回学ばれるかと、(a′) の多重比較

(2) recheck の完了した判断は、作られた更新から keep_updates 回後の更新まで使われる（`Rechecker.batch` の `update - d.update <= keep_updates`。
    keep_updates = 4 なら 5 回の更新）。spread・rows_per_minibatch = k では 1 回の更新で判断ごとに「ミニバッチの数 × k ÷ 判断の数」回。
    本 2 の記録（stats.jsonl の中央値：判断 734・ミニバッチ 192・k 32）では 1 更新に平均 8.4 回（4〜9 回。k で割り切れない残りはその回りで使わない）、作られてから約 42 回。本 1（spread なし）は 1 更新 1 回・約 5 回。
    ふつうの rollout の行は、エポック 1 なので 1 回の更新で 1 回だけ使われ、次の更新では使わない
(3) (a′)（raise_proven）は候補ごとに「一番の手より、差の平均 > 2 × 差の標準誤差」を見る。候補が 3 つあると、本当の差がどれも 0 でも、
    どれかが持ち上がる割合は 1 つのときの約 3 倍になる（多重比較）
"""

from __future__ import annotations

import numpy as np
import torch
from test_recheck_always import make

from mjrl.recheck_train import Done, raise_proven, repeat_batch


def test_done_decisions_are_used_for_keep_updates_plus_one_updates():
    rc, _ = make([])
    assert rc.rc.keep_updates == 4
    rc.done = [Done(t={"x": torch.zeros(1, 1)}, target=np.ones(2, np.float32) / 2, weight=1.0, update=10, cands=[0, 1],
                    winner=np.zeros((2, 2)), deltas=np.zeros((2, 2, 3)))]
    alive = [u for u in range(10, 20) if rc.batch(u, torch.device("cpu")) is not None]
    assert alive == [10, 11, 12, 13, 14]


def test_uses_per_update_with_the_s3d2_numbers():
    n, parts, k = 734, 192, 32
    rt = {"t": {"row": torch.arange(n)}, "target": torch.ones(n, 2) / 2, "weight": torch.ones(n)}
    sub = repeat_batch(rt, parts, k, torch.Generator().manual_seed(0))
    used = np.bincount(torch.cat([q["t"]["row"] for q in sub]).numpy(), minlength=n)
    assert used.sum() == parts * k
    # 1 回りの並べ直しで前から k 個ずつ取り、k に足りない残り（734 − 22 × 32 ＝ 30）はその回りでは使わない。
    # 回りの数は 192 ÷ 22 ＝ 8.7 なので、1 つの判断は 1 更新で最大 9 回、平均 192 × 32 ÷ 734 ＝ 8.37 回（見込みはどの判断も同じ）
    assert used.max() <= -(-parts // (n // k)) == 9
    assert abs(used.mean() - parts * k / n) < 1e-9 and used.min() >= 4
    # 1 つのミニバッチの損失は「全部の判断の重み付き平均」と同じ大きさ（weight_sum ＝ 全部の重み ÷ (n / k)）。1 回の更新で parts 回足される
    assert all(float(q["weight_sum"]) == float(rt["weight"].sum()) * k / n for q in sub)


def null_raise_rate(n_cands: int, scenes: int = 20000, reps: int = 16, seed: int = 0) -> float:
    """本当の差がない候補（同じ繰り返しの共通の部分 ＋ 候補ごとのぶれ）で、一番の手のほかのどれかが持ち上がる場面の割合"""
    rng = np.random.default_rng(seed)
    p = np.array([0.97] + [0.03 / (n_cands - 1)] * (n_cands - 1))  # 下限 0.05 より小さい候補（持ち上がれば p が変わる）
    hit = 0
    for _ in range(scenes):
        v = rng.normal(size=(1, reps)) + rng.normal(size=(n_cands, reps))
        hit += int((raise_proven(p, v, 0.05, 2.0) != p).any())
    return hit / scenes


def test_a_prime_multiple_comparisons():
    one = null_raise_rate(2)
    three = null_raise_rate(4)
    # t 分布（自由度 15）の片側 P(t > 2) ＝ 0.032
    assert 0.025 < one < 0.040
    # 3 つの比べは一番の手を共有するので独立ではない（1 − (1 − 0.032)^3 ＝ 0.093 より少し小さい）
    assert 0.065 < three < 0.095
    assert three > 2.2 * one
