"""判断ごとの一番小さい確率の分け方（CURRICULUM_V2 §18.6.4 の線 F。B〔runs/fever1u〕を回す前に固定した定義のとおりに作る）。

uv run python -m mjrl.min_prob --cand-run runs/fever1u --cand best.pt --ref-run runs/fever1 --ref models/snap_u150.pt \\
    --walls 500 --seed 787500 --boot 2000 --boot-seed 787501 --out runs/fever1u/min_prob

- 2 つの重み（候補と比べる相手）のそれぞれで、同じ牌山（`mj_py.game_seed(seed, i)`、i ＝ 0〜walls−1）の自己対戦をする。
  3 席とも同じ重み・最大確率（argmax）。観測と卓の設定は、それぞれの run の config.json から（候補と相手で観測の版が違ってよい）
- 合法手が 2 つ以上の全部の判断について、その判断の合法手の確率（方策の softmax、float32 で出す。bf16 にしない）の一番小さい値を出す
- 線 F の数：一番小さい確率が 0.001 以上の判断の割合（判断の数で割る）。差は 候補 − 相手。
  95% の区間は、牌山ごとに組んだ引き直し（同じ牌山の番号を 2 つの重みで一緒に引く。boot 回、種 boot_seed）の 2.5%・97.5% の点。
  線：上の端 ≤ ＋0.02（`line_ok`）
- 見るだけ（線にしない）：判断の種類ごとの、一番小さい確率が 0.0001・0.001・0.01 以上の割合と中央値。種類は合法手から決める：
  立直の手がある → riichi、ないがポンの手がある → pon、ないが抜きの手がある → kita、ないが打牌がある → discard、どれもない → other
"""

from __future__ import annotations

import argparse
import json
from collections import defaultdict
from pathlib import Path

import mj_py
import numpy as np
import torch

from . import cpu_threads
from .config import from_dict
from .diagnose import load_any
from .measure import Acts
from .model import dims_of, x_env_kw
from .rollout import TENSOR_KEYS, forward, to_device

LINE_P = 0.001  # 線 F の境（§18.6.2 の表の u100 の下の端の見込み）
LINE_UPPER = 0.02  # 線 F：差の 95% の上の端がこれ以下
BOUNDS = (1e-4, 1e-3, 1e-2)  # 見るだけの境
KINDS = ("riichi", "pon", "kita", "discard", "other")


def kind_of(mask: np.ndarray, acts: Acts) -> str:
    """判断の種類（合法手から、上の順で決める）"""
    if (mask & acts.is_reach).any():
        return "riichi"
    if (mask & acts.is_pon).any():
        return "pon"
    if any(mask[j] for j in acts.kita.values()):
        return "kita"
    if (mask & acts.is_dahai).any():
        return "discard"
    return "other"


def min_legal(p: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """行ごとの、合法手の確率の一番小さい値（合法手が 2 つ未満の行は nan）"""
    q = np.where(mask, p, np.inf).min(axis=1)
    return np.where(mask.sum(axis=1) >= 2, q, np.nan)


def selfplay(model, cfg, walls: int, seed: int, acts: Acts, dev: torch.device) -> list[tuple[int, str, float]]:
    """3 席とも同じ重み・最大確率の自己対戦。返すのは (牌山の番号, 種類, 一番小さい確率) の並び（合法手が 2 つ以上の判断だけ）"""
    e = cfg.env
    sched = [(i, mj_py.game_seed(seed, i), [False, False, False]) for i in range(walls)]
    env = mj_py.VecEnv(rules=e.rules, num_tables=min(256, walls), seed=seed, threads=cpu_threads.env_threads(), reward=e.reward,
                       max_events=e.max_events, overrides=e.overrides(), schedule=sched, **x_env_kw(cfg, model))
    rows: list[tuple[int, str, float]] = []
    b = env.observe()
    while not env.is_done:
        t = to_device(b, TENSOR_KEYS, dev)
        with torch.no_grad():
            pr = torch.softmax(forward(model, t, False, critic=False).logits.float(), -1).cpu().numpy()
        mask = np.asarray(b["mask"], dtype=bool)
        mn = min_legal(pr, mask)
        gid = b["game_id"]
        for i in range(len(mn)):
            if not np.isnan(mn[i]):
                rows.append((int(gid[i]), kind_of(mask[i], acts), float(mn[i])))
        a = np.where(mask, pr, -1.0).argmax(axis=1)
        b = env.step(b["decision_id"], a.astype(np.int64))
    return rows


def per_wall(rows, walls: int, line: float = LINE_P) -> tuple[np.ndarray, np.ndarray]:
    """牌山ごとの (判断の数, 一番小さい確率が line 以上の数)"""
    n = np.zeros(walls)
    k = np.zeros(walls)
    for g, _, v in rows:
        n[g] += 1
        k[g] += v >= line
    return n, k


def paired_boot(nc, kc, nr, kr, boot: int, seed: int) -> tuple[float, float]:
    """牌山ごとに組んだ引き直しで、(Σk/Σn の 候補 − 相手) の 95% の区間"""
    rng = np.random.default_rng(seed)
    w = len(nc)
    d = np.empty(boot)
    for j in range(boot):
        ix = rng.integers(0, w, w)
        d[j] = kc[ix].sum() / max(nc[ix].sum(), 1) - kr[ix].sum() / max(nr[ix].sum(), 1)
    lo, hi = np.percentile(d, [2.5, 97.5])
    return float(lo), float(hi)


def by_kind(rows) -> dict:
    """見るだけ：種類ごとの数・境ごとの割合・中央値"""
    g = defaultdict(list)
    for _, kd, v in rows:
        g[kd].append(v)
        g["all"].append(v)
    out = {}
    for kd in (*KINDS, "all"):
        v = np.array(g.get(kd, []))
        out[kd] = {"n": int(len(v)), "median": float(np.median(v)) if len(v) else None,
                   **{f"ge_{b:g}": (float((v >= b).mean()) if len(v) else None) for b in BOUNDS}}
    return out


def compare(cand_rows, ref_rows, walls: int, boot: int, boot_seed: int) -> dict:
    nc, kc = per_wall(cand_rows, walls)
    nr, kr = per_wall(ref_rows, walls)
    fc, fr = kc.sum() / max(nc.sum(), 1), kr.sum() / max(nr.sum(), 1)
    lo, hi = paired_boot(nc, kc, nr, kr, boot, boot_seed)
    return {"line_p": LINE_P, "cand_frac": float(fc), "ref_frac": float(fr), "diff": float(fc - fr), "ci95": [lo, hi],
            "line_upper": LINE_UPPER, "line_ok": hi <= LINE_UPPER, "cand_decisions": int(nc.sum()), "ref_decisions": int(nr.sum()),
            "cand_by_kind": by_kind(cand_rows), "ref_by_kind": by_kind(ref_rows)}


def _load(run: Path, rel: str, dev: torch.device):
    cfg = from_dict(json.loads((run / "config.json").read_text(encoding="utf-8")))
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    m, upd = load_any(run / rel, cfg, dims_of(probe))
    return m.to(dev).eval(), upd, cfg, Acts(getattr(probe, "num_actions", 325))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cand-run", required=True)
    ap.add_argument("--cand", required=True, help="候補の重み（cand-run からの相対）")
    ap.add_argument("--ref-run", required=True)
    ap.add_argument("--ref", required=True, help="比べる相手の重み（ref-run からの相対）")
    ap.add_argument("--walls", type=int, default=500)
    ap.add_argument("--seed", type=int, default=787500)
    ap.add_argument("--boot", type=int, default=2000)
    ap.add_argument("--boot-seed", type=int, default=787501)
    ap.add_argument("--torch-threads", type=int, default=4)
    ap.add_argument("--env-threads", type=int, default=8)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    cpu_threads.apply_split(a.torch_threads, a.env_threads)
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    res = {"args": vars(a)}
    rows = {}
    for side, run, rel in (("cand", a.cand_run, a.cand), ("ref", a.ref_run, a.ref)):
        m, upd, cfg, acts = _load(Path(run), rel, dev)
        rows[side] = selfplay(m, cfg, a.walls, a.seed, acts, dev)
        res[side] = {"run": run, "model": rel, "update": upd}
        print(side, "done", len(rows[side]), flush=True)
        del m
    res["f"] = compare(rows["cand"], rows["ref"], a.walls, a.boot, a.boot_seed)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "min_prob.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    f = res["f"]
    print(json.dumps({k: f[k] for k in ("cand_frac", "ref_frac", "diff", "ci95", "line_ok")}), flush=True)


if __name__ == "__main__":
    main()
