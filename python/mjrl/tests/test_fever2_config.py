"""フィーバーの② の設定の下書き（configs/fever2.toml、CURRICULUM_V2 §17.7、2026-12-23）。
1. 数が決まっていない所は "未決" のまま、読み込みで落ちる（未決の鍵の一覧が §17.7 の一覧と同じ）
2. 決まった所の値（卓・報酬 f2・env.reward "none"・プール active_k 3・柱の形）
3. 未決の所にテストの値を入れると、小さいモデルで CPU の 2 更新（f2 の報酬）と、柱の対局（物差し fever_score）がつながる"""

from __future__ import annotations

import json
import tomllib
from pathlib import Path

import numpy as np
import pytest
import torch

from mjrl import pillars
from mjrl.config import UNDECIDED, from_dict, undecided_keys

mj_py = pytest.importorskip("mj_py")

CFG = Path(__file__).resolve().parents[1] / "configs" / "fever2.toml"
UNDECIDED_KEYS = {
    "stop_at_update", "init_from",  # 長さ・出発点（フィーバーの① の最良）
    "ppo.value_only_updates", "ppo.lr_final", "ppo.total_updates", "ppo.kl_band", "ppo.clip_band",  # 価値だけの期間・学習率の下限・帯
    "reward.score_scale",  # 割る数（shanten_coef は 0.0 に決まった、オーナー 2026-12-24）
    "eval.p1_walls", "eval.p1_start", "eval.p2_walls", "eval.p2_opponents", "eval.p2_points", "eval.p2_eps",  # 牌山の数・柱の点の数・ε・相手
}


def raw() -> dict:
    with open(CFG, "rb") as f:
        return tomllib.load(f)


def filled(tmp_path: Path) -> dict:
    """未決の所にテストの値（本番の値ではない）を入れた写し"""
    d = raw()
    d.update(stop_at_update=4, init_from="")
    d["ppo"].update(value_only_updates=1, lr_final=1e-5, total_updates=4, kl_band=[0.0, 1.0], clip_band=[0.0, 1.0])
    d["reward"].update(score_scale=20.0)
    d["eval"].update(p1_walls=2, p1_start=str(tmp_path / "unused.pt"), p2_walls=2, p2_opponents=[], p2_points=6, p2_eps=0.01)
    return d


def test_undecided_values_stop_the_loading():
    d = raw()
    assert set(undecided_keys(d)) == UNDECIDED_KEYS
    with pytest.raises(ValueError, match="undecided"):
        from_dict(d)


def test_decided_values(tmp_path):
    cfg = from_dict(filled(tmp_path))
    assert (cfg.env.rules, cfg.env.length, cfg.env.reward, cfg.env.start_bag) == ("fever-sanma", "single", "none", "")
    assert (cfg.reward.stage, cfg.reward.stage_name) == ("f2", "フィーバーの②")
    assert not cfg.pool.self_only and cfg.pool.active_k == 3
    e = cfg.eval
    assert (e.scheme, e.gate, e.every, e.p1_every, e.p2_every, e.p2_span) == ("pillars", "", 25, 25, 50, 200)
    assert pillars.metric_name(cfg) == "fever_score"
    m = cfg.model
    assert m.obs_v3 and m.fever_x and m.rules_x3 and m.rules_x3_rules == "fever-sanma"
    assert cfg.ppo.lr == pytest.approx(1e-4)  # §8.1 の 1：前の重みから
    # 新①〜③・フィーバーの① の種・柱の名前空間と重ならない
    assert cfg.seed not in (11, 12, 13, 21) and cfg.env.seed not in (20261220, 20261221, 20261222, 20261223)
    assert e.p1_seed not in (40_900_001, 50_900_001) and e.p2_seed not in (45_900_001, 55_900_001)
    assert undecided_keys(cfg.to_dict()) == [] and UNDECIDED in cfg.purpose  # purpose の文は「未決」と書いてよい（値だけを見る）


def test_two_updates_and_the_pillar_games_on_cpu(tmp_path):
    from mjrl.model import dims_of
    from mjrl.train import Trainer, build_model
    from test_mjrl import tiny

    d = filled(tmp_path)
    small = tiny().to_dict()
    for k in ("layers", "d_model", "heads", "ff", "cand_hidden", "predict_hidden"):
        d["model"][k] = small["model"][k]
    d["gpu"] = small["gpu"]
    d["device"] = "cpu"
    d["env"].update(tables=8)
    d["ppo"].update(steps_per_update=16, minibatch=64)
    d["recheck"].update(per_update=8, max_per_step=4)
    d["predict_loss"] = small["predict_loss"]
    d["eval"].update(behavior_games=0, predict_games=0)
    cfg = from_dict(d)
    run = tmp_path / "r"
    tr = Trainer(cfg, run)
    tr.train(max_updates=2, log_every=0)
    st = [json.loads(x) for x in (run / "stats.jsonl").read_text(encoding="utf-8").splitlines()]
    assert len(st) == 2 and all(s["stage"] == "f2" for s in st)
    # 柱の対局（柱 1 の 3 人・柱 2 の 2 人）：物差しは レーキの後の点の差 ÷ score_scale
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward="none", overrides=cfg.env.overrides())
    m = build_model(cfg, dims_of(probe), torch.device("cpu")).eval()
    r = pillars.play_three(cfg, m, m, {0: m}, np.zeros(2, np.int64), 7, torch.device("cpu"))
    assert r.shape == (2, 3) and np.isfinite(r).all()
    a, b = pillars.play_h2h(cfg, m, None, 7, 2, torch.device("cpu"))
    assert a.shape == b.shape == (2,) and np.isfinite(a).all() and np.isfinite(b).all()


def test_decided_and_proposed_values():
    """オーナー 2026-12-24：shanten_coef は 0（外す）に決まった。［案あり］の値は入っているが、始める前にオーナーが決める（一覧が頭の注にある）"""
    d = raw()
    assert d["reward"]["shanten_coef"] == 0.0
    assert (d["ppo"]["ent_coef"], d["ppo"]["ent_coef_final"], d["eval"]["ema_decay"], d["pool"]["latest_frac"]) == (0.0003, 0.0003, 0.95, 0.5)
    head = CFG.read_text(encoding="utf-8").split("name = ", 1)[0]
    for k in ("ppo.ent_coef", "eval.ema_decay", "pool.latest_frac"):
        assert k in head.split("案ありの一覧", 1)[1].split("\n", 1)[0]
    assert len(UNDECIDED_KEYS) == 14
