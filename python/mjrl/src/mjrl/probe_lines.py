"""6b の線 A・B・C（RECHECK_CORRECT_PLAN §8.1、オーナー 2026-12-26 の決め。学ばない）。

  python -m mjrl.probe_lines --run runs/r6b_beta --probe runs/recheck0/p6b/beta_u10 --later runs/r6b_beta/models/snap_u0000025.pt \
      --ref-probe runs/recheck0/p6b/cur_u10 --ref-later runs/r6b_cur/models/snap_u0000025.pt --out runs/recheck0/p6b/lines.json

- 線 A（見える）：u10 の確かめの局面の組（`mjrl.recheck_probe`）で D ≥ MIN_N 20、かつ符号の入れ替えの p（recheck_probe の perm_null）＜ 0.05。
- Δ：同じ入力（u10 の組の局面）で、(z_ダマ − z_立直) の u10 → u25 の変化。z の差は log 確率の差と同じ（softmax の正規化は打ち消し合う）。
  u10 の値は組を作った時の logp（recheck_probe の states.jsonl）、u25 の値は --later の重みで組の入力（_inputs.npz）から出す。
- 線 B（正す）：D の局面で Δ ＞ 0 の割合が 0.5 を超える（二項の片側 p ＜ 0.05）、かつ D の Δ の平均 − N の Δ の平均 の 95% の区間（正規近似）の下の端 ＞ 0。
- 線 C（崩さない）：R の局面の Δ の平均の 95% の区間の上の端 ＜ ＋h₂。h₂ は今の重みの run（--ref-probe・--ref-later）の N の局面の Δ の標準偏差。
- 今の重みの run の同じ数も出す（記録だけ）。β − 今の重みの D の Δ の平均の差の区間も記録だけ。
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import mj_py
import numpy as np
import torch

from .config import from_dict
from .diagnose import load_any
from .model import dims_of
from .rollout import TENSOR_KEYS, forward

MIN_N = 20
P_LINE = 0.05


def binom_sf(k: int, n: int, p: float = 0.5) -> float:
    """P(X ≥ k)、X ~ B(n, p)"""
    if n == 0:
        return 1.0
    return float(sum(math.comb(n, i) * p**i * (1 - p) ** (n - i) for i in range(k, n + 1)))


def mean_ci(x: np.ndarray) -> tuple[float, float, float]:
    if len(x) < 2:
        return (float(x.mean()) if len(x) else float("nan")), float("nan"), float("nan")
    m, h = float(x.mean()), 1.96 * float(x.std(ddof=1)) / math.sqrt(len(x))
    return m, m - h, m + h


def diff_ci(a: np.ndarray, b: np.ndarray) -> tuple[float, float, float]:
    """平均の差 a − b の 95% の区間（正規近似、2 つの組の分散を別々に）"""
    if len(a) < 2 or len(b) < 2:
        return float("nan"), float("nan"), float("nan")
    m = float(a.mean() - b.mean())
    h = 1.96 * math.sqrt(a.var(ddof=1) / len(a) + b.var(ddof=1) / len(b))
    return m, m - h, m + h


def later_gap(run: Path, probe: Path, later: Path, dev: torch.device, chunk: int = 256) -> np.ndarray:
    """組の入力に後の重みをかけた (logp_ダマ − logp_立直)"""
    cfg = from_dict(json.loads((run / "config.json").read_text(encoding="utf-8")))
    env = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    model, _ = load_any(later, cfg, dims_of(env))
    model = model.to(dev).eval()
    z = np.load(Path(str(probe) + "_inputs.npz"))
    ra, da = z["meta_reach_action"].astype(np.int64), z["meta_dahai_action"].astype(np.int64)
    keys = [k for k in TENSOR_KEYS if k in z.files]
    out = []
    with torch.no_grad():
        for s in range(0, len(ra), chunk):
            t = {k: torch.from_numpy(z[k][s : s + chunk]).to(dev) for k in keys}
            lp = torch.log_softmax(forward(model, t, False, critic=False).logits.float(), -1).cpu().numpy()
            i = np.arange(len(lp))
            out.append(lp[i, da[s : s + chunk]] - lp[i, ra[s : s + chunk]])
    return np.concatenate(out).astype(np.float64)


def read_probe(probe: Path) -> tuple[list[dict], dict]:
    states = [json.loads(x) for x in Path(str(probe) + "_states.jsonl").read_text(encoding="utf-8").splitlines() if x.strip()]
    res = json.loads(Path(str(probe) + ".json").read_text(encoding="utf-8"))
    return states, res


def deltas(states: list[dict], gap_later: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Δ と印。states の並びと入力の並びが同じことを key で確かめる（組の入力の meta_key と states の key）"""
    gap0 = np.array([s["logp_dama"] - s["logp_riichi"] for s in states], np.float64)
    marks = np.array([s["mark"]["mark"] for s in states])
    assert len(gap0) == len(gap_later)
    return gap_later - gap0, marks


def check_keys(states: list[dict], probe: Path) -> None:
    z = np.load(Path(str(probe) + "_inputs.npz"))
    k = z["meta_key"]
    assert len(k) == len(states) and all(list(map(int, k[i])) == list(s["key"]) and int(z["meta_game"][i]) == s["game"] and int(z["meta_seat"][i]) == s["seat"]
                                         for i, s in enumerate(states)), "組の入力と局面の記録が対応しない"


def run_lines(dl: np.ndarray, marks: np.ndarray, res: dict, h2: float) -> dict:
    D, N, R = dl[marks == "D"], dl[marks == "N"], dl[marks == "R"]
    nd = len(D)
    pos = int((D > 0).sum())
    perm = res["perm_null"]
    a_ok = nd >= MIN_N and perm["p"] < P_LINE
    pb = binom_sf(pos, nd)
    dm = diff_ci(D, N)
    b_ok = nd > 0 and pos / nd > 0.5 and pb < P_LINE and dm[1] > 0
    rm = mean_ci(R)
    c_ok = len(R) >= 2 and rm[2] < h2
    return {"counts": {m: int((marks == m).sum()) for m in ("D", "R", "N", "X")},
            "A": {"D": nd, "perm_p": perm["p"], "perm_null_mean": perm["null_mean"], "perm_null_q95": perm["null_q95"], "pass": bool(a_ok)},
            "B": {"D_pos": pos, "D_frac_pos": (pos / nd if nd else float("nan")), "binom_p": pb, "D_mean": mean_ci(D), "N_mean": mean_ci(N),
                  "D_minus_N": dm, "pass": bool(b_ok)},
            "C": {"R_n": int(len(R)), "R_mean": rm, "h2": h2, "pass": bool(c_ok)}}


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True, help="β の run（config.json を読む）")
    ap.add_argument("--probe", required=True, help="β の run の u10 の組（recheck_probe の --out/--name。拡張子なし）")
    ap.add_argument("--later", required=True, help="β の run の u25 の重み")
    ap.add_argument("--ref-run", required=True)
    ap.add_argument("--ref-probe", required=True)
    ap.add_argument("--ref-later", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--device", default="cuda")
    a = ap.parse_args(argv)
    dev = torch.device(a.device if a.device != "cuda" or torch.cuda.is_available() else "cpu")
    out: dict = {}
    parts = {}
    for name, run, probe, later in (("ref", a.ref_run, a.ref_probe, a.ref_later), ("beta", a.run, a.probe, a.later)):
        states, res = read_probe(Path(probe))
        check_keys(states, Path(probe))
        dl, marks = deltas(states, later_gap(Path(run), Path(probe), Path(later), dev))
        parts[name] = (dl, marks, res)
    dl, marks, _ = parts["ref"]
    h2 = float(dl[marks == "N"].std(ddof=1))
    for name, (dl, marks, res) in parts.items():
        out[name] = run_lines(dl, marks, res, h2)
    out["h2"] = h2
    out["beta_minus_ref_D_mean"] = diff_ci(parts["beta"][0][parts["beta"][1] == "D"], parts["ref"][0][parts["ref"][1] == "D"])
    out["lines_pass"] = {k: out["beta"][k]["pass"] for k in ("A", "B", "C")}
    out["args"] = vars(a)
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    Path(a.out).write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(out["lines_pass"]), flush=True)


if __name__ == "__main__":
    main()
