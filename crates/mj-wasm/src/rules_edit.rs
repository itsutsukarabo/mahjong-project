//! 対戦のルールの詳細設定：項目の出し方の表（`rules/edit/table.toml`、GAME_RULES_EDIT §1、D-175）。
//!
//! - 表を読み、表がカタログ（`mj_core::catalog::CATALOG`）・基本のプリセットと合うかを確かめる（S1-a）
//! - 基本に変えた項目だけを重ねたルール（[`Table::rules_full`]）と、1 つの項目を変えてつられて変わる項目を直す口
//!   （[`Table::edit`]、GAME_RULES_EDIT §2.2 の案 A）。項目どうしの関係は `Rules::validate` にあるものだけ（[`RELATIONS`]、S1-b）
use mj_core::catalog::{self, Kind};
use mj_core::rules::{KitaMode, Rules, lookup, presets, rules_from_table, rules_to_table, set_key};
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};

/// 変えた項目（カタログのキー → 値）。基本のプリセットと違う値だけ
pub type Edits = BTreeMap<String, toml::Value>;

/// 牌の設定の行の列のキー（GAME_TILES_UI。項目の一覧には出さない）
pub const TILES_SET: &str = "tiles.set";

/// リポジトリの表（ビルドに埋め込む）
pub const TABLE_TOML: &str = include_str!("../../../rules/edit/table.toml");

/// `rules/edit/shown.toml` の基本ごとの 3 つの一覧の名前（[`Table::shown_list`] の並び）
pub const SHOWN_NAMES: [&str; 3] = ["editable", "fixed", "hidden"];

/// 1 つの項目で 2 つ以上のキーを動かす項目の名前の頭（GAME_RULES_EDIT §1.5）
pub const COMBO_PREFIX: &str = "combo.";

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Table {
    pub version: u32,
    /// どの基本でも出さない項目
    pub hidden: Vec<String>,
    /// 出す項目のまとまり（画面の並び）
    pub group: Vec<Group>,
    #[serde(default)]
    pub combo: BTreeMap<String, Combo>,
    /// 基本（`start.config.rules` の名前）ごとの決まり
    pub base: BTreeMap<String, Base>,
    /// 基本の並び（画面の選択肢の順。GAME_PROTOCOL §2 第29版：`GAME_FORMS` の代わり）
    pub order: Vec<String>,
    /// パネルで値に出す短い言葉（項目 → 値 → 言葉。値はカタログの値、真偽は `true`・`false`。オーナー 2026-12-30）。
    /// 書かない値は今の文のまま。詳細設定の窓は使わない
    #[serde(default)]
    pub short: BTreeMap<String, BTreeMap<String, String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Group {
    pub title: String,
    /// カタログのキーか `combo.<名前>`
    pub items: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Combo {
    pub title: String,
    /// 入れた形（キー → 値。キーは `a.b.c` の 1 つの文字列）
    pub on: toml::Table,
    /// 切った形
    pub off: toml::Table,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Base {
    pub title: String,
    /// 値の元（`presets::by_name` の名前。凍結の版）
    pub preset: String,
    /// 詳細設定の入口を出すか
    pub edit: bool,
    /// 見せるが押せない項目
    pub fixed: Vec<String>,
    /// この基本では出さない項目（プリセットの値のまま。書かなければ空）
    #[serde(default)]
    pub hidden: Vec<String>,
    /// 列挙・集合の値のうち、出す値だけ（書かない項目は全部の値）
    pub values: BTreeMap<String, Vec<String>>,
    /// 基本設定の窓にも出す項目と、そこで出す値（GAME_PROTOCOL §2 第29版。詳細設定の同じキーと 1 つの値：Q12）
    #[serde(default)]
    pub basic: BTreeMap<String, Vec<String>>,
    /// 詳細設定の窓に「牌の設定」のまとまりを出すか（GAME_TILES_UI §1.1：天鳳三麻・天鳳四麻）。出す基本だけ、出し方の表で
    /// 出さない `tiles.set` を `tiles_edit` の口から変えられる（使えるかは validate が決める：Q-対戦-10 の答えの (1)）
    #[serde(default)]
    pub tiles: bool,
    /// 通算成績のタブの短い名前（「3麻」「4麻」。基本から変えたルールのタブは「3麻①」のように番号を付ける：GAME_RULES_EDIT §6.1、S1-h の B1）
    #[serde(default)]
    pub tab: String,
}

/// 項目の状態（基本ごと）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shown {
    Editable,
    Fixed,
    Hidden,
}

/// 1 つの項目の今の値が、組の項目の入・切のどちらか
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ComboState {
    On,
    Off,
    /// どちらにもそろっていない（文字列で取り込んだ、など。GAME_RULES_EDIT §1.5）
    Mixed,
}

impl Table {
    pub fn parse(text: &str) -> Result<Table, String> {
        toml::from_str(text).map_err(|e| e.to_string())
    }

    /// リポジトリの表（確かめは [`Table::problems`] とテスト）
    pub fn repo() -> Table {
        Table::parse(TABLE_TOML).expect("rules/edit/table.toml parses")
    }

    /// 出す項目（表の順。`combo.*` を含む）
    pub fn items(&self) -> impl Iterator<Item = &str> {
        self.group
            .iter()
            .flat_map(|g| g.items.iter().map(String::as_str))
    }

    /// 組の項目が動かすキー
    pub fn combo_keys(&self) -> impl Iterator<Item = &str> {
        self.combo
            .values()
            .flat_map(|c| c.on.keys().map(String::as_str))
    }

    /// 基本 `base` での、カタログのキーか `combo.*` の状態
    pub fn shown(&self, base: &str, key: &str) -> Option<Shown> {
        let b = self.base.get(base)?;
        if !b.edit || self.hidden.iter().chain(&b.hidden).any(|k| k == key) {
            return Some(Shown::Hidden);
        }
        if !self.items().any(|k| k == key) {
            // 組の項目が動かすキーは、組の項目で出る
            return self.combo_keys().any(|k| k == key).then_some(Shown::Hidden);
        }
        Some(if b.fixed.iter().any(|k| k == key) {
            Shown::Fixed
        } else {
            Shown::Editable
        })
    }

    /// 基本ごとに、カタログのキーを「出す・固定・出さない」に分けた一覧（カタログの順）。組の項目が動かすキーは、その組の項目の状態で数える。
    /// `rules/edit/shown.toml` はこれを書き出したもの（DEV_SETUP §6.2.3。手で書いた数の代わり。オーナー 2026-12-30）
    pub fn shown_list(&self) -> BTreeMap<String, [Vec<String>; 3]> {
        let mut out = BTreeMap::new();
        for base in self.base.keys() {
            let mut lists: [Vec<String>; 3] = Default::default();
            for item in catalog::CATALOG {
                let combo = self
                    .combo
                    .iter()
                    .find(|(_, c)| c.on.contains_key(item.key))
                    .map(|(name, _)| format!("{COMBO_PREFIX}{name}"));
                let s = self.shown(base, combo.as_deref().unwrap_or(item.key));
                let i = match s {
                    Some(Shown::Editable) => 0,
                    Some(Shown::Fixed) => 1,
                    _ => 2,
                };
                lists[i].push(item.key.to_string());
            }
            out.insert(base.clone(), lists);
        }
        out
    }

    /// [`Table::shown_list`] を `rules/edit/shown.toml` の形の文に
    pub fn shown_toml(&self) -> String {
        let mut s = String::from(
            "# 基本ごとの詳細設定の出し方の一覧（生成物。手で直さない。DEV_SETUP §6.2.3、オーナー 2026-12-30）\n\
             # 作り直し：MJ_RULES_SHOWN_WRITE=1 cargo test -p mj-wasm --test rules_edit_table\n\
             # 作り直すのは、表（rules/edit/table.toml）に行を足した時だけ。テストが落ちた時は、作り直す前に、なぜ落ちたか（動いたキー）を読むこと\n",
        );
        for (base, lists) in self.shown_list() {
            s.push_str(&format!("\n[{base}]\n"));
            for (name, keys) in SHOWN_NAMES.iter().zip(&lists) {
                s.push_str(&format!("{name} = ["));
                if !keys.is_empty() {
                    s.push('\n');
                    for k in keys {
                        s.push_str(&format!("  \"{k}\",\n"));
                    }
                }
                s.push_str("]\n");
            }
        }
        s
    }

    /// ルールの値が、組の項目 `name` の入・切のどちらか
    pub fn combo_state(&self, name: &str, rules: &Rules) -> Option<ComboState> {
        let c = self.combo.get(name)?;
        let t = rules_to_table(rules);
        let same = |side: &toml::Table| side.iter().all(|(k, v)| lookup(&t, k) == Some(v));
        Some(if same(&c.on) {
            ComboState::On
        } else if same(&c.off) {
            ComboState::Off
        } else {
            ComboState::Mixed
        })
    }

    /// 表がカタログ・プリセットと合わない所（空なら合っている）。GAME_RULES_EDIT §1.2 のテスト 1〜8
    pub fn problems(&self) -> Vec<String> {
        let mut p = Vec::new();
        if self.version != 1 {
            p.push(format!("version {} is not 1", self.version));
        }
        // 1・2・8：カタログのキーはどれも、items・hidden・組の項目のどれか 1 か所にだけ
        let mut seen: BTreeMap<&str, Vec<&'static str>> = BTreeMap::new();
        let mut used_combos = BTreeSet::new();
        for k in self.items() {
            if let Some(name) = k.strip_prefix(COMBO_PREFIX) {
                if !self.combo.contains_key(name) {
                    p.push(format!("{k} is in items but there is no [combo.{name}]"));
                }
                if !used_combos.insert(name) {
                    p.push(format!("{k} is in items twice"));
                }
            } else {
                seen.entry(k).or_default().push("items");
            }
        }
        for k in &self.hidden {
            seen.entry(k).or_default().push("hidden");
        }
        for (name, c) in &self.combo {
            if !used_combos.contains(name.as_str()) {
                p.push(format!("[combo.{name}] is not in any group's items"));
            }
            for k in c.on.keys() {
                seen.entry(k).or_default().push("combo");
            }
        }
        for (k, places) in &seen {
            if catalog::item(k).is_none() {
                p.push(format!("{k} ({}) is not in CATALOG", places.join(", ")));
            }
            if places.len() > 1 {
                p.push(format!(
                    "{k} is in more than one place: {}",
                    places.join(", ")
                ));
            }
        }
        for it in catalog::CATALOG {
            if !seen.contains_key(it.key) {
                p.push(format!(
                    "{} is in CATALOG but not in the table (add it to a group's items or to hidden)",
                    it.key
                ));
            }
        }
        // 7：組の項目
        for (name, c) in &self.combo {
            let on: BTreeSet<&String> = c.on.keys().collect();
            let off: BTreeSet<&String> = c.off.keys().collect();
            if on != off {
                p.push(format!("[combo.{name}] on and off have different keys"));
            }
            if on.len() < 2 {
                p.push(format!("[combo.{name}] moves fewer than 2 keys"));
            }
            if c.on == c.off {
                p.push(format!("[combo.{name}] on and off are the same"));
            }
        }
        // 3：fixed・hidden・values のキーは出す項目、values は列挙・集合の値。基本の hidden は fixed・values と重ならない
        let shown: BTreeSet<&str> = self.items().collect();
        for (bname, b) in &self.base {
            for k in &b.hidden {
                if !shown.contains(k.as_str()) {
                    p.push(format!("base.{bname}.hidden {k} is not a shown item"));
                }
                if b.fixed.contains(k) || b.values.contains_key(k) {
                    p.push(format!(
                        "base.{bname}.hidden {k} is also in fixed or values"
                    ));
                }
            }
            for k in &b.fixed {
                if !shown.contains(k.as_str()) {
                    p.push(format!("base.{bname}.fixed {k} is not a shown item"));
                }
            }
            for (k, vs) in &b.values {
                if !shown.contains(k.as_str()) {
                    p.push(format!("base.{bname}.values {k} is not a shown item"));
                    continue;
                }
                let all: Vec<&str> = match catalog::item(k).map(|i| i.kind) {
                    Some(Kind::Enum(v) | Kind::EnumSet(v)) => v.iter().map(|(s, _)| *s).collect(),
                    _ => {
                        p.push(format!(
                            "base.{bname}.values {k} is not an enum or enum set"
                        ));
                        continue;
                    }
                };
                if vs.is_empty() {
                    p.push(format!("base.{bname}.values {k} is empty"));
                }
                for v in vs {
                    if !all.contains(&v.as_str()) {
                        p.push(format!(
                            "base.{bname}.values {k} has {v}, not a value of the item"
                        ));
                    }
                }
            }
            // 基本設定の窓の項目：列挙の項目で、値は項目の値・プリセットの値を含む。詳細設定のある基本では窓に出す項目
            let preset = presets::by_name(&b.preset).map(|r| rules_to_table(&r));
            for (k, vs) in &b.basic {
                let Some(Kind::Enum(all)) = catalog::item(k).map(|i| i.kind) else {
                    p.push(format!("base.{bname}.basic {k} is not an enum item"));
                    continue;
                };
                if b.edit && self.shown(bname, k).is_none_or(|s| s == Shown::Hidden) {
                    p.push(format!(
                        "base.{bname}.basic {k} is not shown in the detailed settings"
                    ));
                }
                if vs.is_empty() {
                    p.push(format!("base.{bname}.basic {k} is empty"));
                }
                for v in vs {
                    if !all.iter().any(|(x, _)| x == v) {
                        p.push(format!(
                            "base.{bname}.basic {k} has {v}, not a value of the item"
                        ));
                    }
                }
                if let Some(t) = &preset
                    && !lookup(t, k)
                        .and_then(toml::Value::as_str)
                        .is_some_and(|x| vs.iter().any(|v| v == x))
                {
                    p.push(format!(
                        "base.{bname}: the preset value of {k} is not in basic {vs:?}"
                    ));
                }
            }
            p.extend(self.base_problems(bname, b));
        }
        // 基本の並び：どの基本も 1 度ずつ
        let order: BTreeSet<&String> = self.order.iter().collect();
        if order.len() != self.order.len() || order != self.base.keys().collect() {
            p.push(format!(
                "order {:?} must name every base once ({:?})",
                self.order,
                self.base.keys().collect::<Vec<_>>()
            ));
        }
        p
    }

    /// 基本設定の窓の中身（`rules_edit_basic`）：`[{base, title, edit, basic: [{key, title, values: [{value, text}]}]}]`
    pub fn basic_json(&self) -> serde_json::Value {
        use serde_json::json;
        self.order
            .iter()
            .filter_map(|name| self.base.get(name).map(|b| (name, b)))
            .map(|(name, b)| {
                let items: Vec<serde_json::Value> = b
                    .basic
                    .iter()
                    .filter_map(|(k, vs)| {
                        let i = catalog::item(k)?;
                        let Kind::Enum(all) = i.kind else { return None };
                        let values: Vec<serde_json::Value> = vs
                            .iter()
                            .filter_map(|v| all.iter().find(|(x, _)| x == v))
                            .map(|(v, t)| json!({"value": v, "text": t}))
                            .collect();
                        Some(json!({"key": k, "title": i.title, "values": values}))
                    })
                    .collect();
                json!({"base": name, "title": b.title, "edit": b.edit, "basic": items})
            })
            .collect()
    }

    /// 5・6・7：基本のプリセットが読め、出す値に入り、組の項目の入か切にそろい、入・切のどちらにしても validate を通る
    fn base_problems(&self, bname: &str, b: &Base) -> Vec<String> {
        let mut p = Vec::new();
        let Some(rules) = presets::by_name(&b.preset) else {
            return vec![format!("base.{bname}.preset {} is not a preset", b.preset)];
        };
        let t = rules_to_table(&rules);
        for (k, vs) in &b.values {
            let ok = match lookup(&t, k) {
                Some(toml::Value::String(s)) => vs.contains(s),
                Some(toml::Value::Array(a)) => a
                    .iter()
                    .all(|x| x.as_str().is_some_and(|s| vs.iter().any(|v| v == s))),
                _ => false,
            };
            if !ok {
                p.push(format!(
                    "base.{bname}: the preset value of {k} is not in values {vs:?}"
                ));
            }
        }
        for (name, c) in &self.combo {
            if self.combo_state(name, &rules) == Some(ComboState::Mixed) {
                p.push(format!(
                    "base.{bname}: the preset ({}) is neither on nor off for [combo.{name}]",
                    b.preset
                ));
            }
            for (side, vals) in [("on", &c.on), ("off", &c.off)] {
                let mut t = t.clone();
                for (k, v) in vals {
                    set_key(&mut t, k, v.clone());
                }
                if let Err(e) = rules_from_table(t) {
                    p.push(format!(
                        "base.{bname}: [combo.{name}] {side} is not valid: {e:?}"
                    ));
                }
            }
        }
        p
    }
}

/// `Rules::validate` の関係の 1 つ（GAME_RULES_EDIT §2.1）。`message` は validate の言葉（`{…}` は値で替わる所）
#[derive(Debug, Clone, Copy)]
pub struct Relation {
    pub id: &'static str,
    /// mj-core の関係の番号（`Violation::id()`：キーを名前の順に `+` でつないだもの）。
    /// キーが値で替わる確かめ（`{key} must be <= 4` など）は空
    pub keys: &'static str,
    pub message: &'static str,
    pub handling: Handling,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Handling {
    /// 変えた側でない項目を直して知らせる（[`Table::edit`]）
    Repair,
    /// 直さずに断る（どれを直すか決められない。画面は理由を出す）
    Refuse,
    /// 表（出さない・固定・出す値）と部品の範囲で、詳細設定からは起きない
    NotReachable,
}

const fn rel(
    id: &'static str,
    keys: &'static str,
    message: &'static str,
    handling: Handling,
) -> Relation {
    Relation {
        id,
        keys,
        message,
        handling,
    }
}

/// `Rules::validate`（`crates/mj-core/src/rules.rs`）の確かめの全部。並びは validate の順。
/// validate に確かめが足されると、テスト `every_validate_message_is_in_relations` が落ちる。
/// mj-core の関係の番号（`Violation::id()`、2026-12-28 に main へ）も `keys` に持ち、番号ごとに直し方が 1 つに決まることをテストで確かめる
/// （同じ番号の確かめが 2 つある所：萬子と赤 5m の 2 つは、どちらも直す。萬子を変えた時に赤 5m を 0 にする：オーナー 2026-12-30）
pub const RELATIONS: &[Relation] = {
    use Handling::*;
    &[
        rel(
            "R1",
            "points.uma+table.num_players",
            "points.uma must have {n} entries",
            NotReachable,
        ),
        rel("R2", "points.uma", "points.uma must sum to 0", Refuse),
        rel(
            "R3",
            "points.tsumo_payment+table.num_players",
            "points.tsumo_payment = standard is only for 4 players",
            NotReachable,
        ),
        rel(
            "R3",
            "points.tsumo_payment+table.num_players",
            "points.tsumo_payment must be standard for 4 players",
            NotReachable,
        ),
        rel(
            "R5",
            "tiles.manzu+tiles.red_fives.m",
            "tiles.red_fives.m must be 0 when 5m is not used",
            Repair,
        ),
        rel("R6", "", "{key} must be <= 4", NotReachable),
        rel(
            "R7",
            "",
            "tiles.red_sevens.{suit} + tiles.rainbow_sevens.{suit} must be <= 4",
            NotReachable,
        ),
        rel(
            "R7",
            "tiles.manzu+tiles.rainbow_sevens.m+tiles.red_sevens.m",
            "tiles.red_sevens.m / rainbow_sevens.m need 7m (manzu all or ones_sevens_fi_ba)",
            NotReachable,
        ),
        rel(
            "R7",
            "tiles.pocchi",
            "tiles.pocchi must be <= 4",
            NotReachable,
        ),
        rel(
            "R7",
            "table.num_players+tiles.manzu",
            "tiles.manzu = ones_sevens_fi_ba is for 3 players",
            NotReachable,
        ),
        rel(
            "R7",
            "tiles.manzu+tiles.red_fives.m",
            "tiles.red_fives.m must be 0 with ones_sevens_fi_ba (no 5m)",
            Repair,
        ),
        // 牌の設定の新しい形の卓（tiles.set）の確かめ。tiles.set は出し方の表では出さず、牌の設定のまとまり（tiles_edit の口と CSV の
        // 取り込み。どちらも Table::edit を通る）からだけ変わる（Q-対戦-10 の答えの (1)）。まとまりの部品か CSV から起きる行は Refuse
        // （validate の言葉のまま断る）、その前に部品か CSV の読み口が断る行は NotReachable（Q-対戦-8 の答えの ④、オーナー 2027-01-02 の C4。
        // 起こし方は tiles_edit.rs の tile_set_relations_match_what_the_tiles_group_can_reach）
        rel(
            "R27",
            "tiles.set",
            "tiles.set: {key} must be its plain value with tiles.set",
            Refuse,
        ),
        // 段 2 の T4e-ii：抜きと効果 4・5 の組（CUSTOM_TILES_PLAN §5.5 の 3 の表）
        rel(
            "R27",
            "tiles.set",
            "tiles.set: kita.mode = nukidora needs a tile with effect 4 or 5",
            Refuse,
        ),
        rel(
            "R27",
            "tiles.set",
            "tiles.set: effect 4 or 5 needs kita.mode = nukidora",
            Refuse,
        ),
        rel(
            "R27",
            "tiles.set",
            "tiles.set: {key} is not supported with tiles.set yet",
            NotReachable,
        ),
        rel(
            "R27",
            "tiles.set",
            "tiles.set: {} is not a tile kind",
            NotReachable,
        ),
        rel("R27", "tiles.set", "tiles.set: {} cannot be {}", Refuse),
        rel(
            "R27",
            "tiles.set",
            "tiles.set: {} {} is given twice",
            NotReachable,
        ),
        rel("R27", "tiles.set", "tiles.set: {} {}: {e}", Refuse),
        rel(
            "R27",
            "tiles.set",
            // 効果を全部作り終えた（T6 の後、EFFECTS の made が全部真）ので起きない。作っていない効果が足されたら、CSV から起きる（Refuse）
            "tiles.set: effect {id} is not supported yet",
            NotReachable,
        ),
        rel(
            "R27",
            "tiles.set",
            "tiles.set: {name} must be <= 8 in all colors (got {c})",
            Refuse,
        ),
        rel(
            "R27",
            "tiles.set",
            "tiles.set: the number of tiles must be <= 200 (got {total})",
            Refuse,
        ),
        rel(
            "R7",
            "tiles.copies",
            "tiles.copies: {name} is not a tile kind",
            NotReachable,
        ),
        rel(
            "R7",
            "tiles.copies",
            "tiles.copies.{name} must be <= 4",
            NotReachable,
        ),
        rel(
            "R7",
            "tiles.copies",
            "tiles.copies must keep the number of tiles ({after}, without it {before})",
            NotReachable,
        ),
        rel(
            "R8",
            "",
            "{name} must be <= tiles.copies of that kind",
            NotReachable,
        ),
        rel(
            "R8",
            "tiles.dead+tiles.manzu",
            "tiles.dead {} needs tiles.manzu = ones_sevens_fi_ba",
            NotReachable,
        ),
        rel("R8", "", "{name} has a value twice", NotReachable),
        rel(
            "R8",
            "tiles.dead+tiles.kokushi_only",
            "tiles.dead and tiles.kokushi_only must not share a tile",
            NotReachable,
        ),
        rel(
            "R9",
            "draws.nagashi_mangan+draws.nagashi_value+points.scoring",
            "draws.nagashi_value mangan needs points.scoring fu_han (han_linear has no mangan)",
            NotReachable,
        ),
        // 新しいアリス（段 2 の T5、CUSTOM_TILES_PLAN §6.1）を今のアリスと一緒に使う卓。alice.on_* はまだカタログになく、画面からは起きない
        // （Q-フィーバー-21 の答え (3)、オーナー 2027-01-01 17:05。行の扱いは段 3 で対戦が決める）
        rel(
            "R10",
            "alice.enabled+alice.on_riichi",
            "alice.on_riichi, alice.on_closed and alice.on_open must be none with alice.enabled",
            NotReachable,
        ),
        rel(
            "R10",
            "alice.enabled+wall.layout",
            "alice.enabled needs wall.layout fixed_rinshan",
            NotReachable,
        ),
        rel(
            "R10",
            "alice.enabled+points.scoring",
            "alice.enabled needs points.scoring han_linear",
            NotReachable,
        ),
        rel(
            "R11",
            "fever.trigger_nuki+kita.mode",
            "fever.trigger_nuki needs kita.mode nukidora",
            NotReachable,
        ),
        rel(
            "R11",
            "fever.trigger_nuki+kita.tiles",
            "fever.trigger_nuki {} must be in kita.tiles",
            NotReachable,
        ),
        rel(
            "R11",
            "fever.trigger_nuki+tiles.copies+tiles.manzu",
            "fever.trigger_nuki has more {} than the tile set",
            NotReachable,
        ),
        rel(
            "R11",
            "fever.double_all_nuki+fever.double_both+fever.double_two_sevens+fever.trigger_nuki+fever.trigger_sevens",
            "fever.double_* needs fever.trigger_sevens or fever.trigger_nuki",
            NotReachable,
        ),
        rel(
            "R11",
            "fever.double_both+fever.trigger_nuki+fever.trigger_sevens",
            "fever.double_both needs both fever.trigger_sevens and fever.trigger_nuki",
            NotReachable,
        ),
        rel(
            "R11",
            "fever.double_two_sevens+fever.trigger_sevens",
            "fever.double_two_sevens needs fever.trigger_sevens",
            NotReachable,
        ),
        rel(
            "R11",
            "fever.double_all_nuki+fever.trigger_nuki",
            "fever.double_all_nuki needs fever.trigger_nuki",
            NotReachable,
        ),
        rel(
            "R11",
            "fever.double_all_nuki+fever.double_both+fever.double_sangen_as_pocchi+fever.double_two_sevens",
            "fever.double_sangen_as_pocchi needs a double fever (fever.double_both, double_two_sevens or double_all_nuki)",
            NotReachable,
        ),
        rel(
            "R12",
            "pocchi.auto_tsumo_after_riichi+tiles.pocchi",
            "pocchi.auto_tsumo_after_riichi needs tiles.pocchi",
            NotReachable,
        ),
        rel(
            "R13",
            "yaku.extra_yakuman",
            "yaku.extra_yakuman has a value twice",
            Refuse,
        ),
        rel(
            "R14",
            "yaku.chiitoi_quads+yaku.extra_yakuman",
            "yaku.extra_yakuman chiitoi_three_quads needs yaku.chiitoi_quads >= 1",
            NotReachable,
        ),
        rel(
            "R8",
            "tiles.manzu+tiles.seven_as_nine",
            "tiles.seven_as_nine needs tiles.manzu = ones_sevens_fi_ba (no 8m, 9m)",
            NotReachable,
        ),
        // 牌の設定の卓は萬子の値を読まず、表で決める（Q-フィーバー-27 の答え b）。seven_as_nine は詳細設定に出さない
        rel(
            "R27",
            "tiles.set+tiles.seven_as_nine",
            "tiles.set: tiles.seven_as_nine needs no 8m, 9m in tiles.set",
            NotReachable,
        ),
        rel(
            "R16",
            "kita.mode+kita.tiles",
            "kita.tiles must not be empty with kita.mode = nukidora",
            NotReachable,
        ),
        rel("R17", "kita.tiles", "kita.tiles has {} twice", Refuse),
        rel(
            "R17",
            "kita.tiles+tiles.manzu",
            "kita.tiles {} needs tiles.manzu = ones_sevens_fi_ba",
            NotReachable,
        ),
        // 段 2 の T2（CUSTOM_TILES_PLAN §2.4 の 1）：今の牌のキーとカタログの範囲では、どのプリセットも足りる。
        // T4 で新しい形の卓が入る時に、対戦が直し方を見直す（Q-フィーバー-6 の答え a、オーナー 2026-12-31）
        rel(
            "R26",
            "table.num_players+tiles.copies+wall.dead_wall+wall.rinshan_tiles",
            "too few tiles for a game: {have} tiles, need >= {need} (13 x players + dead wall + one draw each)",
            NotReachable,
        ),
        rel(
            "R18",
            "wall.dead_wall+wall.dora_indicator_slots",
            "wall.dead_wall must be >= 2 * wall.dora_indicator_slots",
            Repair,
        ),
        rel(
            "R19",
            "wall.layout+wall.rinshan_tiles",
            "wall.rinshan_tiles must be 0 unless wall.layout = fixed_rinshan",
            Repair,
        ),
        rel(
            "R19",
            "wall.layout+wall.rinshan_tiles",
            "wall.rinshan_tiles must be >= 1 with wall.layout = fixed_rinshan",
            Repair,
        ),
        rel(
            "R19",
            "wall.layout+wall.rinshan_max+wall.rinshan_tiles",
            "wall.rinshan_max must be <= wall.rinshan_tiles with wall.layout = fixed_rinshan",
            Repair,
        ),
        rel(
            "R20",
            "calls.max_ron+table.num_players",
            "calls.max_ron must be < num_players",
            Refuse,
        ),
        rel(
            "R21",
            "time.enabled+time.per_action+time.reserve",
            "time.per_action or time.reserve must be > 0 with time.enabled",
            Repair,
        ),
        // スピードアップモードの打牌から次のツモまで（2027-01-02、Q-フィーバー-31）。キーはまだ詳細設定に出さない（rules/edit/table.toml の hidden）
        rel(
            "R23",
            "speed.draw_delay_ms",
            "speed.draw_delay_ms must be 0..=5000 in steps of 10",
            NotReachable,
        ),
        rel(
            "R22",
            "points.noten_penalty_total+table.num_players",
            "points.noten_penalty_total must be divisible by {k}",
            Refuse,
        ),
    ]
};

/// つられて直した項目（GAME_RULES_EDIT §2.2。画面は知らせの窓に全部出す）
#[derive(Debug, Clone, PartialEq)]
pub struct Fixed {
    pub key: String,
    pub from: toml::Value,
    pub to: toml::Value,
    /// どの関係で直したか（[`RELATIONS`] の id）
    pub because: &'static str,
    /// 画面の言葉（直した向きごと。オーナー 2026-12-30：かっこを 2 重にせず、何をどうしたかが分かる文）
    pub text: String,
}

/// [`Table::edit`] の結果
#[derive(Debug, Clone)]
pub struct Edited {
    pub rules: Rules,
    /// 基本のプリセットと違う値だけ（文字列・部屋のファイル・`start.config` に入れる形）
    pub edits: Edits,
    pub fixed: Vec<Fixed>,
}

/// 画面の言葉（[`Fixed::text`]。直した向きごと）
mod say {
    pub const R18_SLOTS: &str = "王牌を減らしたので、ドラ表示牌の枠を王牌の半分にしました";
    pub const R18_DEAD: &str = "ドラ表示牌の枠を増やしたので、王牌を枠の 2 倍にしました";
    pub const R5_OFF: &str = "5m のない萬子なので、赤 5m を 0 枚にしました";
    pub const K1_ON: &str = "北抜きを入れたので、嶺上ツモの上限を 4 ＋ 抜ける牌の枚数にしました";
    pub const K1_OFF: &str = "北抜きを外したので、嶺上ツモの上限を 4 に戻しました";
    pub const R19_LAYOUT_OFF: &str =
        "嶺上牌を別の列に持つ山の形でなくなったので、嶺上牌の列を 0 枚にしました";
    pub const R19_LAYOUT_ON: &str =
        "嶺上牌を別の列に持つ山の形にしたので、嶺上牌の列を嶺上ツモの上限と同じ枚数にしました";
    pub const R19_MAX_UP: &str = "嶺上ツモの上限を上げたので、嶺上牌の列も同じ枚数にしました";
    pub const R19_MAX_BACK: &str = "嶺上ツモの上限を戻したので、嶺上牌の列も同じ枚数に戻しました";
    pub const R19_TILES_DOWN: &str = "嶺上牌の列を減らしたので、嶺上ツモの上限を列の枚数にしました";
    pub const R21: &str = "1 手の時間も予備の時間も 0 なので、持ち時間をなしにしました";
}

/// 萬子を全部に戻した時の赤 5m の言葉（数は基本の値から）
fn r5_back(n: i64) -> String {
    format!("萬子を全部に戻したので、赤 5m を基本の枚数（{n} 枚）に戻しました")
}

impl Table {
    pub fn base_of(&self, base: &str) -> Result<&Base, String> {
        self.base
            .get(base)
            .ok_or_else(|| format!("{base} is not a base of the rules table"))
    }

    /// 基本 `base` のプリセットの値
    pub fn preset(&self, base: &str) -> Result<Rules, String> {
        let b = self.base_of(base)?;
        presets::by_name(&b.preset).ok_or_else(|| format!("{} is not a preset", b.preset))
    }

    /// 組の項目のうち、キー `key` を動かすもの
    fn combo_with(&self, key: &str) -> Option<(&str, &Combo)> {
        self.combo
            .iter()
            .find(|(_, c)| c.on.contains_key(key))
            .map(|(n, c)| (n.as_str(), c))
    }

    /// 基本 `base` で、キー `key` を値 `v` にしてよいか（表で変えられる・出す値の中・北抜きの牌の最後の 1 つ）
    fn allowed(&self, base: &str, key: &str, v: &toml::Value) -> Result<(), String> {
        let b = self.base_of(base)?;
        // 牌の設定の行の列は、項目の一覧に出さず、牌の設定のまとまり（tiles_edit）から変える
        if key == TILES_SET {
            return if b.tiles {
                Ok(())
            } else {
                Err(format!("{key} cannot be changed in {base}"))
            };
        }
        let editable = match self.combo_with(key) {
            Some((name, _)) => self.shown(base, &format!("{COMBO_PREFIX}{name}")),
            None => self.shown(base, key),
        };
        match editable {
            Some(Shown::Editable) => {}
            Some(Shown::Fixed) => return Err(format!("{key} cannot be changed in {base} (fixed)")),
            _ => return Err(format!("{key} cannot be changed in {base}")),
        }
        if let Some(vs) = b.values.get(key) {
            let ok = match v {
                toml::Value::String(s) => vs.contains(s),
                toml::Value::Array(a) => a
                    .iter()
                    .all(|x| x.as_str().is_some_and(|s| vs.iter().any(|w| w == s))),
                _ => false,
            };
            if !ok {
                return Err(format!("{key} = {v} is not one of {vs:?} in {base}"));
            }
        }
        // Q7：北抜きの牌の最後の 1 つは外せない
        if key == "kita.tiles" && v.as_array().is_some_and(|a| a.is_empty()) {
            return Err("kita.tiles must keep at least one tile".into());
        }
        Ok(())
    }

    /// 基本 `base` に `edits` を重ねたルール。変えられない項目・出さない値・組の項目のそろわない形・validate を通らない形は断る
    pub fn rules_full(&self, base: &str, edits: &Edits) -> Result<Rules, String> {
        let b = self.base_of(base)?;
        if !b.edit && !edits.is_empty() {
            return Err(format!("{base} has no detailed settings"));
        }
        let mut t = rules_to_table(&self.preset(base)?);
        for (k, v) in edits {
            if catalog::item(k).is_none() {
                return Err(format!("{k} is not a rules key"));
            }
            self.allowed(base, k, v)?;
            set_key(&mut t, k, v.clone());
        }
        let rules = rules_from_table(t).map_err(|e| e.to_string())?;
        for name in self.combo.keys() {
            if self.combo_state(name, &rules) == Some(ComboState::Mixed) {
                return Err(format!(
                    "the keys of {} ({COMBO_PREFIX}{name}) are not set together",
                    self.combo[name].title
                ));
            }
        }
        Ok(rules)
    }

    /// `rules` の、基本 `base` のプリセットと違う値だけ
    pub fn edits_of(&self, base: &str, rules: &Rules) -> Result<Edits, String> {
        let p = rules_to_table(&self.preset(base)?);
        let t = rules_to_table(rules);
        Ok(catalog::CATALOG
            .iter()
            .filter_map(|i| {
                let v = lookup(&t, i.key)?;
                (lookup(&p, i.key) != Some(v)).then(|| (i.key.to_string(), v.clone()))
            })
            .collect())
    }

    /// 基本 `base` の `edits` のルールで、項目 `key`（カタログのキーか `combo.<名前>`）を `value` にする。
    /// つられて変わる項目は直して `fixed` に入れる。直せない・変えられないなら `Err(理由)` で、何も変えない
    pub fn edit(
        &self,
        base: &str,
        edits: &Edits,
        key: &str,
        value: toml::Value,
    ) -> Result<Edited, String> {
        let before = self.rules_full(base, edits)?;
        let mut t = rules_to_table(&before);
        // 組の項目は、入・切の形のキーを全部入れる（GAME_RULES_EDIT §1.5）
        let sets: Vec<(String, toml::Value)> = match key.strip_prefix(COMBO_PREFIX) {
            Some(name) => {
                let c = self
                    .combo
                    .get(name)
                    .ok_or_else(|| format!("{key} is not in the rules table"))?;
                let side = match value.as_bool() {
                    Some(true) => &c.on,
                    Some(false) => &c.off,
                    None => return Err(format!("{key} needs true or false")),
                };
                side.iter().map(|(k, v)| (k.clone(), v.clone())).collect()
            }
            None => {
                if self.combo_with(key).is_some() {
                    return Err(format!("{key} is changed with its combined item"));
                }
                vec![(key.to_string(), value)]
            }
        };
        for (k, v) in &sets {
            if catalog::item(k).is_none() {
                return Err(format!("{k} is not a rules key"));
            }
            self.allowed(base, k, v)?;
            set_key(&mut t, k, v.clone());
        }
        let mut fixed = Vec::new();
        let mut fix =
            |t: &mut toml::Table, k: &str, to: toml::Value, because: &'static str, text: &str| {
                let from = lookup(t, k).cloned().expect("a rules key");
                set_key(t, k, to.clone());
                fixed.push(Fixed {
                    key: k.to_string(),
                    from,
                    to,
                    because,
                    text: text.to_string(),
                });
            };
        let int =
            |t: &toml::Table, k: &str| lookup(t, k).and_then(toml::Value::as_integer).unwrap_or(0);
        let float = |t: &toml::Table, k: &str| match lookup(t, k) {
            Some(toml::Value::Float(x)) => *x,
            Some(toml::Value::Integer(x)) => *x as f64,
            _ => 0.0,
        };
        // R18：王牌 ≧ 2 × 表示牌の枠。変えた側でない方を直す
        let (dead, slots) = (
            int(&t, "wall.dead_wall"),
            int(&t, "wall.dora_indicator_slots"),
        );
        if dead < 2 * slots {
            if key == "wall.dead_wall" {
                if dead / 2 >= 1 {
                    fix(
                        &mut t,
                        "wall.dora_indicator_slots",
                        toml::Value::Integer(dead / 2),
                        "R18",
                        say::R18_SLOTS,
                    );
                }
            } else {
                fix(
                    &mut t,
                    "wall.dead_wall",
                    toml::Value::Integer(2 * slots),
                    "R18",
                    say::R18_DEAD,
                );
            }
        }
        // R5：萬子を 5m のない形にしたら赤 5m を 0 に（直し方は 1 つ：5m が山にない時に赤 5m だけ残ることはない）。
        // 5m のある形に戻したら、赤 5m を基本の枚数に戻す（K1 と同じく、入れて戻せば基本と同じ値＝変えていない扱い：PLAN §2.3。
        // オーナー 2026-12-30）。赤 5m の方を変えた時は直さない（validate が断る）
        if key == "tiles.manzu" {
            let has_five = |m: Option<&str>| m == Some("all");
            let (was, now) = (
                has_five(
                    lookup(&rules_to_table(&before), "tiles.manzu").and_then(toml::Value::as_str),
                ),
                has_five(lookup(&t, "tiles.manzu").and_then(toml::Value::as_str)),
            );
            let red = int(&t, "tiles.red_fives.m");
            if !now && red != 0 {
                fix(
                    &mut t,
                    "tiles.red_fives.m",
                    toml::Value::Integer(0),
                    "R5",
                    say::R5_OFF,
                );
            } else if now && !was && red == 0 {
                let base_red = self.preset(base)?.tiles.red_fives.m as i64;
                if base_red != 0 {
                    fix(
                        &mut t,
                        "tiles.red_fives.m",
                        toml::Value::Integer(base_red),
                        "R5",
                        &r5_back(base_red),
                    );
                }
            }
        }
        // K1：北抜きを入れたら、嶺上ツモの上限を 4 ＋ 抜ける牌の枚数に上げる（足りない時だけ）。外したら、上限がその値のままなら 4 に戻す
        // （validate の関係ではなく、オーナーの決め 2026-12-28：嶺上ツモの上限 ＝ 4 ＋ 抜ける牌の枚数、四麻で北 4 枚なら 8。上げなければ北 4 枚の後に
        // 槓できない。戻すのはオーナー 2026-12-30：入れて外せば基本と同じ値＝変えていない扱い〔PLAN §2.3〕。人が別の値にした上限は変えない）
        let mut max_raised = false;
        let mut max_lowered_from = None;
        let nuki_max = |t: &toml::Table| {
            let copies = lookup(t, "tiles.copies")
                .and_then(toml::Value::as_table)
                .cloned()
                .unwrap_or_default();
            let nuki: i64 = lookup(t, "kita.tiles")
                .and_then(toml::Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(toml::Value::as_str)
                        .map(|n| copies.get(n).and_then(toml::Value::as_integer).unwrap_or(4))
                        .sum()
                })
                .unwrap_or(0);
            (4 + nuki).min(16)
        };
        let nuki_now = lookup(&t, "kita.mode").and_then(toml::Value::as_str) == Some("nukidora");
        if key == "kita.mode" && before.kita.mode != KitaMode::Nukidora && nuki_now {
            let want = nuki_max(&t);
            if int(&t, "wall.rinshan_max") < want {
                fix(
                    &mut t,
                    "wall.rinshan_max",
                    toml::Value::Integer(want),
                    "K1",
                    say::K1_ON,
                );
                max_raised = true;
            }
        }
        if key == "kita.mode" && before.kita.mode == KitaMode::Nukidora && !nuki_now {
            let (was, max) = (nuki_max(&t), int(&t, "wall.rinshan_max"));
            if max == was && max > 4 {
                fix(
                    &mut t,
                    "wall.rinshan_max",
                    toml::Value::Integer(4),
                    "K1",
                    say::K1_OFF,
                );
                max_lowered_from = Some(max);
            }
        }
        // R19：嶺上牌の別の列は fixed_rinshan の時だけ（1 枚以上・上限 ≦ 枚数）、ほかの形では 0。変えた側でない方を直す
        let fixed_rinshan =
            lookup(&t, "wall.layout").and_then(toml::Value::as_str) == Some("fixed_rinshan");
        let (tiles, max) = (int(&t, "wall.rinshan_tiles"), int(&t, "wall.rinshan_max"));
        if !fixed_rinshan && tiles != 0 && key == "wall.layout" {
            fix(
                &mut t,
                "wall.rinshan_tiles",
                toml::Value::Integer(0),
                "R19",
                say::R19_LAYOUT_OFF,
            );
        }
        if fixed_rinshan {
            if tiles == 0 && key == "wall.layout" {
                // 今の嶺上ツモの上限の数だけ用意する（天鳳三麻 8・四麻 4）
                fix(
                    &mut t,
                    "wall.rinshan_tiles",
                    toml::Value::Integer(max.max(1)),
                    "R19",
                    say::R19_LAYOUT_ON,
                );
            } else if max_lowered_from == Some(tiles) && tiles > max {
                // K1 が上限を戻した時、列の枚数が上がった上限のままなら一緒に戻す（入れて外せば基本と同じ）
                fix(
                    &mut t,
                    "wall.rinshan_tiles",
                    toml::Value::Integer(max),
                    "R19",
                    say::R19_MAX_BACK,
                );
            } else if tiles >= 1 && max > tiles {
                // 上限を上げた側（人が変えた・K1 が上げた）なら、列の枚数を上げる
                if key == "wall.rinshan_max" || max_raised {
                    fix(
                        &mut t,
                        "wall.rinshan_tiles",
                        toml::Value::Integer(max),
                        "R19",
                        say::R19_MAX_UP,
                    );
                } else {
                    fix(
                        &mut t,
                        "wall.rinshan_max",
                        toml::Value::Integer(tiles),
                        "R19",
                        say::R19_TILES_DOWN,
                    );
                }
            }
        }
        // R21：持ち時間ありで 1 手も予備も 0 になったら、持ち時間をなしに（入れた時に両方 0 なら断る：値を作らない）
        let on = lookup(&t, "time.enabled").and_then(toml::Value::as_bool) == Some(true);
        if on
            && float(&t, "time.per_action") == 0.0
            && float(&t, "time.reserve") == 0.0
            && key != "time.enabled"
        {
            fix(
                &mut t,
                "time.enabled",
                toml::Value::Boolean(false),
                "R21",
                say::R21,
            );
        }
        let rules = rules_from_table(t).map_err(|e| e.to_string())?;
        let edits = self.edits_of(base, &rules)?;
        // 直した形も、表で変えられる値の中（出さない項目・固定の項目を直しで動かさない）
        for f in &fixed {
            self.allowed(base, &f.key, &f.to)?;
        }
        Ok(Edited {
            rules,
            edits,
            fixed,
        })
    }
}

/// toml の値を JSON に
pub fn json_of(v: &toml::Value) -> serde_json::Value {
    serde_json::to_value(v).expect("a toml value is JSON")
}

/// JSON の `{キー: 値}` を [`Edits`] に
pub fn edits_from_json(text: &str) -> Result<Edits, String> {
    let v: serde_json::Value = serde_json::from_str(text).map_err(|e| format!("edits: {e}"))?;
    let o = v.as_object().ok_or("edits must be an object")?;
    o.iter()
        .map(|(k, v)| {
            toml::Value::try_from(v)
                .map(|t| (k.clone(), t))
                .map_err(|e| format!("edits {k}: {e}"))
        })
        .collect()
}

pub fn edits_json(e: &Edits) -> serde_json::Value {
    serde_json::Value::Object(e.iter().map(|(k, v)| (k.clone(), json_of(v))).collect())
}

/// 部品の型（カタログの `Kind`。列挙・集合は基本の出す値だけ）
/// `short` はその項目のパネルの短い言葉（あれば値ごとに `short`、真偽は `on_short`・`off_short`）
fn kind_json(
    kind: Kind,
    only: Option<&Vec<String>>,
    short: Option<&BTreeMap<String, String>>,
) -> serde_json::Value {
    use serde_json::json;
    let pick = |v: &[(&str, &str)]| -> Vec<serde_json::Value> {
        v.iter()
            .filter(|(s, _)| only.is_none_or(|o| o.iter().any(|x| x == s)))
            .map(|(s, t)| {
                let mut o = json!({"value": s, "text": t});
                if let Some(w) = short.and_then(|m| m.get(*s)) {
                    o["short"] = json!(w);
                }
                o
            })
            .collect()
    };
    match kind {
        Kind::Bool { on, off } => {
            let mut o = json!({"type": "bool", "on": on, "off": off});
            for (side, v) in [("on_short", "true"), ("off_short", "false")] {
                if let Some(w) = short.and_then(|m| m.get(v)) {
                    o[side] = json!(w);
                }
            }
            o
        }
        Kind::Int { min, max, unit } => {
            json!({"type": "int", "min": min, "max": max, "unit": unit})
        }
        Kind::Seconds { max } => json!({"type": "seconds", "max": f64::from(max) / 10.0}),
        Kind::IntPerRank { min, max, unit } => {
            json!({"type": "per_rank", "min": min, "max": max, "unit": unit})
        }
        Kind::Enum(v) => json!({"type": "enum", "values": pick(v)}),
        Kind::EnumSet(v) => json!({"type": "set", "values": pick(v)}),
        // 牌の行の列（tiles.set、Q-対戦-8 の 1a）。出し方は段 3 で対戦が決める
        Kind::TileRows => json!({"type": "tile_rows"}),
    }
}

/// 効かない項目（Q5：薄く出す。押せない、理由を添える）。validate の関係ではなく、効かないだけの項目
fn inactive(key: &str, t: &toml::Table) -> Option<&'static str> {
    let s = |k: &str| {
        lookup(t, k)
            .and_then(toml::Value::as_str)
            .map(str::to_owned)
    };
    let b = |k: &str| lookup(t, k).and_then(toml::Value::as_bool);
    if key.starts_with("kita.") && key != "kita.mode" && s("kita.mode").as_deref() == Some("none") {
        return Some("北抜きなしでは使いません");
    }
    if matches!(
        key,
        "wall.rinshan_tiles" | "wall.kan_dora_column_drawn" | "wall.haitei_on_last_rinshan"
    ) && s("wall.layout").as_deref() != Some("fixed_rinshan")
    {
        return Some("王牌を残す山の形では使いません");
    }
    if key.starts_with("chips.values.") && b("chips.enabled") == Some(false) {
        return Some("祝儀なしでは使いません");
    }
    None
}

/// ルールの文字列の中身の版（GAME_RULES_EDIT §5。`{v, base, edits}` の `v`）
pub const STRING_VERSION: u64 = 1;

impl Table {
    /// 文字列にするルールの中身（GAME_RULES_EDIT §5）：`{v: 1, base: プリセットの凍結の版の名前, edits: プリセットと違う値だけ}`。
    /// `base` を版の名前にするので、基本のプリセットが後で変わっても、前の文字列は同じルールのまま（PLAN §8.1）。
    /// 圧縮と頭の字（`mjr1.`）は画面の側（ブラウザと Node の CompressionStream）
    pub fn string_json(&self, base: &str, edits: &Edits) -> Result<serde_json::Value, String> {
        let rules = self.rules_full(base, edits)?;
        let b = self.base_of(base)?;
        Ok(
            serde_json::json!({"v": STRING_VERSION, "base": b.preset, "edits": edits_json(&self.edits_of(base, &rules)?)}),
        )
    }

    /// 文字列の中身を読む（GAME_RULES_EDIT §5）：基本の名前と edits。1 つでも間違いがあれば `Err(理由)`（画面は何も変えずに理由を出す）。
    /// 知らないキーは断る（黙って捨てると別のルールで打つことになる）
    pub fn read_string_json(&self, text: &str) -> Result<(String, Edits), String> {
        let unreadable = || "読めません（途中で切れているかもしれません）".to_string();
        let v: serde_json::Value = serde_json::from_str(text).map_err(|_| unreadable())?;
        let o = v.as_object().ok_or_else(unreadable)?;
        if let Some(k) = o
            .keys()
            .find(|k| !matches!(k.as_str(), "v" | "base" | "edits"))
        {
            return Err(format!("知らない欄です：{k}"));
        }
        match o.get("v").and_then(serde_json::Value::as_u64) {
            Some(STRING_VERSION) => {}
            Some(n) => {
                return Err(format!(
                    "この形の文字列（版 {n}）は読めません。画面を新しくしてください"
                ));
            }
            None => return Err(unreadable()),
        }
        let id = o
            .get("base")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(unreadable)?;
        // 版の名前から基本を探す（表の order の順）
        let base = self
            .order
            .iter()
            .find(|b| self.base.get(*b).is_some_and(|x| x.preset == id))
            .ok_or_else(|| format!("この版のルール（{id}）はありません"))?
            .clone();
        let raw = o
            .get("edits")
            .cloned()
            .unwrap_or_else(|| serde_json::json!({}));
        let edits = edits_from_json(&raw.to_string()).map_err(|_| unreadable())?;
        if let Some(k) = edits.keys().find(|k| catalog::item(k).is_none()) {
            return Err(format!("知らない項目です：{k}"));
        }
        let rules = self
            .rules_full(&base, &edits)
            .map_err(|e| format!("次の項目の値が正しくありません：{e}"))?;
        // プリセットと同じ値は落とす（値で比べる：GAME_RULES_EDIT §5）
        let edits = self.edits_of(&base, &rules)?;
        Ok((base, edits))
    }

    /// 詳細設定の窓の中身（GAME_RULES_EDIT §1。画面はこれだけを見て窓を作る）：
    /// `{base, title, groups: [{title, items: [{key, title, kind, value, state, inactive?}]}], edits}`
    pub fn view(&self, base: &str, edits: &Edits) -> Result<serde_json::Value, String> {
        use serde_json::json;
        let b = self.base_of(base)?;
        if !b.edit {
            return Err(format!("{base} has no detailed settings"));
        }
        let rules = self.rules_full(base, edits)?;
        let t = rules_to_table(&rules);
        let groups: Vec<serde_json::Value> = self
            .group
            .iter()
            .map(|g| {
                let items: Vec<serde_json::Value> = g
                    .items
                    .iter()
                    .filter(|key| self.shown(base, key) != Some(Shown::Hidden))
                    .map(|key| {
                        let state = match self.shown(base, key) {
                            Some(Shown::Fixed) => "fixed",
                            _ => "editable",
                        };
                        let mut it = match key.strip_prefix(COMBO_PREFIX) {
                            Some(name) => {
                                let c = &self.combo[name];
                                json!({"key": key, "title": c.title, "kind": {"type": "bool"},
                                       "value": self.combo_state(name, &rules) == Some(ComboState::On),
                                       "keys": c.on.keys().collect::<Vec<_>>()})
                            }
                            None => {
                                let i = catalog::item(key).expect("checked by problems()");
                                json!({"key": key, "title": i.title, "kind": kind_json(i.kind, b.values.get(key), self.short.get(key.as_str())),
                                       "value": lookup(&t, key).map(json_of)})
                            }
                        };
                        it["state"] = json!(state);
                        if let Some(r) = inactive(key, &t) {
                            it["inactive"] = json!(r);
                        }
                        it
                    })
                    .collect();
                json!({"title": g.title, "items": items})
            })
            .collect();
        Ok(
            json!({"base": base, "title": b.title, "tab": b.tab, "groups": groups, "edits": edits_json(&self.edits_of(base, &rules)?)}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_repo_table_parses() {
        let t = Table::repo();
        assert_eq!(t.version, 1);
    }
}
