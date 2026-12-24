"""オーナー 2026-12-23：events.jsonl の stop に止めた理由（柱 2 の止め時・手で止めた・長さの終わり・止める決まり・門）を書く。
配信が段の様子を出すのに読む。学習の中身は変えない（記録の欄を足すだけ）"""
import json

from mjrl.train import stop_reason_of
from test_mjrl import run_updates, tiny


def test_stop_reason_of_the_stop_file_texts():
    assert stop_reason_of("pillar 2 plateau at u400: slope upper 0.0101 < eps 0.0128\n") == "pillar2_plateau"
    assert stop_reason_of("gate reached at u0000075\n") == "gate"
    assert stop_reason_of("ppo band: approx_kl out of band\n") == "stop_rule"
    assert stop_reason_of('new3_stopwatch: [{"rule": "slow_20pct"}]\n') == "stop_rule"
    assert stop_reason_of('fever1_stopwatch: [{"rule": "num_ooms"}]\n') == "stop_rule"
    # 2026-12-24：見張り v5 の書き出し（_stopwatch で終わらないが、STOP_RULE_PREFIXES の "new3_stopwatch" に前から一致する）と、フィーバー① のメモリの見張り
    assert stop_reason_of('new3_stopwatch_v5: [{"rule": "slow_20pct"}]\n') == "stop_rule"
    assert stop_reason_of('fever1_mem_stopwatch: [{"rule": "collect_90pct"}]\n') == "stop_rule"
    assert stop_reason_of("D-117: heads worse than base rate twice at u0000050: x\n") == "stop_rule"
    assert stop_reason_of("recheck.push_watch\n") == "stop_rule"
    assert stop_reason_of("watchdog\n") == "manual"
    assert stop_reason_of("") == "manual"
    assert stop_reason_of("stop please\n") == "manual"


def _stops(run):
    return [json.loads(x) for x in (run / "events.jsonl").read_text(encoding="utf-8").splitlines() if json.loads(x)["event"] == "stop"]


def test_the_stop_event_carries_the_reason(tmp_path):
    run = tmp_path / "r"
    cfg = tiny()
    run_updates(run, cfg, 1)
    assert _stops(run)[-1]["reason"] == "length_end" and _stops(run)[-1]["by"] == "max_updates"
    (run / "STOP").write_text("pillar 2 plateau at u1: slope upper 0.0001 < eps 0.01\n", encoding="utf-8")
    run_updates(run, cfg, 1)
    s = _stops(run)[-1]
    assert (s["reason"], s["by"]) == ("pillar2_plateau", "STOP") and s["stop_text"].startswith("pillar 2 plateau at u1")
    (run / "STOP").write_text("", encoding="utf-8")
    run_updates(run, cfg, 1)
    assert _stops(run)[-1]["reason"] == "manual"
    (run / "STOP").unlink()
    cfg.stop_at_update = 2
    run_updates(run, cfg, 5)
    s = _stops(run)[-1]
    assert (s["reason"], s["by"], s["update"]) == ("length_end", "stop_at_update", 2)
