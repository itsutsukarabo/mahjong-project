"""確かめの局面の組（RECHECK_CORRECT_PLAN §8.1、0 の測り。学習には使わない）。

uv run python -m mjrl.recheck_probe --run runs/fever2 --model runs/fever2/best.pt --name probe_u300 --states 3000 --games 20000 --reps 16 \
    --seed 778001 --threads 12 --out runs/recheck0/probe

1. 集める：モデル同士の自己対戦（学習の牌山と別の種 --seed）で、席・局ごとに最初の「立直できる判断」（立直とダマの両方が合法）。
   立直の打牌はそのモデルの立直の中で一番確率の高い牌、ダマは同じ牌を立直せずに切る（riichi_branch の R と D1 と同じ）。
   局面の方策の入力と、その時の立直・ダマの log 確率も残す（6a で後の重みのロジットを同じ入力で測る）。
2. 打ち直す：学習の打ち比べと同じ VecEnv.branch（D-099）で、R と D1 を 16 回ずつ局の終わりまで。繰り返しごとに、まだ誰も見ていない牌を
   混ぜ直す（D-093、Kyoku::reshuffle_unseen。同じ回の R と D1 は同じ混ぜ方）。続きは出発点の重みで抽選し、同じ回の R と D1 は同じ乱数
   （共通乱数）。物差しは学習の打ち比べと同じ局の終わりの報酬（rollout.terminal_reward、その席）。fever_score（点の差 ÷ score_scale）も残す。
   P0（riichi_branch）は対局の始めから打ち直す形で、フィーバーの山の形では混ぜ直しができない（16 回とも同じ山）ので、こちらにした。
   枝分かれの卓が --max-tables を越える間は、新しい局面を取らない（取るかどうかは結果に依らない）。
3. 印：同じ回の対の差 d_r ＝ D1 − R。偶数番の 8 回を S、奇数番の 8 回を E にして、S の t（自由度 7）が ＋k_S を超え E の平均も正なら D
   （ダマが有意に良い）、−k_S を下回り E も負なら R、|t| ≤ k_S なら N、S で有意だが E が逆向きなら X（どれでもない）。
4. 6a を始める条件（§8.1、測る前に固定）：D ≥ MIN_N 20、かつ二項分布 B(n, p₀ ＝ 0.04283 ／ 2) で P(X ≥ D) ＜ 0.05（片側）。
   D・R・N・X の数を、待ちの区分（measure の wait_bucket）とフィーバーの条件の有無ごとにも出す（見るだけ）
"""

from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path

import mj_py
import numpy as np
import torch

from . import cpu_threads
from . import riichi_branch as rb
from .config import from_dict
from .diagnose import load_any
from .measure import W, wait_bucket
from .model import dims_of
from .rollout import TENSOR_KEYS, forward, terminal_reward, to_device
from .hostmem import free_gb
from .stats import finished_arrays

K_S = 2.0
MIN_N = 20
# 偶然で D が付く割合：P(t_7 ＞ 2.0) ＝ 0.04283 の半分（§8.1）。丸めた 0.0214 では n ＝ 3,000 の線が 78 になる（P(X ≥ 78) ＝ 0.04996）ので丸めない
P0_NULL = 0.04283 / 2
ALPHA = 0.05


def binom_sf(d: int, n: int, p: float) -> float:
    """P(X ≥ d)、X ~ B(n, p)（対数で足す）"""
    if d <= 0:
        return 1.0
    lp, lq = math.log(p), math.log1p(-p)
    terms = [math.lgamma(n + 1) - math.lgamma(k + 1) - math.lgamma(n - k + 1) + k * lp + (n - k) * lq for k in range(d, n + 1)]
    m = max(terms)
    return float(math.exp(m) * sum(math.exp(x - m) for x in terms))


def need_d(n: int, p: float = P0_NULL, alpha: float = ALPHA) -> int:
    """P(X ≥ d) ＜ alpha になる一番小さい d"""
    d = int(n * p)
    while binom_sf(d, n, p) >= alpha:
        d += 1
    return d


def mark_of(d: np.ndarray, k: float = K_S) -> tuple[str, float]:
    """d は同じ回の対の差（D1 − R、回の順）。偶数番 S・奇数番 E。戻り値は（印、S の t）"""
    s, e = d[0::2], d[1::2]
    mu, sd = float(s.mean()), float(s.std(ddof=1))
    t = mu / (sd / math.sqrt(len(s))) if sd > 0 else (math.copysign(math.inf, mu) if mu != 0 else 0.0)
    me = float(e.mean())
    if abs(t) <= k:
        return "N", t
    if t > 0:
        return ("D" if me > 0 else "X"), t
    return ("R" if me < 0 else "X"), t


def probs(model, b: dict, dev: torch.device, chunk: int = 1024) -> np.ndarray:
    t = to_device(b, TENSOR_KEYS, dev)
    n = len(b["decision_id"])
    out = []
    with torch.no_grad():
        for s in range(0, n, chunk):
            sub = {k: v[s : s + chunk] for k, v in t.items()}
            out.append(torch.softmax(forward(model, sub, False, critic=False).logits.float(), -1).cpu().numpy())
    return np.concatenate(out) if out else np.zeros((0, 0))


GROUPS = ("any", "empty_wait", "dama_yaku")


def group_ok(group: str, an_row: np.ndarray, k: int) -> bool:
    """RECHECK_CORRECT_PLAN §8.11 の組の条件（k は立直で切る牌の種類、an_row は debug_analysis の行）。
    empty_wait：k を切った後の待ちの見えない枚数が 0（聴牌で、和了牌が 1 枚も残っていない）。dama_yaku：立直しなくてもロンで役が付く待ちの見えない枚数が 1 以上"""
    if group == "empty_wait":
        return float(an_row[k * W]) == 0.0
    if group == "dama_yaku":
        return float(an_row[k * W + 2]) >= 1.0
    return True


def collect_branch(model, cfg, games: int, seed: int, acts, layout, n_states: int, reps: int, dev: torch.device, max_tables: int, log=print,
                   infer_chunk: int = 1024, group: str = "any", saved: list[dict] | None = None, branch_seed: int | None = None,
                   tol: float = 1e-4) -> tuple[list[dict], dict]:
    """自己対戦で局面を取り、その場で VecEnv.branch（R と D1、reps 回）を作って局の終わりまで打つ。戻り値は（局面、(局面, "R"|"D1", 回) → 結果）。
    infer_chunk：1 回の推論を分ける行の数（RECHECK_CORRECT_PLAN §8.8、オーナー 2026-12-28。分け方で結果は変わらない。test_probe_infer_chunk）
    group：局面の組（§8.11、オーナー 2026-12-28）。any は前の取り方のまま。ほかは、立直の候補のうち group_ok を満たし、その牌のダマの打牌も合法な
    ものが 1 つ以上ある判断だけを取り（合わない判断では、その対局と席をまだ取っていないものとして進む）、その中で確率が一番大きい立直を R にする。
    saved（CURRICULUM_V2 §18.5 の陽性対照、オーナー 2027-01-01）：保存した局面（*_states.jsonl の行）と同じ（対局, 局, イベント, 席）の判断だけを
    打ち直す（recollect と同じ突き合わせ：宣言牌・p_riichi（tol 以内）・fever_reach が保存した値と同じ。合わなければ外して穴埋めしない）。
    n_states・max_tables は使わない（保存した局面は全部打ち直す）。局面の並びは保存した並び（states の saved_i）。
    branch_seed：打ち直しの乱数の種（None なら seed。元の対局の乱数は seed のまま）"""
    assert group in GROUPS, group
    bseed = seed if branch_seed is None else branch_seed
    off = {nm: o for nm, o, _ in layout}
    to = off["table"]
    want = None
    bad: dict[int, str] = {}
    if saved is not None:
        want = {(int(st["game"]), int(st["key"][0]), int(st["key"][1]), int(st["key"][2])): i for i, st in enumerate(saved)}
        games = min(games, max(int(st["game"]) for st in saved) + 1)
    sched = [(i, mj_py.game_seed(seed, i), [False] * 3) for i in range(games)]
    env = rb.make_env(cfg, sched, debug=True)
    states: list[dict] = []
    taken: set[tuple[int, int]] = set()
    parent: dict[int, int] = {}
    results: dict[tuple[int, str, int], dict] = {}
    active = 0
    skipped_load = 0
    steps = 0
    games_done = 0
    # §8.14 の f：元の対局の判断の数・立直のできる判断（立直とその牌のダマの打牌が両方合法）・組の条件に合う判断（局面を取る前も後も、全部数える）
    cnt = {"decisions": 0, "riichi_able": 0, "group_cond": 0}
    t0 = time.time()
    b = env.observe()
    while not env.is_done:
        if want is None and len(states) >= n_states and active == 0:
            # 局面がそろい、打ち直しも全部終わった：残りの対局は打たない
            break
        if want is not None and len(states) + len(bad) >= len(want) and active == 0:
            break
        n = len(b["decision_id"])
        p = probs(model, b, dev, infer_chunk)
        isb = b["branch_of"] >= 0
        a = np.zeros(n, np.int64)
        an = b["debug_analysis"]
        for i in range(n):
            kk, ev, s = int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i])
            if isb[i]:
                # 同じ回の R と D1 は同じ乱数（親の判断・回・局・イベント・席から）
                u = rb.crn_uniform(bseed, 1, int(b["branch_of"][i]), int(b["branch_rep"][i]), kk, ev, s)
                a[i] = rb.sample_crn(p[i], u)
                continue
            g = int(b["game_id"][i])
            a[i] = rb.sample_crn(p[i], rb.crn_uniform(seed, g, kk, ev, s))
            cnt["decisions"] += 1
            reach = b["mask"][i] & acts.is_reach
            if not reach.any():
                continue
            ra = np.nonzero(reach)[0]
            able = [r for r in ra if b["mask"][i][int(acts.dahai_of_reach[r])]]
            cnt["riichi_able"] += bool(able)
            if group != "any":
                ra = np.array([r for r in able if group_ok(group, an[i], int(acts.tile_kind[r]))], np.int64)
                cnt["group_cond"] += bool(len(ra))
            si = None
            if want is not None:
                si = want.get((g, kk, ev, s))
                if si is None or len(ra) == 0:
                    continue
                st0 = saved[si]
                r_act = int(ra[np.argmax(p[i][ra])])
                why = []
                if r_act != int(st0["reach_action"]):
                    why.append(f"reach_action {r_act} != {st0['reach_action']}")
                if abs(float(p[i][r_act]) - float(st0["p_riichi"])) > tol:
                    why.append(f"p_riichi {float(p[i][r_act]):.6g} != {st0['p_riichi']:.6g}")
                if int(an[i, 252 + int(acts.tile_kind[r_act])]) != int(st0["fever_reach"]):
                    why.append(f"fever_reach {int(an[i, 252 + int(acts.tile_kind[r_act])])} != {st0['fever_reach']}")
                if why:
                    bad[si] = "; ".join(why)
                    continue
            else:
                if (g, s) in taken or len(states) >= n_states:
                    continue
                if group != "any":
                    if len(ra) == 0:
                        continue
                taken.add((g, s))
                if active >= max_tables:
                    skipped_load += 1
                    continue
            r_act = int(ra[np.argmax(p[i][ra])])
            d_act = int(acts.dahai_of_reach[r_act])
            if not b["mask"][i][d_act]:
                continue
            k = acts.tile_kind[r_act]
            oya = bool(b["policy"][i, to + 8] > 0.5)
            did = int(b["decision_id"][i])
            made = env.branch(did, [r_act, d_act], reps, int(rb.crn_uniform(bseed, g, s, 99) * 2**62))
            active += made
            parent[did] = len(states)
            states.append({
                "game": g, "seat": s, "key": [kk, ev, s], "reach_action": r_act, "dahai_action": d_act,
                "wait": float(an[i, k * W]), "dama_yaku": bool(an[i, k * W + 2] > 0), "dama_rem": float(an[i, k * W + 2]),
                "dama_points": float(an[i, k * W + 3]), "riichi_points": float(an[i, k * W + 4]),
                "turn": int(an[i, 213]), "oya": oya, "dama_one_han": float(an[i, 218 + k]), "fever_ready": bool(an[i, 252 + k] > 0),
                **({"group": group, "wait_remaining": float(an[i, k * W]), "fever_reach": int(an[i, 252 + k]),
                    "b_nuki": int(an[i, B_NUKI + k]) if an.shape[1] > B_NUKI else None} if group != "any" else {}),
                "p_riichi": float(p[i][r_act]), "p_dama": float(p[i][d_act]),
                "logp_riichi": float(np.log(max(p[i][r_act], 1e-30))), "logp_dama": float(np.log(max(p[i][d_act], 1e-30))),
                "inputs": {kk2: np.array(b[kk2][i]) for kk2 in TENSOR_KEYS if kk2 in b},
                **({"saved_i": si} if si is not None else {}),
            })
        b = env.step(b["decision_id"], a)
        fbr = [f for f in b["finished"] if f.get("branch") is not None]
        games_done += sum(1 for f in b["finished"] if f.get("branch") is None)
        if fbr:
            term = terminal_reward(cfg.reward, finished_arrays(fbr))
            for f, tr in zip(fbr, term):
                par, seat, cand, r = f["branch"]
                si = parent[int(par)]
                results[(si, ("R", "D1")[int(cand)], int(r))] = {"reward": float(tr[seat]),
                                                                  "fever_score": float(f["stats"]["score_delta"][seat]) / cfg.reward.score_scale}
                active -= 1
        steps += 1
        if steps % 200 == 0:
            fg = free_gb()
            if fg < 8.0:
                # D-167：PC の空き 8 GB を守る
                raise SystemExit(f"recheck_probe stopped: free memory {fg:.2f} GB < 8 GB")
        if steps % 2000 == 0:
            log(f"steps {steps}: states {len(states)}, results {len(results)}, active {active}, free {free_gb():.1f} GB, {time.time() - t0:.0f}s")
    # 実際に打った対局の数（オーナー 2026-12-28 の 1a）：終わった元の対局の数と、3,000 個目の局面を取った対局の番号 ＋ 1
    # - games_finished：ループを抜けるまでに終わった元の対局（枝分かれでない）の数。局面がそろい打ち直しが終わったら、打っている途中の対局を残して抜ける
    # - games_to_last_state：最後に取った局面の対局の番号 ＋ 1。その対局はまだ終わっていないことがあるので、games_finished より大きいことがある
    #   （§8.8 の β の u25：33,606 ＞ 33,594）
    # - いつも成り立つ関係（2026-12-29、test_probe_infer_chunk）：元の対局は schedule の番号の順に、min(256, games) の卓で始まり、
    #   元の卓の対局が終わるとその卓で次の番号を始める（mj-py env.rs の start_games・next_spec。枝分かれの卓は終わると消え、次の対局を始めない）。
    #   なので、始めた対局の数 ＝ min(games, 卓の数 ＋ games_finished)、games_to_last_state ≦ それ
    if want is not None:
        for i in range(len(saved)):
            if i not in bad and all(x.get("saved_i") != i for x in states):
                bad[i] = "not reached"
    return states, {"results": results, "skipped_load": skipped_load, "steps": steps, "games_finished": games_done, "counts": cnt, "bad": bad,
                    "games_to_last_state": (states[-1]["game"] + 1) if states else 0}


B_NUKI = 286  # debug_analysis の [286, 320)：その牌を切って立直した後の b_nuki（riichi = true、9 は昇格が届かない。mj-py env.rs、§8.13）
UNREACHABLE = 9


def recollect(model, cfg, games: int, seed: int, acts, dev: torch.device, saved: list[dict], infer_chunk: int = 1024, group: str = "any",
              tol: float = 1e-4, log=print) -> dict:
    """§8.13（オーナー 2026-12-28）：collect_branch と同じ種・重み・推論の分け方で、対局だけを打つ（打ち直しの比べはしない）。保存した局面と同じ
    （対局, 局, イベント, 席）の判断で、debug_analysis の [286, 320) を読む。突き合わせは番号だけで行い、その判断が (1) 保存した局面と同じ番号で
    その（対局, 席）の最初の組の条件を満たす判断であること、(2) 組の条件の立直のうち確率が一番大きいものが保存した宣言牌（reach_action）であること、
    (3) その立直の確率が保存した p_riichi と tol 以内で一致すること、(4) fever_reach が保存した値と同じこと、を確かめる。一致しない局面は外す（穴埋めしない）。
    戻り値：局面ごとの読んだ値（i は保存した並びの番号）、一致しなかった局面とその訳、牌譜から数えた見えている牌（§8.13 の e）"""
    assert group in GROUPS and group != "any", group
    want = {(int(st["game"]), int(st["key"][0]), int(st["key"][1]), int(st["key"][2])): i for i, st in enumerate(saved)}
    first_of = {(int(st["game"]), int(st["seat"])): i for i, st in enumerate(saved)}
    last_game = max(int(st["game"]) for st in saved)
    sched = [(i, mj_py.game_seed(seed, i), [False] * 3) for i in range(min(games, last_game + 1))]
    env = rb.make_env(cfg, sched, debug=True, logs=True)
    taken: set[tuple[int, int]] = set()
    got: dict[int, dict] = {}
    bad: dict[int, str] = {}
    logs: dict[int, str] = {}
    games_of_saved = {int(st["game"]) for st in saved}
    steps = 0
    t0 = time.time()
    b = env.observe()
    while not env.is_done:
        n = len(b["decision_id"])
        p = probs(model, b, dev, infer_chunk)
        a = np.zeros(n, np.int64)
        an = b["debug_analysis"]
        for i in range(n):
            g, kk, ev, s = int(b["game_id"][i]), int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i])
            a[i] = rb.sample_crn(p[i], rb.crn_uniform(seed, g, kk, ev, s))
            if (g, s) in taken:
                continue
            reach = b["mask"][i] & acts.is_reach
            if not reach.any():
                continue
            ra = np.array([r for r in np.nonzero(reach)[0] if b["mask"][i][int(acts.dahai_of_reach[r])] and group_ok(group, an[i], int(acts.tile_kind[r]))],
                          np.int64)
            if len(ra) == 0:
                continue
            taken.add((g, s))
            si = want.get((g, kk, ev, s))
            fi = first_of.get((g, s))
            if si is None:
                if fi is not None and fi not in got and fi not in bad:
                    bad[fi] = f"first qualifying decision moved to {[kk, ev, s]}"
                continue
            st = saved[si]
            r_act = int(ra[np.argmax(p[i][ra])])
            k = int(acts.tile_kind[r_act])
            why = []
            if r_act != int(st["reach_action"]):
                why.append(f"reach_action {r_act} != {st['reach_action']}")
            if abs(float(p[i][r_act]) - float(st["p_riichi"])) > tol:
                why.append(f"p_riichi {float(p[i][r_act]):.6g} != {st['p_riichi']:.6g}")
            if int(an[i, 252 + k]) != int(st["fever_reach"]):
                why.append(f"fever_reach {int(an[i, 252 + k])} != {st['fever_reach']}")
            if why:
                bad[si] = "; ".join(why)
                continue
            got[si] = {"i": si, "b_nuki": int(an[i, B_NUKI + k]), "reach_kind": k, "p_riichi_now": float(p[i][r_act]),
                       "p_riichi_diff": float(p[i][r_act]) - float(st["p_riichi"]), "hand": [int(x) for x in b["debug_hand"][i]],
                       "melds": int(b["debug_melds"][i])}
        b = env.step(b["decision_id"], a)
        for f in b["finished"]:
            if f.get("branch") is None and int(f["game_id"]) in games_of_saved:
                logs[int(f["game_id"])] = f["log_jsonl"]
        steps += 1
        if steps % 200 == 0:
            fg = free_gb()
            if fg < 8.0:
                raise SystemExit(f"recheck_probe stopped: free memory {fg:.2f} GB < 8 GB")
        if steps % 2000 == 0:
            log(f"recollect steps {steps}: got {len(got)}, bad {len(bad)}, logs {len(logs)}, free {free_gb():.1f} GB, {time.time() - t0:.0f}s")
    for i in range(len(saved)):
        if i not in got and i not in bad:
            bad[i] = "not reached"
    for si, x in got.items():
        st = saved[si]
        x["seen"] = seen_from_log(logs.get(int(st["game"])), int(st["key"][0]), int(st["key"][1]), int(st["seat"]))
    return {"got": [got[i] for i in sorted(got)], "bad": {str(i): bad[i] for i in sorted(bad)}, "steps": steps, "seconds": time.time() - t0}


NUKI_NAMES = {"1m": 0, "Fm": 2, "Bm": 4}


def _nk(pai: str) -> str | None:
    for nm in NUKI_NAMES:
        if pai.startswith(nm):
            return nm
    return None


def seen_from_log(log_jsonl: str | None, kyoku: int, event: int, seat: int) -> dict | None:
    """§8.13 の e：牌譜（その局の event_idx が判断のイベントより前のもの）から数えた、席から見える 1m・フィ萬・バ萬の枚数と、席ごとの抜いた牌。
    見えている ＝ 自分の配牌とツモ・全員の河・全員の抜き・鳴きの牌・ドラ表示牌（エンジンの seat_view を、人の目で確かめるための数え直し）"""
    if log_jsonl is None:
        return None
    vis = {nm: 0 for nm in NUKI_NAMES}
    nuki = [{nm: 0 for nm in NUKI_NAMES} for _ in range(3)]
    own_in = {nm: 0 for nm in NUKI_NAMES}  # 自分の手に入った枚数（配牌・ツモ）
    own_out = {nm: 0 for nm in NUKI_NAMES}  # 自分の手から出た枚数（打牌・抜き・鳴きに使った牌）
    fever_started = False
    for ln in log_jsonl.splitlines():
        e = json.loads(ln)
        if e.get("kyoku_idx") != kyoku or e.get("event_idx", 0) >= event:
            continue
        t = e["type"]
        if t == "kyoku_start":
            for pai in e["tehais"][seat]:
                if (nm := _nk(pai)):
                    own_in[nm] += 1
            for pai in [e.get("dora_indicator")] if e.get("dora_indicator") else []:
                if (nm := _nk(pai)):
                    vis[nm] += 1
        elif t == "tsumo" and e["actor"] == seat:
            if (nm := _nk(e.get("pai", "?"))):
                own_in[nm] += 1
        elif t in ("dahai", "kita"):
            if (nm := _nk(e["pai"])):
                if e["actor"] == seat:
                    own_out[nm] += 1
                vis[nm] += 1
                if t == "kita":
                    nuki[e["actor"]][nm] += 1
        elif t in ("pon", "chi", "daiminkan", "ankan", "kakan"):
            # 鳴いた牌（pai）は河で数え済み。手から出た牌：ポン・チー・大明槓・暗槓は consumed、加槓は加えた牌 pai（consumed は元のポンの 3 枚）
            for pai in ([e["pai"]] if t == "kakan" else e.get("consumed", [])):
                if (nm := _nk(pai)):
                    vis[nm] += 1
                    if e["actor"] == seat:
                        own_out[nm] += 1
        elif t == "dora":
            if (nm := _nk(e.get("dora_indicator", "?"))):
                vis[nm] += 1
        elif t == "reach_accepted" and e.get("fever"):
            fever_started = True
    hand = {nm: own_in[nm] - own_out[nm] for nm in NUKI_NAMES}
    return {"visible_with_hand": {nm: vis[nm] + hand[nm] for nm in NUKI_NAMES}, "hand": hand, "nuki": nuki, "fever_started": fever_started}


def nuki_reachable(seen: dict, seat: int, need: dict | None = None) -> bool:
    """牌譜からの数え直しだけで「抜きの条件（1m 2 枚・フィ萬・バ萬）がまだそろい得るか」：自分の抜いた枚数 ＋ 手の中の枚数 ＋ 見えていない枚数 ≥ 要る枚数
    （フィーバー三麻の牌の枚数 1m 4・フィ萬 2・バ萬 2）。立直した後の手の形は変わらないので、抜きの牌の数だけで決まる"""
    need = need or {"1m": 2, "Fm": 1, "Bm": 1}
    copies = {"1m": 4, "Fm": 2, "Bm": 2}
    if seen["fever_started"]:
        return False
    return all(seen["nuki"][seat][nm] + seen["hand"][nm] + (copies[nm] - seen["visible_with_hand"][nm]) >= need[nm] for nm in need)


def split_table(ms: list[dict], bn: dict[int, int]) -> dict:
    """§8.13 の b・c：G-a（発動しない・昇格も届かない）・G-b（発動しない・届く）・G-c（発動する）ごとの局面の数・D・R・N・X・符号の入れ替えの p
    （D の向き：perm_null〔D1 − R〕、R の向き：perm_null〔R − D1〕の D の数 ＝ R の数）・ダマ − 立直の差の平均と 95% の区間。bn：局面の番号 → b_nuki"""
    out = {}
    for gname, cond in (("G-a", lambda m, v: m["fever_reach"] == 0 and v == UNREACHABLE),
                        ("G-b", lambda m, v: m["fever_reach"] == 0 and v != UNREACHABLE),
                        ("G-c", lambda m, v: m["fever_reach"] > 0)):
        sub = [m for m in ms if m["i"] in bn and cond(m, bn[m["i"]])]
        if not sub:
            out[gname] = {"n": 0}
            continue
        ds = np.array([np.array(m["d1"]) - np.array(m["r"]) for m in sub])
        pd, pr = perm_null(ds), perm_null(-ds)
        sm = diff_summary(sub)
        out[gname] = {"n": len(sub), **{c: sum(m["mark"] == c for m in sub) for c in "DRNX"}, "p_D": pd["p"], "p_R": pr["p"],
                      "perm_D_obs": pd["D"], "perm_R_obs": pr["D"], "mean_dama_minus_riichi": sm["mean_dama_minus_riichi"], "ci95": sm["ci95"],
                      "sigma_median": sm["sigma_per_state"]["median"], "reps_needed_group": sm["reps_needed"]["from_group_mean_and_median_sigma"],
                      "reps_needed_per_state_median": sm["reps_needed"]["per_state_median"]}
    return out


def marks(states: list[dict], results: dict, reps: int, metric: str = "reward") -> list[dict]:
    """metric：印・r・d1 に使う物差し。reward は局の終わりの報酬（terminal_reward、前の形）、fever_score はレーキの後の点の差 ÷ score_scale（§8.14）。
    もう一方の物差しの印は mark_reward・mark_fever_score に残す"""
    assert metric in ("reward", "fever_score"), metric
    out = []
    for si, st in enumerate(states):
        rw = np.array([results[(si, "R", j)]["reward"] for j in range(reps)])
        dw = np.array([results[(si, "D1", j)]["reward"] for j in range(reps)])
        fr = np.array([results[(si, "R", j)]["fever_score"] for j in range(reps)])
        fd = np.array([results[(si, "D1", j)]["fever_score"] for j in range(reps)])
        r, d1 = (rw, dw) if metric == "reward" else (fr, fd)
        m, t = mark_of(d1 - r)
        out.append({"i": si, "game": st["game"], "seat": st["seat"], "key": st["key"], "mark": m, "t_s": t,
                    "mean_s": float((d1 - r)[0::2].mean()), "mean_e": float((d1 - r)[1::2].mean()),
                    "wait": wait_bucket(st["wait"]), "fever": "fever_ready" if st["fever_ready"] else "no_fever",
                    "dama_han": rb.dama_han(st), "logp_riichi": st["logp_riichi"], "logp_dama": st["logp_dama"],
                    "mark_fever_score": mark_of(fd - fr)[0], "mark_reward": mark_of(dw - rw)[0], "metric": metric,
                    "r": r.round(6).tolist(), "d1": d1.round(6).tolist(),
                    **({"fever_reach": st["fever_reach"], "wait_remaining": st["wait_remaining"]} if "fever_reach" in st else {}),
                    **({"b_nuki": st["b_nuki"]} if st.get("b_nuki") is not None else {})})
    return out


def count_table(ms: list[dict]) -> dict:
    def cnt(sub):
        c = {k: 0 for k in "DRNX"}
        for x in sub:
            c[x["mark"]] += 1
        return c | {"n": len(sub)}

    tab = {"all": cnt(ms)}
    for g in ("wait", "fever", "dama_han"):
        for v in sorted({x[g] for x in ms}):
            tab[f"{g}={v}"] = cnt([x for x in ms if x[g] == v])
    if ms and "fever_reach" in ms[0]:
        # §8.11 の組：その立直でフィーバーが発動するか（0 なし・1 フィーバー・2 ダブル）
        for v in sorted({x["fever_reach"] for x in ms}):
            tab[f"fever_reach={v}"] = cnt([x for x in ms if x["fever_reach"] == v])
    for f in sorted({x["fever"] for x in ms}):
        for w in sorted({x["wait"] for x in ms}):
            sub = [x for x in ms if x["fever"] == f and x["wait"] == w]
            if sub:
                tab[f"fever×wait={f}|{w}"] = cnt(sub)
    return tab


PERM_N = 10000
PERM_SEED = 20261226


def perm_null(ds: np.ndarray, n_perm: int = PERM_N, seed: int = PERM_SEED, k: float = K_S) -> dict:
    """6b の線 A の偶然の線（RECHECK_CORRECT_PLAN §8.1、オーナー 2026-12-26）。ds は（局面, 回）の同じ回の対の差 D1 − R。
    入れ替え 1 回ごとに、局面ごと・回ごとに独り立ちに確率 1/2 で差の符号を替える（その回の R と D1 を入れ替えるのと同じ。回の番号は動かさないので、
    S〔偶数番〕と E〔奇数番〕の分け方と、同じ回の対は崩れない）。印は mark_of と同じ。戻り値は D の数の分布の要約と、実際の D 以上になった割合の p
    （p ＝ (1 ＋ 入れ替えの D ≥ 実際の D の回数) ／ (1 ＋ n_perm)）"""
    rng = np.random.default_rng(seed)
    n, reps = ds.shape

    def count_d(x: np.ndarray) -> int:
        s, e = x[:, 0::2], x[:, 1::2]
        mu, sd = s.mean(1), s.std(1, ddof=1)
        with np.errstate(divide="ignore", invalid="ignore"):
            tt = np.where(sd > 0, mu / (sd / math.sqrt(s.shape[1])), np.where(mu != 0, np.sign(mu) * np.inf, 0.0))
        return int(((tt > k) & (e.mean(1) > 0)).sum())

    obs = count_d(ds)
    null = np.empty(n_perm, np.int64)
    for i in range(n_perm):
        null[i] = count_d(ds * rng.choice((-1.0, 1.0), size=(n, reps)))
    return {"D": obs, "p": float((1 + (null >= obs).sum()) / (1 + n_perm)), "null_mean": float(null.mean()), "null_q95": float(np.quantile(null, 0.95)),
            "n_perm": n_perm, "seed": seed}


def judge(ms: list[dict]) -> dict:
    n = len(ms)
    d = sum(x["mark"] == "D" for x in ms)
    p = binom_sf(d, n, P0_NULL)
    return {"n": n, "D": d, "null_expected": n * P0_NULL, "binom_p_ge_D": p, "need_D_for_binom": need_d(n),
            "cond1_D_ge_min_n": d >= MIN_N, "cond2_D_above_null": p < ALPHA, "start_6a_ok": d >= MIN_N and p < ALPHA,
            "k_s": K_S, "min_n": MIN_N, "p0_null": P0_NULL, "alpha": ALPHA}


def diff_summary(ms: list[dict], k: float = K_S) -> dict:
    """§8.11 の出す数：局面ごとの差（ダマ − 立直、全部の回の平均）の局面にわたる平均と 95% の区間（正規の近似）、局面ごとのばらつき σ（回の対の差の
    標準偏差）、印の数（物差しの報酬と fever_score）、1 局面の S の t が k を越えるのに要る回の数の見込み（S の回 (k σ ／ |差|)² の 2 倍 ＝ S ＋ E。計算だけ）"""
    d = np.array([np.array(m["d1"]) - np.array(m["r"]) for m in ms])
    per = d.mean(1)
    sig = d.std(1, ddof=1)
    n = len(per)
    mu, se = float(per.mean()), float(per.std(ddof=1) / math.sqrt(n)) if n > 1 else float("nan")
    sig_med = float(np.median(sig))

    def need(m: float, sd: float) -> float | None:
        return None if m == 0 else float(2 * math.ceil((k * sd / abs(m)) ** 2))

    with np.errstate(divide="ignore", invalid="ignore"):
        per_need = np.where(per != 0, 2 * np.ceil((k * sig / np.abs(per)) ** 2), np.inf)
    marks_r = {c: sum(m["mark"] == c for m in ms) for c in "DRNX"}
    marks_f = {c: sum(m["mark_fever_score"] == c for m in ms) for c in "DRNX"}
    return {"n": n, "reps": int(d.shape[1]), "mean_dama_minus_riichi": mu, "ci95": [mu - 1.96 * se, mu + 1.96 * se], "se": se,
            "sd_between_states": float(per.std(ddof=1)) if n > 1 else None,
            "sigma_per_state": {"median": sig_med, "mean": float(sig.mean()), "q10": float(np.quantile(sig, 0.1)), "q90": float(np.quantile(sig, 0.9))},
            "marks_reward": marks_r, "marks_fever_score": marks_f,
            "reps_needed": {"from_group_mean_and_median_sigma": need(mu, sig_med), "per_state_median": float(np.median(per_need)),
                            "per_state_frac_finite": float(np.isfinite(per_need).mean()), "k_s": k,
                            "note": "S の回 (k σ ／ |差|)² の 2 倍（S ＋ E）。計算だけで、回し直さない"}}


def save_inputs(states: list[dict], path: Path) -> None:
    """方策の入力（TENSOR_KEYS の名前のまま）と、局面の印（meta_ の名前）"""
    keys = sorted(states[0]["inputs"])
    np.savez_compressed(path, **{k: np.stack([s["inputs"][k] for s in states]) for k in keys},
                        meta_game=np.array([s["game"] for s in states]), meta_seat=np.array([s["seat"] for s in states]),
                        meta_key=np.array([s["key"] for s in states]), meta_reach_action=np.array([s["reach_action"] for s in states]),
                        meta_dahai_action=np.array([s["dahai_action"] for s in states]))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--name", required=True)
    ap.add_argument("--states", type=int, default=3000)
    ap.add_argument("--games", type=int, default=20000, help="対局の数の上限（局面がそろって打ち直しが終われば、その前に終える）")
    ap.add_argument("--reps", type=int, default=16)
    ap.add_argument("--seed", type=int, default=778001)
    ap.add_argument("--threads", type=int, default=12)
    ap.add_argument("--max-tables", type=int, default=8192, help="同時に打つ枝分かれの卓の上限（メモリ）")
    ap.add_argument("--device", default="cuda")
    ap.add_argument("--infer-chunk", type=int, default=1024, help="1 回の推論を分ける行の数（§8.8。結果は変わらず、GPU の最大だけが下がる）")
    ap.add_argument("--out", required=True)
    ap.add_argument("--group", choices=GROUPS, default="any", help="局面の組（RECHECK_CORRECT_PLAN §8.11）。any は前の取り方")
    ap.add_argument("--metric", choices=("reward", "fever_score"), default="reward", help="印と差の物差し（§8.14 は fever_score）")
    ap.add_argument("--recollect", default=None,
                    help="§8.13：保存した局面（*_states.jsonl）と同じ判断を、打ち直しなしで取り直して debug_analysis の [286, 320) を読み、G-a・G-b・G-c に分ける")
    ap.add_argument("--positions", default=None,
                    help="CURRICULUM_V2 §18.5 の陽性対照：保存した局面（*_states.jsonl）と同じ判断を取り直し、そこだけを --reps 回打ち直す")
    ap.add_argument("--fever-reach", type=int, default=None, help="--positions の局面のうち、この fever_reach の局面だけ（§8.12.4 は 0）")
    ap.add_argument("--branch-seed", type=int, default=None, help="打ち直しの乱数の種（なければ --seed。元の対局の乱数は --seed のまま）")
    a = ap.parse_args()
    if a.recollect:
        return main_recollect(a)
    if a.positions:
        return main_positions(a)
    if a.reps % 2 or a.reps < 4:
        raise SystemExit("--reps must be even and >= 4")
    # 合わせて a.threads（torch と卓に半分ずつ、interop 1。cpu_threads、オーナー 2026-12-28。前は両方に a.threads で合わせて 24）
    ct = cpu_threads.apply(a.threads)
    meter = cpu_threads.CpuMeter()
    rb.THREADS = ct["rayon"]
    out = Path(a.out)
    if (out / f"{a.name}.json").exists():
        raise SystemExit(f"{out / a.name}.json exists")
    out.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    cfg = from_dict(json.loads((Path(a.run) / "config.json").read_text(encoding="utf-8")))
    # 6b（RECHECK_CORRECT_PLAN §8.1）はフィーバーの①（報酬 f1）の run で作る。物差しはどちらも学習の打ち比べと同じ局の終わりの報酬（terminal_reward）
    if cfg.reward.stage not in ("f1", "f2"):
        raise SystemExit("recheck_probe is for the fever reward stages f1 and f2")
    dev = torch.device(a.device if a.device != "cuda" or torch.cuda.is_available() else "cpu")
    if dev.type == "cuda":
        torch.cuda.set_per_process_memory_fraction(0.2)
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    model, upd = load_any(Path(a.model), cfg, dims_of(probe))
    model = model.to(dev).eval()
    acts = rb.acts_for(probe)

    def log(s):
        print(f"{a.name}: {s}", flush=True)

    states, br = collect_branch(model, cfg, a.games, a.seed, acts, probe.policy_layout, a.states, a.reps, dev, a.max_tables, log, a.infer_chunk, a.group)
    t1 = time.time()
    if len(states) < a.states:
        raise SystemExit(f"collected only {len(states)} states < {a.states} (skipped for load {br['skipped_load']}, games finished {br['games_finished']} of {a.games})")
    save_inputs(states, out / f"{a.name}_inputs.npz")
    ms = marks(states, br["results"], a.reps, a.metric)
    res = {"name": a.name, "model": a.model, "update": upd, "seed": a.seed, "reps": a.reps, "threads": a.threads, "cpu_threads": ct, "games": a.games,
           "device": str(dev), "skipped_for_load": br["skipped_load"], "steps": br["steps"],
           "infer_chunk": a.infer_chunk, "games_finished": br["games_finished"], "games_to_last_state": br["games_to_last_state"], "seconds": t1 - t0,
           "gpu_max_allocated_mb": torch.cuda.max_memory_allocated() / 2**20 if dev.type == "cuda" else None,
           "cpu": meter.result(),
           "judge": judge(ms), "judge_fever_score": judge([m | {"mark": m["mark_fever_score"]} for m in ms]),
           # 6b の線 A の偶然の線（符号の入れ替え。§8.1）
           "perm_null": perm_null(np.array([np.array(m["d1"]) - np.array(m["r"]) for m in ms])),
           "table": count_table(ms),
           "metric": a.metric, "counts": br["counts"],
           **({"group": a.group, "summary": diff_summary(ms)} if a.group != "any" else {})}
    if a.group != "any" and all(st.get("b_nuki") is not None for st in states):
        # §8.14：G-a・G-b・G-c の表・線・少なさの見込み
        tab = split_table(ms, {i: st["b_nuki"] for i, st in enumerate(states)})
        res |= {"table_814": tab, "judge_814": judge_814(tab), "hits": hits_per_update(br["counts"])}
    (out / f"{a.name}.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    with open(out / f"{a.name}_states.jsonl", "w", encoding="utf-8") as f:
        for st, m in zip(states, ms):
            f.write(json.dumps({k: v for k, v in st.items() if k != "inputs"} | {"mark": m}, ensure_ascii=False) + "\n")
    log(f"judge {json.dumps(res['judge'])}; {t1 - t0:.0f}s")


POS_FRAC = 0.25  # §8.12.4・CURRICULUM_V2 §18.5 の陽性対照の線：D が局面の数のこの割合以上


def judge_positive(pn: dict, n: int) -> dict:
    """CURRICULUM_V2 §18.5 の陽性対照の線（オーナー 2027-01-01、§8.12.4）：D が符号の入れ替えの偶然より片側 p < .05 で多く、かつ局面の数の 25% 以上"""
    need = int(np.ceil(POS_FRAC * n))
    return {"n": n, "D": pn["D"], "perm_p": pn["p"], "need_D": need, "cond_perm": pn["p"] < ALPHA, "cond_frac": pn["D"] >= need,
            "visible": bool(pn["p"] < ALPHA and pn["D"] >= need), "alpha": ALPHA, "frac": POS_FRAC}


def main_positions(a) -> None:
    """CURRICULUM_V2 §18.5 の陽性対照（学ばない）：§8.11 の組の保存した局面を、同じ種・重みで取り直し、--reps 回打ち直して D を数える"""
    if a.reps % 2 or a.reps < 4:
        raise SystemExit("--reps must be even and >= 4")
    ct = cpu_threads.apply(a.threads)
    meter = cpu_threads.CpuMeter()
    rb.THREADS = ct["rayon"]
    out = Path(a.out)
    if (out / f"{a.name}.json").exists():
        raise SystemExit(f"{out / a.name}.json exists")
    out.mkdir(parents=True, exist_ok=True)
    rows = [json.loads(ln) for ln in Path(a.positions).read_text(encoding="utf-8").splitlines() if ln.strip()]
    saved = [{k: v for k, v in r.items() if k != "mark"} for r in rows]
    if a.fever_reach is not None:
        saved = [st for st in saved if int(st["fever_reach"]) == a.fever_reach]
    group = saved[0]["group"]
    cfg = from_dict(json.loads((Path(a.run) / "config.json").read_text(encoding="utf-8")))
    dev = torch.device(a.device if a.device != "cuda" or torch.cuda.is_available() else "cpu")
    if dev.type == "cuda":
        torch.cuda.set_per_process_memory_fraction(0.2)
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    model, upd = load_any(Path(a.model), cfg, dims_of(probe))
    model = model.to(dev).eval()
    acts = rb.acts_for(probe)
    t0 = time.time()
    states, br = collect_branch(model, cfg, a.games, a.seed, acts, probe.policy_layout, len(saved), a.reps, dev, a.max_tables,
                                lambda s_: print(f"{a.name}: {s_}", flush=True), a.infer_chunk, group, saved=saved, branch_seed=a.branch_seed)
    ms = marks(states, br["results"], a.reps, a.metric)
    pn = perm_null(np.array([np.array(m["d1"]) - np.array(m["r"]) for m in ms]))
    res = {"name": a.name, "positions": a.positions, "fever_reach": a.fever_reach, "model": a.model, "update": upd, "seed": a.seed,
           "branch_seed": a.branch_seed, "reps": a.reps, "metric": a.metric, "group": group, "threads": a.threads, "cpu_threads": ct, "device": str(dev),
           "infer_chunk": a.infer_chunk, "cpu": meter.result(), "seconds": time.time() - t0, "steps": br["steps"],
           "gpu_max_allocated_mb": torch.cuda.max_memory_allocated() / 2**20 if dev.type == "cuda" else None,
           "n_saved": len(saved), "n_got": len(states), "n_bad": len(br["bad"]), "bad": {str(k): v for k, v in sorted(br["bad"].items())},
           "perm_null": pn, "judge_positive": judge_positive(pn, len(saved)), "table": count_table(ms), "summary": diff_summary(ms)}
    (out / f"{a.name}.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    with open(out / f"{a.name}_states.jsonl", "w", encoding="utf-8") as f:
        for st, m in zip(states, ms):
            f.write(json.dumps({k: v for k, v in st.items() if k != "inputs"} | {"mark": m}, ensure_ascii=False) + "\n")
    print(f"{a.name}: got {len(states)} bad {len(br['bad'])} judge {json.dumps(res['judge_positive'])}", flush=True)


MIN_GA = 100  # §8.13 の d：組 2 の G-a がこれに届かなければ線を判定しない
MAX_BAD_FRAC = 0.1  # 同じ局面に戻らなかった局面が組ごとに 1 割を越えたら線を判定しない（オーナー 2026-12-28 17:50）


def judge_813(tab: dict, n_saved: int, n_bad: int) -> dict:
    """§8.13 の d の線（組 2 の G-a だけ）：R の向きの符号の入れ替えの片側 p ≥ .05、かつ差の平均の 95% の区間の上の端 ≥ 0"""
    ga = tab["G-a"]
    if n_bad > MAX_BAD_FRAC * n_saved:
        return {"judged": False, "why": f"bad {n_bad} > {MAX_BAD_FRAC:.0%} of {n_saved}"}
    if ga["n"] < MIN_GA:
        return {"judged": False, "why": f"G-a n {ga['n']} < {MIN_GA}"}
    c1 = ga["p_R"] >= ALPHA
    c2 = ga["ci95"][1] >= 0
    return {"judged": True, "cond_R_not_above_null": c1, "cond_ci_upper_ge_0": c2, "riichi_not_significantly_better": bool(c1 and c2)}


def judge_814(tab: dict) -> dict:
    """§8.14 の d の線（組 2 の G-a と G-b）：100 局面以上の区分のどちらかで、ダマ − 立直の 95% の区間の下の端が 0 より上"""
    use = {g: tab[g] for g in ("G-a", "G-b") if tab[g]["n"] >= MIN_GA}
    if not use:
        return {"judged": False, "why": f"G-a n {tab['G-a']['n']}, G-b n {tab['G-b']['n']} < {MIN_GA}"}
    hit = {g: bool(x["ci95"][0] > 0) for g, x in use.items()}
    return {"judged": True, "used": sorted(use), "ci_low_above_0": hit, "dama_better_somewhere": any(hit.values())}


def hits_per_update(counts: dict, branched: float = 246.0, decisions: float = 42448.8) -> dict:
    """§8.14 の f：1 更新に打ち比べ（むらのない取り方）が組の条件の判断に当たる数の見込み ＝ branched × 組の条件 ÷ 全部の判断。
    既定は前の ② の stats（recheck.branched の中央値 246・eligible_ema の最後 42,448.8）"""
    q = counts["group_cond"] / counts["decisions"] if counts["decisions"] else float("nan")
    return {"branched_per_update": branched, "decisions_per_update": decisions, "group_cond_per_decision": q,
            "group_cond_per_riichi_able": counts["group_cond"] / counts["riichi_able"] if counts["riichi_able"] else float("nan"),
            "hits_per_update": branched * q, "group_cond_per_update": decisions * q}


def main_recollect(a) -> None:
    ct = cpu_threads.apply(a.threads)
    meter = cpu_threads.CpuMeter()
    rb.THREADS = ct["rayon"]
    out = Path(a.out)
    if (out / f"{a.name}.json").exists():
        raise SystemExit(f"{out / a.name}.json exists")
    out.mkdir(parents=True, exist_ok=True)
    rows = [json.loads(ln) for ln in Path(a.recollect).read_text(encoding="utf-8").splitlines() if ln.strip()]
    saved = [{k: v for k, v in r.items() if k != "mark"} for r in rows]
    ms = [r["mark"] for r in rows]
    assert all(m["i"] == i for i, m in enumerate(ms)), "states の並びと印の番号が合わない"
    group = saved[0]["group"]
    cfg = from_dict(json.loads((Path(a.run) / "config.json").read_text(encoding="utf-8")))
    dev = torch.device(a.device if a.device != "cuda" or torch.cuda.is_available() else "cpu")
    if dev.type == "cuda":
        torch.cuda.set_per_process_memory_fraction(0.2)
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    model, upd = load_any(Path(a.model), cfg, dims_of(probe))
    model = model.to(dev).eval()
    acts = rb.acts_for(probe)
    rc = recollect(model, cfg, a.games, a.seed, acts, dev, saved, a.infer_chunk, group,
                   log=lambda s: print(f"{a.name}: {s}", flush=True))
    bn = {x["i"]: x["b_nuki"] for x in rc["got"]}
    tab = split_table(ms, bn)
    # 牌譜からの数え直し（抜きの牌の数だけ）と b_nuki の 9 の突き合わせ（§8.13 の e を全部の局面で）
    agree = {"n": 0, "agree": 0, "disagree": []}
    for x in rc["got"]:
        if x["seen"] is None:
            continue
        reach = nuki_reachable(x["seen"], int(saved[x["i"]]["seat"]))
        agree["n"] += 1
        if reach == (x["b_nuki"] != UNREACHABLE):
            agree["agree"] += 1
        else:
            agree["disagree"].append(x["i"])
    res = {"name": a.name, "recollect": a.recollect, "model": a.model, "update": upd, "seed": a.seed, "games": a.games, "group": group,
           "infer_chunk": a.infer_chunk, "threads": a.threads, "cpu_threads": ct, "device": str(dev), "cpu": meter.result(),
           "gpu_max_allocated_mb": torch.cuda.max_memory_allocated() / 2**20 if dev.type == "cuda" else None,
           "n_saved": len(saved), "n_got": len(rc["got"]), "n_bad": len(rc["bad"]), "bad": rc["bad"], "steps": rc["steps"], "seconds": rc["seconds"],
           "p_riichi_absdiff_max": max((abs(x["p_riichi_diff"]) for x in rc["got"]), default=None),
           "b_nuki_counts": {str(v): sum(1 for x in rc["got"] if x["b_nuki"] == v) for v in sorted({x["b_nuki"] for x in rc["got"]})},
           "table": tab, "judge_813": judge_813(tab, len(saved), len(rc["bad"])), "log_check": agree, "rows": rc["got"]}
    (out / f"{a.name}.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{a.name}: got {len(rc['got'])} bad {len(rc['bad'])} table {json.dumps(tab)} judge {json.dumps(res['judge_813'])}", flush=True)


if __name__ == "__main__":
    main()
