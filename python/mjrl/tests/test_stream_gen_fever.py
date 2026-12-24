"""配信（stream_gen）でフィーバー三麻の局を作る（オーナー 2026-12-24）：行動の名前は卓の行動の数（フィーバーの広い行動 370 個）から取る。
1. フィーバーの小さい実験で、北抜きを含む局が作れ、注釈の decision・choices・候補の名前が広い名前に入る
2. ③ の設定（ふつうの 325 個）では名前が今と同じ"""
import json

import pytest

from mjrl.config import from_dict, load
from mjrl.stream_gen import Generator, play_game

mj_py = pytest.importorskip("mj_py")

from pathlib import Path  # noqa: E402

CONFIGS = Path(__file__).resolve().parents[1] / "configs"


@pytest.fixture(scope="module")
def fever_run(tmp_path_factory):
    from mjrl.train import Trainer
    from test_mjrl import tiny

    d = load(CONFIGS / "fever1.toml").to_dict()
    small = tiny().to_dict()
    for k in ("layers", "d_model", "heads", "ff", "cand_hidden", "predict_hidden"):
        d["model"][k] = small["model"][k]
    d["gpu"] = small["gpu"]
    d["device"] = "cpu"
    d["env"].update(tables=8)
    d["ppo"].update(steps_per_update=16, minibatch=64)
    d["recheck"].update(per_update=8, max_per_step=4)
    d["predict_loss"] = small["predict_loss"]
    d["eval"].update(every=100, behavior_games=0, predict_games=0, ema_decay=0.9)
    d["samples"]["every"] = 0
    run = tmp_path_factory.mktemp("sgf") / "r"
    Trainer(from_dict(d), run).train(max_updates=1, log_every=0)
    return run


def test_fever_games_use_the_wide_action_names(fever_run, tmp_path):
    wide = set(mj_py.wide_action_names())
    narrow = list(mj_py.action_names())
    g = Generator(fever_run, tmp_path / "out", ["latest"] * 3, ["sample"], 1, 100, min_ckpt_age=0.0)
    kita = 0
    beyond = 0
    for _ in range(12):
        m = g.play_one()
        stem = f"{m['game_id']}.{m['selection']}"
        ev = [json.loads(x) for x in (tmp_path / "out" / "games" / f"{stem}.mjlog.jsonl").read_text(encoding="utf-8").splitlines()]
        an = [json.loads(x) for x in (tmp_path / "out" / "games" / f"{stem}.annot.jsonl").read_text(encoding="utf-8").splitlines()]
        assert sum(1 for e in ev if e.get("type") == "kyoku_start") == 1  # 1 局戦
        kita += sum(1 for e in ev if e.get("type") == "kita")
        for a in an:
            assert a["decision"] in wide and all(c in wide for c in a["choices"])
            beyond += sum(1 for c in a["choices"] if c not in narrow)
            for c in (a.get("predict") or {}).get("candidates", []):
                assert c["action"] in wide
        if kita and beyond:
            break
    assert kita > 0, "北抜きの局がない"
    assert beyond > 0, "広い行動（325 番より後）の選択肢がない"


def test_narrow_rules_keep_the_same_names(tmp_path):
    """ふつうのルール（③ と同じ 325 個）：名前は mj_py.action_names() と同じで、局の注釈もその名前"""
    from mjrl.model import action_names_for
    from test_mjrl import run_updates, tiny

    narrow = list(mj_py.action_names())
    assert action_names_for(325) == narrow and action_names_for(370)[:325] == narrow
    run = tmp_path / "r"
    run_updates(run, tiny(samples__every=0), 1)
    g = Generator(run, tmp_path / "out", _seats(run), ["sample"], 1, 100, min_ckpt_age=0.0)
    m = g.play_one()
    stem = f"{m['game_id']}.{m['selection']}"
    an = [json.loads(x) for x in (tmp_path / "out" / "games" / f"{stem}.annot.jsonl").read_text(encoding="utf-8").splitlines()]
    assert an and all(a["decision"] in narrow and all(c in narrow for c in a["choices"]) for a in an)


def _seats(run):
    rules = json.loads((run / "config.json").read_text(encoding="utf-8"))["env"]["rules"]
    return ["latest"] * (3 if "sanma" in rules else 4)
