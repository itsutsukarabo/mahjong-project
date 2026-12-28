"""立直とダマの比べ直し（作業 7b、D-089。CPU）。

uv run python -m mjrl.riichi_branch --run runs/s1b --model runs/s1a2/best.pt --name s1a2_u175 --states 3000 --reps 8 --out runs/s1b/riichi_branch

1. 集める：モデル同士の自己対戦（抽選）を回し、全員の判断の行動を（局の番号・判断の直前のイベントの番号・席）のキーで記録する。
   席・局ごとに最初の「立直できる判断」を局面として取る（立直の打牌はそのモデルの立直の中で一番確率の高い牌）。
2. 複製する：エンジンは同じ牌山・同じ行動の列から必ず同じ状態になる（決定論）ので、同じ牌山の対局を、局面までの行動を
   そのまま与えて打ち直すことで局面を複製する（mj-core は変えない）。局面で観測（方策の入力とイベント列）がもとと同じかを確かめる。
3. 打ち分ける：局面で R（立直）・D1（その巡だけ立直しない）・D2（その局は最後まで立直しない）を、同じ牌を切って打ち、
   その後は全員がモデルで抽選する。抽選の乱数は（局面・回・判断のキー）から決めるので、3通りで同じ乱数の列を使う（共通乱数）。
   局面ごとに 8 回。D2 では、その席の立直の行動を選べないようにする（確率を 0 にして割り直す）。
   分かれる最初の1打だけが3通りとも同じ牌で、その後は3通りともモデルが自由に選ぶ（ダマの側も、待ちを変える・聴牌を崩す・
   降りることができる。R はルールどおり立直後は和了かツモ切り・許される暗槓・北抜きだけ）。
   参考の D2bot（`--variants` に入れたとき）：ダマを貫き、その席の分かれた後の判断は RuleBot が決める（立直の行動を外して選ぶ。
   mj-py の `VecEnv.bot_actions`）。モデルのダマの打ち方の下手さで結果がどれだけ変わるかの目安
   注意：今のモデルはほとんどダマをしたことがないので、ダマの後の打ち方は上手くないはず。この比べ方のダマの値は低めに出る
5. 作業 10（D-092・D-093）：`--opponents rulebot` で相手の2席を RuleBot にする（モデルの席は対局ごとに 0・1・2 を回す）。
   `--reshuffle` で、繰り返しのたびにまだ誰も見ていない山の牌（ツモ山の残り・めくれていない表示牌・裏ドラ表示牌）を混ぜ直す
   （他家の手牌はそのまま。同じ繰り返しの中では全部の枝で同じ混ぜ方と同じ行動の乱数。mj-py の `reshuffles`・`wall_progress`）。
   RuleBot が立直に対して降りた割合：R の枝で、立直の後の RuleBot の打牌のうち、現物を切れるときに現物を切った割合と、立直者への放銃率
6. フィーバーの② の P0（オーナー 2026-12-26）：広い卓（行動 370 の表は `VecEnv.num_actions` から）で動く。報酬 f2 の実験では物差しに
   `fever_score`（レーキの後の点の差 ÷ score_scale、柱と同じ pillars.seat_value の形）を足し、分け方にダマの翻（役なし・1 翻・2 翻以上、
   debug_analysis の [218, 252)）× フィーバーの条件の有無（[252, 286)）を足す。天鳳・雀魂の実験の表は前と同じ
4. 比べる：その席の ①-a の報酬（和了）、①-b の報酬（点数の移動 Δ と 符号(Δ)·log(1+|Δ|/10000)）、和了率・放銃率・和了の平均打点。
   局面ごとに 8 回の平均を取り、差（R − D1、R − D2）の平均と 95% の信頼区間（局面について正規近似）を分け方ごとに出す
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
from collections import defaultdict
from pathlib import Path

import mj_py
import numpy as np
import torch

from . import cpu_threads
from .config import from_dict
from .diagnose import load_any
from .measure import W, Acts, wait_bucket
from .model import dims_of, x_env_kw
from .rollout import TENSOR_KEYS, forward, to_device
from .units import mangan_line, points_scale

VARIANTS = ("R", "D1", "D2")
# 環境のスレッド数（0 は全部。学習と並べて回すときは少なくする）
THREADS = 0
ALL_VARIANTS = ("R", "D1", "D2", "D2bot")


def obs_digest(b: dict, i: int) -> str:
    h = hashlib.sha256()
    h.update(np.ascontiguousarray(b["policy"][i]).tobytes())
    n = int(b["events_len"][i])
    h.update(np.ascontiguousarray(b["events"][i][:n]).tobytes())
    h.update(np.ascontiguousarray(b["mask"][i]).tobytes())
    return h.hexdigest()[:16]


def crn_uniform(*key: int) -> float:
    """共通乱数：キーから決まる [0, 1) の数"""
    h = hashlib.blake2b(np.array(key, dtype=np.int64).tobytes(), digest_size=8).digest()
    return int.from_bytes(h, "little") / 2**64


def sample_crn(p: np.ndarray, u: float) -> int:
    c = np.cumsum(p)
    return int(min(np.searchsorted(c, u * c[-1], side="right"), len(p) - 1))


def policy_probs(model, b: dict, rows: np.ndarray) -> np.ndarray:
    sub = {k: v[torch.from_numpy(rows)] for k, v in to_device(b, TENSOR_KEYS, torch.device("cpu")).items()}
    with torch.no_grad():
        return torch.softmax(forward(model, sub, False, critic=False).logits.float(), -1).numpy()


def make_env(cfg, sched, debug: bool = False, reshuffles=None, logs: bool = False):
    e = cfg.env
    return mj_py.VecEnv(rules=e.rules, num_tables=min(256, len(sched)), seed=cfg.env.seed, threads=THREADS or cpu_threads.env_threads(), reward=e.reward,
                        max_events=e.max_events, overrides=e.overrides(), schedule=sched, debug_obs=debug,
                        reshuffles=reshuffles, record_logs=logs, **x_env_kw(cfg))


def bots_for(game: int, opponents: str) -> list[bool]:
    """相手の席が RuleBot なら、モデルの席を対局ごとに回す（席 game % 3 がモデル）"""
    if opponents == "model":
        return [False] * 3
    return [s != game % 3 for s in range(3)]


def collect(model, cfg, games: int, seed: int, acts: Acts, layout, opponents: str = "model") -> list[dict]:
    """自己対戦（または相手 RuleBot の対局）で局面を集める"""
    off = {n: o for n, o, _ in layout}
    to = off["table"]
    sched = [(i, mj_py.game_seed(seed, i), bots_for(i, opponents)) for i in range(games)]
    env = make_env(cfg, sched, debug=True)
    # G7：ダマの打点の満貫の線はルールの points_scale から
    ps = points_scale(cfg.env.rules, cfg.env.overrides())
    history: dict[int, list] = defaultdict(list)  # 対局 → [(キー, 行動)]（判断の順）
    states: list[dict] = []
    taken: set[tuple[int, int]] = set()
    b = env.observe()
    while not env.is_done:
        n = len(b["decision_id"])
        p = policy_probs(model, b, np.arange(n))
        a = np.array([sample_crn(p[i], crn_uniform(seed, int(b["game_id"][i]), int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i])))
                      for i in range(n)])
        an = b["debug_analysis"]
        for i in range(n):
            g = int(b["game_id"][i])
            s = int(b["seat"][i])
            key = (int(b["kyoku_idx"][i]), int(b["event_idx"][i]), s)
            reach = b["mask"][i] & acts.is_reach
            if reach.any() and (g, s) not in taken:
                taken.add((g, s))
                ra = np.nonzero(reach)[0]
                r_act = int(ra[np.argmax(p[i][ra])])
                d_act = acts.dahai_of_reach[r_act]
                k = acts.tile_kind[r_act]
                oya = bool(b["policy"][i, to + 8] > 0.5)
                states.append({
                    "game": g, "seat": s, "key": key, "prefix": list(history[g]),
                    "wall_progress": list(env.wall_progress(int(b["decision_id"][i]))),
                    "reach_action": r_act, "dahai_action": int(d_act), "digest": obs_digest(b, i),
                    "wait": float(an[i, k * W]), "dama_yaku": bool(an[i, k * W + 2] > 0),
                    "dama_points": float(an[i, k * W + 3]), "riichi_points": float(an[i, k * W + 4]),
                    "dama_mangan": bool(an[i, k * W + 3] >= mangan_line(ps, bool(oya))),
                    "turn": int(an[i, 213]), "oya": oya,
                    # P0（2026-12-26）：ダマのロンでちょうど 1 翻の待ちの残りと、その牌で立直するとフィーバーが発動するか（mj-py が足した列。古い mj_py にはない）
                    "dama_one_han": float(an[i, 218 + k]) if an.shape[1] > 218 else None,
                    "dama_rem": float(an[i, k * W + 2]),
                    "fever_ready": bool(an[i, 252 + k] > 0) if an.shape[1] > 252 else None,
                })
            history[g].append((key, int(a[i])))
        b = env.step(b["decision_id"], a.astype(np.int64))
    return states


def branch(model, cfg, states: list[dict], seed: int, reps: int, acts: Acts, variants=VARIANTS,
           opponents: str = "model", reshuffle: bool = False) -> dict:
    """局面ごと・打ち分けごと・回ごとに打ち直し、その席の結果を返す"""
    specs = []
    resh = []
    meta = {}
    gid = 0
    for si, st in enumerate(states):
        for v in variants:
            for r in range(reps):
                specs.append((gid, mj_py.game_seed(seed, st["game"]), bots_for(st["game"], opponents)))
                # D-093：繰り返し r ごとの混ぜ方（全部の枝で同じ）
                if reshuffle:
                    f, b_, rv = st["wall_progress"]
                    resh.append((f, b_, rv, int(crn_uniform(seed, si, r, 777) * 2**62)))
                else:
                    resh.append(None)
                meta[gid] = (si, v, r)
                gid += 1
    logs = opponents == "rulebot"
    env = make_env(cfg, specs, reshuffles=resh if reshuffle else None, logs=logs)
    fold = {"decisions_with_genbutsu": 0, "chose_genbutsu": 0, "seat_kyokus_facing_riichi": 0, "deal_in_to_riichi": 0}
    prefix = [dict((tuple(k), a) for k, a in st["prefix"]) for st in states]
    results: dict[tuple[int, str, int], dict] = {}
    mismatch = 0
    b = env.observe()
    while not env.is_done:
        n = len(b["decision_id"])
        acts_out = np.zeros(n, np.int64)
        need = []
        bot_rows = []
        for i in range(n):
            si, v, r = meta[int(b["game_id"][i])]
            st = states[si]
            key = (int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i]))
            if key in prefix[si]:
                acts_out[i] = prefix[si][key]
            elif key == tuple(st["key"]):
                if obs_digest(b, i) != st["digest"]:
                    mismatch += 1
                acts_out[i] = st["reach_action"] if v == "R" else st["dahai_action"]
            elif v == "D2bot" and int(b["seat"][i]) == st["seat"]:
                bot_rows.append(i)
            else:
                need.append(i)
        if bot_rows:
            ids = b["decision_id"][np.array(bot_rows)]
            acts_out[np.array(bot_rows)] = env.bot_actions(ids, no_riichi=True)
        if need:
            rows = np.array(need)
            p = policy_probs(model, b, rows)
            for j, i in enumerate(rows):
                si, v, r = meta[int(b["game_id"][i])]
                st = states[si]
                pi = p[j]
                if v == "D2" and int(b["seat"][i]) == st["seat"]:
                    pi = np.where(acts.is_reach, 0.0, pi)
                u = crn_uniform(seed, si, r, int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i]))
                acts_out[i] = sample_crn(pi, u)
        b = env.step(b["decision_id"], acts_out)
        for f in b["finished"]:
            si, v, r = meta[f["game_id"]]
            s = states[si]["seat"]
            stt = f["stats"]
            if logs and v == "R":
                bot_fold(f, s, fold)
            d = stt["score_delta"][s]
            fever_score = {"fever_score": float(d) / cfg.reward.score_scale} if is_f2(cfg) else {}
            results[(si, v, r)] = {**fever_score,
                "hora": int(stt["hora"][s] > 0), "tsumo": int(stt["tsumo"][s] > 0), "deal_in": int(stt["deal_in"][s] > 0),
                "delta": d, "reward_1b": math.copysign(math.log1p(abs(d) / 10000), d) if d else 0.0,
                "hora_points": stt["hora_points"][s], "riichi": int(stt["riichi"][s] > 0),
            }
    return {"results": results, "mismatch": mismatch, "rulebot_fold": fold}


def bot_fold(f: dict, riichi_seat: int, acc: dict) -> None:
    """R の枝の牌譜から、立直者（モデルの席）に対する RuleBot の降り：現物（立直者の河と、立直の後に通った牌）を切れるときに切ったか、
    立直者に放銃したか"""
    events = [json.loads(x) for x in f["log_jsonl"].splitlines()]
    by_key = {(d["kyoku_idx"], d["event_idx"], d["seat"]): d for d in f["bot_decisions"]}
    river: set[str] = set()
    riichi = False
    faced: set[int] = set()
    for e in events:
        if e.get("kyoku_idx", -1) < 0:
            continue
        t = e["type"]
        kind = lambda p: p.rstrip("r") if p and p[-1] == "r" else p  # noqa: E731
        if t == "dahai":
            if e["actor"] == riichi_seat or riichi:
                river.add(kind(e["pai"]))
        elif t == "reach_accepted" and e["actor"] == riichi_seat:
            riichi = True
        elif t == "hora" and riichi and e["actor"] == riichi_seat and e["target"] != riichi_seat and f["bots"][e["target"]]:
            acc["deal_in_to_riichi"] += 1
        if riichi:
            for seat in range(3):
                d = by_key.get((e["kyoku_idx"], e["event_idx"], seat))
                if d is None or not f["bots"][seat]:
                    continue
                faced.add(seat)
                dah = [c for c in d["choices"] if c.startswith("dahai:")]
                if not dah:
                    continue
                safe = [c for c in dah if kind(c.split(":")[1]) in river]
                if safe:
                    acc["decisions_with_genbutsu"] += 1
                    acc["chose_genbutsu"] += int(d["decision"].startswith("dahai:") and kind(d["decision"].split(":")[1]) in river)
    acc["seat_kyokus_facing_riichi"] += len(faced)


# P0 の 12 の比べの Bonferroni（両側 1 − 0.05／12、標準正規の 0.99792 の点）
Z_P0 = 2.865


def is_f2(cfg) -> bool:
    """報酬 f2（フィーバーの②）の実験か"""
    return cfg.reward.stage == "f2"


def dama_han(st: dict) -> str:
    """ダマの翻の分け方（measure の "fever" と同じ：待ちの多い方）"""
    if st["dama_rem"] <= 0:
        return "no_yaku"
    return "one_han" if st["dama_one_han"] is not None and 2 * st["dama_one_han"] >= st["dama_rem"] else "two_plus"


def summarize(states, results, reps, variants=VARIANTS, fever: bool = False) -> dict:
    metrics = ("hora", "reward_1b", "delta", "deal_in") + (("fever_score",) if fever else ())
    per = []  # 局面ごとの 8 回の平均
    for si, st in enumerate(states):
        m = {}
        for v in variants:
            rs = [results[(si, v, r)] for r in range(reps)]
            m[v] = {k: float(np.mean([x[k] for x in rs])) for k in metrics}
            hp = [x["hora_points"] for x in rs if x["hora"]]
            m[v]["hora_points"] = float(np.mean(hp)) if hp else None
            m[v]["ron_win"] = sum(x["hora"] and not x["tsumo"] for x in rs)
            m[v]["riichi_later"] = sum(x["riichi"] for x in rs)
        per.append(m)

    def groups(st):
        yield "all", "all"
        yield "dama_yaku", "yes" if st["dama_yaku"] else "no"
        yield "wait", wait_bucket(st["wait"])
        yield "dama_points", "mangan+" if st["dama_mangan"] else "below"
        yield "turn", "early" if st["turn"] <= 8 else "late"
        yield "dama_yaku×wait", f"{'yes' if st['dama_yaku'] else 'no'}|{wait_bucket(st['wait'])}"
        if fever:
            fr = "fever_ready" if st["fever_ready"] else "no_fever"
            yield "dama_han", dama_han(st)
            yield "fever", fr
            yield "fever×dama_han", f"{fr}|{dama_han(st)}"

    out: dict = {}
    for si, st in enumerate(states):
        for g, val in groups(st):
            out.setdefault(f"{g}={val}", []).append(si)
    table = {}
    for gk, sis in sorted(out.items()):
        row = {"states": len(sis)}
        for k in metrics:
            for v in variants:
                row[f"{k}_{v}"] = float(np.mean([per[s][v][k] for s in sis]))
            for other in [x for x in variants if x != "R"]:
                d = np.array([per[s]["R"][k] - per[s][other][k] for s in sis])
                half = 1.96 * d.std(ddof=1) / math.sqrt(len(d)) if len(d) > 1 else float("nan")
                row[f"{k}_R-{other}"] = [float(d.mean()), float(d.mean() - half), float(d.mean() + half)]
                if fever and k == "fever_score":
                    # P0 の判断の決まり（CURRICULUM_V2 §17.8.19）：6 つの分け方 × 2 つの比べ（R−D1・R−D2）＝ 12 の比べの Bonferroni（両側 99.58%、z ＝ 2.865）
                    h2 = Z_P0 * d.std(ddof=1) / math.sqrt(len(d)) if len(d) > 1 else float("nan")
                    row[f"{k}_R-{other}_p0"] = [float(d.mean()), float(d.mean() - h2), float(d.mean() + h2)]
        for v in variants:
            hp = [per[s][v]["hora_points"] for s in sis if per[s][v]["hora_points"] is not None]
            row[f"hora_points_{v}"] = float(np.mean(hp)) if hp else None
        row["D2_ron_wins"] = int(sum(per[s]["D2"]["ron_win"] for s in sis))
        row["D2_wins"] = int(sum(per[s]["D2"]["hora"] * reps for s in sis))
        row["D1_riichi_later_frac"] = float(np.mean([per[s]["D1"]["riichi_later"] / reps for s in sis]))
        table[gk] = row
    return table


def acts_for(probe) -> Acts:
    """行動の表：卓の行動の数（ふつう 325・広い卓 370）から作る（P0、2026-12-26。前は Acts() の 325 だけ）"""
    return Acts(probe.num_actions)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True, help="設定（config.json）を読む実験")
    ap.add_argument("--model", required=True)
    ap.add_argument("--name", required=True)
    ap.add_argument("--states", type=int, default=3000)
    ap.add_argument("--min-yaku", type=int, default=1000)
    ap.add_argument("--games", type=int, default=4000)
    ap.add_argument("--reps", type=int, default=8)
    ap.add_argument("--seed", type=int, default=777001)
    ap.add_argument("--out", required=True)
    ap.add_argument("--variants", default="R,D1,D2", help="R,D1,D2 に参考の D2bot を足せる")
    ap.add_argument("--opponents", default="model", choices=["model", "rulebot"], help="相手の2席（作業 10、D-092）")
    ap.add_argument("--reshuffle", action="store_true", help="繰り返しのたびに見ていない山の牌を混ぜ直す（D-093）")
    ap.add_argument("--threads", type=int, default=cpu_threads.TOTAL, help="torch と卓の合わせての数（半分ずつ。cpu_threads）")
    a = ap.parse_args()
    global THREADS
    ct = cpu_threads.apply(a.threads)
    THREADS = ct["rayon"]
    variants = tuple(a.variants.split(","))
    assert set(variants) <= set(ALL_VARIANTS) and variants[0] == "R", variants
    cfg = from_dict(json.loads((Path(a.run) / "config.json").read_text(encoding="utf-8")))
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    model, upd = load_any(Path(a.model), cfg, dims_of(probe))
    acts = acts_for(probe)
    states = collect(model, cfg, a.games, a.seed, acts, probe.policy_layout, a.opponents)
    rng = np.random.default_rng(a.seed)
    yaku = [s for s in states if s["dama_yaku"]]
    no = [s for s in states if not s["dama_yaku"]]
    n_y = min(len(yaku), max(a.min_yaku, a.states - len(no)))
    pick = [yaku[i] for i in rng.permutation(len(yaku))[:n_y]] + [no[i] for i in rng.permutation(len(no))[: a.states - n_y]]
    print(f"{a.name}: collected {len(states)} states ({len(yaku)} with dama yaku); using {len(pick)} ({n_y} with yaku)", flush=True)
    br = branch(model, cfg, pick, a.seed, a.reps, acts, variants, a.opponents, a.reshuffle)
    table = summarize(pick, br["results"], a.reps, variants, fever=is_f2(cfg))
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    res = {"name": a.name, "model": a.model, "update": upd, "states": len(pick), "with_yaku": n_y, "reps": a.reps, "variants": list(variants),
           "collected": len(states), "replay_obs_mismatch": br["mismatch"], "opponents": a.opponents, "reshuffle": a.reshuffle,
           "rulebot_fold": br["rulebot_fold"], "table": table}
    (out / f"{a.name}.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{a.name}: replay observation mismatches {br['mismatch']}; wrote {out / (a.name + '.json')}", flush=True)


if __name__ == "__main__":
    main()
