"""物差しの横に置く「枝の答え」（オーナー 2026-12-13、■0）：もう枝分かれさせて値の分かっている**固定の場面**を、測るモデルに見せ、
**そのモデルの確率の帯ごと**に、その手の値 − 別の手の値（立直 − ダマ、ポン − 見送り）の平均を出す。帯の中で値が正なら、その帯の確率は低すぎる。

値は場面を作ったモデル（u560・s3c/u300）が続きを打ったときのもの。場面も値も測るモデルによらず同じなので、モデルの間で変わるのは帯の分かれ方だけ。
直す目標にはしない。学習には渡さない（mjrl.yardsticks と同じ）。

ファイル：torch.save した {"items": 行ごとの物差しの名前, "diff": 行ごとの値の差, "source", "t": モデルの入力}。観測の版が変わったら入力を作り直す。

  python -m mjrl.branch_ref --runs runs --out runs/branch_ref/v1.pt
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch

from .probes.common import NAMES, mean_ci
from .rollout import ANSWER_KEYS, TENSOR_KEYS, forward

HEAD = np.array([n.split(":")[0] for n in NAMES])
BANDS = ((0.0, 0.1), (0.1, 0.5), (0.5, 0.9), (0.9, 1.0))
PON_ITEM = {"honor_triplet": "honor_triplet_pon", "yakuhai_pair": "yakuhai_pair_pon"}
# モデルの入力だけ（答え・価値の入力は要らない）
KEYS = tuple(k for k in TENSOR_KEYS if k not in (*ANSWER_KEYS, "critic", "aux"))
# 場面の入力のファイル（learn_check、ID で突き合わせて打ち直したもの）と、値のファイル
SOURCES = (("scenes_pon_u560.pt", "pon_u560"), ("scenes_pon_s3c.pt", "pon_s3c_u300"), ("scenes_riichi_s3c.pt", "riichi_s3c_u300"))


def band_of(p: float) -> int:
    """確率の帯の番号（下を含み上を含まない。最後の帯だけ 1.0 を含む）"""
    return next((j for j, (_, hi) in enumerate(BANDS) if p < hi), len(BANDS) - 1)


def item_and_diff(s: dict) -> tuple[str, float] | None:
    """調べの場面 1 つ → （物差しの名前, その手の値 − 別の手の値）。物差しに入らない場面は None"""
    if "cands" in s:
        key = {1: "oorasu_first_riichi", 3: "oorasu_third_riichi"}.get(s["rank_now"]) if s["group"] == "oorasu" else None
        return (key, float(np.mean(s["val"][0]) - np.mean(s["val"][1]))) if key else None
    key = PON_ITEM.get(s["kind"])
    j = [q for q, x in enumerate(s["x_names"]) if x == s["model_x"] and not s["invalid"][q]]
    if key is None or not j:
        return None
    return key, float(np.mean(s["val"][j[0]]) - np.mean(s["val"][s["labels"].index("pass")]))


def make(runs: Path) -> dict:
    items, diff, src, rows = [], [], [], []
    for rf, probe in SOURCES:
        d = torch.load(runs / "learn_check" / rf, weights_only=False)
        sc = json.loads((runs / "s3_probe" / probe / "scenes.json").read_text(encoding="utf-8"))["scenes"]
        keep = []
        for i, j in enumerate(d["scene"]):
            r = item_and_diff(sc[j])
            # ID：行動の組（場面の手の名前）がその行で合法か
            if r is not None:
                acts = d["a"][i].tolist()
                want = sc[j]["cands"] if "cands" in sc[j] else [sc[j]["tile"], "pass"]
                if [NAMES[a] for a in acts] != want or not bool(d["mask"][i][acts].all()):
                    raise ValueError(f"{probe}: scene {j} does not match its row")
                keep.append(i)
                items.append(r[0])
                diff.append(r[1])
                src.append(probe)
        rows.append({k: v[keep] for k, v in d.items() if k in KEYS and torch.is_tensor(v)})
    ks = set(rows[0]).intersection(*rows[1:])
    return {"items": items, "diff": diff, "source": src, "t": {k: torch.cat([r[k] for r in rows]) for k in KEYS if k in ks}}


def bands(model, ref: dict, chunk: int = 256) -> dict[str, list[dict]]:
    """物差しの名前 → 帯ごとの {"lo", "hi", "n", "diff": 平均, "ci": [下, 上]}（場面が 2 つ未満の帯は diff・ci が null）"""
    p = []
    for s in range(0, len(ref["items"]), chunk):
        t = {k: v[s:s + chunk] for k, v in ref["t"].items()}
        with torch.no_grad():
            p.append(torch.softmax(forward(model, t, False, critic=False).logits.float().masked_fill(~t["mask"], float("-inf")), -1).numpy())
    pr = np.concatenate(p)
    out: dict[str, list[dict]] = {}
    for key in dict.fromkeys(ref["items"]):
        head = HEAD == ("pon" if key.endswith("_pon") else "reach")
        ix = [i for i, x in enumerate(ref["items"]) if x == key]
        b = np.array([band_of(float(pr[i][head].sum())) for i in ix])
        v = np.array([ref["diff"][i] for i in ix])
        out[key] = []
        for j, (lo, hi) in enumerate(BANDS):
            m, a, z, n = mean_ci(v[b == j]) if (b == j).sum() > 1 else (None, None, None, int((b == j).sum()))
            out[key].append({"lo": lo, "hi": hi, "n": n, "diff": m, "ci": None if m is None else [a, z]})
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--runs", type=Path, default=Path("runs"))
    ap.add_argument("--out", type=Path, required=True)
    a = ap.parse_args()
    r = make(a.runs)
    a.out.parent.mkdir(parents=True, exist_ok=True)
    torch.save(r, a.out)
    print({k: r["items"].count(k) for k in dict.fromkeys(r["items"])}, sorted(r["t"]))


if __name__ == "__main__":
    main()
