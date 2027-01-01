"""CURRICULUM_V2 §17.8.16（オーナー 2026-12-24）：delta の割り方を直した時に、方策の項（pred_policy2）の最初の Linear の
delta_log の列（入力の 1 + (n+1) から n 列。3 人なら列 5〜7）を、学習の重み・Adam（exp_avg・exp_avg_sq）・EMA の 3 つとも 0 にする。
ほかの重み・Adam・EMA・プール・乱数・記録はそのまま（チェックポイントの中身の、その列だけを書き替える）。

  python -m mjrl.delta_fix --ckpt runs/fever1/ckpt/u0000083.pt --out <新しいファイル>

元のファイルは書き替えない（--out に書く）。価値の頭は段 B の予測を読まないので触らない（model.py の value_head は h と critic だけ）
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import torch

KEY = "pred_policy2.0.weight"


def delta_cols(n: int) -> slice:
    """pred_policy2 の入力の並び：放銃 1・和了する人 n+1・delta_log n・山の残り 2（model.py predict_terms_v2）"""
    s = 1 + (n + 1)
    return slice(s, s + n)


def zero_delta_cols(state: dict, param_names: list[str], n: int = 3) -> dict:
    """チェックポイントの中身 state を書き替える。書き替えた所と、書き替える前の大きさを返す"""
    cols = delta_cols(n)
    w = state["model"][KEY]
    if w.shape[1] != 1 + (n + 1) + n + 2:
        raise ValueError(f"{KEY} has {w.shape[1]} inputs, expected {1 + (n + 1) + n + 2}")
    info = {"cols": [cols.start, cols.stop - 1], "model_abs_mean_before": float(w[:, cols].abs().mean())}
    w[:, cols] = 0
    opt = state["optimizer"]
    if len(opt["param_groups"]) != 1 or len(opt["param_groups"][0]["params"]) != len(param_names):
        raise ValueError("optimizer is not the single group of model.parameters()")
    # Adam の state の番号（学習の optimizer は model.parameters() の順の 1 組。train.build_optimizer）
    i = opt["param_groups"][0]["params"][param_names.index(KEY)]
    st = opt["state"][i]
    for k in ("exp_avg", "exp_avg_sq"):
        if tuple(st[k].shape) != tuple(w.shape):
            raise ValueError(f"Adam {k} of param {i} has shape {tuple(st[k].shape)}, expected {tuple(w.shape)}")
        info[f"{k}_abs_mean_before"] = float(st[k][:, cols].abs().mean())
        st[k][:, cols] = 0
    if state.get("ema") is not None:
        e = state["ema"][KEY]
        info["ema_abs_mean_before"] = float(e[:, cols].abs().mean())
        e[:, cols] = 0
    return info


def main() -> None:
    import mj_py

    from .config import from_dict
    from .model import MjModel, dims_of

    ap = argparse.ArgumentParser()
    ap.add_argument("--ckpt", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    out = Path(a.out)
    if out.exists():
        raise SystemExit(f"{out} exists")
    s = torch.load(a.ckpt, map_location="cpu", weights_only=False)
    cfg = from_dict(s["config"])
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    m = MjModel(cfg.model, dims_of(probe), source=f"config of {a.ckpt}")
    names = [k for k, _ in m.named_parameters()]
    info = zero_delta_cols(s, names, int(cfg.model.predict_players))
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.name + ".tmp")
    torch.save(s, tmp)
    tmp.replace(out)
    print(json.dumps({"ckpt": a.ckpt, "out": str(out), "update": s["update"], **info}, ensure_ascii=False))


if __name__ == "__main__":
    main()
