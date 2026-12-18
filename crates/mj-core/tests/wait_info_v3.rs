//! analysis.rs の立直の点の横の版（FEVER_RULES_PLAN §25 の 3）：`RiichiKind::Single` なら今の関数と同じ値、ダブル立直の時は
//! 立直の列だけが変わり（ダマの列は同じ）、点は下がらない

use mj_core::action::Action;
use mj_core::game::{Game, WallSource};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::TileKind;
use mj_core::yaku::RiichiKind;
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

fn check(rules: Rules, games: u64) -> (usize, usize, usize) {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let (mut n, mut double, mut higher) = (0, 0, 0);
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0x3a);
        while !g.is_over() {
            let k = g.current_kyoku();
            let mut acts = Vec::new();
            for d in g.decisions() {
                if d.choices.iter().any(|c| matches!(c, Action::Dahai { .. })) {
                    let v = k.seat_view(d.seat);
                    let kind = k.riichi_kind_if_declared(d.seat);
                    for t in TileKind::all().filter(|t| v.hand[t.index()] > 0) {
                        let old = v.discard_wait_info(&rules, t);
                        assert_eq!(old, v.discard_wait_info_v3(&rules, t, RiichiKind::Single));
                        let new = v.discard_wait_info_v3(&rules, t, kind);
                        assert_eq!(old.is_some(), new.is_some());
                        if let (Some(o), Some(x)) = (old, new) {
                            n += 1;
                            assert_eq!(o.dama_points, x.dama_points);
                            assert_eq!(o.remaining, x.remaining);
                            assert!(
                                x.riichi_points >= o.riichi_points,
                                "seed {seed}: {o:?} {x:?}"
                            );
                            if kind == RiichiKind::Double {
                                double += 1;
                                higher += usize::from(x.riichi_points > o.riichi_points);
                            } else {
                                assert_eq!(o, x);
                            }
                        }
                    }
                }
                let a = greedy_choice(
                    &mut rng,
                    &d.choices,
                    &k.concealed_counts(d.seat),
                    k.melds(d.seat).len() as u8,
                    &calc,
                    30,
                );
                acts.push((d.seat, a));
            }
            g.step(&acts).expect("legal step");
        }
        let _ = g
            .current_kyoku()
            .seat_view(0)
            .wait_info_v3(&rules, RiichiKind::Single);
    }
    (n, double, higher)
}

#[test]
fn wait_info_v3_is_the_old_value_for_single_and_counts_double_riichi() {
    for (r, games) in [
        (presets::tenhou_sanma(), 300),
        (presets::mjsoul_sanma(), 200),
        (presets::fever_sanma(), 300),
    ] {
        let (n, double, higher) = check(r, games);
        println!("tenpai discards {n}, double-riichi chances {double}, higher {higher}");
        assert!(
            n > 1000 && double > 0 && higher > 0,
            "{n} {double} {higher}"
        );
    }
}
