//! 詳細設定の出し方の表（`rules/edit/table.toml`）がカタログ・基本のプリセットと合うこと（GAME_RULES_EDIT §1.2）。
//! カタログに項目を足したセッションは、同じコミットで表に 1 行足す（D-175、Q3）。足し忘れると `the_table_matches_the_catalog` が落ちる
use mj_core::catalog::CATALOG;
use mj_core::rules::presets;
use mj_wasm::rules_edit::{ComboState, Shown, TABLE_TOML, Table};

fn problems_of(text: &str) -> Vec<String> {
    Table::parse(text).expect("parses").problems()
}

/// `text` の中の `from` を 1 か所だけ `to` にした表
fn edited(from: &str, to: &str) -> String {
    assert_eq!(
        TABLE_TOML.matches(from).count(),
        1,
        "{from:?} is not once in the table"
    );
    TABLE_TOML.replacen(from, to, 1)
}

fn has(p: &[String], needle: &str) -> bool {
    p.iter().any(|x| x.contains(needle))
}

#[test]
fn the_table_matches_the_catalog() {
    let p = Table::repo().problems();
    assert!(p.is_empty(), "rules/edit/table.toml:\n{}", p.join("\n"));
}

#[test]
fn the_tenhou_split_is_46_hidden_3_fixed_127_editable_and_yonma_hides_one_more() {
    let t = Table::repo();
    assert_eq!(t.hidden.len(), 46);
    let count = |base: &str, s: Shown| {
        CATALOG
            .iter()
            .filter(|i| {
                // 組の項目が動かすキーは、組の項目の状態で数える
                let shown = if t.combo_keys().any(|k| k == i.key) {
                    t.shown(base, "combo.no_furiten_riichi")
                } else {
                    t.shown(base, i.key)
                };
                shown == Some(s)
            })
            .count()
    };
    assert_eq!(count("tenhou-sanma", Shown::Hidden), 46);
    assert_eq!(count("tenhou-sanma", Shown::Fixed), 3);
    assert_eq!(count("tenhou-sanma", Shown::Editable), 127);
    // 四麻は払い・北抜きも固定（validate の 4 人の関係）
    // 萬子の混一色の役満（yaku.extra_yakuman）も出さない（三麻だけの決まり。オーナー 2026-12-28）
    assert_eq!(count("tenhou-yonma", Shown::Hidden), 47);
    assert_eq!(count("tenhou-yonma", Shown::Fixed), 5);
    assert_eq!(count("tenhou-yonma", Shown::Editable), 124);
    assert_eq!(
        t.shown("tenhou-yonma", "yaku.extra_yakuman"),
        Some(Shown::Hidden)
    );
    assert_eq!(
        t.shown("tenhou-sanma", "yaku.extra_yakuman"),
        Some(Shown::Editable)
    );
    // フィーバー三麻は入口を出さない（PLAN §2.1）
    assert!(!t.base["fever-sanma"].edit);
    assert_eq!(count("fever-sanma", Shown::Hidden), CATALOG.len());
    assert_eq!(t.shown("no-such-base", "table.length"), None);
}

#[test]
fn the_no_furiten_riichi_item_moves_two_keys() {
    let t = Table::repo();
    let c = &t.combo["no_furiten_riichi"];
    assert_eq!(c.title, "フリテンリーチ禁止");
    let keys: Vec<&str> = c.on.keys().map(String::as_str).collect();
    assert_eq!(
        keys,
        ["riichi.auto_win_after_riichi", "riichi.furiten_riichi"]
    );
    // 2 つのキーは表に直には出ない（組の項目だけで動かす）
    for k in keys {
        assert!(!t.items().any(|x| x == k), "{k}");
        assert_eq!(t.shown("tenhou-sanma", k), Some(Shown::Hidden));
    }
    assert_eq!(
        t.shown("tenhou-sanma", "combo.no_furiten_riichi"),
        Some(Shown::Editable)
    );
    // 天鳳は切（宣言できる・見送れる）、フィーバーは入
    let st = |r| t.combo_state("no_furiten_riichi", &r);
    assert_eq!(st(presets::tenhou_sanma_v1()), Some(ComboState::Off));
    assert_eq!(st(presets::tenhou_yonma()), Some(ComboState::Off));
    assert_eq!(st(presets::fever_sanma()), Some(ComboState::On));
    let half = presets::with(
        &presets::tenhou_sanma_v1(),
        "[riichi]\nfuriten_riichi = false",
    );
    assert_eq!(st(half), Some(ComboState::Mixed));
}

#[test]
fn a_catalog_key_missing_from_the_table_fails() {
    let p = problems_of(&edited("  \"pocchi.win_tile\",\n", ""));
    assert!(
        has(&p, "pocchi.win_tile is in CATALOG but not in the table"),
        "{p:?}"
    );
}

#[test]
fn a_key_not_in_the_catalog_fails() {
    let p = problems_of(&edited(
        "  \"pocchi.win_tile\",\n",
        "  \"pocchi.win_tile\",\n  \"pocchi.no_such_key\",\n",
    ));
    assert!(
        has(&p, "pocchi.no_such_key (hidden) is not in CATALOG"),
        "{p:?}"
    );
}

#[test]
fn a_key_in_two_places_fails() {
    // 出す項目にも出さない項目にも
    let p = problems_of(&edited(
        "  \"pocchi.win_tile\",\n",
        "  \"pocchi.win_tile\",\n  \"table.length\",\n",
    ));
    assert!(
        has(&p, "table.length is in more than one place: items, hidden"),
        "{p:?}"
    );
    // 組の項目のキーを直にも出す
    let p = problems_of(&edited(
        "  \"riichi.ankan_after_riichi\",\n",
        "  \"riichi.ankan_after_riichi\",\n  \"riichi.furiten_riichi\",\n",
    ));
    assert!(
        has(&p, "riichi.furiten_riichi is in more than one place"),
        "{p:?}"
    );
}

#[test]
fn a_combo_the_preset_does_not_match_fails() {
    // 切った形を天鳳の値からずらす：天鳳のプリセットは入にも切にもそろわない
    let p = problems_of(&edited(
        "off = { \"riichi.furiten_riichi\" = true, \"riichi.auto_win_after_riichi\" = false }",
        "off = { \"riichi.furiten_riichi\" = true, \"riichi.auto_win_after_riichi\" = true }",
    ));
    assert!(
        has(
            &p,
            "base.tenhou-sanma: the preset (tenhou-sanma-v1) is neither on nor off"
        ),
        "{p:?}"
    );
    assert!(
        has(
            &p,
            "base.tenhou-yonma: the preset (tenhou-yonma-v1) is neither on nor off"
        ),
        "{p:?}"
    );
    // 入と切でキーが違う
    let p = problems_of(&edited(
        "off = { \"riichi.furiten_riichi\" = true, \"riichi.auto_win_after_riichi\" = false }",
        "off = { \"riichi.furiten_riichi\" = true }",
    ));
    assert!(has(&p, "on and off have different keys"), "{p:?}");
    // 組の項目がどのまとまりにもない
    let p = problems_of(&edited("  \"combo.no_furiten_riichi\",\n", ""));
    assert!(
        has(&p, "[combo.no_furiten_riichi] is not in any group's items"),
        "{p:?}"
    );
}

#[test]
fn values_and_fixed_must_name_shown_items_and_real_values() {
    let sanma_values = "values = { \"points.tsumo_payment\" = [\"loss\", \"split\"], \"kita.tiles\" = [\"N\"], \"yaku.extra_yakuman\" = [\"manzu_honitsu\"] }";
    // 列挙にない値
    let p = problems_of(&edited(
        sanma_values,
        "values = { \"kita.tiles\" = [\"N\", \"X\"] }",
    ));
    assert!(
        has(&p, "base.tenhou-sanma.values kita.tiles has X"),
        "{p:?}"
    );
    // 列挙でない項目
    let p = problems_of(&edited(
        sanma_values,
        "values = { \"points.starting\" = [\"1\"] }",
    ));
    assert!(
        has(&p, "points.starting is not an enum or enum set"),
        "{p:?}"
    );
    // プリセットの値（ツモ損 loss）を出さない
    let p = problems_of(&edited(
        sanma_values,
        "values = { \"points.tsumo_payment\" = [\"split\"] }",
    ));
    assert!(
        has(
            &p,
            "the preset value of points.tsumo_payment is not in values"
        ),
        "{p:?}"
    );
    // 出さない項目を固定に
    let p = problems_of(&edited(
        "fixed = [\"table.num_players\", \"tiles.manzu\", \"table.tobi_single_kyoku\"]\n",
        "fixed = [\"table.num_players\", \"tiles.manzu\", \"table.tobi_single_kyoku\", \"fever.trigger_nuki\"]\n",
    ));
    assert!(
        has(
            &p,
            "base.tenhou-sanma.fixed fever.trigger_nuki is not a shown item"
        ),
        "{p:?}"
    );
    // 基本の hidden：出す項目でないキー・fixed と重なるキー
    let yonma_hidden = "hidden = [\"yaku.extra_yakuman\"]";
    let p = problems_of(&edited(yonma_hidden, "hidden = [\"fever.trigger_nuki\"]"));
    assert!(
        has(
            &p,
            "base.tenhou-yonma.hidden fever.trigger_nuki is not a shown item"
        ),
        "{p:?}"
    );
    let p = problems_of(&edited(yonma_hidden, "hidden = [\"kita.mode\"]"));
    assert!(
        has(
            &p,
            "base.tenhou-yonma.hidden kita.mode is also in fixed or values"
        ),
        "{p:?}"
    );
    // ない基本のプリセット
    let p = problems_of(&edited(
        "preset = \"tenhou-yonma-v1\"",
        "preset = \"tenhou-yonma-v9\"",
    ));
    assert!(
        has(
            &p,
            "base.tenhou-yonma.preset tenhou-yonma-v9 is not a preset"
        ),
        "{p:?}"
    );
}

#[test]
fn unknown_fields_in_the_table_are_refused() {
    assert!(Table::parse(&edited("version = 1\n", "version = 1\nextra = 2\n")).is_err());
    assert!(Table::parse(&edited("edit = false", "edit = false\nfoo = 1")).is_err());
}

/// 基本の並び（order）と基本設定の窓の項目（basic）：GAME_PROTOCOL §2 第29版
#[test]
fn order_and_basic_must_match_the_bases_and_the_catalog() {
    assert!(Table::repo().problems().is_empty());
    let order = "order = [\"tenhou-sanma\", \"fever-sanma\", \"tenhou-yonma\"]";
    for to in [
        "order = [\"tenhou-sanma\", \"fever-sanma\"]",
        "order = [\"tenhou-sanma\", \"fever-sanma\", \"tenhou-yonma\", \"tenhou-sanma\"]",
        "order = [\"tenhou-sanma\", \"fever-sanma\", \"no-such\"]",
    ] {
        let p = problems_of(&edited(order, to));
        assert!(has(&p, "must name every base once"), "{to}: {p:?}");
    }
    let basic = "basic = { \"table.length\" = [\"single\", \"hanchan\"] }";
    for (to, want) in [
        (
            "basic = { \"table.length\" = [\"single\", \"x\"] }",
            "base.tenhou-sanma.basic table.length has x",
        ),
        (
            "basic = { \"table.length\" = [\"single\"] }",
            "the preset value of table.length is not in basic",
        ),
        (
            "basic = { \"points.starting\" = [\"1\"] }",
            "base.tenhou-sanma.basic points.starting is not an enum item",
        ),
        (
            "basic = { \"fever.trigger_nuki\" = [\"N\"] }",
            "base.tenhou-sanma.basic fever.trigger_nuki is not an enum item",
        ),
        (
            "basic = { \"table.length\" = [] }",
            "base.tenhou-sanma.basic table.length is empty",
        ),
    ] {
        let p = problems_of(&edited(basic, to));
        assert!(has(&p, want), "{to}: {p:?}");
    }
}
