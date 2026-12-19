"""放銃の打点（翻の段）の答え（CURRICULUM_V2 §9.2、オーナー 2026-12-19）：mj-py の `VecEnv(label_han_step=True)` の `label_han_step`

- 形：行 × 3（相対の席 1〜3）× 37（牌の番号、赤を区別）の int8。−1 は答えなし、0 は当たらない、1〜9 は翻の段。立てないときはキーを出さない
- (1) 漏れ：答えは入力に入らない。答えを立てても立てなくても、ほかの全部の欄が 1 ビットも同じ（天鳳三麻・雀魂三麻、版 3 の配列も）
- (2) 本物の値：選んだ打牌で本当にロンされた行で、答えの段が牌譜の和了の翻・区分から出した段と同じ（裏ドラ・一発・河底を含む本物の和了）
- (3) 前の絞り（`ron_kinds_by` で当たらない所は呼ばない）と、全部の所で `deal_in_by` を呼んだもの（`debug_han_step_full`）が同じ
- (4) D-147：天鳳三麻・雀魂三麻の今の版の policy・events・mask は (1) の中で同じことを見る（答えを立てない今の道は何も変えていない）
大きい数は MJ_FULL=1 のとき
"""

from __future__ import annotations

import json
import os

import mj_py
import numpy as np
import pytest

FULL = os.environ.get("MJ_FULL") == "1"
NT = 37


def tile_names() -> list[str]:
    """牌の番号（37、赤を区別）→ 名前。打牌の行動（ツモ切りでない方）の並びが牌の番号の順"""
    return [x.split(":")[1] for x in mj_py.action_names() if x.startswith("dahai:") and not x.endswith("tsumogiri")]


def act_tile() -> np.ndarray:
    """行動の番号 → 打牌・立直の宣言牌なら牌の番号（0〜36）、ほかは −1"""
    names = tile_names()
    out = np.full(len(mj_py.action_names()), -1, np.int64)
    for i, x in enumerate(mj_py.action_names()):
        p = x.split(":")
        if p[0] in ("dahai", "reach"):
            out[i] = names.index(p[1])
    assert len(names) == NT
    return out


def step_of(han: int, limit: str) -> int:
    """翻の段（mj-core の han_step_of と同じ表。牌譜の和了の翻と区分から）"""
    return {"mangan": 5, "haneman": 6, "baiman": 7, "sanbaiman": 8, "yakuman": 9, "kazoe_yakuman": 9}.get(limit, min(max(han, 1), 4))


def play(steps: int, seed: int, rules: str = "tenhou-sanma", length: str = "single", **kw):
    env = mj_py.VecEnv(rules=rules, num_tables=8, seed=seed, threads=1, overrides=f"[table]\nlength = '{length}'", **kw)
    rng = np.random.default_rng(seed)
    out = []
    b = env.observe()
    for _ in range(steps):
        acts = np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]])
        out.append((b, acts))
        b = env.step(b["decision_id"], acts)
    return out


def test_shape_values_and_only_when_asked():
    plain = play(5, 1)
    assert all("label_han_step" not in b and "debug_han_step_full" not in b for b, _ in plain)
    at = act_tile()
    seen = {"rows": 0, "discard_rows": 0, "hit": 0}
    for b, _ in play(60, 1, label_han_step=True):
        y = b["label_han_step"]
        assert y.dtype == np.int8 and y.shape == (len(b["decision_id"]), 3, NT)
        assert y.min() >= -1 and y.max() <= 9
        # 三麻：3 つ目の相手はいない
        assert (y[:, 2] == -1).all()
        for i, m in enumerate(b["mask"]):
            want = np.zeros(NT, bool)
            want[at[np.nonzero(m)[0]][at[np.nonzero(m)[0]] >= 0]] = True
            # 答えのある所 ＝ 選択肢にある打牌・立直の宣言牌の牌（2 人の相手とも）
            assert ((y[i, :2] >= 0) == want[None, :]).all()
            seen["rows"] += 1
            seen["discard_rows"] += int(want.any())
            seen["hit"] += int((y[i, :2] > 0).any())
    assert seen["discard_rows"] > 100


@pytest.mark.parametrize("rules", ["tenhou-sanma", "mjsoul-sanma"])
def test_inputs_identical_with_or_without_label(rules):
    """(1)・(4)：答えを立てても、ほかの全部の欄（policy・events・mask・版 3 の配列・候補の特徴・ほかの答え）が 1 ビットも同じ"""
    steps = 120 if FULL else 40
    a = play(steps, 7, rules=rules, length="hanchan", obs_x=3)
    b = play(steps, 7, rules=rules, length="hanchan", obs_x=3, label_han_step=True)
    for (x, ax), (y, ay) in zip(a, b):
        assert (ax == ay).all()
        assert set(y) - set(x) == {"label_han_step"}
        for k, v in x.items():
            if isinstance(v, np.ndarray):
                assert v.dtype == y[k].dtype and v.shape == y[k].shape and v.tobytes() == y[k].tobytes(), k
            elif k != "finished":
                assert v == y[k], k


def test_prefilter_matches_full():
    """(3)：ron_kinds_by で前に絞った答えと、全部の所で deal_in_by を呼んだ答えが同じ（RuleBot の相手で聴牌の場面を増やす）"""
    games = 120 if FULL else 30
    sched = [(g, int(mj_py.game_seed(11, g)), [False, True, True]) for g in range(games)]
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=8, seed=11, threads=1, overrides="[table]\nlength = 'single'", schedule=sched,
                       label_han_step=True, debug_obs=True)
    rng = np.random.default_rng(11)
    hits = 0
    b = env.observe()
    while not env.is_done:
        assert b["label_han_step"].tobytes() == b["debug_han_step_full"].tobytes()
        hits += int((b["label_han_step"] > 0).sum())
        acts = np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]])
        b = env.step(b["decision_id"], acts)
    assert hits > 20


def test_label_matches_real_ron():
    """(2)：自分（席 0、でたらめに打つ）が切った牌に RuleBot がロンした所で、答えの段 ＝ 牌譜の和了の翻・区分の段。
    裏ドラ・一発・河底を含む本物の和了で確かめる（立直のある和了を数える）"""
    games = 400 if FULL else 120
    seed = 13
    sched = [(g, int(mj_py.game_seed(seed, g)), [False, True, True]) for g in range(games)]
    env = mj_py.VecEnv(rules="tenhou-sanma", num_tables=16, seed=seed, threads=1, record_logs=True, overrides="[table]\nlength = 'single'",
                       schedule=sched, label_han_step=True)
    names = tile_names()
    at = act_tile()
    rng = np.random.default_rng(seed)
    # (対局, 局, 席) → [(出来事の番号, 切った牌の番号, 答え 3 × 37)]
    rows: dict[tuple, list] = {}
    fins = []
    b = env.observe()
    while not env.is_done:
        acts = np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]])
        for i, a in enumerate(acts):
            if at[a] >= 0:
                key = (int(b["game_id"][i]), int(b["kyoku_idx"][i]), int(b["seat"][i]))
                rows.setdefault(key, []).append((int(b["event_idx"][i]), int(at[a]), b["label_han_step"][i].copy()))
        b = env.step(b["decision_id"], acts)
        fins += b["finished"]
    checked = {"ron": 0, "ura": 0, "riichi": 0}
    for f in fins:
        evs = [json.loads(x) for x in f["log_jsonl"].splitlines()]
        gid = int(evs[0]["game_id"].rsplit("-", 1)[1])
        for j, e in enumerate(evs):
            if e["type"] != "hora" or e.get("target", -1) < 0 or e["target"] == e["actor"] or e["target"] != 0:
                continue
            # 打牌へのロン（すぐ前の出来事がその打牌。ダブロンの 2 人目は 1 人目の和了の後なので除く。槍槓・北へのロンは打牌の答えでない）
            d = evs[j - 1]
            if d["type"] != "dahai" or d["actor"] != 0 or d["pai"] != e["pai"]:
                continue
            cand = [r for r in rows.get((gid, e["kyoku_idx"], 0), []) if r[0] < d["event_idx"]]
            assert cand, (gid, e["kyoku_idx"])
            ev_idx, ti, y = cand[-1]
            assert names[ti] == e["pai"], (names[ti], e["pai"])
            rel = (e["actor"] - 0) % 3 - 1
            assert int(y[rel, ti]) == step_of(e["han"], e["limit"]), (gid, e["kyoku_idx"], e["yaku"], y[rel, ti])
            checked["ron"] += 1
            checked["ura"] += int(any(x["id"] == "ura" for x in e["yaku"]))
            checked["riichi"] += int(any(x["id"] == "riichi" for x in e["yaku"]))
    print("checked", checked)
    assert checked["ron"] >= 20, checked
    assert checked["riichi"] >= 5, checked


# ---- 頭（model.han_step_head、mjrl.predict_v2）


def _cfg(head: bool = True):
    from pathlib import Path

    from mjrl.config import load

    cfg = load(Path(__file__).resolve().parents[1] / "configs" / "tiny-test.toml")
    for k in ("predict", "cand_head", "cand_v2", "cand_kan", "predict_v2"):
        setattr(cfg.model, k, True)
    cfg.model.opp_fact_width = 76
    cfg.model.obs_v3 = True
    cfg.model.han_step_head = head
    return cfg


def _batch(cfg, steps: int = 30):
    import torch

    from mjrl.model import x_env_kw
    from mjrl.rollout import row_keys, to_device

    env = mj_py.VecEnv(rules=cfg.env.rules, num_tables=16, seed=9, overrides=cfg.env.overrides(), **x_env_kw(cfg), label_han_step=True)
    rng = np.random.default_rng(9)
    seen = []
    b = env.observe()
    for _ in range(steps):
        seen.append(b)
        b = env.step(b["decision_id"], np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]]))
    keys = [k for k in seen[0] if isinstance(seen[0][k], np.ndarray) and seen[0][k].ndim >= 1 and len(seen[0][k]) == len(seen[0]["decision_id"])]
    cat = {k: np.concatenate([x[k] for x in seen if len(x["decision_id"])]) for k in keys}
    return env, to_device(cat, row_keys(cfg), torch.device("cpu"))


def test_head_shape_detached_and_policy_unchanged():
    """頭の出力は（候補 × 相手 2 × 10）。損失の勾配は頭だけに来て、幹・段 A・方策の頭には来ない。頭を持つモデルと持たないモデルで
    同じ重みなら方策・価値・ほかの予測が同じ（方策に使わない）。答えを書き換えても出力が同じ（答えは入力でない）"""
    import torch

    from mjrl.model import MjModel, dims_of
    from mjrl.predict_v2 import predict_losses_v2
    from mjrl.rollout import forward, row_keys

    cfg = _cfg()
    assert "label_han_step" in row_keys(cfg) and "label_han_step" not in row_keys(_cfg(False))
    env, t = _batch(cfg)
    torch.manual_seed(0)
    m = MjModel(cfg.model, dims_of(env))
    base = MjModel(_cfg(False).model, dims_of(env))
    missing, unexpected = base.load_state_dict(m.state_dict(), strict=False)
    assert not missing and unexpected and all(k.startswith("predict2.han_step.") for k in unexpected)
    m.eval(), base.eval()
    with torch.no_grad():
        # 比べる 3 つは同じ計算の道（勾配を取らない）で。勾配を取る道とは注意の計算の道が違い、丸めで 1e-7 ほど違う
        out = forward(m, t, False)
        o2 = forward(base, t, False)
        t2 = dict(t, label_han_step=torch.randint(-1, 10, t["label_han_step"].shape, dtype=torch.int8))
        o3 = forward(m, t2, False)
    legal = t["mask"]
    assert torch.equal(out.logits[legal], o2.logits[legal]) and torch.equal(out.value, o2.value)
    assert torch.equal(out.pred["b"]["deal_in_prob"], o2.pred["b"]["deal_in_prob"])
    hs = out.pred["b"]["han_step"]
    assert hs.shape == (len(out.pred["rows"]), 2, 10)
    assert torch.equal(hs, o3.pred["b"]["han_step"])
    out = forward(m, t, False)
    loss = predict_losses_v2(out.pred, t, 3, keys=("han_step",))["han_step"]
    m.zero_grad()
    loss.backward()
    grads = {k: p.grad for k, p in m.named_parameters()}
    assert all(g is not None and g.abs().sum() > 0 for k, g in grads.items() if k.startswith("predict2.han_step.") and k.endswith("weight"))
    assert all(g is None or g.abs().sum() == 0 for k, g in grads.items() if not k.startswith("predict2.han_step."))


def test_head_needs_predict_v2():
    from mjrl.model import MjModel, dims_of

    cfg = _cfg()
    cfg.model.predict_v2 = False
    env = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, overrides=cfg.env.overrides(), obs_x=3)
    with pytest.raises(ValueError, match="han_step_head needs predict_v2"):
        MjModel(cfg.model, dims_of(env))


def test_training_records_the_measure(tmp_path):
    """新① の形の学習のループで、stats の train に predict_han_step（Brier・基準・較正・当たったときの区分）と頭の損失が書かれる"""
    from test_mjrl import run_updates

    from mjrl.stats import read_jsonl

    cfg = _cfg()
    cfg.reward.stage_name = "新①"
    import torch

    torch.manual_seed(0)
    run_updates(tmp_path / "r", cfg, 2)
    st = read_jsonl(tmp_path / "r" / "stats.jsonl")
    assert len(st) == 2
    for r in st:
        h = r["train"]["predict_han_step"]
        assert h["n"] > 100 and 0 <= h["brier"] <= 2 and 0 <= h["brier_base"] <= 1
        assert abs(sum(h["freq"]) - 1) < 1e-6 and abs(sum(h["pred_mean"]) - 1) < 1e-4 and len(h["hit_calib"]) == 10
        assert sum(c[0] for c in h["hit_calib"]) == h["n"]
        assert np.isfinite(r["train"]["loss_predict_han_step"])
