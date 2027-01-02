//! 詳細設定のルールを作る口（`rules_edit::Table::rules_full`・`edit`・`view`、GAME_RULES_EDIT §2・S1-b）。
//! - 項目どうしの関係は `Rules::validate` にあるものだけ（validate の言葉を全部 `RELATIONS` に持つ。Q8）
//! - つられて変わる項目は直して知らせ、直せない形・変えられない項目は断って何も変えない
//! - 学習したモデルは、詳細設定のルールを値で比べる（`check_manifest_rules` をそのまま、§3）
use mj_core::rules::{presets, rules_to_table};
use mj_wasm::game::{Length, Preset};
use mj_wasm::model::check_manifest_rules;
use mj_wasm::rules_edit::{Edits, Handling, RELATIONS, Table};
use serde_json::Value;

fn ed(pairs: &[(&str, toml::Value)]) -> Edits {
    pairs
        .iter()
        .map(|(k, v)| (k.to_string(), v.clone()))
        .collect()
}

fn int(x: i64) -> toml::Value {
    toml::Value::Integer(x)
}

fn b(x: bool) -> toml::Value {
    toml::Value::Boolean(x)
}

fn same_rules(a: &mj_core::rules::Rules, b: &mj_core::rules::Rules) -> bool {
    rules_to_table(a) == rules_to_table(b)
}

fn s(x: &str) -> toml::Value {
    toml::Value::String(x.into())
}

/// validate（`crates/mj-core/src/rules.rs` の `Rules::validate`）の `errs.push(キー, 言葉)` を、書いてある順に拾う。
/// キーが文字の並び（`&["a", "b"]`）なら関係の番号（`Violation::id()` の形）、値で替わるなら空
fn validate_pushes() -> Vec<(String, String)> {
    let src = include_str!("../../mj-core/src/rules.rs");
    let a = src
        .find("    pub fn validate(&self)")
        .expect("Rules::validate");
    let body = &src[a..a + src[a..]
        .find("Err(RulesError::Invalid(errs.0))")
        .expect("the end of validate")];
    let mut out = Vec::new();
    let mut rest = body;
    while let Some(i) = rest.find("errs.push(") {
        let t = &rest[i + "errs.push(".len()..];
        // 1 つ目の引数（キー）の終わりの , を、かっこの深さで探す
        let mut depth = 0i32;
        let end = t
            .char_indices()
            .find(|&(_, c)| {
                match c {
                    '(' | '[' | '{' => depth += 1,
                    ')' | ']' | '}' => depth -= 1,
                    ',' if depth == 0 => return true,
                    _ => {}
                }
                false
            })
            .expect("errs.push(keys, message)")
            .0;
        let keys_src = &t[..end];
        let lits: Vec<&str> = keys_src.split('"').skip(1).step_by(2).collect();
        let outside: String = keys_src.split('"').step_by(2).collect();
        let literal = keys_src.trim_start().starts_with("&[")
            && !lits.is_empty()
            && !outside.chars().any(|c| c.is_ascii_alphabetic());
        let id = if literal {
            let mut k = lits.clone();
            k.sort_unstable();
            k.dedup();
            k.join("+")
        } else {
            String::new()
        };
        let mut m = t[end + 1..].trim_start();
        if let Some(x) = m.strip_prefix("format!(") {
            m = x.trim_start();
        }
        let m = m.strip_prefix('"').expect("a message literal");
        out.push((
            id,
            m[..m.find('"').expect("the end of the literal")].to_string(),
        ));
        rest = &rest[i + 1..];
    }
    out
}

#[test]
fn every_validate_message_is_in_relations() {
    let got = validate_pushes();
    let want: Vec<(String, String)> = RELATIONS
        .iter()
        .map(|r| (r.keys.to_string(), r.message.to_string()))
        .collect();
    assert_eq!(
        got, want,
        "Rules::validate changed: add the relation (keys and message) to RELATIONS (rules_edit.rs) and decide how the detailed settings handle it"
    );
    // 数は書かない（RELATIONS と validate の言葉の一覧が同じことだけを確かめる。オーナー 2026-12-30）。空で通らないように
    assert!(!got.is_empty());
    let repaired: Vec<&str> = RELATIONS
        .iter()
        .filter(|r| r.handling == Handling::Repair)
        .map(|r| r.id)
        .collect();
    assert_eq!(repaired, ["R5", "R7", "R18", "R19", "R19", "R19", "R21"]);
}

/// mj-core の関係の番号（`Violation::id()`）ごとに、直し方が 1 つに決まる（オーナー 2026-12-28 の 5）
#[test]
fn each_violation_id_has_one_handling() {
    let mut by_id: std::collections::BTreeMap<&str, Vec<(Handling, &str)>> = Default::default();
    for r in RELATIONS.iter().filter(|r| !r.keys.is_empty()) {
        by_id
            .entry(r.keys)
            .or_default()
            .push((r.handling, r.message));
    }
    let shared: Vec<&str> = by_id
        .iter()
        .filter(|(_, v)| v.len() > 1)
        .map(|(k, _)| *k)
        .collect();
    // 同じ番号の確かめが 2 つ以上ある所（どれも直し方はそろえた）
    assert_eq!(
        shared,
        [
            "points.tsumo_payment+table.num_players",
            "tiles.copies",
            "tiles.manzu+tiles.red_fives.m",
            "tiles.set",
            "wall.layout+wall.rinshan_tiles",
        ]
    );
    // tiles.set だけは、1 つの番号の中で直し方が分かれる（Q-対戦-8 の答えの 2a：mj-core の番号は分けない）。牌の設定の
    // まとまりの部品か CSV から起きる行は Refuse、その前に断る行は NotReachable。どの行がどちらかは tiles_edit.rs の
    // tile_set_relations_match_what_the_tiles_group_can_reach が起こして確かめる
    for (id, v) in by_id.iter().filter(|(id, _)| **id != "tiles.set") {
        assert!(
            v.iter().all(|(h, _)| *h == v[0].0),
            "{id}: the handling is not one: {v:?}"
        );
    }
    assert!(
        by_id["tiles.set"]
            .iter()
            .all(|(h, _)| *h != Handling::Repair),
        "tiles.set is not repaired by Table::edit (using the tile settings repairs with tile_set_rows_of)"
    );
    // 値で替わる番号（キーが値で決まる 4 つ）は、言葉で突き合わせ、どれも詳細設定からは起きない
    let dynamic: Vec<&str> = RELATIONS
        .iter()
        .filter(|r| r.keys.is_empty())
        .map(|r| r.message)
        .collect();
    assert_eq!(dynamic.len(), 4, "{dynamic:?}");
    assert!(
        RELATIONS
            .iter()
            .filter(|r| r.keys.is_empty())
            .all(|r| r.handling == Handling::NotReachable)
    );
}

/// 本当の誤りの番号が、表の keys と同じ（作った形で 3 つ。番号の作り方が変わったら落ちる）
#[test]
fn real_violations_carry_the_ids_in_relations() {
    use mj_core::rules::RulesError;
    let t = Table::repo();
    let base = rules_to_table(&t.preset("tenhou-sanma").unwrap());
    for (k, v, want) in [
        (
            "wall.dead_wall",
            int(4),
            "wall.dead_wall+wall.dora_indicator_slots",
        ),
        ("calls.max_ron", int(3), "calls.max_ron+table.num_players"),
        ("tiles.red_fives.m", int(4), "tiles.manzu+tiles.red_fives.m"),
    ] {
        let mut tt = base.clone();
        mj_core::rules::set_key(&mut tt, k, v);
        let Err(RulesError::Invalid(e)) = mj_core::rules::rules_from_table(tt) else {
            panic!("{k}: not refused");
        };
        assert_eq!(e.len(), 1, "{e:?}");
        assert_eq!(e[0].id(), want);
        assert!(RELATIONS.iter().any(|r| {
            r.keys == want
                && e[0]
                    .message
                    .starts_with(r.message.split('{').next().unwrap())
        }));
    }
}

#[test]
fn no_edits_is_the_preset_and_length_matches_the_game() {
    let t = Table::repo();
    let same = |a: &mj_core::rules::Rules, b: &mj_core::rules::Rules| {
        rules_to_table(a) == rules_to_table(b)
    };
    assert!(same(
        &t.rules_full("tenhou-sanma", &Edits::new()).unwrap(),
        &presets::tenhou_sanma_v1()
    ));
    // 今の対局の形（プリセット × 長さ）と同じルール
    for (base, p) in [
        ("tenhou-sanma", Preset::Tenhou),
        ("tenhou-yonma", Preset::Yonma),
    ] {
        for (len, l) in [("single", Length::Single), ("hanchan", Length::Hanchan)] {
            let r = t
                .rules_full(base, &ed(&[("table.length", s(len))]))
                .unwrap();
            assert!(same(&r, &p.rules(l).unwrap()), "{base} {len}");
        }
    }
    assert!(same(
        &t.rules_full("fever-sanma", &Edits::new()).unwrap(),
        &presets::fever_sanma()
    ));
    // 東風戦も作れる（今の対局の形にはない、PLAN §2.2）
    let r = t
        .rules_full("tenhou-yonma", &ed(&[("table.length", s("tonpuu"))]))
        .unwrap();
    assert_eq!(
        rules_to_table(&r)["table"]["length"].as_str(),
        Some("tonpuu")
    );
}

#[test]
fn keys_the_table_does_not_allow_are_refused() {
    let t = Table::repo();
    let refused = |base: &str, e: Edits, needle: &str| {
        let r = t.rules_full(base, &e);
        assert!(
            r.as_ref().is_err_and(|m| m.contains(needle)),
            "{base} {e:?}: {:?}",
            r.err()
        );
    };
    refused(
        "tenhou-sanma",
        ed(&[("fever.trigger_sevens", b(true))]),
        "cannot be changed in tenhou-sanma",
    );
    refused("tenhou-sanma", ed(&[("tiles.manzu", s("all"))]), "(fixed)");
    // 四麻の萬子はフィーバーの形（フィ萬・バ萬）を出さない
    refused(
        "tenhou-yonma",
        ed(&[("tiles.manzu", s("ones_sevens_fi_ba"))]),
        "is not one of",
    );
    refused(
        "tenhou-sanma",
        ed(&[("table.no_such", b(true))]),
        "is not a rules key",
    );
    refused(
        "tenhou-sanma",
        ed(&[("points.tsumo_payment", s("standard"))]),
        "is not one of",
    );
    refused(
        "tenhou-sanma",
        ed(&[(
            "yaku.extra_yakuman",
            toml::Value::Array(vec![s("daisharin")]),
        )]),
        "is not one of",
    );
    refused(
        "tenhou-sanma",
        ed(&[("kita.tiles", toml::Value::Array(vec![]))]),
        "at least one tile",
    );
    refused(
        "fever-sanma",
        ed(&[("table.length", s("single"))]),
        "no detailed settings",
    );
    refused("no-such", Edits::new(), "is not a base");
    // フリテンリーチ禁止の 2 つのキーは、そろえてだけ変えられる
    refused(
        "tenhou-sanma",
        ed(&[("riichi.furiten_riichi", b(false))]),
        "are not set together",
    );
    let both = ed(&[
        ("riichi.furiten_riichi", b(false)),
        ("riichi.auto_win_after_riichi", b(true)),
    ]);
    assert!(t.rules_full("tenhou-sanma", &both).is_ok());
}

#[test]
fn the_combined_item_moves_both_keys_and_back() {
    let t = Table::repo();
    let on = t
        .edit(
            "tenhou-sanma",
            &Edits::new(),
            "combo.no_furiten_riichi",
            b(true),
        )
        .unwrap();
    assert_eq!(
        on.edits,
        ed(&[
            ("riichi.auto_win_after_riichi", b(true)),
            ("riichi.furiten_riichi", b(false))
        ])
    );
    assert!(on.fixed.is_empty());
    assert!(!on.rules.riichi.furiten_riichi && on.rules.riichi.auto_win_after_riichi);
    let off = t
        .edit(
            "tenhou-sanma",
            &on.edits,
            "combo.no_furiten_riichi",
            b(false),
        )
        .unwrap();
    assert!(off.edits.is_empty());
    // 中のキーを直には変えない
    let r = t.edit(
        "tenhou-sanma",
        &Edits::new(),
        "riichi.furiten_riichi",
        b(false),
    );
    assert!(r.is_err_and(|m| m.contains("combined item")));
    assert!(
        t.edit(
            "tenhou-sanma",
            &Edits::new(),
            "combo.no_furiten_riichi",
            int(1)
        )
        .is_err()
    );
}

#[test]
fn r18_the_dead_wall_and_the_indicator_slots_follow_each_other() {
    let t = Table::repo();
    // 天鳳三麻：王牌 14・表示牌の枠 5
    let a = t
        .edit("tenhou-sanma", &Edits::new(), "wall.dead_wall", int(8))
        .unwrap();
    assert_eq!(a.fixed.len(), 1);
    let f = &a.fixed[0];
    assert_eq!(
        (f.key.as_str(), &f.from, &f.to, f.because),
        ("wall.dora_indicator_slots", &int(5), &int(4), "R18")
    );
    assert_eq!(
        a.edits,
        ed(&[
            ("wall.dead_wall", int(8)),
            ("wall.dora_indicator_slots", int(4))
        ])
    );
    // 枠を戻すと王牌が増える
    let c = t
        .edit(
            "tenhou-sanma",
            &a.edits,
            "wall.dora_indicator_slots",
            int(5),
        )
        .unwrap();
    assert_eq!(c.fixed[0].key, "wall.dead_wall");
    assert_eq!(c.fixed[0].to, int(10));
    // 王牌 1 枚では枠を 1 にもできない：断る
    let r = t.edit("tenhou-sanma", &Edits::new(), "wall.dead_wall", int(1));
    assert!(
        r.is_err_and(|m| m.contains("wall.dead_wall must be >= 2 * wall.dora_indicator_slots"))
    );
    // 関係に当たらない変更は何も直さない
    let d = t
        .edit("tenhou-sanma", &Edits::new(), "wall.dead_wall", int(12))
        .unwrap();
    assert!(d.fixed.is_empty());
}

#[test]
fn r19_the_rinshan_column_follows_the_wall_layout() {
    let t = Table::repo();
    let fix =
        |e: &mj_wasm::rules_edit::Edited| -> Vec<(String, toml::Value, toml::Value, &'static str)> {
            e.fixed
                .iter()
                .map(|f| (f.key.clone(), f.from.clone(), f.to.clone(), f.because))
                .collect()
        };
    // fixed_rinshan にすると、嶺上牌の列を今の嶺上ツモの上限だけ用意する（三麻 8・四麻 4）
    for (base, max) in [("tenhou-sanma", 8), ("tenhou-yonma", 4)] {
        let a = t
            .edit(base, &Edits::new(), "wall.layout", s("fixed_rinshan"))
            .unwrap();
        assert_eq!(
            fix(&a),
            [("wall.rinshan_tiles".to_string(), int(0), int(max), "R19")],
            "{base}"
        );
        assert_eq!(a.rules.wall.rinshan_tiles, max as u8);
        // 戻すと 0 に戻り、edits は空
        let b = t
            .edit(base, &a.edits, "wall.layout", s("dead_wall_constant"))
            .unwrap();
        assert_eq!(
            fix(&b),
            [("wall.rinshan_tiles".to_string(), int(max), int(0), "R19")]
        );
        assert!(b.edits.is_empty(), "{base}: {:?}", b.edits);
    }
    let fr = t
        .edit(
            "tenhou-sanma",
            &Edits::new(),
            "wall.layout",
            s("fixed_rinshan"),
        )
        .unwrap()
        .edits;
    // 列を上限より少なくすると上限が下がる、上限を列より多くすると列が増える
    let c = t
        .edit("tenhou-sanma", &fr, "wall.rinshan_tiles", int(5))
        .unwrap();
    assert_eq!(
        fix(&c),
        [("wall.rinshan_max".to_string(), int(8), int(5), "R19")]
    );
    let d = t
        .edit("tenhou-sanma", &fr, "wall.rinshan_max", int(12))
        .unwrap();
    assert_eq!(
        fix(&d),
        [("wall.rinshan_tiles".to_string(), int(8), int(12), "R19")]
    );
    // fixed_rinshan で列を 0 にはできない：断る
    let r = t.edit("tenhou-sanma", &fr, "wall.rinshan_tiles", int(0));
    assert!(r.is_err_and(|m| m.contains("wall.rinshan_tiles must be >= 1")));
    // 王牌を残す形では列の項目を薄く出し、fixed_rinshan では出す
    let inactive = |edits: &Edits, key: &str| {
        let v = t.view("tenhou-sanma", edits).unwrap();
        v["groups"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|g| g["items"].as_array().unwrap().clone())
            .find(|i| i["key"] == key)
            .unwrap()
            .get("inactive")
            .cloned()
    };
    for k in [
        "wall.rinshan_tiles",
        "wall.kan_dora_column_drawn",
        "wall.haitei_on_last_rinshan",
    ] {
        assert_eq!(
            inactive(&Edits::new(), k),
            Some(Value::from("王牌を残す山の形では使いません")),
            "{k}"
        );
        assert_eq!(inactive(&fr, k), None, "{k}");
    }
    assert_eq!(inactive(&Edits::new(), "wall.layout"), None);
}

#[test]
fn r21_time_with_no_seconds_is_turned_off() {
    let t = Table::repo();
    // 両方 0 のまま入れるのは断る（値を作らない）
    let r = t.edit("tenhou-sanma", &Edits::new(), "time.enabled", b(true));
    assert!(r.is_err_and(|m| m.contains("time.per_action or time.reserve must be > 0")));
    // 先に 1 手の時間を決めてから入れる
    let a = t
        .edit(
            "tenhou-sanma",
            &Edits::new(),
            "time.per_action",
            toml::Value::Float(5.0),
        )
        .unwrap();
    let a = t
        .edit("tenhou-sanma", &a.edits, "time.enabled", b(true))
        .unwrap();
    assert!(a.fixed.is_empty() && a.rules.time.enabled);
    // 1 手の時間を 0 にすると（予備も 0）持ち時間を切る
    let z = t
        .edit(
            "tenhou-sanma",
            &a.edits,
            "time.per_action",
            toml::Value::Float(0.0),
        )
        .unwrap();
    assert_eq!(z.fixed.len(), 1);
    assert_eq!(
        (z.fixed[0].key.as_str(), z.fixed[0].because),
        ("time.enabled", "R21")
    );
    assert!(!z.rules.time.enabled);
    assert!(z.edits.is_empty());
}

#[test]
fn relations_that_cannot_be_repaired_are_refused_without_changes() {
    let t = Table::repo();
    let refused = |base: &str, key: &str, v: toml::Value, needle: &str| {
        let r = t.edit(base, &Edits::new(), key, v.clone());
        assert!(
            r.as_ref().is_err_and(|m| m.contains(needle)),
            "{base} {key}={v}: {:?}",
            r.err()
        );
    };
    let uma = |xs: &[i64]| toml::Value::Array(xs.iter().map(|x| int(*x)).collect());
    refused(
        "tenhou-sanma",
        "points.uma",
        uma(&[20000, 0, -10000]),
        "points.uma must sum to 0",
    );
    refused(
        "tenhou-sanma",
        "points.noten_penalty_total",
        int(1001),
        "must be divisible by 2",
    );
    refused(
        "tenhou-yonma",
        "points.noten_penalty_total",
        int(1000),
        "must be divisible by 3",
    );
    refused(
        "tenhou-sanma",
        "calls.max_ron",
        int(3),
        "calls.max_ron must be < num_players",
    );
    refused(
        "tenhou-sanma",
        "tiles.red_fives.m",
        int(1),
        "tiles.red_fives.m must be 0 when 5m is not used",
    );
    // 四麻では 5m の赤を入れられる
    assert!(
        t.edit("tenhou-yonma", &Edits::new(), "tiles.red_fives.m", int(2))
            .is_ok()
    );
    assert!(
        t.edit(
            "tenhou-sanma",
            &Edits::new(),
            "points.uma",
            uma(&[30000, 0, -30000])
        )
        .is_ok()
    );
}

#[test]
fn edits_round_trip_through_rules_full() {
    let t = Table::repo();
    let mut e = Edits::new();
    for (k, v) in [
        ("table.length", s("single")),
        ("points.starting", int(40000)),
        ("calls.kuitan", b(false)),
        ("combo.no_furiten_riichi", b(true)),
        (
            "yaku.extra_yakuman",
            toml::Value::Array(vec![s("manzu_honitsu")]),
        ),
        ("yakuman.kokushi_ron_on_ankan", b(true)),
        ("wall.dead_wall", int(8)),
    ] {
        let x = t.edit("tenhou-sanma", &e, k, v).unwrap();
        let again = t.rules_full("tenhou-sanma", &x.edits).unwrap();
        assert_eq!(rules_to_table(&again), rules_to_table(&x.rules), "{k}");
        assert_eq!(t.edits_of("tenhou-sanma", &again).unwrap(), x.edits);
        e = x.edits;
    }
    // 長さ・持ち点・喰いタン・2 つのキー・役満・国士・王牌と枠
    assert_eq!(e.len(), 9, "{e:?}");
}

/// 窓の項目のキー（並びは問わない）
fn window_keys(items: &[&Value]) -> std::collections::BTreeSet<String> {
    let keys: std::collections::BTreeSet<String> = items
        .iter()
        .map(|i| i["key"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(keys.len(), items.len(), "a key is twice in the window");
    keys
}

/// 出し方の一覧で、基本 `base` の出す・固定のキー。組の項目が動かすキーは、組の項目（combo.*）1 つにまとめる
fn shown_window(t: &Table, base: &str) -> std::collections::BTreeSet<String> {
    let lists = &t.shown_list()[base];
    let mut out = std::collections::BTreeSet::new();
    for k in lists[0].iter().chain(&lists[1]) {
        match t.combo.iter().find(|(_, c)| c.on.contains_key(k.as_str())) {
            Some((name, _)) => out.insert(format!("combo.{name}")),
            None => out.insert(k.clone()),
        };
    }
    out
}

#[test]
fn the_view_lists_every_shown_item_with_its_state() {
    let t = Table::repo();
    let v = t.view("tenhou-sanma", &Edits::new()).unwrap();
    let items: Vec<&Value> = v["groups"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|g| g["items"].as_array().unwrap())
        .collect();
    // 窓の項目は、出し方の一覧（rules/edit/shown.toml、表から作る）の出す・固定の項目と同じ（手で書いた数の代わり。DEV_SETUP §6.2.3）
    assert_eq!(window_keys(&items), shown_window(&t, "tenhou-sanma"));
    let item = |k: &str| *items.iter().find(|i| i["key"] == k).unwrap();
    assert_eq!(item("tiles.manzu")["state"], "fixed");
    assert_eq!(item("table.length")["state"], "editable");
    assert_eq!(item("table.length")["value"], "hanchan");
    let c = item("combo.no_furiten_riichi");
    assert_eq!(
        (c["title"].as_str(), &c["value"]),
        (Some("フリテンリーチ禁止"), &Value::Bool(false))
    );
    // 出す値だけ（ツモ損・折半。四麻の払いは出さない）
    let pay: Vec<&str> = item("points.tsumo_payment")["kind"]["values"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["value"].as_str().unwrap())
        .collect();
    assert_eq!(pay, ["loss", "split"]);
    // 祝儀なしでは祝儀の値を薄く出す（Q5）
    assert_eq!(
        item("chips.values.aka")["inactive"],
        "祝儀なしでは使いません"
    );
    assert!(item("chips.enabled").get("inactive").is_none());
    assert!(item("kita.mandatory").get("inactive").is_none());
    // 四麻は北抜きなし：北の項目を薄く出す
    let y = t.view("tenhou-yonma", &Edits::new()).unwrap();
    let ky: Vec<&Value> = y["groups"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|g| g["items"].as_array().unwrap())
        .collect();
    let k = |key: &str| *ky.iter().find(|i| i["key"] == key).unwrap();
    assert_eq!(k("kita.mandatory")["inactive"], "北抜きなしでは使いません");
    // 北抜きは四麻でも選べる（R15 はフィーバーが外した。オーナー 2026-12-30）
    assert_eq!(k("kita.mode")["state"], "editable");
    assert_eq!(k("tiles.manzu")["state"], "editable");
    // 萬子の混一色は三麻だけ：四麻の窓に出さず、変えるのも断る（オーナー 2026-12-28）
    assert_eq!(window_keys(&ky), shown_window(&t, "tenhou-yonma"));
    assert!(ky.iter().all(|i| i["key"] != "yaku.extra_yakuman"));
    assert_eq!(
        item("yaku.extra_yakuman")["kind"]["values"][0]["value"],
        "manzu_honitsu"
    );
    let mut e = Edits::new();
    e.insert(
        "yaku.extra_yakuman".into(),
        toml::Value::Array(vec!["manzu_honitsu".into()]),
    );
    assert!(t.rules_full("tenhou-yonma", &e).is_err());
    assert!(t.rules_full("tenhou-sanma", &e).is_ok());
    assert!(t.view("fever-sanma", &Edits::new()).is_err());
}

#[test]
fn models_are_checked_against_the_detailed_rules_by_value() {
    let t = Table::repo();
    let m = include_str!("../../../web/apps/replay/tests/model-manifest-ok.json");
    let check = |e: Edits| check_manifest_rules(m, &t.rules_full("tenhou-sanma", &e).unwrap());
    let single = ed(&[("table.length", s("single"))]);
    assert_eq!(
        check(single.clone())["ok"],
        true,
        "{}",
        check(single.clone())
    );
    // 打ち方に効く項目を変えると使えない
    let x = t
        .edit("tenhou-sanma", &single, "calls.kuitan", b(false))
        .unwrap();
    let c = check(x.edits.clone());
    assert_eq!(c["ok"], false);
    assert!(c["problems"].to_string().contains("calls.kuitan"), "{c}");
    // 元の値に戻すと使える（値で比べる。PLAN §2.3）
    let back = t
        .edit("tenhou-sanma", &x.edits, "calls.kuitan", b(true))
        .unwrap();
    assert_eq!(check(back.edits)["ok"], true);
    // 持ち時間は打ち方に効かない：使えるまま、notes に出る
    let tm = t
        .edit(
            "tenhou-sanma",
            &single,
            "time.per_action",
            toml::Value::Float(5.0),
        )
        .unwrap();
    let c = check(tm.edits);
    assert_eq!(c["ok"], true);
    assert!(c["notes"].to_string().contains("time.per_action"), "{c}");
}

/// 段 1 で固定していた四麻の萬子と北抜きを出す（R4・R15 はフィーバーが外した f4b47435。オーナー 2026-12-28・2026-12-30）
#[test]
fn yonma_can_take_terminals_only_manzu_and_kita() {
    let t = Table::repo();
    // 1m・9m だけの萬子にすると、赤 5m を 0 にして知らせる（R5 は直す：オーナー 2026-12-30）
    let m = t
        .edit(
            "tenhou-yonma",
            &Edits::new(),
            "tiles.manzu",
            s("terminals_only"),
        )
        .unwrap();
    let fixed: Vec<_> = m
        .fixed
        .iter()
        .map(|f| (f.key.as_str(), f.from.clone(), f.to.clone(), f.because))
        .collect();
    assert_eq!(fixed, [("tiles.red_fives.m", int(1), int(0), "R5")]);
    assert_eq!(
        m.edits,
        ed(&[
            ("tiles.manzu", s("terminals_only")),
            ("tiles.red_fives.m", int(0))
        ])
    );
    assert_eq!(
        m.fixed[0].text,
        "5m のない萬子なので、赤 5m を 0 枚にしました"
    );
    // 先に赤 5m を 0 にしていれば、直すものはない
    let no_red = t
        .edit("tenhou-yonma", &Edits::new(), "tiles.red_fives.m", int(0))
        .unwrap();
    let m0 = t
        .edit(
            "tenhou-yonma",
            &no_red.edits,
            "tiles.manzu",
            s("terminals_only"),
        )
        .unwrap();
    assert!(m0.fixed.is_empty(), "{:?}", m0.fixed);
    assert_eq!(m0.edits, m.edits);
    // 1m・9m だけのまま赤 5m を入れるのは断る（変えた側は直さない。validate の理由）
    let e = t
        .edit("tenhou-yonma", &m.edits, "tiles.red_fives.m", int(1))
        .unwrap_err();
    assert!(
        e.contains("tiles.red_fives.m must be 0 when 5m is not used"),
        "{e}"
    );
    // 萬子を全部に戻すと、赤 5m を基本の枚数（1）に戻して知らせ、基本と同じ＝変えていない扱い（PLAN §2.3）
    let back = t
        .edit("tenhou-yonma", &m.edits, "tiles.manzu", s("all"))
        .unwrap();
    let fixed: Vec<_> = back
        .fixed
        .iter()
        .map(|f| (f.key.as_str(), f.from.clone(), f.to.clone(), f.because))
        .collect();
    assert_eq!(fixed, [("tiles.red_fives.m", int(0), int(1), "R5")]);
    assert_eq!(
        back.fixed[0].text,
        "萬子を全部に戻したので、赤 5m を基本の枚数（1 枚）に戻しました"
    );
    assert!(back.edits.is_empty(), "{:?}", back.edits);
    // K1：北抜きを入れると、嶺上ツモの上限が 4 から 4 ＋ 北 4 枚 ＝ 8 に上がり、知らせる
    let k = t
        .edit("tenhou-yonma", &Edits::new(), "kita.mode", s("nukidora"))
        .unwrap();
    let fixed: Vec<_> = k
        .fixed
        .iter()
        .map(|f| (f.key.as_str(), f.from.clone(), f.to.clone(), f.because))
        .collect();
    assert_eq!(fixed, [("wall.rinshan_max", int(4), int(8), "K1")]);
    assert_eq!(
        k.edits,
        ed(&[("kita.mode", s("nukidora")), ("wall.rinshan_max", int(8))])
    );
    assert_eq!(
        k.fixed[0].text,
        "北抜きを入れたので、嶺上ツモの上限を 4 ＋ 抜ける牌の枚数にしました"
    );
    // 北の項目は薄く出さなくなる
    let v = t.view("tenhou-yonma", &k.edits).unwrap();
    let mandatory = v["groups"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|g| g["items"].as_array().unwrap())
        .find(|i| i["key"] == "kita.mandatory")
        .unwrap()
        .clone();
    assert!(mandatory.get("inactive").is_none());
    // 北抜きを外すと上限を 8 から 4 に戻して知らせ、基本と同じ＝変えていない扱い（オーナー 2026-12-30、PLAN §2.3）
    let off = t
        .edit("tenhou-yonma", &k.edits, "kita.mode", s("none"))
        .unwrap();
    let fixed: Vec<_> = off
        .fixed
        .iter()
        .map(|f| (f.key.as_str(), f.from.clone(), f.to.clone(), f.because))
        .collect();
    assert_eq!(fixed, [("wall.rinshan_max", int(8), int(4), "K1")]);
    assert_eq!(
        off.fixed[0].text,
        "北抜きを外したので、嶺上ツモの上限を 4 に戻しました"
    );
    assert!(off.edits.is_empty(), "{:?}", off.edits);
    assert!(same_rules(&off.rules, &t.preset("tenhou-yonma").unwrap()));
    // 人が上限を別の値（10）にしていたら、外しても変えない
    let k_ten = t
        .edit("tenhou-yonma", &k.edits, "wall.rinshan_max", int(10))
        .unwrap();
    let off10 = t
        .edit("tenhou-yonma", &k_ten.edits, "kita.mode", s("none"))
        .unwrap();
    assert!(off10.fixed.is_empty(), "{:?}", off10.fixed);
    // 上限がもう 8 以上なら直さない（天鳳三麻は 8 のまま。四麻で先に 10 にした時も 10 のまま）
    let ten = t
        .edit("tenhou-yonma", &Edits::new(), "wall.rinshan_max", int(10))
        .unwrap();
    let k10 = t
        .edit("tenhou-yonma", &ten.edits, "kita.mode", s("nukidora"))
        .unwrap();
    assert!(k10.fixed.is_empty(), "{:?}", k10.fixed);
    // 天鳳三麻（北抜きあり・上限 8 が基本）：外すと 4、入れ直すと 8 で、基本と同じに戻る
    let sanma_off = t
        .edit("tenhou-sanma", &Edits::new(), "kita.mode", s("none"))
        .unwrap();
    let fixed: Vec<_> = sanma_off
        .fixed
        .iter()
        .map(|f| (f.key.as_str(), f.to.clone(), f.because))
        .collect();
    assert_eq!(fixed, [("wall.rinshan_max", int(4), "K1")]);
    let sanma_on = t
        .edit("tenhou-sanma", &sanma_off.edits, "kita.mode", s("nukidora"))
        .unwrap();
    let fixed: Vec<_> = sanma_on
        .fixed
        .iter()
        .map(|f| (f.key.as_str(), f.to.clone(), f.because))
        .collect();
    assert_eq!(fixed, [("wall.rinshan_max", int(8), "K1")]);
    assert!(sanma_on.edits.is_empty(), "{:?}", sanma_on.edits);
    // 嶺上牌を別の列に持つ形では、上がった上限に合わせて列の枚数も上げる（R19 で上限を戻さない）
    let layout = t
        .edit(
            "tenhou-yonma",
            &Edits::new(),
            "wall.layout",
            s("fixed_rinshan"),
        )
        .unwrap();
    assert_eq!(
        rules_to_table(&layout.rules)["wall"]["rinshan_tiles"].as_integer(),
        Some(4)
    );
    let both = t
        .edit("tenhou-yonma", &layout.edits, "kita.mode", s("nukidora"))
        .unwrap();
    let fixed: Vec<_> = both
        .fixed
        .iter()
        .map(|f| (f.key.as_str(), f.to.clone(), f.because))
        .collect();
    assert_eq!(
        fixed,
        [
            ("wall.rinshan_max", int(8), "K1"),
            ("wall.rinshan_tiles", int(8), "R19")
        ]
    );
    // 外すと、上限も列の枚数も 4 に戻り、山の形を変えただけの値と同じ
    let both_off = t
        .edit("tenhou-yonma", &both.edits, "kita.mode", s("none"))
        .unwrap();
    let fixed: Vec<_> = both_off
        .fixed
        .iter()
        .map(|f| (f.key.as_str(), f.to.clone(), f.because))
        .collect();
    assert_eq!(
        fixed,
        [
            ("wall.rinshan_max", int(4), "K1"),
            ("wall.rinshan_tiles", int(4), "R19")
        ]
    );
    assert_eq!(both_off.edits, layout.edits);
    // 北抜きの四麻も 1m・9m の四麻も、全部の値の形が validate を通る（自己対戦は the_variants_cover_every_editable_item）
    let mut e = k.edits.clone();
    e.extend(m.edits.clone());
    assert!(t.rules_full("tenhou-yonma", &e).is_ok());
}

/// 直した知らせの言葉は、直した向きごとに 1 つ（オーナー 2026-12-30）：かっこを 2 重にしない・空にしない。
/// 全部の向きを作って、言葉を突き合わせる
#[test]
fn every_repair_says_which_way_it_went() {
    let t = Table::repo();
    let y = "tenhou-yonma";
    let none = Edits::new();
    let go = |e: &Edits, k: &str, v: toml::Value| t.edit(y, e, k, v).unwrap();
    let layout = go(&none, "wall.layout", s("fixed_rinshan"));
    let kita = go(&layout.edits, "kita.mode", s("nukidora"));
    let per = go(&none, "time.per_action", toml::Value::Float(5.0));
    let time = go(&per.edits, "time.enabled", toml::Value::Boolean(true));
    let dead8 = go(&none, "wall.dead_wall", int(8));
    let cases: Vec<(mj_wasm::rules_edit::Edited, &str, &str)> = vec![
        (
            go(&none, "wall.dead_wall", int(4)),
            "wall.dora_indicator_slots",
            "王牌を減らしたので、ドラ表示牌の枠を王牌の半分にしました",
        ),
        (
            go(&dead8.edits, "wall.dora_indicator_slots", int(5)),
            "wall.dead_wall",
            "ドラ表示牌の枠を増やしたので、王牌を枠の 2 倍にしました",
        ),
        (
            go(&layout.edits, "wall.layout", s("dead_wall_constant")),
            "wall.rinshan_tiles",
            "嶺上牌を別の列に持つ山の形でなくなったので、嶺上牌の列を 0 枚にしました",
        ),
        (
            layout.clone(),
            "wall.rinshan_tiles",
            "嶺上牌を別の列に持つ山の形にしたので、嶺上牌の列を嶺上ツモの上限と同じ枚数にしました",
        ),
        (
            go(&layout.edits, "wall.rinshan_max", int(6)),
            "wall.rinshan_tiles",
            "嶺上ツモの上限を上げたので、嶺上牌の列も同じ枚数にしました",
        ),
        (
            go(&layout.edits, "wall.rinshan_tiles", int(2)),
            "wall.rinshan_max",
            "嶺上牌の列を減らしたので、嶺上ツモの上限を列の枚数にしました",
        ),
        (
            go(&kita.edits, "kita.mode", s("none")),
            "wall.rinshan_tiles",
            "嶺上ツモの上限を戻したので、嶺上牌の列も同じ枚数に戻しました",
        ),
        (
            go(&time.edits, "time.per_action", toml::Value::Float(0.0)),
            "time.enabled",
            "1 手の時間も予備の時間も 0 なので、持ち時間をなしにしました",
        ),
    ];
    for (e, key, want) in &cases {
        let f = e
            .fixed
            .iter()
            .find(|f| f.key == *key)
            .unwrap_or_else(|| panic!("{key} not fixed: {:?}", e.fixed));
        assert_eq!(f.text, *want, "{key}");
    }
    let all: Vec<String> = cases
        .iter()
        .flat_map(|(e, _, _)| e.fixed.iter().map(|f| f.text.clone()))
        .chain(kita.fixed.iter().map(|f| f.text.clone()))
        .collect();
    for text in &all {
        assert!(!text.is_empty());
        let depth = text.chars().fold((0i32, 0i32), |(d, m), c| match c {
            '（' | '(' => (d + 1, m.max(d + 1)),
            '）' | ')' => (d - 1, m),
            _ => (d, m),
        });
        assert!(depth.1 <= 1, "two levels of brackets: {text}");
    }
}
