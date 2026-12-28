"""判断の材料を予測する頭（D-100）。入力は方策と同じく見えている情報だけ（幹の出力 h と候補ごとの特徴 cand_x）。
隠れた情報（他家の手・山・局の結果）は答えのデータにだけ使う。

段 A（牌を切る前の読み。自分以外の各プレイヤー、相対の席 1〜3）：
- シャンテン数・待ち・所持牌・聴牌：今の補助タスクの頭（`MjModel.shanten_head`・`waits_head`・`hand_head`・`tenpai_head`）をそのまま使う
- あがり役（`yaku_head`）：その局で和了したときの役、和了しなかったときは聴牌していればその形でつく役（mj-py の `yaku_label`）。役ごとの確率
- 山の残り：見えていない牌から予測した他家の所持牌（所持牌の頭の期待値）を引いたもの（`wall_remaining`。計算で出す）

段 B（合法な候補ごと）：その行動をした場合の
- 放銃（打牌・立直の打牌の候補だけ）：答えは mj-py の `label_deal_in`（その時点の他家の待ち・役・フリテンから）。
  見逃しがありうるので、実際に切った牌がその場でロンされたかで較正を測る
- その局で誰が和了するか（自分・相対の席 1〜（人数 − 1）・流局）
- 和了した人ごとの全員の点数の移動の期待値（その人が和了したと仮定。相対の席の順）
- その局の全員の点数の移動の期待値（聴牌料・立直棒・本場・供託を含む）を、点数 ÷ 10000 と 符号(Δ)·log(1+|Δ|/10000) の両方で
段 B は段 A の出力（他家ごとの聴牌・待ち・役の確率）を入力に使う（`detach_a` で段 A への勾配を止められる）。
選んだ行動の答えは自己対戦の局の結果、選ばなかった候補の答えは枝分かれ（D-099）の結果
"""

from __future__ import annotations

import numpy as np
import torch
from torch import nn

from . import cpu_threads
from .model import (CAND_CALL, CAND_KAN, CAND_KAN_SLOTS, CAND_PER_TILE, NUM_ACTIONS, NUM_ACTIONS_WIDE, NUM_KINDS, action_names_for, cand_tables,
                    kan_tables, tile_names_for)

YAKU_LABELS = 46
# 方策の入力の tiles 区画の「見えている枚数（自分の手を含む）÷4」の位置（OBSERVATION の区画：tiles は 238 から、後ろの 34）
POLICY_TILES_VISIBLE = 238 + 34
MAX_OPP = 3
# 段 B の候補の特徴の幅（打牌の牌ごと 11・ポン／見送り 5・北抜き／槓 6 を 11 にそろえる）
CF = CAND_PER_TILE


def action_kind_names(n: int = NUM_ACTIONS) -> np.ndarray:
    return np.array([x.split(":")[0] for x in action_names_for(n)])


# cand_x・cand_waits の広い卓の末尾（mj-features obs の CAND_X_WIDE・CAND_WAIT_SLOTS_WIDE）：足した牌の打牌 7、続いて北以外の抜きドラ 3
_CAND_X_NARROW = 37 * CAND_PER_TILE + 2 * CAND_CALL + CAND_KAN_SLOTS * CAND_KAN
_WAIT_NARROW = 37 + CAND_KAN_SLOTS


def cand_feature_index(n: int = NUM_ACTIONS) -> np.ndarray:
    """行動の番号 → cand_x の中の位置（CF 個、使わない所は -1）。広い卓（n ＝ 370）の足した牌の打牌は cand_x の末尾の 7 × 11、
    北以外の抜きドラはその後ろの 3 × 6"""
    names = action_names_for(n)
    slot, _ = cand_tables(n)
    kan = kan_tables(n)
    out = np.full((len(names), CF), -1, np.int64)
    o_pon = 37 * CAND_PER_TILE
    o_pass = o_pon + CAND_CALL
    o_kan = o_pass + CAND_CALL
    o_new = _CAND_X_NARROW
    o_nuki = o_new + 7 * CAND_PER_TILE
    for a, nm in enumerate(names):
        h = nm.split(":")[0]
        if slot[a] >= 37:
            out[a] = o_new + (slot[a] - 37) * CAND_PER_TILE + np.arange(CAND_PER_TILE)
        elif slot[a] >= 0:
            out[a] = slot[a] * CAND_PER_TILE + np.arange(CAND_PER_TILE)
        elif h == "pon":
            out[a, :CAND_CALL] = o_pon + np.arange(CAND_CALL)
        elif nm == "pass":
            out[a, :CAND_CALL] = o_pass + np.arange(CAND_CALL)
        elif kan[a] >= CAND_KAN_SLOTS:
            out[a, :CAND_KAN] = o_nuki + (kan[a] - CAND_KAN_SLOTS) * CAND_KAN + np.arange(CAND_KAN)
        elif kan[a] >= 0:
            out[a, :CAND_KAN] = o_kan + kan[a] * CAND_KAN + np.arange(CAND_KAN)
    return out


def wait_slot_table(n: int = NUM_ACTIONS) -> np.ndarray:
    """行動の番号 → cand_waits の位置（打牌・立直の打牌は牌の番号 0〜36、北抜き 37、大明槓 38、暗槓 39 ＋ 種類、加槓 73 ＋ 種類。ほかは -1）。
    広い卓：足した牌の打牌は 107〜113、北以外の抜きドラは 114〜116（cand_waits の末尾）"""
    slot, _ = cand_tables(n)
    kan = kan_tables(n)
    narrow = np.where(slot >= 0, np.where(slot >= 37, _WAIT_NARROW + slot - 37, slot), np.where(kan >= 0, 37 + kan, -1))
    return np.where(kan >= CAND_KAN_SLOTS, _WAIT_NARROW + 7 + kan - CAND_KAN_SLOTS, narrow)


def discard_kind(n: int = NUM_ACTIONS) -> np.ndarray:
    """行動の番号 → 打牌（立直の打牌を含む）なら牌の種類（0〜33）、ほかは -1"""
    slot, kind = cand_tables(n)
    return np.where(slot >= 0, kind[np.maximum(slot, 0)], -1)


def discard_tile37(n: int = NUM_ACTIONS) -> np.ndarray:
    """CURRICULUM_V2 §9.2：行動の番号 → 打牌・立直の宣言牌なら牌の番号（0〜36、赤を区別。mj-py の label_han_step の最後の軸）、ほかは -1。
    牌の番号の順は打牌の行動（ツモ切りでない方）の並び。広い卓の足した牌は、mj-py の答えと同じくその牌の種類のふつうの牌の番号
    （`tile_index` は赤 5 のほかの色違いを区別しない：7m 赤・虹 → 7m、白ポッチ → 白）"""
    import mj_py

    from .model import tile_kind_of

    base = mj_py.action_names()
    tiles = [x.split(":")[1] for x in base if x.startswith("dahai:") and not x.endswith("tsumogiri")]
    plain = {tile_kind_of(t): t for t in tiles if not t.endswith("r")}
    out = np.full(n, -1, np.int64)
    for i, x in enumerate(action_names_for(n)):
        q = x.split(":")
        if q[0] in ("dahai", "reach"):
            out[i] = tiles.index(q[1]) if q[1] in tiles else tiles.index(plain[tile_kind_of(q[1])])
    return out


def mlp(i: int, h: int, o: int) -> nn.Sequential:
    return nn.Sequential(nn.Linear(i, h), nn.GELU(), nn.Linear(h, h), nn.GELU(), nn.Linear(h, o))


class PredictHeads(nn.Module):
    def __init__(self, d: int, num_players: int, hidden: int = 128, act_emb: int = 32, detach_a: bool = True):
        super().__init__()
        self.n = num_players
        self.detach_a = detach_a
        self.yaku_head = nn.Linear(d, MAX_OPP * YAKU_LABELS)
        self.act = nn.Embedding(325, act_emb)
        a_dim = MAX_OPP * (1 + NUM_KINDS + YAKU_LABELS)
        self.b = mlp(d + act_emb + CF + a_dim, hidden, hidden)
        # D-116：結果の予測（和了する人・点数の移動）は、幹から切り離した特徴で別の小さなネットワークを通す（幹に勾配を流さない）
        self.b_out = mlp(d + act_emb + CF + a_dim, hidden, hidden)
        n1 = num_players + 1
        self.deal_in = nn.Linear(hidden, 1)
        self.winner = nn.Linear(hidden, n1)
        self.delta_given_winner = nn.Linear(hidden, num_players * num_players)
        self.delta = nn.Linear(hidden, num_players)
        self.delta_log = nn.Linear(hidden, num_players)
        self.register_buffer("cf_index", torch.from_numpy(cand_feature_index()), persistent=False)

    def stage_a(self, model, h: torch.Tensor) -> dict[str, torch.Tensor]:
        """段 A：他家ごとの聴牌・待ち・役の確率と、所持牌の期待値（今の補助タスクの頭 ＋ 役の頭）"""
        b = h.shape[0]
        tenpai = torch.sigmoid(model.tenpai_head(h).float())  # (B, 3)
        waits = torch.sigmoid(model.waits_head(h).float()).view(b, MAX_OPP, NUM_KINDS)
        hand = torch.softmax(model.hand_head(h).float().view(b, MAX_OPP, NUM_KINDS, 5), -1)
        hand_exp = (hand * torch.arange(5, device=h.device).float()).sum(-1)  # (B, 3, 34)
        yaku_logit = self.yaku_head(h).float().view(b, MAX_OPP, YAKU_LABELS)
        return {"tenpai": tenpai, "waits": waits, "hand_exp": hand_exp, "yaku_logit": yaku_logit, "yaku": torch.sigmoid(yaku_logit)}

    def stage_b(self, h: torch.Tensor, a: dict, cand_x: torch.Tensor, rows: torch.Tensor, acts: torch.Tensor) -> dict[str, torch.Tensor]:
        """段 B：(行, 行動) の組ごとの予測。rows・acts は同じ長さ"""
        summ = torch.cat([a["tenpai"].unsqueeze(-1), a["waits"], a["yaku"]], -1).flatten(1)  # (B, 3 × 81)
        if self.detach_a:
            summ = summ.detach()
        idx = self.cf_index[acts]  # (P, CF)
        cx = cand_x[rows].float()
        f = torch.where(idx >= 0, cx.gather(1, idx.clamp(min=0)), torch.zeros((), device=cx.device))
        x = torch.cat([h[rows].float(), self.act(acts), f, summ[rows]], -1)
        z = self.b(x)
        # D-116：結果の予測は幹から切り離す（h を止めた入力で b_out を通す。頭の中の重みは学ぶ）
        x_out = torch.cat([h[rows].float().detach(), self.act(acts), f, summ[rows].detach()], -1)
        zo = self.b_out(x_out)
        n = self.n
        return {
            "deal_in": self.deal_in(z).squeeze(-1),
            "winner": self.winner(zo),
            "delta_given_winner": self.delta_given_winner(zo).view(-1, n, n),
            "delta": self.delta(zo),
            "delta_log": self.delta_log(zo),
        }


OUTCOME_KEYS = ("winner", "delta")


def predict_losses(pred: dict, t: dict, n: int, keys: tuple[str, ...] = ("yaku", "deal_in", "winner", "delta")) -> dict[str, torch.Tensor]:
    """D-100 の損失（学習の中）：あがり役（答えのある他家）、放銃（打牌の候補ごと、その時点の答え）、和了する人と点数の移動
    （選んだ行動の組で、局が終わって答えのある行だけ）"""
    import torch.nn.functional as F

    a, b, rows, acts = pred["a"], pred["b"], pred["rows"], pred["acts"]
    k = n - 1
    out: dict[str, torch.Tensor] = {}
    if "yaku" in t and "yaku" in keys:
        yh = t["yaku_has"][:, :k].float()
        ly = F.binary_cross_entropy_with_logits(a["yaku_logit"][:, :k], t["yaku"][:, :k].float(), reduction="none").mean(-1)
        out["yaku"] = (ly * yh).sum() / yh.sum().clamp(min=1)
    if "label_deal_in" in t and "deal_in" in keys:
        dk = DISCARD_KIND.to(acts.device)[acts]
        m = dk >= 0
        if m.any():
            y = t["label_deal_in"][rows[m], dk[m]].float()
            out["deal_in"] = F.binary_cross_entropy_with_logits(b["deal_in"][m], y)
    if "outcome_ok" in t and "action" in t and "winner" in keys:
        m = (acts == t["action"][rows]) & t["outcome_ok"][rows]
        if m.any():
            r = rows[m]
            w = t["winner_rel"][r]
            dl = t["delta_rel"][r].float()
            out["winner"] = F.cross_entropy(b["winner"][m], w)
            sc = pred.get("delta_scale", 10000.0)
            d = F.mse_loss(b["delta"][m], dl / sc) + F.mse_loss(b["delta_log"][m], torch.sign(dl) * torch.log1p(dl.abs() / sc))
            won = w < n
            if won.any():
                d = d + F.mse_loss(b["delta_given_winner"][m][won, w[won]], dl[won] / sc)
            out["delta"] = d
    return out


DISCARD_KIND = torch.zeros(0, dtype=torch.long)


def _init_discard_kind() -> None:
    global DISCARD_KIND
    if len(DISCARD_KIND) == 0:
        # 広い卓の表（370）で作る。0〜324 はふつうの表と同じなので、325 のモデルも同じ値を読む
        DISCARD_KIND = torch.from_numpy(discard_kind(NUM_ACTIONS_WIDE))


def wall_remaining(unseen: torch.Tensor, hand_exp: torch.Tensor, num_players: int) -> torch.Tensor:
    """山の残り（D-100 段 A）：見えていない牌（種類ごとの枚数）から、予測した他家の所持牌の期待値を引いたもの（0 未満は 0）"""
    return (unseen - hand_exp[:, : num_players - 1].sum(1)).clamp(min=0)


def compress(x: np.ndarray) -> np.ndarray:
    return np.sign(x) * np.log1p(np.abs(x) / 10000.0)


def rel_outcome(seat: np.ndarray, winner: np.ndarray, deltas: np.ndarray, n: int) -> tuple[np.ndarray, np.ndarray]:
    """絶対の席の結果を、判断した席から見た相対の順に直す。winner は和了した席（-1 は流局）→ 0 自分・1〜n−1 他家・n 流局。
    deltas（行 × n、絶対の席）→ 相対の席の順"""
    w = np.where(winner < 0, n, (winner - seat) % n)
    order = (seat[:, None] + np.arange(n)[None, :]) % n
    return w, np.take_along_axis(deltas, order, 1)


def ece(p: np.ndarray, y: np.ndarray, bins: int = 10) -> float:
    """期待較正誤差（予測の確率を区間に分け、区間ごとの |平均の予測 − 実際の割合| を数で重み付け）"""
    if len(p) == 0:
        return float("nan")
    b = np.minimum((p * bins).astype(int), bins - 1)
    out = 0.0
    for i in range(bins):
        m = b == i
        if m.any():
            out += m.mean() * abs(p[m].mean() - y[m].mean())
    return float(out)


def calib_table(p: np.ndarray, y: np.ndarray, bins: int = 10) -> list[dict]:
    b = np.minimum((p * bins).astype(int), bins - 1)
    return [{"bin": f"{i / bins:.1f}-{(i + 1) / bins:.1f}", "n": int((b == i).sum()), "pred": float(p[b == i].mean()), "actual": float(y[b == i].mean())}
            for i in range(bins) if (b == i).any()]


def expected_rank(scores: np.ndarray, p_winner: np.ndarray, delta_given_winner: np.ndarray, delta: np.ndarray) -> np.ndarray:
    """D-100（② 以降・③ とつなぐ）：局の終わりの順位の期待値（相対の席の順。1 が一番上）。
    scores：今の持ち点（相対の席の順、n）、p_winner：和了する人の確率（自分・他家・流局の n＋1）、
    delta_given_winner：その人が和了したときの全員の点数の移動（n × n、点）、delta：局の全員の点数の移動の期待値（n、点）。
    流局のときの点数の移動は、全体の期待値から和了のときの分を引いた残りを流局の確率で割ったもの。同点は席の順（相対の席 0 が上）"""
    n = len(scores)
    p_draw = p_winner[n]
    won = (p_winner[:n, None] * delta_given_winner).sum(0)
    draw_delta = (delta - won) / p_draw if p_draw > 1e-6 else np.zeros(n)
    out = np.zeros(n)
    for w in range(n + 1):
        d = draw_delta if w == n else delta_given_winner[w]
        final = scores + d
        # 順位：点の高い順、同点は席の順
        order = sorted(range(n), key=lambda s: (-final[s], s))
        rank = np.empty(n)
        rank[order] = np.arange(1, n + 1)
        out += p_winner[w] * rank
    return out


def isotonic_map(p: np.ndarray, y: np.ndarray, bins: int = 20) -> list[dict]:
    """D-112：単調な対応表（予測の分位で区切り、区切りごとの答えの平均を PAV で単調にする）。方策の外でだけ使う"""
    if len(p) == 0:
        return []
    edges = np.unique(np.quantile(p, np.linspace(0, 1, bins + 1)))
    b = np.clip(np.searchsorted(edges, p, side="right") - 1, 0, len(edges) - 2)
    blocks = [[float(y[b == i].sum()), float((b == i).sum()), float(edges[i + 1])] for i in range(len(edges) - 1) if (b == i).any()]
    out: list[list[float]] = []
    for s, n_, hi in blocks:  # PAV：前の区切りより下がったら合わせる
        out.append([s, n_, hi])
        while len(out) > 1 and out[-2][0] / out[-2][1] > out[-1][0] / out[-1][1]:
            s2, n2, h2 = out.pop()
            out[-1] = [out[-1][0] + s2, out[-1][1] + n2, h2]
    return [{"pred_upper": hi, "calibrated": s / n_, "n": int(n_)} for s, n_, hi in out]


def winner_labels(gids: list[int], kidx: list[int], seats: list[int], outcome: dict[tuple[int, int], int], n: int) -> tuple[np.ndarray, np.ndarray]:
    """行ごとの和了した人の答え（判断した席から見た相対の席、流局は n）と、局の終わりが見つかったか。鍵は (game_id, kyoku_idx)"""
    wr = np.full(len(gids), n, np.int64)
    ok = np.zeros(len(gids), bool)
    for i, key in enumerate(zip(gids, kidx)):
        o = outcome.get(key)
        if o is None:
            continue
        ok[i] = True
        wr[i] = n if o < 0 else (o - seats[i]) % n
    return wr, ok


def deal_in_eval(model, cfg, games: int, seed: int, dev) -> dict:
    """D-112・D-113：自己対戦（抽選）の打牌の判断で、全部の候補の放銃の予測の較正・単調な対応表・判断の中の順番の正しさ（一番高い予測が放銃の牌か、
    判断ごとの AUC）を、全部と危ない局面（他家が聴牌）に分けて。和了する人の予測の較正（選んだ行動、局の結果で）も"""
    import mj_py

    from .model import AUX_TENPAI
    from .model import x_env_kw
    from .rollout import TENSOR_KEYS, forward, to_device

    e = cfg.env
    n = 3 if "sanma" in e.rules else 4
    sched = [(i, mj_py.game_seed(seed, i), [False] * n) for i in range(games)]
    env = mj_py.VecEnv(rules=e.rules, num_tables=min(256, games), seed=seed, threads=cpu_threads.env_threads(), reward=e.reward,
                       max_events=e.max_events, overrides=e.overrides(), schedule=sched, **x_env_kw(cfg, model))
    dk = discard_kind(getattr(env, "num_actions", NUM_ACTIONS))
    rng = np.random.default_rng(seed)
    P, Y, D, G = [], [], [], []  # 組ごとの予測・答え・判断の番号・危ない局面か
    wins, gids, kidx, seats = [], [], [], []
    # 局ごとの和了した人（鍵は (game_id, kyoku_idx)、流局は −1）。学習の答え（rollout._s3_kyoku_ends）と同じく winners の 1 人目。
    # 2026-12-18 まで対局ごとに 1 人（最後の局の和了者）しか覚えず、半荘では前の局の行の答えがずれていた
    outcome: dict[tuple[int, int], int] = {}
    dec = 0
    b = env.observe()
    while not env.is_done:
        nrow = len(b["decision_id"])
        acts = np.zeros(nrow, np.int64)
        for s0 in range(0, nrow, 512):
            sub = {k: b[k][s0 : s0 + 512] for k in (*TENSOR_KEYS, "label_deal_in", "game_id", "kyoku_idx", "seat") if k in b}
            t = to_device(sub, TENSOR_KEYS, dev)
            with torch.no_grad():
                out = forward(model, t, False, critic=False)
            pr = torch.softmax(out.logits.float(), -1).cpu().numpy()
            c = np.cumsum(pr, 1)
            u = rng.random(len(pr))
            acts[s0 : s0 + len(pr)] = np.minimum((c < (u * c[:, -1])[:, None]).sum(1), pr.shape[1] - 1)
            pd = out.pred
            rows, aa = pd["rows"].cpu().numpy(), pd["acts"].cpu().numpy()
            dl = torch.sigmoid(pd["b"]["deal_in"]).cpu().numpy()
            kind = dk[aa]
            danger = sub["aux"][:, AUX_TENPAI][:, : n - 1].max(1) > 0.5
            seen = set()
            for j in np.nonzero(kind >= 0)[0]:
                key = (rows[j], kind[j])
                if key in seen:  # 立直の打牌と同じ牌の打牌は1つに
                    continue
                seen.add(key)
                P.append(dl[j])
                Y.append(sub["label_deal_in"][rows[j], kind[j]])
                D.append(dec + rows[j])
                G.append(danger[rows[j]])
            sel = acts[s0 : s0 + len(pr)][rows] == aa
            wp = torch.softmax(pd["b"]["winner"], -1).cpu().numpy()
            for j in np.nonzero(sel)[0]:
                wins.append(wp[j])
                gids.append(int(sub["game_id"][rows[j]]))
                kidx.append(int(sub["kyoku_idx"][rows[j]]))
                seats.append(int(sub["seat"][rows[j]]))
            dec += len(pr)
        b = env.step(b["decision_id"], acts)
        for r in b.get("kyoku_ends", []):
            ws = list(r["winners"])
            outcome[(int(r["game_id"]), int(r["kyoku_idx"]))] = int(ws[0]) if ws else -1
    P, Y, D, G = (np.array(x) for x in (P, Y, D, G))

    def rank_stats(m):
        top, auc = [], []
        for d_ in np.unique(D[m]):
            mm = m & (D == d_)
            y_, p_ = Y[mm], P[mm]
            if y_.min() == y_.max():
                continue
            top.append(float(y_[np.argmax(p_)] > 0.5))
            pos, neg = p_[y_ > 0.5], p_[y_ < 0.5]
            auc.append(float(((pos[:, None] > neg[None, :]).sum() + 0.5 * (pos[:, None] == neg[None, :]).sum()) / (len(pos) * len(neg))))
        return {"decisions_with_both": len(top), "top_is_deal_in": float(np.mean(top)) if top else None, "auc_mean": float(np.mean(auc)) if auc else None}

    out = {"games": games, "pairs": int(len(P)), "label_rate": float(Y.mean()) if len(Y) else None}
    for name, m in (("all", np.ones(len(P), bool)), ("danger", G.astype(bool))):
        out[name] = {"pairs": int(m.sum()), "ece": ece(P[m], Y[m]), "calibration": calib_table(P[m], Y[m]), **rank_stats(m)}
    out["isotonic_map"] = isotonic_map(P, Y)
    if wins:
        wr, ok = winner_labels(gids, kidx, seats, outcome, n)
        w = np.array(wins)[ok]
        wr = wr[ok]
        out["winner"] = {"rows": int(len(wr)), "rows_without_kyoku_end": int((~ok).sum()), "self_win_ece": ece(w[:, 0], (wr == 0).astype(float)),
                         "brier": float(((w - np.eye(n + 1)[wr]) ** 2).sum(1).mean()),
                         "top_ece": ece(w.max(1), (w.argmax(1) == wr).astype(float))}
    return out


# D-134：あがり役の答えの並び（mj-core の `Yaku` のドラより前、46）
YAKU_NAMES = (
    "riichi", "double_riichi", "ippatsu", "menzen_tsumo", "pinfu", "tanyao", "iipeikou", "yakuhai_haku", "yakuhai_hatsu", "yakuhai_chun",
    "yakuhai_bakaze", "yakuhai_jikaze", "yakuhai_north", "haitei", "houtei", "rinshan", "chankan", "chiitoitsu", "chanta", "ittsu",
    "sanshoku", "sanshoku_doukou", "toitoi", "sanankou", "sankantsu", "shousangen", "honroutou", "honitsu", "junchan", "ryanpeikou",
    "chinitsu", "tenhou", "chiihou", "kokushi", "kokushi13", "suuankou", "suuankou_tanki", "daisangen", "shousuushii", "daisuushii",
    "tsuuiisou", "ryuuiisou", "chinroutou", "chuuren", "junsei_chuuren", "suukantsu",
)
assert len(YAKU_NAMES) == YAKU_LABELS


def yaku_names() -> tuple[str, ...]:
    return YAKU_NAMES


def _kind_names() -> tuple[str, ...]:
    from .stats import TILE_NAMES

    return tuple(x for x in TILE_NAMES if not x.endswith("r"))


# 牌の種類 0〜33 の表記（赤の区別なし）
KIND_NAMES = _kind_names()


def annotation(out, li: int, chosen: int, n: int, names: list[str], full: bool = True) -> dict | None:
    """D-134：注釈の `predict`（LOG_FORMAT §6.1）。out は forward の出力、li はその中の行。full なら全部の候補の予測と切る前の読みも"""
    pd = getattr(out, "pred", None)
    if pd is None:
        return None
    if not len(DISCARD_KIND):
        _init_discard_kind()
    rows = pd["rows"]
    js = torch.nonzero(rows == li).flatten().tolist()
    if not js:
        return None
    b = pd["b"]
    sc = pd.get("delta_scale", 10000.0)
    r: dict = {}
    cands = []
    for j in js:
        act = int(pd["acts"][j])
        w = [round(float(x), 4) for x in torch.softmax(b["winner"][j].float(), -1)]
        dk = int(DISCARD_KIND[act])
        di = round(float(torch.sigmoid(b["deal_in"][j].float())), 4) if dk >= 0 else None
        if act == chosen:
            r["winner"] = w
            if di is not None:
                r["deal_in"] = di
        if full:
            c = {"action": names[act]}
            if di is not None:
                c["deal_in"] = di
                # D-151：相手ごとの「今この牌でロンされる確率」（相対の席 1〜、放銃はこれを 1 − Π(1 − p) で合わせたもの）
                if "deal_in_by" in b:
                    c["deal_in_by"] = [round(float(x), 4) for x in b["deal_in_by"][j].float()]
            c["winner"] = w
            # 点に戻す（CURRICULUM_V2 §17.8.16：割る数は model.delta_scale）
            c["delta"] = [int(round(float(x) * sc)) for x in b["delta"][j].float()]
            c["delta_given_winner"] = [[int(round(float(x) * sc)) for x in row] for row in b["delta_given_winner"][j].float()]
            cands.append(c)
    if full:
        r["candidates"] = cands
        k = n - 1
        sh = torch.softmax(out.shanten[li, :k].float(), -1)
        tp = torch.sigmoid(out.tenpai[li, :k].float())
        wt = torch.sigmoid(out.waits[li, :k].float())
        hexp = out.hand_exp[li, :k].float()
        yk = pd["a"]["yaku"][li, :k].float()
        reads = []
        for o in range(k):
            top_w = torch.argsort(wt[o], descending=True)[:5].tolist()
            top_y = torch.argsort(yk[o], descending=True)[:5].tolist()
            reads.append({"seat_rel": o + 1, "shanten": [round(float(x), 4) for x in sh[o]], "tenpai": round(float(tp[o]), 4),
                          "waits": [[KIND_NAMES[t], round(float(wt[o, t]), 4)] for t in top_w if float(wt[o, t]) >= 0.01],
                          "yaku": [[YAKU_NAMES[y], round(float(yk[o, y]), 4)] for y in top_y if float(yk[o, y]) >= 0.01],
                          "hand": [[KIND_NAMES[t], round(float(hexp[o, t]), 3)] for t in range(NUM_KINDS) if float(hexp[o, t]) >= 0.05]})
        r["reads"] = reads
    return r
