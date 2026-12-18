//! 喰い替えで切れない牌（OBS_V3_DESIGN §J.11 の 2）：`kyoku::kuikae_forbidden`。
//!
//! 自己対戦でポン・チーが通った直後の判断の合法の打牌の種類が、手の牌の種類から `kuikae_forbidden` を除いたものと同じ
//! （天鳳三麻・雀魂三麻・フィーバー三麻・四麻〔チーあり〕）。フィーバー三麻は抜きドラの牌を切れない（`kita.discardable = false`）ので、
//! ほかに切れる牌があれば抜きドラの牌の種類も除く（この決まりは手によるので `kuikae_forbidden` には入れない）。
//! 鳴きを増やすため、ポン・チーは選べれば半分選び、ほかの判断の 1/4 は合法手から無作為に選ぶ

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::kuikae_forbidden;
use mj_core::policy::greedy_choice;
use mj_core::rules::{KitaMode, Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{NUM_KINDS, TileKind};
use mj_core::wall::uniform_below;
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;
use std::collections::BTreeSet;

#[derive(Default, Debug)]
struct Count {
    pon: usize,
    chi: usize,
    /// 喰い替えで 1 つ以上の種類が切れなかった
    blocked: usize,
    /// チーの筋の反対側が切れなかった
    suji: usize,
    /// 抜きドラの牌が切れなかった（`kita.discardable = false`）
    nuki: usize,
}

fn run(rules: Rules, games: u64) -> Count {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut c = Count::default();
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0x6a1);
        while !g.is_over() {
            let k = g.current_kyoku();
            let mut acts = Vec::new();
            for d in g.decisions() {
                // ポン・チーが通った直後の手番
                let called = match k.events().last() {
                    Some(Event::Pon { actor, pai, .. }) if *actor == d.seat => Some((*pai, None)),
                    Some(Event::Chi {
                        actor,
                        pai,
                        consumed,
                        ..
                    }) if *actor == d.seat => {
                        Some((*pai, Some((consumed[0].kind(), consumed[1].kind()))))
                    }
                    _ => None,
                };
                if let Some((pai, chi)) = called {
                    let m = kuikae_forbidden(&rules, pai.kind(), chi);
                    let hand = k.concealed_counts(d.seat);
                    let mut want: BTreeSet<usize> = (0..NUM_KINDS)
                        .filter(|&i| hand[i] > 0 && m >> i & 1 == 0)
                        .collect();
                    let nuki = |i: &usize| {
                        rules.kita.mode == KitaMode::Nukidora
                            && !rules.kita.discardable
                            && rules.kita.is_nuki_tile(TileKind::new(*i as u8).unwrap())
                    };
                    if want.iter().any(|i| !nuki(i)) && want.iter().any(nuki) {
                        want.retain(|i| !nuki(i));
                        c.nuki += 1;
                    }
                    let have: BTreeSet<usize> = d
                        .choices
                        .iter()
                        .filter_map(|a| match a {
                            Action::Dahai { tile, .. } => Some(tile.kind().index()),
                            _ => None,
                        })
                        .collect();
                    assert_eq!(
                        have, want,
                        "seed {seed} seat {} after {pai} {chi:?}",
                        d.seat
                    );
                    c.pon += usize::from(chi.is_none());
                    c.chi += usize::from(chi.is_some());
                    c.blocked +=
                        usize::from((0..NUM_KINDS).any(|i| hand[i] > 0 && m >> i & 1 == 1));
                    c.suji += usize::from(
                        (0..NUM_KINDS)
                            .any(|i| i != pai.kind().index() && hand[i] > 0 && m >> i & 1 == 1),
                    );
                }
                let call = d
                    .choices
                    .iter()
                    .find(|a| matches!(a, Action::Pon(..) | Action::Chi(..)));
                let a = match call {
                    Some(a) if uniform_below(&mut rng, 2) == 0 => *a,
                    _ if uniform_below(&mut rng, 4) == 0 => {
                        d.choices[uniform_below(&mut rng, d.choices.len() as u32) as usize]
                    }
                    _ => greedy_choice(
                        &mut rng,
                        &d.choices,
                        &k.concealed_counts(d.seat),
                        k.melds(d.seat).len() as u8,
                        &calc,
                        30,
                    ),
                };
                acts.push((d.seat, a));
            }
            g.step(&acts).expect("legal step");
        }
    }
    eprintln!("{c:?}");
    assert!(c.pon >= 20 && c.blocked >= 20, "{c:?}");
    c
}

#[test]
fn kuikae_forbidden_is_the_legal_discards_tenhou_sanma() {
    run(presets::tenhou_sanma(), 60);
}

#[test]
fn kuikae_forbidden_is_the_legal_discards_mjsoul_sanma() {
    run(presets::mjsoul_sanma(), 60);
}

#[test]
fn kuikae_forbidden_is_the_legal_discards_fever_sanma() {
    let c = run(presets::fever_sanma(), 300);
    assert!(c.nuki > 0, "{c:?}");
}

/// 四麻はチーがあるので、筋の反対側も確かめる
#[test]
fn kuikae_forbidden_is_the_legal_discards_yonma() {
    let c = run(presets::test_yonma(), 30);
    assert!(c.chi >= 20 && c.suji >= 20, "{c:?}");
}
