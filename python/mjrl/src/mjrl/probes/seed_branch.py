"""役満の芽・ドラの場面で、1 手だけ変えた分岐の比べ（オーナー 2026-12-11 の懸念 2・ドラの追記。runs/s3_probe/seed_branch.py・seedbr_summary.py から移した）。

場面（自分の手番の打牌の判断。自己対戦は最大確率）は mjrl.probes.seeds の定義。
  役満の芽：keep ＝ 芽を崩さない打牌のうち方策の確率が一番高いもの、break ＝ 崩す打牌のうち一番高いもの
  ドラ：keep ＝ ドラでない打牌のうち一番高いもの、cut ＝ ドラを切る打牌のうち一番高いもの
  ドラは 2 つの手の両方が方策で --min-p 以上の場面だけ分岐させる。役満の芽は場面が少ないので --seed-min-p（既定 0）で全部（選び方の偏り：
  崩す側は方策がほとんど選ばない手を多く含む。まとめに崩す手の確率の平均を出す）
分岐：D-099（見えていない牌は繰り返しごとに並べ直す D-093）、--reps 回、共通乱数。分岐の後はいつものモデルが確率どおりに打つ。
  1 手だけ変えた比べで、何巡にもわたって芽やドラを保つ打ち方の比べではない（限界）
結果：③ の報酬（common.branch_value）、和了率、その役満での和了率、和了したときの点の移動、和了のドラの翻、放銃率

使い方（優先度を下げて）：python -m mjrl.probes.seed_branch run --run runs/s3 --ckpt runs/s3/ckpt/u0000560.pt --games 1000 --out <dir> [--device cuda]
まとめ：python -m mjrl.probes.seed_branch summary <dir>/scenes.json
"""

from __future__ import annotations

import argparse
import json
import time
from collections import defaultdict
from pathlib import Path

import mj_py
import numpy as np

from ..predict import YAKU_NAMES
from ..riichi_branch import crn_uniform, sample_crn
from ..stage3 import KState, Preset, value
from ..stream_gen import load_ranker
from .common import DAHAI, NAMES, branch_value, load, mean_ci, policy
from .seeds import dora_scene, kind_of_action, seeds_of
from ..model import x_env_kw

N = 3
YAKUMAN_LABELS = {"daisangen": ("daisangen",), "kokushi": ("kokushi", "kokushi13"), "suuankou": ("suuankou", "suuankou_tanki")}
YAKU_IDX = {nm: i for i, nm in enumerate(YAKU_NAMES)}


def run(a) -> dict:
    import torch

    torch.set_num_threads(a.threads)
    if a.device == "cuda":
        torch.cuda.set_per_process_memory_fraction(a.memory_fraction)
    cfg, model, upd, layout = load(Path(a.run), Path(a.ckpt), a.device)
    e = cfg.env
    ranker = load_ranker(Path(a.ckpt), cfg, N)
    sched = [(g, mj_py.game_seed(a.seed, g), [False] * N) for g in range(a.games)]
    env = mj_py.VecEnv(rules=e.rules, num_tables=a.tables, seed=e.seed, threads=a.threads, reward=e.reward, max_events=e.max_events,
                       overrides=e.overrides(), schedule=sched, **x_env_kw(cfg, model))
    rng = np.random.default_rng(a.seed)
    scenes: dict[int, dict] = {}
    per_kind = defaultdict(int)
    counts = defaultdict(int)
    t0 = time.time()
    b = env.observe()
    steps = 0
    while not env.is_done:
        n = len(b["decision_id"])
        if n == 0:
            break
        probs, _ = policy(model, b, a.device)
        acts = probs.argmax(1)
        br = b["branch_of"] >= 0
        for i in np.nonzero(br)[0]:
            u = crn_uniform(int(b["branch_of"][i]), int(b["branch_rep"][i]), int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i]))
            acts[i] = sample_crn(probs[i], u)
        for i in np.nonzero(~br)[0]:
            legal = b["mask"][i]
            if not (legal & DAHAI).any():
                continue
            pol = b["policy"][i]
            ev = b["events"][i][: int(b["events_len"][i])]
            cands = {}
            for name, breaking in seeds_of(pol, b["events"][i], int(b["events_len"][i]), layout).items():
                cands[name] = {int(j) for j in np.nonzero(legal & DAHAI)[0] if kind_of_action(int(j)) in breaking}
            dc = dora_scene(pol, ev, layout, legal, a.dora_max_discards)
            if dc is not None:
                cands["dora"] = dc
            dah = [int(j) for j in np.nonzero(legal & DAHAI)[0]]
            for name, alt in cands.items():
                keep_set = [j for j in dah if j not in alt]
                alt_set = [j for j in dah if j in alt]
                counts[f"{name}|scenes"] += 1
                if not keep_set or not alt_set:
                    counts[f"{name}|one_sided"] += 1
                    continue
                keep = max(keep_set, key=lambda j: probs[i][j])
                other = max(alt_set, key=lambda j: probs[i][j])
                if min(probs[i][keep], probs[i][other]) < (a.min_p if name == "dora" else a.seed_min_p):
                    counts[f"{name}|clear"] += 1
                    continue
                counts[f"{name}|close"] += int(min(probs[i][keep], probs[i][other]) >= a.min_p)
                counts[f"{name}|eligible"] += 1
                if per_kind[name] >= a.cap or int(b["decision_id"][i]) in scenes:
                    continue
                if name == "dora" and rng.random() > a.dora_prob:
                    continue
                ch = int(acts[i])
                arms = [keep, other]
                did = int(b["decision_id"][i])
                env.branch(did, arms, a.reps, int(rng.integers(1 << 62)))
                per_kind[name] += 1
                st = KState.from_row(b["kyoku_start_scores"][i], b["kyoku_start_info"][i], N)
                seat = int(b["seat"][i])
                preset = Preset(tuple(float(x) for x in b["reward_rank_points"][i]), float(b["reward_coef"][i]), int(b["reward_base"][i]))
                own = ev[ev[:, 1] == 0]
                scenes[did] = {"kind": name, "game": int(b["game_id"][i]), "kyoku_idx": int(b["kyoku_idx"][i]), "event_idx": int(b["event_idx"][i]),
                               "seat": seat, "own_discards": int((own[:, 0] == 3).sum()), "bakaze": st.bakaze, "kyoku": st.kyoku,
                               "actions": [NAMES[x] for x in arms], "p_model": [float(probs[i][x]) for x in arms],
                               "model_choice": "keep" if ch == keep else ("break" if ch == other else "other"),
                               "start_score": int(st.scores[seat]), "preset": [list(preset.rank_points), preset.coef, preset.base],
                               "v_start": float(value(ranker, [st], [seat], [preset])[0]),
                               "val": [[None] * a.reps for _ in arms], "win": [[0] * a.reps for _ in arms], "yakuman": [[0] * a.reps for _ in arms],
                               "gain": [[None] * a.reps for _ in arms], "dora_han": [[None] * a.reps for _ in arms],
                               "deal_in": [[0] * a.reps for _ in arms], "rank_after": [[None] * a.reps for _ in arms]}
                break  # 1 つの判断は 1 種類の場面だけで分岐させる
        b = env.step(b["decision_id"], acts.astype(np.int64))
        steps += 1
        for f in b["finished"]:
            if f.get("branch") is None:
                continue
            parent, seat, cand, rep = f["branch"]
            sc = scenes.get(int(parent))
            if sc is None:
                continue
            rec = f.get("kyoku_end")
            v, rk = branch_value(f, seat, Preset(tuple(sc["preset"][0]), sc["preset"][1], sc["preset"][2]), ranker, N)
            sc["val"][cand][rep] = v
            sc["rank_after"][cand][rep] = rk
            won = rec is not None and seat in rec["winners"]
            sc["win"][cand][rep] = int(won)
            sc["deal_in"][cand][rep] = int(rec is not None and bool(rec["dealt_in"][seat]))
            if won:
                sc["gain"][cand][rep] = int(rec["scores_after"][seat]) - sc["start_score"]
                sc["dora_han"][cand][rep] = int(rec["dora_han"][seat])
                lab = (f.get("yaku_label") or [None] * N)[seat]
                if lab is not None and sc["kind"] in YAKUMAN_LABELS:
                    sc["yakuman"][cand][rep] = int(any(lab[YAKU_IDX[y]] for y in YAKUMAN_LABELS[sc["kind"]]))
        if steps % 2000 == 0:
            print(f"step {steps} scenes {dict(per_kind)} {time.time() - t0:.0f}s", flush=True)
    done = [s for s in scenes.values() if all(x is not None for c in s["val"] for x in c)]
    res = {"update": upd, "ckpt": str(a.ckpt), "games": a.games, "reps": a.reps, "min_p": a.min_p, "seed_min_p": a.seed_min_p,
           "seconds": time.time() - t0, "counts": dict(sorted(counts.items())), "scenes": done}
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "scenes.json").write_text(json.dumps(res, ensure_ascii=False), encoding="utf-8")
    print("scenes", len(done), "of", len(scenes), "seconds", round(time.time() - t0), flush=True)
    return res


def per_arm(s: dict, key: str, arm: int) -> float:
    v = [x for x in s[key][arm] if x is not None]
    return float(np.mean(v)) if v else np.nan


def summarize(r: dict) -> dict:
    """種類ごと（全部・モデルが崩さなかった・崩した）に、場面ごとの繰り返しの平均の差（arm0 − arm1）の平均と 95% CI（場面で）"""
    res = {"counts": r["counts"], "seconds": round(r["seconds"])}
    for k in sorted({s["kind"] for s in r["scenes"]}):
        for sub in ("all", "model_keep", "model_break"):
            ss = [s for s in r["scenes"] if s["kind"] == k and (sub == "all" or s["model_choice"] == sub.split("_")[1])]
            if not ss:
                continue
            out = {"n": len(ss)}
            for key in ("val", "win", "yakuman", "deal_in", "gain", "dora_han"):
                a0 = np.array([per_arm(s, key, 0) for s in ss])
                a1 = np.array([per_arm(s, key, 1) for s in ss])
                out[key] = {"arm0(keep)": round(float(np.nanmean(a0)), 4) if not np.isnan(a0).all() else None,
                            "arm1(break/cut)": round(float(np.nanmean(a1)), 4) if not np.isnan(a1).all() else None,
                            "diff_ci": mean_ci(a0 - a1)}
            out["p_model_mean"] = [round(float(np.mean([s["p_model"][i] for s in ss])), 3) for i in (0, 1)]
            res[f"{k}|{sub}"] = out
    return res


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--run", required=True)
    r.add_argument("--ckpt", required=True)
    r.add_argument("--games", type=int, default=600)
    r.add_argument("--seed", type=int, default=20261215)
    r.add_argument("--reps", type=int, default=16)
    r.add_argument("--min-p", type=float, default=0.02, help="ドラの場面の、2 つの手の確率の下限")
    r.add_argument("--seed-min-p", type=float, default=0.0, help="役満の芽の場面の下限（芽の場面は少ないので既定は全部）")
    r.add_argument("--dora-prob", type=float, default=0.1, help="当てはまるドラの場面を分岐させる割合")
    r.add_argument("--dora-max-discards", type=int, default=8)
    r.add_argument("--cap", type=int, default=600, help="種類ごとの分岐の場面の上限")
    r.add_argument("--tables", type=int, default=96)
    r.add_argument("--threads", type=int, default=4)
    r.add_argument("--device", default="cpu")
    r.add_argument("--memory-fraction", type=float, default=0.08)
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
