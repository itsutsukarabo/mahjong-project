"""予測の作りの直し（案 1、D-151〜D-153、docs/research/PREDICT_CONSISTENCY.md §6）。`model.predict_v2` のとき使う。

段 A（切る前の読み）：相手ごとの理解 u_j を 1 つ作り、そこから読みを一緒に出す（相手ごとに同じ頭）
- u_j ＝ MLP([幹の先頭の出力 h, 幹のトークンへの相手ごとの注意の出力, 相手ごとの見えている事実（安全な牌 34・立直・門前の枚数）])
- シャンテン数（10 クラス）。聴牌 ＝ 0 シャンテンのクラスの確率（D-152：答えはルールの聴牌。立直している相手は聴牌 1、ルールの事実）
- 待ち ＝ 聴牌 × P(待ち k ｜ 聴牌)（待ち ≤ 聴牌は作りで守る）
- 所持牌：相手ごとの門前の枚数と、牌の種類ごとの見えていない枚数を、相手と山に配る（Sinkhorn）。相手ごとの合計 ＝ 門前の枚数、
  種類ごとの合計 ＝ 見えていない枚数、山の残り ≥ 0 を作りで守る
- 役（46）、流局したときの聴牌（自分と相手。局の結果の答えなので、幹と u_j から切り離して学ぶ）

段 B（読みから順序立てて）
- 相手 j から牌の種類 k でロンされる確率 p_jk ＝ 聴牌_j × P(待ち k｜聴牌_j) × P(ロンできる｜j, k) × (1 − 安全_jk)（安全はエンジンの事実）
- 放銃 D_k ＝ 1 − Π_j (1 − p_jk)。牌の種類ごとに 1 回だけ計算し、同じ牌の候補（打牌・立直・手出し・ツモ切り・赤 5）で共有する
- 和了する人：今ロンされる分（D_k を p_jk の割合で分ける）＋ (1 − D_k) × 後で和了する割合（自分・他家・流局で足して 1）
- 和了した人ごとの点数の移動：和了した人 ＝ 局の始めの供託 ＋ 打点（> 0）、ほかの人がその打点を分けて払う（合計 ＝ 局の始めの供託）
- 局の点数の移動の期待値 ＝ Σ 和了する人 × 和了した人ごとの移動 ＋ 流局の確率 × 流局したときの移動（聴牌料の期待値 − 払った立直棒）
勾配（D-153）：放銃の答え（相手ごと・全体）は読みと幹に流す。局の結果の答え（和了する人・点数の移動・流局したときの聴牌）は、
幹にも段 A にも流さない（入力を止める。D-116）
"""

from __future__ import annotations

import torch
from torch import nn

from .predict import CF, MAX_OPP, YAKU_LABELS

NUM_KINDS = 34
SHANTEN_CLASSES = 10
OPP_FACT_WIDTH = NUM_KINDS + 2
# 2026-12-10：観測の事実の幅（mj-features の OPP_FACT_WIDTH）。末尾に通った牌 34 と役牌の副露 6（白・發・中・場風・自風・北）を足した
OPP_FACT_FULL = OPP_FACT_WIDTH + NUM_KINDS + 6
YAKUHAI_FACT_LABELS = ("yakuhai_haku", "yakuhai_hatsu", "yakuhai_chun", "yakuhai_bakaze", "yakuhai_jikaze", "yakuhai_north")
TABLE_FACTS = 4
SINKHORN_ITERS = 30


def mlp(i: int, h: int, o: int) -> nn.Sequential:
    return nn.Sequential(nn.Linear(i, h), nn.GELU(), nn.Linear(h, h), nn.GELU(), nn.Linear(h, o))


def allocate(w_opp: torch.Tensor, w_wall: torch.Tensor, conc: torch.Tensor, present: torch.Tensor, unseen: torch.Tensor,
             iters: int = SINKHORN_ITERS) -> tuple[torch.Tensor, torch.Tensor]:
    """見えていない牌を相手と山に配る（Sinkhorn）。w_opp (B, 3, 34)・w_wall (B, 34) は正の重み、conc (B, 3) は門前の枚数、present (B, 3) は
    いる相手、unseen (B, 34) は見えていない枚数。返り値：相手の所持牌の期待値 (B, 3, 34)（行の合計 ＝ conc）、山の残り (B, 34)。
    最後に行をそろえるので、相手ごとの合計は正確、種類ごとの合計は繰り返しの数だけ近づく"""
    avail = (unseen > 0).float()
    m = torch.cat([w_opp * present.unsqueeze(-1), w_wall.unsqueeze(1)], 1) * avail.unsqueeze(1) + 1e-12 * avail.unsqueeze(1)
    rows = torch.cat([conc * present, (unseen.sum(-1) - (conc * present).sum(-1)).clamp(min=0).unsqueeze(-1)], 1)  # (B, 4)
    for _ in range(iters):
        m = m * (unseen / m.sum(1).clamp(min=1e-12)).unsqueeze(1)
        m = m * (rows / m.sum(2).clamp(min=1e-12)).unsqueeze(-1)
    return m[:, :MAX_OPP], m[:, MAX_OPP]


def noten_expectation(t: torch.Tensor, total: torch.Tensor, n: int) -> torch.Tensor:
    """流局したときの聴牌料の期待値（相対の席の順、n 人）。t (B, n) は各人が流局のとき聴牌している確率（独立とみなす）、total (B,) は聴牌料の合計。
    聴牌の人数が 0 か n なら移動なし。それ以外は聴牌の人が total / 聴牌の人数を受け取り、ノーテンの人が total / ノーテンの人数を払う"""
    out = torch.zeros_like(t)
    for mask in range(1, 2**n - 1):
        bits = torch.tensor([(mask >> i) & 1 for i in range(n)], device=t.device, dtype=t.dtype)
        p = torch.prod(torch.where(bits.bool(), t, 1 - t), -1)  # (B,)
        k = float(bin(mask).count("1"))  # 聴牌の人数（2026-12-31：テンソルから読まない形に。ONNX の書き出しのため。値は bits.sum() と同じ）
        gain = torch.where(bits.bool(), total.unsqueeze(-1) / k, -total.unsqueeze(-1) / (n - k))
        out = out + p.unsqueeze(-1) * gain
    return out


def delta_units(rules: str, overrides: str, scale: float) -> tuple[float, float]:
    """CURRICULUM_V2 §17.8.16：段 B の点の移動の単位（点 ÷ scale）での (供託 1 本の値, 聴牌料の掛ける数)。
    供託 1 本 ＝ ルールの points.riichi_deposit ÷ scale。聴牌料：観測の table_facts[2] は 聴牌料の合計 ÷ points_scale（mj-features obs.rs
    points_scale：fu_han 10000・han_linear 100）なので、× points_scale ÷ scale で段 B の単位にする。
    rules が空（この欄の前のモデルのファイル）なら前の決まった値 (0.1, 1.0)（割る数 10000 のときだけ）"""
    if not rules:
        if scale != 10000.0:
            raise ValueError(f"model.delta_scale = {scale} needs model.delta_rules (the rules of the games)")
        return 0.1, 1.0
    import mj_py

    keys = mj_py.rules_x3_keys()
    v = mj_py.rules_x3(rules, overrides)
    # rules_x3 の点の項目は決まった 10000 で割ってある（±4 で切る）。聴牌料の合計で、割る数が 10000 であることを確かめる
    noten = max(mj_py.noten_deltas(rules, overrides, [True] + [False] * 2))
    got = round(v[keys.index("points.noten_penalty_total")] * 10000)
    if got != noten:
        raise ValueError(f"delta_units: rules_x3 noten_penalty_total {got} != noten_deltas {noten} ({rules})")
    dep = round(v[keys.index("points.riichi_deposit")] * 10000)
    if not 0 <= dep < 40000:
        raise ValueError(f"delta_units: riichi_deposit {dep} out of the readable range ({rules})")
    points_scale = 100.0 if v[keys.index("points.scoring=han_linear")] > 0.5 else 10000.0
    return dep / scale, points_scale / scale


# OBS_V2 §4：打点の区分（mj-core の limit_class：満貫未満・満貫・跳満・倍満・三倍満・役満）
WIN_CLASSES = 6
# CURRICULUM_V2 §9.2：放銃の打点の翻の段（0 当たらない・1〜4 翻〔満貫未満〕・5 満貫・6 跳満・7 倍満・8 三倍満・9 役満）
HAN_STEPS = 10


class PredictV2(nn.Module):
    def __init__(self, d: int, num_players: int, hidden: int = 128, u_dim: int = 128, act_emb: int = 32, heads: int = 4,
                 fact_width: int = OPP_FACT_WIDTH, yakuhai_fixed: bool = False, tenpai_bce: bool = False, win_class: bool = False,
                 han_step: bool = False, num_actions: int = 325):
        super().__init__()
        if fact_width not in (OPP_FACT_WIDTH, OPP_FACT_FULL):
            raise ValueError(f"opp_fact_width must be {OPP_FACT_WIDTH} or {OPP_FACT_FULL}")
        if yakuhai_fixed and fact_width != OPP_FACT_FULL:
            raise ValueError("yakuhai_fixed needs opp_fact_width = 76 (the yakuhai meld facts)")
        self.n = num_players
        self.fact_width = fact_width
        # CURRICULUM_V2 §17.8.16：点の移動の単位（set_delta_units で入れる。重みではないのでモデルのファイルには入らない）
        self.delta_scale, self.stick, self.noten_mul = 10000.0, 0.1, 1.0
        self.yakuhai_fixed = yakuhai_fixed
        if yakuhai_fixed:
            from .predict import YAKU_NAMES

            self.register_buffer("yakuhai_idx", torch.tensor([YAKU_NAMES.index(x) for x in YAKUHAI_FACT_LABELS]), persistent=False)
        self.query = nn.Parameter(torch.randn(MAX_OPP, d) * 0.02)
        self.attn = nn.MultiheadAttention(d, heads, batch_first=True)
        self.u = mlp(2 * d + fact_width, hidden, u_dim)
        # 段 A の頭（相手ごとに同じ）
        self.shanten = nn.Linear(u_dim, SHANTEN_CLASSES)
        # 2026-12-11（聴牌のずれの直し ①）：聴牌だけの出力（シャンテン数の 10 クラスの取り合いから外す。門前のダマの聴牌を低く見ていた）
        self.tenpai_head = nn.Linear(u_dim, 1) if tenpai_bce else None
        self.wait = nn.Linear(u_dim, NUM_KINDS)
        self.ron_ok = nn.Linear(u_dim, NUM_KINDS)
        self.yaku = nn.Linear(u_dim, YAKU_LABELS)
        self.hand = nn.Linear(u_dim, NUM_KINDS)
        self.wall = nn.Linear(d, NUM_KINDS)
        # 流局したときの聴牌（局の結果の答え。止めた入力で学ぶ）
        self.draw_opp = nn.Linear(u_dim, 1)
        self.draw_self = mlp(d, hidden, 1)
        # 結果の予測（止めた入力）
        # 行動の番号の数（広い卓は 370。CURRICULUM_V2 §17.2）
        self.act = nn.Embedding(num_actions, act_emb)
        # 入力：h・行動の埋め込み・候補の特徴・相手ごとの読みの要約（聴牌・今この牌でロンされる確率）・今ロンされる確率・卓の事実
        b_in = d + act_emb + CF + 2 * MAX_OPP + 1 + TABLE_FACTS
        self.b_out = mlp(b_in, hidden, hidden)
        n1 = num_players + 1
        self.later = nn.Linear(hidden, n1)
        self.gain = nn.Linear(hidden, num_players)
        self.payer = nn.Linear(hidden, num_players * num_players)
        # OBS_V2 §4（B6 の 2）：打点の区分の頭。候補ごと × 和了する人（相対の席）× 区分 6 の「その人が和了したとき」の条件つきの確率（ロジット）。
        # 入力は段 B と同じものを全部止めて、別の小さなネットワークを通す（幹・段 A・b_out・行動の埋め込みに流さない。§5 ①：方策には渡さない）
        self.win_class = mlp(b_in, hidden, num_players * WIN_CLASSES) if win_class else None
        # CURRICULUM_V2 §9.2（オーナー 2026-12-19）：放銃の打点の翻の段の頭。候補ごと × 相手（相対の席 1〜n−1）× 10 区分のロジット。
        # 入力は段 B と同じものを全部止めて別の小さなネットワークを通す（win_class と同じ。幹・段 A・b_out・方策に流さない。まず測るだけ）
        self.han_step = mlp(b_in, hidden, (num_players - 1) * HAN_STEPS) if han_step else None

    # ---- 段 A
    def stage_a(self, h: torch.Tensor, y: torch.Tensor, pad: torch.Tensor, opp_facts: torch.Tensor, unseen: torch.Tensor) -> dict:
        b = h.shape[0]
        q = self.query.unsqueeze(0).expand(b, -1, -1)
        att, _ = self.attn(q, y.float(), y.float(), key_padding_mask=pad, need_weights=False)
        # 学習したときの幅だけ読む（観測は常に OPP_FACT_FULL。s2d までのモデルは先頭の 36 だけ）
        of = opp_facts.float()[..., : self.fact_width]
        safe, riichi, conc = of[..., :NUM_KINDS], of[..., NUM_KINDS], of[..., NUM_KINDS + 1] * 13.0
        present = (torch.arange(MAX_OPP, device=h.device) < self.n - 1).float().expand(b, -1)
        u = self.u(torch.cat([h.float().unsqueeze(1).expand(-1, MAX_OPP, -1), att.float(), of], -1))  # (B, 3, u)
        sh_logit = self.shanten(u)
        sh = torch.softmax(sh_logit, -1)
        # 立直している相手は聴牌（ルールの事実）：0 シャンテンのクラスに置く
        one = torch.zeros_like(sh)
        one[..., 1] = 1.0
        sh = torch.where(riichi.unsqueeze(-1) > 0.5, one, sh)
        if self.tenpai_head is not None:
            # 聴牌の専用の出力（立直している相手は 1）
            tp = torch.sigmoid(self.tenpai_head(u).squeeze(-1).float())
            tenpai = torch.where(riichi > 0.5, torch.ones_like(tp), tp) * present
        else:
            tenpai = sh[..., 1] * present
        wait_c = torch.sigmoid(self.wait(u))
        waits = tenpai.unsqueeze(-1) * wait_c
        ron_ok = torch.sigmoid(self.ron_ok(u))
        p_ron = waits * ron_ok * (1.0 - safe) * present.unsqueeze(-1)  # (B, 3, 34)
        hand, wall = allocate(torch.exp(self.hand(u).clamp(-20, 20)), torch.exp(self.wall(h.float()).clamp(-20, 20)), conc, present, unseen)
        ud = u.detach()
        draw_t = torch.cat([torch.sigmoid(self.draw_self(h.float().detach())), torch.sigmoid(self.draw_opp(ud).squeeze(-1))], -1)  # (B, 1 + 3)
        yaku_logit = self.yaku(u)
        yaku = torch.sigmoid(yaku_logit)
        if self.yakuhai_fixed:
            # L3：役牌の副露がある相手は、和了したときその役牌の役が必ず付く（ルールの事実。立直している相手を聴牌に置くのと同じ）
            fixed = of[..., OPP_FACT_WIDTH + NUM_KINDS :]  # (B, 3, 6)
            cur = yaku[..., self.yakuhai_idx]
            yaku = yaku.index_copy(-1, self.yakuhai_idx, torch.where(fixed > 0.5, torch.ones_like(cur), cur))
            big = torch.full_like(yaku_logit[..., self.yakuhai_idx], 30.0)
            yaku_logit = yaku_logit.index_copy(-1, self.yakuhai_idx, torch.where(fixed > 0.5, big, yaku_logit[..., self.yakuhai_idx]))
        return {"u": u, "shanten_logit": sh_logit, "shanten": sh, "tenpai": tenpai, "wait_cond": wait_c, "waits": waits, "ron_ok": ron_ok,
                "p_ron": p_ron, "deal_in_kind": 1.0 - torch.prod(1.0 - p_ron, 1), "hand_exp": hand, "wall": wall,
                "yaku_logit": yaku_logit, "yaku": yaku, "draw_tenpai": draw_t[:, : self.n], "present": present,
                "riichi": riichi, "safe": safe}

    def set_delta_units(self, rules: str, overrides: str, scale: float) -> None:
        self.stick, self.noten_mul = delta_units(rules, overrides, float(scale))
        self.delta_scale = float(scale)

    # ---- 段 B
    def stage_b(self, h: torch.Tensor, a: dict, cand_x: torch.Tensor, table_facts: torch.Tensor, rows: torch.Tensor, acts: torch.Tensor,
                discard_kind: torch.Tensor, cf_index: torch.Tensor) -> dict:
        n = self.n
        dk = discard_kind[acts]  # (P,)
        is_d = dk >= 0
        dkc = dk.clamp(min=0)
        p_now = a["p_ron"][rows, :, dkc] * is_d.unsqueeze(-1).float()  # (P, 3)
        deal_in = a["deal_in_kind"][rows, dkc] * is_d.float()  # (P,)
        idx = cf_index[acts]
        cx = cand_x[rows].float()
        f = torch.where(idx >= 0, cx.gather(1, idx.clamp(min=0)), torch.zeros((), device=cx.device))
        tf = table_facts[rows].float()
        x = torch.cat([h[rows].float().detach(), self.act(acts), f, a["tenpai"][rows].detach(), p_now.detach(), deal_in.detach().unsqueeze(-1),
                       tf], -1)
        z = self.b_out(x)
        wc = self.win_class(x.detach()).view(-1, n, WIN_CLASSES) if self.win_class is not None else None
        hs = self.han_step(x.detach()).view(-1, n - 1, HAN_STEPS) if self.han_step is not None else None
        # 和了する人（相対の席：自分 0・相手 1〜n−1・流局 n）
        later = torch.softmax(self.later(z), -1)
        # 2026-12-31（ONNX の書き出し、Q-学習-1）：長さがデータで決まる torch.zeros(len(rows), …) と、その一部への書き込みをやめ、
        # 0 の列と cat でつなぐ（値は前と 1 ビットも同じ。tests/test_predict_v2.py の test_stage_b_onnx_forms_bit_equal）
        tot = p_now[:, : n - 1].detach().sum(-1, keepdim=True).clamp(min=1e-12)
        zero = torch.zeros_like(deal_in).unsqueeze(-1)  # (P, 1)
        now = torch.cat([zero, deal_in.detach().unsqueeze(-1) * p_now[:, : n - 1].detach() / tot, zero], -1)  # (P, n + 1)
        winner = now + (1.0 - deal_in.detach()).unsqueeze(-1) * later
        # 和了した人ごとの点数の移動（点 ÷ delta_scale）：和了した人 ＝ 局の始めの供託 ＋ 打点、ほかの人が打点を分けて払う
        k0 = tf[:, 3] * self.stick
        gain = nn.functional.softplus(self.gain(z))  # (P, n)
        pay = self.payer(z).view(-1, n, n)
        eye = torch.eye(n, device=z.device, dtype=torch.bool)
        pay = torch.softmax(pay.masked_fill(eye.unsqueeze(0), -1e9), -1)  # 和了した人 w の行：ほかの人の払う割合
        dgw = -gain.unsqueeze(-1) * pay
        # 2026-12-31：torch.diag_embed（ONNX にない）の代わりに、単位行列の位置で選ぶ（対角の外は +0 で diag_embed と同じ値）
        dgw = dgw + torch.where(eye.unsqueeze(0), (gain + k0.unsqueeze(-1)).unsqueeze(-1), torch.zeros((), device=z.device, dtype=gain.dtype))
        # 流局したときの移動：聴牌料の期待値 − 払った立直棒（自分と立直している相手。相対の席の順）
        draw_t = a["draw_tenpai"][rows]
        noten = noten_expectation(draw_t, tf[:, 2] if self.noten_mul == 1.0 else tf[:, 2] * self.noten_mul, n)
        sticks = torch.cat([tf[:, 1:2], a["riichi"][rows, : n - 1]], -1) * self.stick
        draw_delta = noten - sticks
        delta = (winner[:, :n].unsqueeze(-1) * dgw).sum(1) + winner[:, n:] * draw_delta
        logit = lambda p: torch.log(p.clamp(1e-7, 1 - 1e-7)) - torch.log1p(-p.clamp(1e-7, 1 - 1e-7))  # noqa: E731
        return {
            # 今までの頭と同じ形（ロジット）でも出す（注釈・通信簿・検品が同じ読み方で読める）
            "deal_in": logit(deal_in),
            "deal_in_prob": deal_in,
            "deal_in_by": p_now[:, : n - 1],
            "winner": torch.log(winner.clamp(min=1e-12)),
            "winner_prob": winner,
            "delta_given_winner": dgw,
            "delta": delta,
            "delta_log": torch.sign(delta) * torch.log1p(delta.abs()),
            "draw_delta": draw_delta,
            "later": later,
            **({"win_class": wc} if wc is not None else {}),
            **({"han_step": hs} if hs is not None else {}),
        }


def _bce(p: torch.Tensor, y: torch.Tensor) -> torch.Tensor:
    return nn.functional.binary_cross_entropy(p.float().clamp(1e-6, 1 - 1e-6), y.float())


def shanten_target(aux_shanten: torch.Tensor, tenpai_rule: torch.Tensor) -> torch.Tensor:
    """D-152：シャンテン数の答えのクラス（−1〜8 → 0〜9）を、聴牌のクラス（1）がルールの聴牌と一致するように直す。
    ルールの聴牌なら 1、形は 0 シャンテンでもルールの聴牌でない（雀魂三麻の純カラなど）なら 2（1 シャンテンと同じ扱い）"""
    cls = (aux_shanten.long() + 1).clamp(0, SHANTEN_CLASSES - 1)
    cls = torch.where(tenpai_rule > 0.5, torch.ones_like(cls), torch.where(cls == 1, torch.full_like(cls, 2), cls))
    return cls


def read_losses(pred: dict, t: dict, n: int) -> dict[str, torch.Tensor]:
    """D-151：段 A の読みの損失（今までの補助タスクの名前：opp_hand・opp_shanten・opp_tenpai・opp_waits）。幹と相手ごとの理解に流す"""
    from .model import AUX_HAND, AUX_SHANTEN, AUX_WAITS

    a = pred["a"]
    k = n - 1
    aux = t["aux"]
    b = aux.shape[0]
    hand = aux[:, AUX_HAND].view(b, 3, NUM_KINDS)[:, :k].float()
    waits = aux[:, AUX_WAITS].view(b, 3, NUM_KINDS)[:, :k].float()
    tr = t["label_tenpai_rule"][:, :k].float()
    cls = shanten_target(aux[:, AUX_SHANTEN][:, :k], tr)
    return {
        "opp_hand": nn.functional.mse_loss(a["hand_exp"][:, :k].float(), hand),
        "opp_shanten": nn.functional.cross_entropy(a["shanten_logit"][:, :k].reshape(-1, SHANTEN_CLASSES).float(), cls.reshape(-1)),
        "opp_tenpai": _bce(a["tenpai"][:, :k], tr),
        "opp_waits": _bce(a["waits"][:, :k], waits),
    }


def predict_losses_v2(pred: dict, t: dict, n: int, keys: tuple[str, ...]) -> dict[str, torch.Tensor]:
    """D-151 の損失。yaku・deal_in・ron_by は今のミニバッチ（読みと幹に流す、D-153）、winner・delta・draw_tenpai はためた終わった対局
    （入力を止めてあるので、幹と段 A には流れない。D-116）"""
    import torch.nn.functional as F

    a, b, rows, acts = pred["a"], pred["b"], pred["rows"], pred["acts"]
    k = n - 1
    out: dict[str, torch.Tensor] = {}
    if "yaku" in keys and "yaku" in t:
        yh = t["yaku_has"][:, :k].float()
        ly = F.binary_cross_entropy_with_logits(a["yaku_logit"][:, :k].float(), t["yaku"][:, :k].float(), reduction="none").mean(-1)
        out["yaku"] = (ly * yh).sum() / yh.sum().clamp(min=1)
    if "ron_by" in keys and "label_ron_by" in t:
        out["ron_by"] = _bce(a["p_ron"][:, :k], t["label_ron_by"][:, :k])
    if "deal_in" in keys and "label_deal_in" in t:
        from .predict import DISCARD_KIND, _init_discard_kind

        _init_discard_kind()
        dk = DISCARD_KIND.to(acts.device)[acts]
        m = dk >= 0
        if m.any():
            out["deal_in"] = _bce(b["deal_in_prob"][m], t["label_deal_in"][rows[m], dk[m]])
    if "outcome_ok" in t and "action" in t and ("winner" in keys or "delta" in keys):
        m = (acts == t["action"][rows]) & t["outcome_ok"][rows]
        if m.any():
            r = rows[m]
            w = t["winner_rel"][r]
            dl = t["delta_rel"][r].float()
            if "winner" in keys:
                out["winner"] = -torch.log(b["winner_prob"][m].gather(1, w.unsqueeze(1)).clamp(min=1e-12)).mean()
            if "delta" in keys:
                sc = pred.get("delta_scale", 10000.0)
                d = F.mse_loss(b["delta"][m], dl / sc) + F.mse_loss(b["delta_log"][m], torch.sign(dl) * torch.log1p(dl.abs() / sc))
                won = w < n
                if won.any():
                    d = d + F.mse_loss(b["delta_given_winner"][m][won, w[won]], dl[won] / sc)
                out["delta"] = d
    if "win_class" in keys and "win_class" in b and "win_class_rel" in t and "outcome_ok" in t and "action" in t:
        # OBS_V2 §4：和了した人ごとの区分（ダブロンは両方）。答えのない行・和了のない人は入れない
        m = (acts == t["action"][rows]) & t["outcome_ok"][rows]
        if m.any():
            y = t["win_class_rel"][rows[m]]  # (M, n)、−1 は和了なし
            won = y >= 0
            if won.any():
                out["win_class"] = F.cross_entropy(b["win_class"][m][won].float(), y[won])
    if "han_step" in keys and "han_step" in b and "label_han_step" in t:
        y, m = han_step_target(pred, t, n)
        if m.any():
            out["han_step"] = F.cross_entropy(b["han_step"][m].float(), y[m].long())
    if "draw_tenpai" in keys and "draw_ok" in t:
        ok = t["draw_ok"].bool()
        if ok.any():
            out["draw_tenpai"] = _bce(a["draw_tenpai"][ok], t["draw_tenpai_rel"][ok])
    return out


def han_step_target(pred: dict, t: dict, n: int) -> tuple[torch.Tensor, torch.Tensor]:
    """CURRICULUM_V2 §9.2：段 B の候補（打牌・立直の宣言牌）ごと × 相手（n−1）の翻の段の答えと、答えのある所の印（候補 P × n−1）"""
    tile = pred["act_tile37"][pred["acts"]]
    rows = pred["rows"]
    lab = t["label_han_step"][rows, : n - 1, tile.clamp(min=0)]
    return lab, (tile >= 0).unsqueeze(-1) & (lab >= 0)


def han_step_sums(pred: dict, t: dict, n: int) -> dict[str, torch.Tensor]:
    """§9.2 の測り（1 更新の学習の行の、学ぶ前の候補）：Brier・区分ごとの数と予測の和・「当たる」確率の較正（10 区切り）・当たったときの区分の
    予測（当たる確率で割った条件つき）と本当の数。和で返し、更新の終わりに han_step_summary でまとめる"""
    y, m = han_step_target(pred, t, n)
    p = torch.softmax(pred["b"]["han_step"].float(), -1)[m]
    y = y[m].long()
    oh = torch.nn.functional.one_hot(y, HAN_STEPS).float()
    hit_p = 1.0 - p[:, 0]
    hit_y = (y > 0).float()
    bins = (hit_p * 10).long().clamp(max=9)
    z = torch.zeros(10, device=p.device)
    hm = y > 0
    cond = p[hm, 1:] / hit_p[hm].clamp(min=1e-12).unsqueeze(-1)
    return {
        "n": torch.tensor(float(len(y)), device=p.device),
        "brier": ((p - oh) ** 2).sum(-1).sum(),
        "count": oh.sum(0),
        "p_sum": p.sum(0),
        "cal_n": z.index_add(0, bins, torch.ones_like(hit_p)),
        "cal_p": z.index_add(0, bins, hit_p),
        "cal_y": z.index_add(0, bins, hit_y),
        "hit_cond_p": cond.sum(0),
        "hit_count": oh[hm, 1:].sum(0),
    }


def han_step_summary(s: dict[str, torch.Tensor]) -> dict:
    """han_step_sums の和 → stats の predict_han_step。brier_base はその更新の区分の割合をそのまま予測にしたときの Brier（1 − Σ f²）"""
    n = float(s["n"])
    if n == 0:
        return {"n": 0}
    f = (s["count"] / n).tolist()
    cal_n = s["cal_n"].tolist()
    ece = sum(abs(float(cp) - float(cy)) for cp, cy in zip(s["cal_p"], s["cal_y"])) / n
    hits = float(s["hit_count"].sum())
    return {
        "n": int(n),
        "brier": float(s["brier"]) / n,
        "brier_base": 1.0 - sum(x * x for x in f),
        "freq": f,
        "pred_mean": (s["p_sum"] / n).tolist(),
        "hit_ece": ece,
        "hit_calib": [[int(c), float(cp) / c if c else None, float(cy) / c if c else None] for c, cp, cy in zip(cal_n, s["cal_p"], s["cal_y"])],
        "hits": int(hits),
        "given_hit_pred": (s["hit_cond_p"] / max(hits, 1.0)).tolist() if hits else None,
        "given_hit_freq": (s["hit_count"] / max(hits, 1.0)).tolist() if hits else None,
    }
