"""D-117：予測の頭の見張り。頭ごとに、新しい対局の行での損失と、「全体の割合（平均）を言うだけの予測」の損失を比べる。

- 学習の1回の更新の中で（ppo.update）、学ぶ前の行（その更新で初めて見る対局の行）の損失 `fresh` と、同じ行を学んだ後の損失 `post` と、
  割合だけの予測の損失 `base` を測る。`post` と `fresh` の差が、学んだ行だけに効いた分（丸暗記）の目安
- 割合だけの予測は、同じ行の答えから作る（答えの平均・クラスの割合。行の中で一番有利な定数の予測なので、見張りとしては厳しめ）
- 評価のたび（evaluate.py）に、前の評価からの更新の `fresh` と `base` の平均を比べ、2 回続けて `fresh` が悪ければ学習を止める
"""

from __future__ import annotations

import numpy as np
import torch
import torch.nn.functional as F

from .model import AUX_HAND, AUX_SHANTEN, AUX_TENPAI, AUX_WAITS, NUM_KINDS, SHANTEN_CLASSES


def _ce_base(y: torch.Tensor, classes: int) -> torch.Tensor:
    """クラスの割合だけを言う予測の交差エントロピー"""
    p = torch.bincount(y.reshape(-1), minlength=classes).float()
    p = p / p.sum()
    return -(torch.log(p.clamp(min=1e-12))[y.reshape(-1)]).mean()


def _bce_base(y: torch.Tensor, dims: tuple[int, ...] = (0,)) -> torch.Tensor:
    """位置ごとの割合だけを言う予測の 2 値の交差エントロピー"""
    p = y.float().mean(dims, keepdim=True).clamp(1e-6, 1 - 1e-6).expand_as(y)
    return F.binary_cross_entropy(p, y.float())


def _ece(p: np.ndarray, y: np.ndarray, bins: int = 10) -> float | None:
    if len(p) == 0:
        return None
    b = np.minimum((p * bins).astype(int), bins - 1)
    return float(sum(abs(p[b == i].mean() - y[b == i].mean()) * (b == i).mean() for i in range(bins) if (b == i).any()))


def head_report(out, t: dict, ret: torch.Tensor | None, n: int) -> dict[str, dict[str, float]]:
    """頭ごとの {loss, base}（と 2 値の頭の較正誤差 ece）。out は forward の出力（勾配なしで呼ぶ）"""
    from . import predict as P

    r: dict[str, dict[str, float]] = {}
    k = n - 1
    if ret is not None:
        v = out.value.float()
        r["value"] = {"loss": float(0.5 * ((v - ret) ** 2).mean()), "base": float(0.5 * ((ret - ret.mean()) ** 2).mean())}
    aux = t["aux"]
    b = aux.shape[0]
    hand = aux[:, AUX_HAND].view(b, 3, NUM_KINDS).long().clamp(0, 4)[:, :k]
    sh = (aux[:, AUX_SHANTEN].long() + 1).clamp(0, SHANTEN_CLASSES - 1)[:, :k]
    tp = aux[:, AUX_TENPAI][:, :k]
    wt = aux[:, AUX_WAITS].view(b, 3, NUM_KINDS)[:, :k]
    v2 = out.pred is not None and out.pred.get("v2")
    if v2:
        # D-151・D-152：所持牌は期待値（配り方）の二乗誤差、聴牌・シャンテン数の答えはルールの聴牌
        from .predict_v2 import shanten_target

        tp = t["label_tenpai_rule"][:, :k].float()
        sh = shanten_target(aux[:, AUX_SHANTEN][:, :k], tp)
        hf = hand.float()
        r["opp_hand"] = {"loss": float(F.mse_loss(out.hand_exp[:, :k].float(), hf)), "base": float(((hf - hf.mean(0, keepdim=True)) ** 2).mean())}
    else:
        # 手牌の枚数は牌の種類ごとの割合（席・牌の種類ごとに枚数 0〜4 の分布）
        hb = torch.stack([_ce_base(hand[:, :, j], 5) for j in range(NUM_KINDS)]).mean()
        r["opp_hand"] = {"loss": float(F.cross_entropy(out.hand[:, :k].reshape(-1, 5).float(), hand.reshape(-1))), "base": float(hb)}
    r["opp_shanten"] = {"loss": float(F.cross_entropy(out.shanten[:, :k].reshape(-1, SHANTEN_CLASSES).float(), sh.reshape(-1))),
                        "base": float(_ce_base(sh, SHANTEN_CLASSES))}
    pt = torch.sigmoid(out.tenpai[:, :k].float()).clamp(1e-6, 1 - 1e-6)
    r["opp_tenpai"] = {"loss": float(F.binary_cross_entropy(pt, tp)), "base": float(_bce_base(tp)),
                       "ece": _ece(pt.reshape(-1).cpu().numpy(), tp.reshape(-1).cpu().numpy())}
    r["opp_waits"] = {"loss": float(F.binary_cross_entropy_with_logits(out.waits[:, :k].float(), wt)), "base": float(_bce_base(wt))}
    if v2 and "label_ron_by" in t:
        y = t["label_ron_by"][:, :k].float()
        r["ron_by"] = {"loss": float(F.binary_cross_entropy(out.pred["a"]["p_ron"][:, :k].float().clamp(1e-6, 1 - 1e-6), y)),
                       "base": float(_bce_base(y))}
    pd = out.pred
    if pd is None:
        return r
    a, bb, rows, acts = pd["a"], pd["b"], pd["rows"], pd["acts"]
    if "yaku" in t:
        yh = t["yaku_has"][:, :k]
        if yh.any():
            y = t["yaku"][:, :k][yh].float()
            lg = a["yaku_logit"][:, :k][yh].float()
            r["yaku"] = {"loss": float(F.binary_cross_entropy_with_logits(lg, y)), "base": float(_bce_base(y))}
    if "label_deal_in" in t:
        if not len(P.DISCARD_KIND):
            P._init_discard_kind()
        dk = P.DISCARD_KIND.to(acts.device)[acts]
        m = dk >= 0
        if m.any():
            y = t["label_deal_in"][rows[m], dk[m]].float()
            p = torch.sigmoid(bb["deal_in"][m].float())
            r["deal_in"] = {"loss": float(F.binary_cross_entropy(p, y)), "base": float(_bce_base(y)),
                            "ece": _ece(p.cpu().numpy(), y.cpu().numpy())}
    if "outcome_ok" in t and "action" in t:
        m = (acts == t["action"][rows]) & t["outcome_ok"][rows]
        if m.any():
            rr = rows[m]
            w = t["winner_rel"][rr]
            dl = t["delta_rel"][rr].float() / pd.get("delta_scale", 10000.0)
            lw = bb["winner"][m].float()
            pw = torch.softmax(lw, -1)
            r["winner"] = {"loss": float(F.cross_entropy(lw, w)), "base": float(_ce_base(w, n + 1)),
                           "ece": _ece(pw[:, 0].cpu().numpy(), (w == 0).float().cpu().numpy()), "rows": int(m.sum())}
            r["delta"] = {"loss": float(F.mse_loss(bb["delta"][m].float(), dl)), "base": float(((dl - dl.mean(0)) ** 2).mean())}
    return r


def flat(prefix: str, rep: dict[str, dict[str, float]]) -> dict[str, float]:
    """stats.jsonl の train に入れる平らな形：heads_<prefix>_<頭>_<loss|base|ece>"""
    return {f"heads_{prefix}_{h}_{k}": v for h, d in rep.items() for k, v in d.items() if v is not None and k != "rows"}


def judge(stats_rows: list[dict], lo: int, hi: int) -> dict:
    """前の評価（lo、含まない）から今の評価（hi）までの更新の fresh と base の平均を頭ごとに比べる"""
    sel = [s["train"] for s in stats_rows if lo < s.get("update", -1) <= hi and "train" in s]
    heads = sorted({k[len("heads_fresh_"):-len("_loss")] for s in sel for k in s if k.startswith("heads_fresh_") and k.endswith("_loss")})
    out: dict = {"updates": len(sel), "heads": {}}
    for h in heads:
        f = [s[f"heads_fresh_{h}_loss"] for s in sel if f"heads_fresh_{h}_loss" in s]
        bs = [s[f"heads_fresh_{h}_base"] for s in sel if f"heads_fresh_{h}_base" in s]
        po = [s[f"heads_post_{h}_loss"] for s in sel if f"heads_post_{h}_loss" in s]
        ec = [s[f"heads_fresh_{h}_ece"] for s in sel if f"heads_fresh_{h}_ece" in s]
        if not f or not bs:
            continue
        fm, bm = float(np.mean(f)), float(np.mean(bs))
        out["heads"][h] = {"fresh": fm, "base": bm, "post": float(np.mean(po)) if po else None,
                           "fresh_minus_post": fm - float(np.mean(po)) if po else None, "ece": float(np.mean(ec)) if ec else None,
                           "worse_than_base": fm > bm}
    return out


def should_stop(history: list[dict], start: int = 0, per_head: dict | None = None) -> list[str]:
    """直近 2 回の評価で続けて割合だけの予測より悪い頭（start より前の評価は数えない：学び始めの頭はまだ割合より悪い）。
    per_head（頭 → 更新）があれば、その頭だけはその更新より前の評価を数えない（CURRICULUM_V2 §17.8.16）"""
    per_head = per_head or {}
    out = []
    names = set(history[-1]["heads"]) if history else set()
    for h in names:
        hs = [x for x in history if x["update"] >= max(start, int(per_head.get(h, start)))]
        if (len(hs) >= 2 and hs[-1] is history[-1] and h in hs[-2]["heads"]
                and hs[-1]["heads"][h]["worse_than_base"] and hs[-2]["heads"][h]["worse_than_base"]):
            out.append(h)
    return sorted(out)
