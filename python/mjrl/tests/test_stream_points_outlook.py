"""フィーバーの② の配信の点の見込み（オーナー 2026-12-25）：着順の予測を通さず、点のまま value_outlook と同じ形の注釈。
1. 式：expected_pt ＝ 段 B の候補ごとの delta[0] × delta_scale、change_pt ＝ expected_pt − この局で今までに動いた点、vs_chosen_pt、gap、unit "points"
2. フィーバーの② の小さい実験の配信の局：全部の判断で式が成り立ち、局で点が動く前は change_pt ＝ expected_pt。状態の annotation_extras
3. ③ の注釈は点の見込みを通らない（points_annotation を呼ぶと落ちる形にしても同じ局が作れ、unit・value_points がない）"""

from __future__ import annotations

import json
import tomllib
from pathlib import Path
from types import SimpleNamespace

import pytest
import torch

from mjrl.config import from_dict
from mjrl.rank_forecast import points_annotation, vs_chosen

mj_py = pytest.importorskip("mj_py")

CONFIGS = Path(__file__).resolve().parents[1] / "configs"


def fake_out(delta: list[list[float]], acts: list[int], scale: float):
    pd = {"v2": True, "rows": torch.zeros(len(acts), dtype=torch.long), "acts": torch.tensor(acts),
          "b": {"delta": torch.tensor(delta, dtype=torch.float32)}, "delta_scale": scale}
    return SimpleNamespace(pred=pd)


def test_points_annotation_formula():
    out = fake_out([[0.85, -0.5, -0.35], [-0.2, 0.1, 0.1], [0.0, 0.0, 0.0]], [10, 20, 30], 20.0)
    fc = points_annotation(out, 0, 3, moved=6.0)
    assert set(fc) == {10, 20, 30}
    v = fc[10]["value"]
    assert v["unit"] == "points" and v["expected_pt"] == 17.0 and v["change_pt"] == 11.0
    assert fc[10]["gap"] == [27, 24]  # 自分 17 − 相手 −10、17 − (−7)
    assert fc[20]["value"]["expected_pt"] == -4.0 and fc[20]["value"]["change_pt"] == -10.0
    d = vs_chosen(fc, 20)
    assert d == {10: 21.0, 20: 0.0, 30: 4.0}
    # 古い mj-py（scores_now なし）：change_pt は書かない
    assert points_annotation(out, 0, 3, moved=None)[10]["value"]["change_pt"] is None
    # 予測の頭がなければ空
    assert points_annotation(SimpleNamespace(pred=None), 0, 3, 0.0) == {}


def fever2_run(tmp_path: Path) -> Path:
    """フィーバーの② の設定（configs/fever2.toml）を小さいモデルにした写しと、学ぶ前の重みの ckpt"""
    from mjrl.model import MjModel, dims_of
    from test_mjrl import tiny

    with open(CONFIGS / "fever2.toml", "rb") as f:
        d = tomllib.load(f)
    small = tiny().to_dict()
    for k in ("layers", "d_model", "heads", "ff", "cand_hidden", "predict_hidden"):
        d["model"][k] = small["model"][k]
    d["gpu"] = small["gpu"]
    d["device"] = "cpu"
    cfg = from_dict(d)
    run = tmp_path / "run"
    (run / "ckpt").mkdir(parents=True)
    e = cfg.env
    probe = mj_py.VecEnv(rules=e.rules, num_tables=1, seed=0, reward=e.reward, overrides=e.overrides())
    torch.manual_seed(0)
    m = MjModel(cfg.model, dims_of(probe), fresh=True)
    # 学習と同じ形：config.json とチェックポイントの config は、モデルが rules_x3 の列の一覧を埋めた後の設定（2027-01-01 から、train.py）
    (run / "config.json").write_text(json.dumps(cfg.to_dict(), ensure_ascii=False), encoding="utf-8")
    torch.save({"model": m.state_dict(), "update": 5, "config": cfg.to_dict()}, run / "ckpt" / "u0000005.pt")
    return run


def test_fever2_stream_annotations_have_the_point_outlook(tmp_path):
    from mjrl.stream_gen import Generator

    run = fever2_run(tmp_path)
    out = tmp_path / "out"
    g = Generator(run, out, ["latest"] * 3, ["greedy"], threads=2, keep=10, min_ckpt_age=0)
    assert g.ranker is None
    assert g.status()["annotation_extras"] == ["value_outlook_points", "gap"]
    rows_seen = before_points = 0
    for _ in range(3):
        m = g.play_one()
        stem = out / "games" / f"{m['game_id']}.{m['selection']}"
        log = [json.loads(x) for x in Path(str(stem) + ".mjlog.jsonl").read_text(encoding="utf-8").splitlines()]
        ann = [json.loads(x) for x in Path(str(stem) + ".annot.jsonl").read_text(encoding="utf-8").splitlines()]
        # 点が最初に動く出来事（和了）より前の判断では、今までに動いた点は 0
        moved_at = min([e["event_idx"] for e in log if e.get("type") == "hora"] + [10**9])
        for r in ann:
            p = r.get("predict")
            if not p:
                continue
            vo = p["value_outlook"]
            assert vo["unit"] == "points" and "value_points" in vo and "preset" not in vo and "rank" not in p
            cands = {c["action"]: c for c in p["candidates"]}
            chosen = cands[r["decision"]]
            assert chosen["value_outlook"]["vs_chosen_pt"] == 0.0
            for c in cands.values():
                cv = c["value_outlook"]
                assert cv["unit"] == "points"
                # expected_pt ＝ その候補の delta[0]（注釈の delta は整数の点に丸めてあるので、差 0.5 まで）
                assert abs(cv["expected_pt"] - c["delta"][0]) <= 0.5 + 1e-6
                assert abs(cv["vs_chosen_pt"] - (cv["expected_pt"] - chosen["value_outlook"]["expected_pt"])) <= 0.1 + 1e-6
                assert all(abs(c["gap"][o - 1] - (c["delta"][0] - c["delta"][o])) <= 1 for o in (1, 2))
                if r["event_idx"] < moved_at:
                    assert cv["change_pt"] == cv["expected_pt"]
                    before_points += 1
            rows_seen += 1
    assert rows_seen > 0 and before_points > 0


def test_stage3_annotations_do_not_use_the_point_outlook(tmp_path, monkeypatch):
    from mjrl import rank_forecast
    from test_rank_forecast import play, tiny_s3_run

    def boom(*a, **k):
        raise AssertionError("③ の注釈が点の見込みを通った")

    monkeypatch.setattr(rank_forecast, "points_annotation", boom)
    g, log, ann = play(tiny_s3_run(tmp_path), tmp_path / "out")
    assert g.status()["annotation_extras"] == ["rank", "value_outlook", "gap"]
    rows = [json.loads(x) for x in ann.splitlines()]
    vos = [c["value_outlook"] for r in rows if "predict" in r for c in r["predict"]["candidates"]]
    assert vos and all("unit" not in v and "value_points" not in v for v in vos)
    assert all("unit" not in r["predict"]["value_outlook"] for r in rows if "predict" in r)


def test_the_check_reports_the_same_annotation_extras_as_serve(tmp_path, capsys):
    """stream_gen check（入れ替えの前の確かめ）の JSON の annotation_extras は、serve の /api/status と同じ（2027-01-02：前は いつも []）"""
    import argparse

    from mjrl.stream_gen import Generator, check_cmd

    run = fever2_run(tmp_path)
    a = argparse.Namespace(run=str(run), out=str(tmp_path / "o"), seats="latest,latest,latest", modes="greedy", threads=1, keep=10,
                           no_predict_detail=False, max_lag=0, rules=None)
    assert check_cmd(a) == 0
    r = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    g = Generator(run, tmp_path / "out2", ["latest"] * 3, ["greedy"], threads=1, keep=10, min_ckpt_age=0)
    assert r["annotation_extras"] == g.status()["annotation_extras"] == ["value_outlook_points", "gap"]
