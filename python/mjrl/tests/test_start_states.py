"""CURRICULUM_V2 §14：mj-py の始めの状態（`starts`）・袋（`start_bag`）・閉じる局（`stop_at`）のテスト（D-145）

(1) 渡さない卓は今と 1 ビットも同じ（ここでは同じ版の中で、渡さない・None の一覧を渡すを比べる。新旧の版の突き合わせは
    tools/compare_mj_py.py の 44,800 行 × 4、D-147 の A テストは test_d147_learning_unchanged.py）
(2) `starts` の状態が最初の局の観測（場風・局・本場・供託・親・点数）に入る
(3) `stop_at`：南 3 局の始まりで閉じ、南 2 局の連荘の間は閉じない。半荘が先に終わる卓は普通の終局
(4) 袋の引き方が対局の番号だけで決まる（卓の数・再開しても同じ）
(5) 断る組み合わせを 1 つずつ
"""

from __future__ import annotations

import mj_py
import numpy as np
import pytest

try:
    mj_py.VecEnv(rules="tenhou-sanma", num_tables=1, seed=0, stop_at=None)
except TypeError:
    pytest.skip("mj_py without starts (CURRICULUM_V2 §14)", allow_module_level=True)

HANCHAN = "[table]\nlength = 'hanchan'"
S2 = {"scores": [30000, 40000, 35000], "bakaze": 1, "kyoku": 2, "honba": 1, "kyotaku": 0, "oya": 1}


def sched(games: int, seed: int = 3, bots=(False, True, True)):
    return [(g, int(mj_py.game_seed(seed, g)), list(bots)) for g in range(games)]


def run(env, seed: int = 0, keep_rows: bool = False):
    """でたらめに打って最後まで進める（行動はマスクだけから決める）。返すのは (行のまとまりの一覧, 終わった対局, 終わった局)"""
    rng = np.random.default_rng(seed)
    rows, fins, ends = [], [], []
    b = env.observe()
    for _ in range(100_000):
        if keep_rows:
            rows.append(b)
        fins += b["finished"]
        ends += b["kyoku_ends"]
        if env.is_done:
            break
        b = env.step(b["decision_id"], np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]]))
    return rows, fins, ends


def first_rows(rows) -> dict[int, tuple]:
    """対局ごとの最初の行の (局の番号, 局の始まりの情報, 点数)"""
    out = {}
    for b in rows:
        for i, g in enumerate(b["game_id"]):
            out.setdefault(int(g), (int(b["kyoku_idx"][i]), b["kyoku_start_info"][i].tolist(), b["kyoku_start_scores"][i][:3].tolist()))
    return out


def same_batches(a, b) -> None:
    assert len(a) == len(b)
    for x, y in zip(a, b):
        assert x.keys() == y.keys()
        for k in x:
            if isinstance(x[k], np.ndarray):
                assert x[k].dtype == y[k].dtype and np.array_equal(x[k], y[k]), k
            else:
                assert x[k] == y[k], k


def test_untouched_tables_are_identical():
    """(1)：starts に None だけの一覧・stop_at なしは、渡さないのと全部の配列・終わった対局の記録が同じ"""
    kw = dict(rules="tenhou-sanma", num_tables=8, seed=5, threads=1, overrides=HANCHAN)
    a = run(mj_py.VecEnv(**kw, schedule=sched(8)), keep_rows=True)
    b = run(mj_py.VecEnv(**kw, schedule=sched(8), starts=[None] * 8, stop_at=None), keep_rows=True)
    same_batches(a[0], b[0])
    assert a[1] == b[1] and a[2] == b[2]
    assert all("stopped" not in f for f in a[1])


def test_starts_go_into_the_first_kyoku():
    """(2)：渡した状態がその対局の最初の局の観測（局の始まりの情報 = 場風・局〔1 始まり〕・本場・供託・親、点数）と局の記録に入る。
    局の番号は 0 から。None の対局は東 1 局から"""
    st2 = {"scores": [43000, 31000, 30000], "bakaze": 0, "kyoku": 3, "honba": 2, "kyotaku": 1, "oya": 2}
    starts = [S2, None, st2, S2]
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=4, seed=5, threads=1, overrides=HANCHAN, schedule=sched(4), starts=starts)
    rows, fins, ends = run(env, keep_rows=True)
    fr = first_rows(rows)
    want = {0: (0, [1, 2, 1, 0, 1], [30000, 40000, 35000]), 1: (0, [0, 1, 0, 0, 0], [35000, 35000, 35000]),
            2: (0, [0, 3, 2, 1, 2], [43000, 31000, 30000]), 3: (0, [1, 2, 1, 0, 1], [30000, 40000, 35000])}
    assert fr == want
    first_end = {int(r["game_id"]): r for r in ends if int(r["kyoku_idx"]) == 0}
    assert {k: v for k, v in first_end[2]["start"].items()} == st2
    assert len(fins) == 4 and all(f["kyokus"] >= 1 and sorted(f["ranks"]) == [1, 2, 3] for f in fins)


def test_stop_at_closes_at_south_3_and_not_during_south_2_renchan():
    """(3)：南 2 局から始めて stop_at = 南 3 局。閉じた卓は stopped と、閉じた局の始まりの状態（局の記録の next と同じ）を持ち、順位・報酬は 0。
    南 2 局の連荘（親の和了・聴牌）の間は閉じない。南 3 局の前に終わった対局（飛び）は普通の終局"""
    games = 120
    low = {"scores": [1000, 69000, 35000], "bakaze": 1, "kyoku": 2, "honba": 0, "kyotaku": 0, "oya": 1}
    starts = [S2 if g % 2 else low for g in range(games)]
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=16, seed=7, threads=1, overrides=HANCHAN, schedule=sched(games, 7), starts=starts,
                       stop_at=(1, 3))
    _, fins, ends = run(env)
    assert len(fins) == games
    by_game: dict[int, list] = {}
    for r in ends:
        by_game.setdefault(int(r["game_id"]), []).append(r)
    stopped = [f for f in fins if f.get("stopped")]
    normal = [f for f in fins if not f.get("stopped")]
    renchan_seen = 0
    for f in stopped:
        st = f["stop_state"]
        assert (st["bakaze"], st["kyoku"], st["oya"]) == (1, 3, 2)
        rs = sorted(by_game[int(f["game_id"])], key=lambda r: r["kyoku_idx"])
        # 閉じるまでの局は全部 南 2 局（連荘を含む）で、最後の局の next が閉じた状態
        assert all((r["start"]["bakaze"], r["start"]["kyoku"]) == (1, 2) for r in rs) and rs[-1]["next"] == st
        assert f["kyokus"] == len(rs) and f["scores"] == st["scores"][:3]
        assert f["ranks"] == [0, 0, 0] and f["rewards"] == [0.0, 0.0, 0.0]
        renchan_seen += len(rs) > 1
    for f in normal:
        rs = by_game[int(f["game_id"])]
        assert sorted(f["ranks"]) == [1, 2, 3] and rs[-1]["game_over"] and rs[-1]["next"] is None
        assert all((r["start"]["bakaze"], r["start"]["kyoku"]) == (1, 2) for r in rs)
    assert len(stopped) >= 30 and len(normal) >= 5 and renchan_seen >= 5, (len(stopped), len(normal), renchan_seen)


def test_stop_at_does_not_close_the_starting_kyoku_renchan():
    """始めの状態がその局（南 3 局）なら、その局の連荘でも閉じない（局が替わって入った時だけ閉じる）。その後の南 3 局には入らないので普通の終局"""
    st = {"scores": [30000, 40000, 35000], "bakaze": 1, "kyoku": 3, "honba": 0, "kyotaku": 0, "oya": 2}
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=8, seed=9, threads=1, overrides=HANCHAN, schedule=sched(24, 9), starts=[st] * 24,
                       stop_at=(1, 3))
    _, fins, _ = run(env)
    assert len(fins) == 24 and not any(f.get("stopped") for f in fins)


def bag_starts(seed: int, first: int, tables: int, games: int, bag) -> dict[int, list]:
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=tables, seed=seed, threads=1, overrides=HANCHAN, first_game_index=first, start_bag=bag)
    rng = np.random.default_rng(0)
    out: dict[int, list] = {}
    b = env.observe()
    while len(out) < games:
        for i, g in enumerate(b["game_id"]):
            if int(b["kyoku_idx"][i]) == 0:
                out.setdefault(int(g), b["kyoku_start_info"][i].tolist() + b["kyoku_start_scores"][i][:3].tolist())
        b = env.step(b["decision_id"], np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]]))
    return out


def test_bag_draw_depends_only_on_the_game_index():
    """(4)：袋から引く状態は対局の通し番号（と種）だけで決まる：卓の数を変えても、途中の番号から再開しても、同じ番号は同じ状態。
    袋の全部の状態が引かれる"""
    bag = [dict(S2, honba=h) for h in range(4)] + [{"scores": [35000, 35000, 35000], "bakaze": 0, "kyoku": k, "honba": 0, "kyotaku": 0,
                                                     "oya": k - 1} for k in (1, 2, 3)]
    a = bag_starts(11, 0, 8, 40, bag)
    b = bag_starts(11, 0, 3, 40, bag)
    c = bag_starts(11, 17, 5, 12, bag)
    common = sorted(set(a) & set(b))
    assert len(common) >= 30 and all(a[g] == b[g] for g in common)
    common = sorted(set(a) & set(c))
    assert len(common) >= 5 and all(a[g] == c[g] for g in common)
    want = {(s["bakaze"], s["kyoku"], s["honba"]) for s in bag}
    assert {(v[0], v[1], v[2]) for v in a.values()} == want
    assert bag_starts(12, 0, 8, 40, bag) != a  # 種が違えば引き方も違う


@pytest.mark.parametrize(
    "kw, msg",
    [
        (dict(reshuffles=[(5, 0, 1, 9)], starts=[S2]), "reshuffles"),
        (dict(record_logs=True, starts=[S2]), "record_logs"),
        (dict(starts=[dict(S2, scores=[30000, 40000, 30000])]), r"starts\[0\]: scores \+ kyotaku"),
        (dict(starts=[dict(S2, oya=0)]), r"starts\[0\]: oya"),
        (dict(starts=[dict(S2, kyoku=0)]), r"starts\[0\]: kyoku is 1-based"),
        (dict(starts=[S2, S2]), "one entry per schedule game"),
        (dict(start_bag=[S2]), "start_bag is for games without a schedule"),
        (dict(stop_at=(1, 0)), "stop_at"),
    ],
)
def test_rejects(kw, msg):
    """(5)：断る組み合わせと、TableState::check に通らない状態（受け取る時に確かめる）"""
    over = "[table]\nlength = 'single'" if "reshuffles" in kw else HANCHAN
    with pytest.raises(ValueError, match=msg):
        mj_py.VecEnv(rules="tenhou-sanma", num_tables=1, seed=0, overrides=over, schedule=sched(1), **kw)


def test_rejects_without_schedule():
    with pytest.raises(ValueError, match="record_logs"):
        mj_py.VecEnv(rules="tenhou-sanma", num_tables=1, seed=0, overrides=HANCHAN, record_logs=True, start_bag=[S2])
    with pytest.raises(ValueError, match="start_bag is empty"):
        mj_py.VecEnv(rules="tenhou-sanma", num_tables=1, seed=0, overrides=HANCHAN, start_bag=[])
    with pytest.raises(ValueError, match="one entry per schedule game"):
        mj_py.VecEnv(rules="tenhou-sanma", num_tables=1, seed=0, overrides=HANCHAN, starts=[S2])
    with pytest.raises(ValueError, match=r"start_bag\[1\]: seat 0 is already busted"):
        mj_py.VecEnv(rules="tenhou-sanma", num_tables=1, seed=0, overrides=HANCHAN, start_bag=[S2, dict(S2, scores=[-1000, 71000, 35000])])
