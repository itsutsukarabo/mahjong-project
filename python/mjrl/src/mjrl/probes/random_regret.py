"""主の物差し「ランダムに選んだ判断での後悔」（オーナー 2026-12-12・2026-12-13、D-169・D-170）。カリキュラムの ③（半荘）の報酬。

場面は人が選ばない。**牌山と場面の組を固定**し、どのモデルも同じ場面で比べる：
  1. 場面を作る（build）：決まったモデル（driver、ふつう u560）が最大確率で自己対戦した半荘（牌山の種 --seed）の、合法手が 2 つ以上ある判断から、
     （種, 対局, 局, 出来事, 席）のハッシュだけで割合 --frac を選ぶ。候補（driver の手・確率の上位 2 つ・でたらめな合法手 1 つ。recheck と同じ）ごとに、
     局の終わりまで --reps 回打つ（D-093・D-099：同じ繰り返しは全部の候補で同じ山・同じ乱数。分岐の後は driver が確率どおりに打つ）
  2. 測るモデルの手を集める（choose）：同じ半荘を driver が打ち直し、その場面の観測だけを測るモデルに見せて、一番の手と確率を記録する。
     値の表にない手を選んだ場面は、その手だけを同じ山・同じ乱数で打ち足す。観測の版の違うモデルもそのまま測れる
  3. まとめ（summary）：
     - gain：測るモデルの手の値 − driver の手の値（場面ごとの対の差。正なら driver より良い）。**モデルどうしを比べる主の値**
     - regret：一番良い候補の値 − その手の値。繰り返しを半分に分け、片方で一番良い候補を選び、もう片方で測る（同じ半分で選ぶとぶれの分だけ大きく出る）
区画（--block 半荘ごと）に 1 つの JSON に書き、あるものは飛ばす（再開）。CPU。
注意：値は driver が続きを打ったときのもの。続きの打ち方が違うモデルの、その手を生かす力は入らない。

  python -m mjrl.probes.random_regret build --run runs/s3 --ckpt runs/s3/ckpt/u0000560.pt --games 320 --out runs/random_regret/v1
  python -m mjrl.probes.random_regret choose --set runs/random_regret/v1 --run runs/s3c --ckpt runs/s3c/ckpt/u0000300.pt --name s3c_u300
  python -m mjrl.probes.random_regret summary --set runs/random_regret/v1 --names s3c_u300
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import mj_py
import numpy as np

from ..riichi_branch import crn_uniform, sample_crn
from ..stage3 import Preset
from .common import NAMES, branch_value, load, mean_ci, policy

N = 3
HEAD = np.array([n.split(":")[0] for n in NAMES])
WIN = np.isin(HEAD, ["ron", "tsumo"])
# 判断の種類（合法手で決める。前の方が優先）：和了 → 九種九牌 → 暗槓 → 加槓 → 大明槓 → 北抜き → 立直 → ポン → 打牌
ORDER = (("win", WIN), ("kyushu", HEAD == "kyushu_kyuhai"), ("ankan", HEAD == "ankan"), ("kakan", HEAD == "kakan"), ("daiminkan", HEAD == "daiminkan"),
         ("kita", HEAD == "kita"), ("riichi", HEAD == "reach"), ("pon", HEAD == "pon"), ("discard", HEAD == "dahai"))


def kind_of(mask: np.ndarray) -> str:
    return next((k for k, m in ORDER if (mask & m).any()), "other")


def picked(seed: int, key: tuple[int, int, int, int], frac: float) -> bool:
    """場面に選ぶか：（対局, 局, 出来事, 席）と種のハッシュだけで決まる（手・確率・種類を見ない）"""
    return crn_uniform(seed, *key, 4242) < frac


def candidates(p: np.ndarray, legal: np.ndarray, act: int, u: float) -> list[int]:
    """その手・確率の上位 2 つ（その手を除く）・残りからでたらめに 1 つ（u で決まる）"""
    order = legal[np.argsort(-p[legal], kind="stable")]
    c = [act] + [int(x) for x in order if int(x) != act][:2]
    rest = [int(x) for x in legal if int(x) not in c]
    return c + ([rest[min(int(u * len(rest)), len(rest) - 1)]] if rest else [])


def scene_id(key: tuple[int, int, int, int]) -> str:
    return "-".join(str(k) for k in key)


def play(driver, cfg, ranker, games: range, seed: int, frac: float, reps: int, threads: int, want, tables: int = 64) -> dict[str, dict]:
    """driver が games を打ち、選ばれた場面ごとに want(id, 行, 合法手, driver の手, 確率) が返した候補を分岐させる。
    返り値：場面の ID → {"acts": 分岐した行動の番号, "val": 行動 × 繰り返し, "win", "deal_in"}（候補なしの場面は入らない）"""
    e = cfg.env
    env = mj_py.VecEnv(rules=e.rules, num_tables=min(tables, len(games)), seed=e.seed, threads=threads, reward=e.reward, max_events=e.max_events,
                       overrides=e.overrides(), schedule=[(g, mj_py.game_seed(seed, g), [False] * N) for g in games])
    out: dict[str, dict] = {}
    sid: dict[int, tuple] = {}
    b = env.observe()
    while not env.is_done and len(b["decision_id"]):
        probs, _ = policy(driver, b)
        acts = probs.argmax(1).astype(np.int64)
        for i in range(len(acts)):
            par = int(b["branch_of"][i])
            if par >= 0:
                # 乱数は場面の ID・繰り返し・局・出来事・席から（判断の番号 decision_id は使わない：後から打ち足しても同じ乱数）
                acts[i] = sample_crn(probs[i], crn_uniform(seed, *sid[par][0], int(b["branch_rep"][i]), int(b["kyoku_idx"][i]), int(b["event_idx"][i]),
                                                           int(b["seat"][i])))
                continue
            legal = np.nonzero(b["mask"][i])[0]
            key = (int(b["game_id"][i]), int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i]))
            if len(legal) < 2 or not picked(seed, key, frac):
                continue
            c = want(scene_id(key), {k: v[i : i + 1] for k, v in b.items() if isinstance(v, np.ndarray) and len(v) == len(acts)}, legal, int(acts[i]), probs[i])
            if not c:
                continue
            did = int(b["decision_id"][i])
            env.branch(did, c, reps, int(crn_uniform(seed, *key, 777) * 2**62))
            sid[did] = (key, Preset(tuple(float(x) for x in b["reward_rank_points"][i]), float(b["reward_coef"][i]), int(b["reward_base"][i])))
            out[scene_id(key)] = {"acts": c, "val": [[None] * reps for _ in c], "win": [[0] * reps for _ in c], "deal_in": [[0] * reps for _ in c]}
        b = env.step(b["decision_id"], acts)
        for f in b["finished"]:
            if f.get("branch") is None:
                continue
            par, seat, cand, rep = f["branch"]
            key, preset = sid[int(par)]
            r = out[scene_id(key)]
            assert seat == key[3]
            rec = f.get("kyoku_end")
            r["val"][cand][rep] = branch_value(f, seat, preset, ranker, N)[0]
            r["win"][cand][rep] = int(rec is not None and seat in rec["winners"])
            r["deal_in"][cand][rep] = int(rec is not None and bool(rec["dealt_in"][seat]))
    assert all(v is not None for r in out.values() for row in r["val"] for v in row), "終わっていない枝がある"
    return out


def blocks(games: int, size: int) -> list[range]:
    return [range(s, min(s + size, games)) for s in range(0, games, size)]


def write(p: Path, obj) -> None:
    t = p.with_suffix(".tmp")
    t.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")
    t.replace(p)


def build(a) -> None:
    import torch

    from ..stream_gen import load_ranker

    torch.set_num_threads(a.threads)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    meta = {"run": a.run, "ckpt": a.ckpt, "seed": a.seed, "games": a.games, "frac": a.frac, "reps": a.reps, "block": a.block}
    mp = out / "set.json"
    if mp.exists():
        assert json.loads(mp.read_text(encoding="utf-8")) == meta, "同じフォルダに別の設定の場面がある"
    write(mp, meta)
    cfg, model, _, _ = load(Path(a.run), Path(a.ckpt))
    ranker = load_ranker(Path(a.ckpt), cfg, N)
    for bi, gs in enumerate(blocks(a.games, a.block)):
        p = out / f"scenes_{bi:04d}.json"
        if p.exists() or bi % a.shards != a.shard:
            continue
        t0, info = time.time(), {}

        def want(sid, row, legal, act, pr):
            c = candidates(pr, legal, act, crn_uniform(a.seed, *(int(x) for x in sid.split("-")), 99))
            info[sid] = {"kind": kind_of(row["mask"][0]), "driver": act, "legal": [int(x) for x in legal], "p": [round(float(pr[x]), 8) for x in legal],
                         "start_scores": [int(x) for x in row["kyoku_start_scores"][0][:N]], "start_info": [int(x) for x in row["kyoku_start_info"][0]]}
            return c

        r = play(model, cfg, ranker, gs, a.seed, a.frac, a.reps, a.env_threads, want)
        write(p, {k: {**info[k], **r[k]} for k in r})
        print(f"block {bi} scenes {len(r)} {time.time() - t0:.0f}s", flush=True)


def scenes(d: Path) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for p in sorted(d.glob("scenes_*.json")):
        s = json.loads(p.read_text(encoding="utf-8"))
        assert not out.keys() & s.keys()
        out |= s
    return out


def choose(a) -> None:
    import torch

    from ..stream_gen import load_ranker

    torch.set_num_threads(a.threads)
    d = Path(a.set)
    meta = json.loads((d / "set.json").read_text(encoding="utf-8"))
    cfg, driver, _, _ = load(Path(meta["run"]), Path(meta["ckpt"]))
    ranker = load_ranker(Path(meta["ckpt"]), cfg, N)
    _, model, upd, _ = load(Path(a.run), Path(a.ckpt))
    for bi, gs in enumerate(blocks(meta["games"], meta["block"])):
        p, sp = d / f"choice_{a.name}_{bi:04d}.json", d / f"scenes_{bi:04d}.json"
        if p.exists() or not sp.exists():
            continue
        base, got = json.loads(sp.read_text(encoding="utf-8")), {}

        def want(sid, row, legal, act, pr):
            s = base[sid]
            assert act == s["driver"] and [int(x) for x in legal] == s["legal"], f"場面 {sid} が作ったときと違う"
            q = policy(model, row)[0][0]
            m = int(q.argmax())
            got[sid] = {"act": m, "p": [round(float(q[x]), 8) for x in legal]}
            return [] if m in s["acts"] else [m]

        ext = play(driver, cfg, ranker, gs, meta["seed"], meta["frac"], meta["reps"], a.env_threads, want)
        assert got.keys() == base.keys(), "場面の組が作ったときと違う"
        write(p, {k: {**v, **({"extra": ext[k]} if k in ext else {})} for k, v in got.items()})
        print(f"{a.name} u{upd} block {bi} scenes {len(got)} extra {len(ext)}", flush=True)


def cross_regret(val: np.ndarray, i: int) -> float:
    """行動 i の後悔（交差）：繰り返しの半分で一番良い行動を選び、もう半分で差を測る（両方向の平均）"""
    h = [val[:, ::2].mean(1), val[:, 1::2].mean(1)]
    return float(np.mean([h[1 - k][int(np.argmax(h[k]))] - h[1 - k][i] for k in (0, 1)]))


def summarize(base: dict[str, dict], choice: dict[str, dict] | None) -> dict:
    """choice がなければ driver 自身の後悔"""
    rows = []
    for k, s in base.items():
        acts, val = list(s["acts"]), np.array(s["val"], float)
        m = s["driver"]
        if choice is not None:
            c = choice[k]
            m = c["act"]
            if "extra" in c:
                acts += c["extra"]["acts"]
                val = np.concatenate([val, np.array(c["extra"]["val"], float)])
        i, j = acts.index(m), acts.index(s["driver"])
        rows.append((s["kind"], cross_regret(val, i), float(val[i].mean() - val[j].mean()), m == s["driver"]))
    out = {}
    for kd in ["all", *sorted({r[0] for r in rows})]:
        z = [r for r in rows if kd in ("all", r[0])]
        out[kd] = {"n": len(z), "regret": mean_ci([r[1] for r in z])[:3], "gain": mean_ci([r[2] for r in z])[:3],
                   "same_as_driver": round(float(np.mean([r[3] for r in z])), 4)}
    return out


def summary(a) -> None:
    d = Path(a.set)
    base = scenes(d)
    print(json.dumps({"driver": summarize(base, None)}, ensure_ascii=False, indent=1))
    for n in [x for x in a.names.split(",") if x]:
        ch: dict[str, dict] = {}
        for p in sorted(d.glob(f"choice_{n}_[0-9][0-9][0-9][0-9].json")):
            ch |= json.loads(p.read_text(encoding="utf-8"))
        assert ch.keys() == base.keys(), f"{n}：場面の組がそろっていない"
        print(json.dumps({n: summarize(base, ch)}, ensure_ascii=False, indent=1))


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    b.add_argument("--run", required=True)
    b.add_argument("--ckpt", required=True)
    b.add_argument("--out", required=True)
    b.add_argument("--seed", type=int, default=20261301)
    b.add_argument("--games", type=int, default=320)
    b.add_argument("--frac", type=float, default=0.02)
    b.add_argument("--reps", type=int, default=32)
    b.add_argument("--block", type=int, default=16)
    # 何本かに分けて並べて作るとき（区画の番号を shards で割った余りが shard のものだけ。結果は分け方によらない）
    b.add_argument("--shards", type=int, default=1)
    b.add_argument("--shard", type=int, default=0)
    c = sub.add_parser("choose")
    c.add_argument("--set", required=True)
    c.add_argument("--run", required=True)
    c.add_argument("--ckpt", required=True)
    c.add_argument("--name", required=True)
    s = sub.add_parser("summary")
    s.add_argument("--set", required=True)
    s.add_argument("--names", default="")
    for q in (b, c):
        q.add_argument("--threads", type=int, default=8)
        q.add_argument("--env-threads", type=int, default=3)
    a = ap.parse_args()
    {"build": build, "choose": choose, "summary": summary}[a.cmd](a)


if __name__ == "__main__":
    main()
