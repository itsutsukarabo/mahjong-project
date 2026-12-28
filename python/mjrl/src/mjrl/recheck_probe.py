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
                   infer_chunk: int = 1024, group: str = "any") -> tuple[list[dict], dict]:
    """自己対戦で局面を取り、その場で VecEnv.branch（R と D1、reps 回）を作って局の終わりまで打つ。戻り値は（局面、(局面, "R"|"D1", 回) → 結果）。
    infer_chunk：1 回の推論を分ける行の数（RECHECK_CORRECT_PLAN §8.8、オーナー 2026-12-28。分け方で結果は変わらない。test_probe_infer_chunk）
    group：局面の組（§8.11、オーナー 2026-12-28）。any は前の取り方のまま。ほかは、立直の候補のうち group_ok を満たし、その牌のダマの打牌も合法な
    ものが 1 つ以上ある判断だけを取り（合わない判断では、その対局と席をまだ取っていないものとして進む）、その中で確率が一番大きい立直を R にする"""
    assert group in GROUPS, group
    off = {nm: o for nm, o, _ in layout}
    to = off["table"]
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
    t0 = time.time()
    b = env.observe()
    while not env.is_done:
        if len(states) >= n_states and active == 0:
            # 局面がそろい、打ち直しも全部終わった：残りの対局は打たない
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
                u = rb.crn_uniform(seed, 1, int(b["branch_of"][i]), int(b["branch_rep"][i]), kk, ev, s)
                a[i] = rb.sample_crn(p[i], u)
                continue
            g = int(b["game_id"][i])
            a[i] = rb.sample_crn(p[i], rb.crn_uniform(seed, g, kk, ev, s))
            reach = b["mask"][i] & acts.is_reach
            if not reach.any() or (g, s) in taken or len(states) >= n_states:
                continue
            ra = np.nonzero(reach)[0]
            if group != "any":
                ra = np.array([r for r in ra if b["mask"][i][int(acts.dahai_of_reach[r])] and group_ok(group, an[i], int(acts.tile_kind[r]))], np.int64)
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
            made = env.branch(did, [r_act, d_act], reps, int(rb.crn_uniform(seed, g, s, 99) * 2**62))
            active += made
            parent[did] = len(states)
            states.append({
                "game": g, "seat": s, "key": [kk, ev, s], "reach_action": r_act, "dahai_action": d_act,
                "wait": float(an[i, k * W]), "dama_yaku": bool(an[i, k * W + 2] > 0), "dama_rem": float(an[i, k * W + 2]),
                "dama_points": float(an[i, k * W + 3]), "riichi_points": float(an[i, k * W + 4]),
                "turn": int(an[i, 213]), "oya": oya, "dama_one_han": float(an[i, 218 + k]), "fever_ready": bool(an[i, 252 + k] > 0),
                **({"group": group, "wait_remaining": float(an[i, k * W]), "fever_reach": int(an[i, 252 + k])} if group != "any" else {}),
                "p_riichi": float(p[i][r_act]), "p_dama": float(p[i][d_act]),
                "logp_riichi": float(np.log(max(p[i][r_act], 1e-30))), "logp_dama": float(np.log(max(p[i][d_act], 1e-30))),
                "inputs": {kk2: np.array(b[kk2][i]) for kk2 in TENSOR_KEYS if kk2 in b},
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
    return states, {"results": results, "skipped_load": skipped_load, "steps": steps, "games_finished": games_done,
                    "games_to_last_state": (states[-1]["game"] + 1) if states else 0}


def marks(states: list[dict], results: dict, reps: int) -> list[dict]:
    out = []
    for si, st in enumerate(states):
        r = np.array([results[(si, "R", j)]["reward"] for j in range(reps)])
        d1 = np.array([results[(si, "D1", j)]["reward"] for j in range(reps)])
        fr = np.array([results[(si, "R", j)]["fever_score"] for j in range(reps)])
        fd = np.array([results[(si, "D1", j)]["fever_score"] for j in range(reps)])
        m, t = mark_of(d1 - r)
        out.append({"i": si, "game": st["game"], "seat": st["seat"], "key": st["key"], "mark": m, "t_s": t,
                    "mean_s": float((d1 - r)[0::2].mean()), "mean_e": float((d1 - r)[1::2].mean()),
                    "wait": wait_bucket(st["wait"]), "fever": "fever_ready" if st["fever_ready"] else "no_fever",
                    "dama_han": rb.dama_han(st), "logp_riichi": st["logp_riichi"], "logp_dama": st["logp_dama"],
                    "mark_fever_score": mark_of(fd - fr)[0], "r": r.round(6).tolist(), "d1": d1.round(6).tolist(),
                    **({"fever_reach": st["fever_reach"], "wait_remaining": st["wait_remaining"]} if "fever_reach" in st else {})})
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
    a = ap.parse_args()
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
    ms = marks(states, br["results"], a.reps)
    res = {"name": a.name, "model": a.model, "update": upd, "seed": a.seed, "reps": a.reps, "threads": a.threads, "cpu_threads": ct, "games": a.games,
           "device": str(dev), "skipped_for_load": br["skipped_load"], "steps": br["steps"],
           "infer_chunk": a.infer_chunk, "games_finished": br["games_finished"], "games_to_last_state": br["games_to_last_state"], "seconds": t1 - t0,
           "gpu_max_allocated_mb": torch.cuda.max_memory_allocated() / 2**20 if dev.type == "cuda" else None,
           "cpu": meter.result(),
           "judge": judge(ms), "judge_fever_score": judge([m | {"mark": m["mark_fever_score"]} for m in ms]),
           # 6b の線 A の偶然の線（符号の入れ替え。§8.1）
           "perm_null": perm_null(np.array([np.array(m["d1"]) - np.array(m["r"]) for m in ms])),
           "table": count_table(ms),
           **({"group": a.group, "summary": diff_summary(ms)} if a.group != "any" else {})}
    (out / f"{a.name}.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    with open(out / f"{a.name}_states.jsonl", "w", encoding="utf-8") as f:
        for st, m in zip(states, ms):
            f.write(json.dumps({k: v for k, v in st.items() if k != "inputs"} | {"mark": m}, ensure_ascii=False) + "\n")
    log(f"judge {json.dumps(res['judge'])}; {t1 - t0:.0f}s")


if __name__ == "__main__":
    main()
