"""判断の質を局面ごとの期待値で評価する（D-107）。

uv run python -m mjrl.quality --run runs/s1a3 --model runs/s1a3/best.pt --per-kind 150 --reps 16 --out runs/quality/s1a3_u150

- 自己対戦（全員が同じモデルで抽選）の判断から、判断の種類（合法手で決める。D-106 と同じ：暗槓・加槓・大明槓・北抜き・立直・ポン・打牌・
  その他）ごとに `--per-kind` 個を抜き取る
- 候補：モデルの選択（一番確率の高い行動）、確率の上位の残り2つ、でたらめな合法手1つ、北抜き・槓の判断ではその行動も
- 候補ごとに、局面を複製して見えていない牌を混ぜ直し（D-093）、局の終わりまで `--reps` 回打つ（mj-py の `VecEnv.branch`。GPU でまとめて推論）
- モデルの選択とほかの候補の組ごとに、繰り返しを半分に分け、片方の差（ほか − モデル、①-b の報酬）の大きさで区切り
  （|差| < 0.02、0.02〜0.05、0.05〜0.1、0.1 以上）、もう片方で「モデルの選択の方が良かった（期待値の高い方を選んだ）」かを数える
  （同じ半分で区切りと正否を決めると、ぶれで差が大きく見えた組ほど正否が決まって見える偏りが出るため）。両方向の平均
- 期待値の判断が育っていれば、差が大きい区切りほど「モデルの選択の方が良い」割合が上がる
- `--examples` に作業 16 の例のディレクトリを渡すと、その局面の候補ごとの待ちと、見えている牌から数えた残り・山に実際に残っていた枚数
  （`VecEnv.wait_detail`）を並べる
"""

from __future__ import annotations

import argparse
import json
import time
from collections import defaultdict
from pathlib import Path

import mj_py
import numpy as np
import torch

from . import cpu_threads
from .config import from_dict
from .diagnose import load_any
from .model import dims_of, x_env_kw
from .recheck_train import STRATA, crn_u, sample_with, strata_tables, stratum_of
from .rollout import TENSOR_KEYS, forward, to_device

BUCKETS = (0.02, 0.05, 0.1)
BUCKET_NAMES = ("<0.02", "0.02-0.05", "0.05-0.1", ">=0.1")


def policy_probs(model, b, dev, chunk: int = 512) -> np.ndarray:
    """方策の確率（学習と並べて動かすので、GPU のメモリを抑えるため chunk 行ずつ）"""
    out = []
    n = len(b["decision_id"])
    for s0 in range(0, n, chunk):
        sub = {k: b[k][s0 : s0 + chunk] for k in TENSOR_KEYS if k in b}
        t = to_device(sub, TENSOR_KEYS, dev)
        with torch.no_grad():
            # モデルの forward をそのまま使う（候補ごとの項・D-100 の項を含む）
            logits = forward(model, t, False, critic=False).logits.float()
            out.append(torch.softmax(logits, -1).cpu().numpy())
    return np.concatenate(out) if out else np.zeros((0, 325), np.float32)


def kita_category(b: dict, i: int, legal: np.ndarray, names: list[str], head: np.ndarray, tile: np.ndarray, dc: int, so: int) -> str:
    """北抜きができる判断の局面（mjrl.recheck kitakan と同じ分け方）：立直中・聴牌（北を切ると聴牌）・聴牌でない"""
    if b["policy"][i, so + 3] > 0.5:
        return "riichi"
    nslot = [int(tile[j]) for j in legal if head[j] == "dahai" and tile[j] >= 0 and names[j].split(":")[1] == "N"]
    csh = np.rint(b["policy"][i, dc + 37 : dc + 74] * 8.0 - 1.0)
    return "tenpai" if nslot and csh[nslot[0]] == 0 else "not_tenpai"


def collect(model, cfg, games: int, seed: int, per_kind: int, reps: int, dev, rng,
            kinds: tuple[str, ...] | None = None, kita_skip: dict | None = None) -> tuple[list[dict], dict]:
    """kinds を渡すと、その種類の判断だけ抜き取る。kita_skip（dict）を渡すと、北抜きができる判断の局面ごとの数と見送った数を足す（D-124）"""
    e = cfg.env
    n = 3 if "sanma" in e.rules else 4
    sched = [(i, mj_py.game_seed(seed, i), [False] * n) for i in range(games)]
    env = mj_py.VecEnv(rules=e.rules, num_tables=min(256, games), seed=seed, threads=cpu_threads.env_threads(), reward=e.reward,
                       max_events=e.max_events, overrides=e.overrides(), schedule=sched, **x_env_kw(cfg, model))
    from .model import action_names_for

    # 行動の数は卓から（325、広い卓は 370。CURRICULUM_V2 §17.2）
    na = getattr(env, "num_actions", 325)
    names = action_names_for(na)
    head = np.array([x.split(":")[0] for x in names])
    tables = strata_tables(na)
    want = np.array([kinds is None or s in kinds for s in STRATA])
    if kita_skip is not None:
        from .stats import dahai_tiles

        tile = dahai_tiles(names)
        off = {nm: o for nm, o, _ in env.policy_layout}
        dc, so = off["discard_candidates"], off["seats"]
        kita = names.index("kita")
    taken = np.zeros(len(STRATA), np.int64)
    seen = np.zeros(len(STRATA), np.int64)
    decisions: dict[int, dict] = {}
    results = defaultdict(dict)  # 判断 → {(候補, 繰り返し): 報酬}
    b = env.observe()
    while not env.is_done:
        p = policy_probs(model, b, dev)
        isb = b["branch_of"] >= 0
        actions = np.zeros(len(isb), np.int64)
        nbi, bi = np.nonzero(~isb)[0], np.nonzero(isb)[0]
        if len(nbi):
            actions[nbi] = sample_with(p[nbi], rng.random(len(nbi)))
        if len(bi):
            actions[bi] = sample_with(p[bi], crn_u(b["branch_of"][bi], b["branch_rep"][bi], b["kyoku_idx"][bi], b["event_idx"][bi], b["seat"][bi]))
        if len(nbi):
            mask = b["mask"][nbi]
            multi = mask.sum(1) >= 2
            kind = stratum_of(mask, tables)
            np.add.at(seen, kind[multi], 1)
            if kita_skip is not None:
                for j in np.nonzero(mask[:, kita])[0]:
                    i = nbi[j]
                    c = kita_skip.setdefault(kita_category(b, i, np.nonzero(mask[j])[0], names, head, tile, dc, so), {"opportunities": 0, "skipped": 0})
                    c["opportunities"] += 1
                    c["skipped"] += int(actions[i] != kita)
            for j in np.nonzero(multi)[0]:
                k = kind[j]
                if not want[k]:
                    continue
                # まれな種類は全部、多い種類は少しずつ（局の数に対して偏らないよう、でたらめに）
                if taken[k] >= per_kind or rng.random() > (1.0 if k < STRATA.index("pon") else 0.02):
                    continue
                i = nbi[j]
                legal = np.nonzero(mask[j])[0]
                greedy = int(legal[np.argmax(p[i][legal])])
                order = legal[np.argsort(-p[i][legal])]
                cands = [greedy] + [int(x) for x in order if int(x) != greedy][:2]
                special = [int(x) for x in legal if head[x] in ("kita", "ankan", "kakan", "daiminkan") and int(x) not in cands]
                cands += special[:1]
                rest = [int(x) for x in legal if int(x) not in cands]
                if rest:
                    cands.append(int(rng.choice(rest)))
                did = int(b["decision_id"][i])
                detail = {int(a): (int(w), int(v), int(lv), int(dd)) for a, w, v, lv, dd in env.wait_detail(did)}
                env.branch(did, cands, reps, int(rng.integers(1 << 62)))
                decisions[did] = {"kind": STRATA[k], "seat": int(b["seat"][i]), "cands": cands, "names": [names[c] for c in cands],
                                  "p": [float(p[i][c]) for c in cands], "detail": {names[a]: v for a, v in detail.items() if a in cands}}
                taken[k] += 1
        b = env.step(b["decision_id"], actions)
        for f in b["finished"]:
            if f.get("branch") is None:
                continue
            parent, seat, cand, rep = f["branch"]
            d = f["stats"]["score_delta"][seat]
            results[int(parent)][(int(cand), int(rep))] = float(np.sign(d) * np.log1p(abs(d) / 10000.0))
    out = []
    for did, dec in decisions.items():
        r = results[did]
        vals = np.array([[r[(c, k)] for k in range(reps)] for c in range(len(dec["cands"]))])
        out.append(dec | {"vals": vals})
    return out, {"seen": dict(zip(STRATA, seen.tolist())), "taken": dict(zip(STRATA, taken.tolist()))}


def bucket(x: float) -> int:
    return int(np.searchsorted(BUCKETS, abs(x), side="right"))


def summarize(decs: list[dict], reps: int) -> dict:
    h = reps // 2
    acc = defaultdict(lambda: np.zeros((len(BUCKET_NAMES), 2)))  # 種類 → 区切り × (数, モデルの選択の方が良かった数)
    for d in decs:
        v = d["vals"]
        for c in range(1, len(d["cands"])):
            for sel, ev in ((slice(0, h), slice(h, reps)), (slice(h, reps), slice(0, h))):
                gap = v[c, sel].mean() - v[0, sel].mean()
                ok = v[0, ev].mean() >= v[c, ev].mean()
                b_ = bucket(gap)
                for k in (d["kind"], "all"):
                    acc[k][b_, 0] += 0.5
                    acc[k][b_, 1] += 0.5 * ok
    return {k: {BUCKET_NAMES[i]: {"pairs": float(a[i, 0]), "model_better": float(a[i, 1] / a[i, 0]) if a[i, 0] else None}
                for i in range(len(BUCKET_NAMES))} for k, a in sorted(acc.items())}


def examples_table(model, cfg, ex_dir: Path, dev) -> list[dict]:
    """作業 16 の例の局面を複製し、候補ごとの待ち・見えている牌から数えた残り・山に実際に残っていた枚数とモデルの選択を並べる"""
    names = mj_py.action_names()
    ids = {nm: i for i, nm in enumerate(names)}
    out = []
    for rj in sorted(ex_dir.glob("*.regret.json")):
        stem = rj.name[: -len(".regret.json")]
        info = json.loads(rj.read_text(encoding="utf-8"))
        gid_str = stem.split("_mjpy-")[1].split("_k")[0]  # 913001-1364
        seed_, g = (int(x) for x in gid_str.split("-"))
        ann = [json.loads(x) for x in (ex_dir / f"{stem}.annot.jsonl").read_text(encoding="utf-8").splitlines()]
        act = {(a["kyoku_idx"], a["event_idx"], a["seat"]): ids[a["decision"]] for a in ann}
        target = (info["kyoku_idx"], info["event_idx"], info["seat"])
        e = cfg.env
        env = mj_py.VecEnv(rules=e.rules, num_tables=1, seed=seed_, threads=1, reward=e.reward, max_events=e.max_events,
                           overrides=e.overrides(), schedule=[(g, mj_py.game_seed(seed_, g), [False, False, False])], **x_env_kw(cfg))
        b = env.observe()
        found = None
        while not env.is_done and found is None:
            keys = [(int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i])) for i in range(len(b["decision_id"]))]
            if target in keys:
                found = int(b["decision_id"][keys.index(target)])
                break
            b = env.step(b["decision_id"], np.array([act[k] for k in keys], np.int64))
        if found is None:
            out.append({"example": stem, "error": "position not reached"})
            continue
        det = {names[a]: {"waits": [names_of_kind(x) for x in range(34) if w & (1 << x)], "visible_remaining": v, "wall_live": lv, "wall_dead": dd}
               for a, w, v, lv, dd in env.wait_detail(found)}
        p = policy_probs(model, b, dev)[keys.index(target)]
        out.append({"example": stem, "kind": info["kind"], "model_choice": names[int(np.argmax(p))],
                    "candidates": [{"action": c["action"], "p": c["p"], "mean_reward_1b": c["mean_reward_1b"], **det.get(c["action"], {})}
                                   for c in info["candidates"]]})
    return out


def names_of_kind(k: int) -> str:
    honors = ("E", "S", "W", "N", "P", "F", "C")
    if k >= 27:
        return honors[k - 27]
    return f"{k % 9 + 1}{'mps'[k // 9]}"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--games", type=int, default=6000)
    ap.add_argument("--per-kind", type=int, default=150)
    ap.add_argument("--reps", type=int, default=16)
    ap.add_argument("--seed", type=int, default=107_001)
    ap.add_argument("--examples", default="", help="作業 16 の例のディレクトリ（kitakan の examples）")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    cfg = from_dict(json.loads((Path(a.run) / "config.json").read_text(encoding="utf-8")))
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    model, upd = load_any(Path(a.model), cfg, dims_of(probe))
    model.to(dev).eval()
    rng = np.random.default_rng(a.seed)
    t0 = time.time()
    decs, counts = collect(model, cfg, a.games, a.seed, a.per_kind, a.reps, dev, rng)
    res = {"model": a.model, "update": upd, "games": a.games, "reps": a.reps, "per_kind": a.per_kind, "counts": counts,
           "seconds": time.time() - t0, "quality": summarize(decs, a.reps),
           "note": "モデルの選択（一番確率の高い行動）とほかの候補の組ごと。区切りは半分の繰り返しでの差（①-b の報酬）、正否は残りの半分。"
                   "種類ごとの平均は、このモデルが出会った局面の平均"}
    if a.examples:
        res["examples"] = examples_table(model, cfg, Path(a.examples), dev)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "quality.json").write_text(json.dumps(res, ensure_ascii=False, indent=1, default=float), encoding="utf-8")
    (out / "decisions.jsonl").write_text("".join(json.dumps({k: v for k, v in d.items() if k != "vals"} | {"means": d["vals"].mean(1).tolist()},
                                                             ensure_ascii=False) + "\n" for d in decs), encoding="utf-8")
    print("wrote", out / "quality.json", flush=True)


if __name__ == "__main__":
    main()
