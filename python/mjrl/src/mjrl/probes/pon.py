"""無意味なポンの調べ（オーナー 2026-12-12。読んで数えるだけ、直さない）。

ポンできる判断（ロンができる判断は除く）を場面ごとに分けて、モデル（最大確率）が P(ポン) をどれだけ持つかを数える。分け方：
  - 印の組み合わせ：ポン側の「役が決まる」（観測の cand_x の 37×11＋4、analysis.rs の pon_lookahead の yaku_fixed ＝ ポンする牌が役牌か、副露に役牌の刻子・槓子）と
    見送り側の「役が決まっている」（cand_x の 37×11＋5＋4 ＝ open_yakuhai、副露に役牌の刻子・槓子）
  - 手に役牌の暗刻があるか（門前の手の中の 3 枚以上の役牌。両方の印が見ていないもの）
  - 門前か（自分のポン・大明槓がない）、ポンする牌を手に 3 枚持っているか（暗刻を崩すポン）
  - ポンの後のシャンテン数の変化（cand_x のポンの先読みのシャンテン − 今のシャンテン）
  - 役の形の近似（タンヤオ・混一色・対々和に近いか：shapes）
  - 2026-12-12 追加（オーナーの見立て：役が確定しない鳴きの印が、鳴いてタンヤオの聴牌を取らない事象の原因でもある）。エンジンのポンの先読みの詳しい版
    （mj-core の pon_lookahead_detail を mj-py の debug_obs の debug_analysis[214:218] で読む。観測には入らない）：
    ポンの後の一番良い形が聴牌のとき、役の付く待ち（post_tenpai_yaku：yakuhai＝役牌で付く〔ポン側の印〕／kuitan＝喰いタンで付く／other＝ほかの役で付く／
    none＝付かない）。一番良い打牌（観測の先読みと同じ選び方：シャンテン数・受け入れ・待ちの残り、役を見ない）の待ちと、聴牌になる打牌のどれかの待ち（_any）の 2 つ。
    ポンの後が 1 シャンテンのとき、タンヤオの形か（post_1shanten_tanyao：ある打牌の後、手と副露が全部 2〜8 の数牌）
意味のないポン：ポンする牌が役牌でなく、副露に役牌がなく、手に役牌の暗刻もない（役牌の道がない）。うち役の形の近似もないものを別に数える。
分岐：意味のないポンの場面を、モデルの P(ポン) によらず --cap まで、ポン（確率の一番高いポンの組。その後の打牌はモデル）と見送りで比べる
  （D-099・D-093、--reps 回、共通乱数、③ の報酬）。選び方の偏り：ポン側はモデルがほとんど選ばない手を含む（まとめに P(ポン) の平均と、モデルの選び方ごとの差を出す）。

使い方（優先度を下げて、CPU）：python -m mjrl.probes.pon run --run runs/s3 --ckpt runs/s3/ckpt/u0000560.pt --games 1000 --out <dir>
まとめ：python -m mjrl.probes.pon summary <dir>/pon.json
"""

from __future__ import annotations

import argparse
import json
import time
from collections import defaultdict
from pathlib import Path

import mj_py
import numpy as np

from ..riichi_branch import crn_uniform, sample_crn
from ..stage3 import KState, Preset
from ..stream_gen import load_ranker
from .common import NAMES, branch_value, load, mean_ci, policy
from .seeds import own_melds
from ..model import x_env_kw

N = 3
CAND_PER_TILE = 11
PON_O = 37 * CAND_PER_TILE  # ポンの先読み：0 印、1 シャンテン/8、2 受け入れ/60、3 待ち/12、4 役が決まる
PASS_O = PON_O + 5  # 見送り（今の形）：0 印、1 シャンテン/8、2 受け入れ/60、3 待ち/12、4 副露に役牌
HEAD = np.array([n.split(":")[0] for n in NAMES])
PASS = NAMES.index("pass")
RON = NAMES.index("ron")
DAIMINKAN = NAMES.index("daiminkan")
HONORS = "ESWNPFC"
# debug_analysis（mj-py env.rs の DEBUG_ANALYSIS の並び）：170 ポンできるか・171 シャンテン数・174 役が確定・175 ポンの牌の種類、
# 214 一番良い打牌の後の役の付く待ちの残り・215 聴牌になる打牌のうち役の付く待ちの残りの最大・216 聴牌になる打牌の数・217 タンヤオの形か
AN_PON, AN_SHANTEN, AN_FIXED, AN_KIND, AN_BEST_DAMA, AN_ANY_DAMA, AN_TENPAI_DISCARDS, AN_TANYAO = 170, 171, 174, 175, 214, 215, 216, 217


def yaku_wait(fixed: bool, dama: float, tanyao: bool) -> str:
    """ポンの後の聴牌の役の付く待ち：yakuhai（役牌で役が確定）・kuitan（役の付く待ちがあり、タンヤオの形）・other（役の付く待ちがあり、タンヤオの形でない）・none"""
    if fixed:
        return "yakuhai"
    if dama > 0:
        return "kuitan" if tanyao else "other"
    return "none"


def detail_of(an: np.ndarray, kind: int) -> dict:
    """エンジンのポンの先読みの詳しい版（debug_analysis の行）から、ポンの後の聴牌の役の付く待ちと 1 シャンテンのタンヤオの形"""
    assert an[AN_PON] > 0.5 and int(an[AN_KIND]) == kind, (an[AN_PON], an[AN_KIND], kind)
    sh = int(an[AN_SHANTEN])
    fixed, tanyao = bool(an[AN_FIXED] > 0.5), bool(an[AN_TANYAO] > 0.5)
    return {"post_shanten": sh,
            "post_tenpai_yaku": yaku_wait(fixed, float(an[AN_BEST_DAMA]), tanyao) if sh == 0 else None,
            "post_tenpai_yaku_any": yaku_wait(fixed, float(an[AN_ANY_DAMA]), tanyao) if sh == 0 else None,
            "tenpai_discards": int(an[AN_TENPAI_DISCARDS]),
            "post_1shanten_tanyao": tanyao if sh == 1 else None}


def kind_of_name(t: str) -> int:
    t = t.rstrip("r")
    if t in HONORS:
        return 27 + HONORS.index(t)
    return "mps".index(t[1]) * 9 + int(t[0]) - 1


PON_KIND = {i: kind_of_name(n.split(":")[1].split(",")[0]) for i, n in enumerate(NAMES) if HEAD[i] == "pon"}


def yakuhai_kinds(st: KState, seat: int) -> set[int]:
    """役牌の種類：三元牌・場風・自風（三麻の自風は親からの順）"""
    return {31, 32, 33, 27 + st.bakaze, 27 + (seat - st.oya) % N}


def shapes(hand: np.ndarray, melded: dict, pon_kind: int) -> dict[str, bool]:
    """役の形の近似（ポンした後の手と副露で）：
    tanyao：么九牌が手に 1 枚以下で、副露とポンする牌に么九牌がない／honitsu：一番多い色と字牌以外の牌が 1 枚以下／
    toitoi：手の対子・刻子（ポンの 2 枚を除いた後）＋ 副露 ＋ このポン が 4 以上"""
    h = hand.copy()
    h[pon_kind] -= 2
    allk = h.copy()
    for k, c in melded.items():
        allk[k] += c
    allk[pon_kind] += 3
    yao = [0, 8, 9, 17, 18, 26] + list(range(27, 34))
    tanyao = sum(h[k] for k in yao) <= 1 and all(melded.get(k, 0) == 0 for k in yao) and pon_kind not in yao
    suit = [allk[s * 9:(s + 1) * 9].sum() for s in range(3)]
    honitsu = sum(suit) - max(suit) <= 1
    melds = sum(1 for c in melded.values() if c >= 3)
    toitoi = int((h >= 2).sum()) + melds + 1 >= 4
    return {"tanyao": bool(tanyao), "honitsu": bool(honitsu), "toitoi": bool(toitoi)}


def scene_of(row: dict, layout: dict, st: KState, seat: int, legal: set[int]) -> dict | None:
    """ポンできる判断（ロンはできない）の分け方。row：その行の policy・events・events_len・cand_x（と、あれば debug_analysis）"""
    pons = sorted(j for j in legal if HEAD[j] == "pon")
    if not pons or RON in legal:
        return None
    o, _ = layout["hand"]
    hand = np.rint(row["policy"][o:o + 34] * 4).astype(int)
    melded, opened, _ = own_melds(row["events"], row["events_len"])
    k = PON_KIND[pons[0]]
    yh = yakuhai_kinds(st, seat)
    c = row["cand_x"]
    anko = any(hand[y] >= 3 for y in yh)
    pon_flag = bool(c[PON_O + 4] > 0.5)
    pass_flag = bool(c[PASS_O + 4] > 0.5)
    sh_now = int(round(float(c[PASS_O + 1]) * 8))
    sh_pon = int(round(float(c[PON_O + 1]) * 8)) if c[PON_O] > 0.5 else None
    sp = shapes(hand, melded, k)
    yaku_route = (k in yh) or pass_flag or anko
    return {"pons": pons, "kind": k, "pon_yakuhai": k in yh, "pon_flag": pon_flag, "pass_flag": pass_flag, "yakuhai_anko": anko,
            "closed": opened == 0, "from_triplet": bool(hand[k] >= 3), "shanten_now": sh_now,
            "shanten_change": None if sh_pon is None else sh_pon - sh_now, "shapes": sp,
            "meaningless": not yaku_route, "meaningless_no_shape": not yaku_route and not any(sp.values()),
            **(detail_of(row["debug_analysis"], k) if row.get("debug_analysis") is not None else {})}


def run(a) -> dict:
    import torch

    torch.set_num_threads(a.threads)
    cfg, model, upd, layout = load(Path(a.run), Path(a.ckpt), "cpu")
    e = cfg.env
    ranker = load_ranker(Path(a.ckpt), cfg, N)
    sched = [(g, mj_py.game_seed(a.seed, g), [False] * N) for g in range(a.games)]
    env = mj_py.VecEnv(rules=e.rules, num_tables=a.tables, seed=e.seed, threads=a.threads, reward=e.reward, max_events=e.max_events,
                       overrides=e.overrides(), schedule=sched, debug_obs=True, **x_env_kw(cfg, model))
    rng = np.random.default_rng(a.seed)
    rows: list[dict] = []  # ポンできる判断の全部（分け方・モデルの選び方・P(ポン)）
    scenes: dict[int, dict] = {}
    t0 = time.time()
    b = env.observe()
    steps = 0
    while not env.is_done:
        if len(b["decision_id"]) == 0:
            break
        probs, _ = policy(model, b)
        acts = probs.argmax(1)
        br = b["branch_of"] >= 0
        for i in np.nonzero(br)[0]:
            u = crn_uniform(int(b["branch_of"][i]), int(b["branch_rep"][i]), int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i]))
            acts[i] = sample_crn(probs[i], u)
        for i in np.nonzero(~br)[0]:
            legal = set(int(x) for x in np.nonzero(b["mask"][i])[0])
            if not any(HEAD[j] == "pon" for j in legal):
                continue
            st = KState.from_row(b["kyoku_start_scores"][i], b["kyoku_start_info"][i], N)
            seat = int(b["seat"][i])
            sc = scene_of({"policy": b["policy"][i], "events": b["events"][i], "events_len": int(b["events_len"][i]), "cand_x": b["cand_x"][i],
                           "debug_analysis": b["debug_analysis"][i]}, layout, st, seat, legal)
            if sc is None:
                continue
            ch = int(acts[i])
            p_pon = float(sum(probs[i][j] for j in sc["pons"]))
            rec = {k: v for k, v in sc.items() if k != "pons"}
            rec.update(choice=HEAD[ch], p_pon=round(p_pon, 4), p_pass=round(float(probs[i][PASS]), 4))
            rows.append(rec)
            # 2026-12-12：ポンの後が聴牌・1 シャンテンの場面は割合によらず分岐させる（区分ごとの比べの数を取るため）
            near = sc.get("post_shanten") in (0, 1)
            if not sc["meaningless"] or len(scenes) >= a.cap or (not near and rng.random() > a.prob):
                continue
            best = max(sc["pons"], key=lambda j: probs[i][j])
            did = int(b["decision_id"][i])
            env.branch(did, [best, PASS], a.reps, int(rng.integers(1 << 62)))
            preset = Preset(tuple(float(x) for x in b["reward_rank_points"][i]), float(b["reward_coef"][i]), int(b["reward_base"][i]))
            scenes[did] = {**rec, "seat": seat, "game": int(b["game_id"][i]), "kyoku_idx": int(b["kyoku_idx"][i]), "action": NAMES[best],
                           "preset": [list(preset.rank_points), preset.coef, preset.base],
                           "val": [[None] * a.reps for _ in range(2)], "win": [[0] * a.reps for _ in range(2)], "deal_in": [[0] * a.reps for _ in range(2)]}
        b = env.step(b["decision_id"], acts.astype(np.int64))
        steps += 1
        for f in b["finished"]:
            if f.get("branch") is None:
                continue
            parent, seat, cand, rep = f["branch"]
            sc = scenes.get(int(parent))
            if sc is None:
                continue
            v, _ = branch_value(f, seat, Preset(tuple(sc["preset"][0]), sc["preset"][1], sc["preset"][2]), ranker, N)
            rec = f.get("kyoku_end")
            sc["val"][cand][rep] = v
            sc["win"][cand][rep] = int(rec is not None and seat in rec["winners"])
            sc["deal_in"][cand][rep] = int(rec is not None and bool(rec["dealt_in"][seat]))
        if steps % 2000 == 0:
            print(f"step {steps} rows {len(rows)} scenes {len(scenes)} {time.time() - t0:.0f}s", flush=True)
    done = [s for s in scenes.values() if all(x is not None for c in s["val"] for x in c)]
    res = {"update": upd, "ckpt": str(a.ckpt), "games": a.games, "reps": a.reps, "seconds": round(time.time() - t0), "rows": rows, "scenes": done}
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "pon.json").write_text(json.dumps(res, ensure_ascii=False), encoding="utf-8")
    print(json.dumps(summarize(res), ensure_ascii=False), flush=True)
    return res


def _rate(rs: list[dict]) -> dict:
    n = len(rs)
    return {"n": n, "p_pon_argmax": round(sum(r["choice"] == "pon" for r in rs) / n, 4) if n else None,
            "p_pon_mean": round(float(np.mean([r["p_pon"] for r in rs])), 4) if n else None}


def summarize(r: dict) -> dict:
    rows = r["rows"]
    res = {"all": _rate(rows)}
    splits = {
        "flags(pon,pass)": lambda x: f"{int(x['pon_flag'])},{int(x['pass_flag'])}",
        "yakuhai_anko": lambda x: x["yakuhai_anko"],
        "closed": lambda x: x["closed"],
        "from_triplet": lambda x: x["from_triplet"],
        "pon_yakuhai": lambda x: x["pon_yakuhai"],
        "shanten_change": lambda x: x["shanten_change"],
        "meaningless": lambda x: x["meaningless"],
        "meaningless_no_shape": lambda x: x["meaningless_no_shape"],
        "flags×anko": lambda x: f"{int(x['pon_flag'])},{int(x['pass_flag'])}|anko={int(x['yakuhai_anko'])}",
        "meaningless×closed×shanten_change": lambda x: f"{int(x['meaningless'])}|closed={int(x['closed'])}|d={x['shanten_change']}",
        "post_tenpai_yaku": lambda x: x.get("post_tenpai_yaku"),
        "post_tenpai_yaku_any": lambda x: x.get("post_tenpai_yaku_any"),
        "post_1shanten_tanyao": lambda x: x.get("post_1shanten_tanyao"),
        "post_tenpai_yaku×closed": lambda x: f"{x.get('post_tenpai_yaku')}|closed={int(x['closed'])}",
    }
    for name, f in splits.items():
        g = defaultdict(list)
        for x in rows:
            g[str(f(x))].append(x)
        res[name] = {k: _rate(v) for k, v in sorted(g.items())}
    ml = [x for x in rows if x["meaningless"]]
    res["meaningless_share_of_pons"] = round(sum(x["choice"] == "pon" for x in ml) / max(1, sum(x["choice"] == "pon" for x in rows)), 4)
    br = {}
    subs = {"all": lambda s: True, "model_pon": lambda s: s["choice"] == "pon", "model_pass": lambda s: s["choice"] == "pass"}
    for v in ("yakuhai", "kuitan", "other", "none"):
        subs[f"post_tenpai_yaku={v}"] = lambda s, v=v: s.get("post_tenpai_yaku") == v
        subs[f"post_tenpai_yaku_any={v}"] = lambda s, v=v: s.get("post_tenpai_yaku_any") == v
    for v in (True, False):
        subs[f"post_1shanten_tanyao={v}"] = lambda s, v=v: s.get("post_1shanten_tanyao") is v
    for sub, f in subs.items():
        ss = [s for s in r["scenes"] if f(s)]
        if not ss:
            continue
        d = [np.mean(s["val"][0]) - np.mean(s["val"][1]) for s in ss]
        br[sub] = {"n": len(ss), "pon_minus_pass": mean_ci(d), "pt_7dan": [None if x is None else round(x * 135, 1) for x in mean_ci(d)[:3]],
                   "win": [round(float(np.mean([np.mean(s["win"][c]) for s in ss])), 4) for c in (0, 1)],
                   "deal_in": [round(float(np.mean([np.mean(s["deal_in"][c]) for s in ss])), 4) for c in (0, 1)],
                   "p_pon_mean": round(float(np.mean([s["p_pon"] for s in ss])), 4)}
    res["branch"] = br
    return res


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--run", required=True)
    r.add_argument("--ckpt", required=True)
    r.add_argument("--games", type=int, default=1000)
    r.add_argument("--seed", type=int, default=20261217)
    r.add_argument("--reps", type=int, default=16)
    r.add_argument("--cap", type=int, default=600, help="分岐させる意味のないポンの場面の上限")
    r.add_argument("--prob", type=float, default=0.5, help="意味のないポンの場面を分岐させる割合（半荘の前の方に偏らないように）")
    r.add_argument("--tables", type=int, default=96)
    r.add_argument("--threads", type=int, default=4)
    r.add_argument("--out", required=True)
    s = sub.add_parser("summary")
    s.add_argument("file")
    a = ap.parse_args()
    if a.cmd == "run":
        run(a)
    else:
        print(json.dumps(summarize(json.loads(Path(a.file).read_text(encoding="utf-8"))), ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
