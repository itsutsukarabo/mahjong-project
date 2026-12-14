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


def strata_tables() -> dict[str, np.ndarray]:
    """行動の番号 → その種類の行動か（D-106 の判断の種類を合法手で決める）"""
    import mj_py

    head = np.array([n.split(":")[0] for n in mj_py.action_names()])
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
        self.strata = strata_tables()
        self.kind_rows_ema = np.zeros(len(STRATA))
        self.kind_rows_cur = np.zeros(len(STRATA))
        self.kind_branched = np.zeros(len(STRATA), np.int64)
        # 2026-12-14（本 2 の確かめ）：target_floor のとき、下限まで上げた判断の数・候補の数（種類ごと）。記録だけ
        self.kind_floor_raised = np.zeros(len(STRATA), np.int64)
        self.kind_floor_cands = np.zeros(len(STRATA), np.int64)
        self.kind_completed = np.zeros(len(STRATA), np.int64)
        self.cur_update = -1
        # D-163：必ず抜き取る種類の判断の数（1 回の更新あたりの移動平均と、この更新の数・選んだ数）
        self.always_rows_ema = 0.0
        self.always_rows_cur = 0
        self.always_taken_cur = 0
        self.always_acc = 0.0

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
            self.pending[did] = Pending(
                seat=int(b["seat"][i]), cands=cands, q=float(q[j]), p_old=r.astype(np.float64),
                # 学習の行と同じ欄（rollout.recheck_keys）。2026-12-13 まで別の一覧で、cand_waits が抜けていた（手順 ⓪ の誤り 9）
                t={k: torch.from_numpy(np.ascontiguousarray(b[k][i : i + 1])) for k in recheck_keys(self.cfg) if k in b},
                models=models[j].copy(), update=update, kind=int(kind[j]),
                vals=np.zeros((len(cands), rc.reps)), got=np.zeros((len(cands), rc.reps), bool),
                winner=np.zeros((len(cands), rc.reps), np.int64), deltas=np.zeros((len(cands), rc.reps, self.n), np.float32),
            )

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
        if (rc.target_form != "exp" or rc.target_gate or rc.target_floor_split) and mass > 0:
            # §11.5：新しい形（既定の形はこの下の今までの計算のまま）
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
        self.done.append(Done(t=p.t, target=target.astype(np.float32), weight=min(1.0 / max(p.q, 1e-12), rc.weight_cap), update=p.update,
                              cands=list(p.cands), winner=p.winner, deltas=p.deltas,
                              p_old=(po / po.sum()).astype(np.float32) if rc.target_center == "now" else None))
        self.stats["completed"] += 1
        del self.pending[did]

    def batch(self, update: int, dev: torch.device) -> dict | None:
        """学習に使う完了した判断（古いものは捨てる）。weight は平均 1 に割り直す"""
        self.done = [d for d in self.done if update - d.update <= self.rc.keep_updates]
        if not self.done:
            return None
        for d in self.done:
            if d.first < 0:
                d.first = update
        life = [self.rc.keep_updates + 1 - (d.first - d.update) for d in self.done]
        t = {k: torch.cat([d.t[k] for d in self.done]).to(dev) for k in self.done[0].t}
        w = np.array([d.weight for d in self.done])
        # D-100：選ばなかった候補を含む候補ごとの結果（行, 行動, 和了した人の繰り返しごと, 点数の移動の繰り返しごと）
        cr, ca, cw, cd = [], [], [], []
        for i, d in enumerate(self.done):
            for c, act in enumerate(d.cands):
                cr.append(i)
                ca.append(act)
                cw.append(d.winner[c])
                cd.append(d.deltas[c])
        extra = {}
        if self.rc.target_center == "now":
            # §11.5 の (A)、案 (iv)：作った時点の動き（目標 − π_old）を渡し、recheck_loss が今の方策に足す。
            # 押しは目標に着いても止まらないので、使い回しの分だけ押しすぎないよう weight_once と必ず一緒に（オーナー 2026-12-14）
            if not self.rc.weight_once:
                raise ValueError("recheck.target_center = 'now' needs recheck.weight_once = true")
            extra["shift"] = torch.from_numpy(np.stack([d.target - d.p_old for d in self.done])).float().to(dev)
        elif self.rc.target_center != "old":
            raise ValueError(f"recheck.target_center = {self.rc.target_center!r}")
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
        self.kind_floor_raised[:] = 0
        self.kind_floor_cands[:] = 0
        self.kind_completed[:] = 0
        self.tau_log = []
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
    if "shift" in rt:
        sub["shift"] = rt["shift"][ix]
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


def recheck_loss(model, rt: dict, bf16: bool) -> torch.Tensor:
    """Σ w KL(π_target ‖ π_θ) ／ Σ w（split_batch の部分なら、分母は全部の重みの和 ／ 部分の数）"""
    from .rollout import forward

    out = forward(model, rt["t"], bf16, critic=False)
    logp = torch.log_softmax(out.logits.float(), -1)
    tgt = center_now(logp, rt["shift"]) if "shift" in rt else rt["target"]
    kl =(tgt * (torch.log(tgt.clamp(min=1e-12)) - logp)).masked_fill(tgt <= 0, 0.0).sum(-1)
    w = rt["weight"]
    loss = (w * kl).sum() / rt.get("weight_sum", w.sum())
    share = rt.get("cand_share", 1.0)
    if out.pred is not None and out.pred.get("v2") and len(rt.get("cand_rows", [])):
        # D-151：同じく、案 1 の組み立てた和了する人・点数の移動で（入力は止めてあるので幹と段 A には流れない）
        import torch.nn.functional as F

        p2 = model.predict2
        b = p2.stage_b(out.pred["h"], out.pred["a"], rt["t"]["cand_x"], rt["t"]["table_facts"], rt["cand_rows"], rt["cand_acts"],
                       model.discard_kind_t, model.cf_index_t)
        reps = rt["cand_winner"].shape[1]
        lw = -torch.log(b["winner_prob"].repeat_interleave(reps, 0).gather(1, rt["cand_winner"].reshape(-1, 1)).clamp(min=1e-12)).mean()
        ld = F.mse_loss(b["delta"], rt["cand_deltas"].float().mean(1) / 10000.0)
        return loss + model.predict_branch_coef * share * (lw + ld)
    if out.pred is not None and len(rt.get("cand_rows", [])):
        # D-100：枝分かれの候補ごとの結果で、段 B の和了する人と点数の移動を学ぶ（繰り返しの平均。選ばなかった候補を含む）
        import torch.nn.functional as F

        p = model.predict
        a = p.stage_a(model, out.pred["h"]) if "h" in out.pred else out.pred["a"]
        b = p.stage_b(out.pred["h"], a, rt["t"]["cand_x"], rt["cand_rows"], rt["cand_acts"])
        n = p.n
        reps = rt["cand_winner"].shape[1]
        lw = F.cross_entropy(b["winner"].repeat_interleave(reps, 0), rt["cand_winner"].reshape(-1))
        dl = rt["cand_deltas"].float().mean(1)
        ld = F.mse_loss(b["delta"], dl / 10000.0)
        loss = loss + model.predict_branch_coef * share * (lw + ld)
    return loss
