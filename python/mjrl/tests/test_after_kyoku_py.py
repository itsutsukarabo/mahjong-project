"""mj_py.after_kyoku（③ の注釈の着順の予測、2026-12-10、オーナーの判断 案 A）が、mj-py の半荘の実際の局の記録（kyoku_ends）と一致するテスト（D-145）"""

from __future__ import annotations

import mj_py
import numpy as np


def test_after_kyoku_matches_kyoku_ends_of_real_hanchan():
    ov = "[table]\nlength = 'hanchan'"
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=16, seed=3, overrides=ov, schedule=[(g, mj_py.game_seed(3, g), [False] * 3) for g in range(40)])
    rng = np.random.default_rng(0)
    seen = {"next": 0, "end": 0, "draw": 0, "renchan": 0}
    b = env.observe()
    while not env.is_done:
        for r in b["kyoku_ends"]:
            if not r["winners"] and not r["exhaustive"]:
                continue  # 途中流局は扱わない
            st = r["start"]
            hora = bool(r["winners"])
            oya = int(st["oya"])
            flag = (oya in r["winners"]) if hora else bool(r["tenpai"][oya])
            kyotaku_next = 0 if r["next"] is None else int(r["next"]["kyotaku"])
            got = mj_py.after_kyoku("tenhou-sanma", ov, st, list(r["scores_after"]), kyotaku_next, hora, flag)
            if r["game_over"]:
                assert got["game_over"]
                seen["end"] += 1
            else:
                assert not got["game_over"]
                assert got["next"] == {k: r["next"][k] for k in got["next"]}, (got, r)
                seen["next"] += 1
                seen["renchan"] += int(r["next"]["oya"] == oya)
            seen["draw"] += int(not hora)
        n = len(b["decision_id"])
        acts = np.array([int(rng.choice(np.nonzero(b["mask"][i])[0])) for i in range(n)], np.int64)
        b = env.step(b["decision_id"], acts)
    assert seen["end"] > 0 and seen["next"] > 100 and seen["draw"] > 0 and seen["renchan"] > 0, seen


def test_kyotaku_now_is_in_the_batch():
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=4, seed=1)
    b = env.observe()
    assert b["kyotaku_now"].shape == (len(b["decision_id"]),)
    assert (b["kyotaku_now"] >= b["kyoku_start_info"][:, 3]).all()
