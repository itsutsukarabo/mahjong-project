"""字牌のポンの場面で、PPO が学習に渡す利得（GAE）がどちらを向いているかを測る（STAGE3_PLAN §13 の棚卸し。重みは変えない）。
学習と同じ Collector で自己対戦を集め、学習と同じ gae で利得を出し、場面ごとに「ポンした行」と「見送った行」の利得の平均を比べる。
方策の勾配の期待値は p(1 − p) × (ポンの利得 − 見送りの利得) なので、この差の符号が PPO の押す向き。分岐の打ち比べ（同じ場面を両方打つ）の
ポン − 見送り と符号が違えば、価値の頭の見込み（λ ＝ 0.95 で混ざる）が向きを変えている。λ ＝ 1（局の終わりの答えだけ）も並べる

    python -X utf8 -m mjrl.probes.call_adv --run runs/s3d3 --model runs/s3d3/models/snap_u0000450.pt --out runs/s3_probe/calladv/s3d3_u450 --updates 12 --device cuda

更新ごとに 1 ファイル（--out の下）。回し直すと、ある分は飛ばして続きの牌山から集める。分岐（recheck）はしない。相手は全員この同じモデル
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import mj_py
import numpy as np
import torch

from ..config import from_dict
from ..rollout import gae

NAMES = mj_py.action_names()
PASS = NAMES.index("pass")
DAIMINKAN = NAMES.index("daiminkan")
PONS = [i for i, n in enumerate(NAMES) if n.startswith("pon:")]
HONORS = ("E", "S", "W", "N", "P", "F", "C")


def honor_pon(mask: np.ndarray) -> np.ndarray:
    """行ごとの、ポンできる字牌の種類（27〜33。なければ −1）"""
    out = np.full(len(mask), -1)
    for i in PONS:
        t = NAMES[i].split(":")[1].split(",")[0]
        if t in HONORS:
            out[mask[:, i]] = 27 + HONORS.index(t)
    return out


def collect(run: str, model: str, out: Path, updates: int, device: str, tables: int, steps: int) -> None:
    from ..train import Trainer

    out.mkdir(parents=True, exist_ok=True)
    cfg = from_dict(json.loads(Path(run, "config.json").read_text(encoding="utf-8")))
    cfg.device, cfg.init_from, cfg.ppo.init_optimizer_from = device, model, ""
    cfg.recheck.enabled, cfg.pool.self_only = False, True
    cfg.env.tables = tables or cfg.env.tables
    cfg.ppo.steps_per_update = steps or cfg.ppo.steps_per_update
    if device == "cpu":
        cfg.ppo.bf16, cfg.env.threads = False, 2
        torch.set_num_threads(2)
    done = sorted(out.glob("u*.json"))
    cfg.env.seed += 7_000_003 + len(done)  # 学習と違う牌山。続きは違う種で
    tr = Trainer(cfg, out / f"tmp_{len(done)}_{int(time.time())}", resume=False)
    col = tr.collector
    lay = dict((x[0], x[1]) for x in col.env.policy_layout)["hand"]
    for u in range(len(done), updates):
        t0 = time.time()
        rows = col.collect(tr.model, {}, tr.timer, tr.sampler, tr.accum)
        v = rows.t["value"].float().cpu().numpy().astype(np.float64)
        a95, _, train = gae(rows, v, cfg.ppo.gamma, cfg.ppo.lam)
        a100, _, _ = gae(rows, v, cfg.ppo.gamma, 1.0)
        mask = rows.t["mask"].cpu().numpy().astype(bool)
        k = honor_pon(mask)
        m = np.nonzero((k >= 0) & train & mask[:, PASS])[0]
        hand = np.rint(rows.t["policy"][torch.from_numpy(m)][:, lay:lay + 34].float().cpu().numpy() * 4).astype(int)
        act = rows.t["action"].cpu().numpy()
        logp = rows.t["logp"].float().cpu().numpy()
        res = [{"game": int(rows.game_id[i]), "seat": int(rows.seat[i]), "tile": int(k[i]), "held": int(hand[j, k[i]]), "daiminkan": bool(mask[i, DAIMINKAN]),
                "act": "pon" if act[i] in PONS else NAMES[act[i]], "p": float(np.exp(logp[i])), "v": float(v[i]), "a95": float(a95[i]), "a100": float(a100[i])}
               for j, i in enumerate(m)]
        f = out / f"u{u:03d}.json"
        tmp = f.with_suffix(".tmp")
        tmp.write_text(json.dumps({"sigma": float(a95[train].std()), "sigma100": float(a100[train].std()), "train_rows": int(train.sum()), "rows": res}), encoding="utf-8")
        tmp.replace(f)
        col.split_carry(rows)
        print(u, "学習の行", int(train.sum()), "字牌のポンの行", len(res), "暗刻", sum(r["held"] >= 3 for r in res), round(time.time() - t0), "秒", flush=True)


def diff(a: np.ndarray, b: np.ndarray) -> str:
    if len(a) < 2 or len(b) < 2:
        return "数が足りない"
    return f"{a.mean() - b.mean():+.4f} ±{1.96 * (a.var(ddof=1) / len(a) + b.var(ddof=1) / len(b)) ** 0.5:.4f}"


def report(out: Path) -> None:
    files = [json.loads(f.read_text(encoding="utf-8")) for f in sorted(out.glob("u*.json"))]
    rows = [r for f in files for r in f["rows"]]
    print("更新", len(files), "学習の行", sum(f["train_rows"] for f in files), "利得の標準偏差", round(float(np.mean([f["sigma"] for f in files])), 4),
          "λ=1", round(float(np.mean([f["sigma100"] for f in files])), 4))
    for name, sel in (("暗刻", lambda r: r["held"] >= 3), ("対子", lambda r: r["held"] == 2)):
        x = [r for r in rows if sel(r)]
        pon, pas = [r for r in x if r["act"] == "pon"], [r for r in x if r["act"] == "pass"]
        line = [f"{n} ポン−見送り {diff(np.array([r[n] for r in pon]), np.array([r[n] for r in pas]))}" for n in ("a95", "a100")]
        print(name, "行", len(x), "（1 更新", round(len(x) / max(len(files), 1), 1), "）ポンした", len(pon), "見送り", len(pas), "｜", "｜".join(line))
        for n, g in (("ポン", pon), ("見送り", pas)):
            if g:
                print("   ", n, "a95 %+.4f a100 %+.4f 見込み %+.4f" % tuple(np.mean([r[q] for r in g]) for q in ("a95", "a100", "v")))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run")
    ap.add_argument("--model")
    ap.add_argument("--out", required=True)
    ap.add_argument("--updates", type=int, default=0)
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--tables", type=int, default=0)
    ap.add_argument("--steps", type=int, default=0)
    a = ap.parse_args()
    if a.updates:
        collect(a.run, a.model, Path(a.out), a.updates, a.device, a.tables, a.steps)
    report(Path(a.out))


if __name__ == "__main__":
    main()
