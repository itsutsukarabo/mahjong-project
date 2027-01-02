//! 詳細設定の出し方の表（`rules/edit/table.toml`）がカタログ・基本のプリセットと合うこと（GAME_RULES_EDIT §1.2）。
//! カタログに項目を足したセッションは、同じコミットで表に 1 行足す（D-175、Q3）。足し忘れると `the_table_matches_the_catalog` が落ちる
use mj_core::catalog::CATALOG;
use mj_core::rules::presets;
use mj_wasm::rules_edit::{ComboState, SHOWN_NAMES, Shown, TABLE_TOML, Table};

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

/// 基本ごとの出し方の一覧（`rules/edit/shown.toml`、生成物）の場所
fn shown_path() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../rules/edit/shown.toml")
}

/// 一覧の文 `file` と表 `t` の違い（「基本 キー：一覧の状態 → 表の状態」）。同じなら空
fn shown_moves(file: &str, t: &Table) -> Vec<String> {
    let parsed: toml::Table = match toml::from_str(file) {
        Ok(x) => x,
        Err(e) => return vec![format!("shown.toml does not parse: {e}")],
    };
    let state_of = |lists: &[Vec<String>; 3]| -> std::collections::BTreeMap<String, &'static str> {
        SHOWN_NAMES
            .iter()
            .zip(lists)
            .flat_map(|(n, keys)| keys.iter().map(move |k| (k.clone(), *n)))
            .collect()
    };
    let mut out = Vec::new();
    let now = t.shown_list();
    for (base, lists) in &now {
        let Some(b) = parsed.get(base).and_then(|v| v.as_table()) else {
            out.push(format!("{base}: not in shown.toml"));
            continue;
        };
        let was: [Vec<String>; 3] = SHOWN_NAMES.map(|n| {
            b.get(n)
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default()
        });
        let (was, is) = (state_of(&was), state_of(lists));
        for (k, s) in &is {
            match was.get(k) {
                Some(w) if w == s => {}
                Some(w) => out.push(format!("{base} {k}: {w} → {s}")),
                None => out.push(format!("{base} {k}: (none) → {s}")),
            }
        }
        for (k, w) in &was {
            if !is.contains_key(k) {
                out.push(format!("{base} {k}: {w} → (not in the catalog)"));
            }
        }
    }
    for base in parsed.keys().filter(|b| !now.contains_key(*b)) {
        out.push(format!("{base}: in shown.toml but not a base of the table"));
    }
    out
}

/// 手で書いた数（46・3・128・125 など）の代わり：基本ごとの出し方を一覧のファイルと比べる（DEV_SETUP §6.2.3、オーナー 2026-12-30）。
/// 表に行を足した時だけ `MJ_RULES_SHOWN_WRITE=1` で作り直す。落ちた時は、作り直す前に、動いたキーがなぜ動いたかを読む
#[test]
fn the_shown_list_file_matches_the_table() {
    let t = Table::repo();
    if std::env::var("MJ_RULES_SHOWN_WRITE").as_deref() == Ok("1") {
        std::fs::write(shown_path(), t.shown_toml()).expect("writes rules/edit/shown.toml");
        eprintln!("wrote {}", shown_path().display());
        return;
    }
    let file = std::fs::read_to_string(shown_path())
        .expect("rules/edit/shown.toml is there")
        .replace("\r\n", "\n");
    let moves = shown_moves(&file, &t);
    assert!(
        moves.is_empty(),
        "基本ごとの出し方が rules/edit/shown.toml と違う（{} か所）:\n{}\n\n表に行を足したのなら、理由を確かめてから作り直す：MJ_RULES_SHOWN_WRITE=1 cargo test -p mj-wasm --test rules_edit_table\n表に行を足していないのに動いたのなら、作り直さずに、なぜ動いたかを調べる（DEV_SETUP §6.2.3）",
        moves.len(),
        moves.join("\n")
    );
    assert_eq!(
        file,
        t.shown_toml(),
        "rules/edit/shown.toml の書き方だけが違う（中身は同じ）。作り直す：MJ_RULES_SHOWN_WRITE=1 cargo test -p mj-wasm --test rules_edit_table"
    );
}

#[test]
fn a_key_that_moved_is_named_with_where_it_was_and_where_it_is() {
    let file = t_file();
    // 天鳳の基本で出していた 1 項目を、どの基本でも出さない側に移した表
    let moved = edited("hidden = [\n", "hidden = [\n  \"table.length\",\n");
    let moved = Table::parse(&moved).expect("parses");
    let m = shown_moves(&file, &moved);
    assert!(
        m.contains(&"tenhou-sanma table.length: editable → hidden".to_string()),
        "{m:?}"
    );
    assert!(
        m.contains(&"tenhou-yonma table.length: editable → hidden".to_string()),
        "{m:?}"
    );
    assert_eq!(m.len(), 2, "{m:?}");
    // 一覧から 1 行消した時も、そのキーの名前が出る（ファイルの最初の table.length はフィーバー三麻の hidden。基本は名前の順）
    let short = file.replacen("  \"table.length\",\n", "", 1);
    assert_eq!(
        shown_moves(&short, &Table::repo()),
        ["fever-sanma table.length: (none) → hidden"]
    );
    assert!(shown_moves(&file, &Table::repo()).is_empty());
}

fn t_file() -> String {
    std::fs::read_to_string(shown_path())
        .expect("rules/edit/shown.toml is there")
        .replace("\r\n", "\n")
}

#[test]
fn the_split_keeps_its_known_points() {
    let t = Table::repo();
    // どの基本でも出さない項目は、どの基本でも出さない
    for base in t.base.keys() {
        for k in &t.hidden {
            assert_eq!(t.shown(base, k), Some(Shown::Hidden), "{base} {k}");
        }
    }
    // 萬子の混一色の役満（yaku.extra_yakuman）は四麻に出さない（三麻だけの決まり。オーナー 2026-12-28）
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
    assert!(t.shown_list()["fever-sanma"][..2].iter().all(Vec::is_empty));
    assert_eq!(t.shown_list()["fever-sanma"][2].len(), CATALOG.len());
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
    let p = problems_of(&edited(yonma_hidden, "hidden = [\"points.tsumo_payment\"]"));
    assert!(
        has(
            &p,
            "base.tenhou-yonma.hidden points.tsumo_payment is also in fixed or values"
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

/// パネルの短い言葉（表の `[short]`、オーナー 2026-12-30）：カタログにある項目と値、12 字以下、同じ項目の中で重ならない。
/// どこかの基本で出す項目の、今の文が 12 字を超える値には、どれも短い言葉がある（足し忘れると落ちる）
#[test]
fn the_short_words_fit_the_panel() {
    use mj_core::catalog::{Kind, item};
    let t = Table::repo();
    let values = |k: Kind| -> Vec<(String, String)> {
        match k {
            Kind::Bool { on, off } => vec![
                ("true".into(), on.to_string()),
                ("false".into(), off.to_string()),
            ],
            Kind::Enum(v) | Kind::EnumSet(v) => v
                .iter()
                .map(|(a, b)| (a.to_string(), b.to_string()))
                .collect(),
            _ => vec![],
        }
    };
    let mut bad = Vec::new();
    for (key, words) in &t.short {
        let Some(i) = item(key) else {
            bad.push(format!("{key}: not a catalog key"));
            continue;
        };
        let vs = values(i.kind);
        let mut seen = std::collections::BTreeSet::new();
        for (v, w) in words {
            if !vs.iter().any(|(x, _)| x == v) {
                bad.push(format!("{key} {v}: not a value"));
            }
            if w.chars().count() > 12 {
                bad.push(format!("{key} {v}: {w} is longer than 12"));
            }
            if !seen.insert(w) {
                bad.push(format!("{key}: {w} twice"));
            }
        }
    }
    let mut missing = 0;
    for key in t.items().filter(|k| !k.starts_with("combo.")) {
        for (v, text) in values(item(key).unwrap().kind) {
            // どこかの基本で出す項目の、その基本で出す値（表の values）
            let offered = t.order.iter().any(|b| {
                t.shown(b, key).is_some_and(|s| s != Shown::Hidden)
                    && t.base[b].values.get(key).is_none_or(|o| o.contains(&v))
            });
            if offered
                && text.chars().count() > 12
                && t.short.get(key).and_then(|m| m.get(&v)).is_none()
            {
                missing += 1;
                bad.push(format!("{key} {v}: no short word for {text}"));
            }
        }
    }
    assert!(bad.is_empty(), "{bad:#?}");
    assert_eq!(missing, 0);
    // 決まった 157 個（88 項目）と、鳴いた手の祝儀の false の 1 つ（Q-フィーバー-5、オーナー 2026-12-31）。オーナーが直した 4 つ。
    // 新しいアリスの 3 項目 × 2 つ（チューリップ・アリス。Q-対戦-16 の答えの 3、2027-01-02）
    assert_eq!(t.short.len(), 91);
    assert_eq!(t.short.values().map(|m| m.len()).sum::<usize>(), 164);
    let w = |k: &str, v: &str| t.short[k][v].as_str();
    assert_eq!(w("points.tsumo_payment", "split"), "北家の分を等分");
    assert_eq!(
        w("calls.multi_ron_deposit", "split"),
        "本場は各自・供託は等分"
    );
    assert_eq!(w("draws.keishiki_tenpai", "any"), "役なし・4枚使いも可");
    assert_eq!(
        w("chips.values.aka_when_open", "true"),
        "全部付く（鳴き祝儀）"
    );
    assert_eq!(
        w("chips.values.aka_when_open", "false"),
        "役満だけ（門前祝儀）"
    );
    assert_eq!(
        w("draws.keishiki_tenpai", "yaku_required"),
        "役が要る（4枚使い不可）"
    );
}

/// 通算成績のタブの短い名前（S1-h の B1）：詳細設定のある基本には必ずあり、重ならない。view にも出る
#[test]
fn every_editable_base_has_a_tab_name() {
    let t = Table::repo();
    let mut seen = std::collections::BTreeSet::new();
    for (name, b) in &t.base {
        if b.edit {
            assert!(!b.tab.is_empty(), "{name} has no tab name");
            assert!(seen.insert(b.tab.clone()), "{name}: {} twice", b.tab);
            let v = t.view(name, &Default::default()).unwrap();
            assert_eq!(v["tab"], b.tab.as_str());
        }
    }
    assert_eq!(t.base["tenhou-sanma"].tab, "3麻");
    assert_eq!(t.base["tenhou-yonma"].tab, "4麻");
}
