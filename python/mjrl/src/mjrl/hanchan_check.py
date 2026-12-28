"""半荘の対局が学習の環境（mj_py.VecEnv）で回るかの確かめ（D-142、作業 25 の 3）。天鳳三麻の半荘（`env.length` の上書きなし）で
モデル 1 席 ＋ RuleBot 2 席の卓と、全席が同じモデルの卓（自己対戦、学習と同じ形）を回し、牌譜（全情報版）から次を数える。ルールの判定はしない（エンジンの出力の突き合わせだけ）

- 対局が終わる、局ごとのイベントの数が `max_events` を超えない（超えると観測が切れる。D-045）
- 局の始まりの持ち点 ＝ 前の局の終わりの持ち点、`kyoku_start` の本場・供託 ＝ 前の局の `kyoku_end` の `honba_next`・`kyotaku`
- 持ち点の合計（＋供託）が配給原点 × 人数のまま、`game_end.ranks` が持ち点の順（同点は起家に近い席が上）
- 終わり方の内訳：最後の局（東・南・西）、西入、飛び、和了止め・聴牌止め（最後の局が親の連荘）、局の数、決定の数
- `--duplicate-walls N`：評価と同じデュプリケート（牌山 N × 席の並び 6 通り、モデル 対 RuleBot、最大確率）を半荘で打ち、
  平均着順の差の牌山ごとの SD（何半荘で何を見分けられるかの材料、③ の評価の案）と時間を測る

uv run python -m mjrl.hanchan_check --games 200 --model runs/reference/s2b-B_u300.pt --out runs/hanchan_check/d142.json
（CPU で回す。学習の GPU を使わない）
"""

from __future__ import annotations

import argparse
import json
import time
from collections import Counter
from pathlib import Path

import mj_py
import numpy as np
import torch

from . import cpu_threads
from .model import x_env_kw
from .rollout import TENSOR_KEYS, forward, to_device

RULES = "tenhou-sanma-v1"  # 旧のモデルを旧の値で確かめる（凍結の名前、SANMA_RULES_FIX_PLAN §2）


def play(games: int, seed: int, model, dev: torch.device, self_play: bool, tables: int = 64) -> tuple[list[dict], int, int]:
    """モデルは最大確率で打つ。self_play なら全席がモデル、でなければモデル 1 席（対局ごとに席を回す）＋ RuleBot 2 席"""
    sched = []
    for g in range(games):
        bots = [False] * 3 if self_play else [s != g % 3 for s in range(3)]
        sched.append((g, int(mj_py.game_seed(seed, g)), bots))
    env = mj_py.VecEnv(rules=RULES, num_tables=min(tables, games), seed=seed, threads=cpu_threads.env_threads(), reward="tenhou-sanma-7dan+",
                       schedule=sched, record_logs=True, **x_env_kw(model))
    b = env.observe()
    fins = list(b["finished"])
    decisions = 0
    max_len = 0
    while not env.is_done:
        n = len(b["decision_id"])
        decisions += n
        if n:
            max_len = max(max_len, int(np.max(b["events_len"])))
        acts = np.zeros(n, np.int64)
        if n:
            with torch.no_grad():
                acts = forward(model, to_device(b, TENSOR_KEYS, dev), False, critic=False).logits.float().argmax(-1).cpu().numpy().astype(np.int64)
        b = env.step(b["decision_id"], acts)
        fins += b["finished"]
    assert len({f["game_id"] for f in fins}) == games
    return fins, decisions, max_len


def ranks_of(scores: list[int]) -> list[int]:
    order = sorted(range(len(scores)), key=lambda s: (-scores[s], s))
    r = [0] * len(scores)
    for k, s in enumerate(order):
        r[s] = k + 1
    return r


def check(fins: list[dict], max_events: int) -> dict:
    c: Counter = Counter()
    kyokus: Counter = Counter()
    problems: list[dict] = []
    for f in fins:
        evs = [json.loads(x) for x in f["log_jsonl"].splitlines()]
        start = next(e for e in evs if e["type"] == "game_start")
        starting = start["rules"]["points"]["starting"]
        # LOG_FORMAT §4（113〜114 行）：scores の合計 ＋ 供託 × points.riichi_deposit ＋ それまでの局の rake の合計 ＝ starting × 人数
        # （レーキはフィーバーのルールの牌譜にだけある。ない牌譜では前の式と同じ。フィーバー三麻の供託は 0 点）
        deposit = start["rules"]["points"].get("riichi_deposit", 1000)
        n = len(f["scores"])
        per_kyoku: Counter = Counter(e["kyoku_idx"] for e in evs if e["kyoku_idx"] >= 0)
        ks = [e for e in evs if e["type"] == "kyoku_start"]
        ke = [e for e in evs if e["type"] == "kyoku_end"]
        end = next(e for e in evs if e["type"] == "game_end")
        gid = f["game_id"]

        def bad(what, **kw):
            if len(problems) < 50:
                problems.append({"game_id": gid, "what": what, **kw})
            c[f"problem_{what}"] += 1

        if len(ks) != len(ke):
            bad("kyoku_start_end_count", starts=len(ks), ends=len(ke))
        c["max_events_per_kyoku"] = max(c["max_events_per_kyoku"], max(per_kyoku.values()))
        if max(per_kyoku.values()) > max_events:
            bad("events_over_max", n=max(per_kyoku.values()))
        raked = 0
        for i, (s, e) in enumerate(zip(ks, ke)):
            raked += sum(e.get("rake") or [])
            if sum(e["scores"]) + e["kyotaku"] * deposit + raked != starting * n:
                bad("points_not_conserved", kyoku=i, scores=e["scores"], kyotaku=e["kyotaku"], rake_total=raked)
            if i + 1 < len(ks):
                nx = ks[i + 1]
                if nx["scores"] != e["scores"] or nx["honba"] != e["honba_next"] or nx["kyotaku"] != e["kyotaku"]:
                    bad("next_start", kyoku=i, end=e, next={k: nx[k] for k in ("scores", "honba", "kyotaku")})
        if list(end["ranks"]) != ranks_of(list(end["scores"])):
            bad("ranks", scores=end["scores"], ranks=end["ranks"])
        if sum(end["scores"]) + raked != starting * n:
            bad("final_points", scores=end["scores"], rake_total=raked)
        last = ks[-1]
        wind = last["bakaze"]
        kyokus[len(ks)] += 1
        c["games"] += 1
        c[f"last_{wind}{last['kyoku']}"] += 1
        c["west"] += any(k["bakaze"] == "W" for k in ks)
        c["tobi"] += any(end["tobi"])
        c["last_renchan"] += bool(ke[-1]["renchan"])
        c["kyokus_total"] += len(ks)
    out = dict(c)
    out["kyokus_per_game"] = dict(sorted(kyokus.items()))
    out["kyokus_mean"] = c["kyokus_total"] / max(c["games"], 1)
    out["problems"] = problems
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--games", type=int, default=200, help="それぞれの卓の形の半荘の数")
    ap.add_argument("--model", required=True)
    ap.add_argument("--seed", type=int, default=20261205)
    ap.add_argument("--threads", type=int, default=4, help="CPU の推論のスレッド（学習の邪魔にならないよう少なめ）")
    ap.add_argument("--duplicate-walls", type=int, default=0)
    ap.add_argument("--config", default="python/mjrl/configs/s2c.toml", help="デュプリケートの設定（env.length だけ hanchan にする）")
    ap.add_argument("--skip-play", action="store_true", help="卓の形の確かめを飛ばしてデュプリケートだけ")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    torch.set_num_threads(a.threads)
    dev = torch.device("cpu")
    from .train import load_model_file

    m = load_model_file(Path(a.model), dev)
    res: dict = {"rules": RULES, "seed": a.seed, "model": a.model}
    res["max_events"] = mj_py.VecEnv(rules=RULES, num_tables=1, seed=0).max_events
    for name, sp in () if a.skip_play else (("model_vs_rulebot", False), ("self_play", True)):
        t = time.time()
        fins, dec, ml = play(a.games, a.seed + int(sp), m, dev, sp)
        res[name] = check(fins, res["max_events"]) | {"seconds": round(time.time() - t, 1), "decisions": dec, "max_events_len_seen": ml}
        print(name, json.dumps({k: v for k, v in res[name].items() if k != "problems"}, ensure_ascii=False), flush=True)
    if a.duplicate_walls:
        from .config import load
        from .evaluate import Player, play_duplicate, required_walls

        cfg = load(a.config)
        cfg.env.length = "hanchan"
        cfg.eval.tables = 64
        t = time.time()
        r = play_duplicate(cfg, Player("model", m), [Player("rulebot", None)], a.duplicate_walls, dev, a.seed + 7, greedy=True,
                           wall_base=a.seed + 7)["rulebot"]
        mt = r["metrics"]
        res["duplicate"] = {
            "walls": a.duplicate_walls, "games": r["games"], "seconds": round(time.time() - t, 1),
            "metrics": {k: mt[k] for k in ("avg_rank", "reward", "hora_rate", "deal_in_rate", "score_delta")},
            "sd_per_seat_game": r["sd_per_seat_game"],
            "required_walls_avg_rank": {str(d): required_walls(mt["avg_rank"]["sd_per_wall"], d) for d in (0.02, 0.03, 0.05, 0.1)},
            "required_walls_reward": {str(d): required_walls(mt["reward"]["sd_per_wall"], d) for d in (0.02, 0.05)},
        }
        print("duplicate", json.dumps(res["duplicate"], ensure_ascii=False), flush=True)
    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
