//! 対戦のルールの詳細設定：項目の出し方の表（`rules/edit/table.toml`、GAME_RULES_EDIT §1、D-175）。
//!
//! ここは表を読むことと、表がカタログ（`mj_core::catalog::CATALOG`）・基本のプリセットと合うかの確かめだけ。
//! 値を変える・つられて変わる項目を直す口（`rules_edit`、GAME_RULES_EDIT §2.2）は区切り S1-b で足す。
use mj_core::catalog::{self, Kind};
use mj_core::rules::{Rules, lookup, presets, rules_from_table, rules_to_table, set_key};
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};

/// リポジトリの表（ビルドに埋め込む）
pub const TABLE_TOML: &str = include_str!("../../../rules/edit/table.toml");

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
    /// 列挙・集合の値のうち、出す値だけ（書かない項目は全部の値）
    pub values: BTreeMap<String, Vec<String>>,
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
        if !b.edit || self.hidden.iter().any(|k| k == key) {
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
        // 3：fixed・values のキーは出す項目、values は列挙・集合の値
        let shown: BTreeSet<&str> = self.items().collect();
        for (bname, b) in &self.base {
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
            p.extend(self.base_problems(bname, b));
        }
        p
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_repo_table_parses() {
        let t = Table::repo();
        assert_eq!(t.version, 1);
    }
}
