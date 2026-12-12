"""③ の見張り（mjrl.stage3_watch）のテスト（D-145、2026-12-10）"""

from __future__ import annotations

import json
from pathlib import Path

import mj_py
import torch

from mjrl import stage3_watch as sw
from mjrl.config import load
from mjrl.model import MjModel, dims_of

CONFIGS = Path(__file__).resolve().parents[1] / "configs"


def cfg_s3():
    cfg = load(CONFIGS / "tiny-test.toml")
    for k in ("predict", "cand_head", "cand_v2", "cand_kan", "predict_v2"):
        setattr(cfg.model, k, True)
    cfg.model.opp_fact_width = 76
    cfg.model.yakuhai_fixed = True
    cfg.env.length = "hanchan"
    cfg.reward.stage = "3"
    cfg.name = "s3t"
    cfg.stop_at_update = 100
    return cfg


def tiny_model(cfg):
    e = cfg.env
    probe = mj_py.VecEnv(rules=e.rules, num_tables=1, seed=0, reward=e.reward, overrides=e.overrides())
    torch.manual_seed(0)
    return MjModel(cfg.model, dims_of(probe)).eval()


def test_kita_first_positions_are_the_same_whatever_the_game_length():
    """親の第 1 ツモの局面は、実験の長さ（半荘）によらず 1 局戦と同じ局面（同じ数）"""
    cfg = cfg_s3()
    m = tiny_model(cfg)
    a = sw.kita_first(m, cfg, games=200)
    b = sw.kita_first(m, sw.single_cfg(cfg), games=200)
    assert a["n"] > 0 and a == b
    assert 0 <= a["p_kita_mean"] <= 1


def test_calls_counts_scenes_in_hanchan():
    cfg = cfg_s3()
    m = tiny_model(cfg)
    r = sw.calls(m, cfg, 4, 7)
    assert r["games"] == 4 and r["kyokus"] > 4, "半荘で複数の局"
    assert r["S3_all"]["n"] > 0 and 0 <= r["S3_all"]["p_mean"] <= 1
    assert r["S3_all"]["n"] == r.get("S3_tanyao_ready", {"n": 0})["n"] + r.get("S3_other", {"n": 0})["n"]
    if "S2_daiminkan" in r:
        tot = sum(r[k]["p_mean"] for k in ("S2_daiminkan", "S2_pon", "S2_pass"))
        assert tot <= 1 + 1e-6


def test_card_calibration_reads_the_keys():
    cfg = cfg_s3()
    m = tiny_model(cfg)
    r = sw.card_calibration(m, cfg, 6)
    assert r["games"] == 6
    for k in ("tenpai/ece", "deal_in_all_candidates/ece", "winner_chosen/cross_entropy", "waits/auc_pooled"):
        assert k in r


def make_run(tmp_path: Path):
    cfg = cfg_s3()
    run = tmp_path / "s3t"
    (run / "ckpt").mkdir(parents=True)
    (run / "config.json").write_text(json.dumps(cfg.to_dict(), ensure_ascii=False), encoding="utf-8")
    m = tiny_model(cfg)
    for u in (50, 100):
        torch.save({"model": m.state_dict(), "update": u}, run / "ckpt" / f"u{u:07d}.pt")
    rows = [{"update": 50, "candidate": "u0000050", "became_best": True}, {"update": 100, "candidate": "u0000100", "became_best": False}]
    (run / "eval.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
    # best.json は後の最良（u100 ではない別の更新）を指す：u50 の書き出しは best.pt でなく u50 のチェックポイントから
    (run / "best.json").write_text(json.dumps({"name": "u0000075", "update": 75}), encoding="utf-8")
    (run / "best.pt").write_bytes(b"other")
    (run / "stats.jsonl").write_text(json.dumps({"update": 40, "stage3": {"predictor_version": 1, "last_retrain": {"val_brier": 0.3}}}) + "\n",
                                     encoding="utf-8")
    return run


def test_watch_measures_each_eval_row_once_exports_best_and_resumes(tmp_path, monkeypatch):
    run = make_run(tmp_path)
    exported = []

    def fake_export(r, model, out):
        exported.append((Path(model).name, out.name))
        return {"ok": True, "out": str(out)}

    monkeypatch.setattr(sw, "export_onnx", fake_export)
    monkeypatch.setattr(sw, "card_calibration", lambda m, c, g: {"games": g})
    w = sw.Watch(run, tmp_path / "exports", calls_games=2, card_games=5, threads=1)
    assert w.once() == 2
    rows = [json.loads(x) for x in (run / "stage3_watch.jsonl").read_text(encoding="utf-8").splitlines()]
    assert [r["update"] for r in rows] == [50, 100]
    assert exported == [("u0000050.pt", "u50")], "最良になった行だけ、ID の合うモデルから書き出す"
    assert rows[0]["onnx"]["ok"] and "onnx" not in rows[1]
    assert rows[0]["rank"]["predictor_version"] == 1
    assert rows[0]["kita_first"]["n"] > 0 and rows[0]["calls"]["games"] == 2
    # 再開：測った行は飛ばす
    w2 = sw.Watch(run, tmp_path / "exports", calls_games=2, card_games=5, threads=1)
    assert w2.once() == 0
    assert not w2.finished()
    (run / "stats.jsonl").write_text(json.dumps({"update": 100}) + "\n", encoding="utf-8")
    assert w2.finished(), "上限の更新まで学んだ"


def test_best_source_uses_best_pt_only_when_the_update_matches(tmp_path):
    run = make_run(tmp_path)
    assert sw.best_source(run, 75) == run / "best.pt"
    assert sw.best_source(run, 50) == run / "ckpt" / "u0000050.pt"
    assert sw.best_source(run, 60) is None


def test_export_timeout_is_recorded_and_does_not_raise(tmp_path, monkeypatch):
    import subprocess

    def slow(*a, **k):
        raise subprocess.TimeoutExpired(cmd="x", timeout=k.get("timeout"))

    monkeypatch.setattr(subprocess, "run", slow)
    r = sw.export_onnx(tmp_path, tmp_path / "m.pt", tmp_path / "out", timeout=1)
    assert r["ok"] is False and "timeout" in r["error"]


def test_watch_does_not_finish_before_the_last_evaluation_is_measured(tmp_path):
    """手順 ⓪ の誤り 7（s3b の u300 の行がない理由）：学習が上限まで終わっていても、最後の更新の評価が待っている・測っていないうちは終わらない"""
    run = make_run(tmp_path)
    (run / "stats.jsonl").write_text(json.dumps({"update": 100}) + "\n", encoding="utf-8")
    rows = (run / "eval.jsonl").read_text(encoding="utf-8").splitlines()
    (run / "eval.jsonl").write_text(rows[0] + "\n", encoding="utf-8")
    (run / "stage3_watch.jsonl").write_text(json.dumps({"update": 50}) + "\n", encoding="utf-8")
    (run / "eval_queue").mkdir()
    q = run / "eval_queue" / "u0000100.pt"
    q.write_bytes(b"x")
    w = sw.Watch(run, None, 0, 0, 1)
    assert w.train_done() and not w.finished(), "u100 の評価が待っている"
    (run / "eval.jsonl").write_text("\n".join(rows) + "\n", encoding="utf-8")
    q.unlink()
    assert not w.finished(), "評価は終わったが、まだ測っていない"
    (run / "stage3_watch.jsonl").write_text('{"update": 50}\n{"update": 100}\n', encoding="utf-8")
    assert w.finished()
    q.write_bytes(b"x")
    assert not w.finished()
    (run / "STOP_EVAL").write_text("x", encoding="utf-8")
    assert w.finished(), "評価を止めたら、残った待ちは見ない"
