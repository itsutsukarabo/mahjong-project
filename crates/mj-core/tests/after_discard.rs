//! 赤の口（FEVER_RULES_PLAN §25 の 6）：`SeatView::after_discard` が、エンジンで実際にその牌を切った後の見え方の手・赤 5・
//! 赤 7・虹 7 の数と同じ（天鳳三麻の赤 5、フィーバー三麻の赤 7・虹 7 を含む自己対戦の全部の打牌）

use mj_core::action::Action;
use mj_core::game::{Game, WallSource};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

fn check(rules: Rules, games: u64) -> (usize, usize) {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let (mut n, mut marked) = (0, 0);
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0xad);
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
                let tile = match a {
                    Action::Dahai { tile, .. } | Action::Reach { tile, .. } => Some(tile),
                    _ => None,
                };
                if let Some(t) = tile {
                    let v = k.seat_view(d.seat);
                    let after = v.after_discard(t).expect("the tile is in the hand");
                    want = Some((d.seat, t, after));
                }
                acts.push((d.seat, a));
            }
            let idx = g.state().clone();
            let before = k.events().len();
            g.step(&acts).expect("legal step");
            let Some((seat, t, after)) = want else {
                continue;
            };
            // 同じ局の中で、打牌の後に自分がツモ・鳴き・抜きをしていないときだけ比べる（選択肢が 1 つの判断はエンジンが進める）
            if !g.recently_finished().is_empty() || g.state() != &idx {
                continue;
            }
            let moved = g.current_kyoku().events()[before..]
                .iter()
                .skip(1)
                .any(|e| {
                    use mj_core::event::Event;
                    match e {
                        Event::Tsumo { actor, .. }
                        | Event::Chi { actor, .. }
                        | Event::Pon { actor, .. }
                        | Event::Daiminkan { actor, .. }
                        | Event::Ankan { actor, .. }
                        | Event::Kakan { actor, .. }
                        | Event::Kita { actor, .. } => *actor == seat,
                        _ => false,
                    }
                });
            if moved {
                continue;
            }
            let got = g.current_kyoku().seat_view(seat);
            assert_eq!(after.hand, got.hand, "seed {seed}: {t}");
            assert_eq!(after.aka, got.aka, "seed {seed}: {t}");
            assert_eq!(after.ext.red_sevens, got.ext.red_sevens, "seed {seed}: {t}");
            assert_eq!(
                after.ext.rainbow_sevens, got.ext.rainbow_sevens,
                "seed {seed}: {t}"
            );
            n += 1;
            marked += usize::from(
                t.variant() != mj_core::tile::Variant::Pocchi
                    && t.to_string() != t.kind().to_string(),
            );
        }
    }
    (n, marked)
}

#[test]
fn after_discard_matches_the_engine_tenhou_sanma() {
    let (n, marked) = check(presets::tenhou_sanma(), 30);
    assert!(n > 5000 && marked > 50, "{n} {marked}");
}

#[test]
fn after_discard_matches_the_engine_fever_sanma() {
    let (n, marked) = check(presets::fever_sanma(), 150);
    assert!(n > 5000 && marked > 50, "{n} {marked}");
}
