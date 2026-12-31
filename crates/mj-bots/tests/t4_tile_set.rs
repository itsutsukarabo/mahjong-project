//! 段 2 の T4（CUSTOM_TILES_PLAN §2.3・§5）：牌の設定 `tiles.set` の卓（金・銀・虹の牌と効果 1・2・7・8）で、RuleBot 同士が止まらずに
//! 打ち終え、牌の効果のドラ（役 `TileDora`）と祝儀（内訳 `tile`・`tile_mul`・`score_digit`）が付き、同じ種で同じ局になること。
//! 牌の設定の卓は今の詳細設定・プリセットからは作れないので、ルールを直に組む

use mj_bots::RuleBot;
use mj_bots::stats::{game_seat_stats, rare_events};
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::rules::{KitaMode, Manzu, RedFives, Rules, TileColor, TileSetRow, presets};
use mj_core::yaku::Yaku;

fn row(tile: &str, color: TileColor, count: u8, effects: &[(u16, u32)]) -> TileSetRow {
    TileSetRow {
        tile: tile.into(),
        color,
        count,
        effects: effects.to_vec(),
    }
}

/// 天鳳三麻の牌を牌の設定で書き、5p・7s・東・白の一部を色の牌にした卓（祝儀あり）
fn set_table() -> Rules {
    let mut r = presets::with(&presets::tenhou_sanma(), "[table]\nlength = 'single'");
    r.tiles.manzu = Manzu::All;
    r.tiles.red_fives = RedFives { m: 0, p: 0, s: 0 };
    r.kita.mode = KitaMode::None;
    r.chips.enabled = true;
    let colored = [
        row("5p", TileColor::Gold, 2, &[(1, 1), (2, 2)]),
        row("7s", TileColor::Silver, 1, &[(7, 0)]),
        row("E", TileColor::Rainbow, 1, &[(8, 0)]),
        row("P", TileColor::Red, 1, &[(1, 2)]),
    ];
    let mut kinds: Vec<String> = vec!["1m".into(), "9m".into()];
    for s in ["p", "s"] {
        for n in 1..=9 {
            kinds.push(format!("{n}{s}"));
        }
    }
    for h in ["E", "S", "W", "N", "P", "F", "C"] {
        kinds.push(h.into());
    }
    for k in kinds {
        let c: u8 = colored
            .iter()
            .filter(|x| x.tile == k)
            .map(|x| x.count)
            .sum();
        r.tiles.set.push(row(&k, TileColor::Plain, 4 - c, &[]));
    }
    r.tiles.set.extend(colored);
    r.validate().expect("a valid tile set table");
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
fn rulebot_plays_on_a_tile_set_table_with_effects() {
    let rules = set_table();
    let (mut kyokus, mut hora, mut tile_dora, mut tile_chips) = (0, 0, 0, 0);
    let mut kinds = std::collections::BTreeSet::new();
    for seed in 0..24 {
        let a = play(&rules, seed);
        assert_eq!(a, play(&rules, seed), "deterministic");
        for ev in &a {
            kyokus += 1;
            for e in ev {
                match e {
                    Event::Hora(h) => {
                        hora += 1;
                        // 牌の設定の卓では、今の赤の翻（Aka・RedSeven・RainbowSeven）は出ない
                        assert!(h.yaku.iter().all(|y| !matches!(
                            y.yaku,
                            Yaku::Aka | Yaku::RedSeven | Yaku::RainbowSeven
                        )));
                        tile_dora += usize::from(h.yaku.iter().any(|y| y.yaku == Yaku::TileDora));
                    }
                    Event::KyokuEnd(end) => {
                        for c in &end.chip_items {
                            kinds.insert(c.kind);
                            tile_chips += usize::from(c.kind == "tile");
                            assert_eq!(c.pai.is_some(), c.kind == "tile", "{c:?}");
                        }
                        assert_eq!(end.chip_deltas.iter().sum::<i32>(), 0);
                    }
                    _ => {}
                }
            }
            let _ = rare_events(ev);
        }
        let stats = game_seat_stats(a.iter().map(|v| v.as_slice()), 3);
        assert_eq!(stats.len(), 3);
    }
    assert!(
        hora > 0 && tile_dora > 0,
        "hora {hora}, tile_dora {tile_dora} / {kyokus} kyoku"
    );
    assert!(tile_chips > 0, "{kinds:?}");
}
