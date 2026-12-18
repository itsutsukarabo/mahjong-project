//! 待ち・シャンテン数をフィーバーの和了の形に合わせても（FEVER_RULES_PLAN §18）、天鳳三麻・雀魂三麻の観測の値が 1 ビットも変わらないこと。
//! 観測の全部の配列（`observe` の `policy`・`events`・`mask`・`critic`・`aux`・`cand_x`・`cand_waits`・`opp_facts`・`opp_facts_ext`・`table_facts` と
//! シャンテン数、`observe_with_x` の `state_x`・`events_x`・`tile_x`・`act_x`）の指紋を、直す前のコードで取った値と比べる。
//! 打ち手は `policy::greedy_choice`（RuleBot を変えても、この値は変わらない）。
//! 観測をわざと変えたとき（D-147 に反しないことをオーナーに確かめてから）だけ、値を取り直す。

use mj_core::game::{Game, WallSource};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_features::obs::{Observer, RewardInput};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

/// （判断の数、待ちのある打牌の候補の数、今の配列の指紋、足した配列の指紋）
fn digest(rules: &Rules, games: u64) -> (u64, u64, u64, u64) {
    let obs = Observer::new(rules);
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let reward = RewardInput::default();
    let (mut n, mut waits) = (0u64, 0u64);
    let (mut now, mut added) = (0xcbf2_9ce4_8422_2325u64, 0xcbf2_9ce4_8422_2325u64);
    let mix = |h: &mut u64, x: u64| *h = (*h ^ x).wrapping_mul(0x0100_0000_01b3);
    let mut rng = ChaCha8Rng::seed_from_u64(0xf15);
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(0xf15_0000 + seed));
        while !g.is_over() {
            let k = g.current_kyoku();
            let mut acts = Vec::new();
            for d in g.decisions() {
                let (o, x) = obs.observe_with_x(k.events(), d.seat, &d.choices, &reward);
                n += 1;
                waits += o.cand_waits.iter().filter(|&&w| w != 0).count() as u64;
                let floats = [
                    &o.policy,
                    &o.critic,
                    &o.aux,
                    &o.cand_x,
                    &o.opp_facts,
                    &o.opp_facts_ext,
                    &o.table_facts,
                ];
                for v in floats.into_iter().flatten() {
                    mix(&mut now, u64::from(v.to_bits()));
                }
                for v in o.events.iter().flatten() {
                    mix(&mut now, *v as u64);
                }
                for v in &o.mask {
                    mix(&mut now, u64::from(*v));
                }
                for v in &o.cand_waits {
                    mix(&mut now, *v);
                }
                mix(&mut now, o.shanten as u64);
                for v in x.state_x.iter().chain(&x.tile_x).chain(&x.act_x) {
                    mix(&mut added, u64::from(v.to_bits()));
                }
                for v in &x.events_x {
                    mix(&mut added, *v as u64);
                }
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
    (n, waits, now, added)
}

#[test]
fn tenhou_and_mjsoul_observations_are_unchanged() {
    let full = std::env::var_os("MJ_FULL").is_some();
    let games = if full { 40 } else { 2 };
    let got = [
        // 指紋は直す前の値で取った：凍結した名前で回す（2026-12-18 の三麻のルールの値の直しの前の値。凍結した名前、SANMA_RULES_FIX_PLAN §2）
        digest(&presets::tenhou_sanma_v1(), games),
        digest(&presets::mjsoul_sanma_v1(), games),
    ];
    assert_eq!(got, if full { WANT_40 } else { WANT_2 }, "{got:#x?}");
}

/// 2 対局ずつ（ふだんの検査。`WANT_40` と同じ列の始めの 2 対局）
const WANT_2: [(u64, u64, u64, u64); 2] = [
    (0x31a, 0x93, 0x5b9c_d1ff_25d3_7dec, 0xffe5_acd6_9f6a_f54d),
    (0x31a, 0x93, 0xddf4_ef7b_0706_36e1, 0x94b3_9aef_2288_1ea7),
];

/// 40 対局ずつ。直す前のコード（219e038）で取った値（`MJ_FULL=1 cargo test --release -p mj-features --test f15_obs_unchanged`）
const WANT_40: [(u64, u64, u64, u64); 2] = [
    (0x3e88, 0xb0f, 0x9387_0c30_8265_74ca, 0x3426_bb21_1324_c3d2),
    (0x41a3, 0xb9f, 0xacc7_ce64_7d7a_cead, 0x0a2e_b88c_0576_4998),
];

/// 直した名前（`tenhou-sanma`・`mjsoul-sanma`、SANMA_RULES_FIX_PLAN §1）の観測の指紋の記録。
/// 直した値で観測が変わったら（本場の額・後めくりのドラ・4 枚使いの単騎など）ここが落ちる。
/// 新① からの学習はこの名前で回すので、観測をわざと変えたとき（D-147 の考え方でオーナーに確かめてから）だけ値を取り直す
#[test]
fn current_names_observations_are_recorded() {
    let full = std::env::var_os("MJ_FULL").is_some();
    let games = if full { 40 } else { 2 };
    let got = [
        digest(&presets::tenhou_sanma(), games),
        digest(&presets::mjsoul_sanma(), games),
    ];
    assert_eq!(got, if full { NOW_40 } else { NOW_2 }, "{got:#x?}");
}

/// 2 対局ずつ（ふだんの検査）
const NOW_2: [(u64, u64, u64, u64); 2] = [
    (0x31a, 0x93, 0x53c2_e07a_a875_7445, 0x228c_dcc4_ba9c_85e6),
    (0x31a, 0x93, 0x1a55_b01d_d2b5_7445, 0x228c_dcc4_ba9c_85e6),
];

/// 40 対局ずつ（2805bcb で取った値。`MJ_FULL=1 cargo test --release -p mj-features --test f15_obs_unchanged`）
const NOW_40: [(u64, u64, u64, u64); 2] = [
    (0x43af, 0xbd3, 0x0283_e69f_eab1_161a, 0xd2a7_1b9d_884e_e674),
    (0x43af, 0xbd3, 0x73d1_7453_bb91_161a, 0xd2a7_1b9d_884e_e674),
];
