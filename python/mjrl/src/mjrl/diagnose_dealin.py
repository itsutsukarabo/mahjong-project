"""評価（対 RuleBot のデュプリケート）の牌譜から、RuleBot の和了のうち AI の放銃から来た割合を数える（CPU）。

uv run python -m mjrl.diagnose_dealin --run runs/s1a-night1 --model ckpt/u0002114.pt --walls 300

評価と同じ牌山（eval.seed）・席の並び6通り。牌譜（全情報版）の hora の actor・target と、対局ごとの RuleBot の席（bots）で分ける。
"""

from __future__ import annotations

import argparse
import json
from collections import Counter
from pathlib import Path

import mj_py
import numpy as np
import torch

from . import cpu_threads
from .config import from_dict
from .diagnose import load_any
from .evaluate import ARRANGEMENTS_3, eval_seed
from .model import Dims, dims_of, x_env_kw
from .rollout import TENSOR_KEYS, forward, take, to_device


def play(cfg, model, walls: int, greedy: bool, seed: int) -> Counter:
    arr = ARRANGEMENTS_3
    sched = []
    for w in range(walls):
        gs = eval_seed(cfg.eval.seed, w)
        for ai, pat in enumerate(arr):
            sched.append((w * len(arr) + ai, gs, [not x for x in pat]))
    e = cfg.env
    env = mj_py.VecEnv(rules=e.rules, num_tables=256, seed=cfg.eval.seed, threads=cpu_threads.env_threads(), reward=e.reward, max_events=e.max_events,
                       overrides=e.overrides(), schedule=sched, record_logs=True, **x_env_kw(cfg, model))
    gen = torch.Generator().manual_seed(seed)
    c: Counter = Counter()
    b = env.observe()
    fins = list(b["finished"])
    while not env.is_done:
        t = to_device(b, TENSOR_KEYS, torch.device("cpu"))
        with torch.no_grad():
            o = forward(model, t, False, critic=False)
            pr = torch.softmax(o.logits.float(), -1)
            a = pr.argmax(-1) if greedy else torch.multinomial(pr, 1, generator=gen).squeeze(1)
        b = env.step(b["decision_id"], a.numpy().astype(np.int64))
        fins += b["finished"]
    for f in fins:
        bots = f["bots"]
        for line in f["log_jsonl"].splitlines():
            ev = json.loads(line)
            if ev["type"] != "hora":
                continue
            win = "rulebot" if bots[ev["actor"]] else "ai"
            if ev["actor"] == ev["target"]:
                c[f"{win}_tsumo"] += 1
            else:
                c[f"{win}_ron_from_{'rulebot' if bots[ev['target']] else 'ai'}"] += 1
                c[f"{win}_ron_points_from_{'rulebot' if bots[ev['target']] else 'ai'}"] += ev["points"]
            c[f"{win}_hora"] += 1
            c[f"{win}_limit_{ev.get('limit')}"] += 1
    c["games"] = len(fins)
    return c


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--walls", type=int, default=300)
    a = ap.parse_args()
    run = Path(a.run)
    cfg = from_dict(json.loads((run / "config.json").read_text(encoding="utf-8")))
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    m, upd = load_any(run / a.model, cfg, dims_of(probe))
    out = {}
    for mode in ("greedy", "sample"):
        c = play(cfg, m, a.walls, mode == "greedy", 7)
        rb = c["rulebot_hora"]
        out[mode] = dict(c) | {
            "rulebot_hora_from_ai_dealin_share": c["rulebot_ron_from_ai"] / rb if rb else None,
            "rulebot_ron_from_ai_share_of_ron": c["rulebot_ron_from_ai"] / max(c["rulebot_ron_from_ai"] + c["rulebot_ron_from_rulebot"], 1),
        }
        print(mode, json.dumps(out[mode], ensure_ascii=False), flush=True)
    (run / "diagnose" / "dealin.json").write_text(json.dumps({"model": a.model, "update": upd, "walls": a.walls, **out}, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
