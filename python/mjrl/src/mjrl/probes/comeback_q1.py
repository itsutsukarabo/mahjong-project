"""懸念 1 の Q1：逆転手の実態を数える（オーナー 2026-12-12。物差しは STAGE3_PLAN §11.1、回す前に決めたもの）。読むだけ。

自己対戦（3 席とも同じモデル、最大確率）の半荘で、半荘が終わりうる局（オーラス ＝ 南 3 局、延長戦 ＝ 西場）の始まりで 1 位でない席を場面にする。
道ごと（ツモ、各相手からのロン）に、和了 1 人で局が終わったときの局の後の順位が局の始まりより上がる、いちばん安い手（LADDER）を出し、
場面の区分 ＝ 道の中でいちばん安い必要な打点の区分。点数の移動はエンジン（mj_py.hora_deltas）、順位は stage3.rule_ranks（エンジンの同点の決め方と同じ）。
数えるもの（区分ごと）：場面の数・和了率・和了の打点の区分の分布、届いた和了の割合（局の後の順位が上がった）、着順が変わらない和了の割合（半荘の最終の着順）、
押して放銃した場面（放銃の打牌で聴牌を保っていた）のうち、和了しても順位が上がらなかった割合。
数え直し（オーナー 2026-12-12 の 4）：場面を「下がりうる」（自分が和了しない終わり方〔他家のツモ・他家どうしのロン・自分の放銃・荒牌流局の聴牌料〕の
どれかで、局の後の順位が局の始まりより下がる）と「下がらない」に分けて、上の 2 つ（着順が変わらない和了・押して放銃）を数える。
下がりうる場面の安い和了は、下の人に抜かれるのを防ぐ正しい手でありうる。点数の移動はエンジン（hora_deltas・noten_deltas）。
案 2（オーナー 2026-12-12、STAGE3_PLAN §11.1）：「下がりうる」を役満まで見ると 2 位・3 位の分け方と同じになったので、抜かれる一番安い手で分ける
（drop_tier：聴牌料か満貫未満で抜かれる／満貫以上でないと抜かれない／抜かれない）。さらに和了で半荘が終わるか（エンジンの after_kyoku）と親・子で分ける。

使い方（優先度を下げて、CPU）：python -m mjrl.probes.comeback_q1 run --run runs/s3 --ckpt runs/s3/ckpt/u0000560.pt --games 1500 --out <dir>
まとめ：python -m mjrl.probes.comeback_q1 summary <dir>/q1.json [...]（Q3 の見込みは --branch runs/s3_probe/comeback_u560/scenes.json）
"""

from __future__ import annotations

import argparse
import json
import time
from collections import Counter, defaultdict
from functools import lru_cache
from pathlib import Path

import mj_py
import numpy as np

from ..stage3 import rule_ranks
from .common import REACH, load, mean_ci, policy, tile_index_of_action
from ..model import x_env_kw
from ..units import points_scale

N = 3
CAND_PER_TILE = 11  # mj_features::obs::CAND_PER_TILE（聴牌の印 0、ダマの点数 4、立直の点数 5。点数は ÷ points_scale〔天鳳・雀魂は 1 万、フィーバーは 100〕。units.points_scale）
TIERS = ["below_mangan", "mangan", "haneman", "baiman", "sanbaiman", "yakuman", "unreachable"]
LIMIT_TIER = {"none": "below_mangan", "mangan": "mangan", "haneman": "haneman", "baiman": "baiman", "sanbaiman": "sanbaiman",
              "yakuman": "yakuman", "kazoe_yakuman": "yakuman"}
FU = (30, 40, 50, 60, 70, 80, 90, 100, 110)


def ladder() -> list[tuple[int, int, int]]:
    """手の並び (翻, 符, 役満)：1〜4 翻 × 符（20 はツモの 2 翻から、25 は七対子で 2 翻から）、満貫〜三倍満、役満"""
    out = []
    for han in range(1, 5):
        out += [(han, fu, 0) for fu in FU]
        if han >= 2:
            out += [(han, 20, 0), (han, 25, 0)]
    out += [(5, 30, 0), (6, 30, 0), (8, 30, 0), (11, 30, 0), (0, 0, 1)]
    return out


LADDER = ladder()


def group_of(bakaze: int, kyoku: int) -> str | None:
    """半荘が終わりうる局：オーラス（南 3 局）・延長戦（西場）"""
    if bakaze >= 2:
        return "west"
    if bakaze == 1 and kyoku == 3:
        return "oorasu"
    return None


@lru_cache(maxsize=None)
def _deltas(rules: str, ov: str, oya: int, honba: int, kyotaku: int, w: int, loser: int | None, han: int, fu: int, ym: int) -> tuple:
    d = mj_py.hora_deltas(rules, ov, {"oya": oya, "honba": honba, "kyotaku": kyotaku}, w, loser, han, fu, ym)
    return tuple(d["deltas"]), d["limit"], d["points"]


def paths(seat: int, n: int = N) -> list[int | None]:
    """道：ツモ（None）と各相手からのロン（放銃者の席）"""
    return [None] + [s for s in range(n) if s != seat]


def required(rules: str, ov: str, scores: tuple, oya: int, honba: int, kyotaku: int, seat: int) -> dict:
    """道ごとの、局の後の順位が局の始まりより上がるいちばん安い手：{道: (翻, 符, 役満, 区分, 自分の得点) か None（役満でも上がらない）}。
    道の名前は "tsumo"・"ron:<放銃者の席>"。点数の移動は局の始まりの本場・供託（局の中の立直は含めない：近似）"""
    n = len(scores)
    r0 = rule_ranks(tuple(scores))[seat]
    out = {}
    for loser in paths(seat, n):
        if loser is None:
            cands = [x for x in LADDER if not (x[1] == 25 and x[0] < 2)]
        else:
            cands = [x for x in LADDER if x[1] != 20]
        rows = []
        for han, fu, ym in cands:
            d, limit, _ = _deltas(rules, ov, oya, honba, kyotaku, seat, loser, han, fu, ym)
            rows.append((d[seat], han, fu, ym, limit, d))
        rows.sort(key=lambda r: r[0])
        best = None
        for gain, han, fu, ym, limit, d in rows:
            after = tuple(int(scores[s]) + d[s] for s in range(n))
            if rule_ranks(after)[seat] < r0:
                best = (han, fu, ym, LIMIT_TIER[limit], int(gain))
                break
        out["tsumo" if loser is None else f"ron:{loser}"] = best
    return out


def can_drop(rules: str, ov: str, scores: tuple, oya: int, honba: int, kyotaku: int, seat: int) -> list[str]:
    """自分が和了しない終わり方のうち、局の後の順位が局の始まりより下がるものの種類（空なら下がらない場面）：
    "tsumo"（他家のツモ）・"ron_me"（自分が放銃）・"ron_other"（他家どうしのロン）・"noten"（荒牌流局の聴牌料。聴牌の組み合わせを全部）。
    和了は 1 人（ダブロンは見ない）、手は LADDER の全部、本場・供託は局の始まりの値（局の中の立直の分は見ない：近似）。流し満貫は他家のツモの満貫と同じ向き"""
    n = len(scores)
    r0 = rule_ranks(tuple(scores))[seat]
    out = set()

    def drops(d) -> bool:
        return rule_ranks(tuple(int(scores[s]) + d[s] for s in range(n)))[seat] > r0

    for w in range(n):
        if w == seat:
            continue
        for loser in paths(w, n):
            kind = "tsumo" if loser is None else ("ron_me" if loser == seat else "ron_other")
            if kind in out:
                continue
            for han, fu, ym in LADDER:
                if (loser is None and fu == 25 and han < 2) or (loser is not None and fu == 20):
                    continue
                if drops(_deltas(rules, ov, oya, honba, kyotaku, w, loser, han, fu, ym)[0]):
                    out.add(kind)
                    break
    for mask in range(1 << n):
        if drops(_noten(rules, ov, tuple(bool(mask >> s & 1) for s in range(n)))):
            out.add("noten")
            break
    return sorted(out)


@lru_cache(maxsize=None)
def _noten(rules: str, ov: str, tenpai: tuple) -> tuple:
    return tuple(mj_py.noten_deltas(rules, ov, list(tenpai)))


def drop_tier(rules: str, ov: str, scores: tuple, oya: int, honba: int, kyotaku: int, seat: int) -> str:
    """案 2：自分が和了しない終わり方で局の後の順位が下がる、いちばん安いもの。"noten"（荒牌流局の聴牌料で下がる）、TIERS の区分
    （他家の和了の手の区分。can_drop と同じ道・手の並び）、"none"（下がらない）"""
    n = len(scores)
    r0 = rule_ranks(tuple(scores))[seat]

    def drops(d) -> bool:
        return rule_ranks(tuple(int(scores[s]) + d[s] for s in range(n)))[seat] > r0

    if any(drops(_noten(rules, ov, tuple(bool(m >> s & 1) for s in range(n)))) for m in range(1 << n)):
        return "noten"
    best = None
    for w in range(n):
        if w == seat:
            continue
        for loser in paths(w, n):
            for han, fu, ym in LADDER:
                if (loser is None and fu == 25 and han < 2) or (loser is not None and fu == 20):
                    continue
                d, limit, _ = _deltas(rules, ov, oya, honba, kyotaku, w, loser, han, fu, ym)
                if drops(d):
                    t = TIERS.index(LIMIT_TIER[limit])
                    best = t if best is None else min(best, t)
                    break
    return "none" if best is None else TIERS[best]


DROP_CLASS = {"noten": "easy", "below_mangan": "easy", "none": "never"}  # ほかの区分は "mangan_only"


def start_state(s: dict) -> dict:
    """場面の記録から mj_py.after_kyoku の局の始まり（オーラス ＝ 南 3 局、延長戦 ＝ 西場。局の番号は 親の席 + 1：最初の親は席 0）"""
    return {"scores": list(s["scores"]), "bakaze": 1 if s["group"] == "oorasu" else 2, "kyoku": s["oya_seat"] + 1,
            "honba": s["honba"], "kyotaku": s["kyotaku"], "oya": s["oya_seat"]}


def win_ends_game(rules: str, ov: str, s: dict, loser: int | None, entry) -> bool:
    """その席がその手で和了して局が終わったら半荘が終わるか（エンジンの after_kyoku：親の連荘・延長戦・ラス親の和了止め。局の後の供託は 0）"""
    seat, n = s["seat"], len(s["scores"])
    d, _, _ = _deltas(rules, ov, s["oya_seat"], s["honba"], s["kyotaku"], seat, loser, *entry)
    after = [int(s["scores"][i]) + d[i] for i in range(n)]
    return bool(mj_py.after_kyoku(rules, ov, start_state(s), after, 0, True, seat == s["oya_seat"])["game_over"])


def deal_in_ends(rules: str, ov: str, s: dict) -> str | None:
    """押して放銃した聴牌の手（hand_entry）で和了していたら半荘が終わったか：道（ツモ・各相手からのロン）の全部で終わる "ends"、
    全部で続く "continues"、道で違う "mixed"。聴牌の放銃でなければ None"""
    if not (s["dealt_in"] and s.get("deal_in_tenpai")):
        return None
    ent = hand_entry(rules, ov, s["deal_in_points"], s["seat"], s["oya_seat"])
    if ent is None:
        return None
    ends = {win_ends_game(rules, ov, s, loser, ent) for loser in paths(s["seat"], len(s["scores"]))}
    return "ends" if ends == {True} else ("continues" if ends == {False} else "mixed")


def continued_after(scenes: list[dict]) -> set[tuple]:
    """実際に局の後も半荘が続いた (対局, 局)：同じ対局のもっと後の局に場面がある（オーラス・延長戦の局は 1 位でない 2 席が必ず場面になる）"""
    last = defaultdict(int)
    for s in scenes:
        last[s["game"]] = max(last[s["game"]], s["kyoku_idx"])
    return {(s["game"], s["kyoku_idx"]) for s in scenes if s["kyoku_idx"] < last[s["game"]]}


def summarize_ends(rules: str, ov: str, scenes: list[dict], small: int = 30) -> dict:
    """オーナー 2026-12-12 の表：区分（必要な打点）× 案 2 の場面 × 和了で終わる・続く × 親・子。
    着順の同じ和了：和了のうち半荘の最終の着順が局の始まりの順位と同じ割合（終わる・続くは実際に半荘が続いたか）。
    押して放銃：聴牌で放銃したうち、その聴牌の手でどの道でも順位が上がらない割合（終わる・続くは deal_in_ends）。
    数が small 未満の欄は割合の代わりに「件数/数」"""
    cont = continued_after(scenes)
    for s in scenes:
        if "drop_tier" not in s:
            s["drop_tier"] = drop_tier(rules, ov, tuple(s["scores"]), s["oya_seat"], s["honba"], s["kyotaku"], s["seat"])
        s["drop_class"] = DROP_CLASS.get(s["drop_tier"], "mangan_only")

    def share(k: int, n: int):
        return None if n == 0 else (f"{k}/{n}" if n < small else round(k / n, 3))

    out = {}
    for t, ss in tier_groups(scenes).items():
        if t not in ("below_mangan", "mangan+", "all"):
            continue
        for dc in ("easy", "mangan_only", "never"):
            for end in ("ends", "continues"):
                for who in ("oya", "ko"):
                    sub = [s for s in ss if s["drop_class"] == dc and (s["seat"] == s["oya_seat"]) == (who == "oya")]
                    wins = [s for s in sub if s["won"] and (((s["game"], s["kyoku_idx"]) in cont) == (end == "continues"))]
                    di = [s for s in sub if deal_in_ends(rules, ov, s) == end]
                    out[f"{t}|{dc}|{end}|{who}"] = {"scenes": len(sub), "wins": len(wins), "final_same": share(sum(s["final_same"] for s in wins), len(wins)),
                                                    "deal_in_tenpai": len(di), "no_raise": share(sum(not s["deal_in_would_raise"] for s in di), len(di))}
            mixed = [s for s in ss if s["drop_class"] == dc and deal_in_ends(rules, ov, s) == "mixed"]
            out[f"{t}|{dc}|mixed_deal_in"] = len(mixed)
    return out


def scene_tier(req: dict) -> str:
    """場面の区分 ＝ 道の中でいちばん安い必要な打点の区分"""
    tiers = [TIERS.index(v[3]) for v in req.values() if v is not None]
    return TIERS[min(tiers)] if tiers else "unreachable"


def hand_entry(rules: str, ov: str, points: float, seat: int, oya: int) -> tuple[int, int, int] | None:
    """聴牌の打点（ロンの手の値、本場を除く）を、手の並びの「その点数以下でいちばん高い手」に置き換える（なければ None）"""
    loser = (seat + 1) % N
    best = None
    for han, fu, ym in LADDER:
        if fu == 20:
            continue
        _, _, p = _deltas(rules, ov, oya, 0, 0, seat, loser, han, fu, ym)
        if p <= points + 1e-6 and (best is None or p > best[0]):
            best = (p, (han, fu, ym))
    return None if best is None else best[1]


def raises_on_some_path(rules: str, ov: str, scores: tuple, oya: int, honba: int, kyotaku: int, seat: int, entry) -> bool:
    """その手でどれかの道で和了すれば、局の後の順位が局の始まりより上がるか"""
    n = len(scores)
    r0 = rule_ranks(tuple(scores))[seat]
    han, fu, ym = entry
    for loser in paths(seat, n):
        d, _, _ = _deltas(rules, ov, oya, honba, kyotaku, seat, loser, han, fu, ym)
        if rule_ranks(tuple(int(scores[s]) + d[s] for s in range(n)))[seat] < r0:
            return True
    return False


def analyze_game(log_jsonl: str, rules: str, ov: str, last_discard: dict) -> list[dict]:
    """1 半荘の牌譜から場面の記録。last_discard：(局の番号, 席) → その局のその席の最後の打牌の判断 {"tenpai", "dama", "riichi", "reach"}"""
    evs = [json.loads(x) for x in log_jsonl.splitlines()]
    final = next(e for e in evs if e["type"] == "game_end")
    out = []
    ks, horas, riichi = None, [], set()
    for e in evs:
        t = e["type"]
        if t == "kyoku_start":
            ks, horas, riichi = e, [], set()
        elif t == "reach_accepted":
            riichi.add(int(e["actor"]))
        elif t == "hora":
            horas.append(e)
        elif t == "kyoku_end" and ks is not None:
            bakaze = "ESWN".index(ks["bakaze"][0])
            grp = group_of(bakaze, int(ks["kyoku"]))
            if grp is None:
                continue
            scores = tuple(int(x) for x in ks["scores"])
            r0 = rule_ranks(scores)
            after = tuple(int(x) for x in e["scores"])
            r1 = rule_ranks(after)
            oya, honba, kyotaku = int(ks["oya"]), int(ks["honba"]), int(ks["kyotaku"])
            for seat in range(len(scores)):
                if r0[seat] == 0:
                    continue
                req = required(rules, ov, scores, oya, honba, kyotaku, seat)
                rec = {"kyoku_idx": int(ks["kyoku_idx"]), "group": grp, "seat": seat, "rank_start": r0[seat] + 1, "gap_above":
                       int(scores[[s for s in range(len(scores)) if r0[s] == r0[seat] - 1][0]] - scores[seat]), "oya": seat == oya,
                       "tier": scene_tier(req), "required": {k: (None if v is None else list(v)) for k, v in req.items()},
                       "scores": list(scores), "oya_seat": oya, "honba": honba, "kyotaku": kyotaku,
                       "drop_by": can_drop(rules, ov, scores, oya, honba, kyotaku, seat), "won": False, "dealt_in": False}
                mine = [h for h in horas if int(h["actor"]) == seat]
                if mine:
                    h = mine[0]
                    path = "tsumo" if int(h["target"]) == seat else f"ron:{int(h['target'])}"
                    rec.update(won=True, win_limit=LIMIT_TIER[h["limit"]], win_path=path, win_points=int(h["points"]),
                               rank_after_kyoku=r1[seat] + 1, raised=r1[seat] < r0[seat], final_rank=int(final["ranks"][seat]),
                               final_same=int(final["ranks"][seat]) == r0[seat] + 1)
                deal = [h for h in horas if int(h["target"]) == seat and int(h["actor"]) != seat]
                if deal:
                    rec["dealt_in"] = True
                    ld = last_discard.get((int(ks["kyoku_idx"]), seat))
                    if ld is not None and ld["tenpai"]:
                        pts = ld["riichi"] if (seat in riichi or ld["reach"]) else max(ld["dama"], ld["riichi"])
                        ent = hand_entry(rules, ov, pts, seat, oya)
                        rec["deal_in_tenpai"] = True
                        rec["deal_in_points"] = round(pts)
                        rec["deal_in_would_raise"] = bool(ent is not None and raises_on_some_path(rules, ov, scores, oya, honba, kyotaku, seat, ent))
                    else:
                        rec["deal_in_tenpai"] = False
                out.append(rec)
            ks = None
    return out


def run(a) -> None:
    import torch

    torch.set_num_threads(a.threads)
    cfg, model, upd, _ = load(Path(a.run), Path(a.ckpt), "cpu")
    e = cfg.env
    # G7：観測の点の欄は ÷ points_scale（天鳳・雀魂は × 10000 のまま）
    ps = points_scale(e.rules, e.overrides())
    sched = [(g, mj_py.game_seed(a.seed, g), [False] * N) for g in range(a.games)]
    env = mj_py.VecEnv(rules=e.rules, num_tables=a.tables, seed=e.seed, threads=a.threads, reward=e.reward, max_events=e.max_events,
                       overrides=e.overrides(), schedule=sched, record_logs=True, **x_env_kw(cfg, model))
    last: dict[int, dict] = defaultdict(dict)  # 対局 → (局, 席) → 最後の打牌の判断
    scenes: list[dict] = []
    t0 = time.time()
    b = env.observe()
    games = 0
    while True:
        for f in b["finished"]:
            if f.get("branch") is not None:
                continue
            g = int(f["game_id"])
            for r in analyze_game(f["log_jsonl"], e.rules, e.overrides(), last.pop(g, {})):
                scenes.append({"game": g, **r})
            games += 1
            if games % 100 == 0:
                print(f"games {games} scenes {len(scenes)} {time.time() - t0:.0f}s", flush=True)
        if env.is_done:
            break
        probs, _ = policy(model, b)
        acts = probs.argmax(1) if len(probs) else np.zeros(0, np.int64)
        for i, act in enumerate(acts):
            ti = tile_index_of_action(int(act))
            if ti is None:
                continue
            c = b["cand_x"][i][ti * CAND_PER_TILE:(ti + 1) * CAND_PER_TILE]
            last[int(b["game_id"][i])][(int(b["kyoku_idx"][i]), int(b["seat"][i]))] = {
                "tenpai": bool(c[0] > 0.5), "dama": float(c[4]) * ps, "riichi": float(c[5]) * ps, "reach": bool(REACH[int(act)])}
        b = env.step(b["decision_id"], acts.astype(np.int64))
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "q1.json").write_text(json.dumps({"ckpt": a.ckpt, "update": upd, "games": a.games, "seed": a.seed, "seconds": round(time.time() - t0),
                                             "scenes": scenes}, ensure_ascii=False), encoding="utf-8")
    print(json.dumps(summarize(scenes), ensure_ascii=False), flush=True)


def tier_groups(scenes: list[dict]) -> dict[str, list[dict]]:
    groups = {t: [s for s in scenes if s["tier"] == t] for t in TIERS}
    groups["mangan+"] = [s for s in scenes if TIERS.index(s["tier"]) >= 1]
    groups["all"] = scenes
    return {t: ss for t, ss in groups.items() if ss}


def summarize_drop(scenes: list[dict]) -> dict:
    """数え直し（オーナー 2026-12-12 の 4）：区分ごとに、下がりうる場面（drop）・下がらない場面（safe）の
    場面の数・和了の数・着順が変わらない和了の割合・聴牌で放銃した数・そのうち和了しても順位が上がらない割合"""
    res = {}
    for t, ss in tier_groups(scenes).items():
        row = {}
        for side, sub in (("drop", [s for s in ss if s["drop_by"]]), ("safe", [s for s in ss if not s["drop_by"]])):
            wins = [s for s in sub if s["won"]]
            dt = [s for s in sub if s["dealt_in"] and s.get("deal_in_tenpai")]
            row[side] = {"n": len(sub), "wins": len(wins),
                         "final_same_share": round(sum(s["final_same"] for s in wins) / len(wins), 4) if wins else None,
                         "deal_in_tenpai": len(dt),
                         "deal_in_tenpai_no_raise_share": round(sum(not s["deal_in_would_raise"] for s in dt) / len(dt), 4) if dt else None}
        row["drop_by"] = dict(sorted(Counter(k for s in ss for k in s["drop_by"]).items()))
        res[t] = row
    return res


def compare(old: list[dict], new: list[dict]) -> dict:
    """同じ種で打ち直した記録が前の記録と同じか（対局・局・席で突き合わせ、前の記録にある欄を全部比べる）"""
    key = lambda s: (s["game"], s["kyoku_idx"], s["seat"])  # noqa: E731
    o = {key(s): s for s in old}
    nw = {key(s): s for s in new}
    diff = [k for k in o.keys() & nw.keys() if any(nw[k].get(f) != v for f, v in o[k].items())]
    return {"old": len(o), "new": len(nw), "only_old": len(o.keys() - nw.keys()), "only_new": len(nw.keys() - o.keys()),
            "differ": len(diff), "differ_examples": [list(k) for k in sorted(diff)[:5]]}


def summarize(scenes: list[dict]) -> dict:
    """区分ごとの数え（STAGE3_PLAN §11.1 の 1〜4）。区分 "mangan+" は満貫以上（役満でも届かないを含む）の合計"""
    res = {}
    for t, ss in tier_groups(scenes).items():
        wins = [s for s in ss if s["won"]]
        di = [s for s in ss if s["dealt_in"]]
        dt = [s for s in di if s.get("deal_in_tenpai")]
        res[t] = {"n": len(ss), "win_rate": round(len(wins) / len(ss), 4),
                  "win_limits": {k: round(v / len(wins), 4) for k, v in sorted(Counter(s["win_limit"] for s in wins).items(), key=lambda x: TIERS.index(x[0]))} if wins else {},
                  "wins": len(wins),
                  "reached_share": round(sum(s["raised"] for s in wins) / len(wins), 4) if wins else None,
                  "final_same_share": round(sum(s["final_same"] for s in wins) / len(wins), 4) if wins else None,
                  "deal_in": len(di), "deal_in_tenpai": len(dt),
                  "deal_in_tenpai_no_raise_share": round(sum(not s["deal_in_would_raise"] for s in dt) / len(dt), 4) if dt else None}
    return res


def detectable(branch_scenes: list[dict], n_scenes: int, scale_pt: float = 135.0) -> dict:
    """Q3 の見込み：分岐の比べで見分けられる差 ≈ 2.8 × s ÷ √n（両側 5%・検出力 80%）。s は場面ごとの 2 つの手の差（繰り返しの平均）のばらつき"""
    d = []
    for s in branch_scenes:
        v0 = [x for x in s["val"][0] if x is not None]
        v1 = [x for x in s["val"][1] if x is not None]
        if v0 and v1:
            d.append(np.mean(v0) - np.mean(v1))
    sd = float(np.std(d, ddof=1)) if len(d) > 1 else float("nan")
    mde = 2.8 * sd / np.sqrt(max(n_scenes, 1))
    return {"branch_scenes": len(d), "sd_of_paired_diff": round(sd, 4), "n": n_scenes, "detectable_v": round(mde, 4), "detectable_pt": round(mde * scale_pt, 2),
            "mean_ci_of_branch": mean_ci(d)}


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--run", required=True)
    r.add_argument("--ckpt", required=True)
    r.add_argument("--games", type=int, default=1500)
    r.add_argument("--seed", type=int, default=20261216)
    r.add_argument("--tables", type=int, default=64)
    r.add_argument("--threads", type=int, default=4)
    r.add_argument("--out", required=True)
    s = sub.add_parser("summary")
    s.add_argument("files", nargs="+")
    s.add_argument("--branch", help="分岐の場面（comeback_probe の scenes.json）から Q3 の見込み")
    s.add_argument("--rules", default="tenhou-sanma-v1", help="by_ends（after_kyoku）に使うルール（打ったときと同じ）")
    s.add_argument("--overrides", default="", help="同じく上書き（半荘は空）")
    c = sub.add_parser("compare", help="打ち直した q1.json（新）が前の q1.json（旧）と同じ場面・同じ結果か")
    c.add_argument("old")
    c.add_argument("new")
    a = ap.parse_args()
    if a.cmd == "run":
        run(a)
        return
    if a.cmd == "compare":
        rd = lambda p: json.loads(Path(p).read_text(encoding="utf-8"))["scenes"]  # noqa: E731
        print(json.dumps(compare(rd(a.old), rd(a.new)), ensure_ascii=False))
        return
    out = {}
    for p in a.files:
        d = json.loads(Path(p).read_text(encoding="utf-8"))
        res = summarize(d["scenes"])
        if all("drop_by" in s for s in d["scenes"]):
            res["by_drop"] = summarize_drop(d["scenes"])
            res["by_ends"] = summarize_ends(a.rules, a.overrides, d["scenes"])
        if a.branch:
            bs = json.loads(Path(a.branch).read_text(encoding="utf-8"))["scenes"]
            res["q3_detectable"] = {t: detectable(bs, res[t]["n"]) for t in ("mangan+", "all") if t in res}
        out[f"{p}|u{d['update']}"] = res
    print(json.dumps(out, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
