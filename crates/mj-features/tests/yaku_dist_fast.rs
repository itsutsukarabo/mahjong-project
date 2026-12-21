//! 役の距離の速い形（色ごとの表の組み合わせ、`yaku_dist::fast`）が、素朴な動的計画（`YakuDist::new_reference`）と全部の欄で同じこと。
//! 素朴な形は総当たりの検査（`yaku_dist_oracle.rs`）で `yaku::evaluate` と突き合わせてあるので、速い形もそれに従う。
//! 速い形は総当たりの検査でも直接確かめる（`yaku_dist_oracle.rs` は `YakuDist::new` を使う）。

use mj_core::agari::Forms;
use mj_core::rules::presets;
use mj_core::tile::{NUM_KINDS, TileKind};
use mj_core::wall::kind_in_use;
use mj_core::yaku::{OpenKind, OpenSet};
use mj_features::yaku_dist::{DistInput, FAMILY_NAMES, Shared, YakuDist};
use rand_chacha::ChaCha8Rng;
use rand_core::{RngCore, SeedableRng};

#[test]
fn yaku_dist_fast_matches_reference() {
    let rules = presets::tenhou_sanma();
    let full = std::env::var_os("MJ_FULL").is_some();
    let cases = if full {
        200_000
    } else if cfg!(debug_assertions) {
        500
    } else {
        20_000
    };
    let exists: [bool; NUM_KINDS] =
        std::array::from_fn(|k| kind_in_use(rules.tiles.manzu, TileKind::new(k as u8).unwrap()));
    let kinds: Vec<usize> = (0..NUM_KINDS).filter(|&k| exists[k]).collect();
    let mut rng = ChaCha8Rng::seed_from_u64(0xfa57);
    let r = |rng: &mut ChaCha8Rng, n: usize| (rng.next_u32() as usize) % n;
    for i in 0..cases {
        // 種類を絞った手（一色・么九・字牌）と全部の種類の手を混ぜる
        let pool: Vec<usize> = match i % 4 {
            0 => kinds.clone(),
            1 => {
                let s = 1 + r(&mut rng, 2);
                kinds
                    .iter()
                    .copied()
                    .filter(|&k| k >= 27 || k / 9 == s)
                    .collect()
            }
            2 => kinds
                .iter()
                .copied()
                .filter(|&k| k >= 27 || k % 9 == 0 || k % 9 == 8)
                .collect(),
            _ => kinds.iter().copied().filter(|&k| k < 27).collect(),
        };
        let mut all = [0u8; NUM_KINDS];
        let mut sets = Vec::new();
        for _ in 0..[0, 0, 0, 1, 1, 2][r(&mut rng, 6)] {
            let k = pool[r(&mut rng, pool.len())];
            if all[k] > 0 {
                continue;
            }
            let kind = [
                OpenKind::Pon,
                OpenKind::Pon,
                OpenKind::Ankan,
                OpenKind::Minkan,
            ][r(&mut rng, 4)];
            all[k] = if kind == OpenKind::Pon { 3 } else { 4 };
            sets.push(OpenSet {
                kind,
                tile: TileKind::new(k as u8).unwrap(),
            });
        }
        let mut seen = all;
        let n = 13 + (i % 2) - 3 * sets.len();
        let mut hand = [0u8; NUM_KINDS];
        let mut placed = 0;
        while placed < n {
            let k = pool[r(&mut rng, pool.len())];
            for _ in 0..1 + r(&mut rng, 3) {
                if placed < n && all[k] < 4 {
                    hand[k] += 1;
                    all[k] += 1;
                    placed += 1;
                }
            }
        }
        for _ in 0..r(&mut rng, 30) {
            let k = kinds[r(&mut rng, kinds.len())];
            if all[k] < 4 {
                all[k] += 1;
                seen[k] += 1;
            }
        }
        let mut yakuhai = [false; NUM_KINDS];
        for k in [31, 32, 33, 27, 27 + r(&mut rng, 3)] {
            yakuhai[k] = true;
        }
        let inp = DistInput {
            hand,
            sets: &sets,
            seen,
            exists,
            yakuhai,
            kuitan: true,
            forms: Forms::default(),
        };
        let shared = Shared::default();
        let fast = YakuDist::with_shared(&inp, &shared).all();
        let slow = YakuDist::new_reference(&inp).all();
        for f in 0..fast.len() {
            assert_eq!(
                fast[f], slow[f],
                "{} hand={hand:?} sets={sets:?} seen={seen:?} fast={} reference={}",
                FAMILY_NAMES[f], fast[f], slow[f]
            );
        }
        // 14 枚（3n+2）の手なら、打牌の候補ごとに：表を共有した `all_after_discard` が、素朴な形の `all` と同じ
        if (13 + (i % 2)) % 3 == 2 {
            for k in 0..NUM_KINDS {
                if hand[k] == 0 {
                    continue;
                }
                let mut h2 = hand;
                h2[k] -= 1;
                let mut seen2 = seen;
                seen2[k] += 1;
                let inp2 = DistInput {
                    hand: h2,
                    sets: &sets,
                    seen: seen2,
                    exists,
                    yakuhai,
                    kuitan: true,
                    forms: Forms::default(),
                };
                let fast2 = YakuDist::with_shared(&inp2, &shared).all_after_discard(&fast);
                let slow2 = YakuDist::new_reference(&inp2).all();
                assert_eq!(
                    fast2, slow2,
                    "discard {k} hand={hand:?} sets={sets:?} seen={seen:?}"
                );
            }
        }
    }
}
