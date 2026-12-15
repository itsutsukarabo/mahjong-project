//! ルールベースのボットのテスト：合法手だけを選ぶ、決定論、押し引き。

use mj_bots::RuleBot;
use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{Scenario, act, auto_until_seat};

fn single(r: Rules) -> Rules {
    presets::with(&r, "[table]\nlength = 'single'")
}

/// ボット同士で1局戦を回し、イベント列を返す（ボットの行動が合法でなければ `step` が失敗する）。
fn play(rules: &Rules, seed: u64) -> Vec<Event> {
    let bot = RuleBot::new(rules);
    let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
    while !g.is_over() {
        let k = g.current_kyoku();
        let acts: Vec<_> = g
            .decisions()
            .iter()
            .map(|d| {
                let a = bot.choose(k, d);
                assert!(d.choices.contains(&a), "{a} not in choices");
                (d.seat, a)
            })
            .collect();
        g.step(&acts).expect("legal");
    }
    g.kyokus().flatten().cloned().collect()
}

#[test]
fn bot_plays_legal_and_deterministic_games() {
    for rules in [
        single(presets::tenhou_sanma()),
        single(presets::mjsoul_sanma()),
        single(presets::test_yonma()),
    ] {
        let mut hora = 0;
        for seed in 0..12 {
            let a = play(&rules, seed);
            assert_eq!(a, play(&rules, seed), "deterministic");
            hora += a.iter().any(|e| matches!(e, Event::Hora(_))) as u32;
        }
        // 乱数の打ち手（和了 0.6%）と違い、多くの局が和了で終わる
        assert!(hora >= 6, "hora in {hora} / 12 kyoku");
    }
}

#[test]
fn bot_folds_against_riichi_with_genbutsu() {
    // 席1 が F（發）をツモ切りで立直。席0 は形の悪い手（2シャンテン以上）で、F の対子を持っている
    let s0 = "1m 1m 9m 2p 6p 9p 3s 7s S W F F C";
    let s1 = "1p 2p 3p 4p 5p 6p 7p 8p 9p 2s 3s 5s 5s";
    let s2 = "9m 9m 1p 4p 8p 2s 6s 9s S W P P C";
    let run = |second: &str| {
        let rules = presets::tenhou_sanma();
        let bot = RuleBot::new(&rules);
        let mut k = Scenario::new(rules, &[s0, s1, s2])
            .draws("E F 1s E")
            .kyoku();
        act(&mut k, 0, "dahai:E:tsumogiri");
        act(&mut k, 1, second);
        // 席0 は F をポンできる：見送る
        act(&mut k, 0, "pass");
        assert!(auto_until_seat(&mut k, 0));
        let d = k.decisions()[0].clone();
        assert_eq!(d.seat, 0);
        bot.choose(&k, &d)
    };
    // 立直者の現物（F）を切って降りる
    assert_eq!(run("reach:F:tsumogiri").to_string(), "dahai:F");
    // 立直者がいなければ F の対子は残す
    let a = run("dahai:F:tsumogiri");
    assert!(
        !matches!(a, Action::Dahai { tile, .. } if tile.to_string() == "F"),
        "{a}"
    );
}

#[test]
fn seat_stats_match_the_events() {
    use mj_bots::stats::{SeatStats, game_seat_stats, kyoku_seat_stats};
    for rules in [
        single(presets::tenhou_sanma()),
        single(presets::test_yonma()),
    ] {
        let n = rules.table.num_players;
        let mut total = vec![SeatStats::default(); usize::from(n)];
        let mut horas = 0u32;
        let mut tsumos = 0u32;
        let mut ron_targets = 0u32;
        let mut reaches = 0u32;
        let mut exhaustive = 0u32;
        for seed in 0..40 {
            let ev = play(&rules, seed);
            let ks = kyoku_seat_stats(&ev, n);
            // 和了の精算：和了者は＋、放銃者は −、和了のない局は 0。席の和は和了の deltas の和（供託の分だけ正）
            let hora_sum: i64 = ev
                .iter()
                .filter_map(|e| match e {
                    Event::Hora(h) => Some(h.deltas.iter().map(|&d| i64::from(d)).sum::<i64>()),
                    _ => None,
                })
                .sum();
            assert_eq!(ks.iter().map(|s| s.hora_delta).sum::<i64>(), hora_sum);
            for s in &ks {
                if s.hora > 0 {
                    assert!(s.hora_delta > 0, "{s:?}");
                } else if s.deal_in > 0 {
                    assert!(s.hora_delta < 0, "{s:?}");
                }
                if !ev.iter().any(|e| matches!(e, Event::Hora(_))) {
                    assert_eq!(s.hora_delta, 0);
                }
            }
            for (t, s) in total.iter_mut().zip(ks) {
                assert!(s.deal_in <= 1 && s.riichi <= 1 && s.call <= 1);
                t.add(&s);
            }
            let mut targets = std::collections::BTreeSet::new();
            for e in &ev {
                match e {
                    Event::Hora(h) => {
                        horas += 1;
                        if h.actor == h.target {
                            tsumos += 1;
                        } else {
                            targets.insert(h.target);
                        }
                    }
                    Event::Reach { .. } => reaches += 1,
                    Event::Ryukyoku(r)
                        if r.reason.as_str() == "exhaustive"
                            || r.reason.as_str() == "nagashi_mangan" =>
                    {
                        exhaustive += 1
                    }
                    _ => {}
                }
            }
            ron_targets += targets.len() as u32;
        }
        let sum = |f: fn(&SeatStats) -> u32| total.iter().map(f).sum::<u32>();
        assert_eq!(sum(|s| s.kyokus), 40 * u32::from(n));
        assert_eq!(sum(|s| s.hora), horas);
        assert_eq!(sum(|s| s.tsumo), tsumos);
        assert_eq!(sum(|s| s.deal_in), ron_targets);
        assert_eq!(sum(|s| s.riichi), reaches);
        assert_eq!(sum(|s| s.exhaustive), exhaustive * u32::from(n));
        assert!(horas > 10 && reaches > 0, "hora {horas} riichi {reaches}");
        assert!(total.iter().all(|s| s.exhaustive_tenpai <= s.exhaustive));
        // 対局の和は局の和と同じ
        let g = game_seat_stats([play(&rules, 3).as_slice()], n);
        assert_eq!(g, kyoku_seat_stats(&play(&rules, 3), n));
    }
}

/// 流局の数え方（オーナー 2026-12-16）：荒牌流局と流し（満貫・役満）は荒牌流局に数え、途中流局は数えない
#[test]
fn every_draw_reason_is_counted_as_decided() {
    use mj_bots::stats::{RARE, kyoku_seat_stats, rare_events};
    use mj_core::event::{Ryukyoku, RyukyokuReason as R};
    for (reason, exhaustive, rare) in [
        (R::Exhaustive, 1, false),
        (R::NagashiMangan, 1, true),
        (R::NagashiYakuman, 1, true),
        (R::KyushuKyuhai, 0, true),
        (R::Suukaikan, 0, true),
        (R::AllRiichi, 0, false),
        (R::SameWindDiscards, 0, false),
        (R::AllRon, 0, false),
    ] {
        let ev = [Event::Ryukyoku(Box::new(Ryukyoku {
            reason,
            actor: None,
            tenpai: vec![true, false, false],
            hands: vec![Vec::new(); 3],
            deltas: vec![0; 3],
            tenpai_bonus: None,
            scores: vec![0; 3],
        }))];
        let s = kyoku_seat_stats(&ev, 3);
        let got: Vec<_> = s
            .iter()
            .map(|x| (x.exhaustive, x.exhaustive_tenpai))
            .collect();
        assert_eq!(
            got,
            [(exhaustive, exhaustive), (exhaustive, 0), (exhaustive, 0)],
            "{reason}"
        );
        let want: &[&str] = if rare { &[reason.as_str()] } else { &[] };
        assert_eq!(rare_events(&ev), want);
        assert!(want.iter().all(|w| RARE.contains(w)));
    }
}

/// フィーバーの卓：RuleBot は合法手だけで最後まで打ち、抜ける 1m・フィ萬・バ萬を必ず抜く（北抜きと同じ決まり）
#[test]
fn bot_pulls_every_fever_nuki_tile() {
    let rules = presets::fever_sanma();
    let bot = RuleBot::new(&rules);
    let (mut offered, mut pulled, mut hora) = (0, 0, 0);
    for seed in 0..60 {
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        while !g.is_over() {
            let k = g.current_kyoku();
            let acts: Vec<_> = g
                .decisions()
                .iter()
                .map(|d| {
                    let a = bot.choose(k, d);
                    assert!(d.choices.contains(&a), "{a} not in choices");
                    let nuki = |a: &Action| matches!(a, Action::KitaTile(_));
                    // 和了できるときだけは和了が先
                    if d.choices.iter().any(nuki) && a != Action::Tsumo {
                        offered += 1;
                        pulled += u32::from(nuki(&a));
                    }
                    (d.seat, a)
                })
                .collect();
            g.step(&acts).expect("legal");
        }
        hora += g.kyokus().flatten().any(|e| matches!(e, Event::Hora(_))) as u32;
    }
    eprintln!("nuki {pulled}/{offered}, kyoku with a win {hora}/60");
    assert!(offered > 100 && pulled == offered, "{pulled}/{offered}");
    assert!(hora >= 20, "{hora}");
}

/// フィーバーの打ち方は、考えない打ち方より強い（同じ牌山で 1 人だけ新しい打ち方。席を 3 つとも回す）。
/// くわしい測りは `examples/fever_bench.rs`（10,000 山で 1 局 +2.28 対 −2.43）
#[test]
fn fever_play_beats_the_bot_without_it() {
    let rules = presets::fever_sanma();
    let (new, old) = (RuleBot::new(&rules), RuleBot::without_fever_play(&rules));
    let (mut mine, mut fevers) = (0, [0, 0]);
    for seed in 0..30 {
        for me in 0..3u8 {
            let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
            while !g.is_over() {
                let k = g.current_kyoku();
                let acts: Vec<_> = g
                    .decisions()
                    .iter()
                    .map(|d| (d.seat, if d.seat == me { &new } else { &old }.choose(k, d)))
                    .collect();
                g.step(&acts).expect("legal");
            }
            for e in g.kyokus().flatten() {
                match e {
                    Event::KyokuEnd(k) => {
                        mine += 2 * k.scores[usize::from(me)]
                            - (0..3)
                                .filter(|&s| s != me)
                                .map(|s| k.scores[usize::from(s)])
                                .sum::<i32>();
                    }
                    Event::ReachAccepted {
                        actor,
                        fever: Some(_),
                        ..
                    } => {
                        fevers[usize::from(*actor != me)] += 1;
                    }
                    _ => {}
                }
            }
        }
    }
    eprintln!(
        "margin x2 {mine}, fevers new {} / old x2 {}",
        fevers[0], fevers[1]
    );
    assert!(mine > 0, "{mine}");
    assert!(2 * fevers[0] > fevers[1], "{fevers:?}");
}
