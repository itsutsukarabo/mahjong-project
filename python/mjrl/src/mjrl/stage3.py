"""③（半荘）の着順の予測の仕組みと、局ごとの報酬（docs/research/STAGE3_PLAN.md §2・§3・§6、2026-12-06・12-10 の決定）。

- 着順の予測の仕組み（`RankPredictor`）：局の始まりの状態（持ち点・場風・局・本場・供託・親）から、最終の着順の並び（三麻は 6 通り）の分布と、
  席ごとの終局の持ち点の期待値を出す。席の特徴を同じネットワークで埋め込み、席の間は位置の情報なしの平均で混ぜるので、席を入れ替えると出力も
  同じように入れ替わる（作りで保証）
- 最初の版（版 0、`RuleRankPredictor`）は今の持ち点の順位（同点は起家に近い席が上）と今の持ち点。③ の半荘を集めて学ばせ直した版を足していく
- V(状態, 席) ＝ Σ_k P(席の着順 = k) × 正規化した順位点[k] ＋ 正規化した係数 ×（持ち点の期待値 − 基準点）（② の報酬 D-135 と同じ式の期待値）
- 版の固定（`PredictorBank`）：対局は始めた時点の版を最後まで使う（学ばせ直しても、進行中の対局の V は変わらない）
- 局ごとの報酬の帳簿（`Ledger`）：席の行の並びで、次の行が別の局なら、前の行に V(次の行の局の始まり) − V(前の行の局の始まり) を与えて区切る（形 A：
  局を区切りにする）。対局の終わりは 本当の最終の報酬 − V(最後の行の局の始まり)。席ごとに足し合わせると
  **Σ 報酬 ＝ 本当の最終の報酬 − V(最初の行の局の始まり)**（予測の中身・学ばせ直しによらない。テスト `test_stage3.py`）
"""

from __future__ import annotations

import itertools
import math
from dataclasses import dataclass, field

import numpy as np
import torch
from torch import nn


@dataclass(frozen=True)
class KState:
    """局の始まりの状態（mj-py の `kyoku_start_*`・`kyoku_ends[].next`）"""

    scores: tuple[int, ...]
    bakaze: int  # 0 = 東
    kyoku: int  # 1 始まり
    honba: int
    kyotaku: int
    oya: int

    @staticmethod
    def from_dict(d: dict) -> "KState":
        return KState(tuple(int(x) for x in d["scores"]), int(d["bakaze"]), int(d["kyoku"]), int(d["honba"]), int(d["kyotaku"]), int(d["oya"]))

    @staticmethod
    def from_row(scores: np.ndarray, info: np.ndarray, n: int) -> "KState":
        return KState(tuple(int(x) for x in scores[:n]), int(info[0]), int(info[1]), int(info[2]), int(info[3]), int(info[4]))


@dataclass(frozen=True)
class Preset:
    """席の報酬のプリセット（正規化した順位点・係数・基準点。mj-py の `reward_rank_points`・`reward_coef`・`reward_base`）"""

    rank_points: tuple[float, ...]
    coef: float
    base: int


def perms(n: int) -> list[tuple[int, ...]]:
    """着順の並び：perm[i] ＝ 席 i の着順（0 始まり）"""
    return list(itertools.permutations(range(n)))


def rule_ranks(scores: tuple[int, ...]) -> tuple[int, ...]:
    """今の持ち点の順位（同点は起家〔席 0〕に近い席が上。`table.tie_break = seat_order`）"""
    n = len(scores)
    return tuple(sum(1 for j in range(n) if scores[j] > scores[i] or (scores[j] == scores[i] and j < i)) for i in range(n))


class RuleRankPredictor:
    """版 0：今の持ち点の順位が最終の着順、今の持ち点が終局の持ち点"""

    version_name = "rule"

    def __init__(self, n: int):
        self.n = n
        self.perm_list = perms(n)

    def predict(self, states: list[KState]) -> tuple[np.ndarray, np.ndarray]:
        p = np.zeros((len(states), len(self.perm_list)))
        for i, s in enumerate(states):
            p[i, self.perm_list.index(rule_ranks(s.scores))] = 1.0
        return p, np.array([s.scores for s in states], float)


def state_features(states: list[KState], n: int, start_points: int) -> tuple[torch.Tensor, torch.Tensor]:
    """席ごとの特徴 (B, n, 2 + n)：(持ち点 − 配給原点) ÷ 1 万、親か、起家からの距離（one-hot）。卓の特徴 (B, 8)：場風 4・局 ÷ 4・本場 ÷ 10・供託 ÷ 10・場の進み"""
    b = len(states)
    seat = torch.zeros(b, n, 2 + n)
    table = torch.zeros(b, 8)
    for i, s in enumerate(states):
        for j in range(n):
            seat[i, j, 0] = (s.scores[j] - start_points) / 10000.0
            seat[i, j, 1] = float(j == s.oya)
            seat[i, j, 2 + j] = 1.0
        table[i, min(s.bakaze, 3)] = 1.0
        table[i, 4] = s.kyoku / 4.0
        table[i, 5] = s.honba / 10.0
        table[i, 6] = s.kyotaku / 10.0
        table[i, 7] = (s.bakaze * n + s.kyoku - 1) / (2 * n)
    return seat, table


class RankNet(nn.Module):
    """席に対して対称な着順の予測：h_i ＝ φ(席 i, 卓)、u_i ＝ ψ(h_i, 平均 h)、並び π の点 ＝ Σ_i L_i[π(i)]"""

    def __init__(self, n: int, hidden: int = 64):
        super().__init__()
        self.n = n
        self.phi = nn.Sequential(nn.Linear(2 + n + 8, hidden), nn.GELU(), nn.Linear(hidden, hidden), nn.GELU())
        self.psi = nn.Sequential(nn.Linear(2 * hidden, hidden), nn.GELU(), nn.Linear(hidden, n + 1))
        p = torch.tensor(perms(n))  # (P, n)
        self.register_buffer("perm_onehot", nn.functional.one_hot(p, n).float())  # (P, n 席, n 着順)

    def forward(self, seat: torch.Tensor, table: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        x = torch.cat([seat, table.unsqueeze(1).expand(-1, self.n, -1)], -1)
        h = self.phi(x)
        u = self.psi(torch.cat([h, h.mean(1, keepdim=True).expand_as(h)], -1))
        rank_logit, score_adj = u[..., : self.n], u[..., self.n]  # (B, n, n), (B, n)
        perm_logit = torch.einsum("bsk,psk->bp", rank_logit, self.perm_onehot)
        return perm_logit, score_adj


class NetRankPredictor:
    """学ばせた版（RankNet の重みの写し）"""

    def __init__(self, net: RankNet, n: int, start_points: int, name: str):
        self.net = net.eval()
        self.n = n
        self.start = start_points
        self.version_name = name
        self.perm_list = perms(n)

    @torch.no_grad()
    def predict(self, states: list[KState]) -> tuple[np.ndarray, np.ndarray]:
        seat, table = state_features(states, self.n, self.start)
        pl, adj = self.net(seat, table)
        base = torch.tensor([s.scores for s in states], dtype=torch.float32)
        return torch.softmax(pl, -1).double().numpy(), (base + adj * 10000.0).double().numpy()


def value(pred, states: list[KState], seats: list[int], presets: list[Preset]) -> np.ndarray:
    """V(状態, 席) ＝ Σ_k P(着順 = k) × 順位点[k] ＋ 係数 ×（持ち点の期待値 − 基準点）"""
    p, sc = pred.predict(states)
    return value_from(p, sc, pred.perm_list, pred.n, seats, presets)


def value_from(p: np.ndarray, sc: np.ndarray, perm_list: list[tuple[int, ...]], n: int, seats: list[int], presets: list[Preset]) -> np.ndarray:
    """value の式を、もう出した予測（並びの確率 p・持ち点の期待値 sc）から（同じ状態で予測を 2 回呼ばないため）"""
    pl = np.array(perm_list)  # (P, n)
    out = np.zeros(len(seats))
    for i, (s, pr) in enumerate(zip(seats, presets)):
        rp = np.array(pr.rank_points[:n])
        out[i] = float(p[i] @ rp[pl[:, s]]) + pr.coef * (float(sc[i, s]) - pr.base)
    return out


class PredictorBank:
    """版の固定：対局は始めた時点の版を最後まで使う。学ばせ直した版を足しても、進行中の対局の V は変わらない"""

    def __init__(self, first):
        self.versions: dict[int, object] = {0: first}
        self.current = 0
        self.pinned: dict[int, int] = {}  # game_id → 版

    def add(self, pred) -> int:
        v = max(self.versions) + 1
        self.versions[v] = pred
        self.current = v
        return v

    def for_game(self, game_id: int):
        v = self.pinned.setdefault(game_id, self.current)
        return self.versions[v]

    def version_of(self, game_id: int) -> int:
        return self.pinned.setdefault(game_id, self.current)

    def release(self, game_id: int) -> None:
        self.pinned.pop(game_id, None)
        live = set(self.pinned.values()) | {self.current}
        self.versions = {v: p for v, p in self.versions.items() if v in live}


@dataclass
class _Open:
    idx: int
    game: int
    kyoku: int
    state: KState
    seat: int
    preset: Preset


@dataclass
class Ledger:
    """局ごとの報酬の帳簿（席ごと、鍵は卓 × 席）。`row` で行を足すと、閉じる行と報酬を返す。`finish` で対局の終わり"""

    bank: PredictorBank
    open: dict[int, _Open] = field(default_factory=dict)

    def _v(self, game: int, state: KState, seat: int, preset: Preset) -> float:
        return float(value(self.bank.for_game(game), [state], [seat], [preset])[0])

    def row(self, key: int, idx: int, game: int, kyoku: int, state: KState, seat: int, preset: Preset) -> tuple[int, float] | None:
        """新しい行 idx。同じ席の前の行が同じ局なら None（ふつうにつなぐ）。別の局なら (前の行, V(この行の局の始まり) − V(前の行の局の始まり)) を返す
        （前の行で局を区切る）。前の行が別の対局のものは呼ぶ側が先に finish で閉じる"""
        prev = self.open.get(key)
        self.open[key] = _Open(idx, game, kyoku, state, seat, preset)
        if prev is None or prev.game != game:
            return None
        if prev.kyoku == kyoku:
            return None
        return prev.idx, self._v(game, state, seat, preset) - self._v(game, prev.state, prev.seat, prev.preset)

    def finish(self, key: int, game: int, final_reward: float) -> tuple[int, float] | None:
        """対局の終わり：(最後の行, 本当の最終の報酬 − V(最後の行の局の始まり))"""
        last = self.open.pop(key, None)
        if last is None or last.game != game:
            return None
        return last.idx, final_reward - self._v(game, last.state, last.seat, last.preset)

    def remap(self, mapping: np.ndarray) -> None:
        """持ち越し（split_carry）で行の番号を付け直したとき"""
        for o in self.open.values():
            o.idx = int(mapping[o.idx])


# ------------------------------------------------------------------ 学ばせるデータと学ばせ直し

@dataclass
class RankData:
    """局の始まりの状態と、その対局の最終の着順・持ち点（対局が終わってから答えが付く）"""

    n: int
    cap: int = 200_000
    pending: dict[int, dict[KState, None]] = field(default_factory=dict)
    states: list[KState] = field(default_factory=list)
    ranks: list[tuple[int, ...]] = field(default_factory=list)
    finals: list[tuple[int, ...]] = field(default_factory=list)
    games: list[int] = field(default_factory=list)

    def add_state(self, game: int, s: KState) -> None:
        # 同じ局の始まりは 1 回だけ（行と終わった局の記録の両方から来る）
        self.pending.setdefault(game, {})[s] = None

    def finish(self, game: int, final_scores: tuple[int, ...], ranks0: tuple[int, ...]) -> None:
        for s in self.pending.pop(game, []):
            self.states.append(s)
            self.ranks.append(ranks0)
            self.finals.append(final_scores)
            self.games.append(game)
        if len(self.states) > self.cap:
            cut = len(self.states) - self.cap
            del self.states[:cut], self.ranks[:cut], self.finals[:cut], self.games[:cut]


def train_rank_net(data: RankData, start_points: int, epochs: int = 3, lr: float = 1e-3, hidden: int = 64, seed: int = 0,
                   init: RankNet | None = None) -> tuple[RankNet, dict]:
    """学ばせ直し：対局（game_id）の偶奇で学習と検証に分け、検証の対数損失・Brier を版 0（今の持ち点の順位）と並べて返す"""
    torch.manual_seed(seed)
    n = data.n
    net = RankNet(n, hidden)
    if init is not None:
        net.load_state_dict(init.state_dict())
    plist = perms(n)
    y = torch.tensor([plist.index(r) for r in data.ranks])
    fin = torch.tensor(data.finals, dtype=torch.float32)
    seat, table = state_features(data.states, n, start_points)
    base = torch.tensor([s.scores for s in data.states], dtype=torch.float32)
    val = torch.tensor([g % 2 == 1 for g in data.games])
    tr = (~val).nonzero().squeeze(-1)
    opt = torch.optim.Adam(net.parameters(), lr=lr)
    gen = torch.Generator().manual_seed(seed)
    for _ in range(epochs):
        for idx in torch.randperm(len(tr), generator=gen).split(512):
            i = tr[idx]
            pl, adj = net(seat[i], table[i])
            loss = nn.functional.cross_entropy(pl, y[i]) + nn.functional.mse_loss(base[i] / 10000 + adj, fin[i] / 10000)
            opt.zero_grad()
            loss.backward()
            opt.step()
    net.eval()
    with torch.no_grad():
        vi = val.nonzero().squeeze(-1)
        rep = {"train_states": int(len(tr)), "val_states": int(len(vi))}
        if len(vi):
            pl, _ = net(seat[vi], table[vi])
            p = torch.softmax(pl, -1)
            oh = nn.functional.one_hot(y[vi], len(plist)).float()
            rule = RuleRankPredictor(n).predict([data.states[int(j)] for j in vi])[0]
            rule_t = torch.tensor(rule, dtype=torch.float32)
            rep |= {"val_logloss": float(-(oh * torch.log(p.clamp(min=1e-9))).sum(-1).mean()),
                    "val_brier": float(((p - oh) ** 2).sum(-1).mean()),
                    "rule_brier": float(((rule_t - oh) ** 2).sum(-1).mean()),
                    "rule_accuracy": float((rule_t.argmax(-1) == y[vi]).float().mean()),
                    "val_accuracy": float((p.argmax(-1) == y[vi]).float().mean())}
    return net, rep


def remaining_kyokus(s: KState, n: int) -> int:
    """規定の最後の局（南 n 局）までの残りの局の数（延長戦の中なら 0）"""
    return max(0, (1 * n + n - 1) - (s.bakaze * n + s.kyoku - 1))


def check_telescoping(rewards: list[float], final: float, v_first: float, tol: float = 1e-9) -> bool:
    return math.isclose(sum(rewards) + v_first, final, abs_tol=tol)
