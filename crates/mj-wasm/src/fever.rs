//! フィーバーのルールの対局で、画面へ渡す卓の状態に足す欄（GAME_PROTOCOL §5.7、GAME_UI §10.1.6）。
//!
//! - 卓の状態（`mj_log::view::TableView`）にはフィーバーの欄がまだない（段 F1-5）。それまでの間、対戦の対局の `update` の中だけで足す
//! - フィーバーの席・ダブルかはエンジンの値（`Kyoku::fever`）。いつからかは牌譜の行から：立直が成り立った時（`reach_accepted`）
//!   （FEVER_RULES_PLAN §14.2 の 1）。**`reach_accepted` を送る前の状態には入れない**（宣言牌だけを先に送るとき、ロンの前に分からないように）
//! - **`live_remaining` と `result` の直しは、`crates/mj-log/src/view.rs` の直しを待つ一時の形**（オーナー 2026-12-16）：今の `TableView` は
//!   嶺上牌のツモも残りから引き、フィーバー中の和了の結果を次の時点にも残す。view.rs が直ったら、ここの直しを外す（同じ値を 2 か所で作らない）
//! - 和了の数・点・レーキは、その席に送った行の値を数えて足すだけ。ルールの判断はここでしない（原則 1）
//! - フィーバーのないルール（天鳳三麻）では何もしない

use mj_core::kyoku::Fever;
use mj_core::rules::Rules;
use mj_core::wall_layout::FixedRinshan;
use serde_json::{Map, Value, json};

/// 配牌の後のツモ山の枚数：全部の牌 − 配牌 − 嶺上牌 − ドラ・裏ドラの表示牌 1 枚ずつ（FEVER_RULES_PLAN §1.1）
fn layout(rules: &Rules) -> FixedRinshan {
    let total = mj_core::wall::tile_multiset(&rules.tiles).len();
    let rinshan = usize::from(rules.wall.rinshan_tiles);
    let hands = mj_core::wall::HAND_SIZE * usize::from(rules.table.num_players);
    FixedRinshan {
        pile_len: total - hands - rinshan - 2,
        rinshan_tiles: rinshan,
    }
}

/// `states`（卓の状態の JSON。同じ局のもの）のそれぞれに、`lines`（同じ局を含む、ここまでに送る行の全部）から欄を足す
pub fn add_fields(rules: &Rules, fever: Option<Fever>, lines: &[Value], states: &mut [Value]) {
    if !rules.fever.enabled() {
        return;
    }
    let wall = layout(rules);
    for v in states {
        let (k, at) = (v["kyoku_idx"].as_i64(), v["event_idx"].as_u64());
        let upto: Vec<&Value> = lines
            .iter()
            .filter(|e| e["kyoku_idx"].as_i64() == k && e["event_idx"].as_u64() <= at)
            .collect();
        let count = |f: &dyn Fn(&Value) -> bool| upto.iter().filter(|e| f(e)).count();
        let drawn = count(&|e| e["type"] == "tsumo" && e["rinshan"] != true);
        let kans = count(&|e| matches!(e["type"].as_str(), Some("ankan" | "kakan" | "daiminkan")));
        let horas: Vec<&Value> = upto
            .iter()
            .copied()
            .filter(|e| e["type"] == "hora")
            .collect();
        let on = fever.filter(|f| {
            upto.iter()
                .any(|e| e["type"] == "reach_accepted" && e["actor"] == f.seat)
        });
        let last = upto.last().copied().unwrap_or(&Value::Null);
        let rake = last.get("rake").cloned();
        let o = v.as_object_mut().expect("a table");
        // 【view.rs の直しを待つ一時の形】通常のツモの残り：嶺上牌は別の列（今の TableView は嶺上のツモも引いて数える）
        o.insert(
            "live_remaining".into(),
            json!(wall.live_remaining(drawn, kans)),
        );
        if let Some(f) = on {
            // 【view.rs の直しを待つ一時の形】フィーバーの和了は局が続く：和了の行では、その和了だけ。次の行からは結果なし（和了の積みは horas_in_kyoku）
            match last["type"].as_str() {
                Some("hora") => {
                    o["result"] = json!({"horas": [body(last)], "ryukyoku": null});
                }
                Some("ryukyoku" | "kyoku_end") => {}
                _ => o["result"] = Value::Null,
            }
            for s in o["seats"].as_array_mut().expect("seats") {
                let own = s["seat"] == f.seat;
                let s = s.as_object_mut().expect("a seat");
                let mine = horas.iter().filter(|h| h["actor"] == f.seat);
                let mark = own.then(|| {
                    json!({
                        "double": f.double,
                        "wins": mine.clone().count(),
                        "points": mine.map(|h| h["points"].as_i64().unwrap_or(0)).sum::<i64>(),
                    })
                });
                s.insert("fever".into(), json!(mark));
                s.insert("tsumogiri_only".into(), json!(!own));
            }
        }
        o.insert(
            "horas_in_kyoku".into(),
            Value::Array(horas.iter().map(|h| body(h)).collect()),
        );
        if let Some(r) = rake {
            o.insert("rake".into(), r);
        }
    }
}

/// 牌譜の行から、局の番号・種類を除いたもの（`TableView.result.horas` と同じ形）
fn body(e: &Value) -> Value {
    let m: Map<String, Value> = e
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(k, _)| !matches!(k.as_str(), "game_id" | "kyoku_idx" | "event_idx" | "type"))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    Value::Object(m)
}
