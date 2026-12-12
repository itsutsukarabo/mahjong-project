"""recheck の統計の向き（オーナーの決定 2026-12-12 の 5 (c)）：種類ごとの「目標 − π_old」の符号付きの平均（見送り・π_old の一番高い行動）"""

import numpy as np
from test_recheck_always import IDX, make

from mjrl.recheck_train import STRATA, Pending


def pending(kind: str, cands: list[int], p_old: dict[int, float], vals: list[float]) -> Pending:
    po = np.zeros(len(IDX))
    for a, v in p_old.items():
        po[a] = v
    reps = 16
    return Pending(seat=0, cands=cands, q=1.0, p_old=po, t={}, models=np.zeros(3), update=0,
                   vals=np.array([[v] * reps for v in vals]) + np.random.default_rng(0).normal(0, 1e-3, (len(vals), reps)),
                   got=np.ones((len(vals), reps), bool), winner=np.zeros((len(vals), reps)), deltas=np.zeros((len(vals), reps, 3)),
                   kind=STRATA.index(kind))


def test_signed_shift_of_pass_and_top_action():
    rc, _ = make([])
    pon, pas = IDX["pon:C,C"], IDX["pass"]
    # ポンが高い方（0.7）だが見送りの方が値が高い：見送りの確率が上がる（正）、一番高い行動（ポン）の確率は下がる（負）
    rc.pending[1] = pending("pon", [pon, pas], {pon: 0.7, pas: 0.3}, [0.0, 0.5])
    rc._complete(1, rc.pending[1])
    # 打牌の判断（見送りなし）：一番高い打牌の値が高い → 正
    d1, d2 = IDX["dahai:1p"], IDX["dahai:2p"]
    rc.pending[2] = pending("discard", [d1, d2], {d1: 0.6, d2: 0.4}, [0.5, 0.0])
    rc._complete(2, rc.pending[2])
    st = rc.take_stats()
    assert st["target_pass_shift_by_kind"]["pon"] > 0.2
    assert st["target_top_shift_by_kind"]["pon"] < -0.2
    assert "discard" not in st["target_pass_shift_by_kind"]
    assert st["target_top_shift_by_kind"]["discard"] > 0.2
    # 動いた大きさ（符号なし）は見送りの動きの大きさと同じ（候補 2 つ）
    assert abs(st["target_tv_by_kind"]["pon"] - st["target_pass_shift_by_kind"]["pon"]) < 1e-6
    assert rc.take_stats()["target_pass_shift_by_kind"] == {}
