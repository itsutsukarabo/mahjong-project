//! スピードアップモードの自己対戦（設計 §9 の 3 の、エンジンだけの形）：受け付けの順を種から乱数で決める道具 `Scheduler` で、
//! 開いている判断ポイント・DrawOpen・持ち時間切れ・遅れた申し出を混ぜて渡す。止まらない・panic しない・点の合計・予告牌が
//! 出ることを見る（牌譜の往復と RuleBot の対局は mj-log の speed_log.rs）。ふだんは小さく、`MJ_FULL=1` で多く

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::{Rejected, SpeedDecision, Submit};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use rand_chacha::ChaCha8Rng;
use rand_core::{RngCore, SeedableRng};

fn games() -> u64 {
    if std::env::var("MJ_FULL").is_ok_and(|v| v == "1") {
        200
    } else {
        6
    }
}

fn speed(base: &Rules) -> Rules {
    presets::with(base, "[speed]\nenabled = true\n")
}

#[derive(Default, Debug)]
struct Stats {
    kyokus: usize,
    yokoku: usize,
    yokoku_seen: usize,
    late: usize,
    held: usize,
    hora: usize,
}

/// 1 対局。受け付けの順は種 `seed` から
fn play(rules: &Rules, seed: u64, st: &mut Stats) {
    let calc = ShantenCalc::for_rules(rules);
    let total = rules.points.starting * i32::from(rules.table.num_players);
    let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
    let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0x5bee_d5ee_d);
    // 前に開いていた判断ポイント（遅れた申し出を混ぜる）
    let mut stale: Vec<(u64, SpeedDecision)> = Vec::new();
    let mut steps = 0u32;
    while !g.is_over() {
        steps += 1;
        assert!(steps < 200_000, "seed {seed}: no progress");
        let ki = g.kyoku_idx();
        let k = g.current_kyoku();
        let ds = k.speed_decisions();
        let draw = k.draw_open_window();
        let n = ds.len() + usize::from(draw.is_some());
        // 遅れた申し出を時々（断られて、局は変わらない）
        if !stale.is_empty() && rng.next_u32() % 20 == 0 {
            let (sk, d) = &stale[(rng.next_u32() as usize) % stale.len()];
            if !ds.iter().any(|x| x.seat == d.seat && x.window == d.window) || *sk != ki {
                let before = g.current_kyoku().events().len();
                let r = g.submit(
                    *sk,
                    Submit::Act {
                        seat: d.seat,
                        window: d.window,
                        action: d.choices[0],
                    },
                );
                if r.is_ok() {
                    // 同じ窓が今も開いている（番号が同じ）なら受け付けてよい
                    continue;
                }
                assert!(
                    matches!(r, Err(Rejected::Late | Rejected::NotAChoice)),
                    "{r:?}"
                );
                if g.kyoku_idx() == ki {
                    assert_eq!(g.current_kyoku().events().len(), before);
                }
                st.late += usize::from(r == Err(Rejected::Late));
                continue;
            }
        }
        assert!(
            n > 0,
            "seed {seed}: nothing to submit and the kyoku is not over"
        );
        let i = (rng.next_u32() as usize) % n;
        if i == ds.len() {
            g.submit(
                ki,
                Submit::DrawOpen {
                    window: draw.expect("draw"),
                },
            )
            .expect("DrawOpen");
        } else {
            let d = &ds[i];
            stale.push((ki, d.clone()));
            if stale.len() > 50 {
                stale.remove(0);
            }
            let s = if rng.next_u32() % 10 == 0 {
                Submit::Timeout {
                    seat: d.seat,
                    window: d.window,
                }
            } else {
                let hand = k.concealed_counts(d.seat);
                let melds = k.melds(d.seat).len() as u8;
                Submit::Act {
                    seat: d.seat,
                    window: d.window,
                    action: greedy_choice(&mut rng, &d.choices, &hand, melds, &calc, 40),
                }
            };
            match g.submit(ki, s) {
                Ok(()) => {}
                Err(Rejected::Held) => st.held += 1,
                Err(e) => panic!("seed {seed}: {s:?} {e:?}"),
            }
        }
    }
    let mut rake = 0i32;
    for ev in g.kyokus() {
        st.kyokus += 1;
        for e in ev {
            match e {
                Event::Yokoku { seen, .. } => {
                    st.yokoku += 1;
                    st.yokoku_seen += usize::from(*seen);
                }
                Event::Hora(_) => st.hora += 1,
                Event::KyokuEnd(k) => {
                    rake += k.rake.as_ref().map_or(0, |r| r.iter().sum::<i32>());
                    let s = k.scores.iter().sum::<i32>()
                        + k.kyotaku as i32 * rules.points.riichi_deposit
                        + rake;
                    assert_eq!(s, total, "seed {seed}");
                }
                _ => {}
            }
        }
    }
    let _ = Action::Pass;
}

#[test]
fn random_submission_orders_play_through() {
    for (name, base) in [
        ("tenhou-yonma", presets::tenhou_yonma()),
        ("tenhou-sanma", presets::tenhou_sanma()),
        ("fever-sanma", presets::fever_sanma()),
    ] {
        let rules = speed(&base);
        let mut st = Stats::default();
        for seed in 0..games() {
            play(&rules, seed, &mut st);
        }
        println!("{name}: {st:?}");
        assert!(st.kyokus > 0 && st.hora > 0, "{name}: {st:?}");
        assert!(st.yokoku > 0, "{name}: no yokoku in {st:?}");
    }
}
