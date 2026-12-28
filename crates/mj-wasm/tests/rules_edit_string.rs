//! ルールの文字列の中身（GAME_RULES_EDIT §5、S1-e）：`{v: 1, base: 凍結の版の名前, edits}` の書き出しと取り込み。
//! 往復で同じルールになる・プリセットと同じ値は落とす・1 つでも間違いがあれば何も返さず理由を 1 つ

use mj_wasm::rules_edit::{Edits, Table, edits_from_json};
use serde_json::{Value, json};

fn edits(v: Value) -> Edits {
    edits_from_json(&v.to_string()).unwrap()
}

#[test]
fn round_trip_gives_the_same_rules() {
    let t = Table::repo();
    for (base, e) in [
        (
            "tenhou-sanma",
            json!({"table.length": "tonpuu", "points.starting": 40000, "chips.enabled": true, "time.enabled": true, "time.per_action": 5.0}),
        ),
        ("tenhou-sanma", json!({})),
        ("tenhou-yonma", json!({"table.length": "single"})),
        ("fever-sanma", json!({})),
    ] {
        let s = t.string_json(base, &edits(e.clone())).unwrap();
        assert_eq!(s["v"], 1);
        let (b, got) = t.read_string_json(&s.to_string()).unwrap();
        assert_eq!(b, base);
        assert_eq!(
            t.rules_full(&b, &got).unwrap(),
            t.rules_full(base, &edits(e)).unwrap(),
            "{base}"
        );
    }
    // base は凍結の版の名前（基本の名前ではない）
    let s = t.string_json("tenhou-sanma", &Edits::new()).unwrap();
    assert_eq!(s, json!({"v": 1, "base": "tenhou-sanma-v1", "edits": {}}));
    assert_eq!(
        t.string_json("tenhou-yonma", &Edits::new()).unwrap()["base"],
        "tenhou-yonma-v1"
    );
}

#[test]
fn values_equal_to_the_preset_are_dropped() {
    let t = Table::repo();
    // プリセットの半荘・25000 点ではない値だけが残る（値で比べる）
    let preset = t.preset("tenhou-sanma").unwrap();
    let same = json!({"table.length": preset.table.length.as_str(), "chips.enabled": false, "points.starting": 40000});
    let s = t.string_json("tenhou-sanma", &edits(same.clone())).unwrap();
    assert_eq!(s["edits"], json!({"points.starting": 40000}));
    let text = json!({"v": 1, "base": "tenhou-sanma-v1", "edits": same}).to_string();
    let (_, got) = t.read_string_json(&text).unwrap();
    assert_eq!(got, edits(json!({"points.starting": 40000})));
}

#[test]
fn broken_strings_change_nothing_and_give_one_reason() {
    let t = Table::repo();
    for (text, why) in [
        (
            "not json".to_string(),
            "読めません（途中で切れているかもしれません）",
        ),
        (r#"{"v": 1, "base": "tenhou-sa"#.to_string(), "読めません"),
        (json!([1, 2]).to_string(), "読めません"),
        (
            json!({"base": "tenhou-sanma-v1", "edits": {}}).to_string(),
            "読めません",
        ),
        (
            json!({"v": 2, "base": "tenhou-sanma-v1", "edits": {}}).to_string(),
            "この形の文字列（版 2）は読めません",
        ),
        (
            json!({"v": 1, "base": "tenhou-sanma-v9", "edits": {}}).to_string(),
            "この版のルール（tenhou-sanma-v9）はありません",
        ),
        (
            json!({"v": 1, "base": "tenhou-sanma", "edits": {}}).to_string(),
            "この版のルール（tenhou-sanma）はありません",
        ),
        (
            json!({"v": 1, "base": "tenhou-sanma-v1", "edits": {}, "tiles": {}}).to_string(),
            "知らない欄です：tiles",
        ),
        // 新しい版で足した項目を古い画面で読んだ：断る（黙って捨てると別のルールで打つ）
        (
            json!({"v": 1, "base": "tenhou-sanma-v1", "edits": {"calls.no_such_key": true}})
                .to_string(),
            "知らない項目です：calls.no_such_key",
        ),
        (
            json!({"v": 1, "base": "tenhou-sanma-v1", "edits": {"calls.max_ron": 3}}).to_string(),
            "次の項目の値が正しくありません：invalid rules: calls.max_ron must be < num_players",
        ),
        (
            json!({"v": 1, "base": "tenhou-sanma-v1", "edits": {"tiles.manzu": "all"}}).to_string(),
            "次の項目の値が正しくありません：tiles.manzu cannot be changed",
        ),
        (
            json!({"v": 1, "base": "fever-sanma", "edits": {"table.length": "hanchan"}})
                .to_string(),
            "次の項目の値が正しくありません：fever-sanma has no detailed settings",
        ),
    ] {
        let e = t.read_string_json(&text).unwrap_err();
        assert!(e.contains(why), "{text}: {e}");
    }
}
