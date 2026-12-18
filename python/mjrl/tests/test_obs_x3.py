"""観測の版 3（OBS_V3_DESIGN §J）：mj-py の `obs_x=3` と、決めた対局ごとの席ごとの版（`obs_x_seats`）"""

from __future__ import annotations

import mj_py
import numpy as np

OV = "[table]\nlength = 'hanchan'"
X3 = {"state_x3", "events_x", "tile_ids3", "tile_x3", "act_x3", "obs_ver"}
X2 = {"state_x", "events_x", "tile_x", "act_x"}


def play(obs_x, steps: int, seed: int = 5, **kw):
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=8, seed=seed, overrides=OV, obs_x=obs_x, **kw)
    rng = np.random.default_rng(seed)
    out = []
    b = env.observe()
    for _ in range(steps):
        out.append(b)
        acts = np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]])
        b = env.step(b["decision_id"], acts)
    return env, out


def cut_ids(mask: np.ndarray) -> list[int]:
    """打牌・立直の候補の牌の番号（打牌は 247〜320、立直は 173〜246。牌の番号は (id − 始まり) // 2）"""
    ids = set()
    for act in np.nonzero(mask)[0]:
        if 173 <= act <= 320:
            ids.add(int((act - (247 if act >= 247 else 173)) // 2))
    return sorted(ids)


def test_version_3_arrays_and_shared_fields_match_version_2():
    """obs_x=3：版 3 の配列だけが増え（版 2 の配列は出ない）、今までの配列と events_x と版 2 と同じ欄は版 2 と同じ"""
    env0, a = play(None, 60)
    env2, b = play(True, 60)
    env3, c = play(3, 60)
    assert not env3.obs_x and env3.obs_x3 and env2.obs_x and not env2.obs_x3
    sx, rows, per, slots, ap = env3.obs_x3_dims
    assert rows == 14
    for x, y, z in zip(a, b, c):
        assert set(z) - set(x) == X3
        for k, v in x.items():
            if isinstance(v, np.ndarray):
                assert np.array_equal(v, z[k]), k
        n = len(z["decision_id"])
        assert z["state_x3"].shape == (n, sx) and z["state_x3"].dtype == np.float32
        assert z["tile_ids3"].shape == (n, rows) and z["tile_ids3"].dtype == np.int8
        assert z["tile_x3"].shape == (n, rows, per) and z["tile_x3"].dtype == np.float16
        assert z["act_x3"].shape == (n, slots, ap) and z["act_x3"].dtype == np.float16
        assert (z["obs_ver"] == 3).all()
        assert np.array_equal(z["events_x"], y["events_x"])
        assert np.array_equal(z["state_x3"][:, :13], y["state_x"][:, :13])
        for i in range(n):
            ids = cut_ids(z["mask"][i])
            k = len(ids)
            assert list(z["tile_ids3"][i, :k]) == ids and (z["tile_ids3"][i, k:] == -1).all()
            assert (z["tile_x3"][i, k:] == 0).all()
            # 行の始めの 7 欄は版 2 の tile_x のその牌の番号の行と同じ（どちらも f16）
            assert np.array_equal(z["tile_x3"][i, :k, :7], y["tile_x"][i, ids, :7])
            assert np.array_equal(z["act_x3"][i, :, :14], y["act_x"][i])


def test_versions_per_seat_in_a_schedule():
    """obs_x_seats：席ごとに版 2・版 3 を作る。版の違う行の配列は 0、同じ版の行は全部の席が同じ版の対局と同じ値"""
    games = 6
    sched = [(g, mj_py.game_seed(4, g), [False] * 3) for g in range(games)]
    seats = [[3, 2, 2] if g % 2 == 0 else [2, 3, 0] for g in range(games)]

    def run(**kw):
        env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=4, seed=4, schedule=sched, **kw)
        rng = np.random.default_rng(1)
        out = []
        b = env.observe()
        while not env.is_done:
            out.append(b)
            acts = np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]])
            b = env.step(b["decision_id"], acts)
        return env, out

    env, mix = run(obs_x_seats=seats)
    _, all2 = run(obs_x=True)
    _, all3 = run(obs_x=3)
    assert env.obs_x and env.obs_x3
    seen = {0: 0, 2: 0, 3: 0}
    for m, b2, b3 in zip(mix, all2, all3):
        assert np.array_equal(m["decision_id"], b2["decision_id"])
        want = np.array([seats[g][s] for g, s in zip(m["game_id"], m["seat"])])
        assert np.array_equal(m["obs_ver"], want)
        for v in (0, 2, 3):
            seen[v] += int((want == v).sum())
        two, three = want == 2, want == 3
        assert np.array_equal(m["events_x"][two | three], b2["events_x"][two | three])
        assert (m["events_x"][~(two | three)] == 0).all()
        for k in ("state_x", "tile_x", "act_x"):
            assert np.array_equal(m[k][two], b2[k][two]), k
            assert (m[k][~two] == 0).all(), k
        for k in ("state_x3", "tile_x3", "act_x3", "tile_ids3"):
            assert np.array_equal(m[k][three], b3[k][three]), k
        assert (m["tile_ids3"][~three] == -1).all()
        assert (m["state_x3"][~three] == 0).all()
    assert min(seen.values()) > 50, seen
