"""6b の線 3′ と早めの止め方（RECHECK_CORRECT_PLAN §8.1）：2 本の run の同じ更新の重みを、② の柱 2 と同じ形で打たせ、差の区間を出す（学ばない）。

柱 2 の形は ② の設定（`--form-run runs/fever2` の config.json の eval：p2_walls 4,000・p2_seed 65900001・p2_opponents〔f1_u100・u150・u200・u240〕＋ RuleBot、
物差し fever_score）。h_3（.0144）は ② の u300 の柱 2 の区間から出した数なので、同じ形で測る。6b の run は評価のプロセスを回さないので、run の外で測る。

  python -m mjrl.pillar2_pair --form-run runs/fever2 --update 25 --out runs/recheck0/p2_6b \
      --cand cur=runs/r6b_cur/models/snap_u0000025.pt --cand beta=runs/r6b_beta/models/snap_u0000025.pt

候補ごと・相手ごとに牌山ごとの値を npz に書き（あれば読み直す。途中で止めても続きから）、最後に
- 候補ごとの self_avg（自分の版の相手の平均の、候補の席 − 相手の席）と 95% の区間
- beta − cur の対の差（同じ牌山どうし）の 95% の区間（正規近似、pillars.ci95）
を `pair_u{update}.json` に書く。"""
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np
import torch

from . import cpu_threads
from .config import from_dict
from .evaluate import load_model
from .pillars import ci95, metric_name, play_h2h


def opponents(cfg) -> list[tuple[str, str | None]]:
    out = [tuple(s.split("=", 1)) for s in cfg.eval.p2_opponents]
    if cfg.eval.p2_rulebot:
        out.append(("rulebot", None))
    return out


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--form-run", required=True, help="柱 2 の形を読む run（config.json の eval・env）")
    ap.add_argument("--cand", action="append", required=True, help="名前=重みのファイル（2 つ。差は 2 つ目 − 1 つ目）")
    ap.add_argument("--update", type=int, required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--threads", type=int, default=12)
    a = ap.parse_args(argv)
    cfg = from_dict(json.loads((Path(a.form_run) / "config.json").read_text(encoding="utf-8")))
    # 合わせて a.threads（torch と卓に半分ずつ、interop 1。cpu_threads、オーナー 2026-12-28。前は両方に a.threads で合わせて 24）
    ct = cpu_threads.apply(a.threads)
    meter = cpu_threads.CpuMeter()
    cfg.env.threads = ct["rayon"]
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    e = cfg.eval
    cands = [tuple(s.split("=", 1)) for s in a.cand]
    assert len(cands) == 2, "候補は 2 つ"
    opps = opponents(cfg)
    selfs = [n for n, p in opps if p is not None]
    lines: dict[str, np.ndarray] = {}
    res: dict = {"update": a.update, "form_run": a.form_run, "walls": int(e.p2_walls), "wall_base": int(e.p2_seed), "metric": metric_name(cfg),
                 "opponents": [n for n, _ in opps], "self_opponents": selfs, "cands": {}}
    for cn, cp in cands:
        model = None
        per: dict = {}
        diffs = []
        for on, op in opps:
            f = out / f"{cn}_u{a.update:07d}_{on}.npz"
            if f.exists():
                z = np.load(f)
                av, bv = z["a"], z["b"]
            else:
                if model is None:
                    model = load_model(Path(cp), dev).eval()
                opp = None if op is None else load_model(Path(op), dev).eval()
                t0 = time.time()
                av, bv = play_h2h(cfg, model, opp, e.p2_seed, e.p2_walls, dev)
                np.savez(f, a=av, b=bv)
                print(json.dumps({"cand": cn, "opp": on, "seconds": round(time.time() - t0, 1)}), flush=True)
                del opp
            m, lo, hi, sd = ci95(av - bv)
            per[on] = {"diff": m, "ci95": [lo, hi], "sd_per_wall": sd}
            if op is not None:
                diffs.append(av - bv)
        lines[cn] = np.mean(diffs, axis=0)
        m, lo, hi, sd = ci95(lines[cn])
        res["cands"][cn] = {"path": cp, "opponents": per, "self_avg": {"diff": m, "ci95": [lo, hi], "sd_per_wall": sd}}
        del model
        if dev.type == "cuda":
            torch.cuda.empty_cache()
    (c0, _), (c1, _) = cands
    m, lo, hi, sd = ci95(lines[c1] - lines[c0])
    res["pair"] = {"name": f"{c1} - {c0}", "diff": m, "ci95": [lo, hi], "sd_per_wall": sd}
    res["cpu_threads"], res["cpu"] = ct, meter.result()
    (out / f"pair_u{a.update:07d}.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(res["pair"]), flush=True)


if __name__ == "__main__":
    main()
