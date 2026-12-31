//! 段 2 の T3（CUSTOM_TILES_PLAN §4.5・§11 の T3）：1 種類 5〜8 枚の牌がある卓で、RuleBot 同士が止まらずに打ち終え、
//! 牌の数が合い、珍しい局面の数え方（stats.rs）が壊れないこと。5 枚以上の卓は今の詳細設定からは作れないので、ルールを直に組む

use mj_bots::RuleBot;
use mj_bots::stats::{game_seat_stats, rare_events};
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::rules::{Rules, presets};

/// 天鳳三麻の筒子を 6 枚、索子を 5 枚、字牌を 8 枚にした卓（validate は通さない）
fn many() -> Rules {
    let mut r = presets::with(&presets::tenhou_sanma(), "[table]\nlength = 'single'");
    for n in 1..=9 {
        r.tiles.copies.insert(format!("{n}p"), 6);
        r.tiles.copies.insert(format!("{n}s"), 5);
    }
    for h in ["E", "S", "W", "N", "P", "F", "C"] {
        r.tiles.copies.insert(h.into(), 8);
    }
    r
}

fn play(rules: &Rules, seed: u64) -> Vec<Vec<Event>> {
    let bot = RuleBot::new(rules);
    let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
    let mut steps = 0;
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
        steps += 1;
        assert!(steps < 100_000, "game does not terminate");
    }
    g.kyokus().map(|k| k.to_vec()).collect()
}

#[test]
fn rulebot_plays_on_a_table_with_five_to_eight_of_a_kind() {
    let rules = many();
    let mut hora = 0;
    let mut kans_from_many = 0;
    let mut kyokus = 0;
    for seed in 0..16 {
        let a = play(&rules, seed);
        assert_eq!(a, play(&rules, seed), "deterministic");
        for ev in &a {
            kyokus += 1;
            hora += usize::from(ev.iter().any(|e| matches!(e, Event::Hora(_))));
            for e in ev {
                if let Event::Ankan { consumed, .. } = e {
                    assert_eq!(consumed.len(), 4, "an ankan shows four tiles");
                    kans_from_many += 1;
                }
            }
            // 珍しい局面の数え方が止まらない
            let _ = rare_events(ev);
        }
        let stats = game_seat_stats(a.iter().map(|v| v.as_slice()), 3);
        assert_eq!(stats.len(), 3);
    }
    assert!(kyokus >= 16, "{kyokus}");
    assert!(hora > 0, "hora in {hora} / {kyokus} kyoku");
    // 字牌 8 枚の卓では暗槓が起きる（4 枚の卓より多い）
    assert!(kans_from_many > 0, "{kans_from_many}");
}
