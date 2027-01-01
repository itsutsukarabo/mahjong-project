"""rules_x3 の列の一覧で重みを読む（CURRICULUM_V2 §16 の 1、オーナー 2027-01-01 23:20 の c）。

2027-01-01 の 8793 の入れ替えで、配信が fever2b の ckpt/u0000800.pt（model_cfg がない）を読めなかった：
`model_from_dict` が runs/fever2b/config.json の model 設定（rules_x3_keys が空）を使い、空の一覧を今の一覧（a7241e39 の後は 225 列）で埋めたため、
重み（224 列）と `x_rules.0.weight` の形が合わなかった。

- model_cfg のないチェックポイントは、チェックポイントの中の config に残した一覧の分だけで作る（保存した 224 列のまま読める）
- 一覧が空のまま重みを読もうとすると、どこから読んだかを出してエラーにする（黙って今の一覧で作るのは、新しく作るモデルだけ）
- 新しい run の config.json に、モデルが埋めた一覧が書かれる
"""

from __future__ import annotations

import json

import pytest
import torch

mj_py = pytest.importorskip("mj_py")

from mjrl import model as M  # noqa: E402
from mjrl.diagnose import load_any  # noqa: E402
from test_wide_model import _cfg, _env  # noqa: E402

pytestmark = pytest.mark.skipif(not hasattr(mj_py, "rules_x3_keys"), reason="mj_py without rules_x3 (rebuild mj-py)")


def _old_model():
    """今より 1 列少ない一覧で学んだモデル（fever2b の u800 と同じ形：一覧の末尾に列が足される前の重み）"""
    now = list(mj_py.rules_x3_keys())
    cfg = _cfg(fever_x=True, rules_x3=True)
    cfg.model.rules_x3_keys = now[:-1]
    env = _env(2)
    dims = M.dims_of(env)
    torch.manual_seed(1)
    return M.MjModel(cfg.model, dims).eval(), cfg, dims, env, now


def _ckpt(m, cfg, update: int) -> dict:
    """学習のチェックポイント（ckpt/u*.pt）と同じ形：model_cfg がなく、重みと一緒に書いた設定が config にある"""
    return {"update": update, "model": m.state_dict(), "config": cfg.to_dict()}


def test_a_checkpoint_without_model_cfg_loads_with_the_saved_column_list(tmp_path):
    m, cfg, dims, env, now = _old_model()
    assert m.x_rules[0].weight.shape[1] == len(now) - 1
    p = tmp_path / "u0000800.pt"
    torch.save(_ckpt(m, cfg, 800), p)
    # 配信・道具が読む run の設定（runs/<run>/config.json）は、一覧が空
    run_cfg = _cfg(fever_x=True, rules_x3=True)
    assert run_cfg.model.rules_x3_keys == []
    m2, upd = load_any(p, run_cfg, dims)
    assert upd == 800
    assert m2.x_rules[0].weight.shape == m.x_rules[0].weight.shape
    assert torch.equal(m2.rules_x3_vec, m.rules_x3_vec)
    for k, v in m.state_dict().items():
        assert torch.equal(v, m2.state_dict()[k]), k
    # 同じ観測で、方策の出力がビットで同じ
    from mjrl.rollout import TENSOR_KEYS, forward, to_device

    b = env.observe()
    t = to_device(b, TENSOR_KEYS, torch.device("cpu"))
    with torch.no_grad():
        assert torch.equal(forward(m, t, False).logits, forward(m2, t, False).logits)


def test_an_empty_column_list_is_an_error_when_loading_weights(tmp_path):
    m, cfg, dims, _, _ = _old_model()
    d = _ckpt(m, cfg, 1)
    d["config"]["model"]["rules_x3_keys"] = []
    p = tmp_path / "u0000001.pt"
    torch.save(d, p)
    run_cfg = _cfg(fever_x=True, rules_x3=True)
    with pytest.raises(ValueError, match=r"rules_x3_keys\) is empty in run config \(no model_cfg or saved rules_x3_keys in .*u0000001\.pt\)"):
        load_any(p, run_cfg, dims)
    # 重みを読むためのモデル（fresh でない）も同じ
    with pytest.raises(ValueError, match="is empty in the given model config"):
        M.MjModel(_cfg(fever_x=True, rules_x3=True).model, dims)
    # 新しく作るモデルだけが、今の一覧で作る
    c = _cfg(fever_x=True, rules_x3=True)
    M.MjModel(c.model, dims, fresh=True)
    assert c.model.rules_x3_keys == list(mj_py.rules_x3_keys())


def test_a_new_run_writes_the_filled_column_list_to_config_json(tmp_path):
    from mjrl.config import from_dict
    from mjrl.train import Trainer
    from test_mjrl import tiny

    d = _cfg(fever_x=True, rules_x3=True).to_dict()
    small = tiny().to_dict()
    d["gpu"] = small["gpu"]
    d["device"] = "cpu"
    d["env"].update(tables=2, torch_threads=0, threads=1)
    d["predict_loss"] = small["predict_loss"]
    d["eval"] = {**small["eval"], "every": 1000}
    cfg = from_dict(d)
    run = tmp_path / "r"
    Trainer(cfg, run)
    saved = json.loads((run / "config.json").read_text(encoding="utf-8"))
    assert saved["model"]["rules_x3_keys"] == list(mj_py.rules_x3_keys())
