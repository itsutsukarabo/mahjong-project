"""最終確認用の牌山での比較（D-098）。段の終わりの比較（実験どうしの比較・目安の確認）に使う。

最良のモデルの選定（mjrl.evaluate）は `eval.seed` の牌山を使い、ここは選定に一度も使わない `eval.final_seed` の牌山
（`eval.final_walls` 牌山 × 席の並べ方 6 通り）を使う。モデルごとに RuleBot と、`--pairs` ならモデルどうしも、抽選と greedy の両方で打つ。

uv run python -m mjrl.final_check --run runs/s1a3 --models s1a2/u175=runs/s1a2/best.pt,s1a3/u150=runs/s1a3/best.pt --pairs --out runs/final_check/s1a3
"""

from __future__ import annotations

import argparse
import json
import time
from itertools import combinations
from pathlib import Path

import torch

from .config import from_dict
from .evaluate import Player, eval_seed, play_duplicate

MODES = ("sample", "greedy")


def check_disjoint(cfg) -> None:
    """選定用と最終確認用の牌山が重ならないこと（eval_seed は base × 1,000,003 + w を混ぜるので、base が違い w < 1,000,003 なら重ならない）"""
    assert cfg.eval.final_seed != cfg.eval.seed, "final_seed must differ from eval.seed (D-098)"
    assert max(cfg.eval.walls, cfg.eval.final_walls) < 1_000_003


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True, help="設定（config.json）を読む実験")
    ap.add_argument("--models", required=True, help="名前=パス のカンマ区切り")
    ap.add_argument("--pairs", action="store_true", help="モデルどうしも打つ")
    ap.add_argument("--walls", type=int, default=0, help="0 なら eval.final_walls")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    cfg = from_dict(json.loads((Path(a.run) / "config.json").read_text(encoding="utf-8")))
    check_disjoint(cfg)
    walls = a.walls or cfg.eval.final_walls
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    import mj_py

    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    players = []
    items = a.models.split(",")
    # D-141：基準のモデルも毎回並べる（--models に無ければ足す）
    if cfg.eval.reference and cfg.eval.reference_name not in {x.split("=")[0] for x in items}:
        items.append(f"{cfg.eval.reference_name}={cfg.eval.reference}")
    for item in items:
        name, path = item.split("=")
        # モデルのファイルとチェックポイントのどちらも読める（項目を足す前に学習したモデルは観測を合わせる。D-090）
        from .diagnose import load_any
        from .model import dims_of

        # モデルはそれぞれの実験の設定で組み立てる（実験によってモデルの頭が違う。runs/<実験>/{best.pt, models/…, ckpt/…}）
        pp = Path(path)
        rd = pp.parent.parent if pp.parent.name in ("models", "ckpt", "memorial") else pp.parent
        mcfg = from_dict(json.loads((rd / "config.json").read_text(encoding="utf-8"))) if (rd / "config.json").exists() else cfg
        m, _ = load_any(pp, mcfg, dims_of(probe))
        m.to(dev).eval()
        players.append(Player(name, m))
    rb = Player("rulebot", None)
    res: dict = {"final_seed": cfg.eval.final_seed, "walls": walls, "first_wall_seed": eval_seed(cfg.eval.final_seed, 0), "matches": []}
    t0 = time.time()
    jobs = [(p, [rb]) for p in players] + ([(x, [y]) for x, y in combinations(players, 2)] if a.pairs else [])
    for p, opps in jobs:
        for m in MODES:
            r = play_duplicate(cfg, p, opps, walls, dev, cfg.eval.final_seed + 1, greedy=(m == "greedy"), wall_base=cfg.eval.final_seed)
            res["matches"].append({"a": p.name, "b": opps[0].name, "mode": m, **r[opps[0].name]})
            mt = r[opps[0].name]["metrics"]
            print(f"{p.name} vs {opps[0].name} [{m}] avg_rank {mt['avg_rank']['a']:.3f} diff {mt['avg_rank']['diff']:+.4f} "
                  f"[{mt['avg_rank']['ci95'][0]:+.4f}, {mt['avg_rank']['ci95'][1]:+.4f}] hora {mt['hora_rate']['a']:.3f} "
                  f"deal_in {mt['deal_in_rate']['a']:.3f}", flush=True)
    res["seconds"] = time.time() - t0
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "final_check.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    print("wrote", out / "final_check.json")


if __name__ == "__main__":
    main()
