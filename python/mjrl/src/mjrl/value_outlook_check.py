"""注釈の想定ポイント（value_outlook）の式の確かめ（2026-12-11、オーナーの依頼：配信の想定ポイントが正しく動いているか）。

牌譜と注釈から、判断ごと・候補ごとに次を機械で確かめる（LOG_FORMAT §6.1、mjrl.rank_forecast）：
1. expected（判断した席の V の見込み）＝ Σ_k rank.probs[0][k] × 順位点[k]（割ってそろえた値。点数の係数が 0 のプリセット、天鳳）
2. expected_pt ＝ expected × 正規化の幅、change_pt ＝ change × 正規化の幅（プリセットの id から）
3. 局の始まりの V（＝ expected − change）が、同じ判断の候補どうし・同じ局の同じ席の判断どうしで同じ
4. 席の段位（preset）が、半荘の中で席ごとに同じ
5. rank.probs が席ごと・着順ごとに合計 1
7. （2026-12-11 の欄があれば）全員の想定ポイント seats_expected_pt[o] ＝ Σ_k rank.probs[o][k] × その席のプリセットの順位点（pt）、
   seats_expected_pt[0] ＝ expected_pt、seats_preset[0] ＝ preset
8. （2026-12-12 の欄があれば）候補の選んだ手との差 vs_chosen_pt ＝ （その候補の expected − 選んだ行動の expected）× 正規化の幅
   （丸めの差 0.07 まで）。選んだ行動と同じ候補は 0.0。選んだ行動の value_outlook がない行では、どの候補にも書かない
6. （着順の予測を渡したとき）局の始まりの V が、牌譜の kyoku_start の状態から stage3.value で計算し直した値と同じ（どの状態・どの席・どの段位で計算したか）

使い方：python -m mjrl.value_outlook_check --games stream_s3b/games [--ckpt runs/s3_probe/s3b_u120.pt --config runs/s3b/config.json]
"""

from __future__ import annotations

import argparse
import json
from collections import defaultdict
from pathlib import Path

import mj_py
import numpy as np

# 丸め：expected・change は 4 桁、probs は 4 桁、pt は 1 桁
TOL_V = 4e-4
TOL_PT = 0.06


def preset_table(n: int) -> dict[str, dict]:
    return {p["id"]: p for p in mj_py.reward_presets(n)}


def preset_obj(p: dict, n: int):
    from .rank_forecast import preset_of

    return preset_of(p, n)


def kyoku_starts(log_text: str) -> dict[int, dict]:
    out = {}
    for line in log_text.splitlines():
        e = json.loads(line)
        if e.get("type") == "kyoku_start":
            out[int(e["kyoku_idx"])] = e
    return out


def check(log_text: str, ann_text: str, n: int, ranker=None) -> dict:
    """1 つの牌譜の確かめ。返り値：数え（checked_*）と、外れたもの（violations、最初の 20 件）"""
    from .stage3 import KState, value

    pt = preset_table(n)
    starts = kyoku_starts(log_text)
    st = defaultdict(int)
    bad: list[dict] = []
    v_start_seen: dict[tuple, float] = {}
    preset_seen: dict[tuple, str] = {}
    recomputed: dict[tuple, float] = {}

    def fail(kind, **kw):
        st[f"violations_{kind}"] += 1
        if len(bad) < 20:
            bad.append({"kind": kind, **kw})

    for line in ann_text.splitlines():
        r = json.loads(line)
        p = r.get("predict")
        if not p or "value_outlook" not in p:
            continue
        key = (r["game_id"], int(r["kyoku_idx"]), int(r["seat"]))
        cands = [p] + p.get("candidates", [])
        # 8. 選んだ手との差
        top = p.get("value_outlook")
        for c in p.get("candidates", []):
            vo = c.get("value_outlook") or {}
            if "vs_chosen_pt" not in vo:
                continue
            where = {"game": r["game_id"], "kyoku_idx": r["kyoku_idx"], "event_idx": r["event_idx"], "seat": r["seat"], "action": c.get("action")}
            if top is None or "expected_pt" not in top or vo.get("preset") != top.get("preset"):
                fail("vs_chosen_without_chosen", **where)
                continue
            st["checked_vs_chosen"] += 1
            s = pt[vo["preset"]]["scale"] if vo.get("preset") in pt else None
            if c.get("action") == r["decision"] and vo["vs_chosen_pt"] != 0.0:
                fail("vs_chosen_self", **where, vs_chosen_pt=vo["vs_chosen_pt"])
            if s is not None and abs(vo["vs_chosen_pt"] - (vo["expected"] - top["expected"]) * s) > 0.07:
                fail("vs_chosen_diff", **where, vs_chosen_pt=vo["vs_chosen_pt"], from_expected=round((vo["expected"] - top["expected"]) * s, 3))
        vs_here = []
        for c in cands:
            vo, rk = c.get("value_outlook"), c.get("rank")
            if vo is None or rk is None:
                continue
            where = {"game": r["game_id"], "kyoku_idx": r["kyoku_idx"], "event_idx": r["event_idx"], "seat": r["seat"], "action": c.get("action", r["decision"])}
            if "preset" not in vo:
                # 2026-12-11 より前の注釈（pt と preset がない）は数えない
                st["skipped_no_preset"] += 1
                continue
            pr = pt.get(vo.get("preset"))
            if pr is None:
                fail("unknown_preset", **where, preset=vo.get("preset"))
                continue
            s = pr["scale"]
            P = np.array(rk["probs"], dtype=np.float64)
            st["checked_candidates"] += 1
            # 5. 合計 1
            if not (np.allclose(P.sum(1), 1, atol=2e-3) and np.allclose(P.sum(0), 1, atol=2e-3)):
                fail("probs_sum", **where, probs=rk["probs"])
            # 1. expected ＝ Σ P(着順) × 順位点（係数 0 のとき）
            if pr["score_coef"] == 0:
                st["checked_formula"] += 1
                want = float(P[0] @ (np.array(pr["rank_points"][:n]) / s))
                if abs(want - vo["expected"]) > TOL_V + 1e-4 * n:
                    fail("expected_vs_rank", **where, expected=vo["expected"], from_rank=round(want, 5))
            # 2. pt
            if abs(vo["expected_pt"] - vo["expected"] * s) > TOL_PT or abs(vo["change_pt"] - vo["change"] * s) > TOL_PT:
                fail("pt_scale", **where, vo=vo, scale=s)
            # 7. 全員の想定ポイント
            if "seats_expected_pt" in vo:
                st["checked_seats_pt"] += 1
                sp, sq = vo["seats_expected_pt"], vo["seats_preset"]
                if len(sp) != n or len(sq) != n or sq[0] != vo["preset"] or abs(sp[0] - vo["expected_pt"]) > 0.11:
                    fail("seats_self", **where, vo=vo)
                for o in range(n):
                    q = pt.get(sq[o]) if o < len(sq) else None
                    if q is None:
                        fail("seats_unknown_preset", **where, preset=sq[o] if o < len(sq) else None)
                        continue
                    if q["score_coef"] == 0 and abs(float(P[o] @ np.array(q["rank_points"][:n])) - sp[o]) > 0.06 + 2e-4 * n * max(abs(x) for x in q["rank_points"][:n]):
                        fail("seats_vs_rank", **where, seat_rel=o, seats_expected_pt=sp[o], from_rank=round(float(P[o] @ np.array(q["rank_points"][:n])), 2))
            vs = vo["expected"] - vo["change"]
            vs_here.append(vs)
            # 4. 席の段位
            gk = (r["game_id"], int(r["seat"]))
            if preset_seen.setdefault(gk, vo["preset"]) != vo["preset"]:
                fail("preset_changes", **where, first=preset_seen[gk], now=vo["preset"])
            # 6. 局の始まりの V を計算し直す
            if ranker is not None:
                if key not in recomputed:
                    ks = starts[int(r["kyoku_idx"])]
                    state = KState(tuple(int(x) for x in ks["scores"]), "ESWN".index(ks["bakaze"][0]), int(ks["kyoku"]), int(ks["honba"]),
                                   int(ks["kyotaku"]), int(ks["oya"]))
                    recomputed[key] = float(value(ranker, [state], [int(r["seat"])], [preset_obj(pr, n)])[0])
                    st["checked_v_start_recomputed"] += 1
                if abs(vs - recomputed[key]) > 2 * TOL_V:
                    fail("v_start_recompute", **where, from_annot=round(vs, 5), recomputed=round(recomputed[key], 5))
        # 3. 局の始まりの V が同じ
        if vs_here:
            st["checked_decisions"] += 1
            if max(vs_here) - min(vs_here) > 2 * TOL_V:
                fail("v_start_within_decision", game=r["game_id"], event_idx=r["event_idx"], seat=r["seat"], spread=round(max(vs_here) - min(vs_here), 5))
            first = v_start_seen.setdefault(key, vs_here[0])
            if abs(first - vs_here[0]) > 2 * TOL_V:
                fail("v_start_within_kyoku", game=r["game_id"], kyoku_idx=r["kyoku_idx"], seat=r["seat"], first=round(first, 5), now=round(vs_here[0], 5))
    return {**st, "violations": bad}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--games", required=True, help="配信の牌譜のフォルダ（*.mjlog.jsonl と *.annot.jsonl）")
    ap.add_argument("--n", type=int, default=3)
    ap.add_argument("--ckpt", default=None, help="着順の予測を取るチェックポイント（そのチェックポイントで作った局だけ、局の始まりの V を計算し直す）")
    ap.add_argument("--config", default=None)
    a = ap.parse_args()
    ranker, ck_name = None, None
    if a.ckpt:
        from .config import from_dict
        from .stream_gen import load_ranker

        cfg = from_dict(json.loads(Path(a.config).read_text(encoding="utf-8")))
        ranker = load_ranker(Path(a.ckpt), cfg, a.n)
        import torch

        ck_name = int(torch.load(a.ckpt, map_location="cpu", weights_only=False)["update"])
    tot = defaultdict(int)
    viol = []
    games = 0
    for meta_p in sorted(Path(a.games).glob("*.meta.json")):
        meta = json.loads(meta_p.read_text(encoding="utf-8"))
        stem = str(meta_p)[: -len(".meta.json")]
        try:
            log = Path(stem + ".mjlog.jsonl").read_text(encoding="utf-8")
            ann = Path(stem + ".annot.jsonl").read_text(encoding="utf-8")
        except OSError:
            continue
        use = ranker if ranker is not None and meta.get("model_update") == ck_name else None
        r = check(log, ann, a.n, use)
        games += 1
        for k, v in r.items():
            if k != "violations":
                tot[k] += v
        viol += r["violations"][: max(0, 20 - len(viol))]
    print(json.dumps({"games": games, **tot, "violations_first": viol}, ensure_ascii=False))


if __name__ == "__main__":
    main()
