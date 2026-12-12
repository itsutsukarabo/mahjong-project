"""物差しの横に置く「枝の答え」（オーナー 2026-12-13、■0）：もう枝分かれさせて値の分かっている**固定の場面**を、測るモデルに見せ、
**そのモデルの確率の帯ごと**に、その手の値 − 別の手の値（立直 − ダマ、ポン − 見送り）の平均を出す。帯の中で値が正なら、その帯の確率は低すぎる。

値は場面を作ったモデル（u560・s3c/u300）が続きを打ったときのもの。場面も値も測るモデルによらず同じなので、モデルの間で変わるのは帯の分かれ方だけ。
直す目標にはしない。学習には渡さない（mjrl.yardsticks と同じ）。

ファイル：torch.save した {"items": 行ごとの物差しの名前, "diff": 行ごとの値の差, "source", "t": モデルの入力}。観測の版が変わったら入力を作り直す。

--random-set（主の物差しの固定の場面、probes.random_regret）を渡すと、次も足す（同じ半荘を driver が打ち直して入力を作る。分岐はし直さない）：
  - 喰いタンの聴牌のポン・意味のないポンの枝の答え（手の値 ＝ ポンのうち driver の確率が一番高いもの − 見送り。両方が分岐してある場面だけ）
  - "regret"：立直できる（和了はできない）場面の、行動ごとの値。測るモデルの一番の手の後悔と、帯ごとの 立直 − ダマ を出す（riichi_regret）。
    値のない手（場面を作ったときの候補にない手）を選んだ場面は数えず、missing に数を書く

  python -m mjrl.branch_ref --runs runs --out runs/branch_ref/v2.pt --random-set runs/random_regret/v2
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


def pair_diff(acts: list[int], val: np.ndarray, first: np.ndarray) -> float | None:
    """first（行動 → 真偽）に入る手の値 − 入らない手の値。どちらも候補の並び（driver の手・確率の高い順・でたらめな 1 つ）で最初のもの。値を見て選ばない"""
    a = next((j for j, x in enumerate(acts) if first[x]), None)
    b = next((j for j, x in enumerate(acts) if not first[x]), None)
    return None if a is None or b is None else float(val[a].mean() - val[b].mean())


def random_rows(d: Path, threads: int = 4) -> tuple[dict, dict]:
    """主の物差しの場面の組 → （物差しの行 {"items", "diff", "source", "t"}, 立直できる場面 {"sid", "acts", "val", "t"}）"""
    from .probes import random_regret as rr
    from .probes.common import load
    from .probes.pon import scene_of, yakuhai_kinds
    from .stage3 import KState
    from .yardsticks import pon_keys

    meta = json.loads((d / "set.json").read_text(encoding="utf-8"))
    cfg, driver, _, layout = load(Path(meta["run"]), Path(meta["ckpt"]))
    pon = {"items": [], "diff": [], "source": [], "t": []}
    ri = {"sid": [], "acts": [], "val": [], "t": []}
    tensors = lambda row: {k: torch.from_numpy(row[k].copy()) for k in KEYS if k in row}  # noqa: E731
    for bi, gs in enumerate(rr.blocks(meta["games"], meta["block"])):
        sp = d / f"scenes_{bi:04d}.json"
        if not sp.exists():
            continue
        base, seen = json.loads(sp.read_text(encoding="utf-8")), set()

        def want(sid, row, legal, act, pr):
            s = base[sid]
            if act != s["driver"] or [int(x) for x in legal] != s["legal"]:
                raise ValueError(f"scene {sid} does not match its row")
            seen.add(sid)
            val = np.array(s["val"], float)
            if s["kind"] == "riichi":
                ri["sid"].append(sid)
                ri["acts"].append(s["acts"])
                ri["val"].append(val)
                ri["t"].append(tensors(row))
            elif s["kind"] == "pon":
                seat = int(row["seat"][0])
                st = KState.from_row(row["kyoku_start_scores"][0], row["kyoku_start_info"][0], rr.N)
                one = {k: row[k][0] for k in ("policy", "events", "cand_x", "debug_analysis")} | {"events_len": int(row["events_len"][0])}
                sc = scene_of(one, layout, st, seat, {int(x) for x in legal})
                v = [x for x in s["acts"] if HEAD[x] in ("pon", "pass")]
                df = pair_diff(v, val[[s["acts"].index(x) for x in v]], HEAD == "pon") if sc is not None else None
                if df is not None:
                    for key in pon_keys(sc, bool(row["mask"][0][NAMES.index("daiminkan")]), sc["kind"] in yakuhai_kinds(st, seat)):
                        if key in ("kuitan_tenpai_pon", "meaningless_pon"):
                            pon["items"].append(key)
                            pon["diff"].append(df)
                            pon["source"].append(f"random:{d.name}")
                            pon["t"].append(tensors(row))
            return []

        rr.play(driver, cfg, None, gs, meta["seed"], meta["frac"], meta["reps"], threads, want, debug=True)
        if seen != base.keys():
            raise ValueError(f"block {bi}: the set of scenes differs")
        print(f"block {bi} riichi {len(ri['sid'])} pon {len(pon['items'])}", flush=True)
    for x in (pon, ri):
        x["t"] = {k: torch.cat([r[k] for r in x["t"]]) for k in x["t"][0]} if x["t"] else {}
    return pon, ri


def probs_of(model, t: dict, n: int, chunk: int = 256) -> np.ndarray:
    p = []
    for s in range(0, n, chunk):
        q = {k: v[s:s + chunk] for k, v in t.items()}
        with torch.no_grad():
            p.append(torch.softmax(forward(model, q, False, critic=False).logits.float().masked_fill(~q["mask"], float("-inf")), -1).numpy())
    return np.concatenate(p)


def riichi_regret(model, rg: dict) -> dict:
    """立直できる場面（固定）での、このモデルの一番の手の後悔（繰り返しの半分で一番良い候補を選び、残りで測る。probes.random_regret と同じ）と、
    場面を作ったモデルの手との差 gain、確率の帯（P(立直)）ごとの 立直 − ダマ"""
    from .probes.random_regret import cross_regret

    pr = probs_of(model, rg["t"], len(rg["sid"]))
    reach = HEAD == "reach"
    rows, miss, by = [], 0, [[] for _ in BANDS]
    for acts, val, p in zip(rg["acts"], rg["val"], pr):
        df = pair_diff(acts, val, reach)
        if df is not None:
            by[band_of(float(p[reach].sum()))].append(df)
        m = int(p.argmax())
        if m not in acts:
            miss += 1
            continue
        i = acts.index(m)
        rows.append((cross_regret(val, i), float(val[i].mean() - val[0].mean()), cross_regret(val, 0)))
    z = [mean_ci([r[j] for r in rows]) for j in range(3)]
    return {"n": len(rows), "missing": miss, **{k: {"mean": x[0], "ci": x[1:3]} for k, x in zip(("regret", "gain", "driver_regret"), z)},
            "bands": [{"lo": lo, "hi": hi, "n": len(x), "diff": mean_ci(x)[0] if len(x) > 1 else None, "ci": mean_ci(x)[1:3] if len(x) > 1 else None}
                      for (lo, hi), x in zip(BANDS, by)]}


def bands(model, ref: dict, chunk: int = 256) -> dict[str, list[dict]]:
    """物差しの名前 → 帯ごとの {"lo", "hi", "n", "diff": 平均, "ci": [下, 上]}（場面が 2 つ未満の帯は diff・ci が null）"""
    pr = probs_of(model, ref["t"], len(ref["items"]), chunk)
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
    ap.add_argument("--random-set", type=Path, default=None)
    ap.add_argument("--threads", type=int, default=4)
    a = ap.parse_args()
    torch.set_num_threads(a.threads)
    r = make(a.runs)
    if a.random_set is not None:
        pon, r["regret"] = random_rows(a.random_set, a.threads)
        if pon["items"]:
            for k in ("items", "diff", "source"):
                r[k] += pon[k]
            r["t"] = {k: torch.cat([v, pon["t"][k]]) for k, v in r["t"].items() if k in pon["t"]}
        print({"riichi": len(r["regret"]["sid"])})
    a.out.parent.mkdir(parents=True, exist_ok=True)
    torch.save(r, a.out)
    print({k: r["items"].count(k) for k in dict.fromkeys(r["items"])}, sorted(r["t"]))


if __name__ == "__main__":
    main()
