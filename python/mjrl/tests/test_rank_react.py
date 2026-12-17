"""持ち点の揺さぶり（STAGE3_PLAN §11.2 の測り 1）の場面の選び方と、差の抜き直し"""

import numpy as np

from mjrl.probes.rank_react import KINDS, NAMES, TILES, condition_change, diff_ci, excess_ci, tile_actions


def blank():
    return np.zeros((TILES, 60), np.float32), np.zeros((12, 14), np.float32)


def test_win_scene_changes_only_when_the_end_or_the_rank_change_differs():
    m = np.zeros(len(NAMES), bool)
    (t, a), (_, b) = blank(), blank()
    a[0, 0] = b[0, 0] = 1
    b[0, 10] = 0.25  # 局の後の順位だけが違う（順位の変化は同じ）
    assert condition_change("W", m, t, t, a, b) == 0
    b[0, 11] = 1 / 3
    assert condition_change("W", m, t, t, a, b) == 1
    b[0, 0] = a[0, 0] = 0  # 和了できない枠は見ない
    assert condition_change("W", m, t, t, a, b) == 0


def test_riichi_and_discard_scenes_look_at_differences_between_actions():
    d, r = tile_actions("dahai"), tile_actions("reach")
    m = np.zeros(len(NAMES), bool)
    m[d[3, 0]] = m[d[5, 0]] = m[r[3, 0]] = True
    (x, a), (y, _) = blank(), blank()
    x[[3, 5], 20 + 3] = y[[3, 5], 20 + 3] = 2.0
    y[3, 20 + 5] = 0.4  # 牌 3・道 0・立直の「上がる」
    assert np.isclose(condition_change("R", m, x, y, a, a), 0.4)
    assert condition_change("D", m, x, y, a, a) == 0  # D はダマだけを見る
    y[[3, 5], 20] = 0.5  # 全部の候補が同じだけ変わる：選ぶ手には効かない
    assert condition_change("D", m, x, y, a, a) == 0
    y[3, 20] = 0.9
    assert np.isclose(condition_change("D", m, x, y, a, a), 0.2)


def test_the_difference_is_the_mean_of_the_three_kinds():
    def out(shift):
        return {f"own_score_swap|{k}|changed": [[g, 0.1 * (i + 1) + shift, 0, 0, 0, 0] for g in range(20 * (i + 1))] for i, k in enumerate(KINDS)}

    v, lo, hi = diff_ci(out(0.05), out(0.0), "own_score_swap", "changed", reps=200)
    assert np.allclose([v, lo, hi], 0.05)


def test_a_rise_in_both_kinds_of_scenes_is_not_counted_as_reading_the_condition():
    rng = np.random.default_rng(0)
    noise = {(k, c): rng.normal(0, 0.01, 40) for k in KINDS for c in ("changed", "same")}

    def out(changed, same):
        up = {"changed": changed, "same": same}
        return {f"own_score_swap|{k}|{c}": [[g, 0.2 + up[c] + (n[g] if up[c] else 0), 0, 0, 0, 0] for g in range(40)] for (k, c), n in noise.items()}

    v, lo, hi = excess_ci(out(0.05, 0.05), out(0, 0), "own_score_swap", reps=500)
    assert lo < 0 < hi and abs(v) < 0.01  # 持ち点全体に敏感になっただけ
    v, lo, hi = excess_ci(out(0.08, 0.05), out(0, 0), "own_score_swap", reps=500)
    assert lo > 0 and lo < v < hi and abs(v - 0.03) < 0.01
