"""③ の注釈の「半荘の最後の着順の予測」（mjrl.rank_forecast・配信の牌譜の注釈の rank、2026-12-10、オーナーの判断 案 A）のテスト（D-145）"""

from __future__ import annotations

import json
from pathlib import Path

import mj_py
import numpy as np
import torch

from mjrl.config import load
from mjrl.rank_forecast import forecast_cases, mix, rank_marginals
from mjrl.stage3 import KState, Preset, RuleRankPredictor, perms, value

CONFIGS = Path(__file__).resolve().parents[1] / "configs"
OV = "[table]\nlength = 'hanchan'"
N = 3


def test_rank_marginals_from_permutations():
    pl = perms(N)
    p = np.zeros((1, len(pl)))
    p[0, pl.index((2, 0, 1))] = 0.75
    p[0, pl.index((0, 1, 2))] = 0.25
    m = rank_marginals(p, pl, N)[0]
    assert np.allclose(m[0], [0.25, 0, 0.75]) and np.allclose(m[1], [0.75, 0.25, 0]) and np.allclose(m[2], [0, 0.75, 0.25])
    assert np.allclose(m.sum(0), 1) and np.allclose(m.sum(1), 1)


def cases_for(start: KState, seat: int, winner_prob, dgw, draw_delta, draw_tenpai, kyotaku_now=0):
    return forecast_cases("tenhou-sanma", OV, start, seat, kyotaku_now, np.array(winner_prob, float), np.array(dgw, float),
                          np.array(draw_delta, float), np.array(draw_tenpai, float), N)


def test_oorasu_win_ends_the_game_and_ranks_come_from_the_engine():
    """オーラス（南 3 局、親は席 2）で子（席 0）が和了すれば半荘が終わり、着順はエンジンの順位（相対の席の順で出す）"""
    start = KState((30000, 40000, 35000), 1, 3, 0, 0, 2)
    # 席 1 から見て：自分 0 ＝ 席 1、相対 1 ＝ 席 2、相対 2 ＝ 席 0。席 0（相対 2）が 2 万点和了、席 1 が払う
    dgw = np.zeros((N, N))
    dgw[2] = [-2.0, 0.0, 2.0]
    c = cases_for(start, 1, [0, 0, 1, 0], dgw, [0, 0, 0], [0, 0, 0])
    assert len(c) == 1 and c[0][1]["game_over"]
    assert c[0][1]["ranks"] == [1, 3, 2]  # 席 0 50000・席 1 20000・席 2 35000
    pre = Preset((1.0, 0.0, -1.0, 0.0), 0.0001, 35000)
    r = mix([c], RuleRankPredictor(N), 1, N, pre, v_start=0.5)[0]
    assert r["rank"]["probs"] == [[0, 0, 1], [0, 1, 0], [1, 0, 0]]
    assert r["rank"]["expected"] == [3.0, 2.0, 1.0]
    # 半荘の終わりの V は本当の報酬の式：席 1 は 3 位（順位点 −1）、持ち点 20000
    assert abs(r["value"]["expected"] - (-1.0 + 0.0001 * (20000 - 35000))) < 1e-9
    assert abs(r["value"]["change"] - (r["value"]["expected"] - 0.5)) < 1e-9


def test_draw_splits_on_dealer_tenpai_and_mixes():
    """東 1 局の流局：親が聴牌なら連荘（同じ親）、不聴なら親が流れる。混ぜた確率は席ごと・着順ごとに合計 1"""
    start = KState((35000, 35000, 35000), 0, 1, 0, 1, 0)
    c = cases_for(start, 0, [0.2, 0.1, 0.1, 0.6], np.zeros((N, N)), [0.1, -0.05, -0.05], [0.7, 0.2, 0.2], kyotaku_now=2)
    draws = c[3:]
    assert len(c) == 5 and abs(sum(p for p, _ in c) - 1) < 1e-9
    assert [round(p, 6) for p, _ in draws] == [0.42, 0.18]
    assert draws[0][1]["next"]["oya"] == 0 and draws[1][1]["next"]["oya"] == 1
    assert draws[0][1]["next"]["kyotaku"] == 2, "流局の次の局の供託は判断のときの供託"
    assert c[0][1]["next"]["kyotaku"] == 0, "和了なら供託は 0"
    r = mix([c], RuleRankPredictor(N), 0, N)[0]
    assert r["value"] is None, "報酬の設定がなければ V は出さない"
    P = np.array(r["rank"]["probs"])
    assert np.allclose(P.sum(0), 1, atol=1e-3) and np.allclose(P.sum(1), 1, atol=1e-3)
    assert np.allclose(r["rank"]["expected"], (P * np.arange(1, N + 1)).sum(1), atol=2e-3)


def tiny_s3_run(tmp_path: Path, length: str = "hanchan", stage: str = "3") -> Path:
    from mjrl.model import MjModel, dims_of

    cfg = load(CONFIGS / "tiny-test.toml")
    for k in ("predict", "cand_head", "cand_v2", "cand_kan", "predict_v2"):
        setattr(cfg.model, k, True)
    cfg.model.opp_fact_width = 76
    cfg.model.yakuhai_fixed = True
    cfg.env.length = length
    cfg.reward.stage = stage
    run = tmp_path / "run"
    (run / "ckpt").mkdir(parents=True)
    (run / "config.json").write_text(json.dumps(cfg.to_dict(), ensure_ascii=False), encoding="utf-8")
    e = cfg.env
    probe = mj_py.VecEnv(rules=e.rules, num_tables=1, seed=0, reward=e.reward, overrides=e.overrides())
    torch.manual_seed(0)
    m = MjModel(cfg.model, dims_of(probe))
    torch.save({"model": m.state_dict(), "update": 5}, run / "ckpt" / "u0000005.pt")
    return run


def play(run: Path, out: Path):
    from mjrl.stream_gen import Generator

    g = Generator(run, out, ["latest", "rulebot", "latest"], ["greedy"], threads=2, keep=10, min_ckpt_age=0)
    m = g.play_one()
    stem = out / "games" / f"{m['game_id']}.{m['selection']}"
    log = Path(str(stem) + ".mjlog.jsonl").read_text(encoding="utf-8")
    ann = Path(str(stem) + ".annot.jsonl").read_text(encoding="utf-8")
    return g, log, ann


def test_stream_annotations_have_rank_in_stage3_hanchan_and_validate(tmp_path):
    g, log, ann = play(tiny_s3_run(tmp_path), tmp_path / "out")
    assert g.ranker is not None and g.ranker.version_name == "rule", "学ばせた版がなければ版 0"
    assert mj_py.validate_annotations(log, ann) == len(ann.splitlines())
    rows = [json.loads(x) for x in ann.splitlines()]
    pr = [r["predict"] for r in rows if "predict" in r]
    assert pr and all("rank" in p and "value_outlook" in p and "gap" in p for p in pr)
    for p in pr:
        assert all("rank" in c and "value_outlook" in c and "gap" in c for c in p["candidates"])
        for c in p["candidates"]:
            # gap ＝ 自分の点数の移動 − 相手の点数の移動（候補の delta から、丸めの差は 1 点まで）
            assert len(c["gap"]) == N - 1
            assert all(abs(c["gap"][o - 1] - (c["delta"][0] - c["delta"][o])) <= 1 for o in range(1, N))
            assert {"expected", "change"} <= set(c["value_outlook"])
        P = np.array(p["rank"]["probs"])
        assert P.shape == (N, N) and np.allclose(P.sum(1), 1, atol=2e-3) and np.allclose(P.sum(0), 1, atol=2e-3)
        assert len(p["rank"]["expected"]) == N
    assert all("predict" not in r for r in rows if r["model"] == "rulebot")


def test_no_rank_in_single_kyoku_or_without_stage3(tmp_path):
    for length, stage in (("single", "3"), ("hanchan", "2")):
        d = tmp_path / f"{length}_{stage}"
        g, log, ann = play(tiny_s3_run(d, length, stage), d / "out")
        assert g.ranker is None
        rows = [json.loads(x) for x in ann.splitlines()]
        assert all("rank" not in r.get("predict", {}) for r in rows)
        assert all("rank" not in c and "gap" not in c and "value_outlook" not in c for r in rows for c in r.get("predict", {}).get("candidates", []))


def test_value_change_is_relative_to_the_kyoku_start_value():
    """V の変化 ＝ 局の後の V の見込み − 局の始まりの V（stage3.value と同じ定義）。場合が 1 つで次の局があれば、その局の V と同じ"""
    start = KState((35000, 35000, 35000), 0, 1, 0, 0, 0)
    pre = Preset((1.0, 0.0, -1.0, 0.0), 0.0, 0)
    dgw = np.zeros((N, N))
    dgw[0] = [0.8, -0.4, -0.4]
    c = cases_for(start, 0, [1, 0, 0, 0], dgw, [0, 0, 0], [0, 0, 0])
    pred = RuleRankPredictor(N)
    v0 = float(value(pred, [start], [0], [pre])[0])
    r = mix([c], pred, 0, N, pre, v0)[0]
    nxt = KState.from_dict(c[0][1]["next"])
    assert abs(r["value"]["expected"] - float(value(pred, [nxt], [0], [pre])[0])) < 1e-9
    assert abs(r["value"]["change"] - (r["value"]["expected"] - v0)) < 1e-9
    assert r["value"]["expected"] == 1.0  # 和了して 1 位（版 0：今の持ち点の順位）


def test_status_tells_which_environment_and_annotation_extras(tmp_path):
    g, _, _ = play(tiny_s3_run(tmp_path), tmp_path / "out")
    st = g.status()
    import sys

    assert st["python_env"] == Path(sys.prefix).name and st["mj_py_built_at"]
    assert st["annotation_extras"] == ["rank", "value_outlook", "gap"]
    text = json.dumps(st, ensure_ascii=False)
    assert "\\" not in text and "/Users/" not in text, "パスを出さない"


def test_value_outlook_has_preset_points():
    """2026-12-11（オーナーの指示 7）：value_outlook に、その席の段位のプリセットの id と pt（V × 正規化の幅）"""
    from mjrl.rank_forecast import match_preset

    p8 = next(p for p in mj_py.reward_presets(3) if p["id"] == "tenhou-sanma-8dan-tonnan")
    assert p8["rank_points"] == [135.0, 0.0, -150.0] and abs(p8["scale"] - 142.5) < 1e-6
    pre = Preset(tuple(x / p8["scale"] for x in p8["rank_points"]) + (0.0,), 0.0, 0)
    assert match_preset(pre)["id"] == "tenhou-sanma-8dan-tonnan"
    assert match_preset(Preset((0.5, 0.0, -0.5, 0.0), 0.0, 0)) is None


def test_stream_value_outlook_points(tmp_path):
    g, log, ann = play(tiny_s3_run(tmp_path), tmp_path / "out")
    rows = [json.loads(x) for x in ann.splitlines()]
    vs = [c["value_outlook"] for r in rows if "predict" in r for c in r["predict"]["candidates"]]
    assert vs and all(v["preset"].startswith("tenhou-sanma-") for v in vs)
    scale = {p["id"]: p["scale"] for p in mj_py.reward_presets(3)}
    for v in vs[:200]:
        assert abs(v["expected_pt"] - v["expected"] * scale[v["preset"]]) <= 0.06 + 1e-3 * abs(v["expected_pt"])
        assert abs(v["change_pt"] - v["change"] * scale[v["preset"]]) <= 0.06 + 1e-3 * abs(v["change_pt"])


def test_value_outlook_formulas_hold_on_every_decision(tmp_path):
    """2026-12-11（オーナーの依頼 1）：配信の牌譜の全部の判断で、想定ポイントの式が成り立つ（mjrl.value_outlook_check）。
    局の始まりの V は、牌譜の kyoku_start の状態から着順の予測で計算し直した値と同じ"""
    from mjrl.value_outlook_check import check

    g, log, ann = play(tiny_s3_run(tmp_path), tmp_path / "out")
    r = check(log, ann, N, g.ranker)
    assert r["violations"] == [], r["violations"][:3]
    assert r["checked_candidates"] > 100 and r["checked_formula"] == r["checked_candidates"]
    assert r["checked_v_start_recomputed"] >= 3 and r["checked_seats_pt"] == r["checked_candidates"]


def test_value_outlook_has_every_seats_points(tmp_path):
    """2026-12-11（オーナーの依頼 2）：候補ごとに全員（相対の席の順、0 ＝ 自分）の想定ポイントとその席のプリセット。自分の分は expected_pt と同じ"""
    g, log, ann = play(tiny_s3_run(tmp_path), tmp_path / "out")
    rows = [json.loads(x) for x in ann.splitlines()]
    vs = [c["value_outlook"] for r in rows if "predict" in r for c in [r["predict"]] + r["predict"]["candidates"]]
    assert vs and all(len(v["seats_expected_pt"]) == N and len(v["seats_preset"]) == N for v in vs)
    assert all(v["seats_expected_pt"][0] == v["expected_pt"] and v["seats_preset"][0] == v["preset"] for v in vs)
    # 同じ判断の候補どうしで、相手の席のプリセットは同じ。席ごとのプリセットは半荘の中で変わらない（絶対の席に直して比べる）
    by_seat = {}
    for r in rows:
        if "predict" not in r:
            continue
        for c in [r["predict"]] + r["predict"]["candidates"]:
            for o, pid in enumerate(c["value_outlook"]["seats_preset"]):
                assert by_seat.setdefault((r["seat"] + o) % N, pid) == pid
    assert mj_py.validate_annotations(log, ann) == len(ann.splitlines())


def test_batch_has_every_seats_preset():
    """2026-12-11：行の reward_preset_ids（席の番号の順の、mj_py.reward_presets の添え字）。判断した席の分は行の報酬の設定と同じ、いない席は −1"""
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=16, seed=3, reward="tenhou-sanma-7dan+")
    table = mj_py.reward_presets(3)
    seen = {}
    rng = np.random.default_rng(0)
    b = env.observe()
    for _ in range(30):
        ids = b["reward_preset_ids"]
        assert ids.shape == (len(b["seat"]), 4) and (ids[:, 3] == -1).all()
        for i in range(len(b["seat"])):
            p = table[ids[i][int(b["seat"][i])]]
            assert np.allclose(np.array(p["rank_points"]) / p["scale"], b["reward_rank_points"][i][:3], atol=1e-6)
            for s in range(3):
                assert seen.setdefault((int(b["game_id"][i]), s), int(ids[i][s])) == int(ids[i][s])
        b = env.step(b["decision_id"], np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]]))
    assert len({v for v in seen.values()}) >= 2, "段位の混ぜ（7 段〜）で 2 種類以上"


def test_vs_chosen_subtracts_before_rounding():
    """2026-12-12（D-166 の 4）：選んだ手との差は丸める前の値どうしで引き、最後に小数 1 桁（丸めてから引くと 10.0 − 10.0 ＝ 0.0 になる例）"""
    from mjrl.rank_forecast import vs_chosen

    fc = {1: {"_expected_pt_raw": 10.04}, 2: {"_expected_pt_raw": 9.96}, 3: {"_expected_pt_raw": -5.0}, 4: {}}
    d = vs_chosen(fc, 2)
    assert d == {1: 0.1, 2: 0.0, 3: -15.0}
    assert str(vs_chosen({1: {"_expected_pt_raw": 3.0}, 2: {"_expected_pt_raw": 3.04}}, 2)[1]) == "0.0", "−0.0 を書かない"
    assert vs_chosen(fc, 4) == {} and vs_chosen(fc, 9) == {}


def test_stream_candidates_have_vs_chosen_pt(tmp_path):
    """2026-12-12（D-166 の 4）：配信の注釈の候補の value_outlook.vs_chosen_pt。選んだ候補は 0.0、差は expected の差 × 正規化の幅（丸めの差まで）、
    選んだ行動の value_outlook がない行では書かない。value_outlook_check の 8 も通る"""
    from mjrl.value_outlook_check import check

    g, log, ann = play(tiny_s3_run(tmp_path), tmp_path / "out")
    rows = [json.loads(x) for x in ann.splitlines()]
    scale = {p["id"]: p["scale"] for p in mj_py.reward_presets(3)}
    seen = {"self": 0, "other": 0, "nonzero": 0}
    for r in rows:
        p = r.get("predict")
        if not p:
            continue
        top = p.get("value_outlook")
        assert top is None or "vs_chosen_pt" not in top, "選んだ行動の欄には書かない"
        for c in p.get("candidates", []):
            vo = c.get("value_outlook")
            if top is None or "expected_pt" not in top:
                assert vo is None or "vs_chosen_pt" not in vo
                continue
            assert "vs_chosen_pt" in vo
            want = (vo["expected"] - top["expected"]) * scale[vo["preset"]]
            assert abs(vo["vs_chosen_pt"] - want) <= 0.07, (vo, top)
            if c["action"] == r["decision"]:
                assert vo["vs_chosen_pt"] == 0.0 and vo["expected_pt"] == top["expected_pt"]
                seen["self"] += 1
            else:
                seen["other"] += 1
                seen["nonzero"] += int(vo["vs_chosen_pt"] != 0.0)
    assert seen["self"] > 10 and seen["other"] > 10 and seen["nonzero"] > 0, seen
    res = check(log, ann, N, g.ranker)
    assert res["violations"] == [] and res["checked_vs_chosen"] == seen["self"] + seen["other"], res
