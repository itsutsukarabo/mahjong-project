"""調べの道具の共通部分：モデルの読み込み、最大確率の打牌、分岐（D-099）の結果の値、平均と 95% CI"""

from __future__ import annotations

import json
from pathlib import Path

import mj_py
import numpy as np
import torch

from ..config import from_dict
from ..diagnose import load_any
from ..model import dims_of
from ..rollout import TENSOR_KEYS, forward, to_device

NAMES = mj_py.action_names()
DAHAI = np.array([n.startswith("dahai:") for n in NAMES])
REACH = np.array([n.startswith("reach:") for n in NAMES])
DAHAI0 = NAMES.index("dahai:1m")
REACH0 = NAMES.index("reach:1m")


def load(run: Path, ckpt: Path, device: str = "cpu"):
    """実験の設定・モデル・更新の番号・方策の観測の並び（名前 → (位置, 幅)）"""
    cfg = from_dict(json.loads((Path(run) / "config.json").read_text(encoding="utf-8")))
    e = cfg.env
    probe = mj_py.VecEnv(rules=e.rules, num_tables=1, seed=0, reward=e.reward, overrides=e.overrides())
    layout = {n: (o, d) for n, o, d in probe.policy_layout}
    model, upd = load_any(Path(ckpt), cfg, dims_of(probe))
    model.to(torch.device(device)).eval()
    return cfg, model, upd, layout


def policy(model, b: dict, device: str = "cpu", chunk: int = 256, keep_out: bool = False):
    """行ごとの合法手の確率（softmax）と、keep_out なら forward の出力（行の始まりの位置, 出力）の列"""
    n = len(b["decision_id"])
    if n == 0:
        return np.zeros((0, len(NAMES))), []
    t = to_device(b, TENSOR_KEYS, torch.device("cpu"))
    dev = torch.device(device)
    probs, outs = [], []
    for s in range(0, n, chunk):
        sub = {k: (v[s:s + chunk].to(dev) if v is not None else None) for k, v in t.items()}
        with torch.no_grad():
            o = forward(model, sub, False, critic=False)
        lg = o.logits.float().masked_fill(~torch.as_tensor(b["mask"][s:s + chunk], device=dev), float("-inf"))
        probs.append(torch.softmax(lg, -1).cpu().numpy())
        if keep_out:
            outs.append((s, o))
    return np.concatenate(probs), outs


def tile_index_of_action(a: int) -> int | None:
    """打牌・立直の行動の、牌の番号（37、mj_features::tile_index と同じ並び：赤 5 が ふつうの 5 の前）。ほかの行動は None"""
    if DAHAI[a]:
        return (a - DAHAI0) // 2
    if REACH[a]:
        return (a - REACH0) // 2
    return None


def mean_ci(x) -> list:
    """[平均, 95% CI の下, 上, 数]（場面ごとの値の、場面での CI。nan は除く）"""
    x = np.asarray(x, float)
    x = x[~np.isnan(x)]
    if len(x) < 2:
        return [round(float(x.mean()), 4) if len(x) else None, None, None, len(x)]
    m = x.mean()
    h = 1.96 * x.std(ddof=1) / np.sqrt(len(x))
    return [round(float(m), 4), round(float(m - h), 4), round(float(m + h), 4), len(x)]


def branch_value(f: dict, seat: int, preset, ranker, n: int):
    """分岐の卓の終わり（finished の 1 つ）の、その席の ③ の報酬（局の終わりで半荘が終われば最終の報酬、続けば V(次の局の始まり)）と
    局の後の着順（半荘が終われば局の後の持ち点の順位、続けば着順の予測の期待値）"""
    from ..rank_forecast import rank_marginals
    from ..stage3 import KState, rule_ranks, value

    rec = f.get("kyoku_end")
    if rec is None or rec["game_over"]:
        v = float(f["rewards_normalized"][seat])
        rk = rule_ranks(tuple(int(x) for x in rec["scores_after"][:n]))[seat] + 1 if rec is not None else None
        return v, rk
    ks = KState.from_dict(rec["next"])
    v = float(value(ranker, [ks], [seat], [preset])[0])
    pp, _ = ranker.predict([ks])
    m = rank_marginals(np.asarray(pp), ranker.perm_list, n)[0]
    return v, float((m[seat] * np.arange(1, n + 1)).sum())
