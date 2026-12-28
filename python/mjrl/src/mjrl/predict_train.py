"""D-100 の予測の頭だけを、決まったモデル（方策・幹は固定）の自己対戦で学ばせ、当たり具合を測る（作業 16 の 3）。

uv run python -m mjrl.predict_train --run runs/s1a3 --model runs/s1a3/best.pt --train-games 12000 --eval-games 2000 --out runs/predict/s1a3_u150

- 自己対戦（全員が同じモデルで抽選）をまとまり（`--chunk-games` 局）ごとに回し、各判断の幹の出力 h・候補ごとの特徴・答えを集める。
  局の結果（和了した席・全員の点数の移動・あがり役）は、局が終わったときに game_id で行に付ける（全部の行に付いたことを確かめる）
- 選ばなかった候補の結果は、判断の一部（`--branch-frac`）を枝分かれさせて取る（D-099 の `VecEnv.branch`。候補は選んだ行動・
  上位の残り2つ・でたらめな合法手1つ、繰り返し `--reps`、見ていない牌の混ぜ直しあり）
- まとまりが終わったら、そのデータで頭を学ばせる（幹・方策の頭は変えない）
- 最後に、学習に使っていない牌山（別の種）の自己対戦で当たり具合を測る（判断の種類ごと・予測の項目ごと）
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
import torch
import torch.nn.functional as F

from . import cpu_threads
from .config import from_dict
from .diagnose import load_any
from .model import AUX_HAND, AUX_SHANTEN, AUX_TENPAI, AUX_WAITS, NUM_KINDS, SHANTEN_CLASSES, dims_of, x_env_kw
from .predict import YAKU_LABELS, PredictHeads, action_kind_names, calib_table, compress, discard_kind, ece, rel_outcome
from .recheck_train import crn_u, sample_with
from .rollout import TENSOR_KEYS, to_device

KIND_OF = {"dahai": "discard", "reach": "riichi", "pon": "pon", "pass": "pass", "kita": "kita",
           "ankan": "kan", "kakan": "kan", "daiminkan": "kan"}


def play_chunk(model, cfg, seed: int, first: int, games: int, dev, branch_frac: float, reps: int, rng) -> dict:
    """自己対戦のまとまり：行ごとの h・候補の特徴・答え、局の結果、枝分かれの結果"""
    e = cfg.env
    n = 3 if "sanma" in e.rules else 4
    sched = [(first + i, mj_py.game_seed(seed, first + i), [False] * n) for i in range(games)]
    env = mj_py.VecEnv(rules=e.rules, num_tables=min(256, games), seed=seed, threads=cpu_threads.env_threads(), reward=e.reward,
                       max_events=e.max_events, overrides=e.overrides(), schedule=sched, **x_env_kw(cfg, model))
    kinds = action_kind_names()
    # 見えている枚数（自分の手を含む、方策の入力の tiles 区画の後ろ 34。÷4）
    vis_off = {nm: o for nm, o, _ in env.policy_layout}["tiles"] + 34
    rows = defaultdict(list)
    br_parent: dict[int, int] = {}  # 枝分かれのもとの判断 ID → 行の番号
    br_cands: dict[int, list[int]] = {}
    br_out = []  # (行の番号, 候補の行動, 和了した席, 全員の点数の移動)
    games_out: dict[int, dict] = {}
    nrow = 0
    step = 0
    b = env.observe()
    while not env.is_done:
        step += 1
        isb = b["branch_of"] >= 0
        t = to_device(b, TENSOR_KEYS, dev)
        with torch.no_grad():
            ml = max(int(t["events_len"].max()), 1)
            pol = t["policy"] if model.policy_keep is None else t["policy"][:, model.policy_keep]
            h = model.trunk(pol, t["events"][:, :ml], t["events_len"]).float()
            logits = model.policy_head(h).float()
            if model.cand_head is not None:
                logits = logits + model.cand_logits(pol, t.get("cand_x"))
            probs = torch.softmax(logits.masked_fill(~t["mask"], -1e9), -1)
        p_np = probs.cpu().numpy()
        actions = np.zeros(len(isb), np.int64)
        nbi = np.nonzero(~isb)[0]
        bi = np.nonzero(isb)[0]
        if len(nbi):
            u = rng.random(len(nbi))
            actions[nbi] = sample_with(p_np[nbi], u)
        if len(bi):
            u = crn_u(b["branch_of"][bi], b["branch_rep"][bi], b["kyoku_idx"][bi], b["event_idx"][bi], b["seat"][bi])
            actions[bi] = sample_with(p_np[bi], u)
        if len(nbi):
            sel = torch.from_numpy(nbi).to(dev)
            rows["h"].append(h[sel].half().cpu())
            rows["cand_x"].append(torch.from_numpy(b["cand_x"][nbi]).half())
            rows["mask"].append(torch.from_numpy(b["mask"][nbi]))
            for k in ("aux", "label_deal_in"):
                rows[k].append(b[k][nbi])
            rows["shanten"].append(b["shanten"][nbi].astype(np.int64))
            rows["unseen"].append(4 - np.rint(b["policy"][nbi, vis_off : vis_off + 34] * 4.0).astype(np.int64))
            rows["step"].append(np.full(len(nbi), step, np.int64))
            for k in ("seat", "game_id", "decision_id"):
                rows[k].append(b[k][nbi].astype(np.int64))
            rows["action"].append(actions[nbi])
            rows["p_chosen"].append(p_np[nbi, actions[nbi]])
            rows["kind"].append(np.array([KIND_OF.get(kinds[a], "other") for a in actions[nbi]]))
            # 枝分かれ（判断の一部。合法手が2つ以上）
            multi = b["mask"][nbi].sum(1) >= 2
            pick = nbi[multi & (rng.random(len(nbi)) < branch_frac)]
            for i in pick:
                legal = np.nonzero(b["mask"][i])[0]
                chosen = int(actions[i])
                order = legal[np.argsort(-p_np[i][legal])]
                cands = [chosen] + [int(x) for x in order if int(x) != chosen][:2]
                rest = [int(x) for x in legal if int(x) not in cands]
                if rest:
                    cands.append(int(rng.choice(rest)))
                did = int(b["decision_id"][i])
                env.branch(did, cands, reps, int(rng.integers(1 << 62)))
                br_parent[did] = nrow + int(np.nonzero(nbi == i)[0][0])
                br_cands[did] = cands
            nrow += len(nbi)
        b = env.step(b["decision_id"], actions)
        for f in b["finished"]:
            st = f["stats"]
            winners = [s for s in range(n) if st["hora"][s] > 0]
            rec = {"winner": winners[0] if winners else -1, "deltas": [int(st["score_delta"][s]) for s in range(n)],
                   "yaku": f["yaku_label"], "deal_in_seat": [s for s in range(n) if st["deal_in"][s] > 0], "end_step": step}
            if f.get("branch") is not None:
                parent, seat, cand, rep = f["branch"]
                br_out.append((br_parent[int(parent)], br_cands[int(parent)][cand], rec["winner"], rec["deltas"]))
            else:
                games_out[int(f["game_id"])] = rec
    cat = {k: (torch.cat(v) if isinstance(v[0], torch.Tensor) else np.concatenate(v)) for k, v in rows.items()}
    return {"rows": cat, "games": games_out, "branches": br_out, "n": n}


def attach_outcomes(ch: dict) -> dict:
    """局の結果を game_id で行に付ける（全部の行に付いたことを確かめる）。実際に切った牌がその場でロンされたか（放銃の較正用）も付ける"""
    r = ch["rows"]
    n = ch["n"]
    gid = r["game_id"]
    missing = set(np.unique(gid).tolist()) - set(ch["games"])
    assert not missing, f"rows without a finished game: {sorted(missing)[:5]}"
    win = np.array([ch["games"][g]["winner"] for g in gid])
    deltas = np.array([ch["games"][g]["deltas"] for g in gid], np.float64)
    w_rel, d_rel = rel_outcome(r["seat"], win, deltas, n)
    # 他家ごとのあがり役（相対の席 1〜n−1）
    yk = np.zeros((len(gid), 3, YAKU_LABELS), np.float32)
    has = np.zeros((len(gid), 3), bool)
    for i, (g, s) in enumerate(zip(gid, r["seat"])):
        ys = ch["games"][g]["yaku"]
        for j in range(1, n):
            y = ys[(s + j) % n]
            if y is not None:
                yk[i, j - 1] = y
                has[i, j - 1] = True
    # 実際の放銃：放銃した席の、局が終わった step の1つ前（ロンの判断の直前）の打牌の行（加槓・北抜きへのロンは打牌の放銃にしない）
    actual = np.zeros(len(gid), bool)
    dk = discard_kind()
    end = {g: rec for g, rec in ch["games"].items()}
    for i in range(len(gid)):
        rec = end[int(gid[i])]
        if dk[r["action"][i]] >= 0 and int(r["seat"][i]) in rec["deal_in_seat"] and int(r["step"][i]) == rec["end_step"] - 1:
            actual[i] = True
    r.update({"winner_rel": w_rel, "delta_rel": d_rel, "yaku": yk, "yaku_has": has, "actual_deal_in": actual})
    return r


def pairs_of(r: dict, ch: dict, max_deal_pairs: int, rng) -> dict:
    """段 B の学習の組：放銃（打牌の候補ごと）、結果（選んだ行動＋枝分かれの候補）"""
    dk = discard_kind()
    m = r["mask"].numpy()
    rr, aa = np.nonzero(m & (dk[None, :] >= 0))
    if len(rr) > max_deal_pairs:
        s = rng.choice(len(rr), max_deal_pairs, replace=False)
        rr, aa = rr[s], aa[s]
    deal = {"rows": rr, "acts": aa, "y": r["label_deal_in"][rr, dk[aa]].astype(np.float32)}
    n = ch["n"]
    orow = list(range(len(r["action"])))
    oact = list(r["action"])
    ow = list(r["winner_rel"])
    od = list(r["delta_rel"])
    for row, act, winner, deltas in ch["branches"]:
        s = int(r["seat"][row])
        w, d = rel_outcome(np.array([s]), np.array([winner]), np.array([deltas], np.float64), n)
        orow.append(row)
        oact.append(act)
        ow.append(int(w[0]))
        od.append(d[0])
    outc = {"rows": np.array(orow), "acts": np.array(oact), "winner": np.array(ow), "delta": np.array(od),
            "is_branch": np.array([False] * len(r["action"]) + [True] * len(ch["branches"]))}
    return {"deal": deal, "outcome": outc}


def head_losses(heads, model, r: dict, pr: dict, idx_rows: np.ndarray, dev, n: int) -> dict[str, torch.Tensor]:
    """まとまりの一部の行（idx_rows）について損失"""
    h = r["h"][idx_rows].to(dev).float()
    cx = r["cand_x"][idx_rows].to(dev)
    a = heads.stage_a(model, h)
    loc = {int(x): i for i, x in enumerate(idx_rows)}
    yh = torch.from_numpy(r["yaku_has"][idx_rows]).to(dev)
    yl = torch.from_numpy(r["yaku"][idx_rows]).to(dev)
    k = n - 1
    lyaku = F.binary_cross_entropy_with_logits(a["yaku_logit"][:, :k], yl[:, :k], reduction="none").mean(-1)
    lyaku = (lyaku * yh[:, :k]).sum() / yh[:, :k].sum().clamp(min=1)
    out = {"yaku": lyaku}
    d = pr["deal"]
    sel = np.array([i for i, x in enumerate(d["rows"]) if int(x) in loc])
    if len(sel):
        rows = torch.tensor([loc[int(x)] for x in d["rows"][sel]], device=dev)
        b = heads.stage_b(h, a, cx, rows, torch.from_numpy(d["acts"][sel]).to(dev))
        out["deal_in"] = F.binary_cross_entropy_with_logits(b["deal_in"], torch.from_numpy(d["y"][sel]).to(dev))
    o = pr["outcome"]
    sel = np.array([i for i, x in enumerate(o["rows"]) if int(x) in loc])
    if len(sel):
        rows = torch.tensor([loc[int(x)] for x in o["rows"][sel]], device=dev)
        b = heads.stage_b(h, a, cx, rows, torch.from_numpy(o["acts"][sel]).to(dev))
        w = torch.from_numpy(o["winner"][sel]).to(dev)
        dl = torch.from_numpy(o["delta"][sel]).float().to(dev)
        out["winner"] = F.cross_entropy(b["winner"], w)
        out["delta"] = F.mse_loss(b["delta"], dl / 10000.0)
        out["delta_log"] = F.mse_loss(b["delta_log"], torch.from_numpy(compress(o["delta"][sel])).float().to(dev))
        won = w < n
        if won.any():
            g = b["delta_given_winner"][won, w[won]]  # その人が和了したときの全員の点数の移動
            out["delta_given_winner"] = F.mse_loss(g, dl[won] / 10000.0)
    return out


def grad_shares(heads, losses: dict[str, torch.Tensor]) -> dict[str, float]:
    """頭ごとの勾配の割合（段 B の共有の層にかかる勾配の大きさ。D-061 と同じ測り方）"""
    params = list(heads.b.parameters())
    gn = {}
    for k, v in losses.items():
        gs = torch.autograd.grad(v, params, retain_graph=True, allow_unused=True)
        sq = [g.float().pow(2).sum() for g in gs if g is not None]
        gn[k] = float(torch.stack(sq).sum().sqrt()) if sq else 0.0
    tot = sum(gn.values()) or 1.0
    return {k: v / tot for k, v in gn.items()}


def evaluate(heads, model, ch: dict, r: dict, pr: dict, dev, n: int) -> dict:
    """当たり具合（判断の種類ごと・予測の項目ごと）"""
    heads.eval()
    res: dict = {}
    nrow = len(r["action"])
    preds = defaultdict(list)
    with torch.no_grad():
        for s in range(0, nrow, 4096):
            idx = np.arange(s, min(nrow, s + 4096))
            h = r["h"][idx].to(dev).float()
            a = heads.stage_a(model, h)
            preds["yaku"].append(a["yaku"].cpu().numpy())
            preds["tenpai"].append(a["tenpai"].cpu().numpy())
            preds["waits"].append(a["waits"].cpu().numpy())
            preds["hand_exp"].append(a["hand_exp"].cpu().numpy())
            preds["shanten"].append(model.shanten_head(h).float().view(len(idx), 3, SHANTEN_CLASSES).argmax(-1).cpu().numpy() - 1)
            cx = r["cand_x"][idx].to(dev)
            b = heads.stage_b(h, a, cx, torch.arange(len(idx), device=dev), torch.from_numpy(r["action"][idx]).to(dev))
            preds["winner"].append(torch.softmax(b["winner"], -1).cpu().numpy())
            preds["delta"].append(b["delta"].cpu().numpy() * 10000.0)
            preds["deal_chosen"].append(torch.sigmoid(b["deal_in"]).cpu().numpy())
    P = {k: np.concatenate(v) for k, v in preds.items()}
    k = n - 1
    aux = r["aux"]
    kind = r["kind"]
    # 段 A
    sh_l = aux[:, AUX_SHANTEN].reshape(-1, 3)[:, :k]
    te_l = aux[:, AUX_TENPAI].reshape(-1, 3)[:, :k]
    wa_l = aux[:, AUX_WAITS].reshape(-1, 3, NUM_KINDS)[:, :k]
    ha_l = aux[:, AUX_HAND].reshape(-1, 3, NUM_KINDS)[:, :k]
    yh = r["yaku_has"][:, :k]
    res["stage_a"] = {
        "shanten_acc": float((P["shanten"][:, :k] == sh_l).mean()),
        "tenpai_brier": float(((P["tenpai"][:, :k] - te_l) ** 2).mean()),
        "tenpai_ece": ece(P["tenpai"][:, :k].ravel(), te_l.ravel()),
        "waits_brier": float(((P["waits"][:, :k] - wa_l) ** 2).mean()),
        "waits_brier_when_tenpai": float(((P["waits"][:, :k] - wa_l) ** 2).mean(-1)[te_l > 0.5].mean()) if (te_l > 0.5).any() else None,
        "hand_count_mae": float(np.abs(P["hand_exp"][:, :k] - ha_l).mean()),
        "yaku_brier": float(((P["yaku"][:, :k] - r["yaku"][:, :k]) ** 2).mean(-1)[yh].mean()) if yh.any() else None,
        "yaku_ece": ece(P["yaku"][:, :k][yh].ravel(), r["yaku"][:, :k][yh].ravel()) if yh.any() else None,
        "yaku_labelled_frac": float(yh.mean()),
    }
    # 役ごと（答えのある他家で、多い順に）
    yp, yl = P["yaku"][:, :k][yh], r["yaku"][:, :k][yh]
    names = [str(x) for x in range(YAKU_LABELS)]
    top = np.argsort(-yl.sum(0))[:12]
    res["stage_a"]["yaku_top"] = [{"yaku": names[j], "positives": int(yl[:, j].sum()), "pred_mean": float(yp[:, j].mean()),
                                   "actual_rate": float(yl[:, j].mean()), "brier": float(((yp[:, j] - yl[:, j]) ** 2).mean())} for j in top]
    # 段 B：選んだ行動の結果（判断の種類ごと）
    wr = r["winner_rel"]
    wp = P["winner"]
    onehot = np.eye(n + 1)[wr]
    by = {}
    for kd in ["all", *sorted(set(kind.tolist()))]:
        m = np.ones(len(kind), bool) if kd == "all" else kind == kd
        if m.sum() < 30:
            continue
        top_p = wp[m].max(1)
        by[kd] = {
            "rows": int(m.sum()),
            "winner_logloss": float(-np.log(np.clip(wp[m][np.arange(m.sum()), wr[m]], 1e-9, 1)).mean()),
            "winner_brier": float(((wp[m] - onehot[m]) ** 2).sum(1).mean()),
            "winner_acc": float((wp[m].argmax(1) == wr[m]).mean()),
            "winner_top_ece": ece(top_p, (wp[m].argmax(1) == wr[m]).astype(float)),
            "self_win_ece": ece(wp[m][:, 0], (wr[m] == 0).astype(float)),
            "delta_rmse": float(np.sqrt(((P["delta"][m] - r["delta_rel"][m]) ** 2).mean())),
            "delta_r2_self": float(1 - ((P["delta"][m][:, 0] - r["delta_rel"][m][:, 0]) ** 2).mean() / max(r["delta_rel"][m][:, 0].var(), 1e-9)),
        }
    res["stage_b_outcome_by_kind"] = by
    # 段 B：放銃（打牌の候補ごと。答えはその時点の他家の待ち・役・フリテン）と、実際に切った牌の較正
    d = pr["deal"]
    with torch.no_grad():
        dp = []
        for s in range(0, len(d["rows"]), 8192):
            sl = slice(s, s + 8192)
            rows_u = np.unique(d["rows"][sl])
            loc = {int(x): i for i, x in enumerate(rows_u)}
            h = r["h"][rows_u].to(dev).float()
            a = heads.stage_a(model, h)
            bb = heads.stage_b(h, a, r["cand_x"][rows_u].to(dev), torch.tensor([loc[int(x)] for x in d["rows"][sl]], device=dev),
                               torch.from_numpy(d["acts"][sl]).to(dev))
            dp.append(torch.sigmoid(bb["deal_in"]).cpu().numpy())
    dp = np.concatenate(dp) if dp else np.zeros(0)
    res["stage_b_deal_in"] = {"pairs": int(len(dp)), "label_rate": float(d["y"].mean()) if len(dp) else None,
                              "brier": float(((dp - d["y"]) ** 2).mean()) if len(dp) else None, "ece": ece(dp, d["y"]),
                              "calibration": calib_table(dp, d["y"])}
    dk = discard_kind()
    chosen_discard = dk[r["action"]] >= 0
    pc, yc = P["deal_chosen"][chosen_discard], r["actual_deal_in"][chosen_discard].astype(float)
    res["stage_b_deal_in_actual_chosen"] = {"rows": int(chosen_discard.sum()), "actual_rate": float(yc.mean()), "pred_mean": float(pc.mean()),
                                            "ece": ece(pc, yc), "brier": float(((pc - yc) ** 2).mean()), "calibration": calib_table(pc, yc)}
    heads.train()
    return res


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--train-games", type=int, default=12000)
    ap.add_argument("--eval-games", type=int, default=2000)
    ap.add_argument("--chunk-games", type=int, default=1000)
    ap.add_argument("--branch-frac", type=float, default=0.002)
    ap.add_argument("--reps", type=int, default=4)
    ap.add_argument("--epochs", type=int, default=2)
    ap.add_argument("--batch", type=int, default=1024)
    ap.add_argument("--lr", type=float, default=1e-3)
    ap.add_argument("--max-deal-pairs", type=int, default=200000)
    ap.add_argument("--seed", type=int, default=100_001)
    ap.add_argument("--eval-seed", type=int, default=100_002)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    cfg = from_dict(json.loads((Path(a.run) / "config.json").read_text(encoding="utf-8")))
    probe = mj_py.VecEnv(rules=cfg.env.rules, num_tables=1, seed=0, reward=cfg.env.reward, overrides=cfg.env.overrides())
    model, upd = load_any(Path(a.model), cfg, dims_of(probe))
    model.to(dev).eval()
    for p in model.parameters():
        p.requires_grad_(False)
    n = 3 if "sanma" in cfg.env.rules else 4
    heads = PredictHeads(model.hand_head.in_features, n).to(dev)
    opt = torch.optim.Adam(heads.parameters(), lr=a.lr)
    rng = np.random.default_rng(a.seed)
    log = []
    shares_acc = defaultdict(list)
    t0 = time.time()
    for c in range(0, a.train_games, a.chunk_games):
        tc = time.time()
        ch = play_chunk(model, cfg, a.seed, c, min(a.chunk_games, a.train_games - c), dev, a.branch_frac, a.reps, rng)
        r = attach_outcomes(ch)
        pr = pairs_of(r, ch, a.max_deal_pairs, rng)
        t_play = time.time() - tc
        nrow = len(r["action"])
        losses_sum = defaultdict(float)
        steps = 0
        for _ in range(a.epochs):
            perm = rng.permutation(nrow)
            for s in range(0, nrow, a.batch):
                idx = perm[s : s + a.batch]
                ls = head_losses(heads, model, r, pr, idx, dev, n)
                loss = sum(ls.values())
                if steps % 20 == 0:
                    for k, v in grad_shares(heads, {k: v for k, v in ls.items() if k != "yaku"}).items():
                        shares_acc[k].append(v)
                opt.zero_grad(set_to_none=True)
                loss.backward()
                opt.step()
                for k, v in ls.items():
                    losses_sum[k] += float(v)
                steps += 1
        row = {"chunk": c // a.chunk_games, "games": c + a.chunk_games, "rows": nrow, "branches": len(ch["branches"]),
               "seconds_play": t_play, "seconds_total": time.time() - tc, "loss": {k: v / max(steps, 1) for k, v in losses_sum.items()}}
        log.append(row)
        print(json.dumps(row, ensure_ascii=False), flush=True)
    t_train = time.time() - t0
    ch = play_chunk(model, cfg, a.eval_seed, 0, a.eval_games, dev, a.branch_frac, a.reps, rng)
    r = attach_outcomes(ch)
    pr = pairs_of(r, ch, a.max_deal_pairs, rng)
    res = evaluate(heads, model, ch, r, pr, dev, n)
    res |= {"model": a.model, "update": upd, "train_games": a.train_games, "eval_games": a.eval_games, "train_seconds": t_train,
            "grad_share_stage_b": {k: float(np.mean(v)) for k, v in shares_acc.items()}, "log": log}
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    torch.save(heads.state_dict(), out / "heads.pt")
    (out / "predict_eval.json").write_text(json.dumps(res, ensure_ascii=False, indent=1, default=float), encoding="utf-8")
    print("wrote", out / "predict_eval.json", flush=True)


if __name__ == "__main__":
    main()
