"""新② の続きの u362 から pool.active_k を 3 にする前の確かめ（オーナー 2026-12-21）：新② と同じプールの設定（n 10・decay 0.8・
latest_frac 0.5、版 v0〜v350 の 8 つ。窓の残りの 2 つの枠は最新で埋める）で、1,000 更新ぶんの席の選び方を数え、版ごと（最新を含む）に
選ばれる割合が active_k 0（今まで）と同じになる"""

import numpy as np

from mjrl.config import PoolCfg
from mjrl.pool import LATEST, Entry, Pool

UPDATES = 1000
GAMES = 300  # 1 更新に始める対局の数の目安（席は 3）


def shares(k: int, seed: int = 20261221) -> tuple[dict[int, float], int]:
    p = Pool(PoolCfg(self_only=False, latest_frac=0.5, n=10, save_every=50, decay=0.8, active_k=k), seed=seed)
    p.past = [Entry(v, f"v{v}", "") for v in range(0, 400, 50)]
    cnt: dict[int, int] = {}
    most_in_one_update = 0
    gid = 0
    for upd in range(362, 362 + UPDATES):
        p.begin_update(upd)
        a = p.assign(np.arange(gid, gid + GAMES), 3)
        gid += GAMES
        most_in_one_update = max(most_in_one_update, len(set(a[a != LATEST].tolist())))
        for v, c in zip(*np.unique(a, return_counts=True)):
            cnt[int(v)] = cnt.get(int(v), 0) + int(c)
    tot = sum(cnt.values())
    return {v: c / tot for v, c in cnt.items()}, most_in_one_update


def test_active_k_3_keeps_the_share_of_each_version_new2_pool():
    full, n_full = shares(0)
    sub, n_sub = shares(3)
    assert n_full == 8 and n_sub <= 3
    keys = sorted(set(full) | set(sub))
    diffs = {v: sub.get(v, 0.0) - full.get(v, 0.0) for v in keys}
    print({("latest" if v == LATEST else f"v{v}"): (round(full.get(v, 0.0), 4), round(sub.get(v, 0.0), 4)) for v in keys})
    # 席 900,000 個ぶん。版ごとの割合の差は 0.01 未満（最新の割合も同じ）
    assert max(abs(d) for d in diffs.values()) < 0.01, diffs
