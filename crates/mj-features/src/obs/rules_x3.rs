//! 版 3 の `rules_x3`（フィーバーのモデル〔F1-6〕だけが読む。OBS_V3_DESIGN §J.2、CURRICULUM_V2 §16 の 1〔案 A〕・3〔案 1〕）：
//! `rules` 区画の 129 列と、`rules_ext` の固定の一覧 [`RULES_EXT_COLUMNS`] の列を、列ごとにルールに依らない固定の割る数で割って、
//! ±[`RULES_X3_CLIP`] で切ったもの。
//!
//! - 列には重ならない名前を付ける：真偽・整数は `キー`、順位ごとの整数は `キー[i]`、列挙・集合は値ごとに `キー=値`
//! - `rules_ext` の側の並びはカタログではなく [`RULES_EXT_COLUMNS`] で決まる。始まりの [`RULES_EXT_START`] 列（フィーバーの牌譜 v0.9 と、
//!   `pocchi.win_tile`・`yakuman.suuankou_han_tanki` が main に入った後、7f1f8a6）は書き換えない。新しい列は末尾に足すだけにする。
//!   カタログから出る列が一覧にない（割る数を決めていない）・一覧の列がカタログから出ないときはテストが落ちる（`tests/obs_rules_x3.rs`）
//! - 今の `rules`（`policy` の区画）と `rules_ext` の値・並びは変えない（D-147。`rule_features`・`rule_ext_features` はそのまま）

use super::{RULES_V1, V1, ext_parts, ext_values, full_kind};
use mj_core::catalog::{CATALOG, Item};
use mj_core::rules::{Rules, lookup, rules_to_table};

/// 割った後に切る大きさ（±4）
pub const RULES_X3_CLIP: f32 = 4.0;

/// `rules` 区画の点の整数（`V1::Int { points: true }`・順位点）の割る数。天鳳三麻・雀魂三麻の今の `points_scale` と同じで、
/// フィーバー三麻（点が 1/100 の大きさ）も同じ数で割る（`table.extension_threshold` 40000 → 4）
pub const RULES_V1_POINTS_DIV: f32 = 10000.0;

/// 点でない整数の割る数（今の `rules`・`rules_ext` と同じ 10）
pub const RULES_INT_DIV: f32 = 10.0;

/// `rules_ext` の側の点の整数の割る数。どれも打ち方の値はフィーバー三麻で 1〜10 点（1 翻のロン 2 点・ラスの上限 10 点など）で、
/// 割ると 0.1〜1。普通の卓（fu_han）では値が使われない（`points.scoring` で分かる）
pub const RULES_EXT_POINTS_DIV: f32 = 10.0;

/// 始まりの列の数（CURRICULUM_V2 §16 の 1。0〜58 番は前のまま、59 番が `yakuman.suuankou_han_tanki`、93・94 番が `pocchi.win_tile`）
pub const RULES_EXT_START: usize = 95;

/// `rules_ext` の列の固定の一覧（名前, 割る数）。始まりの 95 列は書き換えない。新しい列は末尾に足す
pub const RULES_EXT_COLUMNS: &[(&str, f32)] = &[
    // ↓ 始まりの 95 列（7f1f8a6 のカタログ。書き換えない）
    ("points.scoring=fu_han", 1.0),
    ("points.scoring=han_linear", 1.0),
    ("points.ron_per_han", 10.0),
    ("points.tsumo_each_per_han", 10.0),
    ("points.ron_per_hit", 10.0),
    ("points.tsumo_each_per_hit", 10.0),
    ("points.one_han_promote_to", 10.0),
    ("tiles.manzu=ones_sevens_fi_ba", 1.0),
    ("tiles.red_sevens.m", 10.0),
    ("tiles.red_sevens.p", 10.0),
    ("tiles.red_sevens.s", 10.0),
    ("tiles.rainbow_sevens.m", 10.0),
    ("tiles.rainbow_sevens.p", 10.0),
    ("tiles.rainbow_sevens.s", 10.0),
    ("tiles.pocchi", 10.0),
    ("tiles.dead=1m", 1.0),
    ("tiles.dead=Fm", 1.0),
    ("tiles.dead=Bm", 1.0),
    ("tiles.kokushi_only=1m", 1.0),
    ("tiles.seven_as_nine=m", 1.0),
    ("wall.layout=dead_wall_constant", 1.0),
    ("wall.layout=fixed_rinshan", 1.0),
    ("wall.rinshan_tiles", 10.0),
    ("wall.kan_dora_column_drawn=no_kan", 1.0),
    ("wall.kan_dora_column_drawn=kan_without_dora", 1.0),
    ("wall.haitei_on_last_rinshan", 1.0),
    ("calls.kan_on_haitei", 1.0),
    ("riichi.auto_win_after_riichi", 1.0),
    ("dora.chankan_precedes_pending_kan_dora", 1.0),
    ("dora.kita_ron_precedes_pending_kan_dora", 1.0),
    ("dora.red_seven_han", 10.0),
    ("dora.rainbow_seven_han", 10.0),
    ("kita.on_haitei", 1.0),
    ("kita.discardable", 1.0),
    ("kita.tiles=N", 1.0),
    ("kita.tiles=1m", 1.0),
    ("kita.tiles=Fm", 1.0),
    ("kita.tiles=Bm", 1.0),
    ("kita.replacement_draw=rinshan", 1.0),
    ("kita.replacement_draw=inherit", 1.0),
    ("kita.ron_on_kita_hands=any", 1.0),
    ("kita.ron_on_kita_hands=kokushi_only", 1.0),
    ("draws.kita_after_fourth_kan_aborts", 1.0),
    ("draws.nagashi_value=mangan", 1.0),
    ("draws.nagashi_value=yakuman", 1.0),
    ("yaku.chiitoi_quads", 10.0),
    ("yaku.han.chanta_closed", 10.0),
    ("yaku.han.chanta_open", 10.0),
    ("yaku.han.junchan_closed", 10.0),
    ("yaku.han.junchan_open", 10.0),
    ("yaku.han.honroutou_closed", 10.0),
    ("yaku.han.honroutou_open", 10.0),
    ("yaku.extra_yakuman=chiitoi_three_quads", 1.0),
    ("yaku.extra_yakuman=sevens_doukou", 1.0),
    ("yaku.extra_yakuman=daisharin", 1.0),
    ("yaku.extra_yakuman=manzu_honitsu", 1.0),
    ("yaku.riichi_only_ron_yakuman", 1.0),
    ("yakuman.han_value", 10.0),
    ("yakuman.suuankou_han", 10.0),
    ("yakuman.suuankou_han_tanki", 1.0),
    ("rake.mode=none", 1.0),
    ("rake.mode=income_tens", 1.0),
    ("rake.min", 10.0),
    ("rake.unit", 10.0),
    ("rake.max", 10.0),
    ("rake.fever_per_win", 10.0),
    ("rake.fever_max", 10.0),
    ("alice.enabled", 1.0),
    ("alice.mode_pocchi_ippatsu_tsumo=alice_alice", 1.0),
    ("alice.mode_pocchi_ippatsu_tsumo=tulip_alice", 1.0),
    ("alice.mode_pocchi_ippatsu_tsumo=tulip_tulip", 1.0),
    ("alice.mode_ippatsu_tsumo=alice_alice", 1.0),
    ("alice.mode_ippatsu_tsumo=tulip_alice", 1.0),
    ("alice.mode_ippatsu_tsumo=tulip_tulip", 1.0),
    ("alice.mode_other=alice_alice", 1.0),
    ("alice.mode_other=tulip_alice", 1.0),
    ("alice.mode_other=tulip_tulip", 1.0),
    ("alice.fall_start=rainbow_count", 1.0),
    ("alice.fall_start=zero", 1.0),
    ("alice.hits_on_yakuman", 1.0),
    ("fever.trigger_sevens", 10.0),
    ("fever.trigger_nuki=N", 1.0),
    ("fever.trigger_nuki=1m", 1.0),
    ("fever.trigger_nuki=Fm", 1.0),
    ("fever.trigger_nuki=Bm", 1.0),
    ("fever.double_both", 1.0),
    ("fever.double_two_sevens", 1.0),
    ("fever.double_all_nuki", 1.0),
    ("fever.tenpai_bonus_each", 10.0),
    ("fever.double_sangen_as_pocchi", 1.0),
    ("fever.promote_on_kita", 1.0),
    ("fever.auto_kan_kita", 1.0),
    ("pocchi.auto_tsumo_after_riichi", 1.0),
    ("pocchi.win_tile=max_with_alice", 1.0),
    ("pocchi.win_tile=points_then_alice", 1.0),
    // ↑ 始まりの 95 列。新しい列はここから下に足す
    // 2026-12-28：フリテンアガリ禁止（CUSTOM_TILES_PLAN §14、オーナーの案 B。カタログの末尾なので rules_ext でも 96 列目）
    ("calls.furiten_tsumo", 1.0),
];

/// `rules_x3` の列の名前（`rules` 129 列 ＋ [`RULES_EXT_COLUMNS`]）
pub fn rules_x3_keys() -> Vec<String> {
    let mut out: Vec<String> = v1_columns().into_iter().map(|(n, _)| n).collect();
    out.extend(RULES_EXT_COLUMNS.iter().map(|(n, _)| n.to_string()));
    out
}

/// `rules_x3` の値（並びは [`rules_x3_keys`]）
pub fn rules_x3(rules: &Rules) -> Vec<f32> {
    rules_x3_unclipped(rules)
        .into_iter()
        .map(|x| x.clamp(-RULES_X3_CLIP, RULES_X3_CLIP))
        .collect()
}

/// 切る前の `rules_x3` の値（割る数で割っただけ）。守りのテストで、プリセットに ±4 で切られる列がないことを確かめる
pub fn rules_x3_unclipped(rules: &Rules) -> Vec<f32> {
    let t = rules_to_table(rules);
    let mut out = Vec::with_capacity(rules_x3_len());
    for (_, raw, div) in v1_raw(&t) {
        out.push(raw / div);
    }
    let ext = ext_raw(CATALOG, &t);
    for (name, div) in RULES_EXT_COLUMNS {
        let raw = ext
            .iter()
            .find(|(n, _, _)| n == name)
            .unwrap_or_else(|| panic!("rules_ext column {name} is not in the catalog"))
            .1;
        out.push(raw / div);
    }
    out
}

/// `rules_x3` の幅（始まりは 129 ＋ 95 ＝ 224）
pub fn rules_x3_len() -> usize {
    v1_columns().len() + RULES_EXT_COLUMNS.len()
}

/// カタログから出る `rules_ext` の列（名前, 決めるべき割る数）。テストで [`RULES_EXT_COLUMNS`] と比べる
pub fn rules_ext_catalog_columns() -> Vec<(String, f32)> {
    let t = rules_to_table(&mj_core::rules::presets::tenhou_sanma());
    ext_raw(CATALOG, &t)
        .into_iter()
        .map(|(n, _, d)| (n, d))
        .collect()
}

/// 列の名前と割る数（形ごとに決まる）
fn names_of(key: &str, k: V1, vals: &[&str], points_div: f32) -> Vec<(String, f32)> {
    match k {
        V1::Bool => vec![(key.to_string(), 1.0)],
        V1::Int { points } => vec![(
            key.to_string(),
            if points { points_div } else { RULES_INT_DIV },
        )],
        V1::IntPerRank => (0..4)
            .map(|i| (format!("{key}[{i}]"), points_div))
            .collect(),
        V1::Enum(_) | V1::EnumSet(_) => vals.iter().map(|v| (format!("{key}={v}"), 1.0)).collect(),
    }
}

/// 割る前の値（真偽・列挙は 0/1、整数はそのまま）
fn raw_of(k: V1, v: &toml::Value, vals: &[&str], key: &str) -> Vec<f32> {
    match k {
        V1::Bool => vec![f32::from(u8::from(v.as_bool().unwrap_or(false)))],
        V1::Int { .. } => vec![v.as_integer().unwrap_or(0) as f32],
        V1::IntPerRank => {
            let a = v.as_array().cloned().unwrap_or_default();
            (0..4)
                .map(|i| a.get(i).and_then(|x| x.as_integer()).unwrap_or(0) as f32)
                .collect()
        }
        V1::Enum(_) | V1::EnumSet(_) => {
            let set: Vec<&str> = match v.as_array() {
                Some(a) => a.iter().filter_map(|x| x.as_str()).collect(),
                None => v.as_str().into_iter().collect(),
            };
            vals.iter()
                .map(|n| {
                    let count = set.iter().filter(|x| *x == n).count();
                    // 同じ牌を 2 回書ける集合（`fever.trigger_nuki`）は枚数 / 2（今の `rules_ext` と同じ）
                    if key == "fever.trigger_nuki" {
                        count as f32 / 2.0
                    } else {
                        f32::from(u8::from(count > 0))
                    }
                })
                .collect()
        }
    }
}

fn v1_vals(k: V1) -> &'static [&'static str] {
    match k {
        V1::Enum(v) | V1::EnumSet(v) => v,
        _ => &[],
    }
}

/// `rules` 区画の列（名前, 割る数）
fn v1_columns() -> Vec<(String, f32)> {
    RULES_V1
        .iter()
        .flat_map(|&(key, k)| names_of(key, k, v1_vals(k), RULES_V1_POINTS_DIV))
        .collect()
}

/// `rules` 区画の（名前, 割る前の値, 割る数）
fn v1_raw(t: &toml::Table) -> Vec<(String, f32, f32)> {
    let mut out = Vec::new();
    for &(key, k) in RULES_V1 {
        let v = lookup(t, key).unwrap_or_else(|| panic!("{key} missing"));
        let vals = v1_vals(k);
        let names = names_of(key, k, vals, RULES_V1_POINTS_DIV);
        let raw = raw_of(k, v, vals, key);
        out.extend(names.into_iter().zip(raw).map(|((n, d), r)| (n, r, d)));
    }
    out
}

/// カタログから出る `rules_ext` の（名前, 割る前の値, 割る数）。中身は今の `rules_ext` と同じ列（並びはカタログの順）
fn ext_raw(cat: &[Item], t: &toml::Table) -> Vec<(String, f32, f32)> {
    let mut out = Vec::new();
    for (it, old) in ext_parts(cat, RULES_V1) {
        let (k, vals) = full_kind(it.kind);
        let v = lookup(t, it.key).unwrap_or_else(|| panic!("{} missing", it.key));
        let vals: Vec<&str> = match (old, vals) {
            (Some(_), None) => continue,
            (_, Some(_)) => ext_values(it, old),
            (None, None) => Vec::new(),
        };
        let names = names_of(it.key, k, &vals, RULES_EXT_POINTS_DIV);
        let raw = raw_of(k, v, &vals, it.key);
        out.extend(names.into_iter().zip(raw).map(|((n, d), r)| (n, r, d)));
    }
    out
}
