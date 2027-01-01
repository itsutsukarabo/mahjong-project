"""広い卓（フィーバー、行動 370）のモデル（CURRICULUM_V2 §17.2、フィーバーの①の一覧の 2・3、2026-12-22）。

- 行動の表（打牌の候補・槓・枠・予測の頭の位置）の 0〜324 が、ふつうの表（325）と同じ
- 本物のフィーバーの卓の合法手で、表が観測の欄と噛み合う：打牌の候補の印（policy・fever_x）、cand_x の候補ごとの欄、act_x3 の枠、槓・抜きの欄
- 広い卓のモデルが本物の卓の観測で動き（方策は合法手の中）、fever_x・rules_x3 を読む。rules_x3 の列の一覧がモデルのファイルに残り、違えば読み込みで止まる
"""

from __future__ import annotations

import numpy as np
import pytest
import torch

mj_py = pytest.importorskip("mj_py")

from mjrl import model as M  # noqa: E402
from mjrl import predict as P  # noqa: E402
from mjrl.config import from_dict  # noqa: E402
from mjrl.rollout import TENSOR_KEYS, forward, to_device  # noqa: E402

pytestmark = pytest.mark.skipif(not hasattr(mj_py, "wide_action_names"), reason="mj_py without the wide action names (rebuild mj-py)")

W = M.NUM_ACTIONS_WIDE


def test_the_first_325_entries_of_the_wide_tables_are_the_narrow_tables():
    assert M.action_names_for(W)[:325] == M.action_names_for()
    for f in (M.act_x_tables, M.call_tables, M.cand_tables):
        a, b = f(), f(W)
        for x, y in zip(a, b):
            assert np.array_equal(x, y[: len(x)])
    assert np.array_equal(M.kan_tables(), M.kan_tables(W)[:325])
    for f in (P.cand_feature_index, P.wait_slot_table, P.discard_kind, P.discard_tile37):
        assert np.array_equal(f(), f(W)[:325]), f.__name__
    # 足した牌の表の値の範囲
    slot, kind = M.cand_tables(W)
    assert slot.max() == 43 and len(kind) == 44 and list(kind[37:]) == [6, 6, 15, 15, 24, 24, 31]
    assert M.kan_tables(W).max() == M.CAND_KAN_SLOTS + 2
    assert M.act_x_tables(W)[0].max() == M.X_ACT_SLOTS_WIDE - 1
    assert P.wait_slot_table(W).max() == 116


def _env(n=8, seed=1):
    return mj_py.VecEnv(rules="fever-sanma", num_tables=n, seed=seed, threads=1, obs_x=3)


def test_tables_agree_with_the_observation_on_real_fever_tables():
    """本物のフィーバーの卓の判断で、合法手ごとに表の指す観測の欄が「その候補がある」になっている"""
    env = _env()
    assert env.num_actions == W
    slot, _ = M.cand_tables(W)
    kan = M.kan_tables(W)
    act_slot, _ = M.act_x_tables(W)
    cf = P.cand_feature_index(W)
    layout = {n: (o, d) for n, o, d in env.policy_layout}
    c0 = layout["discard_candidates"][0]
    o_dc = M.fever_x_offset("discard_candidates")
    seen = {"new_discard": 0, "nuki_new": 0, "pon_new": 0, "kan": 0}
    b = env.observe()
    for _ in range(400):
        n = len(b["decision_id"])
        if n == 0:
            if env.is_done:
                break
            b = env.step(b["decision_id"], np.zeros(0, np.int64))
            continue
        acts = np.zeros(n, np.int64)
        for r in range(n):
            legal = np.nonzero(b["mask"][r])[0]
            for a in legal:
                s = slot[a]
                if 0 <= s < 37:
                    assert b["policy"][r, c0 + s] == 1.0
                elif s >= 37:
                    assert b["fever_x"][r, o_dc + s - 37] == 1.0
                    seen["new_discard"] += 1
                if s >= 0 or kan[a] >= 0:
                    # 候補ごとの欄（打牌は 11、槓・抜きは 6）が 0 だけでない
                    idx = cf[a][cf[a] >= 0]
                    assert np.abs(b["cand_x"][r, idx]).sum() > 0, (M.action_names_for(W)[a], r)
                if kan[a] >= 0:
                    seen["kan"] += 1
                    seen["nuki_new"] += int(kan[a] >= M.CAND_KAN_SLOTS)
                if act_slot[a] >= 0:
                    assert b["act_x3"][r, act_slot[a], 0] == 1.0, M.action_names_for(W)[a]
                    seen["pon_new"] += int(M.X_SLOT_PON_NEW <= act_slot[a] < M.X_SLOT_NUKI_NEW)
            acts[r] = legal[(r * 7 + len(legal)) % len(legal)]
        b = env.step(b["decision_id"], acts)
    assert seen["new_discard"] > 0 and seen["kan"] > 0, seen


def _cfg(**model):
    d = {
        "env": {"rules": "fever-sanma", "length": "single", "tables": 8},
        "model": {"layers": 1, "d_model": 32, "heads": 2, "ff": 64, "cand_head": True, "cand_hidden": 16, "cand_v2": True, "cand_kan": True,
                  "predict": True, "predict_v2": True, "predict_hidden": 32, "opp_fact_width": 76, "obs_v3": True, "han_step_head": True,
                  "call_terms_v3": True, **model},
    }
    return from_dict(d)


def test_a_wide_model_plays_on_real_fever_tables_and_reads_fever_x_and_rules_x3():
    env = mj_py.VecEnv(rules="fever-sanma", num_tables=6, seed=3, threads=1, obs_x=3, label_han_step=True)
    cfg = _cfg(fever_x=True, rules_x3=True)
    assert cfg.model.rules_x3_rules == "fever-sanma"
    dims = M.dims_of(env)
    torch.manual_seed(0)
    model = M.MjModel(cfg.model, dims, fresh=True).eval()
    assert model.wide and model.num_tiles == 44 and model.x_fever is not None and model.x_rules is not None
    assert cfg.model.rules_x3_keys == list(mj_py.rules_x3_keys())
    b = env.observe()
    steps = 0
    while not env.is_done and steps < 60:
        n = len(b["decision_id"])
        acts = np.zeros(n, np.int64)
        if n:
            t = to_device(b, TENSOR_KEYS, torch.device("cpu"))
            with torch.no_grad():
                out = forward(model, t, False)
            lg = out.logits
            assert lg.shape == (n, W)
            m = t["mask"]
            assert torch.isfinite(lg[m]).all()
            acts = lg.argmax(-1).numpy()
            assert m[torch.arange(n), torch.from_numpy(acts)].all()
            # fever_x を変えると方策が変わる（読んでいる）
            t2 = dict(t)
            t2["fever_x"] = t["fever_x"] + 1.0
            with torch.no_grad():
                assert not torch.allclose(forward(model, t2, False).logits[m], lg[m])
        b = env.step(b["decision_id"], acts)
        steps += 1
    assert steps > 0


def test_rules_x3_columns_are_checked_when_a_model_is_loaded():
    cfg = _cfg(rules_x3=True)
    cfg.model.rules_x3_keys = list(mj_py.rules_x3_keys())[:-1] + ["something_else"]
    env = _env(2)
    with pytest.raises(ValueError, match="rules_x3: column"):
        M.MjModel(cfg.model, M.dims_of(env), fresh=True)
    # 保存した一覧が今の一覧の始まりなら、その列の数だけ読む
    cfg2 = _cfg(rules_x3=True)
    cfg2.model.rules_x3_keys = list(mj_py.rules_x3_keys())[:200]
    m = M.MjModel(cfg2.model, M.dims_of(env), fresh=True)
    assert m.rules_x3_vec.shape == (200,)


def test_a_narrow_model_is_unchanged_by_the_wide_wiring():
    """ふつうの卓のモデル（325）は広い形の欄を持たず、fever_x を求めない"""
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=2, seed=1, threads=1, obs_x=3)
    cfg = _cfg()
    cfg.env.rules = "tenhou-sanma"
    model = M.MjModel(cfg.model, M.dims_of(env), fresh=True).eval()
    assert not model.wide and model.num_tiles == 37 and model.x_fever is None and model.x_rules is None
    assert model.field_emb[2].num_embeddings == M.FIELD_SIZES[2]
    with pytest.raises(ValueError, match="wide table"):
        M.MjModel(_cfg(fever_x=True).model, M.dims_of(env), fresh=True)


def test_a_wide_model_file_keeps_the_rules_x3_columns_and_loads_back(tmp_path):
    from mjrl.train import load_model_file, model_file

    cfg = _cfg(fever_x=True, rules_x3=True)
    env = _env(2)
    torch.manual_seed(1)
    m = M.MjModel(cfg.model, M.dims_of(env), fresh=True)
    f = model_file(m, cfg, 0)
    assert f["model_cfg"]["rules_x3_keys"] == list(mj_py.rules_x3_keys())
    assert f["model_cfg"]["rules_x3_rules"] == "fever-sanma"
    p = tmp_path / "m.pt"
    torch.save(f, p)
    m2 = load_model_file(p, torch.device("cpu"))
    assert m2.wide and torch.equal(m2.rules_x3_vec, m.rules_x3_vec)
    for k, v in m.state_dict().items():
        assert torch.equal(v, m2.state_dict()[k]), k
    # 列の並びが違うファイルは読み込みで止まる
    f["model_cfg"]["rules_x3_keys"] = ["other", *f["model_cfg"]["rules_x3_keys"][1:]]
    torch.save(f, p)
    with pytest.raises(ValueError, match="rules_x3: column 0"):
        load_model_file(p, torch.device("cpu"))
