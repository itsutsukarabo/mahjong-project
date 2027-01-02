//! 牌の設定の画面の口（段 3、GAME_TILES_UI §6。対戦の持ち物）：効果の番号表・CSV の読み書き・今の牌の表の見方。
//!
//! ルールの決まり（何枚まで・どの色が付くか・効果の範囲・組み合わせ）は mj-core（`Rules::validate`・`Tile::colored`・
//! `effect::check_tile_effects`・`TileTable`）が決める。ここは CSV の形（列・番号の書き方・行の番号）と、mj-core の答えを
//! 画面の形に並べるだけ（CLAUDE.md 原則 1）。今の牌のキーを `tiles.set` の行に直す所（G6・G3）は mj-core の関数を待つ
//! （Q-対戦-10 の答えの (2)。ここでは作らない）
use mj_core::effect::{self, EFFECTS};
use mj_core::rules::{TileColor, TileSetRow};
use mj_core::tile::{Tile, TileKind, Variant};
use mj_core::tile_table::TileTable;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::rules_edit::{Edited, Edits, Fixed, TILES_SET, Table};
use mj_core::catalog;
use mj_core::rules::{Rules, lookup, rules_from_table, rules_to_table, set_key, tile_set_rows_of};

/// 効果の番号表（GAME_TILES_UI §6 の `effects()`）。mj-core の `EFFECTS` から、同じ順に `{ id, name, title, max, made }`
/// （Q-配信-4 の答え a：log-types の generated/effects.ts と同じ列・同じ順。手で写さない）
pub fn effects_json() -> Value {
    Value::Array(
        EFFECTS
            .iter()
            .map(|r| json!({"id": r.id, "name": r.name, "title": r.title, "max": r.max, "made": r.made}))
            .collect(),
    )
}

/// CSV の色の列の言葉（GAME_TILES_UI §2.1）。英字は `TileColor` の名前（`plain`・`red` など）と、黒の `none`（§2.1 の英字）も読む
const COLOR_WORDS: &[(TileColor, &str)] = &[
    (TileColor::Plain, "なし"),
    (TileColor::Red, "赤"),
    (TileColor::Silver, "銀"),
    (TileColor::Gold, "金"),
    (TileColor::Rainbow, "虹"),
    (TileColor::Pocchi, "白ポッチ"),
    (TileColor::Fi, "フィ萬"),
    (TileColor::Ba, "バ萬"),
];

fn color_word(c: TileColor) -> &'static str {
    COLOR_WORDS
        .iter()
        .find(|(x, _)| *x == c)
        .map(|(_, w)| *w)
        .expect("every color has a word")
}

fn color_of(s: &str) -> Option<TileColor> {
    COLOR_WORDS
        .iter()
        .find(|(_, w)| *w == s)
        .map(|(c, _)| *c)
        .or_else(|| TileColor::ALL.iter().copied().find(|c| c.as_str() == s))
        .or((s == "none").then_some(TileColor::Plain))
}

/// 色の並び（黒 → 赤 → 銀 → 金 → 虹 → 白ポッチ。`TileColor` の並びのまま）
fn color_index(c: TileColor) -> usize {
    TileColor::ALL
        .iter()
        .position(|x| *x == c)
        .expect("a color")
}

/// 行を画面と CSV の並び（牌の種類の順、同じ種類の中は色の順）に。種類の読めない行は後ろ（validate が断る）
pub fn sorted(rows: &[TileSetRow]) -> Vec<TileSetRow> {
    let mut out = rows.to_vec();
    out.sort_by_key(|r| {
        (
            r.kind().map_or(usize::MAX, |k| k.index()),
            color_index(r.color),
        )
    });
    out
}

/// 見出しの行（書き出しは必ず付ける。G5）
pub const CSV_HEADER: &str = "牌,色,枚数,効果,数";

/// CSV に書き出す（GAME_TILES_UI §2.1・§2.4）。改行は CRLF。BOM は付けない（ファイルにする時に画面が付ける）。
/// 効果の列は「番号:名前」（名前は `EFFECTS` の title）
pub fn csv_write(rows: &[TileSetRow]) -> String {
    let mut out = String::from(CSV_HEADER);
    out.push_str("\r\n");
    for r in sorted(rows) {
        let mut cols = vec![
            r.tile.clone(),
            color_word(r.color).to_string(),
            r.count.to_string(),
        ];
        for &(id, v) in &r.effects {
            let name = effect::info_of(id).map_or("", |i| i.title);
            cols.push(format!("{id}:{name}"));
            cols.push(v.to_string());
        }
        out.push_str(&cols.join(","));
        out.push_str("\r\n");
    }
    out
}

/// CSV の読めない所の 1 つ（行の番号は 1 から。見出しも 1 行に数える）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CsvError {
    pub line: usize,
    pub message: String,
}

/// CSV を読む（GAME_TILES_UI §2.1・§2.3）。1 つでも読めない行があれば全部の間違いを返す（何も変えない）。
/// ここで見るのは、行ごとの形（列・牌・色・数）と、mj-core が 1 つの牌だけで答えられる決まり（色が付く牌か・効果の番号と範囲と組み合わせ）、
/// 同じ「牌 × 色」の 2 行。全体の決まり（1 種類の合計・牌山の合計・対局になるか）は、読んだ表を `tiles.set` にして validate が見る
pub fn csv_read(text: &str) -> Result<Vec<TileSetRow>, Vec<CsvError>> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut rows: Vec<(usize, TileSetRow)> = Vec::new();
    let mut errs = Vec::new();
    for (i, raw) in text.split('\n').enumerate() {
        let line = i + 1;
        let raw = raw.strip_suffix('\r').unwrap_or(raw);
        let mut cols: Vec<&str> = raw.split(',').map(str::trim).collect();
        while cols.last().is_some_and(|c| c.is_empty()) {
            cols.pop();
        }
        if cols.is_empty() || cols[0].starts_with('#') || (line == 1 && cols[0] == "牌") {
            continue;
        }
        let mut err = |m: String| {
            errs.push(CsvError {
                line,
                message: format!("{line} 行目：{m}"),
            })
        };
        if cols.len() < 3 {
            err("牌・色・枚数の 3 つが要ります".into());
            continue;
        }
        let kind = cols[0]
            .parse::<Tile>()
            .ok()
            .filter(|t| t.variant() == Variant::Plain && t.to_string() == cols[0])
            .map(|t| t.kind());
        let Some(kind) = kind else {
            err(format!(
                "牌「{}」は分かりません（1m〜9s・E S W N P F C）",
                cols[0]
            ));
            continue;
        };
        let Some(color) = color_of(cols[1]) else {
            err(format!(
                "色「{}」は分かりません（なし・赤・銀・金・虹・白ポッチ）",
                cols[1]
            ));
            continue;
        };
        if Tile::colored(kind, color.variant()).is_none() {
            err(format!(
                "{} に{}は付けられません",
                cols[0],
                color_word(color)
            ));
            continue;
        }
        let Ok(count) = cols[2].parse::<u8>() else {
            err(format!("枚数は 0 以上の整数です（「{}」）", cols[2]));
            continue;
        };
        let pairs = &cols[3..];
        if pairs.len() % 2 == 1 {
            err(format!(
                "効果「{}」に数がありません",
                pairs[pairs.len() - 1]
            ));
            continue;
        }
        let mut effects = Vec::new();
        let mut bad = false;
        for p in pairs.chunks(2) {
            let id_text = p[0].split(':').next().unwrap_or("").trim();
            let Some(id) = id_text
                .parse::<u16>()
                .ok()
                .filter(|&id| effect::info_of(id).is_some())
            else {
                let known: Vec<String> = EFFECTS.iter().map(|r| r.id.to_string()).collect();
                err(format!(
                    "効果の番号「{id_text}」は分かりません（{}）",
                    known.join("・")
                ));
                bad = true;
                break;
            };
            let Ok(v) = p[1].parse::<u32>() else {
                err(format!("効果 {id} の数は 0 以上の整数です（「{}」）", p[1]));
                bad = true;
                break;
            };
            effects.push((id, v));
        }
        if bad {
            continue;
        }
        if let Err(m) = effect::check_tile_effects(&effects) {
            err(m);
            continue;
        }
        let row = TileSetRow {
            tile: cols[0].to_string(),
            color,
            count,
            effects,
        };
        if let Some((first, _)) = rows
            .iter()
            .find(|(_, r)| r.kind() == Some(kind) && r.color == color)
        {
            err(format!(
                "{} の{}は {first} 行目にもあります",
                cols[0],
                color_word(color)
            ));
            continue;
        }
        rows.push((line, row));
    }
    if errs.is_empty() {
        Ok(rows.into_iter().map(|(_, r)| r).collect())
    } else {
        Err(errs)
    }
}

/// 牌の表の見方（GAME_TILES_UI §1.2 の下の合計。`tiles_view` の一部）：牌山の合計と、種類ごとの合計（色を足した数）。
/// 数は mj-core の `TileTable` のもの（牌の設定の卓は `tiles.set` から、そうでない卓は今の牌のキーから）
pub fn totals_json(table: &TileTable) -> Value {
    let counts = table.kind_counts();
    let kinds: Vec<Value> = TileKind::all()
        .zip(counts.iter())
        .map(|(k, &n)| json!({"tile": k.to_string(), "count": n}))
        .collect();
    json!({"tiles": counts.iter().map(|&n| u32::from(n)).sum::<u32>(), "kinds": kinds})
}

/// 行を JSON に（画面に渡す形。`tiles.set` の 1 行と同じ欄）
pub fn rows_json(rows: &[TileSetRow]) -> Value {
    serde_json::to_value(sorted(rows)).expect("rows are plain data")
}

/// 牌の設定のまとまりの 1 つの変更（GAME_TILES_UI §1.3。`tiles_edit` の `op`、`{"op": "count", "tile": "5p", "color": "red", "count": 2}` の形）。
/// 行は牌 × 色で指す。色は mj-core の名前（`plain`・`red` など）
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Op {
    /// 行を足す（「＋ 色」。枚数を書かなければ 1 枚）
    Add {
        tile: String,
        color: TileColor,
        #[serde(default = "one")]
        count: u8,
    },
    /// 行を消す
    Remove { tile: String, color: TileColor },
    /// 枚数を変える。黒の行は表に出ていなくても（0 枚の種類）変えられる
    Count {
        tile: String,
        color: TileColor,
        count: u8,
    },
    /// 効果を足す・数を変える
    Effect {
        tile: String,
        color: TileColor,
        id: u16,
        value: u32,
    },
    /// 効果を消す
    EffectRemove {
        tile: String,
        color: TileColor,
        id: u16,
    },
    /// 牌の設定を使う：今の牌のキーを行に直す（G6。直すのは mj-core の `tile_set_rows_of`）
    Use,
    /// 牌の設定をやめる：行を空にして、今の牌のキーを基本の値に戻す
    Stop,
}

fn one() -> u8 {
    1
}

/// 行の列に 1 つの変更をする（並べた列）。行が見つからない・2 つになる時だけここで断り、枚数・色・効果の決まりは
/// 変えた列を `tiles.set` にした時の validate が見る
pub fn apply(rows: &[TileSetRow], op: &Op) -> Result<Vec<TileSetRow>, String> {
    let mut out = rows.to_vec();
    let (tile, color) = match op {
        Op::Add { tile, color, .. }
        | Op::Remove { tile, color }
        | Op::Count { tile, color, .. }
        | Op::Effect { tile, color, .. }
        | Op::EffectRemove { tile, color, .. } => (tile.as_str(), *color),
        Op::Use | Op::Stop => return Err("牌の設定を使う・やめるは行の変更ではありません".into()),
    };
    let at = out.iter().position(|r| r.tile == tile && r.color == color);
    let missing = || format!("{tile} の{}の行はありません", color_word(color));
    match op {
        Op::Add { count, .. } => {
            if at.is_some() {
                return Err(format!("{tile} の{}の行はもうあります", color_word(color)));
            }
            out.push(TileSetRow {
                tile: tile.into(),
                color,
                count: *count,
                effects: Vec::new(),
            });
        }
        Op::Remove { .. } => {
            out.remove(at.ok_or_else(missing)?);
        }
        Op::Count { count, .. } => match at {
            Some(i) => out[i].count = *count,
            None if color == TileColor::Plain => out.push(TileSetRow {
                tile: tile.into(),
                color,
                count: *count,
                effects: Vec::new(),
            }),
            None => return Err(missing()),
        },
        Op::Effect { id, value, .. } => {
            let r = &mut out[at.ok_or_else(missing)?];
            match r.effects.iter_mut().find(|(i, _)| i == id) {
                Some(e) => e.1 = *value,
                None => r.effects.push((*id, *value)),
            }
        }
        Op::Use | Op::Stop => unreachable!("返した"),
        Op::EffectRemove { id, .. } => {
            let r = &mut out[at.ok_or_else(missing)?];
            let n = r.effects.len();
            r.effects.retain(|(i, _)| i != id);
            if r.effects.len() == n {
                return Err(format!(
                    "{tile} の{}に効果 {id} はありません",
                    color_word(color)
                ));
            }
        }
    }
    Ok(sorted(&out))
}

/// 基本 `base` の `edits` のルールで、牌の設定の行の列に `op` をして、`tiles.set` を変える（`Table::edit` と同じ形：
/// つられて直す項目は `fixed`、断る時は `Err(理由)` で何も変えない。理由は validate などの言葉のまま）
pub fn edit(table: &Table, base: &str, edits: &Edits, op: &Op) -> Result<Edited, String> {
    match op {
        Op::Use => return use_tiles(table, base, edits),
        Op::Stop => return stop_tiles(table, base, edits),
        _ => {}
    }
    let now = table.rules_full(base, edits)?;
    let rows = apply(&now.tiles.set, op)?;
    let v = toml::Value::try_from(&rows).map_err(|e| e.to_string())?;
    table.edit(base, edits, TILES_SET, v)
}

/// 牌の設定を使った時の知らせ（今の牌の項目を直した向き）
pub const SAY_USE: &str =
    "牌の設定を使うので、今の牌の項目は何もない値にしました。牌は牌の設定の表で決めます";
/// 牌の設定をやめた時の知らせ
pub const SAY_STOP: &str = "牌の設定をやめたので、今の牌の項目を基本の値に戻しました";

/// 牌の設定を使う（G6）：今のルールの牌を mj-core の `tile_set_rows_of` で行に直す。その卓が validate を通らなければ、その理由で断る
fn use_tiles(table: &Table, base: &str, edits: &Edits) -> Result<Edited, String> {
    let now = table.rules_full(base, edits)?;
    if !now.tiles.set.is_empty() {
        return Err("もう牌の設定を使っています".into());
    }
    let got = tile_set_rows_of(&now);
    if !got.problems.is_empty() {
        let m: Vec<&str> = got.problems.iter().map(|p| p.message.as_str()).collect();
        return Err(format!("invalid rules: {}", m.join("; ")));
    }
    changed(table, base, &now, &got.rules, SAY_USE)
}

/// 牌の設定をやめる：行を空にし、使う時に何もない値にする今の牌のキー（基本の卓を `tile_set_rows_of` で直した時に変わるキー）を、
/// 基本の値に戻す。どのキーを戻すかは mj-core の答えから決める（キーの一覧をここに書かない）
fn stop_tiles(table: &Table, base: &str, edits: &Edits) -> Result<Edited, String> {
    let now = table.rules_full(base, edits)?;
    if now.tiles.set.is_empty() {
        return Err("牌の設定を使っていません".into());
    }
    let preset = table.preset(base)?;
    let (p, q) = (
        rules_to_table(&preset),
        rules_to_table(&tile_set_rows_of(&preset).rules),
    );
    let mut t = rules_to_table(&now);
    set_key(&mut t, TILES_SET, toml::Value::Array(Vec::new()));
    for i in catalog::CATALOG.iter().filter(|i| i.key != TILES_SET) {
        if let Some(v) = lookup(&p, i.key)
            && lookup(&q, i.key) != Some(v)
        {
            set_key(&mut t, i.key, v.clone());
        }
    }
    let after = rules_from_table(t).map_err(|e| e.to_string())?;
    changed(table, base, &now, &after, SAY_STOP)
}

/// `before` から `after` にした詳細設定（表で変えられる値の中か・validate を `rules_full` で確かめる）。
/// `tiles.set` のほかに変わった項目は `fixed` に入れて知らせる
fn changed(
    table: &Table,
    base: &str,
    before: &Rules,
    after: &Rules,
    text: &str,
) -> Result<Edited, String> {
    let edits = table.edits_of(base, after)?;
    let rules = table.rules_full(base, &edits)?;
    let (b, a) = (rules_to_table(before), rules_to_table(&rules));
    let fixed = catalog::CATALOG
        .iter()
        .filter(|i| i.key != TILES_SET)
        .filter_map(|i| {
            let (from, to) = (lookup(&b, i.key)?, lookup(&a, i.key)?);
            (from != to).then(|| Fixed {
                key: i.key.to_string(),
                from: from.clone(),
                to: to.clone(),
                because: "G6",
                text: text.to_string(),
            })
        })
        .collect();
    Ok(Edited {
        rules,
        edits,
        fixed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(tile: &str, color: TileColor, count: u8, effects: &[(u16, u32)]) -> TileSetRow {
        TileSetRow {
            tile: tile.into(),
            color,
            count,
            effects: effects.to_vec(),
        }
    }

    #[test]
    fn effects_are_the_engine_table_in_order() {
        let v = effects_json();
        let a = v.as_array().unwrap();
        assert_eq!(a.len(), EFFECTS.len());
        for (x, r) in a.iter().zip(EFFECTS) {
            assert_eq!(
                x,
                &json!({"id": r.id, "name": r.name, "title": r.title, "max": r.max, "made": r.made})
            );
        }
        assert_eq!(a[0]["title"], "ドラ");
    }

    #[test]
    fn csv_round_trip_keeps_every_row() {
        let rows = vec![
            row("5p", TileColor::Gold, 1, &[(1, 2)]),
            row("1m", TileColor::Plain, 4, &[]),
            row("5p", TileColor::Plain, 3, &[]),
            row("5p", TileColor::Red, 1, &[(1, 1), (2, 1)]),
            row("P", TileColor::Pocchi, 1, &[]),
        ];
        let text = csv_write(&rows);
        assert!(text.starts_with("牌,色,枚数,効果,数\r\n1m,なし,4\r\n5p,なし,3\r\n5p,赤,1,1:ドラ,1,2:祝儀,1\r\n5p,金,1,1:ドラ,2\r\n"));
        assert!(text.ends_with("P,白ポッチ,1\r\n"));
        assert_eq!(csv_read(&text).unwrap(), sorted(&rows));
        // BOM 付き・LF だけ・見出しなし・注・空の行・行の終わりの空の列も同じに読む
        let other = "\u{feff}# 注\n\n5p,金,1,1,2,,\n1m,none,4\n5p,なし,3\n5p,red,1,1:ドラ,1,2,1\nP,pocchi,1\n";
        assert_eq!(sorted(&csv_read(other).unwrap()), sorted(&rows));
    }

    #[test]
    fn csv_says_every_bad_line_with_its_number() {
        let text = [
            "牌,色,枚数,効果,数", // 1
            "5p,なし",            // 2
            "0m,なし,4",          // 3
            "5p,緑,1",            // 4
            "5p,金,x",            // 5
            "5p,金,1,1:ドラ",     // 6
            "5p,金,1,99,1",       // 7
            "5p,金,1,1,20",       // 8
            "5p,金,1,1,1,1,2",    // 9
            "C,赤,1",             // 10
            "W,白ポッチ,1",       // 11
            "5p,金,1",            // 12
            "5p,金,2",            // 13
        ]
        .join("\r\n");
        let e = csv_read(&text).unwrap_err();
        let lines: Vec<usize> = e.iter().map(|x| x.line).collect();
        assert_eq!(lines, vec![2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13]);
        let say = |l: usize| e.iter().find(|x| x.line == l).unwrap().message.clone();
        assert_eq!(say(2), "2 行目：牌・色・枚数の 3 つが要ります");
        assert_eq!(
            say(3),
            "3 行目：牌「0m」は分かりません（1m〜9s・E S W N P F C）"
        );
        assert_eq!(
            say(4),
            "4 行目：色「緑」は分かりません（なし・赤・銀・金・虹・白ポッチ）"
        );
        assert_eq!(say(5), "5 行目：枚数は 0 以上の整数です（「x」）");
        assert_eq!(say(6), "6 行目：効果「1:ドラ」に数がありません");
        assert!(
            say(7).starts_with("7 行目：効果の番号「99」は分かりません（1・2・"),
            "{}",
            say(7)
        );
        // 範囲・2 回は mj-core の言葉のまま（check_tile_effects）
        assert!(say(8).contains("must be 0..=13 (got 20)"), "{}", say(8));
        assert!(say(9).contains("given twice"), "{}", say(9));
        assert_eq!(say(10), "10 行目：C に赤は付けられません");
        assert_eq!(say(11), "11 行目：W に白ポッチは付けられません");
        assert_eq!(say(13), "13 行目：5p の金は 12 行目にもあります");
    }

    #[test]
    fn totals_come_from_the_engine_table() {
        let r = mj_core::rules::presets::by_name("tenhou-yonma").unwrap();
        let t = totals_json(&TileTable::of(&r.tiles));
        assert_eq!(t["tiles"], 136);
        assert_eq!(t["kinds"].as_array().unwrap().len(), 34);
        assert_eq!(t["kinds"][4], json!({"tile": "5m", "count": 4}));
        let s = mj_core::rules::presets::by_name("tenhou-sanma").unwrap();
        let t = totals_json(&TileTable::of(&s.tiles));
        assert_eq!(t["tiles"], 108);
        assert_eq!(t["kinds"][1], json!({"tile": "2m", "count": 0}));
    }

    fn op(json: &str) -> Op {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn ops_change_one_row_and_keep_the_order() {
        let rows = vec![
            row("5p", TileColor::Plain, 3, &[]),
            row("1m", TileColor::Plain, 4, &[]),
        ];
        let got = apply(&rows, &op(r#"{"op":"add","tile":"5p","color":"gold"}"#)).unwrap();
        assert_eq!(
            got,
            vec![
                row("1m", TileColor::Plain, 4, &[]),
                row("5p", TileColor::Plain, 3, &[]),
                row("5p", TileColor::Gold, 1, &[])
            ]
        );
        let got = apply(
            &got,
            &op(r#"{"op":"effect","tile":"5p","color":"gold","id":1,"value":2}"#),
        )
        .unwrap();
        let got = apply(
            &got,
            &op(r#"{"op":"effect","tile":"5p","color":"gold","id":1,"value":3}"#),
        )
        .unwrap();
        assert_eq!(got[2], row("5p", TileColor::Gold, 1, &[(1, 3)]));
        let got = apply(
            &got,
            &op(r#"{"op":"effect_remove","tile":"5p","color":"gold","id":1}"#),
        )
        .unwrap();
        assert_eq!(got[2], row("5p", TileColor::Gold, 1, &[]));
        // 黒の行は表になくても（0 枚の種類）枚数を変えられる
        let got = apply(
            &got,
            &op(r#"{"op":"count","tile":"2m","color":"plain","count":4}"#),
        )
        .unwrap();
        assert_eq!(got[1], row("2m", TileColor::Plain, 4, &[]));
        let got = apply(&got, &op(r#"{"op":"remove","tile":"5p","color":"gold"}"#)).unwrap();
        assert_eq!(got.len(), 3);
        // 見つからない・2 つになる時だけここで断る
        for (o, says) in [
            (
                r#"{"op":"add","tile":"1m","color":"plain"}"#,
                "1m のなしの行はもうあります",
            ),
            (
                r#"{"op":"remove","tile":"9s","color":"plain"}"#,
                "9s のなしの行はありません",
            ),
            (
                r#"{"op":"count","tile":"5s","color":"red","count":1}"#,
                "5s の赤の行はありません",
            ),
            (
                r#"{"op":"effect","tile":"5s","color":"red","id":1,"value":1}"#,
                "5s の赤の行はありません",
            ),
            (
                r#"{"op":"effect_remove","tile":"1m","color":"plain","id":2}"#,
                "1m のなしに効果 2 はありません",
            ),
        ] {
            assert_eq!(apply(&got, &op(o)), Err(says.to_string()), "{o}");
        }
    }

    /// 天鳳四麻で赤 5 を 0 にした（今の牌のキーが何もない値の）形に、黒 4 枚ずつの 136 枚の行を入れた詳細設定
    fn yonma_with_rows() -> Edits {
        let rows: Vec<TileSetRow> = (0..mj_core::tile::NUM_KINDS as u8)
            .map(|i| {
                row(
                    &TileKind::new(i).unwrap().to_string(),
                    TileColor::Plain,
                    4,
                    &[],
                )
            })
            .collect();
        let mut e = Edits::new();
        for s in ["m", "p", "s"] {
            e.insert(format!("tiles.red_fives.{s}"), toml::Value::Integer(0));
        }
        e.insert(TILES_SET.into(), toml::Value::try_from(&rows).unwrap());
        e
    }

    #[test]
    fn tiles_set_goes_through_the_engine() {
        let t = Table::repo();
        let e = yonma_with_rows();
        // 牌の設定のまとまりを出す基本では、出し方の表で出さない tiles.set も詳細設定に入る（validate を通る形なら）
        let r = t.rules_full("tenhou-yonma", &e).unwrap();
        assert_eq!(TileTable::of(&r.tiles).tiles().len(), 136);
        // 黒の 5p を 3 枚に、赤の 5p を 1 枚足す：136 枚のまま、edits の tiles.set が変わる
        let x = edit(
            &t,
            "tenhou-yonma",
            &e,
            &op(r#"{"op":"count","tile":"5p","color":"plain","count":3}"#),
        )
        .unwrap();
        let x = edit(
            &t,
            "tenhou-yonma",
            &x.edits,
            &op(r#"{"op":"add","tile":"5p","color":"red"}"#),
        )
        .unwrap();
        assert!(x.fixed.is_empty());
        let table = TileTable::of(&x.rules.tiles);
        assert_eq!(table.tiles().len(), 136);
        assert_eq!(table.count(TileKind::new(13).unwrap(), Variant::Red), 1);
        let five_p = TileKind::new(13).unwrap();
        assert_eq!(five_p.to_string(), "5p");
        assert!(
            x.rules
                .tiles
                .set
                .contains(&row("5p", TileColor::Red, 1, &[]))
        );
        assert_eq!(t.rules_full("tenhou-yonma", &x.edits).unwrap(), x.rules);
        // 断る時は validate の言葉のまま、何も変えない
        let no = edit(
            &t,
            "tenhou-yonma",
            &x.edits,
            &op(r#"{"op":"count","tile":"5p","color":"plain","count":8}"#),
        );
        assert_eq!(
            no.unwrap_err(),
            "invalid rules: tiles.set: 5p must be <= 8 in all colors (got 9)"
        );
        // まだ作っていない効果（made が偽）は、番号の小さいものを 1 つ選んで断りを確かめる。効果を決め打ちにしない：
        // 区切りごとに作る効果が増えても替え直さない（Q-フィーバー-24 の答え、オーナー 2027-01-01 20:55）
        // made が偽の効果がもうない時（全部の効果を作り終えた時）は、この確かめを行わない
        if let Some(i) = EFFECTS.iter().find(|i| !i.made) {
            let no = edit(
                &t,
                "tenhou-yonma",
                &x.edits,
                &op(&format!(
                    r#"{{"op":"effect","tile":"5p","color":"red","id":{},"value":{}}}"#,
                    i.id,
                    i.max.min(1)
                )),
            );
            assert_eq!(
                no.unwrap_err(),
                format!(
                    "invalid rules: tiles.set: effect {} is not supported yet",
                    i.id
                )
            );
        }
        // 表の外の番号は、知らない効果として断る
        assert!(EFFECTS.iter().all(|i| i.id != 99));
        let no = edit(
            &t,
            "tenhou-yonma",
            &x.edits,
            &op(r#"{"op":"effect","tile":"5p","color":"red","id":99,"value":1}"#),
        );
        let no = no.unwrap_err();
        assert!(no.contains("effect 99 is not known"), "{no}");
        // 赤 5 が今の牌のキーに残っていれば、validate の理由で断る（今の基本のままでは使えない：Q-対戦-10 の答えの (1)）
        let mut keep_red = e.clone();
        keep_red.remove("tiles.red_fives.m");
        let no = t.rules_full("tenhou-yonma", &keep_red).unwrap_err();
        assert!(
            no.contains("tiles.set: tiles.red_fives must be its plain value with tiles.set"),
            "{no}"
        );
        // 天鳳三麻は、北抜きに使う効果 4・5 の牌がこの行にないので validate が断る（T4e-ii、CUSTOM_TILES_PLAN §5.5 の 3 の表）
        let no = t.rules_full("tenhou-sanma", &e).unwrap_err();
        assert!(
            no.contains("tiles.set: kita.mode = nukidora needs a tile with effect 4 or 5"),
            "{no}"
        );
        // 牌の設定を出さない基本（詳細設定のないフィーバー三麻）では入らない
        assert!(t.rules_full("fever-sanma", &e).is_err());
        // 行を消す：赤の 5p を消すと 135 枚
        let y = edit(
            &t,
            "tenhou-yonma",
            &x.edits,
            &op(r#"{"op":"remove","tile":"5p","color":"red"}"#),
        )
        .unwrap();
        assert_eq!(TileTable::of(&y.rules.tiles).tiles().len(), 135);
        // 牌山が配牌と王牌に足りなくなる形も validate の言葉で断る（黒の 34 行を 2 枚ずつ：68 枚）
        let mut z = y.edits.clone();
        let mut refused = false;
        for k in 0..mj_core::tile::NUM_KINDS as u8 {
            let o = Op::Count {
                tile: TileKind::new(k).unwrap().to_string(),
                color: TileColor::Plain,
                count: 2,
            };
            match edit(&t, "tenhou-yonma", &z, &o) {
                Ok(w) => z = w.edits,
                Err(e) => {
                    assert!(e.contains("too few tiles for a game"), "{e}");
                    refused = true;
                    break;
                }
            }
        }
        assert!(refused);
        assert!(t.rules_full("tenhou-yonma", &z).is_ok());
        // 詳細設定の窓の中身も作れる（牌の設定を使っている時も）
        let v = t.view("tenhou-yonma", &x.edits).unwrap();
        assert!(v["edits"].get(TILES_SET).is_some());
        // tiles.set を空（基本の値）にすれば edits から落ちる（やめる時の形は use_and_stop の方）
        let w = t
            .edit(
                "tenhou-yonma",
                &y.edits,
                TILES_SET,
                toml::Value::Array(vec![]),
            )
            .unwrap();
        assert!(!w.edits.contains_key(TILES_SET));
    }

    /// 言葉の型（`{…}` は値で替わる所）に合うか：型の字の切れ目が、順に全部 `got` に入っている
    fn fits(got: &str, tpl: &str) -> bool {
        let mut rest = got;
        for piece in tpl.split(['{', '}']).step_by(2).filter(|p| !p.is_empty()) {
            match rest.find(piece) {
                Some(i) => rest = &rest[i + piece.len()..],
                None => return false,
            }
        }
        true
    }

    /// RELATIONS の tiles.set の行（R27）の直し方が、牌の設定のまとまり（tiles_edit の口・CSV の取り込み）から本当に起きるかと
    /// 合う（Q-対戦-8 の答えの ④、オーナー 2027-01-02 11:00 の C4）。起きる行は Refuse（validate の言葉のまま断り、何も変えない）、
    /// 起きない行は NotReachable（その前に部品か CSV の読み口が断る）。行が足されたら、ここにも起こし方を足す
    #[test]
    fn tile_set_relations_match_what_the_tiles_group_can_reach() {
        use crate::rules_edit::{Handling, RELATIONS};
        let t = Table::repo();
        let b = "tenhou-yonma";
        // 牌の設定を使った卓（赤 5 は 1 枚ずつの行になり、今の牌の項目は何もない値）
        let x = edit(&t, b, &Edits::new(), &Op::Use).unwrap();
        let rows = |r: &[TileSetRow]| toml::Value::try_from(r).unwrap();
        let on = |o: &str| edit(&t, b, &x.edits, &op(o));
        // 北に効果 4 の付いた北抜きの卓
        let mut kita_rows = x.rules.tiles.set.clone();
        kita_rows
            .iter_mut()
            .find(|r| r.tile == "N" && r.color == TileColor::Plain)
            .unwrap()
            .effects
            .push((4, 1));
        let mut k = x.edits.clone();
        k.insert("kita.mode".into(), toml::Value::String("nukidora".into()));
        k.insert(TILES_SET.into(), rows(&kita_rows));
        t.rules_full(b, &k).unwrap();
        let unmade = EFFECTS.iter().find(|i| !i.made);
        let mut seen = Vec::new();
        for r in RELATIONS.iter().filter(|r| r.keys == TILES_SET) {
            let m = r.message;
            // 起こし方（画面の部品か CSV の取り込みで作れる変更）。None は起きない：その理由をその場で確かめる
            let got: Option<Result<Edited, String>> = if m.contains("must be its plain value") {
                // CSV の取り込み（main.ts の importTilesCsv：読んだ行を tiles.set に入れる）。赤 5 の項目は基本のまま
                Some(t.edit(b, &Edits::new(), TILES_SET, rows(&x.rules.tiles.set)))
            } else if m.contains("needs a tile with effect") {
                // 牌の設定を使った卓で、北抜きを入れる（北に効果 4・5 がない）
                Some(t.edit(
                    b,
                    &x.edits,
                    "kita.mode",
                    toml::Value::String("nukidora".into()),
                ))
            } else if m.contains("needs kita.mode") {
                Some(on(
                    r#"{"op":"effect","tile":"N","color":"plain","id":4,"value":1}"#,
                ))
            } else if m.contains("is not supported with tiles.set yet") {
                // アリス・フィーバーの入れる項目は、牌の設定を出す基本では出さない（変えられない）
                for key in ["alice.enabled", "fever.trigger_sevens"] {
                    let no = t
                        .edit(b, &x.edits, key, toml::Value::Boolean(true))
                        .unwrap_err();
                    assert!(no.contains("cannot be changed"), "{key}: {no}");
                }
                None
            } else if m.contains("is not a tile kind") {
                // 画面の牌の選び口は 34 種類だけ、CSV は読む時に断る
                assert!(
                    csv_read("9z,なし,1\n").unwrap_err()[0]
                        .message
                        .contains("分かりません")
                );
                None
            } else if m.contains("cannot be") {
                // 「＋ 色の行を足す」は 34 種類 × どの色も選べ、付けられるかはエンジンが決める
                Some(on(r#"{"op":"add","tile":"1m","color":"pocchi"}"#))
            } else if m.contains("is given twice") {
                // 同じ牌と色の行は、足す時（apply）と CSV を読む時に断る
                assert!(
                    on(r#"{"op":"add","tile":"5p","color":"red"}"#)
                        .unwrap_err()
                        .contains("もうあります")
                );
                assert!(
                    csv_read("N,金,1\nN,金,1\n").unwrap_err()[0]
                        .message
                        .contains("にもあります")
                );
                None
            } else if m.contains("effect {id} is not supported yet") {
                // 画面の「＋ 効果」は作った効果だけ。CSV は作っていない効果も読むので、validate が断る。作っていない効果がなければ起きない
                unmade.map(|i| {
                    let mut w = x.rules.tiles.set.clone();
                    w[0].effects.push((i.id, i.max.min(1)));
                    t.edit(b, &x.edits, TILES_SET, rows(&w))
                })
            } else if m.starts_with("tiles.set: {} {}: {e}") {
                // 効果の決まり（効果 4 と 5 を同じ牌に）。CSV は読む時に断るが、「＋ 効果」は validate が断る
                Some(edit(
                    &t,
                    b,
                    &k,
                    &op(r#"{"op":"effect","tile":"N","color":"plain","id":5,"value":1}"#),
                ))
            } else if m.contains("<= 8 in all colors") {
                Some(on(
                    r#"{"op":"count","tile":"5p","color":"plain","count":8}"#,
                ))
            } else if m.contains("<= 200") {
                // 黒の行を 1 つずつ 8 枚に（赤 5 のある種類は 7 枚）
                let mut z = x.edits.clone();
                let mut last = None;
                for i in 0..mj_core::tile::NUM_KINDS as u8 {
                    let tile = TileKind::new(i).unwrap().to_string();
                    let n = if tile.starts_with('5') && i < 27 {
                        7
                    } else {
                        8
                    };
                    let o = Op::Count {
                        tile,
                        color: TileColor::Plain,
                        count: n,
                    };
                    match edit(&t, b, &z, &o) {
                        Ok(w) => z = w.edits,
                        Err(e) => {
                            last = Some(Err(e));
                            break;
                        }
                    }
                }
                last
            } else {
                panic!("R27 {m}: add how the tiles group reaches it (or why it cannot)");
            };
            let want = if got.is_some() {
                Handling::Refuse
            } else {
                Handling::NotReachable
            };
            if let Some(g) = got {
                let no = g.expect_err(m);
                assert!(fits(&no, m), "{m}: {no}");
            }
            assert_eq!(r.handling, want, "{m}");
            seen.push(m);
        }
        assert_eq!(
            seen.len(),
            RELATIONS.iter().filter(|r| r.keys == TILES_SET).count()
        );
        assert!(seen.len() >= 11, "{seen:?}");
    }

    #[test]
    fn use_and_stop_go_through_the_engine() {
        let t = Table::repo();
        let e = Edits::new();
        // 天鳳四麻：今の牌（黒 ＋ 赤 5 が 1 枚ずつ）を行に直す。赤 5 の項目は 1 → 0 にして知らせる
        let x = edit(&t, "tenhou-yonma", &e, &Op::Use).unwrap();
        assert_eq!(
            x.rules.tiles.set,
            tile_set_rows_of(&t.preset("tenhou-yonma").unwrap()).rows
        );
        assert_eq!(TileTable::of(&x.rules.tiles).tiles().len(), 136);
        let keys: Vec<&str> = x.fixed.iter().map(|f| f.key.as_str()).collect();
        assert_eq!(
            keys,
            [
                "tiles.red_fives.m",
                "tiles.red_fives.p",
                "tiles.red_fives.s"
            ]
        );
        assert!(x.fixed.iter().all(|f| f.from == toml::Value::Integer(1)
            && f.to == toml::Value::Integer(0)
            && f.text == SAY_USE));
        assert!(x.edits.contains_key(TILES_SET));
        assert_eq!(
            TileTable::of(&x.rules.tiles).kind_counts(),
            TileTable::of(&t.preset("tenhou-yonma").unwrap().tiles).kind_counts()
        );
        assert_eq!(
            edit(&t, "tenhou-yonma", &x.edits, &Op::Use).unwrap_err(),
            "もう牌の設定を使っています"
        );
        // やめる：行を空にして、赤 5 を基本の 1 に戻す（edits は基本のまま＝空）
        let y = edit(&t, "tenhou-yonma", &x.edits, &Op::Stop).unwrap();
        assert!(y.edits.is_empty(), "{:?}", y.edits);
        assert_eq!(y.fixed.len(), 3);
        assert!(
            y.fixed
                .iter()
                .all(|f| f.to == toml::Value::Integer(1) && f.text == SAY_STOP)
        );
        assert_eq!(
            edit(&t, "tenhou-yonma", &y.edits, &Op::Stop).unwrap_err(),
            "牌の設定を使っていません"
        );
        // 天鳳三麻：牌の設定の卓は萬子の値を読まず、`tile_set_rows_of` も萬子の値を替えない（Q-フィーバー-27 の答え b）ので、
        // 萬子の欄が詳細設定で固定でも「使う」が通る。行は 1m・9m だけで、萬子の値は terminals_only のまま
        let s = edit(&t, "tenhou-sanma", &e, &Op::Use).unwrap();
        assert_eq!(
            s.rules.tiles.set,
            tile_set_rows_of(&t.preset("tenhou-sanma").unwrap()).rows
        );
        assert_eq!(s.rules.tiles.manzu, mj_core::rules::Manzu::TerminalsOnly);
        assert!(s.edits.contains_key(TILES_SET));
        assert!(!s.edits.contains_key("tiles.manzu"), "{:?}", s.edits);
        // 知らせるのは赤 5 の 2 つ（5p・5s の 1 → 0）だけで、萬子の欄は出ない
        let keys: Vec<&str> = s.fixed.iter().map(|f| f.key.as_str()).collect();
        assert_eq!(
            keys,
            ["tiles.red_fives.p", "tiles.red_fives.s"],
            "{:?}",
            s.fixed
        );
        assert_eq!(TileTable::of(&s.rules.tiles).tiles().len(), 108);
        assert_eq!(s.rules.validate(), Ok(()));
        // 行の操作の口に使う・やめるは来ない
        assert!(apply(&[], &Op::Use).is_err());
    }
}
