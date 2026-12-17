//! 段 F1-0（2026-12-07）：牌譜の形式 0.6 の後に足したルールのキー（`mj_core::rules::ADDED_KEYS`）の書き方・読み方（LOG_FORMAT §4.3）

use mj_core::rules::{ADDED_KEYS, Rules, presets};
use mj_log::write::rules_json;

#[test]
fn added_keys_default_to_legacy_values() {
    // 足したキーのない牌譜（形式 0.6 まで）の rules を読むと、足す前の動作の値になる（serde の既定値と ADDED_KEYS が同じ）
    // 足したキーが全部足す前の値のプリセット（天鳳三麻・雀魂三麻は凍結した名前（2026-12-18 の三麻のルールの値の直しの前の値。凍結した名前、SANMA_RULES_FIX_PLAN §2））
    for r in [
        presets::tenhou_sanma_v1(),
        presets::mjsoul_sanma_v1(),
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
    let r = presets::tenhou_sanma_v1();
    let v = rules_json(&r);
    let mut full = serde_json::to_value(&r).unwrap();
    for (key, _) in ADDED_KEYS {
        let (sec, name) = key.split_once('.').unwrap();
        assert!(
            v.get(sec).is_none_or(|s| s.get(name).is_none()),
            "{key} omitted"
        );
        let obj = full[sec].as_object_mut().unwrap();
        obj.shift_remove(name);
        // 区画ごと足したもの（time、D-168）は区画も書かない
        if obj.is_empty() {
            full.as_object_mut().unwrap().shift_remove(sec);
        }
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

/// 持ち時間（D-168）：既定（持ち時間なし）なら区画ごと書かず、違えば違うキーだけ書き、読み戻せる。TS に出す型とも同じ形
#[test]
fn time_is_written_only_when_it_differs_from_the_default() {
    let base = presets::tenhou_sanma();
    assert!(rules_json(&base).get("time").is_none());
    for (over, want) in [
        (
            "enabled = true\nper_action = 3.0\nreserve = 20",
            r#"{"enabled":true,"per_action":3.0,"reserve":20.0}"#,
        ),
        (
            "enabled = true\nper_action = 2.5",
            r#"{"enabled":true,"per_action":2.5}"#,
        ),
        // 持ち時間なしでも、値を書いてあれば失わない
        ("reserve = 0.3", r#"{"reserve":0.3}"#),
    ] {
        let r = presets::with(&base, &format!("[time]\n{over}"));
        let v = rules_json(&r);
        assert_eq!(serde_json::to_string(&v["time"]).unwrap(), want);
        assert_eq!(serde_json::from_value::<Rules>(v.clone()).unwrap(), r);
        let typed: mj_log::schema::TimeRules = serde_json::from_value(v["time"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&typed).unwrap(), v["time"]);
    }
    // 牌譜の側でも、整数（JS の 3）は読め、0.1 の倍数でない値・負の値は読まない
    let read = |x: serde_json::Value| {
        let mut v = serde_json::to_value(&base).unwrap();
        v["time"]["per_action"] = x;
        serde_json::from_value::<Rules>(v)
    };
    assert_eq!(read(3.into()).unwrap().time.per_action.0, 30);
    assert!(read(3.05.into()).is_err());
    assert!(read((-1).into()).is_err());
}
