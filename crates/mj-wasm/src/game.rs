//! 対戦モード（段 G1、docs/spec/GAME_PROTOCOL.md）：ブラウザの Worker の中で 1 局戦を進める受け口。
//!
//! - ルールは天鳳三麻（1 局戦・半荘）と、フィーバー三麻（1 局戦だけ。卓の状態のフィーバーの欄は mj-log の `TableView` のもの）
//! - 局を進めるのは mj-core の `Game`、人の選択肢は `Kyoku::human_choices`、人の行動は `Action::parse_human`（D-148）、
//!   相手は mj-bots の `RuleBot`、観測は mj-features の `Observer`（D-043：観測を作る実装は 1 つだけ）。ルールはここでも書かない
//! - 画面へ渡すのは人の席から見てよいものだけ：席視点版の牌譜（`mj_log::redact`）と、それだけから作った卓の状態
//!   （`mj_log::view`）、人の選択肢、北抜き・暗槓・加槓で「ツモった牌を使ったか」（GAME_UI §3。卓で見える動き）。
//!   牌山・他家の手牌・他家のツモは出さない。全情報版の牌譜は対局が終わってからだけ渡す（保存・再生用）
//! - 同じ種・同じ塩・同じ行動の列からは同じ牌譜になる（決定論。原則：牌譜が全工程の契約）

use mj_bots::RuleBot;
use std::cell::RefCell;
use std::collections::VecDeque;
use std::rc::Rc;

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::{Rejected, Submit};
use mj_core::rules::{Rules, TimeRules, presets};
use mj_core::tile::{Tile, TileKind};
use mj_features::obs::{Observer, RewardInput};

use mj_log::view::Replay;
use mj_log::write::{GameMeta, game_log};
use mj_log::{Viewer, redact};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::drawn;

/// 対戦モードのルール：天鳳三麻の 1 局戦（GAME_PROTOCOL §2）
pub fn game_rules() -> Rules {
    game_rules_for(Length::Single)
}

/// 対局の形（GAME_PROTOCOL §2）：1 局戦・東風戦・半荘（東南戦）。東風戦は第29版（詳細設定）から
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Length {
    Single,
    Tonpuu,
    Hanchan,
}

impl Length {
    pub fn parse(s: &str) -> Result<Length, String> {
        match s {
            "single" => Ok(Length::Single),
            "tonpuu" => Ok(Length::Tonpuu),
            "hanchan" => Ok(Length::Hanchan),
            _ => Err(format!("length {s:?} is not single, tonpuu or hanchan")),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Length::Single => "single",
            Length::Tonpuu => "tonpuu",
            Length::Hanchan => "hanchan",
        }
    }
}

/// 対局の形ごとのルール：天鳳三麻のプリセット（半荘はプリセットのまま `table.length = "hanchan"`、西入あり）。1 局戦は長さだけ替える。
/// 当面は凍結した直す前の値（`tenhou-sanma-v1`。s3@u560 が直す前の本場で学んだため。新しいルールへの切り替えはオーナーが決める、
/// 2026-12-18、SANMA_RULES_FIX_PLAN §6 の 3）
pub fn game_rules_for(length: Length) -> Rules {
    match length {
        Length::Single => presets::with(&presets::tenhou_sanma_v1(), SINGLE),
        Length::Tonpuu => presets::with(&presets::tenhou_sanma_v1(), TONPUU),
        Length::Hanchan => presets::tenhou_sanma_v1(),
    }
}

/// 対局のルールのプリセット（GAME_PROTOCOL §2 の `config.rules`）。名前はプリセットの `meta.id`。
/// ただし `tenhou-sanma` は、当面は凍結の `tenhou-sanma-v1` の値で打つ（`game_rules_for`。やり取りの名前は変えない）。
/// `tenhou-yonma` は天鳳の段位戦 4 人打ち（`rules/tenhou-yonma.toml`、YONMA_PLAN。半荘はプリセットのまま、1 局戦は長さだけ替える。
/// 対戦の画面に出す形は画面の側の表で決める：GAME_PROTOCOL §2）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Preset {
    Tenhou,
    Fever,
    Yonma,
}

impl Preset {
    pub fn parse(s: &str) -> Result<Preset, String> {
        match s {
            "tenhou-sanma" => Ok(Preset::Tenhou),
            "fever-sanma" => Ok(Preset::Fever),
            "tenhou-yonma" => Ok(Preset::Yonma),
            _ => Err(format!(
                "rules {s:?} is not tenhou-sanma, fever-sanma or tenhou-yonma"
            )),
        }
    }

    /// やり取りの名前（出し方の表の基本の名前と同じ）
    pub fn name(self) -> &'static str {
        match self {
            Preset::Tenhou => "tenhou-sanma",
            Preset::Fever => "fever-sanma",
            Preset::Yonma => "tenhou-yonma",
        }
    }

    /// このプリセットと対局の形のルール。フィーバーは 1 局戦だけ（`rules/fever-sanma.toml` の `table.length`）
    pub fn rules(self, length: Length) -> Result<Rules, String> {
        match (self, length) {
            (Preset::Tenhou, _) => Ok(game_rules_for(length)),
            (Preset::Fever, Length::Single) => Ok(presets::fever_sanma()),
            (Preset::Fever, Length::Hanchan | Length::Tonpuu) => {
                Err("rules fever-sanma has only the single length".into())
            }
            (Preset::Yonma, Length::Hanchan) => Ok(presets::tenhou_yonma()),
            (Preset::Yonma, Length::Single) => Ok(presets::with(&presets::tenhou_yonma(), SINGLE)),
            (Preset::Yonma, Length::Tonpuu) => Ok(presets::with(&presets::tenhou_yonma(), TONPUU)),
        }
    }
}

const SINGLE: &str = "[table]\nlength = 'single'";
const TONPUU: &str = "[table]\nlength = 'tonpuu'";

/// 詳細設定のルール（GAME_PROTOCOL 第29版の `start.config.rules` の `{base, edits}`。基本は [`Config::rules`]）
#[derive(Debug, Clone, PartialEq)]
pub struct Detail {
    /// 基本のプリセットと違う値だけ（[`crate::rules_edit::Edits`]）
    pub edits: crate::rules_edit::Edits,
    /// 古い `start.config.length` も書いてあったか（移る間だけ読む。ルールの `table.length` と違えば断る）
    pub length_given: bool,
}

/// 対局のルール（GAME_PROTOCOL §2・§5.3、第29版）。名前の形は今までどおり（長さを替え、持ち時間を上書き。テストの口
/// 〔画面の URL の time=〕もこれを使う。フィーバー三麻の持ち時間を変えさせないのは画面と友人戦のサーバー：CUSTOM_RULES_PLAN §2.1）。`{base, edits}` の形は出し方の表の `rules_full` で作り、
/// 古い長さ・持ち時間の欄があってルールの値と違えば断る
pub fn rules_for(
    preset: Preset,
    detail: Option<&Detail>,
    length: Length,
    time: Option<TimeRules>,
) -> Result<Rules, String> {
    let Some(d) = detail else {
        let mut rules = preset.rules(length)?;
        if let Some(t) = time {
            // 対局の前の設定で上書きする（牌譜の game_start.rules に実際の値が残る）。範囲はエンジンの確かめのまま（D-168）
            if t.enabled && t.per_action.0 == 0 && t.reserve.0 == 0 {
                return Err("time: per_action and reserve cannot both be 0".into());
            }
            rules.time = t;
            rules.validate().map_err(|e| format!("time: {e}"))?;
        }
        return Ok(rules);
    };
    let rules = crate::rules_edit::Table::repo().rules_full(preset.name(), &d.edits)?;
    if d.length_given && rules.table.length.as_str() != length.as_str() {
        return Err(format!(
            "length {} differs from table.length {} of the rules",
            length.as_str(),
            rules.table.length.as_str()
        ));
    }
    if let Some(t) = time
        && t != rules.time
    {
        return Err("time differs from time.* of the rules".into());
    }
    Ok(rules)
}

/// 移る間の古い形（名前・長さ・持ち時間の JSON）を `{base, edits}` に直す（GAME_PROTOCOL 第29版。友人戦の部屋のファイルと古い `set_rules`）。
/// `edits` はプリセットと違う値だけ。直した形がもう 1 度 `rules_full` を通ることも確かめる（通らなければ理由）
pub fn detail_of(
    rules: &str,
    length: &str,
    time: Option<&str>,
) -> Result<(String, crate::rules_edit::Edits), String> {
    let preset = Preset::parse(rules)?;
    let time = time
        .map(|t| serde_json::from_str::<TimeRules>(t).map_err(|e| format!("time: {e}")))
        .transpose()?;
    let r = rules_for(preset, None, Length::parse(length)?, time)?;
    let t = crate::rules_edit::Table::repo();
    let edits = t.edits_of(preset.name(), &r)?;
    let back = t.rules_full(preset.name(), &edits)?;
    if back != r {
        return Err(format!(
            "{rules} with these values cannot be written as {{base, edits}}"
        ));
    }
    Ok((preset.name().to_string(), edits))
}

/// `rules`（名前か `{base, edits}` の JSON）を読む。名前は省くと天鳳三麻
pub fn parse_rules_spec(
    v: Option<&Value>,
) -> Result<(Preset, Option<crate::rules_edit::Edits>), String> {
    match v {
        None | Some(Value::Null) => Ok((Preset::Tenhou, None)),
        Some(Value::String(s)) => Ok((Preset::parse(s)?, None)),
        Some(Value::Object(o)) => {
            if let Some(k) = o.keys().find(|k| !matches!(k.as_str(), "base" | "edits")) {
                return Err(format!("rules: unknown field {k}"));
            }
            let base = o
                .get("base")
                .and_then(Value::as_str)
                .ok_or("rules.base (a name) is missing")?;
            let edits = match o.get("edits") {
                None | Some(Value::Null) => crate::rules_edit::Edits::new(),
                Some(e) => crate::rules_edit::edits_from_json(&e.to_string())?,
            };
            Ok((Preset::parse(base)?, Some(edits)))
        }
        Some(_) => Err("rules: not a name or {base, edits}".into()),
    }
}

/// ルールの卓の形（`rules_shape` の中身）：人数・チーがあるか・北抜きがあるか
pub fn rules_shape(r: &Rules) -> Value {
    json!({
        "num_players": r.table.num_players,
        "chi": r.calls.chi,
        "kita": r.kita.mode != mj_core::rules::KitaMode::None,
    })
}

/// 対局を始めるときの設定（GAME_PROTOCOL §3 の `start`）。種と塩は画面の側が `crypto.getRandomValues` で作って渡す
#[derive(Debug, Clone)]
pub struct Config {
    /// 牌山の種（`chacha8-v1`。牌譜の `seed.game_seed` に残る）
    pub seed: u64,
    /// 人の席（絶対席番号）
    pub human_seat: u8,
    /// 牌山のコミットの塩（16 バイトの 16 進 32 文字。LOG_FORMAT §4.6：暗号論的な乱数で、種から作らない）
    pub salt: String,
    pub game_id: String,
    /// 席の名前（絶対席番号の順）
    pub players: Vec<String>,
    /// 牌譜の `engine.git`（WASM を作ったときのコミット。画面の側が build-info から渡す）
    pub engine_git: String,
    /// 相手の観測の報酬の区画に入れるプリセット（mj-features の reward。None なら学習で最も多く使われたもの：model.rs）
    pub reward_preset: Option<String>,
    /// 対局の形（既定は 1 局戦）
    pub length: Length,
    /// ルールのプリセット（既定は天鳳三麻）
    pub rules: Preset,
    /// 持ち時間（`start.config.time`。None ならルールのまま。GAME_UI §9.16。第29版からは移る間だけ）
    pub time: Option<TimeRules>,
    /// 詳細設定の形（第29版の `rules: {base, edits}`）。None なら名前の形
    pub detail: Option<Detail>,
}

impl Config {
    pub fn from_json(text: &str) -> Result<Config, String> {
        let v: Value = serde_json::from_str(text).map_err(|e| format!("start: {e}"))?;
        let seed_hex = v["seed"]
            .as_str()
            .ok_or("start.seed (hex string) is missing")?;
        let seed = u64::from_str_radix(seed_hex.trim_start_matches("0x"), 16)
            .map_err(|e| format!("start.seed: {e}"))?;
        let human_seat = v["human_seat"]
            .as_u64()
            .ok_or("start.human_seat is missing")? as u8;
        let salt = v["salt"]
            .as_str()
            .ok_or("start.salt is missing")?
            .to_string();
        let game_id = v["game_id"]
            .as_str()
            .ok_or("start.game_id is missing")?
            .to_string();
        let players = v["players"]
            .as_array()
            .ok_or("start.players is missing")?
            .iter()
            .map(|p| {
                p.as_str()
                    .map(str::to_string)
                    .ok_or("start.players: not a string")
            })
            .collect::<Result<Vec<_>, _>>()?;
        let engine_git = v["engine_git"].as_str().unwrap_or("unknown").to_string();
        let reward_preset = v["reward_preset"].as_str().map(str::to_string);
        let length_given = !matches!(v.get("length"), None | Some(Value::Null));
        let length = Length::parse(v["length"].as_str().unwrap_or("single"))?;
        let (rules, edits) = parse_rules_spec(v.get("rules")).map_err(|e| format!("start.{e}"))?;
        let detail = edits.map(|edits| Detail {
            edits,
            length_given,
        });
        let time = match v.get("time") {
            None | Some(Value::Null) => None,
            Some(t) => Some(
                serde_json::from_value::<TimeRules>(t.clone())
                    .map_err(|e| format!("start.time: {e}"))?,
            ),
        };
        Ok(Config {
            reward_preset,
            length,
            rules,
            time,
            detail,
            seed,
            human_seat,
            salt,
            game_id,
            players,
            engine_git,
        })
    }
}

/// 局を進める側（Worker の中）。人の席の判断は `human`、相手の席の判断は `bots` に出る
pub struct Session {
    game: Game,
    /// 対局の種（抽選の相手の乱数を作るため。[`Session::sample_unit`]）
    seed: u64,
    /// 進めた判断ポイントの数（抽選の乱数の「判断の番号」）
    steps: u64,
    /// 人の席（1 人の対局なら 1 つ。オンライン対戦は 2〜3 つ：GAME_PROTOCOL §5.6）。席ごとの値はこの中だけに持つ
    humans: Vec<Human>,
    salt: String,
    meta: GameMeta,
    bot: RuleBot,
    observer: Observer,
    reward: RewardInput,
    reward_preset: String,
    /// 今の局面の牌譜の写し（全情報版と席視点版）。卓が進むとき（[`Session::act`] の `game.step` の前）に捨てる。
    /// 1 つの局面で `update`・`send_plan`・`position` が何度も呼ばれ、そのたびに半荘の始めから作り直すと重いため
    logs: RefCell<LogCache>,
}

/// [`Session`] の牌譜の写し。中身は今の局面から決まる（`game`・`meta`・`salt` だけから作る）
#[derive(Default)]
struct LogCache {
    full: Option<Rc<Vec<Value>>>,
    seats: Vec<(u8, Rc<Vec<Value>>)>,
}

/// 人の席 1 つの値（時計・全抜き・判断の番号）
#[derive(Debug, Clone)]
struct Human {
    seat: u8,
    /// 人の全抜き（GAME_UI §9.1 C）の途中なら、その予定
    nuki: Option<NukiPlan>,
    /// 今の人の判断が、全抜きが途中で止まった所か（`update` の `nuki_stopped`）
    nuki_stopped: bool,
    /// 人の残りの予備の時間（0.1 秒の整数）。対局の始めに満タン、局をまたいで持ち越す（GAME_UI §9.16）
    reserve: u32,
    /// 人が答えた判断の数（`update` の `decision`）。ほかの席だけの判断は数えない（番号の飛びからほかの席の判断が分からないように）
    steps: u64,
}

/// 持ち時間の今の残り（0.1 秒の整数）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClockView {
    /// 人の判断の番号（[`Session::human_decision`]）
    pub decision: u64,
    /// 今の 1 手の残り
    pub mv: u32,
    pub reserve: u32,
    pub timed_out: bool,
}

/// 全抜きの予定。エンジンと牌譜には 1 枚ずつの抜きとして渡す
#[derive(Debug, Clone)]
struct NukiPlan {
    /// これから抜く牌（人の表記。前から順）。押した時点の枚数で決め、嶺上で引いた牌は足さない
    left: VecDeque<String>,
    /// 今の抜きに、他の席が行動できたか
    asked: bool,
}

/// 今の判断ポイント（GAME_PROTOCOL §4）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pending {
    /// 人の選択肢（人の表記、DECISION_POINTS §5。人の判断がなければ None）
    pub human: Option<Vec<String>>,
    /// 相手の席と、その選択肢（AI・ボットの表記）
    pub bots: Vec<(u8, Vec<String>)>,
}

/// 今の判断ポイントの、人の席が複数ある形（[`Session::pending_all`]）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingAll {
    /// 人の席と、その選択肢（人の表記）
    pub humans: Vec<(u8, Vec<String>)>,
    /// AI の席と、その選択肢（AI・ボットの表記）
    pub bots: Vec<(u8, Vec<String>)>,
}

/// スピードアップモードの今の判断ポイント（[`Session::speed_pending`]）
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
pub struct SpeedPending {
    /// 今の局の番号（申し出に付けて返す：[`Session::submit`]）
    pub kyoku_idx: u64,
    /// 開いている打牌の窓（[`mj_core::kyoku::Kyoku::speed_window`]）
    pub window: Option<u32>,
    /// `DrawOpen` を待っている打牌の窓（[`mj_core::kyoku::Kyoku::draw_open_window`]）
    pub draw_open: Option<u32>,
    /// いったん受け付けたロン・鳴きがあり、次の人の手番を待たせているか
    pub turn_held: bool,
    pub decisions: Vec<SpeedPendingDecision>,
}

/// スピードアップモードの判断ポイント 1 つ
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct SpeedPendingDecision {
    pub seat: u8,
    pub window: u32,
    /// 人の席か（`choices` が人の表記か）
    pub human: bool,
    pub choices: Vec<String>,
}

/// スピードアップモードの申し出（[`Session::submit`]。JSON は `{kind: "act", seat, window, action}`・`{kind: "draw_open", window}`・
/// `{kind: "timeout", seat, window}`）
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum SpeedSubmit {
    Act {
        seat: u8,
        window: u32,
        action: String,
    },
    DrawOpen {
        window: u32,
    },
    Timeout {
        seat: u8,
        window: u32,
    },
}

/// 断った理由の名前（[`Session::submit`] の返り）
pub fn rejected_name(r: Rejected) -> &'static str {
    match r {
        Rejected::Late => "late",
        Rejected::NotAChoice => "not_a_choice",
        Rejected::Held => "held",
        Rejected::NotSpeed => "not_speed",
    }
}

/// 行動の表記を読む（人の席は人の表記、AI の席は AI の表記。選択肢にあるかは見ない）
fn parse_named(s: &str, human: bool) -> Result<Action, String> {
    if human {
        Action::parse_human(s).map_err(|e| e.to_string())
    } else {
        s.parse::<Action>()
            .map_err(|e: mj_core::action::ParseActionError| e.to_string())
    }
}

/// 送った後に入れる待ちの種類（長さを決めるのは Worker。GAME_PROTOCOL §5.1）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Wait {
    /// 打牌の後（次のツモ・ポン・ロンなどを見せるまで）
    Discard,
    /// 相手の手番（ツモ・ポンの後、行動を見せるまで）
    Turn,
    /// 人の抜き・暗槓・加槓の後（嶺上のツモか、相手のロンを見せるまで）
    Replacement,
    /// 結果の窓の後：どのルールでも和了と流局の後（1 人の対局も人の席が複数の卓も。GAME_PROTOCOL §5.8・§5.9）。同時の和了は 1 人ずつ
    Win,
}

impl Wait {
    pub fn name(self) -> &'static str {
        match self {
            Wait::Discard => "discard",
            Wait::Turn => "turn",
            Wait::Replacement => "replacement",
            Wait::Win => "win",
        }
    }
}

/// 1 回の `update` で送る所（席視点版の牌譜の `to` 行目の手前まで）と、送った後の待ち
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SendStep {
    pub to: usize,
    pub wait: Option<Wait>,
}

/// 抽選の乱数の用途の名前（牌山の種の使い方と混ざらないように）
const SAMPLE_DOMAIN: &[u8] = b"mj-game/opponent-sample/v1";

impl Session {
    /// 人の席が 1 つの対局（`cfg.human_seat`。画面の Worker）
    pub fn new(cfg: Config) -> Result<Session, String> {
        let seat = cfg.human_seat;
        Session::with_humans(cfg, &[seat])
    }

    /// 人の席が複数ある対局（オンライン対戦のサーバー）。`cfg.human_seat` は使わない
    pub fn with_humans(cfg: Config, seats: &[u8]) -> Result<Session, String> {
        let rules = rules_for(cfg.rules, cfg.detail.as_ref(), cfg.length, cfg.time)?;
        Self::with_rules(rules, cfg, seats)
    }

    /// [`Session::with_humans`] の、ルールを直に渡す形（`cfg` の rules・length・time・detail は使わない）。WASM には出さない。
    /// 詳細設定に出していないキー（スピードアップモードの `speed.*`：rules/edit/table.toml の hidden）の卓を、mj-wasm のテストで作るため
    pub fn with_rules(rules: Rules, cfg: Config, seats: &[u8]) -> Result<Session, String> {
        let reserve = rules.time.reserve.0;
        let n = rules.table.num_players;
        if let Some(x) = seats.iter().find(|x| **x >= n) {
            return Err(format!("human_seat {x} is not a seat (0..{n})"));
        }
        if seats.is_empty() || (1..seats.len()).any(|i| seats[..i].contains(&seats[i])) {
            return Err("human seats: one or more different seats".into());
        }
        if cfg.salt.len() != 32 || !cfg.salt.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("salt must be 32 hex characters (16 random bytes)".into());
        }
        if cfg.players.len() != usize::from(n) {
            return Err(format!("players must have {n} names"));
        }
        if cfg.game_id.is_empty() {
            return Err("game_id is empty".into());
        }
        let observer = Observer::new(&rules);
        let bot = RuleBot::new(&rules);
        let reward_preset = cfg
            .reward_preset
            .clone()
            .unwrap_or_else(|| crate::model::default_reward_preset_for(&rules).to_string());
        let reward = crate::model::reward_input(&reward_preset, &rules)?;
        Ok(Session {
            game: Game::new(rules, WallSource::Seed(cfg.seed)),
            seed: cfg.seed,
            steps: 0,
            humans: seats
                .iter()
                .map(|&seat| Human {
                    seat,
                    nuki: None,
                    nuki_stopped: false,
                    reserve,
                    steps: 0,
                })
                .collect(),
            salt: cfg.salt.to_lowercase(),
            // mj-log の組み立て（GameMeta::new、80592a8）を使う。欄が増えても直すのは mj-log の 1 か所
            meta: GameMeta::new(
                cfg.game_id,
                cfg.players,
                env!("CARGO_PKG_VERSION").to_string(),
                cfg.engine_git,
            ),
            bot,
            observer,
            reward,
            reward_preset,
            logs: RefCell::default(),
        })
    }

    /// 人の席（1 人の対局の口はどれもこの席。複数なら先に渡した席）
    pub fn human_seat(&self) -> u8 {
        self.humans[0].seat
    }

    pub fn human_seats(&self) -> Vec<u8> {
        self.humans.iter().map(|h| h.seat).collect()
    }

    fn is_human(&self, seat: u8) -> bool {
        self.humans.iter().any(|h| h.seat == seat)
    }

    fn human(&self, seat: u8) -> Result<&Human, String> {
        self.humans
            .iter()
            .find(|h| h.seat == seat)
            .ok_or_else(|| format!("seat {seat} is not a human seat"))
    }

    fn human_mut(&mut self, seat: u8) -> Result<&mut Human, String> {
        self.humans
            .iter_mut()
            .find(|h| h.seat == seat)
            .ok_or_else(|| format!("seat {seat} is not a human seat"))
    }

    pub fn is_over(&self) -> bool {
        self.game.is_over()
    }

    /// 全情報版の牌譜（中で使うだけ。画面へは [`Session::finished_log`] で、終わってから）
    fn full_events(&self) -> Vec<Value> {
        self.full_lines().as_ref().clone()
    }

    /// [`Session::full_events`] の写し（今の局面で 1 度だけ作る）
    fn full_lines(&self) -> Rc<Vec<Value>> {
        if let Some(x) = &self.logs.borrow().full {
            return x.clone();
        }
        let salt = self.salt.clone();
        let x = Rc::new(game_log(&self.game, &self.meta, &mut |_| salt.clone()));
        self.logs.borrow_mut().full = Some(x.clone());
        x
    }

    /// 席 `seat` の席視点版の写し（今の局面で席ごとに 1 度だけ作る。人の席かは呼ぶ側で確かめる）
    fn seat_lines(&self, seat: u8) -> Result<Rc<Vec<Value>>, String> {
        if let Some((_, x)) = self.logs.borrow().seats.iter().find(|(s, _)| *s == seat) {
            return Ok(x.clone());
        }
        let x = Rc::new(redact(&self.full_lines(), Viewer::Seat(seat)).map_err(|e| e.0)?);
        self.logs.borrow_mut().seats.push((seat, x.clone()));
        Ok(x)
    }

    /// 人の席の席視点版の牌譜
    pub fn seat_events(&self) -> Result<Vec<Value>, String> {
        self.seat_events_of(self.human_seat())
    }

    /// 人の席 `seat` の席視点版の牌譜（人でない席のものは渡さない）
    pub fn seat_events_of(&self, seat: u8) -> Result<Vec<Value>, String> {
        self.human(seat)?;
        Ok(self.seat_lines(seat)?.as_ref().clone())
    }

    /// 今の判断ポイント（人の席が 1 つの形）
    pub fn pending(&self) -> Pending {
        let p = self.pending_all();
        let me = self.human_seat();
        Pending {
            human: p.humans.into_iter().find(|(s, _)| *s == me).map(|x| x.1),
            bots: p.bots,
        }
    }

    /// 今の判断ポイント（人の席が複数の形）
    pub fn pending_all(&self) -> PendingAll {
        let mut humans = Vec::new();
        let mut bots = Vec::new();
        for d in self.game.decisions() {
            if self.is_human(d.seat) {
                let k = self.game.current_kyoku();
                humans.push((
                    d.seat,
                    k.human_choices(d.seat)
                        .iter()
                        .map(ToString::to_string)
                        .collect(),
                ));
            } else {
                bots.push((d.seat, d.choices.iter().map(ToString::to_string).collect()));
            }
        }
        PendingAll { humans, bots }
    }

    /// 人の席 `seat` の選択肢（人の表記。その席の判断がなければ None）
    fn choices_of(&self, seat: u8) -> Option<Vec<String>> {
        self.pending_all()
            .humans
            .into_iter()
            .find(|(s, _)| *s == seat)
            .map(|x| x.1)
    }

    fn decision(&self, seat: u8) -> Result<&mj_core::kyoku::Decision, String> {
        self.game
            .decisions()
            .iter()
            .find(|d| d.seat == seat)
            .ok_or_else(|| format!("seat {seat} has no decision now"))
    }

    /// RuleBot の行動（AI・ボットの表記）。人の席にも使える（Worker の中の自己対戦の確かめ用）
    pub fn rulebot(&self, seat: u8) -> Result<String, String> {
        let d = self.decision(seat)?;
        Ok(self.bot.choose(self.game.current_kyoku(), d).to_string())
    }

    /// 相手の観測の報酬の区画に入れたプリセット
    pub fn reward_preset(&self) -> &str {
        &self.reward_preset
    }

    /// 相手の席のモデルの入力（ONNX_EXPORT §2.1 の全部。観測は mj-features：D-043）。G3 でモデルに渡す
    pub fn model_inputs(&self, seat: u8) -> Result<crate::model::ModelInputs, String> {
        if self.is_human(seat) {
            return Err("observations are for the opponents' seats".into());
        }
        let d = self.decision(seat)?;
        // 番号のない手は外す（学習の drop_idless と同じ。今の卓では何も外さない）。全部に番号がなければ観測は作らない（`observation` の `auto`）
        let choices = crate::model::drop_idless(self.game.rules(), &d.choices).map_err(|a| {
            format!("no choice of seat {seat} has an action id ({a} is played as it is)")
        })?;
        let k = self.game.current_kyoku();
        // 広い卓（フィーバー三麻）のモデルは観測の版 3 の足した配列とフィーバーの事実も読む（fever2b、2026-12-31）
        Ok(crate::model::ModelInputs::observe_for(
            &self.observer,
            k.events(),
            seat,
            &choices,
            &self.reward,
            crate::model::action_count(self.game.rules()) == mj_features::wide::NUM_ACTIONS_WIDE,
        ))
    }

    /// 相手の席の観測（JSON）：選択肢と、モデルの入力の全部
    pub fn observation(&self, seat: u8) -> Result<Value, String> {
        let d = self.decision(seat)?;
        // 選択肢の全部に番号がない（広い卓だけ）：方策に渡さずに一番小さい手を打つ（学習の drop_idless と同じ）。モデルの入力は作らない
        if let Err(a) = crate::model::drop_idless(self.game.rules(), &d.choices) {
            return Ok(json!({
                "seat": seat,
                "choices": d.choices.iter().map(ToString::to_string).collect::<Vec<_>>(),
                "auto": a.to_string(),
            }));
        }
        let mut v = self.model_inputs(seat)?.to_json();
        v["seat"] = json!(seat);
        v["choices"] = json!(
            d.choices
                .iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
        );
        Ok(v)
    }

    /// 判断ポイントの全部の席の行動（`[(席, 表記)]`）を受け取って進める。人の席は人の表記で、人の選択肢にあるものだけ。
    /// 相手の席は AI・ボットの表記で、その席の選択肢にあるものだけ。足りない・余る・選択肢にない行動は拒む（何も変えない）
    pub fn act(&mut self, actions: &[(u8, String)]) -> Result<(), String> {
        if self.game.is_over() {
            return Err("the game is over".into());
        }
        let ds = self.game.decisions().to_vec();
        if actions.len() != ds.len() {
            return Err(format!(
                "{} actions for {} pending seats",
                actions.len(),
                ds.len()
            ));
        }
        let mut out = Vec::with_capacity(actions.len());
        for (seat, s) in actions {
            if !ds.iter().any(|d| d.seat == *seat) {
                return Err(format!("seat {seat} has no decision now"));
            }
            if out.iter().any(|(x, _)| x == seat) {
                return Err(format!("two actions for seat {seat}"));
            }
            // 行動は、その席の今の選択肢から表記で引く（mj-core の choice_named。牌の設定の卓の抜き kita:<牌> は、表記を読むだけでは
            // 今の形の卓の抜きと分けられない：T4e）。引けない時は、前と同じく読めない表記はその理由、読めて選択肢にないものは「選択肢にない」
            let human = self.is_human(*seat);
            let a = match self.game.current_kyoku().choice_named(*seat, s, human) {
                Some(a) => a,
                None if human => {
                    Action::parse_human(s).map_err(|e| e.to_string())?;
                    return Err(format!("{s} is not a choice of seat {seat}"));
                }
                None => {
                    s.parse::<Action>()
                        .map_err(|e: mj_core::action::ParseActionError| e.to_string())?;
                    return Err(format!("{s} is not a choice of seat {seat}"));
                }
            };
            out.push((*seat, a));
        }
        *self.logs.get_mut() = LogCache::default();
        self.game.step(&out).map_err(|e| e.0)?;
        self.steps += 1;
        for h in &mut self.humans {
            if out.iter().any(|(seat, _)| *seat == h.seat) {
                h.steps += 1;
            }
            h.nuki_stopped = false;
        }
        for seat in self.human_seats() {
            self.check_nuki(seat);
        }
        Ok(())
    }

    /// スピードアップモードの今の判断ポイント（対戦の設計 SPEEDUP_MODE_DESIGN_GAME §10 の 1、フィーバーの設計 §2.1）。
    /// `decisions` の `window` は mj-core の [`mj_core::kyoku::SpeedDecision::window`] のまま（申し出の番号の突き合わせに使う）。
    /// 人の席の選択肢は人の表記、AI の席は AI の表記（[`Session::pending_all`] と同じ）。モードを切った卓・終わった対局は `decisions` が空
    pub fn speed_pending(&self) -> SpeedPending {
        let kyoku_idx = self.game.kyoku_idx();
        if self.game.is_over() || !self.game.rules().speed.enabled {
            return SpeedPending {
                kyoku_idx,
                ..SpeedPending::default()
            };
        }
        let k = self.game.current_kyoku();
        let decisions = k
            .speed_decisions()
            .into_iter()
            .map(|d| {
                let human = self.is_human(d.seat);
                let choices = if human {
                    k.human_choices_for(d.seat, &d.choices)
                } else {
                    d.choices
                };
                SpeedPendingDecision {
                    seat: d.seat,
                    window: d.window,
                    human,
                    choices: choices.iter().map(ToString::to_string).collect(),
                }
            })
            .collect();
        SpeedPending {
            kyoku_idx,
            window: k.speed_window(),
            draw_open: k.draw_open_window(),
            turn_held: k.turn_held(),
            decisions,
        }
    }

    /// スピードアップモードの申し出を 1 つ受け付ける（局を進める側が、届いた順に 1 つずつ渡す。mj-core の [`Game::submit`]）。
    /// `kyoku_idx` は申し出を出した時の局の番号（[`SpeedPending::kyoku_idx`]）。行動の表記は、人の席は人の表記、AI の席は AI の表記。
    /// エンジンが断った時は `Ok(Some(理由))`（`late`・`not_a_choice`・`held`・`not_speed`。局は変わらない）、受け付けたら `Ok(None)`。
    /// 読めない表記・対局の終わりの後は `Err`。モードを切った卓は、今までどおり [`Session::act`] で進める
    pub fn submit(
        &mut self,
        kyoku_idx: u64,
        s: &SpeedSubmit,
    ) -> Result<Option<&'static str>, String> {
        if self.game.is_over() {
            return Err("the game is over".into());
        }
        let sub = match s {
            SpeedSubmit::DrawOpen { window } => Submit::DrawOpen { window: *window },
            SpeedSubmit::Timeout { seat, window } => Submit::Timeout {
                seat: *seat,
                window: *window,
            },
            SpeedSubmit::Act {
                seat,
                window,
                action,
            } => {
                let human = self.is_human(*seat);
                let open = if kyoku_idx == self.game.kyoku_idx() {
                    self.game
                        .current_kyoku()
                        .speed_decisions()
                        .into_iter()
                        .find(|d| d.seat == *seat && d.window == *window)
                } else {
                    None
                };
                // 開いている判断ポイントなら、その選択肢から表記で引く（牌の設定の卓の抜き kita:<牌> を、今の形の卓の抜きと分けるため：T4e）。
                // 閉じた判断ポイント（遅れた申し出）は表記を読んで渡し、エンジンが Late などで断る
                let k = self.game.current_kyoku();
                let a = match open {
                    Some(d) => {
                        let choices = if human {
                            k.human_choices_for(*seat, &d.choices)
                        } else {
                            d.choices
                        };
                        match choices.into_iter().find(|a| a.to_string() == *action) {
                            Some(a) => a,
                            None => {
                                parse_named(action, human)?;
                                return Ok(Some(rejected_name(Rejected::NotAChoice)));
                            }
                        }
                    }
                    None => parse_named(action, human)?,
                };
                Submit::Act {
                    seat: *seat,
                    window: *window,
                    action: a,
                }
            }
        };
        match self.game.submit(kyoku_idx, sub) {
            Ok(()) => {
                *self.logs.get_mut() = LogCache::default();
                self.steps += 1;
                let answered = match s {
                    SpeedSubmit::Act { seat, .. } | SpeedSubmit::Timeout { seat, .. } => {
                        Some(*seat)
                    }
                    SpeedSubmit::DrawOpen { .. } => None,
                };
                for h in &mut self.humans {
                    if answered == Some(h.seat) {
                        h.steps += 1;
                    }
                }
                Ok(None)
            }
            Err(r) => Ok(Some(rejected_name(r))),
        }
    }

    /// スピードアップモードの判断ポイント（席 `seat`・窓 `window`）への RuleBot の行動（AI の表記）。考える時間は入れない
    /// （返事の時刻は局を進める側が決める：Q-速-11、対戦の設計 §2.3）。その判断ポイントが開いていなければ `Err`
    pub fn rulebot_speed(&self, seat: u8, window: u32) -> Result<String, String> {
        let k = self.game.current_kyoku();
        let d = k
            .speed_decisions()
            .into_iter()
            .find(|d| d.seat == seat && d.window == window)
            .ok_or_else(|| format!("seat {seat} has no speed decision in window {window}"))?;
        let d = mj_core::kyoku::Decision {
            seat,
            choices: d.choices,
        };
        Ok(self.bot.choose(k, &d).to_string())
    }

    /// 今「全抜き」で抜ける牌（人の表記、抜く順）：ツモった牌が先、残りは手牌から。人の選択肢にある抜きだけを数える
    /// （立直中はツモった牌だけ、などはエンジンの選択肢のとおり）
    fn nuki_tiles(&self, seat: u8) -> VecDeque<String> {
        let k = self.game.current_kyoku();
        let counts = k.concealed_counts(seat);
        let tiles = k.concealed(seat);
        let choices = k.human_choices(seat);
        let north: TileKind = "N".parse::<Tile>().expect("north").kind();
        // 抜く牌：今の形の卓は種類（北・kita.tiles の種類）、牌の設定の卓は種類 × 印の牌（KitaPai、色の付いた抜き牌：T4e）
        #[derive(PartialEq)]
        enum Nuki {
            Kind(TileKind),
            Pai(Tile),
        }
        let kinds = choices.iter().filter_map(|a| match *a {
            Action::KitaFrom { tsumogiri } => Some((Nuki::Kind(north), tsumogiri)),
            Action::KitaTileFrom { kind, tsumogiri } => Some((Nuki::Kind(kind), tsumogiri)),
            Action::KitaPaiFrom { tile, tsumogiri } => Some((Nuki::Pai(tile), tsumogiri)),
            _ => None,
        });
        let (drawn, hand): (Vec<_>, Vec<_>) = kinds.partition(|(_, tsumogiri)| *tsumogiri);
        let name = |n: &Nuki, tsumogiri: bool| match *n {
            Nuki::Kind(kind) => Action::nuki_from(kind, tsumogiri).to_string(),
            Nuki::Pai(tile) => Action::KitaPaiFrom { tile, tsumogiri }.to_string(),
        };
        let mut out = VecDeque::new();
        for (n, _) in &drawn {
            out.push_back(name(n, true));
        }
        for (n, _) in &hand {
            let have = match *n {
                Nuki::Kind(kind) => usize::from(counts[kind.index()]),
                Nuki::Pai(tile) => tiles.iter().filter(|t| **t == tile).count(),
            };
            for _ in 0..have - usize::from(drawn.iter().any(|(d, _)| d == n)) {
                out.push_back(name(n, false));
            }
        }
        out
    }

    /// 人が「全抜き」を押した（GAME_PROTOCOL §3 の `nuki`）：予定を立て、最初に送る行動（人の表記）を返す。
    /// 抜ける牌が 2 枚以上ないときは拒む（何も変えない）
    pub fn nuki_all(&mut self) -> Result<String, String> {
        self.nuki(None)
    }

    /// 人の「全抜き」（`tiles` が None）か、選んだ牌（人の表記の並び。GAME_UI §9.1 B）をまとめて抜く予定を立て、
    /// 最初に送る行動（人の表記）を返す。どれも今抜ける牌で、2 枚以上でなければ拒む（何も変えない）。
    /// 選んだ牌も、ツモった牌を先に抜く
    pub fn nuki(&mut self, tiles: Option<&[String]>) -> Result<String, String> {
        self.nuki_of(self.human_seat(), tiles)
    }

    /// 人の席 `seat` の [`Session::nuki`]。その席の判断がなければ拒む
    pub fn nuki_of(&mut self, seat: u8, tiles: Option<&[String]>) -> Result<String, String> {
        self.human(seat)?;
        self.decision(seat)?;
        let all = self.nuki_tiles(seat);
        let mut left = match tiles {
            None => all,
            Some(t) => {
                let mut chosen = t.to_vec();
                let picked: VecDeque<String> = all
                    .into_iter()
                    .filter(|a| match chosen.iter().position(|b| b == a) {
                        Some(i) => {
                            chosen.remove(i);
                            true
                        }
                        None => false,
                    })
                    .collect();
                if let Some(x) = chosen.first() {
                    return Err(format!("nuki: {x} is not a tile to take out now"));
                }
                picked
            }
        };
        if left.len() < 2 {
            return Err(format!(
                "nuki: {} tiles to take out, not 2 or more",
                left.len()
            ));
        }
        let first = left.pop_front().expect("two or more");
        self.human_mut(seat)?.nuki = Some(NukiPlan { left, asked: false });
        Ok(first)
    }

    /// 全抜きの途中で、次に送る人の行動（人の表記）。途中でない・人の判断でないなら None
    pub fn nuki_next(&mut self) -> Option<String> {
        self.nuki_next_of(self.human_seat())
    }

    /// 人の席 `seat` の [`Session::nuki_next`]
    pub fn nuki_next_of(&mut self, seat: u8) -> Option<String> {
        self.decision(seat).ok()?;
        self.human_mut(seat).ok()?.nuki.as_mut()?.left.pop_front()
    }

    /// 判断の番号：受け付けた判断ポイントの数（対局を通して 1 ずつ増える。席によらない）。考えた時間の記録（GAME_UI §9.18）だけに使い、
    /// 対局の途中で画面に渡さない（相手だけの判断も数えるので、飛びから相手に判断があったことが分かる）
    pub fn decision_number(&self) -> u64 {
        self.steps
    }

    /// 人の判断の番号：人が答えた判断の数（GAME_UI §9.16-6。`update` の `decision` と `clock` の `decision`）
    pub fn human_decision(&self) -> u64 {
        self.humans[0].steps
    }

    /// 今の局の位置：最後のイベントの (kyoku_idx, event_idx)（考えた時間の記録の、牌譜との対応。GAME_UI §9.18）
    pub fn position(&self) -> Result<Option<(u64, u64)>, String> {
        self.human(self.human_seat())?;
        Ok(self
            .seat_lines(self.human_seat())?
            .iter()
            .rev()
            .find_map(|e| Some((e.get("kyoku_idx")?.as_u64()?, e.get("event_idx")?.as_u64()?))))
    }

    /// 持ち時間（無効なら None）
    pub fn time(&self) -> Option<TimeRules> {
        let t = self.game.rules().time;
        t.enabled.then_some(t)
    }

    /// 今の人の判断で `elapsed_ms` 考えたときの残り（何も変えない）。使った時間は 0.1 秒に切り捨てる（99 ms は 0、100 ms は 0.1 秒）。
    /// 1 手の時間を先に使い、超えた分を予備から引く。両方 0 になったら時間切れ。持ち時間がない・人の判断がないなら None
    pub fn clock(&self, elapsed_ms: f64) -> Option<ClockView> {
        self.clock_of(self.human_seat(), elapsed_ms)
    }

    /// 人の席 `seat` の [`Session::clock`]
    pub fn clock_of(&self, seat: u8, elapsed_ms: f64) -> Option<ClockView> {
        let t = self.time()?;
        self.decision(seat).ok()?;
        let h = self.human(seat).ok()?;
        let used = (elapsed_ms.max(0.0) / 100.0)
            .floor()
            .min(f64::from(u32::MAX)) as u32;
        let over = used.saturating_sub(t.per_action.0);
        Some(ClockView {
            decision: h.steps,
            mv: t.per_action.0.saturating_sub(used),
            reserve: h.reserve.saturating_sub(over),
            timed_out: over >= h.reserve && used >= t.per_action.0,
        })
    }

    /// 人の判断が終わった（行動を送る前に呼ぶ）：使った時間を予備から引いて残す。戻り値はその後の残り
    pub fn spend(&mut self, elapsed_ms: f64) -> Option<ClockView> {
        self.spend_of(self.human_seat(), elapsed_ms)
    }

    /// 人の席 `seat` の [`Session::spend`]
    pub fn spend_of(&mut self, seat: u8, elapsed_ms: f64) -> Option<ClockView> {
        let c = self.clock_of(seat, elapsed_ms)?;
        self.human_mut(seat).ok()?.reserve = c.reserve;
        Some(c)
    }

    /// 時間切れの行動（人の表記。GAME_UI §9.16「時間切れの行動」）：選択肢の中から
    /// - 鳴き・ロンの応答なら見送り
    /// - ツモの後はツモ切り（ツモ和了・立直・槓・抜き・九種九牌が選べても）
    /// - ツモ切りがなく、ツモった牌を抜けるなら抜く（切れない抜きドラ。`kita.discardable = false`）
    /// - ポン・チーの直後は、手牌の一番右の切れる牌（選択肢の打牌は牌の順に並んでいる）
    pub fn timeout_action(&self) -> Option<String> {
        self.timeout_action_of(self.human_seat())
    }

    /// 人の席 `seat` の [`Session::timeout_action`]
    pub fn timeout_action_of(&self, seat: u8) -> Option<String> {
        let ch = self.choices_of(seat)?;
        if ch.iter().any(|c| c == "pass") {
            return Some("pass".into());
        }
        let tsumogiri = |c: &&String| c.starts_with("dahai:") && c.ends_with(":tsumogiri");
        if let Some(a) = ch.iter().find(tsumogiri) {
            return Some(a.clone());
        }
        if let Some(a) = ch
            .iter()
            .find(|c| c.starts_with("kita") && c.ends_with(":tsumogiri"))
        {
            return Some(a.clone());
        }
        ch.iter().rfind(|c| c.starts_with("dahai:")).cloned()
    }

    /// 1 手進んだ後に、全抜きを続けるか・止めるか・終わりかを決める（GAME_UI §9.6「全抜きの進め方」）
    fn check_nuki(&mut self, human: u8) {
        let Ok(Human {
            nuki: Some(plan), ..
        }) = self.human(human)
        else {
            return;
        };
        let events = self.game.current_kyoku().events();
        let own_nuki =
            |e: Option<&Event>| matches!(e, Some(Event::Kita { actor, .. }) if *actor == human);
        let p = self.pending_all();
        let mine = p.humans.iter().find(|(s, _)| *s == human).map(|x| &x.1);
        let (mut stopped, mut asked) = (false, false);
        if let Some(ch) = mine {
            let mut back = events.iter().rev();
            let drew = matches!(back.next(), Some(Event::Tsumo { actor, .. }) if *actor == human);
            // 先にした槓のカンドラ（後めくり）は、抜きと嶺上のツモの間に入る
            let after = own_nuki(back.find(|e| !matches!(e, Event::Dora { .. })));
            if drew && after && !plan.left.is_empty() {
                // 止める：他の席が行動できた・ツモ和了できる・次の抜きが選択肢にない（嶺上牌が尽きたなど）
                let next = &plan.left[0];
                if !plan.asked && !ch.iter().any(|c| c == "tsumo") && ch.contains(next) {
                    return;
                }
                stopped = true;
            }
        } else {
            // ほかの席（AI でも人でも）が、今の抜きに行動できる
            let others = !p.bots.is_empty() || !p.humans.is_empty();
            asked = others && !self.game.is_over() && own_nuki(events.last());
        }
        let h = self.human_mut(human).expect("a human seat");
        if asked {
            h.nuki.as_mut().expect("a plan").asked = true;
        } else {
            h.nuki = None;
            h.nuki_stopped = stopped;
        }
    }

    /// 抽選で選ぶ相手のための乱数（0 以上 1 未満）：対局の種・席・判断の番号から作る（牌山とは用途の名前で分ける）。
    /// 同じ種・同じ人の行動なら同じ値。待ちの長さには使わない（待ちは種と無関係：GAME_PROTOCOL §5.1・§6）
    pub fn sample_unit(&self, seat: u8) -> f64 {
        let mut h = Sha256::new();
        h.update(SAMPLE_DOMAIN);
        h.update(self.seed.to_le_bytes());
        h.update([seat]);
        h.update(self.steps.to_le_bytes());
        let d = h.finalize();
        let x = u64::from_le_bytes(d[..8].try_into().expect("8 bytes"));
        (x >> 11) as f64 / (1u64 << 53) as f64
    }

    /// 行 `i` の後で切る所（次の行の番号）。祝儀のあるルールでは、局の最後の和了・流局（すぐ次の行が `kyoku_end`）の後に、
    /// `kyoku_end` まで続けて送ってから切る（結果の窓に、その局の祝儀〔`kyoku_end.chips`〕を出すため。GAME_PROTOCOL §5.8 第30版、
    /// オーナー 2026-12-30 の A1）。先に送るのは `kyoku_end` の 1 行だけ（その間にほかの行がある形・局の途中の和了は今までどおり）。
    /// 祝儀のないルールは今までどおり、その行の後で切る
    fn result_cut(&self, lines: &[Value], i: usize) -> usize {
        let result = matches!(lines[i]["type"].as_str(), Some("hora" | "ryukyoku"));
        let end_next = lines
            .get(i + 1)
            .is_some_and(|e| e["type"].as_str() == Some("kyoku_end"));
        if result && end_next && self.game.rules().chips.enabled {
            i + 2
        } else {
            i + 1
        }
    }

    /// まだ送っていない行（`from` から後ろ）の送り方（GAME_PROTOCOL §5.1）。相手に選択肢があったかが、分かれ方から分からないようにする：
    /// - 打牌で必ず切る（反応できる席がなくて、次のツモまで続けて進んでいても）。相手のツモ・ポンの後も必ず切る
    ///   （立直中のツモ切りのように、選ぶことなく進んでいても）
    /// - 人の抜き・暗槓・加槓の後も必ず切る（ロンできる相手がいてもいなくても。すぐ見せて、いつも同じ間を置く）
    /// - 和了（同時のロンは 1 人ずつ）と流局の後も、どのルールでも必ず切る（結果の窓。窓は 1 人ずつ順に出し、1 人目の窓の間は
    ///   2 人目のことは届かない。オーナー 2026-12-17。1 人の対局もオンラインと同じ窓：オーナー 2026-12-19、GAME_FRIEND_FLOW §8 第4版）
    /// - 残りの行があって、今の判断が相手だけのとき（相手の抜き・槓へのロンを別の相手が選んでいる）は送らない。
    ///   相手の返事が決まってから、嶺上のツモ（またはロン）と一緒に送る
    pub fn send_plan(&self, from: usize) -> Result<Vec<SendStep>, String> {
        let me = self.human_seat();
        self.human(me)?;
        let lines = self.seat_lines(me)?;
        let mut out = Vec::new();
        for (i, e) in lines.iter().enumerate().skip(from) {
            let wait = match e["type"].as_str() {
                Some("dahai") => Some(Wait::Discard),
                Some("tsumo" | "pon" | "chi") if e["actor"] != me => Some(Wait::Turn),
                Some("kita" | "ankan" | "kakan") if e["actor"] == me => Some(Wait::Replacement),
                Some("hora" | "ryukyoku") => Some(Wait::Win),
                _ => None,
            };
            if wait.is_some() {
                out.push(SendStep {
                    to: self.result_cut(&lines, i),
                    wait,
                });
            }
        }
        let done = out.last().map_or(from, |s| s.to);
        let p = self.pending();
        if done < lines.len() && (p.human.is_some() || p.bots.is_empty()) {
            out.push(SendStep {
                to: lines.len(),
                wait: None,
            });
        }
        Ok(out)
    }

    /// 人の席が複数ある対局の送り方（GAME_PROTOCOL §5.6）。どの席にも同じ所で切って同じ待ちを置く：
    /// - 打牌・ツモ・ポン・チー・抜き・暗槓・加槓の後は、だれの行動でも必ず切る（人か AI か、反応できる席があるかによらない）
    /// - 和了（同時のロンは 1 人ずつ）と流局の後も、どのルールでも必ず切る（結果の窓。友人戦の F2、GAME_FRIEND_FLOW ③-3・③-4、
    ///   GAME_PROTOCOL §5.9。1 人の対局の [`Session::send_plan`] も同じ）
    /// - 切る所の後ろに行が残るのは、局か対局が終わったときだけ（残りを 1 つで送る）
    pub fn send_plan_table(&self, from: usize) -> Vec<SendStep> {
        let lines = self.full_lines();
        let mut out = Vec::new();
        for (i, e) in lines.iter().enumerate().skip(from) {
            let wait = match e["type"].as_str() {
                Some("dahai") => Wait::Discard,
                Some("tsumo" | "pon" | "chi") => Wait::Turn,
                Some("kita" | "ankan" | "kakan") => Wait::Replacement,
                Some("hora" | "ryukyoku") => Wait::Win,
                _ => continue,
            };
            out.push(SendStep {
                to: self.result_cut(&lines, i),
                wait: Some(wait),
            });
        }
        if out.last().map_or(from, |s| s.to) < lines.len() {
            out.push(SendStep {
                to: lines.len(),
                wait: None,
            });
        }
        out
    }

    /// 画面へ渡す差分（GAME_PROTOCOL §5 の `update`）：席視点版の牌譜の `from` 行目から `to` 行目の手前まで（None なら全部）、
    /// その行の卓の状態、北抜き・暗槓・加槓の「ツモった牌を使ったか」、人の選択肢、対局が終わったか。
    /// 途中までのときは、後ろの行があることも、その中身も入れない（選択肢は null、`over` は false）。
    /// 全抜きを続ける途中も選択肢は null。`nuki_all` は今「全抜き」で抜ける枚数（2 枚以上のときだけ。ほかは 0）、
    /// `nuki_stopped` は全抜きが予定を残して止まったか（理由は渡さない）
    pub fn update(&self, from: usize, to: Option<usize>) -> Result<Value, String> {
        self.update_of(self.human_seat(), from, to)
    }

    /// 人の席 `seat` の [`Session::update`]。ほかの人の席に判断があるかは、どこにも入れない
    pub fn update_of(&self, seat: u8, from: usize, to: Option<usize>) -> Result<Value, String> {
        let (mut out, states) = self.update_parts(seat, from, to)?;
        out["states"] = serde_json::to_value(&states).map_err(|e| e.to_string())?;
        Ok(out)
    }

    /// [`Session::update_of`] の JSON の文字（画面へ送る形。バイトも同じ）。卓の状態の列は値の木（`Value`）を通さず、じかに文字にする：
    /// 戻った人への全部の行（`from` 0）では状態が半荘で 800 個を超え、木と文字を同時に持つと WASM のメモリが 100 MiB を超えて、
    /// 一度増えると縮まない（フィーバーの測り 2027-01-02 17:07、対戦の測り：天鳳四麻の半荘で 9.6 → 103.6 MiB）
    pub fn update_json_of(
        &self,
        seat: u8,
        from: usize,
        to: Option<usize>,
    ) -> Result<String, String> {
        // 印の字（NUL を含む。牌譜・卓の状態の字には出ない）を状態の欄に置いて文字にし、その 1 か所を状態の列の文字に替える
        const MARK: &str = r"\u0000states\u0000";
        let (mut out, states) = self.update_parts(seat, from, to)?;
        out["states"] = Value::String("\0states\0".into());
        let text = out.to_string();
        let at = text
            .find(&format!("\"{MARK}\""))
            .ok_or("the states mark is not in the update")?;
        let states = serde_json::to_string(&states).map_err(|e| e.to_string())?;
        let mut json = String::with_capacity(text.len() + states.len());
        json.push_str(&text[..at]);
        json.push_str(&states);
        json.push_str(&text[at + MARK.len() + 2..]);
        Ok(json)
    }

    /// [`Session::update_of`] の、卓の状態の欄のない値と、卓の状態の列（欄の並びは `states` の所だけ空けて同じ）
    fn update_parts(
        &self,
        seat: u8,
        from: usize,
        to: Option<usize>,
    ) -> Result<(Value, Vec<mj_log::view::TableView>), String> {
        let me = self.human(seat)?;
        let all = self.seat_lines(seat)?;
        let to = to.unwrap_or(all.len());
        if to > all.len() || from > to {
            return Err(format!("update {from}..{to} of {} lines", all.len()));
        }
        let last = to == all.len();
        let lines = &all[..to];
        let new_lines = lines.get(from..).unwrap_or_default();
        // 新しい行が触れる局ごとに、その局の最初の新しいイベントから後ろの卓の状態（半荘は局をまたぐ。局の順）
        let mut first: std::collections::BTreeMap<i64, u64> = std::collections::BTreeMap::new();
        for e in new_lines {
            if let (Some(k), Some(i)) = (e["kyoku_idx"].as_i64(), e["event_idx"].as_u64())
                && k >= 0
            {
                let x = first.entry(k).or_insert(i);
                *x = (*x).min(i);
            }
        }
        let mut new_states: Vec<mj_log::view::TableView> = Vec::new();
        let mut new_uses: Vec<Value> = Vec::new();
        // 再生するのは game_start と、新しい行が触れる局の行だけ（卓の状態・ツモった牌を使ったかは局ごとに決まる：
        // Replay::kyoku_states・tsumogiri::derive は局の始めから数える）。半荘で前の局まで毎回読み直さない
        let kept: Vec<Value> = lines
            .iter()
            .enumerate()
            .filter(|(i, e)| {
                *i == 0
                    || e["kyoku_idx"]
                        .as_i64()
                        .is_some_and(|k| first.contains_key(&k))
            })
            .map(|(_, e)| e.clone())
            .collect();
        let text = mj_log::to_jsonl(&kept);
        let replay = Replay::from_jsonl(&text)?;
        let fields = drawn::Fields::from_jsonl(&text)?;
        for (&k, &e0) in &first {
            let states = replay.kyoku_states(k as i32)?;
            new_states.extend(states.into_iter().skip(e0 as usize));
            new_uses.extend(
                drawn::drawn_uses(&replay, &fields, k as i32)?
                    .into_iter()
                    .filter(|u| u["event_idx"].as_u64().is_some_and(|x| x >= e0)),
            );
        }
        let human = if last && me.nuki.is_none() {
            self.choices_of(seat)
        } else {
            None
        };
        let nuki_all = match &human {
            Some(_) => Some(self.nuki_tiles(seat).len())
                .filter(|n| *n >= 2)
                .unwrap_or(0),
            None => 0,
        };
        let mut out = json!({
            "from": from,
            "events": new_lines,
            // 欄の並びを前と同じにするため、先に場所だけ取る（中身は update_of・update_json_of が入れる）
            "states": Value::Null,
            "uses": new_uses,
            "nuki_stopped": human.is_some() && me.nuki_stopped,
            // 人の判断の番号（選択肢があるときだけ。`act` に付けて返すと、遅れて届いた行動が次の判断に当たらない）
            "decision": human.as_ref().map(|_| me.steps),
            "nuki_all": nuki_all,
            "choices": human,
            "over": last && self.game.is_over(),
        });
        // 「フィーバーリーチ」になる候補（GAME_PROTOCOL §5.7）。フィーバーのルールで選択肢があるときだけ。自分の手から決まるので、ほかの席には送らない
        if !out["choices"].is_null() {
            let k = self.game.current_kyoku();
            if let Some(f) = mj_log::replay::fever_reaches(k, seat, &k.human_choices(seat)) {
                out["fever_reaches"] = f;
            }
        }
        Ok((out, new_states))
    }

    /// 全情報版の牌譜（JSONL）。対局が終わってからだけ（途中で渡すと牌山・他家の手牌が見えてしまう）
    pub fn finished_log(&self) -> Result<String, String> {
        if !self.game.is_over() {
            return Err("the full log is given only after the game ends".into());
        }
        self.log_so_far(None)
    }

    /// 全情報版の牌譜で、人の席を代わりの打ち手が打った所があるもの（落ちたときの記録の作り直し・オンライン対戦。GAME_PROTOCOL §5.5・§5.6）。
    /// `game_start` の最後に任意の欄 `standins`（LOG_FORMAT §4.1 の注）を足す：学習・分析で本人の手と混ざらないための印。
    /// `standins` はその一覧の JSON（形・順・重なりを確かめる）。ほかの行は `finished_log` と同じ
    pub fn finished_log_with_standins(&self, standins: &str) -> Result<String, String> {
        if !self.game.is_over() {
            return Err("the full log is given only after the game ends".into());
        }
        self.log_so_far(Some(standins))
    }

    /// 今の時点までの全情報版の牌譜。**牌山・他家の手牌・塩が入るので、対局の途中でだれにも渡さない**：途中で止まった対局を
    /// サーバーが自分のファイルに残すためだけのもの（GAME_UI §10.2.20）。終わっていなければ、最後の局が途中で切れ、`game_end` がない
    pub fn log_so_far(&self, standins: Option<&str>) -> Result<String, String> {
        let Some(standins) = standins else {
            return Ok(mj_log::to_jsonl(&self.full_lines()));
        };
        let rows: Vec<Standin> =
            serde_json::from_str(standins).map_err(|e| format!("standins: {e}"))?;
        check_standins(&rows, self.game.rules().table.num_players)?;
        let mut events = self.full_events();
        events[0]
            .as_object_mut()
            .ok_or("game_start is not an object")?
            .insert("standins".into(), json!(rows));
        Ok(mj_log::to_jsonl(&events))
    }
}

/// 代わりの打ち手が人の席を打った所 1 つ（LOG_FORMAT §4.1 の `game_start.standins` の 1 行）
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Standin {
    seat: u8,
    from_decision: u64,
    after: (u32, u32),
    until: Option<(u32, u32)>,
    by: String,
    reason: StandinReason,
}

#[derive(Debug, Clone, Copy, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
enum StandinReason {
    Disconnected,
    Timeouts,
    RecordEnd,
}

/// 1 行以上・`after` の順・同じ席の行は重ならない
fn check_standins(rows: &[Standin], seats: u8) -> Result<(), String> {
    if rows.is_empty() {
        return Err("standins: no rows (leave the field out)".into());
    }
    for (i, r) in rows.iter().enumerate() {
        if r.seat >= seats {
            return Err(format!("standins[{i}]: no seat {}", r.seat));
        }
        if r.until.is_some_and(|u| u <= r.after) {
            return Err(format!("standins[{i}]: until is not after `after`"));
        }
        let Some(before) = i.checked_sub(1).map(|b| &rows[b]) else {
            continue;
        };
        if (before.after, before.seat) >= (r.after, r.seat) {
            return Err(format!("standins[{i}]: not in order"));
        }
        let last = rows[..i].iter().rev().find(|x| x.seat == r.seat);
        if last.is_some_and(|x| x.until.is_none_or(|u| u > r.after)) {
            return Err(format!(
                "standins[{i}]: overlaps the row before of the seat"
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    fn cfg(seed: u64, human: u8) -> Config {
        Config {
            seed,
            human_seat: human,
            salt: "00112233445566778899aabbccddeeff".into(),
            game_id: format!("test-{seed}-{human}"),
            players: vec!["you".into(), "RuleBot".into(), "RuleBot".into()],
            engine_git: "test".into(),
            reward_preset: None,
            length: Length::Single,
            rules: Preset::Tenhou,
            time: None,
            detail: None,
        }
    }

    /// 1 局を最後まで進める。人の席は `pick(人の選択肢)` を選び、相手は RuleBot。人の行動の列を返す
    fn play(s: &mut Session, pick: &mut dyn FnMut(&[String]) -> String) -> Vec<String> {
        let mut log = Vec::new();
        let mut guard = 0;
        while !s.is_over() {
            guard += 1;
            assert!(guard < 2000, "the game did not end");
            let p = s.pending();
            let mut acts = Vec::new();
            if let Some(ch) = &p.human {
                let a = pick(ch);
                log.push(a.clone());
                acts.push((s.human_seat(), a));
            }
            for (seat, _) in &p.bots {
                acts.push((*seat, s.rulebot(*seat).unwrap()));
            }
            s.act(&acts).unwrap();
        }
        log
    }

    /// 人の表記で選択肢を固定の順に選ぶ（でたらめだが決定論。種ごとに違う選び方）
    fn chooser(seed: u64) -> impl FnMut(&[String]) -> String {
        let mut x = seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1;
        move |ch: &[String]| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            ch[(x % ch.len() as u64) as usize].clone()
        }
    }

    #[test]
    fn the_standins_go_only_into_game_start_and_the_log_passes_the_checks() {
        let mut s = Session::new(cfg(5, 0)).unwrap();
        assert!(s.finished_log_with_standins("[]").is_err());
        play(&mut s, &mut chooser(5));
        let plain = s.finished_log().unwrap();
        let row = |seat: u8, d: u64, after: [u32; 2], until: Option<[u32; 2]>, reason: &str| json!({"seat": seat, "from_decision": d, "after": after, "until": until, "by": "RuleBot", "reason": reason});
        let good = [
            // 戻らなかった
            json!([row(0, 3, [0, 12], None, "record_end")]),
            // 戻った
            json!([row(0, 3, [0, 12], Some([0, 20]), "timeouts")]),
            // 同じ席が 2 回替わり、その間にほかの席も替わった
            json!([
                row(0, 3, [0, 12], Some([0, 20]), "timeouts"),
                row(2, 4, [0, 12], None, "disconnected"),
                row(0, 9, [0, 20], None, "disconnected")
            ]),
        ];
        for rows in &good {
            let marked = s.finished_log_with_standins(&rows.to_string()).unwrap();
            let (p, m): (Vec<&str>, Vec<&str>) =
                (plain.lines().collect(), marked.lines().collect());
            assert_eq!(p.len(), m.len());
            assert_eq!(p[1..], m[1..]);
            let mut gs: Value = serde_json::from_str(m[0]).unwrap();
            assert_eq!(gs["standins"], *rows);
            gs.as_object_mut().unwrap().remove("standins");
            assert_eq!(gs, serde_json::from_str::<Value>(p[0]).unwrap());
            // 検査（check_full_log と同じ 2 つ）を通り、redact した版にも残る
            let events = mj_log::parse_jsonl(&marked).unwrap();
            mj_log::validate_full(&events).unwrap();
            mj_log::replay::replay_strict(&events).unwrap();
            let public = redact(&events, Viewer::Public).unwrap();
            assert_eq!(public[0]["standins"], *rows);
        }
        let mut odd = row(0, 3, [0, 12], None, "timeouts");
        odd["note"] = json!(1);
        let bad = [
            json!([]),
            json!({}),
            json!([odd]),
            json!([row(3, 3, [0, 12], None, "timeouts")]),
            json!([row(0, 3, [0, 12], None, "bored")]),
            json!([row(0, 3, [0, 12], Some([0, 12]), "timeouts")]),
            // 順が逆・戻らないまま同じ席がまた替わる・重なる
            json!([
                row(0, 9, [0, 20], None, "timeouts"),
                row(1, 3, [0, 12], None, "timeouts")
            ]),
            json!([
                row(0, 3, [0, 12], None, "timeouts"),
                row(0, 9, [0, 20], None, "timeouts")
            ]),
            json!([
                row(0, 3, [0, 12], Some([0, 21]), "timeouts"),
                row(0, 9, [0, 20], None, "timeouts")
            ]),
        ];
        for rows in &bad {
            assert!(
                s.finished_log_with_standins(&rows.to_string()).is_err(),
                "{rows}"
            );
        }
    }

    #[test]
    fn same_seed_and_same_human_actions_give_the_same_log() {
        for seed in 0..20u64 {
            let mut a = Session::new(cfg(seed, (seed % 3) as u8)).unwrap();
            let acts = play(&mut a, &mut chooser(seed));
            let mut b = Session::new(cfg(seed, (seed % 3) as u8)).unwrap();
            let mut it = acts.iter();
            play(&mut b, &mut |_| it.next().unwrap().clone());
            assert_eq!(
                a.finished_log().unwrap(),
                b.finished_log().unwrap(),
                "seed {seed}"
            );
            // 牌譜の検査（LOG_FORMAT・mj-log）：全情報版の検証と、エンジンでの再生（tsumogiri の欄も比べる）
            let events = mj_log::parse_jsonl(&a.finished_log().unwrap()).unwrap();
            mj_log::validate_full(&events).unwrap();
            mj_log::replay::replay_strict(&events).unwrap();
            assert_eq!(events[0]["seed"]["game_seed"], json!(format!("{seed:#x}")));
            assert_eq!(events.last().unwrap()["type"], "game_end");
        }
    }

    #[test]
    fn human_choices_are_the_engines() {
        for seed in 0..30u64 {
            let mut s = Session::new(cfg(seed, 1)).unwrap();
            let mut pick = chooser(seed + 100);
            while !s.is_over() {
                let p = s.pending();
                let k = s.game.current_kyoku();
                let engine: Option<Vec<String>> = s
                    .game
                    .decisions()
                    .iter()
                    .any(|d| d.seat == 1)
                    .then(|| k.human_choices(1).iter().map(ToString::to_string).collect());
                assert_eq!(p.human, engine);
                if let Some(h) = &p.human {
                    assert!(h.len() >= 2, "a human decision has two or more choices");
                }
                let mut acts: Vec<(u8, String)> = p
                    .bots
                    .iter()
                    .map(|(x, _)| (*x, s.rulebot(*x).unwrap()))
                    .collect();
                if let Some(h) = &p.human {
                    acts.push((1, pick(h)));
                }
                s.act(&acts).unwrap();
            }
        }
    }

    /// 北抜きの選び分け：ツモった北と手牌の北の両方があるとき、`kita:tsumogiri` と `kita` で牌譜の tsumogiri が変わる
    #[test]
    fn human_can_pick_the_drawn_north_or_a_north_in_hand() {
        let mut seen = BTreeSet::new();
        'seeds: for seed in 0..3000u64 {
            for which in ["kita:tsumogiri", "kita"] {
                let mut s = Session::new(cfg(seed, 0)).unwrap();
                // 両方がそろう局面まで（人は手出しの打牌の先頭を選ぶ）進め、そこで選んだ北抜きの直後の牌譜を見る
                loop {
                    if s.is_over() {
                        continue 'seeds;
                    }
                    let p = s.pending();
                    let mut acts: Vec<(u8, String)> = p
                        .bots
                        .iter()
                        .map(|(x, _)| (*x, s.rulebot(*x).unwrap()))
                        .collect();
                    let mut chose = false;
                    if let Some(ch) = &p.human {
                        let both = ch.iter().any(|c| c == "kita")
                            && ch.iter().any(|c| c == "kita:tsumogiri");
                        let a = if both {
                            chose = true;
                            which.to_string()
                        } else {
                            ch.iter()
                                .find(|c| c.starts_with("dahai:"))
                                .unwrap_or(&ch[ch.len() - 1])
                                .clone()
                        };
                        acts.push((0, a));
                    }
                    s.act(&acts).unwrap();
                    if chose {
                        break;
                    }
                }
                let ev = s.seat_events().unwrap();
                let k = ev.iter().rev().find(|e| e["type"] == "kita").unwrap();
                assert_eq!(k["actor"], 0);
                assert_eq!(
                    k["tsumogiri"],
                    json!(which == "kita:tsumogiri"),
                    "seed {seed} {which}"
                );
                seen.insert(which);
            }
            if seen.len() == 2 {
                return;
            }
        }
        panic!("no seed gave both a drawn north and a north in hand");
    }

    #[test]
    fn wrong_actions_are_rejected_and_change_nothing() {
        let mut s = Session::new(cfg(7, 0)).unwrap();
        // 人の判断が来るまで RuleBot で進める
        while s.pending().human.is_none() {
            let p = s.pending();
            let acts: Vec<(u8, String)> = p
                .bots
                .iter()
                .map(|(x, _)| (*x, s.rulebot(*x).unwrap()))
                .collect();
            s.act(&acts).unwrap();
        }
        let before = s.update(0, None).unwrap();
        let p = s.pending();
        let bots: Vec<(u8, String)> = p
            .bots
            .iter()
            .map(|(x, _)| (*x, s.rulebot(*x).unwrap()))
            .collect();
        let with = |a: &str| {
            let mut v = bots.clone();
            v.push((0, a.to_string()));
            v
        };
        assert!(s.act(&with("nonsense")).is_err());
        assert!(s.act(&with("dahai:1z")).is_err());
        assert!(
            s.act(&with("ron")).is_err() || p.human.as_ref().unwrap().contains(&"ron".to_string())
        );
        // 選択肢にない打牌（手にない牌）
        let missing = [
            "1m", "9m", "1p", "9p", "1s", "9s", "E", "S", "W", "N", "P", "F", "C",
        ]
        .iter()
        .map(|t| format!("dahai:{t}"))
        .find(|a| !p.human.as_ref().unwrap().contains(a))
        .unwrap();
        assert!(s.act(&with(&missing)).is_err());
        // 人の判断を抜かす・ほかの席の分を足す・同じ席を 2 回
        assert!(s.act(&bots).is_err());
        let ok = p.human.as_ref().unwrap()[0].clone();
        let mut twice = with(&ok);
        twice.push((0, ok.clone()));
        assert!(s.act(&twice).is_err());
        // AI の表記の kita（Action::Kita）は人の席では「手牌の北」と読む。人の席に AI の表記を送っても選択肢になければ拒む
        assert_eq!(
            s.update(0, None).unwrap(),
            before,
            "a rejected action changes nothing"
        );
        s.act(&with(&ok)).unwrap();
        // 終わった対局には何も送れない
        play(&mut s, &mut chooser(1));
        assert!(s.act(&[(0, "pass".into())]).is_err());
    }

    #[test]
    fn full_log_only_after_the_end() {
        let mut s = Session::new(cfg(3, 2)).unwrap();
        assert!(s.finished_log().is_err());
        play(&mut s, &mut chooser(3));
        assert!(s.finished_log().is_ok());
    }

    /// 天鳳四麻（`tenhou-yonma`、YONMA_PLAN）：半荘はプリセットのまま・1 局戦は長さだけ替える。卓の形（`rules_shape`）は人数・チー・北抜きを
    /// ルールの値から出す（三麻の 2 つは前と同じ 3 人・チーなし・北抜きあり）。名前は 4 つ要る
    #[test]
    fn tenhou_yonma_is_the_four_player_preset_and_its_shape_comes_from_the_rules() {
        assert_eq!(Preset::parse("tenhou-yonma").unwrap(), Preset::Yonma);
        assert!(Preset::parse("tenhou-yonma-x").is_err());
        assert_eq!(
            Preset::Yonma.rules(Length::Hanchan).unwrap(),
            presets::tenhou_yonma()
        );
        assert_eq!(
            Preset::Yonma.rules(Length::Single).unwrap(),
            presets::with(&presets::tenhou_yonma(), SINGLE)
        );
        let shape = |p: Preset, l: Length| rules_shape(&p.rules(l).unwrap());
        assert_eq!(
            shape(Preset::Yonma, Length::Hanchan),
            json!({"num_players": 4, "chi": true, "kita": false})
        );
        for (p, l) in [
            (Preset::Tenhou, Length::Single),
            (Preset::Tenhou, Length::Hanchan),
            (Preset::Fever, Length::Single),
        ] {
            assert_eq!(
                shape(p, l),
                json!({"num_players": 3, "chi": false, "kita": true}),
                "{p:?} {l:?}"
            );
        }
        let four = Config {
            rules: Preset::Yonma,
            length: Length::Hanchan,
            ..cfg(1, 0)
        };
        assert_eq!(
            Session::new(four.clone()).err().unwrap(),
            "players must have 4 names"
        );
        assert!(
            Session::new(Config {
                human_seat: 4,
                players: vec!["a".into(); 4],
                ..four.clone()
            })
            .is_err()
        );
        assert!(
            Session::new(Config {
                human_seat: 3,
                players: vec!["a".into(); 4],
                ..four
            })
            .is_ok()
        );
    }

    /// 天鳳四麻の半荘を、人の席（4 つのどれか）と RuleBot 3 人で最後まで打つ：人にチーの選択肢が出て、選ぶと牌譜にチーが残る。
    /// 終局は 4 人の点・着順・精算（ウマ・オカの合計は 0）
    #[test]
    fn a_tenhou_yonma_hanchan_plays_to_the_end_with_chi_for_the_human() {
        let mut chis = 0;
        let mut offered = 0;
        for seed in 1..=4u64 {
            let human = (seed % 4) as u8;
            let players = (0..4)
                .map(|i| {
                    if i == human {
                        "you".into()
                    } else {
                        "RuleBot".into()
                    }
                })
                .collect();
            let mut s = Session::new(Config {
                rules: Preset::Yonma,
                length: Length::Hanchan,
                players,
                ..cfg(seed, human)
            })
            .unwrap();
            let mut pick = chooser(seed);
            let mut guard = 0;
            while !s.is_over() {
                guard += 1;
                assert!(guard < 20_000, "seed {seed}: the game did not end");
                let p = s.pending();
                let mut acts = Vec::new();
                if let Some(ch) = &p.human {
                    // チーがあれば選ぶ（ないときは、和了とポン・カンを選ばない、でたらめな手）
                    let a = match ch.iter().find(|c| c.starts_with("chi:")) {
                        Some(c) => (offered += 1, c.clone()).1,
                        None => {
                            let quiet: Vec<String> = ch
                                .iter()
                                .filter(|c| !c.starts_with("pon:") && !c.contains("kan"))
                                .cloned()
                                .collect();
                            pick(if quiet.is_empty() { ch } else { &quiet })
                        }
                    };
                    acts.push((human, a));
                }
                for (seat, _) in &p.bots {
                    acts.push((*seat, s.rulebot(*seat).unwrap()));
                }
                s.act(&acts).unwrap();
            }
            let log = s.finished_log().unwrap();
            let lines: Vec<Value> = log
                .lines()
                .map(|l| serde_json::from_str(l).unwrap())
                .collect();
            assert_eq!(lines[0]["rules"]["table"]["num_players"], 4);
            chis += lines
                .iter()
                .filter(|e| e["type"] == "chi" && e["actor"] == human)
                .count();
            let end = lines.last().unwrap();
            assert_eq!(end["type"], "game_end");
            assert_eq!(end["scores"].as_array().unwrap().len(), 4, "seed {seed}");
            let mut ranks: Vec<u64> = end["ranks"]
                .as_array()
                .unwrap()
                .iter()
                .map(|r| r.as_u64().unwrap())
                .collect();
            ranks.sort();
            assert_eq!(ranks, [1, 2, 3, 4], "seed {seed}");
            let settled: Vec<f64> = end["settlement"]
                .as_array()
                .unwrap()
                .iter()
                .map(|x| x.as_f64().unwrap())
                .collect();
            assert_eq!(settled.len(), 4, "seed {seed}");
            assert!(
                settled.iter().sum::<f64>().abs() < 1e-6,
                "seed {seed}: settlement {settled:?}"
            );
        }
        assert!(
            offered > 0 && chis == offered,
            "chi offered {offered}, made {chis}"
        );
    }

    /// 天鳳三麻の対局は、当面は凍結の `tenhou-sanma-v1`（直す前の本場 ロン 1000・ツモ 1 人 500 など）で打つ。
    /// s3@u560 がこの値で学んだため（オーナー 2026-12-18、SANMA_RULES_FIX_PLAN §6 の 3）。牌譜の 1 行目のルールにもその値が出る
    #[test]
    fn tenhou_games_play_the_frozen_v1_values() {
        let v1 = presets::tenhou_sanma_v1();
        assert_eq!(game_rules_for(Length::Hanchan), v1);
        assert_ne!(game_rules_for(Length::Hanchan), presets::tenhou_sanma());
        assert_eq!(game_rules_for(Length::Single), presets::with(&v1, SINGLE));
        assert_eq!(
            Preset::Tenhou.rules(Length::Single).unwrap(),
            game_rules_for(Length::Single)
        );
        assert_eq!(
            Preset::Fever.rules(Length::Single).unwrap(),
            presets::fever_sanma()
        );
        let mut s = Session::new(cfg(3, 2)).unwrap();
        play(&mut s, &mut chooser(3));
        let log = s.finished_log().unwrap();
        let head: Value = serde_json::from_str(log.lines().next().unwrap()).unwrap();
        let r = &head["rules"];
        assert_eq!(head["type"], "game_start");
        assert_eq!(r["points"]["honba_ron"], 1000);
        assert_eq!(r["points"]["honba_tsumo_each"], 500);
        assert_eq!(r["riichi"]["pure_karaten_riichi"], true);
        assert_eq!(r["dora"]["kan_dora_timing"], "ankan_immediate_after_pass");
        assert_eq!(r["draws"]["keishiki_tenpai"], "any");
        assert_eq!(r["table"]["length"], "single");
    }

    #[test]
    fn bad_start_settings_are_rejected() {
        let mut c = cfg(1, 3);
        assert!(Session::new(c.clone()).is_err());
        c.human_seat = 0;
        c.salt = "1234".into();
        assert!(Session::new(c.clone()).is_err());
        c.salt = "zz112233445566778899aabbccddeeff".into();
        assert!(Session::new(c.clone()).is_err());
        assert!(Config::from_json(r#"{"seed":"0x10","human_seat":0,"salt":"00112233445566778899aabbccddeeff","game_id":"g","players":["a","b","c"]}"#).is_ok());
        assert!(Config::from_json(r#"{"seed":16,"human_seat":0}"#).is_err());
    }

    /// 見えてよい情報：画面へ渡す中身（update）に、牌山・他家の手牌・他家のツモが入らないこと（全部の局・全部の差分）
    #[test]
    fn updates_never_carry_the_wall_or_other_hands() {
        for seed in 0..200u64 {
            let human = (seed % 3) as u8;
            let mut s = Session::new(cfg(seed, human)).unwrap();
            let mut pick = chooser(seed + 7);
            let mut from = 0usize;
            loop {
                let u = s.update(from, None).unwrap();
                check_visible(&u, human, seed);
                from += u["events"].as_array().unwrap().len();
                if s.is_over() {
                    break;
                }
                let p = s.pending();
                let mut acts: Vec<(u8, String)> = p
                    .bots
                    .iter()
                    .map(|(x, _)| (*x, s.rulebot(*x).unwrap()))
                    .collect();
                if let Some(h) = &p.human {
                    acts.push((human, pick(h)));
                }
                s.act(&acts).unwrap();
            }
            // 全部をつないだ席視点版の牌譜は、全情報版の牌譜を redact したものと 1 行ずつ同じ
            let full = mj_log::parse_jsonl(&s.finished_log().unwrap()).unwrap();
            assert_eq!(
                redact(&full, Viewer::Seat(human)).unwrap(),
                s.seat_events().unwrap()
            );
        }
    }

    fn check_visible(u: &Value, human: u8, seed: u64) {
        // 牌山（pile）・塩・種は、どこにも入らない（ルールの `rules.wall` は枚数の設定、卓の `dora_indicators` はめくった表示牌なので入ってよい）
        let text = u.to_string();
        for bad in ["\"pile\"", "wall_salt", "game_seed"] {
            assert!(!text.contains(bad), "seed {seed}: update carries {bad}");
        }
        for e in u["events"].as_array().unwrap() {
            match e["type"].as_str().unwrap() {
                "kyoku_start" => {
                    assert!(e.get("wall").is_none(), "seed {seed}: kyoku_start.wall");
                    for (i, h) in e["tehais"].as_array().unwrap().iter().enumerate() {
                        if i as u8 != human {
                            assert!(
                                h.as_array().unwrap().iter().all(|t| t == "?"),
                                "seed {seed}: tehais of seat {i}"
                            );
                        }
                    }
                }
                "tsumo" if e["actor"] != human => {
                    assert_eq!(e["pai"], "?", "seed {seed}: another seat's draw")
                }
                _ => {}
            }
        }
        for st in u["states"].as_array().unwrap() {
            // 局の結果（和了・流局で手牌を公開する）の後は、ルールで公開した手牌が見える
            if !st["result"].is_null() {
                continue;
            }
            for seat in st["seats"].as_array().unwrap() {
                if seat["seat"] == human {
                    continue;
                }
                assert!(
                    seat["hand"].as_array().unwrap().iter().all(|t| t == "?"),
                    "seed {seed}: another seat's hand"
                );
                assert!(
                    seat["drawn"].is_null() || seat["drawn"] == "?",
                    "seed {seed}: another seat's drawn tile"
                );
            }
        }
    }

    /// [`Session::send_plan`] のとおりに全部送ったときの `update` の列（1 局戦 1 つ）。相手は `bot(局, 席, 選択肢)`、人は `pick`。
    /// 各 `update` に、その最後の行が打牌なら「相手に反応の選択肢があったか」をエンジンから付ける（画面には渡らない値）
    struct Sent {
        u: Value,
        wait: Option<Wait>,
        others_could_react: Option<bool>,
    }

    fn send_all(
        s: &mut Session,
        pick: &mut dyn FnMut(&Session, &[String]) -> String,
        bot: &dyn Fn(&Session, u8, &[String]) -> String,
    ) -> Vec<Sent> {
        let human = s.human_seat();
        let mut out: Vec<Sent> = Vec::new();
        let mut from = 0;
        loop {
            for st in s.send_plan(from).unwrap() {
                let u = s.update(from, Some(st.to)).unwrap();
                let total = s.seat_events().unwrap().len();
                // 打牌の直後で止まっていて、相手の判断があれば、相手が反応できた
                let react = (st.wait == Some(Wait::Discard))
                    .then(|| st.to == total && !s.pending().bots.is_empty());
                out.push(Sent {
                    u,
                    wait: st.wait,
                    others_could_react: react,
                });
                from = st.to;
            }
            if s.is_over() {
                assert_eq!(from, s.seat_events().unwrap().len());
                return out;
            }
            let p = s.pending();
            let mut acts: Vec<(u8, String)> =
                p.bots.iter().map(|(x, ch)| (*x, bot(s, *x, ch))).collect();
            if let Some(h) = &p.human {
                acts.push((human, pick(s, h)));
            }
            s.act(&acts).unwrap();
        }
    }

    fn rulebots(s: &Session, seat: u8, _: &[String]) -> String {
        s.rulebot(seat).unwrap()
    }

    /// 抽選の相手の代わり：選択肢の中から `sample_unit` で選ぶ（抜きもポンも和了の見送りも起きる）
    fn samplers(s: &Session, seat: u8, ch: &[String]) -> String {
        ch[(s.sample_unit(seat) * ch.len() as f64) as usize].clone()
    }

    fn types(u: &Value) -> Vec<&str> {
        u["events"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["type"].as_str().unwrap())
            .collect()
    }

    /// 画面が受け取るものから、相手に選択肢があったかが分からないこと（GAME_PROTOCOL §5.1）
    #[test]
    fn every_discard_is_sent_the_same_way_whether_or_not_others_could_react() {
        let (mut with, mut without, mut turns) = (0, 0, 0);
        for seed in 0..60u64 {
            let human = (seed % 3) as u8;
            let mut s = Session::new(cfg(seed, human)).unwrap();
            let bot = if seed % 2 == 0 { rulebots } else { samplers };
            let mut pick = chooser(seed + 7);
            let sent = send_all(&mut s, &mut |_, ch| pick(ch), &bot);
            let mut joined = Vec::new();
            for (i, x) in sent.iter().enumerate() {
                check_visible(&x.u, human, seed);
                // 欄はこれだけ（`waiting` など、相手の判断についての欄がない）
                let keys: Vec<&str> =
                    x.u.as_object()
                        .unwrap()
                        .keys()
                        .map(String::as_str)
                        .collect();
                let mut keys = keys;
                keys.sort_unstable();
                assert_eq!(
                    keys,
                    [
                        "choices",
                        "decision",
                        "events",
                        "from",
                        "nuki_all",
                        "nuki_stopped",
                        "over",
                        "states",
                        "uses"
                    ]
                );
                let ty = types(&x.u);
                assert!(!ty.is_empty(), "seed {seed}: an empty update");
                joined.extend(x.u["events"].as_array().unwrap().clone());
                // 打牌は `update` の最後の行で、1 つだけ
                let d = ty.iter().filter(|t| **t == "dahai").count();
                assert!(d == 0 || (d == 1 && ty.last() == Some(&"dahai")), "{ty:?}");
                assert_eq!(x.wait == Some(Wait::Discard), d == 1);
                if d == 0 {
                    continue;
                }
                assert_eq!(x.u["over"], false);
                // 打牌の `update` は、後ろに行があるかを何も言わない（人の選択肢は、人が反応できるときだけ）
                let could = x.others_could_react.unwrap();
                if could {
                    with += 1;
                } else {
                    without += 1;
                }
                // 次の `update` も、誰も鳴かず和了らなければ、相手に選択肢があってもなくても同じ形：
                // （reach_accepted・dora）＋次のツモで終わる（人のツモなら、選ぶことなく切る立直中の打牌まで）
                let next = &sent[i + 1];
                let ty = types(&next.u);
                let head = ty
                    .iter()
                    .position(|t| !matches!(*t, "reach_accepted" | "dora"))
                    .unwrap();
                match ty[head] {
                    "tsumo" => {
                        let e = &next.u["events"][head];
                        if e["actor"] != human {
                            assert_eq!(ty.len(), head + 1, "seed {seed}: {ty:?}");
                            assert_eq!(next.wait, Some(Wait::Turn));
                        } else {
                            assert!(ty.len() == head + 1 || ty.last() == Some(&"dahai"));
                        }
                    }
                    "pon" | "daiminkan" | "hora" | "ryukyoku" => {}
                    t => panic!("seed {seed}: {t} after a discard"),
                }
            }
            for x in &sent {
                // 相手のツモは必ず `update` の最後で、その後に手番の間がある（立直中のツモ切りだけのときも）
                let ev = x.u["events"].as_array().unwrap();
                for (i, e) in ev.iter().enumerate() {
                    if (e["type"] == "tsumo" || e["type"] == "pon") && e["actor"] != human {
                        assert_eq!(i, ev.len() - 1);
                        assert_eq!(x.wait, Some(Wait::Turn));
                        turns += 1;
                    }
                }
            }
            assert_eq!(joined, s.seat_events().unwrap(), "seed {seed}");
        }
        eprintln!(
            "discards: {with} with and {without} without a reaction by the opponents, {turns} opponents' turns"
        );
        assert!(with > 100 && without > 1500);
    }

    /// 相手の抜き（と槓）は、ほかの席の返事が決まってから、嶺上のツモかロンと同じ `update` で、待ちなしで送る。
    /// 人がロンできるときだけ、先に送って聞く。
    /// 人の抜き・暗槓・加槓は、ロンできる相手がいてもいなくても、そこで切ってすぐ送り、同じ待ち（`replacement`）を置く
    #[test]
    fn a_nuki_is_sent_with_its_replacement_draw_after_the_others_replied() {
        // 人も相手も、抜けるなら抜く。ほかは RuleBot（抜きへのロンはする。`PASS` なら抜きへのロンを見送る）
        fn after_kita(s: &Session) -> bool {
            kita_actor(s).is_some()
        }
        fn kita_actor(s: &Session) -> Option<u8> {
            match s.game.current_kyoku().events().last() {
                Some(mj_core::event::Event::Kita { actor, .. }) => Some(*actor),
                _ => None,
            }
        }
        fn bot<const PASS: bool>(s: &Session, seat: u8, ch: &[String]) -> String {
            if PASS && after_kita(s) {
                return "pass".into();
            }
            let k = ch.iter().find(|c| c.starts_with("kita")).cloned();
            k.unwrap_or_else(|| as_human(s.rulebot(seat).unwrap(), ch))
        }
        /// 人の加槓に相手がロンできる局面を作る打ち方：加槓・暗槓・抜き・ポンができればする。ほかは RuleBot。
        /// web/packages/engine/tests/game-loop.test.ts の eager と同じ
        fn eager(s: &Session, ch: &[String]) -> String {
            ["kakan", "ankan", "kita", "pon"]
                .iter()
                .find_map(|k| ch.iter().find(|c| c.starts_with(k)).cloned())
                .unwrap_or_else(|| as_human(s.rulebot(s.human_seat()).unwrap(), ch))
        }
        // 抜きに反応できるのはまれ（1500 局に 1 回ほど）なので、種を決めておく。エンジンが変わって外れたら、
        // MJ_SCAN_NUKI=1 cargo test --release -p mj-wasm a_nuki -- --nocapture で探し直す
        const ONLY_OPPONENTS: [u64; 2] = [6071, 7510];
        const HUMAN: [u64; 2] = [4002, 6676];
        // 人の抜き・加槓（加槓は人が eager で打つ）に相手がロンできる種（game-loop.test.ts でも使う）
        const OWN_KITA: [u64; 2] = [1124, 10290];
        const OWN_KAKAN: [u64; 3] = [1755, 2117, 5764];
        if std::env::var("MJ_SCAN_NUKI").is_ok() {
            for seed in 0..12_000u64 {
                let mut s = Session::new(cfg(seed, (seed % 3) as u8)).unwrap();
                while !s.is_over() {
                    let p = s.pending();
                    if after_kita(&s) {
                        eprintln!(
                            "seed {seed}: the human is asked: {}, the human's kita: {}",
                            p.human.is_some(),
                            kita_actor(&s) == Some(s.human_seat())
                        );
                    }
                    let mut acts: Vec<(u8, String)> = p
                        .bots
                        .iter()
                        .map(|(x, c)| (*x, bot::<false>(&s, *x, c)))
                        .collect();
                    if let Some(h) = &p.human {
                        acts.push((s.human_seat(), bot::<false>(&s, s.human_seat(), h)));
                    }
                    s.act(&acts).unwrap();
                }
                let mut s = Session::new(cfg(seed, (seed % 3) as u8)).unwrap();
                while !s.is_over() {
                    let p = s.pending();
                    let last = s.seat_events().unwrap().last().unwrap().clone();
                    let t = last["type"].as_str().unwrap();
                    if ["kita", "ankan", "kakan"].contains(&t) && last["actor"] == s.human_seat() {
                        eprintln!("seed {seed}: eager: an opponent may win on the human's {t}");
                    }
                    let mut acts: Vec<(u8, String)> = p
                        .bots
                        .iter()
                        .map(|(x, c)| (*x, bot::<false>(&s, *x, c)))
                        .collect();
                    if let Some(h) = &p.human {
                        acts.push((s.human_seat(), eager(&s, h)));
                    }
                    s.act(&acts).unwrap();
                }
            }
        }
        let (mut together, mut asked, mut won) = (0, 0, 0);
        let (mut own_cuts, mut own_kans, mut own_won) = (0, 0, 0);
        let runs = (0..10)
            .chain(ONLY_OPPONENTS)
            .chain(HUMAN)
            .chain(OWN_KITA)
            .chain(OWN_KAKAN)
            .flat_map(|seed| [(seed, false), (seed, true)]);
        for (seed, pass) in runs {
            let mut s = Session::new(cfg(seed, (seed % 3) as u8)).unwrap();
            let f = if pass { bot::<true> } else { bot::<false> };
            // 相手だけが抜きに反応できた回数（そのたびに、抜きは送らずに返事を待つ）
            let held = std::cell::Cell::new(0);
            // 人の抜きに、相手が反応できた回数
            let own = std::cell::Cell::new(0);
            let opp = |s: &Session, seat: u8, ch: &[String]| {
                let lines = s.seat_events().unwrap();
                let sent = s.send_plan(0).unwrap().last().unwrap().to;
                let last = lines.last().unwrap();
                let t = last["type"].as_str().unwrap();
                if ["kita", "ankan", "kakan"].contains(&t) && last["actor"] == s.human_seat() {
                    assert_eq!(sent, lines.len(), "the human's {t} is shown at once");
                    own.set(own.get() + 1);
                } else if after_kita(s) && s.pending().human.is_none() {
                    assert!(sent < lines.len(), "kita must wait");
                    held.set(held.get() + 1);
                }
                f(s, seat, ch)
            };
            let mut human = |s: &Session, ch: &[String]| {
                if OWN_KAKAN.contains(&seed) {
                    eager(s, ch)
                } else {
                    f(s, s.human_seat(), ch)
                }
            };
            let sent = send_all(&mut s, &mut human, &opp);
            if ONLY_OPPONENTS.contains(&seed) {
                assert!(held.get() > 0, "seed {seed}: rerun with MJ_SCAN_NUKI=1");
            }
            if OWN_KITA.contains(&seed) || OWN_KAKAN.contains(&seed) {
                assert!(own.get() > 0, "seed {seed}: rerun with MJ_SCAN_NUKI=1");
            }
            let asked0 = asked;
            for (j, x) in sent.iter().enumerate() {
                let ty = types(&x.u);
                for (i, t) in ty.iter().enumerate() {
                    let by_human = x.u["events"][i]["actor"] == s.human_seat();
                    if by_human && ["kita", "ankan", "kakan"].contains(t) {
                        // いつもここで切れ、同じ待ち。続き（嶺上のツモ・カンドラ・ロン）は次の `update`
                        assert_eq!((i + 1, x.wait), (ty.len(), Some(Wait::Replacement)));
                        assert!(x.u["choices"].is_null() && x.u["over"] == false);
                        let next = types(&sent[j + 1].u)[0];
                        assert!(["tsumo", "dora", "hora"].contains(&next), "{next}");
                        own_cuts += 1;
                        own_kans += usize::from(*t != "kita");
                        own_won += usize::from(next == "hora");
                        continue;
                    }
                    if *t != "kita" {
                        continue;
                    }
                    // 先にした槓のカンドラ（後めくり）は、次の抜きの後に出る
                    match ty[i + 1..].iter().find(|t| **t != "dora") {
                        // 抜きで終わるのは、人がロンできて聞くときだけ。待ちはない
                        None => {
                            assert_eq!(x.wait, None);
                            let ch = x.u["choices"].as_array().unwrap();
                            assert!(ch.iter().any(|c| c == "ron"));
                            asked += 1;
                        }
                        Some(&"tsumo") => together += 1,
                        Some(&"hora") => won += 1,
                        Some(n) => panic!("seed {seed}: {n} after kita"),
                    }
                }
            }
            if HUMAN.contains(&seed) {
                assert!(asked > asked0, "seed {seed}: rerun with MJ_SCAN_NUKI=1");
            }
        }
        eprintln!("kita: {together} with the draw, {won} with a ron, {asked} asked the human");
        eprintln!("the human's: {own_cuts} cuts ({own_kans} kans), {own_won} with a ron");
        assert!(together > 20 && won >= 1);
        assert!(own_cuts > 20 && own_kans > 0 && own_won > 0);
    }

    /// 全抜きの打ち方で 1 局：人は北をためて、`nuki_all` が `min` 以上で、残りが 24 枚より少ないか立直できるときに全抜き。ほかは RuleBot
    /// （北を切るときも、たまるまではほかの牌を切る）。相手は RuleBot（抜きへのロンは `ron` でするか見送るか）。
    /// 途中の全部の `update` を見て、起きたことを数える
    #[derive(Debug, Default, Clone, PartialEq)]
    struct NukiSeen {
        presses: usize,
        /// 予定どおり全部抜けた・途中で止まった（他の席が行動できた／ツモ和了できた）・相手のロンで局が終わった
        finished: usize,
        stopped_asked: usize,
        stopped_tsumo: usize,
        /// 次の抜きが選択肢になくて止まった（海底など）
        stopped_none: usize,
        ron: usize,
        /// 途中の嶺上で引いた北が、抜かれずに残った
        drew_north: usize,
        /// 最後の 1 枚に他の席が行動できた（止まったことは渡さない）
        last_asked: usize,
        actions: Vec<String>,
        /// 画面が送るもの（全抜きは `nuki:all` の 1 つ。続きはエンジンが送る）
        screen: Vec<String>,
        log: String,
    }

    /// `look` なら途中の `update` を全部確かめる（探すときは省いて速くする）
    fn nuki_game(seed: u64, min: usize, ron: bool, look: bool) -> NukiSeen {
        let human = (seed % 3) as u8;
        let mut s = Session::new(cfg(seed, human)).unwrap();
        let mut seen = NukiSeen::default();
        // 今の全抜きの残り（押した枚数 − 抜いた枚数）と、他の席が行動できたか
        let mut plan: Option<(usize, bool)> = None;
        let mut from = 0;
        while !s.is_over() {
            let p = s.pending();
            let lines = s.seat_events().unwrap();
            let news = &lines[from..];
            from = lines.len();
            let u = look.then(|| s.update(lines.len() - news.len(), None).unwrap());
            if let Some(u) = &u {
                check_visible(u, human, seed);
            }
            let mut acts: Vec<(u8, String)> = p
                .bots
                .iter()
                .map(|(x, ch)| {
                    // AI の打ち手の選択肢は 1 枚ずつのまま（全抜きはない）
                    assert!(ch.iter().all(|c| !c.contains("all")));
                    let a = s.rulebot(*x).unwrap();
                    let kita = lines.last().unwrap()["type"] == "kita";
                    let a = if kita && !ron && ch.iter().any(|c| c == "pass") {
                        "pass".into()
                    } else {
                        a
                    };
                    (*x, a)
                })
                .collect();
            if let Some((_, asked)) = &mut plan
                && !p.bots.is_empty()
                && p.human.is_none()
            {
                *asked = true;
                if let Some(u) = &u {
                    assert!(u["choices"].is_null() && u["nuki_stopped"] == false);
                }
            }
            if let Some(ch) = &p.human {
                let norths = ch.iter().filter(|c| c.starts_with("kita")).count() as u64;
                if let Some((left, asked)) = plan {
                    let drew = news
                        .iter()
                        .any(|e| e["type"] == "tsumo" && e["actor"] == human && e["pai"] == "N");
                    seen.drew_north += usize::from(drew);
                    if drew && left == 0 {
                        assert!(
                            norths > 0,
                            "seed {seed}: the north drawn on the way is left"
                        );
                    }
                    let can_win = ch.iter().any(|c| c == "tsumo");
                    let none = !ch.iter().any(|c| c.starts_with("kita"));
                    let stop = left > 0 && (asked || can_win || none);
                    if let Some(u) = &u {
                        assert_eq!(u["nuki_stopped"], stop, "seed {seed}");
                        assert_eq!(u["choices"].is_null(), left > 0 && !stop, "seed {seed}");
                    }
                    if left == 0 {
                        seen.finished += 1;
                        seen.last_asked += usize::from(asked);
                    } else if asked {
                        seen.stopped_asked += 1;
                    } else if can_win {
                        seen.stopped_tsumo += 1;
                    } else if none {
                        seen.stopped_none += 1;
                    }
                    if left == 0 || stop {
                        plan = None;
                    }
                } else if let Some(u) = &u {
                    assert_eq!(u["nuki_stopped"], false);
                    assert_eq!(u["choices"].as_array().unwrap().len(), ch.len());
                    // 抜ける枚数は、人の手にある北の数（立直中はツモった北だけ）。2 枚より少なければ 0
                    let me = &u["states"].as_array().unwrap().last().unwrap()["seats"]
                        [usize::from(human)];
                    let hand = me["hand"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .filter(|t| *t == "N")
                        .count();
                    let n = match (
                        ch.contains(&"kita".into()),
                        ch.contains(&"kita:tsumogiri".into()),
                    ) {
                        (true, d) => hand + usize::from(d),
                        (false, d) => usize::from(d),
                    };
                    assert_eq!(u["nuki_all"], if n >= 2 { n } else { 0 }, "seed {seed}");
                }
                let a = if let Some((left, asked)) = &mut plan {
                    *left -= 1;
                    *asked = false;
                    let a = s.nuki_next().expect("the next one");
                    seen.actions.push(a.clone());
                    acts.push((human, a));
                    s.act(&acts).unwrap();
                    continue;
                } else {
                    assert_eq!(s.nuki_next(), None);
                    let n = s.nuki_tiles(s.human_seat()).len();
                    if ch.iter().any(|c| c == "tsumo" || c == "ron") {
                        as_human(s.rulebot(human).unwrap(), ch)
                    } else if n >= min
                        && (s.game.current_kyoku().live_remaining() < 24
                            || ch.iter().any(|c| c.starts_with("reach:")))
                    {
                        seen.presses += 1;
                        plan = Some((n - 1, false));
                        seen.screen.push("nuki:all".into());
                        seen.actions.push(s.nuki_all().unwrap());
                        acts.push((human, seen.actions.last().unwrap().clone()));
                        s.act(&acts).unwrap();
                        continue;
                    } else {
                        assert!(n >= 2 || s.nuki_all().is_err());
                        // まだ抜かない：北でない牌を切る
                        let bot = as_human(s.rulebot(human).unwrap(), ch);
                        if bot.starts_with("kita") || bot.starts_with("dahai:N") {
                            ch.iter()
                                .rfind(|c| c.starts_with("dahai:") && !c.starts_with("dahai:N"))
                                .cloned()
                                .unwrap_or(bot)
                        } else {
                            bot
                        }
                    }
                };
                seen.actions.push(a.clone());
                seen.screen.push(a.clone());
                acts.push((human, a));
            }
            s.act(&acts).unwrap();
        }
        seen.ron += usize::from(plan.is_some());
        seen.log = s.finished_log().unwrap();
        seen
    }

    #[test]
    #[ignore]
    fn scan_nuki_all() {
        let n: u64 = std::env::var("N").map_or(1000, |n| n.parse().unwrap());
        let lo: u64 = std::env::var("FROM").map_or(0, |n| n.parse().unwrap());
        for min in [2, 3] {
            for ron in [false, true] {
                if std::env::var("ONE").is_ok() && (min, ron) != (2, false) {
                    continue;
                }
                let mut sum = NukiSeen::default();
                for seed in lo..n {
                    let x = nuki_game(seed, min, ron, false);
                    if x.stopped_asked + x.stopped_tsumo + x.stopped_none + x.last_asked + x.ron > 0
                    {
                        eprintln!(
                            "min {min} ron {ron} seed {seed}: asked {} tsumo {} none {} last {} ron {}",
                            x.stopped_asked, x.stopped_tsumo, x.stopped_none, x.last_asked, x.ron
                        );
                    }
                    sum.presses += x.presses;
                    sum.finished += x.finished;
                    sum.drew_north += x.drew_north;
                }
                eprintln!(
                    "min {min} ron {ron}: {} presses, {} finished, {} norths drawn on the way",
                    sum.presses, sum.finished, sum.drew_north
                );
            }
        }
    }

    fn cfg_json(seed: u64, human: u8) -> String {
        json!({"seed": format!("{seed:#x}"), "human_seat": human, "salt": "00112233445566778899aabbccddeeff", "game_id": "t", "players": ["a", "b", "c"]}).to_string()
    }

    fn timed(seed: u64, human: u8, per: f64, reserve: f64) -> Session {
        let mut c = cfg(seed, human);
        c.time = Some(TimeRules {
            enabled: true,
            per_action: mj_core::rules::DeciSeconds::from_secs(per).unwrap(),
            reserve: mj_core::rules::DeciSeconds::from_secs(reserve).unwrap(),
        });
        Session::new(c).unwrap()
    }

    /// 人の判断まで、相手は RuleBot で進める
    fn to_human(s: &mut Session) {
        while s.pending().human.is_none() && !s.is_over() {
            let acts: Vec<(u8, String)> = s
                .pending()
                .bots
                .iter()
                .map(|(x, _)| (*x, s.rulebot(*x).unwrap()))
                .collect();
            s.act(&acts).unwrap();
        }
    }

    /// GAME_UI §9.16：0.1 秒の数え、1 手の中なら予備は減らない、超えた分だけ予備から、出すたびに 1 手が戻る、予備は局をまたいで持ち越す
    #[test]
    fn the_clock_counts_tenths_and_carries_the_reserve() {
        let mut s = timed(3, 0, 3.0, 20.0);
        to_human(&mut s);
        let d = s.human_decision();
        let v = |s: &Session, ms: f64| {
            let c = s.clock(ms).unwrap();
            (c.mv, c.reserve, c.timed_out)
        };
        assert_eq!(v(&s, 0.0), (30, 200, false));
        assert_eq!(v(&s, 99.0), (30, 200, false));
        assert_eq!(v(&s, 100.0), (29, 200, false));
        assert_eq!(v(&s, 2999.9), (1, 200, false));
        assert_eq!(v(&s, 3000.0), (0, 200, false));
        assert_eq!(v(&s, 5670.0), (0, 174, false));
        assert_eq!(v(&s, 22_999.0), (0, 1, false));
        assert_eq!(v(&s, 23_000.0), (0, 0, true));
        assert_eq!(v(&s, 1e12), (0, 0, true));
        assert_eq!(s.clock(0.0).unwrap().decision, d);
        // 見るだけでは減らない。使ったら残る（例：5.67 秒 → 予備 17.4）
        assert_eq!(s.spend(5670.0).unwrap().reserve, 174);
        let a = s.pending().human.unwrap()[0].clone();
        s.act(&[(0, a)]).unwrap();
        to_human(&mut s);
        assert_eq!(s.human_decision(), d + 1);
        // 次の判断：1 手は満タン、予備は続き
        assert_eq!(v(&s, 0.0), (30, 174, false));
        assert_eq!(v(&s, 1000.0), (20, 174, false));
        // 局をまたいでも戻らない（半荘）。人の判断の全部で予備は増えない
        let mut h = {
            let mut c = cfg(5, 1);
            c.length = Length::Hanchan;
            c.time = Some(TimeRules {
                enabled: true,
                per_action: mj_core::rules::DeciSeconds(10),
                reserve: mj_core::rules::DeciSeconds(50),
            });
            Session::new(c).unwrap()
        };
        let mut last = 50;
        let mut kyokus = BTreeSet::new();
        while !h.is_over() {
            to_human(&mut h);
            if h.is_over() {
                break;
            }
            kyokus.insert(h.position().unwrap().unwrap().0);
            assert_eq!(h.clock(0.0).unwrap().reserve, last);
            // 1.2 秒ずつ考える：0.2 秒ずつ予備が減る（0 で止まる）
            last = h.spend(1200.0).unwrap().reserve;
            let a = as_human(h.rulebot(1).unwrap(), &h.pending().human.unwrap());
            let mut acts: Vec<(u8, String)> = h
                .pending()
                .bots
                .iter()
                .map(|(x, _)| (*x, h.rulebot(*x).unwrap()))
                .collect();
            acts.push((1, a));
            h.act(&acts).unwrap();
        }
        assert!(kyokus.len() > 2 && last == 0, "{kyokus:?} {last}");
    }

    /// `update` の `decision` は人の判断だけを数える：0 から 1 ずつ増え、飛ばない（相手だけの判断があったかが分からない）
    #[test]
    fn the_decision_number_counts_only_the_human() {
        let mut hidden = 0;
        for seed in 0..30u64 {
            let human = (seed % 3) as u8;
            let mut s = Session::new(cfg(seed, human)).unwrap();
            let mut seen = Vec::new();
            let mut from = 0;
            while !s.is_over() {
                let u = s.update(from, None).unwrap();
                from += u["events"].as_array().unwrap().len();
                let p = s.pending();
                assert_eq!(u["decision"].is_null(), p.human.is_none());
                if p.human.is_some() {
                    seen.push(u["decision"].as_u64().unwrap());
                } else {
                    hidden += 1;
                }
                let mut acts: Vec<(u8, String)> = p
                    .bots
                    .iter()
                    .map(|(x, _)| (*x, s.rulebot(*x).unwrap()))
                    .collect();
                if let Some(h) = &p.human {
                    acts.push((human, as_human(s.rulebot(human).unwrap(), h)));
                }
                s.act(&acts).unwrap();
            }
            let want: Vec<u64> = (0..seen.len() as u64).collect();
            assert_eq!(seen, want, "seed {seed}");
        }
        // 相手だけの判断ポイントがあった（数えていれば飛んでいた）
        assert!(hidden > 100, "{hidden}");
    }

    /// game-loop.test.ts の時計のテストの種を探す：人（ツモ切り・見送り・最初の選択肢）と相手が同じ判断ポイントで考える種
    #[test]
    #[ignore]
    fn scan_together() {
        for seed in 1..3000u64 {
            let human = (seed % 3) as u8;
            let mut s = Session::new(cfg(seed, human)).unwrap();
            let mut n = 0;
            while !s.is_over() {
                let p = s.pending();
                let mut acts: Vec<(u8, String)> = p
                    .bots
                    .iter()
                    .map(|(x, _)| (*x, s.rulebot(*x).unwrap()))
                    .collect();
                if let Some(ch) = &p.human {
                    n += usize::from(!p.bots.is_empty());
                    let a = ch
                        .iter()
                        .find(|c| c.starts_with("dahai:") && c.ends_with(":tsumogiri"))
                        .cloned()
                        .or_else(|| ch.iter().find(|c| *c == "pass").cloned())
                        .unwrap_or_else(|| ch[0].clone());
                    acts.push((human, a));
                }
                s.act(&acts).unwrap();
            }
            if n > 0 {
                eprintln!("seed {seed}: {n}");
            }
        }
    }

    /// 持ち時間なし（天鳳三麻の既定）：時計はない。`update` の欄は判断の番号だけ増える
    #[test]
    fn no_clock_without_time() {
        let mut s = Session::new(cfg(3, 0)).unwrap();
        to_human(&mut s);
        assert_eq!(s.time(), None);
        assert_eq!(s.clock(1e9), None);
        assert_eq!(s.spend(1e9), None);
        // 両方 0・範囲の外・0.1 の倍数でない値は始められない
        for t in [
            json!({"enabled": true, "per_action": 0.0, "reserve": 0.0}),
            json!({"enabled": true, "per_action": 600.1, "reserve": 0.0}),
            json!({"enabled": true, "per_action": 0.25, "reserve": 1.0}),
        ] {
            let mut v: Value = serde_json::from_str(&cfg_json(3, 0)).unwrap();
            v["time"] = t.clone();
            let r = Config::from_json(&v.to_string()).and_then(Session::new);
            assert!(r.is_err(), "{t}");
        }
        let mut v: Value = serde_json::from_str(&cfg_json(3, 0)).unwrap();
        v["time"] = json!({"enabled": true, "per_action": 3.0, "reserve": 20.0});
        let s = Session::new(Config::from_json(&v.to_string()).unwrap()).unwrap();
        assert_eq!(s.time().unwrap().reserve.0, 200);
    }

    /// 時間切れの行動（GAME_UI §9.16）：どれも人の選択肢の中から
    #[test]
    fn timeout_actions_follow_the_table() {
        let mut seen = BTreeSet::new();
        for seed in 0..200u64 {
            let human = (seed % 3) as u8;
            let mut s = timed(seed, human, 1.0, 0.0);
            while !s.is_over() {
                to_human(&mut s);
                if s.is_over() {
                    break;
                }
                let ch = s.pending().human.unwrap();
                let a = s.timeout_action().unwrap();
                assert!(ch.contains(&a), "seed {seed}: {a} not in {ch:?}");
                let last = s.seat_events().unwrap().last().unwrap().clone();
                let t = last["type"].as_str().unwrap();
                let mine = last["actor"] == human;
                if ch.iter().any(|c| c == "pass") {
                    assert_eq!(a, "pass");
                    seen.insert(if ch.iter().any(|c| c == "ron") {
                        "ron -> pass"
                    } else {
                        "call -> pass"
                    });
                } else if t == "tsumo" && mine {
                    assert!(a.starts_with("dahai:") && a.ends_with(":tsumogiri"), "{a}");
                    if ch.iter().any(|c| c == "tsumo") {
                        seen.insert("tsumo -> tsumogiri");
                    }
                    if ch.iter().any(|c| c.starts_with("reach:")) {
                        seen.insert("reach -> tsumogiri");
                    }
                    if ch.iter().any(|c| c == "kyushu") {
                        seen.insert("kyushu -> tsumogiri");
                    }
                    if ch.iter().any(|c| c.starts_with("kita")) {
                        seen.insert("kita -> tsumogiri");
                    }
                    if !ch
                        .iter()
                        .any(|c| c.starts_with("dahai:") && !c.ends_with(":tsumogiri"))
                    {
                        seen.insert("riichi -> tsumogiri");
                    }
                } else if (t == "pon" || t == "chi") && mine {
                    // 手牌の一番右の、切れる牌
                    assert_eq!(Some(&a), ch.iter().rfind(|c| c.starts_with("dahai:")));
                    seen.insert("after pon -> rightmost");
                }
                // 進めるのは RuleBot の打ち方（立直・ポン・和了の場面も通るように）。時間切れの行動で進めるのは決定論のテスト
                assert!(s.clock(1000.0).unwrap().timed_out);
                let mut acts: Vec<(u8, String)> = s
                    .pending()
                    .bots
                    .iter()
                    .map(|(x, _)| (*x, s.rulebot(*x).unwrap()))
                    .collect();
                acts.push((human, as_human(s.rulebot(human).unwrap(), &ch)));
                s.act(&acts).unwrap();
            }
        }
        eprintln!("{seen:?}");
        for k in [
            "ron -> pass",
            "call -> pass",
            "tsumo -> tsumogiri",
            "reach -> tsumogiri",
            "kita -> tsumogiri",
            "riichi -> tsumogiri",
            "after pon -> rightmost",
        ] {
            assert!(seen.contains(k), "{k}: {seen:?}");
        }
    }

    /// 切れない抜きドラ（フィーバー、`kita.discardable = false`）を引いたら、時間切れでは抜く
    #[test]
    fn timeout_takes_out_an_undiscardable_nuki_tile() {
        let mut s = manual([TWO_NORTHS, J1, J2], "N", "E");
        let mut rules = s.game.rules().clone();
        rules.kita.discardable = false;
        let sc = mj_core::scenario::Scenario::new(rules.clone(), &[TWO_NORTHS, J1, J2])
            .draws("N")
            .rinshan("E");
        s.game = Game::new(rules, WallSource::Manual(vec![sc.wall()]));
        let ch = s.pending().human.unwrap();
        assert!(!ch.iter().any(|c| c == "dahai:N:tsumogiri"), "{ch:?}");
        assert_eq!(s.timeout_action().unwrap(), "kita:tsumogiri");
    }

    /// 牌の設定の卓（T4e、フィーバーの t4e_nuki_pai.rs の gold_north と同じ卓）：天鳳三麻を牌の設定の行に直し、北を黒 2 枚と金 2 枚
    /// （効果 4 を 1）にした卓。validate は今は北抜き × tiles.set を断るので、卓を直に作る
    fn gold_north_session(hand: &str, draws: &str, rinshan: &str) -> Session {
        use mj_core::rules::{TileColor, TileSetRow, presets, tile_set_rows_of};
        let mut rules = tile_set_rows_of(&presets::tenhou_sanma()).rules;
        rules.tiles.set.retain(|x| x.tile != "N");
        for (color, effects) in [(TileColor::Plain, vec![]), (TileColor::Gold, vec![(4, 1)])] {
            rules.tiles.set.push(TileSetRow {
                tile: "N".into(),
                color,
                count: 2,
                effects,
            });
        }
        let mut s = Session::new(cfg(1, 0)).unwrap();
        let sc = mj_core::scenario::Scenario::new(rules.clone(), &[hand, J1, J2])
            .draws(draws)
            .rinshan(rinshan);
        s.game = Game::new(rules, WallSource::Manual(vec![sc.wall()]));
        s
    }

    /// 人の席で、色の付いた抜き牌（金の北）を抜ける（T4e、オーナー 2027-01-01 11:50）：選択肢に kita:Ng・kita:Ng:tsumogiri が出て、
    /// act が受け、全抜きはツモった金の北から手牌の金の北まで拾う。黒の北はふつうの字牌（抜きに入らない）。
    /// 直す前（act が parse_human で読み、nuki_tiles が KitaPaiFrom を拾わない形）は、act が「選択肢にない」で、全抜きが 0 枚で断った
    #[test]
    fn a_human_pulls_the_colored_nuki_tiles_on_a_tile_set_table() {
        let hand = "1m 9m 1p 2p 3p 4s 5s 6s E S W N Ng";
        // 1 つずつ：ツモった金の北を抜き、嶺上の後に手牌の金の北を抜く
        let mut s = gold_north_session(hand, "Ng", "E S");
        let ch = s.pending().human.unwrap();
        for c in ["kita:Ng", "kita:Ng:tsumogiri"] {
            assert!(ch.iter().any(|x| x == c), "{c}: {ch:?}");
        }
        assert!(
            !ch.iter()
                .any(|x| x == "kita" || x == "kita:tsumogiri" || x == "kita:N"),
            "{ch:?}"
        );
        s.act(&[(0, "kita:Ng:tsumogiri".into())]).unwrap();
        let ch = s.pending().human.unwrap();
        assert!(ch.iter().any(|x| x == "kita:Ng"), "{ch:?}");
        assert!(!ch.iter().any(|x| x == "kita:Ng:tsumogiri"), "{ch:?}");
        s.act(&[(0, "kita:Ng".into())]).unwrap();
        let pulled: Vec<(String, bool)> = s
            .game
            .current_kyoku()
            .events()
            .iter()
            .filter_map(|e| match e {
                Event::Kita { pai, tsumogiri, .. } => Some((pai.to_string(), *tsumogiri)),
                _ => None,
            })
            .collect();
        assert_eq!(
            pulled,
            [("Ng".to_string(), true), ("Ng".to_string(), false)]
        );
        // 黒の北は抜けない：今の形の北抜き（kita）は読めるが選択肢にない。読めない表記は、前と同じくその理由で断る
        let e = s.act(&[(0, "kita".into())]).unwrap_err();
        assert!(e.contains("is not a choice"), "{e}");
        let e = s.act(&[(0, "kita:N".into())]).unwrap_err();
        assert!(e.contains("invalid action"), "{e}");
        // 全抜き：ツモった金の北が先、手牌の金の北が後。黒の北は入らない
        let mut s = gold_north_session(hand, "Ng", "E S");
        assert_eq!(s.nuki_all().unwrap(), "kita:Ng:tsumogiri");
        s.act(&[(0, "kita:Ng:tsumogiri".into())]).unwrap();
        assert_eq!(s.nuki_next().as_deref(), Some("kita:Ng"));
        assert_eq!(s.nuki_next(), None);
    }

    /// 決定論：時間切れで決まった対局と、同じ行動を人が送った対局で、牌譜の出来事が同じ（違うのは rules.time だけ）
    #[test]
    fn a_timed_out_game_has_the_same_events_as_the_same_actions_sent() {
        for seed in 0..6u64 {
            let human = (seed % 3) as u8;
            let mut a = timed(seed, human, 1.0, 2.0);
            let mut acts_log = Vec::new();
            while !a.is_over() {
                to_human(&mut a);
                if a.is_over() {
                    break;
                }
                let x = a.timeout_action().unwrap();
                a.spend(1e9);
                acts_log.push(x.clone());
                let mut acts: Vec<(u8, String)> = a
                    .pending()
                    .bots
                    .iter()
                    .map(|(x, _)| (*x, a.rulebot(*x).unwrap()))
                    .collect();
                acts.push((human, x));
                a.act(&acts).unwrap();
            }
            let mut b = Session::new(cfg(seed, human)).unwrap();
            let mut it = acts_log.iter();
            while !b.is_over() {
                to_human(&mut b);
                if b.is_over() {
                    break;
                }
                let mut acts: Vec<(u8, String)> = b
                    .pending()
                    .bots
                    .iter()
                    .map(|(x, _)| (*x, b.rulebot(*x).unwrap()))
                    .collect();
                acts.push((human, it.next().unwrap().clone()));
                b.act(&acts).unwrap();
            }
            let strip = |log: String| -> Vec<Value> {
                log.lines()
                    .map(|l| {
                        let mut v: Value = serde_json::from_str(l).unwrap();
                        if v["type"] == "game_start" {
                            v["rules"]["time"] = Value::Null;
                        }
                        v
                    })
                    .collect()
            };
            let (la, lb) = (a.finished_log().unwrap(), b.finished_log().unwrap());
            assert!(la.contains("\"per_action\":1.0") && !lb.contains("per_action"));
            assert_eq!(strip(la), strip(lb), "seed {seed}");
        }
    }

    /// 手で組んだ牌山の 1 局（席 0 が親で、人）
    fn manual(hands: [&str; 3], draws: &str, rinshan: &str) -> Session {
        let mut s = Session::new(cfg(1, 0)).unwrap();
        let rules = s.game.rules().clone();
        let sc = mj_core::scenario::Scenario::new(rules.clone(), &hands)
            .draws(draws)
            .rinshan(rinshan);
        s.game = Game::new(rules, WallSource::Manual(vec![sc.wall()]));
        s
    }

    /// 前の `update` の続き全部
    fn rest(s: &Session, from: &mut usize) -> Value {
        let u = s.update(*from, None).unwrap();
        *from += u["events"].as_array().unwrap().len();
        u
    }

    /// 聴牌でも九種九牌でもない相手
    const J1: &str = "1m 9m E S W 2p 5p 8p 3s 6s 2p 5p 8p";
    const J2: &str = "1m 9m S W P 3p 6p 9s 4s 7s 3p 6p 9s";
    /// 北 2 枚と 1s・4s 待ちの形（北をツモると 3 枚。1 枚抜いても、北の対子で聴牌のまま）
    const TWO_NORTHS: &str = "1p 2p 3p 4p 5p 6p 7p 8p 9p 2s 3s N N";
    /// 北の単騎で待つ相手（抜いた北にロンできる）
    const NORTH_WAIT: &str = "1s 1s 1s 5s 5s 5s 6s 6s 6s 7s 7s 7s N";

    /// GAME_UI §9.1 C・GAME_PROTOCOL §5.2：嶺上牌でツモ和了できる形になったら、予定を残して止まって聞く
    #[test]
    fn nuki_all_stops_when_the_replacement_tile_wins() {
        let mut s = manual([TWO_NORTHS, J1, J2], "N", "4s");
        let mut from = 0;
        let u = rest(&s, &mut from);
        assert_eq!(
            (u["nuki_all"].clone(), u["nuki_stopped"].clone()),
            (json!(3), json!(false))
        );
        let a = s.nuki_all().unwrap();
        assert_eq!(a, "kita:tsumogiri");
        s.act(&[(0, a)]).unwrap();
        let u = rest(&s, &mut from);
        assert_eq!(types(&u), ["kita", "tsumo"]);
        assert_eq!(u["nuki_stopped"], true);
        let ch = u["choices"].as_array().unwrap();
        assert!(ch.iter().any(|c| c == "tsumo") && ch.iter().any(|c| c == "kita"));
        assert_eq!(s.nuki_next(), None);
        // 止まった後は、ふつうの 1 手（ツモ和了）
        s.act(&[(0, "tsumo".into())]).unwrap();
        let u = rest(&s, &mut from);
        assert_eq!(u["nuki_stopped"], false);
        assert!(types(&u).contains(&"hora"));
    }

    /// 他の席がその抜きに行動できたら、返事を解決してから止まる（見送れば聞く・ロンなら局が終わる）
    #[test]
    fn nuki_all_stops_when_an_opponent_could_win_on_it() {
        for ron in [false, true] {
            let mut s = manual([TWO_NORTHS, NORTH_WAIT, J2], "N", "E");
            let mut from = 0;
            rest(&s, &mut from);
            let a = s.nuki_all().unwrap();
            s.act(&[(0, a)]).unwrap();
            // 相手の返事を待つ間は、抜きだけ（選択肢なし。止まったとも言わない）
            let u = rest(&s, &mut from);
            assert_eq!(types(&u), ["kita"]);
            assert!(u["choices"].is_null() && u["nuki_stopped"] == false);
            assert!(s.pending().bots[0].1.contains(&"ron".to_string()));
            s.act(&[(1, if ron { "ron" } else { "pass" }.into())])
                .unwrap();
            let u = rest(&s, &mut from);
            if ron {
                assert!(types(&u).contains(&"hora") && s.is_over());
                assert_eq!(u["nuki_stopped"], false);
                assert!(s.humans[0].nuki.is_none());
            } else {
                assert_eq!(types(&u), ["tsumo"]);
                assert_eq!(u["nuki_stopped"], true);
                assert!(u["choices"].as_array().unwrap().iter().any(|c| c == "kita"));
                assert_eq!(s.nuki_next(), None);
            }
        }
    }

    /// 予定を全部抜いたら、最後の 1 枚に相手が行動できても `nuki_stopped` は付けない。
    /// 今のルール（北だけ）では、同じ牌を抜くので最初の 1 枚で止まり、この形は起きない。予定の残りを空にして確かめる
    #[test]
    fn nuki_all_does_not_tell_about_the_last_tile() {
        let mut s = manual([TWO_NORTHS, NORTH_WAIT, J2], "N", "E");
        let mut from = 0;
        rest(&s, &mut from);
        let a = s.nuki_all().unwrap();
        s.humans[0].nuki.as_mut().unwrap().left.clear();
        s.act(&[(0, a)]).unwrap();
        rest(&s, &mut from);
        s.act(&[(1, "pass".into())]).unwrap();
        let u = rest(&s, &mut from);
        assert_eq!(types(&u), ["tsumo"]);
        assert_eq!(u["nuki_stopped"], false);
        assert!(!u["choices"].is_null());
    }

    /// 途中の嶺上牌で引いた北は予定に入らず、残して聞く。選んだ牌（`nuki_tiles`）も同じ進め方
    #[test]
    fn nuki_all_leaves_a_north_drawn_on_the_way() {
        const ONE: &str = "1p 2p 3p 4p 5p 6p 7p 8p 9p 2s 5s 8s N";
        for tiles in [
            None,
            Some(vec!["kita".to_string(), "kita:tsumogiri".to_string()]),
        ] {
            let mut s = manual([ONE, J1, J2], "N", "1s N");
            let mut from = 0;
            assert_eq!(rest(&s, &mut from)["nuki_all"], 2);
            let a = s.nuki(tiles.as_deref()).unwrap();
            assert_eq!(a, "kita:tsumogiri");
            s.act(&[(0, a)]).unwrap();
            let u = rest(&s, &mut from);
            assert_eq!(types(&u), ["kita", "tsumo"]);
            assert!(u["choices"].is_null() && u["nuki_stopped"] == false && u["nuki_all"] == 0);
            let b = s.nuki_next().unwrap();
            assert_eq!(b, "kita");
            s.act(&[(0, b)]).unwrap();
            let u = rest(&s, &mut from);
            assert_eq!(types(&u), ["kita", "tsumo"]);
            assert_eq!(u["events"][1]["pai"], "N");
            assert_eq!(u["nuki_stopped"], false);
            assert_eq!(u["nuki_all"], 0);
            assert!(
                u["choices"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|c| c == "kita:tsumogiri")
            );
            assert_eq!(s.nuki_next(), None);
        }
        // 抜けない牌・1 枚だけは拒んで、何も変えない
        let mut s = manual([ONE, J1, J2], "N", "1s N");
        for bad in [vec!["kita"], vec!["kita", "kita"], vec!["kita", "dahai:1p"]] {
            let t: Vec<String> = bad.iter().map(ToString::to_string).collect();
            assert!(s.nuki(Some(&t)).is_err(), "{bad:?}");
            assert!(s.humans[0].nuki.is_none());
        }
    }

    /// 立直中はツモった北だけが抜けるので、手牌に北が何枚あっても `nuki_all` は 0
    #[test]
    fn nuki_all_is_zero_in_riichi() {
        let mut s = manual([TWO_NORTHS, J1, J2], "E 1m 9m N", "");
        let mut from = 0;
        // 立直の前は手牌の 2 枚が抜ける
        let u = rest(&s, &mut from);
        assert_eq!(u["nuki_all"], 2);
        s.act(&[(0, "reach:E:tsumogiri".into())]).unwrap();
        while s.pending().human.is_none() {
            let acts: Vec<(u8, String)> = s
                .pending()
                .bots
                .iter()
                .map(|(x, _)| (*x, s.rulebot(*x).unwrap()))
                .collect();
            s.act(&acts).unwrap();
        }
        let u = rest(&s, &mut from);
        let ch = u["choices"].as_array().unwrap();
        assert!(ch.iter().any(|c| c == "kita:tsumogiri") && !ch.iter().any(|c| c == "kita"));
        assert_eq!(u["nuki_all"], 0);
        assert!(s.nuki_all().is_err());
    }

    /// 自然な対局で：途中の全部の `update` を確かめ（欄・見えるもの・止まり方）、牌譜が 1 枚ずつ送ったときと同じ。
    /// 297 は海底の前で次の抜きが選択肢になくて止まる種（`scan_nuki_all` で見つけた）
    #[test]
    fn nuki_all_gives_the_same_log_as_one_by_one() {
        let mut presses = 0;
        let mut drew = 0;
        for seed in (0..80).chain([297]) {
            let x = nuki_game(seed, 2, false, true);
            if seed == 297 {
                assert_eq!(x.stopped_none, 1, "rerun scan_nuki_all");
            }
            presses += x.presses;
            drew += x.drew_north;
            // 同じ行動を 1 つずつ送る
            let mut s = Session::new(cfg(seed, (seed % 3) as u8)).unwrap();
            let mut it = x.actions.iter();
            while !s.is_over() {
                let p = s.pending();
                let mut acts: Vec<(u8, String)> = p
                    .bots
                    .iter()
                    .map(|(x, ch)| {
                        let kita = s.seat_events().unwrap().last().unwrap()["type"] == "kita";
                        let a = s.rulebot(*x).unwrap();
                        (
                            *x,
                            if kita && ch.iter().any(|c| c == "pass") {
                                "pass".into()
                            } else {
                                a
                            },
                        )
                    })
                    .collect();
                if p.human.is_some() {
                    acts.push((s.human_seat(), it.next().unwrap().clone()));
                }
                s.act(&acts).unwrap();
            }
            assert_eq!(it.next(), None);
            assert_eq!(s.finished_log().unwrap(), x.log, "seed {seed}");
        }
        eprintln!("{presses} presses, {drew} norths drawn on the way");
        assert!(presses >= 5);
    }

    /// 抽選の相手：同じ種・同じ人の行動なら同じ牌譜。乱数は席・判断の番号・種で変わり、0 以上 1 未満で偏らない
    #[test]
    fn sampling_opponents_are_decided_by_the_seed() {
        let mut logs = BTreeSet::new();
        let mut units = Vec::new();
        for seed in 0..100u64 {
            let run = |units: &mut Vec<f64>| {
                let mut s = Session::new(cfg(seed, (seed % 3) as u8)).unwrap();
                let mut pick = chooser(seed);
                while !s.is_over() {
                    let p = s.pending();
                    let mut acts = Vec::new();
                    for (x, ch) in &p.bots {
                        units.push(s.sample_unit(*x));
                        acts.push((*x, samplers(&s, *x, ch)));
                    }
                    if let Some(h) = &p.human {
                        acts.push((s.human_seat(), pick(h)));
                    }
                    s.act(&acts).unwrap();
                }
                s.finished_log().unwrap()
            };
            let a = run(&mut units);
            assert_eq!(a, run(&mut Vec::new()), "seed {seed}");
            logs.insert(a);
        }
        assert_eq!(logs.len(), 100);
        assert!(units.iter().all(|u| (0.0..1.0).contains(u)));
        let distinct: BTreeSet<u64> = units.iter().map(|u| u.to_bits()).collect();
        assert_eq!(distinct.len(), units.len());
        let mean = units.iter().sum::<f64>() / units.len() as f64;
        assert!((mean - 0.5).abs() < 0.03, "{mean} over {}", units.len());
        // 拒まれた行動では番号が進まない（同じ値のまま）
        let mut s = Session::new(cfg(7, 0)).unwrap();
        let before = [0, 1, 2].map(|x| s.sample_unit(x));
        assert!(before[0] != before[1] && before[1] != before[2]);
        assert!(s.act(&[]).is_err());
        assert_eq!(before, [0, 1, 2].map(|x| s.sample_unit(x)));
    }

    /// 途中までの `update` は、後ろの行の中身も、後ろに行があることも入れない
    /// 前の作りの update（牌譜の始めから全部を読み直す）。今の作り（触れる局だけ読む）と同じ値になるかを比べるためだけに残す
    /// 写しを使わずに、今の局面から作り直した全情報版の牌譜
    fn fresh_full(s: &Session) -> Vec<Value> {
        let salt = s.salt.clone();
        game_log(&s.game, &s.meta, &mut |_| salt.clone())
    }

    /// 写しを使わずに作り直した席視点版の牌譜
    fn fresh_seat(s: &Session, seat: u8) -> Vec<Value> {
        redact(&fresh_full(s), Viewer::Seat(seat)).unwrap()
    }

    fn update_whole(s: &Session, seat: u8, from: usize, to: Option<usize>) -> Value {
        let mut lines = fresh_seat(s, seat);
        let to = to.unwrap_or(lines.len());
        lines.truncate(to);
        let text = mj_log::to_jsonl(&lines);
        let replay = Replay::from_jsonl(&text).unwrap();
        let fields = drawn::Fields::from_jsonl(&text).unwrap();
        let mut first: std::collections::BTreeMap<i64, u64> = std::collections::BTreeMap::new();
        for e in &lines[from..] {
            if let (Some(k), Some(i)) = (e["kyoku_idx"].as_i64(), e["event_idx"].as_u64())
                && k >= 0
            {
                let x = first.entry(k).or_insert(i);
                *x = (*x).min(i);
            }
        }
        let (mut states, mut uses) = (Vec::new(), Vec::new());
        for (&k, &e0) in &first {
            states.extend(
                replay
                    .kyoku_states(k as i32)
                    .unwrap()
                    .into_iter()
                    .skip(e0 as usize),
            );
            uses.extend(
                drawn::drawn_uses(&replay, &fields, k as i32)
                    .unwrap()
                    .into_iter()
                    .filter(|u| u["event_idx"].as_u64().is_some_and(|x| x >= e0)),
            );
        }
        json!({ "states": serde_json::to_value(&states).unwrap(), "uses": uses })
    }

    /// update が読み直すのは game_start と触れる局の行だけ：半荘（局をまたぐ差分・前の局の途中まで）と、フィーバー三麻（抜き・暗槓の
    /// 「ツモった牌を使ったか」）で、判断のたびの差分と、始めからの差分と、途中で切った差分の卓の状態が、全部を読み直した値と同じ
    #[test]
    fn an_update_reads_only_the_kyoku_it_touches_and_gives_what_the_whole_log_gives_even_from_the_kept_copy()
     {
        let mut uses = 0;
        let mut kyokus = 0;
        for (seed, length, rules) in [
            (7, Length::Hanchan, Preset::Tenhou),
            (3, Length::Single, Preset::Fever),
            (12, Length::Single, Preset::Fever),
        ] {
            let mut s = Session::new(Config {
                length,
                rules,
                ..cfg(seed, 0)
            })
            .unwrap();
            let mut pick = chooser(seed);
            let mut sent = 0;
            let mut guard = 0;
            let check = |s: &Session, from: usize, to: Option<usize>| {
                let (now, whole) = (
                    s.update_of(0, from, to).unwrap(),
                    update_whole(s, 0, from, to),
                );
                assert_eq!(
                    now["states"], whole["states"],
                    "seed {seed}: states {from}..{to:?}"
                );
                assert_eq!(
                    now["uses"], whole["uses"],
                    "seed {seed}: uses {from}..{to:?}"
                );
                now["uses"].as_array().unwrap().len()
            };
            while !s.is_over() {
                guard += 1;
                assert!(guard < 5000, "the game did not end");
                // 牌譜の写しは、卓が進んだら作り直した物と同じ（前の局面の物が残らない）
                let fresh = fresh_seat(&s, 0);
                assert_eq!(
                    s.seat_events_of(0).unwrap(),
                    fresh,
                    "seed {seed}: seat log at {guard}"
                );
                assert_eq!(
                    s.full_events(),
                    fresh_full(&s),
                    "seed {seed}: full log at {guard}"
                );
                let n = fresh.len();
                // 比べるのは 3 回の判断に 1 回（ほかの回の差分は、次に比べる差分に含まれる）
                if guard % 3 == 0 {
                    uses += check(&s, sent, None);
                    // 前の局の行から（局をまたぐ）、途中で切った所まで
                    check(
                        &s,
                        sent.saturating_sub(40),
                        Some(n.saturating_sub(1).max(sent.saturating_sub(40))),
                    );
                    sent = n;
                }
                let p = s.pending();
                let mut acts = Vec::new();
                if let Some(ch) = &p.human {
                    acts.push((0, pick(ch)));
                }
                for (seat, _) in &p.bots {
                    acts.push((*seat, s.rulebot(*seat).unwrap()));
                }
                s.act(&acts).unwrap();
            }
            check(&s, 0, None);
            kyokus += s
                .seat_events_of(0)
                .unwrap()
                .iter()
                .filter(|e| e["type"] == "kyoku_start")
                .count();
        }
        // 半荘は局をまたぎ、抜きの「使ったか」も比べた
        assert!(kyokus > 4, "{kyokus} kyoku");
        assert!(uses > 0, "no nuki or kan was compared");
    }

    #[test]
    fn a_partial_update_says_nothing_about_the_rest() {
        let mut s = Session::new(cfg(5, 1)).unwrap();
        play(&mut s, &mut chooser(5));
        let n = s.seat_events().unwrap().len();
        let mut from = 0;
        for to in 1..=n {
            let u = s.update(from, Some(to)).unwrap();
            assert_eq!(u["events"].as_array().unwrap().len(), to - from);
            assert_eq!(u["over"], json!(to == n));
            assert!(u["choices"].is_null());
            from = to;
        }
        assert!(s.update(0, Some(n + 1)).is_err());
        assert!(s.update(3, Some(2)).is_err());
    }

    #[test]
    fn observations_are_for_opponents_and_match_the_action_space() {
        let mut s = Session::new(cfg(11, 0)).unwrap();
        let mut n = 0;
        while !s.is_over() && n < 30 {
            let p = s.pending();
            for (seat, ch) in &p.bots {
                let o = s.observation(*seat).unwrap();
                let mask = o["mask"].as_array().unwrap();
                assert_eq!(mask.len(), mj_features::NUM_ACTIONS);
                let ones = mask
                    .iter()
                    .filter(|x| x.as_f64() == Some(1.0) || x.as_bool() == Some(true))
                    .count();
                assert_eq!(ones, ch.len());
                n += 1;
            }
            if p.human.is_some() {
                assert!(s.observation(0).is_err());
            }
            let mut acts: Vec<(u8, String)> = p
                .bots
                .iter()
                .map(|(x, _)| (*x, s.rulebot(*x).unwrap()))
                .collect();
            if let Some(h) = &p.human {
                acts.push((0, h[h.len() - 1].clone()));
            }
            s.act(&acts).unwrap();
        }
        assert!(n > 0);
    }

    /// AI の表記の北抜き（ツモった北、D-148）を人の表記に（人の席を RuleBot が打つとき）
    fn as_human(a: String, choices: &[String]) -> String {
        if a == "kita" {
            if choices.iter().any(|c| c == "kita:tsumogiri") {
                "kita:tsumogiri".into()
            } else {
                "kita".into()
            }
        } else {
            a
        }
    }

    /// 画面のテスト（web/apps/replay/tests/game.spec.ts）の局面：種・人の席・人の行動の列（最後まで）。
    /// 人は RuleBot と同じに打ち、`target` に当たる選択肢が出たら（`max` 回まで）それを選ぶ。`done` を満たす対局だけ使う
    struct Want {
        name: &'static str,
        target: fn(&[String]) -> Option<String>,
        max: usize,
        done: fn(&[Value], u8) -> bool,
    }

    fn by(events: &[Value], human: u8, ty: &str) -> bool {
        events
            .iter()
            .any(|e| e["type"] == ty && e["actor"] == human)
    }

    /// 人が、相手の ty（抜き・加槓）の牌でロンした
    fn ron_on(events: &[Value], human: u8, ty: &str) -> bool {
        events.windows(2).any(|w| {
            w[0]["type"] == ty
                && w[0]["actor"] != human
                && w[1]["type"] == "hora"
                && w[1]["actor"] == human
        })
    }

    fn find(w: &Want, length: Length) -> Value {
        // 珍しい局面は、1 から探すと debug の検査で数分かかるので、見つかった種の近くから探す
        let first = match w.name {
            "pon_choice" => 350,
            "kan_choice" => 150,
            "ron_on_kita" => 4000,
            _ => 1,
        };
        for seed in first..20_000u64 {
            let human = (seed % 3) as u8;
            let mut s = Session::new(Config {
                length,
                ..cfg(seed, human)
            })
            .unwrap();
            let mut acts = Vec::new();
            let mut forced = 0;
            while !s.is_over() {
                let p = s.pending();
                let mut v: Vec<(u8, String)> = p
                    .bots
                    .iter()
                    .map(|(x, _)| (*x, s.rulebot(*x).unwrap()))
                    .collect();
                if let Some(ch) = &p.human {
                    let t = if forced < w.max { (w.target)(ch) } else { None };
                    let a = match t {
                        Some(a) => {
                            forced += 1;
                            a
                        }
                        None => as_human(s.rulebot(human).unwrap(), ch),
                    };
                    acts.push(a.clone());
                    v.push((human, a));
                }
                s.act(&v).unwrap();
            }
            let ev = mj_log::parse_jsonl(&s.finished_log().unwrap()).unwrap();
            if forced > 0 && (w.done)(&ev, human) || w.max == 0 && (w.done)(&ev, human) {
                let mut v = json!({"name": w.name, "seed": format!("{seed:#x}"), "seat": human, "actions": acts});
                if length == Length::Hanchan {
                    v["length"] = json!("hanchan");
                }
                return v;
            }
        }
        panic!("no seed for {}", w.name);
    }

    fn pick(ch: &[String], f: impl Fn(&str) -> bool) -> Option<String> {
        ch.iter().find(|c| f(c)).cloned()
    }

    fn scenarios() -> Value {
        let wants = [
            Want {
                name: "reach_and_win",
                target: |c| pick(c, |a| a.starts_with("reach:")),
                max: 1,
                done: |e, h| {
                    by(e, h, "reach") && e.iter().any(|x| x["type"] == "hora" && x["actor"] == h)
                },
            },
            Want {
                name: "tsumo",
                target: |_| None,
                max: 0,
                done: |e, h| {
                    e.iter()
                        .any(|x| x["type"] == "hora" && x["actor"] == h && x["target"] == h)
                },
            },
            Want {
                name: "ron",
                target: |_| None,
                max: 0,
                done: |e, h| {
                    e.iter()
                        .any(|x| x["type"] == "hora" && x["actor"] == h && x["target"] != h)
                },
            },
            Want {
                name: "pon",
                target: |c| pick(c, |a| a.starts_with("pon:")),
                max: 1,
                done: |e, h| by(e, h, "pon"),
            },
            Want {
                name: "pass_on_pon",
                target: |c| {
                    if c.iter().any(|a| a.starts_with("pon:")) && !c.iter().any(|a| a == "ron") {
                        pick(c, |a| a == "pass")
                    } else {
                        None
                    }
                },
                max: 1,
                done: |_, _| true,
            },
            Want {
                name: "ankan",
                target: |c| pick(c, |a| a.starts_with("ankan:")),
                max: 1,
                done: |e, h| by(e, h, "ankan"),
            },
            Want {
                name: "kakan",
                target: |c| pick(c, |a| a.starts_with("kakan:") || a.starts_with("pon:")),
                max: 4,
                done: |e, h| by(e, h, "kakan"),
            },
            Want {
                name: "kita_drawn",
                target: |c| {
                    if c.iter().any(|a| a == "kita") && c.iter().any(|a| a == "kita:tsumogiri") {
                        Some("kita:tsumogiri".into())
                    } else {
                        None
                    }
                },
                max: 1,
                done: |e, h| {
                    e.iter()
                        .any(|x| x["type"] == "kita" && x["actor"] == h && x["tsumogiri"] == true)
                },
            },
            Want {
                name: "kita_hand",
                target: |c| {
                    if c.iter().any(|a| a == "kita") && c.iter().any(|a| a == "kita:tsumogiri") {
                        Some("kita".into())
                    } else {
                        None
                    }
                },
                max: 1,
                done: |e, h| {
                    e.iter()
                        .any(|x| x["type"] == "kita" && x["actor"] == h && x["tsumogiri"] == false)
                },
            },
            // 鳴き方が 2 通り以上あるポン（赤の有無。GAME_UI §9.1 E）
            Want {
                name: "pon_choice",
                target: |c| {
                    if c.iter().filter(|a| a.starts_with("pon:")).count() > 1 {
                        pick(c, |a| a.starts_with("pon:"))
                    } else {
                        None
                    }
                },
                max: 1,
                done: |e, h| by(e, h, "pon"),
            },
            // 槓の種類が 2 つ以上ある手番（暗槓・加槓。GAME_UI §9.4）。2 つになるまでは、ポンして溜める
            Want {
                name: "kan_choice",
                target: |c| {
                    let kan = |a: &str| a.starts_with("ankan:") || a.starts_with("kakan:");
                    match c.iter().filter(|a| kan(a)).count() {
                        0 => pick(c, |a| a.starts_with("pon:")),
                        // 1 つのうちは槓しない（RuleBot の打牌に任せると槓することがあるので、打牌を選ぶ）
                        1 => pick(c, |a| a.starts_with("dahai:") && a.ends_with(":tsumogiri")),
                        _ => c.iter().rfind(|a| kan(a)).cloned(),
                    }
                },
                max: 30,
                done: |e, h| by(e, h, "ankan") || by(e, h, "kakan"),
            },
            // 相手が抜いた北へのロンを聞かれる（鳴かれる牌の印。GAME_UI §9.3）。加槓へのロンは 2 万局に 1 回もなかった
            Want {
                name: "ron_on_kita",
                target: |_| None,
                max: 0,
                done: |e, h| ron_on(e, h, "kita"),
            },
            Want {
                name: "kyushu",
                target: |c| pick(c, |a| a == "kyushu"),
                max: 1,
                done: |e, _| {
                    e.iter()
                        .any(|x| x["type"] == "ryukyoku" && x["reason"] == "kyushu_kyuhai")
                },
            },
            Want {
                name: "exhaustive_draw",
                target: |_| None,
                max: 0,
                done: |e, _| {
                    e.iter()
                        .any(|x| x["type"] == "ryukyoku" && x["reason"] == "exhaustive")
                },
            },
        ];
        let mut out: Vec<Value> = wants.iter().map(|w| find(w, Length::Single)).collect();
        // 全抜きが止まる（海底の前で、次の抜きが選択肢にない。GAME_PROTOCOL §5.2）。`nuki:all` は画面の「全抜き」
        let x = nuki_game(297, 2, false, false);
        assert_eq!(x.stopped_none, 1);
        out.push(
            json!({"name": "nuki_all_stopped", "seed": "0x129", "seat": 0, "actions": x.screen}),
        );
        // 半荘（東南戦）：人は RuleBot と同じに打つ。西入（延長戦）・連荘（本場が 1 以上の局）・荒牌流局がそろう対局
        let hanchan = [Want {
            name: "hanchan_west",
            target: |_| None,
            max: 0,
            done: |e, _| {
                e.iter()
                    .any(|x| x["type"] == "kyoku_start" && x["bakaze"] == "W")
                    && e.iter().any(|x| {
                        x["type"] == "kyoku_start" && x["honba"].as_u64().unwrap_or(0) >= 1
                    })
                    && e.iter()
                        .any(|x| x["type"] == "ryukyoku" && x["reason"] == "exhaustive")
            },
        }];
        out.extend(hanchan.iter().map(|w| find(w, Length::Hanchan)));
        Value::Array(out)
    }

    /// 画面のテストの局面の一覧（web/apps/replay/tests/game-scenarios.json）が、今のエンジンで作ったものと同じこと。
    /// エンジン（mj-core・mj-bots）が変わって局面が変わったら、MJ_WRITE_GAME_SCENARIOS=1 で作り直す
    #[test]
    fn game_scenarios_fixture_is_current() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../web/apps/replay/tests/game-scenarios.json"
        );
        let now = serde_json::to_string_pretty(&scenarios()).unwrap() + "\n";
        if std::env::var("MJ_WRITE_GAME_SCENARIOS").is_ok() {
            std::fs::write(path, &now).unwrap();
        }
        let saved = std::fs::read_to_string(path)
            .unwrap_or_default()
            .replace("\r\n", "\n");
        assert_eq!(
            saved, now,
            "game-scenarios.json is stale: rerun with MJ_WRITE_GAME_SCENARIOS=1"
        );
    }

    /// 半荘：同じ種と同じ人の行動の列から同じ牌譜、牌譜の検査、局をまたいだ卓の状態が欠けずに続く、見えてよい情報だけ、終局まで
    #[test]
    fn hanchan_games_are_whole_and_checked() {
        let mut wests = 0;
        for seed in 0..20u64 {
            let human = (seed % 3) as u8;
            let c = Config {
                length: Length::Hanchan,
                ..cfg(seed, human)
            };
            let mut a = Session::new(c.clone()).unwrap();
            let mut pick = chooser(seed);
            let mut from = 0usize;
            let mut last: Option<(i64, i64)> = None;
            let mut acts_log = Vec::new();
            loop {
                let u = a.update(from, None).unwrap();
                check_visible(&u, human, seed);
                // 卓の状態は (局, イベント) が 1 つずつ続く。局が替わったら次の局の 0 から
                for st in u["states"].as_array().unwrap() {
                    let k = st["kyoku_idx"].as_i64().unwrap();
                    let e = st["event_idx"].as_i64().unwrap();
                    match last {
                        None => assert_eq!((k, e), (0, 0)),
                        Some((lk, le)) => assert!(
                            (k == lk && e == le + 1) || (k == lk + 1 && e == 0),
                            "seed {seed}: {lk}:{le} -> {k}:{e}"
                        ),
                    }
                    last = Some((k, e));
                }
                from += u["events"].as_array().unwrap().len();
                if a.is_over() {
                    break;
                }
                let p = a.pending();
                let mut v: Vec<(u8, String)> = p
                    .bots
                    .iter()
                    .map(|(x, _)| (*x, a.rulebot(*x).unwrap()))
                    .collect();
                if let Some(h) = &p.human {
                    let x = pick(h);
                    acts_log.push(x.clone());
                    v.push((human, x));
                }
                a.act(&v).unwrap();
            }
            let log = a.finished_log().unwrap();
            let events = mj_log::parse_jsonl(&log).unwrap();
            mj_log::validate_full(&events).unwrap();
            mj_log::replay::replay_strict(&events).unwrap();
            assert_eq!(events[0]["rules"]["table"]["length"], "hanchan");
            assert_eq!(events.last().unwrap()["type"], "game_end");
            let kyokus = events.iter().filter(|e| e["type"] == "kyoku_start").count();
            // 1 局で終わるのは飛び（点数が 0 未満）のときだけ
            let tobi = events.last().unwrap()["tobi"]
                .as_array()
                .unwrap()
                .iter()
                .any(|t| t == true);
            assert!(
                kyokus >= 2 || tobi,
                "seed {seed}: a hanchan ended after one kyoku without tobi"
            );
            wests += usize::from(
                events
                    .iter()
                    .any(|e| e["type"] == "kyoku_start" && e["bakaze"] == "W"),
            );
            // 同じ種・同じ人の行動 → 同じ牌譜
            let mut b = Session::new(c).unwrap();
            let mut it = acts_log.iter();
            play(&mut b, &mut |_| it.next().unwrap().clone());
            assert_eq!(b.finished_log().unwrap(), log);
            // 全部をつないだ席視点版は、全情報版を redact したもの
            assert_eq!(
                redact(&events, Viewer::Seat(human)).unwrap(),
                a.seat_events().unwrap()
            );
        }
        eprintln!("hanchan: {wests} of 20 went into the west round");
    }

    /// 半荘の対局では、1 局戦で学んだモデル（manifest のルールが 1 局戦）は使えない
    #[test]
    fn single_kyoku_models_do_not_fit_hanchan() {
        let m = json!({
            "format": "mj-onnx-policy/1",
            "rules": {"preset": "tenhou-sanma", "overrides": format!("[table]{}length = 'single'", char::from(10)), "length": "single"},
            "actions": {"count": 325, "names_sha256": crate::model::actions_sha256()},
            "observation": {"policy_dim": 441, "rule_feature_keys_sha256": crate::model::rule_feature_keys_sha256(), "max_events": 192},
            "inputs": [{"name": "policy"}],
            "reward": {"spec": "tenhou-sanma-7dan+"},
            "fixture": {"rows": 500, "seed": 1, "rows_file": "rows.json"},
        })
        .to_string();
        assert_eq!(
            crate::model::check_manifest_for(&m, Length::Single)["ok"],
            true
        );
        let h = crate::model::check_manifest_for(&m, Length::Hanchan);
        assert_eq!(h["ok"], false);
        assert!(h["problems"][0].as_str().unwrap().contains("table.length"));
        // 東風戦は第29版から受ける（GAME_PROTOCOL §2）。知らない値は断る
        assert_eq!(Length::parse("tonpuu").unwrap(), Length::Tonpuu);
        assert!(Length::parse("nanpuu").is_err());
    }

    /// 配信画面のテスト用の半荘の牌譜と注釈（web/apps/replay/public/fixtures/game-hanchan.{mjlog,annot}.jsonl）：
    /// 局面 hanchan_west と同じ種（0x1f）で、3 席とも RuleBot が打つ。注釈は判断ポイントごとの選んだ行動と選択肢（AI の表記）。
    /// 席 0 の名前は学習している席に見えるように「s3@u100」。MJ_WRITE_GAME_HANCHAN=1 で書き、ふだんは書いたものと同じかを確かめる
    #[test]
    fn hanchan_stream_fixture_is_current() {
        let mut c = cfg(0x1f, 1);
        c.length = Length::Hanchan;
        c.players = vec!["s3@u100".into(), "rulebot".into(), "rulebot".into()];
        c.game_id = "game-hanchan-0x1f".into();
        let mut s = Session::new(c).unwrap();
        let mut annot = Vec::new();
        while !s.is_over() {
            let k = s.game.kyokus().count() as i64 - 1;
            let e = s.game.current_kyoku().events().len() as i64 - 1;
            let mut acts = Vec::new();
            for d in s.game.decisions().to_vec() {
                let a = s.rulebot(d.seat).unwrap();
                annot.push(json!({"game_id": "game-hanchan-0x1f", "kyoku_idx": k, "event_idx": e, "seat": d.seat,
                    "decision": a, "choices": d.choices.iter().map(ToString::to_string).collect::<Vec<_>>(), "model": "rulebot"}));
                let a = if d.seat == s.human_seat() {
                    as_human(a, &s.pending().human.unwrap())
                } else {
                    a
                };
                acts.push((d.seat, a));
            }
            s.act(&acts).unwrap();
        }
        let log = s.finished_log().unwrap();
        let events = mj_log::parse_jsonl(&log).unwrap();
        mj_log::validate_full(&events).unwrap();
        mj_log::validate_annotations(&annot, &events).unwrap();
        assert!(
            events
                .iter()
                .any(|x| x["type"] == "kyoku_start" && x["bakaze"] == "W")
        );
        let annot_text = mj_log::to_jsonl(&annot);
        let dir = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../web/apps/replay/public/fixtures/"
        );
        if std::env::var("MJ_WRITE_GAME_HANCHAN").is_ok() {
            std::fs::write(format!("{dir}game-hanchan.mjlog.jsonl"), &log).unwrap();
            std::fs::write(format!("{dir}game-hanchan.annot.jsonl"), &annot_text).unwrap();
        }
        let read = |n: &str| {
            std::fs::read_to_string(format!("{dir}{n}"))
                .unwrap_or_default()
                .replace(char::from(13), "")
        };
        assert_eq!(
            read("game-hanchan.mjlog.jsonl"),
            log,
            "rerun with MJ_WRITE_GAME_HANCHAN=1"
        );
        assert_eq!(
            read("game-hanchan.annot.jsonl"),
            annot_text,
            "rerun with MJ_WRITE_GAME_HANCHAN=1"
        );
    }

    /// ③ の半荘のモデル（manifest のルールが天鳳三麻の半荘：上書きなし、または length = 'hanchan'）は半荘で選べ、1 局戦では選べない
    #[test]
    fn hanchan_models_fit_hanchan_only() {
        for overrides in [
            String::new(),
            format!("[table]{}length = 'hanchan'", char::from(10)),
        ] {
            let m = json!({
                "format": "mj-onnx-policy/1",
                "rules": {"preset": "tenhou-sanma", "overrides": overrides, "length": "hanchan"},
                "actions": {"count": 325, "names_sha256": crate::model::actions_sha256()},
                "observation": {"policy_dim": 441, "rule_feature_keys_sha256": crate::model::rule_feature_keys_sha256(), "max_events": 192},
                "inputs": [{"name": "policy"}, {"name": "opp_facts_ext"}],
                "reward": {"spec": "tenhou-sanma-7dan+"},
                "fixture": {"rows": 500, "seed": 1, "rows_file": "rows.json"},
            })
            .to_string();
            assert_eq!(
                crate::model::check_manifest_for(&m, Length::Hanchan)["ok"],
                true,
                "{overrides:?}"
            );
            assert_eq!(
                crate::model::check_manifest_for(&m, Length::Single)["ok"],
                false,
                "{overrides:?}"
            );
        }
    }
}
