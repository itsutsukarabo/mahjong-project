//! 観測を作る所のシャンテン数・待ちの覚え（`ShantenCalc::with_memo`、CURRICULUM_V2 §18.5）が、答えを 1 ビットも変えないこと。
//! 覚える観測（`Observer::new`。行をまたいで同じものを使い、行ごとに忘れる）と覚えない観測（`Observer::without_memo`）で、
//! 同じ局面の `observe`・`observe_x`・`observe_with_x`・`observe_with_x3` の全部の欄を比べる（f32 はビットで比べる）。
//! ルールは天鳳三麻・雀魂三麻の今の版と凍結の v1、フィーバー三麻、天鳳四麻。打ち手は `policy::greedy_choice`。

use mj_core::game::{Game, WallSource};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_features::obs::{Observer, RewardInput};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

/// 比べた判断の数
fn compare(rules: &Rules, games: u64) -> u64 {
    let memo = Observer::new(rules);
    let plain = Observer::without_memo(rules);
    assert!(
        memo.memo_on() && !plain.memo_on(),
        "the two observers must differ"
    );
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let reward = RewardInput::default();
    let mut rng = ChaCha8Rng::seed_from_u64(0x3e30);
    let mut n = 0u64;
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(0x3e30_0000 + seed));
        while !g.is_over() {
            let k = g.current_kyoku();
            let mut acts = Vec::new();
            for d in g.decisions() {
                let ev = k.events();
                // Debug の文字は f32 の -0.0 と 0.0 も分ける
                let same = |a: String, b: String, what: &str| {
                    assert!(a == b, "{what} differs at seed {seed}, decision {n}");
                };
                same(
                    format!("{:?}", memo.observe(ev, d.seat, &d.choices, &reward)),
                    format!("{:?}", plain.observe(ev, d.seat, &d.choices, &reward)),
                    "observe",
                );
                same(
                    format!("{:?}", memo.observe_x(ev, d.seat, &d.choices)),
                    format!("{:?}", plain.observe_x(ev, d.seat, &d.choices)),
                    "observe_x",
                );
                same(
                    format!("{:?}", memo.observe_with_x(ev, d.seat, &d.choices, &reward)),
                    format!(
                        "{:?}",
                        plain.observe_with_x(ev, d.seat, &d.choices, &reward)
                    ),
                    "observe_with_x",
                );
                same(
                    format!(
                        "{:?}",
                        memo.observe_with_x3(ev, d.seat, &d.choices, &reward)
                    ),
                    format!(
                        "{:?}",
                        plain.observe_with_x3(ev, d.seat, &d.choices, &reward)
                    ),
                    "observe_with_x3",
                );
                n += 1;
                let hand = k.concealed_counts(d.seat);
                let melds = k.melds(d.seat).len() as u8;
                acts.push((
                    d.seat,
                    greedy_choice(&mut rng, &d.choices, &hand, melds, &calc, 30),
                ));
            }
            g.step(&acts).expect("legal");
        }
    }
    n
}

#[test]
fn memo_gives_the_same_observations() {
    // フィーバー三麻は 1 対局の判断が少ない（1 対局 82）ので多めに回す
    let full = if std::env::var_os("MJ_FULL").is_some() {
        5
    } else {
        1
    };
    for (i, (rules, games)) in [
        (presets::tenhou_sanma(), 2),
        (presets::mjsoul_sanma(), 2),
        (presets::tenhou_sanma_v1(), 2),
        (presets::mjsoul_sanma_v1(), 2),
        (presets::fever_sanma(), 8),
        (presets::tenhou_yonma(), 1),
    ]
    .iter()
    .enumerate()
    {
        let n = compare(rules, games * full);
        eprintln!("rules {i}: {n} decisions");
        assert!(n > 200, "rules {i}: only {n} decisions");
    }
}
