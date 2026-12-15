//! ③ の注釈の「半荘の最後の着順の予測」（2026-12-10、オーナーの判断 案 A）：`game::after_kyoku` が、無作為な半荘の実際の局の後の状態
//! （次の局の始まり・半荘の終わり）と一致すること。オーラス・トビ・連荘・西入・荒牌流局の親の聴牌と不聴を通る

use mj_core::event::Event;
use mj_core::game::{AfterKyoku, Game, KyokuResult, WallSource, after_kyoku};
use mj_core::policy::{greedy_choice, uniform_choice};
use mj_core::rules::presets;
use mj_core::shanten::ShantenCalc;
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

#[derive(Default, Debug)]
struct Seen {
    checked: usize,
    oorasu: usize,
    tobi: usize,
    renchan: usize,
    west: usize,
    draw_oya_tenpai: usize,
    draw_oya_noten: usize,
    hora: usize,
    end: usize,
}

#[test]
fn after_kyoku_matches_the_engine_on_random_hanchan() {
    let rules = presets::tenhou_sanma();
    let n = usize::from(rules.table.num_players);
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let games = 400u64;
    let mut seen = Seen::default();
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0x5eed);
        // 半分は和了・鳴きの多い打ち手、半分は無作為（流局・トビ・西入を通す）
        let biased = seed % 2 == 0;
        while !g.is_over() {
            let start = g.state().clone();
            let acts: Vec<_> = g
                .decisions()
                .iter()
                .map(|d| {
                    let a = if biased {
                        let k = g.current_kyoku();
                        let hand = k.concealed_counts(d.seat);
                        let melds = k.melds(d.seat).len() as u8;
                        greedy_choice(&mut rng, &d.choices, &hand, melds, &calc, 30)
                    } else {
                        uniform_choice(&mut rng, &d.choices)
                    };
                    (d.seat, a)
                })
                .collect();
            g.step(&acts).expect("legal step");
            let done = g.recently_finished();
            if done.is_empty() && !g.is_over() {
                continue;
            }
            assert!(done.len() <= 1, "one kyoku ends per step");
            // 終局したときは終わった局が今の局のまま
            let k = done.last().unwrap_or_else(|| g.current_kyoku());
            let o = k.outcome().expect("finished kyoku has an outcome").clone();
            let abortive = k.events().iter().any(|e| {
                matches!(e, Event::Ryukyoku(r) if r.reason.as_str() != "exhaustive" && r.reason.as_str() != "nagashi_mangan")
            });
            if abortive {
                continue;
            }
            let result = if o.hora {
                KyokuResult::Hora { oya_won: o.renchan }
            } else {
                KyokuResult::Exhaustive {
                    oya_tenpai: o.oya_tenpai,
                }
            };
            let got = after_kyoku(&rules, &start, &o.scores, o.kyotaku_next, result);
            seen.checked += 1;
            let regular_last = start.bakaze == 1 && usize::from(start.kyoku_num) + 1 == n;
            seen.oorasu += usize::from(regular_last);
            seen.west += usize::from(start.bakaze == 2);
            seen.hora += usize::from(o.hora);
            if !o.hora {
                seen.draw_oya_tenpai += usize::from(o.oya_tenpai);
                seen.draw_oya_noten += usize::from(!o.oya_tenpai);
            }
            if g.is_over() {
                let end = g.end().unwrap();
                let mut want = end.clone();
                want.chips_total = vec![0; n];
                assert_eq!(got, AfterKyoku::End(want), "seed {seed}: end");
                seen.end += 1;
                seen.tobi += usize::from(end.tobi.contains(&true));
            } else {
                assert_eq!(
                    got,
                    AfterKyoku::Next(g.state().clone()),
                    "seed {seed}: next kyoku"
                );
                seen.renchan += usize::from(g.state().oya == start.oya);
            }
        }
    }
    eprintln!("{seen:?}");
    for (name, v) in [
        ("oorasu", seen.oorasu),
        ("tobi", seen.tobi),
        ("renchan", seen.renchan),
        ("west", seen.west),
        ("draw_oya_tenpai", seen.draw_oya_tenpai),
        ("draw_oya_noten", seen.draw_oya_noten),
        ("hora", seen.hora),
        ("end", seen.end),
    ] {
        assert!(v > 0, "{name} not covered: {seen:?}");
    }
}
