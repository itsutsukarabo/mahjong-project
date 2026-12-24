"""D-149：予測のつじつまの検品。予測が満たすべき決まりを一覧にし、判断ごとに破れを数える（直さない。学習の仕組みに触らない）。

- `--annot <dir>...`：注釈（`*.annot.jsonl` の `predict`、D-134）と同じ名前の牌譜（全情報版）を読む。配信画面に出た値そのもの
  （注釈は待ち・所持牌を上位だけ・4 桁に丸めて書くので、それを使う決まりは (b) で見る）
- `--model <ckpt> --run <run>`：その実験の設定で自己対戦（全席同じモデル、CPU）を打ち、モデルの出力をそのまま（丸めずに）検品する。
  エンジンの本当の値（放銃の答え・他家の聴牌）も並べ、決まりの破れがある判断とない判断で予測の当たり方を比べる

盤面の事実（現物・立直・副露の数・見えていない枚数）は牌譜から数える。ID（game_id, kyoku_idx, event_idx）で判断と突き合わせる。
現物は「その相手の捨て牌（鳴かれた牌を含む）＋その相手の立直の後に誰かが切った牌」。同巡のフリテンは数えない（数えない分だけ決まりは
ゆるく、ここで数えた破れは本当の破れ）

uv run python -m mjrl.predict_audit --annot runs/s2c/samples stream/games --out runs/predict_audit/annot.json
uv run python -m mjrl.predict_audit --run runs/s2c --model runs/s2c/ckpt/u0000830.pt --games 400 --out runs/predict_audit/play.json
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import time
from collections import defaultdict
from pathlib import Path

import numpy as np

HONORS = ("E", "S", "W", "N", "P", "F", "C")
# 決まりの一覧（名前 → 説明）。値は「破れの大きさ」（0 以下なら守られている）
RULES = {
    "R1_same_tile_deal_in": "同じ牌の候補（打牌と立直・手出しとツモ切り・赤 5 と普通の 5）で放銃の確率が同じ（大きさ：最大 − 最小）",
    "R1a_dahai_vs_reach": "R1 のうち、打牌と立直の組",
    "R1b_tedashi_vs_tsumogiri": "R1 のうち、手出しとツモ切りの組",
    "R1c_red_vs_plain": "R1 のうち、赤 5 と普通の 5 の組",
    "R2_genbutsu_bound": "放銃 ≤ その牌が現物でない相手の聴牌の確率の合計（全員の現物なら放銃 0）",
    "R2z_all_genbutsu": "R2 のうち、全員の現物を切る候補（放銃は 0 のはず）",
    "R3_tenpai_bound": "放銃 ≤ 全員の聴牌の確率の合計",
    "R4_wait_le_tenpai": "相手の待ちである確率 ≤ その相手の聴牌の確率",
    "R5_riichi_tenpai": "立直している相手の聴牌の確率 = 1（大きさ：1 − 聴牌）",
    "R6_shanten_vs_tenpai": "シャンテン数の予測の 0 シャンテンの割合 = 聴牌の確率（大きさ：差の絶対値）",
    "R7_winner_ge_deal_in": "他家の誰かが和了する確率 ≥ 今この牌でロンされる確率（放銃 − 他家の和了の合計）",
    "R8a_hand_count": "相手の所持牌の期待値の合計 = 門前の枚数（大きさ：差の絶対値）",
    "R8b_hand_le_unseen": "相手の所持牌の期待値 ≤ 見えていない枚数（牌の種類ごと）",
    "R8c_wall_nonneg": "山の残り（見えていない − 他家の所持牌の合計）≥ 0（牌の種類ごと、引く前の値）",
    "R9a_winner_gains": "和了した人ごとの点数の移動：和了した人はプラス（大きさ：−自分の移動、点）",
    "R9b_sum_nonneg": "和了した人ごとの点数の移動の合計 ≥ 0（供託・立直棒が和了した人に入る分だけプラス。大きさ：−合計、点）",
    "R10_delta_decomposition": "局の点数の移動の期待値 − Σ 和了する人の確率 × 和了した人ごとの移動 が、流局の確率 × 3000 点（聴牌料 2000 ＋ 立直棒）以内",
}


# 点数で測る決まり
POINT_RULES = {"R9a_winner_gains", "R9b_sum_nonneg", "R10_delta_decomposition"}


def kind_of(tile: str) -> int:
    t = tile[:-1] if tile.endswith("r") else tile
    if t in HONORS:
        return 27 + HONORS.index(t)
    return {"m": 0, "p": 9, "s": 18}[t[1]] + int(t[0]) - 1


def parse_action(name: str) -> dict | None:
    """打牌・立直の打牌なら牌の種類・赤・立直か・ツモ切りか"""
    p = name.split(":")
    if p[0] not in ("dahai", "reach"):
        return None
    return {"kind": kind_of(p[1]), "red": p[1].endswith("r"), "reach": p[0] == "reach", "tsumogiri": p[-1] == "tsumogiri"}


def facts_by_event(events: list[dict], n: int) -> dict[tuple[int, int], dict]:
    """局ごと・イベントごとの盤面の事実（イベントを処理した後）：席ごとの現物・立直・副露の数、見えている牌（自分の手を除く全員共通の分）"""
    out = {}
    river = [set() for _ in range(n)]
    passed = [set() for _ in range(n)]
    riichi = [False] * n
    melds = [0] * n
    public = np.zeros(34, int)  # 捨て牌・鳴いた牌・北・ドラ表示牌（手牌の分は席ごとに足す）
    hands = [np.zeros(34, int) for _ in range(n)]
    for e in events:
        ki = e.get("kyoku_idx", -1)
        if ki < 0:
            continue
        t = e["type"]
        a = e.get("actor")
        if t == "kyoku_start":
            river = [set() for _ in range(n)]
            passed = [set() for _ in range(n)]
            riichi = [False] * n
            melds = [0] * n
            public = np.zeros(34, int)
            public[kind_of(e["dora_indicator"])] += 1
            hands = [np.zeros(34, int) for _ in range(n)]
            for s, h in enumerate(e["tehais"]):
                for x in h:
                    if x != "?":
                        hands[s][kind_of(x)] += 1
        elif t == "tsumo" and e["pai"] != "?":
            hands[a][kind_of(e["pai"])] += 1
        elif t == "dahai":
            k = kind_of(e["pai"])
            river[a].add(k)
            hands[a][k] -= 1
            public[k] += 1
            for s in range(n):
                if riichi[s] and s != a:
                    passed[s].add(k)
        elif t in ("pon", "chi", "daiminkan"):
            melds[a] += 1
            for x in e["consumed"]:
                hands[a][kind_of(x)] -= 1
                public[kind_of(x)] += 1
        elif t == "ankan":
            melds[a] += 1
            for x in e["consumed"]:
                if x != "?":
                    hands[a][kind_of(x)] -= 1
                    public[kind_of(x)] += 1
        elif t == "kakan":
            hands[a][kind_of(e["pai"])] -= 1
            public[kind_of(e["pai"])] += 1
        elif t == "kita":
            hands[a][kind_of(e["pai"])] -= 1
            public[kind_of(e["pai"])] += 1
        elif t == "reach_accepted":
            riichi[a] = True
        elif t == "dora":
            public[kind_of(e["dora_indicator"])] += 1
        out[(ki, e["event_idx"])] = {"genbutsu": [river[s] | passed[s] for s in range(n)], "riichi": list(riichi), "melds": list(melds),
                                     "public": public.copy(), "hands": [h.copy() for h in hands]}
    return out


class Tally:
    def __init__(self):
        self.v: dict[str, list[float]] = defaultdict(list)

    def add(self, rule: str, size: float) -> None:
        self.v[rule].append(float(size))

    def table(self, tol: float, tol_points: float) -> dict:
        """tol：確率・枚数の決まりの許す誤差、tol_points：点数の決まり（R9・R10）の許す誤差（点）"""
        out = {}
        for r in RULES:
            t_ = tol_points if r in POINT_RULES else tol
            x = np.array(self.v.get(r, []))
            if len(x) == 0:
                out[r] = {"checked": 0}
                continue
            bad = x[x > t_]
            row = {"checked": int(len(x)), "violated": int(len(bad)), "share": round(float(len(bad) / len(x)), 4)}
            if len(bad):
                q = np.quantile(bad, [0.5, 0.9, 0.99])
                row |= {"size_p50": round(float(q[0]), 4), "size_p90": round(float(q[1]), 4), "size_p99": round(float(q[2]), 4),
                        "size_max": round(float(bad.max()), 4)}
            out[r] = row
        return out


def check(rec: dict, tally: Tally, flags: dict | None = None) -> None:
    """1 つの判断の検品。rec：seat・n・cands（name・deal_in・winner・delta・dgw）・reads（相対の席 → tenpai・shanten・waits・hand）・
    facts（facts_by_event の 1 つ）・unseen（判断した席から見えていない枚数。なければ None）。flags に候補ごとの破れを返す"""
    n, seat, f = rec["n"], rec["seat"], rec["facts"]
    rel = {o: (seat + o) % n for o in range(1, n)}
    tp = {o: rec["reads"][o]["tenpai"] for o in rec["reads"]}
    # 候補ごと
    groups: dict[int, list] = defaultdict(list)
    for c in rec["cands"]:
        pa = parse_action(c["name"])
        if pa is None or c.get("deal_in") is None:
            continue
        groups[pa["kind"]].append((pa, c["deal_in"]))
        k, di = pa["kind"], c["deal_in"]
        unsafe = [o for o in rel if k not in f["genbutsu"][rel[o]]]
        v2 = di - sum(tp[o] for o in unsafe)
        tally.add("R2_genbutsu_bound", v2)
        if not unsafe:
            tally.add("R2z_all_genbutsu", di)
        tally.add("R3_tenpai_bound", di - sum(tp.values()))
        if c.get("winner") is not None:
            tally.add("R7_winner_ge_deal_in", di - sum(c["winner"][1:n]))
        if flags is not None:
            flags[c["name"]] = {"R2": v2, "all_genbutsu": not unsafe}
    for k, g in groups.items():
        if len(g) < 2:
            continue
        ds = [d for _, d in g]
        tally.add("R1_same_tile_deal_in", max(ds) - min(ds))
        for name, key in (("R1a_dahai_vs_reach", "reach"), ("R1b_tedashi_vs_tsumogiri", "tsumogiri"), ("R1c_red_vs_plain", "red")):
            for p1, d1 in g:
                for p2, d2 in g:
                    if p1[key] and not p2[key] and all(p1[x] == p2[x] for x in ("reach", "tsumogiri", "red") if x != key):
                        tally.add(name, abs(d1 - d2))
    # 切る前の読み
    for o, r in rec["reads"].items():
        s = rel[o]
        if f["riichi"][s]:
            tally.add("R5_riichi_tenpai", 1.0 - r["tenpai"])
        if r.get("shanten") is not None:
            tally.add("R6_shanten_vs_tenpai", abs(r["shanten"][1] - r["tenpai"]))
        if r.get("waits") is not None:
            tally.add("R4_wait_le_tenpai", float(np.max(r["waits"])) - r["tenpai"])
        if r.get("hand") is not None:
            conc = 13 - 3 * f["melds"][s]
            tally.add("R8a_hand_count", abs(float(np.sum(r["hand"])) - conc))
            if rec.get("unseen") is not None:
                tally.add("R8b_hand_le_unseen", float(np.max(r["hand"] - rec["unseen"])))
    if rec.get("unseen") is not None and all(r.get("hand") is not None for r in rec["reads"].values()):
        tot = sum(r["hand"] for r in rec["reads"].values())
        tally.add("R8c_wall_nonneg", float(np.max(tot - rec["unseen"])))
    for c in rec["cands"]:
        if c.get("dgw") is None:
            continue
        dgw = np.array(c["dgw"], float)
        for w in range(n):
            tally.add("R9a_winner_gains", -dgw[w, w])
            tally.add("R9b_sum_nonneg", -dgw[w].sum())
        if c.get("delta") is not None:
            p = np.array(c["winner"], float)
            resid = np.array(c["delta"], float) - (p[:n, None] * dgw).sum(0)
            tally.add("R10_delta_decomposition", float(np.max(np.abs(resid)) - p[n] * 3000.0))


def audit_annotations(dirs: list[str], limit: int) -> dict:
    tally = Tally()
    files = []
    for d in dirs:
        files += sorted(glob.glob(os.path.join(d, "**", "*.annot.jsonl"), recursive=True))
    files = files[-limit:] if limit else files
    stats = defaultdict(int)
    for ap in files:
        lp = ap.replace(".annot.", ".mjlog.")
        if not os.path.exists(lp):
            continue
        events = [json.loads(x) for x in open(lp, encoding="utf-8")]
        if events[0].get("visibility") != "full":
            continue
        n = len(events[0]["players"])
        gid = events[0]["game_id"]
        facts = facts_by_event(events, n)
        stats["games"] += 1
        for line in open(ap, encoding="utf-8"):
            a = json.loads(line)
            pr = a.get("predict")
            if not pr or "candidates" not in pr or a["game_id"] != gid:
                continue
            f = facts.get((a["kyoku_idx"], a["event_idx"]))
            if f is None:
                stats["no_facts"] += 1
                continue
            reads = {r["seat_rel"]: {"tenpai": r["tenpai"], "shanten": r.get("shanten")} for r in pr.get("reads", [])}
            if len(reads) != n - 1:
                continue
            cands = [{"name": c["action"], "deal_in": c.get("deal_in"), "winner": c.get("winner"), "delta": c.get("delta"),
                      "dgw": c.get("delta_given_winner")} for c in pr["candidates"]]
            check({"n": n, "seat": a["seat"], "cands": cands, "reads": reads, "facts": f}, tally)
            stats["decisions"] += 1
    return {"source": dirs, "stats": dict(stats), "strict": tally.table(1e-4, 1.0), "loose": tally.table(0.01, 100.0)}


def audit_play(run: Path, ckpt: Path, games: int, seed: int, threads: int, mode: str) -> dict:
    import mj_py
    import torch

    from .config import from_dict
    from .diagnose import load_any
    from .model import dims_of

    torch.set_num_threads(threads)
    cfg = from_dict(json.loads((run / "config.json").read_text(encoding="utf-8")))
    e = cfg.env
    probe = mj_py.VecEnv(rules=e.rules, num_tables=1, seed=0, reward=e.reward, overrides=e.overrides())
    model, upd = load_any(ckpt, cfg, dims_of(probe))
    model.eval()
    return {"run": str(run), "model": f"{cfg.name}@u{upd}"} | audit_model(model, cfg, games, seed, torch.device("cpu"), mode)


def audit_model(model, cfg, games: int, seed: int, dev, mode: str) -> dict:
    """D-156：モデルを受け取って検品する（評価のプロセスから、その装置で）"""
    import mj_py
    import torch

    from .learned_audit import LearnedTally
    from .model import AUX_HAND, AUX_TENPAI, AUX_WAITS
    from .predict import POLICY_TILES_VISIBLE
    from .model import x_env_kw
    from .rollout import TENSOR_KEYS, forward, to_device

    e = cfg.env
    n = 3 if "sanma" in e.rules else 4
    was_training = model.training
    model.eval()
    names = mj_py.action_names()
    sched = [(i, mj_py.game_seed(seed, i), [False] * n) for i in range(games)]
    env = mj_py.VecEnv(rules=e.rules, num_tables=min(64, games), seed=seed, threads=1, reward=e.reward, max_events=e.max_events,
                       overrides=e.overrides(), schedule=sched, record_logs=True, **x_env_kw(cfg, model))
    rng = np.random.default_rng(seed)
    pending: dict[int, list] = defaultdict(list)
    tally = Tally()
    card = defaultdict(lambda: [0, 0.0, 0.0])  # 区分 → [組の数, 予測の合計, 答えの合計]
    brier = defaultdict(lambda: [0, 0.0])
    stats = defaultdict(int)
    # 学びでしか守れない決まり（learned_audit）：案 1 のモデルだけ
    learned = LearnedTally(n) if getattr(model, "predict2", None) is not None else None
    t0 = time.time()
    b = env.observe()
    while not env.is_done:
        nrow = len(b["decision_id"])
        t = to_device(b, TENSOR_KEYS, dev)
        with torch.no_grad():
            out = forward(model, t, False, critic=False)
        out_ = out
        pr = torch.softmax(out.logits.float(), -1).cpu().numpy()
        acts = pr.argmax(1) if mode == "greedy" else np.array([rng.choice(len(p), p=p / p.sum()) for p in pr])
        pd = out.pred
        rows, aa = pd["rows"].cpu().numpy(), pd["acts"].cpu().numpy()
        di = torch.sigmoid(pd["b"]["deal_in"].float()).cpu().numpy()
        wn = torch.softmax(pd["b"]["winner"].float(), -1).cpu().numpy()
        dl = pd["b"]["delta"].float().cpu().numpy() * pd.get("delta_scale", 10000.0)
        dg = pd["b"]["delta_given_winner"].float().cpu().numpy() * pd.get("delta_scale", 10000.0)
        k = n - 1
        sh = torch.softmax(out_.shanten[:, :k].float(), -1).cpu().numpy()
        tp = torch.sigmoid(out_.tenpai[:, :k].float()).cpu().numpy()
        wt = torch.sigmoid(out_.waits[:, :k].float()).cpu().numpy()
        he = out_.hand_exp[:, :k].float().cpu().numpy()
        vis = np.round(b["policy"][:, POLICY_TILES_VISIBLE : POLICY_TILES_VISIBLE + 34] * 4.0)
        if learned is not None:
            an = {key: pd["a"][key].float().cpu().numpy() for key in ("waits", "p_ron", "hand_exp", "yaku")}
            for i in range(nrow):
                js = np.nonzero(rows == i)[0]
                ch = np.nonzero(aa[js] == acts[i])[0]
                dks = sorted({pa["kind"] for pa in (parse_action(names[aa[j]]) for j in js) if pa})
                learned.add(b, i, {key: v[i] for key, v in an.items()}, wn[js[ch[0]]] if len(ch) else None, dks,
                            {"hand": AUX_HAND, "waits": AUX_WAITS}, POLICY_TILES_VISIBLE)
                if e.length != "single" and "kyoku_start_info" in b:
                    # L6（2026-12-11）：着順を意識した判断（半荘だけ）
                    info = b["kyoku_start_info"][i]
                    start = (tuple(int(x) for x in b["kyoku_start_scores"][i][:n]), int(info[0]), int(info[1]), int(info[2]), int(info[3]), int(info[4]))
                    cl = [{"name": names[aa[j]], "p": float(pr[i, aa[j]]), "dgw": dg[j], "deal_in": float(di[j]) if parse_action(names[aa[j]]) else None}
                          for j in js]
                    learned.add_rank(start, int(b["seat"][i]), cl, names[int(acts[i])], bool((b["opp_facts"][i][:, 34] > 0.5).any()), e.rules, e.overrides())
        for i in range(nrow):
            js = np.nonzero(rows == i)[0]
            cands = []
            for j in js:
                name = names[aa[j]]
                pa = parse_action(name)
                cands.append({"name": name, "deal_in": float(di[j]) if pa else None, "winner": wn[j].tolist(), "delta": dl[j].tolist(),
                              "dgw": dg[j].tolist(), "label": float(b["label_deal_in"][i, pa["kind"]]) if pa else None})
            reads = {o + 1: {"tenpai": float(tp[i, o]), "shanten": sh[i, o].tolist(), "waits": wt[i, o], "hand": he[i, o]} for o in range(k)}
            truth_tp = b["aux"][i, AUX_TENPAI][:k]
            pending[int(b["game_id"][i])].append({"n": n, "seat": int(b["seat"][i]), "kyoku_idx": int(b["kyoku_idx"][i]),
                                                  "event_idx": int(b["event_idx"][i]), "cands": cands, "reads": reads,
                                                  "unseen": np.clip(4 - vis[i], 0, 4), "truth_tenpai": truth_tp})
        b = env.step(b["decision_id"], acts.astype(np.int64))
        for fin in b["finished"]:
            events = [json.loads(x) for x in fin["log_jsonl"].splitlines()]
            facts = facts_by_event(events, n)
            for rec in pending.pop(int(fin["game_id"])):
                rec["facts"] = facts[(rec["kyoku_idx"], rec["event_idx"])]
                flags: dict = {}
                check(rec, tally, flags)
                stats["decisions"] += 1
                for o in rec["reads"]:
                    y = float(rec["truth_tenpai"][o - 1])
                    p = rec["reads"][o]["tenpai"]
                    brier["tenpai"][0] += 1
                    brier["tenpai"][1] += (p - y) ** 2
                for c in rec["cands"]:
                    if c["deal_in"] is None:
                        continue
                    fl = flags.get(c["name"], {})
                    keys = ["deal_in/R2_violated" if fl.get("R2", 0.0) > 0.01 else "deal_in/R2_ok"]
                    if fl.get("all_genbutsu"):
                        keys.append("deal_in/all_genbutsu")
                    for key in keys:
                        card[key][0] += 1
                        card[key][1] += c["deal_in"]
                        card[key][2] += c["label"]
                        brier[key][0] += 1
                        brier[key][1] += (c["deal_in"] - c["label"]) ** 2
                    stats["pairs"] += 1
            stats["games"] += 1
    model.train(was_training)
    return {"games": games, "mode": mode, "seconds": round(time.time() - t0, 1),
            "stats": dict(stats), "strict": tally.table(1e-4, 1.0), "loose": tally.table(0.01, 100.0),
            "card": {k: {"pairs": v[0], "mean_pred": round(v[1] / max(v[0], 1), 4), "mean_label": round(v[2] / max(v[0], 1), 4),
                         "brier": round(brier[k][1] / max(brier[k][0], 1), 5)} for k, v in card.items()},
            "tenpai_brier": round(brier["tenpai"][1] / max(brier["tenpai"][0], 1), 5),
            "learned": learned.table() if learned is not None else {}}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--annot", nargs="*", default=[])
    ap.add_argument("--limit", type=int, default=0, help="注釈のファイルの数の上限（新しい方から）")
    ap.add_argument("--run")
    ap.add_argument("--model")
    ap.add_argument("--games", type=int, default=300)
    ap.add_argument("--seed", type=int, default=149)
    ap.add_argument("--mode", default="sample", choices=["sample", "greedy"])
    ap.add_argument("--threads", type=int, default=4)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    res = {"rules": RULES}
    if a.annot:
        res["annot"] = audit_annotations(a.annot, a.limit)
    if a.model:
        res["play"] = audit_play(Path(a.run), Path(a.model), a.games, a.seed, a.threads, a.mode)
    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({k: v for k, v in res.items() if k != "rules"}, ensure_ascii=False)[:6000])


if __name__ == "__main__":
    main()
