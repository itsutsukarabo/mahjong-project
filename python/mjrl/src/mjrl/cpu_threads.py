"""測りの道具の CPU のスレッドの数（オーナー 2026-12-28）。

- 合わせて 12 以下：torch（OpenMP・MKL）と mj-py の卓（rayon）の合計を `--threads` の数にする。半分ずつ分ける（12 → torch 6・rayon 6）。
  前は `--threads 12` を torch と卓の両方に渡し（合わせて 24）、`VecEnv(threads=0)` は rayon の既定（論理コアの数 24）だったので、
  柱 2 の測りが CPU を 1,200〜1,400% 使い、ほかのセッションの push の検査を重くした（2026-12-28 10:10〜11:23 の load.log）
- interop は 1（測りの推論は 1 本の流れなので、torch の interop の池は使わない）。OMP・MKL・RAYON の環境の変数も同じ数にする
  （子のプロセスと、あとから作られる池にも効かせるため）
- 卓の結果は rayon の数で変わらない（mj-py の env.rs の deterministic_across_threads）。GPU の推論も CPU のスレッドの数で変わらない。
  CPU の推論・学習の計算は torch のスレッドの数で浮動小数点が変わる（D-147 のテストの実測：12 → 503c3276・4 → 4ec85e6d）
- 学習（train.py・rollout）と配信（stream_gen・stage3_watch）はこれを使わない（学習の数は報告だけ。オーナー 2026-12-28）
- CPU の使う量：`CpuMeter` が、そのプロセスの全部のスレッドの CPU 時間 ÷ 経過時間（100% ＝ 1 コア）を出す
"""

from __future__ import annotations

import os
import time

TOTAL = 12

_state: dict = {}


def split(total: int) -> tuple[int, int]:
    """合わせての数を (torch, rayon) に分ける。半分ずつ（奇数の時は rayon を 1 多く）、どちらも 1 以上"""
    if total < 2:
        raise ValueError(f"threads は 2 以上（torch と卓に 1 ずつ）：{total}")
    t = total // 2
    return t, total - t


def apply(total: int = TOTAL) -> dict:
    """測りの道具の起動の初めに呼ぶ。torch のスレッド・interop 1・OMP/MKL/RAYON の環境の変数を決め、決めた数を返す"""
    t, r = split(total)
    os.environ["OMP_NUM_THREADS"] = str(t)
    os.environ["MKL_NUM_THREADS"] = str(t)
    os.environ["RAYON_NUM_THREADS"] = str(r)
    import torch

    torch.set_num_threads(t)
    try:
        torch.set_num_interop_threads(1)
    except RuntimeError:
        pass  # interop の池がもう動いている（同じプロセスで 2 回目）：今の数のまま。記録の interop で分かる
    _state.update(total=total, torch=torch.get_num_threads(), interop=torch.get_num_interop_threads(), rayon=r)
    return dict(_state)


def env_threads() -> int:
    """mj-py の VecEnv に渡す卓のスレッドの数。apply の後はその rayon の数、呼ぶ前は既定の 12 の半分（0 ＝ 論理コアの数は使わない）"""
    return int(_state.get("rayon") or split(TOTAL)[1])


def state() -> dict:
    return dict(_state)


class CpuMeter:
    """このプロセスの CPU の使う量（全部のスレッドの CPU 時間 ÷ 経過時間 × 100。100% ＝ 1 コア）"""

    def __init__(self) -> None:
        self.t0 = time.perf_counter()
        self.c0 = time.process_time()

    def result(self) -> dict:
        wall = time.perf_counter() - self.t0
        cpu = time.process_time() - self.c0
        return {"wall_s": round(wall, 1), "cpu_s": round(cpu, 1), "cpu_pct": round(100.0 * cpu / wall, 1) if wall > 0 else 0.0}
