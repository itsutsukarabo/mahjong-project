"""D-118：北抜きの信号が方策に届くかの確かめ（作業 20 の 2）。

uv run python -m mjrl.kita_signal --run runs/s1a4 --model runs/s1a4/ckpt/u0000185.pt --games 1500 --out runs/kita_signal/s1a4_u185

1. 対応の確かめ：北抜きができる判断で、行動の番号（`kita`）・合法手の印・候補ごとの項（cand_x の D-101 の位置 0）・方策の logit の北抜きの位置が
   そろっているか
2. 再検証（D-099）の候補に北抜きが入る割合：候補は「選んだ行動・確率の上位の残り2つ・でたらめな合法手1つ」なので、北抜きの確率が低いと
   でたらめの1つとしてしか入らない
3. 小さな試験：北抜きができる聴牌の判断の行だけで、北抜きが得（A = +0.085、ほかの候補は 0）の目標だけで方策を数ステップ学ばせ、
   北抜きの確率が上がるか。目標の作り方は今の π_target ∝ π_old × exp(A/τ) と、π_old に下限を付けたもの（候補の中で ε を一様に混ぜる）を比べる
"""

from __future__ import annotations

import argparse
import copy
import json
from pathlib import Path

import mj_py
import numpy as np
import torch

from . import cpu_threads
from .config import from_dict
from .diagnose import load_any
from .model import CAND_X, dims_of, x_env_kw
from .rollout import TENSOR_KEYS, forward, to_device


def collect(model, cfg, games: int, seed: int) -> dict:
    e = cfg.env
    names = mj_py.action_names()
    kita = names.index("kita")
    sched = [(i, mj_py.game_seed(seed, i), [False] * 3) for i in range(games)]
    env = mj_py.VecEnv(rules=e.rules, num_tables=min(256, games), seed=seed, threads=cpu_threads.env_threads(), reward=e.reward,
                       max_events=e.max_events, overrides=e.overrides(), schedule=sched, **x_env_kw(cfg, model))
    rng = np.random.default_rng(seed)
    keep = {k: [] for k in TENSOR_KEYS}
    stats = {"kita_legal": 0, "mask_ok": 0, "cand_slot_ok": 0, "kita_in_top3": 0, "legal_counts": []}
    b = env.observe()
    while not env.is_done:
        t = to_device(b, TENSOR_KEYS, torch.device("cpu"))
        with torch.no_grad():
            pr = torch.softmax(forward(model, t, False, critic=False).logits.float(), -1).numpy()
        c = np.cumsum(pr, 1)
        acts = np.minimum((c < (rng.random(len(pr)) * c[:, -1])[:, None]).sum(1), pr.shape[1] - 1)
        for i in np.nonzero(b["mask"][:, kita])[0]:
            stats["kita_legal"] += 1
            stats["mask_ok"] += int(b["mask"][i, kita])
            stats["cand_slot_ok"] += int(b["cand_x"][i, CAND_X] == 1.0)
            legal = np.nonzero(b["mask"][i])[0]
            stats["legal_counts"].append(len(legal))
            order = legal[np.argsort(-pr[i][legal])]
            top3 = set([int(acts[i])] + [int(x) for x in order if int(x) != int(acts[i])][:2])
            stats["kita_in_top3"] += int(kita in top3)
            # 聴牌（北を切ると聴牌：牌ごとの特徴の 0 番目）の行だけを試験に使う
            from .stats import TILE_NAMES

            nslot = TILE_NAMES.index("N")  # 牌の番号の N（赤五を含む 37 の並び。北の打牌の候補の位置）
            if b["cand_x"][i, nslot * 11] == 1.0:
                for k in keep:
                    if k in b:
                        keep[k].append(b[k][i : i + 1])
        b = env.step(b["decision_id"], acts.astype(np.int64))
    data = {k: torch.from_numpy(np.concatenate(v)) for k, v in keep.items() if v}
    lc = np.array(stats.pop("legal_counts"))
    stats["legal_mean"] = float(lc.mean())
    stats["p_kita_as_random_candidate"] = float(np.mean(1.0 / np.maximum(lc - 3, 1)))
    return {"stats": stats, "data": data, "kita": kita}


def train_toward(model, data, kita: int, eps: float, tau: float, A: float, steps: int, lr: float) -> list[float]:
    """北抜き（A）とほかの候補（0）の目標で KL を下げる。eps > 0 なら π_old に候補の中で ε を一様に混ぜた下限を付ける"""
    m = copy.deepcopy(model)
    m.train()
    opt = torch.optim.Adam(m.parameters(), lr=lr)
    with torch.no_grad():
        p_old = torch.softmax(forward(m, data, False, critic=False).logits.float(), -1)
    mask = data["mask"]
    # 候補：北抜きと、確率の上位 3 つ（今の作り方に近い）
    top = torch.topk(p_old.masked_fill(~mask, -1), 3, dim=1).indices
    cand = torch.zeros_like(mask)
    cand.scatter_(1, top, True)
    cand[:, kita] = True
    adv = torch.zeros_like(p_old)
    adv[:, kita] = A
    adv = adv - (adv * cand).sum(1, keepdim=True) / cand.sum(1, keepdim=True)
    base = p_old if eps == 0 else (1 - eps) * p_old + eps * cand.float() / cand.sum(1, keepdim=True) * cand.float()
    mass = (p_old * cand).sum(1, keepdim=True)
    z = torch.where(cand, base * torch.exp(adv / tau), torch.zeros_like(base))
    tgt = torch.where(cand, mass * z / z.sum(1, keepdim=True), p_old)
    tgt = tgt / tgt.sum(1, keepdim=True)
    trace = [float(p_old[:, kita].mean())]
    for _ in range(steps):
        out = forward(m, data, False, critic=False)
        logp = torch.log_softmax(out.logits.float(), -1)
        kl = (tgt * (torch.log(tgt.clamp(min=1e-12)) - logp)).masked_fill(tgt <= 0, 0).sum(-1).mean()
        opt.zero_grad()
        kl.backward()
        opt.step()
        with torch.no_grad():
            trace.append(float(torch.softmax(forward(m, data, False, critic=False).logits.float(), -1)[:, kita].mean()))
    return trace


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--games", type=int, default=1500)
    ap.add_argument("--seed", type=int, default=118_001)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    cfg = from_dict(json.loads((Path(a.run) / "config.json").read_text(encoding="utf-8")))
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    model, upd = load_any(Path(a.model), cfg, dims_of(probe))
    model.eval()
    c = collect(model, cfg, a.games, a.seed)
    res = {"model": a.model, "update": upd, **c["stats"], "tenpai_rows": int(len(c["data"]["mask"]))}
    tr = {}
    for name, eps, tau in (("current_tau0.3", 0.0, 0.3), ("current_tau0.05", 0.0, 0.05), ("floor0.1_tau0.3", 0.1, 0.3), ("floor0.1_tau0.05", 0.1, 0.05)):
        tr[name] = train_toward(model, c["data"], c["kita"], eps, tau, 0.085, 20, 3e-4)
    res["p_kita_trace_20_steps"] = tr
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "kita_signal.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({k: v for k, v in res.items() if k != "p_kita_trace_20_steps"}, ensure_ascii=False))
    for k, v in tr.items():
        print(k, [f"{x:.2e}" for x in v[::5]] + [f"{v[-1]:.2e}"])


if __name__ == "__main__":
    main()
