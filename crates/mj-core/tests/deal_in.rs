//! 放銃の打点（FEVER_RULES_PLAN §25 の 9、OBS_V3_DESIGN §H.3）：自己対戦の全部の打牌で、切る前に呼んだ
//! `deal_in_by`・`deal_in_total` が、実際のロン（牌譜の `hora` の点の移動・翻・符）と同じ。ロンの選択肢が出るかも同じ。
//! 翻の段 `han_step`・`han_step_of_step` の表

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::{STEP_BASES, han_step_of_step};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_core::yaku::{Limit, base_and_limit};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

fn step_of(limit: Limit, han: u8) -> u8 {
    match limit {
        Limit::None => han.clamp(1, 4),
        Limit::Mangan => 5,
        Limit::Haneman => 6,
        Limit::Baiman => 7,
        Limit::Sanbaiman => 8,
        _ => 9,
    }
}

/// 打牌の見込み：(切った席、相手ごとの deal_in_by、deal_in_total)
type Pending = (u8, Vec<Option<mj_core::kyoku::DealIn>>, Option<(u8, i64)>);

#[derive(Debug, Default)]
struct Seen {
    discards: usize,
    rons: usize,
    double: usize,
    ura: usize,
    passed: usize,
}

fn check(rules: Rules, games: u64) -> Seen {
    let n = rules.table.num_players;
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut seen = Seen::default();
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0xde1);
        // 切った牌への応答は次の step で決まるので、打牌の見込みを持ち越す
        let mut pending: Option<Pending> = None;
        while !g.is_over() {
            let k = g.current_kyoku();
            let mut acts = Vec::new();
            let mut want = None;
            for d in g.decisions() {
                let a = greedy_choice(
                    &mut rng,
                    &d.choices,
                    &k.concealed_counts(d.seat),
                    k.melds(d.seat).len() as u8,
                    &calc,
                    30,
                );
                if let Action::Dahai { tile, .. } | Action::Reach { tile, .. } = a {
                    let by: Vec<_> = (0..n).map(|o| k.deal_in_by(d.seat, o, tile)).collect();
                    want = Some((d.seat, by, k.deal_in_total(d.seat, tile)));
                }
                acts.push((d.seat, a));
            }
            let before = k.events().len();
            let idx = g.state().clone();
            g.step(&acts).expect("legal step");
            let fresh = want.is_some();
            if want.is_some() {
                pending = want;
                seen.discards += 1;
            }
            let Some((seat, by, total)) = pending.clone() else {
                continue;
            };
            let done = g.recently_finished();
            let kk = done.last().unwrap_or_else(|| g.current_kyoku());
            if kk.events().len() < before {
                pending = None;
                continue;
            }
            let ev = &kk.events()[before..];
            let horas: Vec<_> = ev
                .iter()
                .take_while(|e| !matches!(e, Event::Tsumo { .. }))
                .filter_map(|e| match e {
                    Event::Hora(h) if h.target == seat && h.actor != seat => Some(h.clone()),
                    _ => None,
                })
                .collect();
            if horas.is_empty() {
                // ロンがなかった：応答の判断が残っていれば、ロンの選択肢があるのは deal_in_by が Some の席だけ
                let still = matches!(ev.last(), Some(Event::Dahai { actor, .. }) if *actor == seat)
                    && !ev.iter().any(|e| matches!(e, Event::Tsumo { .. }));
                if !still || !done.is_empty() {
                    pending = None;
                }
                if fresh && done.is_empty() && g.state() == &idx && still {
                    for d in g.decisions() {
                        let ron = d.choices.contains(&Action::Ron);
                        assert_eq!(
                            ron,
                            by[usize::from(d.seat)].is_some(),
                            "seed {seed}: ron option of {}",
                            d.seat
                        );
                        seen.passed += usize::from(ron);
                    }
                }
                continue;
            }
            let (mut step, mut pay) = (0u8, 0i64);
            for (i, h) in horas.iter().enumerate() {
                let x = by[usize::from(h.actor)]
                    .unwrap_or_else(|| panic!("seed {seed}: ron by {} not foreseen", h.actor));
                assert_eq!(
                    (x.han, x.fu, x.yakuman),
                    (h.han, h.fu, h.yakuman),
                    "seed {seed}"
                );
                assert_eq!(x.han_step, step_of(h.limit, h.han), "seed {seed}");
                if i == 0 {
                    assert_eq!(
                        x.pay,
                        -i64::from(h.deltas[usize::from(seat)]),
                        "seed {seed}: {h:?}"
                    );
                }
                step = step.max(x.han_step);
                pay -= i64::from(h.deltas[usize::from(seat)]);
                seen.ura += usize::from(
                    !h.ura_indicators.is_empty()
                        && h.yaku.iter().any(|y| y.yaku == mj_core::yaku::Yaku::Ura),
                );
            }
            assert_eq!(total, Some((step, pay)), "seed {seed}: total");
            pending = None;
            seen.rons += 1;
            seen.double += usize::from(horas.len() > 1);
        }
    }
    seen
}

#[test]
fn deal_in_matches_every_ron() {
    for (rules, games) in [
        (presets::tenhou_sanma(), 300),
        (presets::mjsoul_sanma(), 200),
        (presets::tenhou_sanma_v1(), 100),
        (presets::test_yonma(), 100),
        (presets::fever_sanma(), 1000),
    ] {
        let s = check(rules, games);
        println!("{s:?}");
        assert!(s.rons > 100 && s.passed > 0, "{s:?}");
    }
}

#[test]
fn han_step_of_step_follows_the_table() {
    for r in [presets::tenhou_sanma(), presets::mjsoul_sanma()] {
        let kiriage = base_and_limit(&r, 4, 30, 0).1 != Limit::None;
        let want: Vec<u8> = [
            1,
            1,
            1,
            2,
            2,
            2,
            3,
            3,
            3,
            if kiriage { 5 } else { 4 },
            5,
            6,
            7,
            8,
            9,
        ]
        .to_vec();
        let got: Vec<u8> = (1..=STEP_BASES.len() as u8)
            .map(|s| han_step_of_step(&r, s))
            .collect();
        assert_eq!(got, want);
        assert_eq!(han_step_of_step(&r, 0), 0);
        assert_eq!(han_step_of_step(&r, 16), 0);
    }
}
