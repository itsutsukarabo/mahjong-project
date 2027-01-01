"""s3b の出発点を作る（2026-12-11、オーナーの判断）：③ のチェックポイント（u560）の重みに、候補ごとの項 pred_policy3（最後の層は 0）と、
着順の予測の仕組みの写し（チェックポイントの stage3 の版）を足す。始めた直後の方策は元と同じ（テストで確かめる）。

使い方（mahjong-project で）：python -m mjrl.s3b_init --config python/mjrl/configs/s3b.toml --ckpt runs/s3/ckpt/u0000560.pt --out runs/s3b_init/u560_p3.pt
s3c の基準（u560 そのもの、評価・プール用のモデルのファイルの形）：--config python/mjrl/configs/s3c.toml --out runs/s3_ref/u560.pt
OBS_V2（model.obs_v2 の設定）：足した配列を読む層（x_*、最後の層は 0）と打点の区分の頭（predict2.win_class）も、無いものとして足す
（始めた直後の方策は元と同じ。打点の区分の頭は方策に渡らない）
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import torch

# OBS_V2 で足した重み（u560 にはない）
OBS_V2_PREFIXES = ("x_state.", "x_event.", "x_tile.", "x_tile_riichi.", "x_act.", "predict2.win_class.")


def build(cfg, ckpt: Path, dims, ranker_from: Path | None = None) -> tuple[torch.nn.Module, dict]:
    from .model import MjModel, upgrade_state_dict

    src = torch.load(ckpt, map_location="cpu", weights_only=False)
    model = MjModel(cfg.model, dims, fresh=True)
    missing, unexpected = model.load_state_dict(upgrade_state_dict(src["model"]), strict=False)
    added = ("pred_policy3.", "p3_h.", "rank_net") + (OBS_V2_PREFIXES if getattr(cfg.model, "obs_v2", False) else ())
    new = sorted(k for k in missing if not k.startswith(added))
    if new or unexpected:
        raise ValueError(f"unexpected keys: missing {new} unexpected {unexpected}")
    # 着順の予測の仕組みは ranker_from（なければ ckpt）の stage3 の版（頭を学ばせ直したファイルには stage3 がないため、2026-12-11）
    st = torch.load(ranker_from, map_location="cpu", weights_only=False).get("stage3") if ranker_from else src.get("stage3")
    has_net = bool(st and st.get("net") is not None)
    if model.pred_policy3 is not None and has_net:
        model.rank_net.load_state_dict(st["net"])
        model.rank_net_ready.fill_(True)
    return model, {"source": str(ckpt), "source_update": src.get("update"), "rank_net": has_net and model.pred_policy3 is not None,
                   "rank_net_last_retrain": (st or {}).get("last_retrain")}


def write(cfg, ckpt: Path, out: Path, dims, ranker_from: Path | None = None) -> dict:
    """出発点（または基準）を、評価・プール用のモデルのファイルの形（model_cfg・dims 付き。init_from にも使える）で書く"""
    from .train import model_file

    model, info = build(cfg, Path(ckpt), dims, ranker_from)
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    torch.save({**model_file(model, cfg, int(info["source_update"] or 0)), "name": f"{cfg.name}_init"}, out)
    out.with_suffix(".json").write_text(json.dumps(info, ensure_ascii=False, indent=1), encoding="utf-8")
    return info


def main() -> None:
    import mj_py

    from .config import load
    from .model import dims_of, x_env_kw

    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--ckpt", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--ranker-from", default=None, help="着順の予測の仕組み（stage3）を取るチェックポイント（既定は --ckpt）")
    a = ap.parse_args()
    cfg = load(a.config)
    e = cfg.env
    probe = mj_py.VecEnv(rules=e.rules, num_tables=1, seed=0, reward=e.reward, overrides=e.overrides(), **x_env_kw(cfg))
    info = write(cfg, Path(a.ckpt), Path(a.out), dims_of(probe), Path(a.ranker_from) if a.ranker_from else None)
    print(json.dumps(info))


if __name__ == "__main__":
    main()
