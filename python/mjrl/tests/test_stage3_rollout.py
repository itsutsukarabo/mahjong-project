"""③ の半荘の学習（mjrl.rollout の ③ の通り道・mjrl.evaluate の ③ の目安・configs/s3.toml）のテスト（D-145、2026-12-10）"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import torch

from mjrl.config import load

CONFIGS = Path(__file__).resolve().parents[1] / "configs"


def cfg_s3():
    cfg = load(CONFIGS / "tiny-test.toml")
    for k in ("predict", "cand_head", "cand_v2", "cand_kan", "predict_v2"):
        setattr(cfg.model, k, True)
    cfg.model.opp_fact_width = 76
    cfg.model.yakuhai_fixed = True
    cfg.env.length = "hanchan"
    cfg.reward.stage = "3"
    cfg.samples.every = 0
    cfg.stage3.retrain_every = 1
    cfg.stage3.min_states = 10
    cfg.stage3.epochs = 1
    return cfg


def test_rewards_on_real_hanchan_games_sum_to_the_final_reward(tmp_path, monkeypatch):
    """本物の半荘（小さなモデル）で、席ごとに 帳簿の報酬の和 ＋ V(最初の行の局の始まり) ＝ 本当の最終の報酬。途中で予測の仕組みを学ばせ直しても"""
    from mjrl import stage3
    from mjrl.train import Trainer

    log: dict[tuple[int, int], dict] = {}
    orig_row, orig_finish = stage3.Ledger.row, stage3.Ledger.finish

    def row(self, key, idx, game, kyoku, state, seat, preset):
        g = log.setdefault((game, seat), {"r": [], "first": None})
        if g["first"] is None:
            g["first"] = float(stage3.value(self.bank.for_game(game), [state], [seat], [preset])[0])
        r = orig_row(self, key, idx, game, kyoku, state, seat, preset)
        if r is not None:
            g["r"].append(r[1])
        return r

    def finish(self, key, game, final):
        r = orig_finish(self, key, game, final)
        if r is not None:
            seat = key % 4
            g = log[(game, seat)]
            g["r"].append(r[1])
            g["final"] = final
        return r

    monkeypatch.setattr(stage3.Ledger, "row", row)
    monkeypatch.setattr(stage3.Ledger, "finish", finish)
    cfg = cfg_s3()
    # 複数の局があればよいので東風戦（半荘より早く終わる）
    cfg.env.length = "tonpuu"
    cfg.ppo.steps_per_update = 128
    torch.manual_seed(0)
    tr = Trainer(cfg, tmp_path / "r")
    tr.train(max_updates=6, log_every=0)
    done = [g for g in log.values() if "final" in g]
    assert done, "半荘が終わる"
    for g in done:
        assert abs(sum(g["r"]) + g["first"] - g["final"]) < 1e-9
    col = tr.collector
    assert col.s3["bank"].current >= 1, "予測の仕組みを学ばせ直した"
    from mjrl.stats import read_jsonl

    st = read_jsonl(tmp_path / "r" / "stats.jsonl")
    assert "stage3" in st[-1] and st[-1]["stage3"]["predictor_version"] >= 1


def test_outcome_labels_are_keyed_by_kyoku_in_hanchan(tmp_path):
    """予測の頭の答え（D-100）は、半荘では局ごと（鍵 game_id × 64 ＋ 局）"""
    from mjrl.train import Trainer

    cfg = cfg_s3()
    cfg.ppo.steps_per_update = 64
    torch.manual_seed(1)
    tr = Trainer(cfg, tmp_path / "r")
    tr.train(max_updates=3, log_every=0)
    keys = list(tr.collector.game_outcome) + [k for p in tr.collector.pred_pending for k in np.unique(p["gid"])]
    assert keys and any(int(k) % 64 > 0 for k in keys), "2 局目以降の答えがある"


def test_recheck_branches_in_hanchan_end_at_the_kyoku(tmp_path):
    """半荘で分岐の学び直し（D-099）が回り、大明槓を必ず抜き取る設定でも学習が進む（枝分かれの卓は局の終わりで終わる）"""
    from mjrl.stats import read_jsonl
    from mjrl.train import Trainer

    cfg = cfg_s3()
    cfg.ppo.steps_per_update = 48
    cfg.recheck.enabled = True
    cfg.recheck.frac = 0.05
    cfg.recheck.reps = 2
    cfg.recheck.always_kinds = ["daiminkan"]
    torch.manual_seed(2)
    tr = Trainer(cfg, tmp_path / "r")
    tr.train(max_updates=3, log_every=0)
    st = read_jsonl(tmp_path / "r" / "stats.jsonl")
    assert sum((s.get("recheck") or {}).get("completed", 0) for s in st) > 0, "枝分かれが局の終わりで終わり、結果が返った"


def test_stage3_gate_needs_plateau_rulebot_win_and_noninferior_reference(tmp_path):
    from mjrl import evaluate

    class Fake:
        pass

    ev = Fake()
    ev.cfg = load(CONFIGS / "s3.toml")
    ev.run = tmp_path
    ev.cur_log = []
    (tmp_path / "eval.jsonl").write_text("", encoding="utf-8")

    def metrics(d, lo, hi):
        return {"avg_rank": {"diff": d, "ci95": [lo, hi], "a": 1.9, "b": 2.1}, "hora_rate": {"a": 0.25}, "deal_in_rate": {"a": 0.12, "b": 0.12},
                "call_rate": {"a": 0.3}, "riichi_rate": {"a": 0.15}}

    def run(rb, ref, plateau):
        import json

        hist = [{"best_before": "x", "became_best": not plateau}] * 3
        (tmp_path / "eval.jsonl").write_text("\n".join(json.dumps(h) for h in hist) + "\n", encoding="utf-8")
        row = {"update": 100, "candidate": "u100", "results": {"rulebot": {"metrics": rb}, ev.cfg.eval.reference_name: {"metrics": ref}}}
        ev.cur_log = []
        evaluate.Evaluator.curriculum.__get__(ev)(row)
        return ev.cur_log[-1]["reached"]

    ok_rb = metrics(-0.1, -0.15, -0.05)
    ok_ref = metrics(0.01, -0.02, 0.04)
    ev.cfg.eval.stop_training_on_gate = False
    assert run(ok_rb, ok_ref, True)
    assert not run(ok_rb, ok_ref, False), "伸びが止まっていない"
    assert not run(metrics(-0.03, -0.08, 0.02), ok_ref, True), "RuleBot に有意に勝っていない"
    assert not run(ok_rb, metrics(0.06, 0.03, 0.09), True), "基準に負けている"


def test_s3_config_differs_from_s2d_only_where_planned():
    """configs/s3.toml と s2d.toml の違いが、STAGE3_PLAN §6 の案のものだけ"""
    import tomllib

    def flat(d, p=""):
        out = {}
        for k, v in d.items():
            if isinstance(v, dict):
                out |= flat(v, f"{p}{k}.")
            else:
                out[f"{p}{k}"] = v
        return out

    a = flat(tomllib.loads((CONFIGS / "s2d.toml").read_text(encoding="utf-8")))
    b = flat(tomllib.loads((CONFIGS / "s3.toml").read_text(encoding="utf-8")))
    diff = {k for k in set(a) | set(b) if a.get(k) != b.get(k)}
    planned = {"name", "purpose", "init_from", "stop_at_update", "seed", "env.length", "env.seed", "model.opp_fact_width", "model.yakuhai_fixed",
               "reward.stage", "ckpt.model_snapshots", "recheck.always_kinds", "recheck.always_per_update", "stage3.retrain_every", "stage3.min_states",
               # 評価：半荘の重い評価（50 更新ごと 650 牌山、最大確率）、軽い評価なし、基準は ③ を始める前のモデル
               "eval.every", "eval.walls", "eval.modes", "eval.noninferior_margin", "eval.light_every", "eval.light_walls", "eval.growth_evals",
               "eval.growth_span", "eval.growth_min", "eval.kita_watch_per_kind", "eval.kita_watch_games", "eval.lineage_runs", "eval.link_u0_to",
               "eval.prev_best", "eval.prev_best_name", "eval.reference", "eval.reference_name", "eval.quality_per_kind", "eval.quality_reps",
               "eval.quality_every"}
    assert diff <= planned, sorted(diff - planned)
    assert b["env.length"] == "hanchan" and b["reward.stage"] == "3" and b["stop_at_update"] == 1500
    load(CONFIGS / "s3.toml")
    pytest.importorskip("tomllib")


def test_branch_rows_are_inferred_in_chunks(tmp_path, monkeypatch):
    """枝分かれの卓の行は BRANCH_CHUNK 行ずつ推論する（③ の半荘で 1 回 4 万行になり GPU のメモリを超えた、2026-12-10）"""
    from mjrl import rollout
    from mjrl.stats import read_jsonl
    from mjrl.train import Trainer

    sizes = []
    orig = rollout.forward

    def rec(model, t, bf16, critic=True):
        if not critic:
            sizes.append(len(t["policy"]))
        return orig(model, t, bf16, critic)

    monkeypatch.setattr(rollout, "forward", rec)
    monkeypatch.setattr(rollout, "BRANCH_CHUNK", 5)
    cfg = cfg_s3()
    cfg.ppo.steps_per_update = 48
    cfg.recheck.enabled = True
    cfg.recheck.frac = 0.2
    cfg.recheck.reps = 4
    cfg.recheck.always_kinds = ["daiminkan"]
    torch.manual_seed(3)
    tr = Trainer(cfg, tmp_path / "r")
    tr.train(max_updates=2, log_every=0)
    assert 5 in sizes, "5 行ずつに分けた"
    st = read_jsonl(tmp_path / "r" / "stats.jsonl")
    assert sum((s.get("recheck") or {}).get("completed", 0) for s in st) > 0
