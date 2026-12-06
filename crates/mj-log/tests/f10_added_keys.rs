//! 段 F1-0（2026-12-07）：牌譜の形式 0.6 の後に足したルールのキー（`mj_core::rules::ADDED_KEYS`）の書き方・読み方（LOG_FORMAT §4.3）

use mj_core::rules::{ADDED_KEYS, Rules, presets};
use mj_log::write::rules_json;

#[test]
fn added_keys_default_to_legacy_values() {
    // 足したキーのない牌譜（形式 0.6 まで）の rules を読むと、足す前の動作の値になる（serde の既定値と ADDED_KEYS が同じ）
    for r in [
        presets::tenhou_sanma(),
        presets::mjsoul_sanma(),
        presets::test_yonma(),
    ] {
        let mut v = serde_json::to_value(&r).unwrap();
        for (key, legacy) in ADDED_KEYS {
            let (sec, name) = key.split_once('.').unwrap();
            assert_eq!(
                v[sec][name],
                serde_json::from_str::<serde_json::Value>(legacy).unwrap(),
                "{key}: presets use the legacy value"
            );
            v[sec].as_object_mut().unwrap().remove(name);
        }
        let back: Rules = serde_json::from_value(v).unwrap();
        assert_eq!(back, r);
    }
}

#[test]
fn log_rules_omit_added_keys_only_at_legacy_values() {
    // 足す前の動作の値なら書かない（足す前の牌譜と同じ）。違う値なら書く。どちらも読み直すと同じ Rules。ほかのキーの順番は変えない
    let r = presets::tenhou_sanma();
    let v = rules_json(&r);
    let mut full = serde_json::to_value(&r).unwrap();
    for (key, _) in ADDED_KEYS {
        let (sec, name) = key.split_once('.').unwrap();
        assert!(v[sec].get(name).is_none(), "{key} omitted");
        full[sec].as_object_mut().unwrap().shift_remove(name);
    }
    assert_eq!(
        serde_json::to_string(&v).unwrap(),
        serde_json::to_string(&full).unwrap(),
        "same bytes and order as before the keys were added"
    );
    assert_eq!(serde_json::from_value::<Rules>(v).unwrap(), r);
    let r2 = presets::with(
        &r,
        "[kita]\non_haitei = true\ndiscardable = false\n[calls]\nkan_on_haitei = true",
    );
    let v2 = rules_json(&r2);
    assert_eq!(v2["kita"]["on_haitei"], true);
    assert_eq!(v2["kita"]["discardable"], false);
    assert_eq!(v2["calls"]["kan_on_haitei"], true);
    assert_eq!(serde_json::from_value::<Rules>(v2).unwrap(), r2);
}
