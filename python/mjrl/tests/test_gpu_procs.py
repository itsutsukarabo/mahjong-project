"""D-138 の調べ（2026-12-19）：GPU の使用量の記録（mjrl.gpu_procs）の組み立て"""

from __future__ import annotations

from mjrl.gpu_procs import descendants, parse

MB = 1024 * 1024


def test_parse_sums_the_process_trees_and_takes_the_outside_from_the_adapter():
    raw = {
        "adapters": [{"n": "luid_a_phys_0", "v": 9000 * MB}, {"n": "luid_b_phys_0", "v": 0}],
        "procs": [
            {"n": "pid_11_luid_a_phys_0", "v": 100 * MB},  # venv の python.exe（起動した番号）
            {"n": "pid_12_luid_a_phys_0", "v": 6000 * MB},  # その子（本体）
            {"n": "pid_21_luid_a_phys_0", "v": 1500 * MB},  # 評価
            {"n": "pid_5_luid_a_phys_0", "v": 8000 * MB},  # dwm（ほかの面も数えるので大きい）
            {"n": "bad", "v": 1},
        ],
        "tree": [
            {"pid": 11, "ppid": 1, "name": "python.exe"},
            {"pid": 12, "ppid": 11, "name": "python.exe"},
            {"pid": 21, "ppid": 1, "name": "python.exe"},
            {"pid": 5, "ppid": 1, "name": "dwm.exe"},
        ],
    }
    row = parse(raw, {"train": 11, "eval": 21})
    assert row["adapter_mb"] == 9000.0
    assert row["own_mb"] == {"train": 6100.0, "eval": 1500.0}
    assert row["outside_mb"] == 9000.0 - 7600.0
    assert row["top_others"] == [{"pid": 5, "name": "dwm.exe", "mb": 8000.0}]


def test_descendants_follows_children_and_survives_loops():
    tree = [{"pid": 2, "ppid": 1}, {"pid": 3, "ppid": 2}, {"pid": 1, "ppid": 3}, {"pid": 9, "ppid": 8}]
    assert descendants(tree, [1]) == {1, 2, 3}


def test_start_time_is_the_next_hhmm():
    import datetime as dt

    from mjrl.gpu_procs import start_time

    now = dt.datetime(2026, 12, 19, 1, 30)
    assert start_time(None, now) == now
    assert start_time("08:00", now) == dt.datetime(2026, 12, 19, 8, 0)
    assert start_time("01:00", now) == dt.datetime(2026, 12, 20, 1, 0)
