"""hanchan_check.check の点数の合計の式（LOG_FORMAT §4 の 113〜114 行）：供託 × points.riichi_deposit と、それまでの局の rake を入れる"""

from __future__ import annotations

import json

from mjrl.hanchan_check import check


def _game(points: dict, kyokus: list[dict], final: list[int]) -> dict:
    evs = [{"type": "game_start", "kyoku_idx": -1, "rules": {"points": points}}]
    scores, kyotaku = [points["starting"]] * 3, 0
    for i, k in enumerate(kyokus):
        evs.append({"type": "kyoku_start", "kyoku_idx": i, "bakaze": "E", "kyoku": i + 1, "scores": scores, "honba": 0, "kyotaku": kyotaku})
        evs.append({"type": "kyoku_end", "kyoku_idx": i, "honba_next": 0, "renchan": False, **k})
        scores, kyotaku = k["scores"], k["kyotaku"]
    ranks = [sorted(range(3), key=lambda s: (-final[s], s)).index(s) + 1 for s in range(3)]
    evs.append({"type": "game_end", "kyoku_idx": -1, "scores": final, "ranks": ranks, "tobi": [False] * 3})
    return {"game_id": 0, "scores": final, "log_jsonl": "\n".join(json.dumps(e) for e in evs)}


def _problems(out: dict) -> dict:
    return {k: v for k, v in out.items() if k.startswith("problem_")}


def test_without_rake_the_formula_is_unchanged():
    g = _game({"starting": 35000, "riichi_deposit": 1000},
              [{"scores": [34000, 35000, 35000], "kyotaku": 1}, {"scores": [45000, 30000, 30000], "kyotaku": 0}], [45000, 30000, 30000])
    assert _problems(check([g], 200)) == {}
    bad = _game({"starting": 35000, "riichi_deposit": 1000}, [{"scores": [34000, 35000, 35000], "kyotaku": 0}], [34000, 35000, 35000])
    assert set(_problems(check([bad], 200))) == {"problem_points_not_conserved", "problem_final_points"}


def test_rake_paid_in_earlier_kyoku_is_counted_until_the_end():
    # フィーバー三麻の形：0 点から、供託は 0 点、局ごとのレーキは持ち点から引かれる
    pts = {"starting": 0, "riichi_deposit": 0}
    g = _game(pts, [{"scores": [6, -3, -4], "kyotaku": 1, "rake": [1, 0, 0]}, {"scores": [8, -3, -8], "kyotaku": 0, "rake": [2, 0, 0]}], [8, -3, -8])
    assert _problems(check([g], 200)) == {}
    # レーキを数えないと合わない
    g2 = _game(pts, [{"scores": [6, -3, -4], "kyotaku": 0}], [6, -3, -4])
    assert set(_problems(check([g2], 200))) == {"problem_points_not_conserved", "problem_final_points"}
