"""点の単位（RECHECK_CORRECT_PLAN §8 の G7、オーナー 2026-12-26）：点の決め打ち（表示の × 10000、ダマの打点の線 8,000・12,000）を、ルールの points_scale から出す。

points_scale は mj-features の obs.rs の `points_scale`（FEVER_RULES_PLAN §20.7 の ◆17）と同じ：点数の方式が han_linear（フィーバー）なら 100、fu_han（天鳳・雀魂）なら 10000。
観測の点の欄（cand_x の ダマ・立直の点数など）は ÷ points_scale なので、表示は × points_scale で点に戻す。
学習のプロセス（train・rollout・ppo）からは読まれない（predict_v2.delta_units も同じ式で出す）。
"""
from __future__ import annotations

from functools import lru_cache

# 満貫の線（子・親）を points_scale に対する割合で：天鳳・雀魂（10000）では今までの 8,000・12,000 と同じ
MANGAN_CHILD = 0.8
MANGAN_OYA = 1.2


@lru_cache(maxsize=None)
def points_scale(rules: str, overrides: str = "") -> float:
    import mj_py

    keys = mj_py.rules_x3_keys()
    v = mj_py.rules_x3(rules, overrides)
    return 100.0 if v[keys.index("points.scoring=han_linear")] > 0.5 else 10000.0


def mangan_line(scale: float, oya: bool) -> float:
    """ダマの打点の「満貫以上」の線（点）"""
    return (MANGAN_OYA if oya else MANGAN_CHILD) * scale
