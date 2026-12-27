"""確信している判断の抜き取り再検証を学習に組み込む（D-099、作業 13 の段 3、docs/research/RECHECK_PLAN.md §3）。

1. 抜き取り：学習する席の判断（合法手が2つ以上）から、割合 `recheck.frac` を目安に抜き取る。抜き取りの確率
   q ＝ frac × (random_share ＋ (1 − random_share) × w ／ w̄)（w は一番の確率が `conf_threshold` 以上なら `conf_boost`、ほかは 1、
   w̄ はその step の w の平均）。q を記録する
2. 枝分かれ：候補（選んだ行動・確率の上位の残り2つ・でたらめな合法手1つ）ごと・繰り返し `reps` 回、エンジンの状態を複製して
   局の終わりまで打つ（mj-py の `VecEnv.branch`。繰り返しのたびに見えていない牌を混ぜ直し、同じ回では全部の候補で同じ山。D-093）。
   枝分かれの卓の判断は、学習の対局と同じ推論でまとめて打つ（席ごとの打ち手は枝分かれした時点のもの）。行動の乱数は
   （もとの判断・繰り返し・局・イベント・席）から決める共通乱数で、同じ回では全部の候補で同じ
3. 結果：判断した席の局の終わりの報酬（その段の報酬：①-a は和了、①-b は局の点数の移動の log 圧縮。`rollout.terminal_reward`）。
   候補 c の良さ A_c ＝ 平均_c − 候補の平均の平均、τ ＝ max(tau_min, tau_mult × 候補の平均の SE の中央値)
4. 目標：π_target(c) ∝ π_old(c) × exp(A_c／τ)（候補の中で、候補の確率の和は π_old のまま。候補でない行動は π_old のまま）。
   `recheck.target_floor`（D-172、既定 0 ＝ 使わない）なら、今の一番の手よりはっきり良い候補だけ、式の π_old を下限まで上げる（`raise_proven`）。
   損失 coef × Σ w_i KL(π_target_i ‖ π_θ) ／ Σ w_i、w_i ＝ min(1／q_i, weight_cap)
5. D-100 のデータ：枝ごとの全員の点数の移動と和了した席は、完了した判断（`Done.winner`・`Done.deltas`、直近 keep_updates 回）に入る。
   前は全部の枝を `outcomes` にも貯めていた（読む所がなく、1 更新 約 9,000 件・2.1 MB ずつ増え続けた。手順 ⓪ の誤り 8）。今は件数だけ数える
"""

from __future__ import annotations

from dataclasses import dataclass, field
from functools import lru_cache

import numpy as np
import torch

from .config import Config
from .rollout import recheck_keys

# D-163：必ず抜き取る判断の間隔の余裕（1 更新の数が移動平均より多いときに上限で後の場面が落ちないように）
ALWAYS_SLACK = 1.15
STRATA = ("ankan", "kakan", "daiminkan", "kita", "riichi", "pon", "discard", "other")


def strata_tables(n: int = 325) -> dict[str, np.ndarray]:
    """行動の番号 → その種類の行動か（D-106 の判断の種類を合法手で決める）。n は卓の行動の数（325、広い卓は 370）"""
    from .model import action_names_for

    head = np.array([x.split(":")[0] for x in action_names_for(n)])
    return {"ankan": head == "ankan", "kakan": head == "kakan", "daiminkan": head == "daiminkan", "kita": head == "kita",
            "riichi": head == "reach", "pon": head == "pon", "discard": head == "dahai"}


def stratum_of(mask: np.ndarray, tables: dict[str, np.ndarray]) -> np.ndarray:
    """判断ごとの種類：合法手に、まれな行動から順に（暗槓 → 加槓 → 大明槓 → 北抜き → 立直 → ポン → 打牌）あればその種類、なければ other"""
    out = np.full(len(mask), len(STRATA) - 1, np.int64)
    for i, k in reversed(list(enumerate(STRATA[:-1]))):
        out[(mask & tables[k][None, :]).any(1)] = i
    return out


def crn_u(parent: np.ndarray, rep: np.ndarray, kyoku: np.ndarray, event: np.ndarray, seat: np.ndarray) -> np.ndarray:
    """共通乱数：キーから決まる [0, 1) の数（splitmix64 を numpy の uint64 で）"""
    with np.errstate(over="ignore"):
        x = parent.astype(np.uint64)
        for v in (rep, kyoku, event, seat):
            x = x * np.uint64(0x9E3779B97F4A7C15) + v.astype(np.int64).astype(np.uint64)
            x ^= x >> np.uint64(30)
            x *= np.uint64(0xBF58476D1CE4E5B9)
            x ^= x >> np.uint64(27)
            x *= np.uint64(0x94D049BB133111EB)
            x ^= x >> np.uint64(31)
    return (x >> np.uint64(11)).astype(np.float64) / float(1 << 53)


def last_place_win(act_x: np.ndarray, n: int) -> np.ndarray:
    """行ごとに：今の和了（ロン・ツモ）をすると、最下位のまま半荘が終わるか（OBS_V2 の act_x の欄から。裏ドラ・一発は見ない。STAGE3_PLAN §11.2 の測り 2）。
    枠 0・1 ＝ ロン・ツモ、欄 0 ＝ できるか、9 ＝ 半荘が終わるか、10 ＝ 局の後の順位 / 4、11 ＝ 順位の変化 / 3"""
    x = np.asarray(act_x[:, :2], np.float32)
    return ((x[:, :, 0] > 0.5) & (x[:, :, 9] > 0.5) & (np.abs(x[:, :, 10] * 4 - n) < 0.1) & (np.abs(x[:, :, 11]) < 0.1)).any(1)


def mj_py_action_index(name: str) -> int:
    import mj_py

    return mj_py.action_names().index(name)


def proven(p: np.ndarray, vals: np.ndarray, k: float) -> np.ndarray:
    """D-172：候補のうち、一番高い候補（p の最大）より「同じ繰り返しどうしの差の平均 > k × 差の標準誤差」で良いと分かったもの"""
    d = vals - vals[int(np.argmax(p))]
    m = d.mean(1)
    return (m > 0) & (m > k * d.std(1, ddof=1) / np.sqrt(d.shape[1]))


@lru_cache(maxsize=64)
def t_point(k: float, nu: int) -> float:
    """§11.5 の (B)：正規分布で k を超える片側の割合と同じ割合になる、t 分布（自由度 nu）の点。
    proven の「差の平均 > k × SD/√n」は SD を n 回から見積もるので、本当の差が 0 のとき通る割合は t 分布（自由度 n − 1）の上側。
    n ＝ 8、k ＝ 3 なら正規の見込み 0.135% に対して 1.0%。この点を閾値にすると見込みどおり"""
    from math import erfc, exp, lgamma, log, pi, sqrt

    if nu < 1:
        return float("inf")  # 選びの回数が 1 回以下では SD が出ない（proven も通さない）
    a = 0.5 * erfc(k / sqrt(2))
    c = exp(lgamma((nu + 1) / 2) - lgamma(nu / 2) - 0.5 * log(nu * pi))

    def sf(t: float) -> float:
        x = np.linspace(t, t + 400.0, 400001)
        y = c * (1 + x * x / nu) ** (-(nu + 1) / 2)
        return float(((y[1:] + y[:-1]) / 2).sum() * (x[1] - x[0]))

    lo, hi = 0.0, 100.0
    for _ in range(60):
        m = (lo + hi) / 2
        lo, hi = (m, hi) if sf(m) > a else (lo, m)
    return (lo + hi) / 2


def floor_k(rc, n: int) -> float:
    """選びの閾値（target_floor_t なら t 分布の点、n は選びに使う繰り返しの数）"""
    return t_point(float(rc.target_floor_se), n - 1) if rc.target_floor_t else rc.target_floor_se


def raise_proven(p: np.ndarray, vals: np.ndarray, floor: float, k: float) -> np.ndarray:
    """D-172：候補の確率 p（和 1）のうち、一番高い候補より「差の平均 > k × 差の標準誤差」で良いと分かったものだけ floor まで上げ、和を 1 に戻す"""
    up = proven(p, vals, k)
    if not up.any():
        return p
    q = np.where(up, np.maximum(p, floor), p)
    return q / q.sum()


def tilt(p: np.ndarray, a: np.ndarray, tau: float, form: str, alpha: float = 1.0) -> np.ndarray:
    """候補の確率 p（和 1）を良さ a で傾ける。exp：p × exp(a／τ) を和 1 に戻す（今まで）。linear：p ⊙ (1 ＋ α λ g)、g ＝ (a − p·a)／τ、
    λ ＝ min(1, 1／(α max|g|))（0 未満にならない。λ は a → −a で同じなので、a の分布が 0 について対称なら平均はちょうど p）"""
    if form == "linear":
        g = (a - p @ a) / tau
        m = float(np.abs(g[p > 0]).max()) if (p > 0).any() else 0.0
        lam = 1.0 if alpha * m <= 1.0 else 1.0 / (alpha * m)
        q = p * (1.0 + alpha * lam * g)
        q = np.maximum(q, 0.0)
        return q / q.sum()
    z = p * np.exp((a - a.max()) / tau)
    return z / max(z.sum(), 1e-12)


def shrink(vals: np.ndarray) -> np.ndarray:
    """案 (i)：A（候補の平均 − 候補の平均の平均）を判断ごとの James–Stein の倍率 max(0, 1 − Σ_c Var(A_c)／Σ_c A_c²) で 0 の方へ縮める。
    Var(A_c) は同じ繰り返しの候補の平均からの差（対の差）の分散 ÷ 繰り返しの数"""
    d = vals - vals.mean(0, keepdims=True)
    a = d.mean(1)
    var = d.var(1, ddof=1) / vals.shape[1]
    ss = float((a**2).sum())
    lam = max(0.0, 1.0 - float(var.sum()) / ss) if ss > 0 else 0.0
    return lam * a


def adv_tau(vals: np.ndarray, rc) -> tuple[np.ndarray, float]:
    mean = vals.mean(1)
    se = vals.std(1, ddof=1) / np.sqrt(vals.shape[1])
    return mean - mean.mean(), max(rc.tau_min, rc.tau_mult * float(np.median(se)))


def form_tilt(p: np.ndarray, vals: np.ndarray, a: np.ndarray, tau: float, rc) -> np.ndarray:
    """target_form：exp・linear はそのまま、shrink は縮めた A で exp、shrink_linear は縮めた A で linear"""
    if rc.target_form in ("shrink", "shrink_linear"):
        return tilt(p, shrink(vals), tau, "exp" if rc.target_form == "shrink" else "linear", rc.target_alpha)
    if rc.target_form not in ("exp", "linear"):
        raise ValueError(f"recheck.target_form = {rc.target_form!r}")
    return tilt(p, a, tau, rc.target_form, rc.target_alpha)


def cand_target(p: np.ndarray, vals: np.ndarray, rc) -> tuple[np.ndarray, np.ndarray]:
    """§11.5：候補の中の目標（和 1）と、下限まで上げた候補。p は候補の π_old（和 1）、vals は（候補, 繰り返し）。
    繰り返しを S（偶数番）と E（奇数番）に分けるのは次の 2 つ（S で決めたことを E の値で動かすので、選びの偏りが傾けに入らない）：
    - target_gate（案 (iii)）：S で一番の手との差が「標準誤差 × target_gate_se」を超える候補がなければ π_old のまま。あれば E の値で傾ける
    - target_floor_split（案 B）：S で一番の手より良いと分かった（proven）下限より低い候補の下限を target_floor × max(0, 2Φ(z_E) − 1) にし、
      その判断は E の値で傾ける。選ばれない判断は全部の繰り返しで
    どちらもなければ全部の繰り返しで、(a′)（target_floor）→ 形（target_form）。今までの形（exp・分けない）は _complete がこれを通さずに計算する"""
    from math import erf, sqrt

    lifted = np.zeros(len(p), bool)
    s, e = vals[:, 0::2], vals[:, 1::2]
    top = int(np.argmax(p))
    use_e = False
    if rc.target_gate:
        ds = s - s[top]
        clear = np.abs(ds.mean(1)) > rc.target_gate_se * ds.std(1, ddof=1) / np.sqrt(s.shape[1])
        clear[top] = False
        if not clear.any():
            return p.copy(), lifted
        use_e = True
    if rc.target_floor > 0 and rc.target_floor_split:
        sel = proven(p, s, floor_k(rc, s.shape[1])) & (p < rc.target_floor)
        if sel.any():
            use_e = True
            de = e - e[top]
            z = de.mean(1) / np.maximum(de.std(1, ddof=1) / np.sqrt(e.shape[1]), 1e-12)
            h = rc.target_floor * np.maximum(0.0, np.array([erf(x / sqrt(2)) for x in z]))
            lifted = sel & (p < h)
            if lifted.any():
                p = np.where(lifted, h, p)
                p = p / p.sum()
    elif rc.target_floor > 0:
        k = floor_k(rc, vals.shape[1])
        lifted = proven(p, vals, k) & (p < rc.target_floor)
        p = raise_proven(p, vals, rc.target_floor, k)
    w = e if use_e else vals
    a, tau = adv_tau(w, rc)
    return form_tilt(p, w, a, tau, rc), lifted


def pool_var(s2, d, prior: tuple[float, float]):
    """§11.5 の (オ)：分散の経験ベイズの寄せ s²_寄せ ＝ (d₀ s₀² ＋ d s²)／(d₀ ＋ d)（d₀ ＝ ∞ なら s₀²）。s² ＝ 0 でも s₀² > 0 なら正"""
    d0, s0 = prior
    if np.isinf(d0):
        return np.full_like(np.asarray(s2, float), s0) if np.ndim(s2) else float(s0)
    return (d0 * s0 + d * np.asarray(s2, float)) / (d0 + d)


def smyth_prior(s2, d, zero: float = 0.0) -> tuple[float, float]:
    """§11.5 の (オ)：分散の列 s²_i（自由度 d_i）から事前の値 (d₀, s₀²) を Smyth（2004）のモーメント法で。
    e_i ＝ log s²_i − ψ(d_i/2) ＋ log(d_i/2)、ψ′(d₀/2) ＝ 平均[(e_i − ē)² n/(n−1) − ψ′(d_i/2)]（≤ 0 なら d₀ ＝ ∞）、log s₀² ＝ ē ＋ ψ(d₀/2) − log(d₀/2)。
    s²_i ≤ zero は 0 とみなし、log が出ないので見積もりに入れない（寄せは同じ式で）。zero ＝ 0 なら、ちょうど 0 だけ"""
    s2 = np.asarray(s2, float)
    d = np.broadcast_to(np.asarray(d, float), s2.shape)
    m = s2 > zero
    s2, d = s2[m], d[m]
    n = len(s2)
    if n < 3:
        raise ValueError("smyth_prior needs at least 3 positive variances")
    dg = lambda x: torch.special.digamma(torch.as_tensor(x, dtype=torch.float64)).numpy()
    tg = lambda x: torch.special.polygamma(1, torch.as_tensor(x, dtype=torch.float64)).numpy()
    e = np.log(s2) - dg(d / 2) + np.log(d / 2)
    eb = float(e.mean())
    rhs = float(np.mean((e - eb) ** 2 * n / (n - 1) - tg(d / 2)))
    if rhs <= 0:
        return float("inf"), float(np.exp(eb))
    lo, hi = np.log(1e-8), np.log(1e8)  # ψ′ は単調に減るので log の上で二分
    for _ in range(200):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if float(tg(np.exp(mid))) > rhs else (lo, mid)
    d0 = 2 * float(np.exp((lo + hi) / 2))
    return d0, float(np.exp(eb + dg(d0 / 2) - np.log(d0 / 2)))


def kind_answer(p: np.ndarray, vals: np.ndarray) -> tuple[np.ndarray, float, float]:
    """§13.2 の案 2（recheck.strength = "kind"）。p は候補の π_old（和 1）、vals は（候補, 繰り返し）。16 回の平均をまとめて 1 つの答えとみなす。
    A ＝ 候補の平均 − Σ p × 候補の平均（今の方策の見込みからの差。「今の予測」は 0）。
    戻り値は（候補の中の目標 q ＝ p ⊙ (1 ＋ A／τ)、τ ＝ max(1, max|A|)〔q を 0 未満にしない〕、e2 ＝ 候補の平均[A²]）。
    押しは 強さ × (q − p) で、強さに τ を掛けて戻すので、τ によらず K／(N σ_adv) × p ⊙ A（PPO の行 K 本分）"""
    m = vals.mean(1)
    a = m - p @ m
    tau = max(1.0, float(np.abs(a).max()))
    return p * (1.0 + a / tau), tau, float((a**2).mean())


def se_parts(p: np.ndarray, vals: np.ndarray, k: float, agree: bool = False) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """RECHECK_CORRECT_PLAN §3.2（recheck.se_split）。p は候補の π_old（和 1）、vals は（候補, 繰り返し）。繰り返しの偶数番を S、奇数番を E にする。
    S：同じ回の対の差 d_r ＝ v_c,r − Σ p v_r（今の方策の見込みとの差）の t。|t| ＞ k の候補だけを動かす（標準偏差 0 で平均が 0 でなければ、どの k も越える）。
    E：A^E_c ＝ 平均^E_c − Σ p 平均^E（向きも量も E だけで決める）。agree（recheck.se_sign_agree）なら S と E の向きが逆の候補も動かさないが、
    その形は E の向きで選び直すので、本当の差が 0 でも押しの平均が正に偏る（§7 の (iv) のテスト）。既定の False は偏らない
    戻り値は（門を通らない候補を 0 にした A^E、動かす候補、S の t、門をかけない A^E）"""
    s, e = vals[:, 0::2], vals[:, 1::2]
    ds = s - p @ s
    n = s.shape[1]
    mu = ds.mean(1)
    sd = ds.std(1, ddof=1) if n >= 2 else np.zeros(len(p))
    with np.errstate(divide="ignore", invalid="ignore"):
        t = np.where(sd > 0, mu / (sd / np.sqrt(n)), np.where(mu != 0, np.sign(mu) * np.inf, 0.0))
    me = e.mean(1)
    a_raw = me - p @ me
    move = np.abs(t) > k
    if agree:
        move &= np.sign(a_raw) == np.sign(t)
    return np.where(move, a_raw, 0.0), move, t, a_raw


def se_kind_answer(p: np.ndarray, vals: np.ndarray, k: float, agree: bool = False) -> tuple[np.ndarray, float, float]:
    """RECHECK_CORRECT_PLAN §8.1 の 6a の「今の式の側」：今の式（kind_answer の q ＝ p ⊙ (1 ＋ A／τ)、τ ＝ max(1, max|A|)）に S/E の分けを入れたもの。
    A は E の値で、S の門を通らない候補は 0。e2（全体の平均[A²]、強さ v の見積もり）は門をかけない E の A で出す（門で 0 にした分で v が小さくならないように）"""
    a, _, _, a_raw = se_parts(p, vals, k, agree)
    tau = max(1.0, float(np.abs(a).max()))
    return p * (1.0 + a / tau), tau, float((a_raw**2).mean())


def logit_shift(p: np.ndarray, vals: np.ndarray, rc) -> tuple[np.ndarray, np.ndarray]:
    """RECHECK_CORRECT_PLAN §2.1 の案 L（recheck.strength = "logit"）：候補の中のロジットに足す動き（候補の中で平均 0、|動き| ≤ logit_delta_max）。
    Â ＝ A^E ／ sigma_ref を ±logit_a_max で切る（S の門を通らない候補は 0）、動き ＝ η × (Â − 候補の平均 Â)。|動き| の一番が logit_delta_max を
    越える時は、全部の候補を同じ割合で縮める（平均 0 と向きの並びを保ったまま上限を守る）。
    確率 p は動きに掛からない（今の式は p ⊙ A に比例する）。戻り値は（動き、動かす候補）"""
    if rc.sigma_ref <= 0:
        raise ValueError("recheck.strength = 'logit' needs recheck.sigma_ref > 0 (measure it before the run)")
    a, move, _, _ = se_parts(p, vals, rc.se_gate_k, rc.se_sign_agree)
    if not move.any():
        return np.zeros(len(p)), move
    ah = np.clip(a / rc.sigma_ref, -rc.logit_a_max, rc.logit_a_max)
    z = rc.logit_eta * (ah - ah.mean())
    top = float(np.abs(z).max())
    if top > rc.logit_delta_max:
        z = z * (rc.logit_delta_max / top)
    return z, move


def logit_old_of(p_old: np.ndarray, lm: np.ndarray) -> np.ndarray:
    """§2.1 の H：判断を作った時の、候補の中で平均を引いたロジット z̃_old ＝ log π_old を候補 lm の中で平均を引いたもの（合法手全部の logsumexp は
    候補の中の平均で消える）。π_old が float32 で 0 の候補は log を float32 の一番小さい正規の数で読む"""
    po = np.asarray(p_old, np.float64)
    lo = np.where(lm, np.log(np.maximum(po, float(np.finfo(np.float32).tiny))), 0.0)
    cnt = np.maximum(lm.sum(-1, keepdims=True), 1)
    return np.where(lm, lo - lo.sum(-1, keepdims=True) / cnt, 0.0)


def end_overshoot(model, done: list, dev: torch.device, chunk: int = 512) -> dict:
    """§8.7 の見張り（オーナー 2026-12-27、知らせるだけ）：一生を終えた判断（持っておく判断から外れる時。最後に使ったのは前の更新）の、
    候補ごとの越える量 ＝ s の向きに動いた量 − |s|（動いた量 ＝ 今の重みの候補の中で平均を引いたロジット − z̃_old）。s ≠ 0 の候補の最大・90%・中央値"""
    import time

    from .rollout import forward

    t0 = time.time()
    t = {k: torch.cat([d.t[k] for d in done]) for k in done[0].t}
    lm = np.stack([d.logit_mask for d in done])
    s = np.stack([d.logit_shift for d in done]).astype(np.float64)
    with torch.no_grad():
        lg = torch.cat([forward(model, {k: v[i : i + chunk].to(dev) for k, v in t.items()}, False, critic=False).logits.float().cpu()
                        for i in range(0, len(done), chunk)]).numpy().astype(np.float64)
    cnt = np.maximum(lm.sum(1, keepdims=True), 1)
    zc = np.where(lm, lg - np.where(lm, lg, 0.0).sum(1, keepdims=True) / cnt, 0.0)
    move = np.sign(s) * (zc - logit_old_of(np.stack([d.p_old for d in done]), lm))
    over = (move - np.abs(s))[(s != 0) & lm]
    if not len(over):
        return {"decisions": len(done), "cands": 0, "seconds": round(time.time() - t0, 3)}
    q = np.percentile(over, [50, 90])
    return {"decisions": len(done), "cands": int(len(over)), "max": round(float(over.max()), 4), "p90": round(float(q[1]), 4),
            "p50": round(float(q[0]), 4), "reached_frac": round(float((over >= 0).mean()), 4), "seconds": round(time.time() - t0, 3)}


def cpi_target(p: np.ndarray, vals: np.ndarray, k: float, alpha: float) -> np.ndarray:
    """RECHECK_CORRECT_PLAN §2.2 の案 M（Conservative Policy Iteration に近い形）。§7 の単体テストで案 L と比べるだけで、学習の道には入れない（オーナー 2026-12-26）。
    S の門を通り E でも今の方策の見込みより良い候補のうち、E の A が一番大きい手 b へ、確率を alpha だけ混ぜる：(1 − alpha) p ＋ alpha × 1[b]。なければ p"""
    a, move, _, _ = se_parts(p, vals, k)
    good = move & (a > 0)
    if not good.any():
        return p.copy()
    b = int(np.argmax(np.where(good, a, -np.inf)))
    q = (1 - alpha) * p
    q[b] += alpha
    return q


def sigma_ref_of(ps: list[np.ndarray], valss: list[np.ndarray]) -> float:
    """RECHECK_CORRECT_PLAN §2.3・§4.2 の σ_ref：判断ごと・候補ごとの、同じ回の対の差（v_c,r − Σ p v_r）の標準偏差の中央値（0 のものは除く。報酬の単位）"""
    sds = []
    for p, v in zip(ps, valss):
        if v.shape[1] < 2:
            continue
        sd = (v - p @ v).std(1, ddof=1)
        sds.extend(float(x) for x in sd if x > 0)
    if not sds:
        raise ValueError("sigma_ref_of: no pair difference with spread")
    return float(np.median(sds))


def beta_of(sigma_ref: float, sig_adv: float, n_e: int) -> float:
    """RECHECK_CORRECT_PLAN §4.2：エントロピーの重み β ＝ SE_E ／ σ_adv、SE_E ＝ σ_ref ／ √n_E（学習が押しに使う E の平均の差の標準誤差）"""
    if sig_adv <= 0 or n_e < 1:
        raise ValueError("beta_of needs sig_adv > 0 and n_e >= 1")
    return sigma_ref / np.sqrt(n_e) / sig_adv


def kind_vars(kinds: np.ndarray, e2: np.ndarray, v0: float, n0: float, num: int) -> np.ndarray:
    """種類ごとの 平均[(答え − 今の予測)²]。全体の平均を v0 へ、種類の平均を全体へ、それぞれ n0 個分だけ寄せる。最後の 1 つは全体（種類 −1 が引く）"""
    va = (float(e2.sum()) + n0 * v0) / (len(e2) + n0)
    out = [(float(e2[kinds == k].sum()) + n0 * va) / (int((kinds == k).sum()) + n0) for k in range(num)]
    return np.array([*out, va])


def decision_ss(w: np.ndarray) -> tuple[float, int]:
    """§11.5 の (オ-1)：判断の回 w（候補 C × 回 R）の、候補の中心からの差を候補ごとの平均から引いた 2 乗和と自由度 (C−1)(R−1)。
    SS／d は 1 回の値のぶれ σ² の見積もりで、Var(A_c) ＝ σ²(C−1)／(C R)（寄せなしなら shrink と同じ）"""
    d = w - w.mean(0, keepdims=True)
    c, r = w.shape
    return float(((d - d.mean(1, keepdims=True)) ** 2).sum()), (c - 1) * (r - 1)


def proven_mod(p: np.ndarray, vals: np.ndarray, se_k: float, prior: tuple[float, float]) -> tuple[np.ndarray, np.ndarray]:
    """§11.5 の (カ)：候補ごとの差 (v_c − v_top) の分散（自由度 n − 1）を (d₀, s₀²) の方へ寄せた moderated t で、一番の手より良いと分かった候補。
    閾値は t_point(se_k, n − 1 ＋ d₀)（d₀ ＝ ∞ なら se_k）。8 回の差が全部同じ（SD 0）でも、寄せた分散は 0 にならないので小さい差は通らない。
    戻り値は（通った候補、候補ごとの差の分散 s²。一番の手は nan）"""
    top = int(np.argmax(p))
    d = vals - vals[top]
    n = vals.shape[1]
    m = d.mean(1)
    s2 = d.var(1, ddof=1)
    k = se_k if np.isinf(prior[0]) else t_point(float(se_k), round(n - 1 + prior[0], 2))
    ok = (m > 0) & (m > k * np.sqrt(pool_var(s2, n - 1, prior) / n))
    ok[top] = False
    s2 = s2.astype(float)
    s2[top] = np.nan
    return ok, s2


def info_target(p: np.ndarray, vals: np.ndarray, rc, vpri: tuple[float, float], spri: tuple[float, float], n_mb: int,
                switch: bool = False, lift: bool = True) -> dict:
    """§11.5（オーナー 2026-12-15）、recheck.strength = "info" の目標と強さ。p は候補の π_old（和 1）、vals は（候補, 繰り返し）。
    1. 選び（案 B）：S（偶数番）で proven_mod（カ）、かつ p < target_floor
    2. 持ち上げ：選ばれた候補の下限 ＝ target_floor × max(0, 2Φ(z_E) − 1)（E は奇数番、z は候補ごとの E の差。今までと同じ）→ p_l
    3. 傾け：いつも E の回（D (ii)。選ばれたかどうかで回を変えると、ぶれだけでも押しの平均が 0 にならない）。A を判断で 1 つの寄せた分散（オ-1）の
       λ_JS で縮め（10⁻⁶ 未満は 0）、一次の傾け → q
    4. 強さ（σ_adv を掛ける前の値）：持ち上げ unit_lift ＝ τ／(Var(A) N α λ)、傾け unit_tilt ＝ unit_lift／λ_JS（λ_JS ＝ 0 なら 0）。
       σ_adv を掛けると、持ち上げは K·coef_a、傾けは K／λ_JS·coef_a（K ＝ σ_adv²／Var(A)、coef_a ＝ τ／(N α λ σ_adv)）。
       傾けの押しは K × π ⊙ (A − π·A)／(N σ_adv)（PPO の行 K 本分）。持ち上げは λ_JS に比例しないので λ_JS で割らない
    switch・lift は比べのテストのためだけ（学習では使わない）：switch ＝ 選ばれた判断だけ E、ほかは全部の回で傾ける（§11.5 の形 A・B）、
    lift ＝ False なら選びはするが持ち上げない（持ち上げのない部分）"""
    from math import erf, sqrt

    s, e = vals[:, 0::2], vals[:, 1::2]
    top = int(np.argmax(p))
    lifted = np.zeros(len(p), bool)
    pl = p.copy()
    sel = np.zeros(len(p), bool)
    sel_s2 = np.full(len(p), np.nan)
    if rc.target_floor > 0:
        sel, sel_s2 = proven_mod(p, s, rc.target_floor_se, spri)
        sel &= p < rc.target_floor
        if sel.any() and lift:
            de = e - e[top]
            z = de.mean(1) / np.maximum(de.std(1, ddof=1) / np.sqrt(e.shape[1]), 1e-12)
            h = rc.target_floor * np.maximum(0.0, np.array([erf(x / sqrt(2)) for x in z]))
            lifted = sel & (p < h)
            if lifted.any():
                pl = np.where(lifted, h, p)
                pl = pl / pl.sum()
    w = vals if switch and not sel.any() else e
    c, r = w.shape
    ss, dof = decision_ss(w)
    s2 = ss / dof if dof > 0 else 0.0  # 1 回だけなら事前の値だけ（寄せの重み d ＝ 0）
    s2p = float(pool_var(s2, dof, vpri))
    var = s2p * (c - 1) / (c * r)
    a_raw = (w - w.mean(0, keepdims=True)).mean(1)
    tot = float((a_raw**2).sum())
    ljs = max(0.0, 1.0 - c * var / tot) if tot > 0 else 0.0
    ljs = ljs if ljs >= 1e-6 else 0.0
    _, tau = adv_tau(w, rc)
    a = ljs * a_raw
    q = tilt(pl, a, tau, "linear", rc.target_alpha)
    g = (a - pl @ a) / tau
    mx = float(np.abs(g[pl > 0]).max()) if (pl > 0).any() else 0.0
    lam = 1.0 if rc.target_alpha * mx <= 1.0 else 1.0 / (rc.target_alpha * mx)
    unit_lift = tau / (var * n_mb * rc.target_alpha * lam)
    return {"q": q, "pl": pl, "lifted": lifted, "unit_lift": unit_lift, "unit_tilt": unit_lift / ljs if ljs > 0 else 0.0,
            "tau": tau, "ljs": ljs, "var_a": var, "s2": s2, "s2p": s2p, "dof": dof, "sel_s2": sel_s2, "sel_d": s.shape[1] - 1}


def sample_with(probs: np.ndarray, u: np.ndarray) -> np.ndarray:
    c = np.cumsum(probs, axis=1)
    k = (c < (u * c[:, -1])[:, None]).sum(1)
    return np.minimum(k, probs.shape[1] - 1)


@dataclass
class Pending:
    seat: int
    cands: list[int]
    q: float
    p_old: np.ndarray  # (325,) この判断の π_old
    t: dict[str, torch.Tensor]  # この判断の観測（CPU）
    models: np.ndarray  # 席ごとの打ち手（枝分かれした時点）
    update: int
    vals: np.ndarray = field(default_factory=lambda: np.zeros(0))
    got: np.ndarray = field(default_factory=lambda: np.zeros(0, bool))
    winner: np.ndarray = field(default_factory=lambda: np.zeros(0))
    deltas: np.ndarray = field(default_factory=lambda: np.zeros(0))
    kind: int = -1
    # recheck.record_picks：(game_id, kyoku_idx, event_idx, seat)
    ids: tuple[int, int, int, int] | None = None
    # CURRICULUM_V2 §7（call_pairs）：枝の候補ごとの（方策の行動, ポンの後に切る牌〔−1 はなし〕）。cands は方策の行動（重ならない）。
    # follow はポンの行動ごとの（ポンの後の観測, 切れる牌, その観測での π_old〔全行動〕）
    pairs: list[tuple[int, int]] | None = None
    follow: dict[int, tuple[dict, np.ndarray, np.ndarray]] | None = None
    # 選んだ行動の候補の中の番号（−1 はなし：ポンの後の打牌の判断）。watch.recheck の「選ばなかった候補」に使う
    chosen: int = 0


@dataclass
class Done:
    t: dict[str, torch.Tensor]
    target: np.ndarray
    weight: float
    update: int
    # D-100：候補ごと・繰り返しごとの和了した人（判断した席から見た相対、流局は人数）と全員の点数の移動（相対の席の順）
    cands: list[int] = field(default_factory=list)
    winner: np.ndarray = field(default_factory=lambda: np.zeros(0))
    deltas: np.ndarray = field(default_factory=lambda: np.zeros(0))
    # §11.5 の 3：初めて学習に使った更新（-1 はまだ）。持っておく更新の数 life ＝ keep_updates ＋ 1 − (first − update)
    first: int = -1
    # §11.5 の (A)：作った時点の π_old（target_center = "now" の動き ＝ target − p_old）
    p_old: np.ndarray | None = None
    # recheck.strength = "info"（§11.5、2026-12-15）：持ち上げだけの目標、強さ（σ_adv を掛ける前）、候補の確率の和、種類、事前の値の見積もりに使う分散、見張りの記録
    target_lift: np.ndarray | None = None
    unit_lift: float = 0.0
    unit_tilt: float = 0.0
    mass: float = 1.0
    kind: int = -1
    tilt_s2: float = float("nan")
    tilt_d: int = 0
    sel_s2: np.ndarray = field(default_factory=lambda: np.zeros(0))
    sel_d: int = 0
    diag: dict | None = None
    # recheck.strength = "kind"：候補の平均[(答え − 今の予測)²] と τ（強さは初めて使う更新に決める）
    e2: float = float("nan")
    tau: float = 1.0
    # recheck.record_picks：どの判断か（Pending.ids）と、記録する値
    ids: tuple[int, int, int, int] | None = None
    pick: dict | None = None
    chosen: int = 0
    # recheck.strength = "logit"（RECHECK_CORRECT_PLAN §2.1）：候補のロジットに足す動き（全行動、候補でない行動は 0）と、候補の印
    logit_shift: np.ndarray | None = None
    logit_mask: np.ndarray | None = None


class Rechecker:
    def __init__(self, cfg: Config, env, num_players: int, seed: int):
        self.cfg = cfg
        self.rc = cfg.recheck
        self.env = env
        self.n = num_players
        self.rng = np.random.default_rng(seed)
        self.seed = seed
        self.pending: dict[int, Pending] = {}
        self.done: list[Done] = []
        # 終わった枝の数（始めから。stats の recheck.outcomes）
        self.outcomes = 0
        self.stats = {"branched": 0, "branch_tables": 0, "completed": 0, "confident": 0, "branch_rows": 0}
        # D-123：完了した判断の τ と、目標が π_old から動いた大きさ（全変動距離）。種類ごと（この更新の分）。
        # 2026-12-12（オーナーの決定 5 (c)）：動いた向きも（見送りの確率の 目標 − π_old〔見送りが候補のときだけ、ほかは nan〕と、π_old の一番高い行動の 目標 − π_old）
        self.tau_log: list[tuple[int, float, float, float, float]] = []
        self.pass_id = mj_py_action_index("pass")
        # D-106：種類ごとの判断の数（1 回の更新あたりの移動平均）と、この更新の数・抜き取った数
        self.strata = strata_tables(int(getattr(env, "num_actions", 325)))  # テストの代わりの環境は行動の数を持たない（ふつうの卓）
        self.kind_rows_ema = np.zeros(len(STRATA))
        self.kind_rows_cur = np.zeros(len(STRATA))
        self.kind_branched = np.zeros(len(STRATA), np.int64)
        # 2026-12-14（本 2 の確かめ）：target_floor のとき、下限まで上げた判断の数・候補の数（種類ごと）。記録だけ
        self.kind_floor_raised = np.zeros(len(STRATA), np.int64)
        self.kind_floor_cands = np.zeros(len(STRATA), np.int64)
        self.kind_completed = np.zeros(len(STRATA), np.int64)
        self.cur_update = -1
        # §11.5 の (オ-1)・(カ)：事前の値 (d₀, s₀²)。判断が prior_min_n に届くまでは設定の値（v2）、届いたら batch で更新ごとに見積もり直す
        self.vpri = (self.rc.var_prior_d0, self.rc.var_prior_s0)
        self.spri = (self.rc.sel_prior_d0, self.rc.sel_prior_s0)
        self.prior_src = "config"
        self.watch_hits: list[dict] = []
        self.push_log: list[tuple[int, float, float, float]] = []
        # 本 3（§11.2 の測り 2）：最下位のまま半荘が終わる和了の場面の [学習する席の判断の数, 選んだ数]（この更新の分）。act_x のある観測だけ。記録だけ
        self.last_win: np.ndarray | None = None
        # strength = "kind"：種類ごとの 平均[(答え − 今の予測)²]（最後は全体）と、この更新の σ_adv
        self.kvar = np.full(len(STRATA) + 1, float(self.rc.kind_var0))
        self.sig = float("nan")
        # recheck.record_picks：まだ書いていない行とファイル、まだ押しの決まっていない判断の数（対局ごと）、その対局の牌譜、終わったら牌譜を残す対局
        self.picks: list[dict] = []
        self.pick_files: dict[str, object] = {}
        self.pick_open: dict[int, int] = {}
        self.pick_logs: dict[int, str] = {}
        self.pick_want: set[int] = set()
        # D-163：必ず抜き取る種類の判断の数（1 回の更新あたりの移動平均と、この更新の数・選んだ数）
        self.always_rows_ema = 0.0
        self.always_rows_cur = 0
        self.always_taken_cur = 0
        self.always_acc = 0.0
        # CURRICULUM_V2 §7（selection = "uniform"）：選べる判断の数（1 回の更新あたりの移動平均と、この更新の数）。ポンの組がないときに選ばなかった鳴きの判断の数
        self.elig_ema = 0.0
        self.elig_cur = 0
        self.call_skipped = 0
        if self.rc.selection not in ("conf", "uniform") or self.rc.cands not in ("top", "all"):
            raise ValueError(f"recheck.selection = {self.rc.selection!r}, recheck.cands = {self.rc.cands!r}")
        if self.rc.call_pairs and self.rc.selection != "uniform":
            raise ValueError("recheck.call_pairs = true needs recheck.selection = 'uniform'")
        # call_pairs：ポンの後の観測の π_old を出す関数（rollout が置く。観測の dict → (行, 行動) の確率）
        self.policy_fn = None
        # call_pairs の見張り（測るだけ、オーナー 2026-12-18）：ポンごとの「一番良い切る牌の値（繰り返しを半分に分けて偏らない形）− 方策の重みの平均の値」
        self.pair_gap: list[float] = []
        self.follow_done = 0
        self.follow_key = -1
        # watch.recheck（CURRICULUM_V2 §9.2 の E）：種類ごとの [完了, 確信（π_old の一番 ≥ conf_threshold）, そのうち打ち比べの一番が逆, 逆が 2 SE を超える]
        self.watch = bool(getattr(cfg, "watch", None) and cfg.watch.recheck)
        self.contrary = np.zeros((len(STRATA), 4), np.int64)
        # 段 B の確かめに使う、batch の候補の行のうち「この更新で初めて使う判断の、選ばなかった候補」
        self.check_cands: np.ndarray | None = None
        self.stage_b_last: dict | None = None

    # ---- 1・2：抜き取りと枝分かれ
    def select(self, b: dict, li: np.ndarray, probs: torch.Tensor, actions: np.ndarray, models: np.ndarray, update: int) -> None:
        """学習する席の行（バッチの番号 li、確率 probs は GPU、models は行ごとの卓の席の打ち手）から抜き取り、枝分かれの卓を作る"""
        rc = self.rc
        if not rc.enabled or len(li) == 0:
            return
        mask = b["mask"][li]
        multi = mask.sum(1) >= 2
        if update != self.cur_update:
            if self.cur_update >= 0:
                first = not self.kind_rows_ema.any()
                self.kind_rows_ema = self.kind_rows_cur.copy() if first else 0.7 * self.kind_rows_ema + 0.3 * self.kind_rows_cur
                self.always_rows_ema = float(self.always_rows_cur) if self.always_rows_ema == 0 else (
                    0.7 * self.always_rows_ema + 0.3 * self.always_rows_cur)
                self.elig_ema = float(self.elig_cur) if self.elig_ema == 0 else 0.7 * self.elig_ema + 0.3 * self.elig_cur
            self.elig_cur = 0
            self.kind_rows_cur[:] = 0
            self.always_rows_cur = 0
            self.always_taken_cur = 0
            self.always_acc = float(self.rng.random())
            self.cur_update = update
        kind = stratum_of(mask, self.strata)
        np.add.at(self.kind_rows_cur, kind[multi], 1)
        if not multi.any():
            return
        p_top = probs.max(1).values.float().cpu().numpy()
        if rc.selection == "uniform":
            self._select_uniform(b, li, probs, actions, models, update, mask, multi, kind, p_top)
            return
        w = np.where(p_top >= rc.conf_threshold, rc.conf_boost, 1.0)
        wbar = float(w[multi].mean())
        q = rc.frac * (rc.random_share + (1 - rc.random_share) * w / wbar)
        if rc.per_kind_min > 0 and self.kind_rows_ema.any():
            # D-106：まれな種類は、1 回の更新で per_kind_min 回は抜き取る見込みの割合に上げる
            q_kind = np.minimum(1.0, rc.per_kind_min / np.maximum(self.kind_rows_ema, 1.0))
            q = np.maximum(q, q_kind[kind])
        # 必ず抜き取る種類（recheck.always_kinds）：その種類の行動が合法手にある判断は q ＝ 1、1 step の上限より優先
        always = np.zeros(len(li), bool)
        for k in rc.always_kinds:
            always |= (mask & self.strata[k][None, :]).any(1)
        always &= multi
        if rc.always_per_update > 0 and always.any():
            # D-163：1 更新あたり always_per_update 個まで。等間隔（間隔 ＝ 移動平均 × ALWAYS_SLACK ／ 数、始まりは更新ごとにでたらめ）に選ぶので、
            # 更新の前の方・後の方に偏らない。間隔に余裕を持たせ、上限で後の場面が落ちることを減らす。最初の更新（移動平均なし）は上限まで全部
            nmax = rc.always_per_update
            q_a = min(1.0, nmax / (self.always_rows_ema * ALWAYS_SLACK)) if self.always_rows_ema > 0 else 1.0
            idx_all = np.nonzero(always)[0]
            self.always_rows_cur += len(idx_all)
            cum = self.always_acc + q_a * np.arange(1, len(idx_all) + 1)
            hit = np.floor(cum) > np.floor(np.concatenate([[self.always_acc], cum[:-1]]))
            self.always_acc = float(cum[-1]) % 1.0
            idx = idx_all[hit][: max(nmax - self.always_taken_cur, 0)]
            self.always_taken_cur += len(idx)
            # 選んだ判断の q は選ばれる確率 q_a（重み 1／q）。選ばれなかった判断は今までの抜き取りの q のまま
            always = np.zeros(len(li), bool)
            always[idx] = True
            q = np.where(always, q_a, q)
        else:
            q = np.where(always, 1.0, q)
        must = np.nonzero(always)[0]
        rest = np.nonzero(multi & ~always & (self.rng.random(len(li)) < q))[0]
        room = max(rc.max_per_step - len(must), 0)
        if len(rest) > room:
            # 上限を超えたら、でたらめに選ぶ（並びの先頭に偏らない）
            rest = self.rng.choice(rest, room, replace=False) if room else rest[:0]
        pick = np.concatenate([must, rest]).astype(np.int64)
        if "act_x" in b:
            lw = multi & last_place_win(b["act_x"][li], self.n)
            c = np.array([lw.sum(), lw[pick].sum()], np.int64)
            self.last_win = c if self.last_win is None else self.last_win + c
        if len(pick) == 0:
            return
        pk = probs[torch.from_numpy(pick).to(probs.device)].float().cpu().numpy()
        for j, r in zip(pick, pk):
            i = int(li[j])
            legal = np.nonzero(mask[j])[0]
            chosen = int(actions[i])
            order = legal[np.argsort(-r[legal])]
            cands = [chosen] + [int(x) for x in order if int(x) != chosen][:2]
            rest = [int(x) for x in legal if int(x) not in cands]
            if rest:
                cands.append(int(self.rng.choice(rest)))
            # 必ず抜き取る種類の行動は候補に必ず入れる（その種類の中で確率の一番高いもの）
            for k in rc.always_kinds:
                ks = [int(x) for x in legal if self.strata[k][x]]
                if ks and not any(c in ks for c in cands):
                    cands.append(max(ks, key=lambda x: r[x]))
            did = int(b["decision_id"][i])
            made = self.env.branch(did, cands, rc.reps, int(self.rng.integers(1 << 62)))
            self.stats["branched"] += 1
            self.stats["branch_tables"] += made
            self.stats["confident"] += int(p_top[j] >= rc.conf_threshold)
            self.kind_branched[kind[j]] += 1
            ids = None
            if rc.record_picks:
                ids = (int(b["game_id"][i]), int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i]))
                self.pick_open[ids[0]] = self.pick_open.get(ids[0], 0) + 1
            self.pending[did] = Pending(
                ids=ids,
                seat=int(b["seat"][i]), cands=cands, q=float(q[j]), p_old=r.astype(np.float64),
                # 学習の行と同じ欄（rollout.recheck_keys）。2026-12-13 まで別の一覧で、cand_waits が抜けていた（手順 ⓪ の誤り 9）
                # 1 行ずつ写す：切り出したままだと、その行を持っている間、このステップの全部の行の配列がメモリに残る（2026-12-16）
                t={k: torch.from_numpy(b[k][i : i + 1].copy()) for k in recheck_keys(self.cfg) if k in b},
                models=models[j].copy(), update=update, kind=int(kind[j]),
                vals=np.zeros((len(cands), rc.reps)), got=np.zeros((len(cands), rc.reps), bool),
                winner=np.zeros((len(cands), rc.reps), np.int64), deltas=np.zeros((len(cands), rc.reps, self.n), np.float32),
            )

    def _select_uniform(self, b: dict, li: np.ndarray, probs: torch.Tensor, actions: np.ndarray, models: np.ndarray, update: int,
                        mask: np.ndarray, multi: np.ndarray, kind: np.ndarray, p_top: np.ndarray) -> None:
        """CURRICULUM_V2 §7（オーナー 2026-12-18）：選択肢が 2 つ以上ある判断から同じ確率で選ぶ。確率 q ＝ per_update ／ 選べる判断の数の移動平均
        （最初の更新は frac）。どの判断も同じ q なので、重み 1／q は全部同じ。1 step の上限 max_per_step を超えたら、でたらめに選ぶ"""
        rc = self.rc
        elig = multi.copy()
        if not rc.call_pairs:
            # ポン・大明槓のできる判断は「ポン＋切る牌」の組で打つ（call_pairs）。組を使わないときは選ばない（数だけ記録）
            call = (mask & (self.strata["pon"] | self.strata["daiminkan"])[None, :]).any(1)
            self.call_skipped += int((elig & call).sum())
            elig &= ~call
        self.elig_cur += int(elig.sum())
        q = min(1.0, rc.per_update / self.elig_ema) if (rc.per_update > 0 and self.elig_ema > 0) else rc.frac
        pick = np.nonzero(elig & (self.rng.random(len(li)) < q))[0]
        if len(pick) > rc.max_per_step:
            pick = self.rng.choice(pick, rc.max_per_step, replace=False)
        if "act_x" in b:
            lw = multi & last_place_win(b["act_x"][li], self.n)
            c = np.array([lw.sum(), lw[pick].sum()], np.int64)
            self.last_win = c if self.last_win is None else self.last_win + c
        if len(pick) == 0:
            return
        pk = probs[torch.from_numpy(pick.astype(np.int64)).to(probs.device)].float().cpu().numpy()
        for j, r in zip(pick, pk):
            i = int(li[j])
            legal = np.nonzero(mask[j])[0]
            chosen = int(actions[i])
            if rc.call_pairs and (mask[j] & self.strata["pon"]).any():
                self._branch_pairs(b, i, j, chosen, legal, q, r, models, update, kind, p_top)
                continue
            if rc.cands == "all":
                cands = [chosen] + [int(x) for x in legal if int(x) != chosen]
            else:
                order = legal[np.argsort(-r[legal])]
                cands = [chosen] + [int(x) for x in order if int(x) != chosen][:2]
                rest = [int(x) for x in legal if int(x) not in cands]
                if rest:
                    cands.append(int(self.rng.choice(rest)))
            self._branch(b, i, j, cands, q, r, models, update, kind, p_top)

    def _branch_pairs(self, b: dict, i: int, j: int, chosen: int, legal: np.ndarray, q: float, r: np.ndarray, models: np.ndarray,
                      update: int, kind: np.ndarray, p_top: np.ndarray) -> None:
        """CURRICULUM_V2 §7（オーナー 2026-12-18）：ポンのできる判断。ポンは「ポン＋切る牌」の組（切れる牌の全部）、ほかの合法手（見送り・大明槓・ロン）は
        そのまま打つ。ポンの値は、ポンの後の観測での π_old で重みを付けた平均（_complete_pairs）"""
        if self.policy_fn is None:
            raise RuntimeError("recheck.call_pairs needs Rechecker.policy_fn")
        did = int(b["decision_id"][i])
        acts = [chosen] + [int(x) for x in legal if int(x) != chosen]
        pairs: list[tuple[int, int]] = []
        follow = {}
        for a in acts:
            if self.strata["pon"][a]:
                fo = self.env.follow_observe(did, a)
                if len(fo["decision_id"]):
                    ds = np.nonzero(fo["mask"][0])[0]
                    pp = np.asarray(self.policy_fn(fo), np.float64)[0]
                    follow[a] = ({k: torch.from_numpy(fo[k][0:1].copy()) for k in recheck_keys(self.cfg) if k in fo}, ds, pp)
                    pairs += [(a, int(d)) for d in ds]
                    continue
            pairs.append((a, -1))
        self._branch(b, i, j, acts, q, r, models, update, kind, p_top, pairs=pairs, follow=follow)

    def _branch(self, b: dict, i: int, j: int, cands: list[int], q: float, r: np.ndarray, models: np.ndarray, update: int,
                kind: np.ndarray, p_top: np.ndarray, pairs: list[tuple[int, int]] | None = None, follow: dict | None = None) -> None:
        """判断 i（学習する席の行 j）を候補 cands で枝分かれさせ、結果を待つ判断に入れる"""
        rc = self.rc
        did = int(b["decision_id"][i])
        if pairs is None:
            made = self.env.branch(did, cands, rc.reps, int(self.rng.integers(1 << 62)))
        else:
            made = self.env.branch_then(did, [a for a, _ in pairs], [d for _, d in pairs], rc.reps, int(self.rng.integers(1 << 62)))
        nb = len(cands) if pairs is None else len(pairs)
        self.stats["branched"] += 1
        self.stats["branch_tables"] += made
        self.stats["confident"] += int(p_top[j] >= rc.conf_threshold)
        self.kind_branched[kind[j]] += 1
        ids = None
        if rc.record_picks:
            ids = (int(b["game_id"][i]), int(b["kyoku_idx"][i]), int(b["event_idx"][i]), int(b["seat"][i]))
            self.pick_open[ids[0]] = self.pick_open.get(ids[0], 0) + 1
        self.pending[did] = Pending(
            ids=ids,
            seat=int(b["seat"][i]), cands=cands, q=float(q), p_old=r.astype(np.float64),
            t={k: torch.from_numpy(b[k][i : i + 1].copy()) for k in recheck_keys(self.cfg) if k in b},
            models=models[j].copy(), update=update, kind=int(kind[j]),
            vals=np.zeros((nb, rc.reps)), got=np.zeros((nb, rc.reps), bool),
            winner=np.zeros((nb, rc.reps), np.int64), deltas=np.zeros((nb, rc.reps, self.n), np.float32),
            pairs=pairs, follow=follow,
        )

    def _complete_pairs(self, did: int, p: Pending) -> None:
        """「ポン＋切る牌」の組の結果を、ポンの判断（方策の行動ごと）と、ポンの後の打牌の判断（ポンごと）の答えにする。
        ポンの値 ＝ Σ_d π_old(d｜ポンの後) × 値(ポン, d)（繰り返しごと）。和了した人・点数の移動は、繰り返しごとに π_old で 1 つの切る牌を引いた枝のもの。
        ポンの後の打牌の判断は、選ぶ確率 q も同じ（重み 1／q）。見張り：繰り返しを半分に分け、片方で一番の切る牌を選んでもう片方で測った値の、重みの平均との差"""
        acts = np.array([a for a, _ in p.pairs])
        reps = p.vals.shape[1]
        vals = np.zeros((len(p.cands), reps))
        winner = np.zeros((len(p.cands), reps), np.int64)
        deltas = np.zeros((len(p.cands), reps, self.n), np.float32)
        subs = []
        for ci, a in enumerate(p.cands):
            rows = np.nonzero(acts == a)[0]
            if a not in p.follow:
                vals[ci], winner[ci], deltas[ci] = p.vals[rows[0]], p.winner[rows[0]], p.deltas[rows[0]]
                continue
            t, ds, pp = p.follow[a]
            w = pp[ds] / max(pp[ds].sum(), 1e-12)
            vals[ci] = w @ p.vals[rows]
            pick = self.rng.choice(len(rows), reps, p=w)
            winner[ci] = p.winner[rows[pick], np.arange(reps)]
            deltas[ci] = p.deltas[rows[pick], np.arange(reps)]
            if reps >= 2 and len(rows) >= 2:
                h = reps // 2
                m1, m2 = p.vals[rows, :h].mean(1), p.vals[rows, h:].mean(1)
                best = 0.5 * (m2[int(np.argmax(m1))] + m1[int(np.argmax(m2))])
                self.pair_gap.append(float(best - vals[ci].mean()))
            if len(rows) >= 2:
                subs.append(Pending(seat=p.seat, cands=[int(d) for d in ds], q=p.q, p_old=pp.copy(), t=t, models=p.models, update=p.update,
                                    vals=p.vals[rows].copy(), got=np.ones((len(rows), reps), bool), winner=p.winner[rows].copy(),
                                    deltas=p.deltas[rows].copy(), kind=STRATA.index("discard"), chosen=-1))
        main = Pending(seat=p.seat, cands=list(p.cands), q=p.q, p_old=p.p_old, t=p.t, models=p.models, update=p.update, vals=vals,
                       got=np.ones_like(vals, bool), winner=winner, deltas=deltas, kind=p.kind, ids=p.ids)
        self.pending[did] = main
        self._complete(did, main)
        for sp in subs:
            # ポンの後の打牌の判断：待っている判断の ID と重ならない負の番号で _complete を通す
            key = self.follow_key
            self.follow_key -= 1
            self.pending[key] = sp
            self._complete(key, sp)
            self.follow_done += 1

    def branch_models(self, b: dict, rows: np.ndarray) -> np.ndarray:
        """枝分かれの卓の行の打ち手（枝分かれした時点の席の割り当て）"""
        par = b["branch_of"][rows]
        seat = b["seat"][rows].astype(np.int64)
        return np.array([self.pending[int(p)].models[s] for p, s in zip(par, seat)], np.int64)

    def branch_actions(self, b: dict, rows: np.ndarray, probs: np.ndarray) -> np.ndarray:
        u = crn_u(b["branch_of"][rows], b["branch_rep"][rows], b["kyoku_idx"][rows], b["event_idx"][rows], b["seat"][rows])
        self.stats["branch_rows"] += len(rows)
        return sample_with(probs, u)

    # ---- 3・4：結果と目標
    def finished(self, fin: list[dict], term: np.ndarray) -> None:
        """枝分かれの卓の終わり（fin は branch の付いたもの、term はその局の終わりの報酬（席ごと））"""
        for f, tr in zip(fin, term):
            parent, seat, cand, rep = f["branch"]
            p = self.pending.get(int(parent))
            if p is None:
                continue
            p.vals[cand, rep] = tr[seat]
            p.got[cand, rep] = True
            st = f["stats"]
            deltas = [int(st["score_delta"][s]) for s in range(self.n)]
            winners = [s for s in range(self.n) if st["hora"][s] > 0]
            self.outcomes += 1
            p.winner[cand, rep] = self.n if not winners else (winners[0] - seat) % self.n
            p.deltas[cand, rep] = [deltas[(seat + j) % self.n] for j in range(self.n)]
            if p.got.all():
                if p.pairs is not None:
                    self._complete_pairs(int(parent), p)
                else:
                    self._complete(int(parent), p)

    def _complete(self, did: int, p: Pending) -> None:
        rc = self.rc
        mean = p.vals.mean(1)
        se = p.vals.std(1, ddof=1) / np.sqrt(p.vals.shape[1])
        tau = max(rc.tau_min, rc.tau_mult * float(np.median(se)))
        a = mean - mean.mean()
        c = np.array(p.cands)
        po = p.p_old.copy()
        mass = po[c].sum()
        base = po[c]
        info = None
        kind_a = None
        if rc.strength in ("kind", "single") and mass > 0:
            # RECHECK_CORRECT_PLAN §3（recheck.se_split）：S で選び E で押す。False は今まで（全部の繰り返しで）
            z, tau, e2 = se_kind_answer(base / mass, p.vals, rc.se_gate_k, rc.se_sign_agree) if rc.se_split else kind_answer(base / mass, p.vals)
            kind_a = {"e2": e2, "tau": tau, "mass": float(mass), "kind": p.kind,
                      "diag": {"cands": list(p.cands), "vals": p.vals.round(5).tolist(), "e2": e2, "tau": tau}}
        elif rc.strength == "logit" and mass > 0:
            # RECHECK_CORRECT_PLAN §2.1 の案 L：目標の分布は π_old のまま（z ＝ base）、学ぶのはロジットの動き（recheck_loss の logit の項）
            zs, move = logit_shift(base / mass, p.vals, rc)
            shift = np.zeros(len(po), np.float32)
            shift[c] = zs
            cmask = np.zeros(len(po), bool)
            cmask[c] = True
            self.stats["se_moved"] = self.stats.get("se_moved", 0) + int(move.any())  # S の門を通った判断の数（更新ごとに 0 に戻る）
            kind_a = {"kind": p.kind, "mass": float(mass), "logit_shift": shift, "logit_mask": cmask,
                      "diag": {"cands": list(p.cands), "vals": p.vals.round(5).tolist(), "shift": zs.round(5).tolist(), "moved": move.tolist()}}
            z = base
        elif (rc.target_form != "exp" or rc.target_gate or rc.target_floor_split) and mass > 0:
            # §11.5：新しい形（既定の形はこの下の今までの計算のまま）
            if rc.strength == "info":
                info = info_target(base / mass, p.vals, rc, self.vpri, self.spri, self.cfg.ppo.minibatch)
                q, lifted = info["q"], info["lifted"]
                tau = info["tau"]
            else:
                q, lifted = cand_target(base / mass, p.vals, rc)
            if rc.target_floor > 0 and p.kind >= 0:
                self.kind_completed[p.kind] += 1
                self.kind_floor_raised[p.kind] += int(lifted.any())
                self.kind_floor_cands[p.kind] += int(lifted.sum())
            z = q
        else:
            if rc.target_floor > 0 and mass > 0:
                lifted = proven(base / mass, p.vals, rc.target_floor_se) & (base / mass < rc.target_floor)
                if p.kind >= 0:
                    self.kind_completed[p.kind] += 1
                    self.kind_floor_raised[p.kind] += int(lifted.any())
                    self.kind_floor_cands[p.kind] += int(lifted.sum())
                base = raise_proven(base / mass, p.vals, rc.target_floor, rc.target_floor_se) * mass
            z = base * np.exp((a - a.max()) / tau)
        target = po.copy()
        target[c] = mass * z / max(z.sum(), 1e-12) if mass > 0 else 0.0
        target = target / target.sum()
        top = int(np.argmax(po))
        pass_shift = float(target[self.pass_id] - po[self.pass_id]) if self.pass_id in p.cands else float("nan")
        self.tau_log.append((p.kind, tau, float(0.5 * np.abs(target - po).sum()), pass_shift, float(target[top] - po[top])))
        extra = {}
        if rc.strength == "info" and info is not None:
            # 持ち上げだけの目標（候補の中は mass × p_l）。動きは 持ち上げ ＝ これ − π_old、傾け ＝ 目標 − これ（強さを分けて掛ける）
            tl = po.copy()
            tl[c] = mass * info["pl"]
            tl = tl / tl.sum()
            extra = {"target_lift": tl.astype(np.float32), "unit_lift": info["unit_lift"], "unit_tilt": info["unit_tilt"], "mass": float(mass),
                     "kind": p.kind, "tilt_s2": info["s2"], "tilt_d": info["dof"], "sel_s2": info["sel_s2"][~np.isnan(info["sel_s2"])],
                     "sel_d": info["sel_d"], "diag": {"cands": list(p.cands), "vals": p.vals.round(5).tolist(), "s2": info["s2"], "s2_pooled": info["s2p"],
                                                    "var_a": info["var_a"], "lambda_js": info["ljs"], "tau": info["tau"], "lifted": info["lifted"].tolist(),
                                                    "var_prior": list(self.vpri), "sel_prior": list(self.spri), "sel_s2": info["sel_s2"].tolist()}}
        if rc.strength in ("kind", "single", "logit"):
            # 持ち上げはない（info_parts の「持ち上げだけの目標」＝ π_old）
            extra = (kind_a or {"kind": p.kind}) | {"target_lift": (po / po.sum()).astype(np.float32)}
        if rc.record_picks:
            extra |= {"ids": p.ids, "pick": {"p": po[c].round(6).tolist(), "mean": mean.round(5).tolist(), "se": se.round(5).tolist(), "q": p.q}}
        if self.watch and p.kind >= 0:
            self._watch_contrary(p, po, c, mean)
        self.done.append(Done(t=p.t, target=target.astype(np.float32), weight=min(1.0 / max(p.q, 1e-12), rc.weight_cap), update=p.update,
                              cands=list(p.cands), winner=p.winner, deltas=p.deltas,
                              p_old=(po / po.sum()).astype(np.float32) if rc.target_center == "now" else None, chosen=p.chosen,
                              **({"kind": p.kind} | extra)))
        self.stats["completed"] += 1
        del self.pending[did]

    def _watch_contrary(self, p: Pending, po: np.ndarray, c: np.ndarray, mean: np.ndarray) -> None:
        """「確信しているのに打ち比べと逆」：π_old の一番の行動（全部の行動で）が conf_threshold 以上で候補にあり、打ち比べの平均の一番がそれと違う。
        2 SE：一番の平均 − π_old の一番の平均 ＞ 2 × √(両方の平均の分散の和)"""
        row = self.contrary[p.kind]
        row[0] += 1
        top = int(np.argmax(po))
        if po[top] / max(po.sum(), 1e-12) < self.rc.conf_threshold or top not in p.cands:
            return
        row[1] += 1
        ti = p.cands.index(top)
        if self.rc.se_split:
            # RECHECK_CORRECT_PLAN §5 の a：一番を選ぶのは S の平均、逆かどうかと 2 SE の比べは E の同じ回の対の差（勝者の呪いを入れない）
            s, e = p.vals[:, 0::2], p.vals[:, 1::2]
            bi = int(np.argmax(s.mean(1)))
            if bi == ti:
                return
            row[2] += 1
            d = e[bi] - e[ti]
            se = d.std(ddof=1) / np.sqrt(len(d)) if len(d) >= 2 else np.inf
            row[3] += int(d.mean() > 2 * se)
            return
        bi = int(np.argmax(mean))
        if bi == ti:
            return
        row[2] += 1
        r = p.vals.shape[1]
        se = np.sqrt((p.vals[bi].var(ddof=1) + p.vals[ti].var(ddof=1)) / r) if r >= 2 else np.inf
        row[3] += int(mean[bi] - mean[ti] > 2 * se)

    def stage_b_check(self, model, rt: dict, bf16: bool) -> dict | None:
        """watch.recheck（CURRICULUM_V2 §9.2 の E）：この更新で初めて使う判断の、選ばなかった候補の段 B の予測（学ぶ前）と打ち比べの結果。
        和了する人（判断した席から見た相対の席と流局）の Brier（繰り返しの平均）、自分の和了の確率の較正（10 区間）、種類ごとの Brier"""
        from .rollout import forward

        if self.check_cands is None or not self.check_cands.any():
            return None
        sel = np.nonzero(self.check_cands)[0]
        cr = rt["cand_rows"].cpu().numpy()
        ca = rt["cand_acts"]
        probs = []
        # 判断（行）を 256 個ずつ：その行だけを推論して、候補の行を詰め直す
        dec = np.unique(cr[sel])
        with torch.no_grad():
            for s0 in range(0, len(dec), 256):
                ds = dec[s0 : s0 + 256]
                cs = sel[np.isin(cr[sel], ds)]
                ti = torch.from_numpy(ds.astype(np.int64)).to(rt["cand_rows"].device)
                t = {k: v[ti] for k, v in rt["t"].items()}
                out = forward(model, t, bf16, critic=False)
                if out.pred is None:
                    return None
                rows = torch.from_numpy(np.searchsorted(ds, cr[cs]).astype(np.int64)).to(ti.device)
                acts = ca[torch.from_numpy(cs.astype(np.int64)).to(ca.device)]
                if out.pred.get("v2"):
                    p2 = model.predict2
                    b = p2.stage_b(out.pred["h"], out.pred["a"], t["cand_x"], t["table_facts"], rows, acts, model.discard_kind_t, model.cf_index_t)
                    probs.append((cs, b["winner_prob"].float()))
                else:
                    pm = model.predict
                    a = pm.stage_a(model, out.pred["h"]) if "h" in out.pred else out.pred["a"]
                    probs.append((cs, torch.softmax(pm.stage_b(out.pred["h"], a, t["cand_x"], rows, acts)["winner"].float(), -1)))
        sel = np.concatenate([c for c, _ in probs])
        prob = torch.cat([x for _, x in probs])
        prob = prob.cpu().numpy().astype(np.float64)
        y = rt["cand_winner"].cpu().numpy()[sel]  # (候補, 繰り返し)
        k = prob.shape[1]
        onehot = np.eye(k)[y]  # (候補, 繰り返し, k)
        brier = ((prob[:, None, :] - onehot) ** 2).sum(-1).mean(1)
        p0, y0 = prob[:, 0], (y == 0).mean(1)
        edges = np.linspace(0, 1, 11)
        bins = np.clip(np.digitize(p0, edges) - 1, 0, 9)
        calib = [[round(float(p0[bins == i].mean()), 4), round(float(y0[bins == i].mean()), 4), int((bins == i).sum())] for i in range(10) if (bins == i).any()]
        ece = float(sum(n * abs(pm_ - ym) for pm_, ym, n in calib) / len(p0))
        kinds = np.array([self.done[int(r)].kind for r in cr[sel]])
        self.stage_b_last = {"n_cands": len(p0), "brier": float(brier.mean()), "self_win_ece": ece, "self_win_calib": calib,
                             "brier_by_kind": {STRATA[i]: [float(brier[kinds == i].mean()), int((kinds == i).sum())]
                                               for i in range(len(STRATA)) if (kinds == i).any()}}
        return self.stage_b_last

    def refit_priors(self) -> None:
        """§11.5 の (オ-1)・(カ)：持っておく判断が prior_min_n 個以上なら、その分散から (d₀, s₀²) を見積もり直す（足りなければ設定の値のまま）。
        ここで見積もった値は、次の rollout で完了する判断に使う"""
        ds = [d for d in self.done if d.tilt_d > 0]
        if len(ds) < self.rc.prior_min_n:
            return
        try:
            vp = smyth_prior([d.tilt_s2 for d in ds], [d.tilt_d for d in ds], self.rc.var_zero)
            sp = smyth_prior(np.concatenate([d.sel_s2 for d in ds]), np.concatenate([np.full(len(d.sel_s2), d.sel_d) for d in ds]), self.rc.var_zero)
        except ValueError:
            if self.rc.var_zero > 0:
                # 分散がほとんど 0 ばかり：前の見積もりを引きずらず、設定の値に戻す
                self.vpri, self.spri = (self.rc.var_prior_d0, self.rc.var_prior_s0), (self.rc.sel_prior_d0, self.rc.sel_prior_s0)
                self.prior_src = "config"
            return
        self.vpri, self.spri, self.prior_src = vp, sp, "buffer"

    def set_kind_strength(self) -> None:
        """strength = "kind"：前の更新までに使った判断から種類ごとの v を出し、初めて使う判断の強さを決める（自分の答えは自分の強さに入らない。使い回しの間は変えない）"""
        old = [d for d in self.done if d.first >= 0 and np.isfinite(d.e2)]
        self.kvar = kind_vars(np.array([d.kind for d in old], np.int64), np.array([d.e2 for d in old], float), float(self.rc.kind_var0),
                              float(self.rc.kind_prior_n), len(STRATA))
        single = self.rc.strength == "single"
        for d in self.done:
            if d.first < 0 and np.isfinite(d.e2):
                # "single"（CURRICULUM_V2 §7）：全部の判断に 1 つの v ＝ 全体の平均[A²]（kind_vars の最後、kind_var0 へ kind_prior_n 個分寄せる）
                v = float(self.kvar[-1] if single else self.kvar[d.kind])
                d.unit_tilt = d.tau / (self.cfg.ppo.minibatch * v)
                d.diag["var_a"] = v

    def games_finished(self, fin: list[dict]) -> None:
        """recheck.record_picks：終わった対局の牌譜を、残す判断のある対局と、まだ押しの決まっていない判断のある対局だけ持つ"""
        for f in fin:
            g, text = int(f["game_id"]), f.get("log_jsonl")
            if not text:
                continue
            if g in self.pick_want:
                self.pick_want.discard(g)
                self.pick_files[f"{g}.mjlog.jsonl"] = text
            elif self.pick_open.get(g):
                self.pick_logs[g] = text

    def record(self, update: int, pushes: np.ndarray | None, sl: np.ndarray | None, st: np.ndarray | None) -> None:
        """recheck.record_picks：この更新で初めて学習に使う判断を 1 行ずつ。押しが record_push を超えたものは入力と牌譜も"""
        names = None
        for i, d in enumerate(self.done):
            if d.first != update or d.ids is None:
                continue
            if names is None:
                import mj_py

                from .model import NUM_ACTIONS_WIDE, action_names_for

                # 広い卓の名前（0〜324 はふつうの名前と同じ）
                names = action_names_for(NUM_ACTIONS_WIDE)
            g, k, e, s = d.ids
            push = None if pushes is None else float(pushes[i])
            self.picks.append({"update": update, "made_update": d.update, "game_id": g, "kyoku_idx": k, "event_idx": e, "seat": s,
                               "kind": STRATA[d.kind] if d.kind >= 0 else None, "acts": [names[a] for a in d.cands], **(d.pick or {}), "weight": d.weight,
                               "strength_lift": None if sl is None else float(sl[i]), "strength_tilt": None if st is None else float(st[i]), "push": push})
            big = self.rc.record_all or (push is not None and 0 < self.rc.record_push < push)
            if big:
                self.pick_files[f"{g}-{k}-{e}-{s}.npz"] = {n: v.numpy() for n, v in d.t.items()}
                if g in self.pick_logs:
                    self.pick_files[f"{g}.mjlog.jsonl"] = self.pick_logs[g]
                else:
                    self.pick_want.add(g)
            self.pick_open[g] = self.pick_open.get(g, 1) - 1
            if self.pick_open[g] <= 0:
                del self.pick_open[g]
                self.pick_logs.pop(g, None)

    def info_parts(self, update: int, sig_adv: float) -> tuple[np.ndarray, ...]:
        """strength = "info"・"kind"（持ち上げは 0）の判断ごとの動き（持ち上げ・傾け）と強さ（σ_adv を掛けた値）。見張り（push_watch）と種類ごとの記録もここで"""
        rc = self.rc
        tl = np.stack([d.target_lift if d.target_lift is not None else d.target for d in self.done])
        tg = np.stack([d.target for d in self.done])
        po = np.stack([d.p_old for d in self.done])
        sl = np.array([sig_adv * d.unit_lift for d in self.done])
        st = np.array([sig_adv * d.unit_tilt for d in self.done])
        mass = np.array([max(d.mass, 1e-12) for d in self.done])
        rows = max(rc.rows_per_minibatch, 1)
        lift_push = 0.5 * np.abs(sl[:, None] * (tl - po)).sum(1) / mass * rows
        tilt_push = 0.5 * np.abs(st[:, None] * (tg - tl)).sum(1) / mass * rows
        push = 0.5 * np.abs(sl[:, None] * (tl - po) + st[:, None] * (tg - tl)).sum(1) / mass * rows
        for i, d in enumerate(self.done):
            if d.first == update:
                self.push_log.append((d.kind, float(lift_push[i]), float(tilt_push[i]), float(push[i])))
            if rc.push_watch > 0 and push[i] > rc.push_watch:
                self.watch_hits.append({"update": update, "made_update": d.update, "push": float(push[i]), "lift_push": float(lift_push[i]),
                                        "tilt_push": float(tilt_push[i]), "sigma_adv": sig_adv, "strength_lift": float(sl[i]), "strength_tilt": float(st[i]),
                                        "K": sig_adv**2 / d.diag["var_a"] if d.diag else None, "kind": STRATA[d.kind] if d.kind >= 0 else None} | (d.diag or {}))
        self.sig = sig_adv
        if rc.record_picks:
            self.record(update, push, sl, st)
        return tl - po, tg - tl, sl, st

    def batch(self, update: int, dev: torch.device, sig_adv: float | None = None, model=None) -> dict | None:
        """学習に使う完了した判断（古いものは捨てる）。weight は平均 1 に割り直す。
        strength = "info" では sig_adv（この更新の GAE の利得の標準偏差、ppo の adv_norm = "batch" と同じ）が要る。見張りに当たったら None。
        model（今の重み ＝ 前の更新で学んだ後）を渡し recheck.logit_stop なら、この更新で持っておく判断から外れる判断の越える量を stats の overshoot に書く"""
        gone = [d for d in self.done if update - d.update > self.rc.keep_updates]
        self.done = [d for d in self.done if update - d.update <= self.rc.keep_updates]
        if model is not None and self.rc.logit_stop and self.rc.strength == "logit":
            used = [d for d in gone if d.first >= 0 and d.logit_shift is not None]
            if used:
                self.stats["overshoot"] = end_overshoot(model, used, dev)
        if self.rc.strength == "info":
            self.refit_priors()
        elif self.rc.strength in ("kind", "single"):
            rc = self.rc
            if rc.target_floor > 0 or rc.target_gate or rc.target_floor_split or rc.target_form != "linear":
                raise ValueError(f"recheck.strength = {rc.strength!r} needs target_floor = 0, target_gate = false, target_floor_split = false, target_form = 'linear'")
            self.set_kind_strength()
        elif self.rc.strength == "logit":
            rc = self.rc
            if not rc.se_split or rc.target_floor > 0 or rc.target_gate or rc.target_floor_split or rc.sigma_ref <= 0:
                raise ValueError("recheck.strength = 'logit' needs se_split = true, sigma_ref > 0, target_floor = 0, target_gate = false, target_floor_split = false")
        elif self.rc.strength != "coef":
            raise ValueError(f"recheck.strength = {self.rc.strength!r}")
        if self.rc.se_split and (self.rc.reps < 4 or self.rc.reps % 2 or self.rc.strength not in ("kind", "single", "logit")):
            raise ValueError("recheck.se_split needs reps >= 4 (even) and strength = 'kind', 'single' or 'logit'")
        if self.rc.logit_stop and self.rc.strength != "logit":
            raise ValueError("recheck.logit_stop needs recheck.strength = 'logit'")
        if not self.done:
            self.check_cands = None
            return None
        new = [d.first < 0 for d in self.done]
        for d in self.done:
            if d.first < 0:
                d.first = update
        life = [self.rc.keep_updates + 1 - (d.first - d.update) for d in self.done]
        t = {k: torch.cat([d.t[k] for d in self.done]).to(dev) for k in self.done[0].t}
        w = np.array([d.weight for d in self.done])
        # D-100：選ばなかった候補を含む候補ごとの結果（行, 行動, 和了した人の繰り返しごと, 点数の移動の繰り返しごと）
        cr, ca, cw, cd = [], [], [], []
        chk = []
        for i, d in enumerate(self.done):
            for c, act in enumerate(d.cands):
                cr.append(i)
                ca.append(act)
                cw.append(d.winner[c])
                cd.append(d.deltas[c])
                chk.append(new[i] and c != d.chosen)
        self.check_cands = np.array(chk, bool) if self.watch else None
        extra = {}
        if self.rc.target_center == "now":
            # §11.5 の (A)、案 (iv)：作った時点の動き（目標 − π_old）を渡し、recheck_loss が今の方策に足す。
            # 押しは目標に着いても止まらないので、使い回しの分だけ押しすぎないよう weight_once と必ず一緒に（オーナー 2026-12-14）
            if not self.rc.weight_once:
                raise ValueError("recheck.target_center = 'now' needs recheck.weight_once = true")
            if self.rc.strength == "logit":
                # RECHECK_CORRECT_PLAN §2.1：判断ごとのロジットの動き（押しの大きさの記録は |動き| の一番）
                sh = np.stack([d.logit_shift for d in self.done])
                lm = np.stack([d.logit_mask for d in self.done])
                extra |= {"logit_shift": torch.from_numpy(sh).float().to(dev), "logit_mask": torch.from_numpy(lm).to(dev)}
                if self.rc.logit_stop:
                    # §2.1 の H：判断を作った時の、候補の中で平均を引いたロジット z̃_old（logit_old_of）
                    po = np.stack([d.p_old for d in self.done])
                    self.stats["logit_old_clamped"] = self.stats.get("logit_old_clamped", 0) + int((lm & (po < np.finfo(np.float32).tiny)).sum())
                    extra["logit_old"] = torch.from_numpy(logit_old_of(po, lm)).float().to(dev)
                if self.rc.record_picks:
                    self.record(update, np.abs(sh).max(1), None, None)
            elif self.rc.strength in ("info", "kind", "single"):
                if sig_adv is None:
                    raise ValueError(f"recheck.strength = {self.rc.strength!r} needs sig_adv")
                if self.rc.strength == "info" and (self.rc.target_form != "shrink_linear" or not self.rc.target_floor_split):
                    raise ValueError("recheck.strength = 'info' needs target_form = 'shrink_linear' and target_floor_split = true")
                sh_l, sh_t, sl, st = self.info_parts(update, float(sig_adv))
                if self.watch_hits:
                    return None
                extra |= {"shift_lift": torch.from_numpy(sh_l).float().to(dev), "shift_tilt": torch.from_numpy(sh_t).float().to(dev),
                          "s_lift": torch.from_numpy(sl).float().to(dev), "s_tilt": torch.from_numpy(st).float().to(dev)}
            else:
                extra["shift"] = torch.from_numpy(np.stack([d.target - d.p_old for d in self.done])).float().to(dev)
        elif self.rc.strength in ("info", "kind", "single", "logit"):
            raise ValueError(f"recheck.strength = {self.rc.strength!r} needs recheck.target_center = 'now'")
        elif self.rc.target_center != "old":
            raise ValueError(f"recheck.target_center = {self.rc.target_center!r}")
        if self.rc.record_picks and self.rc.strength == "coef":
            self.record(update, None, None, None)
        return extra | {"t": t, "target": torch.from_numpy(np.stack([d.target for d in self.done])).to(dev),
                "weight": torch.from_numpy(w / w.mean()).float().to(dev), "life": torch.tensor(life, dtype=torch.float32, device=dev),
                "cand_rows": torch.tensor(cr, device=dev), "cand_acts": torch.tensor(ca, device=dev),
                "cand_winner": torch.from_numpy(np.stack(cw)).to(dev), "cand_deltas": torch.from_numpy(np.stack(cd)).to(dev)}

    def take_stats(self) -> dict:
        out = dict(self.stats) | {"pending": len(self.pending), "buffer": len(self.done), "outcomes": self.outcomes,
                                  "branched_by_kind": {k: int(v) for k, v in zip(STRATA, self.kind_branched)},
                                  "always_rows_ema": round(self.always_rows_ema, 1), "always_taken": int(self.always_taken_cur),
                                  "decisions_by_kind_ema": {k: float(v) for k, v in zip(STRATA, self.kind_rows_ema)}}
        tl = self.tau_log
        kinds = [k for k in sorted({x[0] for x in tl}) if k >= 0]
        out["tau_by_kind"] = {STRATA[k]: float(np.median([x[1] for x in tl if x[0] == k])) for k in kinds}
        out["target_tv_by_kind"] = {STRATA[k]: float(np.mean([x[2] for x in tl if x[0] == k])) for k in kinds}
        # 符号付き：正なら見送り（一番高い行動）の確率を上げる向き。見送りが候補にない種類は書かない
        out["target_pass_shift_by_kind"] = {STRATA[k]: float(np.mean(v)) for k in kinds
                                            if (v := [x[3] for x in tl if x[0] == k and not np.isnan(x[3])])}
        out["target_top_shift_by_kind"] = {STRATA[k]: float(np.mean([x[4] for x in tl if x[0] == k])) for k in kinds}
        if self.rc.target_floor > 0:
            # 下限まで上げた判断の割合と候補の数（種類ごと、この更新で完了した判断のうち）。target_floor = 0 では書かない
            out["floor_raised_by_kind"] = {STRATA[k]: int(self.kind_floor_raised[k]) for k in range(len(STRATA)) if self.kind_completed[k]}
            out["floor_raised_cands_by_kind"] = {STRATA[k]: int(self.kind_floor_cands[k]) for k in range(len(STRATA)) if self.kind_completed[k]}
            out["floor_completed_by_kind"] = {STRATA[k]: int(self.kind_completed[k]) for k in range(len(STRATA)) if self.kind_completed[k]}
        if self.rc.strength == "info":
            # §11.5（2026-12-15）：事前の値（どこから）と、この更新で初めて使った判断の押しの大きさ（s×TV、種類ごとの平均と最大）
            out["var_prior"] = {"d0": self.vpri[0], "s0": self.vpri[1], "source": self.prior_src}
            out["sel_prior"] = {"d0": self.spri[0], "s0": self.spri[1], "source": self.prior_src}
        if self.rc.strength in ("kind", "single"):
            # 種類ごとの v ＝ 平均[(答え − 今の予測)²] と強さ K ＝ σ_adv²／v（最後の更新）。"single" で使うのは "all
            out["kind_var"] = {k: float(v) for k, v in zip((*STRATA, "all"), self.kvar)}
            out["kind_k"] = {k: float(self.sig**2 / v) for k, v in zip((*STRATA, "all"), self.kvar)} if np.isfinite(self.sig) else None
        if self.rc.strength in ("info", "kind", "single"):
            pl = self.push_log
            ks = sorted({x[0] for x in pl if x[0] >= 0})
            out["lift_push_by_kind"] = {STRATA[k]: float(np.mean([x[1] for x in pl if x[0] == k])) for k in ks}
            out["tilt_push_by_kind"] = {STRATA[k]: float(np.mean([x[2] for x in pl if x[0] == k])) for k in ks}
            out["push_max_by_kind"] = {STRATA[k]: float(np.max([x[3] for x in pl if x[0] == k])) for k in ks}
            out["push_max"] = float(max((x[3] for x in pl), default=0.0))
            out["watch_hits"] = len(self.watch_hits)
            self.push_log = []
        if self.rc.selection == "uniform":
            out["eligible_ema"] = round(self.elig_ema, 1)
            out["call_skipped"] = int(self.call_skipped)
            self.call_skipped = 0
        if self.watch:
            out["watch"] = {"contrary_by_kind": {STRATA[i]: {"completed": int(r[0]), "confident": int(r[1]), "contrary": int(r[2]), "contrary_2se": int(r[3])}
                                                 for i, r in enumerate(self.contrary) if r[0]},
                            "stage_b_unchosen": self.stage_b_last}
            self.contrary[:] = 0
            self.stage_b_last = None
        if self.rc.call_pairs:
            # 見張り（測るだけ）：ポンの「一番良い切る牌の値（偏らない形）− 方策の重みの平均」。u50 ごとの分布は stats.jsonl の値を集めて見る
            g = np.array(self.pair_gap)
            out["pair_gap"] = {"n": len(g), "values": [round(float(x), 5) for x in g],
                               **({"mean": float(g.mean()), "p10": float(np.quantile(g, 0.1)), "p50": float(np.median(g)),
                                   "p90": float(np.quantile(g, 0.9))} if len(g) else {})}
            out["follow_completed"] = int(self.follow_done)
            self.pair_gap, self.follow_done = [], 0
        if self.last_win is not None:
            out["last_place_win"] = {"seen": int(self.last_win[0]), "picked": int(self.last_win[1])}
            self.last_win[:] = 0
        self.kind_floor_raised[:] = 0
        self.kind_floor_cands[:] = 0
        self.kind_completed[:] = 0
        self.tau_log = []
        self.stats.pop("overshoot", None)  # §8.7 の見張り：その更新で一生を終えた判断がある時だけ書く（数ではないので 0 に戻さない）
        for k in self.stats:
            self.stats[k] = 0
        self.kind_branched[:] = 0
        return out


def split_batch(rt: dict, parts: int, gen: torch.Generator) -> list[dict | None]:
    """D-170：完了した判断のまとまりを parts 個（1 エポックのミニバッチの数）に、でたらめな順で分ける（判断の数が足りない所は None）。
    どの判断もちょうど 1 回。`share` ＝ 1 / parts を付け、recheck_loss の分母を「全部の重みの和 × share」にする。
    全部の部分の損失の平均は、分けない損失と同じ（勾配も同じ）"""
    return [take_batch(rt, ix, parts) if len(ix) else None for ix in torch.randperm(len(rt["weight"]), generator=gen).tensor_split(parts)]


def repeat_batch(rt: dict, parts: int, rows: int, gen: torch.Generator) -> list[dict]:
    """D-172：parts 個のミニバッチのどれにも rows 個ずつ。判断をでたらめに並べて前から取り、足りなくなったら並べ直す（1 つのミニバッチの中に同じ判断は 2 回入らない）。
    どの判断も同じ見込みの回数だけ使う。大きさは split_batch と同じ数え方（どのミニバッチも「全部の判断の重み付き平均」の見込み）で、1 つのミニバッチの判断が多い分ぶれが小さい"""
    n = len(rt["weight"])
    rows = min(rows, n)
    out: list[dict] = []
    while len(out) < parts:
        p = torch.randperm(n, generator=gen)
        out += [take_batch(rt, p[s : s + rows], n / rows) for s in range(0, n - rows + 1, rows)][: parts - len(out)]
    return out


def once_scale(parts: list[dict | None], rt: dict, epochs: int) -> list[dict | None]:
    """§11.5 の 3（recheck.weight_once）：1 つの判断の重みの合計を、1 回だけ学ぶときの重みに合わせる。1 エポックの部分 parts（take_batch の形）で
    判断 i を使うたびの重みに 1 ／ (このエポックで使う回数 × epochs × life_i) を掛ける（life ＝ 持っておく更新の数、Rechecker.batch）。
    分母 weight_sum はそのまま（1 回ごとの大きさの数え方は今まで）なので、全部のエポック・全部の更新を足すと、どの判断も 1 回分。
    KL で早く止めたエポック・再開で消えた判断・あるエポックで 1 回も使われなかった判断（repeat_batch の 1 回りの残りに当たり続けたとき）の分は足りないまま（ふつうの rollout の行と同じ）。候補ごとの結果の損失（cand_share）は変えない"""
    w = rt["weight"]
    cnt = torch.zeros(len(w), device=w.device)
    for q in parts:
        if q is not None:
            cnt.index_add_(0, q["ix"], torch.ones(len(q["ix"]), device=w.device))
    life = rt.get("life", torch.ones(len(w), device=w.device))
    return [None if q is None else q | {"weight": q["weight"] / (cnt[q["ix"]] * epochs * life[q["ix"]])} for q in parts]


def take_batch(rt: dict, ix: torch.Tensor, scale: float) -> dict:
    """判断 ix（重なりなし）だけのまとまり。損失の分母は「全部の重みの和 ÷ scale」"""
    n, dev = len(rt["weight"]), rt["weight"].device
    ix = ix.to(dev)
    sub = {"t": {k: v[ix] for k, v in rt["t"].items()}, "target": rt["target"][ix], "weight": rt["weight"][ix], "weight_sum": rt["weight"].sum() / scale, "ix": ix}
    for k in ("shift", "shift_lift", "shift_tilt", "s_lift", "s_tilt", "logit_shift", "logit_mask", "logit_old"):
        if k in rt:
            sub[k] = rt[k][ix]
    if "cand_rows" in rt:
        # 候補ごとの結果は、行の番号を部分の中の番号に付け替える
        new = torch.full((n,), -1, dtype=torch.long, device=dev)
        new[ix] = torch.arange(len(ix), device=dev)
        c = new[rt["cand_rows"]] >= 0
        sub |= {"cand_rows": new[rt["cand_rows"][c]], "cand_acts": rt["cand_acts"][c], "cand_winner": rt["cand_winner"][c],
                "cand_deltas": rt["cand_deltas"][c], "cand_share": float(c.sum()) * scale / len(rt["cand_rows"])}
    return sub


def center_now(logp: torch.Tensor, shift: torch.Tensor) -> torch.Tensor:
    """§11.5 の (A)、案 (iv)（recheck.target_center = "now"）：目標 ＝ 今の方策 π_θ（勾配を流さない）＋ 作った時点の動き shift（目標 − π_old、和 0）を、
    0 未満を 0 にして和 1 に戻したもの。0 未満にならない限り KL(目標 ‖ π_θ) の logits についての勾配はちょうど −shift（π_θ によらない）。
    中心が π_old のままなら勾配は (π_θ − π_old) − shift で、前の項が PPO の動きを π_old へ引き戻す（錨）"""
    with torch.no_grad():
        t = (logp.exp() + shift).clamp(min=0.0)
        return t / t.sum(-1, keepdim=True)


def move_rows(rows, rt: dict, idx_all: torch.Tensor, update_idx: int, n_ppo: int = 4096) -> list[dict]:
    """§11.5 の (A) の (c)：動きを測る行。recheck の判断の行（全部）と、この更新の PPO の行からでたらめに n_ppo 行（種は更新の番号）"""
    g = torch.Generator().manual_seed(1_000_003 + int(update_idx))
    pick = idx_all[torch.randperm(len(idx_all), generator=g)[:n_ppo].to(idx_all.device)]
    return [rt["t"], {k: v[pick] for k, v in rows.t.items()}]


def policy_logp(model, t: dict, bf16: bool, chunk: int = 512) -> torch.Tensor:
    from .rollout import forward

    n = len(next(iter(t.values())))
    with torch.no_grad():
        return torch.cat([torch.log_softmax(forward(model, {k: v[s : s + chunk] for k, v in t.items()}, bf16, critic=False).logits.float(), -1)
                          for s in range(0, n, chunk)])


def move_kl(lp0: torch.Tensor, lp1: torch.Tensor) -> float:
    """行の平均の KL(π_前 ‖ π_後)（合法でない行動は 0）"""
    return float((lp0.exp() * (lp0 - lp1)).nan_to_num(0.0, 0.0, 0.0).sum(-1).mean())


def recheck_loss(model, rt: dict, bf16: bool, branch: bool = True) -> torch.Tensor:
    """Σ w KL(π_target ‖ π_θ) ／ Σ w（split_batch の部分なら、分母は全部の重みの和 ／ 部分の数）。
    branch なら（今まで）枝分かれの結果で予測の頭を学ぶ項も足す。predict_loss.branch_per_update の形では False で呼び、その項は branch_update_loss で別に学ぶ"""
    from .rollout import forward

    out = forward(model, rt["t"], bf16, critic=False)
    logp = torch.log_softmax(out.logits.float(), -1)
    kl_of = lambda tgt: (tgt * (torch.log(tgt.clamp(min=1e-12)) - logp)).masked_fill(tgt <= 0, 0.0).sum(-1)
    w = rt["weight"]
    if "s_lift" in rt:
        # recheck.strength = "info"（§11.5、2026-12-15）：持ち上げと傾けの動きを、それぞれの強さで（判断ごとに PPO の行 K 本分）。
        # 勾配は −重み × (強さ_持ち上げ × 動き_持ち上げ ＋ 強さ_傾け × 動き_傾け)。weight_once の重みは一生で足して 1 回分なので、分母で割らない
        kl_l = kl_of(center_now(logp, rt["shift_lift"]))
        kl_t = kl_of(center_now(logp, rt["shift_tilt"]))
        loss = (w * (rt["s_lift"] * kl_l + rt["s_tilt"] * kl_t)).sum()
    elif "logit_shift" in rt:
        # RECHECK_CORRECT_PLAN §2.1 の案 L：打ち直した候補の中で平均を引いたロジットの回帰。½ Σ_c (z̃_c − sg(z̃_c) − 動き_c)²。
        # 候補の中の平均を引くので、全部の候補に同じ数を足す向きの勾配は 0。始めの 1 歩の勾配はちょうど −重み × 動き（確率 p が掛からない）。
        # 候補でない行動は損失に入らない。weight_once の重みは一生で足して 1 回分なので、分母で割らない（info・kind と同じ）
        m = rt["logit_mask"]
        mf = m.float()
        z = torch.where(m, out.logits.float(), torch.zeros_like(logp))
        zc = (z - (z * mf).sum(-1, keepdim=True) / mf.sum(-1, keepdim=True).clamp(min=1.0)) * mf
        s = rt["logit_shift"] * mf
        if "logit_old" in rt:
            # §2.1 の H（recheck.logit_stop）：今の位置 z̃ − z̃_old が s の向きに |s| まで届いた候補は押さない（戻す力はかけない）
            reached = torch.sign(s) * (zc.detach() - rt["logit_old"]) >= s.abs()
            s = torch.where(reached, torch.zeros_like(s), s)
        s = (s - s.sum(-1, keepdim=True) / mf.sum(-1, keepdim=True).clamp(min=1.0)) * mf
        loss = (w * 0.5 * ((zc - zc.detach() - s) ** 2 * mf).sum(-1)).sum()
    else:
        kl = kl_of(center_now(logp, rt["shift"]) if "shift" in rt else rt["target"])
        loss = (w * kl).sum() / rt.get("weight_sum", w.sum())
    if branch and out.pred is not None and len(rt.get("cand_rows", [])):
        loss = loss + model.predict_branch_coef * rt.get("cand_share", 1.0) * branch_loss(model, out, rt)
    return loss


def branch_update_loss(model, rt: dict, bf16: bool) -> torch.Tensor | None:
    """predict_loss.branch_per_update（2026-12-15）：判断の全部 rt の、枝分かれの結果の損失（重みなしの平均）。予測の頭か候補がなければ None"""
    from .rollout import forward

    if not len(rt.get("cand_rows", [])):
        return None
    out = forward(model, rt["t"], bf16, critic=False)
    return None if out.pred is None else branch_loss(model, out, rt)


def branch_loss(model, out, rt: dict) -> torch.Tensor:
    """D-100：枝分かれの候補ごとの結果（選ばなかった候補を含む）で、段 B の和了する人（繰り返しごと）と点数の移動（繰り返しの平均）を学ぶ損失。
    候補の平均で、重みも係数も掛けない。入力は止めてあるので幹と段 A には流れない（D-116）"""
    if out.pred.get("v2"):
        # D-151：案 1 の組み立てた和了する人・点数の移動で
        import torch.nn.functional as F

        p2 = model.predict2
        b = p2.stage_b(out.pred["h"], out.pred["a"], rt["t"]["cand_x"], rt["t"]["table_facts"], rt["cand_rows"], rt["cand_acts"],
                       model.discard_kind_t, model.cf_index_t)
        reps = rt["cand_winner"].shape[1]
        lw = -torch.log(b["winner_prob"].repeat_interleave(reps, 0).gather(1, rt["cand_winner"].reshape(-1, 1)).clamp(min=1e-12)).mean()
        # CURRICULUM_V2 §17.8.16：割る数は model.delta_scale（out.pred の delta_scale）
        ld = F.mse_loss(b["delta"], rt["cand_deltas"].float().mean(1) / out.pred.get("delta_scale", 10000.0))
        return lw + ld
    import torch.nn.functional as F

    p = model.predict
    a = p.stage_a(model, out.pred["h"]) if "h" in out.pred else out.pred["a"]
    b = p.stage_b(out.pred["h"], a, rt["t"]["cand_x"], rt["cand_rows"], rt["cand_acts"])
    reps = rt["cand_winner"].shape[1]
    lw = F.cross_entropy(b["winner"].repeat_interleave(reps, 0), rt["cand_winner"].reshape(-1))
    dl = rt["cand_deltas"].float().mean(1)
    ld = F.mse_loss(b["delta"], dl / out.pred.get("delta_scale", 10000.0))
    return lw + ld
