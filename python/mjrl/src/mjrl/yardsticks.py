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
  yakuhai_pair_pon      役牌（場風・自風・三元牌）を 2 枚持ち、ポンできる判断で、ポンする。平均ではポンが良い（オーナー 2026-12-13、■0）
  unreachable_tenpai_deal_in  comeback_cheap_win と同じ場の、1 位でない席が聴牌から放銃した局のうち、その手ではどの道（ツモ・どの相手からのロン）で
                        和了しても順位が上がらない（順位の下がらない場面だけ。オーナー 2026-12-13、■0 の点差の条件）
  meaningless_pon       役牌の道も役の形（タンヤオ・混一色・対々和）もないポン（probes.pon の meaningless_no_shape）で、ポンする。良い手は見送り

書き方（配信の画面がそのまま読める形）：{"games", "kyokus", "mode", "items": [{"key", "label", "n", "chosen", "share", "p_mean", "better", "bands"}]}
  bands ＝ その手の確率の帯（BANDS）ごとの数・選んだ数・確率の平均（オーナー 2026-12-13、D-170）。全体の割合を下げれば良いとは限らないものがある：
  オーラス 1 位の立直は、確率 0.9 以上の帯では立直とダマに差がなく（+0.005 ±0.006、878 場面、u560）、0.1 未満の帯ではダマが良い（−0.032 ±0.011、478 場面）。3 位は 0.1 未満の帯で
  立直が良い（+0.034 ±0.012、485 場面）。確率のない comeback_cheap_win は空
  bands の "branch" ＝ 枝の答え（branch_ref。固定の場面をこのモデルの確率の帯で分けた、その手の値 − 別の手の値の平均と 95% CI）。ref を渡したときだけ
riichi_regret（ref に "regret" があるとき）＝ 固定のランダムな立直できる場面での後悔（主の物差しで後悔の出た所）と、帯ごとの 立直 − ダマ（mjrl.branch_ref）
  share ＝ その手を選んだ割合（chosen / n、n = 0 なら null）、p_mean ＝ その手の確率の平均、better ＝ 割合が "low"（低い方が良い）か "high"
"""

from __future__ import annotations

from collections import defaultdict

import mj_py
import numpy as np

from .branch_ref import BANDS, band_of, bands, riichi_regret
from .config import Config
from .probes.comeback_q1 import CAND_PER_TILE, DROP_CLASS, analyze_game, drop_tier, group_of
from .probes.common import NAMES, policy, tile_index_of_action
from .probes.pon import DAIMINKAN, HEAD, N, PASS, scene_of, yakuhai_kinds
from .stage3 import KState, rule_ranks
from .model import x_env_kw
from .units import points_scale

WIN = [i for i, h in enumerate(HEAD) if h in ("ron", "tsumo")]
REACH = HEAD == "reach"
ITEMS = (
    ("honor_triplet_pon", "字牌の暗刻のポン", "low"),
    ("oorasu_first_riichi", "オーラス 1 位の立直", "low"),
    ("oorasu_third_riichi", "オーラス 3 位の立直", "high"),
    ("comeback_cheap_win", "逆転に満貫以上が要る場面の、着順の変わらない和了", "low"),
    ("kuitan_tenpai_pon", "喰いタンの聴牌のポン", "high"),
    ("meaningless_pon", "意味のないポン", "low"),
    ("yakuhai_pair_pon", "役牌の対子のポン", "high"),
    ("unreachable_tenpai_deal_in", "和了しても順位の上がらない聴牌からの放銃", "low"),
)
# 字牌の暗刻で 4 枚目が出たとき（honor_triplet_pon の場面：字牌を 3 枚持ち、ポンと大明槓の両方を選べて、ロンはできない）の手。この 3 つで全部
TRIPLET_SPLIT = ("pon", "daiminkan", "pass")
# 確率のない（局の結果で数える）もの
NO_P = ("comeback_cheap_win", "unreachable_tenpai_deal_in")


def riichi_key(mask: np.ndarray, scores: np.ndarray, info: np.ndarray, seat: int) -> str | None:
    """立直の物差しの名前（オーラスの 1 位・3 位。和了できる判断とほかの場面は None）"""
    if not mask[REACH].any() or mask[WIN].any() or group_of(int(info[0]), int(info[1])) != "oorasu":
        return None
    r = rule_ranks(tuple(int(x) for x in scores[:N]))[seat]
    return {0: "oorasu_first_riichi", 2: "oorasu_third_riichi"}.get(r)


def pon_keys(sc: dict, daiminkan_legal: bool, yakuhai: bool = False) -> list[str]:
    """ポンの場面（probes.pon.scene_of）が入る物差し"""
    out = []
    if sc["kind"] >= 27 and sc["from_triplet"] and daiminkan_legal:
        out.append("honor_triplet_pon")
    if yakuhai and not sc["from_triplet"]:
        out.append("yakuhai_pair_pon")
    if sc.get("post_shanten") == 0 and sc.get("post_tenpai_yaku_any") == "kuitan":
        out.append("kuitan_tenpai_pon")
    if sc["meaningless_no_shape"]:
        out.append("meaningless_pon")
    return out


def cheap_wins(log_jsonl: str, rules: str, ov: str, last_discard: dict | None = None) -> tuple[int, int, int, int]:
    """1 半荘の牌譜：（満貫以上が要る・順位がもう下がらない場面で、1 位でない席が和了して半荘が終わった数, うち最終の着順が変わらない数,
    順位がもう下がらない場面で 1 位でない席が聴牌から放銃した数, うちその手ではどの道で和了しても順位が上がらない数）"""
    import json

    last = max(json.loads(x).get("kyoku_idx", -1) for x in log_jsonl.splitlines() if '"kyoku_start"' in x)
    n = same = deal = cannot = 0
    for r in analyze_game(log_jsonl, rules, ov, last_discard or {}):
        win = r["won"] and r["kyoku_idx"] == last and r["tier"] != "below_mangan"
        lost = r["dealt_in"] and r.get("deal_in_tenpai", False)
        if not win and not lost:
            continue
        t = drop_tier(rules, ov, tuple(r["scores"]), r["oya_seat"], r["honba"], r["kyotaku"], r["seat"])
        if DROP_CLASS.get(t, "mangan_only") != "never":
            continue
        if win:
            n += 1
            same += int(r["final_same"])
        if lost:
            deal += 1
            cannot += int(not r["deal_in_would_raise"])
    return n, same, deal, cannot


def measure(model, cfg: Config, games: int, seed: int, tables: int = 64, threads: int = 2, ref: dict | None = None) -> dict:
    e = cfg.env
    ov = e.overrides()
    # G7：観測の点の欄は ÷ points_scale なので × points_scale で点に戻す（天鳳・雀魂は × 10000 のまま）
    ps = points_scale(e.rules, ov)
    sched = [(g, mj_py.game_seed(seed, g), [False] * N) for g in range(games)]
    env = mj_py.VecEnv(rules=e.rules, num_tables=min(tables, games), seed=e.seed, threads=threads, reward=e.reward, max_events=e.max_events,
                       overrides=ov, schedule=sched, debug_obs=True, record_logs=True, **x_env_kw(cfg, model))
    layout = {n: (o, d) for n, o, d in env.policy_layout}
    acc = {k: [0, 0, 0.0] for k, _, _ in ITEMS}  # 数・選んだ数・確率の和
    band = {k: [[0, 0, 0.0] for _ in BANDS] for k, _, _ in ITEMS}
    split = {k: [0, 0.0] for k in TRIPLET_SPLIT}  # 字牌の暗刻で 4 枚目が出たとき（honor_triplet_pon の場面）の手ごとの数・確率の和
    kyokus: set[tuple[int, int]] = set()
    last: dict[int, dict] = defaultdict(dict)  # 対局 → (局, 席) → 最後の打牌の判断（comeback_q1.run と同じ）
    b = env.observe()
    while True:
        for f in b["finished"]:
            r = cheap_wins(f["log_jsonl"], e.rules, ov, last.pop(int(f["game_id"]), {}))
            for key, (x, y) in zip(NO_P, (r[:2], r[2:])):
                acc[key][0] += x
                acc[key][1] += y
        if env.is_done or len(b["decision_id"]) == 0:
            break
        probs, _ = policy(model, b)
        acts = probs.argmax(1)
        for i, act in enumerate(acts):
            mask, seat = b["mask"][i], int(b["seat"][i])
            ti = tile_index_of_action(int(act))
            if ti is not None:
                c = b["cand_x"][i][ti * CAND_PER_TILE:(ti + 1) * CAND_PER_TILE]
                last[int(b["game_id"][i])][(int(b["kyoku_idx"][i]), seat)] = {
                    "tenpai": bool(c[0] > 0.5), "dama": float(c[4]) * ps, "riichi": float(c[5]) * ps, "reach": bool(REACH[int(act)])}
            kyokus.add((int(b["game_id"][i]), int(b["kyoku_idx"][i])))
            k = riichi_key(mask, b["kyoku_start_scores"][i], b["kyoku_start_info"][i], seat)
            hits = [(k, np.nonzero(REACH & mask)[0])] if k else []
            if mask[PASS] and (HEAD[mask] == "pon").any():
                st = KState.from_row(b["kyoku_start_scores"][i], b["kyoku_start_info"][i], N)
                row = {"policy": b["policy"][i], "events": b["events"][i], "events_len": int(b["events_len"][i]), "cand_x": b["cand_x"][i],
                       "debug_analysis": b["debug_analysis"][i]}
                sc = scene_of(row, layout, st, seat, {int(x) for x in np.nonzero(mask)[0]})
                if sc is not None:
                    hits += [(q, np.array(sc["pons"])) for q in pon_keys(sc, bool(mask[DAIMINKAN]), sc["kind"] in yakuhai_kinds(st, seat))]
            for key, sel in hits:
                ps = float(probs[i][sel].sum())
                for a in (acc[key], band[key][band_of(ps)]):
                    a[0] += 1
                    a[1] += int(act in sel)
                    a[2] += ps
                if key == "honor_triplet_pon":
                    for nm, s in (("pon", sel), ("daiminkan", [DAIMINKAN]), ("pass", [PASS])):
                        split[nm][0] += int(act in s)
                        split[nm][1] += float(probs[i][s].sum())
        b = env.step(b["decision_id"], acts.astype(np.int64))
    # 枝の答えのファイルに OBS_V2 の配列がなければ、OBS_V2 のモデルでは飛ばす（ほかの物差しは測る。飛ばしたことは書く）
    skipped = ref is not None and getattr(model, "obs_v2", False) and "state_x" not in ref["t"]
    if skipped:
        ref = None
    branch = bands(model, ref) if ref is not None else {}
    items = []
    for key, label, better in ITEMS:
        n, c, p = acc[key]
        items.append({"key": key, "label": label, "n": n, "chosen": c, "share": round(c / n, 4) if n else None,
                      "p_mean": round(p / n, 4) if n and key not in NO_P else None, "better": better,
                      "bands": [] if key in NO_P else [
                          {"lo": lo, "hi": hi, "n": m, "chosen": q, "p_mean": round(x / m, 4) if m else None,
                           **({"branch": {k: branch[key][j][k] for k in ("n", "diff", "ci")}} if key in branch else {})}
                          for j, ((lo, hi), (m, q, x)) in enumerate(zip(BANDS, band[key]))]})
        if key == "honor_triplet_pon":
            # 画面の「字牌の暗刻で 4 枚目が出たとき」の内訳（オーナー 2026-12-16）。3 つの数の合計は n
            items[-1]["split"] = {k: {"chosen": x, "share": round(x / n, 4) if n else None, "p_mean": round(y / n, 4) if n else None} for k, (x, y) in split.items()}
    out = {"games": games, "kyokus": len(kyokus), "mode": "greedy", "items": items}
    if skipped:
        out["branch_ref_skipped"] = "枝の答えのファイルに OBS_V2 の配列がない"
    if ref is not None and "regret" in ref:
        out["riichi_regret"] = {"label": "立直できる場面の後悔", "better": "low", **riichi_regret(model, ref["regret"])}
    return out
