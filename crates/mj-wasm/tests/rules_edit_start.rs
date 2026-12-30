//! 対局を始める時のルールの形（GAME_PROTOCOL §2・§5.3 第29版、GAME_RULES_EDIT §2.3・S1-d）。
//! `start.config.rules` の名前の形（今までどおり）と `{base, edits}` の形、古い `length`・`time` を移る間だけ読むこと、
//! 古い欄とルールの値が両方あって違えば断ること

use mj_core::rules::{Rules, rules_to_table};
use mj_wasm::game::{Config, Length, Preset, Session, rules_for};
use mj_wasm::rules_edit::Table;
use serde_json::{Value, json};

fn start(extra: Value) -> Value {
    let mut v = json!({
        "seed": "0x2a",
        "human_seat": 0,
        "salt": "00112233445566778899aabbccddeeff",
        "game_id": "rules-edit-start",
        "players": ["you", "RuleBot", "RuleBot"],
        "engine_git": "test",
    });
    for (k, x) in extra.as_object().unwrap() {
        v[k] = x.clone();
    }
    v
}

/// 始めた対局の牌譜の `game_start.rules`
fn game_rules(cfg: Value) -> Result<Value, String> {
    let c = Config::from_json(&cfg.to_string())?;
    let s = Session::new(c)?;
    let ev = s.seat_events()?;
    let gs = ev
        .iter()
        .find(|e| e["type"] == "game_start")
        .expect("game_start");
    Ok(read_back(&gs["rules"]))
}

/// 牌譜の `game_start.rules`（書かないキーは既定の値の短い形）を全部の値にした JSON。比べるのは全部の値どうし
fn as_json(r: &Rules) -> Value {
    serde_json::to_value(toml::Value::Table(rules_to_table(r))).unwrap()
}

fn read_back(log_rules: &Value) -> Value {
    // mj-log の読み方（`start_rules`）と同じ：書かないキーは serde の既定の値
    let r: Rules = serde_json::from_value(log_rules.clone()).unwrap();
    as_json(&r)
}

fn full(base: &str, edits: Value) -> Rules {
    Table::repo()
        .rules_full(
            base,
            &mj_wasm::rules_edit::edits_from_json(&edits.to_string()).unwrap(),
        )
        .unwrap()
}

#[test]
fn base_and_edits_start_the_game_with_rules_full() {
    let edits = json!({"table.length": "tonpuu", "points.starting": 40000, "time.enabled": true, "time.per_action": 5.0});
    let got = game_rules(start(
        json!({"rules": {"base": "tenhou-sanma", "edits": edits}}),
    ))
    .unwrap();
    let want = full("tenhou-sanma", edits);
    assert_eq!(got, as_json(&want));
    assert_eq!(got["table"]["length"], "tonpuu");
    // edits を省けば基本のプリセットのまま（長さもプリセットの半荘）
    let got = game_rules(start(
        json!({"rules": {"base": "tenhou-yonma"}, "players": ["you", "a", "b", "c"]}),
    ))
    .unwrap();
    assert_eq!(got, as_json(&full("tenhou-yonma", json!({}))));
    assert_eq!(got["table"]["length"], "hanchan");
}

#[test]
fn the_name_form_is_as_before() {
    // 名前の形は、長さを省くと 1 局戦、持ち時間で上書き（第28版まで）
    let r = game_rules(start(json!({"rules": "tenhou-sanma"}))).unwrap();
    assert_eq!(r, as_json(&Preset::Tenhou.rules(Length::Single).unwrap()));
    let t = json!({"enabled": true, "per_action": 3.0, "reserve": 10.0});
    let r = game_rules(start(
        json!({"rules": "tenhou-sanma", "length": "hanchan", "time": t}),
    ))
    .unwrap();
    assert_eq!(r["table"]["length"], "hanchan");
    assert_eq!(r["time"], t);
    // 名前の形の対局は、同じ値の {base, edits} の対局と同じルール
    let same = game_rules(start(json!({"rules": {"base": "tenhou-sanma", "edits": {
        "table.length": "hanchan", "time.enabled": true, "time.per_action": 3.0, "time.reserve": 10.0
    }}})))
    .unwrap();
    assert_eq!(r, same);
}

#[test]
fn old_length_and_time_are_read_and_must_agree_with_the_rules() {
    let rules = json!({"base": "tenhou-sanma", "edits": {"table.length": "single"}});
    // 古い length がルールと同じなら受ける、違えば断る
    assert!(game_rules(start(json!({"rules": rules, "length": "single"}))).is_ok());
    let e = game_rules(start(json!({"rules": rules, "length": "hanchan"}))).unwrap_err();
    assert!(
        e.contains("length hanchan differs from table.length single"),
        "{e}"
    );
    // edits に長さがなければプリセットの半荘：古い length が single なら断る
    let e = game_rules(start(
        json!({"rules": {"base": "tenhou-sanma"}, "length": "single"}),
    ))
    .unwrap_err();
    assert!(e.contains("differs from table.length hanchan"), "{e}");
    // 古い time：ルールの time と同じなら受ける、違えば断る
    let off = json!({"enabled": false, "per_action": 0.0, "reserve": 0.0});
    assert!(game_rules(start(json!({"rules": rules, "time": off}))).is_ok());
    let on = json!({"enabled": true, "per_action": 3.0, "reserve": 0.0});
    let e = game_rules(start(json!({"rules": rules, "time": on}))).unwrap_err();
    assert!(e.contains("time differs from time.* of the rules"), "{e}");
    let with_time = json!({"base": "tenhou-sanma", "edits": {"table.length": "single", "time.enabled": true, "time.per_action": 3.0}});
    assert!(game_rules(start(json!({"rules": with_time, "time": on}))).is_ok());
}

#[test]
fn refused_forms() {
    // 出し方の表が許さない値・validate を通らない形・フィーバー三麻の edits・知らない欄
    for (rules, why) in [
        (
            json!({"base": "tenhou-sanma", "edits": {"tiles.manzu": "all"}}),
            "tiles.manzu cannot be changed",
        ),
        (
            json!({"base": "tenhou-sanma", "edits": {"calls.max_ron": 3}}),
            "calls.max_ron must be < num_players",
        ),
        (
            json!({"base": "fever-sanma", "edits": {"table.length": "single"}}),
            "fever-sanma has no detailed settings",
        ),
        (
            json!({"base": "tenhou-sanma", "edits": {}, "length": "single"}),
            "rules: unknown field length",
        ),
        (json!({"edits": {}}), "rules.base"),
        (
            json!({"base": "no-such", "edits": {}}),
            "is not tenhou-sanma",
        ),
        (json!(3), "not a name or {base, edits}"),
    ] {
        let e = game_rules(start(json!({"rules": rules}))).unwrap_err();
        assert!(e.contains(why), "{rules}: {e}");
    }
    // フィーバー三麻は edits が空なら受ける。{base, edits} の形でプリセットと違う古い time は断る（edits で変えられないため）
    assert!(
        game_rules(start(
            json!({"rules": {"base": "fever-sanma", "edits": {}}})
        ))
        .is_ok()
    );
    let other = json!({"enabled": false, "per_action": 0.0, "reserve": 0.0});
    let e = game_rules(start(
        json!({"rules": {"base": "fever-sanma"}, "time": other}),
    ))
    .unwrap_err();
    assert!(e.contains("time differs from time.* of the rules"), "{e}");
    // 名前の形の古い time は今までどおり上書きする（画面の URL の time= のテストの口。持ち時間を変える欄は画面に出さない）
    let r = game_rules(start(json!({"rules": "fever-sanma", "time": other}))).unwrap();
    assert_eq!(r["time"]["enabled"], false);
    assert!(Preset::Fever.rules(Length::Single).unwrap().time.enabled);
}

#[test]
fn rules_for_is_the_one_place_that_makes_the_rules() {
    // 東風戦（第29版）は名前の形でも作れる（天鳳三麻・四麻）。フィーバー三麻は 1 局戦だけ
    let r = rules_for(Preset::Tenhou, None, Length::Tonpuu, None).unwrap();
    assert_eq!(r.table.length.as_str(), "tonpuu");
    assert!(rules_for(Preset::Fever, None, Length::Tonpuu, None).is_err());
    let y = rules_for(Preset::Yonma, None, Length::Hanchan, None).unwrap();
    assert_eq!(
        y,
        full("tenhou-yonma", json!({})),
        "the frozen tenhou-yonma-v1 is the same as tenhou-yonma"
    );
}

#[test]
fn the_basic_window_comes_from_the_table() {
    // GAME_FORMS の代わり（第29版）：基本の並びと、基本設定の窓に出す長さ
    let b = Table::repo().basic_json();
    let forms: Vec<(String, Vec<String>)> = b
        .as_array()
        .unwrap()
        .iter()
        .map(|x| {
            let len = x["basic"]
                .as_array()
                .unwrap()
                .iter()
                .find(|i| i["key"] == "table.length")
                .unwrap();
            (
                x["base"].as_str().unwrap().to_string(),
                len["values"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v["value"].as_str().unwrap().to_string())
                    .collect(),
            )
        })
        .collect();
    assert_eq!(
        forms,
        [
            (
                "tenhou-sanma".into(),
                vec!["single".into(), "hanchan".into()]
            ),
            ("fever-sanma".into(), vec!["single".into()]),
            ("tenhou-yonma".into(), vec!["hanchan".into()]),
        ]
    );
    assert_eq!(b[0]["edit"], true);
    assert_eq!(b[1]["edit"], false);
    let text = b[0]["basic"][0]["values"][0]["text"].as_str().unwrap();
    assert!(text.starts_with("1局戦"), "{text}");
}

/// 鳴いた手の祝儀（`chips.values.aka_when_open`、Q-フィーバー-5、オーナー 2026-12-31）：false（門前祝儀）も詳細設定で選べ、
/// validate を通って牌譜の game_start.rules に残る。今のプリセットは全部 true（鳴き祝儀）のまま
#[test]
fn the_open_hand_chips_item_can_be_set_to_false_and_reaches_the_log() {
    let t = Table::repo();
    let edits = json!({"chips.enabled": true, "chips.values.aka_when_open": false});
    let view = t
        .view(
            "tenhou-sanma",
            &mj_wasm::rules_edit::edits_from_json(&edits.to_string()).unwrap(),
        )
        .unwrap();
    let it = view["groups"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|g| g["items"].as_array().unwrap())
        .find(|i| i["key"] == "chips.values.aka_when_open")
        .unwrap()
        .clone();
    assert_eq!(it["title"], "鳴いた手の祝儀");
    assert_eq!(it["state"], "editable");
    assert!(it.get("inactive").is_none(), "{it}");
    assert_eq!(it["value"], false);
    assert_eq!(it["kind"]["type"], "bool");
    assert_eq!(it["kind"]["on_short"], "全部付く（鳴き祝儀）");
    assert_eq!(it["kind"]["off_short"], "役満だけ（門前祝儀）");
    let got = game_rules(start(
        json!({"rules": {"base": "tenhou-sanma", "edits": edits}}),
    ))
    .unwrap();
    assert_eq!(got, as_json(&full("tenhou-sanma", edits)));
    assert_eq!(got["chips"]["values"]["aka_when_open"], false);
    assert_eq!(got["chips"]["enabled"], true);
    // 今のプリセットは全部 true（鳴き祝儀）
    for p in [
        mj_core::rules::presets::tenhou_sanma_v1(),
        mj_core::rules::presets::tenhou_yonma_v1(),
        mj_core::rules::presets::fever_sanma(),
    ] {
        assert!(p.chips.values.aka_when_open);
    }
}
