//! 局の始まりの状態から始める `Game::from_state`・`TableState::check`（FEVER_RULES_PLAN §22.4）

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, GameEnd, TableState, WallSource, ranks};
use mj_core::policy::greedy_choice;
use mj_core::rules::{GameLength, Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_core::wall::{WallSpec, generate_wall};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

/// 打ち方：判断ごとに（対局の種・局の始まりの状態・局のイベントの数）で決まる乱数で選ぶ。どこから始めても同じ局面なら同じ手
fn choose(g: &Game, seed: u64, calc: &ShantenCalc) -> Vec<(u8, Action)> {
    let k = g.current_kyoku();
    let st = g.state();
    let key = seed
        ^ (u64::from(st.bakaze) << 56)
        ^ (u64::from(st.kyoku_num) << 48)
        ^ (u64::from(st.honba) << 40)
        ^ ((k.events().len() as u64) << 8);
    let mut rng = ChaCha8Rng::seed_from_u64(key);
    g.decisions()
        .iter()
        .map(|d| {
            let a = greedy_choice(
                &mut rng,
                &d.choices,
                &k.concealed_counts(d.seat),
                k.melds(d.seat).len() as u8,
                calc,
                30,
            );
            (d.seat, a)
        })
        .collect()
}

/// 終局まで打つ。(局ごとのイベント、局ごとの始まりの状態〔使わない〕、終局)
fn play(mut g: Game, seed: u64, calc: &ShantenCalc) -> (Vec<Vec<Event>>, (), GameEnd) {
    while !g.is_over() {
        let acts = choose(&g, seed, calc);
        g.step(&acts).expect("legal step");
    }
    let logs: Vec<Vec<Event>> = g.kyokus().map(<[Event]>::to_vec).collect();
    (logs, (), g.end().expect("over").clone())
}

fn kyoku_start_state(ev: &[Event]) -> TableState {
    match &ev[0] {
        Event::KyokuStart(s) => TableState {
            bakaze: (s.bakaze.kind().index() - 27) as u8,
            kyoku_num: s.kyoku - 1,
            honba: s.honba,
            kyotaku: s.kyotaku,
            oya: s.oya,
            scores: s.scores.clone(),
        },
        e => panic!("not a kyoku_start: {e:?}"),
    }
}

fn walls_from(rules: &Rules, seed: u64, from: u64, count: u64) -> WallSource {
    let spec = WallSpec::of(rules);
    WallSource::Manual(
        (from..from + count + 30)
            .map(|i| generate_wall(&spec, seed, i))
            .collect(),
    )
}

#[test]
fn from_the_first_state_is_the_same_as_new() {
    for rules in [
        presets::tenhou_sanma(),
        presets::mjsoul_sanma(),
        presets::test_yonma(),
        presets::fever_sanma(),
    ] {
        let calc = ShantenCalc::new(rules.tiles.manzu);
        for seed in 0..20 {
            let a = play(
                Game::new(rules.clone(), WallSource::Seed(seed)),
                seed,
                &calc,
            );
            let start = TableState::start(&rules);
            let g = Game::from_state(rules.clone(), WallSource::Seed(seed), start).expect("valid");
            let b = play(g, seed, &calc);
            assert_eq!(a.0, b.0, "seed {seed}");
            assert_eq!(a.2, b.2, "seed {seed}");
        }
    }
}

#[derive(Debug, Default)]
struct Seen {
    starts: usize,
    south3: usize,
    honba: usize,
    kyotaku: usize,
    west: usize,
    tobi: usize,
    tied: usize,
    broken: usize,
}

/// 半荘の途中の全部の局から始めて、残りの全部の行と終局がもとの半荘と同じ
fn mid_game(rules: Rules, games: u64) -> Seen {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut seen = Seen::default();
    for seed in 0..games {
        let (logs, _, end) = play(
            Game::new(rules.clone(), WallSource::Seed(seed)),
            seed,
            &calc,
        );
        seen.tobi += usize::from(end.tobi.contains(&true));
        let total = logs.len() as u64;
        for (i, ev) in logs.iter().enumerate().skip(1) {
            let st = kyoku_start_state(ev);
            st.check(&rules)
                .unwrap_or_else(|e| panic!("seed {seed} kyoku {i}: {e} {st:?}"));
            let g = Game::from_state(
                rules.clone(),
                walls_from(&rules, seed, i as u64, total - i as u64),
                st.clone(),
            )
            .expect("valid");
            let (rest, _, end2) = play(g, seed, &calc);
            assert_eq!(rest.as_slice(), &logs[i..], "seed {seed} kyoku {i}");
            assert_eq!(end2, end, "seed {seed} kyoku {i}");
            seen.starts += 1;
            seen.south3 += usize::from(st.bakaze == 1 && st.kyoku_num == 2);
            seen.honba += usize::from(st.honba > 0);
            seen.kyotaku += usize::from(st.kyotaku > 0);
            seen.west += usize::from(st.bakaze >= 2);
            let r = ranks(&st.scores);
            seen.tied += usize::from(
                (0..st.scores.len()).any(|a| (0..a).any(|b| st.scores[a] == st.scores[b])),
            );
            assert_eq!(r.len(), st.scores.len());
            // わざと壊す：本場・供託・親を変えると、残りの行が変わる
            let mut bad = Vec::new();
            if st.honba > 0 {
                let mut x = st.clone();
                x.honba = 0;
                bad.push(x);
            }
            if st.kyotaku > 0 {
                let mut x = st.clone();
                x.kyotaku -= 1;
                x.scores[0] += rules.points.riichi_deposit;
                bad.push(x);
            }
            for x in bad {
                if x.check(&rules).is_err() {
                    continue;
                }
                let g = Game::from_state(
                    rules.clone(),
                    walls_from(&rules, seed, i as u64, total - i as u64),
                    x,
                )
                .expect("valid");
                let (rest2, _, _) = play(g, seed, &calc);
                assert_ne!(
                    rest2.as_slice(),
                    &logs[i..],
                    "seed {seed} kyoku {i}: the change was not seen"
                );
                seen.broken += 1;
            }
        }
    }
    seen
}

#[test]
fn from_the_middle_of_a_game_tenhou_sanma() {
    let s = mid_game(presets::tenhou_sanma(), 40);
    println!("{s:?}");
    assert!(
        s.south3 > 0
            && s.honba > 0
            && s.kyotaku > 0
            && s.west > 0
            && s.tobi > 0
            && s.tied > 0
            && s.broken > 0,
        "{s:?}"
    );
}

#[test]
fn from_the_middle_of_a_game_other_rules() {
    for r in [presets::mjsoul_sanma(), presets::test_yonma()] {
        let s = mid_game(r, 10);
        println!("{s:?}");
        assert!(s.starts > 0 && s.honba > 0, "{s:?}");
    }
    // フィーバー三麻は 1 局戦（途中の局がない）：始めの状態は 1 つ目の局だけ
    let f = presets::fever_sanma();
    assert_eq!(f.table.length, GameLength::Single);
}

#[test]
fn single_kyoku_rules_end_after_one_kyoku() {
    let mut rules = presets::tenhou_sanma();
    rules.table.length = GameLength::Single;
    let calc = ShantenCalc::new(rules.tiles.manzu);
    for seed in 0..20u64 {
        let st = TableState {
            bakaze: 1,
            kyoku_num: 1,
            honba: 2,
            kyotaku: 1,
            oya: 1,
            scores: vec![40000, 32000, 32000],
        };
        let g = Game::from_state(rules.clone(), WallSource::Seed(seed), st).expect("valid");
        let (logs, _, end) = play(g, seed, &calc);
        assert_eq!(logs.len(), 1, "seed {seed}");
        let s = kyoku_start_state(&logs[0]);
        assert_eq!(
            (s.bakaze, s.kyoku_num, s.oya, s.honba, s.kyotaku),
            (1, 1, 1, 2, 1)
        );
        assert_eq!(end.ranks, ranks(&end.scores), "seed {seed}");
    }
}

#[test]
fn check_refuses_states_one_by_one() {
    let rules = presets::tenhou_sanma();
    let ok = TableState::start(&rules);
    assert_eq!(ok.check(&rules), Ok(()));
    let bad = |f: &dyn Fn(&mut TableState)| {
        let mut s = ok.clone();
        f(&mut s);
        s.check(&rules)
    };
    assert!(bad(&|s| s.scores.push(0)).is_err(), "seats");
    assert!(bad(&|s| s.scores[0] += 1000).is_err(), "total");
    assert!(bad(&|s| s.kyotaku = 1).is_err(), "one stick off");
    assert!(
        bad(&|s| {
            s.scores = vec![-1000, 41000, 35000];
        })
        .is_err(),
        "busted"
    );
    assert!(bad(&|s| s.oya = 1).is_err(), "oya != kyoku_num");
    assert!(
        bad(&|s| {
            s.kyoku_num = 3;
            s.oya = 3;
        })
        .is_err(),
        "kyoku past the seats"
    );
    assert!(bad(&|s| s.bakaze = 3).is_err(), "north wind");
    assert!(
        bad(&|s| s.scores = vec![35050, 34950, 35000]).is_err(),
        "not a multiple of 100"
    );
    // 西入：0 本場で 40000 点の人がいれば断る、1 本場なら受け取る、配給どおりなら受け取る
    let west = |honba: u32, scores: Vec<i32>| TableState {
        bakaze: 2,
        kyoku_num: 0,
        honba,
        kyotaku: 0,
        oya: 0,
        scores,
    };
    assert!(
        west(0, vec![40000, 35000, 30000]).check(&rules).is_err(),
        "west, reached"
    );
    assert_eq!(west(1, vec![40000, 35000, 30000]).check(&rules), Ok(()));
    assert_eq!(west(0, vec![35000, 35000, 35000]).check(&rules), Ok(()));
    // 延長戦のないルールの西場
    let mut no_ext = rules.clone();
    no_ext.table.extension = mj_core::rules::Extension::None;
    assert!(
        west(0, vec![35000, 35000, 35000]).check(&no_ext).is_err(),
        "no extension"
    );
    // from_state は断った状態で卓を作らない
    assert!(
        Game::from_state(
            rules.clone(),
            WallSource::Seed(0),
            west(0, vec![40000, 35000, 30000])
        )
        .is_err()
    );
}

#[test]
fn ties_rank_from_seat_zero_whoever_is_oya() {
    let mut rules = presets::tenhou_sanma();
    rules.table.length = GameLength::Single;
    for oya in 0..3u8 {
        let st = TableState {
            bakaze: 0,
            kyoku_num: oya,
            honba: 0,
            kyotaku: 0,
            oya,
            scores: vec![35000; 3],
        };
        assert_eq!(st.check(&rules), Ok(()));
        assert_eq!(ranks(&st.scores), vec![1, 2, 3]);
        let g = Game::from_state(rules.clone(), WallSource::Seed(7), st).expect("valid");
        let calc = ShantenCalc::new(rules.tiles.manzu);
        let (_, _, end) = play(g, 7, &calc);
        assert_eq!(end.ranks, ranks(&end.scores));
    }
}
