//! 天鳳の基本（点数は符と翻 `fu_han`）の上で、山の形 `wall.layout = "fixed_rinshan"` を選んだ卓が打てること
//! （要件の文書 4 版 §2.5、CUSTOM_TILES_PLAN §15.2、オーナー 2026-12-28。段 2 の案の確かめで、エンジンは変えていない）

use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, Scoring, WallLayout, presets, rules_from_table, rules_to_table};
use mj_core::shanten::ShantenCalc;
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

fn play(rules: &Rules, seed: u64) -> Game {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
    let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0x5eed);
    let mut steps = 0;
    while !g.is_over() {
        let acts: Vec<_> = g
            .decisions()
            .iter()
            .map(|d| {
                let k = g.current_kyoku();
                let hand = k.concealed_counts(d.seat);
                let melds = k.melds(d.seat).len() as u8;
                (
                    d.seat,
                    greedy_choice(&mut rng, &d.choices, &hand, melds, &calc, 30),
                )
            })
            .collect();
        g.step(&acts).expect("legal step");
        steps += 1;
        assert!(steps < 100_000, "no progress");
    }
    g
}

/// (局, 和了, 嶺上のツモ, 局ごとの嶺上の最大)
fn self_play(rules: &Rules, games: u64) -> (usize, usize, usize, usize) {
    let total = rules.points.starting * i32::from(rules.table.num_players);
    let (mut kyokus, mut hora, mut rinshan, mut most) = (0, 0, 0, 0);
    for seed in 0..games {
        let g = play(rules, seed);
        for ev in g.kyokus() {
            kyokus += 1;
            let mut here = 0;
            for e in ev {
                match e {
                    Event::KyokuEnd(k) => {
                        let s = k.scores.iter().sum::<i32>()
                            + k.kyotaku as i32 * rules.points.riichi_deposit;
                        assert_eq!(s, total, "seed {seed}");
                    }
                    Event::Hora(_) => hora += 1,
                    Event::Tsumo { rinshan: true, .. } => here += 1,
                    _ => {}
                }
            }
            assert!(
                here <= usize::from(rules.wall.rinshan_max),
                "seed {seed}: {here}"
            );
            rinshan += here;
            most = most.max(here);
        }
        assert_eq!(g.end().unwrap().scores.iter().sum::<i32>(), total);
    }
    (kyokus, hora, rinshan, most)
}

/// 天鳳の基本の上の fixed_rinshan。嶺上牌の枚数は今の嶺上ツモの上限と同じ（三麻 8・四麻 4）
fn fixed(base: &Rules) -> Rules {
    let n = base.wall.rinshan_max;
    let r = presets::with(
        base,
        &format!("[wall]\nlayout = 'fixed_rinshan'\nrinshan_tiles = {n}\nrinshan_max = {n}"),
    );
    assert_eq!(r.points.scoring, Scoring::FuHan);
    assert_eq!(r.wall.layout, WallLayout::FixedRinshan);
    assert_eq!(
        rules_from_table(rules_to_table(&r)).unwrap(),
        r,
        "validate を通る"
    );
    r
}

#[test]
fn tenhou_sanma_with_fixed_rinshan_plays() {
    let r = fixed(&presets::tenhou_sanma());
    let (kyokus, hora, rinshan, most) = self_play(&r, 12);
    assert!(
        kyokus >= 12 && hora > 0 && rinshan > 0,
        "{kyokus} {hora} {rinshan}"
    );
    assert!(most <= 8);
}

#[test]
fn tenhou_yonma_with_fixed_rinshan_plays() {
    let r = fixed(&presets::tenhou_yonma());
    let (kyokus, hora, rinshan, _) = self_play(&r, 12);
    assert!(
        kyokus >= 12 && hora > 0 && rinshan > 0,
        "{kyokus} {hora} {rinshan}"
    );
}

#[test]
fn the_other_fixed_rinshan_keys_play_too() {
    for o in [
        "[wall]\nkan_dora_column_drawn = 'kan_without_dora'",
        "[wall]\nhaitei_on_last_rinshan = true",
        "[dora]\nkan_dora_on_kita = false",
    ] {
        let r = presets::with(&fixed(&presets::tenhou_sanma()), o);
        let (kyokus, hora, _, _) = self_play(&r, 4);
        assert!(kyokus >= 4 && hora > 0, "{o}");
    }
}
