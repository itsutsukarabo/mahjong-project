//! D-147：観測を作るコードは、北抜き・暗槓・加槓のイベントの `tsumogiri`（D-146）を読まない。
//! 自己対戦の判断ポイントのうち、局のイベントに北抜き・暗槓・加槓があるものすべてで、欄をそのまま・全部 true・全部 false・反転にした
//! イベント列から作った観測（方策の入力・イベント列・合法手の印・価値関数の入力・補助ラベル・候補の特徴・候補の待ち）がどれも同じ

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::policy::biased_choice;
use mj_core::rules::presets;
use mj_features::obs::{Observer, RewardInput};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

fn set(events: &[Event], f: &dyn Fn(bool) -> bool) -> Vec<Event> {
    events
        .iter()
        .map(|e| {
            let mut e = e.clone();
            match &mut e {
                Event::Kita { tsumogiri, .. }
                | Event::Ankan { tsumogiri, .. }
                | Event::Kakan { tsumogiri, .. } => *tsumogiri = f(*tsumogiri),
                _ => {}
            }
            e
        })
        .collect()
}

#[test]
fn observations_do_not_read_the_tsumogiri_field() {
    let mut checked = 0usize;
    let mut kinds = [0usize; 3];
    for rules in [presets::tenhou_sanma(), presets::mjsoul_sanma()] {
        let obs = Observer::new(&rules);
        let reward = RewardInput::default();
        for seed in 0..2u64 {
            let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0xd147);
            let mut g = Game::new(rules.clone(), WallSource::Seed(500 + seed));
            while !g.is_over() {
                let k = g.current_kyoku();
                let ev = k.events();
                let has = [
                    ev.iter().any(|e| matches!(e, Event::Kita { .. })),
                    ev.iter().any(|e| matches!(e, Event::Ankan { .. })),
                    ev.iter().any(|e| matches!(e, Event::Kakan { .. })),
                ];
                if has.iter().any(|x| *x) {
                    for d in g.decisions() {
                        let base = obs.observe(ev, d.seat, &d.choices, &reward);
                        let variants: [&dyn Fn(bool) -> bool; 3] = [&|_| true, &|_| false, &|b| !b];
                        for f in variants {
                            assert_eq!(obs.observe(&set(ev, f), d.seat, &d.choices, &reward), base);
                        }
                        checked += 1;
                        for (c, h) in kinds.iter_mut().zip(has) {
                            *c += usize::from(h);
                        }
                    }
                }
                let acts: Vec<(u8, Action)> = g
                    .decisions()
                    .iter()
                    .map(|d| (d.seat, biased_choice(&mut rng, &d.choices)))
                    .collect();
                g.step(&acts).unwrap();
            }
        }
    }
    eprintln!(
        "d147 obs: {checked} decisions checked (with kita / ankan / kakan before: {kinds:?})"
    );
    assert!(
        checked > 500 && kinds.iter().all(|&c| c > 0),
        "{checked} {kinds:?}"
    );
}
