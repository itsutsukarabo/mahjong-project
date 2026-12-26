"""G7（RECHECK_CORRECT_PLAN §8、オーナー 2026-12-26）：点の決め打ちをルールの points_scale から出す。天鳳・雀魂の値は今までと同じ"""
import pytest

from mjrl.units import mangan_line, points_scale

pytest.importorskip("mj_py")


@pytest.mark.parametrize("rules", ["tenhou-sanma", "mjsoul-sanma", "tenhou-yonma"])
def test_tenhou_and_mjsoul_keep_the_old_numbers(rules):
    s = points_scale(rules)
    assert s == 10000.0
    # 前の決め打ち：表示の × 10000、ダマの打点の満貫の線 8,000（子）・12,000（親）
    assert mangan_line(s, False) == 8000.0 and mangan_line(s, True) == 12000.0


def test_fever_uses_its_points_scale():
    s = points_scale("fever-sanma")
    assert s == 100.0
    assert mangan_line(s, False) == 80.0 and mangan_line(s, True) == 120.0
