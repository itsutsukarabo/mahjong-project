//! 祝儀のあるルールの結果の窓の切る所（GAME_PROTOCOL §5.8 第30版、オーナー 2026-12-30 の A1）：
//! 局の最後の和了・流局の後に、`kyoku_end` まで続けて送ってから切る（窓にその局の祝儀を出すため）。
//! - 先に届くのは `kyoku_end` の 1 行だけ（見えてはいけない情報は先に届かない）
//! - 祝儀のないルールは今までどおり（同じ種・同じ行動で、切る所は和了・流局の後）
//! - 1 人の対局（`send_plan`）も、人の席が複数の卓（`send_plan_table`）も同じ
use mj_wasm::game::{Config, Detail, Length, Preset, Session, Wait};
use serde_json::Value;

fn cfg(seed: u64, chips: bool) -> Config {
    let mut edits = mj_wasm::rules_edit::Edits::new();
    if chips {
        edits.insert("chips.enabled".into(), toml::Value::Boolean(true));
    }
    Config {
        seed,
        human_seat: 0,
        salt: format!("{seed:032x}"),
        game_id: format!("chips-{seed}"),
        players: vec!["A".into(), "B".into(), "C".into()],
        engine_git: "test".into(),
        reward_preset: None,
        length: Length::Single,
        rules: Preset::Tenhou,
        time: None,
        detail: Some(Detail {
            edits,
            length_given: false,
        }),
    }
}

/// 1 つの update：届いた行の種類と、送った後の待ち
type Sent = (Vec<String>, Option<Wait>);

/// 対局を最後まで RuleBot で進め、人の席 0 に届く update の並び
fn play(seed: u64, chips: bool, table: bool) -> Vec<Sent> {
    let c = cfg(seed, chips);
    let mut s = if table {
        Session::with_humans(c, &[0, 1]).unwrap()
    } else {
        Session::new(c).unwrap()
    };
    // 切る所（行の番号）と待ちだけを集め、終わってから全部の行を 1 回で読んで切り分ける（update_of を毎回呼ぶと遅い）
    let mut cuts: Vec<(usize, Option<Wait>)> = Vec::new();
    let mut from = 0;
    loop {
        let plan = if table {
            s.send_plan_table(from)
        } else {
            s.send_plan(from).unwrap()
        };
        for st in plan {
            cuts.push((st.to, st.wait));
            from = st.to;
        }
        if s.is_over() {
            break;
        }
        let p = s.pending_all();
        // 人の席は人の表記（抜きは kita:tsumogiri。table_session.rs の choose と同じ）
        let human = |seat: u8, ch: &[String]| {
            let a = s.rulebot(seat).unwrap();
            if a == "kita" && ch.iter().any(|c| c == "kita:tsumogiri") {
                "kita:tsumogiri".to_string()
            } else {
                a
            }
        };
        let acts: Vec<(u8, String)> = p
            .humans
            .iter()
            .map(|(seat, ch)| (*seat, human(*seat, ch)))
            .chain(
                p.bots
                    .iter()
                    .map(|(seat, _)| (*seat, s.rulebot(*seat).unwrap())),
            )
            .collect();
        s.act(&acts).unwrap();
    }
    let all = s.update_of(0, 0, None).unwrap();
    let events = all["events"].as_array().unwrap().clone();
    let mut out = Vec::new();
    let mut at = 0;
    for (to, wait) in cuts {
        let part = &events[at..to];
        // kyoku_end にはいつも祝儀の欄がある（祝儀なしのルールは全員 0。LOG_FORMAT §4.5）
        for e in part.iter().filter(|e| e["type"] == "kyoku_end") {
            assert!(e.get("chips").is_some(), "seed {seed}: {e}");
        }
        out.push((
            part.iter()
                .map(|e: &Value| e["type"].as_str().unwrap().to_string())
                .collect(),
            wait,
        ));
        at = to;
    }
    assert_eq!(at, events.len(), "seed {seed}: lines after the last cut");
    out
}

/// 祝儀なしの並びから、祝儀ありで見込む並び：局の最後の和了・流局の窓の update に、次の update の頭の kyoku_end を移す
fn expected_with_chips(off: &[Sent]) -> (Vec<Sent>, usize) {
    let mut out: Vec<Sent> = Vec::new();
    let mut moved = 0;
    let mut carry = false;
    for (n, (types, wait)) in off.iter().enumerate() {
        let mut types = types.clone();
        if carry {
            types.remove(0);
            carry = false;
        }
        let result = matches!(types.last().map(String::as_str), Some("hora" | "ryukyoku"))
            && *wait == Some(Wait::Win);
        // 局の最後の窓：次の update が kyoku_end で始まる（同時のロンの 1 人目の窓は、次が 2 人目の hora）
        let next_end = off
            .get(n + 1)
            .is_some_and(|(t, _)| t.first().map(String::as_str) == Some("kyoku_end"));
        if result && next_end {
            types.push("kyoku_end".into());
            carry = true;
            moved += 1;
        }
        if !types.is_empty() {
            out.push((types, *wait));
        }
    }
    (out, moved)
}

#[test]
fn with_chips_the_last_result_of_a_kyoku_is_sent_with_its_kyoku_end_and_nothing_else() {
    let mut moved = 0;
    for table in [false, true] {
        for seed in 1..=2 {
            let off = play(seed, false, table);
            let on = play(seed, true, table);
            let (want, m) = expected_with_chips(&off);
            assert_eq!(on, want, "seed {seed} table {table}");
            // 祝儀なしは今までどおり：窓の update は和了・流局で終わる
            for (types, wait) in &off {
                if *wait == Some(Wait::Win) {
                    assert!(matches!(
                        types.last().map(String::as_str),
                        Some("hora" | "ryukyoku")
                    ));
                }
            }
            moved += m;
        }
    }
    // どの対局にも局の最後の窓が 1 つ以上（4 対局。1 局戦でも連荘の局がある）
    assert!(moved >= 4, "{moved}");
}
