//! 段 F1-4 の `TableView` の 2 つの欄（GAME_UI §10.1.6、オーナー 2026-12-16）：`horas_in_kyoku`（この局のここまでの和了）と `rake`（局の終わりのレーキ）。
//! フィーバーのルールの対局を牌譜にして、牌譜のイベントだけから期待の値を組み、再生の各時点の卓と比べる。
//! 天鳳三麻の卓にはどちらの欄も出さない（JSON のキーもない。対戦の画面は欄の有無でフィーバーの卓かを見分ける）。

use mj_core::action::Action;
use mj_core::game::{Game, WallSource};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_log::schema::{Body, Hora, LogEvent, parse_events};
use mj_log::to_jsonl;
use mj_log::view::Replay;
use mj_log::write::{GameMeta, game_log};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

fn play(rules: &Rules, seed: u64) -> Vec<LogEvent> {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut rng = ChaCha8Rng::seed_from_u64(seed);
    let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
    while !g.is_over() {
        let acts: Vec<(u8, Action)> = g
            .decisions()
            .iter()
            .map(|d| {
                let k = g.current_kyoku();
                let hand = k.concealed_counts(d.seat);
                let melds = k.melds(d.seat).len() as u8;
                (
                    d.seat,
                    greedy_choice(&mut rng, &d.choices, &hand, melds, &calc, 30),
                )
            })
            .collect();
        g.step(&acts).unwrap();
    }
    let meta = GameMeta::new(
        format!("f14-{seed}"),
        (0..3).map(|i| format!("greedy-{i}")).collect(),
        "0.1.0".into(),
        "test".into(),
    );
    let log = game_log(&g, &meta, &mut |k| format!("{k:032x}"));
    parse_events(&to_jsonl(&log)).unwrap()
}

#[test]
fn fever_tables_carry_every_win_of_the_kyoku_and_the_rake() {
    let rules = presets::fever_sanma();
    // 和了が 2 回以上の局、和了の後に流局で終わった局、レーキのある局
    let (mut many, mut win_then_draw, mut raked) = (0, 0, 0);
    // 欄が 0・空でも省かない（オーナー 2026-12-16）：和了 0 回の局、レーキが全員 0 の局
    let (mut no_win, mut no_rake) = (0, 0);
    // 和了の後に局が続いている時点
    let mut carried = 0;
    for seed in 0..80 {
        let events = play(&rules, seed);
        let r = Replay::from_events(events.clone()).unwrap();
        for k in r.meta().kyokus {
            let states = r.kyoku_states(k.kyoku_idx).unwrap();
            let kyoku: Vec<&LogEvent> = events
                .iter()
                .filter(|e| e.kyoku_idx == k.kyoku_idx)
                .collect();
            assert_eq!(states.len(), kyoku.len());
            let mut horas: Vec<Hora> = Vec::new();
            let mut drawn = false;
            let mut in_result = 0;
            for (e, t) in kyoku.iter().zip(&states) {
                assert_eq!(e.event_idx, t.event_idx);
                let mut rake = None;
                match &e.body {
                    Body::Hora(h) => horas.push(h.clone()),
                    Body::Ryukyoku(_) => drawn = true,
                    Body::KyokuEnd(end) => {
                        rake = end.rake.clone();
                        assert_eq!(rake.as_ref().map(Vec::len), Some(3), "seed {seed}");
                        // 席の点はレーキを引いた後のまま
                        let scores: Vec<i32> = t.seats.iter().map(|s| s.score).collect();
                        assert_eq!(scores, end.scores);
                        raked += usize::from(end.rake.iter().flatten().any(|&x| x > 0));
                    }
                    _ => {}
                }
                let at = format!("seed {seed} event {}", e.event_idx);
                assert_eq!(t.horas_in_kyoku.as_ref(), Some(&horas), "{at}");
                // 結果は、和了・流局とその後の局の終わりの卓にだけある。局が続いたら次の動きで消え、前の和了は混ざらない
                match &e.body {
                    Body::Hora(_) => in_result += 1,
                    Body::Ryukyoku(_) | Body::KyokuEnd(_) => {}
                    _ => in_result = 0,
                }
                if drawn {
                    in_result = 0;
                }
                let shown = t.result.as_ref().map(|r| r.horas.clone());
                let last = horas[horas.len() - in_result..].to_vec();
                assert_eq!(shown.unwrap_or_default(), last, "{at}");
                assert_eq!(t.result.is_some(), drawn || in_result > 0, "{at}");
                carried += usize::from(in_result == 0 && !drawn && !horas.is_empty());
                assert_eq!(t.rake, rake, "{at}");
                let v = serde_json::to_value(t).unwrap();
                assert!(v["horas_in_kyoku"].is_array(), "{at}");
                let end = matches!(e.body, Body::KyokuEnd(_));
                assert_eq!(v["rake"].as_array().map(Vec::len), end.then_some(3), "{at}");
                no_rake += usize::from(end && v["rake"] == serde_json::json!([0, 0, 0]));
            }
            no_win += usize::from(horas.is_empty());
            many += usize::from(horas.len() >= 2);
            win_then_draw += usize::from(drawn && !horas.is_empty());
        }
    }
    eprintln!(
        "many {many}, win then draw {win_then_draw}, raked {raked}, no win {no_win}, no rake {no_rake}"
    );
    assert!(carried > 0);
    assert!(many > 0 && win_then_draw > 0 && raked > 0 && no_win > 0 && no_rake > 0);
}

#[test]
fn tenhou_tables_have_neither_field() {
    let rules = presets::with(&presets::tenhou_sanma(), "[table]\nlength = 'tonpuu'");
    let events = play(&rules, 1);
    assert!(events.iter().any(|e| matches!(e.body, Body::Hora(_))));
    let r = Replay::from_events(events).unwrap();
    for k in r.meta().kyokus {
        for t in r.kyoku_states(k.kyoku_idx).unwrap() {
            let v = serde_json::to_value(&t).unwrap();
            assert!(v.get("horas_in_kyoku").is_none() && v.get("rake").is_none());
            assert!(v.get("result").is_some());
        }
    }
}

#[test]
fn a_fever_table_has_the_rake_even_when_the_rule_has_none() {
    // レーキのないフィーバー（牌譜の kyoku_end に欄がない）でも、卓には 0 を書く
    let rules = presets::with(&presets::fever_sanma(), "[rake]\nmode = 'none'");
    let events = play(&rules, 0);
    let r = Replay::from_events(events).unwrap();
    let states = r.kyoku_states(0).unwrap();
    assert_eq!(states.last().unwrap().rake, Some(vec![0, 0, 0]));
}
