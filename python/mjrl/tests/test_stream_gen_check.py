"""配信の入れ替えの前の確かめ `mjrl.stream_gen check`（オーナー 2027-01-01 23:10・23:20）。

2027-01-01 の 8793 の入れ替えでは、前の準備で import と卓が作れることだけを確かめ、動かす run の重み（ckpt/u0000800.pt）が読めるかを確かめなかった。
- 読める run では、一番新しい重みで 1 局作り、0 を返す。--out の作り置きには何も書かない
- 読めない run（rules_x3 の列の一覧がどこにも残っていないチェックポイント）では、1 を返し、元の文を出す
"""

import argparse
import json

import pytest
import torch

from mjrl.config import from_dict, load
from mjrl.stream_gen import check_cmd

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
    run = tmp_path_factory.mktemp("sgc") / "r"
    Trainer(from_dict(d), run).train(max_updates=1, log_every=0)
    return run


def _args(run: Path, out: Path) -> argparse.Namespace:
    return argparse.Namespace(run=str(run), out=str(out), seats="latest,latest,latest", modes="greedy", threads=1, keep=10,
                              no_predict_detail=False, max_lag=0, rules=None)


def test_check_reads_the_latest_weights_and_makes_one_game(fever_run, tmp_path, capsys):
    out = tmp_path / "stream_out"
    assert check_cmd(_args(fever_run, out)) == 0
    r = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert r["ok"] and r["model"].endswith("@u1") and r["model_file"] == "u0000001.pt" and len(r["players"]) == 3
    assert not out.exists()


def test_check_fails_when_the_weights_do_not_load(fever_run, tmp_path, capsys):
    import shutil

    run = tmp_path / "broken"
    shutil.copytree(fever_run, run)
    ck = run / "ckpt" / "u0000001.pt"
    d = torch.load(ck, map_location="cpu", weights_only=False)
    d["config"]["model"]["rules_x3_keys"] = []
    torch.save(d, ck)
    cfg = json.loads((run / "config.json").read_text(encoding="utf-8"))
    cfg["model"]["rules_x3_keys"] = []
    (run / "config.json").write_text(json.dumps(cfg), encoding="utf-8")
    assert check_cmd(_args(run, tmp_path / "o")) == 1
    r = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert not r["ok"] and "rules_x3_keys) is empty" in r["error"]
