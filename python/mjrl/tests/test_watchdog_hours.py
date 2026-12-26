"""G6（RECHECK_CORRECT_PLAN §8、オーナー 2026-12-26）：見張り役の --hours が見込みより短い時だけ警告する（延ばさない）"""
import json

from mjrl import watchdog


def _run(tmp_path, n_rows=10, step_s=100.0):
    from mjrl.config import load
    from test_obs_v3_model import CONFIGS

    cfg = load(CONFIGS / "tiny-test.toml")
    cfg.stop_at_update = 50
    cfg.eval.every = 25
    run = tmp_path / "r"
    run.mkdir()
    (run / "config.json").write_text(json.dumps(cfg.to_dict()), encoding="utf-8")
    (run / "stats.jsonl").write_text("\n".join(json.dumps({"update": u, "time": 1000.0 + u * step_s}) for u in range(1, n_rows + 1)) + "\n", encoding="utf-8")
    (run / "pillar2.jsonl").write_text(json.dumps({"update": 25, "seconds": 1800.0}) + "\n", encoding="utf-8")
    (run / "pillar1.jsonl").write_text(json.dumps({"update": 25, "seconds": 600.0}) + "\n", encoding="utf-8")
    return run


def test_hours_needed(tmp_path):
    run = _run(tmp_path)
    e = watchdog.hours_needed(run, 50, 25)
    # 残り 40 更新 × 100 秒 × 1.3 ＋ 残りの評価 2 回（u25・u50）× 2,400 秒
    assert e["updates_left"] == 40 and e["median_update_s"] == 100.0 and e["evals_left"] == 2
    assert abs(e["hours_needed"] - (40 * 100 * 1.3 + 2 * 2400) / 3600) < 0.01


def test_warns_only_when_short_and_never_extends(tmp_path, capsys):
    run = _run(tmp_path)
    log = watchdog.Log(run / "watchdog.jsonl")
    watchdog.check_hours(run, "", [], 1.0, log)
    watchdog.check_hours(run, "", [], 5.0, log)
    ev = [json.loads(x) for x in (run / "watchdog.jsonl").read_text(encoding="utf-8").splitlines()]
    assert [e["event"] for e in ev] == ["hours_short", "hours_check"]
    assert ev[0]["hours"] == 1.0 and ev[1]["result"] == "ok"
    assert "not extended" in capsys.readouterr().err


def test_unknown_without_stats(tmp_path):
    run = _run(tmp_path, n_rows=1)
    assert watchdog.hours_needed(run, 50, 25) is None
