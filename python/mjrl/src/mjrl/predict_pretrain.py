"""D-154：案 1 の頭（model.predict_v2）だけを学ばせる。幹・方策・価値・候補ごとの項は止め、出発点のモデルの方策で自己対戦を打って、
予測の頭の損失（読み・相手ごとのロン・放銃・役・結果の予測・再検証の結果）だけで学ぶ。方策の候補ごとの項の入り口（pred_policy2）は 0 のまま止める
（D-158：s2d の始めに 0 から学ぶ）。

uv run python -m mjrl.predict_pretrain --config python/mjrl/configs/s2d.toml --init runs/s2b-B/models/snap_u0000300.pt \
    --run runs/s2d_pre/s2bB_u300 --updates 200 --lr 3e-4 --out runs/s2d_init/s2b-B_u300_v2.pt

- 出発点（今までの予測の頭のモデル）の重みのうち、案 1 にない今までの予測の頭（predict.*・pred_policy.*）は読まない。案 1 の頭は新しく作る
- 学習のループは mjrl.train の Trainer のまま（学習率は --lr で一定、エントロピーの係数などはそのまま。方策は止めてあるので変わらない）
- 途中で止めても、同じ --run で起動し直せば続きから（Trainer のチェックポイント）
- 終わったら、止めた重みが出発点と 1 ビットも変わっていないことを確かめてから --out に書く（s2d の init_from で読める形）
"""

from __future__ import annotations

import argparse
import hashlib
import json
import time
from pathlib import Path

import torch

from .config import load
from .model import upgrade_state_dict

V2_PREFIXES = ("predict2.",)
NEW_KEYS = ("predict2.", "pred_policy2.")
OLD_KEYS = ("predict.", "pred_policy.")


def frozen_digest(model) -> str:
    h = hashlib.sha256()
    for k, v in sorted(model.state_dict().items()):
        if not k.startswith(NEW_KEYS):
            h.update(k.encode() + v.detach().float().cpu().contiguous().numpy().tobytes())
    return h.hexdigest()


def init_digest(sd: dict) -> str:
    h = hashlib.sha256()
    for k, v in sorted(sd.items()):
        if not k.startswith(NEW_KEYS + OLD_KEYS):
            h.update(k.encode() + v.detach().float().cpu().contiguous().numpy().tobytes())
    return h.hexdigest()


def widen_fact_inputs(sd: dict, target: dict) -> dict:
    """2026-12-10：相手ごとの事実の幅を広げたモデル（`model.opp_fact_width = 76`）に、狭い幅（36）で学習した案 1 の頭を読み込む。
    事実を読む最初の層（`predict2.u.0.weight`）の足した列の重みは 0 にする（読み込んだ直後の出力は元と同じ）"""
    k = "predict2.u.0.weight"
    if k in sd and k in target and sd[k].shape != target[k].shape:
        old, want = sd[k], target[k]
        if old.shape[0] != want.shape[0] or old.shape[1] > want.shape[1]:
            raise ValueError(f"{k}: cannot widen {tuple(old.shape)} to {tuple(want.shape)}")
        new = torch.zeros_like(want)
        new[:, : old.shape[1]] = old
        sd = {**sd, k: new}
    return sd


def pretrain(config: Path, init: Path, run: Path, updates: int, lr: float, out: Path, overrides: dict | None = None) -> dict:
    from .train import Trainer

    cfg = load(config)
    if not cfg.model.predict_v2:
        raise ValueError("config needs model.predict_v2 = true")
    cfg.name = f"{cfg.name}_pre"
    cfg.init_from = ""
    cfg.stop_at_update = 0
    cfg.ppo.lr = cfg.ppo.lr_final = lr
    cfg.ppo.total_updates = updates
    # 止めた重みには勾配がないので、幹にかかる勾配の項ごとの大きさ（D-061）は測らない。段 A の取り合いは grad_reads_* で見る
    cfg.ppo.grad_share_minibatches = 0
    cfg.samples.every = 0
    for k, v in (overrides or {}).items():
        sec, key = k.split("__")
        setattr(getattr(cfg, sec), key, v)
    src = torch.load(init, map_location="cpu", weights_only=False)
    sd = upgrade_state_dict(src["model"])
    want = init_digest(sd)
    tr = Trainer(cfg, run)
    sd = widen_fact_inputs(sd, tr.model.state_dict())
    if tr.update_idx == 0:
        missing, unexpected = tr.model.load_state_dict({k: v for k, v in sd.items() if not k.startswith(OLD_KEYS)}, strict=False)
        bad_missing = [k for k in missing if not k.startswith(NEW_KEYS)]
        if bad_missing or unexpected:
            raise ValueError(f"init weights do not fit: missing {bad_missing[:5]} unexpected {list(unexpected)[:5]}")
        tr.events_log.append({"event": "predict_pretrain_init", "init": str(init), "source_update": src.get("update"),
                              "source_name": src.get("name"), "new_keys": len(missing), "dropped_old_keys": sum(k.startswith(OLD_KEYS) for k in sd),
                              "time": time.time()})
    if frozen_digest(tr.model) != want:
        raise ValueError("frozen weights differ from the init weights")
    for name, p in tr.model.named_parameters():
        p.requires_grad_(name.startswith(V2_PREFIXES))
    tr.train(max_updates=max(updates - tr.update_idx, 0), log_every=0)
    got = frozen_digest(tr.model)
    if got != want:
        raise RuntimeError("frozen weights changed during pretraining")
    out.parent.mkdir(parents=True, exist_ok=True)
    meta = {"init": str(init), "source_update": src.get("update"), "source_name": src.get("name"), "updates": tr.update_idx, "lr": lr,
            "frozen_sha256": got, "run": str(run)}
    import dataclasses

    # 学習のチェックポイントと同じく、モデルの設定と次元も書く（load_any・init_from・評価がそのまま読める）
    torch.save({"model": tr.model.state_dict(), "update": 0, "name": f"{src.get('name')}+predict_v2", "predict_pretrain": meta,
                "model_cfg": cfg.to_dict()["model"], "dims": dataclasses.asdict(tr.model.dims)}, out)
    (out.with_suffix(".json")).write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
    return meta


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--init", required=True)
    ap.add_argument("--run", required=True)
    ap.add_argument("--updates", type=int, default=200)
    ap.add_argument("--lr", type=float, default=3e-4)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    print(json.dumps(pretrain(Path(a.config), Path(a.init), Path(a.run), a.updates, a.lr, Path(a.out)), ensure_ascii=False))


if __name__ == "__main__":
    main()
