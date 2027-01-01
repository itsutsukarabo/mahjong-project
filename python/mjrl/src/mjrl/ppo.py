"""PPO の更新（RL_TRAINING §2.2）。損失の内訳と、補助タスクの損失が全体に占める割合（D-050）、
共有の幹にかかる勾配の大きさの項ごとの割合（D-061）を毎回記録する。
ミニバッチは乱数で混ぜるか、イベント列の長さの近い行でまとめる（D-063 案1、`ppo.length_grouped`）。"""

from __future__ import annotations

import time

import numpy as np
import torch

from .config import Config
from .model import MjModel, aux_losses
from .rollout import Rows, forward

AUX_NAMES = ("opp_hand", "opp_shanten", "opp_tenpai", "opp_waits")
_CALL_IDS: torch.Tensor | None = None


# 2026-12-14（本 2 の確かめ）：エントロピーを判断の種類ごとに記録する。種類は合法手で決め、前の方が優先（probes.random_regret.kind_of と同じ。
# テスト test_entropy_by_kind.py が同じことを確かめる）。合法手が 1 つの行は数えない。記録だけで、損失・勾配は変えない
ENT_KINDS = ("win", "kyushu", "ankan", "kakan", "daiminkan", "kita", "riichi", "pon", "discard", "other")
_KIND_HEADS = (("ron", "tsumo"), ("kyushu_kyuhai",), ("ankan",), ("kakan",), ("daiminkan",), ("kita",), ("reach",), ("pon",), ("dahai",))
_KIND_MASKS: torch.Tensor | None = None


def kind_masks() -> torch.Tensor:
    """(種類の数 − 1, 行動の数) の bool：その種類を決める行動（other は残り）"""
    global _KIND_MASKS
    if _KIND_MASKS is None:
        import mj_py

        from .model import NUM_ACTIONS_WIDE, action_names_for

        # 広い卓の名前（370）で作り、使う所で行動の数に切る（0〜324 はふつうの名前と同じ）
        head = [n.split(":")[0] for n in action_names_for(NUM_ACTIONS_WIDE)]
        _KIND_MASKS = torch.tensor([[h in hs for h in head] for hs in _KIND_HEADS])
    return _KIND_MASKS


def row_kinds(mask: torch.Tensor) -> torch.Tensor:
    """行ごとの種類の番号（ENT_KINDS の位置）。合法手が 2 つ未満の行は −1"""
    km = kind_masks()[:, : mask.shape[1]].to(mask.device)
    hit = (mask.unsqueeze(1) & km.unsqueeze(0)).any(-1)
    k = torch.where(hit.any(1), hit.float().argmax(1), torch.full_like(hit[:, 0], len(ENT_KINDS) - 1, dtype=torch.long))
    return torch.where(mask.sum(1) >= 2, k, torch.full_like(k, -1))


def call_ids() -> torch.Tensor:
    """ポン・大明槓の行動の番号（D-070：これが合法手にある判断が「鳴きの判断」）"""
    global _CALL_IDS
    if _CALL_IDS is None:
        import mj_py

        from .model import NUM_ACTIONS_WIDE, action_names_for

        # 広い卓の名前（370）で作る。使う所で行動の数より小さい番号だけを使う
        names = action_names_for(NUM_ACTIONS_WIDE)
        _CALL_IDS = torch.tensor([i for i, n in enumerate(names) if n.split(":")[0] in ("pon", "daiminkan")])
    return _CALL_IDS


def schedule_updates(cfg: Config) -> int:
    n = cfg.ppo.total_updates or cfg.stop_at_update
    if n <= 0:
        raise ValueError("ppo.total_updates = 0 needs stop_at_update（D-136：学習率・エントロピー係数を実験の長さで下げる）")
    return n


def policy_update_index(cfg: Config, update: int) -> int:
    """方策を学ぶ更新の番号（価値だけの期間を除いて 0 から。価値だけの期間の中は負）"""
    return update + cfg.ppo.schedule_offset - cfg.ppo.value_only_updates


def value_only(cfg: Config, update: int) -> bool:
    """CURRICULUM_V2 §8.1 の 4：この更新は価値の頭だけを学ぶか"""
    return cfg.ppo.schedule_form == "warmup_floor" and policy_update_index(cfg, update) < 0


def schedule(cfg: Config, update: int) -> tuple[float, float]:
    """学習率とエントロピー係数。"linear"（既定）は更新の回数で線形に下げる（D-136：下げきる回数は total_updates、0 なら実験の長さ stop_at_update）。
    "warmup_floor" は CURRICULUM_V2 §8.1・§13.5 の形（PpoCfg の説明）"""
    p = cfg.ppo
    if p.schedule_form == "linear":
        f = min((update + p.schedule_offset) / max(schedule_updates(cfg), 1), 1.0)
        return p.lr + (p.lr_final - p.lr) * f, p.ent_coef + (p.ent_coef_final - p.ent_coef) * f
    if p.schedule_form != "warmup_floor":
        raise ValueError(f"ppo.schedule_form = {p.schedule_form!r}")
    if p.total_updates <= 0:
        raise ValueError("ppo.schedule_form = 'warmup_floor' needs ppo.total_updates（段の予定の長さ。価値だけの期間を含めない）")
    u = policy_update_index(cfg, update)
    if u < 0:
        # 価値だけの期間：価値の頭は段の始めの学習率で学ぶ（エントロピーは使わない）
        return p.lr, 0.0
    w = max(p.warmup_updates, 0)
    end = p.decay_frac * p.total_updates
    if u < w:
        lr = p.lr * (u + 1) / w
    else:
        f = min(max((u - w) / max(end - w, 1.0), 0.0), 1.0)
        lr = p.lr + (p.lr_final - p.lr) * f
    if u < p.ent_hold or p.ent_decay_end <= p.ent_hold:
        ent = p.ent_coef if u < p.ent_hold or p.ent_decay_end <= 0 else p.ent_coef_final
    else:
        g = min((u - p.ent_hold) / (p.ent_decay_end - p.ent_hold), 1.0)
        ent = p.ent_coef + (p.ent_coef_final - p.ent_coef) * g
    return lr, ent


def kl_uniform_coef(cfg: Config, update: int) -> float:
    """CURRICULUM_V2 §18.6（B、Q-学習-9。オーナー 2027-01-01 22:50）：合法手の一様な分布との KL(一様 ‖ π) の重み β。
    ppo.kl_uniform が 0 なら 0（項を足さない。今の学習と同じ）。方策の更新 u（policy_update_index）が kl_uniform_hold より前は β0 のまま、
    その後は β0 × (hold ÷ u)^kl_uniform_power で 0 に近づける。kl_uniform_zero_at（> 0）からは 0。価値だけの期間は 0"""
    p = cfg.ppo
    if p.kl_uniform <= 0:
        return 0.0
    u = policy_update_index(cfg, update)
    if u < 0 or (p.kl_uniform_zero_at > 0 and u >= p.kl_uniform_zero_at):
        return 0.0
    h = max(p.kl_uniform_hold, 1)
    return p.kl_uniform if u < h else p.kl_uniform * (h / u) ** p.kl_uniform_power


def kl_uniform_rows(logp_all: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
    """行ごとの KL(一様 ‖ π) ＝ −(1/m) Σ_{合法手 a} log π(a) − log m（m は合法手の数。合法手の外は数えない）。
    ロジット c についての勾配は p_c − 1/m（合法手）・p_c（合法手の外。ロジットが −1e9 なので 0）で、損失を下げる向きの押しは β (1/m − p_c)。
    合法手が 1 つの行は 0"""
    m = mask.sum(-1).clamp(min=1).to(logp_all.dtype)
    s = torch.where(mask, logp_all, torch.zeros_like(logp_all)).sum(-1)
    return -s / m - torch.log(m)


def capped_backward(model, loss: torch.Tensor, cap: float) -> torch.Tensor:
    """D-172：今ある勾配（ほかの損失の和）に loss の勾配を足す。loss の勾配の大きさは、今ある勾配の大きさの cap 倍までに縮める（向きは同じ）。
    掛けた倍率を返す。今ある勾配が 0 なら縮めない"""
    ps = [q for q in model.parameters() if q.requires_grad]
    old = [q.grad for q in ps]
    for q in ps:
        q.grad = None
    loss.backward()
    norm = lambda gs: torch.stack([g.pow(2).sum() for g in gs if g is not None] or [torch.zeros((), device=loss.device)]).sum().sqrt()  # noqa: E731
    n0, n1 = norm(old), norm([q.grad for q in ps])
    f = torch.where(n0 > 0, (cap * n0 / n1.clamp(min=1e-12)).clamp(max=1.0), torch.ones_like(n0))
    for q, g in zip(ps, old):
        if q.grad is None:
            q.grad = g
        else:
            q.grad.mul_(f)
            if g is not None:
                q.grad.add_(g)
    return f


def minibatches(
    idx_all: torch.Tensor, lens: torch.Tensor, size: int, grouped: bool, gen: torch.Generator
) -> list[torch.Tensor]:
    """1エポックのミニバッチ（学習する行の番号の列）。grouped なら長さ（同じ長さの中は乱数）で並べて切り、ミニバッチの順番を混ぜる。
    端数の小さなミニバッチは前のものに含める（1行だけのミニバッチはアドバンテージの標準偏差が出ず NaN になる）"""
    n = len(idx_all)
    if grouped:
        order = torch.argsort(lens.float() + torch.rand(n, generator=gen))
    else:
        order = torch.randperm(n, generator=gen)
    bounds = list(range(0, n, size))
    if len(bounds) > 1 and n - bounds[-1] < size // 2:
        bounds.pop()
    ends = bounds[1:] + [n]
    chunks = [order[s:e] for s, e in zip(bounds, ends)]
    if grouped:
        chunks = [chunks[i] for i in torch.randperm(len(chunks), generator=gen).tolist()]
    dev = idx_all.device
    return [idx_all[c.to(dev)] for c in chunks]


def grad_norms(terms: dict[str, torch.Tensor], params: list[torch.nn.Parameter]) -> dict[str, torch.Tensor]:
    """項ごとに、共有の幹のパラメータにかかる勾配の大きさ（L2）。重みと係数を掛けた後の項で測る（D-061）"""
    out = {}
    for k, v in terms.items():
        gs = torch.autograd.grad(v, params, retain_graph=True, allow_unused=True)
        sq = [g.float().pow(2).sum() for g in gs if g is not None]
        out[k] = torch.stack(sq).sum().sqrt() if sq else torch.zeros((), device=v.device)
    return out


def update(
    cfg: Config,
    model: MjModel,
    opt: torch.optim.Optimizer,
    rows: Rows,
    adv: np.ndarray,
    ret: np.ndarray,
    train: np.ndarray,
    update_idx: int,
    num_players: int,
    gen: torch.Generator,
    recheck: dict | None = None,
    pred_extra: dict | None = None,
    pred_new: dict | None = None,
) -> dict[str, float]:
    p = cfg.ppo
    dev = rows.t["policy"].device
    if value_only(cfg, update_idx):
        return value_only_update(cfg, model, opt, rows, ret, train, update_idx, gen)
    lr, ent_coef = schedule(cfg, update_idx)
    klu_coef = kl_uniform_coef(cfg, update_idx)
    # "warmup_floor" のウォームアップの 1 回目は lr ÷ warmup_updates なので、組ごとの学習率の割合は段の始めの lr に対して取る
    lr0 = p.lr if p.schedule_form == "warmup_floor" else schedule(cfg, 0)[0]
    for g in opt.param_groups:
        # s3b：候補ごとの項 pred_policy3 だけは別の学習率（本体と同じ割合で下げる）
        # ppo.x_lr：OBS_V2 の足した欄を読む層（組 x）も同じ形
        g["lr"] = {"p3": p.p3_lr, "x": p.x_lr}[g["name"]] * lr / lr0 if g.get("name") in ("p3", "x") else lr
    idx_all = torch.from_numpy(np.nonzero(train)[0]).to(dev)
    adv_t = torch.from_numpy(adv).float().to(dev)
    ret_t = torch.from_numpy(ret).float().to(dev)
    aux_w = {k: getattr(cfg.aux, k) for k in AUX_NAMES}
    lens = rows.t["events_len"][idx_all].cpu()
    if p.adv_norm == "batch":
        a_all = adv_t[idx_all]
        a_mean, a_std = a_all.mean(), a_all.std(correction=0) + 1e-8
    elif p.adv_norm != "minibatch":
        raise ValueError(f"ppo.adv_norm = {p.adv_norm!r}")
    trunk = model.trunk_parameters()
    # D-151：段 A の相手ごとの理解（注意・u の MLP）にかかる勾配の項ごとの大きさ（読みの頭どうしの取り合いの見張り）
    shared_a = [*model.predict2.attn.parameters(), model.predict2.query, *model.predict2.u.parameters()] if getattr(model, "predict2", None) is not None else []
    gacc_a: dict[str, torch.Tensor] = {}
    cids = call_ids()
    cids = cids[cids < int(model.dims.num_actions)].to(dev)
    gacc: dict[str, torch.Tensor] = {}
    gcount = 0
    # ppo.grad_share_all：幹の全体の勾配（クリップの前）と、打ち比べの項 ÷ 全体（ミニバッチごとの比の和）
    gall_sum, gall_ratio_sum, gall_ratio_n = 0.0, 0.0, 0
    acc: dict[str, torch.Tensor] = {}
    hs_acc: dict[str, torch.Tensor] = {}
    skipped = 0
    count = 0
    stopped_epoch = p.epochs
    # 1 更新の重みの合計（係数 × 使った回数）の記録：枝分かれの結果の項と、頭の本来の delta の損失（ためた対局、D-116）。STAGE3_PLAN §11.5
    branch_sum = outcome_sum = 0.0
    # D-117：学ぶ前の損失（この更新で初めて見る行）。結果の予測はこの回にためた行（pred_new）で
    heads_pre = _heads_check(model, rows, idx_all, ret_t, pred_new, num_players, p, update_idx) if p.heads_check_rows else {}
    # §11.5 の (A) の (c)（recheck.log_move_kl）：この更新で、recheck の判断の行と PPO の行の方策がどれだけ動いたか（学ぶ前と後の KL）を記録する
    move = None
    if recheck is not None and cfg.recheck.log_move_kl:
        from .recheck_train import move_rows, policy_logp

        move = move_rows(rows, recheck, idx_all, update_idx)
        move = (move, [policy_logp(model, t, p.bf16) for t in move])
    model.train()
    for epoch in range(p.epochs):
        kls = []
        mbs = minibatches(idx_all, lens, p.minibatch, p.length_grouped, gen)
        # D-170：recheck.spread なら完了した判断を全部のミニバッチに分ける（乱数 gen を使うのはこの設定のときだけ）
        rc_parts = None
        if recheck is not None and cfg.recheck.spread:
            from .recheck_train import repeat_batch, split_batch

            k = cfg.recheck.rows_per_minibatch
            rc_parts = repeat_batch(recheck, len(mbs), k, gen) if k else split_batch(recheck, len(mbs), gen)
        if recheck is not None and cfg.recheck.weight_once:
            # §11.5 の 3：使うたびの重みを使う回数で割る（spread でなければ、全部をエポックの最初のミニバッチに 1 回、今までと同じ大きさで）
            from .recheck_train import once_scale, take_batch

            if rc_parts is None:
                rc_parts = [take_batch(recheck, torch.arange(len(recheck["weight"])), 1.0)] + [None] * (len(mbs) - 1)
            rc_parts = once_scale(rc_parts, recheck, p.epochs)
        # predict_loss.branch_per_update（2026-12-15）：枝分かれの結果の項は recheck の損失から外し、1 更新に 1 回だけ決まった重みで学ぶ
        branch_own = cfg.predict_loss.branch_per_update
        for mbi, mb in enumerate(mbs):
            t = {k: v[mb] for k, v in rows.t.items()}
            out = forward(model, t, p.bf16)
            logp_all = torch.log_softmax(out.logits, dim=-1)
            logp = logp_all.gather(1, t["action"].unsqueeze(1)).squeeze(1)
            ratio = torch.exp(logp - t["logp"])
            a = adv_t[mb]
            if p.adv_norm == "batch":
                a = (a - a_mean) / a_std
            else:
                a = (a - a.mean()) / (a.std(correction=0) + 1e-8)
            pg = -torch.min(ratio * a, ratio.clamp(1 - p.clip, 1 + p.clip) * a).mean()
            v_old = t["value"]
            v_clip = v_old + (out.value - v_old).clamp(-p.value_clip, p.value_clip)
            r = ret_t[mb]
            vf = 0.5 * torch.max((out.value - r) ** 2, (v_clip - r) ** 2).mean()
            probs = logp_all.exp()
            ent_rows = -(probs * logp_all).sum(-1)
            ent = ent_rows.mean()
            # D-070：鳴きの判断（ポン・大明槓が合法手にある行）のエントロピーの下限
            is_call = t["mask"][:, cids].any(1)
            n_call = is_call.sum()
            call_ent = torch.where(is_call, ent_rows, torch.zeros_like(ent_rows))
            call_short = torch.where(is_call, (p.call_ent_floor - ent_rows).clamp(min=0), torch.zeros_like(ent_rows))
            call_floor = call_short.sum() / n_call.clamp(min=1)
            if out.pred is not None and out.pred.get("v2"):
                # D-151：読みの損失（今までの補助タスクの名前で記録する）は段 A の相手ごとの理解から
                from .predict_v2 import read_losses

                aux = read_losses(out.pred, t, num_players)
            else:
                aux = aux_losses(out, t["aux"], num_players)
            aux_total = sum(aux_w[k] * aux[k] for k in AUX_NAMES)
            # D-100：予測の頭の損失
            pl = {}
            if out.pred is not None:
                from .predict import _init_discard_kind, predict_losses

                _init_discard_kind()
                # D-116：今のミニバッチでは役・放銃だけ。結果の予測（和了する人・点数の移動）は、直近の数更新の終わった対局をためた
                # もの（pred_extra）から、`predict_loss.outcome_every` ミニバッチごとにミニバッチの大きさだけ取って学ぶ（同じ局の行が同じ答えを
                # 持つことによる丸暗記を起こしにくくする。結果の頭は幹から切り離してある）
                if out.pred.get("v2"):
                    from .predict_v2 import predict_losses_v2

                    pl = predict_losses_v2(out.pred, t, num_players, keys=("yaku", "deal_in", "ron_by", "han_step"))
                    if epoch == 0 and "han_step" in out.pred["b"]:
                        # CURRICULUM_V2 §9.2 の測り：1 更新の学習の行の、学ぶ前（このミニバッチで初めて見る）の候補
                        from .predict_v2 import han_step_sums

                        with torch.no_grad():
                            for k, v in han_step_sums(out.pred, t, num_players).items():
                                hs_acc[k] = hs_acc[k] + v if k in hs_acc else v
                else:
                    pl = predict_losses(out.pred, t, num_players, keys=("yaku", "deal_in"))
                aux_total = aux_total + sum(getattr(cfg.predict_loss, k) * v for k, v in pl.items())
            loss = pg + p.vf_coef * vf - ent_coef * ent + aux_total + p.call_ent_coef * call_floor
            klu = None
            if klu_coef > 0:
                # §18.6（B）：β が 0 の時は項を作らない（今の学習と同じ計算の順）
                klu = kl_uniform_rows(logp_all, t["mask"]).mean()
                loss = loss + klu_coef * klu
            # D-138：結果の予測（D-116）と抜き取り再検証（D-099）の別の行の forward は、今のミニバッチの backward の後に回して、
            # 勾配を足し合わせる（勾配は和の勾配と同じ。勾配のクリップと opt.step は両方の後に 1 回）。2 つの計算のグラフが同時に
            # メモリに載らないので、学習の GPU メモリの最大が下がる
            pick = None
            if out.pred is not None and pred_extra is not None and mbi % cfg.predict_loss.outcome_every == 0:
                ne = len(pred_extra["outcome_ok"])
                pick = torch.randperm(ne, generator=gen, device="cpu")[: p.minibatch]
            measure = gcount < p.grad_share_minibatches
            opt.zero_grad(set_to_none=True)
            if not torch.isfinite(loss):
                # 重みを壊さないように飛ばして数える（統計の nonfinite_skipped）
                skipped += 1
                continue
            if measure:
                terms = {"policy": pg, "value": p.vf_coef * vf, "entropy": -ent_coef * ent}
                if p.call_ent_coef > 0 and bool(n_call > 0):
                    terms["call_floor"] = p.call_ent_coef * call_floor
                if klu is not None:
                    terms["kl_uniform"] = klu_coef * klu
                terms |= {k: aux_w[k] * aux[k] for k in AUX_NAMES}
                terms |= {f"predict_{k}": getattr(cfg.predict_loss, k) * v for k, v in pl.items()}
                gshare = grad_norms(terms, trunk)
                gshare_a = grad_norms(terms, shared_a) if shared_a else {}
            loss.backward()
            out_has_pred = out.pred is not None
            del out, logp_all, probs
            extra = []
            if pick is not None:
                # ためた行は CPU にある（D-116）。取った分だけ GPU に送る
                sub = {k: v[pick.to(v.device)].to(dev, non_blocking=True) for k, v in pred_extra.items()}
                oe = forward(model, sub, p.bf16, critic=False)
                if oe.pred.get("v2"):
                    from .predict_v2 import predict_losses_v2

                    po = predict_losses_v2(oe.pred, sub, num_players, keys=("winner", "delta", "draw_tenpai", "win_class"))
                else:
                    po = predict_losses(oe.pred, sub, num_players, keys=("winner", "delta"))
                pl.update(po)
                outcome_sum += cfg.predict_loss.delta if "delta" in po else 0.0
                extra.append({f"predict_{k}": getattr(cfg.predict_loss, k) * v for k, v in po.items()})
            # D-099：抜き取り再検証の目標（エポックごとに最初のミニバッチで1回。完了した判断は1回の更新で数十）。D-170：spread なら分けたもの
            rl = rc_scale = None
            rc_mb = rc_parts[mbi] if rc_parts is not None else recheck if mbi == 0 else None
            if rc_mb is not None:
                from .recheck_train import recheck_loss

                # 設定がないときの呼び方は今までのまま
                rl = recheck_loss(model, rc_mb, p.bf16, branch=False) if branch_own > 0 else recheck_loss(model, rc_mb, p.bf16)
                extra.append({"recheck": cfg.recheck.coef * rl})
                if branch_own <= 0 and out_has_pred and len(rc_mb.get("cand_rows", [])):
                    branch_sum += cfg.recheck.coef * model.predict_branch_coef * rc_mb.get("cand_share", 1.0)
            if branch_own > 0 and recheck is not None and epoch == 0 and mbi == 0:
                from .recheck_train import branch_update_loss

                bl = branch_update_loss(model, recheck, p.bf16)
                if bl is not None:
                    extra.append({"predict_branch": branch_own * bl})
                    branch_sum += branch_own
            bad = False
            for ex in extra:
                el = sum(ex.values())
                if not torch.isfinite(el):
                    bad = True
                    break
                if measure:
                    gshare |= grad_norms(ex, trunk)
                    if shared_a:
                        gshare_a |= grad_norms(ex, shared_a)
                if "recheck" in ex and cfg.recheck.grad_cap > 0:
                    rc_scale = capped_backward(model, el, cfg.recheck.grad_cap)
                else:
                    el.backward()
                loss = loss + el.detach()
            if bad:
                opt.zero_grad(set_to_none=True)
                skipped += 1
                continue
            if measure and p.grad_share_all:
                gsq = [q.grad.float().pow(2).sum() for q in trunk if q.grad is not None]
                gall = float(torch.stack(gsq).sum().sqrt()) if gsq else 0.0
                gall_sum += gall
                if "recheck" in gshare and gall > 0:
                    gall_ratio_sum += float(gshare["recheck"]) / gall
                    gall_ratio_n += 1
            if measure:
                for k, v in gshare.items():
                    gacc[k] = gacc[k] + v.detach() if k in gacc else v.detach()
                for k, v in gshare_a.items():
                    gacc_a[k] = gacc_a[k] + v.detach() if k in gacc_a else v.detach()
                gcount += 1
            gn = torch.nn.utils.clip_grad_norm_(model.parameters(), p.max_grad_norm)
            opt.step()
            with torch.no_grad():
                kl = ((ratio - 1) - torch.log(ratio)).mean()
                kls.append(kl)
                parts = {
                    "loss_total": loss,
                    "loss_policy": pg,
                    "loss_value": vf,
                    "entropy": ent,
                    "approx_kl": kl,
                    "clip_frac": ((ratio - 1).abs() > p.clip).float().mean(),
                    "grad_norm": gn,
                    "loss_aux_weighted": aux_total,
                    "loss_call_floor": call_floor,
                    "call_rows": n_call.float(),
                    "call_entropy_sum": call_ent.sum(),
                    "call_below_floor": ((ent_rows < p.call_ent_floor) & is_call).float().sum(),
                }
                if klu is not None:
                    parts["kl_uniform"] = klu
                rk = row_kinds(t["mask"])
                ok = rk >= 0
                ek = torch.zeros(len(ENT_KINDS), device=ent_rows.device)
                parts["entropy_kind_sum"] = ek.index_add(0, rk[ok], ent_rows[ok].float())
                parts["entropy_kind_rows"] = ek.index_add(0, rk[ok], torch.ones_like(ent_rows[ok], dtype=torch.float))
                if rl is not None:
                    parts["loss_recheck_sum"] = rl
                    parts["recheck_minibatches"] = torch.ones((), device=rl.device)
                if rc_scale is not None:
                    parts["recheck_grad_scale_sum"] = rc_scale
                # D-172：モデル全体のクリップに掛かったミニバッチの割合（clip_frac は比のクリップで、別のもの）
                parts["grad_clipped_frac"] = (gn > p.max_grad_norm).float()
                for k, v in pl.items():
                    parts[f"loss_predict_{k}"] = v
                for k in AUX_NAMES:
                    parts[f"loss_{k}"] = aux[k]
                    parts[f"loss_{k}_weighted"] = aux_w[k] * aux[k]
                # GPU の上で足しておき、最後に1回だけ CPU に移す（ミニバッチごとに同期しない）
                for k, v in parts.items():
                    acc[k] = acc[k] + v.detach().float() if k in acc else v.detach().float()
                count += 1
        if kls and float(torch.stack(kls).mean()) > p.target_kl:
            stopped_epoch = epoch + 1
            break
    eks, ekn = acc.pop("entropy_kind_sum", None), acc.pop("entropy_kind_rows", None)
    sums = {k: float(v) for k, v in acc.items()}
    out = {k: v / max(count, 1) for k, v in sums.items()}
    # 鳴きの判断の行の平均（D-070）：行の数で割り直す
    ncall = sums.pop("call_rows", 0.0)
    out.pop("call_rows", None)
    out["call_rows"] = ncall / max(count, 1)
    if eks is not None:
        # 判断の種類ごとの方策のエントロピー（学んでいる間の、その種類の行の平均）と行の数
        eks, ekn = eks.cpu().tolist(), ekn.cpu().tolist()
        out["entropy_by_kind"] = {k: s / n for k, s, n in zip(ENT_KINDS, eks, ekn) if n}
        out["entropy_rows_by_kind"] = {k: int(n) for k, n in zip(ENT_KINDS, ekn) if n}
    out["call_entropy"] = sums["call_entropy_sum"] / ncall if ncall else None
    out["call_below_floor_frac"] = sums["call_below_floor"] / ncall if ncall else None
    out.pop("call_entropy_sum", None)
    out.pop("call_below_floor", None)
    nrc = sums.pop("recheck_minibatches", 0.0)
    if "recheck_grad_scale_sum" in sums:
        # recheck の勾配に掛けた倍率の平均（1 なら抑えていない）
        out.pop("recheck_grad_scale_sum", None)
        out["recheck_grad_scale"] = sums["recheck_grad_scale_sum"] / max(nrc, 1.0)
    out.pop("recheck_minibatches", None)
    rcs = sums.pop("loss_recheck_sum", None)
    out.pop("loss_recheck_sum", None)
    out["loss_recheck"] = rcs / nrc if nrc else None
    out["recheck_rows"] = len(recheck["weight"]) if recheck is not None else 0
    # 全体の損失に占める割合（各項の絶対値の和に対して。D-050）
    terms = {
        "policy": abs(out.get("loss_policy", 0.0)),
        "value": p.vf_coef * abs(out.get("loss_value", 0.0)),
        "entropy": ent_coef * abs(out.get("entropy", 0.0)),
        **{k: abs(out.get(f"loss_{k}_weighted", 0.0)) for k in AUX_NAMES},
    }
    tot = sum(terms.values()) or 1.0
    for k, v in terms.items():
        out[f"share_{k}"] = v / tot
    # 共有の幹にかかる勾配の大きさの項ごとの割合（D-061。項ごとの大きさの和に対して）
    if gcount:
        gn = {k: float(v) / gcount for k, v in gacc.items()}
        gtot = sum(gn.values()) or 1.0
        for k, v in gn.items():
            out[f"grad_trunk_{k}"] = v
            out[f"grad_share_{k}"] = v / gtot
        if p.grad_share_all:
            out["grad_trunk_all"] = gall_sum / gcount
            out["grad_trunk_recheck_over_all"] = gall_ratio_sum / gall_ratio_n if gall_ratio_n else None
        if gacc_a:
            ga = {k: float(v) / gcount for k, v in gacc_a.items()}
            atot = sum(ga.values()) or 1.0
            for k, v in ga.items():
                out[f"grad_reads_{k}"] = v
                out[f"grad_reads_share_{k}"] = v / atot
    with torch.no_grad():
        v = rows.t["value"][idx_all].float()
        r = ret_t[idx_all]
        out["explained_variance"] = float(1 - (r - v).var() / (r.var() + 1e-8))
        # 新③ の試しの KL の切り分け（オーナー 2026-12-22）：正規化する前の利得と収益の大きさ（学ぶ行の標準偏差）
        out["adv_std_raw"] = float(adv_t[idx_all].std(correction=0))
        out["return_std"] = float(r.std(correction=0))
    if p.heads_check_rows:
        from .heads_check import flat

        heads_post = _heads_check(model, rows, idx_all, ret_t, pred_new, num_players, p, update_idx)
        out |= flat("fresh", heads_pre) | flat("post", heads_post)
    if klu_coef > 0:
        out["kl_uniform_coef"] = klu_coef
    out |= {"nonfinite_skipped": skipped, "lr": lr, "ent_coef": ent_coef, "epochs_run": stopped_epoch, "minibatches": count, "train_rows": len(idx_all), "grad_share_minibatches": gcount,
            "branch_weight_sum": branch_sum, "outcome_delta_weight_sum": outcome_sum}
    if hs_acc:
        from .predict_v2 import han_step_summary

        out["predict_han_step"] = han_step_summary(hs_acc)
    if move is not None:
        from .recheck_train import move_kl, policy_logp

        k_rc, k_ppo = (move_kl(lp0, policy_logp(model, t, p.bf16)) for t, lp0 in zip(*move))
        out["recheck_move_kl"] = k_rc
        out["ppo_rows_move_kl"] = k_ppo
        out["recheck_move_kl_ratio"] = k_rc / k_ppo if k_ppo > 0 else None
    if cfg.watch.logit_spread:
        t0 = time.time()
        out["logit_spread"] = logit_spread(model, rows, idx_all, update_idx, p.bf16)
        out["logit_spread"]["seconds"] = round(time.time() - t0, 3)
    return out


LOGIT_SPREAD_ROWS = 4096


def logit_spread(model: MjModel, rows: Rows, idx_all: torch.Tensor, update_idx: int, bf16: bool) -> dict:
    """RECHECK_CORRECT_PLAN §2.1 の H の見張り（watch.logit_spread、知らせるだけ）：学んだ後の重みで、この更新の PPO の行からでたらめに LOGIT_SPREAD_ROWS 行
    （種は更新の番号）。合法手のロジットの幅（最大 − 最小）と |ロジット| の最大の、種類ごと（row_kinds、合法手 2 つ以上）の中央値・90%・行の数"""
    from .rollout import forward

    g = torch.Generator().manual_seed(2_000_003 + int(update_idx))
    pick = idx_all[torch.randperm(len(idx_all), generator=g)[:LOGIT_SPREAD_ROWS].to(idx_all.device)]
    t = {k: v[pick] for k, v in rows.t.items()}
    with torch.no_grad():
        lg = torch.cat([forward(model, {k: v[s : s + 512] for k, v in t.items()}, bf16, critic=False).logits.float()
                        for s in range(0, len(pick), 512)])
    m = t["mask"].bool()
    rng = torch.where(m, lg, -torch.inf).amax(1) - torch.where(m, lg, torch.inf).amin(1)
    am = torch.where(m, lg.abs(), torch.zeros_like(lg)).amax(1)
    kinds = row_kinds(m)
    out: dict = {}
    for i, name in [(-2, "all"), *enumerate(ENT_KINDS)]:
        sel = kinds >= 0 if i == -2 else kinds == i
        n = int(sel.sum())
        if n == 0:
            continue
        r, a = rng[sel], am[sel]
        out[name] = {"n": n, "range_p50": round(float(r.median()), 4), "range_p90": round(float(torch.quantile(r, 0.9)), 4),
                     "absmax_p50": round(float(a.median()), 4)}
    return out


def value_parameters(model: MjModel) -> list[torch.nn.Parameter]:
    """価値の頭（value_head と、価値だけが読む特権の入力 critic_in）。価値だけの期間に動かすのはこれだけ"""
    return [*model.value_head.parameters(), *model.critic_in.parameters()]


def value_only_update(cfg: Config, model: MjModel, opt: torch.optim.Optimizer, rows: Rows, ret: np.ndarray, train: np.ndarray,
                      update_idx: int, gen: torch.Generator) -> dict[str, float]:
    """CURRICULUM_V2 §8.1 の 4（オーナー 2026-12-18）：幹も方策の頭も止めて、価値の頭だけを新しい報酬に合わせる。
    損失は PPO の価値の損失（価値のクリップを含む）だけ。ほかの重みの勾配は捨てるので、Adam もそれらを動かさない（勾配のない重みは飛ばす）"""
    p = cfg.ppo
    dev = rows.t["policy"].device
    lr, _ = schedule(cfg, update_idx)
    vp = value_parameters(model)
    trunk = bool(getattr(p, "value_only_trunk", False))
    if trunk:
        # §17.8.7 の案 2：幹も価値の損失で学ぶ（方策の頭・予測などの頭は止めたまま）
        vp = vp + list(model.trunk_parameters())
    keep = {id(x) for x in vp}
    kls: list[torch.Tensor] = []
    for g in opt.param_groups:
        g["lr"] = lr
    idx_all = torch.from_numpy(np.nonzero(train)[0]).to(dev)
    ret_t = torch.from_numpy(ret).float().to(dev)
    lens = rows.t["events_len"][idx_all].cpu()
    model.train()
    tot, count, skipped = 0.0, 0, 0
    for _ in range(p.epochs):
        for mb in minibatches(idx_all, lens, p.minibatch, p.length_grouped, gen):
            t = {k: v[mb] for k, v in rows.t.items()}
            out = forward(model, t, p.bf16)
            if trunk:
                # 学ぶ前の方策（集めたときの確率）との近似 KL。方策の期間と同じ式（ppo_update の kl）
                with torch.no_grad():
                    logp = torch.log_softmax(out.logits.float(), dim=-1).gather(1, t["action"].unsqueeze(1)).squeeze(1)
                    ratio = torch.exp(logp - t["logp"])
                    kls.append(((ratio - 1) - torch.log(ratio)).mean())
            v_old = t["value"]
            v_clip = v_old + (out.value - v_old).clamp(-p.value_clip, p.value_clip)
            r = ret_t[mb]
            vf = 0.5 * torch.max((out.value - r) ** 2, (v_clip - r) ** 2).mean()
            opt.zero_grad(set_to_none=True)
            (p.vf_coef * vf).backward()
            for group in opt.param_groups:
                for w in group["params"]:
                    if id(w) not in keep:
                        w.grad = None
            if not torch.isfinite(vf):
                skipped += 1
                opt.zero_grad(set_to_none=True)
                continue
            torch.nn.utils.clip_grad_norm_(vp, p.max_grad_norm)
            opt.step()
            tot += float(vf.detach())
            count += 1
    with torch.no_grad():
        v = rows.t["value"][idx_all].float()
        r = ret_t[idx_all]
        ev = float(1 - (r - v).var() / (r.var() + 1e-8))
    out = {"phase": "value_only", "loss_value": tot / max(count, 1), "explained_variance": ev, "lr": lr, "ent_coef": 0.0,
           "minibatches": count, "train_rows": len(idx_all), "nonfinite_skipped": skipped, "epochs_run": p.epochs}
    if trunk:
        out["value_only_trunk"] = True
        out["approx_kl"] = float(torch.stack(kls).mean()) if kls else float("nan")
    return out


def _heads_check(model, rows: Rows, idx_all: torch.Tensor, ret_t: torch.Tensor, pred_new: dict | None, n: int, p, update_idx: int) -> dict:
    """D-117：決まった行（更新の番号で選ぶ。学ぶ前と後で同じ行）で頭ごとの損失と割合だけの予測の損失"""
    from .heads_check import head_report

    g = torch.Generator().manual_seed(update_idx)
    dev = idx_all.device
    sel = idx_all[torch.randperm(len(idx_all), generator=g)[: p.heads_check_rows].to(dev)]
    with torch.no_grad():
        t = {k: v[sel] for k, v in rows.t.items()}
        rep = head_report(forward(model, t, p.bf16), t, ret_t[sel], n)
        # この回の行の結果の答えは見ない（結果の予測は pred_new で測る）
        rep.pop("winner", None)
        rep.pop("delta", None)
        if pred_new is not None and len(pred_new["outcome_ok"]):
            pick = torch.randperm(len(pred_new["outcome_ok"]), generator=g)[: p.heads_check_rows]
            sub = {k: v[pick.to(v.device)].to(dev) for k, v in pred_new.items()}
            r2 = head_report(forward(model, sub, p.bf16, critic=False), sub, None, n)
            for k in ("winner", "delta"):
                if k in r2:
                    rep[k] = r2[k]
    return rep
