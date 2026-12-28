"""確信している判断の抜き取り再検証（D-096、作業 13 の段 1・段 2。測るだけで学習は変えない。CPU）。

段 1（`confidence`）：モデル同士の自己対戦（抽選）で、判断の種類ごとに一番の行動の確率の分布（0.9 以上・0.99 以上の割合）と、
  確率が 5% 未満の行動が実際に選ばれた割合・学習の1回の更新（約 65,600 行）に入る数の見積もり。
  判断の種類は、その判断で一番確率の高い行動の種類（打牌・立直・ポン・見送り・北抜き・槓・その他）。合法手が1つの判断は数えない。

段 2（`regret`）：自己対戦（評価と同じ抽選）の判断から抜き取り、候補の行動ごとに局の終わりまで打って結果で比べる（後悔の地図）。
  - 抜き取り：確信している判断（一番の確率 0.9 以上）を優先する抜き取り（`--confident-frac`）と、でたらめな抜き取り（残り）を混ぜる。
    でたらめな抜き取りは、合法手が2つ以上の判断から一様に選ぶ（偏りの補正と比べるため）
  - 候補：実際に選んだ行動、確率の上位の残り2つ、でたらめに選んだ合法手1つ（重なれば少なくなる）
  - 局面の複製は作業 7b と同じ（同じ牌山・局面までの行動をそのまま与える。局面での観測が同じかを確かめる）。D-093 のとおり、
    繰り返しのたびに見えていない山を混ぜ直し、同じ繰り返しの中では全部の候補で同じ混ぜ方と同じ行動の乱数（共通乱数）を使う
  - 結果（判断した席）：①-a の報酬＝和了（1/0）、①-b の報酬＝符号(Δ)·log(1+|Δ|/10000)（Δ は局の点数の移動）
  - 後悔：一番良い候補の平均 − 選んだ行動の平均。繰り返しの数が少ないと、ぶれで一番良く見える候補を選ぶので後悔は大きく出る
    （勝者の呪い）。そこで、繰り返しを半分に分け、片方で一番良い候補を選び、もう片方でその候補と選んだ行動の差を測る
    （交差。両方向の平均）値も出す。こちらが偏りの少ない値（0 付近なら「ほかの候補の方が良い」証拠はない）
  - 一番良い候補のぶれ：一部の判断で 32 回打ち、最初の 8・16 回で選んだ一番良い候補が 32 回のものと一致する割合
  - 後悔が大きい局面の例：種類ごとに数局、牌譜（全情報版）・注釈（LOG_FORMAT §6 の形。選んだ行動・各行動の確率・価値）と、
    候補ごとの結果（`<名前>.regret.json`）を書き出す
  - 時間：抜き取った判断1つあたりの局の終わりまで打つ時間と手数

uv run python -m mjrl.recheck confidence --run runs/s1a3 --model runs/s1a3/best.pt --games 2000 --out runs/recheck/s1a3_u150
uv run python -m mjrl.recheck regret --run runs/s1a3 --model runs/s1a3/best.pt --decisions 1500 --reps 8 --out runs/recheck/s1a3_u150

作業 16 の 1（`kitakan`、D-101 の見立ての確認）：北抜き・暗槓・加槓・大明槓ができる判断で、それを選ばなかった割合（北抜きは
「北を切る打牌の後に聴牌か」で分ける）と、選ばなかった局面で「実際の行動」と「北抜き・槓」を局の終わりまで打ち比べた差（混ぜ直しあり、
繰り返し 32 回。2つの候補を決めてから比べるので勝者の呪いはない）。差が大きい局面の牌譜・注釈・結果も残す
uv run python -m mjrl.recheck kitakan --run runs/s1a3 --model runs/s1a3/best.pt --games 4000 --reps 32 --out runs/recheck/s1a3_u150_kitakan
"""

from __future__ import annotations

import argparse
import json
import math
import time
from collections import defaultdict
from pathlib import Path

import mj_py
import numpy as np

from . import cpu_threads
from .config import from_dict
from .diagnose import load_any
from .model import dims_of, x_env_kw
from .riichi_branch import crn_uniform, obs_digest, policy_probs, sample_crn

KINDS = ("discard", "riichi", "pon", "pass", "kita", "kan", "other")
CONF = ((0.9, 0.99, "0.9-0.99"), (0.99, 1.01, "0.99+"))
# 学習の1回の更新の行の数（s1a3 の最後の 10 更新の平均：stats.jsonl の totals.train_rows の差 ÷ 10）
ROWS_PER_UPDATE = 65_600
THREADS = 0


def action_kinds() -> np.ndarray:
    k = []
    for n in mj_py.action_names():
        h = n.split(":")[0]
        k.append({"dahai": "discard", "reach": "riichi", "pon": "pon", "pass": "pass", "kita": "kita",
                  "ankan": "kan", "kakan": "kan", "daiminkan": "kan"}.get(h, "other"))
    return np.array(k)


def make_env(cfg, sched, reshuffles=None, logs: bool = False):
    e = cfg.env
    return mj_py.VecEnv(rules=e.rules, num_tables=min(256, len(sched)), seed=cfg.env.seed, threads=THREADS or cpu_threads.env_threads(), reward=e.reward,
                        max_events=e.max_events, overrides=e.overrides(), schedule=sched, reshuffles=reshuffles, record_logs=logs,
                        **x_env_kw(cfg))


def load(run: str, model: str):
    cfg = from_dict(json.loads((Path(run) / "config.json").read_text(encoding="utf-8")))
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    m, upd = load_any(Path(model), cfg, dims_of(probe))
    return cfg, m, upd


def confidence(model, cfg, games: int, seed: int) -> dict:
    """段 1：判断の種類ごとの一番の確率の分布と、確率の低い行動が選ばれた割合"""
    kinds = action_kinds()
    sched = [(i, mj_py.game_seed(seed, i), [False] * 3) for i in range(games)]
    env = make_env(cfg, sched)
    acc = defaultdict(lambda: {"n": 0, "ge_0.9": 0, "ge_0.99": 0, "p_top_sum": 0.0, "low_chosen": 0, "low_mass_sum": 0.0})
    single = 0
    b = env.observe()
    while not env.is_done:
        n = len(b["decision_id"])
        p = policy_probs(model, b, np.arange(n))
        a = np.array([sample_crn(p[i], crn_uniform(seed, int(b["game_id"][i]), int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i])))
                      for i in range(n)])
        for i in range(n):
            legal = np.nonzero(b["mask"][i])[0]
            if len(legal) < 2:
                single += 1
                continue
            pi = p[i]
            top = int(legal[np.argmax(pi[legal])])
            r = acc[kinds[top]]
            r["n"] += 1
            r["p_top_sum"] += float(pi[top])
            r["ge_0.9"] += int(pi[top] >= 0.9)
            r["ge_0.99"] += int(pi[top] >= 0.99)
            r["low_chosen"] += int(pi[a[i]] < 0.05)
            r["low_mass_sum"] += float(pi[legal][pi[legal] < 0.05].sum())
        b = env.step(b["decision_id"], a.astype(np.int64))
    tot = sum(r["n"] for r in acc.values())
    out = {"games": games, "decisions_multi_legal": tot, "decisions_single_legal": single, "rows_per_update": ROWS_PER_UPDATE, "by_kind": {}}
    for k in KINDS + ("all",):
        rs = list(acc.values()) if k == "all" else [acc[k]] if k in acc else []
        nn = sum(r["n"] for r in rs)
        if not nn:
            continue
        low = sum(r["low_chosen"] for r in rs)
        out["by_kind"][k] = {
            "decisions": nn, "share": nn / tot, "p_top_mean": sum(r["p_top_sum"] for r in rs) / nn,
            "frac_top_ge_0.9": sum(r["ge_0.9"] for r in rs) / nn, "frac_top_ge_0.99": sum(r["ge_0.99"] for r in rs) / nn,
            "frac_chosen_below_5pct": low / nn, "mass_below_5pct_mean": sum(r["low_mass_sum"] for r in rs) / nn,
            # 1回の更新の行のうち、この種類で確率 5% 未満の行動を選んだ行の数の見積もり（行の種類の割合が自己対戦と同じと仮定。推測）
            "per_update_chosen_below_5pct_est": ROWS_PER_UPDATE * (nn / (tot + single)) * (low / nn),
        }
    return out


def collect(model, cfg, games: int, seed: int, want_conf: int, want_rand: int):
    """段 2 の抜き取り：自己対戦を回し、判断を（確信しているもの・でたらめ）から抜き取る。牌譜と注釈も残す"""
    kinds = action_kinds()
    names = mj_py.action_names()
    sched = [(i, mj_py.game_seed(seed, i), [False] * 3) for i in range(games)]
    env = make_env(cfg, sched, logs=True)
    history: dict[int, list] = defaultdict(list)
    annots: dict[int, list] = defaultdict(list)
    logs: dict[int, str] = {}
    pool_conf: list[dict] = []
    pool_all: list[dict] = []
    rng = np.random.default_rng(seed)
    b = env.observe()
    while not env.is_done:
        n = len(b["decision_id"])
        p = policy_probs(model, b, np.arange(n))
        a = np.array([sample_crn(p[i], crn_uniform(seed, int(b["game_id"][i]), int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i])))
                      for i in range(n)])
        for i in range(n):
            g = int(b["game_id"][i])
            key = (int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i]))
            legal = np.nonzero(b["mask"][i])[0]
            pi = p[i]
            annots[g].append({"game_id": mj_py.log_game_id(seed, g), "kyoku_idx": key[0], "event_idx": key[1], "seat": key[2],
                              "decision": names[a[i]], "choices": [names[j] for j in legal], "model": "model",
                              "policy": [[names[j], round(float(pi[j]), 6)] for j in legal], "selection": "sample"})
            if len(legal) >= 2:
                order = legal[np.argsort(-pi[legal])]
                top = int(order[0])
                chosen = int(a[i])
                cands = [chosen] + [int(x) for x in order if int(x) != chosen][:2]
                rest = [int(x) for x in legal if int(x) not in cands]
                if rest:
                    cands.append(int(rng.choice(rest)))
                st = {"game": g, "key": key, "prefix_len": len(history[g]), "wall_progress": list(env.wall_progress(int(b["decision_id"][i]))),
                      "digest": obs_digest(b, i), "kind": str(kinds[top]), "p_top": float(pi[top]), "chosen": chosen,
                      "p_chosen": float(pi[chosen]), "cands": cands, "cand_p": [float(pi[c]) for c in cands],
                      "cand_names": [names[c] for c in cands], "n_legal": int(len(legal))}
                pool_all.append(st)
                if pi[top] >= 0.9:
                    pool_conf.append(st)
            history[g].append((key, int(a[i])))
        b = env.step(b["decision_id"], a.astype(np.int64))
        for f in b["finished"]:
            logs[f["game_id"]] = f["log_jsonl"]
    # 確信している判断を優先：種類ごとに均等に近くなるよう、種類ごとに順番に取る（多い種類（打牌）ばかりにならないように）
    by_kind = defaultdict(list)
    for st in pool_conf:
        by_kind[st["kind"]].append(st)
    for k in by_kind:
        rng.shuffle(by_kind[k])
    conf: list[dict] = []
    while len(conf) < want_conf and any(by_kind.values()):
        for k in sorted(by_kind):
            if by_kind[k] and len(conf) < want_conf:
                conf.append(by_kind[k].pop())
    taken = {(s["game"], tuple(s["key"])) for s in conf}
    rand_pool = [s for s in pool_all if (s["game"], tuple(s["key"])) not in taken]
    rand = [rand_pool[i] for i in rng.permutation(len(rand_pool))[:want_rand]]
    for s in conf + rand:
        s["prefix"] = history[s["game"]][: s.pop("prefix_len")]
    for s in conf:
        s["sampling"] = "confident"
    for s in rand:
        s["sampling"] = "random"
    meta = {"pool_all": len(pool_all), "pool_confident": len(pool_conf),
            "pool_kinds": {k: sum(1 for s in pool_all if s["kind"] == k) for k in KINDS},
            "pool_confident_kinds": {k: sum(1 for s in pool_conf if s["kind"] == k) for k in KINDS}}
    return conf + rand, meta, logs, annots


def branch(model, cfg, states: list[dict], seed: int, reps: int, crn: int | None = None) -> dict:
    """局面ごと・候補ごと・繰り返しごとに局の終わりまで打つ（判断した席の結果を返す）。
    `seed` は集めたときの牌山の種（局面の複製に要る）、`crn` は混ぜ直しと行動の乱数の種（既定は `seed`）"""
    crn = seed if crn is None else crn
    specs, resh, meta = [], [], {}
    gid = 0
    for si, st in enumerate(states):
        f, bu, rv = st["wall_progress"]
        for ci in range(len(st["cands"])):
            for r in range(reps):
                specs.append((gid, mj_py.game_seed(seed, st["game"]), [False] * 3))
                # D-093：繰り返し r ごとの混ぜ方（全部の候補で同じ）
                resh.append((f, bu, rv, int(crn_uniform(crn, si, r, 777) * 2**62)))
                meta[gid] = (si, ci, r)
                gid += 1
    env = make_env(cfg, specs, reshuffles=resh)
    prefix = [dict((tuple(k), a) for k, a in st["prefix"]) for st in states]
    res: dict[tuple[int, int, int], dict] = {}
    plies: dict[tuple[int, int, int], int] = defaultdict(int)
    mismatch = 0
    b = env.observe()
    while not env.is_done:
        n = len(b["decision_id"])
        out = np.zeros(n, np.int64)
        need = []
        for i in range(n):
            si, ci, r = meta[int(b["game_id"][i])]
            st = states[si]
            key = (int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i]))
            if key in prefix[si]:
                out[i] = prefix[si][key]
            elif key == tuple(st["key"]):
                if obs_digest(b, i) != st["digest"]:
                    mismatch += 1
                out[i] = st["cands"][ci]
            else:
                need.append(i)
                plies[(si, ci, r)] += 1
        if need:
            rows = np.array(need)
            p = policy_probs(model, b, rows)
            for j, i in enumerate(rows):
                si, ci, r = meta[int(b["game_id"][i])]
                u = crn_uniform(crn, si, r, int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i]))
                out[i] = sample_crn(p[j], u)
        b = env.step(b["decision_id"], out)
        for f in b["finished"]:
            si, ci, r = meta[f["game_id"]]
            s = states[si]["key"][2]
            d = f["stats"]["score_delta"][s]
            res[(si, ci, r)] = {"hora": int(f["stats"]["hora"][s] > 0),
                                "reward_1b": math.copysign(math.log1p(abs(d) / 10000), d) if d else 0.0, "delta": d}
    return {"results": res, "plies": dict(plies), "mismatch": mismatch}


def regret_of(vals: np.ndarray) -> dict:
    """vals[候補, 繰り返し]（候補 0 が選んだ行動）。素朴な後悔と、繰り返しを半分に分けた交差の後悔"""
    mean = vals.mean(1)
    naive = float(mean.max() - mean[0])
    reps = vals.shape[1]
    h = reps // 2
    cross = []
    for sel, ev in ((slice(0, h), slice(h, reps)), (slice(h, reps), slice(0, h))):
        best = int(np.argmax(vals[:, sel].mean(1)))
        cross.append(float(vals[best, ev].mean() - vals[0, ev].mean()))
    return {"naive": naive, "cross": float(np.mean(cross)), "best": int(np.argmax(mean)), "means": mean.tolist()}


def ci(x: list[float]) -> list[float]:
    a = np.array(x, float)
    if len(a) < 2:
        return [float(a.mean()) if len(a) else float("nan"), float("nan"), float("nan")]
    half = 1.96 * a.std(ddof=1) / math.sqrt(len(a))
    return [float(a.mean()), float(a.mean() - half), float(a.mean() + half)]


def conf_bucket(p: float) -> str:
    return "0.99+" if p >= 0.99 else "0.9-0.99" if p >= 0.9 else "<0.9"


def summarize(states, results, reps) -> tuple[dict, list[dict]]:
    per = []
    for si, st in enumerate(states):
        row = {"si": si, "kind": st["kind"], "conf": conf_bucket(st["p_top"]), "sampling": st["sampling"]}
        for m in ("hora", "reward_1b"):
            vals = np.array([[results[(si, ci, r)][m] for r in range(reps)] for ci in range(len(st["cands"]))], float)
            row[m] = regret_of(vals)
        per.append(row)
    table = {}
    groups = defaultdict(list)
    for r in per:
        for g in (("all", "all", "all"), (r["sampling"], "all", "all"), (r["sampling"], r["kind"], "all"),
                  (r["sampling"], "all", r["conf"]), (r["sampling"], r["kind"], r["conf"])):
            groups["|".join(g)].append(r)
    for g, rs in sorted(groups.items()):
        table[g] = {"decisions": len(rs)}
        for m in ("hora", "reward_1b"):
            table[g][f"{m}_naive"] = ci([r[m]["naive"] for r in rs])
            table[g][f"{m}_cross"] = ci([r[m]["cross"] for r in rs])
            table[g][f"{m}_frac_best_not_chosen"] = float(np.mean([r[m]["best"] != 0 for r in rs]))
    return table, per


def stability(states, results, reps_full: int) -> dict:
    """一番良い候補のぶれ：最初の 8・16 回で選んだ一番良い候補が、全部（32 回）のものと一致する割合"""
    out = {}
    for m in ("hora", "reward_1b"):
        agree = {k: [] for k in (8, 16) if k < reps_full}
        for si, st in enumerate(states):
            vals = np.array([[results[(si, ci, r)][m] for r in range(reps_full)] for ci in range(len(st["cands"]))], float)
            full = int(np.argmax(vals.mean(1)))
            for k in agree:
                agree[k].append(int(np.argmax(vals[:, :k].mean(1))) == full)
        out[m] = {f"agree_{k}_vs_{reps_full}": float(np.mean(v)) for k, v in agree.items()}
    return out


def collect_kitakan(model, cfg, games: int, seed: int, layout) -> tuple[dict, list[dict], dict, dict]:
    """北抜き・槓ができる判断の数え上げと、それを選ばなかった局面（枝分かれの候補：[実際の行動, 北抜き・槓]）"""
    from .stats import dahai_tiles

    names = mj_py.action_names()
    head = np.array([n.split(":")[0] for n in names])
    tile = dahai_tiles(names)
    off = {n: o for n, o, _ in layout}
    dc, so = off["discard_candidates"], off["seats"]
    sched = [(i, mj_py.game_seed(seed, i), [False] * 3) for i in range(games)]
    env = make_env(cfg, sched, logs=True)
    history: dict[int, list] = defaultdict(list)
    annots: dict[int, list] = defaultdict(list)
    logs: dict[int, str] = {}
    counts: dict = defaultdict(lambda: {"opportunities": 0, "skipped": 0, "p_alt_sum": 0.0, "skipped_p_ge_0.9": 0})
    states: list[dict] = []
    b = env.observe()
    while not env.is_done:
        n = len(b["decision_id"])
        p = policy_probs(model, b, np.arange(n))
        a = np.array([sample_crn(p[i], crn_uniform(seed, int(b["game_id"][i]), int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i])))
                      for i in range(n)])
        for i in range(n):
            g = int(b["game_id"][i])
            key = (int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i]))
            legal = np.nonzero(b["mask"][i])[0]
            pi = p[i]
            annots[g].append({"game_id": mj_py.log_game_id(seed, g), "kyoku_idx": key[0], "event_idx": key[1], "seat": key[2],
                              "decision": names[a[i]], "choices": [names[j] for j in legal], "model": "model",
                              "policy": [[names[j], round(float(pi[j]), 6)] for j in legal], "selection": "sample"})
            for kind in ("kita", "ankan", "kakan", "daiminkan"):
                alts = [int(j) for j in legal if head[j] == kind]
                if not alts:
                    continue
                alt = max(alts, key=lambda j: pi[j])
                chosen = int(a[i])
                riichi = bool(b["policy"][i, so + 3] > 0.5)
                cat = kind
                if kind == "kita":
                    # 北を切る打牌の後に聴牌か（打牌の候補ごとのシャンテン数。観測の区画）
                    nslot = [int(tile[j]) for j in legal if head[j] == "dahai" and tile[j] >= 0 and names[j].split(":")[1] == "N"]
                    csh = np.rint(b["policy"][i, dc + 37 : dc + 74] * 8.0 - 1.0)
                    ten = bool(nslot) and bool(csh[nslot[0]] == 0)
                    cat = f"kita|{'riichi' if riichi else ('tenpai' if ten else 'not_tenpai')}"
                    skipped_kind = "dahai:N" if head[chosen] == "dahai" and names[chosen].split(":")[1] == "N" else head[chosen]
                else:
                    cat = f"{kind}|{'riichi' if riichi else 'no_riichi'}"
                    skipped_kind = head[chosen]
                c = counts[cat]
                c["opportunities"] += 1
                c["p_alt_sum"] += float(pi[alt])
                if head[chosen] != kind:
                    c["skipped"] += 1
                    c.setdefault("skipped_as", defaultdict(int))[skipped_kind] += 1
                    c["skipped_p_ge_0.9"] += int(pi[chosen] >= 0.9)
                # 枝分かれさせるのは、北抜きは「北を切った」とき、槓は和了以外を選んだとき（北を残して別の牌を切るのは後で抜ける）
                branch_it = head[chosen] != kind and head[chosen] not in ("tsumo", "ron") and (kind != "kita" or skipped_kind == "dahai:N")
                if branch_it:
                    states.append({"game": g, "key": key, "prefix_len": len(history[g]),
                                   "wall_progress": list(env.wall_progress(int(b["decision_id"][i]))), "digest": obs_digest(b, i),
                                   "kind": cat, "p_top": float(pi[legal].max()), "chosen": chosen, "cands": [chosen, alt],
                                   "cand_p": [float(pi[chosen]), float(pi[alt])], "cand_names": [names[chosen], names[alt]],
                                   "sampling": "kitakan"})
            history[g].append((key, int(a[i])))
        b = env.step(b["decision_id"], a.astype(np.int64))
        for f in b["finished"]:
            logs[f["game_id"]] = f["log_jsonl"]
    for st in states:
        st["prefix"] = history[st["game"]][: st.pop("prefix_len")]
    out = {}
    for cat, c in sorted(counts.items()):
        out[cat] = {"opportunities": c["opportunities"], "skipped": c["skipped"], "skip_rate": c["skipped"] / c["opportunities"],
                    "p_alt_mean": c["p_alt_sum"] / c["opportunities"], "skipped_with_p_chosen_ge_0.9": c["skipped_p_ge_0.9"],
                    "skipped_as": dict(c.get("skipped_as", {}))}
    return out, states, logs, annots


def write_examples(out: Path, states, per, logs, annots, seed: int, n_per_kind: int) -> list[str]:
    """後悔（交差、①-b）が大きい局面を種類ごとに数局：牌譜・注釈・候補ごとの結果"""
    ex = out / "examples"
    ex.mkdir(parents=True, exist_ok=True)
    written = []
    by_kind = defaultdict(list)
    for r in per:
        by_kind[r["kind"]].append(r)
    for k, rs in sorted(by_kind.items()):
        for r in sorted(rs, key=lambda x: -x["reward_1b"]["cross"])[:n_per_kind]:
            st = states[r["si"]]
            g = st["game"]
            stem = f"{k}_{mj_py.log_game_id(seed, g)}_k{st['key'][0]}e{st['key'][1]}s{st['key'][2]}"
            (ex / f"{stem}.mjlog.jsonl").write_text(logs[g], encoding="utf-8")
            rows = sorted(annots[g], key=lambda x: (x["kyoku_idx"], x["event_idx"], x["seat"]))
            (ex / f"{stem}.annot.jsonl").write_text("".join(json.dumps(x, ensure_ascii=False) + "\n" for x in rows), encoding="utf-8")
            (ex / f"{stem}.regret.json").write_text(json.dumps({
                "kyoku_idx": st["key"][0], "event_idx": st["key"][1], "seat": st["key"][2], "kind": k, "sampling": st["sampling"],
                "p_top": st["p_top"], "candidates": [{"action": n, "p": p, "mean_hora": r["hora"]["means"][i], "mean_reward_1b": r["reward_1b"]["means"][i]}
                                                     for i, (n, p) in enumerate(zip(st["cand_names"], st["cand_p"]))],
                "note": "候補 0 が実際に選んだ行動。mean は D-093 の混ぜ直しをした繰り返しの平均",
                "regret_1b": r["reward_1b"], "regret_hora": r["hora"]}, ensure_ascii=False, indent=1), encoding="utf-8")
            written.append(stem)
    return written


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("stage", choices=["confidence", "regret", "kitakan"])
    ap.add_argument("--per-category", type=int, default=150, help="kitakan：種類ごとに枝分かれさせる局面の数の上限")
    ap.add_argument("--run", required=True, help="設定（config.json）を読む実験")
    ap.add_argument("--model", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--games", type=int, default=2000)
    ap.add_argument("--seed", type=int, default=913001)
    ap.add_argument("--decisions", type=int, default=1500)
    ap.add_argument("--confident-frac", type=float, default=2 / 3)
    ap.add_argument("--reps", type=int, default=8)
    ap.add_argument("--stability-decisions", type=int, default=200, help="32 回打つ判断の数（一番良い候補のぶれ）")
    ap.add_argument("--examples", type=int, default=3, help="種類ごとの後悔が大きい局面の例の数")
    ap.add_argument("--threads", type=int, default=cpu_threads.TOTAL, help="torch と卓の合わせての数（半分ずつ。cpu_threads）")
    a = ap.parse_args()
    global THREADS
    ct = cpu_threads.apply(a.threads)
    THREADS = ct["rayon"]
    cfg, model, upd = load(a.run, a.model)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    if a.stage == "kitakan":
        probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
        t0 = time.time()
        counts, states, logs, annots = collect_kitakan(model, cfg, a.games, a.seed, probe.policy_layout)
        rng = np.random.default_rng(a.seed)
        by = defaultdict(list)
        for st in states:
            by[st["kind"]].append(st)
        pick = []
        for k in sorted(by):
            pick += [by[k][i] for i in rng.permutation(len(by[k]))[: a.per_category]]
        print(f"kitakan: {len(states)} skipped decisions; branching {len(pick)}", flush=True)
        br = branch(model, cfg, pick, a.seed, a.reps)
        per = []
        table = {}
        groups = defaultdict(list)
        for si, st in enumerate(pick):
            row = {"si": si, "kind": st["kind"]}
            for m in ("hora", "reward_1b", "delta"):
                v = np.array([[br["results"][(si, ci, r)][m] for r in range(a.reps)] for ci in range(2)], float)
                row[m] = {"chosen": float(v[0].mean()), "alt": float(v[1].mean()), "alt_minus_chosen": float(v[1].mean() - v[0].mean())}
            row["p_chosen"], row["p_alt"] = st["cand_p"]
            per.append(row)
            groups[st["kind"]].append(row)
            groups[st["kind"].split("|")[0] + "|all"].append(row)
        for g, rs in sorted(groups.items()):
            table[g] = {"decisions": len(rs)}
            for m in ("hora", "reward_1b", "delta"):
                table[g][f"{m}_alt_minus_chosen"] = ci([r[m]["alt_minus_chosen"] for r in rs])
            table[g]["frac_alt_better_1b"] = float(np.mean([r["reward_1b"]["alt_minus_chosen"] > 0 for r in rs]))
            table[g]["p_chosen_mean"] = float(np.mean([r["p_chosen"] for r in rs]))
        # 例：差（①-b、北抜き・槓 − 実際）が大きい局面を種類ごとに
        ex_rows = [{**r, "kind": r["kind"].replace("|", "_"), "reward_1b": {"cross": r["reward_1b"]["alt_minus_chosen"],
                                                                         "means": [r["reward_1b"]["chosen"], r["reward_1b"]["alt"]]},
                    "hora": {"means": [r["hora"]["chosen"], r["hora"]["alt"]]}} for r in per]
        ex = write_examples(out, pick, ex_rows, logs, annots, a.seed, a.examples)
        res = {"model": a.model, "update": upd, "games": a.games, "reps": a.reps, "counts": counts, "branched": len(pick),
               "replay_obs_mismatch": br["mismatch"], "table": table, "examples": ex, "seconds": time.time() - t0,
               "note": "alt_minus_chosen：北抜き・槓をした枝 − 実際の行動の枝（判断した席。D-093 の混ぜ直しあり）"}
        (out / "kitakan.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
        print("wrote", out / "kitakan.json", flush=True)
        return
    if a.stage == "confidence":
        t0 = time.time()
        res = confidence(model, cfg, a.games, a.seed)
        res.update({"model": a.model, "update": upd, "seconds": time.time() - t0})
        (out / "confidence.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
        print("wrote", out / "confidence.json", flush=True)
        return
    n_conf = int(round(a.decisions * a.confident_frac))
    t0 = time.time()
    states, meta, logs, annots = collect(model, cfg, a.games, a.seed, n_conf, a.decisions - n_conf)
    t_collect = time.time() - t0
    print(f"collected {len(states)} decisions ({sum(s['sampling'] == 'confident' for s in states)} confident) from {meta['pool_all']}", flush=True)
    t0 = time.time()
    br = branch(model, cfg, states, a.seed, a.reps)
    t_branch = time.time() - t0
    table, per = summarize(states, br["results"], a.reps)
    # 一番良い候補のぶれ：抜き取った判断の一部を 32 回
    sub = states[: a.stability_decisions]
    t0 = time.time()
    br32 = branch(model, cfg, sub, a.seed, 32, crn=a.seed + 1)
    t_stab = time.time() - t0
    stab = stability(sub, br32["results"], 32)
    ex = write_examples(out, states, per, logs, annots, a.seed, a.examples)
    n_games = sum(len(s["cands"]) for s in states) * a.reps
    plies = list(br["plies"].values())
    res = {"model": a.model, "update": upd, "reps": a.reps, "decisions": len(states), "confident_frac": a.confident_frac,
           "sampling_note": "confident：一番の確率 0.9 以上の判断から種類ごとに順番に取る。random：合法手が2つ以上の判断から一様（confident で取ったものを除く）",
           "pool": meta, "replay_obs_mismatch": br["mismatch"] + br32["mismatch"], "table": table, "stability": stab,
           "examples": ex, "candidates_mean": float(np.mean([len(s["cands"]) for s in states])),
           "timing": {"collect_s": t_collect, "branch_s": t_branch, "branch_games": n_games, "s_per_decision": t_branch / len(states),
                      "s_per_branch_game": t_branch / n_games, "plies_per_branch_game_mean": float(np.mean(plies)) if plies else None,
                      "stability_s": t_stab, "stability_decisions": len(sub), "threads": a.threads}}
    (out / "regret.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    (out / "regret_per_decision.jsonl").write_text("".join(json.dumps({**r, "game": states[r["si"]]["game"], "key": states[r["si"]]["key"],
                                                                      "cand_names": states[r["si"]]["cand_names"], "cand_p": states[r["si"]]["cand_p"]},
                                                                     ensure_ascii=False) + "\n" for r in per), encoding="utf-8")
    print("wrote", out / "regret.json", flush=True)


if __name__ == "__main__":
    main()
