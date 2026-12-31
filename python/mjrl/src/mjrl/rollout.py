"""自己対戦のデータ集め（RL_TRAINING §2.1・§4.1）。

- mj-py の `VecEnv` の1回の `step` で、すべての卓の判断ポイントをまとめて受け取り、打ち手ごとにまとめて推論する
- 1件ずつの Python のループは使わない：観測・マスクは numpy の配列のまとまりのまま GPU に送り、
  席ごとの軌跡のつながり（次の判断ポイント）は「(卓, 席) → 直前の行」の表で配列のまま付ける
- 報酬（①-a、D-051）：和了 ＝ +1 を局の最後の判断ポイントに、ポテンシャル型のシャンテン報酬
  γΦ(s′) − Φ(s)（Φ = −係数 × シャンテン数、終わりの Φ = 0）を各判断ポイントに足す
- 集めた量の終わりで次の判断ポイントがまだない行（軌跡の末尾）は学習に使わず、次の回に持ち越す
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field

import mj_py
import numpy as np
import torch

from .config import Config
from .model import X3_KEYS, X_KEYS, MjModel, obs_ver_of, obs_x_of
from .pool import LATEST, Pool
from .stats import Accum, DiscardStats, finished_arrays
from .timing import GpuSampler, Timer

# D-100：collect の最後に game_id で付ける答え（持ち越さない）
LABEL_KEYS = ("outcome_ok", "winner_rel", "delta_rel", "yaku", "yaku_has", "draw_ok", "draw_tenpai_rel", "win_class_rel")
TENSOR_KEYS = ("policy", "events", "events_len", "mask", "critic", "aux", "cand_x", "cand_waits", "label_deal_in",
               # D-151・D-152：予測の頭（predict_v2）の入力と答え。mj-py の古い版にはない（to_device が飛ばす）
               "opp_facts", "table_facts", "label_ron_by", "label_tenpai_rule", "label_han_step",
               # 2026-12-10：相手ごとの足した事実（通った牌・役牌の副露）。model.opp_fact_width = 76 のモデルだけが読む
               "opp_facts_ext",
               # 2026-12-11（s3b）：局の始まりの状態・判断のときの供託・席・報酬の設定。model.pred_policy3 のモデルだけが読む（局の後の計算）
               "seat", "kyoku_start_scores", "kyoku_start_info", "kyotaku_now", "reward_rank_points", "reward_coef", "reward_base",
               # OBS_V2（観測の新しい版の足した配列）。model.obs_v2 のモデルだけが読む（mj-py は obs_x=True のときだけ返す）
               "state_x", "events_x", "tile_x", "act_x",
               # OBS_V3（版 3 の配列）。model.obs_v3 のモデルだけが読む（mj-py は obs_x=3 のときだけ返す）
               "state_x3", "tile_ids3", "tile_x3", "act_x3",
               # CURRICULUM_V2 §5：3 着確定の和了の印（mj-py は skip_win=True のときだけ返す。forward が方策の確率から外す）
               "skip_win",
               # CURRICULUM_V2 §17.2：広い卓（フィーバー）の足した配列（mj-py は広い卓のときだけ返す。ほかの卓の行には入らない）
               "fever_x",
               # Q-学習-5：フィーバーの観測の版 2 の足した配列（mj-py は fever_opp=True のときだけ返す。model.fever_opp のモデルだけが読む）
               "fever_opp")
# 和了の行動の番号（mj_py.action_names() の 0・1。tests/test_skip_win.py で確かめる）
ACT_TSUMO, ACT_RON = 0, 1
RANK_KEYS = ("seat", "kyoku_start_scores", "kyoku_start_info", "kyotaku_now", "reward_rank_points", "reward_coef", "reward_base")

# 答えだけの欄（モデルの入力でない。予測の頭の損失が読む）。recheck の行には持たない
ANSWER_KEYS = ("label_deal_in", "label_ron_by", "label_tenpai_rule", "label_han_step")


@dataclass
class Rows:
    """学習する席の行（GPU の tensor と CPU の numpy）。行の番号はこの回のデータの中の番号"""

    t: dict[str, torch.Tensor] = field(default_factory=dict)
    table: np.ndarray = field(default_factory=lambda: np.zeros(0, np.int64))
    seat: np.ndarray = field(default_factory=lambda: np.zeros(0, np.int64))
    game_id: np.ndarray = field(default_factory=lambda: np.zeros(0, np.int64))
    step: np.ndarray = field(default_factory=lambda: np.zeros(0, np.int64))
    phi: np.ndarray = field(default_factory=lambda: np.zeros(0, np.float64))
    reward: np.ndarray = field(default_factory=lambda: np.zeros(0, np.float64))
    done: np.ndarray = field(default_factory=lambda: np.zeros(0, bool))
    next: np.ndarray = field(default_factory=lambda: np.zeros(0, np.int64))
    # 局の結果の答え（D-100）の鍵：1 局戦は game_id、③ の半荘は game_id × 64 ＋ 局の番号（2026-12-10）
    okey: np.ndarray = field(default_factory=lambda: np.zeros(0, np.int64))

    def __len__(self) -> int:
        return len(self.table)


def reads_fact_ext(cfg) -> bool:
    """2026-12-10：このモデルの設定が、相手ごとの足した事実（opp_facts_ext）を読むか（opp_fact_width = 76 の案 1 の頭）"""
    m = cfg.model
    return bool(getattr(m, "predict_v2", False)) and int(getattr(m, "opp_fact_width", 36)) > 36


def row_keys(cfg) -> tuple[str, ...]:
    """学習の行に持つ観測のキー：足した事実・局の後の計算の材料は、それを読むモデルのときだけ持つ（今までの設定の学習の行と結果は 1 ビットも変えない。D-147）"""
    keys = TENSOR_KEYS if reads_fact_ext(cfg) else tuple(k for k in TENSOR_KEYS if k != "opp_facts_ext")
    if not getattr(cfg.model, "pred_policy3", False):
        keys = tuple(k for k in keys if k not in RANK_KEYS)
    ver = obs_ver_of(cfg)
    keep = set(X_KEYS if ver == 2 else X3_KEYS if ver == 3 else ())
    keys = tuple(k for k in keys if k not in (*X_KEYS, *X3_KEYS) or k in keep)
    # CURRICULUM_V2 §9.2：翻の段の答えは、その頭を持つモデルのときだけ（mj-py も VecEnv(label_han_step=True) のときだけ返す）
    if not getattr(cfg.model, "han_step_head", False):
        keys = tuple(k for k in keys if k != "label_han_step")
    return keys


def recheck_keys(cfg) -> tuple[str, ...]:
    """recheck がためる行の観測のキー：学習の行のキー（row_keys）から答えだけの欄を除いたもの。別の一覧を持たない
    （手順 ⓪ の誤り 9：別の一覧に cand_waits が抜けていた。新しい欄を row_keys に足せば、recheck の行にも入る）"""
    return tuple(k for k in row_keys(cfg) if k not in ANSWER_KEYS)


def to_device(b: dict, keys, dev: torch.device) -> dict[str, torch.Tensor]:
    out = {}
    for k in keys:
        if k not in b:
            continue  # 古い mj-py（cand_x のない版）でも動くように
        x = torch.from_numpy(b[k])
        if dev.type == "cuda":
            x = x.pin_memory().to(dev, non_blocking=True)
        out[k] = x
    return out


def cat_parts(parts: list[dict[str, torch.Tensor]]) -> dict[str, torch.Tensor]:
    """D-138（オーナー 2026-12-19 の b）：parts の同じキーを縦につなぐ（`torch.cat` と 1 ビットも同じ値。キーは parts[0] のもの）。
    キーごとに、つないだらそのキーの元を parts から外すので、元とつないだ物が全部そろう瞬間がない
    （GPU の最大は行の 1 倍 ＋ 一番大きいキー 1 つ分。前は 2 倍）。parts の dict は空になる"""
    out = {}
    for k in list(parts[0]):
        out[k] = torch.cat([p[k] for p in parts])
        for p in parts:
            p.pop(k, None)
    return out


def take(t: dict[str, torch.Tensor], idx: torch.Tensor) -> dict[str, torch.Tensor]:
    return {k: v[idx] for k, v in t.items()}


def row_putter(b: dict, keys, dev: torch.device, rows: bool):
    """集めの 1 step の行を推論に渡す形（idx の行の dict を返す関数）。
    rows=False：今までどおり、step の行を全部 GPU に移してから idx の行を取る（to_device ＋ take）。
    rows=True（ppo.h2d_rows、CURRICULUM_V2 §18.5、オーナー 2027-01-01 の b）：CPU で idx の行だけを取り、その行だけを GPU に移す。
    GPU に一度に載るのは推論 1 回分の行だけになる（打ち直しの卓は branch_chunk ずつ）。取る行と順は同じなので、渡る値は 1 ビットも同じ"""
    if not rows:
        t = to_device(b, keys, dev)
        return lambda idx: take(t, torch.from_numpy(idx).to(dev))
    tc = {k: torch.from_numpy(b[k]) for k in keys if k in b}

    def put(idx: np.ndarray) -> dict[str, torch.Tensor]:
        ix = torch.from_numpy(idx)
        out = {}
        for k, v in tc.items():
            x = v[ix]
            if dev.type == "cuda":
                x = x.pin_memory().to(dev, non_blocking=True)
            out[k] = x
        return out

    return put


# イベント列の長さを切り上げる単位（形の種類を減らし、GPU のメモリの断片化を防ぐ）
LEN_BUCKET = 16
# 枝分かれの卓の行を一度に推論する行の数の上限（2026-12-10：③ の半荘では枝分かれの卓が局の終わりまで残り、大明槓を必ず抜き取ると
# 1 回の推論が 4 万行になって学習の GPU のメモリの上限 D-138 を超えた。分けても選ぶ行動は同じ確率から共通乱数で選ぶ）
BRANCH_CHUNK = 4096


def branch_probs(m: MjModel, put, oi: np.ndarray, bf16: bool, dev: torch.device, chunk: int) -> np.ndarray:
    """枝分かれの卓の行 oi を chunk 行ずつ推論し、方策の確率をつなぐ（行の順は oi のまま）。
    RECHECK_CORRECT_PLAN §3.3（オーナー 2026-12-26）：集めの GPU の最大はこの推論 1 回の活性（u0 で 4,096 行・長さ 140 の 1 回が 4,680 MiB）。
    chunk は recheck.branch_chunk（0 なら BRANCH_CHUNK）。put は row_putter の返す関数（idx の行の dict）"""
    return np.concatenate([
        torch.softmax(forward(m, put(oi[s:s + chunk]), bf16, critic=False).logits.float(), -1).cpu().numpy()
        for s in range(0, len(oi), chunk)])


def infer_spans(n: int, chunk: int) -> list[tuple[int, int]]:
    """案 2（ppo.infer_chunk）：n 行を chunk 行ずつの区間に。chunk が 0 か n 以下なら [(0, n)]（区切らない）"""
    if chunk <= 0 or n <= chunk:
        return [(0, n)]
    return [(s, min(s + chunk, n)) for s in range(0, n, chunk)]


def chunked_forward(model: MjModel, t: dict[str, torch.Tensor], bf16: bool, chunk: int, critic: bool = True, on_out=None):
    """案 2：forward を infer_spans の区間ごとに回し、(logits, value) をつなぐ（critic=False なら value は None）。
    区間が 1 つ（行が chunk 以下か chunk が 0）なら、t をそのまま 1 回 forward に渡す（今までと同じ呼び方）。
    on_out(out, s0, s1, part) は区間ごとの出力を見る（見張りの足し算。pred の組の行の番号は区間の中の番号）"""
    n = len(t["events_len"])
    lgs, vs = [], []
    for s0, s1 in infer_spans(n, chunk):
        part = t if (s0, s1) == (0, n) else {k: x[s0:s1] for k, x in t.items()}
        out = forward(model, part, bf16, critic=critic)
        if on_out is not None:
            on_out(out, s0, s1, part)
        lgs.append(out.logits)
        vs.append(out.value)
        del out
    lg = lgs[0] if len(lgs) == 1 else torch.cat(lgs)
    if not critic:
        return lg, None
    return lg, (vs[0] if len(vs) == 1 else torch.cat(vs))


def forward(model: MjModel, t: dict[str, torch.Tensor], bf16: bool, critic: bool = True):
    ml = max(int(t["events_len"].max()), 1) if len(t["events_len"]) else 1
    ml = min(-(-ml // LEN_BUCKET) * LEN_BUCKET, t["events"].shape[1])
    # D-151：相手ごとの事実・卓の事実は predict_v2 のモデルにだけ渡す（今までのモデル・テストの代わりの物の呼び方は変えない）
    extra = (t.get("opp_facts"), t.get("table_facts"), t.get("opp_facts_ext")) if getattr(model, "predict2", None) is not None else ()
    # OBS_V2：足した配列は obs_v2 のモデルにだけ渡す（events_x は events と同じ長さに切る）
    kw = {}
    if getattr(model, "obs_v2", False):
        kw["obs_x"] = {"state_x": t["state_x"], "events_x": t["events_x"][:, :ml], "tile_x": t["tile_x"], "act_x": t["act_x"]}
    elif getattr(model, "obs_v3", False):
        kw["obs_x"] = {k: t[k] for k in X3_KEYS}
        kw["obs_x"]["events_x"] = t["events_x"][:, :ml]
    if getattr(model, "wide", False):
        # 広い卓のモデル：足した牌の打牌の候補（cand_logits）と model.fever_x が読む
        kw.setdefault("obs_x", {})["fever_x"] = t["fever_x"]
        if getattr(model, "fever_opp", False):
            if "fever_opp" in t:
                kw["obs_x"]["fever_opp"] = t["fever_opp"]
    with torch.autocast(t["policy"].device.type, dtype=torch.bfloat16, enabled=bf16):
        out = model(
            t["policy"], t["events"][:, :ml], t["events_len"], t["mask"], t["critic"] if critic else None,
            t.get("cand_x"), t.get("cand_waits"), *extra, **kw,
        )
    if getattr(model, "pred_policy3", None) is not None:
        # 2026-12-11（s3b）：局の後の計算（エンジン・着順の予測）を挟んで、候補ごとの項を足す
        from .rank_contrib import add_policy3

        out = add_policy3(model, out, t)
    if "skip_win" in t:
        out = skip_wins(out, t["skip_win"])
    return out


def skip_wins(out, code: torch.Tensor):
    """CURRICULUM_V2 §5：3 着確定の和了（mj-py の skip_win：1 ツモ、2〜4 ロン〔ロン・北へのロン・槍槓〕）の行動を、方策の確率から外す。
    合法手（mask）とモデルの入力は変えない（予測の頭の候補もそのまま）。外す前にその行動に置いていた確率を out.skip_p に残す"""
    import dataclasses

    code = code.to(out.logits.device).long()
    rows = torch.nonzero(code > 0, as_tuple=True)[0]
    p = torch.full((code.shape[0],), float("nan"), device=out.logits.device)
    if len(rows) == 0:
        return dataclasses.replace(out, skip_p=p)
    act = torch.where(code[rows] == 1, ACT_TSUMO, ACT_RON)
    logits = out.logits.float()
    p[rows] = torch.softmax(logits[rows], -1).gather(1, act[:, None]).squeeze(1)
    logits = logits.index_put((rows, act), torch.tensor(-1e9, device=logits.device))
    return dataclasses.replace(out, logits=logits.to(out.logits.dtype), skip_p=p)


def start_bag_of(cfg: Config) -> list[dict]:
    """学習の卓の始まりの状態の袋（CURRICULUM_V2 §14・§17.4）。袋の作り方のルールと学習のルールが違えば落ちる"""
    from .start_bag import as_env_bag, load

    head, rows = load(cfg.env.start_bag)
    if head["rules"] != cfg.env.rules or head["overrides"] != cfg.env.overrides():
        raise ValueError(f"env.start_bag {cfg.env.start_bag}: built for rules {head['rules']!r} overrides {head['overrides']!r}, "
                         f"but env is {cfg.env.rules!r} {cfg.env.overrides()!r}")
    return as_env_bag(rows)


class Collector:
    """学習の環境を持ち、PPO の1回の更新に使うデータを集める"""

    def __init__(self, cfg: Config, pool: Pool, dev: torch.device, first_game_index: int = 0):
        self.cfg = cfg
        self.dev = dev
        self.pool = pool
        e = cfg.env
        self.env = mj_py.VecEnv(
            rules=e.rules,
            num_tables=e.tables,
            seed=e.seed,
            threads=e.threads,
            reward=e.reward,
            max_events=e.max_events,
            overrides=e.overrides(),
            first_game_index=first_game_index,
            **({"start_bag": start_bag_of(cfg)} if e.start_bag else {}),
            **({"skip_win": True} if e.skip_win else {}),
            **({"obs_x": obs_x_of(cfg)} if obs_x_of(cfg) else {}),
            # CURRICULUM_V2 §9.2：翻の段の頭の答え（隠れた情報。損失と測りだけ）
            **({"label_han_step": True} if getattr(cfg.model, "han_step_head", False) else {}),
            # recheck.record_push：押しの大きい判断の対局の牌譜を残す（record_all なら全部の判断の対局、RECHECK_CORRECT_PLAN §5.1）
            **({"record_logs": True} if cfg.recheck.enabled and cfg.recheck.record_picks and (cfg.recheck.record_push > 0 or cfg.recheck.record_all) else {}),
            # Q-学習-5：model.fever_opp なら fever_opp を返させる（評価・柱・打ち比べの卓は x_env_kw が渡す）
            **({"fever_opp": True} if getattr(cfg.model, "fever_opp", False) else {}),
        )
        self.seats = 4
        self.num_players = 3 if "sanma" in e.rules else 4
        # (卓, 席) → この回のデータの中の直前の行（-1 はなし）
        self.last = np.full(e.tables * self.seats, -1, dtype=np.int64)
        # 卓ごとの今の対局と、席ごとの打ち手（LATEST か過去の version）
        self.table_game = np.full(e.tables, -1, dtype=np.int64)
        self.seat_model = np.full((e.tables, self.seats), LATEST, dtype=np.int64)
        self.batch = self.env.observe()
        self.carry = Rows()
        self.env_timing = np.array(self.env.timing)
        self.decisions = 0
        self.games = 0
        self.kyokus = 0
        # 終わった対局でイベント列が上限を超えた行の数の和（D-045）
        self.overflow_rows = 0
        # 最新のモデルの席の局の終わりの報酬の和と数（この更新の分。stats の reward.terminal_mean_latest）
        self.term_sum = 0.0
        self.term_n = 0
        # 局の終わりの報酬の和と数を、和了・放銃・それ以外に分けて（最新のモデルの席）
        self.term_cat = {c: [0.0, 0] for c in ("hora", "deal_in", "other")}
        # シャンテン数を悪化させる打牌の割合（最新のモデルの席。抽選・一番確率の高い行動）
        from .model import action_names_for

        self.discard = DiscardStats(self.env.policy_layout, action_names_for(int(getattr(self.env, "num_actions", 325))), self.num_players)
        # D-099：抜き取り再検証（枝分かれの卓は学習の行に入れない）
        self.recheck = None
        if cfg.recheck.enabled:
            from .recheck_train import Rechecker

            self.recheck = Rechecker(cfg, self.env, self.num_players, cfg.seed)
        self.update_idx = 0
        # CURRICULUM_V2 §9.2：予測の項の効き（watch.term_effect）
        self.term_watch = None
        # CURRICULUM_V2 §5・§9 の「3 着の規則の記録」：学習する席で外した和了の数と、外す前の確率の和（種類 1 ツモ・2 ロン・3 北へのロン・4 槍槓）
        self.skip_watch = np.zeros((5, 2), np.float64)
        # D-100：終わった対局の答え（和了した席・全員の点数の移動・席ごとのあがり役）。行には game_id で付ける
        self.game_outcome: dict[int, tuple] = {}
        self.pred_pending: list[dict] = []
        self.pred_ready: dict | None = None
        # D-116：結果の予測の頭が学ぶ、終わった対局の行（直近 outcome_buffer_updates 回の更新分。CPU に置く）
        self.pred_buffer: list[tuple[int, dict]] = []
        self.pred_new: dict | None = None
        # ③（2026-12-10）：着順の予測の仕組み（版の固定）、局ごとの報酬の帳簿、学ばせるデータ。席の報酬のプリセットは行から取っておく
        self.s3 = None
        if cfg.reward.stage == "3":
            from .stage3 import Ledger, PredictorBank, RankData, RuleRankPredictor

            bank = PredictorBank(RuleRankPredictor(self.num_players))
            self.s3 = {"bank": bank, "ledger": Ledger(bank), "data": RankData(self.num_players, cfg.stage3.data_cap),
                       "presets": {}, "net": None, "reports": [], "last_retrain": 0}
            if cfg.stage3.init_net_from:
                # 2026-12-11（s3b・s3c）：③ の続き。もとの実験の着順の予測の仕組みを最初の版にする（学ばせ直しはそこから続ける）
                st = torch.load(cfg.stage3.init_net_from, map_location="cpu", weights_only=False)["stage3"]
                self.s3_load({**st, "last_retrain": 0, "reports": []})

    def _assign_new_games(self, table: np.ndarray, game_id: np.ndarray) -> None:
        new = self.table_game[table] != game_id
        if not new.any():
            return
        t, g = table[new], game_id[new]
        # 同じ卓の行が複数あっても同じ対局なので、卓ごとに1つ
        t, first = np.unique(t, return_index=True)
        g = g[first]
        self.table_game[t] = g
        self.seat_model[t, : self.num_players] = self.pool.assign(g, self.num_players)

    def _watch_terms(self, out, mask: np.ndarray) -> None:
        """CURRICULUM_V2 §9.2「予測の項の効き」：予測の項を 0 にすると一番の手が変わる判断の数（合法手 2 つ以上、種類ごと）"""
        from .recheck_train import STRATA, strata_tables, stratum_of

        if self.term_watch is None:
            self.term_strata = strata_tables(int(mask.shape[1]))
            self.term_watch = np.zeros((len(STRATA), 2), np.int64)
        p = out.pred
        lg0 = out.logits.index_put((p["rows"], p["acts"]), -p["term"].to(out.logits.dtype), accumulate=True)
        changed = (out.logits.argmax(-1) != lg0.argmax(-1)).cpu().numpy()
        multi = mask.sum(1) >= 2
        kind = stratum_of(mask, self.term_strata)
        np.add.at(self.term_watch[:, 0], kind[multi], 1)
        np.add.at(self.term_watch[:, 1], kind[multi & changed], 1)


    def _watch_skips(self, code: torch.Tensor, p: torch.Tensor) -> None:
        c = code.cpu().numpy().astype(np.int64)
        pv = p.float().cpu().numpy()
        sel = c > 0
        np.add.at(self.skip_watch[:, 0], c[sel], 1)
        np.add.at(self.skip_watch[:, 1], c[sel], pv[sel])

    def take_skip_watch(self) -> dict:
        """この更新で外した和了（学習する席）の数と、外す前に方策がその和了に置いていた確率の平均。取ったら 0 に戻す"""
        w = self.skip_watch
        names = {1: "tsumo", 2: "ron", 3: "kita_ron", 4: "chankan"}
        out = {n: {"count": int(w[i, 0]), "p_mean": float(w[i, 1] / w[i, 0]) if w[i, 0] else None} for i, n in names.items()}
        self.skip_watch = np.zeros_like(w)
        return out

    def take_term_watch(self) -> dict | None:
        """この更新の予測の項の効き（種類ごとの [判断の数, 一番の手が変わった数] と全体の割合）。取ったら 0 に戻す"""
        from .recheck_train import STRATA

        if self.term_watch is None:
            return None
        w = self.term_watch
        out = {"by_kind": {STRATA[i]: [int(w[i, 0]), int(w[i, 1])] for i in range(len(STRATA)) if w[i, 0]},
               "decisions": int(w[:, 0].sum()), "changed_frac": float(w[:, 1].sum() / max(w[:, 0].sum(), 1))}
        w[:] = 0
        return out

    def collect(
        self, model: MjModel, opponents: dict[int, MjModel], timer: Timer, gpu: GpuSampler, accum: Accum
    ) -> Rows:
        cfg = self.cfg
        gamma = cfg.ppo.gamma
        coef = cfg.reward.shanten_coef
        parts: list[dict] = []
        if self.recheck is not None and cfg.recheck.call_pairs:
            # CURRICULUM_V2 §7：「ポン＋切る牌」の組の重み（ポンの後の観測での今の方策の確率）
            def follow_probs(fo: dict) -> np.ndarray:
                with torch.no_grad():
                    o = forward(model, to_device(fo, row_keys(cfg), self.dev), cfg.ppo.bf16, critic=False)
                return torch.softmax(o.logits.float(), -1).cpu().numpy()

            self.recheck.policy_fn = follow_probs
        # D-130：この更新で過去の席に座らせる版を引く
        self.pool.begin_update(self.update_idx)
        rows = self.carry
        base = len(rows)
        # この回のデータの行の配列（容量を見込んで確保する。1回の step で1卓から返る行は席の数まで）
        cap = base + cfg.env.tables * self.num_players * cfg.ppo.steps_per_update
        TB = np.zeros(cap, np.int64)
        SE = np.zeros(cap, np.int64)
        GI = np.zeros(cap, np.int64)
        ST = np.zeros(cap, np.int64)
        P = np.zeros(cap)
        R = np.zeros(cap)
        D = np.zeros(cap, bool)
        N = np.full(cap, -1, np.int64)
        OK = np.zeros(cap, np.int64)
        if base:
            TB[:base], SE[:base], GI[:base], ST[:base] = rows.table, rows.seat, rows.game_id, rows.step
            P[:base], R[:base], D[:base], N[:base] = rows.phi, rows.reward, rows.done, rows.next
            OK[:base] = rows.okey
            parts.append(rows.t)
        if self.s3 is not None:
            self._s3_maybe_retrain()
            if getattr(model, "pred_policy3", None) is not None and self.s3["net"] is not None:
                # s3b：方策の項が読む着順の予測の仕組みを、今の版に写す（その対局の版でなく今の版。材料として使う）
                model.rank_net.load_state_dict(self.s3["net"].state_dict())
                model.rank_net_ready.fill_(True)
        n = base
        model.eval()
        for step in range(cfg.ppo.steps_per_update):
            b = self.batch
            with timer("bookkeeping"):
                table = b["table"]
                seat = b["seat"].astype(np.int64)
                game_id = b["game_id"]
                # 枝分かれの卓の行（D-099）：席の割り当ては枝分かれした時点のもの。学習の行にしない
                isb = b["branch_of"] >= 0 if "branch_of" in b else np.zeros(len(table), bool)
                nb = ~isb
                self._assign_new_games(table[nb], game_id[nb])
                who = np.full(len(table), LATEST, np.int64)
                who[nb] = self.seat_model[table[nb], seat[nb]]
                bi = np.nonzero(isb)[0]
                if len(bi):
                    who[bi] = self.recheck.branch_models(b, bi)
                learner = (who == LATEST) & nb
            with timer("h2d"):
                put = row_putter(b, row_keys(self.cfg), self.dev, cfg.ppo.h2d_rows)
            actions = np.zeros(len(table), np.int64)
            with timer("infer"), torch.no_grad():
                li = np.nonzero(learner)[0]
                if len(li):
                    lt = put(li)
                    lmask = b["mask"][li]

                    def watch(out, s0, s1, part):
                        if out.skip_p is not None:
                            self._watch_skips(part["skip_win"], out.skip_p)
                        if cfg.watch.term_effect and out.pred is not None and "term" in out.pred:
                            self._watch_terms(out, lmask[s0:s1])

                    logits, value = chunked_forward(model, lt, cfg.ppo.bf16, cfg.ppo.infer_chunk, critic=True, on_out=watch)
                    dist = torch.distributions.Categorical(logits=logits)
                    a = dist.sample()
                    lt["action"] = a
                    lt["logp"] = dist.log_prob(a)
                    lt["value"] = value
                    actions[li] = a.cpu().numpy()
                    greedy = logits.argmax(-1).cpu().numpy()
                for v in np.unique(who[~learner & nb]):
                    oi = np.nonzero((who == v) & nb)[0]
                    ot = put(oi)
                    olg, _ = chunked_forward(opponents[int(v)], ot, cfg.ppo.bf16, cfg.ppo.infer_chunk, critic=False)
                    actions[oi] = torch.distributions.Categorical(logits=olg).sample().cpu().numpy()
                # 枝分かれの卓の行：打ち手ごとにまとめて推論し、共通乱数で選ぶ（D-093・D-099）
                for v in np.unique(who[bi]) if len(bi) else ():
                    oi = bi[who[bi] == v]
                    m = model if int(v) == LATEST else opponents[int(v)]
                    pr = branch_probs(m, put, oi, cfg.ppo.bf16, self.dev, cfg.recheck.branch_chunk or BRANCH_CHUNK)
                    actions[oi] = self.recheck.branch_actions(b, oi, pr)
                # 抜き取り（枝分かれの卓は step の前に作る：判断ポイントが待っている間だけ複製できる）
                if self.recheck is not None and len(li):
                    self.recheck.select(b, li, torch.softmax(logits.float(), -1), actions, self.seat_model[table[li]], self.update_idx)
            gpu.sample()
            with timer("bookkeeping"):
                k = len(li)
                if k:
                    self.discard.add(b["policy"][li], {"sample": actions[li], "greedy": greedy})
                    parts.append(lt)
                    idx = np.arange(n, n + k)
                    key = table[li] * self.seats + seat[li]
                    sh = b["shanten"][li].astype(np.float64)
                    phi = -coef * sh
                    prev = self.last[key]
                    has = prev >= 0
                    if self.s3 is not None:
                        # ③：前の行が別の局なら、前の行で局を区切る（形 A）。報酬 V(この行の局の始まり) − V(前の行の局の始まり)
                        has = has & ~self._s3_rows(b, li, idx, key, D, R, P)
                        OK[idx] = game_id[li] * 64 + b["kyoku_idx"][li].astype(np.int64)
                    else:
                        OK[idx] = game_id[li]
                    N[prev[has]] = idx[has]
                    R[prev[has]] += gamma * phi[has] - P[prev[has]]
                    self.last[key] = idx
                    TB[idx], SE[idx], GI[idx], ST[idx], P[idx] = table[li], seat[li], game_id[li], step, phi
                    n += k
                self.decisions += int(nb.sum())
            s = time.perf_counter()
            self.batch = self.env.step(b["decision_id"], actions)
            el = time.perf_counter() - s
            et = np.array(self.env.timing)
            d = et - self.env_timing
            self.env_timing = et
            timer.add("env_advance", d[0])
            timer.add("env_observe", d[1])
            timer.add("env_pack", d[2])
            timer.add("transfer_rust_to_numpy", max(el - d.sum(), 0.0))
            with timer("bookkeeping"):
                fin = [f for f in self.batch["finished"] if f.get("branch") is None]
                fbr = [f for f in self.batch["finished"] if f.get("branch") is not None]
                if fbr and self.recheck is not None:
                    self.recheck.finished(fbr, self._s3_branch_values(fbr) if self.s3 is not None else terminal_reward(cfg.reward, finished_arrays(fbr)))
                if fin and self.recheck is not None and cfg.recheck.record_picks:
                    self.recheck.games_finished(fin)
                if self.s3 is not None:
                    self._s3_kyoku_ends(self.batch.get("kyoku_ends", []))
                if fin and cfg.model.predict and self.s3 is None:
                    self._single_outcomes(fin, self.batch.get("kyoku_ends", []))
                if fin:
                    fa = finished_arrays(fin)
                    ft = fa["table"]
                    models = self.seat_model[ft][:, : self.num_players]
                    labels = np.where(models == LATEST, "latest", np.char.add("v", models.astype(str)))
                    accum.add(fa, labels)
                    # 局の終わり：学習する席の最後の行に報酬（①-a：和了 = +1）と終わりの印
                    # ③：最後の行には 本当の最終の報酬 − V(最後の行の局の始まり)（帳簿）
                    term = terminal_reward(cfg.reward, fa) if self.s3 is None else self._s3_terminal(fin)
                    lat = models == LATEST
                    tl = term[:, : self.num_players]
                    self.term_sum += float(tl[lat].sum())
                    self.term_n += int(lat.sum())
                    h = fa["hora"][:, : self.num_players] > 0
                    di = fa["deal_in"][:, : self.num_players] > 0
                    for cat, cm in (("hora", h), ("deal_in", di & ~h), ("other", ~h & ~di)):
                        sel = lat & cm
                        self.term_cat[cat][0] += float(tl[sel].sum())
                        self.term_cat[cat][1] += int(sel.sum())
                    for s_ in range(self.num_players):
                        key = ft * self.seats + s_
                        last = self.last[key]
                        m = (last >= 0) & (models[:, s_] == LATEST)
                        li_ = last[m]
                        D[li_] = True
                        R[li_] += term[m, s_] - P[li_]
                        self.last[key] = -1
                    if self.s3 is not None:
                        self._s3_release(fin)
                    # 次の対局が同じ卓で始まったら、席の割り当ては次の観測で付け直す
                    self.table_game[ft] = -1
                    self.games += len(fin)
                    self.kyokus += int(fa["kyokus"][:, 0].sum())
                    self.overflow_rows += int(fa["overflow"].sum())
        with timer("bookkeeping"):
            if cfg.model.predict and parts:
                self._attach_outcomes(parts, OK[:n], SE[:n])
            out = Rows(
                t=(cat_parts(parts) | getattr(self, "_labels", {}))
                if parts
                else {},
                table=TB[:n].copy(),
                seat=SE[:n].copy(),
                game_id=GI[:n].copy(),
                step=ST[:n].copy(),
                phi=P[:n].copy(),
                reward=R[:n].copy(),
                done=D[:n].copy(),
                next=N[:n].copy(),
                okey=OK[:n].copy(),
            )
            if cfg.model.predict and parts:
                self._stash_and_ready(out)
        return out

    # ---- ③（2026-12-10、STAGE3_PLAN §6）
    def _single_outcomes(self, fin: list[dict], kyoku_ends: list[dict]) -> None:
        """1 局戦（③ でない）の終わった対局の答え（D-100）。fin は枝分かれでない終わった対局"""
        n = self.num_players
        # OBS_V2 §4：席ごとの打点の区分（−1 は和了なし）。1 局戦でも同じ回の kyoku_ends に同じ game_id で来る（枝分かれの卓の記録は入らない）。
        # 古い mj-py にはない
        wc_of = {int(r["game_id"]): [int(x) for x in r["win_class"][:n]] for r in kyoku_ends if "win_class" in r}
        for f in fin:
            st_ = f["stats"]
            ws = [s_ for s_ in range(n) if st_["hora"][s_] > 0]
            # D-151：荒牌流局（流し満貫を含む）の局なら、席ごとの流局の聴牌
            draw = [bool(x) for x in st_["exhaustive_tenpai"][:n]] if int(st_["exhaustive"][0]) > 0 else None
            self.game_outcome[int(f["game_id"])] = (ws[0] if ws else -1, [int(x) for x in st_["score_delta"][:n]], f.get("yaku_label"), draw,
                                                    wc_of.get(int(f["game_id"])))

    def _s3_preset(self, b: dict, i: int):
        from .stage3 import Preset

        return Preset(tuple(float(x) for x in b["reward_rank_points"][i]), float(b["reward_coef"][i]), int(b["reward_base"][i]))

    def _s3_rows(self, b: dict, li: np.ndarray, idx: np.ndarray, key: np.ndarray, D: np.ndarray, R: np.ndarray, P: np.ndarray) -> np.ndarray:
        """学習する席の新しい行を帳簿に足す。前の行が別の局なら、前の行で局を区切る（終わりの印と報酬 V(この行の局の始まり) − V(前の行の局の始まり)）。
        区切った行は True（次の行につながない）"""
        from .stage3 import KState

        n = self.num_players
        led, data = self.s3["ledger"], self.s3["data"]
        closed = np.zeros(len(li), bool)
        for j, i in enumerate(li):
            g, s_ = int(b["game_id"][i]), int(b["seat"][i])
            st = KState.from_row(b["kyoku_start_scores"][i], b["kyoku_start_info"][i], n)
            pr = self._s3_preset(b, i)
            self.s3["presets"][(g, s_)] = pr
            data.add_state(g, st)
            r = led.row(int(key[j]), int(idx[j]), g, int(b["kyoku_idx"][i]), st, s_, pr)
            if r is not None:
                pi, v = r
                assert pi == self.last[key[j]], "the ledger and the row chain agree"
                D[pi] = True
                R[pi] += v - P[pi]
                closed[j] = True
        return closed

    def _s3_kyoku_ends(self, recs: list) -> None:
        """終わった局：着順の予測の仕組みの学ばせるデータ（局の始まりの状態）と、予測の頭の局ごとの答え（D-100、鍵は game_id × 64 ＋ 局）"""
        from .stage3 import KState

        for r in recs:
            g = int(r["game_id"])
            self.s3["data"].add_state(g, KState.from_dict(r["start"]))
            if self.cfg.model.predict:
                ws = list(r["winners"])
                draw = [bool(x) for x in r["tenpai"][: self.num_players]] if r["exhaustive"] else None
                # OBS_V2 §4：席ごとの打点の区分（−1 は和了なし。古い mj-py にはない）
                wc = [int(x) for x in r["win_class"][: self.num_players]] if "win_class" in r else None
                self.game_outcome[g * 64 + int(r["kyoku_idx"])] = (ws[0] if ws else -1, [int(x) for x in r["deltas"][: self.num_players]],
                                                                   r["yaku_label"], draw, wc)

    def _s3_terminal(self, fin: list[dict]) -> np.ndarray:
        """対局の終わり：席の最後の行に 本当の最終の報酬（② と同じ rewards_normalized）− V(最後の行の局の始まり)"""
        term = np.zeros((len(fin), self.seats))
        led = self.s3["ledger"]
        for gi, f in enumerate(fin):
            g, t_ = int(f["game_id"]), int(f["table"])
            for s_ in range(self.num_players):
                r = led.finish(t_ * self.seats + s_, g, float(f["rewards_normalized"][s_]))
                if r is not None:
                    term[gi, s_] = r[1]
        return term

    def _s3_release(self, fin: list[dict]) -> None:
        for f in fin:
            g = int(f["game_id"])
            self.s3["data"].finish(g, tuple(int(x) for x in f["scores"][: self.num_players]), tuple(int(x) - 1 for x in f["ranks"][: self.num_players]))
            self.s3["bank"].release(g)
            for s_ in range(self.num_players):
                self.s3["presets"].pop((g, s_), None)

    def _s3_branch_values(self, fbr: list[dict]) -> np.ndarray:
        """半荘の枝分かれの卓（D-099）の結果：局の終わりの V(次の局の始まり)（終局なら本当の最終の報酬）。V の版はもとの対局のもの"""
        from .stage3 import KState, value

        out = np.zeros((len(fbr), self.seats))
        for i, f in enumerate(fbr):
            rec = f.get("kyoku_end")
            g = int(f["game_id"])
            for s_ in range(self.num_players):
                if rec is None or rec["game_over"]:
                    out[i, s_] = float(f["rewards_normalized"][s_])
                    continue
                pr = self.s3["presets"].get((g, s_))
                if pr is not None:
                    out[i, s_] = float(value(self.s3["bank"].for_game(g), [KState.from_dict(rec["next"])], [s_], [pr])[0])
        return out

    def _s3_maybe_retrain(self) -> None:
        """着順の予測の仕組みを stage3.retrain_every 回の更新ごとに学ばせ直す（新しい版は、これから始まる対局から使う）"""
        from .stage3 import NetRankPredictor, train_rank_net

        c = self.cfg.stage3
        if self.update_idx - self.s3["last_retrain"] < c.retrain_every or len(self.s3["data"].states) < c.min_states:
            return
        net, rep = train_rank_net(self.s3["data"], c.start_points, epochs=c.epochs, lr=c.lr, hidden=c.hidden, seed=self.update_idx,
                                  init=self.s3["net"])
        v = self.s3["bank"].add(NetRankPredictor(net, self.num_players, c.start_points, f"u{self.update_idx}"))
        self.s3["net"] = net
        self.s3["last_retrain"] = self.update_idx
        self.s3["reports"].append({"update": self.update_idx, "version": v, **rep})

    def s3_state(self) -> dict:
        net = self.s3["net"]
        return {"net": None if net is None else net.state_dict(), "hidden": self.cfg.stage3.hidden, "last_retrain": self.s3["last_retrain"],
                "reports": self.s3["reports"][-20:]}

    def s3_load(self, st: dict) -> None:
        from .stage3 import NetRankPredictor, RankNet

        self.s3["last_retrain"] = st["last_retrain"]
        self.s3["reports"] = list(st["reports"])
        if st["net"] is not None:
            net = RankNet(self.num_players, st["hidden"])
            net.load_state_dict(st["net"])
            self.s3["net"] = net
            self.s3["bank"].add(NetRankPredictor(net, self.num_players, self.cfg.stage3.start_points, f"u{st['last_retrain']}"))

    def s3_stats(self) -> dict:
        """③ の着順の予測の仕組みの記録（stats.jsonl）"""
        if self.s3 is None:
            return {}
        last = self.s3["reports"][-1] if self.s3["reports"] else {}
        return {"predictor_version": self.s3["bank"].current, "pinned_games": len(self.s3["bank"].pinned),
                "data_states": len(self.s3["data"].states), "last_retrain": last}

    def _labels_for(self, gid: np.ndarray, seat: np.ndarray) -> dict[str, np.ndarray]:
        """D-100：行に局の結果の答えを game_id で付ける（終わっていない対局の行は outcome_ok = False）"""
        from .predict import YAKU_LABELS

        n = self.num_players
        m = len(gid)
        ok = np.zeros(m, bool)
        win = np.full(m, n, np.int64)
        dl = np.zeros((m, n), np.float32)
        yk = np.zeros((m, 3, YAKU_LABELS), np.float32)
        yh = np.zeros((m, 3), bool)
        dok = np.zeros(m, bool)
        dt = np.zeros((m, n), np.float32)
        wcl = np.full((m, n), -1, np.int64)
        for i in range(m):
            o = self.game_outcome.get(int(gid[i]))
            if o is None:
                continue
            s = int(seat[i])
            ok[i] = True
            win[i] = n if o[0] < 0 else (o[0] - s) % n
            dl[i] = [o[1][(s + j) % n] for j in range(n)]
            if o[2] is not None:
                for j in range(1, n):
                    y = o[2][(s + j) % n]
                    if y is not None:
                        yk[i, j - 1] = y
                        yh[i, j - 1] = True
            if len(o) > 3 and o[3] is not None:
                dok[i] = True
                dt[i] = [float(o[3][(s + j) % n]) for j in range(n)]
            if len(o) > 4 and o[4] is not None:
                wcl[i] = [o[4][(s + j) % n] for j in range(n)]
        return {"outcome_ok": ok, "winner_rel": win, "delta_rel": dl, "yaku": yk, "yaku_has": yh, "draw_ok": dok, "draw_tenpai_rel": dt,
                "win_class_rel": wcl}

    def _attach_outcomes(self, parts: list[dict], gid: np.ndarray, seat: np.ndarray) -> None:
        """D-100：この回の行の答え（Rows.t に足す）"""
        self._labels = {k: torch.from_numpy(v).to(self.dev) for k, v in self._labels_for(gid, seat).items()}

    def _stash_and_ready(self, rows: Rows) -> None:
        """D-100：局が終わっていない行（次の回に持ち越す末尾を除く）を CPU に取っておき、局が終わったら答えを付けて、
        次の更新で予測の頭だけの追加のまとまりに使う（局をまたぐ行の答えが落ちて、局の終わりに近い行に偏るのを防ぐ）"""
        MAX_KEEP = 50_000
        keep = [p for p in self.pred_pending if p["gid"].size]
        # 前の回に取っておいた行のうち、局が終わったものに答えを付ける
        ready = []
        rest = []
        for p in keep:
            lab = self._labels_for(p["gid"], p["seat"])
            ok = lab["outcome_ok"]
            if ok.any():
                ready.append({k: v[torch.from_numpy(ok)] for k, v in p["t"].items()} | {k: torch.from_numpy(v[ok]) for k, v in lab.items()}
                             | {"game_id": torch.from_numpy(p["gid"][ok]), "seat": torch.from_numpy(p["seat"][ok])})
            if (~ok).any() and self.update_idx - p["update"] < 4:
                m = torch.from_numpy(~ok)
                rest.append({"t": {k: v[m] for k, v in p["t"].items()}, "gid": p["gid"][~ok], "seat": p["seat"][~ok], "update": p["update"]})
        # この回の、局が終わっていない行（末尾を除く）を取っておく
        ok_now = self._labels["outcome_ok"].cpu().numpy() if hasattr(self, "_labels") else np.zeros(len(rows), bool)
        tail = (~rows.done) & (rows.next < 0)
        sel = np.nonzero(~ok_now & ~tail)[0]
        room = MAX_KEEP - sum(len(p["gid"]) for p in rest)
        if len(sel) > max(room, 0):
            sel = np.sort(np.random.default_rng(self.update_idx).choice(sel, max(room, 0), replace=False))
        if len(sel):
            idx = torch.from_numpy(sel).to(self.dev)
            keys = [k for k in (*TENSOR_KEYS, "action") if k in rows.t]
            rest.append({"t": {k: rows.t[k][idx].cpu() for k in keys}, "gid": rows.okey[sel], "seat": rows.seat[sel], "update": self.update_idx})
        self.pred_pending = rest
        # D-116：この回に局が終わった行（この回の中で答えが付いたもの）も、ためる側に入れる
        okn = np.nonzero(ok_now)[0]
        if len(okn):
            idx = torch.from_numpy(okn).to(self.dev)
            keys = [k for k in (*TENSOR_KEYS, "action", *LABEL_KEYS) if k in rows.t]
            ready.append({k: rows.t[k][idx].cpu() for k in keys}
                         | {"game_id": torch.from_numpy(rows.okey[okn]), "seat": torch.from_numpy(rows.seat[okn])})
        pl = self.cfg.predict_loss
        if ready:
            keys = set(ready[0]).intersection(*ready[1:])
            cat = {k: torch.cat([r[k] for r in ready]) for k in keys}
            n = len(cat["outcome_ok"])
            if n > pl.outcome_rows_per_update:
                pick = torch.from_numpy(np.sort(np.random.default_rng(self.update_idx + 1).choice(n, pl.outcome_rows_per_update, replace=False)))
                cat = {k: v[pick] for k, v in cat.items()}
            self.pred_buffer.append((self.update_idx, cat))
            self.pred_new = cat
        else:
            self.pred_new = None
        self.pred_buffer = [(u, c) for u, c in self.pred_buffer if self.update_idx - u < pl.outcome_buffer_updates]
        if self.pred_buffer:
            keys = set(self.pred_buffer[0][1]).intersection(*(c for _, c in self.pred_buffer[1:]))
            self.pred_ready = {k: torch.cat([c[k] for _, c in self.pred_buffer]) for k in keys}
        else:
            self.pred_ready = None
        # 使わなくなった局の答えを捨てる（取っておいた行の局だけ残す）
        live = set(int(g) for p in self.pred_pending for g in np.unique(p["gid"]))
        self.game_outcome = {g: o for g, o in self.game_outcome.items() if g in live}

    def split_carry(self, rows: Rows) -> Rows:
        """次の判断ポイントがまだない行（末尾）を次の回に持ち越す。持ち越す行の番号を付け直す"""
        tail = (~rows.done) & (rows.next < 0)
        ti = np.nonzero(tail)[0]
        remap = np.full(len(rows), -1, np.int64)
        remap[ti] = np.arange(len(ti))
        idx = torch.from_numpy(ti).to(self.dev)
        self.carry = Rows(
            # 局の結果の答え（D-100）は次の回に付け直すので持ち越さない
            t={k: v[idx] for k, v in rows.t.items() if k not in LABEL_KEYS},
            table=rows.table[ti],
            seat=rows.seat[ti],
            game_id=rows.game_id[ti],
            step=np.full(len(ti), -1, np.int64),
            phi=rows.phi[ti],
            reward=rows.reward[ti],
            done=rows.done[ti],
            next=np.full(len(ti), -1, np.int64),
            okey=rows.okey[ti],
        )
        live = self.last >= 0
        self.last[live] = remap[self.last[live]]
        assert (self.last[live] >= 0).all(), "every live seat has its last row carried over"
        if self.s3 is not None:
            self.s3["ledger"].remap(remap)
        return self.carry


def take_terminal(col: "Collector") -> float | None:
    """この更新の最新のモデルの席の局の終わりの報酬の平均（取ったら 0 に戻す）"""
    m = col.term_sum / col.term_n if col.term_n else None
    col.term_sum, col.term_n = 0.0, 0
    return m


def take_terminal_by_cat(col: "Collector") -> dict:
    """この更新の局の終わりの報酬の平均（和了・放銃・それ以外）と数（取ったら 0 に戻す）"""
    out = {}
    for c, (s, n) in col.term_cat.items():
        out[c] = {"mean": s / n if n else None, "n": n}
        col.term_cat[c] = [0.0, 0]
    return out


def terminal_reward(rc, fa: dict[str, np.ndarray]) -> np.ndarray:
    """局（対局）の終わりの報酬（G × 席）。rc は RewardCfg"""
    if rc.stage == "1a":
        # 和了 = +1（ダブロンの両者もそれぞれ +1。D-051）
        return fa["hora"].astype(np.float64)
    if rc.stage == "f1":
        # フィーバーの①（CURRICULUM_V2 §17.2、オーナー 2026-12-21）：局の報酬 ＝ 和了の回数 ＋（荒牌流局で聴牌なら 1）。1 局戦なので対局 = 局。
        # hora はフィーバーで続く和了も 1 回ずつ数える（mj-bots の SeatStats）。exhaustive_tenpai は荒牌流局（流しを含む）で聴牌の席。途中流局は 0。
        # 放銃・点数・フィーバー立直そのものは入れない。シャンテンの形の報酬は reward.shanten_coef（新① と同じ）
        return (fa["hora"] + fa["exhaustive_tenpai"]).astype(np.float64)
    if rc.stage == "f2":
        # フィーバーの②（CURRICULUM_V2 §17.7 の 1、オーナー 2026-12-21）：局の報酬 ＝ レーキの後の点の差 ÷ score_scale。符号はそのまま、log1p をかけない。
        # score_delta は 局の終わりの持ち点（kyoku_end.scores、レーキの後）− 局の始めの持ち点（mj-bots の SeatStats）。1 局戦なので対局 = 局。
        # フィーバーで続く和了・放銃・立直棒・ノーテン罰符・テンパイ賞も持ち点の動きとして入る。終わりの報酬のプリセット（env.reward）は読まない
        return fa["score_delta"].astype(np.float64) / rc.score_scale
    if rc.stage == "1b":
        # 局収支：sign(v) · log1p(|v| / score_scale)（02_RL_DESIGN ①-b、RL_TRAINING §2.3）。1局戦なので対局 = 局
        if rc.b_source not in ("hora_delta", "score_delta"):
            raise ValueError(f"reward.b_source = {rc.b_source!r}")
        v = fa[rc.b_source].astype(np.float64)
        return np.sign(v) * np.log1p(np.abs(v) / rc.score_scale)
    if rc.stage == "3":
        # ③：対局の終わりの本当の報酬（② と同じ式）。局ごとの報酬は Collector の帳簿（stage3.Ledger）が V の差で付ける
        return fa["rewards_normalized"].astype(np.float64)
    if rc.stage == "2":
        # D-135：② ＝（順位点 ＋ 係数 ×（持ち点 − 基準））÷ scale。席ごとに抽選した段位のプリセット（REWARD_CONFIG §3〜§5）で、
        # エンジンの `rewards_normalized` そのもの。天鳳は係数 0 なので順位点だけ、雀魂は持ち点の部分が入る（D-128 の ①-b の点数の部分は外した）
        return fa["rewards_normalized"].astype(np.float64)
    raise NotImplementedError(f"reward stage {rc.stage}（③ は次の段で作る）")


def adv_split(rows: Rows, adv: np.ndarray, train: np.ndarray, kind: np.ndarray, q: np.ndarray, gamma: float, lam: float) -> dict:
    """CURRICULUM_V2 §9.2 の G（2026-12-18 の測り方）：後の自分の判断の手の抽選のぶれ F（完全な Q があれば消せる分）の、利得の分散に占める割合。
    F(行) ＝ (γλ)² × (q[次の行の種類] ＋ F(次の行))。q は種類ごとの手の本当の差の大きさ（打ち比べの平均[A²]）。
    相手の手の分は自分の分の 0.5〜2 倍とみなした幅も（s3c u300 の測りと同じ。そのときは 3.3〜7.2%）"""
    gl2 = (gamma * lam) ** 2
    nxt = rows.next
    has = (nxt >= 0) & ~rows.done
    f = np.zeros(len(rows))
    for st in np.unique(rows.step)[::-1]:
        i = np.nonzero((rows.step == st) & has)[0]
        j = nxt[i]
        f[i] = gl2 * (q[kind[j]] + f[j])
    v = float(adv[train].var())
    fm, qm = float(f[train].mean()), float(q[kind[train]].mean())
    return {"var_adv": v, "own_later": fm, "share_own": fm / v if v > 0 else None,
            "share_low": (fm + 0.5 * (qm + fm)) / v if v > 0 else None, "share_high": (fm + 2.0 * (qm + fm)) / v if v > 0 else None,
            "q_mean": qm, "rows": int(train.sum())}


def gae(rows: Rows, value: np.ndarray, gamma: float, lam: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """GAE（λ）。行は判断ポイントの順（step の昇順）に並んでいて、次の行は必ず後ろにある。
    step ごとにまとめて後ろから計算する（行ごとのループは使わない）。末尾（次がまだない行）は学習に使わない"""
    n = len(rows)
    nxt = rows.next
    has_next = nxt >= 0
    train = rows.done | has_next
    v_next = np.where(has_next, value[np.where(has_next, nxt, 0)], 0.0)
    delta = rows.reward + gamma * (~rows.done) * v_next - value
    delta[~train] = 0.0
    adv = np.zeros(n)
    steps = rows.step
    for s in np.unique(steps)[::-1]:
        i = np.nonzero(steps == s)[0]
        a_next = np.where(has_next[i], adv[np.where(has_next[i], nxt[i], 0)], 0.0)
        adv[i] = delta[i] + gamma * lam * (~rows.done[i]) * a_next
    adv[~train] = 0.0
    return adv, adv + value, train
