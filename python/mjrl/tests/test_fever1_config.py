"""フィーバーの① の設定の案（configs/fever1.toml）が CURRICULUM_V2 §17.1・§17.2 の決めた形か（2026-12-22、フィーバーの① の一覧の 6・7）。
学習は小さいモデルで 3 更新だけ CPU で回す（広い卓の行動 370・fever_x・rules_x3・f1 の報酬・打ち比べ・門の評価がつながるか）"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from mjrl.config import load
from mjrl.ppo import schedule

mj_py = pytest.importorskip("mj_py")

CFG = Path(__file__).resolve().parents[1] / "configs" / "fever1.toml"


@pytest.fixture(scope="module")
def cfg():
    return load(CFG)


def test_decided_values(cfg):
    assert (cfg.env.rules, cfg.env.length, cfg.env.start_bag) == ("fever-sanma", "single", "")
    # 報酬なし（オーナー 2026-12-23）
    assert cfg.env.reward == "none"
    assert cfg.init_from == ""  # §17.2 案 A：ゼロから
    assert (cfg.reward.stage, cfg.reward.shanten_coef) == ("f1", 0.1)
    assert cfg.pool.self_only
    m = cfg.model
    assert m.obs_v3 and m.fever_x and m.rules_x3 and m.rules_x3_rules == "fever-sanma"
    e = cfg.eval
    # §17.2：門は新① と同じ形（25 更新ごと・前の最良と・2,000 牌山・最短 100）、§17.1：続けて負けの数 4
    assert (e.gate, e.adopt, e.every, e.walls, e.gate_streak, e.gate_min_updates) == ("vs_past_best", "significant", 25, 2000, 4, 100)
    assert e.stop_training_on_gate and e.duplicate
    assert cfg.stop_at_update == 240 and cfg.ppo.total_updates == 134
    assert schedule(cfg, 110)[0] == pytest.approx(3e-5) and schedule(cfg, 200)[0] == pytest.approx(3e-5)
    # 新①〜③ の種と重ならない
    assert cfg.seed not in (11, 12, 13) and cfg.env.seed not in (20261220, 20261221, 20261222)


def test_three_updates_on_cpu(tmp_path):
    from mjrl.config import from_dict
    from mjrl.train import Trainer
    from test_mjrl import tiny

    d = load(CFG).to_dict()
    small = tiny().to_dict()
    for k in ("layers", "d_model", "heads", "ff", "cand_hidden", "predict_hidden"):
        d["model"][k] = small["model"][k]
    d["gpu"] = small["gpu"]
    d["device"] = "cpu"
    d["env"].update(tables=8)
    d["ppo"].update(steps_per_update=16, minibatch=64)
    d["recheck"].update(per_update=8, max_per_step=4)
    d["predict_loss"] = small["predict_loss"]
    # 門の評価を u0 と u2 に（小さい牌山の数。u0 は前の最良がないのでそのまま最良、u2 は u0 と比べる）
    d["eval"].update(every=2, behavior_games=0, predict_games=0, modes=["sample"])
    cfg = from_dict(d)
    run = tmp_path / "r"
    tr = Trainer(cfg, run)
    assert tr.model.wide and tr.model.x_fever is not None and tr.model.x_rules is not None
    tr.train(max_updates=3, log_every=0)
    st = [json.loads(x) for x in (run / "stats.jsonl").read_text(encoding="utf-8").splitlines()]
    assert len(st) == 3
    for s in st:
        assert s["stage"] == "f1"
    # 門の評価（別のプロセスが eval_queue を読む形を、ここでは同じプロセスで）：比べる量は報酬の平均（fever_reward）、
    # 牌山 1 つあたりの sd（sd_per_wall。最初の評価の値を記録に残す、§17.2）、RuleBot との比べは記録だけ
    from mjrl.evaluate import Evaluator

    ev = Evaluator(run, walls=2)
    rows = [r for r in (ev.evaluate(p) for p in ev.pending()) if r is not None]
    assert len(rows) >= 2, [r.get("candidate") for r in rows]
    g = rows[-1]["gate"]
    assert g["metric"] == "fever_reward" and g["best"] == rows[-2]["candidate"] and len(g["ci95"]) == 2
    assert rows[-1]["became_best"] is g["won"]
    res = rows[-1]["results"]
    assert "rulebot" in res and "fever_reward" in res["rulebot"]["metrics"]
    assert "sd_per_wall" in res["rulebot"]["metrics"]["fever_reward"]
    cur = [json.loads(x) for x in (run / "curriculum.jsonl").read_text(encoding="utf-8").splitlines()]
    assert cur[-1]["conditions"]["gate_streak_needed"] == 4 and cur[-1]["reached"] is False
    # モデルのファイルに rules_x3 の列の一覧が残り、読み戻せる
    from mjrl.train import load_model_file

    snaps = sorted((run / "ckpt_eval").glob("*.pt")) + sorted((run / "models").glob("*.pt"))
    if snaps:
        m = load_model_file(snaps[-1], __import__("torch").device("cpu"))
        assert m.wide and m.rules_x3_vec.shape[0] == len(mj_py.rules_x3_keys())
