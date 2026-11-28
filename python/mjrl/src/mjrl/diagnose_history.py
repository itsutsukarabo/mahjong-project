"""学習の記録からの推移（GPU を使わない）：stats.jsonl と、50 更新ごとの自己対戦の注釈（各判断の行動確率）。

uv run python -m mjrl.diagnose_history --run runs/s1a-night1

- stats.jsonl：学習率・エントロピー係数・エントロピー・近似 KL・クリップの割合・価値の説明分散・共有の幹にかかる勾配の割合（D-061）・
  副露率・和了率・シャンテン数を悪化させる打牌の割合
- samples/u*/*.annot.jsonl：判断の種類ごとのエントロピー（注釈の policy から）と、ポンできる場面でのポンの確率（役牌とそれ以外）。
  1時点あたり 4局（抽選 2・一番確率の高い行動 2、どちらも注釈の確率はそのモデルの方策）なので数は少ない
結果：runs/<name>/diagnose/history.json と history_*.png
"""

from __future__ import annotations

import argparse
import json
import math
from collections import defaultdict
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

from .stats import read_jsonl  # noqa: E402

plt.rcParams["font.family"] = ["Yu Gothic", "Meiryo", "Noto Sans CJK JP", "DejaVu Sans"]
plt.rcParams["axes.grid"] = True
HONORS = ("E", "S", "W", "N", "P", "F", "C")


def dtype(choices: list[str]) -> str:
    kinds = {c.split(":")[0] for c in choices}
    if "pass" in kinds:
        if "ron" in kinds:
            return "ron"
        if kinds & {"pon", "daiminkan"}:
            return "pon_or_daiminkan"
        return "pass_other"
    if "tsumo" in kinds:
        return "tsumo"
    if "reach" in kinds:
        return "riichi"
    if "kita" in kinds:
        return "kita"
    return "discard"


def ent(policy: list) -> float:
    return -sum(p * math.log(p) for _, p in policy if p > 0)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    a = ap.parse_args()
    run = Path(a.run)
    out = run / "diagnose"
    out.mkdir(exist_ok=True)
    st = read_jsonl(run / "stats.jsonl")
    # ---- 注釈から
    hist: dict[int, dict] = {}
    for d in sorted((run / "samples").glob("u*")):
        u = int(d.name[1:])
        e = defaultdict(list)
        pon = {"yakuhai": [], "other": []}
        for ap_ in d.glob("*.annot.jsonl"):
            log = [json.loads(x) for x in ap_.with_name(ap_.name.replace(".annot.", ".mjlog.")).read_text(encoding="utf-8").splitlines()]
            oya = {r["kyoku_idx"]: r["oya"] for r in log if r["type"] == "kyoku_start"}
            for r in (json.loads(x) for x in ap_.read_text(encoding="utf-8").splitlines()):
                t = dtype(r["choices"])
                e[t].append(ent(r["policy"]))
                if t == "pon_or_daiminkan":
                    pt = next(c for c in r["choices"] if c.startswith("pon:")).split(":")[1].split(",")[0] if any(c.startswith("pon:") for c in r["choices"]) else None
                    jikaze = HONORS[(r["seat"] - oya[r["kyoku_idx"]]) % 3]
                    yak = pt in ("P", "F", "C", "E", jikaze)
                    p = sum(x for c, x in r["policy"] if c.startswith("pon:"))
                    pon["yakuhai" if yak else "other"].append(p)
        hist[u] = {
            "entropy": {k: (sum(v) / len(v), len(v)) for k, v in e.items()},
            "pon": {k: (sum(v) / len(v) if v else None, len(v)) for k, v in pon.items()},
        }
    (out / "history.json").write_text(json.dumps(hist, ensure_ascii=False, indent=1), encoding="utf-8")
    us = sorted(hist)

    def series(path):
        xs, ys = [], []
        for r in st:
            v = r
            for p in path:
                v = v.get(p) if isinstance(v, dict) else None
            if v is not None:
                xs.append(r["update"])
                ys.append(v)
        return xs, ys

    def sm(ys, k=20):
        o, s = [], 0.0
        for i, y in enumerate(ys):
            s += y
            if i >= k:
                s -= ys[i - k]
            o.append(s / min(i + 1, k))
        return o

    fig, axs = plt.subplots(2, 3, figsize=(16, 8))
    for ax, (title, items) in zip(
        axs.flat,
        [
            ("学習率・エントロピー係数", [("学習率×1000", ("train", "lr"), 1000), ("エントロピー係数×100", ("train", "ent_coef"), 100)]),
            ("エントロピー（学習の行の平均）", [("entropy", ("train", "entropy"), 1)]),
            ("近似 KL・クリップの割合", [("approx_kl", ("train", "approx_kl"), 1), ("clip_frac", ("train", "clip_frac"), 1)]),
            ("価値の説明分散", [("explained_variance", ("train", "explained_variance"), 1)]),
            ("副露率・和了率（学習の対局）", [("副露率", ("play", "latest", "call_rate"), 1), ("和了率", ("play", "latest", "hora_rate"), 1)]),
            ("シャンテン数を悪化させる打牌（他家の立直なし）", [("抽選", ("discard", "sample", "no_riichi", "rate"), 1), ("一番確率の高い行動", ("discard", "greedy", "no_riichi", "rate"), 1)]),
        ],
    ):
        for label, path, mul in items:
            xs, ys = series(path)
            ax.plot(xs, sm([y * mul for y in ys]), label=label)
        ax.set_title(title)
        ax.set_xlabel("更新の回数")
        ax.legend(fontsize=8)
    fig.tight_layout()
    fig.savefig(out / "history_train.png", dpi=100)
    plt.close(fig)

    fig, ax = plt.subplots(figsize=(10, 4))
    for k in ("policy", "value", "entropy", "opp_hand", "opp_shanten", "opp_tenpai", "opp_waits"):
        xs, ys = series(("train", f"grad_share_{k}"))
        ax.plot(xs, sm(ys), label=k)
    ax.set_title("共有の幹にかかる勾配の大きさの割合（D-061、20 更新の移動平均）")
    ax.set_xlabel("更新の回数")
    ax.legend(fontsize=8)
    fig.tight_layout()
    fig.savefig(out / "history_grad_share.png", dpi=100)
    plt.close(fig)

    fig, axs = plt.subplots(1, 2, figsize=(14, 4))
    for t in ("discard", "riichi", "pon_or_daiminkan", "kita", "tsumo", "ron"):
        pts = [(u, hist[u]["entropy"][t][0]) for u in us if t in hist[u]["entropy"]]
        axs[0].plot([p[0] for p in pts], [p[1] for p in pts], "o-", ms=3, label=t)
    axs[0].set_title("判断の種類ごとのエントロピー（50 更新ごとの自己対戦 4 局の注釈）")
    axs[0].set_xlabel("更新の回数")
    axs[0].legend(fontsize=8)
    for k in ("yakuhai", "other"):
        pts = [(u, hist[u]["pon"][k][0]) for u in us if hist[u]["pon"][k][0] is not None]
        axs[1].plot([p[0] for p in pts], [p[1] for p in pts], "o-", ms=3, label=f"{k}（役牌）" if k == "yakuhai" else "役牌以外")
    axs[1].set_yscale("symlog", linthresh=1e-3)
    axs[1].set_title("ポンできる場面でのポンの確率（同上）")
    axs[1].set_xlabel("更新の回数")
    axs[1].legend(fontsize=8)
    fig.tight_layout()
    fig.savefig(out / "history_decisions.png", dpi=100)
    plt.close(fig)
    print("wrote", out)


if __name__ == "__main__":
    main()
