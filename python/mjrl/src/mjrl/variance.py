"""評価のゲームの分散の実測（D-114・D-115）。モデルと RuleBot の組で、牌山 W × 席の並び 6 × 抽選の繰り返し R を打つ。

uv run python -m mjrl.variance --run runs/s1a5 --model runs/s1a5/best.pt --walls 2000 --reps 3 --out runs/variance/s1a5

- 指標（モデルの席の平均、1 局戦）：和了率（①-a の報酬）、局収支（点、①-b の報酬は 符号·log(1+|Δ|/1万) も）、着順
- 1 ゲームあたりの標準偏差と、その分け方（入れ子の平方和）：牌山（配牌・ツモ）・席の並び（牌山の中）・抽選（牌山・席の並びが同じで
  抽選の乱数だけ違う）
- 差（モデル − RuleBot、同じゲームの席どうし）の標準誤差：デュプリケート（牌山ごとに 6 通りを平均し、牌山について数える）と、
  毎回ちがう牌山（牌山ごとに席の並び 1 つをでたらめに選び、ゲームについて独立に数える）を同じゲーム数で比べる。同じ精度に要るゲーム数の比
- 牌山ごとにまとめた差の分布の形（歪度・尖度）と、正規近似の 95% 区間が実際に何割で全体の平均を含むか（N 牌山の評価を重ならずに
  何回も取り出して数える）
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import mj_py
import numpy as np
import torch

from . import cpu_threads
from .config import from_dict
from .diagnose import load_any
from .evaluate import ARRANGEMENTS_3, eval_seed
from .model import dims_of, x_env_kw
from .rollout import TENSOR_KEYS, forward, to_device

METRICS = ("hora", "delta", "reward_1b", "rank")


def play(model, cfg, walls: int, reps: int, base: int, dev, greedy: bool = False) -> np.ndarray:
    """結果の配列 [牌山, 席の並び, 繰り返し, 指標, (モデル, RuleBot)]（席の平均）"""
    e = cfg.env
    arr = ARRANGEMENTS_3
    sched = []
    for w in range(walls):
        gs = eval_seed(base, w)
        for ai, pat in enumerate(arr):
            for r in range(reps):
                gid = (w * len(arr) + ai) * reps + r
                sched.append((gid, gs, [not x for x in pat]))  # pat の True がモデルの席、ほかは RuleBot
    env = mj_py.VecEnv(rules=e.rules, num_tables=min(512, len(sched)), seed=base, threads=cpu_threads.env_threads(), reward=e.reward,
                       max_events=e.max_events, overrides=e.overrides(), schedule=sched, **x_env_kw(cfg, model))
    out = np.full((walls, len(arr), reps, len(METRICS), 2), np.nan)
    gen = torch.Generator(device=dev).manual_seed(base)
    b = env.observe()
    fins = list(b["finished"])
    while not env.is_done:
        n = len(b["decision_id"])
        acts = np.zeros(n, np.int64)
        for s0 in range(0, n, 2048):
            t = to_device({k: b[k][s0 : s0 + 2048] for k in TENSOR_KEYS if k in b}, TENSOR_KEYS, dev)
            with torch.no_grad():
                pr = torch.softmax(forward(model, t, cfg.ppo.bf16, critic=False).logits.float(), -1)
            if greedy:
                acts[s0 : s0 + len(pr)] = pr.argmax(-1).cpu().numpy()
            else:
                acts[s0 : s0 + len(pr)] = torch.multinomial(pr, 1, generator=gen).squeeze(1).cpu().numpy()
        b = env.step(b["decision_id"], acts)
        fins += b["finished"]
    for f in fins:
        gid = f["game_id"]
        r = gid % reps
        ai = (gid // reps) % len(arr)
        w = gid // (reps * len(arr))
        pat = arr[ai]
        st = f["stats"]
        for side, want in ((0, True), (1, False)):
            seats = [s for s in range(3) if pat[s] == want]
            k = [max(st["kyokus"][s], 1) for s in seats]
            d = np.array([st["score_delta"][s] for s in seats], float)
            out[w, ai, r, 0, side] = np.mean([st["hora"][s] / kk for s, kk in zip(seats, k)])
            out[w, ai, r, 1, side] = d.mean()
            out[w, ai, r, 2, side] = np.mean(np.sign(d) * np.log1p(np.abs(d) / 10000.0))
            out[w, ai, r, 3, side] = np.mean([f["ranks"][s] for s in seats])
    return out


def decompose(y: np.ndarray) -> dict:
    """y[牌山, 席の並び, 繰り返し]：入れ子の分散成分（平方和から。負になれば 0）"""
    W, A, R = y.shape
    gm = y.mean()
    mw = y.mean((1, 2))
    mwa = y.mean(2)
    ss_w = A * R * ((mw - gm) ** 2).sum()
    ss_a = R * ((mwa - mw[:, None]) ** 2).sum()
    ss_r = ((y - mwa[:, :, None]) ** 2).sum()
    ms_w, ms_a = ss_w / (W - 1), ss_a / (W * (A - 1))
    ms_r = ss_r / (W * A * (R - 1)) if R > 1 else float("nan")
    var_r = ms_r if R > 1 else 0.0
    var_a = max((ms_a - var_r) / R, 0.0)
    var_w = max((ms_w - ms_a) / (A * R), 0.0)
    tot = var_w + var_a + var_r
    return {"sd_per_game": float(np.sqrt(tot)), "share_wall": var_w / tot if tot else None, "share_arrangement": var_a / tot if tot else None,
            "share_sampling": var_r / tot if tot else None, "var": {"wall": var_w, "arrangement": var_a, "sampling": var_r}}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--walls", type=int, default=2000)
    ap.add_argument("--reps", type=int, default=3)
    ap.add_argument("--base", type=int, default=5_300_001, help="牌山の種の区画（選定・最終確認用とは別）")
    ap.add_argument("--sub-walls", default="100,300,1000", help="区間の当たり具合を数える評価の大きさ（牌山の数）")
    ap.add_argument("--greedy", action="store_true", help="モデルは一番確率の高い行動（打ち方の抽選なし。繰り返しは 1 で足りる）")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    cfg = from_dict(json.loads((Path(a.run) / "config.json").read_text(encoding="utf-8")))
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    model, upd = load_any(Path(a.model), cfg, dims_of(probe))
    model.to(dev).eval()
    t0 = time.time()
    y = play(model, cfg, a.walls, a.reps, a.base, dev, a.greedy)
    secs = time.time() - t0
    rng = np.random.default_rng(a.base)
    res: dict = {"model": a.model, "update": upd, "greedy": a.greedy, "walls": a.walls, "reps": a.reps, "games": int(a.walls * 6 * a.reps), "seconds": secs, "metrics": {}}
    for mi, m in enumerate(METRICS):
        mod, rb = y[..., mi, 0], y[..., mi, 1]
        diff = mod - rb
        r = {"model": decompose(mod), "diff": decompose(diff), "mean_model": float(mod.mean()), "mean_rulebot": float(rb.mean()),
             "mean_diff": float(diff.mean())}
        # デュプリケートと毎回ちがう牌山：同じゲーム数 6W（繰り返しは 1 つ目だけ）
        d1 = diff[:, :, 0]
        W = d1.shape[0]
        se_dup = d1.mean(1).std(ddof=1) / np.sqrt(W)
        # 毎回ちがう牌山：6W ゲームを全部ちがう牌山で打つことの近似として、牌山ごとに席の並び 1 つ（でたらめ）の差の分散を 1 ゲームの分散とする
        one = d1[np.arange(W), rng.integers(0, 6, W)]
        se_ind = one.std(ddof=1) / np.sqrt(6 * W)
        r["duplicate_vs_independent"] = {"games": 6 * W, "se_duplicate": float(se_dup), "se_independent": float(se_ind),
                                         "games_ratio_independent_over_duplicate": float((se_ind / se_dup) ** 2)}
        # 牌山ごとの差の分布の形と、区間の当たり具合
        wm = d1.mean(1)
        z = (wm - wm.mean()) / wm.std()
        r["wall_mean_shape"] = {"skew": float((z ** 3).mean()), "excess_kurtosis": float((z ** 4).mean() - 3)}
        cover = {}
        truth = wm.mean()
        for n in (int(x) for x in a.sub_walls.split(",")):
            k = W // n
            if k < 2:
                continue
            hits = 0
            for j in range(k):
                s = wm[j * n : (j + 1) * n]
                h = 1.96 * s.std(ddof=1) / np.sqrt(n)
                hits += int(abs(s.mean() - truth) <= h)
            cover[str(n)] = {"evaluations": k, "coverage_95": hits / k}
        r["ci_coverage_duplicate"] = cover
        res["metrics"][m] = r
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "variance.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    print("wrote", out / "variance.json", round(secs), "s", flush=True)


if __name__ == "__main__":
    main()
