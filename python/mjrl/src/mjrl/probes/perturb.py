"""揺さぶりの試し（手順 3 の B の 2、オーナー 2026-12-13）：見えている事実を 1 つだけ変えたとき、方策がどれだけ動くか。

観測の組は Rust の例 `perturb_obs`（crates/mj-features/examples）が、牌譜のイベント列を変えて本物の観測のコードで作る。ここでは方策を通し、
判断の種類 × 変え方ごとに、確率の動き（全変動距離 ＝ |差| の和 ÷ 2 の平均）と、最善の手が変わった割合を出す。

動かない＝その事実を使っていない、とは限らない（その場面で答えが変わらない事実もある）。動きの小さい所を、枝の答え・見分けのつかない組と合わせて読む。

cargo run --release -p mj-features --example perturb_obs -- --log games.jsonl --out DIR
python -m mjrl.probes.perturb --dir DIR --run runs/s3 --ckpt runs/s3/ckpt/u0000560.pt --out DIR/u560.json
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch

from ..rollout import forward
from .common import NAMES, load


def read(d: Path) -> tuple[dict, np.ndarray, dict[str, torch.Tensor]]:
    """書き出した組を読む：説明・見出し（判断, 変え方, 種類, 出来事の長さ）・モデルの入力。件数が合わなければエラー"""
    meta = json.loads((d / "meta.json").read_text(encoding="utf-8"))
    raw = lambda n, t: np.fromfile(d / f"{n}.bin", dtype=t)  # noqa: E731
    head = raw("head", "<i4").reshape(-1, 4)
    n = len(head)
    if n == 0 or head[:, 0].max() + 1 != len(meta["keys"]):
        raise ValueError(f"{d}: {n} rows, {len(meta['keys'])} decisions")
    fl = raw("floats", "<f4").reshape(n, sum(w for _, w in meta["dims"]))
    t, o = {}, 0
    for name, w in meta["dims"]:
        t[name] = fl[:, o:o + w]
        o += w
    t["reward_coef"] = t["reward_coef"][:, 0]
    for k in ("opp_facts", "opp_facts_ext"):
        t[k] = t[k].reshape(n, 3, -1)
    st = raw("state", "<i4").reshape(n, 12)
    t |= {"seat": st[:, 0], "kyoku_start_scores": st[:, 1:5], "kyoku_start_info": st[:, 5:10], "kyotaku_now": st[:, 10], "reward_base": st[:, 11]}
    t["events"] = raw("events", "<i2").reshape(n, -1, 6)
    t["events_len"] = head[:, 3]
    t["mask"] = raw("mask", "u1").reshape(n, len(NAMES)).astype(bool)
    t["cand_waits"] = raw("waits", "<u8").reshape(n, -1).astype(np.int64)
    return meta, head, {k: torch.from_numpy(np.ascontiguousarray(v)) for k, v in t.items()}


def merge_red() -> np.ndarray:
    """行動の番号 → 赤 5 をふつうの 5 と見たときの行動の番号（自分の赤を替えた変え方を比べるため）"""
    idx = {n: i for i, n in enumerate(NAMES)}
    plain = lambda n: ":".join(",".join(x[:-1] if len(x) == 3 and x[1] in "mps" and x[2] == "r" else x for x in p.split(",")) for p in n.split(":"))  # noqa: E731
    return np.array([idx.get(plain(n), i) for i, n in enumerate(NAMES)])


def probs(model, t: dict[str, torch.Tensor], chunk: int = 256) -> np.ndarray:
    out = []
    for s in range(0, len(t["events_len"]), chunk):
        sub = {k: v[s:s + chunk] for k, v in t.items()}
        with torch.no_grad():
            lg = forward(model, sub, False, critic=False).logits.float().masked_fill(~sub["mask"], float("-inf"))
        out.append(torch.softmax(lg, -1).numpy())
    return np.concatenate(out)


def moves(head: np.ndarray, p: np.ndarray, variants: list[str], kinds: list[str]) -> dict:
    """変え方 → 種類（と all）→ [判断の数, 確率の動き（全変動距離）の平均, 最善の手が変わった割合]。元の行（base）と判断の番号で突き合わせる"""
    to = merge_red()
    q = np.zeros_like(p)
    np.add.at(q.T, to, p.T)
    b = variants.index("base")
    base = {int(h[0]): i for i, h in enumerate(head) if h[1] == b}
    out: dict = {}
    for vi, v in enumerate(variants):
        if vi == b:
            continue
        rows = np.nonzero(head[:, 1] == vi)[0]
        if not len(rows):
            continue
        ref = np.array([base[int(head[i, 0])] for i in rows])
        tv = np.abs(q[rows] - q[ref]).sum(1) / 2
        top = q[rows].argmax(1) != q[ref].argmax(1)
        k = head[rows, 2]
        sel = {"all": np.ones(len(rows), bool)} | {kinds[j]: k == j for j in range(len(kinds))}
        out[v] = {n: [int(m.sum()), round(float(tv[m].mean()), 4), round(float(top[m].mean()), 4)] for n, m in sel.items() if m.any()}
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", type=Path, required=True)
    ap.add_argument("--run", type=Path, required=True)
    ap.add_argument("--ckpt", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--threads", type=int, default=4)
    a = ap.parse_args()
    torch.set_num_threads(a.threads)
    meta, head, t = read(a.dir)
    _, model, upd, _ = load(a.run, a.ckpt)
    r = moves(head, probs(model, t), meta["variants"], meta["kinds"])
    a.out.write_text(json.dumps({"ckpt": str(a.ckpt), "update": upd, "observation_unchanged": meta["observation_unchanged"], "moves": r},
                                ensure_ascii=False, indent=1), encoding="utf-8")
    ks = ["all", *meta["kinds"]]
    print("変え方: 種類ごとの「確率の動き / 最善が変わった割合（数）」")
    for v, d in r.items():
        print(f"{v}: " + "  ".join(f"{k} {d[k][1]:.3f}/{d[k][2]:.2f}({d[k][0]})" for k in ks if k in d))


if __name__ == "__main__":
    main()
