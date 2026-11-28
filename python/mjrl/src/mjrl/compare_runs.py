"""2つの実験を同じ更新の回数で比べる（RL_TRAINING §11。GPU を使わない）。

uv run python -m mjrl.compare_runs --runs runs/s1a-night1,runs/s1a2 --updates 50,100,200,300,500 --out runs/s1a2/compare

- 学習の対局（stats.jsonl、その更新の前後 ±10 更新の平均）：和了率・副露率・立直率・平均打点・放銃率・シャンテン数を悪化させる打牌の割合
- 評価（eval.jsonl、その更新の評価。対 RuleBot、抽選と一番確率の高い行動）：和了率・放銃率・副露率・平均順位・局収支・レーティング
- 注釈（samples/ のその更新の前後の牌譜）：ポンの判断のエントロピー・ポンの確率（役牌とそれ以外）
- 補足（あれば）：<run>/diagnose/compare_diag.json（mjrl.diagnose・diagnose_break をスナップショットで回した結果）
結果：<out>/compare.json と compare_*.png
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

from .diagnose_history import HONORS, dtype, ent  # noqa: E402
from .stats import read_jsonl  # noqa: E402

plt.rcParams["font.family"] = ["Yu Gothic", "Meiryo", "DejaVu Sans"]
plt.rcParams["axes.grid"] = True


def window_mean(rows: list[dict], u: int, f, w: int = 10):
    v = [f(r) for r in rows if abs(r["update"] - u) <= w]
    v = [x for x in v if x is not None]
    return sum(v) / len(v) if v else None


def play_stats(rows, u):
    lat = lambda k: (lambda r: r["play"].get("latest", {}).get(k))  # noqa: E731
    return {
        "hora_rate": window_mean(rows, u, lat("hora_rate")),
        "deal_in_rate": window_mean(rows, u, lat("deal_in_rate")),
        "call_rate": window_mean(rows, u, lat("call_rate")),
        "riichi_rate": window_mean(rows, u, lat("riichi_rate")),
        "avg_hora_points": window_mean(rows, u, lat("avg_hora_points")),
        "worsen_sample": window_mean(rows, u, lambda r: r.get("discard", {}).get("sample", {}).get("no_riichi", {}).get("rate")),
        "worsen_greedy": window_mean(rows, u, lambda r: r.get("discard", {}).get("greedy", {}).get("no_riichi", {}).get("rate")),
        "call_entropy": window_mean(rows, u, lambda r: r["train"].get("call_entropy")),
        "call_below_floor": window_mean(rows, u, lambda r: r["train"].get("call_below_floor_frac")),
    }


def eval_stats(ev, u):
    rows = [e for e in ev if e["update"] == u]
    if not rows:
        return None
    e = rows[0]
    out = {}
    for mode, res in [(e.get("mode", "sample"), e["results"]), *e.get("results_by_mode", {}).items()]:
        m = res["rulebot"]["metrics"]
        out[mode] = {k: {"a": m[k]["a"], "rulebot": m[k]["b"]} for k in ("hora_rate", "deal_in_rate", "call_rate", "riichi_rate", "avg_rank", "score_delta")}
        out[mode]["rating"] = (e.get("rating_by_mode") or {}).get(mode, e.get("rating") if mode == e.get("mode", "sample") else None)
    return out


def annot_stats(run: Path, u: int, w: int = 25):
    """その更新の前後 w 更新の牌譜の注釈から、ポンの判断のエントロピーとポンの確率"""
    ents, pon = [], {"yakuhai": [], "other": []}
    for d in sorted((run / "samples").glob("u*")):
        if abs(int(d.name[1:]) - u) > w:
            continue
        for ap in d.glob("*.annot.jsonl"):
            log = [json.loads(x) for x in ap.with_name(ap.name.replace(".annot.", ".mjlog.")).read_text(encoding="utf-8").splitlines()]
            oya = {r["kyoku_idx"]: r["oya"] for r in log if r["type"] == "kyoku_start"}
            for r in (json.loads(x) for x in ap.read_text(encoding="utf-8").splitlines()):
                if "policy" not in r or dtype(r["choices"]) != "pon_or_daiminkan":
                    continue
                ents.append(ent(r["policy"]))
                pc = [c for c in r["choices"] if c.startswith("pon:")]
                if not pc:
                    continue
                t = pc[0].split(":")[1].split(",")[0]
                yak = t in ("P", "F", "C", "E", HONORS[(r["seat"] - oya[r["kyoku_idx"]]) % 3])
                pon["yakuhai" if yak else "other"].append(sum(x for c, x in r["policy"] if c.startswith("pon:")))
    mean = lambda v: sum(v) / len(v) if v else None  # noqa: E731
    return {"pon_entropy": mean(ents), "n_pon_decisions": len(ents),
            "p_pon_yakuhai": mean(pon["yakuhai"]), "n_yakuhai": len(pon["yakuhai"]),
            "p_pon_other": mean(pon["other"]), "n_other": len(pon["other"])}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--runs", required=True)
    ap.add_argument("--updates", default="50,100,200,300,500")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    runs = [Path(x) for x in a.runs.split(",")]
    ups = [int(x) for x in a.updates.split(",")]
    res = {}
    for run in runs:
        st = read_jsonl(run / "stats.jsonl")
        ev = read_jsonl(run / "eval.jsonl")
        res[run.name] = {str(u): {"play": play_stats(st, u), "eval": eval_stats(ev, u), "annot": annot_stats(run, u)} for u in ups}
        diag = run / "diagnose" / "compare_diag.json"
        if diag.exists():
            res[run.name]["_diag"] = json.loads(diag.read_text(encoding="utf-8"))
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "compare.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")

    # ---- 推移のグラフ（stats.jsonl と eval.jsonl、500 更新まで）
    fig, axs = plt.subplots(2, 3, figsize=(17, 8))
    items = [
        ("和了率（学習の対局）", lambda r: r["play"].get("latest", {}).get("hora_rate")),
        ("副露率（学習の対局）", lambda r: r["play"].get("latest", {}).get("call_rate")),
        ("立直率（学習の対局）", lambda r: r["play"].get("latest", {}).get("riichi_rate")),
        ("平均打点（学習の対局）", lambda r: r["play"].get("latest", {}).get("avg_hora_points")),
        ("シャンテン数を悪化させる打牌（抽選、他家の立直なし）", lambda r: r.get("discard", {}).get("sample", {}).get("no_riichi", {}).get("rate")),
        ("放銃率（学習の対局）", lambda r: r["play"].get("latest", {}).get("deal_in_rate")),
    ]
    for ax, (title, f) in zip(axs.flat, items):
        for run in runs:
            st = [r for r in read_jsonl(run / "stats.jsonl") if r["update"] <= max(ups)]
            xs = [r["update"] for r in st if f(r) is not None]
            ys = [f(r) for r in st if f(r) is not None]
            k = 10
            sm = [sum(ys[max(0, i - k + 1) : i + 1]) / len(ys[max(0, i - k + 1) : i + 1]) for i in range(len(ys))]
            ax.plot(xs, sm, label=run.name)
        ax.set_title(title)
        ax.set_xlabel("更新の回数")
        ax.legend(fontsize=8)
    fig.tight_layout()
    fig.savefig(out / "compare_play.png", dpi=100)
    plt.close(fig)

    fig, axs = plt.subplots(1, 3, figsize=(17, 4.5))
    for ax, (title, key) in zip(axs, [("評価：和了率（対 RuleBot）", "hora_rate"), ("評価：平均順位（対 RuleBot）", "avg_rank"), ("評価：放銃率（対 RuleBot）", "deal_in_rate")]):
        for run in runs:
            ev = [e for e in read_jsonl(run / "eval.jsonl") if e["update"] <= max(ups)]
            for mode, style in (("sample", "o-"), ("greedy", "s--")):
                pts = []
                for e in ev:
                    res_m = e["results"] if e.get("mode", "sample") == mode else e.get("results_by_mode", {}).get(mode)
                    if res_m:
                        pts.append((e["update"], res_m["rulebot"]["metrics"][key]["a"]))
                if pts:
                    ax.plot([p[0] for p in pts], [p[1] for p in pts], style, ms=3, label=f"{run.name}・{mode}")
        ax.set_title(title)
        ax.set_xlabel("更新の回数")
        ax.legend(fontsize=7)
    fig.tight_layout()
    fig.savefig(out / "compare_eval.png", dpi=100)
    plt.close(fig)

    fig, axs = plt.subplots(1, 2, figsize=(14, 4.5))
    for run in runs:
        pts = [(u, annot_stats(run, u, 12)) for u in range(0, max(ups) + 1, 25)]
        axs[0].plot([u for u, s in pts if s["pon_entropy"] is not None], [s["pon_entropy"] for u, s in pts if s["pon_entropy"] is not None], "o-", ms=3, label=run.name)
        for k, style in (("p_pon_yakuhai", "o-"), ("p_pon_other", "s--")):
            axs[1].plot([u for u, s in pts if s[k] is not None], [s[k] for u, s in pts if s[k] is not None], style, ms=3, label=f"{run.name}・{'役牌' if 'yakuhai' in k else '役牌以外'}")
    axs[0].axhline(0.3, color="k", lw=1, ls=":")
    axs[0].set_title("ポンの判断のエントロピー（牌譜の注釈。点線は D-070 の下限 0.3）")
    axs[1].set_title("ポンできる場面でのポンの確率（牌譜の注釈）")
    for ax in axs:
        ax.set_xlabel("更新の回数")
        ax.legend(fontsize=8)
    fig.tight_layout()
    fig.savefig(out / "compare_pon.png", dpi=100)
    plt.close(fig)
    print("wrote", out)


if __name__ == "__main__":
    main()
