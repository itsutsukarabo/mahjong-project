"""OBS_V2（観測の新しい版、OBS_V2_PLAN §7 の 1・2・6、§8 の 4）：足した配列を読むモデル（model.obs_v2）のテスト（D-145）

1. 足した層は 0 で始めるので、今のモデルの重みを入れた直後の出力（方策の logits・価値・予測）は今のモデルと同じ
2. 学ぶと足した層の重みが動き、出力が変わる（配列がつながっている）
3. 学習の行・recheck の行の欄に足した配列が入るのは obs_v2 のときだけ（今までの設定の行の欄は変わらない）
"""

from __future__ import annotations

import copy
from pathlib import Path

import mj_py
import numpy as np
import torch

from mjrl.config import load
from mjrl.model import X_KEYS, MjModel, act_x_tables, dims_of
from mjrl.rollout import TENSOR_KEYS, forward, recheck_keys, row_keys, to_device

CONFIGS = Path(__file__).resolve().parents[1] / "configs"


def cfg_of(obs_v2: bool):
    cfg = load(CONFIGS / "tiny-test.toml")
    for k in ("predict", "cand_head", "cand_v2", "cand_kan", "predict_v2"):
        setattr(cfg.model, k, True)
    cfg.model.opp_fact_width = 76
    cfg.model.obs_v2 = obs_v2
    return cfg


def batch(steps: int = 40):
    cfg = cfg_of(True)
    env = mj_py.VecEnv(rules=cfg.env.rules, num_tables=16, seed=9, overrides=cfg.env.overrides(), obs_x=True)
    rng = np.random.default_rng(9)
    b = env.observe()
    seen = []
    for _ in range(steps):
        seen.append(b)
        b = env.step(b["decision_id"], np.array([int(rng.choice(np.nonzero(x)[0])) for x in b["mask"]]))
    keys = [k for k in seen[0] if isinstance(seen[0][k], np.ndarray) and seen[0][k].ndim >= 1 and len(seen[0][k]) == len(seen[0]["decision_id"])]
    cat = {k: np.concatenate([x[k] for x in seen if len(x["decision_id"])]) for k in keys}
    return env, to_device(cat, TENSOR_KEYS, torch.device("cpu"))


def models(env):
    torch.manual_seed(0)
    old = MjModel(cfg_of(False).model, dims_of(env))
    with torch.no_grad():
        for p in old.parameters():
            p.add_(torch.randn_like(p) * 0.05)
    new = MjModel(cfg_of(True).model, dims_of(env))
    missing, unexpected = new.load_state_dict(old.state_dict(), strict=False)
    assert not unexpected
    assert missing and all(k.startswith(("x_state.", "x_event.", "x_tile.", "x_tile_riichi.", "x_act.", "predict2.win_class.")) for k in missing), missing
    return old.eval(), new.eval()


def test_dims_and_tables_match_mj_py():
    env, t = batch(3)
    d = dims_of(env)
    assert (d.state_x, d.tile_x_tiles, d.tile_x_per, d.act_x_slots, d.act_x_per) == env.obs_x_dims
    slot, is_pass = act_x_tables()
    names = mj_py.action_names()
    assert names[int(np.nonzero(is_pass)[0][0])] == "pass" and is_pass.sum() == 1
    assert slot[names.index("ron")] == 0 and slot[names.index("tsumo")] == 1 and slot[names.index("kyushu")] == 11
    assert slot[names.index("pon:5pr,5pr")] == 6 and slot[names.index("pon:5pr,5p")] == 5 and slot[names.index("pon:5p,5p")] == 4


def test_new_layers_start_at_zero_so_outputs_are_unchanged():
    env, t = batch()
    old, new = models(env)
    with torch.no_grad():
        a = forward(old, t, False)
        b = forward(new, t, False)
    assert len(t["policy"]) > 200
    legal = t["mask"]
    assert torch.equal(a.logits[legal], b.logits[legal])
    assert torch.equal(a.value, b.value)
    for k in ("deal_in_prob", "winner_prob", "delta"):
        assert torch.equal(a.pred["b"][k], b.pred["b"][k]), k


def test_new_layers_learn_and_change_the_policy():
    env, t = batch()
    _, new = models(env)
    before = copy.deepcopy(new.state_dict())
    new.train()
    opt = torch.optim.Adam(new.parameters(), lr=1e-2)
    for _ in range(3):
        out = forward(new, t, False)
        # 合法手の logits を決まった乱数の重みで動かす（どの欄にも勾配が届けばよい）
        g = torch.Generator().manual_seed(1)
        w = torch.randn(out.logits.shape, generator=g)
        loss = (out.logits.masked_fill(~t["mask"], 0) * w).sum() / len(w)
        opt.zero_grad()
        loss.backward()
        opt.step()
    sd = new.state_dict()
    for name in ("x_state.2.weight", "x_event.weight", "x_tile.2.weight", "x_act.2.weight"):
        assert not torch.equal(before[name], sd[name]), name


def test_row_keys_have_the_new_arrays_only_for_obs_v2():
    assert not set(X_KEYS) & set(row_keys(cfg_of(False)))
    assert set(X_KEYS) <= set(row_keys(cfg_of(True)))
    # recheck の行も学習の行と同じ一覧から作る（手順 ⓪ の誤り 9 の決まり）
    assert set(X_KEYS) <= set(recheck_keys(cfg_of(True)))


def test_x_logits_go_to_the_right_actions():
    """tile_x の項は打牌・立直の打牌の候補の牌の行動にだけ、立直の項は立直の打牌にだけ、act_x の項は枠の行動にだけ入る"""
    env, t = batch(3)
    _, new = models(env)
    names = mj_py.action_names()
    with torch.no_grad():
        new.x_tile_riichi[-1].bias.fill_(1.0)
        new.x_act[-1].bias.fill_(2.0)
    p = env.obs_x_dims[2]
    tile_x = torch.zeros(1, 37, p)
    tile_x[0, 0, 0] = 1.0  # 1m だけ候補
    act_x = torch.zeros(1, 12, env.obs_x_dims[4])
    act_x[0, 0, 0] = 1.0  # ロンの枠だけある
    act_x[0, 3, 0] = 1.0  # 鳴けるときの見送りの枠
    with torch.no_grad():
        out = new.x_logits({"tile_x": tile_x, "act_x": act_x})[0]
    got = {names[i]: float(v) for i, v in enumerate(out) if v != 0}
    assert got == {"reach:1m": 1.0, "reach:1m:tsumogiri": 1.0, "ron": 2.0, "pass": 2.0}, got


def test_win_class_head_learns_only_its_own_weights():
    """OBS_V2 §4：打点の区分の頭は、段 B の入力を止めた別のネットワーク。損失の勾配は頭の重みにだけ入る（幹・段 A・b_out・行動の埋め込みには入らない）"""
    from mjrl.predict_v2 import WIN_CLASSES, predict_losses_v2

    env, t = batch()
    _, new = models(env)
    new.train()
    out = forward(new, t, False, critic=False)
    pred = out.pred
    assert pred["b"]["win_class"].shape == (len(pred["rows"]), 3, WIN_CLASSES)
    rows = pred["rows"]
    n = len(t["policy"])
    t = dict(t)
    # 選んだ行動 ＝ 各行の最初の候補、答えは決まった乱数（和了した人 0〜2 か −1）
    first = torch.full((n,), -1, dtype=torch.long)
    for j in range(len(rows) - 1, -1, -1):
        first[rows[j]] = pred["acts"][j]
    t["action"] = first
    t["outcome_ok"] = torch.ones(n, dtype=torch.bool)
    g = torch.Generator().manual_seed(3)
    t["win_class_rel"] = torch.randint(-1, WIN_CLASSES, (n, 3), generator=g)
    loss = predict_losses_v2(pred, t, 3, keys=("win_class",))["win_class"]
    assert torch.isfinite(loss) and loss > 0
    new.zero_grad()
    loss.backward()
    got = {k for k, p in new.named_parameters() if p.grad is not None and p.grad.abs().sum() > 0}
    assert got and all(k.startswith("predict2.win_class.") for k in got), sorted(got)


def test_win_class_labels_are_relative_seats():
    """局の記録の win_class（絶対の席）を、判断した席から見た相対の席に直す（rollout の答え）"""
    from mjrl.rollout import Collector

    c = Collector.__new__(Collector)
    c.num_players = 3
    c.game_outcome = {7: (1, [-8000, 8000, 0], None, None, [-1, 2, -1]), 8: (-1, [0, 0, 0], None, None)}
    lab = c._labels_for(np.array([7, 7, 8]), np.array([0, 1, 2]))
    assert lab["win_class_rel"].tolist() == [[-1, 2, -1], [2, -1, -1], [-1, -1, -1]]


def test_win_class_metrics_compare_with_base_rate():
    from mjrl.predict_monitor import win_class_metrics

    y = np.array([0] * 60 + [1] * 25 + [2] * 10 + [3] * 4 + [5] * 1)
    base = np.tile(np.bincount(y, minlength=6) / len(y), (len(y), 1))
    m0 = win_class_metrics(base, y)
    assert abs(m0["win_class_logloss_gain"]) < 1e-9
    assert abs(m0["win_class_baiman_plus_logloss"] - m0["win_class_baiman_plus_logloss_base"]) < 1e-9
    good = np.full((len(y), 6), 0.01)
    good[np.arange(len(y)), y] = 0.95
    m1 = win_class_metrics(good / good.sum(1, keepdims=True), y)
    assert m1["win_class_logloss_gain"] > 0.5 and m1["win_class_baiman_plus_rate"] == 0.05


def test_training_updates_with_obs_v2_and_recheck(tmp_path):
    """学習のループ（③ の半荘・recheck あり）が足した配列で回り、足した層が 0 から動き、ためた行に打点の区分の答えが付く"""
    from test_mjrl import run_updates
    from test_policy3 import cfg_s3

    from mjrl.stats import read_jsonl

    cfg = cfg_s3(False)
    cfg.model.obs_v2 = True
    cfg.recheck.enabled, cfg.recheck.frac, cfg.recheck.reps, cfg.recheck.max_per_step = True, 0.05, 2, 2
    cfg.predict_loss.outcome_every = 1
    tr = run_updates(tmp_path / "r", cfg, 4)
    sd = tr.model.state_dict()
    assert float(sd["x_tile.2.weight"].abs().sum()) > 0 and float(sd["x_state.2.weight"].abs().sum()) > 0
    st = read_jsonl(tmp_path / "r" / "stats.jsonl")
    assert len(st) == 4 and all(np.isfinite(r["train"]["loss_total"]) for r in st)
    # 小さな設定の 4 更新では和了がほとんどない（損失そのものは test_win_class_head_learns_only_its_own_weights で見る）。
    # ためた終わった局の行に、打点の区分の答えが付いていること
    pr = tr.collector.pred_ready
    assert pr is not None and pr["win_class_rel"].shape == (len(pr["outcome_ok"]), 3)


def test_f16_inputs_keep_the_zero_start_and_stay_close_once_layers_move():
    """オーナー 2026-12-14 の (a)：tile_x・act_x を f16 で持っても、足した層を 0 で始めたときの出力は今のモデルと 1 ビットも同じ（§7.2）。
    足した層の重みが 0 でなくなっても、f16 と f32 の入力での logits の差は小さい（値の丸めは相対 2^-11 以内、test_obs_x）"""
    env, t = batch()
    assert t["tile_x"].dtype == torch.float16 and t["act_x"].dtype == torch.float16
    t32 = {**t, "tile_x": t["tile_x"].float(), "act_x": t["act_x"].float()}
    old, new = models(env)
    legal = t["mask"]
    with torch.no_grad():
        a = forward(old, t, False)
        b = forward(new, t, False)
        c = forward(new, t32, False)
    assert torch.equal(a.logits[legal], b.logits[legal]) and torch.equal(b.logits[legal], c.logits[legal])
    assert torch.equal(a.value, b.value)
    with torch.no_grad():
        for n, p in new.named_parameters():
            if n.startswith(("x_tile.", "x_tile_riichi.", "x_act.")):
                p.add_(torch.randn_like(p) * 0.05)
        b = forward(new, t, False)
        c = forward(new, t32, False)
    moved = (b.logits[legal] - a.logits[legal]).abs().max()
    diff = (b.logits[legal] - c.logits[legal]).abs().max()
    assert moved > 1e-3 and diff < 1e-3 * max(1.0, float(moved)), (float(moved), float(diff))
