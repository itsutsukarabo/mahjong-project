"""G2：方策の ONNX への書き出し（mjrl.export_onnx）のテスト（D-145）。小さなモデルで、ONNX Runtime の logits が PyTorch と同じになることを確かめる"""

from __future__ import annotations

import dataclasses
import json
from pathlib import Path

import mj_py
import numpy as np
import pytest
import torch

from mjrl.config import load
from mjrl.model import MjModel, adapt_policy, dims_of, wait_bits

pytest.importorskip("onnxruntime")
pytest.importorskip("onnxscript")

from mjrl.export_onnx import export_model, load_fixture, policy_inputs, verify  # noqa: E402

CONFIGS = Path(__file__).resolve().parents[1] / "configs"


def cfg_with(*flags: str):
    cfg = load(CONFIGS / "tiny-test.toml")
    for k in flags:
        if "=" in k:
            name, v = k.split("=")
            setattr(cfg.model, name, int(v))
        else:
            setattr(cfg.model, k, True)
    return cfg


def make(cfg, policy_dim_delta: int = 0):
    e = cfg.env
    env = mj_py.VecEnv(rules=e.rules, num_tables=1, seed=0, reward=e.reward, overrides=e.overrides())
    dims = dims_of(env)
    if policy_dim_delta:
        dims = dataclasses.replace(dims, policy=dims.policy + policy_dim_delta)
    torch.manual_seed(0)
    m = MjModel(cfg.model, dims, fresh=True)
    with torch.no_grad():
        # 0 で始まる最後の層（候補ごとの項・予測の項）も効くように、全部の重みを少し揺らす
        for p in m.parameters():
            p.add_(torch.randn_like(p) * 0.05)
    if policy_dim_delta:
        adapt_policy(m, env)
    return m.eval()


CASES = {
    "plain": (),
    "predict_v2_facts76": ("predict", "cand_head", "cand_v2", "cand_kan", "predict_v2", "opp_fact_width=76", "yakuhai_fixed"),
    "predict": ("predict", "cand_head", "cand_v2", "cand_kan"),
    "predict_v2": ("predict", "cand_head", "cand_v2", "cand_kan", "predict_v2"),
}


@pytest.mark.parametrize("case", list(CASES))
def test_onnx_logits_match_torch(case, tmp_path):
    """どの作りでも、ONNX Runtime の logits が PyTorch（rollout.forward）と合法手で 1e-3 以内、最大確率の行動が全部同じ、使えない行動は −1e9"""
    cfg = cfg_with(*CASES[case])
    m = make(cfg)
    man = export_model(m, cfg, tmp_path / case, {"checkpoint": "(test)", "update": 0}, rows=60, seed=5)
    v = man["verification"]
    assert v["ok"], v
    assert v["rows"] == 60 and v["argmax_agree"] == 1.0 and v["max_prob_diff_legal"] <= 1e-4 and v["illegal_all_masked"]
    assert v["batch1_max_prob_diff_legal"] <= 1e-4 and v["prob_tolerance"] == 1e-4 and "max_abs_diff_legal" in v, "logits の差は記録だけ"
    assert [x["name"] for x in man["inputs"]] == policy_inputs(m)
    if case == "predict_v2":
        assert {"opp_facts", "table_facts", "cand_waits"} <= set(policy_inputs(m))
        assert man["model"]["predict_v2"]
        assert "opp_facts_ext" not in policy_inputs(m), "今までの作り（幅 36）の入力は変えない"
    if case == "predict_v2_facts76":
        assert policy_inputs(m)[-1] == "opp_facts_ext"
    # 書き出した後に確かめ直しても同じ
    assert verify(tmp_path / case)["ok"]


def test_manifest_records_rules_reward_inputs_and_action_table(tmp_path):
    cfg = cfg_with(*CASES["predict"])
    m = make(cfg)
    man = export_model(m, cfg, tmp_path / "e", {"checkpoint": "(test)", "update": 7}, rows=40, seed=6)
    disk = json.loads((tmp_path / "e" / "manifest.json").read_text(encoding="utf-8"))
    assert disk == json.loads(json.dumps(man))
    assert man["update"] == 7 and man["rules"]["preset"] == cfg.env.rules and man["reward"]["spec"] == cfg.env.reward
    assert man["actions"]["count"] == 325 == mj_py.NUM_ACTIONS
    assert man["model"]["value_head"] is False
    sec = man["reward"]["section"]
    assert sec["length"] == 6 and sum(o["rows"] for o in sec["observed"]) == 40
    inputs, ref = load_fixture(tmp_path / "e" / "fixture")
    assert ref.shape == (40, 325) and inputs["policy"].shape[1] == man["observation"]["policy_dim"]
    assert inputs["events"].dtype == np.int16 and inputs["mask"].dtype == np.bool_


def test_model_trained_before_added_rule_features_takes_current_observation(tmp_path):
    """D-090 の項目を足す前に学習したモデル（方策の入力が 1 次元少ない）：外す処理も ONNX に入り、今の観測の次元をそのまま受け取る"""
    cfg = cfg_with(*CASES["predict"])
    m = make(cfg, policy_dim_delta=-1)
    assert m.policy_keep is not None
    man = export_model(m, cfg, tmp_path / "old", {"checkpoint": "(test)", "update": 0}, rows=40, seed=7)
    assert man["verification"]["ok"] and man["model"]["drops_added_rule_features"]
    assert man["inputs"][0]["shape"][1] == man["observation"]["policy_dim"] == m.dims.policy + 1


def test_wait_bits_equal_bit_shift():
    """ONNX 向けに書き換えた待ちのビットの取り出しが、前のビットのシフトと同じ値（学習の結果を変えない）"""
    g = torch.Generator().manual_seed(1)
    w = torch.randint(0, 2**34, (500, 107), dtype=torch.int64, generator=g)
    old = ((w.unsqueeze(-1) >> torch.arange(34)) & 1).float()
    assert torch.equal(wait_bits(w), old)


def test_fixture_rows_record_game_seed_seat_kyoku_and_event(tmp_path):
    """フロントの依頼（G3）：fixture の行ごとに、対局の種・席・局・イベントの番号を書く（rows.json）。行の数と並びが入力と同じで、
    同じ種から局面を作り直すと、その行の観測（policy）が同じになる"""
    cfg = cfg_with(*CASES["predict"])
    m = make(cfg)
    man = export_model(m, cfg, tmp_path / "r", {"checkpoint": "(test)", "update": 0}, rows=30, seed=9)
    rows = json.loads((tmp_path / "r" / "fixture" / "rows.json").read_text(encoding="utf-8"))
    inputs, _ = load_fixture(tmp_path / "r" / "fixture")
    assert man["fixture"]["rows_file"] == "rows.json"
    assert [r["row"] for r in rows] == list(range(30)) == list(range(len(inputs["policy"])))
    for r in rows:
        assert r["game_seed"] == f"0x{mj_py.game_seed(9, r['game_id']):016x}"
        assert set(r) == {"row", "game_id", "game_seed", "seat", "kyoku_idx", "event_idx"}
    # 最初の行：その対局の種から作り直した最初の観測と同じ
    e = cfg.env
    r0 = rows[0]
    env = mj_py.VecEnv(rules=e.rules, num_tables=1, seed=9, reward=e.reward, max_events=e.max_events, overrides=e.overrides(),
                       schedule=[(r0["game_id"], int(r0["game_seed"], 16), [False] * 3)])
    b = env.observe()
    i = [j for j in range(len(b["seat"])) if (int(b["seat"][j]), int(b["kyoku_idx"][j]), int(b["event_idx"][j])) == (r0["seat"], r0["kyoku_idx"], r0["event_idx"])]
    assert i, "同じ局面がある"
    assert np.array_equal(b["policy"][i[0]], inputs["policy"][0])



def test_experiment_name_is_the_checkpoint_folder_when_outside_the_run(tmp_path):
    """実験のフォルダの外のチェックポイント（runs/s3_init の出発点を --run runs/s2d で書き出す）は、そのフォルダの名前を実験名にする"""
    from mjrl.export_onnx import experiment_name

    run = tmp_path / "runs" / "s2d"
    (run / "ckpt").mkdir(parents=True)
    (tmp_path / "runs" / "s3_init").mkdir()
    assert experiment_name(run, run / "ckpt" / "u0001087.pt", "s2d") == "s2d"
    assert experiment_name(run, run / "best.pt", "s2d") == "s2d"
    assert experiment_name(run, tmp_path / "runs" / "s3_init" / "s2d_u1087_f76.pt", "s2d") == "s3_init"
    cfg = cfg_with(*CASES["predict"])
    man = export_model(make(cfg), cfg, tmp_path / "e", {"checkpoint": "(test)", "update": 0, "experiment": "s3_init"}, rows=20, seed=6)
    assert man["experiment"] == "s3_init"


def test_wait_bits_are_exact_in_onnx_runtime(tmp_path):
    """待ちのビットの取り出しが ONNX Runtime でも全部のビットで正しい（34 ビットのまま割ると大きな値で崩れた、2026-12-10）"""
    import onnxruntime as ort

    class M(torch.nn.Module):
        def forward(self, w):
            return wait_bits(w)

    g = torch.Generator().manual_seed(2)
    w = torch.randint(0, 2**34, (300, 107), dtype=torch.int64, generator=g)
    w[0, :34] = 1 << torch.arange(34)  # 1 ビットだけの値（全部の種類）
    w[1, 0] = 2**34 - 1
    p = tmp_path / "w.onnx"
    torch.onnx.export(M(), (w[:2],), str(p), input_names=["w"], output_names=["o"], dynamo=True,
                      dynamic_shapes=({0: torch.export.Dim("b")},), opset_version=18, verbose=False)
    o = ort.InferenceSession(str(p)).run(None, {"w": w.numpy()})[0]
    ref = ((w.unsqueeze(-1) >> torch.arange(34)) & 1).float().numpy()
    assert (o == ref).all()


def test_check_judges_by_probability_not_logits(tmp_path, monkeypatch):
    """2026-12-11（オーナーの判断 案 2）：logits が 1e-3 を超えてずれても、確率の差が 1e-4 以下で最大確率が同じなら通る。確率がずれれば通らない"""
    import mjrl.export_onnx as ex

    rng = np.random.default_rng(0)
    ref = rng.normal(size=(30, 6)).astype(np.float32) * 3
    mask = np.ones((30, 6), bool)
    mask[:, 5] = False
    ref[:, 5] = ex.ILLEGAL

    class Sess:
        def __init__(self, out):
            self.out = out

        def run(self, names, feed):
            n = len(feed["mask"])
            return [self.out[:n] if n == len(self.out) else self.out[self.i : self.i + 1]]

    def fake(out):
        class S(Sess):
            i = 0

            def run(self, names, feed):
                if len(feed["mask"]) == 1:
                    r = [self.out[S.i : S.i + 1]]
                    S.i += 1
                    return r
                return [self.out]
        return lambda *a, **k: S(out)

    import onnxruntime as ort

    shifted = ref.copy()
    shifted[:, :5] += 0.002  # 全部の合法手を同じだけずらす：logits の差 2e-3、確率は同じ
    monkeypatch.setattr(ort, "InferenceSession", fake(shifted))
    v = ex.check(tmp_path / "x.onnx", {"mask": mask}, ref)
    assert v["max_abs_diff_legal"] > 1e-3 and v["max_prob_diff_legal"] < 1e-6 and v["ok"]
    bad = ref.copy()
    bad[:, 0] += 0.05
    monkeypatch.setattr(ort, "InferenceSession", fake(bad))
    v = ex.check(tmp_path / "x.onnx", {"mask": mask}, ref)
    assert v["max_prob_diff_legal"] > 1e-4 and not v["ok"]


def _fever_model():
    """フィーバー三麻の作り（obs_v3・広い卓 370・fever_x・rules_x3・予測の頭 predict_v2）の小さなモデル（test_wide_model の _cfg と同じ作り）"""
    from mjrl.config import from_dict

    cfg = from_dict({
        "env": {"rules": "fever-sanma", "length": "single", "tables": 8},
        "model": {"layers": 1, "d_model": 32, "heads": 2, "ff": 64, "cand_head": True, "cand_hidden": 16, "cand_v2": True, "cand_kan": True,
                  "predict": True, "predict_v2": True, "predict_hidden": 32, "opp_fact_width": 76, "obs_v3": True, "han_step_head": True,
                  "call_terms_v3": True, "fever_x": True, "rules_x3": True},
    })
    env = mj_py.VecEnv(rules="fever-sanma", num_tables=1, seed=0, threads=1, obs_x=3)
    torch.manual_seed(0)
    m = MjModel(cfg.model, dims_of(env), fresh=True)
    with torch.no_grad():
        for p in m.parameters():
            p.add_(torch.randn_like(p) * 0.05)
    return cfg, m.eval(), env


@pytest.mark.skipif(not hasattr(mj_py, "wide_action_names"), reason="mj_py without the wide action names (rebuild mj-py)")
def test_fever_wide_obs_v3_model_exports_and_matches_torch(tmp_path):
    """2026-12-31（Q-学習-1）：フィーバー三麻の作りのモデルが書き出せ、ONNX Runtime の確率が PyTorch（rollout.forward）と 1e-4 以内、最大確率の行動が全部同じ。
    入力は今までの 9 個と版 3 の配列（X3_KEYS）と fever_x の 15 個、行動の数と名前は卓（VecEnv）の名札から（370）。
    predict_v2.py の段 B を直す前の形（torch.zeros(len(rows), …)・torch.diag_embed・bits.sum() を float にする所）に戻すと、書き出しで落ちる"""
    from mjrl.model import X3_KEYS

    cfg, m, env = _fever_model()
    man = export_model(m, cfg, tmp_path / "fever", {"checkpoint": "(test)", "update": 0}, rows=60, seed=5)
    v = man["verification"]
    assert v["ok"], v
    assert v["rows"] == 60 and v["argmax_agree"] == 1.0 and v["max_prob_diff_legal"] <= 1e-4 and v["illegal_all_masked"]
    names = [x["name"] for x in man["inputs"]]
    assert names == policy_inputs(m) == ["policy", "events", "events_len", "mask", "cand_x", "cand_waits", "opp_facts", "table_facts",
                                         "opp_facts_ext", *X3_KEYS, "fever_x"]
    shapes = {x["name"]: x["shape"] for x in man["inputs"]}
    assert shapes["mask"] == ["batch", 370] and shapes["fever_x"] == ["batch", man["observation"]["fever_x_dim"]]
    assert man["outputs"][0]["shape"] == ["batch", 370]
    wide = list(env.env_action_names())
    assert len(wide) == 370 and wide == list(mj_py.wide_action_names())
    assert man["actions"]["count"] == 370
    assert man["actions"]["names_sha256"] == __import__("hashlib").sha256("\n".join(wide).encode()).hexdigest()
    o = man["observation"]
    assert o["obs_ver"] == 3 and o["wide"] and o["num_actions"] == 370 and o["rules_x3"]["rules"] == "fever-sanma"
    assert man["rules"]["preset"] == "fever-sanma"
    assert verify(tmp_path / "fever")["ok"]


def test_narrow_models_keep_the_325_action_table_and_inputs(tmp_path):
    """2026-12-31：行動の表を卓の名札から読むようにしても、ふつうのルールの卓では今までと同じ（325 個・同じ sha256・足した入力なし・manifest に足した欄なし）"""
    from mjrl.export_onnx import actions_version, x_inputs

    cfg = cfg_with(*CASES["predict_v2_facts76"])
    m = make(cfg)
    e = cfg.env
    env = mj_py.VecEnv(rules=e.rules, num_tables=1, seed=0, reward=e.reward, overrides=e.overrides())
    assert actions_version(env) == actions_version() and actions_version()["count"] == 325
    assert x_inputs(m) == [] and policy_inputs(m)[-1] == "opp_facts_ext"
    man = export_model(m, cfg, tmp_path / "n", {"checkpoint": "(test)", "update": 0}, rows=20, seed=5)
    assert not {"obs_ver", "wide", "fever_x_sections", "rules_x3"} & set(man["observation"])
    assert man["outputs"][0]["shape"] == ["batch", 325]
