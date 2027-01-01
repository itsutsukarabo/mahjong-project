"""CURRICULUM_V2 §18.5 の A（configs/fever1a.toml、オーナー 2026-12-31 の Q-学習-8 の答え）：決めた値と、6b の設定（r6b_cur_h.toml）との違いが
§18.5.1 の所だけか。小さいモデルで 3 更新を CPU で回し、観測の版 2（fever_opp）・案 L ＋ H・下限の段の帯の設定がつながるか"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from mjrl.config import load
from mjrl.ppo import schedule

mj_py = pytest.importorskip("mj_py")

CONFIGS = Path(__file__).resolve().parents[1] / "configs"


@pytest.fixture(scope="module")
def cfg():
    return load(CONFIGS / "fever1a.toml")


def _flat(d: dict, pre: str = "") -> dict:
    out = {}
    for k, v in d.items():
        if isinstance(v, dict):
            out.update(_flat(v, f"{pre}{k}."))
        else:
            out[f"{pre}{k}"] = v
    return out


def test_decided_values(cfg):
    assert (cfg.name, cfg.stop_at_update, cfg.seed, cfg.env.seed) == ("fever1a", 240, 31, 20261231)
    assert (cfg.env.rules, cfg.env.length, cfg.env.reward, cfg.init_from) == ("fever-sanma", "single", "none", "")
    assert (cfg.env.torch_threads, cfg.env.threads, cfg.eval.torch_threads, cfg.eval.env_threads) == (4, 8, 2, 8)
    m = cfg.model
    assert m.obs_v3 and m.fever_x and m.rules_x3 and m.fever_opp and m.delta_scale == 20.0
    r = cfg.recheck
    assert (r.strength, r.logit_stop, r.se_split, r.se_sign_agree, r.reps, r.per_update, r.selection, r.cands) == ("logit", True, True, False, 64, 1000, "uniform", "all")
    p = cfg.ppo
    # 学習率とエントロピーは前の ① と同じ（§0）
    f1 = load(CONFIGS / "fever1.toml").ppo
    for k in ("schedule_form", "lr", "lr_final", "warmup_updates", "total_updates", "decay_frac", "ent_coef", "ent_coef_final", "ent_hold", "ent_decay_end",
              "kl_band", "clip_band", "band_from", "band_to"):
        assert getattr(p, k) == getattr(f1, k), k
    # 下限の段は方策の更新 101 から：101〜125 で帯を作る
    assert p.band_floor_make == [101, 125]
    assert schedule(cfg, 100)[0] > schedule(cfg, 101)[0] == pytest.approx(p.lr_final) == schedule(cfg, 125)[0]
    e = cfg.eval
    assert (e.gate, e.walls, e.gate_streak, e.gate_min_updates, e.stop_training_on_gate) == ("vs_past_best", 2000, 4, 100, True)
    assert {100, 150}.issubset(cfg.ckpt.model_snapshots) and {10, 25}.issubset(cfg.ckpt.model_snapshots)


def test_only_the_decided_fields_differ_from_6b(cfg):
    a = _flat(cfg.to_dict())
    b = _flat(load(CONFIGS / "r6b_cur_h.toml").to_dict())
    diff = {k for k in set(a) | set(b) if a.get(k) != b.get(k)}
    assert diff == {"name", "purpose", "stop_at_update", "seed", "env.seed", "env.torch_threads", "env.threads", "model.fever_opp",
                    "ppo.band_floor_make", "ppo.h2d_rows", "ckpt.model_snapshots", "eval.torch_threads", "eval.env_threads", "eval.priority", "recheck.reps", "recheck.per_update"}


def test_three_updates_on_cpu(tmp_path):
    from mjrl.config import from_dict
    from mjrl.train import Trainer
    from test_mjrl import tiny

    d = load(CONFIGS / "fever1a.toml").to_dict()
    small = tiny().to_dict()
    for k in ("layers", "d_model", "heads", "ff", "cand_hidden", "predict_hidden"):
        d["model"][k] = small["model"][k]
    d["gpu"] = small["gpu"]
    d["device"] = "cpu"
    d["env"].update(tables=8, torch_threads=0, threads=2)
    d["ppo"].update(steps_per_update=16, minibatch=64)
    d["recheck"].update(per_update=8, max_per_step=4, reps=4)
    d["predict_loss"] = small["predict_loss"]
    d["eval"].update(every=1000)
    cfg = from_dict(d)
    run = tmp_path / "r"
    tr = Trainer(cfg, run)
    assert tr.model.fever_opp and tr.model.x_fever_opp is not None
    tr.train(max_updates=3, log_every=0)
    st = [json.loads(x) for x in (run / "stats.jsonl").read_text(encoding="utf-8").splitlines()]
    assert len(st) == 3 and all(s["stage"] == "f1" for s in st)
