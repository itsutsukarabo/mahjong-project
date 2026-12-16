"""枝の答えのファイルに OBS_V2 の足した配列を付ける（mjrl.branch_ref --add-x、オーナー 2026-12-17）：打ち直した行が ID で同じ判断に当たり、今の配列は 1 ビットも変わらない"""

import pytest
import torch
from test_random_regret import SEED
from test_stage3_watch import cfg_s3, tiny_model

from mjrl import branch_ref as br
from mjrl.model import X_KEYS
from mjrl.probes import random_regret as rr


def test_replay_finds_the_same_decisions_and_keeps_every_old_array():
    cfg = cfg_s3()
    m = tiny_model(cfg)
    old = {}

    def want(sid, row, legal, act, p):
        old[tuple(int(x) for x in sid.split("-"))] = {k: torch.from_numpy(row[k].copy()) for k in br.KEYS if k in row}
        return []

    rr.play(m, cfg, None, range(2), SEED, 0.05, 1, 1, want)
    assert len(old) > 3 and not any(set(X_KEYS) & v.keys() for v in old.values())
    new = br.replay_rows(m, cfg, range(2), SEED, set(old))
    a = {k: torch.cat([old[i][k] for i in old]) for k in next(iter(old.values()))}
    b = {k: torch.cat([new[i][k] for i in old]) for k in next(iter(new.values()))}
    out = br.with_x(a, b, "t")
    assert out.keys() == a.keys() | set(X_KEYS) and all(torch.equal(out[k], a[k]) for k in a)
    with pytest.raises(ValueError, match="policy"):
        br.with_x({**a, "policy": a["policy"] + 1e-6}, b, "t")
    with pytest.raises(ValueError, match="出ない場面"):
        br.replay_rows(m, cfg, range(2), SEED, {(0, 0, 9999, 0)})
