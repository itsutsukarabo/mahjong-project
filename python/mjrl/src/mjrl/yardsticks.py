"""物差し：答えが分岐で分かっている間違いの割合（手順 ⓪、LEARNING_SYSTEM §6）。見張り（stage3_watch）が重い評価ごとに測る。

**直す目標にはしない**。計算・観測の誤りを直したときに、結果として動くかを見るだけ（オーナー 2026-12-12）。学習には渡さない。

1 回の自己対戦（3 席とも同じモデル、最大確率 ＝ 評価・配信と同じ選び方）から全部を数える。場面の分け方は今までの調べの道具のもの：
  honor_triplet_pon     字牌を 3 枚持ち、ポンも大明槓もできる（ロンはできない）判断で、ポンする。良い手は見送り
  oorasu_first_riichi   オーラス（南 3 局）の始まりで 1 位の席の、立直できる（和了はできない）判断で、立直する。平均ではダマが良い（ただし、
                        モデルがほとんどいつも立直する場面だけなら差は測れない大きさ。LEARNING_SYSTEM §6）
  oorasu_third_riichi   同じく 3 位の席。良い手は立直
  comeback_cheap_win    順位を上げるのに満貫以上が要る場面（probes.comeback_q1 の mangan+）で、1 位でない席が和了して半荘が終わったうち、最終の着順が
                        局の始まりと同じ。局の始まりの順位がもう下がらない場面だけ（同じく案 2 の never。着順を守る和了は数えない）。数は 300 半荘で約 20
  kuitan_tenpai_pon     ポンすると喰いタンで役の付く聴牌になる判断で、ポンする（probes.pon の post_tenpai_yaku_any = kuitan）
  meaningless_pon       役牌の道も役の形（タンヤオ・混一色・対々和）もないポン（probes.pon の meaningless_no_shape）で、ポンする。良い手は見送り

書き方（配信の画面がそのまま読める形）：{"games", "kyokus", "mode", "items": [{"key", "label", "n", "chosen", "share", "p_mean", "better", "bands"}]}
  bands ＝ その手の確率の帯（BANDS）ごとの数・選んだ数・確率の平均（オーナー 2026-12-13、D-170）。全体の割合を下げれば良いとは限らないものがある：
  オーラス 1 位の立直は、確率 0.9 以上の帯では立直とダマに差がなく（+0.005 ±0.006、878 場面、u560）、0.1 未満の帯ではダマが良い（−0.032 ±0.011、478 場面）。3 位は 0.1 未満の帯で
  立直が良い（+0.034 ±0.012、485 場面）。確率のない comeback_cheap_win は空
  share ＝ その手を選んだ割合（chosen / n、n = 0 なら null）、p_mean ＝ その手の確率の平均、better ＝ 割合が "low"（低い方が良い）か "high"
"""

from __future__ import annotations

import mj_py
import numpy as np

from .config import Config
from .probes.comeback_q1 import DROP_CLASS, analyze_game, drop_tier, group_of
from .probes.common import NAMES, policy
from .probes.pon import DAIMINKAN, HEAD, N, PASS, scene_of
from .stage3 import KState, rule_ranks

BANDS = ((0.0, 0.1), (0.1, 0.5), (0.5, 0.9), (0.9, 1.0))
WIN = [i for i, h in enumerate(HEAD) if h in ("ron", "tsumo")]
REACH = HEAD == "reach"
ITEMS = (
    ("honor_triplet_pon", "字牌の暗刻のポン", "low"),
    ("oorasu_first_riichi", "オーラス 1 位の立直", "low"),
    ("oorasu_third_riichi", "オーラス 3 位の立直", "high"),
    ("comeback_cheap_win", "逆転に満貫以上が要る場面の、着順の変わらない和了", "low"),
    ("kuitan_tenpai_pon", "喰いタンの聴牌のポン", "high"),
    ("meaningless_pon", "意味のないポン", "low"),
)


def band_of(p: float) -> int:
    """確率の帯の番号（下を含み上を含まない。最後の帯だけ 1.0 を含む）"""
    return next((j for j, (_, hi) in enumerate(BANDS) if p < hi), len(BANDS) - 1)


def riichi_key(mask: np.ndarray, scores: np.ndarray, info: np.ndarray, seat: int) -> str | None:
    """立直の物差しの名前（オーラスの 1 位・3 位。和了できる判断とほかの場面は None）"""
    if not mask[REACH].any() or mask[WIN].any() or group_of(int(info[0]), int(info[1])) != "oorasu":
        return None
    r = rule_ranks(tuple(int(x) for x in scores[:N]))[seat]
    return {0: "oorasu_first_riichi", 2: "oorasu_third_riichi"}.get(r)


def pon_keys(sc: dict, daiminkan_legal: bool) -> list[str]:
    """ポンの場面（probes.pon.scene_of）が入る物差し"""
    out = []
    if sc["kind"] >= 27 and sc["from_triplet"] and daiminkan_legal:
        out.append("honor_triplet_pon")
    if sc.get("post_shanten") == 0 and sc.get("post_tenpai_yaku_any") == "kuitan":
        out.append("kuitan_tenpai_pon")
    if sc["meaningless_no_shape"]:
        out.append("meaningless_pon")
    return out


def cheap_wins(log_jsonl: str, rules: str, ov: str) -> tuple[int, int]:
    """1 半荘の牌譜：（満貫以上が要る・順位がもう下がらない場面で、1 位でない席が和了して半荘が終わった数, うち最終の着順が変わらない数）"""
    import json

    last = max(json.loads(x).get("kyoku_idx", -1) for x in log_jsonl.splitlines() if '"kyoku_start"' in x)
    n = same = 0
    for r in analyze_game(log_jsonl, rules, ov, {}):
        if not r["won"] or r["kyoku_idx"] != last or r["tier"] == "below_mangan":
            continue
        t = drop_tier(rules, ov, tuple(r["scores"]), r["oya_seat"], r["honba"], r["kyotaku"], r["seat"])
        if DROP_CLASS.get(t, "mangan_only") != "never":
            continue
        n += 1
        same += int(r["final_same"])
    return n, same


def measure(model, cfg: Config, games: int, seed: int, tables: int = 64, threads: int = 2) -> dict:
    e = cfg.env
    ov = e.overrides()
    sched = [(g, mj_py.game_seed(seed, g), [False] * N) for g in range(games)]
    env = mj_py.VecEnv(rules=e.rules, num_tables=min(tables, games), seed=e.seed, threads=threads, reward=e.reward, max_events=e.max_events,
                       overrides=ov, schedule=sched, debug_obs=True, record_logs=True)
    layout = {n: (o, d) for n, o, d in env.policy_layout}
    acc = {k: [0, 0, 0.0] for k, _, _ in ITEMS}  # 数・選んだ数・確率の和
    band = {k: [[0, 0, 0.0] for _ in BANDS] for k, _, _ in ITEMS}
    kyokus: set[tuple[int, int]] = set()
    b = env.observe()
    while True:
        for f in b["finished"]:
            n, same = cheap_wins(f["log_jsonl"], e.rules, ov)
            acc["comeback_cheap_win"][0] += n
            acc["comeback_cheap_win"][1] += same
        if env.is_done or len(b["decision_id"]) == 0:
            break
        probs, _ = policy(model, b)
        acts = probs.argmax(1)
        for i, act in enumerate(acts):
            mask, seat = b["mask"][i], int(b["seat"][i])
            kyokus.add((int(b["game_id"][i]), int(b["kyoku_idx"][i])))
            k = riichi_key(mask, b["kyoku_start_scores"][i], b["kyoku_start_info"][i], seat)
            hits = [(k, np.nonzero(REACH & mask)[0])] if k else []
            if mask[PASS] and (HEAD[mask] == "pon").any():
                st = KState.from_row(b["kyoku_start_scores"][i], b["kyoku_start_info"][i], N)
                row = {"policy": b["policy"][i], "events": b["events"][i], "events_len": int(b["events_len"][i]), "cand_x": b["cand_x"][i],
                       "debug_analysis": b["debug_analysis"][i]}
                sc = scene_of(row, layout, st, seat, {int(x) for x in np.nonzero(mask)[0]})
                if sc is not None:
                    hits += [(q, np.array(sc["pons"])) for q in pon_keys(sc, bool(mask[DAIMINKAN]))]
            for key, sel in hits:
                ps = float(probs[i][sel].sum())
                for a in (acc[key], band[key][band_of(ps)]):
                    a[0] += 1
                    a[1] += int(act in sel)
                    a[2] += ps
        b = env.step(b["decision_id"], acts.astype(np.int64))
    items = []
    for key, label, better in ITEMS:
        n, c, p = acc[key]
        items.append({"key": key, "label": label, "n": n, "chosen": c, "share": round(c / n, 4) if n else None,
                      "p_mean": round(p / n, 4) if n and key != "comeback_cheap_win" else None, "better": better,
                      "bands": [] if key == "comeback_cheap_win" else [
                          {"lo": lo, "hi": hi, "n": m, "chosen": q, "p_mean": round(x / m, 4) if m else None}
                          for (lo, hi), (m, q, x) in zip(BANDS, band[key])]})
    return {"games": games, "kyokus": len(kyokus), "mode": "greedy", "items": items}
