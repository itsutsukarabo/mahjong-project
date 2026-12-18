"""版 2 の足した配列の守り（OBS_V3_DESIGN §J.6、オーナー 2026-12-18）：版 3 を足しても、`VecEnv(obs_x=True)`（既定の版 2）の
`state_x`・`events_x`・`tile_x`・`act_x` は 1 ビットも変わらない。配信・対戦・今のモデル（s3d3 など）が使っている。

指紋は版 3 を作る前の main（a6b750a の Rust のコード）で取った値。値をわざと変えるときは、オーナーに確かめてから取り直す。"""

from __future__ import annotations

import hashlib

import mj_py
import numpy as np

# （判断の数、sha256 の頭 16 桁）。600 手 × 4 卓、種 11、打ち手は種 11 の一様な合法手
WANT = {
    "tenhou-sanma": (2400, "f7cffe1cc1390313"),
    "mjsoul-sanma": (2400, "f7cffe1cc1390313"),
    "tenhou-sanma-v1": (2400, "360fbb5e209b2c7f"),
    "mjsoul-sanma-v1": (2400, "3c1253f6d199c8b7"),
}


def digest(rules: str, steps: int = 600, seed: int = 11) -> tuple[int, str]:
    env = mj_py.VecEnv(rules=rules, num_tables=4, seed=seed, obs_x=True)
    rng = np.random.default_rng(seed)
    h = hashlib.sha256()
    b = env.observe()
    n = 0
    for _ in range(steps):
        for k in ("state_x", "events_x", "tile_x", "act_x"):
            a = np.ascontiguousarray(b[k])
            h.update(f"{k}{a.dtype}{a.shape}".encode())
            h.update(a.tobytes())
        n += len(b["decision_id"])
        acts = np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]])
        b = env.step(b["decision_id"], acts)
    return n, h.hexdigest()[:16]


def test_obs_x_true_is_version_2_and_unchanged():
    for rules, want in WANT.items():
        assert digest(rules) == want, rules
