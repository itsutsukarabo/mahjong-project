//! スピードアップモードの mj-wasm の口（作る順の 5。対戦の了解 game.log 2027-01-02 21:34、オーナー 21:25 の 4）：
//! `Session::speed_pending`・`Session::submit`・`Session::rulebot_speed`。確かめること：
//! - スピードの卓を、この 3 つの口と RuleBot だけで終わりまで打てる。牌譜は版 1.1 で、検査（validate_full）と厳しい再生（replay_strict）を通る
//! - 人の席は人の表記で受け付ける。遅れた申し出は `late` で返り、局は変わらない。読めない表記は誤り
//! - `speed_pending` の窓の番号・席・選択肢は、同じ申し出の列を渡した mj-core の `Game` の `speed_decisions` と同じ（対戦の条件 c）
//! - 席ごとの `update`（`update_json_of`）に、ほかの席の予告牌の牌が入らない（原則 4、対戦の条件 b）
//! - モードを切った卓では `speed_pending` が空、`submit` は `not_speed` で、何も変わらない（今の口の中身は変えていない：条件 a は
//!   table_session.rs などの今のテストがそのまま通ることで見る）
use mj_core::action::Action;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::Submit;
use mj_core::rules::{Rules, presets};
use mj_log::replay::replay_strict;
use mj_log::{HIDDEN, validate_full};
use mj_wasm::game::{Config, Length, Preset, Session, SpeedSubmit};
use serde_json::Value;

fn cfg(seed: u64, n: usize) -> Config {
    Config {
        seed,
        human_seat: 0,
        salt: format!("{seed:032x}"),
        game_id: format!("speed-{seed}"),
        players: (0..n).map(|i| format!("p{i}")).collect(),
        engine_git: "test".into(),
        reward_preset: None,
        length: Length::Single,
        rules: Preset::Tenhou,
        time: None,
        detail: None,
    }
}

fn speed(base: &Rules) -> Rules {
    presets::with(base, "[speed]\nenabled = true\n")
}

fn xorshift(x: &mut u64) -> u64 {
    *x ^= *x << 13;
    *x ^= *x >> 7;
    *x ^= *x << 17;
    *x
}

/// RuleBot の行動を、その席の表記にする（人の席は人の表記：抜きはツモった牌の形があればそれ）
fn named(rb: &str, choices: &[String]) -> String {
    if choices.iter().any(|c| c == rb) {
        return rb.to_string();
    }
    let tsumogiri = format!("{rb}:tsumogiri");
    if choices.contains(&tsumogiri) {
        return tsumogiri;
    }
    choices
        .iter()
        .find(|c| c.split(':').next() == rb.split(':').next())
        .cloned()
        .unwrap_or_else(|| panic!("{rb} is not in {choices:?}"))
}

fn to_action(s: &str, human: bool) -> Action {
    if human {
        Action::parse_human(s).unwrap()
    } else {
        s.parse().unwrap()
    }
}

#[derive(Default, Debug)]
struct Seen {
    submits: usize,
    late: usize,
    yokoku: usize,
    hidden_checked: usize,
}

/// 1 対局を口だけで打つ。同じ申し出を mj-core の `Game`（影）にも渡し、判断ポイントを突き合わせる。全情報版の牌譜を返す
fn play(rules: &Rules, seed: u64, humans: &[u8], seen: &mut Seen) -> Vec<Value> {
    let n = usize::from(rules.table.num_players);
    let mut s = Session::with_rules(rules.clone(), cfg(seed, n), humans).unwrap();
    let mut shadow = Game::new(rules.clone(), WallSource::Seed(seed));
    let mut x = seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1;
    let mut stale: Vec<(u64, SpeedSubmit)> = Vec::new();
    let mut steps = 0u32;
    while !s.is_over() {
        steps += 1;
        assert!(steps < 100_000, "seed {seed}: no progress");
        let p = s.speed_pending();
        // 条件 c：窓の番号・席・選択肢は mj-core と同じ（人の席は人の表記なので、AI の席だけ選択肢まで比べる）
        assert_eq!(p.kyoku_idx, shadow.kyoku_idx());
        let k = shadow.current_kyoku();
        let want = k.speed_decisions();
        assert_eq!(
            p.decisions
                .iter()
                .map(|d| (d.seat, d.window))
                .collect::<Vec<_>>(),
            want.iter().map(|d| (d.seat, d.window)).collect::<Vec<_>>(),
            "seed {seed}"
        );
        for (d, w) in p.decisions.iter().zip(&want) {
            assert_eq!(d.human, humans.contains(&d.seat));
            let c: Vec<String> = if d.human {
                k.human_choices_for(w.seat, &w.choices)
                    .iter()
                    .map(ToString::to_string)
                    .collect()
            } else {
                w.choices.iter().map(ToString::to_string).collect()
            };
            assert_eq!(d.choices, c, "seed {seed}");
        }
        assert_eq!(p.window, k.speed_window());
        assert_eq!(p.draw_open, k.draw_open_window());
        assert_eq!(p.turn_held, k.turn_held());
        // 遅れた申し出を時々（late か not_a_choice で、何も変わらない）
        if !stale.is_empty() && xorshift(&mut x).is_multiple_of(8) {
            let (ki, sub) = stale[(xorshift(&mut x) as usize) % stale.len()].clone();
            // 同じ判断ポイント・同じ打牌の窓が今も開いていれば、遅れではないので送らない
            let still = ki == p.kyoku_idx
                && match &sub {
                    SpeedSubmit::Act { seat, window, .. }
                    | SpeedSubmit::Timeout { seat, window } => p
                        .decisions
                        .iter()
                        .any(|d| d.seat == *seat && d.window == *window),
                    // 窓が開いている間の DrawOpen は、2 回目も受け付ける（何もしない：speed.rs の submit_window）
                    SpeedSubmit::DrawOpen { window } => p.window == Some(*window),
                };
            if !still {
                let before = (s.speed_pending(), s.decision_number());
                let r = s.submit(ki, &sub).unwrap();
                assert!(
                    matches!(r, Some("late" | "not_a_choice")),
                    "seed {seed}: {sub:?} {r:?}"
                );
                seen.late += usize::from(r == Some("late"));
                assert_eq!((s.speed_pending(), s.decision_number()), before);
                continue;
            }
        }
        let m = p.decisions.len() + usize::from(p.draw_open.is_some());
        assert!(m > 0, "seed {seed}: nothing to submit");
        let i = (xorshift(&mut x) as usize) % m;
        let (sub, core) = if i == p.decisions.len() {
            let w = p.draw_open.unwrap();
            (
                SpeedSubmit::DrawOpen { window: w },
                Submit::DrawOpen { window: w },
            )
        } else {
            let d = &p.decisions[i];
            if xorshift(&mut x).is_multiple_of(10) {
                (
                    SpeedSubmit::Timeout {
                        seat: d.seat,
                        window: d.window,
                    },
                    Submit::Timeout {
                        seat: d.seat,
                        window: d.window,
                    },
                )
            } else {
                let rb = s.rulebot_speed(d.seat, d.window).unwrap();
                let a = if d.human { named(&rb, &d.choices) } else { rb };
                let core = Submit::Act {
                    seat: d.seat,
                    window: d.window,
                    action: to_action(&a, d.human),
                };
                (
                    SpeedSubmit::Act {
                        seat: d.seat,
                        window: d.window,
                        action: a,
                    },
                    core,
                )
            }
        };
        let r = s.submit(p.kyoku_idx, &sub).unwrap();
        let rc = shadow.submit(p.kyoku_idx, core);
        assert!(
            r.is_none() || r == Some("held"),
            "seed {seed}: {sub:?} {r:?}"
        );
        assert_eq!(r.is_none(), rc.is_ok(), "seed {seed}");
        seen.submits += 1;
        stale.push((p.kyoku_idx, sub));
        if stale.len() > 30 {
            stale.remove(0);
        }
        // 条件 b：席ごとの update に、ほかの席の予告牌の牌が入らない
        if steps.is_multiple_of(97) || s.is_over() {
            for &h in humans {
                let u: Value =
                    serde_json::from_str(&s.update_json_of(h, 0, None).unwrap()).unwrap();
                let text = u.to_string();
                for row in find_rows(&u, "yokoku") {
                    let own = row["actor"] == u64::from(h);
                    assert_eq!(row["pai"] == HIDDEN, !own, "seed {seed} seat {h}: {row}");
                    seen.hidden_checked += 1;
                }
                assert!(!text.is_empty());
            }
        }
    }
    let log: Vec<Value> = s
        .finished_log()
        .unwrap()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    seen.yokoku += log.iter().filter(|e| e["type"] == "yokoku").count();
    log
}

/// update の JSON の中の、`type` が `t` の行（入れ子のどこにあっても）
fn find_rows<'a>(v: &'a Value, t: &str) -> Vec<&'a Value> {
    let mut out = Vec::new();
    match v {
        Value::Object(o) => {
            if o.get("type").and_then(Value::as_str) == Some(t) {
                out.push(v);
            }
            for x in o.values() {
                out.extend(find_rows(x, t));
            }
        }
        Value::Array(a) => {
            for x in a {
                out.extend(find_rows(x, t));
            }
        }
        _ => {}
    }
    out
}

#[test]
fn a_speed_table_plays_to_the_end_through_the_three_calls() {
    let mut seen = Seen::default();
    for (name, base, humans) in [
        ("tenhou-sanma", presets::tenhou_sanma(), vec![0u8, 2]),
        ("tenhou-yonma", presets::tenhou_yonma(), vec![1u8]),
        ("fever-sanma", presets::fever_sanma(), vec![0u8, 1]),
    ] {
        let rules = speed(&base);
        for seed in 0..4u64 {
            let log = play(&rules, seed, &humans, &mut seen);
            assert_eq!(log[0]["format_version"], "1.1", "{name} seed {seed}");
            validate_full(&log).unwrap_or_else(|e| panic!("{name} seed {seed}: {e}"));
            replay_strict(&log).unwrap_or_else(|e| panic!("{name} seed {seed}: {e}"));
        }
    }
    println!("{seen:?}");
    assert!(seen.late > 0, "{seen:?}");
    assert!(seen.yokoku > 0, "{seen:?}");
    assert!(seen.hidden_checked > 0, "{seen:?}");
}

#[test]
fn unreadable_actions_are_errors_and_unknown_windows_have_no_rulebot() {
    let rules = speed(&presets::tenhou_sanma());
    let mut s = Session::with_rules(rules, cfg(3, 3), &[0]).unwrap();
    let p = s.speed_pending();
    let d = &p.decisions[0];
    let bad = SpeedSubmit::Act {
        seat: d.seat,
        window: d.window,
        action: "not an action".into(),
    };
    assert!(s.submit(p.kyoku_idx, &bad).is_err());
    // 読めるが選択肢にない行動は not_a_choice（局は変わらない）
    let before = s.update_json_of(0, 0, None).unwrap();
    let other = SpeedSubmit::Act {
        seat: d.seat,
        window: d.window,
        action: "ron".into(),
    };
    assert_eq!(s.submit(p.kyoku_idx, &other).unwrap(), Some("not_a_choice"));
    assert_eq!(s.update_json_of(0, 0, None).unwrap(), before);
    assert!(s.rulebot_speed(d.seat, d.window + 1000).is_err());
    // 前の局の番号の申し出は遅れ
    let first = SpeedSubmit::Timeout {
        seat: d.seat,
        window: d.window,
    };
    assert_eq!(
        s.submit(p.kyoku_idx + 1, &first).unwrap(),
        Some("not_a_choice")
    );
}

#[test]
fn off_tables_have_no_speed_decisions_and_refuse_submissions() {
    let mut s = Session::with_humans(cfg(5, 3), &[0]).unwrap();
    let p = s.speed_pending();
    assert!(p.decisions.is_empty() && p.window.is_none() && p.draw_open.is_none() && !p.turn_held);
    let before = s.update_json_of(0, 0, None).unwrap();
    let plain = s.pending_all();
    let (seat, ch) = plain.humans[0].clone();
    for sub in [
        SpeedSubmit::Act {
            seat,
            window: 0,
            action: ch[0].clone(),
        },
        SpeedSubmit::Timeout { seat, window: 0 },
        SpeedSubmit::DrawOpen { window: 0 },
    ] {
        assert_eq!(
            s.submit(p.kyoku_idx, &sub).unwrap(),
            Some("not_speed"),
            "{sub:?}"
        );
    }
    assert_eq!(s.update_json_of(0, 0, None).unwrap(), before);
    assert_eq!(s.pending_all(), plain);
}

#[test]
fn submissions_are_read_from_json() {
    let a: SpeedSubmit =
        serde_json::from_str(r#"{"kind":"act","seat":1,"window":7,"action":"pass"}"#).unwrap();
    assert_eq!(
        a,
        SpeedSubmit::Act {
            seat: 1,
            window: 7,
            action: "pass".into()
        }
    );
    let d: SpeedSubmit = serde_json::from_str(r#"{"kind":"draw_open","window":3}"#).unwrap();
    assert_eq!(d, SpeedSubmit::DrawOpen { window: 3 });
    let t: SpeedSubmit = serde_json::from_str(r#"{"kind":"timeout","seat":0,"window":2}"#).unwrap();
    assert_eq!(t, SpeedSubmit::Timeout { seat: 0, window: 2 });
    assert!(serde_json::from_str::<SpeedSubmit>(r#"{"kind":"act","seat":0,"window":1}"#).is_err());
    assert!(
        serde_json::from_str::<SpeedSubmit>(r#"{"kind":"draw_open","window":1,"seat":0}"#).is_err()
    );
    let p = Session::with_rules(speed(&presets::tenhou_sanma()), cfg(1, 3), &[0])
        .unwrap()
        .speed_pending();
    let v = serde_json::to_value(&p).unwrap();
    for k in ["kyoku_idx", "window", "draw_open", "turn_held", "decisions"] {
        assert!(v.get(k).is_some(), "{k} in {v}");
    }
    for k in ["seat", "window", "human", "choices"] {
        assert!(v["decisions"][0].get(k).is_some(), "{k} in {v}");
    }
}
