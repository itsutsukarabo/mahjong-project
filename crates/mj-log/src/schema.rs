//! 牌譜（LOG_FORMAT v0.9）と注釈の**型**。TS の型（`web/packages/log-types`）はここから生成する（手書きしない。REPO_LAYOUT §2）。
//!
//! - 読み書きの本体（`write.rs`・`redact`・検証）は `serde_json::Value` で扱う。この型は、牌譜を型として読む側
//!   （牌譜の再生 [`crate::view`]、WASM、FE）のためのもの
//! - 牌は表記の文字列（`5pr`・`?` など）のまま持つ
//! - 型と実際の牌譜が食い違わないことは、サンプルとエンジンの対局の牌譜を「型で読んで書き戻すと同じ JSON になる」ことで確かめる（`tests/schema.rs`）
//! - TS の生成：`cargo test -p mj-log --features ts --test ts_types`（`MJ_UPDATE_TS=1` で書き出し、なしなら一致を確かめる）

use serde::{Deserialize, Deserializer, Serialize};
use std::collections::BTreeMap;

#[cfg(feature = "ts")]
use ts_rs::TS;

/// null と「キーがない」を区別する（`seed.game_seed` は全情報版で null、公開版ではキーがない）
fn double_option<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(d).map(Some)
}

/// 牌譜の1行（共通フィールド ＋ イベントの本体）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct LogEvent {
    pub game_id: String,
    /// 局番号（0 始まり）。対局全体のイベントは -1
    pub kyoku_idx: i32,
    pub event_idx: u32,
    #[serde(flatten)]
    pub body: Body,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Body {
    GameStart(GameStart),
    KyokuStart(KyokuStart),
    Tsumo(Tsumo),
    Dahai(Dahai),
    /// スピードアップモードの卓だけ（版 1.1、LOG_FORMAT §4.x）
    Yokoku(Yokoku),
    Reach(Reach),
    ReachAccepted(ReachAccepted),
    Chi(Call),
    Pon(Call),
    Daiminkan(Call),
    Ankan(Ankan),
    Kakan(Kakan),
    Kita(Kita),
    Dora(Dora),
    Hora(Hora),
    Ryukyoku(Ryukyoku),
    KyokuEnd(KyokuEnd),
    GameEnd(GameEnd),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Engine {
    pub name: String,
    pub version: String,
    pub git: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Seed {
    /// 全情報版：`"0x…"` か null（手で組んだ牌山）。席視点版・公開版：キーがない
    #[serde(
        default,
        deserialize_with = "double_option",
        skip_serializing_if = "Option::is_none"
    )]
    #[cfg_attr(feature = "ts", ts(optional, type = "string | null"))]
    pub game_seed: Option<Option<String>>,
    pub rng: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Player {
    pub seat: u8,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct GameStart {
    pub format_version: String,
    /// `full` / `seat:N` / `public`
    pub visibility: String,
    pub engine: Engine,
    /// `mj-core::rules::Rules` の JSON（キーは rules/*.toml と同じ）
    #[cfg_attr(feature = "ts", ts(type = "Record<string, Record<string, unknown>>"))]
    pub rules: serde_json::Value,
    pub seed: Seed,
    pub players: Vec<Player>,
}

/// 対戦の持ち時間：`GameStart.rules.time`（D-168、`rules/*.toml` の `[time]` と同じ）。時間は秒（0.1 刻み）。
/// 牌譜には既定（`enabled: false`・`0.0`・`0.0`）と違うキーだけ書く。`time` がない・キーがないときは既定の値
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
#[serde(deny_unknown_fields)]
pub struct TimeRules {
    /// 持ち時間を使うか（ないときは false）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub enabled: Option<bool>,
    /// 1 手ごとの持ち時間（秒。ないときは 0）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub per_action: Option<f64>,
    /// 予備の時間（秒。対局を通しての合計で、局をまたいで持ち越す。ないときは 0）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub reserve: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Wall {
    pub pile: Vec<String>,
    pub dora_indicators: Vec<String>,
    pub ura_indicators: Vec<String>,
    /// 段 F1-1b：嶺上牌の別の列（`rules.wall.layout = "fixed_rinshan"` のときだけ。LOG_FORMAT §4.2.1）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub rinshan: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct KyokuStart {
    pub bakaze: String,
    pub kyoku: u8,
    pub honba: u32,
    pub kyotaku: u32,
    pub oya: u8,
    pub scores: Vec<i32>,
    pub dora_indicator: String,
    /// 席ごとの配牌（見えない牌は `?`）
    pub tehais: Vec<Vec<String>>,
    /// 全情報版だけ
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub wall: Option<Wall>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub wall_salt: Option<String>,
    pub wall_commit: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Tsumo {
    pub actor: u8,
    pub pai: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub rinshan: Option<bool>,
    /// 予告牌のツモ（スピードアップモードの卓だけ、予告牌を引いた時だけ `true`。版 1.1）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub yokoku: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Dahai {
    pub actor: u8,
    pub pai: String,
    pub tsumogiri: bool,
}

/// 予告牌を取り置いた（スピードアップモードの卓だけ、鳴きの行の直後。版 1.1）。`pai` は席視点版・公開情報版では本人の版だけ
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Yokoku {
    pub actor: u8,
    pub pai: String,
    /// その人がもうツモって見ていた牌か（`true` なら、その前の `tsumo` の牌が手から外れる）
    pub seen: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Reach {
    pub actor: u8,
    /// フィーバーになる立直の宣言（「フィーバーリーチ」。v0.8、LOG_FORMAT §4.7）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub fever: Option<FeverStart>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct ReachAccepted {
    pub actor: u8,
    pub scores: Vec<i32>,
    pub kyotaku: u32,
    /// この立直でフィーバーに入った（v0.7、LOG_FORMAT §4.7）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub fever: Option<FeverStart>,
}

/// `reach.fever`（v0.8）・`reach_accepted.fever`（v0.7）・`kita.fever`（v0.9）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct FeverStart {
    /// ダブルフィーバー
    pub double: bool,
}

/// チー・ポン・大明槓
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Call {
    pub actor: u8,
    pub target: u8,
    pub pai: String,
    pub consumed: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Ankan {
    pub actor: u8,
    pub consumed: Vec<String>,
    /// D-146（v0.6）：直前にツモった牌を槓に使った。v0.5 以前の牌譜にはない（分からない）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub tsumogiri: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Kakan {
    pub actor: u8,
    pub pai: String,
    pub consumed: Vec<String>,
    /// D-146（v0.6）：加えた牌が直前にツモった牌
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub tsumogiri: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Kita {
    pub actor: u8,
    pub pai: String,
    /// D-146（v0.6）：抜いた北が直前にツモった北
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub tsumogiri: Option<bool>,
    /// 立直の後のこの抜きでフィーバーに入る（フィーバーの人ならダブルに上がる）。抜きが通った時に入り、ロンされたら入らない
    /// （v0.9、`fever.promote_on_kita`、LOG_FORMAT §4.7）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub fever: Option<FeverStart>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Dora {
    pub dora_indicator: String,
}

/// 副露・暗槓（`hora.hand.melds` と再生の卓の状態）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Meld {
    /// `chi` / `pon` / `daiminkan` / `kakan` / `ankan`
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub pai: Option<String>,
    pub consumed: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub target: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct HoraHand {
    pub tehai: Vec<String>,
    pub melds: Vec<Meld>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct YakuEntry {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub han: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub yakuman: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Hora {
    pub actor: u8,
    pub target: u8,
    pub pai: String,
    pub hand: HoraHand,
    pub yaku: Vec<YakuEntry>,
    pub han: u8,
    pub fu: u8,
    pub yakuman: u8,
    /// 点数の区分：`"none"`・`"mangan"`・`"haneman"`・`"baiman"`・`"sanbaiman"`・`"yakuman"`・`"kazoe_yakuman"`。
    /// エンジンが点数を決めたときの区分（切り上げ満貫・数え役満のルールを反映）。省略は記録なし（LOG_FORMAT §4）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub limit: Option<String>,
    pub points: i32,
    pub ura_indicators: Vec<String>,
    /// アリスでめくった牌（めくった順）。アリスのあるルール（`rules.alice.enabled`）の立直の和了にだけ書く（めくれる牌がなければ空の列）。
    /// 段 F1-3 で足した（LOG_FORMAT §4 のフィーバーの注）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub alice_flipped: Option<Vec<String>>,
    /// アリスの判定：`alice_alice`・`tulip_alice`・`tulip_tulip`（v0.7、LOG_FORMAT §4.7。下の 2 つも `alice_flipped` と同じときにある）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub alice_mode: Option<String>,
    /// ヒットの合計
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub alice_hits: Option<u32>,
    /// めくった 1 枚ごとの結果（`alice_flipped` と同じ順・同じ数）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub alice_steps: Option<Vec<AliceStep>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub pao: Option<u8>,
    /// 実際に引いた牌。白ポッチ・三元牌・牌の設定の卓の効果 6 の牌を `pai` の牌として和了したときだけ（v0.7）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub drawn: Option<String>,
    /// この和了の後も局が続くか（フィーバー。v0.7、フィーバーのルールの和了には必ずある）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub continues: Option<bool>,
    pub deltas: Vec<i32>,
    pub scores: Vec<i32>,
}

/// `hora.alice_steps` の 1 枚（v0.7）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct AliceStep {
    /// この 1 枚で足したヒット
    pub hits: u32,
    /// この 1 枚で転落カウントが減ったか
    pub fall: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Ryukyoku {
    pub reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub actor: Option<u8>,
    pub tenpai: Vec<bool>,
    /// 公開しない席は null
    pub hands: Vec<Option<Vec<String>>>,
    pub deltas: Vec<i32>,
    /// テンパイ賞の点の動き（`deltas` に含まれている）。フィーバーに入った局の流局にだけ、必ずある（v0.7、LOG_FORMAT §4.7）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub tenpai_bonus: Option<Vec<i32>>,
    pub scores: Vec<i32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct ChipItem {
    pub seat: u8,
    pub kind: String,
    pub count: i32,
    /// 効いた牌（`kind` が `tile` の時だけ。牌の設定の新しい形の牌譜、版 1.0。LOG_FORMAT §4.5）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub pai: Option<String>,
    /// 掛けた倍率（`kind` が `tile_mul` の時だけ。`count` は掛けて増えた分。版 1.0）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub mul: Option<u32>,
    /// 数えた和了者の持ち点（`kind` が `score_digit` の時だけ。版 1.0）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub score: Option<i32>,
    /// 持ち点の数字の一番大きいもの（`kind` が `score_digit` の時だけ。版 1.0）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub digit: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Chips {
    pub deltas: Vec<i32>,
    pub items: Vec<ChipItem>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct KyokuEnd {
    pub reason: String,
    /// レーキ（席ごとの払った点。`rules.rake.mode` が `none` でない牌譜〔フィーバー〕にだけある。段 F1-2、LOG_FORMAT §4）。
    /// `scores` はレーキを引いた後
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub rake: Option<Vec<i32>>,
    pub scores: Vec<i32>,
    pub kyotaku: u32,
    pub honba_next: u32,
    pub renchan: bool,
    pub chips: Chips,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct GameEnd {
    pub scores: Vec<i32>,
    pub ranks: Vec<u8>,
    pub settlement: Vec<i32>,
    pub tobi: Vec<bool>,
    pub chips_total: Vec<i32>,
}

/// 注釈（`*.annot.jsonl` の1行、LOG_FORMAT §6）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Annotation {
    pub game_id: String,
    pub kyoku_idx: i32,
    pub event_idx: u32,
    pub seat: u8,
    pub decision: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub choices: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub model: Option<String>,
    /// `[[行動, 確率], ...]`
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub policy: Option<Vec<(String, f64)>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub value: Option<f64>,
    /// 行動の選び方：`"sample"`（確率どおりに抽選）／`"greedy"`（一番確率の高い行動）。省略は記録なし（LOG_FORMAT §6）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub selection: Option<String>,
    /// 「フィーバーリーチ」になる立直の候補（鍵は `choices` と同じ表記）。省略は記録なし（LOG_FORMAT §6）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub fever_reaches: Option<BTreeMap<String, FeverStart>>,
}

/// JSONL を型で読む（1行目からの行番号付きのエラー）
pub fn parse_events(text: &str) -> Result<Vec<LogEvent>, String> {
    text.lines()
        .enumerate()
        .filter(|(_, l)| !l.trim().is_empty())
        .map(|(i, l)| serde_json::from_str(l).map_err(|e| format!("line {}: {e}", i + 1)))
        .collect()
}

pub fn parse_annotations(text: &str) -> Result<Vec<Annotation>, String> {
    text.lines()
        .enumerate()
        .filter(|(_, l)| !l.trim().is_empty())
        .map(|(i, l)| serde_json::from_str(l).map_err(|e| format!("line {}: {e}", i + 1)))
        .collect()
}
