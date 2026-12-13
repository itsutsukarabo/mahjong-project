"""OBS_V2（観測の新しい版、OBS_V2_PLAN §8 の 3）：mj-py の足した配列（`obs_x=True`）と、局の記録の `win_class`（D-145）"""

from __future__ import annotations

import mj_py
import numpy as np

OV = "[table]\nlength = 'hanchan'"


def play(obs_x: bool, steps: int, seed: int = 5):
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=8, seed=seed, overrides=OV, obs_x=obs_x)
    rng = np.random.default_rng(seed)
    out = []
    b = env.observe()
    for _ in range(steps):
        out.append(b)
        acts = np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]])
        b = env.step(b["decision_id"], acts)
    return env, out


def test_obs_x_adds_arrays_and_keeps_the_current_ones_bit_for_bit():
    """obs_x のときだけ 4 つの配列が増え、今までの配列（policy・events・mask・cand_x など）は 1 ビットも変わらない（D-147）"""
    env0, a = play(False, 60)
    env1, b = play(True, 60)
    assert not env0.obs_x and env1.obs_x
    sx, nt, tp, slots, ap = env1.obs_x_dims
    assert nt == 37
    for x, y in zip(a, b):
        assert set(y) - set(x) == {"state_x", "events_x", "tile_x", "act_x"}
        for k, v in x.items():
            if isinstance(v, np.ndarray):
                assert np.array_equal(v, y[k]), k
        n = len(y["decision_id"])
        assert y["state_x"].shape == (n, sx)
        assert y["events_x"].shape == (n, env1.max_events)
        assert y["tile_x"].shape == (n, nt, tp)
        assert y["act_x"].shape == (n, slots, ap)
        # events_x は events と同じ位置：パディング（-1）の所は 0
        pad = y["events"][..., 0] < 0
        assert (y["events_x"][pad] == 0).all()
        assert np.isfinite(y["state_x"]).all() and np.isfinite(y["tile_x"]).all() and np.isfinite(y["act_x"]).all()
        # 打牌・立直の候補でない牌の tile_x は 0（打牌の行動は 247〜320、立直は 173〜246。牌の番号は (id − 始まり) // 2）
        cand = np.zeros((n, nt), bool)
        for i, m in enumerate(y["mask"]):
            for act in np.nonzero(m)[0]:
                if 173 <= act <= 320:
                    cand[i, (act - (247 if act >= 247 else 173)) // 2] = True
        assert (y["tile_x"][~cand] == 0).all()


def test_win_class_matches_winners():
    """局の記録の win_class：和了した席だけ 0〜5（hora.limit の区分）、ほかは −1"""
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=16, seed=3, overrides=OV, schedule=[(g, mj_py.game_seed(3, g), [False] * 3) for g in range(12)])
    rng = np.random.default_rng(0)
    seen = 0
    b = env.observe()
    while not env.is_done:
        for r in b["kyoku_ends"]:
            wc = r["win_class"]
            assert len(wc) == 3
            for s in range(3):
                if s in r["winners"]:
                    assert 0 <= wc[s] <= 5
                    seen += 1
                else:
                    assert wc[s] == -1
        acts = np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]])
        b = env.step(b["decision_id"], acts)
    assert seen > 0


def test_tile_x_and_act_x_are_f16_and_close_to_f32():
    """オーナー 2026-12-14 の (a)：tile_x・act_x は f16 で返す（obs_x_f32=True は確かめ用の f32）。ほかの配列は 1 ビットも変わらない。
    整数の値はそのまま、0 は 0 のまま、0 でない値の相対の誤差は f16 の丸め（2^-11）以内。値は f16 の正規数の範囲（6.1e-5〜65504）に入る"""
    def run(f32: bool):
        env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=8, seed=5, overrides=OV, obs_x=True, obs_x_f32=f32)
        rng = np.random.default_rng(5)
        out, b = [], env.observe()
        for _ in range(120):
            out.append(b)
            b = env.step(b["decision_id"], np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]]))
        return out

    full, half = run(True), run(False)
    nz_seen = 0
    for x, y in zip(full, half):
        assert set(x) == set(y)
        for k, v in x.items():
            if not isinstance(v, np.ndarray):
                continue
            if k in ("tile_x", "act_x"):
                assert v.dtype == np.float32 and y[k].dtype == np.float16, k
                h = y[k].astype(np.float32)
                assert np.isfinite(h).all()
                nz = v != 0
                assert ((h != 0) == nz).all(), k
                if nz.any():
                    assert np.abs(v[nz]).min() >= 6.11e-5 and np.abs(v).max() < 65504, k
                    assert (np.abs(h - v)[nz] <= np.abs(v[nz]) * 2.0**-11).all(), k
                    nz_seen += int(nz.sum())
                whole = v == np.round(v)
                assert (h[whole] == v[whole]).all(), k
            else:
                assert v.dtype == y[k].dtype and np.array_equal(v, y[k]), k
    assert nz_seen > 1000
