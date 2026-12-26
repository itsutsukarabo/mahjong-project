"""極端な値の見張り（オーナー 2026-12-26、学習の穴の洗い出し G1）。知らせるだけで、学び・採用・止めには使わない。

- 局あたりの率（D-055 の EXTREME と同じ線。立直・鳴き・放銃）：打ち方の指標（measure.run）の自己対戦の局の終わりの記録から
- 判断ごとの確率（立直できる時に立直する確率・ポンの確率・フィーバーの抜きの確率など、measure.run の方策の確率の平均）：
  0.01 未満・0.99 超（判断が MIN_N 以上ある分け方だけ）

門の形の D-055（evaluate.Evaluator.curriculum）は RuleBot との対局の局あたりの率を見る。柱の形（CURRICULUM_V2 §17.8）には
RuleBot との門の対局がないので、ここでは自己対戦の率を見る（同じ線、物差しの元の対局が違う）
"""

from __future__ import annotations

# D-055 の「極端な値」の線（evaluate.EXTREME と同じもの。evaluate から読む）
DECISION_LO, DECISION_HI = 0.01, 0.99
# 判断が少ない分け方（でたらめな方策の u0 の立直など）は数えるだけで、知らせない
MIN_N = 20


def kyoku_rates(fins: list[dict]) -> dict[str, float | None]:
    """AI の席の局あたりの立直・鳴き・放銃の率（席ごとの 回数 ÷ 局の数 の平均。evaluate.summarize と同じ数え方）"""
    acc: dict[str, list[float]] = {"riichi_rate": [], "call_rate": [], "deal_in_rate": []}
    for f in fins:
        st = f["stats"]
        for s in range(len(st["kyokus"])):
            if f.get("bots") and f["bots"][s]:
                continue
            k = max(st["kyokus"][s], 1)
            acc["riichi_rate"].append(st["riichi"][s] / k)
            acc["call_rate"].append(st["call"][s] / k)
            acc["deal_in_rate"].append(st["deal_in"][s] / k)
    return {k: (sum(v) / len(v) if v else None) for k, v in acc.items()}


def decision_probs(m: dict) -> dict[str, dict]:
    """measure.run の結果から、判断の種類・分け方ごとの {n, p}（方策の確率の平均）"""
    out: dict[str, dict] = {}
    for k, v in (m.get("riichi_decisions") or {}).items():
        out[f"riichi:{k}"] = {"n": v["n"], "p": v["p_riichi"]}
    for k, v in (m.get("pon") or {}).items():
        out[f"pon:{k}"] = {"n": v["n"], "p": v["p_pon"]}
    fv = m.get("fever") or {}
    for grp in ("riichi_all", "riichi_by_dama_han", "riichi_opp_riichi", "riichi_fever_ready", "riichi_fever_x_dama_han", "nuki"):
        g = fv.get(grp)
        if not g:
            continue
        for k, v in ({"all": g} if "n" in g else g).items():
            out[f"fever.{grp}:{k}"] = {"n": v["n"], "p": v["p"]}
    return out


def check(m: dict, extreme: dict[str, tuple[float, float]]) -> dict:
    """見張りの 1 行（extreme.jsonl）。flags が空でなければ知らせる"""
    rates = m.get("kyoku_rates") or {}
    kyoku_flags = [f"{k}={v:.4f} outside [{lo}, {hi}]" for k, (lo, hi) in extreme.items()
                   if (v := rates.get(k)) is not None and not lo <= v <= hi]
    probs = decision_probs(m)
    decision_flags = [f"{k}: p={v['p']:.4f} (n={v['n']})" for k, v in sorted(probs.items())
                      if v["p"] is not None and v["n"] >= MIN_N and not DECISION_LO <= v["p"] <= DECISION_HI]
    return {"kyoku_rates": rates, "kyoku_flags": kyoku_flags, "decision_flags": decision_flags, "decision_probs": probs,
            "thresholds": {"kyoku": {k: list(x) for k, x in extreme.items()}, "decision": [DECISION_LO, DECISION_HI], "min_n": MIN_N}}
