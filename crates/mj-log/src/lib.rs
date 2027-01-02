//! 牌譜（`docs/spec/LOG_FORMAT.md` v0.9）の読み書き・検証・情報の秘匿（redact）。
//!
//! 検証と変換は `serde_json::Value` の上で行う。エンジン（`mj-core`）の型付きのイベントから
//! 牌譜を作るのは [`write`]。

use mj_core::rules::{
    AnkanVisibility, KanDoraColumnDrawn, Manzu, Rules, RyukyokuReveal, WallLayout,
};
use mj_core::tile::Tile;
use mj_core::wall::{Wall, tile_multiset};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt;

pub mod mjai;
pub mod replay;
pub mod schema;
pub mod tsumogiri;
pub mod view;
pub mod write;

/// フィーバーのルールでない牌譜の版（天鳳三麻・雀魂三麻。LOG_FORMAT §3.1）
pub const FORMAT_VERSION: &str = "0.6";
/// フィーバーのルールの牌譜の版（0.9：立直の後の抜きでの昇格の印 `kita.fever`。オーナー 2026-12-18）
pub const FORMAT_VERSION_FEVER: &str = "0.9";
/// フィーバーのルールの牌譜の前の版。`kita.fever` がない（その頃のエンジンは抜きで昇格しない）。読むだけで、書かない
pub const FORMAT_VERSION_FEVER_08: &str = "0.8";
/// フィーバーのルールの牌譜の前の前の版。宣言の印（`reach.fever`）もない。読むだけで、書かない
pub const FORMAT_VERSION_FEVER_OLD: &str = "0.7";
/// 牌の設定の新しい形（`tiles.set` が空でない）の牌譜の版（段 2 の T4、Q-フィーバー-8 の答え、オーナー 2026-12-31。LOG_FORMAT §3.1）。
/// 銀 `v`・金 `g` と、どの種類にも付く赤・虹の表記、祝儀の内訳 `tile`・`tile_mul`・`score_digit`、役 `TileDora` が出うる
pub const FORMAT_VERSION_SET: &str = "1.0";
/// スピードアップモードの卓（`speed.enabled`）の牌譜の版（2027-01-02、Q-フィーバー-31 の答え・設計 §7.2。LOG_FORMAT §3.1）。
/// 行 `yokoku` と `tsumo.yokoku` が出うる。牌の設定・フィーバーの卓でも、スピードアップモードならこの版
pub const FORMAT_VERSION_SPEED: &str = "1.1";
/// 読める版
pub const KNOWN_VERSIONS: [&str; 11] = [
    "0.1", "0.2", "0.3", "0.4", "0.5", "0.6", "0.7", "0.8", "0.9", "1.0", "1.1",
];
pub const HIDDEN: &str = "?";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogError(pub String);

impl fmt::Display for LogError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for LogError {}

fn err<T>(msg: impl Into<String>) -> Result<T, LogError> {
    Err(LogError(msg.into()))
}

/// 牌譜に書く版（LOG_FORMAT §3.1、オーナー 2026-12-16・2026-12-18）：フィーバーの欄・表記が出るルール（フィーバーの発動の条件・フィ萬とバ萬・虹 7・アリス）だけ 0.9。
/// ほかは 0.6 のまま（天鳳三麻・雀魂三麻の牌譜は 1 バイトも変わらない）
pub fn format_version_for(rules: &Rules) -> &'static str {
    // スピードアップモードの卓は 1.1（今の 8 つのプリセットは切ってあるので、下の決め方のまま）
    if rules.speed.enabled {
        return FORMAT_VERSION_SPEED;
    }
    // 新しい形の卓（tiles.set か新しいアリス alice.on_*。段 2 の T4・T5）は 1.0。今の 8 つのプリセットはどちらもないので、
    // 下の 0.6・0.9 の決め方のまま（Q-フィーバー-8 の答えの 2）
    if new_form(rules) {
        return FORMAT_VERSION_SET;
    }
    let r = &rules.tiles.rainbow_sevens;
    let fever = rules.fever.enabled()
        || rules.tiles.manzu == Manzu::OnesSevensFiBa
        || r.m > 0
        || r.p > 0
        || r.s > 0
        || rules.alice.enabled;
    if fever {
        FORMAT_VERSION_FEVER
    } else {
        FORMAT_VERSION
    }
}

/// 版 1.0 で書く新しい形の卓か：牌の設定 `tiles.set` があるか、新しいアリス（`alice.on_*` のどれかが `none` でない）
fn new_form(rules: &Rules) -> bool {
    !rules.tiles.set.is_empty() || rules.alice.new_alice()
}

/// 読める版か、版とルールが合うかを確かめる（LOG_FORMAT §3.1）。知らない版は黙って欄を捨てずに断る
pub fn check_version(version: &str, rules: &Rules) -> Result<(), LogError> {
    known_version(version)?;
    // スピードアップモードの卓 ↔ 1.1（どちらか片方だけなら断る）
    match (rules.speed.enabled, version == FORMAT_VERSION_SPEED) {
        (true, true) => return Ok(()),
        (true, false) => {
            return err(format!(
                "スピードアップモード（speed.enabled）の卓の牌譜なのに、版が {version} です（この卓の牌譜は {FORMAT_VERSION_SPEED}）"
            ));
        }
        (false, true) => {
            return err(format!(
                "版 {FORMAT_VERSION_SPEED} はスピードアップモード（speed.enabled）の卓の牌譜だけの版です"
            ));
        }
        (false, false) => {}
    }
    // 新しい形の卓 ↔ 1.0（どちらか片方だけなら断る）
    match (new_form(rules), version == FORMAT_VERSION_SET) {
        (true, true) => return Ok(()),
        (true, false) => {
            return err(format!(
                "牌の設定（tiles.set）か新しいアリス（alice.on_*）の卓の牌譜なのに、版が {version} です（この卓の牌譜は {FORMAT_VERSION_SET}）"
            ));
        }
        (false, true) => {
            return err(format!(
                "版 {FORMAT_VERSION_SET} は牌の設定（tiles.set）か新しいアリス（alice.on_*）の卓の牌譜だけの版です"
            ));
        }
        (false, false) => {}
    }
    let fever = format_version_for(rules) == FORMAT_VERSION_FEVER;
    match (
        fever,
        [
            FORMAT_VERSION_FEVER_OLD,
            FORMAT_VERSION_FEVER_08,
            FORMAT_VERSION_FEVER,
        ]
        .contains(&version),
    ) {
        (true, false) => err(format!(
            "フィーバーのルールの牌譜なのに、版が {version} です。0.7 より前の試しのフィーバーの牌譜は読めません"
        )),
        (false, true) => err(format!(
            "版 {version} はフィーバーのルールの牌譜だけの版です（このルールの牌譜は {FORMAT_VERSION}）"
        )),
        _ => Ok(()),
    }
}

fn known_version(version: &str) -> Result<(), LogError> {
    if KNOWN_VERSIONS.contains(&version) {
        return Ok(());
    }
    err(format!(
        "牌譜の版 {version} は、この版の読み手（{} まで）では読めません",
        KNOWN_VERSIONS[KNOWN_VERSIONS.len() - 1]
    ))
}

/// `game_start` の版とルール。版を先に見る（知らない版はルールのキーも知らないことがあるので、版の文で断る）
pub(crate) fn start_rules(version: Option<&str>, rules: &Value) -> Result<Rules, LogError> {
    // 欄のない入力（テストなどが組む途中の列）は、今までどおり 0.6 として読む。フィーバーのルールなら下で断る
    let version = version.unwrap_or(FORMAT_VERSION);
    known_version(version)?;
    let rules: Rules = serde_json::from_value(rules.clone())
        .map_err(|e| LogError(format!("game_start.rules: {e}")))?;
    check_version(version, &rules)?;
    Ok(rules)
}

/// 区切りに空白を入れない JSON（キー順は入力のまま、非 ASCII はエスケープしない）。
pub fn canonical_json(v: &Value) -> String {
    serde_json::to_string(v).expect("Value always serializes")
}

pub fn parse_jsonl(text: &str) -> Result<Vec<Value>, LogError> {
    text.lines()
        .enumerate()
        .filter(|(_, l)| !l.trim().is_empty())
        .map(|(i, l)| serde_json::from_str(l).map_err(|e| LogError(format!("line {}: {e}", i + 1))))
        .collect()
}

pub fn to_jsonl(events: &[Value]) -> String {
    events.iter().map(|e| canonical_json(e) + "\n").collect()
}

fn tiles_json(t: &[Tile]) -> Value {
    Value::Array(t.iter().map(|t| Value::String(t.to_string())).collect())
}

/// 牌山を牌譜の形にする：(`tehais`, `wall`)。
pub fn wall_to_json(w: &Wall) -> (Value, Value) {
    let tehais = Value::Array(w.haipai.iter().map(|h| tiles_json(h)).collect());
    let mut wall = json!({
        "pile": tiles_json(&w.pile),
        "dora_indicators": tiles_json(&w.dora_indicators),
        "ura_indicators": tiles_json(&w.ura_indicators),
    });
    // 段 F1-1b：嶺上牌の別の列は fixed_rinshan のときだけ（今の形の牌譜は 1 バイトも同じ。LOG_FORMAT §4.2.1）
    if !w.rinshan.is_empty() {
        wall["rinshan"] = tiles_json(&w.rinshan);
    }
    (tehais, wall)
}

/// 牌山の正規化した JSON（コミットとゴールデンテストの対象）。
pub fn wall_canonical(tehais: &Value, wall: &Value) -> String {
    canonical_json(&json!({"haipai": tehais, "wall": wall}))
}

/// `wall_commit`（LOG_FORMAT §4.6）。
pub fn wall_commit(salt_hex: &str, tehais: &Value, wall: &Value) -> String {
    let mut h = Sha256::new();
    h.update(salt_hex.as_bytes());
    h.update(wall_canonical(tehais, wall).as_bytes());
    format!("sha256:{}", hex::encode(h.finalize()))
}

/// `wall_salt` を OS の暗号論的乱数から作る（16 バイト → 32 文字の16進）。シードからは導出しない。
#[cfg(feature = "salt")]
pub fn generate_salt() -> Result<String, LogError> {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).map_err(|e| LogError(format!("OS RNG unavailable: {e}")))?;
    Ok(hex::encode(b))
}

/// 誰に見せる牌譜か。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Viewer {
    Public,
    Seat(u8),
}

impl Viewer {
    fn label(self) -> String {
        match self {
            Viewer::Public => "public".into(),
            Viewer::Seat(n) => format!("seat:{n}"),
        }
    }

    fn sees_seat(self, seat: u64) -> bool {
        matches!(self, Viewer::Seat(n) if u64::from(n) == seat)
    }
}

fn hidden(n: usize) -> Value {
    Value::Array(vec![Value::String(HIDDEN.into()); n])
}

fn obj_mut<'a>(v: &'a mut Value, what: &str) -> Result<&'a mut Map<String, Value>, LogError> {
    v.as_object_mut()
        .ok_or_else(|| LogError(format!("{what}: event is not an object")))
}

fn rules_of(events: &[Value]) -> Result<Rules, LogError> {
    let gs = events
        .iter()
        .find(|e| e["type"] == "game_start")
        .ok_or_else(|| LogError("no game_start".into()))?;
    let rules = start_rules(gs["format_version"].as_str(), &gs["rules"])?;
    rules
        .validate()
        .map_err(|e| LogError(format!("game_start.rules: {e}")))?;
    Ok(rules)
}

/// 全情報版から席視点版・公開情報版を作る（LOG_FORMAT §5）。イベントの増減・並べ替えはしない。
pub fn redact(events: &[Value], viewer: Viewer) -> Result<Vec<Value>, LogError> {
    let rules = rules_of(events)?;
    let mut out = Vec::with_capacity(events.len());
    for e in events {
        let mut p = e.clone();
        let ty = e["type"].as_str().unwrap_or_default().to_string();
        let actor = e["actor"].as_u64();
        let o = obj_mut(&mut p, &ty)?;
        match ty.as_str() {
            "game_start" => {
                o.insert("visibility".into(), Value::String(viewer.label()));
                if let Some(seed) = o.get_mut("seed").and_then(Value::as_object_mut) {
                    seed.remove("game_seed");
                }
            }
            "kyoku_start" => {
                if let Some(Value::Array(hands)) = o.get_mut("tehais") {
                    for (i, h) in hands.iter_mut().enumerate() {
                        if !viewer.sees_seat(i as u64) {
                            let n = h.as_array().map_or(0, Vec::len);
                            *h = hidden(n);
                        }
                    }
                }
                o.remove("wall");
                o.remove("wall_salt");
            }
            // 予告牌も本人の版だけ（スピードアップモードの卓、設計 §7.1。`tsumo.pai` と同じ：原則 4）
            "tsumo" | "yokoku" => {
                if !actor.is_some_and(|a| viewer.sees_seat(a)) {
                    o.insert("pai".into(), Value::String(HIDDEN.into()));
                }
            }
            "ankan" => {
                if rules.log_visibility.ankan == AnkanVisibility::Closed
                    && !actor.is_some_and(|a| viewer.sees_seat(a))
                {
                    o.insert("consumed".into(), hidden(4));
                }
            }
            "ryukyoku" => {
                let tenpai: Vec<bool> = o
                    .get("tenpai")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().map(|b| b.as_bool().unwrap_or(false)).collect())
                    .unwrap_or_default();
                // 九種九牌は宣言者の手牌を公開範囲に含める（LOG_FORMAT §4.4）
                let declarer = o.get("actor").and_then(Value::as_u64);
                if let Some(Value::Array(hands)) = o.get_mut("hands") {
                    for (i, h) in hands.iter_mut().enumerate() {
                        let shown = viewer.sees_seat(i as u64)
                            || declarer == Some(i as u64)
                            || match rules.log_visibility.ryukyoku_reveal {
                                RyukyokuReveal::All => true,
                                RyukyokuReveal::TenpaiOnly => {
                                    tenpai.get(i).copied().unwrap_or(false)
                                }
                                RyukyokuReveal::None => false,
                            };
                        if !shown {
                            *h = Value::Null;
                        }
                    }
                }
            }
            _ => {}
        }
        out.push(p);
    }
    Ok(out)
}

/// 3つ組 (game_id, kyoku_idx, event_idx)。
pub type EventKey = (String, i64, u64);

pub fn event_key(e: &Value) -> Result<EventKey, LogError> {
    let g = e["game_id"]
        .as_str()
        .ok_or_else(|| LogError(format!("no game_id: {e}")))?;
    let k = e["kyoku_idx"]
        .as_i64()
        .ok_or_else(|| LogError(format!("no kyoku_idx: {e}")))?;
    let i = e["event_idx"]
        .as_u64()
        .ok_or_else(|| LogError(format!("no event_idx: {e}")))?;
    Ok((g.to_string(), k, i))
}

/// 全情報版を検証したときの件数。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Report {
    pub events: usize,
    pub kyoku: usize,
    pub draws: usize,
    pub rinshan_draws: usize,
}

fn tile_list(v: &Value, what: &str) -> Result<Vec<Tile>, LogError> {
    v.as_array()
        .ok_or_else(|| LogError(format!("{what}: not an array")))?
        .iter()
        .map(|t| {
            t.as_str()
                .ok_or_else(|| LogError(format!("{what}: not a string")))?
                .parse::<Tile>()
                .map_err(|e| LogError(format!("{what}: {e}")))
        })
        .collect()
}

/// 全情報版の牌譜を検証する：ID の一意・連番、ルール、牌山の多重集合とコミット、
/// ツモ・嶺上ツモが `pile` の先頭・末尾と一致すること。
pub fn validate_full(events: &[Value]) -> Result<Report, LogError> {
    let rules = rules_of(events)?;
    if events.first().map(|e| &e["type"]) != Some(&json!("game_start")) {
        return err("first event must be game_start");
    }
    if events.first().map(|e| &e["visibility"]) != Some(&json!("full")) {
        return err("game_start.visibility must be full");
    }
    let game_id = event_key(&events[0])?.0;
    let mut seen = BTreeSet::new();
    let mut next_idx: BTreeMap<i64, u64> = BTreeMap::new();
    for e in events {
        let key = event_key(e)?;
        if key.0 != game_id {
            return err(format!("mixed game_id: {}", key.0));
        }
        let want = next_idx.entry(key.1).or_insert(0);
        if key.2 != *want {
            return err(format!(
                "kyoku {} event_idx {} (expected {want})",
                key.1, key.2
            ));
        }
        *want += 1;
        if !seen.insert(key.clone()) {
            return err(format!("duplicate key {key:?}"));
        }
    }
    let mut expected: Vec<Tile> = tile_multiset(&rules.tiles);
    expected.sort();
    let mut report = Report {
        events: events.len(),
        ..Report::default()
    };
    let mut pile: Vec<Tile> = Vec::new();
    let (mut front, mut back) = (0usize, 0usize);
    // 段 F1-1b（LOG_FORMAT §4.2.1）：嶺上牌の別の列と、槓で外したカンドラの列の上段（dora イベントの順）
    let fixed = rules.wall.layout == WallLayout::FixedRinshan;
    let mut rinshan: Vec<Tile> = Vec::new();
    let mut rinshan_used = 0usize;
    let mut kan_tops: Vec<Tile> = Vec::new();
    let mut dora_seen = 0usize;
    // 宣言の印（`reach.fever`）と発動の印（`reach_accepted.fever`）は同じ。違ってよいのは、宣言牌がロンされても立直が成り立つルール
    // （`riichi.no_deposit_on_deal_in = false`）で、発動の印がないときだけ。0.7 には宣言の印がない（LOG_FORMAT §4.7）
    let declared_marks = events[0]["format_version"] != FORMAT_VERSION_FEVER_OLD;
    // 抜きでの昇格の印（`kita.fever`）は 0.9 から（LOG_FORMAT §4.7）
    let kita_marks = events[0]["format_version"] == FORMAT_VERSION_FEVER;
    let mut declared: Option<&Value> = None;
    // スピードアップモードの卓（版 1.1）：席ごとの予告牌と、席の最後の通常のツモ（`yokoku.seen` の牌と比べる）
    let n = usize::from(rules.table.num_players);
    let mut yokoku: Vec<Option<Tile>> = vec![None; n];
    let mut last_draw: Vec<Option<Tile>> = vec![None; n];
    let seat_of = |e: &Value| -> Result<usize, LogError> {
        e["actor"]
            .as_u64()
            .map(|a| a as usize)
            .filter(|a| *a < n)
            .ok_or_else(|| LogError(format!("{e}: actor")))
    };
    for (i, e) in events.iter().enumerate() {
        if !rules.speed.enabled
            && (e["type"] == "yokoku" || (e["type"] == "tsumo" && e.get("yokoku").is_some()))
        {
            return err(format!(
                "{:?}: yokoku is only in a speed-mode (speed.enabled) log",
                event_key(e)?
            ));
        }
        match e["type"].as_str() {
            Some("yokoku") => {
                let a = seat_of(e)?;
                let pai: Tile = e["pai"]
                    .as_str()
                    .ok_or_else(|| LogError("yokoku.pai".into()))?
                    .parse()
                    .map_err(|x| LogError(format!("yokoku.pai: {x}")))?;
                if yokoku[a].is_some() {
                    return err(format!("{:?}: a second yokoku for seat {a}", event_key(e)?));
                }
                let ok = if e["seen"].as_bool() == Some(true) {
                    // もうツモった牌が手から予告牌へ（山は動かない）
                    last_draw[a].take() == Some(pai)
                } else {
                    // 山の次の牌を取り置く（通常のツモと同じく、王牌を残す）
                    front += 1;
                    report.draws += 1;
                    front <= back
                        && pile.get(front - 1) == Some(&pai)
                        && back - front >= rules.wall.reserve()
                };
                if !ok {
                    return err(format!(
                        "{:?}: yokoku does not match wall.pile or the last draw",
                        event_key(e)?
                    ));
                }
                yokoku[a] = Some(pai);
            }
            Some("reach") => declared = Some(e),
            Some("kita") if !kita_marks && e.get("fever").is_some() => {
                return err(format!(
                    "{:?}: kita.fever is only in a v{FORMAT_VERSION_FEVER} log",
                    event_key(e)?
                ));
            }
            Some("reach_accepted") if declared_marks => {
                let ronned = events.get(i + 1).is_some_and(|n| n["type"] == "hora");
                let same = declared.take().is_some_and(|d| {
                    d["actor"] == e["actor"]
                        && (d.get("fever") == e.get("fever")
                            || (ronned && e.get("fever").is_none()))
                });
                if !same {
                    return err(format!(
                        "{:?}: reach_accepted.fever differs from the reach before it",
                        event_key(e)?
                    ));
                }
            }
            Some("kyoku_start") => {
                report.kyoku += 1;
                if e["event_idx"] != json!(0) {
                    return err("kyoku_start must be event_idx 0");
                }
                let tehais = &e["tehais"];
                let wall = &e["wall"];
                let mut all = Vec::new();
                for (i, h) in tehais.as_array().into_iter().flatten().enumerate() {
                    all.extend(tile_list(h, &format!("tehais[{i}]"))?);
                }
                pile = tile_list(&wall["pile"], "wall.pile")?;
                let dora = tile_list(&wall["dora_indicators"], "wall.dora_indicators")?;
                let ura = tile_list(&wall["ura_indicators"], "wall.ura_indicators")?;
                let slots = if fixed {
                    1
                } else {
                    usize::from(rules.wall.dora_indicator_slots)
                };
                if dora.len() != slots || ura.len() != slots {
                    return err("indicator count differs from rules.wall.dora_indicator_slots");
                }
                rinshan = if wall["rinshan"].is_null() {
                    Vec::new()
                } else {
                    tile_list(&wall["rinshan"], "wall.rinshan")?
                };
                let want_rinshan = if fixed {
                    usize::from(rules.wall.rinshan_tiles)
                } else {
                    0
                };
                if rinshan.len() != want_rinshan {
                    return err("wall.rinshan length differs from rules.wall.rinshan_tiles");
                }
                rinshan_used = 0;
                kan_tops.clear();
                dora_seen = 0;
                if e["dora_indicator"].as_str() != Some(dora[0].to_string().as_str()) {
                    return err("kyoku_start.dora_indicator != wall.dora_indicators[0]");
                }
                all.extend(pile.iter().copied());
                all.extend(dora);
                all.extend(ura);
                all.extend(rinshan.iter().copied());
                all.sort();
                if all != expected {
                    return err(format!(
                        "kyoku {}: wall is not the rules' tile multiset",
                        e["kyoku_idx"]
                    ));
                }
                let salt = e["wall_salt"]
                    .as_str()
                    .ok_or_else(|| LogError("no wall_salt".into()))?;
                if e["wall_commit"].as_str() != Some(wall_commit(salt, tehais, wall).as_str()) {
                    return err("wall_commit mismatch");
                }
                front = 0;
                back = pile.len();
                yokoku = vec![None; n];
                last_draw = vec![None; n];
            }
            Some("tsumo") => {
                let pai: Tile = e["pai"]
                    .as_str()
                    .ok_or_else(|| LogError("tsumo.pai".into()))?
                    .parse()
                    .map_err(|x| LogError(format!("tsumo.pai: {x}")))?;
                let rinshan_draw = e["rinshan"].as_bool().unwrap_or(false);
                let a = seat_of(e)?;
                last_draw[a] = (!rinshan_draw).then_some(pai);
                if e["yokoku"].as_bool() == Some(true) {
                    // 予告牌のツモ：山から引かない
                    if rinshan_draw || yokoku[a].take() != Some(pai) {
                        return err(format!(
                            "{:?}: tsumo.yokoku is not the seat's yokoku",
                            event_key(e)?
                        ));
                    }
                    continue;
                }
                if !rinshan_draw && yokoku[a].is_some() {
                    return err(format!(
                        "{:?}: a seat with a yokoku drew from the wall",
                        event_key(e)?
                    ));
                }
                let got = if rinshan_draw && fixed {
                    // 嶺上牌の別の列の先頭から
                    report.rinshan_draws += 1;
                    rinshan_used += 1;
                    rinshan.get(rinshan_used - 1)
                } else if rinshan_draw {
                    report.rinshan_draws += 1;
                    back = back
                        .checked_sub(1)
                        .ok_or_else(|| LogError("pile exhausted".into()))?;
                    pile.get(back)
                } else {
                    report.draws += 1;
                    front += 1;
                    pile.get(front - 1)
                };
                if front > back || got != Some(&pai) {
                    return err(format!(
                        "{:?}: draw does not match wall.pile",
                        event_key(e)?
                    ));
                }
                // 王牌は常に dead_wall 枚：通常のツモの後も、まだ引いていない枚数が reserve 以上残る
                if !rinshan_draw && back - front < rules.wall.reserve() {
                    return err("drew past haitei (rules.wall.dead_wall)");
                }
            }
            // fixed_rinshan の槓：pile のまだ外していない末尾の 2 枚（カンドラ・カン裏の列）を外す。列の上段がもう引かれていたら
            // wall.kan_dora_column_drawn（no_kan ならその槓は不正、kan_without_dora なら外さない）
            Some("ankan" | "kakan" | "daiminkan") if fixed => {
                if back - front >= 2 {
                    kan_tops.push(pile[back - 2]);
                    back -= 2;
                } else if rules.wall.kan_dora_column_drawn == KanDoraColumnDrawn::NoKan {
                    return err(format!(
                        "{:?}: kan after its kan-dora column was drawn (rules.wall.kan_dora_column_drawn = no_kan)",
                        event_key(e)?
                    ));
                }
            }
            Some("dora") if fixed => {
                let ind = e["dora_indicator"].as_str().unwrap_or("");
                dora_seen += 1;
                if kan_tops
                    .get(dora_seen - 1)
                    .map(|t| t.to_string())
                    .as_deref()
                    != Some(ind)
                {
                    return err(format!(
                        "{:?}: dora indicator is not the top of the removed kan column",
                        event_key(e)?
                    ));
                }
            }
            _ => {}
        }
    }
    Ok(report)
}

/// 注釈（`*.annot.jsonl`）のキーを検証する：一意で、対応するイベントがあり、seat が人数の範囲内。
pub fn validate_annotations(annotations: &[Value], events: &[Value]) -> Result<usize, LogError> {
    let rules = rules_of(events)?;
    let ids: BTreeSet<EventKey> = events.iter().map(event_key).collect::<Result<_, _>>()?;
    let mut keys: HashMap<(EventKey, u64), ()> = HashMap::new();
    for a in annotations {
        let k = event_key(a)?;
        let seat = a["seat"]
            .as_u64()
            .ok_or_else(|| LogError(format!("annotation without seat: {a}")))?;
        if seat >= u64::from(rules.table.num_players) {
            return err(format!("annotation seat out of range: {a}"));
        }
        if !ids.contains(&k) {
            return err(format!("annotation for missing event {k:?}"));
        }
        if keys.insert((k.clone(), seat), ()).is_some() {
            return err(format!("duplicate annotation key {k:?} seat {seat}"));
        }
        let decision = a["decision"]
            .as_str()
            .ok_or_else(|| LogError(format!("annotation without decision: {a}")))?;
        // selection は任意。書くなら "sample" か "greedy"（LOG_FORMAT §6）
        if let Some(sel) = a.get("selection")
            && !matches!(sel.as_str(), Some("sample" | "greedy"))
        {
            return err(format!("selection must be \"sample\" or \"greedy\": {a}"));
        }
        // choices があれば判断ポイント（選択肢2つ以上）で、decision と policy の行動を含む（LOG_FORMAT §6）
        if let Some(choices) = a.get("choices") {
            let choices: Vec<&str> = choices
                .as_array()
                .ok_or_else(|| LogError(format!("choices is not an array: {a}")))?
                .iter()
                .map(|c| c.as_str().unwrap_or(""))
                .collect();
            if choices.len() < 2 {
                return err(format!("a decision point has >= 2 choices: {a}"));
            }
            if !choices.contains(&decision) {
                return err(format!("decision is not among choices: {a}"));
            }
            if let Some(policy) = a.get("policy").and_then(Value::as_array) {
                for p in policy {
                    let act = p[0].as_str().unwrap_or("");
                    if !choices.contains(&act) {
                        return err(format!("policy action {act} is not among choices: {a}"));
                    }
                }
            }
            if let Some(marks) = a.get("fever_reaches") {
                let marks = marks
                    .as_object()
                    .ok_or_else(|| LogError(format!("fever_reaches is not an object: {a}")))?;
                if let Some(x) = marks
                    .keys()
                    .find(|x| !x.starts_with("reach:") || !choices.contains(&x.as_str()))
                {
                    return err(format!(
                        "fever_reaches {x} is not a reach among choices: {a}"
                    ));
                }
            }
        }
    }
    Ok(keys.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn salt_is_32_hex_chars_and_not_repeated() {
        let a = generate_salt().unwrap();
        let b = generate_salt().unwrap();
        assert_eq!(a.len(), 32);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }
}
