//! 観測（`docs/spec/OBSERVATION.md`、D-042・D-043）。
//!
//! 観測を作る実装はここだけ（D-043）。学習（mj-py）・対戦サーバー・FE（WASM）はすべてこれを呼ぶ。
//!
//! - **方策の入力**（[`Observation::policy`]・[`Observation::events`]）は、局のイベント列から作った
//!   **席視点のイベント列**（[`seat_view`]。他家のツモ・他家の配牌・牌山・裏ドラを含まない）だけから作る
//! - **価値関数だけの入力**（[`Observation::critic`]）は全情報のイベント列から作る（学習時だけ使う）
//! - 同じ入力からは常に同じ観測になる（乱数・時刻・ハッシュの順序に依らない）

use crate::wide::{is_wide, new_tile_slot, wide_legal_mask, wide_tile_index};
use crate::{NUM_ACTIONS, NUM_TILES, legal_mask, tile_index};
use mj_core::action::Action;
use mj_core::agari::Forms;
use mj_core::catalog::{CATALOG, Item, Kind};
use mj_core::event::Event;
use mj_core::kyoku::{FeverSeen, KanAct, SeatExt, SeatView};
use mj_core::rules::{
    AnkanVisibility, GameLength, NorthAsMeld, RonOnKitaHands, Rules, Scoring, WallLayout, lookup,
    rules_to_table,
};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{KindCounts, NUM_KINDS, Tile, TileKind, Variant};
use mj_core::wall::{dora_kinds_from_indicator, tile_multiset};
use mj_core::wall_layout::{FlippedTiles, WallTracker};
use mj_core::yaku::{OpenKind, OpenSet};

mod fever;
mod rules_x3;
mod x;
mod x3;
pub use fever::{FEVER_OPP, FEVER_OPP_SECTIONS, FEVER_X, FEVER_X_SECTIONS};
pub use rules_x3::{
    RULES_EXT_COLUMNS, RULES_EXT_POINTS_DIV, RULES_EXT_START, RULES_INT_DIV, RULES_V1_POINTS_DIV,
    RULES_X3_CLIP, rules_ext_catalog_columns, rules_x3, rules_x3_keys, rules_x3_len,
    rules_x3_unclipped,
};
pub use x::TILE_HEAD;
pub use x::{
    ACT_X, ACT_X_PER, ACT_X_SLOTS, ACT_X_SLOTS_WIDE, ObservationX, STATE_X, TILE_X, TILE_X_PER,
    TILE_X_PER_WIDE,
};
pub use x3::{
    ACT_X3_PER, CALL3, EST3, FACTS3, ObservationX3, REV3, STATE_X3, STATE_X3_WIDE, TILE_X3_PER,
    TILE_X3_PER_WIDE, TILE_X3_ROWS, URA3, YAKU3,
};

const NORTH: usize = 30;
const UNKNOWN_TILE: i16 = 37;
const NO_TILE: i16 = 38;

/// イベント列の1つ（トークン）の欄の数：[種類, 席（自分から見た相対 0〜3）, 牌（0〜36、37 = 見えない、38 = なし）,
/// 付加1, 付加2, 位置（局の中の順番 0〜）]。広い卓（[`crate::wide`]）だけ、牌 39〜45 ＝ 足した牌（牌の番号 37〜43 ＋ 2）、
/// 立直の 2 つの行の付加1 ＝ フィーバーの印（なし 0・フィーバー 1・ダブル 2）
pub const EVENT_FIELDS: usize = 6;

/// イベント列の長さの上限（D-045：1局 192 件）
pub const MAX_EVENTS: usize = 192;

/// イベントの種類（トークンの 0 欄）
pub mod ev {
    pub const DORA: i16 = 1;
    pub const DRAW: i16 = 2;
    pub const DISCARD: i16 = 3;
    pub const REACH: i16 = 4;
    pub const REACH_ACCEPTED: i16 = 5;
    pub const CHI: i16 = 6;
    pub const PON: i16 = 7;
    pub const DAIMINKAN: i16 = 8;
    pub const ANKAN: i16 = 9;
    pub const KAKAN: i16 = 10;
    pub const KITA: i16 = 11;
}

/// 報酬設定の特徴（REWARD_CONFIG §5）：順位点（正規化、4人分）、持ち点の係数（正規化）、基準点
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RewardInput {
    pub rank_points: [f32; 4],
    pub score_coef: f32,
    /// 基準点（点）。係数 0 なら使わない
    pub score_base: i32,
}

impl Default for RewardInput {
    fn default() -> Self {
        Self {
            rank_points: [0.0; 4],
            score_coef: 0.0,
            score_base: 0,
        }
    }
}

/// 席視点のイベント（LOG_FORMAT §5 の席視点版と同じ範囲）
#[derive(Debug, Clone, PartialEq)]
pub enum ViewEvent {
    Start {
        bakaze: TileKind,
        kyoku: u8,
        honba: u32,
        kyotaku: u32,
        oya: u8,
        scores: Vec<i32>,
        dora_indicator: Tile,
        own_tehai: Vec<Tile>,
    },
    /// 他家のツモは牌が見えない（`None`）
    Draw {
        actor: u8,
        tile: Option<Tile>,
        rinshan: bool,
    },
    Discard {
        actor: u8,
        tile: Tile,
        tsumogiri: bool,
    },
    Reach {
        actor: u8,
        /// フィーバーリーチの宣言の印（牌譜の `reach.fever`。`Some(ダブルか)`）
        fever: Option<bool>,
    },
    ReachAccepted {
        actor: u8,
        scores: Vec<i32>,
        kyotaku: u32,
        /// この立直でフィーバーに入ったら `Some(ダブルか)`（牌譜の `reach_accepted.fever`）
        fever: Option<bool>,
    },
    /// フィーバーの人の和了（`hora.continues = true`。この後も局が続く）。持ち点・裏ドラ表示牌・アリスでめくった牌は全員に見える。
    /// トークンにはしない
    FeverWin {
        scores: Vec<i32>,
        /// 見せた裏ドラ表示牌の全部（前の和了で見せた分も入る）
        ura: Vec<Tile>,
        /// アリスでめくった牌（めくった順）
        flipped: Vec<Tile>,
    },
    Call {
        kind: i16,
        actor: u8,
        target: u8,
        tile: Tile,
        consumed: Vec<Tile>,
    },
    /// 暗槓：公開しないルール（`log_visibility.ankan = closed`）では他家の暗槓の牌は見えない
    Ankan {
        actor: u8,
        consumed: Option<Vec<Tile>>,
    },
    Kakan {
        actor: u8,
        tile: Tile,
    },
    Kita {
        actor: u8,
        tile: Tile,
        /// 牌譜の `kita.fever`（立直の後の抜きでフィーバーに入る・ダブルに上がる。`Some(ダブルか)`）。フィーバーのないルールではいつも None
        fever: Option<bool>,
    },
    Dora {
        indicator: Tile,
    },
}

/// 局の全情報のイベント列 → 席 `seat` の視点のイベント列。隠れた情報はここで落とす（方策の入力はこれだけから作る）
pub fn seat_view(rules: &Rules, events: &[Event], seat: u8) -> Vec<ViewEvent> {
    let mut out = Vec::new();
    for e in events {
        let v = match e {
            Event::KyokuStart(s) => ViewEvent::Start {
                bakaze: s.bakaze.kind(),
                kyoku: s.kyoku,
                honba: s.honba,
                kyotaku: s.kyotaku,
                oya: s.oya,
                scores: s.scores.clone(),
                dora_indicator: s.dora_indicator,
                own_tehai: s.tehais[usize::from(seat)].clone(),
            },
            Event::Tsumo {
                actor,
                pai,
                rinshan,
            } => ViewEvent::Draw {
                actor: *actor,
                tile: (*actor == seat).then_some(*pai),
                rinshan: *rinshan,
            },
            Event::Dahai {
                actor,
                pai,
                tsumogiri,
            } => ViewEvent::Discard {
                actor: *actor,
                tile: *pai,
                tsumogiri: *tsumogiri,
            },
            Event::Reach { actor, fever } => ViewEvent::Reach {
                actor: *actor,
                fever: *fever,
            },
            Event::ReachAccepted {
                actor,
                scores,
                kyotaku,
                fever,
            } => ViewEvent::ReachAccepted {
                actor: *actor,
                scores: scores.clone(),
                kyotaku: *kyotaku,
                fever: *fever,
            },
            Event::Chi {
                actor,
                target,
                pai,
                consumed,
            } => call(ev::CHI, *actor, *target, *pai, consumed),
            Event::Pon {
                actor,
                target,
                pai,
                consumed,
            } => call(ev::PON, *actor, *target, *pai, consumed),
            Event::Daiminkan {
                actor,
                target,
                pai,
                consumed,
            } => call(ev::DAIMINKAN, *actor, *target, *pai, consumed),
            Event::Ankan {
                actor, consumed, ..
            } => ViewEvent::Ankan {
                actor: *actor,
                consumed: (*actor == seat || rules.log_visibility.ankan == AnkanVisibility::Open)
                    .then(|| consumed.clone()),
            },
            Event::Kakan { actor, pai, .. } => ViewEvent::Kakan {
                actor: *actor,
                tile: *pai,
            },
            Event::Kita {
                actor, pai, fever, ..
            } => ViewEvent::Kita {
                actor: *actor,
                tile: *pai,
                fever: *fever,
            },
            Event::Dora { dora_indicator } => ViewEvent::Dora {
                indicator: *dora_indicator,
            },
            Event::Hora(h) if h.continues == Some(true) => ViewEvent::FeverWin {
                scores: h.scores.clone(),
                ura: h.ura_indicators.clone(),
                flipped: h.alice_flipped.clone().unwrap_or_default(),
            },
            // ほかの和了・流局・局の終わりは判断ポイントの後にしか来ない
            Event::Hora(_) | Event::Ryukyoku(_) | Event::KyokuEnd(_) => continue,
            // スピードアップモードの予告牌（`speed.enabled` の卓だけ。学んだ AI を外す卓なので観測に入れない：NOT_OBSERVED）
            Event::Yokoku { .. } => continue,
        };
        out.push(v);
    }
    out
}

fn call(kind: i16, actor: u8, target: u8, tile: Tile, consumed: &[Tile]) -> ViewEvent {
    ViewEvent::Call {
        kind,
        actor,
        target,
        tile,
        consumed: consumed.to_vec(),
    }
}

/// 観測1つ
#[derive(Debug, Clone, PartialEq)]
pub struct Observation {
    /// 方策の入力（固定長の数値。区画の並びは [`Layout`]）
    pub policy: Vec<f32>,
    /// イベント列（局の始めから。トークンの欄は [`EVENT_FIELDS`]）
    pub events: Vec<[i16; EVENT_FIELDS]>,
    /// 合法手マスク（325。広い卓は 370）
    pub mask: Vec<bool>,
    /// 価値関数だけの入力（隠れた情報。学習時だけ使う）
    pub critic: Vec<f32>,
    /// 自分のシャンテン数（`policy` の `self` 区画の先頭と同じ値。自分の手牌と見えている牌だけから。
    /// ツモ後の14枚形は14枚のまま数える。報酬のポテンシャル Φ = −シャンテン数 に使う。RL_TRAINING §2.3）
    pub shanten: i8,
    /// 補助タスクのラベル（隠れた情報。学習の損失だけに使い、方策・価値の入力にしない。並びは [`AUX_SECTIONS`]）
    pub aux: Vec<f32>,
    /// 打牌・ポン・見送りの候補ごとの特徴（D-083・D-084・D-087。見えている情報だけから。並びは [`CAND_X`] の説明）
    pub cand_x: Vec<f32>,
    /// D-105：候補ごとの、その行動の後の形の待ち（牌の種類のビット。聴牌でなければ 0。見えている情報だけから）。
    /// 並びは [`CAND_WAIT_SLOTS`]：打牌の牌の番号 37、続いて北抜き・槓の 70（`cand_x` の D-101 の区画と同じ並び）
    pub cand_waits: Vec<u64>,
    /// D-151：相手ごと（相対の席 1〜3、いない席は 0）の見えている事実 [`OPP_FACTS`]：その種類の牌がその相手に対して安全（その相手の河・
    /// その相手の立直の後に切られた牌・その相手の最後の打牌の後に見逃した牌。フリテンで、その相手からはロンされない）34、立直を宣言した 1、
    /// 門前の枚数 / 13 1。予測の頭（`model.predict_v2`）だけが読む（方策の入力 `policy` には入れない）
    pub opp_facts: Vec<f32>,
    /// 2026-12-10：相手ごとの足した事実 [`OPP_FACTS_EXT`]（通った牌・役牌の副露）。予測の頭（`model.opp_fact_width = 76`）だけが読む
    pub opp_facts_ext: Vec<f32>,
    /// D-151：卓の見えている事実 [`TABLE_FACTS`]：供託の本数、自分が立直を宣言したか、聴牌料の合計 / [`points_scale`]、局の始めの供託の本数
    pub table_facts: Vec<f32>,
    /// F1-5b：フィーバーの卓の足した欄（[`FEVER_X`]、並びは [`FEVER_X_SECTIONS`]。見えている情報だけ）。広い卓でなければ空
    pub fever_x: Vec<f32>,
    /// フィーバーの観測の版 2 の足した配列（広い卓だけ、ほかは空。[`FEVER_OPP_SECTIONS`]、Q-学習-5 の答え、オーナー 2026-12-31）。
    /// `fever_x` は変えない。mj-py は `fever_opp=True` の時だけ返す
    pub fever_opp: Vec<f32>,
}

/// D-151：相手ごとの事実の幅（安全 34 ＋ 立直 1 ＋ 門前の枚数 1）
pub const OPP_FACT_WIDTH: usize = NUM_KINDS + 2;
/// 2026-12-10（調査 ④B・L3、③ から使う）：相手ごとの足した事実 [`Observation::opp_facts_ext`] の幅。並び：通った牌 34（その相手の最後の
/// 手の変化〔手出し・鳴き・暗槓・加槓・北抜き〕の後にほかの人が切り、その後その相手はツモ切りだけ）、役牌の副露 6（白・發・中・場風・
/// その相手の自風・北〔北を面子に使うと役牌のルールだけ〕）。`opp_facts`（D-151）とは別の配列にした（今までのモデル・ONNX・WASM の入力の形を変えない）
pub const OPP_FACT_EXT_WIDTH: usize = NUM_KINDS + YAKUHAI_FACTS;
/// 相手ごとの足した事実の長さ（相対の席 3 人分）
pub const OPP_FACTS_EXT: usize = 3 * OPP_FACT_EXT_WIDTH;
/// 役牌の副露の事実の数（白・發・中・場風・自風・北）
pub const YAKUHAI_FACTS: usize = 6;
/// D-151：相手ごとの事実の長さ（相対の席 3 人分）
pub const OPP_FACTS: usize = 3 * OPP_FACT_WIDTH;
/// D-151：卓の事実の長さ
pub const TABLE_FACTS: usize = 4;

/// D-105 の `cand_waits` の長さ（打牌 37 ＋ 北抜き・槓 70）
pub const CAND_WAIT_SLOTS: usize = 37 + CAND_KAN_SLOTS;
/// 広い卓で `cand_waits`・`cand_x` の末尾に足す候補の数：足した牌の打牌 7（牌の番号 37〜43 の順）、北以外の抜きドラ 3（1m・フィ萬・バ萬）
pub const NEW_CANDS: usize = 7;
pub const NEW_NUKI: usize = 3;
/// 広い卓の `cand_waits` の長さ（117）
pub const CAND_WAIT_SLOTS_WIDE: usize = CAND_WAIT_SLOTS + NEW_CANDS + NEW_NUKI;

/// 打牌の候補（牌の番号 37）ごとの特徴の数（D-084・D-087）：
/// 0 その牌を切ると聴牌か、1 待ちの種類の数 / 3、2 待ちの見えない枚数 / 12、3 ダマでロンして役の付く待ちの見えない枚数 / 12、
/// 4 ダマの点数 / [`points_scale`]、5 立直の点数 / [`points_scale`]（一発・裏ドラなし、待ちの見えない枚数で重み付けした平均）、
/// 6 聴牌しないとき：1シャンテンなら引くと良い形（待ちの残り `GOOD_WAIT_REMAINING` 以上）の聴牌になる牌の見えない枚数 / 20、
/// 7 立直している他家の数 / 2、8 立直者全員に現物か、9 立直者全員に両面待ちで当たらないか（筋）、10 その牌の種類の見えている枚数 / 4。
/// 打牌（立直の打牌を含む）の候補でない牌は 0
pub const CAND_PER_TILE: usize = 11;
/// ポン（D-083）と見送りの特徴：それぞれ [ある、シャンテン数 / 8、受け入れ / 60、聴牌なら待ちの見えない枚数 / 12、役が確定]。
/// ポンはポンした後に一番良い牌を切ったとき、見送りは今の手のまま。ポンできる判断のときだけ（ほかは 0）
pub const CAND_CALL: usize = 5;
/// 北抜き・暗槓・加槓・大明槓の候補ごとの特徴の数（D-101）：その行動の後（嶺上牌を引く前の 13枚形）の
/// [できる、シャンテン数 / 8、受け入れ / 60、聴牌なら待ちの見えない枚数 / 12、嶺上牌を引く（できるなら 1）、
/// 待ちが変わらない（前と後の両方で聴牌し待ちの種類が同じ。前は、北抜き・暗槓・加槓はその牌を切った形、大明槓は今の 13枚形）]
pub const CAND_KAN: usize = 6;
/// 北抜き・槓の候補の並び（D-101）：北抜き 1、大明槓 1、暗槓（牌の種類 34）、加槓（牌の種類 34）
pub const CAND_KAN_SLOTS: usize = 2 + 34 + 34;
/// `cand_x` の次元（37 × 11 ＋ ポン 5 ＋ 見送り 5 ＋ 北抜き・槓 70 × 6）。D-101 の区画は末尾に足した（前の区画の位置は変えない）
pub const CAND_X: usize = 37 * CAND_PER_TILE + 2 * CAND_CALL + CAND_KAN_SLOTS * CAND_KAN;
/// 広い卓の `cand_x` の長さ（932）：末尾に、足した牌の打牌 7 × 11、北以外の抜きドラ 3 × 6。足した牌の打牌は、ふつうの牌の行には入らない
pub const CAND_X_WIDE: usize = CAND_X + NEW_CANDS * CAND_PER_TILE + NEW_NUKI * CAND_KAN;

/// 補助タスクのラベルの区画（相対の席 1〜3 の順。三麻・四麻で同じ長さ。いない席は 0）
/// - `opp_hand`：他家の手の中の牌の枚数（34 種 × 3、0〜4 の整数）
/// - `opp_shanten`：他家のシャンテン数（3、−1〜8 の整数。和了形なら −1）
/// - `opp_tenpai`：他家が聴牌か（3、0/1。待ちが1種類以上ある形。4枚使いの単騎だけの形は聴牌に入れない）
/// - `opp_waits`：他家の待ち（34 種 × 3、0/1。形の待ち。役の有無・フリテン・見えている枚数は見ない）
pub const AUX_SECTIONS: [(&str, usize); 4] = [
    ("opp_hand", 3 * NUM_KINDS),
    ("opp_shanten", 3),
    ("opp_tenpai", 3),
    ("opp_waits", 3 * NUM_KINDS),
];
/// 補助タスクのラベルの次元
pub const N_AUX: usize = 3 * NUM_KINDS + 3 + 3 + 3 * NUM_KINDS;

/// 区画ごとの次元（方策の入力 `policy` の並び）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Layout {
    pub sections: Vec<(&'static str, usize)>,
    pub critic: usize,
    pub aux: usize,
}

impl Layout {
    pub fn policy(&self) -> usize {
        self.sections.iter().map(|s| s.1).sum()
    }
}

/// 観測を作るもの（シャンテン数の計算器を中に持つ。スレッドごとに1つ作る）
pub struct Observer {
    rules: Rules,
    calc: ShantenCalc,
    /// 和了の形のルール（待ち。天鳳三麻・雀魂三麻では `agari::waits` と同じ）
    forms: Forms,
    rule_features: Vec<f32>,
    /// 点の欄を割る数（[`points_scale`]）
    scale: f32,
    /// 広い卓か（[`is_wide`]。牌の一覧を作るので 1 回だけ求める）と、足した牌ごとのルールの枚数
    wide: bool,
    new_copies: [u8; NEW_CANDS],
    /// 牌の種類ごとのルールの枚数（`fever_opp` のまだ見えていない枚数に使う）
    kind_copies: KindCounts,
}

/// 点の欄を割る数（FEVER_RULES_PLAN §20.7 の ◆17）：フィーバーの点数の方式（`points.scoring = "han_linear"`、和了の中央 22 点）は 100、
/// ほかは 10000
pub fn points_scale(rules: &Rules) -> f32 {
    match rules.points.scoring {
        Scoring::HanLinear => 100.0,
        Scoring::FuHan => 10000.0,
    }
}

const N_HAND: usize = 34 + 3 + 37;
const N_SELF: usize = 4;
const N_CAND: usize = 37 * 3;
const N_TABLE: usize = 4 + 4 + 4 + 5;
const N_SEATS: usize = 4 * 7 + 4;
const N_TILES: usize = 34 + 34;
const N_REWARD: usize = 6;
const N_CRITIC: usize = 3 * 34 + 34 + 34 + 3;

impl Observer {
    /// シャンテン数・待ちの答えを覚えない観測（[`ShantenCalc::with_memo`] を使わない前の道）。
    /// 覚える道と答えが同じことを比べるテスト（tests/obs_memo_same.rs）のためのもの
    #[doc(hidden)]
    pub fn without_memo(rules: &Rules) -> Self {
        Self {
            calc: ShantenCalc::for_rules(rules),
            ..Self::new(rules)
        }
    }

    /// シャンテン数・待ちの答えを覚える観測か（[`Self::without_memo`] は偽）
    #[doc(hidden)]
    pub fn memo_on(&self) -> bool {
        self.calc.has_memo()
    }

    pub fn new(rules: &Rules) -> Self {
        Self {
            rules: rules.clone(),
            // 1 行の観測で同じ手を何度も数えるので覚える（行ごとに `forget`。答えは覚えない時と同じ）
            calc: ShantenCalc::for_rules(rules).with_memo(),
            forms: Forms::of(rules),
            rule_features: rule_features(rules),
            scale: points_scale(rules),
            wide: is_wide(rules),
            new_copies: {
                let mut n = [0; NEW_CANDS];
                for i in tile_multiset(&rules.tiles)
                    .into_iter()
                    .filter_map(new_tile_slot)
                {
                    n[i] += 1;
                }
                n
            },
            kind_copies: mj_core::wall::kind_copies(&rules.tiles),
        }
    }

    /// 観測の `rules_ext`（[`rule_ext_features`]、ルールが決まれば一定）。今の `policy` には入れない（OBSERVATION §5.5）
    pub fn rule_ext(&self) -> Vec<f32> {
        rule_ext_features(&self.rules)
    }

    pub fn layout(&self) -> Layout {
        Layout {
            sections: vec![
                ("hand", N_HAND),
                ("self", N_SELF),
                ("discard_candidates", N_CAND),
                ("table", N_TABLE),
                ("seats", N_SEATS),
                ("tiles", N_TILES),
                ("rules", self.rule_features.len()),
                ("reward", N_REWARD),
            ],
            critic: N_CRITIC,
            aux: N_AUX,
        }
    }

    /// 局の全情報のイベント列 `events`（`kyoku_start` から判断ポイントまで）と、その席の選択肢から観測を作る
    pub fn observe(
        &self,
        events: &[Event],
        seat: u8,
        choices: &[Action],
        reward: &RewardInput,
    ) -> Observation {
        self.observe_state(events, seat, choices, reward).0
    }

    /// `observe` と、なぞった局の状態（OBS_V2 の足した配列を同じ状態から作る）
    fn observe_state(
        &self,
        events: &[Event],
        seat: u8,
        choices: &[Action],
        reward: &RewardInput,
    ) -> (Observation, State) {
        self.calc.forget();
        let view = seat_view(&self.rules, events, seat);
        let (critic, aux) = self.hidden(events, seat);
        let (st, tokens) = self.replay(&view, seat);
        let policy = self.policy_vector(&st, seat, choices, reward);
        let cand_x = self.cand_features(&st, seat, choices);
        let cand_waits = self.cand_waits(&st, seat, choices);
        let (opp_facts, opp_facts_ext, table_facts) = facts(
            &st,
            seat,
            self.rules.points.noten_penalty_total as f32 / self.scale,
        );
        // self 区画の先頭は (シャンテン数 + 1) / 8（小さな整数なので f32 で正確に戻せる）
        let shanten = (policy[N_HAND] * 8.0 - 1.0).round() as i8;
        let fever_x = if self.wide {
            self.fever_x(&st, seat, choices, &policy)
        } else {
            Vec::new()
        };
        let fever_opp = if self.wide {
            self.fever_opp(&st, seat)
        } else {
            Vec::new()
        };
        let o = Observation {
            fever_x,
            fever_opp,
            shanten,
            policy,
            events: tokens,
            mask: if self.wide {
                wide_legal_mask(choices)
            } else {
                let m = legal_mask(choices);
                debug_assert_eq!(m.len(), NUM_ACTIONS);
                m
            },
            critic,
            aux,
            cand_x,
            cand_waits,
            opp_facts,
            opp_facts_ext,
            table_facts,
        };
        (o, st)
    }

    /// この卓の牌の番号（広い卓は足した牌を 37〜43 にする）
    fn ti(&self, t: Tile) -> usize {
        if self.wide {
            wide_tile_index(t)
        } else {
            tile_index(t)
        }
    }

    /// D-105：候補ごとの後の形の待ち（[`CAND_WAIT_SLOTS`]・[`CAND_WAIT_SLOTS_WIDE`]）
    fn cand_waits(&self, st: &State, seat: u8, choices: &[Action]) -> Vec<u64> {
        let rules = &self.rules;
        let v = self.view_of(st, seat);
        let mut out = vec![
            0u64;
            if self.wide {
                CAND_WAIT_SLOTS_WIDE
            } else {
                CAND_WAIT_SLOTS
            }
        ];
        let mut by_kind: [Option<u64>; NUM_KINDS] = [None; NUM_KINDS];
        for a in choices {
            let (slot, w) = match a {
                Action::Dahai { tile, .. } | Action::Reach { tile, .. } => {
                    let k = tile.kind().index();
                    let w = *by_kind[k]
                        .get_or_insert_with(|| v.discard_waits(rules, &self.calc, tile.kind()));
                    let i = self.ti(*tile);
                    let new = i.checked_sub(NUM_TILES).map(|j| CAND_WAIT_SLOTS + j);
                    (new.unwrap_or(i), w)
                }
                Action::Kita => (
                    37,
                    v.kan_lookahead(
                        rules,
                        &self.calc,
                        KanAct::Kita,
                        TileKind::new(30).expect("north"),
                    )
                    .map_or(0, |l| l.waits),
                ),
                Action::KitaTile(k) if self.wide => (
                    CAND_WAIT_SLOTS + NEW_CANDS + k.index() / 2,
                    v.kan_lookahead(rules, &self.calc, KanAct::Kita, *k)
                        .map_or(0, |l| l.waits),
                ),
                Action::Daiminkan => match st.last_discard {
                    Some(k) => (
                        38,
                        v.kan_lookahead(rules, &self.calc, KanAct::Daiminkan, k)
                            .map_or(0, |l| l.waits),
                    ),
                    None => continue,
                },
                Action::Ankan(k) => (
                    39 + k.index(),
                    v.kan_lookahead(rules, &self.calc, KanAct::Ankan, *k)
                        .map_or(0, |l| l.waits),
                ),
                Action::Kakan(t) => (
                    39 + 34 + t.kind().index(),
                    v.kan_lookahead(rules, &self.calc, KanAct::Kakan, t.kind())
                        .map_or(0, |l| l.waits),
                ),
                _ => continue,
            };
            out[slot] = w;
        }
        out
    }

    /// 局の全情報のイベント列から、その席から見える情報（[`SeatView`]）をイベント列だけで組み立てる（観測と同じ組み立て）。
    /// エンジンの状態から作った `Kyoku::seat_view` と同じになることをテストで確かめる
    pub fn seat_view(&self, events: &[Event], seat: u8) -> SeatView {
        let view = seat_view(&self.rules, events, seat);
        let (st, _) = self.replay(&view, seat);
        self.view_of(&st, seat)
    }

    fn view_of(&self, st: &State, seat: u8) -> SeatView {
        let n = usize::from(self.rules.table.num_players);
        let s = usize::from(seat);
        let mut seen = st.visible;
        for k in 0..NUM_KINDS {
            seen[k] += st.own[k];
        }
        let jikaze = (s + n - usize::from(st.oya)) % n;
        SeatView {
            hand: st.own,
            sets: st.own_sets.clone(),
            closed: st.own_sets.iter().all(|x| x.kind == OpenKind::Ankan),
            seen,
            copies: mj_core::wall::kind_copies(&self.rules.tiles),
            shape_frozen: mj_core::wall::shape_counts_frozen(&self.rules),
            dora_indicators: st.indicators.iter().map(|t| t.kind()).collect(),
            bakaze: TileKind::new(st.bakaze as u8).expect("wind"),
            jikaze: TileKind::new(27 + jikaze as u8).expect("wind"),
            oya: st.oya == seat,
            aka: st.own_red.iter().sum::<u8>() + st.own_meld_red,
            kita: st.kita[s],
            riichi_genbutsu: (0..n)
                .filter(|&p| p != s && st.riichi[p])
                .map(|p| st.disc_mask[p] | st.passed[p])
                .collect(),
            // 天鳳三麻・雀魂三麻ではいつも `SeatExt::default()`
            ext: SeatExt {
                // 北は `SeatView::kita` から（`SeatExt::pulled` は北以外だけ）
                pulled: {
                    let mut p = st.nuki[s];
                    p[NORTH] = 0;
                    p
                },
                red_sevens: st.own_red_sevens,
                rainbow_sevens: st.own_rainbow_sevens,
                north_yakuhai: self.rules.kita.north_as_meld == NorthAsMeld::Yakuhai,
                fever: st.fever.map(|f| FeverSeen {
                    mine: f.seat == seat,
                    wins: f.wins,
                }),
            },
        }
    }

    /// 打牌・ポン・見送りの候補ごとの特徴（[`CAND_X`]）
    fn cand_features(&self, st: &State, seat: u8, choices: &[Action]) -> Vec<f32> {
        let rules = &self.rules;
        let v = self.view_of(st, seat);
        let mut out = vec![0f32; if self.wide { CAND_X_WIDE } else { CAND_X }];
        let mut done = [false; NUM_KINDS];
        let mut per_kind = [[0f32; CAND_PER_TILE]; NUM_KINDS];
        let mut pon: Option<TileKind> = None;
        // D-101：北抜き・槓の候補ごとの項
        let kan_base = 37 * CAND_PER_TILE + 2 * CAND_CALL;
        let new_nuki = CAND_X + NEW_CANDS * CAND_PER_TILE;
        let kan_at = |o: usize, act: KanAct, kind: TileKind, out: &mut Vec<f32>| {
            if let Some(l) = v.kan_lookahead(rules, &self.calc, act, kind) {
                out[o] = 1.0;
                out[o + 1] = f32::from(l.shanten) / 8.0;
                out[o + 2] = f32::from(l.ukeire) / 60.0;
                out[o + 3] = f32::from(l.wait_remaining) / 12.0;
                out[o + 4] = 1.0;
                out[o + 5] = f32::from(u8::from(l.waits_same));
            }
        };
        let kan_slot = |slot: usize, act: KanAct, kind: TileKind, out: &mut Vec<f32>| {
            kan_at(kan_base + slot * CAND_KAN, act, kind, out)
        };
        for a in choices {
            match a {
                Action::Kita => {
                    kan_slot(0, KanAct::Kita, TileKind::new(30).expect("north"), &mut out)
                }
                Action::KitaTile(k) if self.wide => kan_at(
                    new_nuki + k.index() / 2 * CAND_KAN,
                    KanAct::Kita,
                    *k,
                    &mut out,
                ),
                Action::Daiminkan => {
                    if let Some(k) = st.last_discard {
                        kan_slot(1, KanAct::Daiminkan, k, &mut out);
                    }
                }
                Action::Ankan(k) => kan_slot(2 + k.index(), KanAct::Ankan, *k, &mut out),
                Action::Kakan(t) => {
                    kan_slot(2 + 34 + t.kind().index(), KanAct::Kakan, t.kind(), &mut out)
                }
                _ => {}
            }
        }
        for a in choices {
            let tile = match a {
                Action::Dahai { tile, .. } | Action::Reach { tile, .. } => *tile,
                Action::Pon(t, _) => {
                    pon.get_or_insert(t.kind());
                    continue;
                }
                _ => continue,
            };
            let k = tile.kind();
            if !done[k.index()] {
                done[k.index()] = true;
                let f = &mut per_kind[k.index()];
                match v.discard_wait_info(rules, k) {
                    Some(w) => {
                        f[0] = 1.0;
                        f[1] = f32::from(w.kinds) / 3.0;
                        f[2] = f32::from(w.remaining) / 12.0;
                        f[3] = f32::from(w.dama_remaining) / 12.0;
                        f[4] = w.dama_points / self.scale;
                        f[5] = w.riichi_points / self.scale;
                    }
                    None => {
                        let mut h = v.hand;
                        h[k.index()] -= 1;
                        f[6] = f32::from(v.good_shape_count(&self.calc, &h)) / 20.0;
                    }
                }
                let sf = v.safety(rules, k);
                f[7] = f32::from(sf.riichi) / 2.0;
                f[8] = f32::from(u8::from(sf.genbutsu_all));
                f[9] = f32::from(u8::from(sf.ryanmen_safe_all));
                f[10] = f32::from(v.seen[k.index()]) / 4.0;
            }
            let i = self.ti(tile);
            let o = match i.checked_sub(NUM_TILES) {
                Some(j) => CAND_X + j * CAND_PER_TILE,
                None => i * CAND_PER_TILE,
            };
            out[o..o + CAND_PER_TILE].copy_from_slice(&per_kind[k.index()]);
        }
        if let Some(k) = pon {
            let o = 37 * CAND_PER_TILE;
            if let Some(p) = v.pon_lookahead(rules, &self.calc, k) {
                out[o] = 1.0;
                out[o + 1] = f32::from(p.shanten) / 8.0;
                out[o + 2] = f32::from(p.ukeire) / 60.0;
                out[o + 3] = f32::from(p.wait_remaining) / 12.0;
                out[o + 4] = f32::from(u8::from(p.yaku_fixed));
            }
            let now = v.current_shape(&self.calc);
            let q = o + CAND_CALL;
            out[q] = 1.0;
            out[q + 1] = f32::from(now.shanten) / 8.0;
            out[q + 2] = f32::from(now.ukeire) / 60.0;
            out[q + 3] = v
                .wait_info(rules)
                .map_or(0.0, |w| f32::from(w.remaining) / 12.0);
            out[q + 4] = f32::from(u8::from(v.open_yakuhai()));
        }
        out
    }

    /// 席視点のイベント列を順に当てて、局の状態とトークンの列を作る
    fn replay(&self, view: &[ViewEvent], seat: u8) -> (State, Vec<[i16; EVENT_FIELDS]>) {
        let n = self.rules.table.num_players;
        let rel = |s: u8| i16::from((s + n - seat) % n);
        let mut st = State::new(&self.rules);
        let mut tokens: Vec<[i16; EVENT_FIELDS]> = Vec::new();
        let push = |t: [i16; 5], tokens: &mut Vec<[i16; EVENT_FIELDS]>| {
            let pos = tokens.len() as i16;
            tokens.push([t[0], t[1], t[2], t[3], t[4], pos]);
        };
        // 足した牌は 39〜45（37 = 見えない、38 = なし の後ろ）
        let ti = |t: Tile| {
            let i = self.ti(t);
            (if i < NUM_TILES { i } else { i + 2 }) as i16
        };
        let mark = |fever: &Option<bool>| fever.map_or(0, |double| 1 + i16::from(double));
        // 抜きでの昇格（`kita.fever`、CURRICULUM_V2 §16 の 2・オーナー 2026-12-22）：次の行が局の続く和了（抜いた北へのロン）でなければ、
        // 次の行からフィーバーの状態に入れる（LOG_FORMAT §4.7 の卓の状態と同じ。ロンで局が終わる時は、その後に判断はない）
        let mut promote: Option<(u8, bool)> = None;
        for v in view {
            if let Some((p, double)) = promote.take()
                && !matches!(v, ViewEvent::FeverWin { .. })
            {
                match &mut st.fever {
                    Some(f) if f.seat == p => f.double = true,
                    _ => {
                        st.fever = Some(FeverState {
                            seat: p,
                            double,
                            wins: 0,
                        })
                    }
                }
            }
            if let ViewEvent::FeverWin {
                scores,
                ura,
                flipped,
            } = v
            {
                // トークンにしない（`events`・`events_x` は変わらない）。供託は和了した人が取る
                st.scores.clone_from(scores);
                st.kyotaku = 0;
                if let Some(f) = &mut st.fever {
                    f.wins = f.wins.saturating_add(1);
                }
                // 裏ドラ表示牌は和了のたびに全部が並ぶので、新しく見えた分だけ数える
                for t in ura.iter().skip(st.ura_shown) {
                    st.see(*t);
                }
                st.ura_shown = st.ura_shown.max(ura.len());
                st.flipped.flip(&st.wall, flipped);
                continue;
            }
            st.token_red.push(token_red(v));
            st.track_x(v);
            match v {
                ViewEvent::Start {
                    bakaze,
                    kyoku,
                    honba,
                    kyotaku,
                    oya,
                    scores,
                    dora_indicator,
                    own_tehai,
                } => {
                    st.bakaze = bakaze.index();
                    st.kyoku = *kyoku;
                    st.honba = *honba;
                    st.kyotaku = *kyotaku;
                    st.oya = *oya;
                    st.scores = scores.clone();
                    for t in own_tehai {
                        st.add_own(*t);
                    }
                    st.indicators.push(*dora_indicator);
                    st.see(*dora_indicator);
                    push([ev::DORA, 0, ti(*dora_indicator), 0, 0], &mut tokens);
                }
                ViewEvent::Draw {
                    actor,
                    tile,
                    rinshan,
                } => {
                    st.wall.draw(*rinshan);
                    st.last_turn = *actor;
                    if *actor == seat {
                        let t = tile.expect("own draw is visible");
                        st.add_own(t);
                        st.drawn = Some(t);
                    }
                    let t = tile.map_or(UNKNOWN_TILE, ti);
                    push(
                        [ev::DRAW, rel(*actor), t, i16::from(*rinshan), 0],
                        &mut tokens,
                    );
                }
                ViewEvent::Discard {
                    actor,
                    tile,
                    tsumogiri,
                } => {
                    st.last_turn = *actor;
                    if *actor == seat {
                        st.remove_own(*tile);
                        st.drawn = None;
                    }
                    // 2026-12-10：通った牌（手出しなら手が変わったので消す。ツモ切りは手が変わらないので残す）
                    if !*tsumogiri {
                        st.tsumo_only[usize::from(*actor)] = 0;
                    }
                    for p in 0..st.tsumo_only.len() {
                        if p != usize::from(*actor) {
                            st.tsumo_only[p] |= 1u64 << tile.kind().index();
                        }
                    }
                    st.discards[usize::from(*actor)].push(*tile);
                    st.last_discard = Some(tile.kind());
                    st.see(*tile);
                    let bit = 1u64 << tile.kind().index();
                    st.disc_mask[usize::from(*actor)] |= bit;
                    for p in 0..st.riichi.len() {
                        if p != usize::from(*actor) && st.riichi[p] {
                            st.passed[p] |= bit;
                        }
                    }
                    // D-151：同巡の見逃し（その人の次の打牌まで）
                    st.doujun[usize::from(*actor)] = 0;
                    for p in 0..st.doujun.len() {
                        if p != usize::from(*actor) {
                            st.doujun[p] |= bit;
                        }
                    }
                    let reach = i16::from(st.pending_reach == Some(*actor));
                    st.pending_reach = None;
                    push(
                        [
                            ev::DISCARD,
                            rel(*actor),
                            ti(*tile),
                            i16::from(*tsumogiri),
                            reach,
                        ],
                        &mut tokens,
                    );
                }
                ViewEvent::Reach { actor, fever } => {
                    st.riichi[usize::from(*actor)] = true;
                    st.declared[usize::from(*actor)] = *fever;
                    st.pending_reach = Some(*actor);
                    push(
                        [ev::REACH, rel(*actor), NO_TILE, mark(fever), 0],
                        &mut tokens,
                    );
                }
                ViewEvent::ReachAccepted {
                    actor,
                    scores,
                    kyotaku,
                    fever,
                } => {
                    st.scores = scores.clone();
                    st.kyotaku = *kyotaku;
                    st.riichi_accepted += 1;
                    if let Some(double) = *fever {
                        st.fever = Some(FeverState {
                            seat: *actor,
                            double,
                            wins: 0,
                        });
                    }
                    push(
                        [ev::REACH_ACCEPTED, rel(*actor), NO_TILE, mark(fever), 0],
                        &mut tokens,
                    );
                }
                ViewEvent::Call {
                    kind,
                    actor,
                    target,
                    tile,
                    consumed,
                } => {
                    if *kind == ev::DAIMINKAN {
                        st.wall.kan();
                    }
                    // 鳴かれた牌は河から副露へ（見えている枚数は変わらない）
                    if let Some(x) = st.discards[usize::from(*target)].last()
                        && x == tile
                    {
                        st.called_from[usize::from(*target)] += 1;
                    }
                    if *actor == seat {
                        for t in consumed {
                            st.remove_own(*t);
                        }
                        let (okind, base) = match *kind {
                            ev::CHI => (
                                OpenKind::Chi,
                                consumed
                                    .iter()
                                    .map(|t| t.kind())
                                    .chain(std::iter::once(tile.kind()))
                                    .min()
                                    .expect("tiles"),
                            ),
                            ev::PON => (OpenKind::Pon, tile.kind()),
                            _ => (OpenKind::Minkan, tile.kind()),
                        };
                        st.own_sets.push(OpenSet {
                            kind: okind,
                            tile: base,
                        });
                        st.own_meld_red += consumed
                            .iter()
                            .chain(std::iter::once(tile))
                            .filter(|t| t.is_red())
                            .count() as u8;
                        for t in consumed.iter().chain(std::iter::once(tile)) {
                            st.count_seven(*t, true);
                        }
                    }
                    for t in consumed {
                        st.see(*t);
                    }
                    st.melds[usize::from(*actor)] += 1;
                    st.tsumo_only[usize::from(*actor)] = 0;
                    if *kind != ev::CHI {
                        st.yakuhai[usize::from(*actor)] |=
                            yakuhai_bits(&self.rules, &st, *actor, tile.kind());
                    }
                    push(
                        [*kind, rel(*actor), ti(*tile), rel(*target), 0],
                        &mut tokens,
                    );
                }
                ViewEvent::Ankan { actor, consumed } => {
                    st.wall.kan();
                    st.melds[usize::from(*actor)] += 1;
                    st.tsumo_only[usize::from(*actor)] = 0;
                    if let Some(c) = consumed {
                        st.yakuhai[usize::from(*actor)] |=
                            yakuhai_bits(&self.rules, &st, *actor, c[0].kind());
                    }
                    let mut tile = UNKNOWN_TILE;
                    if let Some(c) = consumed {
                        tile = ti(Tile::plain(c[0].kind()));
                        for t in c {
                            if *actor == seat {
                                st.remove_own(*t);
                            }
                            st.see(*t);
                        }
                        if *actor == seat {
                            st.own_sets.push(OpenSet {
                                kind: OpenKind::Ankan,
                                tile: c[0].kind(),
                            });
                            st.own_meld_red += c.iter().filter(|t| t.is_red()).count() as u8;
                            for t in c {
                                st.count_seven(*t, true);
                            }
                        }
                    }
                    if *actor == seat {
                        st.drawn = None;
                    }
                    push([ev::ANKAN, rel(*actor), tile, 0, 0], &mut tokens);
                }
                ViewEvent::Kakan { actor, tile } => {
                    st.wall.kan();
                    st.tsumo_only[usize::from(*actor)] = 0;
                    // D-151：加槓の牌を見逃すと同巡のフリテン（槍槓）
                    for p in 0..st.doujun.len() {
                        if p != usize::from(*actor) {
                            st.doujun[p] |= 1u64 << tile.kind().index();
                        }
                    }
                    if *actor == seat {
                        st.remove_own(*tile);
                        st.drawn = None;
                        if let Some(x) = st
                            .own_sets
                            .iter_mut()
                            .find(|x| x.kind == OpenKind::Pon && x.tile == tile.kind())
                        {
                            x.kind = OpenKind::Minkan;
                        }
                        st.own_meld_red += u8::from(tile.is_red());
                        st.count_seven(*tile, true);
                    }
                    st.see(*tile);
                    push([ev::KAKAN, rel(*actor), ti(*tile), 0, 0], &mut tokens);
                }
                ViewEvent::Kita { actor, tile, fever } => {
                    promote = fever.map(|d| (*actor, d));
                    st.tsumo_only[usize::from(*actor)] = 0;
                    if *actor == seat {
                        st.remove_own(*tile);
                        st.drawn = None;
                    }
                    st.nuki[usize::from(*actor)][tile.kind().index()] += 1;
                    st.see(*tile);
                    st.kita[usize::from(*actor)] += 1;
                    // D-151：北抜きへのロン（`kita.ron_on_kita`）を見逃すと同巡のフリテン。抜いた北を捨て牌とみなすルール（`kita.furiten`）
                    let nb = 1u64 << tile.kind().index();
                    if self.rules.kita.ron_on_kita {
                        for p in 0..st.doujun.len() {
                            if p != usize::from(*actor) {
                                st.doujun[p] |= nb;
                            }
                        }
                    }
                    if self.rules.kita.furiten {
                        st.disc_mask[usize::from(*actor)] |= nb;
                    }
                    push([ev::KITA, rel(*actor), ti(*tile), 0, 0], &mut tokens);
                }
                ViewEvent::Dora { indicator } => {
                    st.indicators.push(*indicator);
                    st.see(*indicator);
                    push([ev::DORA, 0, ti(*indicator), 0, 0], &mut tokens);
                }
                ViewEvent::FeverWin { .. } => unreachable!("handled above"),
            }
            self.note_missed(&mut st, v, seat);
            // OBS_V2：自分の打牌の後と配牌の 13 枚形の待ち（エンジンと同じ時に作る）
            match v {
                ViewEvent::Start { .. } => st.own_waits = st.waits13(&self.forms),
                ViewEvent::Discard { actor, .. } if *actor == seat => {
                    st.own_waits = st.waits13(&self.forms)
                }
                _ => {}
            }
        }
        (st, tokens)
    }

    /// 自分がロンしなかった牌を数える（[`OwnMissed`]）。エンジンの見送りの処理（`Kyoku` の応答）と同じ条件：
    /// 打牌・加槓と、どの手でもロンできる抜きドラは、待ちの形に入っていればいつも。国士無双だけがロンできる抜きドラ・暗槓は、
    /// ロンの選択肢が出るとき（国士無双の聴牌で、まだフリテンでない）だけ
    fn note_missed(&self, st: &mut State, v: &ViewEvent, seat: u8) {
        let (actor, kind, kokushi_only) = match v {
            ViewEvent::Discard { actor, .. } if *actor == seat => {
                st.missed.turn = 0;
                st.missed_prev.turn = 0;
                return;
            }
            ViewEvent::Discard { actor, tile, .. } | ViewEvent::Kakan { actor, tile } => {
                (*actor, tile.kind(), false)
            }
            ViewEvent::Kita { actor, tile, .. } if self.rules.kita.ron_on_kita => (
                *actor,
                tile.kind(),
                self.rules.kita.ron_on_kita_hands == RonOnKitaHands::KokushiOnly,
            ),
            ViewEvent::Ankan {
                actor,
                consumed: Some(c),
            } if self.rules.yakuman.kokushi_ron_on_ankan => (*actor, c[0].kind(), true),
            _ => return,
        };
        if actor == seat {
            return;
        }
        let riichi = st.riichi[usize::from(seat)];
        if kokushi_only {
            let furiten = st.disc_mask[usize::from(seat)]
                | if riichi {
                    st.missed.riichi
                } else {
                    st.missed.turn
                };
            let closed = st.own_sets.is_empty();
            if !closed || st.own_waits & furiten != 0 || self.calc.shanten_kokushi(&st.own) != 0 {
                return;
            }
        }
        let bit = 1u64 << kind.index();
        st.missed.turn |= bit;
        if riichi {
            st.missed.riichi |= bit;
        }
    }

    fn policy_vector(
        &self,
        st: &State,
        seat: u8,
        choices: &[Action],
        reward: &RewardInput,
    ) -> Vec<f32> {
        let rules = &self.rules;
        let n = rules.table.num_players;
        let s = usize::from(seat);
        let mut f: Vec<f32> = Vec::with_capacity(self.layout().policy());
        // ---- hand
        let own = st.own;
        for &c in own.iter() {
            f.push(f32::from(c) / 4.0);
        }
        for k in [4usize, 13, 22] {
            f.push(f32::from(st.own_red[k]));
        }
        let mut drawn = [0f32; 37];
        if let Some(t) = st.drawn {
            drawn[tile_index(t)] = 1.0;
        }
        f.extend(drawn);
        // ---- self：シャンテン数・受け入れ（自分の手牌と見えている牌だけから）・立直・フリテン
        let melds = st.melds[s];
        let visible = st.visible_with_own();
        let remaining = |k: usize| 4u8.saturating_sub(visible[k]);
        let total: u32 = own.iter().map(|&x| u32::from(x)).sum();
        let (sh, uk) = if total % 3 == 1 {
            self.shanten_ukeire(&own, melds, &remaining)
        } else {
            // 14枚形（ツモ後）：今のシャンテン数、受け入れは打牌の候補ごとに見る
            (self.calc.shanten(&own, melds), 0)
        };
        f.push((f32::from(sh) + 1.0) / 8.0);
        f.push(uk as f32 / 60.0);
        f.push(f32::from(u8::from(st.riichi[s])));
        // フィーバーの人はフリテンにならない（`Kyoku::furiten_flags`）
        let waits = if total % 3 == 1 && !st.in_fever(seat) {
            self.forms.waits(&own, melds == 0)
        } else {
            0
        };
        let furiten = st.discards[s]
            .iter()
            .any(|t| waits & (1 << t.kind().index()) != 0);
        f.push(f32::from(u8::from(furiten)));
        // ---- discard_candidates：打牌の候補ごとに「切った後のシャンテン数と受け入れ」
        let mut cand = [0f32; 37 * 3];
        // 同じ種類の候補（手出し・ツモ切り、赤と赤でない5）は1回だけ数える
        let mut by_kind: [Option<(i8, u32)>; NUM_KINDS] = [None; NUM_KINDS];
        for a in choices {
            if let Action::Dahai { tile, .. } = a {
                let i = tile_index(*tile);
                let kind = tile.kind().index();
                let (sh, uk) = *by_kind[kind].get_or_insert_with(|| {
                    let mut c = own;
                    c[kind] -= 1;
                    self.shanten_ukeire(&c, melds, &remaining)
                });
                cand[i] = 1.0;
                cand[37 + i] = (f32::from(sh) + 1.0) / 8.0;
                cand[74 + i] = uk as f32 / 60.0;
            }
        }
        f.extend(cand);
        // ---- table
        let onehot = |i: usize, len: usize, f: &mut Vec<f32>| {
            for j in 0..len {
                f.push(f32::from(u8::from(i == j)));
            }
        };
        onehot(st.bakaze - 27, 4, &mut f);
        onehot(usize::from(st.kyoku.saturating_sub(1)), 4, &mut f);
        onehot(usize::from((st.oya + n - seat) % n), 4, &mut f);
        f.push(st.honba as f32 / 10.0);
        f.push(st.kyotaku as f32 / 10.0);
        let live = st.wall.live_remaining();
        f.push(live as f32 / 70.0);
        let regular_last_wind = if rules.table.length == GameLength::Tonpuu {
            27
        } else {
            28
        };
        let in_extension =
            rules.table.length != GameLength::Single && st.bakaze > regular_last_wind;
        let regular_last = rules.table.length == GameLength::Single
            || (st.bakaze == regular_last_wind && st.kyoku == n);
        f.push(f32::from(u8::from(in_extension)));
        f.push(f32::from(u8::from(regular_last)));
        // ---- seats（自分から見た相対の席 0〜3。三麻の4つ目は 0）
        let ranks = ranks_of(&st.scores, st.oya);
        for r in 0..4u8 {
            if r >= n {
                f.extend([0.0; 7]);
                continue;
            }
            let a = usize::from((seat + r) % n);
            f.push(st.scores[a] as f32 / self.scale);
            f.push((st.scores[a] - st.scores[s]) as f32 / self.scale);
            f.push(f32::from(ranks[a]) / 4.0);
            f.push(f32::from(u8::from(st.riichi[a])));
            f.push(f32::from(st.kita[a]) / 4.0);
            f.push(f32::from(st.melds[a]) / 4.0);
            f.push(st.discards[a].len() as f32 / 24.0);
        }
        onehot(usize::from(ranks[s] - 1), 4, &mut f);
        // ---- tiles：ドラになる牌の種類ごとの枚数（抜きドラの牌 `kita.tiles` のドラを含む）・見えている枚数
        let mut dora = [0f32; NUM_KINDS];
        for t in &st.indicators {
            for dk in dora_kinds_from_indicator(rules.tiles.manzu, t.kind()) {
                dora[dk.index()] += 1.0;
            }
        }
        if rules.kita.mode == mj_core::rules::KitaMode::Nukidora {
            for t in &rules.kita.tiles {
                dora[t.kind().index()] += f32::from(rules.kita.dora_per_kita);
            }
        }
        f.extend(dora.iter().map(|x| x / 4.0));
        f.extend(visible.iter().map(|&x| f32::from(x) / 4.0));
        // ---- rules・reward
        f.extend(&self.rule_features);
        f.extend(reward.rank_points);
        f.push(reward.score_coef * self.scale);
        f.push(if reward.score_coef == 0.0 {
            0.0
        } else {
            (st.scores[s] - reward.score_base) as f32 / self.scale
        });
        debug_assert_eq!(f.len(), self.layout().policy());
        f
    }

    fn shanten_ukeire(
        &self,
        c: &KindCounts,
        melds: u8,
        remaining: &dyn Fn(usize) -> u8,
    ) -> (i8, u32) {
        let sh = self.calc.shanten(c, melds);
        let uk = self
            .calc
            .improving_kinds(c, melds)
            .iter()
            .map(|k| u32::from(remaining(k.index())))
            .sum();
        (sh, uk)
    }

    /// 隠れた情報から作る2つ：価値関数だけの入力（他家の手牌（相対の席 1〜3）、ツモ山の残り（めくっていない表示牌を含む）、
    /// 裏ドラ表示牌、他家のシャンテン数）と、補助タスクのラベル（[`AUX_SECTIONS`]）
    fn hidden(&self, events: &[Event], seat: u8) -> (Vec<f32>, Vec<f32>) {
        let n = self.rules.table.num_players;
        // 全情報のイベント列が食い違っていても（漏れの検査で隠れた欄を書き換えたものなど）落ちないように 0 で止める
        let dec = |h: &mut KindCounts, k: usize| h[k] = h[k].saturating_sub(1);
        let mut hands: Vec<KindCounts> = vec![[0; NUM_KINDS]; usize::from(n)];
        let mut melds = vec![0u8; usize::from(n)];
        let mut open = vec![false; usize::from(n)];
        let mut wall = [0u8; NUM_KINDS];
        let mut ura = [0f32; NUM_KINDS];
        let mut tracker = WallTracker::new(&self.rules);
        let mut rinshan: Vec<Tile> = Vec::new();
        let mut revealed = 1usize;
        let mut pile: Vec<Tile> = Vec::new();
        let mut inds: Vec<Tile> = Vec::new();
        let mut uras: Vec<Tile> = Vec::new();
        for e in events {
            match e {
                Event::KyokuStart(s) => {
                    for (p, h) in s.tehais.iter().enumerate() {
                        for t in h {
                            hands[p][t.kind().index()] += 1;
                        }
                    }
                    pile = s.pile.clone();
                    inds = s.dora_indicators.clone();
                    uras = s.ura_indicators.clone();
                    rinshan = s.rinshan.clone();
                }
                Event::Tsumo {
                    actor,
                    pai,
                    rinshan: r,
                } => {
                    hands[usize::from(*actor)][pai.kind().index()] += 1;
                    tracker.draw(*r);
                }
                Event::Dahai { actor, pai, .. } => {
                    dec(&mut hands[usize::from(*actor)], pai.kind().index())
                }
                Event::Chi {
                    actor, consumed, ..
                }
                | Event::Pon {
                    actor, consumed, ..
                }
                | Event::Daiminkan {
                    actor, consumed, ..
                }
                | Event::Ankan {
                    actor, consumed, ..
                } => {
                    for t in consumed {
                        dec(&mut hands[usize::from(*actor)], t.kind().index());
                    }
                    melds[usize::from(*actor)] += 1;
                    if matches!(e, Event::Ankan { .. } | Event::Daiminkan { .. }) {
                        tracker.kan();
                    }
                    if !matches!(e, Event::Ankan { .. }) {
                        open[usize::from(*actor)] = true;
                    }
                }
                Event::Kakan { actor, pai, .. } => {
                    tracker.kan();
                    dec(&mut hands[usize::from(*actor)], pai.kind().index())
                }
                Event::Kita { actor, pai, .. } => {
                    dec(&mut hands[usize::from(*actor)], pai.kind().index())
                }
                Event::Dora { .. } => revealed += 1,
                _ => {}
            }
        }
        // ツモ山の残り：通常のツモで引いていない先頭側と、嶺上で引いていない末尾側。嶺上牌が別の列の形（`fixed_rinshan`）では、列の残りも
        let left = tracker.pile_left();
        if self.rules.wall.layout == WallLayout::FixedRinshan {
            // 槓で外れた列（1 回目の槓が一番後ろ）：上段がカンドラの表示牌、下段がカン裏
            let outside = pile.get(left.end..).unwrap_or_default();
            for c in outside.as_chunks::<2>().0.iter().rev() {
                inds.push(c[0]);
                uras.push(c[1]);
            }
        }
        for t in pile
            .iter()
            .take(left.end)
            .skip(left.start)
            .chain(rinshan.iter().skip(tracker.rinshan_used()))
        {
            wall[t.kind().index()] += 1;
        }
        for t in inds.iter().skip(revealed) {
            wall[t.kind().index()] += 1;
        }
        for t in uras.iter().take(revealed) {
            ura[t.kind().index()] += 1.0;
        }
        let opp = |r: u8| (r < n).then(|| usize::from((seat + r) % n));
        let shanten: Vec<i8> = (1..4u8)
            .map(|r| opp(r).map_or(0, |p| self.calc.shanten(&hands[p], melds[p])))
            .collect();
        let mut f = Vec::with_capacity(N_CRITIC);
        for r in 1..4u8 {
            match opp(r) {
                Some(p) => f.extend(hands[p].iter().map(|&x| f32::from(x) / 4.0)),
                None => f.extend([0.0; NUM_KINDS]),
            }
        }
        f.extend(wall.iter().map(|&x| f32::from(x) / 4.0));
        f.extend(ura.iter().map(|x| x / 4.0));
        for r in 1..4u8 {
            f.push(opp(r).map_or(0.0, |_| {
                (f32::from(shanten[usize::from(r - 1)]) + 1.0) / 8.0
            }));
        }
        debug_assert_eq!(f.len(), N_CRITIC);
        // 補助タスクのラベル
        let mut aux = Vec::with_capacity(N_AUX);
        let waits: Vec<u64> = (1..4u8)
            .map(|r| {
                opp(r).map_or(0, |p| {
                    let c = &hands[p];
                    let total: u32 = c.iter().map(|&x| u32::from(x)).sum();
                    // 3n+1 枚のときだけ待ちがある（判断ポイントでは他家はふつう 3n+1 枚）。
                    // 食い違ったイベント列（漏れの検査で隠れた欄を書き換えたもの）で5枚以上になったら数えない
                    if total % 3 == 1 && c.iter().all(|&x| x <= 4) {
                        self.forms.waits(c, !open[p])
                    } else {
                        0
                    }
                })
            })
            .collect();
        for r in 1..4u8 {
            match opp(r) {
                Some(p) => aux.extend(hands[p].iter().map(|&x| f32::from(x))),
                None => aux.extend([0.0; NUM_KINDS]),
            }
        }
        for r in 1..4u8 {
            aux.push(opp(r).map_or(0.0, |_| f32::from(shanten[usize::from(r - 1)])));
        }
        for w in &waits {
            aux.push(f32::from(u8::from(*w != 0)));
        }
        for w in &waits {
            aux.extend((0..NUM_KINDS).map(|k| f32::from(u8::from(w >> k & 1 == 1))));
        }
        debug_assert_eq!(aux.len(), N_AUX);
        (f, aux)
    }
}

/// 始まったフィーバー
#[derive(Clone, Copy)]
struct FeverState {
    seat: u8,
    double: bool,
    wins: u8,
}

/// 自分がロンしなかった牌の種類（自分のフリテンの欄 `state_x` の 1・2 と `tile_x` の 0 だけが読む。エンジンの `furiten_temp`・
/// `furiten_riichi` と同じ時に立つ）。相手の安全な牌のための `passed`・`doujun` とは別に持つ（FEVER_RULES_PLAN §21.11）
#[derive(Clone, Copy, Default)]
struct OwnMissed {
    /// 自分の最後の打牌の後（同巡）
    turn: u64,
    /// 自分の立直の後
    riichi: u64,
}

/// 席視点のイベント列をなぞった状態
struct State {
    bakaze: usize,
    kyoku: u8,
    honba: u32,
    kyotaku: u32,
    oya: u8,
    scores: Vec<i32>,
    own: KindCounts,
    own_red: [u8; NUM_KINDS],
    drawn: Option<Tile>,
    /// 山の進み（通常のツモの残り）
    wall: WallTracker,
    discards: Vec<Vec<Tile>>,
    called_from: Vec<u8>,
    riichi: Vec<bool>,
    pending_reach: Option<u8>,
    melds: Vec<u8>,
    kita: Vec<u8>,
    indicators: Vec<Tile>,
    /// 自分の手牌以外で見えている枚数（河・副露・北抜き・表示牌。フィーバーの和了で見えた裏ドラ表示牌も）
    visible: [u8; NUM_KINDS],
    /// `visible` と自分の手の中のうち、足した牌 7 つの枚数（広い卓だけ）
    visible_new: [u8; NEW_CANDS],
    own_new: [u8; NEW_CANDS],
    /// 見えた裏ドラ表示牌の枚数（`visible` に足した数）と、アリスでめくって見えた牌
    ura_shown: usize,
    flipped: FlippedTiles,
    /// 最後にツモったか切った席（次にツモる席は、鳴きがなければこの次）
    last_turn: u8,
    /// 自分の副露（暗槓を含む。D-085：エンジンの `Kyoku::seat_view` と同じになることをテストで確かめる）
    own_sets: Vec<OpenSet>,
    /// 自分の副露の赤牌の数
    own_meld_red: u8,
    /// 自分の手と副露の赤 7・虹 7（m・p・s。[`SeatExt`] の欄。フィーバーの卓だけ）
    own_red_sevens: [u8; 3],
    own_rainbow_sevens: [u8; 3],
    /// 席ごとの抜いた牌
    nuki: Vec<KindCounts>,
    /// 席ごとのフィーバーリーチの宣言の印（`Some(ダブルか)`）と、始まったフィーバー
    declared: Vec<Option<bool>>,
    fever: Option<FeverState>,
    /// 席ごとの副露の白ポッチ
    meld_pocchi: Vec<u8>,
    /// 席ごとの河にある牌の種類のマスク
    disc_mask: Vec<u64>,
    /// 席ごとの、その人の立直の後に他家が切った牌の種類（現物、D-087）
    passed: Vec<u64>,
    /// D-151：席ごとの、その人の最後の打牌の後に他家が切った（見逃した）牌の種類
    doujun: Vec<u64>,
    /// D-151：この局で成立した立直の数（局の始めの供託 ＝ 今の供託 − これ）
    riichi_accepted: u32,
    /// 2026-12-10：席ごとの、その人の最後の手の変化の後にほかの人が切った牌の種類（その後その人はツモ切りだけ）
    tsumo_only: Vec<u64>,
    /// 2026-12-10：席ごとの役牌の副露（[`YAKUHAI_FACTS`] のビット：白・發・中・場風・自風・北）
    yakuhai: Vec<u8>,
    /// 最後に切られた牌の種類（大明槓の候補の牌。D-101）
    last_discard: Option<TileKind>,
    /// OBS_V2：最後に牌を切った（北を抜いた・加槓した）席と、その牌（ロンの候補の牌）
    last_actor: Option<u8>,
    last_tile: Option<Tile>,
    /// OBS_V2：局の始めの持ち点・供託（`game::after_kyoku` に渡す局の始めの状態）
    start_scores: Vec<i32>,
    start_kyotaku: u32,
    /// OBS_V2：席ごとの副露（暗槓・加槓を含む）と抜いた北の牌の種類ごとの枚数、その赤の枚数
    meld_tiles: Vec<KindCounts>,
    meld_red: Vec<u8>,
    /// 席ごとの副露（暗槓・加槓を含む）の赤 7・虹 7 の枚数（フィーバーの卓だけ）
    meld_sevens: Vec<[u8; 2]>,
    /// OBS_V2：自分の見逃しと、最後のイベントを当てる前の値（その牌への判断の時点のフリテンは、その牌を数えない）
    missed: OwnMissed,
    missed_prev: OwnMissed,
    /// OBS_V2：自分の最後の打牌の後（と配牌）の 13 枚形の待ち（エンジンの `waits` と同じ時に作る。フリテンの欄に使う）
    own_waits: u64,
    /// OBS_V2：トークンごとの「手から出した赤の枚数」（ポン・チー・大明槓・暗槓・加槓。ほかは 0。`events` と同じ位置）
    token_red: Vec<i16>,
}

/// 赤 7・虹 7 なら 1 枚足す（[赤 7, 虹 7]）
fn count_seven(c: &mut [u8; 2], t: Tile) {
    if t.kind().num() == Some(7) {
        c[0] += u8::from(t.variant() == Variant::Red);
        c[1] += u8::from(t.variant() == Variant::Rainbow);
    }
}

/// OBS_V2：トークンの「手から出した赤の枚数」
fn token_red(v: &ViewEvent) -> i16 {
    let red = |ts: &[Tile]| ts.iter().filter(|t| t.is_red()).count() as i16;
    match v {
        ViewEvent::Call { consumed, .. } => red(consumed),
        ViewEvent::Ankan {
            consumed: Some(c), ..
        } => red(c),
        ViewEvent::Kakan { tile, .. } => i16::from(tile.is_red()),
        _ => 0,
    }
}

impl State {
    /// 自分の手の待ち（13 枚形のとき。ほかは 0）
    fn waits13(&self, forms: &Forms) -> u64 {
        let total: u32 = self.own.iter().map(|&x| u32::from(x)).sum();
        if total % 3 != 1 {
            return 0;
        }
        forms.waits(
            &self.own,
            self.own_sets.iter().all(|x| x.kind == OpenKind::Ankan),
        )
    }

    /// フィーバーの人か（この人はフリテンにならない）
    fn in_fever(&self, seat: u8) -> bool {
        self.fever.is_some_and(|f| f.seat == seat)
    }

    /// 自分の赤 7・虹 7 を 1 枚足す（`add`）か引く。ほかの牌では何もしない
    fn count_seven(&mut self, t: Tile, add: bool) {
        let k = t.kind().index();
        if k >= 27 || k % 9 != 6 {
            return;
        }
        let c = match t.variant() {
            Variant::Red => &mut self.own_red_sevens[k / 9],
            Variant::Rainbow => &mut self.own_rainbow_sevens[k / 9],
            _ => return,
        };
        if add {
            *c += 1;
        } else {
            *c -= 1;
        }
    }

    /// OBS_V2 の欄のための記録（今の観測の欄には使わない）
    fn track_x(&mut self, v: &ViewEvent) {
        // 表示牌のめくりは判断の牌を変えない：加槓のカンドラをすぐめくるルール（フィーバー）では、槍槓の判断がめくりの後に来る。
        // ほかのめくりの後の判断（暗槓など）では、めくりの前も後も同じ値
        if !matches!(v, ViewEvent::Dora { .. }) {
            self.missed_prev = self.missed;
        }
        match v {
            ViewEvent::Start {
                scores, kyotaku, ..
            } => {
                self.start_scores = scores.clone();
                self.start_kyotaku = *kyotaku;
            }
            ViewEvent::Discard { actor, tile, .. } => {
                self.last_actor = Some(*actor);
                self.last_tile = Some(*tile);
            }
            ViewEvent::Call {
                actor,
                tile,
                consumed,
                ..
            } => {
                let a = usize::from(*actor);
                for t in consumed.iter().chain(std::iter::once(tile)) {
                    self.meld_pocchi[a] += u8::from(t.variant() == Variant::Pocchi);
                    self.meld_tiles[a][t.kind().index()] += 1;
                    self.meld_red[a] += u8::from(t.is_red());
                    count_seven(&mut self.meld_sevens[a], *t);
                }
            }
            ViewEvent::Ankan {
                actor,
                consumed: Some(c),
            } => {
                let a = usize::from(*actor);
                for t in c {
                    self.meld_pocchi[a] += u8::from(t.variant() == Variant::Pocchi);
                    self.meld_tiles[a][t.kind().index()] += 1;
                    self.meld_red[a] += u8::from(t.is_red());
                    count_seven(&mut self.meld_sevens[a], *t);
                }
            }
            ViewEvent::Kakan { actor, tile } | ViewEvent::Kita { actor, tile, .. } => {
                let a = usize::from(*actor);
                self.meld_tiles[a][tile.kind().index()] += 1;
                self.meld_red[a] += u8::from(tile.is_red());
                count_seven(&mut self.meld_sevens[a], *tile);
                self.meld_pocchi[a] += u8::from(tile.variant() == Variant::Pocchi);
                self.last_actor = Some(*actor);
                self.last_tile = Some(*tile);
            }
            _ => {}
        }
    }
}

/// 役牌の副露の事実のビット（[`YAKUHAI_FACTS`]）：牌の種類 k をポン・槓した席 actor に付く役牌。自風は親から数えた席の風
fn yakuhai_bits(rules: &Rules, st: &State, actor: u8, k: TileKind) -> u8 {
    let i = k.index();
    let n = st.riichi.len();
    let mut b = 0u8;
    if (31..=33).contains(&i) {
        b |= 1 << (i - 31);
    }
    if i == st.bakaze {
        b |= 1 << 3;
    }
    if i == 27 + (usize::from(actor) + n - usize::from(st.oya)) % n {
        b |= 1 << 4;
    }
    if i == 30 && rules.kita.north_as_meld == mj_core::rules::NorthAsMeld::Yakuhai {
        b |= 1 << 5;
    }
    b
}

/// D-151：相手ごとの事実と卓の事実（[`Observation::opp_facts`]・[`Observation::table_facts`]）。見えている情報だけ
fn facts(st: &State, seat: u8, noten_total: f32) -> (Vec<f32>, Vec<f32>, Vec<f32>) {
    let n = st.riichi.len();
    let mut opp = vec![0f32; OPP_FACTS];
    let mut ext = vec![0f32; OPP_FACTS_EXT];
    for o in 1..n {
        let p = (usize::from(seat) + o) % n;
        let safe = st.disc_mask[p] | st.passed[p] | st.doujun[p];
        let f = &mut opp[(o - 1) * OPP_FACT_WIDTH..o * OPP_FACT_WIDTH];
        for (k, x) in f.iter_mut().enumerate().take(NUM_KINDS) {
            *x = f32::from(u8::from(safe & (1 << k) != 0));
        }
        f[NUM_KINDS] = f32::from(u8::from(st.riichi[p]));
        f[NUM_KINDS + 1] = f32::from(13 - 3 * st.melds[p].min(4)) / 13.0;
        let e = &mut ext[(o - 1) * OPP_FACT_EXT_WIDTH..o * OPP_FACT_EXT_WIDTH];
        for (k, x) in e.iter_mut().enumerate().take(NUM_KINDS) {
            *x = f32::from(u8::from(st.tsumo_only[p] & (1 << k) != 0));
        }
        for j in 0..YAKUHAI_FACTS {
            e[NUM_KINDS + j] = f32::from(st.yakuhai[p] >> j & 1);
        }
    }
    let table = vec![
        st.kyotaku as f32,
        f32::from(u8::from(st.riichi[usize::from(seat)])),
        noten_total,
        st.kyotaku.saturating_sub(st.riichi_accepted) as f32,
    ];
    (opp, ext, table)
}

impl State {
    fn new(rules: &Rules) -> Self {
        let n = usize::from(rules.table.num_players);
        Self {
            bakaze: 27,
            kyoku: 1,
            honba: 0,
            kyotaku: 0,
            oya: 0,
            scores: vec![0; n],
            own: [0; NUM_KINDS],
            own_red: [0; NUM_KINDS],
            drawn: None,
            wall: WallTracker::new(rules),
            discards: vec![Vec::new(); n],
            called_from: vec![0; n],
            riichi: vec![false; n],
            pending_reach: None,
            melds: vec![0; n],
            kita: vec![0; n],
            indicators: Vec::new(),
            visible: [0; NUM_KINDS],
            visible_new: [0; NEW_CANDS],
            own_new: [0; NEW_CANDS],
            ura_shown: 0,
            flipped: FlippedTiles::default(),
            last_turn: 0,
            own_sets: Vec::new(),
            own_meld_red: 0,
            own_red_sevens: [0; 3],
            own_rainbow_sevens: [0; 3],
            nuki: vec![[0; NUM_KINDS]; n],
            declared: vec![None; n],
            fever: None,
            meld_pocchi: vec![0; n],
            disc_mask: vec![0; n],
            last_discard: None,
            passed: vec![0; n],
            doujun: vec![0; n],
            riichi_accepted: 0,
            tsumo_only: vec![0; n],
            yakuhai: vec![0; n],
            last_actor: None,
            last_tile: None,
            start_scores: vec![0; n],
            start_kyotaku: 0,
            meld_tiles: vec![[0; NUM_KINDS]; n],
            meld_red: vec![0; n],
            meld_sevens: vec![[0; 2]; n],
            token_red: Vec::new(),
            missed: OwnMissed::default(),
            missed_prev: OwnMissed::default(),
            own_waits: 0,
        }
    }

    /// 自分の手の外に牌が 1 枚見えた
    fn see(&mut self, t: Tile) {
        self.visible[t.kind().index()] += 1;
        if let Some(i) = new_tile_slot(t) {
            self.visible_new[i] += 1;
        }
    }

    fn add_own(&mut self, t: Tile) {
        if let Some(i) = new_tile_slot(t) {
            self.own_new[i] += 1;
        }
        self.own[t.kind().index()] += 1;
        if t.is_red() {
            self.own_red[t.kind().index()] += 1;
        }
        self.count_seven(t, true);
    }

    fn remove_own(&mut self, t: Tile) {
        if let Some(i) = new_tile_slot(t) {
            self.own_new[i] -= 1;
        }
        self.own[t.kind().index()] -= 1;
        if t.is_red() {
            self.own_red[t.kind().index()] -= 1;
        }
        self.count_seven(t, false);
    }

    fn visible_with_own(&self) -> [u8; NUM_KINDS] {
        let mut v = self.visible;
        for k in 0..NUM_KINDS {
            v[k] = (v[k] + self.own[k]).min(4);
        }
        v
    }
}

/// 順位（1 始まり、同点は起家に近い方が上。`table.tie_break = seat_order` と同じ。
/// 局の途中の順位なので、起家は「東1局の親」＝席 0 とする）
fn ranks_of(scores: &[i32], _oya: u8) -> Vec<u8> {
    let n = scores.len();
    (0..n)
        .map(|i| {
            1 + (0..n)
                .filter(|&j| scores[j] > scores[i] || (scores[j] == scores[i] && j < i))
                .count() as u8
        })
        .collect()
}

/// 観測の `rules` 区画の項目の固定の表（2026-12-07、段 F1-0）：その時点のカタログの「打ち方に効く」項目（`Item::play`）を、カタログの順に、
/// 列挙はその時点の値の並びで。**`rules` 区画はこの表だけから作る**ので、カタログに項目や列挙の値を足しても `rules` 区画は変わらない
/// （今までのモデルと天鳳三麻・雀魂三麻の観測が 1 ビットも変わらない）。足した項目・値は [`rule_ext_features`]（`rules_ext`）に入る。
/// この表は書き換えない（テスト `rules_v1_table_is_frozen`）
#[derive(Debug, Clone, Copy)]
pub enum V1 {
    Bool,
    Int { points: bool },
    IntPerRank,
    Enum(&'static [&'static str]),
    EnumSet(&'static [&'static str]),
}

pub const RULES_V1: &[(&str, V1)] = &[
    ("table.num_players", V1::Int { points: false }),
    ("table.length", V1::Enum(&["single", "tonpuu", "hanchan"])),
    ("table.extension", V1::Enum(&["none", "sudden_death"])),
    ("table.extension_threshold", V1::Int { points: true }),
    ("table.extension_threshold_counts_kyotaku", V1::Bool),
    (
        "table.extension_last_wind",
        V1::Enum(&["east", "south", "west", "north"]),
    ),
    (
        "table.extension_renchan",
        V1::Enum(&["continue", "end_if_reached"]),
    ),
    ("table.oorasu_stop", V1::Enum(&["none", "auto"])),
    (
        "table.tobi",
        V1::Enum(&["none", "below_zero", "zero_or_below"]),
    ),
    ("table.tie_break", V1::Enum(&["seat_order", "split"])),
    ("table.leftover_kyotaku", V1::Enum(&["top", "discard"])),
    ("points.starting", V1::Int { points: true }),
    ("points.returning", V1::Int { points: true }),
    ("points.uma", V1::IntPerRank),
    (
        "points.tsumo_payment",
        V1::Enum(&["standard", "loss", "split"]),
    ),
    ("points.honba_ron", V1::Int { points: true }),
    ("points.honba_tsumo_each", V1::Int { points: true }),
    ("points.noten_penalty_total", V1::Int { points: true }),
    ("points.riichi_deposit", V1::Int { points: true }),
    ("points.kiriage_mangan", V1::Bool),
    ("points.kazoe_yakuman", V1::Bool),
    ("points.min_han", V1::Int { points: false }),
    ("points.double_wind_pair_fu", V1::Int { points: false }),
    ("points.rinshan_tsumo_fu", V1::Bool),
    ("tiles.manzu", V1::Enum(&["all", "terminals_only"])),
    ("tiles.red_fives.m", V1::Int { points: false }),
    ("tiles.red_fives.p", V1::Int { points: false }),
    ("tiles.red_fives.s", V1::Int { points: false }),
    ("wall.dora_indicator_slots", V1::Int { points: false }),
    ("wall.dead_wall", V1::Int { points: false }),
    ("wall.rinshan_max", V1::Int { points: false }),
    ("calls.chi", V1::Bool),
    ("calls.kuitan", V1::Bool),
    ("calls.atozuke", V1::Bool),
    (
        "calls.kuikae",
        V1::Enum(&["forbidden", "suji_allowed", "allowed"]),
    ),
    ("calls.haitei_call", V1::Bool),
    ("calls.max_ron", V1::Int { points: false }),
    ("calls.multi_ron_deposit", V1::Enum(&["upstream", "split"])),
    ("calls.furiten_on_yakuless_pass", V1::Bool),
    ("riichi.min_points", V1::Int { points: true }),
    ("riichi.requires_draw", V1::Bool),
    ("riichi.furiten_riichi", V1::Bool),
    (
        "riichi.ankan_after_riichi",
        V1::Enum(&["forbidden", "wait_unchanged", "form_unchanged"]),
    ),
    ("riichi.no_deposit_on_deal_in", V1::Bool),
    ("riichi.pure_karaten_riichi", V1::Bool),
    ("dora.ippatsu", V1::Bool),
    ("dora.ura", V1::Bool),
    ("dora.kan_dora", V1::Bool),
    ("dora.kan_ura", V1::Bool),
    (
        "dora.kan_dora_timing",
        V1::Enum(&[
            "ankan_immediate",
            "all_immediate",
            "all_delayed",
            "ankan_immediate_after_pass",
        ]),
    ),
    ("dora.kan_dora_on_kita", V1::Bool),
    ("dora.ippatsu_on_chankan", V1::Bool),
    ("kita.mode", V1::Enum(&["none", "nukidora"])),
    ("kita.mandatory", V1::Bool),
    ("kita.after_pon", V1::Bool),
    ("kita.after_riichi", V1::Enum(&["forbidden", "drawn_only"])),
    ("kita.ron_on_kita", V1::Bool),
    ("kita.ron_on_discard", V1::Bool),
    ("kita.ron_counts_as_chankan", V1::Bool),
    ("kita.breaks_ippatsu", V1::Bool),
    ("kita.ippatsu_on_kita_ron", V1::Bool),
    ("kita.breaks_first_turn", V1::Bool),
    ("kita.north_as_meld", V1::Enum(&["otakaze", "yakuhai"])),
    ("kita.dora_per_kita", V1::Int { points: false }),
    ("kita.furiten", V1::Bool),
    ("kita.pon_north", V1::Bool),
    ("kita.daiminkan_north", V1::Bool),
    ("kita.ankan_north", V1::Bool),
    ("draws.kyushu_kyuhai", V1::Bool),
    ("draws.suukaikan", V1::Bool),
    ("draws.all_riichi", V1::Bool),
    ("draws.same_wind_discards", V1::Bool),
    ("draws.all_ron", V1::Bool),
    ("draws.abortive_renchan", V1::Bool),
    ("draws.nagashi_mangan", V1::Bool),
    (
        "draws.nagashi_payment",
        V1::Enum(&["as_tsumo", "split_mangan"]),
    ),
    ("draws.nagashi_pays_honba", V1::Bool),
    ("draws.nagashi_takes_kyotaku", V1::Bool),
    ("draws.nagashi_with_own_calls", V1::Bool),
    ("draws.renchan", V1::Enum(&["agari", "tenpai", "always"])),
    (
        "draws.keishiki_tenpai",
        V1::Enum(&["any", "no_pure_karaten", "yaku_required"]),
    ),
    ("draws.noten_declaration", V1::Bool),
    ("yakuman.composite", V1::Bool),
    ("yakuman.double_special", V1::Bool),
    (
        "yakuman.pao",
        V1::EnumSet(&["daisangen", "daisuushii", "suukantsu"]),
    ),
    ("yakuman.pao_ron_split", V1::Bool),
    ("yakuman.pao_scope", V1::Enum(&["full", "pao_yaku_only"])),
    ("yakuman.pao_honba", V1::Enum(&["pao", "normal"])),
    (
        "yakuman.pao_tsumo_honba",
        V1::Enum(&["tsumo_total", "ron_amount"]),
    ),
    ("yakuman.kokushi_ron_on_ankan", V1::Bool),
];

fn v1_width(k: V1) -> usize {
    match k {
        V1::Bool | V1::Int { .. } => 1,
        V1::IntPerRank => 4,
        V1::Enum(v) | V1::EnumSet(v) => v.len(),
    }
}

fn push_value(f: &mut Vec<f32>, k: V1, v: &toml::Value, scale: f32) {
    match k {
        V1::Bool => f.push(f32::from(u8::from(v.as_bool().unwrap_or(false)))),
        V1::Int { points } => {
            let x = v.as_integer().unwrap_or(0) as f32;
            f.push(if points { x / scale } else { x / 10.0 });
        }
        V1::IntPerRank => {
            let a = v.as_array().cloned().unwrap_or_default();
            for i in 0..4 {
                f.push(a.get(i).and_then(|x| x.as_integer()).unwrap_or(0) as f32 / scale);
            }
        }
        V1::Enum(vals) => {
            let s = v.as_str().unwrap_or("");
            for name in vals {
                f.push(f32::from(u8::from(*name == s)));
            }
        }
        V1::EnumSet(vals) => {
            let a = v.as_array().cloned().unwrap_or_default();
            for name in vals {
                f.push(f32::from(u8::from(
                    a.iter().any(|x| x.as_str() == Some(name)),
                )));
            }
        }
    }
}

/// ルール設定の特徴（観測の `rules` 区画）：[`RULES_V1`] の項目を、表の順に数値にする
/// （真偽値は 0/1、整数は点の項目なら [`points_scale`]（天鳳三麻・雀魂三麻は 10000）で割るか 10 で割る、順位点は人数分、列挙は one-hot、集合は multi-hot）。
/// `rule_features` の各次元がどのルールの項目か（同じ項目の次元は同じキーが続く）。
/// 項目を足す前に学習したモデルを、足した後の観測で動かすとき（足した項目の次元を外す）に使う
pub fn rule_feature_keys() -> Vec<&'static str> {
    RULES_V1
        .iter()
        .flat_map(|&(key, k)| std::iter::repeat_n(key, v1_width(k)))
        .collect()
}

pub fn rule_features(rules: &Rules) -> Vec<f32> {
    features_v1(RULES_V1, &rules_to_table(rules), points_scale(rules))
}

/// [`RULES_V1`] にない「打ち方に効く」項目と、表の列挙・集合に後から足された値（観測の `rules_ext`。表にあるキーの足された値は
/// `キー=値` の名前で 1 次元ずつ）。今の `rules` 区画を伸ばさずにルールを足すための区画（OBSERVATION §5.5）。
/// 振り分けはカタログと [`RULES_V1`] だけで決まる（新しい項目に印を付ける手作業はない）
pub fn rule_ext_keys() -> Vec<String> {
    ext_keys(CATALOG, RULES_V1)
}

pub fn rule_ext_features(rules: &Rules) -> Vec<f32> {
    ext_features(
        CATALOG,
        RULES_V1,
        &rules_to_table(rules),
        points_scale(rules),
    )
}

/// `rules` 区画の値（表 `v1` だけから。カタログは見ない）
fn features_v1(v1: &[(&str, V1)], t: &toml::Table, scale: f32) -> Vec<f32> {
    let mut f = Vec::new();
    for &(key, k) in v1 {
        let v = lookup(t, key).unwrap_or_else(|| panic!("{key} missing"));
        push_value(&mut f, k, v, scale);
    }
    f
}

/// カタログで打ち方に効く（`play: true`）が、観測（`rules`・`rules_ext`・版 3 の `rules_x3`）に入れない項目。
/// 既定でない値の卓ではモデルを使わない（AI を外す、GAME_RULES_EDIT §3）。D-147 で今の観測を 1 ビットも変えないため。
/// `tiles.set`：Q-対戦-8 の答え 1a・2a（オーナー 2026-12-31、CUSTOM_TILES_PLAN §10）。`tools/check_key_lists.py`（フィーバーの持ち物）は、この一覧のキーに f10_rules_v1.rs の want の行を求めない（読む形はフィーバーが足す）
/// `alice.on_*`：段 2 の T5 の新しいアリス（Q-フィーバー-23 の答え a、オーナー 2027-01-01 18:50。学習の了解 learn.log 18:49）
/// `speed.enabled`：スピードアップモード（オーナーの答え 2027-01-02 18:20、Q-フィーバー-31。学習の了解 learn.log 19:20 への返事 20:28）
pub const NOT_OBSERVED: &[&str] = &[
    "tiles.set",
    "alice.on_riichi",
    "alice.on_closed",
    "alice.on_open",
    "speed.enabled",
];

/// カタログの項目の、`v1` での形（`v1` にない項目は None）と、`rules_ext` に入る形（[`NOT_OBSERVED`] は入れない）
fn ext_parts<'a>(cat: &'a [Item], v1: &[(&str, V1)]) -> Vec<(&'a Item, Option<V1>)> {
    cat.iter()
        .filter(|i| i.play && !NOT_OBSERVED.contains(&i.key))
        .map(|it| (it, v1.iter().find(|(k, _)| *k == it.key).map(|&(_, k)| k)))
        .collect()
}

fn full_kind(kind: Kind) -> (V1, Option<&'static [(&'static str, &'static str)]>) {
    match kind {
        Kind::Bool { .. } => (V1::Bool, None),
        Kind::Int { unit, .. } => (
            V1::Int {
                points: unit == "点",
            },
            None,
        ),
        // 秒の項目は対戦の画面だけが使い、打ち方に効く印を付けない（D-168。学習・観測に入れない）
        Kind::Seconds { .. } => unreachable!("time items are not play items"),
        Kind::IntPerRank { .. } => (V1::IntPerRank, None),
        Kind::Enum(vals) => (V1::Enum(&[]), Some(vals)),
        Kind::EnumSet(vals) => (V1::EnumSet(&[]), Some(vals)),
        Kind::TileRows => unreachable!("NOT_OBSERVED の項目は観測に入れない"),
    }
}

/// 列挙・集合の値のうち `rules_ext` に入るもの（`v1` にない項目なら全部、ある項目なら足された値だけ）
fn ext_values(it: &Item, old: Option<V1>) -> Vec<&'static str> {
    let (_, vals) = full_kind(it.kind);
    let old: &[&str] = match old {
        Some(V1::Enum(o) | V1::EnumSet(o)) => o,
        _ => &[],
    };
    vals.map(|v| {
        v.iter()
            .map(|(n, _)| *n)
            .filter(|n| !old.contains(n))
            .collect()
    })
    .unwrap_or_default()
}

fn ext_keys(cat: &[Item], v1: &[(&str, V1)]) -> Vec<String> {
    let mut out = Vec::new();
    for (it, old) in ext_parts(cat, v1) {
        let (k, vals) = full_kind(it.kind);
        match (old, vals) {
            (None, None) => out.extend(std::iter::repeat_n(it.key.to_string(), v1_width(k))),
            (None, Some(_)) => out.extend(ext_values(it, None).iter().map(|_| it.key.to_string())),
            (Some(_), Some(_)) => out.extend(
                ext_values(it, old)
                    .iter()
                    .map(|n| format!("{}={n}", it.key)),
            ),
            (Some(_), None) => {}
        }
    }
    out
}

fn ext_features(cat: &[Item], v1: &[(&str, V1)], t: &toml::Table, scale: f32) -> Vec<f32> {
    let mut f = Vec::new();
    for (it, old) in ext_parts(cat, v1) {
        let v = lookup(t, it.key).unwrap_or_else(|| panic!("{} missing", it.key));
        let (k, vals) = full_kind(it.kind);
        match (old, vals) {
            (None, None) => push_value(&mut f, k, v, scale),
            (_, Some(_)) => {
                let set: Vec<String> = match v.as_array() {
                    Some(a) => a
                        .iter()
                        .filter_map(|x| x.as_str().map(String::from))
                        .collect(),
                    None => v.as_str().map(|s| vec![s.to_string()]).unwrap_or_default(),
                };
                for n in ext_values(it, old) {
                    let count = set.iter().filter(|x| *x == n).count();
                    // 同じ牌を 2 回書ける集合（`fever.trigger_nuki`）は枚数 / 2（1m 2 枚 = 1、フィ萬 1 枚 = 0.5）。ほかはあるかどうか
                    f.push(if it.key == "fever.trigger_nuki" {
                        count as f32 / 2.0
                    } else {
                        f32::from(u8::from(count > 0))
                    });
                }
            }
            (Some(_), None) => {}
        }
    }
    f
}

#[cfg(test)]
mod rules_v1_tests {
    use super::*;

    const fn item(key: &'static str, kind: Kind) -> Item {
        Item {
            key,
            title: "",
            kind,
            desc: "",
            default: "",
            related: &[],
            play: true,
        }
    }

    const AB: &[(&str, &str)] = &[("a", ""), ("b", "")];
    const ABC: &[(&str, &str)] = &[("a", ""), ("b", ""), ("c", "")];

    /// 試しのカタログに項目を 1 つ足し、表にある列挙に値を 1 つ足しても、`rules` 区画（表だけから作る）は変わらず、
    /// `rules_ext` に足した項目と足した値だけが入る
    #[test]
    fn adding_items_or_enum_values_only_grows_rules_ext() {
        let v1: &[(&str, V1)] = &[("x.flag", V1::Bool), ("x.mode", V1::Enum(&["a", "b"]))];
        let before = [
            item("x.flag", Kind::Bool { on: "", off: "" }),
            item("x.mode", Kind::Enum(AB)),
        ];
        let after = [
            item("x.flag", Kind::Bool { on: "", off: "" }),
            item("x.mode", Kind::Enum(ABC)),
            item("x.new", Kind::Bool { on: "", off: "" }),
        ];
        let mut t: toml::Table = toml::from_str(
            "[x]
flag = true
mode = 'c'
new = true",
        )
        .unwrap();
        assert_eq!(
            features_v1(v1, &t, 10000.0),
            vec![1.0, 0.0, 0.0],
            "新しい値 c は rules 区画では全部 0"
        );
        assert!(ext_keys(&before, v1).is_empty());
        assert_eq!(
            ext_keys(&after, v1),
            vec!["x.mode=c".to_string(), "x.new".to_string()]
        );
        assert_eq!(ext_features(&after, v1, &t, 10000.0), vec![1.0, 1.0]);
        t["x"]
            .as_table_mut()
            .unwrap()
            .insert("mode".into(), toml::Value::String("a".into()));
        assert_eq!(features_v1(v1, &t, 10000.0), vec![1.0, 1.0, 0.0]);
        assert_eq!(ext_features(&after, v1, &t, 10000.0), vec![0.0, 1.0]);
    }
}
