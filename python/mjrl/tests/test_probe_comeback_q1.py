"""mjrl.probes.comeback_q1（懸念 1 の Q1、STAGE3_PLAN §11.1）のテスト（D-145）：必要な打点がいちばん安い手であること、聴牌の打点の置き換え、
自己対戦の牌譜からの場面の記録の整合、小さなモデルで最後まで回ること"""

from __future__ import annotations

import json
import types

import mj_py
import numpy as np
import pytest

from mjrl.probes import comeback_q1 as q
from mjrl.stage3 import rule_ranks

RULES = "tenhou-sanma"
OV = "[table]\nlength = 'hanchan'"


def gain_of(scores, oya, honba, kyotaku, seat, loser, entry):
    d = mj_py.hora_deltas(RULES, OV, {"oya": oya, "honba": honba, "kyotaku": kyotaku}, seat, loser, *entry)["deltas"]
    return d[seat], tuple(scores[s] + d[s] for s in range(3))


@pytest.mark.parametrize("scores,oya,honba,kyotaku,seat", [
    ((35000, 34000, 36000), 0, 0, 0, 1),
    ((45000, 30000, 30000), 2, 1, 1, 2),
    ((50000, 35000, 20000), 1, 0, 0, 2),
    ((70000, 20000, 15000), 0, 2, 0, 1),
    ((90000, 10000, 5000), 1, 0, 0, 2),
])
def test_required_is_the_cheapest_hand_that_raises_the_rank(scores, oya, honba, kyotaku, seat):
    req = q.required(RULES, OV, scores, oya, honba, kyotaku, seat)
    r0 = rule_ranks(scores)[seat]
    assert set(req) == {"tsumo"} | {f"ron:{s}" for s in range(3) if s != seat}
    for path, best in req.items():
        loser = None if path == "tsumo" else int(path.split(":")[1])
        cands = [x for x in q.LADDER if (x[1] != 20 if loser is not None else True)]
        raising = []
        for e in cands:
            g, after = gain_of(scores, oya, honba, kyotaku, seat, loser, e)
            if rule_ranks(after)[seat] < r0:
                raising.append(g)
        if best is None:
            assert not raising, path
        else:
            assert best[4] == min(raising), (path, best)
    tiers = [q.TIERS.index(v[3]) for v in req.values() if v is not None]
    assert q.scene_tier(req) == (q.TIERS[min(tiers)] if tiers else "unreachable")


def test_bigger_gap_needs_a_bigger_hand():
    prev = -1
    for gap in (1000, 4000, 9000, 17000, 30000, 60000):
        scores = (35000 + gap // 2, 35000 - gap // 2, 35000)
        t = q.TIERS.index(q.scene_tier(q.required(RULES, OV, scores, 2, 0, 0, 1)))
        assert t >= prev, gap
        prev = t
    assert prev >= q.TIERS.index("haneman")


def test_hand_entry_is_the_highest_hand_not_above_the_points():
    for pts, seat, oya in [(8000, 1, 0), (12000, 0, 0), (3900, 2, 0), (2600, 1, 2), (500, 1, 0)]:
        e = q.hand_entry(RULES, OV, pts, seat, oya)
        if pts < 1000:
            assert e is None
            continue
        p = mj_py.hora_deltas(RULES, OV, {"oya": oya, "honba": 0, "kyotaku": 0}, seat, (seat + 1) % 3, *e)["points"]
        assert p <= pts
        for x in q.LADDER:
            if x[1] == 20:
                continue
            px = mj_py.hora_deltas(RULES, OV, {"oya": oya, "honba": 0, "kyotaku": 0}, seat, (seat + 1) % 3, *x)["points"]
            assert not (p < px <= pts), (pts, e, x)


def self_play_logs(games: int, seed: int):
    env = mj_py.VecEnv(rules=RULES, num_tables=16, seed=seed, overrides=OV, record_logs=True,
                       schedule=[(g, mj_py.game_seed(seed, g), [s != 0 for s in range(3)]) for g in range(games)])
    rng = np.random.default_rng(seed)
    logs = []
    b = env.observe()
    while True:
        logs += [f["log_jsonl"] for f in b["finished"] if f.get("branch") is None]
        if env.is_done:
            break
        n = len(b["decision_id"])
        b = env.step(b["decision_id"], np.array([int(rng.choice(np.nonzero(b["mask"][i])[0])) for i in range(n)], np.int64))
    return logs


def test_analyze_game_records_are_consistent():
    recs = [r for log in self_play_logs(40, 21) for r in q.analyze_game(log, RULES, OV, {})]
    assert len(recs) >= 20
    for r in recs:
        assert r["group"] in ("oorasu", "west") and r["rank_start"] >= 2
        if r["won"]:
            assert r["raised"] == (r["rank_after_kyoku"] < r["rank_start"])
            # 届いたのに必要な打点がない道、はありえない
            if r["raised"] and r["win_path"] in r["required"]:
                assert r["required"][r["win_path"]] is not None
        if r["dealt_in"]:
            assert r["deal_in_tenpai"] is False  # 打牌の判断を渡していない
    s = q.summarize(recs)
    assert s["all"]["n"] == len(recs) and 0 <= s["all"]["win_rate"] <= 1


def test_detectable_difference():
    rng = np.random.default_rng(0)
    bs = [{"val": [list(rng.normal(0.1, 0.2, 16)), list(rng.normal(0.0, 0.2, 16))]} for _ in range(200)]
    d = q.detectable(bs, 400)
    assert d["branch_scenes"] == 200 and abs(d["detectable_v"] - 2.8 * d["sd_of_paired_diff"] / 20) < 1e-3
    assert abs(d["detectable_pt"] - d["detectable_v"] * 135) < 0.02


def test_run_on_a_tiny_model(tmp_path):
    from test_rank_forecast import tiny_s3_run

    run = tiny_s3_run(tmp_path)
    a = types.SimpleNamespace(run=str(run), ckpt=str(run / "ckpt" / "u0000005.pt"), games=6, seed=3, tables=6, threads=2, out=str(tmp_path / "q1"))
    q.run(a)
    d = json.loads((tmp_path / "q1" / "q1.json").read_text(encoding="utf-8"))
    assert d["games"] == 6 and d["update"] == 5
    assert all(s["tier"] in q.TIERS for s in d["scenes"])


def test_can_drop_kinds():
    """下がりうる場面（オーナー 2026-12-12 の 4）：自分が和了しない終わり方で局の後の順位が下がる種類"""
    # 3 位はそれ以上下がらない
    assert q.can_drop(RULES, OV, (60000, 25000, 20000), 0, 0, 0, 2) == []
    # 2 位と 3 位が 5000 差：3 位のツモ・3 位から自分へのロンで抜かれうる。聴牌料（差の動きは最大 3000）では抜かれない。
    # 3 位が 1 位からロンして自分を抜いても、1 位が自分の下に落ちれば順位は同じ
    assert q.can_drop(RULES, OV, (40000, 35000, 30000), 0, 0, 0, 1) == ["ron_me", "tsumo"]
    # 1 位が大きく上なら、3 位が 1 位から満貫をロンして自分を抜く
    assert q.can_drop(RULES, OV, (60000, 35000, 30000), 0, 0, 0, 1) == ["ron_me", "ron_other", "tsumo"]
    # 500 差なら聴牌料でも抜かれる（3 位だけ聴牌：自分 −1000・3 位 +2000）
    assert "noten" in q.can_drop(RULES, OV, (40000, 31000, 30500), 0, 0, 0, 1)
    # 3 位と大差の 2 位は下がらない（役満の直撃でも届かない）
    assert q.can_drop(RULES, OV, (60000, 60000, -15000), 0, 0, 0, 1) == []


def test_drop_split_and_compare():
    recs = [{"game": g, **r} for g, log in enumerate(self_play_logs(40, 21)) for r in q.analyze_game(log, RULES, OV, {})]
    for r in recs:
        assert r["drop_by"] == q.can_drop(RULES, OV, tuple(r["scores"]), r["oya_seat"], r["honba"], r["kyotaku"], r["seat"])
        if r["rank_start"] == 3:
            assert r["drop_by"] == []
    s = q.summarize_drop(recs)
    for t, ss in q.tier_groups(recs).items():
        assert s[t]["drop"]["n"] + s[t]["safe"]["n"] == len(ss)
    assert s["all"]["drop"]["n"] > 0 and s["all"]["safe"]["n"] > 0
    c = q.compare(recs, [dict(r) for r in recs])
    assert c["differ"] == 0 and c["only_old"] == c["only_new"] == 0
    changed = [dict(r) for r in recs]
    changed[0]["won"] = not changed[0]["won"]
    assert q.compare(recs, changed)["differ"] == 1


def scene(scores, seat, oya, group="oorasu", honba=0, kyotaku=0, **kw):
    return {"scores": list(scores), "seat": seat, "oya_seat": oya, "group": group, "honba": honba, "kyotaku": kyotaku, **kw}


def test_drop_tier_plan2():
    """案 2（オーナー 2026-12-12）：抜かれる一番安い手"""
    assert q.drop_tier(RULES, OV, (40000, 35000, 30000), 0, 0, 0, 1) == "below_mangan"
    assert q.drop_tier(RULES, OV, (40000, 31000, 30500), 0, 0, 0, 1) == "noten"
    assert q.drop_tier(RULES, OV, (60000, 25000, 20000), 0, 0, 0, 2) == "none"
    # 3 位と 2 万差：満貫未満では抜かれない
    t = q.drop_tier(RULES, OV, (45000, 40000, 20000), 0, 0, 0, 1)
    assert t in q.TIERS[1:-1] and q.DROP_CLASS.get(t, "mangan_only") == "mangan_only"


def test_win_ends_game_follows_the_engine():
    """和了で半荘が終わるか（after_kyoku：天鳳三麻は 4 万点以上がいれば終わり、いなければ西入、ラス親トップは和了止め）"""
    ron1 = (1, 30, 0)
    # オーラス・子の 2 位が 1 位から 1 翻をロン：4 万点以上がいない → 西入で続く
    assert not q.win_ends_game(RULES, "", scene((38000, 36000, 31000), 1, 2), 0, ron1)
    # 4 万点以上がいる → 終わる
    assert q.win_ends_game(RULES, "", scene((45000, 33000, 27000), 1, 2), 0, ron1)
    # 親（席 2）の和了：トップにならなければ連荘で続く
    assert not q.win_ends_game(RULES, "", scene((45000, 33000, 27000), 2, 2), 0, ron1)
    # 親がトップになれば和了止めで終わる
    assert q.win_ends_game(RULES, "", scene((42000, 20000, 43000), 2, 2), 1, ron1)
    st = q.start_state(scene((1, 2, 3), 0, 1, group="west"))
    assert st["bakaze"] == 2 and st["kyoku"] == 2 and st["oya"] == 1


def test_summarize_ends_partitions_the_scenes():
    recs = [{"game": g, **r} for g, log in enumerate(self_play_logs(40, 21)) for r in q.analyze_game(log, RULES, OV, {})]
    cont = q.continued_after(recs)
    games_last = {}
    for r in recs:
        games_last[r["game"]] = max(games_last.get(r["game"], -1), r["kyoku_idx"])
    assert all((r["game"], r["kyoku_idx"]) not in cont for r in recs if r["kyoku_idx"] == games_last[r["game"]])
    out = q.summarize_ends(RULES, OV, recs, small=10**9)
    wins = sum(v["wins"] for k, v in out.items() if k.startswith("all|") and isinstance(v, dict))
    assert wins == sum(r["won"] for r in recs)
    scenes = sum(v["scenes"] for k, v in out.items() if k.startswith("all|") and k.endswith("|ends|oya") or k.startswith("all|") and k.endswith("|ends|ko"))
    assert scenes == len(recs)
