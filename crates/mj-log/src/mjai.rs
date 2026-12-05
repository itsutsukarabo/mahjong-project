//! MJAI（RiichiEnv・RiichiLab）とのやり取りの形に合わせる（D-144・D-146）。
//!
//! うちの独自の拡張の欄（`kita`・`ankan`・`kakan` の `tsumogiri`）を外す。外した後のこれらのイベントの欄は、RiichiEnv の MJAI の読み込み
//! （`riichienv-core/src/replay/mjai_replay.rs`、v0.4.11）と RiichiLab の説明（https://riichi.dev/docs/protocol）が使う欄の範囲に入る。
//! 打牌の `tsumogiri` は MJAI の欄なので残す

use serde_json::Value;

/// 拡張の欄の一覧：（イベントの種類, 欄）
pub const EXTENSIONS: &[(&str, &str)] = &[
    ("kita", "tsumogiri"),
    ("ankan", "tsumogiri"),
    ("kakan", "tsumogiri"),
];

/// 拡張の欄を外したイベントの列（ほかは変えない）
pub fn strip_extensions(events: &[Value]) -> Vec<Value> {
    events
        .iter()
        .map(|e| {
            let mut e = e.clone();
            if let Some(o) = e.as_object_mut() {
                let ty = o
                    .get("type")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                for (t, f) in EXTENSIONS {
                    if *t == ty {
                        o.remove(*f);
                    }
                }
            }
            e
        })
        .collect()
}
