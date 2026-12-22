"""最新のモデルの自己対戦の牌譜（全情報版）と注釈（*.annot.jsonl：選んだ行動・各行動の確率・価値）を書き出す。

牌譜再生画面（web/apps/replay）でそのまま開ける形（LOG_FORMAT §6）。学習の環境とは別の小さな環境で打つ
（学習のデータには入れない）。注釈を作るのは書き出す対局（数局）の判断ポイントだけで、学習のループの外にある。

行動の選び方は2つ（`samples.modes`）：
- `sample`：方策の確率どおりに抽選（学習の対局と同じ）。ファイル `<game_id>.sample.mjlog.jsonl`／`.sample.annot.jsonl`
- `greedy`：一番確率の高い行動だけ（AI の「本気の打牌」）。同じ牌山を別の game_id（`GREEDY_OFFSET` を足した番号）で打つ。
  ファイル `<game_id>.greedy.mjlog.jsonl`／`.greedy.annot.jsonl`
注釈の `selection` にもどちらかを書く（LOG_FORMAT §6）

席の打ち手は学習の卓と同じ決め方（`Pool.assign`。①-a は全員が最新のモデル、①-b 以降は過去のモデルも座る）。
牌譜の `players[].name` にその席の打ち手（最新 `s1a2@u300`、過去 `pool@u200`、ボット `rulebot`）を書き、
注釈はすべての席に書く（モデルは確率と価値も、RuleBot は選んだ行動と選択肢だけ。`model` の欄で打ち手が分かる）
"""

from __future__ import annotations

import json
from pathlib import Path

import mj_py
import numpy as np
import torch

from .config import Config
from .model import MjModel, x_env_kw
from .pool import LATEST, Pool
from .rollout import TENSOR_KEYS, forward, to_device

_NAMES: list[str] | None = None
# greedy の対局の game_id ＝ 同じ牌山の sample の対局の番号 ＋ これ
GREEDY_OFFSET = 1_000_000_000
# fresh_half：新しい牌山の対局の game_id の始まりと、牌山の種の名前空間（学習の game_seed(env.seed, i)・評価の eval_seed とは別）
FRESH_GID = 100_000_000
FRESH_NS = 0x5A4D_504C_455F_4E45


def action_names() -> list[str]:
    global _NAMES
    if _NAMES is None:
        _NAMES = mj_py.action_names()
    return _NAMES


def play_and_write(
    cfg: Config,
    model: MjModel,
    dev: torch.device,
    out_dir: Path,
    round_idx: int,
    label: str,
    pool: Pool | None = None,
    opponents: dict[int, MjModel] | None = None,
    bots: list[bool] | None = None,
) -> list[Path]:
    """`cfg.samples.modes` のそれぞれで打って `out_dir` に書く。書いた牌譜のパスを返す。
    pool・opponents を渡すと、学習の卓と同じく過去のモデルも席に座る。bots は RuleBot の席（評価の牌譜などに使う）"""
    paths = []
    for mode in cfg.samples.modes:
        paths += play_mode(cfg, model, dev, out_dir, round_idx, label, mode, pool, opponents or {}, bots)
    return paths


def play_mode(
    cfg: Config,
    model: MjModel,
    dev: torch.device,
    out_dir: Path,
    round_idx: int,
    label: str,
    mode: str,
    pool: Pool | None = None,
    opponents: dict[int, MjModel] | None = None,
    bots: list[bool] | None = None,
) -> list[Path]:
    if mode not in ("sample", "greedy"):
        raise ValueError(f"samples.modes: {mode!r}")
    opponents = opponents or {}
    s = cfg.samples
    e = cfg.env
    nplayers = 3 if "sanma" in e.rules else 4
    bots = bots or [False] * nplayers
    # 1回あたりの局の数（選び方ごと。牌山の番号は回ごとに最大の数だけ進める）
    per = {"sample": s.games_sample or s.games, "greedy": s.games_greedy or s.games}
    stride = max(per[m] for m in cfg.samples.modes)
    games = per[mode]
    first = round_idx * stride
    off = GREEDY_OFFSET if mode == "greedy" else 0
    kind_of: dict[int, str] = {}
    if s.fresh_half:
        # 半分は毎回同じ牌山（番号 0..）、半分は毎回新しい牌山（番号 FRESH_GID ＋ 回ごとに進める）
        n_fixed = (games + 1) // 2
        fixed = np.arange(n_fixed)
        fresh = FRESH_GID + first + np.arange(games - n_fixed)
        idx = np.concatenate([fixed, fresh])
        seeds = [mj_py.game_seed(s.seed, int(i)) for i in fixed] + [mj_py.game_seed(s.seed ^ FRESH_NS, int(i)) for i in fresh]
        kind_of = {int(off + i): ("fixed" if i < FRESH_GID else "fresh") for i in idx}
    else:
        idx = np.arange(first, first + games)
        seeds = [mj_py.game_seed(s.seed, int(i)) for i in idx]
    gids = off + idx
    # 席の打ち手（学習と同じ決め方。牌山の番号で決めるので、sample と greedy の同じ牌山は同じ席の割り当て）
    who = pool.assign(idx, nplayers) if pool is not None else np.full((games, nplayers), LATEST, np.int64)
    who = np.where(np.array(bots)[None, :], -2, who)  # -2 = RuleBot
    missing = {int(v) for v in np.unique(who) if v >= 0 and int(v) not in opponents}
    if missing:
        raise ValueError(f"opponent models not loaded: {sorted(missing)}")
    label_of = {LATEST: label, -2: "rulebot", **{v: f"pool@u{v}" for v in opponents}}
    names = [[label_of[int(who[g, p])] for p in range(nplayers)] for g in range(games)]
    seat_model = {int(gids[g]): who[g] for g in range(games)}
    sched = [(int(gids[g]), int(seeds[g]), list(bots)) for g in range(games)]
    env = mj_py.VecEnv(
        rules=e.rules,
        num_tables=games,
        seed=s.seed,
        threads=1,
        reward=e.reward,
        record_logs=True,
        max_events=e.max_events,
        overrides=e.overrides(),
        schedule=sched,
        player_names=names,
        **x_env_kw(cfg, model, *opponents.values()),
    )
    from .model import action_names_for

    an = np.array(action_names_for(int(getattr(env, "num_actions", 325))), dtype=object)
    annots: dict[int, list[dict]] = {}
    logs: dict[int, str] = {}
    gen = torch.Generator(device=dev).manual_seed(s.seed + round_idx)
    b = env.observe()
    for m in [model, *opponents.values()]:
        m.eval()
    while not env.is_done:
        n = len(b["decision_id"])
        if n == 0:
            break
        rows_who = np.array([seat_model[int(g)][int(st)] for g, st in zip(b["game_id"], b["seat"])])
        t = to_device(b, TENSOR_KEYS, dev)
        a_np = np.zeros(n, np.int64)
        p_np = np.zeros((n, len(an)), np.float32)
        v_np = np.zeros(n, np.float32)
        pred_np: list[dict | None] = [None] * n
        for v in np.unique(rows_who):
            ix = np.nonzero(rows_who == v)[0]
            m = model if v == LATEST else opponents[int(v)]
            sub = {k: x[torch.from_numpy(ix).to(dev)] for k, x in t.items()}
            with torch.no_grad():
                out = forward(m, sub, cfg.ppo.bf16)
                probs = torch.softmax(out.logits.float(), -1)
                if mode == "greedy":
                    a = probs.argmax(-1)
                else:
                    a = torch.multinomial(probs, 1, generator=gen).squeeze(1)
            a_np[ix] = a.cpu().numpy()
            p_np[ix] = probs.cpu().numpy()
            v_np[ix] = out.value.float().cpu().numpy()
            if out.pred is not None:
                # D-134：予測の頭の値（LOG_FORMAT §6.1）
                from .predict import annotation

                for q, gi in enumerate(ix):
                    pred_np[gi] = annotation(out, q, int(a_np[gi]), nplayers, list(an), s.predict_detail)
        for i in range(n):
            legal = np.nonzero(b["mask"][i])[0]
            gid = int(b["game_id"][i])
            annots.setdefault(gid, []).append(
                {
                    "game_id": mj_py.log_game_id(s.seed, gid),
                    "kyoku_idx": int(b["kyoku_idx"][i]),
                    "event_idx": int(b["event_idx"][i]),
                    "seat": int(b["seat"][i]),
                    "decision": an[a_np[i]],
                    "choices": [an[j] for j in legal],
                    "model": label_of[int(rows_who[i])],
                    "policy": [[an[j], round(float(p_np[i, j]), 6)] for j in legal],
                    "value": round(float(v_np[i]), 6),
                    "selection": mode,
                    **({"predict": pred_np[i]} if pred_np[i] else {}),
                }
            )
        b = env.step(b["decision_id"], a_np.astype(np.int64))
        for f in b["finished"]:
            logs[f["game_id"]] = f["log_jsonl"]
            for d in f["bot_decisions"]:
                annots.setdefault(f["game_id"], []).append(
                    {
                        "game_id": mj_py.log_game_id(s.seed, f["game_id"]),
                        "kyoku_idx": d["kyoku_idx"],
                        "event_idx": d["event_idx"],
                        "seat": d["seat"],
                        "decision": d["decision"],
                        "choices": d["choices"],
                        "model": "rulebot",
                    }
                )
    assert len(logs) == games, (len(logs), games)
    out_dir.mkdir(parents=True, exist_ok=True)
    paths = []
    for gid, log in sorted(logs.items()):
        stem = f"{mj_py.log_game_id(s.seed, gid)}.{kind_of[gid]}.{mode}" if kind_of else f"{mj_py.log_game_id(s.seed, gid)}.{mode}"
        lp = out_dir / f"{stem}.mjlog.jsonl"
        lp.write_text(log, encoding="utf-8")
        rows = sorted(annots.get(gid, []), key=lambda r: (r["kyoku_idx"], r["event_idx"], r["seat"]))
        (out_dir / f"{stem}.annot.jsonl").write_text(
            "".join(json.dumps(x, ensure_ascii=False) + "\n" for x in rows), encoding="utf-8"
        )
        paths.append(lp)
    return paths
