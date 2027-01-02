//! 人の席が複数ある対局（オンライン対戦、GAME_PROTOCOL §5.6）：`Session::with_humans`。
//! 1 人の対局が変わらないことは tenhou_fingerprint.rs（固定した sha256）と game.rs のテストで見る。ここでは
//! - 人の席の置き方によらず、同じ行動なら牌譜は同じ
//! - どの席の `update` も、その席の席視点版の行と、その席の選択肢だけ。ほかの人の席に判断があっても何も変わらない
//! - 切る所はどの席にも同じで、だれが行動しても・反応できる席があってもなくても同じ
use mj_core::rules::{DeciSeconds, TimeRules};
use mj_log::{Viewer, redact};
use mj_wasm::game::{Config, Length, Preset, Session, Wait};
use serde_json::Value;

fn cfg(seed: u64, length: Length, time: Option<TimeRules>) -> Config {
    Config {
        seed,
        human_seat: 0,
        salt: format!("{seed:032x}"),
        game_id: format!("table-{seed}"),
        players: vec!["A".into(), "B".into(), "C".into()],
        engine_git: "test".into(),
        reward_preset: None,
        length,
        rules: Preset::Tenhou,
        time,
        detail: None,
    }
}

/// 席の RuleBot の行動。人の席なら人の表記
fn choose(s: &Session, seat: u8, choices: &[String], human: bool) -> String {
    let a = s.rulebot(seat).unwrap();
    if human && a == "kita" && choices.iter().any(|c| c == "kita:tsumogiri") {
        return "kita:tsumogiri".into();
    }
    a
}

/// 決まった並びのでたらめ（人の席だけ）：ポン・抜き・見送り・ロンの見送りも起きる
fn random(x: &mut u64, ch: &[String]) -> String {
    *x ^= *x << 13;
    *x ^= *x >> 7;
    *x ^= *x << 17;
    ch[(*x % ch.len() as u64) as usize].clone()
}

fn step(s: &mut Session, x: Option<&mut u64>) {
    let p = s.pending_all();
    let mut acts = Vec::new();
    let mut x = x;
    for (seat, ch) in &p.humans {
        let a = match x.as_deref_mut() {
            Some(x) => random(x, ch),
            None => choose(s, *seat, ch, true),
        };
        acts.push((*seat, a));
    }
    for (seat, ch) in &p.bots {
        acts.push((*seat, choose(s, *seat, ch, false)));
    }
    s.act(&acts).unwrap();
}

#[test]
fn the_log_does_not_depend_on_which_seats_are_human() {
    for length in [Length::Single, Length::Hanchan] {
        for seed in 0..if length == Length::Single { 12 } else { 1 } {
            let logs: Vec<String> = [&[0u8][..], &[1, 2], &[0, 2], &[0, 1, 2]]
                .iter()
                .map(|seats| {
                    let mut s = Session::with_humans(cfg(seed, length, None), seats).unwrap();
                    while !s.is_over() {
                        step(&mut s, None);
                    }
                    s.finished_log().unwrap()
                })
                .collect();
            assert!(logs.iter().all(|l| *l == logs[0]), "seed {seed}");
        }
    }
}

#[test]
fn each_seat_gets_only_its_own_view_and_its_own_choices() {
    let (mut together, mut only_other) = (0, 0);
    // 初めの 20 局はでたらめな手、後の 8 局は 2 人に同時に聞く場面が出る種（scan_together）
    const TOGETHER: [u64; 8] = [21, 40, 44, 52, 98, 104, 105, 116];
    for (i, seed) in (0..20u64).chain(TOGETHER).enumerate() {
        let seats: &[u8] = if i >= 20 || seed % 2 == 0 {
            &[0, 1, 2]
        } else {
            &[0, 2]
        };
        let mut s = Session::with_humans(cfg(seed, Length::Single, None), seats).unwrap();
        let mut x = seed * 7919 + 1;
        let mut from = 0;
        let mut got: Vec<Vec<Value>> = vec![Vec::new(); 3];
        let mut answered = [0u64; 3];
        loop {
            let p = s.pending_all();
            if p.humans.len() > 1 {
                together += 1;
            }
            let mut to = from;
            for st in s.send_plan_table(from) {
                for &seat in seats {
                    let u = s.update_of(seat, to, Some(st.to)).unwrap();
                    let asked = p.humans.iter().find(|h| h.0 == seat);
                    let last = s.send_plan_table(st.to).is_empty();
                    // 選択肢と判断の番号は、自分に判断がある最後の update だけ。ほかの人だけの判断では null のまま
                    match asked.filter(|_| last) {
                        Some((_, ch)) => {
                            assert_eq!(u["choices"], serde_json::json!(ch));
                            assert_eq!(u["decision"], answered[usize::from(seat)]);
                        }
                        None => {
                            assert!(u["choices"].is_null() && u["decision"].is_null());
                            assert_eq!(u["nuki_all"], 0);
                            if last && !p.humans.is_empty() {
                                only_other += 1;
                            }
                        }
                    }
                    let text = u.to_string();
                    // 画面へ送る文字（卓の状態を値の木に通さない道）は、値を文字にしたものとバイトまで同じ
                    assert_eq!(
                        s.update_json_of(seat, to, Some(st.to)).unwrap(),
                        text,
                        "seed {seed}"
                    );
                    for bad in ["\"pile\"", "wall_salt", "game_seed"] {
                        assert!(!text.contains(bad), "seed {seed}: {bad}");
                    }
                    got[usize::from(seat)].extend(u["events"].as_array().unwrap().iter().cloned());
                }
                to = st.to;
            }
            from = to;
            if s.is_over() {
                break;
            }
            for (seat, _) in &p.humans {
                answered[usize::from(*seat)] += 1;
            }
            if i < 20 {
                step(&mut s, Some(&mut x));
            } else {
                step_together(&mut s);
            }
        }
        // つないだ行は、全情報版をその席で redact したものと 1 行ずつ同じ
        let full = mj_log::parse_jsonl(&s.finished_log().unwrap()).unwrap();
        mj_log::validate_full(&full).unwrap();
        mj_log::replay::replay_strict(&full).unwrap();
        for &seat in seats {
            assert_eq!(
                got[usize::from(seat)],
                redact(&full, Viewer::Seat(seat)).unwrap(),
                "seed {seed} seat {seat}"
            );
        }
    }
    assert!(together >= 8, "two humans asked at once: {together}");
    assert!(only_other > 300, "only another human asked: {only_other}");
}

/// 切る所は行の種類だけで決まる（だれの行動か・だれかが反応できるかによらない）。待ちのない残りは、対局が終わるときだけ
#[test]
fn the_cuts_are_the_same_for_every_actor_and_whoever_could_react() {
    let mut kinds = std::collections::BTreeMap::new();
    for seed in 0..80u64 {
        let mut s = Session::with_humans(cfg(seed, Length::Single, None), &[0, 1]).unwrap();
        let mut x = seed * 104_729 + 3;
        let mut from = 0;
        loop {
            let lines = s.seat_events_of(0).unwrap();
            for st in s.send_plan_table(from) {
                let kind = lines[st.to - 1]["type"].as_str().unwrap().to_string();
                let want = match kind.as_str() {
                    "dahai" => Some(Wait::Discard),
                    "tsumo" | "pon" | "chi" => Some(Wait::Turn),
                    "kita" | "ankan" | "kakan" => Some(Wait::Replacement),
                    // 結果の窓（友人戦の F2）：天鳳三麻でも、和了と流局の後で切る
                    "hora" | "ryukyoku" => Some(Wait::Win),
                    _ => None,
                };
                assert_eq!(st.wait, want);
                if want.is_none() {
                    assert!(s.is_over(), "seed {seed}: {kind} is sent without a cut");
                }
                // 途中に切る行を含まない（含めば、後ろと一緒に届いて分かれ方が変わる）
                for l in &lines[from..st.to - 1] {
                    let t = l["type"].as_str().unwrap();
                    assert!(
                        ![
                            "dahai", "tsumo", "pon", "chi", "kita", "ankan", "kakan", "hora",
                            "ryukyoku"
                        ]
                        .contains(&t)
                    );
                }
                *kinds.entry(kind).or_insert(0) += 1;
                from = st.to;
            }
            assert_eq!(from, lines.len());
            if s.is_over() {
                break;
            }
            step(&mut s, Some(&mut x));
        }
    }
    for k in ["dahai", "tsumo", "pon", "kita", "ankan", "hora", "ryukyoku"] {
        assert!(kinds.get(k).is_some_and(|n| *n > 5), "{k}: {kinds:?}");
    }
}

#[test]
fn the_reserve_and_the_decision_number_are_kept_per_seat() {
    let time = TimeRules {
        enabled: true,
        per_action: DeciSeconds::from_secs(1.0).unwrap(),
        reserve: DeciSeconds::from_secs(20.0).unwrap(),
    };
    let mut s = Session::with_humans(cfg(3, Length::Single, Some(time)), &[0, 1]).unwrap();
    // 席 0（親）の判断。席 1 に判断はないので、席 1 の時計・時間切れ・全抜きは何も返さない
    assert_eq!(s.pending_all().humans[0].0, 0);
    assert!(s.clock_of(1, 0.0).is_none());
    assert!(s.spend_of(1, 5000.0).is_none());
    assert!(s.timeout_action_of(1).is_none());
    assert!(s.nuki_of(1, None).is_err());
    assert_eq!(s.spend_of(0, 3000.0).unwrap().reserve, 180);
    step(&mut s, None);
    while !s.pending_all().humans.iter().any(|h| h.0 == 1) {
        step(&mut s, None);
    }
    let c = s.clock_of(1, 0.0).unwrap();
    assert_eq!((c.reserve, c.decision), (200, 0));
    // AI の席のものは、人の席の口からは出ない
    assert!(s.update_of(2, 0, None).is_err());
    assert!(s.seat_events_of(2).is_err());
}

/// 全部の席が人で、席 0 はツモ切り・見送り、ほかは RuleBot の手。席 0 の打牌に 2 人が同時に反応できる場面が出やすい
/// （三麻では、ポンとポンは同時に起きない。ロンとロン・ロンとポンだけ）
fn step_together(s: &mut Session) {
    let p = s.pending_all();
    let acts: Vec<(u8, String)> = p
        .humans
        .iter()
        .map(|(x, ch)| {
            let a = if *x == 0 {
                ch.iter()
                    .find(|c| c.starts_with("dahai:") && c.ends_with(":tsumogiri"))
                    .or_else(|| ch.iter().find(|c| *c == "pass"))
                    .unwrap_or(&ch[0])
                    .clone()
            } else {
                choose(s, *x, ch, true)
            };
            (*x, a)
        })
        .collect();
    s.act(&acts).unwrap();
}

#[test]
#[ignore]
fn scan_together() {
    for seed in 0..2000u64 {
        let mut s = Session::with_humans(cfg(seed, Length::Single, None), &[0, 1, 2]).unwrap();
        let mut n = 0;
        while !s.is_over() {
            n += usize::from(s.pending_all().humans.len() > 1);
            step_together(&mut s);
        }
        if n > 0 {
            eprintln!("seed {seed}: {n}");
        }
    }
}

#[test]
fn bad_human_seats_are_refused() {
    for seats in [&[][..], &[0, 0], &[3], &[0, 1, 2, 0]] {
        assert!(Session::with_humans(cfg(1, Length::Single, None), seats).is_err());
    }
}

/// サーバーが残す、今の時点までの全情報版（GAME_UI §10.2.20）：どこで止めても、終わった対局の牌譜の始めの行と同じで、再生の画面で読め、`standins` も入る
#[test]
fn the_log_so_far_is_the_beginning_of_the_finished_log() {
    let mut s = Session::with_humans(cfg(3, Length::Hanchan, None), &[0, 1]).unwrap();
    let mut x = 5;
    let mut cuts = vec![s.log_so_far(None).unwrap()];
    while !s.is_over() {
        assert!(s.finished_log().is_err());
        step(&mut s, Some(&mut x));
        cuts.push(s.log_so_far(None).unwrap());
    }
    let full = s.finished_log().unwrap();
    assert_eq!(cuts.last().unwrap(), &full);
    for c in &cuts {
        assert!(full.starts_with(c.as_str()));
    }
    for c in cuts.iter().step_by(7) {
        // 再生の画面の部品で、途中の局の最後の行まで読める（検査の mj_log::replay は、局の終わりのない牌譜を断る）
        let r = mj_log::view::Replay::from_jsonl(c).unwrap();
        for k in r.meta().kyokus {
            assert_eq!(
                r.kyoku_states(k.kyoku_idx).unwrap().len(),
                k.events as usize
            );
        }
    }
    let rows = r#"[{"seat":0,"from_decision":1,"after":[0,3],"until":null,"by":"RuleBot","reason":"disconnected"}]"#;
    assert!(
        s.log_so_far(Some(rows))
            .unwrap()
            .lines()
            .next()
            .unwrap()
            .contains("standins")
    );
    assert!(s.log_so_far(Some("[]")).is_err());
}

/// 戻った人への全部の行（`from` 0、GAME_PROTOCOL §5.6 の resume）：卓の状態を値の木に通さない道の文字は、値を文字にしたものと
/// バイトまで同じ（半荘・何人の席でも。フィーバーの測り 2027-01-02 17:07 の、メモリが増える所の直し）
#[test]
fn the_whole_update_for_a_seat_coming_back_is_the_same_text_without_the_value_tree() {
    for seed in 0..4u64 {
        let seats: &[u8] = if seed % 2 == 0 { &[0, 1] } else { &[0, 1, 2] };
        let mut s = Session::with_humans(cfg(seed, Length::Hanchan, None), seats).unwrap();
        let mut steps = 0;
        while !s.is_over() {
            step(&mut s, None);
            steps += 1;
            // 半荘の途中でも、戻った人への全部の行を比べる
            if steps == 150 {
                for &seat in seats {
                    assert_eq!(
                        s.update_json_of(seat, 0, None).unwrap(),
                        s.update_of(seat, 0, None).unwrap().to_string(),
                        "seed {seed} seat {seat}"
                    );
                }
            }
        }
        assert!(steps > 150, "seed {seed}");
        for &seat in seats {
            let text = s.update_json_of(seat, 0, None).unwrap();
            assert_eq!(
                text,
                s.update_of(seat, 0, None).unwrap().to_string(),
                "seed {seed} seat {seat}"
            );
            assert!(!text.contains("states\\u0000"), "seed {seed}");
        }
    }
}
