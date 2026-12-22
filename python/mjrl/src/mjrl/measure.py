"""立直・聴牌の取り方・ポン・守りの計測（作業 7、CPU）。

uv run python -m mjrl.measure --model runs/s1b/best.pt --run runs/s1b --games 2000 --out runs/s1b/measure

モデル同士の自己対戦（抽選）を mj-py の `debug_obs` で回し、エンジンの局面の分析（mj-core の `kyoku::analysis`：
待ちの残り枚数・ダマの役と点数・立直の点数・ポンの先読み・現物）と方策の確率を突き合わせる。待ちの残り枚数などは
その席から見えない牌で数える（他家の手牌と山を区別しない）。守りの比べには、モデル 1 席 ＋ RuleBot 2 席の対局も回す。
"""

from __future__ import annotations

import argparse
import json
from collections import defaultdict
from pathlib import Path

import mj_py
import numpy as np
import torch

from .config import from_dict
from .diagnose import SLOT_KIND, load_any
from .model import dims_of, x_env_kw
from .rollout import TENSOR_KEYS, forward, to_device

W = 5  # 牌の種類ごとの分析の数


class Acts:
    def __init__(self, n: int = 325) -> None:
        """n：行動の数（325、広い卓は 370。CURRICULUM_V2 §17.2）。足した牌（7mr・Pp など）の打牌・立直はその牌の種類（7m・白など）に数える"""
        from .model import action_names_for, tile_kind_of

        names = action_names_for(n)
        kind = np.array([n.split(":")[0] for n in names])
        self.is_reach = kind == "reach"
        self.is_dahai = kind == "dahai"
        self.is_pon = kind == "pon"
        self.is_pass = kind == "pass"
        self.discard = self.is_reach | self.is_dahai
        from .stats import TILE_NAMES

        idx = {n: i for i, n in enumerate(TILE_NAMES)}
        # 立直の打牌の行動 → 同じ牌・同じツモ切りの区別の打牌の行動（作業 7b の D1・D2）
        ids = {n: i for i, n in enumerate(names)}
        self.dahai_of_reach = {a: ids["dahai:" + n.split(":", 1)[1]] for a, n in enumerate(names) if n.startswith("reach:")}
        self.tile_kind = np.full(len(names), -1)
        for a, n in enumerate(names):
            p = n.split(":")
            if p[0] in ("dahai", "reach"):
                self.tile_kind[a] = SLOT_KIND[idx[p[1]]] if p[1] in idx else tile_kind_of(p[1])


def wait_bucket(r: float) -> str:
    if r <= 2:
        return "0-2"
    if r <= 4:
        return "3-4"
    if r <= 8:
        return "5-8"
    return "9+"


def run(model, cfg, games: int, seed: int, bots: tuple[int, ...], acts: Acts, layout, dev: torch.device | None = None) -> dict:
    e = cfg.env
    sched = [(i, mj_py.game_seed(seed, i), [s in bots for s in range(3)]) for i in range(games)]
    env = mj_py.VecEnv(rules=e.rules, num_tables=min(256, games), seed=seed, threads=0, reward=e.reward, max_events=e.max_events,
                       overrides=e.overrides(), schedule=sched, debug_obs=True, record_logs=True, **x_env_kw(cfg, model))
    off = {n: o for n, o, _ in layout}
    dc, to = off["discard_candidates"], off["table"]
    gen = torch.Generator().manual_seed(seed)
    dama_kyokus = 0
    R = defaultdict(lambda: [0, 0.0, 0])  # 立直の判断：(分け方) → [判断の数, 立直の確率の和, 抽選で立直した数]
    first_ready: dict[tuple[int, int], tuple] = {}  # (対局, 席) → 最初の立直できる判断の分け方
    empty_riichi = [0, 0]  # [抽選で立直した数, そのうち待ちの残り 0]
    T = defaultdict(lambda: [0, 0.0, 0.0])  # 聴牌の取り方
    P = defaultdict(lambda: [0, 0.0])  # ポン：(下がるか, 役が確定か) → [判断の数, ポンの確率の和]
    after_pon = [0, 0.0]  # ポンした直後の打牌：[判断の数, 一番良い候補の確率の和]
    D = [0, 0.0]  # 守り：[判断の数, 現物でない打牌の確率の和]
    last_pon: dict[tuple[int, int], int] = {}
    fins = []
    b = env.observe()
    fins += b["finished"]
    while not env.is_done:
        n = len(b["decision_id"])
        t = to_device(b, TENSOR_KEYS, dev or torch.device("cpu"))
        with torch.no_grad():
            pr = torch.softmax(forward(model, t, cfg.ppo.bf16 and (dev is not None and dev.type == "cuda"), critic=False).logits.float(), -1).cpu().numpy()
        a = torch.multinomial(torch.from_numpy(pr), 1, generator=gen).squeeze(1).numpy()
        an = b["debug_analysis"]
        mask = b["mask"]
        pol = b["policy"]
        cs = b["debug_cand_shanten"]
        melds = b["debug_melds"]
        oya = pol[:, to + 8] > 0.5  # 親の相対の席が自分
        for i in range(n):
            key = (int(b["game_id"][i]), int(b["seat"][i]))
            p = pr[i]
            m = mask[i]
            # ---- 1. 立直
            reach = m & acts.is_reach
            if reach.any():
                ra = np.nonzero(reach)[0]
                best = ra[np.argmax(p[ra])]
                k = acts.tile_kind[best]
                rem = an[i, k * W]
                dama = "dama_yaku" if an[i, k * W + 2] > 0 else "no_dama_yaku"
                mangan = "dama_mangan+" if an[i, k * W + 3] >= (12000 if oya[i] else 8000) else "dama_below_mangan"
                turn = "early" if an[i, 213] <= 8 else "late"
                pr_r = float(p[reach].sum())
                chose = bool(acts.is_reach[a[i]])
                for kk in (("wait", wait_bucket(rem)), ("dama", dama), ("dama_points", mangan), ("turn", turn), ("all", "all")):
                    R[kk][0] += 1
                    R[kk][1] += pr_r
                    R[kk][2] += int(chose)
                if chose:
                    empty_riichi[0] += 1
                    empty_riichi[1] += int(an[i, acts.tile_kind[a[i]] * W] == 0)
                first_ready.setdefault(key, (wait_bucket(rem), dama, mangan, turn))
            # ---- 2. 聴牌の取り方（打牌の候補の種類ごとの待ちの残り）
            disc = m & acts.discard
            if disc.any():
                kinds = np.unique(acts.tile_kind[disc])
                rems = {int(k): an[i, k * W] for k in kinds}
                ten = {k: r for k, r in rems.items() if r >= 0}
                mass = lambda ks: float(p[disc & np.isin(acts.tile_kind, list(ks))].sum())  # noqa: E731
                if len(ten) >= 2 and len(set(ten.values())) >= 2:
                    mx = max(ten.values())
                    tm = mass(ten.keys())
                    T["multi_tenpai"][0] += 1
                    T["multi_tenpai"][1] += mass([k for k, r in ten.items() if r == mx])
                    T["multi_tenpai"][2] += tm
                if ten and max(ten.values()) <= 2:
                    one = [k for k in kinds if int(k) not in ten and cs[i, k] == 1]
                    if one:
                        T["bad_tenpai_vs_1shanten"][0] += 1
                        T["bad_tenpai_vs_1shanten"][1] += mass(ten.keys())
                        T["bad_tenpai_vs_1shanten"][2] += mass(one)
            # ---- 3. ポン
            if an[i, 170] == 1 and (m & acts.is_pon).any():
                down = "shanten_down" if an[i, 171] < an[i, 176] else "shanten_same_or_up"
                yk = "yaku_fixed" if an[i, 174] == 1 else "no_yaku_fixed"
                pp = float(p[m & acts.is_pon].sum())
                for kk in ((down, yk), (down, "all"), ("all", yk), ("all", "all")):
                    P[kk][0] += 1
                    P[kk][1] += pp
            if key in last_pon and melds[i] > last_pon[key] and disc.any():
                # ポンした直後の打牌：シャンテン数が最小、同じなら受け入れ（観測の候補ごとの受け入れ）が最多の候補
                slots = np.nonzero(pol[i, dc : dc + 37] > 0.5)[0]
                sh = np.rint(pol[i, dc + 37 + slots] * 8 - 1)
                uk = pol[i, dc + 74 + slots] * 60
                keyv = sh * 1000 - uk
                bestk = set(SLOT_KIND[slots[keyv == keyv.min()]].tolist())
                after_pon[0] += 1
                after_pon[1] += float(p[disc & np.isin(acts.tile_kind, list(bestk))].sum())
                del last_pon[key]
            if acts.is_pon[a[i]]:
                last_pon[key] = int(melds[i])
            # ---- 4. 守り（他家が立直していて、自分が 2 シャンテン以上、現物を切れる）
            if an[i, 178] >= 1 and an[i, 176] >= 2 and disc.any():
                safe = an[i, 179:213] > 0.5
                kinds = acts.tile_kind[disc]
                if safe[np.unique(kinds)].any():
                    unsafe = disc & ~np.isin(acts.tile_kind, np.nonzero(safe)[0])
                    D[0] += 1
                    D[1] += float(p[unsafe].sum()) / max(float(p[disc].sum()), 1e-9)
        b = env.step(b["decision_id"], a.astype(np.int64))
        fins += b["finished"]
    # ---- 局ごとの結果：立直した局・ダマの局（最初の立直できる判断の分け方で）
    O = defaultdict(lambda: {"n": 0, "hora": 0, "deal_in": 0, "score": 0.0})
    rin = {"ai": [0, 0], "rulebot": [0, 0]}  # [他家の立直があった席・局, 立直者への放銃]
    open_ = defaultdict(lambda: [0, 0])
    for f in fins:
        st = f["stats"]
        for s in range(3):
            key = (f["game_id"], s)
            if key in first_ready and not f["bots"][s]:
                c = first_ready[key]
                rk = "riichi" if st["riichi"][s] > 0 else "dama"
                dama_kyokus += int(rk == "dama")
                for kk in (("wait", c[0]), ("dama", c[1]), ("dama_points", c[2]), ("turn", c[3]), ("all", "all")):
                    o = O[(rk, *kk)]
                    o["n"] += 1
                    o["hora"] += int(st["hora"][s] > 0)
                    o["deal_in"] += int(st["deal_in"][s] > 0)
                    o["score"] += st["score_delta"][s]
            if not f["bots"][s] and f["open_end"][s] >= 0:
                g = "yakuhai" if f["open_yakuhai"][s] else "other"
                open_[g][0] += 1
                open_[g][1] += int(f["open_end"][s] == 1 and st["hora"][s] == 0)
        # 立直者への放銃（牌譜から。局ごとに数える）
        for k, v in deal_in_to_riichi_counts(f["log_jsonl"], f["bots"]).items():
            rin[k][0] += v[0]
            rin[k][1] += v[1]
    out = {
        "riichi_decisions": {f"{a}|{b_}": {"n": v[0], "p_riichi": v[1] / v[0], "sampled_riichi_rate": v[2] / v[0]} for (a, b_), v in sorted(R.items())},
        "riichi_outcomes": {f"{r}|{a}|{b_}": {"n": o["n"], "hora_rate": o["hora"] / o["n"], "deal_in_rate": o["deal_in"] / o["n"], "score_delta_mean": o["score"] / o["n"]}
                            for (r, a, b_), o in sorted(O.items())},
        "empty_riichi": {"sampled_riichi": empty_riichi[0], "wait_remaining_0": empty_riichi[1]},
        "tenpai_choice": {
            "multi_tenpai": {"n": T["multi_tenpai"][0], "p_max_wait": T["multi_tenpai"][1] / max(T["multi_tenpai"][0], 1),
                             "p_max_wait_given_tenpai": T["multi_tenpai"][1] / max(T["multi_tenpai"][2], 1e-9)},
            "bad_tenpai_vs_1shanten": {"n": T["bad_tenpai_vs_1shanten"][0], "p_take_tenpai": T["bad_tenpai_vs_1shanten"][1] / max(T["bad_tenpai_vs_1shanten"][0], 1),
                                       "p_keep_1shanten": T["bad_tenpai_vs_1shanten"][2] / max(T["bad_tenpai_vs_1shanten"][0], 1)},
        },
        "pon": {f"{a}|{b_}": {"n": v[0], "p_pon": v[1] / max(v[0], 1)} for (a, b_), v in sorted(P.items())},
        "after_pon_best_discard": {"n": after_pon[0], "p_best": after_pon[1] / max(after_pon[0], 1)},
        "open_yakuless_end": {g: {"called_kyokus": v[0], "yakuless_tenpai": v[1], "rate": v[1] / max(v[0], 1)} for g, v in open_.items()},
        "defense": {"n": D[0], "p_not_genbutsu": D[1] / max(D[0], 1)},
        "deal_in_to_riichi": {k: {"seat_kyokus_with_opp_riichi": v[0], "deal_in_to_riichi": v[1], "rate": v[1] / max(v[0], 1)} for k, v in rin.items()},
        "games": len(fins),
        "dama_kyokus": dama_kyokus,
    }
    return out


def deal_in_to_riichi_counts(log_jsonl: str, bots, n: int = 3) -> dict[str, list[int]]:
    """立直者への放銃の数え方：{"ai"・"rulebot": [他家の立直があった（席, 局）の数, そのうち立直者に放銃した数]}。
    局ごとに数える（2026-12-10：前は対局の牌譜をまとめて数え、立直した席を局ごとに戻さず、分母も対局に 1 回だったので、半荘では 100% を超えた）。
    同じ局で 2 人の立直者に放銃することはない（放銃で局が終わる）ので、分子は分母を超えない"""
    out = {"ai": [0, 0], "rulebot": [0, 0]}
    riichi: set[int] = set()
    dealt: set[int] = set()

    def flush():
        for s in range(n):
            if riichi - {s}:
                who = "rulebot" if bots[s] else "ai"
                out[who][0] += 1
                out[who][1] += int(s in dealt)

    started = False
    for line in log_jsonl.splitlines():
        ev = json.loads(line)
        t = ev["type"]
        if t == "kyoku_start":
            if started:
                flush()
            started = True
            riichi, dealt = set(), set()
        elif t == "reach_accepted":
            riichi.add(ev["actor"])
        elif t == "hora" and ev["actor"] != ev["target"] and ev["actor"] in riichi:
            dealt.add(ev["target"])
    if started:
        flush()
    return out


def behavior_row(m: dict) -> dict:
    """D-088：評価のたびに記録する行動の指標（behavior.jsonl の1行の中身。measure.run の結果から）"""
    rd = m["riichi_decisions"]
    pick = lambda k, f: (rd.get(k) or {}).get(f)  # noqa: E731
    pon = m["pon"]
    oy = m["open_yakuless_end"]
    return {
        "riichi": {
            "p_riichi": pick("all|all", "p_riichi"),
            "decisions": pick("all|all", "n"),
            "by_wait": {w: pick(f"wait|{w}", "p_riichi") for w in ("0-2", "3-4", "5-8", "9+")},
            "by_dama_yaku": {"yes": pick("dama|dama_yaku", "p_riichi"), "no": pick("dama|no_dama_yaku", "p_riichi")},
            "dama_kyokus": m["dama_kyokus"],
        },
        "tenpai_max_wait": m["tenpai_choice"]["multi_tenpai"]["p_max_wait"],
        "tenpai_max_wait_given_tenpai": m["tenpai_choice"]["multi_tenpai"]["p_max_wait_given_tenpai"],
        "pon": {
            "p_pon_yaku_fixed": (pon.get("all|yaku_fixed") or {}).get("p_pon"),
            "p_pon_no_yaku_fixed": (pon.get("all|no_yaku_fixed") or {}).get("p_pon"),
            "after_pon_best_discard": m["after_pon_best_discard"]["p_best"],
            "yakuless_end_other": (oy.get("other") or {}).get("rate"),
        },
        "defense": {
            "p_not_genbutsu": m["defense"]["p_not_genbutsu"],
            "deal_in_to_riichi": m["deal_in_to_riichi"]["ai"]["rate"],
        },
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True, help="設定（config.json）を読む実験")
    ap.add_argument("--models", required=True, help="名前=パス（run からの相対）のカンマ区切り")
    ap.add_argument("--games", type=int, default=2000)
    ap.add_argument("--seed", type=int, default=55555)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    run_dir = Path(a.run)
    cfg = from_dict(json.loads((run_dir / "config.json").read_text(encoding="utf-8")))
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    acts = Acts(getattr(probe, "num_actions", 325))
    res = {}
    for item in a.models.split(","):
        name, path = item.split("=")
        m, upd = load_any(Path(path), cfg, dims_of(probe))
        res[name] = {"path": path, "update": upd,
                     "self_play": run(m, cfg, a.games, a.seed, (), acts, probe.policy_layout),
                     "vs_rulebot_x2": run(m, cfg, a.games // 2, a.seed + 1, (1, 2), acts, probe.policy_layout)}
        print(name, "done", flush=True)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "measure.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    print("wrote", out / "measure.json")


if __name__ == "__main__":
    main()
