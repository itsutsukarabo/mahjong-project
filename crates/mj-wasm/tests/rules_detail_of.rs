//! 移る間の古い形（名前・長さ・持ち時間）を `{base, edits}` に直す（GAME_PROTOCOL 第29版、S1-f）。
//! 友人戦の部屋のファイル（`MJ_GS_ROOMS`）と古い `set_rules` が使う。プリセットと同じ値は `edits` に入れない

use mj_wasm::game::detail_of;
use mj_wasm::rules_edit::{Table, edits_json};
use serde_json::json;

const ONLINE: &str = r#"{"enabled":true,"per_action":3.0,"reserve":20.0}"#;

#[test]
fn the_old_forms_of_the_online_rooms_become_base_and_edits() {
    for (rules, length, time, want) in [
        (
            "tenhou-sanma",
            "single",
            Some(ONLINE),
            json!({"table.length": "single", "time.enabled": true, "time.per_action": 3.0, "time.reserve": 20.0}),
        ),
        (
            "tenhou-sanma",
            "hanchan",
            Some(r#"{"enabled":true,"per_action":5,"reserve":0}"#),
            json!({"time.enabled": true, "time.per_action": 5.0}),
        ),
        (
            "tenhou-yonma",
            "hanchan",
            Some(ONLINE),
            json!({"time.enabled": true, "time.per_action": 3.0, "time.reserve": 20.0}),
        ),
        // フィーバー三麻の持ち時間はプリセットのまま（3.0 ＋ 20.0）なので、何も変えていない
        ("fever-sanma", "single", Some(ONLINE), json!({})),
        // 持ち時間を省けばルールのまま
        ("tenhou-sanma", "hanchan", None, json!({})),
    ] {
        let (base, edits) = detail_of(rules, length, time).unwrap();
        assert_eq!(base, rules);
        assert_eq!(edits_json(&edits), want, "{rules} {length} {time:?}");
        // 直した形のルールは、名前の形のルールと同じ
        let t = Table::repo();
        let full = t.rules_full(&base, &edits).unwrap();
        assert_eq!(full.table.length.as_str(), length);
    }
}

#[test]
fn forms_that_cannot_be_written_are_refused() {
    // フィーバー三麻には詳細設定がない（持ち時間も変えない：PLAN §2.1）ので、プリセットと違う持ち時間は {base, edits} に書けない
    let e = detail_of(
        "fever-sanma",
        "single",
        Some(r#"{"enabled":true,"per_action":5,"reserve":20}"#),
    )
    .unwrap_err();
    assert_eq!(e, "fever-sanma has no detailed settings");
    assert!(detail_of("no-such", "single", None).is_err());
    assert!(detail_of("tenhou-sanma", "nanpuu", None).is_err());
    assert!(
        detail_of(
            "tenhou-sanma",
            "single",
            Some(r#"{"enabled":true,"per_action":0,"reserve":0}"#)
        )
        .is_err()
    );
}
