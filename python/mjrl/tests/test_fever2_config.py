"""フィーバーの② の設定（configs/fever2.toml、CURRICULUM_V2 §17.7、2026-12-23 の下書きにオーナー 2026-12-25 の決定を入れた）。
1. 未決は残っていない。決まった値がそのまま読める（delta_scale は既定の 10000 に戻らず 20）。"未決" を書けば今までどおり読み込みで落ちる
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
# 2026-12-23 の下書きで "未決" だった鍵（オーナー 2026-12-25 に全部決まった）
WAS_UNDECIDED = {
    "stop_at_update", "init_from",
    "ppo.value_only_updates", "ppo.lr_final", "ppo.total_updates", "ppo.kl_band", "ppo.clip_band",
    "reward.score_scale",
    "eval.p1_walls", "eval.p1_start", "eval.p2_walls", "eval.p2_opponents", "eval.p2_points", "eval.p2_eps",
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


def test_nothing_is_undecided_and_an_undecided_value_still_stops_the_loading():
    d = raw()
    assert undecided_keys(d) == []
    d["reward"]["score_scale"] = UNDECIDED
    with pytest.raises(ValueError, match="undecided"):
        from_dict(d)


def test_the_owners_values_of_2026_12_25():
    """オーナー 2026-12-25 の決定の値が、読み込んだ設定（from_dict）でそのままになっている"""
    cfg = from_dict(raw())
    assert (cfg.stop_at_update, cfg.init_from) == (1050, "runs/fever1/best.pt")
    p = cfg.ppo
    assert (p.value_only_updates, p.lr, p.lr_final, p.total_updates) == (20, pytest.approx(1e-4), pytest.approx(1e-5), 240)
    # §8.1 の帯：runs/fever2_trial の update 31〜71 の 最小の 1/2〜最大の 2 倍（2026-12-25 14:10 JST に出した）
    assert (p.kl_band, p.clip_band, p.band_from, p.band_to) == ([0.003221, 0.01910], [0.03254, 0.1733], 10, 50)
    assert (p.infer_chunk, p.ent_coef, p.ent_coef_final) == (4096, 0.0003, 0.0003)
    assert cfg.reward.score_scale == 20.0 and cfg.reward.shanten_coef == 0.0
    # 局の点の移動の予測の単位：既定の 10000 に戻らない（§17.8.16）。割る数の読み方のルールはフィーバー
    assert (cfg.model.delta_scale, cfg.model.delta_rules) == (20.0, "fever-sanma")
    assert cfg.gpu.memory_fraction == 0.45
    assert (cfg.pool.active_k, cfg.pool.latest_frac) == (3, 0.5)
    e = cfg.eval
    assert (e.ema_decay, e.p1_walls, e.p1_start) == (0.95, 2000, "runs/fever1/best.pt")
    assert (e.p2_walls, e.p2_points, e.p2_span, e.p2_rulebot) == (4000, 8, 200, True)
    assert e.p2_eps == pytest.approx(9.8232 * 0.02 / 20, abs=1e-6)
    assert [o.split("=")[0] for o in e.p2_opponents] == ["f1_u150", "f1_u100", "f1_u200", "f1_u240"]
    # 柱 1 の最初のうちの相手 X（新③ と同じ形）：柱 2 の相手と同じ ① の 4 本、この run の snap が 4 個〔u100〕になるまで
    assert list(e.p1_x_extra) == list(e.p2_opponents) and e.p1_x_extra_until == 4
    assert cfg.eval.heads_start == {"value": 50}
    assert cfg.probe.every == 5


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
    assert undecided_keys(cfg.to_dict()) == []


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
    # 番号のない合法手の数え（オーナー 2026-12-25、案 2）：更新ごとの数と累計が stats.jsonl に残る
    for r in st:
        assert set(r["idless"]) == {"dropped_decisions", "dropped_actions", "auto_played", "total"}
        assert all(isinstance(r["idless"][k], int) and r["idless"][k] >= 0 for k in ("dropped_decisions", "dropped_actions", "auto_played"))
    assert st[-1]["idless"]["total"]["auto_played"] == sum(r["idless"]["auto_played"] for r in st)
    # 柱の対局（柱 1 の 3 人・柱 2 の 2 人）：物差しは レーキの後の点の差 ÷ score_scale
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward="none", overrides=cfg.env.overrides())
    m = build_model(cfg, dims_of(probe), torch.device("cpu")).eval()
    r = pillars.play_three(cfg, m, m, {0: m}, np.zeros(2, np.int64), 7, torch.device("cpu"))
    assert r.shape == (2, 3) and np.isfinite(r).all()
    a, b = pillars.play_h2h(cfg, m, None, 7, 2, torch.device("cpu"))
    assert a.shape == b.shape == (2,) and np.isfinite(a).all() and np.isfinite(b).all()


def test_idless_counts_per_update_and_across_a_new_env():
    """Trainer.take_idless：env の累計の差を更新ごとに出し、累計は再開・env の作り直しをまたいで足していく"""
    from types import SimpleNamespace

    from mjrl.train import IDLESS_KEYS, Trainer

    me = SimpleNamespace(idless_total=dict.fromkeys(IDLESS_KEYS, 0), idless_seen=(0, 0, 0))
    take = lambda env: Trainer.take_idless(me, env)  # noqa: E731
    assert take(SimpleNamespace(idless_totals=(2, 3, 1))) == {"dropped_decisions": 2, "dropped_actions": 3, "auto_played": 1,
                                                              "total": {"dropped_decisions": 2, "dropped_actions": 3, "auto_played": 1}}
    assert take(SimpleNamespace(idless_totals=(2, 3, 1)))["auto_played"] == 0
    r = take(SimpleNamespace(idless_totals=(1, 1, 0)))  # 作り直した env（0 から）
    assert (r["dropped_decisions"], r["total"]["dropped_decisions"]) == (1, 3)
    assert take(SimpleNamespace())["total"]["dropped_actions"] == 4  # 古い mj_py（欄なし）は 0


def test_the_header_lists_nothing_undecided():
    """頭の注：未決の一覧は「なし」、案ありだった値はオーナー 2026-12-25 にそのままで決まった"""
    head = CFG.read_text(encoding="utf-8").split("name = ", 1)[0]
    assert "未決の一覧：なし" in head
    for k in ("ppo.ent_coef", "eval.ema_decay", "pool.latest_frac", "model.delta_scale"):
        assert k in head.split("案ありだったもの", 1)[1].split("\n", 1)[0]
    assert len(WAS_UNDECIDED) == 14


def test_pillar1_has_an_opponent_x_at_u25_u50_u75_and_drops_the_extras_at_u125(tmp_path):
    """runs/fever2_trial の 12-25 10:38 の落ち（u25 の柱 1 に相手 X がない）が起きない：読み込んだ設定で u25・u50・u75 に相手 X が選べる。
    ① の 4 本は、この run の snap が 4 個（u25〜u100）になるまで入り、u125 からはこの run の snap だけ"""
    cfg = from_dict(raw())
    run = tmp_path / "r"
    (run / "models").mkdir(parents=True)
    pl = pillars.Pillars.__new__(pillars.Pillars)
    pl.run, pl.cfg = run, cfg
    pl.extra = [s.split("=", 1) for s in cfg.eval.p1_x_extra]
    assert [n for n, _ in pl.extra] == ["f1_u150", "f1_u100", "f1_u200", "f1_u240"]
    ex = [-1, -2, -3, -4]
    assert pl.x_versions(25) == ex
    for u, want in ((50, ex + [25]), (75, ex + [25, 50]), (100, ex + [25, 50, 75])):
        (run / "models" / f"snap_u{u - 25:07d}.pt").write_bytes(b"")
        assert pl.x_versions(u) == want
    (run / "models" / "snap_u0000100.pt").write_bytes(b"")
    assert pl.x_versions(125) == [25, 50, 75, 100]
    # 手元に ① の実験があれば、4 本のファイルがある（CI には runs/ がない）
    root = Path(__file__).resolve().parents[3]
    if (root / "runs" / "fever1" / "models").exists():
        assert all((root / p_).exists() for _, p_ in pl.extra)


def test_pillar1_passes_at_the_first_evaluation_on_cpu(tmp_path):
    """CPU の小さいフィーバーの② で、最初の柱 1（この run の snap が候補自身しかない所）が、p1_x_extra があれば通り、なければ前と同じく落ちる"""
    from mjrl.evaluate import Evaluator
    from mjrl.stats import read_jsonl
    from mjrl.train import Trainer, model_file
    from mjrl import checkpoint
    from test_mjrl import tiny

    def make(run: Path, extra: bool):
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
        d["ckpt"]["model_snapshots"] = [2]
        start = run / "start.pt"
        d["eval"].update(behavior_games=0, predict_games=0, every=2, light_every=0, p1_every=2, p1_versions_every=2, p1_walls=2,
                         p2_every=100, p1_start=str(start), p1_start_update=0, p1_start_ckpt="",
                         p1_x_extra=[f"x{i}={start}" for i in range(4)] if extra else [], p1_x_extra_until=4, heads_start={})
        cfg = from_dict(d)
        tr = Trainer(cfg, run)
        checkpoint.atomic_save(model_file(tr.model, cfg, 0, tr.ema), start)
        tr.train(max_updates=2, log_every=0)
        assert (run / "models" / "snap_u0000002.pt").exists()
        return Evaluator(run)

    ev = make(tmp_path / "with", True)
    for p in ev.pending():
        ev.evaluate(p)
    p1 = read_jsonl(tmp_path / "with" / "pillar1.jsonl")
    assert [r["update"] for r in p1] == [2] and r_ok(p1[0])
    ev = make(tmp_path / "without", False)
    with pytest.raises(ValueError, match="no past snapshot for the opponent X"):
        for p in ev.pending():
            ev.evaluate(p)


def r_ok(r: dict) -> bool:
    return r["walls"] == 2 and np.isfinite(r["diff"]) and sum(r["x_counts"].values()) == 2
