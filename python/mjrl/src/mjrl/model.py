"""モデル（D-048・D-049・D-050、RL_TRAINING §1）。

- イベント列（L × 6）：欄ごとの埋め込みの和 ＋ 位置の埋め込み（欄5、0〜191）
- 状態トークン：方策の入力ベクトル（policy）を MLP で1トークンにして先頭に置く（案 A）
- Transformer エンコーダ（pre-LN、パディングはマスク）→ 先頭トークンの出力 h
- 方策の頭（325、合法手マスク）・補助タスクの頭は h から。価値の頭だけが隠れた情報（critic）を見る（案1）
- D-071（`cand_head`）：打牌（手出し・ツモ切り・立直の打牌）の行動の logit に、その候補の牌自身の特徴
  （候補か・切った後のシャンテン数・受け入れ枚数・最善の候補とのシャンテン数の差・手の中の同じ種類の枚数・ツモった牌か）から、
  37 種の牌で共有する小さな MLP で計算した項を足す。最後の層は 0 で始めるので、入れた直後の方策は入れないときと同じ
- OBS_V2（`obs_v2`、OBS_V2_PLAN・D-170）：mj-py の足した配列（`obs_x=True`）を読む。`state_x` は小さな MLP で状態トークンに足し、`events_x`
  （手から出した赤の枚数）は埋め込みを出来事のトークンに足し、`tile_x` は打牌・立直の打牌の候補ごとの項、`act_x` は枠（ロン・ツモ・見送り・ポン・槓・
  北抜き・九種九牌）ごとの項にする。**どれも最後の層（埋め込み）を 0 で始める**（D-084）ので、u560 から始めた直後の出力は今と同じ
- OBS_V3（`obs_v3`、OBS_V3_DESIGN §J・オーナー 2026-12-19 の案 M1）：mj-py の版 3 の配列（`obs_x=3`）を読む。入れ方は版 2 と同じで、
  `state_x3` は状態トークンに足し、`tile_x3` は行ごとの項を `tile_ids3` の牌の番号の打牌・立直の打牌の行動に置き（−1 の行は捨てる）、`act_x3` は枠ごと。
  `rules_x3` は読まない。新① はゼロから始めるので、足した層もふつうの初め方。予測の頭は今と同じ形で、打点の区分の頭（`win_class`）も
  版 2 と同じ形で持つ（版 2 のモデルと同じ物差しで比べ、予測の見張りをそのまま使うため。オーナー 2026-12-19）
- D-083・D-084・D-087（`cand_v2`）：候補ごとの特徴に mj-features の `cand_x`（牌ごと 11：聴牌・待ちの種類と残り・ダマの役と点数・
  立直の点数・良い形・立直者の数・現物・筋・見えている枚数）を足す。立直の打牌の行動にだけ足す項（`riichi_head`）、ポンの行動の項
  （`pon_head`、ポンの先読み 5）、見送りの項（`pass_head`、今の手のまま 5。ポンできる判断のときだけ）を持つ。最後の層はすべて 0 で始める
"""

from __future__ import annotations

import functools
from dataclasses import dataclass

import torch
import torch.nn.functional as F
from torch.utils.checkpoint import checkpoint
from torch import nn

from .config import ModelCfg

NUM_ACTIONS = 325
EVENT_FIELDS = 6
# 欄ごとの値の数（-1 のパディングを 0 にずらすので +1）。OBSERVATION §3
FIELD_SIZES = (12 + 1, 4 + 1, 39 + 1, 8 + 1, 8 + 1)
NUM_KINDS = 34
# 補助タスクのラベルの並び（mj_py.aux_sections()、OBSERVATION §5.1）
AUX_HAND = slice(0, 3 * NUM_KINDS)
AUX_SHANTEN = slice(3 * NUM_KINDS, 3 * NUM_KINDS + 3)
AUX_TENPAI = slice(3 * NUM_KINDS + 3, 3 * NUM_KINDS + 6)
AUX_WAITS = slice(3 * NUM_KINDS + 6, 6 * NUM_KINDS + 6)
AUX_DIM = 6 * NUM_KINDS + 6
SHANTEN_CLASSES = 10  # −1〜8


@dataclass
class Dims:
    policy: int
    critic: int
    max_events: int
    # 方策の入力の区画の始まり（mj-py の policy_layout。D-071 の cand_head で使う。-1 は不明）
    cand_offset: int = -1
    hand_offset: int = -1
    # mj-features の cand_x の次元（D-083・D-084・D-087。0 は使わない）
    cand_x: int = 0
    # OBS_V2：mj-py の obs_x_dims（state_x、tile_x の牌の番号の数・牌ごとの欄、act_x の枠・枠ごとの欄）。0 は使わない
    state_x: int = 0
    tile_x_tiles: int = 0
    tile_x_per: int = 0
    act_x_slots: int = 0
    act_x_per: int = 0
    # OBS_V3：mj-py の obs_x3_dims（state_x3、tile_x3 の行の数・行ごとの欄、act_x3 の枠・枠ごとの欄）。0 は使わない
    state_x3: int = 0
    tile_x3_rows: int = 0
    tile_x3_per: int = 0
    act_x3_slots: int = 0
    act_x3_per: int = 0
    # 行動の数（方策の出力・合法手マスクの幅。mj-py の VecEnv.num_actions：ふつうのルールは 325、広い卓〔フィーバー〕は 370。
    # CURRICULUM_V2 §17.2、オーナー 2026-12-21）。チェックポイントの dims に残る（この欄のない古いチェックポイントは 325）
    num_actions: int = NUM_ACTIONS


@dataclass
class Output:
    logits: torch.Tensor  # (B, 325)、使えない行動は大きな負の値
    value: torch.Tensor  # (B,)
    hand: torch.Tensor  # (B, 3, 34, 5)
    shanten: torch.Tensor  # (B, 3, 10)
    tenpai: torch.Tensor  # (B, 3)
    waits: torch.Tensor  # (B, 3, 34)
    # D-100：予測の頭の出力（model.predict のとき。段 A、段 B の (行, 行動) の組、組ごとの予測）
    pred: dict | None = None
    # 相手の所持牌の期待値 (B, 3, 34)（predict_v2 は段 A の配り方、それ以外は hand の 5 クラスの期待値）
    hand_exp: torch.Tensor | None = None
    # CURRICULUM_V2 §5：外した和了の行動に、外す前の方策が置いていた確率 (B,)（外した行だけ。ほかは NaN）。skip_win のある入力のときだけ
    skip_p: torch.Tensor | None = None


def mlp(i: int, h: int, o: int) -> nn.Sequential:
    return nn.Sequential(nn.Linear(i, h), nn.GELU(), nn.Linear(h, o))


class CkptEncoderLayer(nn.TransformerEncoderLayer):
    """D-138：学習中（勾配を取るとき）だけ、層の中の値を backward のときに計算し直す（activation checkpointing）。
    計算そのものは同じで、GPU のメモリの最大が下がり、学習の時間が少し延びる。重みの名前は nn.TransformerEncoderLayer と同じ"""

    grad_checkpoint = False

    def forward(self, *args, **kwargs):
        if self.grad_checkpoint and self.training and torch.is_grad_enabled():
            return checkpoint(super().forward, *args, use_reentrant=False, **kwargs)
        return super().forward(*args, **kwargs)


class MjModel(nn.Module):
    def __init__(self, cfg: ModelCfg, dims: Dims, *, fresh: bool = False, source: str = ""):
        """fresh：新しく作るモデル（重みを読まない）。rules_x3 の列の一覧（cfg.rules_x3_keys）が空のとき、今の一覧で作ってよいのは fresh の時だけ。
        重みを読むためのモデルで一覧が空ならエラーにする（2027-01-01：列が増えた後に、空の一覧から今の列の数で作って重みと合わなくなった）。
        source はエラーの文に出す、設定を読んだ元（ckpt の道・設定の名前）"""
        super().__init__()
        d = cfg.d_model
        self.dims = dims
        na = int(dims.num_actions)
        if na not in (NUM_ACTIONS, NUM_ACTIONS_WIDE):
            raise ValueError(f"num_actions {na}")
        # 広い卓（フィーバー、370）：牌の番号は 44（足した牌 37〜43）、トークンの牌の欄は 39〜45 まで（mj-features obs の `ti`）
        self.wide = na == NUM_ACTIONS_WIDE
        self.num_tiles = num_tiles_for(na)
        sizes = FIELD_SIZES if not self.wide else (FIELD_SIZES[0], FIELD_SIZES[1], 46 + 1, FIELD_SIZES[3], FIELD_SIZES[4])
        self.field_emb = nn.ModuleList(nn.Embedding(n, d) for n in sizes)
        self.pos_emb = nn.Embedding(dims.max_events + 1, d)
        self.state = mlp(dims.policy, d, d)
        self.state_type = nn.Parameter(torch.zeros(d))
        layer = CkptEncoderLayer(
            d, cfg.heads, cfg.ff, dropout=0.0, activation="gelu", batch_first=True, norm_first=True
        )
        self.encoder = nn.TransformerEncoder(layer, cfg.layers, enable_nested_tensor=False)
        self.norm = nn.LayerNorm(d)
        self.policy_head = mlp(d, d, na)
        self.critic_in = mlp(dims.critic, cfg.critic_hidden, cfg.critic_hidden)
        self.value_head = mlp(d + cfg.critic_hidden, d, 1)
        self.hand_head = nn.Linear(d, 3 * NUM_KINDS * 5)
        self.shanten_head = nn.Linear(d, 3 * SHANTEN_CLASSES)
        self.tenpai_head = nn.Linear(d, 3)
        self.waits_head = nn.Linear(d, 3 * NUM_KINDS)
        self.policy_keep: torch.Tensor | None = None
        self.cand_head = None
        if cfg.cand_head:
            if dims.cand_offset < 0 or dims.hand_offset < 0:
                raise ValueError("cand_head needs Dims.cand_offset and hand_offset (mj_py policy_layout)")
            self.cand_head = mlp(CAND_FEATURES, cfg.cand_hidden, 1)
            nn.init.zeros_(self.cand_head[-1].weight)
            nn.init.zeros_(self.cand_head[-1].bias)
            slot, kind = cand_tables(na)
            self.register_buffer("cand_slot", torch.from_numpy(slot), persistent=False)
            self.register_buffer("slot_kind", torch.from_numpy(kind), persistent=False)
        self.cand_v2 = bool(cfg.cand_v2)
        if self.cand_v2:
            # cand_x は D-101 で末尾に区画を足した（前の区画の位置は同じ）ので、足す前の長さ以上ならよい
            if self.cand_head is None or dims.cand_x < CAND_X:
                raise ValueError(f"cand_v2 needs cand_head and Dims.cand_x >= {CAND_X} (got {dims.cand_x})")
            # 候補ごとの項の入力を 6 + 11 にする（cand_head を作り直す）
            self.cand_head = mlp(CAND_FEATURES + CAND_PER_TILE, cfg.cand_hidden, 1)
            self.riichi_head = mlp(CAND_FEATURES + CAND_PER_TILE, cfg.cand_hidden, 1)
            self.pon_head = mlp(CAND_CALL, cfg.cand_hidden // 2, 1)
            self.pass_head = mlp(CAND_CALL, cfg.cand_hidden // 2, 1)
            for h in (self.cand_head, self.riichi_head, self.pon_head, self.pass_head):
                nn.init.zeros_(h[-1].weight)
                nn.init.zeros_(h[-1].bias)
            reach, pon, pas = call_tables(na)
            self.register_buffer("is_reach", torch.from_numpy(reach), persistent=False)
            self.register_buffer("is_pon", torch.from_numpy(pon), persistent=False)
            self.register_buffer("is_pass", torch.from_numpy(pas), persistent=False)
        self.predict = None
        if getattr(cfg, "predict", False):
            from .predict import PredictHeads, wait_slot_table

            n = int(cfg.predict_players)
            self.predict = PredictHeads(d, n, hidden=cfg.predict_hidden)
            # 方策の項の入力：放銃 1・和了する人 n＋1・log の点数の移動 n・D-105 の山の残り（予測・見えている牌から）2
            self.pred_policy = mlp(1 + (n + 1) + n + 2, 32, 1)
            nn.init.zeros_(self.pred_policy[-1].weight)
            nn.init.zeros_(self.pred_policy[-1].bias)
            self.register_buffer("wait_slot", torch.from_numpy(wait_slot_table(na)), persistent=False)
            # 枝分かれの候補ごとの結果の損失の重み（cfg.predict_loss.branch を学習の始めに入れる）
            self.predict_branch_coef = 0.1
        self.predict2 = None
        self.predict_branch_coef = 0.1
        if getattr(cfg, "predict_v2", False):
            from .predict import cand_feature_index, discard_kind
            from .predict_v2 import PredictV2

            if self.predict is None:
                raise ValueError("predict_v2 needs predict")
            n = int(cfg.predict_players)
            # D-151：段 A・段 B を置き換える（今までの頭は持たない）
            self.predict = None
            del self.pred_policy
            self.predict2 = PredictV2(d, n, hidden=cfg.predict_hidden, fact_width=int(getattr(cfg, "opp_fact_width", 36)),
                                      yakuhai_fixed=bool(getattr(cfg, "yakuhai_fixed", False)), tenpai_bce=bool(getattr(cfg, "tenpai_bce", False)),
                                      win_class=bool(getattr(cfg, "obs_v2", False) or getattr(cfg, "obs_v3", False)), han_step=bool(getattr(cfg, "han_step_head", False)),
                                      num_actions=na)
            self.predict2.set_delta_units(str(getattr(cfg, "delta_rules", "")), str(getattr(cfg, "delta_overrides", "")),
                                          float(getattr(cfg, "delta_scale", 10000.0)))
            self.pred_policy2 = mlp(1 + (n + 1) + n + 2, 32, 1)
            nn.init.zeros_(self.pred_policy2[-1].weight)
            nn.init.zeros_(self.pred_policy2[-1].bias)
            self.register_buffer("discard_kind_t", torch.from_numpy(discard_kind(na)), persistent=False)
            self.register_buffer("cf_index_t", torch.from_numpy(cand_feature_index(na)), persistent=False)
            if getattr(cfg, "han_step_head", False):
                from .predict import discard_tile37

                self.register_buffer("act_tile37", torch.from_numpy(discard_tile37(na)), persistent=False)
        elif getattr(cfg, "han_step_head", False):
            raise ValueError("model.han_step_head needs predict_v2 (CURRICULUM_V2 §9.2)")
        self.pred_policy3 = None
        if getattr(cfg, "pred_policy3", False):
            # 2026-12-11（s3b）：予測の材料を全部読む候補ごとの項（mjrl.rank_contrib）。前の項（pred_policy2：入力 10・隠れ 32・1 層）より強く、
            # 材料 37 と幹の状態の写し 32 を読む 2 層（128・64）。最後の層は 0 で始める（始めた直後の方策は前と同じ）
            from .rank_contrib import POLICY3_FEATS
            from .stage3 import RankNet

            if self.predict2 is None:
                raise ValueError("pred_policy3 needs predict_v2")
            n = int(cfg.predict_players)
            self.p3_h = nn.Linear(d, 32)
            self.pred_policy3 = nn.Sequential(nn.Linear(POLICY3_FEATS + 32, 128), nn.GELU(), nn.Linear(128, 64), nn.GELU(), nn.Linear(64, 1))
            nn.init.zeros_(self.pred_policy3[-1].weight)
            nn.init.zeros_(self.pred_policy3[-1].bias)
            # 着順の予測の仕組みの写し（学習しない。③ の学ばせ直しのたびに Collector が写す。まだなければ版 0：今の持ち点の順位）
            self.rank_net = RankNet(n, int(getattr(cfg, "rank_hidden", 64)))
            for p_ in self.rank_net.parameters():
                p_.requires_grad_(False)
            self.register_buffer("rank_net_ready", torch.zeros((), dtype=torch.bool))
            self.rank_env = (str(getattr(cfg, "rank_rules", "")), str(getattr(cfg, "rank_overrides", "")), int(getattr(cfg, "rank_start_points", 35000)))
        self.obs_v2 = bool(getattr(cfg, "obs_v2", False))
        if self.obs_v2:
            if not self.cand_v2 or dims.state_x <= 0 or dims.tile_x_tiles != 37:
                raise ValueError(f"obs_v2 needs cand_v2 and Dims from mj_py obs_x_dims (got state_x={dims.state_x}, tiles={dims.tile_x_tiles})")
            h = cfg.cand_hidden
            self.x_state = mlp(dims.state_x, d, d)
            self.x_event = nn.Embedding(X_EVENT_VALUES, d)
            self.x_tile = mlp(dims.tile_x_per, h, 1)
            self.x_tile_riichi = mlp(dims.tile_x_per, h, 1)
            self.x_act = mlp(dims.act_x_per + dims.act_x_slots, h, 1)
            nn.init.zeros_(self.x_event.weight)
            for m in (self.x_state, self.x_tile, self.x_tile_riichi, self.x_act):
                nn.init.zeros_(m[-1].weight)
                nn.init.zeros_(m[-1].bias)
            act_slot, pass_act = act_x_tables(na)
            self.register_buffer("x_act_slot", torch.from_numpy(act_slot), persistent=False)
            self.register_buffer("x_is_pass", torch.from_numpy(pass_act), persistent=False)
            self.register_buffer("x_slot_eye", torch.eye(dims.act_x_slots), persistent=False)
        self.obs_v3 = bool(getattr(cfg, "obs_v3", False))
        self.call_terms_v3 = False
        if getattr(cfg, "call_terms_v3", False) and not self.obs_v3:
            raise ValueError("model.call_terms_v3 needs obs_v3 (OBS_V3_DESIGN §D.3)")
        if self.obs_v3:
            if self.obs_v2:
                raise ValueError("obs_v3 and obs_v2 cannot be used together")
            if not self.cand_v2 or dims.state_x3 <= 0 or dims.tile_x3_rows <= 0 or dims.act_x3_slots != (X_ACT_SLOTS_WIDE if self.wide else X_ACT_SLOTS):
                raise ValueError(f"obs_v3 needs cand_v2 and Dims from mj_py obs_x3_dims on a sanma/yonma table without chi "
                                 f"(got state_x3={dims.state_x3}, rows={dims.tile_x3_rows}, slots={dims.act_x3_slots})")
            h = cfg.cand_hidden
            # 案 M1：版 2 と同じ入れ方（ゼロから始めるので、最後の層もふつうの初め方）
            self.x_state = mlp(dims.state_x3, d, d)
            self.x_event = nn.Embedding(X_EVENT_VALUES, d)
            self.x_tile = mlp(dims.tile_x3_per, h, 1)
            self.x_tile_riichi = mlp(dims.tile_x3_per, h, 1)
            # §D.3（call_terms_v3）：枠ごとの MLP の入力に (a)・(b) の 2 欄を足す（印と段 A の p から。call_terms で作る）
            self.call_terms_v3 = bool(getattr(cfg, "call_terms_v3", False))
            if self.call_terms_v3 and self.predict2 is None:
                raise ValueError("model.call_terms_v3 needs predict_v2 (OBS_V3_DESIGN §D.3)")
            if self.call_terms_v3 and dims.act_x3_per < X_ACT_X3_MARKS + 2 * NUM_KINDS:
                raise ValueError(f"model.call_terms_v3 needs the §D.3 marks in act_x3 (got act_x3_per={dims.act_x3_per})")
            self.x_act = mlp(dims.act_x3_per + dims.act_x3_slots + (CALL_TERMS if self.call_terms_v3 else 0), h, 1)
            act_slot, pass_act = act_x_tables(na)
            self.register_buffer("x_act_slot", torch.from_numpy(act_slot), persistent=False)
            self.register_buffer("x_is_pass", torch.from_numpy(pass_act), persistent=False)
            self.register_buffer("x_slot_eye", torch.eye(dims.act_x3_slots), persistent=False)
        # CURRICULUM_V2 §17.2・§16 の 1・3（フィーバーの①）：fever_x と rules_x3 を状態トークンに足す
        self.x_fever = None
        if getattr(cfg, "fever_x", False):
            if not self.wide:
                raise ValueError("model.fever_x needs a wide table (num_actions 370)")
            import mj_py

            self.x_fever = mlp(sum(w for _, w in mj_py.fever_x_sections()), d, d)
        # Q-学習-5 の答え（オーナー 2026-12-31）：フィーバーの観測の版 2 の足した配列 fever_opp（相手の抜きでの昇格の近さ）を状態トークンに足す。
        # fever_x とは別の配列なので、今の版のモデル（fever_opp なし）の入力は変わらない
        self.fever_opp = bool(getattr(cfg, "fever_opp", False))
        self.x_fever_opp = None
        if self.fever_opp:
            if self.x_fever is None:
                raise ValueError("model.fever_opp needs model.fever_x (a wide table)")
            import mj_py

            self.x_fever_opp = mlp(sum(w for _, w in mj_py.fever_opp_sections()), d, d)
        self.x_rules = None
        if getattr(cfg, "rules_x3", False):
            import mj_py

            from .checkpoint import check_rules_x3

            now = list(mj_py.rules_x3_keys())
            saved = list(cfg.rules_x3_keys)
            if not saved:
                if not fresh:
                    raise ValueError(f"rules_x3: the saved column list (model.rules_x3_keys) is empty in {source or 'the given model config'}; "
                                     "a model that loads weights needs the list saved with them (only a new model may use the current list)")
                saved = now
            k = check_rules_x3(saved, now)
            # モデルのファイルに残す一覧（新しく作るときは今の一覧。読み込んだときは保存した一覧のまま）
            cfg.rules_x3_keys = saved
            if not cfg.rules_x3_rules:
                raise ValueError("model.rules_x3 needs model.rules_x3_rules (filled from env.rules when the Config is read)")
            vec = torch.tensor(mj_py.rules_x3(cfg.rules_x3_rules, cfg.rules_x3_overrides)[:k], dtype=torch.float32)
            self.register_buffer("rules_x3_vec", vec, persistent=False)
            self.x_rules = mlp(k, d, d)
        self.cand_kan = bool(getattr(cfg, "cand_kan", False))
        if self.cand_kan:
            if not self.cand_v2 or dims.cand_x < CAND_X_KAN:
                raise ValueError(f"cand_kan needs cand_v2 and Dims.cand_x >= {CAND_X_KAN} (got {dims.cand_x})")
            self.kan_head = mlp(CAND_KAN, cfg.cand_hidden // 2, 1)
            nn.init.zeros_(self.kan_head[-1].weight)
            nn.init.zeros_(self.kan_head[-1].bias)
            self.register_buffer("kan_slot", torch.from_numpy(kan_tables(na)), persistent=False)

    def cand_logits(self, policy: torch.Tensor, cand_x: torch.Tensor | None = None, fever_x: torch.Tensor | None = None) -> torch.Tensor:
        """D-071：打牌の候補ごとの項（B, 325）。打牌でない行動は 0。cand_v2 なら D-083・D-084・D-087 の項も足す。
        広い卓（370）：足した牌 7 の打牌の候補は、候補か・シャンテン数・受け入れ・ツモった牌かを `fever_x` から、候補ごとの特徴を cand_x の末尾から読む
        （牌の番号 37〜43。同じ小さな MLP を使う）"""
        c0, h0 = self.dims.cand_offset, self.dims.hand_offset
        p = policy.float()
        cand = p[:, c0 : c0 + 37]
        sh = p[:, c0 + 37 : c0 + 74]
        uk = p[:, c0 + 74 : c0 + 111]
        drawn = p[:, h0 + NUM_KINDS + 3 : h0 + NUM_KINDS + 3 + 37]
        if self.wide:
            if fever_x is None:
                raise ValueError("a wide-table model needs fever_x (mj_py VecEnv on a fever table)")
            fx = fever_x.float()
            o_dr, o_dc = fever_x_offset("drawn"), fever_x_offset("discard_candidates")
            cand = torch.cat([cand, fx[:, o_dc : o_dc + 7]], 1)
            sh = torch.cat([sh, fx[:, o_dc + 7 : o_dc + 14]], 1)
            uk = torch.cat([uk, fx[:, o_dc + 14 : o_dc + 21]], 1)
            drawn = torch.cat([drawn, fx[:, o_dr : o_dr + 7]], 1)
        is_c = cand > 0.5
        best = torch.where(is_c, sh, torch.full_like(sh, 1e3)).min(dim=1, keepdim=True).values
        gap = torch.where(is_c, sh - best, torch.zeros_like(sh))
        count = p[:, h0 : h0 + NUM_KINDS][:, self.slot_kind]
        x = torch.stack([cand, sh, uk, gap, count, drawn], dim=-1)  # (B, 37, 6)。広い卓は (B, 44, 6)
        s = self.cand_slot
        zero = torch.zeros((), device=x.device)
        if not self.cand_v2:
            g = self.cand_head(x).squeeze(-1).float()  # (B, 37)
            return torch.where(s >= 0, g[:, s.clamp(min=0)], zero)
        if cand_x is None:
            raise ValueError("cand_v2 needs cand_x")
        cx = cand_x.float()
        b = cx.shape[0]
        per = cx[:, : 37 * CAND_PER_TILE].view(b, 37, CAND_PER_TILE)
        if self.wide:
            per = torch.cat([per, cx[:, CAND_X_KAN : CAND_X_KAN + 7 * CAND_PER_TILE].view(b, 7, CAND_PER_TILE)], 1)
        x = torch.cat([x, per], dim=-1)  # (B, 37, 17)。広い卓は (B, 44, 17)
        g = self.cand_head(x).squeeze(-1).float()
        r = self.riichi_head(x).squeeze(-1).float()
        out = torch.where(s >= 0, g[:, s.clamp(min=0)], zero)
        out = out + torch.where(self.is_reach & (s >= 0), r[:, s.clamp(min=0)], zero)
        o = 37 * CAND_PER_TILE
        pon_x = cx[:, o : o + CAND_CALL]
        pass_x = cx[:, o + CAND_CALL : o + 2 * CAND_CALL]
        pon_t = self.pon_head(pon_x).float() * pon_x[:, :1]  # (B, 1)。ポンできる判断だけ
        pass_t = self.pass_head(pass_x).float() * pass_x[:, :1]
        out = out + torch.where(self.is_pon, pon_t, zero) + torch.where(self.is_pass, pass_t, zero)
        if self.cand_kan:
            # D-101：北抜き・槓の候補ごとの項（できる候補だけ）
            q = 37 * CAND_PER_TILE + 2 * CAND_CALL
            kx = cx[:, q : q + CAND_KAN_SLOTS * CAND_KAN].view(b, CAND_KAN_SLOTS, CAND_KAN)
            if self.wide:
                # 北以外の抜きドラ 3（cand_x の末尾、足した牌の打牌の後ろ）
                o = CAND_X_KAN + 7 * CAND_PER_TILE
                kx = torch.cat([kx, cx[:, o : o + 3 * CAND_KAN].view(b, 3, CAND_KAN)], 1)
            kt = self.kan_head(kx).squeeze(-1).float() * kx[..., 0]
            ks = self.kan_slot
            out = out + torch.where(ks >= 0, kt[:, ks.clamp(min=0)], zero)
        return out

    def x_logits(self, x: dict[str, torch.Tensor], deal_in_kind: torch.Tensor | None = None) -> torch.Tensor:
        """OBS_V2：tile_x（打牌・立直の打牌の候補ごと）と act_x（枠ごと）の項（B, 325）。できない枠・候補でない牌は 0。
        OBS_V3：tile_x3 の行ごとの項を tile_ids3 の牌の番号で 37 種に置き（−1 の行は捨てる）、act_x3 は版 2 と同じ。
        call_terms_v3 なら、枠ごとの入力に §D.3 の (a)・(b)（`call_terms`。`deal_in_kind` は段 A の牌ごとの放銃の確率 (B, 34)、止めて使う）"""
        s = self.cand_slot
        if self.obs_v3:
            tx = x["tile_x3"].float()  # (B, R, P)
            ids = x["tile_ids3"].long()  # (B, R)。−1 は行がない
            ok = (ids >= 0).float()
            b = tx.shape[0]
            nt = self.num_tiles
            put = torch.where(ids >= 0, ids, torch.full_like(ids, nt))
            gr = self.x_tile(tx).squeeze(-1).float() * ok
            rr = self.x_tile_riichi(tx).squeeze(-1).float() * ok
            g = torch.zeros(b, nt + 1, device=tx.device).scatter(1, put, gr)[:, :nt]
            r = torch.zeros(b, nt + 1, device=tx.device).scatter(1, put, rr)[:, :nt]
            ax = x["act_x3"].float()
        else:
            tx = x["tile_x"].float()  # (B, 37, P)
            present = (tx.abs().sum(-1) > 0).float()
            g = self.x_tile(tx).squeeze(-1).float() * present
            r = self.x_tile_riichi(tx).squeeze(-1).float() * present
            ax = x["act_x"].float()
        zero = torch.zeros((), device=tx.device)
        out = torch.where(s >= 0, g[:, s.clamp(min=0)], zero)
        out = out + torch.where(self.is_reach & (s >= 0), r[:, s.clamp(min=0)], zero)
        # ax：(B, 12, Q)。各枠の先頭は「その枠がある」
        b = ax.shape[0]
        a_in = torch.cat([ax, self.x_slot_eye.unsqueeze(0).expand(b, -1, -1)], -1)
        if self.obs_v3 and self.call_terms_v3:
            if deal_in_kind is None:
                raise ValueError("call_terms_v3 needs deal_in_kind (stage A of predict_v2)")
            a_in = torch.cat([a_in, call_terms(ax, deal_in_kind.detach().float())], -1)
        z = self.x_act(a_in).squeeze(-1).float() * ax[..., 0]  # (B, 12)
        sl = self.x_act_slot
        out = out + torch.where(sl >= 0, z[:, sl.clamp(min=0)], zero)
        # 見送りは、和了できるときの枠と鳴けるときの枠の両方を足す（ない枠は 0）
        pass_t = (z[:, X_SLOT_PASS_WIN] + z[:, X_SLOT_PASS_CALL]).unsqueeze(-1)
        return out + torch.where(self.x_is_pass, pass_t, zero)

    def set_grad_checkpoint(self, on: bool) -> None:
        """D-138（`gpu.grad_checkpoint`）"""
        for layer in self.encoder.layers:
            layer.grad_checkpoint = on

    def trunk_parameters(self) -> list[nn.Parameter]:
        """共有の幹（埋め込み・状態トークン・Transformer・最後の LayerNorm）。頭（方策・価値・補助タスク）は含まない（D-061）"""
        mods = [*self.field_emb, self.pos_emb, self.state, self.encoder, self.norm]
        return [self.state_type, *(p for m in mods for p in m.parameters())]

    def trunk(self, policy: torch.Tensor, events: torch.Tensor, events_len: torch.Tensor, x: dict | None = None) -> torch.Tensor:
        """先頭トークンの出力 h（B, d）。events は (B, L, 6) の整数（-1 はパディング）。x は OBS_V2 の足した配列（obs_v2 のモデルだけ）"""
        y, _ = self._encode(policy, events, events_len, x)
        return self.norm(y[:, 0])

    def trunk_tokens(self, policy: torch.Tensor, events: torch.Tensor, events_len: torch.Tensor, x: dict | None = None):
        """幹の出力：先頭トークン h（B, d。trunk と同じ計算）、全部のトークン（最後の LayerNorm の後、B, L+1, d）、パディングの印（B, L+1）。
        D-151 の相手ごとの注意が使う"""
        y, pad = self._encode(policy, events, events_len, x)
        return self.norm(y[:, 0]), self.norm(y), pad

    def _encode(self, policy: torch.Tensor, events: torch.Tensor, events_len: torch.Tensor, xs: dict | None = None):
        b, length, _ = events.shape
        ev = events.long() + 1
        x = self.pos_emb(ev[..., 5].clamp(0, self.dims.max_events))
        for i, emb in enumerate(self.field_emb):
            x = x + emb(ev[..., i].clamp(0, emb.num_embeddings - 1))
        st = self.state(policy) + self.state_type
        if self.x_fever is not None:
            if xs is None or "fever_x" not in xs:
                raise ValueError("model.fever_x needs fever_x (mj_py VecEnv on a fever table)")
            st = st + self.x_fever(xs["fever_x"].float())
        if self.x_fever_opp is not None:
            if xs is None or "fever_opp" not in xs:
                raise ValueError("model.fever_opp needs fever_opp (mj_py VecEnv(..., fever_opp=True) on a fever table)")
            st = st + self.x_fever_opp(xs["fever_opp"].float())
        if self.x_rules is not None:
            st = st + self.x_rules(self.rules_x3_vec).unsqueeze(0)
        if self.obs_v2 or self.obs_v3:
            if xs is None:
                raise ValueError("obs_v2/obs_v3 needs the obs_x arrays (mj_py VecEnv(obs_x=True / 3))")
            st = st + self.x_state(xs["state_x3" if self.obs_v3 else "state_x"].float())
            x = x + self.x_event(xs["events_x"][:, :length].long().clamp(0, X_EVENT_VALUES - 1))
        s = st.unsqueeze(1)
        x = torch.cat([s, x], dim=1)
        ar = torch.arange(length + 1, device=events.device)
        pad = ar.unsqueeze(0) > events_len.unsqueeze(1)  # 先頭（状態トークン）は常に有効
        return self.encoder(x, src_key_padding_mask=pad), pad

    def forward(
        self,
        policy: torch.Tensor,
        events: torch.Tensor,
        events_len: torch.Tensor,
        mask: torch.Tensor,
        critic: torch.Tensor | None,
        cand_x: torch.Tensor | None = None,
        cand_waits: torch.Tensor | None = None,
        opp_facts: torch.Tensor | None = None,
        table_facts: torch.Tensor | None = None,
        opp_facts_ext: torch.Tensor | None = None,
        obs_x: dict | None = None,
    ) -> Output:
        if self.policy_keep is not None:
            # 項目を足す前に学習したモデル：足した項目の次元を外す（adapt_policy）
            policy = policy[:, self.policy_keep]
        if self.predict2 is not None:
            h, y, pad = self.trunk_tokens(policy, events, events_len, obs_x)
        else:
            h, y, pad = self.trunk(policy, events, events_len, obs_x), None, None
        h = h.float()
        logits = self.policy_head(h).float()
        if self.cand_head is not None:
            logits = logits + self.cand_logits(policy, cand_x, obs_x.get("fever_x") if obs_x else None)
        # §D.3（call_terms_v3）の枠の項は段 A の p が要るので、予測の頭の後で足す
        late_x = self.obs_v3 and self.call_terms_v3
        if (self.obs_v2 or self.obs_v3) and not late_x:
            logits = logits + self.x_logits(obs_x)
        pred = None
        if self.predict is not None:
            pred = self.predict_terms(h, policy, mask, cand_x, cand_waits)
            logits = logits.index_put((pred["rows"], pred["acts"]), pred["term"], accumulate=True)
        elif self.predict2 is not None:
            if self.predict2.fact_width > opp_facts.shape[-1]:
                # 2026-12-10：足した事実（通った牌・役牌の副露）を読むモデル（opp_fact_width = 76）
                if opp_facts_ext is None:
                    raise ValueError("this model reads opp_facts_ext (mj-py 2026-12-10)")
                opp_facts = torch.cat([opp_facts, opp_facts_ext.to(opp_facts.dtype)], -1)
            pred = self.predict_terms_v2(h, y, pad, policy, mask, cand_x, cand_waits, opp_facts, table_facts)
            logits = logits.index_put((pred["rows"], pred["acts"]), pred["term"], accumulate=True)
        if late_x:
            logits = logits + self.x_logits(obs_x, pred["a"]["deal_in_kind"])
        logits = logits.masked_fill(~mask, -1e9)
        b = h.shape[0]
        if critic is None:
            value = torch.zeros(b, device=h.device)
        else:
            value = self.value_head(torch.cat([h, self.critic_in(critic)], dim=-1)).squeeze(-1).float()
        hand = self.hand_head(h).view(b, 3, NUM_KINDS, 5)
        if self.predict2 is not None:
            # D-151：読みは段 A の相手ごとの理解から（今までの補助タスクの頭は使わない）。同じ読み方で読めるよう、ロジットの形でも出す
            a = pred["a"]
            return Output(logits=logits, value=value, hand=hand, shanten=torch.log(a["shanten"].clamp(min=1e-12)), tenpai=_logit(a["tenpai"]),
                          waits=_logit(a["waits"]), pred=pred, hand_exp=a["hand_exp"])
        return Output(
            logits=logits,
            value=value,
            hand=hand,
            shanten=self.shanten_head(h).view(b, 3, SHANTEN_CLASSES),
            tenpai=self.tenpai_head(h),
            waits=self.waits_head(h).view(b, 3, NUM_KINDS),
            pred=pred,
            hand_exp=(torch.softmax(hand.float(), -1) * torch.arange(5, device=h.device).float()).sum(-1),
        )

    def predict_terms_v2(self, h, y, pad, policy, mask, cand_x, cand_waits, opp_facts, table_facts) -> dict:
        """D-151：案 1 の段 A・段 B と方策の項（予測は止めた値で方策の項の入力にする。入り口は 0 で始める）"""
        from .predict import POLICY_TILES_VISIBLE

        if opp_facts is None or table_facts is None:
            raise ValueError("predict_v2 needs opp_facts and table_facts (mj-py D-151)")
        rows, acts = mask.nonzero(as_tuple=True)
        vis = policy[:, POLICY_TILES_VISIBLE : POLICY_TILES_VISIBLE + NUM_KINDS].float()
        unseen = (4.0 - torch.round(vis * 4.0)).clamp(min=0)
        a = self.predict2.stage_a(h, y, pad, opp_facts, unseen)
        bb = self.predict2.stage_b(h, a, cand_x, table_facts, rows, acts, self.discard_kind_t, self.cf_index_t)
        slot = self.wait_slot[acts]
        if cand_waits is not None:
            w = cand_waits[rows, slot.clamp(min=0)]
            bits = wait_bits(w) * (slot >= 0).float().unsqueeze(-1)
        else:
            bits = torch.zeros(len(rows), NUM_KINDS, device=h.device)
        w_wall = (bits * a["wall"][rows]).sum(-1) / 12.0
        w_vis = (bits * unseen[rows]).sum(-1) / 12.0
        x = torch.cat([bb["deal_in_prob"].unsqueeze(-1), bb["winner_prob"], bb["delta_log"], w_wall.unsqueeze(-1), w_vis.unsqueeze(-1)], -1).detach()
        term = self.pred_policy2(x).squeeze(-1).float()
        return {"rows": rows, "acts": acts, "a": a, "b": bb, "term": term, "wait_wall": w_wall, "wait_visible": w_vis, "h": h, "v2": True,
                "delta_scale": self.predict2.delta_scale,
                "unseen": unseen, **({"act_tile37": self.act_tile37} if "han_step" in bb else {})}

    def predict_terms(self, h, policy, mask, cand_x, cand_waits) -> dict:
        """D-100・D-105：合法な候補ごとに段 B の予測を出し、方策の項を作る（予測は止めた勾配で方策の項の入力にする）"""
        from .predict import POLICY_TILES_VISIBLE

        rows, acts = mask.nonzero(as_tuple=True)
        a = self.predict.stage_a(self, h)
        bb = self.predict.stage_b(h, a, cand_x, rows, acts)
        n = self.predict.n
        # D-105：見えていない枚数（見えている牌から）と、山に残っていそうな枚数（見えていない枚数 − 段 A の他家の手の期待値）
        vis = policy[:, POLICY_TILES_VISIBLE : POLICY_TILES_VISIBLE + NUM_KINDS].float()
        unseen = (4.0 - torch.round(vis * 4.0)).clamp(min=0)
        wall = (unseen - a["hand_exp"][:, : n - 1].sum(1)).clamp(min=0)
        slot = self.wait_slot[acts]
        if cand_waits is not None:
            w = cand_waits[rows, slot.clamp(min=0)]
            bits = wait_bits(w) * (slot >= 0).float().unsqueeze(-1)
        else:
            bits = torch.zeros(len(rows), NUM_KINDS, device=h.device)
        w_wall = (bits * wall[rows]).sum(-1) / 12.0
        w_vis = (bits * unseen[rows]).sum(-1) / 12.0
        x = torch.cat([torch.sigmoid(bb["deal_in"]).unsqueeze(-1), torch.softmax(bb["winner"], -1), bb["delta_log"],
                       w_wall.unsqueeze(-1), w_vis.unsqueeze(-1)], -1).detach()
        term = self.pred_policy(x).squeeze(-1).float()
        return {"rows": rows, "acts": acts, "a": a, "b": bb, "term": term, "wait_wall": w_wall, "wait_visible": w_vis, "h": h,
                "delta_scale": float(getattr(self, "delta_scale", 10000.0))}


def _logit(p: torch.Tensor) -> torch.Tensor:
    p = p.clamp(1e-7, 1 - 1e-7)
    return torch.log(p) - torch.log1p(-p)


CAND_FEATURES = 6
# mj-features の cand_x（obs::CAND_PER_TILE・CAND_CALL・CAND_X と同じ値。mj_py の cand_x_dim で確かめる）
CAND_PER_TILE = 11
CAND_CALL = 5
CAND_X = 37 * CAND_PER_TILE + 2 * CAND_CALL
# D-101（obs::CAND_KAN・CAND_KAN_SLOTS）：北抜き 1・大明槓 1・暗槓 34・加槓 34 の候補ごとに 6
CAND_KAN = 6
CAND_KAN_SLOTS = 2 + 34 + 34
CAND_X_KAN = CAND_X + CAND_KAN_SLOTS * CAND_KAN
# OBS_V2（mj-features の obs::x と同じ値。mj_py の obs_x_dims で確かめる）
X_KEYS = ("state_x", "events_x", "tile_x", "act_x")
# OBS_V3（mj-py の obs_x=3 が返す配列。events_x は版 2 と同じ配列）
X3_KEYS = ("state_x3", "events_x", "tile_ids3", "tile_x3", "act_x3")
# act_x・act_x3 の枠の数（チーのない卓。広い卓の枠はまだ読まない）
X_ACT_SLOTS = 12
# 広い卓の act_x の枠の数（mj-features obs::x の ACT_X_SLOTS_WIDE）
X_ACT_SLOTS_WIDE = 18
# act_x3 の枠ごとの欄：版 2 の 14、§D.3 の切れる牌の印 34・形を保つ牌の印 34・待ちの残り 1（mj-features obs/x3.rs）
X_ACT_X3_MARKS = 14
CALL_TERMS = 2


def call_terms(ax: torch.Tensor, deal_in_kind: torch.Tensor) -> torch.Tensor:
    """OBS_V3_DESIGN §D.3：枠ごとの (a) 切れる牌の印の中の p の最小・(b) 形を保つ牌の印の p（(B, 枠, 2)）。印が全部 0 なら 0。
    ax は act_x3 (B, 枠, Q)、deal_in_kind は牌ごとの放銃の確率 (B, 34)（呼ぶ側で止める）"""
    cut = ax[..., X_ACT_X3_MARKS : X_ACT_X3_MARKS + NUM_KINDS] > 0.5
    keep = ax[..., X_ACT_X3_MARKS + NUM_KINDS : X_ACT_X3_MARKS + 2 * NUM_KINDS].float()
    p = deal_in_kind.unsqueeze(1).expand_as(keep)
    a = torch.where(cut, p, torch.full_like(p, 2.0)).min(-1).values
    a = torch.where(cut.any(-1), a, torch.zeros_like(a))
    b = (keep * p).sum(-1)
    return torch.stack([a, b], -1)
X_EVENT_VALUES = 4  # 手から出した赤の枚数 0〜3
X_SLOT_PASS_WIN = 2
X_SLOT_PASS_CALL = 3


def obs_ver_of(o) -> int:
    """設定（Config・ModelCfg）かモデル（MjModel）が読む観測の足した配列の版：0（なし）・2（OBS_V2）・3（OBS_V3）"""
    for x in (o, getattr(o, "model", None)):
        if x is None:
            continue
        if bool(getattr(x, "obs_v3", False)):
            return 3
        if bool(getattr(x, "obs_v2", False)):
            return 2
    return 0


def obs_x_of(cfg):
    """この設定のモデルが読む足した配列の、VecEnv の obs_x の値（OBS_V2 は True、OBS_V3 は 3、なしは False）"""
    v = obs_ver_of(cfg)
    return 3 if v == 3 else v == 2


def x_env_kw(*objs) -> dict:
    """VecEnv に渡す引数：設定（Config）かモデル（MjModel）のどれかが OBS_V2 の足した配列を読むなら {"obs_x": True}、OBS_V3 なら {"obs_x": 3}、
    ほかは {}（今のモデルだけのときは今までと同じ呼び方。足した配列は今のモデルには渡らない）。
    版 2 と版 3 のモデルが同じ卓に座る形（obs_x_seats が要る）はまだ作っていない"""
    vers = {obs_ver_of(o) for o in objs if o is not None} - {0}
    if vers == {2, 3}:
        raise NotImplementedError("OBS_V2 and OBS_V3 models on the same VecEnv need obs_x_seats (not wired yet)")
    out: dict = {}
    if 3 in vers:
        out["obs_x"] = 3
    elif 2 in vers:
        out["obs_x"] = True
    # Q-学習-5：設定（Config の model）かモデルが fever_opp を読むなら、mj-py に fever_opp を返させる（ほかの席の今の版のモデルは読まない）
    if any(bool(getattr(x, "fever_opp", False)) for o in objs if o is not None for x in (o, getattr(o, "model", None)) if x is not None):
        out["fever_opp"] = True
    # CURRICULUM_V2 §5：設定（Config）が 3 着確定の和了を外す（env.skip_win）なら、mj-py に印を作らせ、RuleBot の席もその和了をしない
    if any(getattr(getattr(o, "env", None), "skip_win", False) for o in objs if o is not None):
        out["skip_win"] = True
    return out


NUM_ACTIONS_WIDE = 370
# 広い卓（フィーバー）の act_x の枠（mj-features obs::x の slot::PON_NEW・NUKI_NEW）
X_SLOT_PON_NEW, X_SLOT_NUKI_NEW = 12, 15


def action_names_for(n: int = NUM_ACTIONS) -> list[str]:
    """行動の番号 → 名前。325（ふつうのルール）か 370（広い卓。0〜324 は 325 のものと同じ。CURRICULUM_V2 §17.2）"""
    import mj_py

    if n == NUM_ACTIONS:
        return list(mj_py.action_names())
    if n == NUM_ACTIONS_WIDE:
        return list(mj_py.wide_action_names())
    raise ValueError(f"num_actions {n}")


@functools.lru_cache(maxsize=None)
def fever_x_offset(name: str) -> int:
    """`fever_x` の区画の始まり（mj_py.fever_x_sections の並び）"""
    import mj_py

    o = 0
    for n, w in mj_py.fever_x_sections():
        if n == name:
            return o
        o += w
    raise KeyError(name)


def tile_names_for(n: int = NUM_ACTIONS) -> tuple[str, ...]:
    """牌の番号 → 名前（37、広い卓は 44：足した牌 7m 赤・虹、7p 赤・虹、7s 赤・虹、白ポッチ）"""
    import mj_py

    from .stats import TILE_NAMES

    return TILE_NAMES if n == NUM_ACTIONS else (*TILE_NAMES, *mj_py.wide_new_tile_names())


def num_tiles_for(n: int = NUM_ACTIONS) -> int:
    return len(tile_names_for(n))


def act_x_tables(n: int = NUM_ACTIONS):
    """行動の番号 → act_x の枠（ロン 0・ツモ 1・ポン 4〜6〔手から出す赤の数〕・大明槓 7・暗槓 8・加槓 9・北抜き 10・九種九牌 11。ほかは -1）と、
    見送り（pass）か（見送りは和了できるときの枠 2 と鳴けるときの枠 3 の両方を足す）。
    広い卓（n ＝ 370）：足した牌のポンは 12〜14（赤 7 が 2 枚・赤 7 と虹 7・白ポッチと白）、北以外の抜きドラは 15〜17（1m・フィ萬・バ萬）"""
    import numpy as np

    names = action_names_for(n)
    new = set(tile_names_for(n)[37:])
    slot = np.full(len(names), -1, np.int64)
    fixed = {"ron": 0, "tsumo": 1, "daiminkan": 7, "ankan": 8, "kakan": 9, "kyushu": 11}
    nuki_new = {"1m": 0, "Fm": 1, "Bm": 2}
    for a, nm in enumerate(names):
        p = nm.split(":")
        if p[0] in fixed:
            slot[a] = fixed[p[0]]
        elif p[0] == "kita":
            slot[a] = 10 if len(p) == 1 else X_SLOT_NUKI_NEW + nuki_new[p[1]]
        elif p[0] == "pon":
            ts = p[1].split(",")
            if any(t in new for t in ts):
                # 赤 7 が 2 枚 0、赤 7 と虹 7 1、白ポッチと白 2
                slot[a] = X_SLOT_PON_NEW + (2 if ts[0] == "Pp" else int(ts[0] != ts[1]))
            else:
                slot[a] = 4 + sum(t.endswith("r") for t in ts)
    return slot, np.array([nm == "pass" for nm in names])


def kan_tables(n: int = NUM_ACTIONS):
    """行動の番号 → 北抜き・槓の候補の位置（北抜き 0、大明槓 1、暗槓 2 ＋ 牌の種類、加槓 36 ＋ 牌の種類。ほかは -1）。
    広い卓（n ＝ 370）：北以外の抜きドラは 70〜72（1m・フィ萬・バ萬。cand_x の末尾の 3 × 6）、足した牌の加槓はその牌の種類の加槓"""
    import numpy as np

    slot_tile, kind = cand_tables(n)
    idx = {t: i for i, t in enumerate(tile_names_for(n))}
    names = action_names_for(n)
    nuki_new = {"1m": 0, "Fm": 1, "Bm": 2}
    out = np.full(len(names), -1, np.int64)
    for a, nm in enumerate(names):
        p = nm.split(":")
        if p[0] == "kita":
            out[a] = 0 if len(p) == 1 else CAND_KAN_SLOTS + nuki_new[p[1]]
        elif p[0] == "daiminkan":
            out[a] = 1
        elif p[0] == "ankan":
            out[a] = 2 + int(kind[idx[p[1]]])
        elif p[0] == "kakan":
            out[a] = 2 + 34 + int(kind[idx[p[1]]])
    return out


def call_tables(n: int = NUM_ACTIONS):
    """行動の番号 → 立直の打牌か・ポンか・見送り（pass）か"""
    import numpy as np

    names = np.array(action_names_for(n))
    kinds = np.array([x.split(":")[0] for x in names])
    return kinds == "reach", kinds == "pon", names == "pass"


def tile_kind_of(name: str) -> int:
    """牌の名前 → 牌の種類（0〜33）。足した牌（7mr・7mn・…・Pp）はその種類（7m・7p・7s・白）"""
    honors = ("E", "S", "W", "N", "P", "F", "C")
    if name in honors:
        return 27 + honors.index(name)
    if name == "Pp":
        return 31
    return {"m": 0, "p": 9, "s": 18}[name[1]] + int(name[0]) - 1


def cand_tables(n: int = NUM_ACTIONS):
    """行動の番号 → 打牌する牌の番号（0〜36、広い卓は 0〜43。打牌・立直の打牌のほかは -1）と、牌の番号 → 牌の種類（0〜33）"""
    import numpy as np

    tiles = tile_names_for(n)
    idx = {t: i for i, t in enumerate(tiles)}
    names = action_names_for(n)
    slot = np.full(len(names), -1, np.int64)
    for a, nm in enumerate(names):
        p = nm.split(":")
        if p[0] in ("dahai", "reach"):
            slot[a] = idx[p[1]]
    kind = np.array([tile_kind_of(t) for t in tiles])
    return slot, kind


# 後から足したルールの項目（足す前に学習したモデルでは、この項目の次元を外して動かす）。古い順
def upgrade_state_dict(sd: dict) -> dict:
    """古い版のモデルの重みを今の形に合わせる。D-116 より前（s1a5）の予測の頭は結果の予測も b を通していたので、b_out に b の写しを入れる
    （予測は前と同じになる）"""
    if any(k.startswith("predict.b.") for k in sd) and not any(k.startswith("predict.b_out.") for k in sd):
        sd = dict(sd)
        for k in [k for k in sd if k.startswith("predict.b.")]:
            sd["predict.b_out." + k[len("predict.b."):]] = sd[k].clone()
    return sd


ADDED_RULE_KEYS = ("dora.ippatsu_on_chankan",)


def wait_bits(w: torch.Tensor) -> torch.Tensor:
    """待ちのビット列（牌の種類 0〜33 のビット、非負）を (…, 34) の 0/1 にする。ONNX の書き出し（G2）で通るよう、ビットのシフトではなく
    2 のべき乗での整数の割り算と 2 の余りで取り出す（非負の整数では同じ値）。
    2026-12-10：34 ビットのまま割ると ONNX Runtime では float32 を通るらしく、大きな値（字牌を含む待ち）で下のビットが崩れた
    （s3/u50 の書き出しの確かめで見つけた）。17 ビットずつ（float32 で正確な範囲）に分けてから取り出す。PyTorch の値は前と同じ"""
    half = 1 << (NUM_KINDS // 2)
    lo = torch.remainder(w, half)
    hi = torch.div(w - lo, half, rounding_mode="trunc")
    pow2 = torch.pow(torch.full((NUM_KINDS // 2,), 2, dtype=w.dtype, device=w.device), torch.arange(NUM_KINDS // 2, device=w.device, dtype=w.dtype))
    bits = lambda x: torch.remainder(torch.div(x.unsqueeze(-1), pow2, rounding_mode="trunc"), 2)  # noqa: E731
    return torch.cat([bits(lo), bits(hi)], -1).float()


def adapt_policy(model: "MjModel", env) -> None:
    """モデルの方策の入力の次元が今の観測より小さければ、後から足したルールの項目の次元を外すようにする（D-090 の項目など）。
    `rules` 区画より前の区画は変わっていないことを前提にする（項目は `rules` 区画にだけ足される）"""
    import mj_py

    want = model.dims.policy
    have = env.policy_dim
    if want == have:
        return
    off = {n: (o, d) for n, o, d in env.policy_layout}
    r0, rn = off["rules"]
    keys = mj_py.rule_feature_keys()
    assert len(keys) == rn, (len(keys), rn)
    drop: list[int] = []
    for k in reversed(ADDED_RULE_KEYS):
        if have - len(drop) == want:
            break
        drop += [r0 + i for i, x in enumerate(keys) if x == k]
    if have - len(drop) != want:
        raise ValueError(f"model policy dim {want} does not match env {have} after dropping {ADDED_RULE_KEYS}")
    keep = [i for i in range(have) if i not in set(drop)]
    model.policy_keep = torch.tensor(keep, device=next(model.parameters()).device)


def dims_of(env) -> Dims:
    """mj-py の VecEnv から Dims（方策の入力の区画の位置を含む）"""
    off = {n: o for n, o, _ in env.policy_layout}
    # OBS_V2 の大きさは定数（obs_x でない環境でも同じ値）。obs_v2 でないモデルは使わない。古い mj-py にはない（0 のまま）
    xd = getattr(env, "obs_x_dims", None)
    x3 = getattr(env, "obs_x3_dims", None)
    return Dims(
        policy=env.policy_dim, critic=env.critic_dim, max_events=env.max_events,
        cand_offset=off["discard_candidates"], hand_offset=off["hand"], cand_x=env.cand_x_dim,
        num_actions=getattr(env, "num_actions", NUM_ACTIONS),
        **({"state_x": xd[0], "tile_x_tiles": xd[1], "tile_x_per": xd[2], "act_x_slots": xd[3], "act_x_per": xd[4]} if xd else {}),
        **({"state_x3": x3[0], "tile_x3_rows": x3[1], "tile_x3_per": x3[2], "act_x3_slots": x3[3], "act_x3_per": x3[4]} if x3 else {}),
    )


def num_params(m: nn.Module) -> int:
    return sum(p.numel() for p in m.parameters())


def aux_losses(out: Output, aux: torch.Tensor, seats: int) -> dict[str, torch.Tensor]:
    """補助タスクの損失（いない席は除く。三麻は相対の席 1・2 だけ）"""
    b = aux.shape[0]
    hand = aux[:, AUX_HAND].view(b, 3, NUM_KINDS).long().clamp(0, 4)
    shanten = (aux[:, AUX_SHANTEN].long() + 1).clamp(0, SHANTEN_CLASSES - 1)
    tenpai = aux[:, AUX_TENPAI]
    waits = aux[:, AUX_WAITS].view(b, 3, NUM_KINDS)
    k = seats - 1
    return {
        "opp_hand": F.cross_entropy(out.hand[:, :k].reshape(-1, 5), hand[:, :k].reshape(-1)),
        "opp_shanten": F.cross_entropy(out.shanten[:, :k].reshape(-1, SHANTEN_CLASSES), shanten[:, :k].reshape(-1)),
        "opp_tenpai": F.binary_cross_entropy_with_logits(out.tenpai[:, :k], tenpai[:, :k]),
        "opp_waits": F.binary_cross_entropy_with_logits(out.waits[:, :k], waits[:, :k]),
    }
