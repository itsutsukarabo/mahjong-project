"""debug_analysis の後ろに足した [286, 320)（2026-12-28、RECHECK_CORRECT_PLAN §8.13）の確かめ：
その牌を切って立直した後の手で、フィーバーの道のりの抜きの欄 b_nuki を riichi = true で数えた値（9 は昇格が届かない、立直の候補にない牌は -1）。

- 前からの 286 欄と、方策の観測・events・mask は、欄を足す前の mj_py と 1 ビットも同じ（hash は足す前の build で取った）
- 値は立直の候補にある牌にだけ立ち（ほかは -1）、0〜9。フィーバーのない卓では全部 -1
- 見えている 1m が 3 枚以上・フィ萬かバ萬が 2 枚とも見えている時に 9、届く手で 9 でないことは、mj-py の Rust のテスト（env.rs の
  `debug_b_nuki_*`）で、作った席の見え方から確かめる
"""

from __future__ import annotations

import hashlib
from pathlib import Path

import mj_py
import numpy as np
import pytest

from mjrl.config import load
from mjrl.model import x_env_kw
from mjrl.measure import Acts

CFGS = Path(__file__).resolve().parents[1] / "configs"
UNREACHABLE = 9

# 足す前の mj_py（2b51e6cf の build）で _digest を回した値
GOLDEN = {
    "fever2": "38f61dec0cc17eaf389af214075c314aeb8d20837c89eec81ea45c5b5dcea34a",
    "s3d3": "f5204659404177db63681b871f4f1a177f67355e56bc8b5140722eb265237ede",
}


def _play(cfg_name: str, games: int, seed: int, keep=None):
    """一様に打つ（種で決まる）。各判断の (policy, events, mask, debug_analysis) を keep に渡す"""
    cfg = load(CFGS / f"{cfg_name}.toml")
    e = cfg.env
    sched = [(i, mj_py.game_seed(seed, i), [False] * 3) for i in range(games)]
    env = mj_py.VecEnv(rules=e.rules, num_tables=games, seed=seed, threads=2, reward=e.reward, max_events=e.max_events,
                       overrides=e.overrides(), schedule=sched, debug_obs=True, record_logs=True, **x_env_kw(cfg))
    rng = np.random.default_rng(seed)
    fins = []
    b = env.observe()
    fins += b["finished"]
    while not env.is_done:
        mask = b["mask"]
        a = np.array([rng.choice(np.nonzero(m)[0]) for m in mask], dtype=np.int64)
        if keep is not None:
            keep(b)
        b = env.step(b["decision_id"], a)
        fins += b["finished"]
    return env, fins


def _digest(cfg_name: str) -> str:
    h = hashlib.sha256()

    def keep(b):
        for k in ("decision_id", "policy", "events", "events_len", "mask"):
            h.update(np.ascontiguousarray(b[k]).tobytes())
        h.update(np.ascontiguousarray(b["debug_analysis"][:, :286]).tobytes())

    _play(cfg_name, 12, 2812, keep)
    return h.hexdigest()


@pytest.mark.parametrize("cfg_name", ["fever2", "s3d3"])
def test_old_columns_and_inputs_unchanged(cfg_name):
    if not (CFGS / f"{cfg_name}.toml").exists():
        pytest.skip(f"{cfg_name}.toml がない")
    assert _digest(cfg_name) == GOLDEN[cfg_name]


def test_tenhou_rows_are_minus_one():
    """フィーバーのない卓では [286, 320) は全部 -1"""
    if not (CFGS / "s3d3.toml").exists():
        pytest.skip("s3d3.toml がない")
    seen = []
    _play("s3d3", 4, 7, lambda b: seen.append(b["debug_analysis"][:, 286:320].copy()))
    assert seen and all((x == -1).all() for x in seen)


def test_b_nuki_matches_the_visible_nuki_tiles():
    """立直の候補にある牌にだけ値が立ち（ほかは -1）、抜きの牌だけで届かないと決まる局面では 9、届く局面では 9 でない"""
    acts = Acts(370)
    rows = []

    def keep(b):
        an, mask = b["debug_analysis"], b["mask"]
        for i in range(len(mask)):
            reach_kinds = {int(acts.tile_kind[j]) for j in np.nonzero(mask[i] & acts.is_reach)[0]}
            on = {k for k in range(34) if an[i, 286 + k] != -1}
            assert on == reach_kinds, (on, reach_kinds)
            for k in on:
                assert 0 <= an[i, 286 + k] <= UNREACHABLE
                rows.append(int(an[i, 286 + k]))

    _play("fever2", 96, 4242, keep)
    assert len(rows) >= 5  # 一様に打つので聴牌は少ない（種で決まる：96 局で 5 つ）
    vals = set(rows)
    assert UNREACHABLE in vals and vals - {UNREACHABLE}, vals

