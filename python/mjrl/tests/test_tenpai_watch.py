"""聴牌の較正の見張り（mjrl.tenpai_watch）"""

import json

from mjrl.tenpai_watch import ended, rising, series


def test_three_rises_in_a_row():
    s = [(50, 0.004), (100, 0.003), (150, 0.0031), (200, 0.0032)]
    assert rising(s) is None
    assert rising([*s, (250, 0.0033)]) == [(100, 0.003), (150, 0.0031), (200, 0.0032), (250, 0.0033)]
    assert rising([(0, 1.0), (50, 1.0), (100, 1.0), (150, 1.0)]) is None, "同じ値は悪化に数えない"


def test_reads_the_monitor_rows_without_the_baseline(tmp_path):
    assert series(tmp_path) == [] and not ended(tmp_path)
    row = lambda u, x: json.dumps({"update": u, "metrics": {"sample": {"splits": {"all": {"tenpai_ece_no_riichi": x}}}}})  # noqa: E731
    (tmp_path / "predict_monitor.jsonl").write_text("\n".join([row("baseline", 0.5), row(50, 0.2), row(0, 0.1)]) + "\n", encoding="utf-8")
    assert series(tmp_path) == [(0, 0.1), (50, 0.2)]
    (tmp_path / "watchdog.jsonl").write_text('{"event": "watchdog_end"}\n', encoding="utf-8")
    assert ended(tmp_path)


def test_an_extended_run_has_not_ended_until_its_last_start_ends(tmp_path):
    """終わった実験を延ばすと、前の watchdog_end が残ったまま続きが始まる（本 1 の延長で、見張り 2 つがすぐ終わった。2026-12-16）"""
    p = tmp_path / "watchdog.jsonl"
    assert not ended(tmp_path)
    for events, want in ((["watchdog_start"], False), (["watchdog_start", "watchdog_end"], True), (["watchdog_start", "watchdog_end", "watchdog_start", "start"], False),
                         (["watchdog_start", "watchdog_end", "watchdog_start", "exit", "watchdog_end"], True)):
        p.write_text("".join(f'{{"event": "{e}"}}\n' for e in events), encoding="utf-8")
        assert ended(tmp_path) is want, events
