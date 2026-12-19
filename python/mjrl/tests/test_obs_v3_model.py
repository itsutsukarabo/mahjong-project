"""OBS_V3（OBS_V3_DESIGN §J、オーナー 2026-12-19 の案 M1）：版 3 の配列を読むモデル（model.obs_v3）のテスト（D-145）

1. 形が mj-py の obs_x3_dims と合う。x_env_kw・row_keys が版 3 の配列を選ぶ（版 2 の配列は入らない）
2. tile_x3 の行の項は tile_ids3 の牌の番号の打牌・立直の打牌の行動に置かれ、ほかの行動には入らない（−1 の行は捨てる）
3. 版 3 の配列を変えると出力が変わる（つながっている）。学ぶと足した層に勾配が来る
4. 予測の頭（predict_v2：winner・deal_in・deal_in_by・読み）を今と同じ形で持つ（配信の注釈が使う）
"""

from __future__ import annotations

from pathlib import Path

import mj_py
import numpy as np
import pytest
import torch

from mjrl.config import load
from mjrl.model import X3_KEYS, X_KEYS, MjModel, dims_of, obs_x_of, x_env_kw
from mjrl.rollout import TENSOR_KEYS, forward, row_keys, to_device

CONFIGS = Path(__file__).resolve().parents[1] / "configs"

if not hasattr(mj_py.VecEnv, "obs_x3_dims"):
    pytest.skip("mj_py without OBS_V3 (obs_x3_dims)", allow_module_level=True)


def cfg_of(ver: int):
    cfg = load(CONFIGS / "tiny-test.toml")
    for k in ("predict", "cand_head", "cand_v2", "cand_kan", "predict_v2"):
        setattr(cfg.model, k, True)
    cfg.model.opp_fact_width = 76
    cfg.model.obs_v2 = ver == 2
    cfg.model.obs_v3 = ver == 3
    return cfg


def batch(steps: int = 40):
    cfg = cfg_of(3)
    env = mj_py.VecEnv(rules=cfg.env.rules, num_tables=16, seed=9, overrides=cfg.env.overrides(), **x_env_kw(cfg))
    rng = np.random.default_rng(9)
    b = env.observe()
    seen = []
    for _ in range(steps):
        seen.append(b)
        b = env.step(b["decision_id"], np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]]))
    keys = [k for k in seen[0] if isinstance(seen[0][k], np.ndarray) and seen[0][k].ndim >= 1 and len(seen[0][k]) == len(seen[0]["decision_id"])]
    cat = {k: np.concatenate([x[k] for x in seen if len(x["decision_id"])]) for k in keys}
    return env, to_device(cat, TENSOR_KEYS, torch.device("cpu"))


def model(env):
    torch.manual_seed(0)
    return MjModel(cfg_of(3).model, dims_of(env)).eval()


def test_dims_keys_and_env_kw():
    env, t = batch(3)
    d = dims_of(env)
    assert (d.state_x3, d.tile_x3_rows, d.tile_x3_per, d.act_x3_slots, d.act_x3_per) == env.obs_x3_dims
    assert x_env_kw(cfg_of(3)) == {"obs_x": 3} and obs_x_of(cfg_of(3)) == 3
    assert x_env_kw(cfg_of(2)) == {"obs_x": True} and x_env_kw(cfg_of(0)) == {}
    with pytest.raises(NotImplementedError):
        x_env_kw(cfg_of(2), cfg_of(3))
    k3 = row_keys(cfg_of(3))
    assert set(X3_KEYS) <= set(k3) and not ({"state_x", "tile_x", "act_x"} & set(k3))
    assert not (set(X3_KEYS) - set(X_KEYS)) & set(row_keys(cfg_of(2)))
    assert not (set(X3_KEYS) | set(X_KEYS)) & set(row_keys(cfg_of(0)))
    assert set(X3_KEYS) <= set(t) and "state_x" not in t
    with pytest.raises(ValueError):
        c = cfg_of(3)
        c.model.obs_v2 = True
        MjModel(c.model, d)


def test_tile_rows_go_to_their_tile_actions_only():
    env, t = batch()
    m = model(env)
    x = {k: t[k] for k in X3_KEYS}
    with torch.no_grad():
        base = m.x_logits(x)
    ids = t["tile_ids3"].long()
    rows = (ids >= 0).any(1).nonzero().squeeze(-1)
    assert len(rows) > 50
    s = m.cand_slot
    for i in rows[:20].tolist():
        r = int((ids[i] >= 0).nonzero()[0])
        kind = int(ids[i, r])
        y = {k: v.clone() for k, v in x.items()}
        y["tile_x3"][i, r] += 1.0
        with torch.no_grad():
            diff = (m.x_logits(y) - base)[i]
        changed = set(diff.abs().gt(1e-6).nonzero().squeeze(-1).tolist())
        assert changed and changed <= set((s == kind).nonzero().squeeze(-1).tolist()), (i, kind, changed)
    # −1 の行（行がない所）を変えても何も変わらない
    i, r = next((i, int((ids[i] < 0).nonzero()[0])) for i in rows.tolist() if (ids[i] < 0).any())
    y = {k: v.clone() for k, v in x.items()}
    y["tile_x3"][i, r] += 5.0
    with torch.no_grad():
        assert torch.equal(m.x_logits(y), base)


def test_arrays_reach_the_output_and_gradients_flow():
    env, t = batch()
    m = model(env)
    with torch.no_grad():
        a = forward(m, t, False)
    t2 = dict(t)
    t2["state_x3"] = t["state_x3"] + 0.5
    with torch.no_grad():
        b = forward(m, t2, False)
    legal = t["mask"]
    assert not torch.equal(a.logits[legal], b.logits[legal]) and not torch.equal(a.value, b.value)
    m.train()
    out = forward(m, t, False)
    (out.logits.masked_fill(~legal, 0).sum() + out.value.sum()).backward()
    # 立直の打牌の項は、立直できる判断があるときだけ勾配が来る
    reach_legal = bool((legal & m.is_reach).any())
    for name in ("x_state", "x_tile", "x_act", *(("x_tile_riichi",) if reach_legal else ())):
        g = sum(float(p.grad.abs().sum()) for p in getattr(m, name).parameters() if p.grad is not None)
        assert g > 0, name


def test_prediction_heads_keep_their_shape():
    env, t = batch()
    m = model(env)
    with torch.no_grad():
        out = forward(m, t, False)
    assert m.predict2 is not None and out.pred is not None and out.pred.get("v2")
    bb = out.pred["b"]
    n = len(out.pred["rows"])
    assert bb["deal_in_prob"].shape == (n,) and bb["winner_prob"].shape[0] == n
    assert out.hand.shape[1:] == (3, 34, 5) and out.waits.shape[1:] == (3, 34)


def test_training_updates_with_obs_v3_and_recheck(tmp_path):
    """新① の形（1 局戦・stage 1a・stage_name 新①・打ち比べあり）の学習のループが版 3 の配列で回り、足した層が動き、
    保存したモデルを load_any で読んで同じ出力になる（配信・評価が読む口）"""
    import json

    from test_mjrl import run_updates

    from mjrl.diagnose import load_any
    from mjrl.stats import read_jsonl

    cfg = cfg_of(3)
    cfg.reward.stage_name = "新①"
    cfg.recheck.enabled, cfg.recheck.frac, cfg.recheck.reps, cfg.recheck.max_per_step = True, 0.05, 2, 2
    torch.manual_seed(0)
    tr = run_updates(tmp_path / "r", cfg, 3)
    before = {k: v.clone() for k, v in MjModel(cfg.model, tr.model.dims).state_dict().items() if k.startswith("x_")}
    sd = tr.model.state_dict()
    assert any(not torch.equal(sd[k], v) for k, v in before.items() if k in sd)
    st = read_jsonl(tmp_path / "r" / "stats.jsonl")
    assert len(st) == 3 and all(np.isfinite(r["train"]["loss_total"]) for r in st)
    assert all(r["stage"] == "1a" and r["stage_name"] == "新①" for r in st)
    ck = sorted((tmp_path / "r" / "ckpt").glob("*.pt"))
    assert ck
    d = torch.load(ck[-1], map_location="cpu", weights_only=False)
    assert d["stage_name"] == "新①" and d["stage"] == "1a" and d["config"]["model"]["obs_v3"] is True
    env, t = batch(10)
    m, _ = load_any(ck[-1], cfg, dims_of(env))
    assert m.obs_v3
    tr.model.cpu().eval()
    with torch.no_grad():
        a = forward(m, t, False)
        b = forward(tr.model, t, False)
    legal = t["mask"]
    assert torch.allclose(a.logits[legal], b.logits[legal]) and json.dumps(x_env_kw(m)) == '{"obs_x": 3}'


# ---- 打点の区分の頭（win_class、OBS_V2 §4 と同じ形。版 3 のモデルも持つ、オーナー 2026-12-19）


def test_win_class_head_learns_only_its_own_weights():
    """版 2 と同じ：段 B の入力を止めた別のネットワーク。損失の勾配は頭の重みにだけ入る（幹・段 A・b_out・版 3 の層・行動の埋め込みには入らない）"""
    from mjrl.predict_v2 import WIN_CLASSES, predict_losses_v2

    env, t = batch()
    m = model(env).train()
    assert m.predict2.win_class is not None
    pred = forward(m, t, False, critic=False).pred
    rows = pred["rows"]
    assert pred["b"]["win_class"].shape == (len(rows), 3, WIN_CLASSES)
    n = len(t["policy"])
    t = dict(t)
    first = torch.full((n,), -1, dtype=torch.long)
    for j in range(len(rows) - 1, -1, -1):
        first[rows[j]] = pred["acts"][j]
    t["action"] = first
    t["outcome_ok"] = torch.ones(n, dtype=torch.bool)
    t["win_class_rel"] = torch.randint(-1, WIN_CLASSES, (n, 3), generator=torch.Generator().manual_seed(3))
    loss = predict_losses_v2(pred, t, 3, keys=("win_class",))["win_class"]
    assert torch.isfinite(loss) and loss > 0
    m.zero_grad()
    loss.backward()
    got = {k for k, p in m.named_parameters() if p.grad is not None and p.grad.abs().sum() > 0}
    assert got and all(k.startswith("predict2.win_class.") for k in got), sorted(got)


def test_single_kyoku_outcomes_carry_win_class():
    """新① は 1 局戦。終わった対局の答え（Collector._single_outcomes）に局の記録の win_class が付き、和了した席（stats の hora）と合う。
    判断した席から見た相対の席に直した答え（_labels_for）でも、和了した人の所だけ 0〜5、和了した人がいなければ全部 −1
    （足す前は 1 局戦の答えが全部 −1 で、頭が学ばなかった）。席 1・2 は RuleBot（和了のある局を作るため）"""
    from mjrl.rollout import Collector

    seed, games = 21, 96
    sched = [(g, int(mj_py.game_seed(seed, g)), [False, True, True]) for g in range(games)]
    cfg = cfg_of(3)
    env = mj_py.VecEnv(rules=cfg.env.rules, num_tables=16, seed=seed, threads=1, overrides="[table]\nlength = 'single'", schedule=sched)
    c = Collector.__new__(Collector)
    c.num_players, c.game_outcome = 3, {}
    rng = np.random.default_rng(seed)
    fins = []
    b = env.observe()
    while not env.is_done:
        b = env.step(b["decision_id"], np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]]))
        fin = [f for f in b["finished"] if f.get("branch") is None]
        c._single_outcomes(fin, b["kyoku_ends"])
        fins += fin
    assert len(fins) == games and len(c.game_outcome) == games
    won = 0
    for f in fins:
        o = c.game_outcome[int(f["game_id"])]
        hora = [s for s in range(3) if f["stats"]["hora"][s] > 0]
        assert len(o) == 5 and o[4] is not None
        assert [s for s in range(3) if o[4][s] >= 0] == hora and all(-1 <= x <= 5 for x in o[4])
        won += bool(hora)
    assert won >= 10, won
    gid = np.array([int(f["game_id"]) for f in fins for _ in range(3)])
    seat = np.array([s for _ in fins for s in range(3)])
    lab = c._labels_for(gid, seat)
    for i in range(len(gid)):
        wc = c.game_outcome[int(gid[i])][4]
        assert lab["win_class_rel"][i].tolist() == [wc[(seat[i] + o) % 3] for o in range(3)]
        w = int(lab["winner_rel"][i])
        assert (w == 3) == all(x == -1 for x in lab["win_class_rel"][i]) and (w == 3 or lab["win_class_rel"][i][w] >= 0)


def test_training_records_win_class_loss(tmp_path):
    """新① の形の学習のループで、ためた行に打点の区分の答えの欄が付き、局が終わった行があれば頭の損失が stats に出る"""
    from test_mjrl import run_updates

    from mjrl.stats import read_jsonl

    cfg = cfg_of(3)
    cfg.reward.stage_name = "新①"
    cfg.predict_loss.outcome_every = 1
    cfg.ppo.steps_per_update = 96  # 1 局戦の局が終わるまで回す（tiny-test の 16 では 2 更新で終わった局がない）
    torch.manual_seed(0)
    tr = run_updates(tmp_path / "r", cfg, 2)
    pr = tr.collector.pred_ready
    assert pr is not None and pr["win_class_rel"].shape == (len(pr["outcome_ok"]), 3)
    assert all(len(o) == 5 and o[4] is not None for o in tr.collector.game_outcome.values())
    st = read_jsonl(tmp_path / "r" / "stats.jsonl")
    assert all(np.isfinite(r["train"]["loss_total"]) for r in st)


def test_predict_monitor_gives_win_class_metrics(monkeypatch):
    """予測の見張り（predict_monitor）が版 3 のモデルで回り、打点の区分の値（対数損失・基準・区分ごとの ECE）を出す。
    学ぶ前のモデルどうしではほぼ和了がないので、このテストの中だけ席 1・2 を RuleBot にする（見張りが読むのは席 0 の判断の行）"""
    import types

    from mjrl import predict_monitor as pm
    from mjrl.config import from_dict

    real = mj_py.VecEnv

    def vec_env(**kw):
        kw["schedule"] = [(g, s_, [False, True, True]) for g, s_, _ in kw["schedule"]]
        return real(**kw)

    monkeypatch.setattr(pm, "mj_py", types.SimpleNamespace(VecEnv=vec_env, game_seed=mj_py.game_seed))
    d = cfg_of(3).to_dict()
    d["env"]["length"] = "hanchan"
    d["reward"]["stage"] = "3"
    cfg = from_dict(d)
    e = cfg.env
    probe = real(rules=e.rules, num_tables=1, seed=0, reward=e.reward, overrides=e.overrides(), **x_env_kw(cfg))
    torch.manual_seed(0)
    m = MjModel(cfg.model, dims_of(probe)).eval()
    R = pm.collect(m, m, cfg, 2, 5, "sample", torch.device("cpu"), None, frac=1.0)
    assert len(R["win_class"]) > 0 and {x["rel"] for x in R["win_class"]} <= {0, 1, 2}
    a = pm.summarize(R)
    assert a["win_class_rows"] == len(R["win_class"])
    for k in ("win_class_logloss", "win_class_logloss_base", "win_class_logloss_gain", "win_class_baiman_plus_rate"):
        assert np.isfinite(a[k]), k
    assert any(k.startswith("win_class_ece_") for k in a)
