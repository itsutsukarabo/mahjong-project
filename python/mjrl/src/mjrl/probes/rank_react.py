"""持ち点の揺さぶり：着順の条件で答えが変わりうる場面で、持ち点を入れ替えたときに手と確率がどれだけ変わるか
（STAGE3_PLAN §11.2「OBS_V2 の情報を使い始めたか」の測り 1、決めた日 2026-12-16。場面・入れ替え方・数・値の決め方はそこに書いた）。

  python -m mjrl.probes.rank_react logs DIR --run runs/s3 --ckpt runs/s3/ckpt/u0000560.pt --games 2000
  cargo run --release -p mj-features --example perturb_obs -- --rank-scenes --log DIR/games_0000.jsonl [...] --out DIR/rows
  python -m mjrl.probes.rank_react scenes DIR            # モデルを見ずに、条件が変わる場面を選ぶ（scenes.json）
  python -m mjrl.probes.rank_react measure DIR --name s3d3_u450 --run runs/s3d3 --ckpt runs/s3d3/models/snap_u0000450.pt
  python -m mjrl.probes.rank_react compare DIR --a s3d3_u450 --b s3d2d_u450
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import mj_py
import numpy as np
import torch

from ..model import x_env_kw
from ..riichi_branch import crn_uniform
from .common import NAMES, load, policy
from .perturb import probs, read

N = 3
SEED = 20261218
KINDS = ("W", "R", "D")
VARIANTS = ("own_score_swap", "opp_scores_swap")
MIN_CHANGE = 0.1
MAX_PER_KIND = 1500
TILES = 37
WIN = np.array([n in ("ron", "tsumo") for n in NAMES])
REACH = np.array([n.startswith("reach") for n in NAMES])


def tile_actions(prefix: str) -> np.ndarray:
    """牌の番号 → その牌の行動（手出し・ツモ切り）の番号 2 つ"""
    from ..stats import TILE_NAMES

    ix = {n: i for i, n in enumerate(NAMES)}
    return np.array([[ix[f"{prefix}:{t}"], ix[f"{prefix}:{t}:tsumogiri"]] for t in TILE_NAMES[:TILES]])


def rank_part(tile_x: np.ndarray) -> np.ndarray:
    """tile_x（行, 牌 37, 欄）→ 点差の条件（行, 牌, 道 4, ダマ・立直 2, [上がる・下がる・終わる・順位の期待値・点差]）"""
    n, t, p = tile_x.shape
    return tile_x[:, :, p - 40 :].reshape(n, t, 4, 2, 5).astype(np.float32)


def condition_change(kind: str, mask: np.ndarray, tx0: np.ndarray, tx1: np.ndarray, ax0: np.ndarray, ax1: np.ndarray) -> float:
    """1 つの判断で、元（0）と入れ替えた後（1）の着順の条件の違い。W は［終わるか、順位の変化］の違い（1 以上なら変わった）、
    R は立直 − ダマ、D は候補 − 候補の平均の、［上がる・下がる・終わる割合］の違いの最大"""
    if kind == "W":
        d = [np.abs(np.round([ax1[s, 9] - ax0[s, 9], (ax1[s, 11] - ax0[s, 11]) * 3])).max() for s in (0, 1) if ax0[s, 0] > 0.5]
        return float(max(d, default=0.0))
    dahai = mask[tile_actions("dahai")].any(1)
    r0, r1 = rank_part(tx0[None])[0], rank_part(tx1[None])[0]
    if kind == "R":
        t = dahai & mask[tile_actions("reach")].any(1)
        c = [(r[t, :, 1, :3] - r[t, :, 0, :3]) for r in (r0, r1)]
    else:
        t = dahai & (r0[:, :, :, 3] > 0).any((1, 2))
        c = [r[t, :, 0, :3] - r[t, :, 0, :3].mean(0, keepdims=True) for r in (r0, r1)]
    return float(np.abs(c[1] - c[0]).max()) if t.any() else 0.0


def rows(d: Path):
    meta, head, t = read(d / "rows")
    st, tx, ax, ev = meta["x_dims"]
    x = np.memmap(d / "rows" / "x.bin", np.float32, "r").reshape(len(head), st + tx + ax + ev)
    b = st + tx
    t |= {"state_x": torch.from_numpy(np.array(x[:, :st])),
          # 学習と同じ f16（mj-py の obs_x）
          "tile_x": torch.from_numpy(np.array(x[:, st:b], np.float16).reshape(len(head), TILES, -1)),
          "act_x": torch.from_numpy(np.array(x[:, b : b + ax], np.float16).reshape(len(head), 12, -1)),
          "events_x": torch.from_numpy(np.array(x[:, b + ax :], np.int16))}
    return meta, head, t


def logs(a) -> None:
    torch.set_num_threads(a.threads)
    cfg, model, _, _ = load(Path(a.run), Path(a.ckpt))
    e = cfg.env
    a.dir.mkdir(parents=True, exist_ok=True)
    for s in range(0, a.games, 100):
        p = a.dir / f"games_{s // 100:04d}.jsonl"
        if p.exists():
            continue
        env = mj_py.VecEnv(rules=e.rules, num_tables=64, seed=e.seed, threads=a.threads, reward=e.reward, max_events=e.max_events, overrides=e.overrides(),
                           schedule=[(g, mj_py.game_seed(SEED, g), [False] * N) for g in range(s, min(s + 100, a.games))], record_logs=True,
                           **x_env_kw(cfg, model))
        out, b = {}, env.observe()
        while True:
            out |= {int(f["game_id"]): f["log_jsonl"].strip() for f in b["finished"]}
            if env.is_done:
                break
            b = env.step(b["decision_id"], policy(model, b)[0].argmax(1).astype(np.int64))
        assert len(out) == min(s + 100, a.games) - s
        t = p.with_suffix(".tmp")
        t.write_text("\n\n".join(out[g] for g in sorted(out)) + "\n", encoding="utf-8", newline="\n")
        t.replace(p)
        print(p.name, flush=True)


def scenes(a) -> None:
    """変え方 × 種類 → [条件が変わる場面, 変わらない場面]（判断の番号。対局・局・出来事・席のハッシュの小さい順に最大 MAX_PER_KIND）"""
    meta, head, t = rows(a.dir)
    vi = {v: i for i, v in enumerate(meta["variants"])}
    at = {(int(h[0]), int(h[1])): i for i, h in enumerate(head)}
    tx, ax, mask = t["tile_x"].numpy(), t["act_x"].numpy(), t["mask"].numpy()
    out: dict = {"total": {}}
    for v in VARIANTS:
        for j, k in enumerate(KINDS):
            got: tuple[list, list] = ([], [])
            for d in np.unique(head[head[:, 2] == j, 0]):
                i0, i1 = at[int(d), vi["base"]], at.get((int(d), vi[v]))
                if i1 is None:
                    continue
                assert (mask[i0] == mask[i1]).all()
                if k == "W" and not (mask[i0] & ~WIN).any():
                    continue
                c = condition_change(k, mask[i0], tx[i0], tx[i1], ax[i0], ax[i1])
                got[0 if c >= MIN_CHANGE else 1].append(int(d))
            out["total"][f"{v}|{k}"] = [len(x) for x in got]
            out[f"{v}|{k}"] = [sorted(x, key=lambda d: crn_uniform(SEED, *meta["keys"][d], 4242))[:MAX_PER_KIND] for x in got]
    (a.dir / "scenes.json").write_text(json.dumps(out), encoding="utf-8")
    print(json.dumps(out["total"]))


def measure(a) -> None:
    torch.set_num_threads(a.threads)
    meta, head, t = rows(a.dir)
    sc = json.loads((a.dir / "scenes.json").read_text(encoding="utf-8"))
    vi = {v: i for i, v in enumerate(meta["variants"])}
    at = {(int(h[0]), int(h[1])): i for i, h in enumerate(head)}
    need = sorted({at[d, vi[x]] for v in VARIANTS for k in KINDS for g in sc[f"{v}|{k}"] for d in g for x in ("base", v)})
    _, model, _, _ = load(Path(a.run), Path(a.ckpt))
    ix = torch.tensor(need)
    p = dict(zip(need, probs(model, {k: v[ix] for k, v in t.items()})))
    tx = t["tile_x"].numpy()
    out: dict = {"ckpt": a.ckpt}
    for v in VARIANTS:
        for k in KINDS:
            for c, g in zip(("changed", "same"), sc[f"{v}|{k}"]):
                r = []
                for d in g:
                    i0, i1 = at[d, vi["base"]], at[d, vi[v]]
                    q0, q1 = p[i0], p[i1]
                    s = REACH if k == "R" else ~WIN
                    up = 0.0
                    if k == "R":
                        both = t["mask"][i0].numpy()[tile_actions("reach")].any(1)
                        u = [(x[both, :, 1, 0] - x[both, :, 0, 0]).mean() for x in (rank_part(tx[i : i + 1])[0] for i in (i0, i1))]
                        up = float(u[1] - u[0])
                    r.append([meta["keys"][d][0], float(np.abs(q1 - q0).sum() / 2), int(q0.argmax() != q1.argmax()), float(q0[s].sum()), float(q1[s].sum()), up])
                out[f"{v}|{k}|{c}"] = r
    (a.dir / f"react_{a.name}.json").write_text(json.dumps(out), encoding="utf-8")
    print(json.dumps(summary(out), ensure_ascii=False))


def summary(o: dict) -> dict:
    """主の値（条件が変わる場面、種類ごとの平均の 3 つの平均）と、種類ごとの［場面, 確率の動き, 一番の手が変わった割合］"""
    s: dict = {}
    for v in VARIANTS:
        for c in ("changed", "same"):
            x = {k: np.array(o[f"{v}|{k}|{c}"], float).reshape(-1, 6) for k in KINDS}
            s[f"{v}|{c}"] = {"mean": round(float(np.mean([y[:, 1].mean() for y in x.values() if len(y)])), 5),
                             **{k: [len(y), round(float(y[:, 1].mean()), 5), round(float(y[:, 2].mean()), 4)] for k, y in x.items() if len(y)}}
            y = x["R"]
            if len(y) > 2 and y[:, 5].std() > 0 and (y[:, 4] - y[:, 3]).std() > 0:
                s[f"{v}|{c}"]["riichi_vs_up_corr"] = round(float(np.corrcoef(y[:, 5], y[:, 4] - y[:, 3])[0, 1]), 4)
    return s


def diff_ci(a: dict, b: dict, v: str, c: str, reps: int = 2000, seed: int = 1) -> list[float]:
    """種類ごとの平均の平均の差 a − b と、半荘ごとの抜き直しの 95%：[値, 下, 上]"""
    A, B = ([np.array(o[f"{v}|{k}|{c}"], float).reshape(-1, 6) for k in KINDS] for o in (a, b))
    A, B = [x for x in A if len(x)], [y for y in B if len(y)]  # 場面のない種類は平均に入れない（summary と同じ）
    assert len(A) == len(B) and all(len(x) == len(y) and (x[:, 0] == y[:, 0]).all() for x, y in zip(A, B)), "同じ場面で比べる"
    games = np.unique(np.concatenate([x[:, 0] for x in A]))
    S, C = np.zeros((len(A), len(games))), np.zeros((len(A), len(games)))
    for i, (x, y) in enumerate(zip(A, B)):
        g = np.searchsorted(games, x[:, 0])
        np.add.at(S[i], g, x[:, 1] - y[:, 1])
        np.add.at(C[i], g, 1)
    w = np.random.default_rng(seed).multinomial(len(games), np.full(len(games), 1 / len(games)), size=reps)
    z = ((w @ S.T) / np.maximum(w @ C.T, 1)).mean(1)
    return [float((S.sum(1) / C.sum(1)).mean()), *(float(q) for q in np.quantile(z, [0.025, 0.975]))]


def excess_ci(a: dict, b: dict, v: str, reps: int = 2000, seed: int = 1) -> list[float]:
    """（条件が変わる場面の a − b）−（変わらない場面の a − b）と、その 95%：[値, 下, 上]。STAGE3_PLAN §11.2 の測り 1 の決め方。
    2 つの場面の組は同じ半荘から出るので、半荘を同時に抜き直す（別々の幅を足し引きしない）"""
    games = np.unique(np.concatenate([np.array(a[f"{v}|{k}|{c}"], float).reshape(-1, 6)[:, 0] for k in KINDS for c in ("changed", "same")]))
    w = np.random.default_rng(seed).multinomial(len(games), np.full(len(games), 1 / len(games)), size=reps)
    val, z = {}, {}
    for c in ("changed", "same"):
        m, r = [], []
        for k in KINDS:
            x, y = (np.array(o[f"{v}|{k}|{c}"], float).reshape(-1, 6) for o in (a, b))
            assert len(x) == len(y) and (x[:, 0] == y[:, 0]).all(), "同じ場面で比べる"
            if not len(x):
                continue
            g = np.searchsorted(games, x[:, 0])
            s, n = np.bincount(g, x[:, 1] - y[:, 1], len(games)), np.bincount(g, minlength=len(games))
            m.append(s.sum() / n.sum())
            r.append((w @ s) / np.maximum(w @ n, 1))
        val[c], z[c] = np.mean(m), np.mean(r, 0)
    return [float(val["changed"] - val["same"]), *(float(q) for q in np.quantile(z["changed"] - z["same"], [0.025, 0.975]))]


def compare(a) -> None:
    A, B = (json.loads((a.dir / f"react_{n}.json").read_text(encoding="utf-8")) for n in (a.a, a.b))
    print(json.dumps({f"{v}|{c}": [round(x, 5) for x in diff_ci(A, B, v, c)] for v in VARIANTS for c in ("changed", "same")}
                     | {f"{v}|changed-same": [round(x, 5) for x in excess_ci(A, B, v)] for v in VARIANTS}))


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    for n, f in (("logs", logs), ("scenes", scenes), ("measure", measure), ("compare", compare)):
        p = sub.add_parser(n)
        p.set_defaults(f=f)
        p.add_argument("dir", type=Path)
        p.add_argument("--threads", type=int, default=4)
        if n in ("logs", "measure"):
            p.add_argument("--run", required=True)
            p.add_argument("--ckpt", required=True)
        if n == "logs":
            p.add_argument("--games", type=int, default=2000)
        if n == "measure":
            p.add_argument("--name", required=True)
        if n == "compare":
            p.add_argument("--a", required=True)
            p.add_argument("--b", required=True)
    a = ap.parse_args()
    a.f(a)


if __name__ == "__main__":
    main()
