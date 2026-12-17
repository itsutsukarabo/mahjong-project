//! 観測の新しい版の足した配列（`Observer::observe_x`、OBS_V2_PLAN §7）の検査。
//! 1. 長さ・有限・決定論、`events_x` が `events` と同じ長さ
//! 2. 漏れの検査：隠れた欄（他家の手牌・他家のツモ・山・めくっていない表示牌・裏ドラ）を書き換えても 4 つの配列が同じ
//! 3. 自分のフリテンの欄（`state_x` の先頭 3 つ）が、エンジンのフリテン（`Kyoku::furiten_flags`）と同じ（13 枚形の判断）
//! 4. 今の配列（`observe`）は `observe_x` を呼んでも変わらない（別の関数なので、同じ Observer で前後に呼んで比べる）

use mj_bots::RuleBot;
use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::policy::uniform_choice;
use mj_core::rules::{Rules, presets};
use mj_core::tile::Tile;
use mj_core::wall::uniform_below;
use mj_features::obs::{
    ACT_X, ACT_X_PER, Observation, Observer, RewardInput, STATE_X, TILE_X, TILE_X_PER,
    TILE_X_PER_WIDE,
};
use mj_features::wide::is_wide;
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

fn random_tile(rng: &mut ChaCha8Rng, rules: &Rules) -> Tile {
    let all = mj_core::wall::tile_multiset(&rules.tiles);
    all[uniform_below(rng, all.len() as u32) as usize]
}

fn hide_shuffled(events: &[Event], seat: u8, rules: &Rules, rng: &mut ChaCha8Rng) -> Vec<Event> {
    events
        .iter()
        .map(|e| match e {
            Event::KyokuStart(s) => {
                let mut s = s.clone();
                for (p, h) in s.tehais.iter_mut().enumerate() {
                    if p != usize::from(seat) {
                        for t in h.iter_mut() {
                            *t = random_tile(rng, rules);
                        }
                    }
                }
                for t in s.pile.iter_mut() {
                    *t = random_tile(rng, rules);
                }
                for t in s.rinshan.iter_mut() {
                    *t = random_tile(rng, rules);
                }
                for t in s.dora_indicators.iter_mut().skip(1) {
                    *t = random_tile(rng, rules);
                }
                for t in s.ura_indicators.iter_mut() {
                    *t = random_tile(rng, rules);
                }
                Event::KyokuStart(s)
            }
            Event::Tsumo { actor, rinshan, .. } if *actor != seat => Event::Tsumo {
                actor: *actor,
                pai: random_tile(rng, rules),
                rinshan: *rinshan,
            },
            other => other.clone(),
        })
        .collect()
}

#[derive(Default, Debug)]
struct Seen {
    points: usize,
    furiten: [usize; 3],
    tenpai_cands: usize,
    win_slots: usize,
    after_fever_win: usize,
}

/// 方策が読む配列（critic・補助の答えを除く）
fn visible(o: &Observation) -> [Vec<f32>; 5] {
    let events = o.events.iter().flatten().map(|&t| f32::from(t)).collect();
    let mask = o.mask.iter().map(|&m| f32::from(u8::from(m))).collect();
    [
        o.policy.clone(),
        events,
        o.cand_x.clone(),
        o.fever_x.clone(),
        mask,
    ]
}

/// フィーバーの和了の後の全部の時点で、3 つの席の見える配列が隠れた牌（まだめくっていない牌・まだ見えていないカン裏も）に
/// よらない
fn no_leak_after_fever_wins(
    obs: &Observer,
    rules: &Rules,
    events: &[Event],
    rng: &mut ChaCha8Rng,
) -> usize {
    let first = events.iter().position(|e| matches!(e, Event::Hora(_)));
    let times = first.unwrap_or(events.len()) + 1..events.len();
    for n in times.clone() {
        for seat in 0..3 {
            let ev = &events[..n];
            let hidden = hide_shuffled(ev, seat, rules, rng);
            let reward = RewardInput::default();
            assert_eq!(
                visible(&obs.observe(ev, seat, &[], &reward)),
                visible(&obs.observe(&hidden, seat, &[], &reward)),
                "event {n} seat {seat}"
            );
            assert_eq!(
                obs.observe_x(ev, seat, &[]),
                obs.observe_x(&hidden, seat, &[])
            );
        }
    }
    times.len()
}

fn check(rules: Rules, games: u64, random: bool) -> Seen {
    let bot = RuleBot::new(&rules);
    let obs = Observer::new(&rules);
    let obs2 = Observer::new(&rules);
    let mut rng = ChaCha8Rng::seed_from_u64(7);
    let reward = RewardInput::default();
    let mut seen = Seen::default();
    let wide = is_wide(&rules);
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        while !g.is_over() {
            let k = g.current_kyoku();
            let mut acts = Vec::new();
            for d in g.decisions() {
                seen.points += 1;
                let events = k.events();
                let before = obs.observe(events, d.seat, &d.choices, &reward);
                let x = obs.observe_x(events, d.seat, &d.choices);
                assert_eq!(before, obs.observe(events, d.seat, &d.choices, &reward));
                assert_eq!(x.state_x.len(), STATE_X);
                assert_eq!(
                    x.tile_x.len(),
                    if wide { 44 * TILE_X_PER_WIDE } else { TILE_X }
                );
                assert_eq!(
                    x.act_x.len(),
                    if wide { ACT_X + 6 * ACT_X_PER } else { ACT_X }
                );
                assert_eq!(x.events_x.len(), before.events.len());
                assert!(
                    x.state_x
                        .iter()
                        .chain(&x.tile_x)
                        .chain(&x.act_x)
                        .all(|v| v.is_finite())
                );
                assert_eq!(
                    x,
                    obs2.observe_x(events, d.seat, &d.choices),
                    "deterministic"
                );
                let hidden = hide_shuffled(events, d.seat, &rules, &mut rng);
                assert_eq!(
                    x,
                    obs.observe_x(&hidden, d.seat, &d.choices),
                    "observe_x leaked hidden information"
                );
                // 天鳳三麻・四麻の `observe` の漏れは `observation.rs` が見る
                if rules.fever.enabled() {
                    let h = obs.observe(&hidden, d.seat, &d.choices, &reward);
                    assert_eq!(visible(&before), visible(&h), "observe leaked");
                }
                let hand: u32 = k
                    .concealed_counts(d.seat)
                    .iter()
                    .map(|&c| u32::from(c))
                    .sum();
                let own_draw =
                    matches!(events.last(), Some(Event::Tsumo { actor, .. }) if *actor == d.seat);
                if hand % 3 == 1 || own_draw {
                    let f = k.furiten_flags(d.seat);
                    for i in 0..3 {
                        if (x.state_x[i] == 1.0) != f[i] {
                            for e in &events[events.len().saturating_sub(12)..] {
                                eprintln!("  {e:?}");
                            }
                            eprintln!("  hand {:?}", k.concealed(d.seat));
                        }
                        assert_eq!(
                            x.state_x[i] == 1.0,
                            f[i],
                            "seed {seed} seat {} event {}: furiten {i}",
                            d.seat,
                            events.len()
                        );
                        seen.furiten[i] += usize::from(f[i]);
                    }
                }
                seen.tenpai_cands += x
                    .tile_x
                    .chunks(if wide { TILE_X_PER_WIDE } else { TILE_X_PER })
                    .filter(|c| c[20..TILE_X_PER].iter().any(|v| *v != 0.0))
                    .count();
                seen.win_slots += usize::from(x.act_x[0] == 1.0 || x.act_x[ACT_X_PER] == 1.0);
                let mut act = if random {
                    uniform_choice(&mut rng, &d.choices)
                } else {
                    bot.choose(k, d)
                };
                // 和了を半分見送って、同巡・立直後のフリテンを通す
                if act == Action::Ron
                    && uniform_below(&mut rng, 2) == 0
                    && d.choices.contains(&Action::Pass)
                {
                    act = Action::Pass;
                }
                acts.push((d.seat, act));
            }
            g.step(&acts).expect("legal");
        }
        if wide {
            for events in g.kyokus() {
                seen.after_fever_win += no_leak_after_fever_wins(&obs, &rules, events, &mut rng);
            }
        }
    }
    seen
}

#[test]
fn observe_x_sanma() {
    let s = check(presets::tenhou_sanma(), 12, false);
    eprintln!("{s:?}");
    assert!(s.furiten.iter().all(|&c| c > 0), "{s:?}");
    assert!(s.tenpai_cands > 0 && s.win_slots > 0, "{s:?}");
    let r = check(presets::mjsoul_sanma(), 4, true);
    eprintln!("{r:?}");
}

#[test]
fn observe_x_yonma() {
    let s = check(presets::test_yonma(), 8, false);
    eprintln!("{s:?}");
    assert!(s.furiten.iter().all(|&c| c > 0), "{s:?}");
    assert!(s.tenpai_cands > 0 && s.win_slots > 0, "{s:?}");
}

#[test]
fn observe_x_fever() {
    let s = check(presets::fever_sanma(), 5, false);
    eprintln!("{s:?}");
    assert!(s.tenpai_cands > 0 && s.after_fever_win > 0, "{s:?}");
    check(presets::fever_sanma(), 1, true);
}

/// フィーバーの和了は少ないので、観測を作らずに局を進めて、和了のあった局だけを見る
#[test]
fn nothing_leaks_after_a_fever_win() {
    let rules = presets::fever_sanma();
    let (bot, obs) = (RuleBot::new(&rules), Observer::new(&rules));
    let mut rng = ChaCha8Rng::seed_from_u64(11);
    let (mut times, mut seed) = (0, 100);
    while times < 60 {
        assert!(seed < 400, "{times}");
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        while !g.is_over() {
            let k = g.current_kyoku();
            let acts: Vec<_> = g
                .decisions()
                .iter()
                .map(|d| (d.seat, bot.choose(k, d)))
                .collect();
            g.step(&acts).expect("legal");
        }
        for events in g.kyokus() {
            times += no_leak_after_fever_wins(&obs, &rules, events, &mut rng);
        }
        seed += 1;
    }
    eprintln!("{times} 時点、種 100〜{}", seed - 1);
}
