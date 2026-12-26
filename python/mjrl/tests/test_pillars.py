"""評価の新しい形（柱 1〜3、CURRICULUM_V2 §17.8、オーナー 2026-12-21）：傾きの区間、柱 1 の採用・続けて弱い・後戻り、柱 2 の記録と止め時、学習の後戻り"""

from __future__ import annotations

import json

import numpy as np
import pytest
import torch

from mjrl import checkpoint, pillars
from mjrl.evaluate import Evaluator
from mjrl.stats import read_jsonl


def test_slope_boot_recovers_a_known_slope():
    rng = np.random.default_rng(0)
    ups = [100, 150, 200, 250, 300, 350]
    walls = 4000
    true = 0.01  # 200 更新あたり
    lines = np.array([true * u / 200 + rng.normal(0, 0.25, walls) for u in ups])
    r = pillars.slope_boot(ups, lines, 200, 1000, 1)
    assert abs(r["slope"] - true) < 0.004
    assert r["ci95"][0] < true < r["ci95"][1]
    # 同じ牌山の運（牌山ごとの一定の値）は傾きに入らない
    lines2 = lines + rng.normal(0, 1.0, walls)[None, :]
    assert abs(pillars.slope_boot(ups, lines2, 200, 200, 1)["slope"] - r["slope"]) < 1e-9


def _cfg(tmp_path):
    from mjrl.config import load
    from test_obs_v3_model import CONFIGS

    cfg = load(CONFIGS / "tiny-test.toml")
    e = cfg.eval
    e.scheme, e.gate, e.every, e.modes, e.rating_mode = "pillars", "", 2, ("greedy",), "greedy"
    e.ema_decay = 0.9
    e.p1_every, e.p1_walls, e.p1_versions_every = 2, 3, 2
    e.p2_every, e.p2_walls, e.p2_points, e.p2_boot = 4, 2, 2, 50
    run = tmp_path / "r"
    e.p1_start = str(run / "models" / "snap_u0000002.pt")
    e.p1_start_update = 2
    e.p1_start_ckpt = str(run / "ckpt_eval" / "u0000002.pt")
    e.p2_opponents = (f"u2={e.p1_start}",)
    cfg.ckpt.model_snapshots = (2, 4, 6, 8)
    return cfg, run


def test_pillars_adopt_streak_rollback_and_trainer_restores(tmp_path, monkeypatch):
    from test_mjrl import run_updates

    cfg, run = _cfg(tmp_path)
    run_updates(run, cfg, 8)
    assert sorted(p.name for p in (run / "ckpt_eval").glob("u*.pt")) == [f"u{u:07d}.pt" for u in (0, 2, 4, 6, 8)]
    ev = Evaluator(run)
    real = pillars.play_three
    calls = []

    def fake(cfg_, latest, adopted, xs, xw, base, dev, **kw):
        r = real(cfg_, latest, adopted, xs, xw, base, dev, **kw)
        calls.append((base, sorted(xs)))
        if len(calls) >= 2:
            r[:, 0] -= 10.0  # u6・u8 は有意に弱い
        else:
            r[:, 0] += 10.0  # u4 は採用
        return r

    monkeypatch.setattr(pillars, "play_three", fake)
    for p in ev.pending():
        assert ev.evaluate(p) is None
    p1 = read_jsonl(run / "pillar1.jsonl")
    assert [r["update"] for r in p1] == [4, 6, 8]
    assert [r["adopted"] for r in p1] == [True, False, False]
    assert [r["weak_streak"] for r in p1] == [0, 1, 0]
    assert all(r["p3_after"] == cfg.eval.p3_after for r in p1)  # オーナー 2026-12-23：配信が読む
    assert p1[0]["adopted_before"] == "u0000002" and p1[1]["adopted_before"] == "u0000004"
    assert calls[0] == (cfg.eval.p1_seed + 4, [2]) and calls[1] == (cfg.eval.p1_seed + 6, [2, 4])
    assert all(r["walls"] == 3 and r["mode"] == "greedy" for r in p1)
    assert sum(p1[1]["x_counts"].values()) == 3
    # 採用した u4 の完全なチェックポイントは残り、前の採用 u2 と採用しなかった u6・u8 は消える
    assert sorted(p.name for p in (run / "ckpt_eval").glob("u*.pt")) == ["u0000004.pt"]
    assert json.loads((run / "best.json").read_text(encoding="utf-8"))["name"] == "u0000004"
    rb = json.loads((run / "ROLLBACK").read_text(encoding="utf-8"))
    assert rb["to_update"] == 4 and rb["at_eval"] == 8 and p1[2]["rollback"] == rb
    # 柱 2：u4・u8 の 2 回。2 点目で傾きを出す（相手は u2 と RuleBot。平均は過去の自分だけ）
    p2 = read_jsonl(run / "pillar2.jsonl")
    assert [r["update"] for r in p2] == [4, 8]
    assert set(p2[0]["opponents"]) == {"u2", "rulebot"} and p2[0]["self_avg"]["opponents"] == ["u2"]
    assert "slope" not in p2[0] and p2[1]["slope"]["points"] == [4, 8] and set(p2[1]["slope_by_opponent"]) == {"u2", "rulebot"}
    assert p2[1]["slope"]["span"] == cfg.eval.p2_span and p2[1]["slope"]["eps"] == cfg.eval.p2_eps  # オーナー 2026-12-23：配信が読む
    assert (run / "STOP").exists() == p2[1]["slope"]["stop"]
    (run / "STOP").unlink(missing_ok=True)
    # 学習の後戻り：重み・Adam・EMA を u4 の完全なチェックポイントから戻し、更新の番号はそのまま
    from mjrl.train import Trainer

    tr = Trainer(cfg, run)
    assert tr.update_idx == 8
    tr._rollback()
    s = checkpoint.load(run / "ckpt_eval" / "u0000004.pt", tr.dev)
    for k, v in tr.model.state_dict().items():
        assert torch.equal(v, s["model"][k].to(v.device)), k
    for k, v in tr.ema.items():
        assert torch.equal(v, s["ema"][k].to(v.device)), k
    assert tr.update_idx == 8 and not (run / "ROLLBACK").exists() and (run / "ROLLBACK.done_u0000008.json").exists()
    ev_rows = read_jsonl(run / "events.jsonl")
    assert ev_rows[-1]["event"] == "rollback" and ev_rows[-1]["to_update"] == 4


def test_scheme_needs_the_gate_off(tmp_path):
    from test_mjrl import run_updates

    cfg, run = _cfg(tmp_path)
    cfg.eval.gate = "vs_past_best"
    cfg.eval.p1_every = 2
    run_updates(run, cfg, 2)
    with pytest.raises(ValueError, match="pillars"):
        Evaluator(run)


def test_candidates_written_before_the_rollback_is_applied_are_skipped(tmp_path):
    """本番の流れの確かめ（runs/p3check、2026-12-22）：u910 の評価で後戻りを決め、学習が戻したのは u915 の後。u915 の候補は捨てた流れのモデルで、
    評価すると続けて弱いの数が 1 になった。後戻りを決めた評価より後で、戻すまでに書いた候補は評価しない"""
    from types import SimpleNamespace

    run = tmp_path / "r"
    (run / "pillars").mkdir(parents=True)
    (run / "ckpt_eval").mkdir()
    pl = pillars.Pillars.__new__(pillars.Pillars)
    pl.run, pl.dir = run, run / "pillars"
    pl.cfg = SimpleNamespace(eval=SimpleNamespace(p1_start_update=900, p1_every=5, p2_every=1000))
    pl.p1_log, pl.p2_log = run / "pillar1.jsonl", run / "pillar2.jsonl"
    assert pl.before_rollback(915) is None
    (run / "ROLLBACK").write_text(json.dumps({"to_update": 900, "ckpt": "x", "at_eval": 910}), encoding="utf-8")
    assert pl.before_rollback(910) is None  # 決めた評価そのもの（もう評価が済んでいる）
    assert pl.before_rollback(915) == {"at_eval": 910, "applied_at": None}
    (run / "ROLLBACK").replace(run / "ROLLBACK.done_u0000915.json")
    assert pl.before_rollback(915) == {"at_eval": 910, "applied_at": 915}
    assert pl.before_rollback(920) is None  # 戻した後の候補は評価する
    # evaluate：評価せず、完全なチェックポイントを消し、skipped.jsonl に残す（柱 1 の記録・続けて弱いの数は変えない）
    (run / "ckpt_eval" / "u0000915.pt").write_bytes(b"x")
    pl.pillar1 = pl.pillar2 = lambda *a, **k: pytest.fail("must not evaluate")
    pl.evaluate(None, run / "c.pt", 915)
    assert not (run / "ckpt_eval" / "u0000915.pt").exists() and not (run / "pillar1.jsonl").exists()
    sk = read_jsonl(run / "pillars" / "skipped.jsonl")
    assert [(r["update"], r["reason"], r["at_eval"], r["applied_at"]) for r in sk] == [(915, "before_rollback", 910, 915)]


def test_stage3_pillars_use_start_states_and_the_final_pt(tmp_path, monkeypatch):
    """新③（§17.8.4・§17.9）：柱の対局は袋の始まりの状態から（牌山の種で決まる番号）、物差しは本物の最終 pt（rewards_normalized）"""
    import mj_py

    from mjrl.model import dims_of
    from mjrl.train import build_model

    cfg, run = _cfg(tmp_path)
    cfg.env.rules, cfg.env.length, cfg.reward.stage = "tenhou-sanma", "hanchan", "3"
    assert pillars.metric_name(cfg) == "reward"
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, overrides=cfg.env.overrides())
    m = build_model(cfg, dims_of(probe), torch.device("cpu")).eval()
    st = {"scores": [10000, 47500, 47500], "bakaze": 1, "kyoku": 3, "honba": 0, "kyotaku": 0, "oya": 2}
    seen = {}
    real = pillars._env

    def spy(cfg_, sched, models, starts=None):
        seen["starts"], seen["sched"] = starts, sched
        return real(cfg_, sched, models, starts)

    monkeypatch.setattr(pillars, "_env", spy)
    r = pillars.play_three(cfg, m, m, {0: m}, np.zeros(2, np.int64), 7, torch.device("cpu"), starts=[st, st])
    assert r.shape == (2, 3) and np.all(np.abs(r) <= 1.0)
    assert seen["starts"] == [st] * 12 and len(seen["sched"]) == 12
    a, b = pillars.play_h2h(cfg, m, None, 7, 2, torch.device("cpu"), starts=[st, st])
    assert a.shape == b.shape == (2,) and seen["starts"] == [st] * 12
    # 同じ種なら同じ始まりの番号、違う種なら違う組
    i1, i2 = pillars.start_indices(1000, 5, 50), pillars.start_indices(1000, 5, 50)
    assert np.array_equal(i1, i2) and not np.array_equal(i1, pillars.start_indices(1000, 6, 50))
    # 東 1 局から（starts なし）の 1 局戦は今までどおり reward_1b
    cfg.reward.stage = "1b"
    assert pillars.metric_name(cfg) == "reward_1b"


def test_x_versions_add_the_extra_models_until_the_run_has_enough_snaps(tmp_path):
    from types import SimpleNamespace

    run = tmp_path / "r"
    (run / "models").mkdir(parents=True)
    pl = pillars.Pillars.__new__(pillars.Pillars)
    pl.run = run
    pl.cfg = SimpleNamespace(eval=SimpleNamespace(p1_versions_every=25, p1_x_extra_until=2))
    pl.extra = [["new2_u900", "a.pt"], ["new2_u600", "b.pt"]]
    assert pl.x_versions(25) == [-1, -2]
    (run / "models" / "snap_u0000025.pt").write_bytes(b"")
    assert pl.x_versions(50) == [-1, -2, 25]
    (run / "models" / "snap_u0000050.pt").write_bytes(b"")
    assert pl.x_versions(75) == [25, 50]


def test_fresh_stage_writes_the_u0_checkpoint_for_pillar3(tmp_path):
    """新③（出発点 u0 を最初の採用にする）：学習が始めに ckpt_eval/u0000000.pt（出発点の重み・空の Adam・EMA）を書き、柱がそれを後戻りの先にする"""
    from mjrl.train import Trainer

    cfg, run = _cfg(tmp_path)
    cfg.eval.p1_start_update, cfg.eval.p1_start_ckpt = 0, ""
    tr = Trainer(cfg, run)
    s = checkpoint.load(run / "ckpt_eval" / "u0000000.pt", tr.dev)
    assert s["update"] == 0 and s["optimizer"]["state"] == {} and s["ema"] is not None
    # p1_start（採用のモデルのファイル）は u0 の EMA の重み
    from mjrl.train import model_file

    (run / "models").mkdir(exist_ok=True)
    checkpoint.atomic_save(model_file(tr.model, cfg, 0, tr.ema), run / "start.pt")
    cfg.eval.p1_start = str(run / "start.pt")
    (run / "config.json").write_text(json.dumps(cfg.to_dict()), encoding="utf-8")
    pl = pillars.Pillars(Evaluator(run))
    assert pl.state()["adopted"] == {"name": "u0000000", "update": 0, "ckpt": str(run / "ckpt_eval" / "u0000000.pt")}


def test_watch_puts_explained_variance_and_rank_predictor_side_by_side(tmp_path):
    """§17.8.7 の 3：評価ごとの行に、価値の頭の説明できた分散と、着順の予測の当たり（今の持ち点の順位と並べて）を残す"""
    from types import SimpleNamespace

    lr = {"update": 25, "version": 1, "val_accuracy": 0.61, "rule_accuracy": 0.616, "val_brier": 0.498, "rule_brier": 0.767, "train_states": 9}
    lines = [{"update": u, "train": {"explained_variance": 0.1 * u}, "stage3": {"last_retrain": lr if u >= 26 else {}}} for u in range(1, 31)]
    (tmp_path / "stats.jsonl").write_text("\n".join(json.dumps(x) for x in lines) + "\n", encoding="utf-8")
    w = pillars.Pillars.watch(SimpleNamespace(run=tmp_path), 27)
    assert w["stats_update"] == 27 and w["explained_variance"] == pytest.approx(2.7)
    assert w["explained_variance_mean25"] == pytest.approx(np.mean([0.1 * u for u in range(3, 28)]))
    assert w["rank_predictor"] == {k: lr[k] for k in ("update", "version", "val_accuracy", "rule_accuracy", "val_brier", "rule_brier")}
    assert pillars.Pillars.watch(SimpleNamespace(run=tmp_path / "none"), 27) == {}


def test_pillars_run_the_gate_side_watches_and_the_extreme_watch(tmp_path, monkeypatch):
    """学習の穴の洗い出し G1（オーナー 2026-12-26）：柱の形でも、門の形の記録（予測の評価など）と D-117 の頭の見張りを回し、
    打ち方の指標（behavior.jsonl）の後に極端な値の見張り（extreme.jsonl、知らせるだけ）を書く"""
    from test_mjrl import run_updates

    cfg, run = _cfg(tmp_path)
    cfg.eval.behavior_games = 6
    run_updates(run, cfg, 4)
    ev = Evaluator(run)
    called = {"side": [], "heads": []}
    side, heads = Evaluator.side_evals, Evaluator.heads
    monkeypatch.setattr(Evaluator, "side_evals", lambda self, c, u, n, **k: (called["side"].append(u), side(self, c, u, n, **k))[1])
    monkeypatch.setattr(Evaluator, "heads", lambda self, u: (called["heads"].append(u), heads(self, u))[1])
    for p in ev.pending():
        assert ev.evaluate(p) is None
    beh = read_jsonl(run / "behavior.jsonl")
    ex = read_jsonl(run / "extreme.jsonl")
    assert beh and [r["update"] for r in ex] == [r["update"] for r in beh]
    assert called["side"] == called["heads"] == [r["update"] for r in beh]
    r = ex[-1]
    assert set(r["kyoku_rates"]) == {"riichi_rate", "call_rate", "deal_in_rate"} and r["games"] == 6
    assert any(k.startswith("riichi:") for k in r["decision_probs"]) and r["thresholds"]["decision"] == [0.01, 0.99]
    assert not (run / "STOP").exists()


def test_extreme_watch_flags_only_extreme_and_large_enough_splits():
    """判断ごとの確率は 0.01 未満・0.99 超で、判断が MIN_N 以上の分け方だけ知らせる。局あたりの率は D-055 の線"""
    from mjrl import extreme_watch as xw
    from mjrl.evaluate import EXTREME

    m = {"riichi_decisions": {"all|all": {"n": 50, "p_riichi": 0.995}, "wait|0-2": {"n": xw.MIN_N - 1, "p_riichi": 1.0},
                              "dama|dama_yaku": {"n": 40, "p_riichi": 0.5}},
         "pon": {"all|yaku_fixed": {"n": 30, "p_pon": 0.004}},
         "fever": {"riichi_all": {"n": 25, "p": 0.999}, "nuki": {"N": {"n": 30, "p": 0.6}, "all": {"n": 0, "p": None}}},
         "kyoku_rates": {"riichi_rate": 0.95, "call_rate": 0.3, "deal_in_rate": 0.1}}
    r = xw.check(m, EXTREME)
    assert r["kyoku_flags"] == ["riichi_rate=0.9500 outside [0.005, 0.9]"]
    assert r["decision_flags"] == ["fever.riichi_all:all: p=0.9990 (n=25)", "pon:all|yaku_fixed: p=0.0040 (n=30)",
                                   "riichi:all|all: p=0.9950 (n=50)"]
    assert r["decision_probs"]["riichi:wait|0-2"] == {"n": xw.MIN_N - 1, "p": 1.0}
    fins = [{"stats": {"kyokus": [2, 2, 2], "riichi": [1, 0, 2], "call": [0, 0, 0], "deal_in": [0, 1, 0]}, "bots": [False, True, False]}]
    assert xw.kyoku_rates(fins) == {"riichi_rate": 0.75, "call_rate": 0.0, "deal_in_rate": 0.0}
