//! 役ごとの「あと何枚」（`SeatView::yaku_distance`）が、フィーバーの和了の形（使えない牌・国士無双だけの牌・7 の 9 読み・4 枚使いの七対子）を
//! 見ること（F1-5b の区切り 3、FEVER_RULES_PLAN §21.10）。天鳳三麻・雀魂三麻では今までの関数と同じ答え

use mj_core::agari::Forms;
use mj_core::kyoku::{SeatExt, SeatView, YAKU_DIST, YAKU_DIST_NAMES};
use mj_core::rules::{Rules, presets};
use mj_core::shanten::{ShantenCalc, shanten_chiitoi, shanten_kokushi};
use mj_core::tile::{KindCounts, NUM_KINDS, Tile, TileKind, kind_counts};
use mj_core::wall::{copies_of, tile_multiset, uniform_below};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

fn distance(rules: &Rules, calc: &ShantenCalc, hand: &KindCounts) -> [i8; YAKU_DIST] {
    let east: TileKind = "E".parse::<Tile>().unwrap().kind();
    SeatView {
        hand: *hand,
        sets: Vec::new(),
        closed: true,
        seen: *hand,
        copies: mj_core::wall::kind_copies(&rules.tiles),
        shape_frozen: mj_core::wall::shape_counts_frozen(&rules),
        dora_indicators: Vec::new(),
        bakaze: east,
        jikaze: east,
        oya: true,
        aka: 0,
        kita: 0,
        riichi_genbutsu: Vec::new(),
        ext: SeatExt::default(),
    }
    .yaku_distance(rules, calc, hand)
}

fn by_hand(hand: &str) -> impl Fn(&str) -> i8 {
    let rules = presets::fever_sanma();
    let t: Vec<Tile> = hand
        .split_whitespace()
        .map(|t| t.parse().unwrap())
        .collect();
    assert_eq!(t.len(), 13);
    let d = distance(&rules, &ShantenCalc::for_rules(&rules), &kind_counts(&t));
    move |name| {
        d[YAKU_DIST_NAMES
            .iter()
            .position(|n| *n == name)
            .expect("name")]
    }
}

#[test]
fn counted_by_hand() {
    // 国士無双：7m を 9m と読む（前の数え方では 1）
    let d = by_hand("1m 7mr 1p 9p 1s 9s E S W N P F 2p");
    assert_eq!(d("kokushi"), 1, "中と雀頭がない 12 種：13 − 12");
    let d = by_hand("1m 7mr 1p 9p 1s 9s E S W N P F C");
    assert_eq!(d("kokushi"), 0, "13 面待ち");
    let d = by_hand("7mr 7mn 1p 9p 1s 9s E S W N P F C");
    assert_eq!(d("kokushi"), 0, "7m 2 枚は雀頭。1m 待ち");
    // 使えないフィ萬・バ萬は国士無双にも使えない
    let d = by_hand("Fm Bm 1p 9p 1s 9s E S W N P F C");
    assert_eq!(d("kokushi"), 2, "11 種：13 − 11");

    // 七対子：同じ種類 4 枚は 2 組
    let d = by_hand("2p 2p 2p 2p 8p 8p 4s 4s 6s 6s E E S");
    assert_eq!(d("chiitoi"), 0);
    let d = by_hand("7mr 7mr 7mr 7mn 8p 8p 4s 4s 6s 6s E E S");
    assert_eq!(d("chiitoi"), 0, "7m 4 枚も 2 組");
    // フィ萬・1m の対子は組にならない：5 組と孤立 1 枚
    let d = by_hand("Fm Fm 8p 8p 4s 4s 6s 6s E E S S C");
    assert_eq!(d("chiitoi"), 2, "5 組と孤立 1 枚：13 − 5 × 2 − 1");

    // 対々和・四暗刻：使えない牌（フィ萬）・国士無双だけの牌（1m）は刻子にも雀頭にもならない
    let d = by_hand("1m 1m 1m 8p 8p 8p 4s 4s 4s E E E S");
    assert_eq!(
        (d("toitoi"), d("suuankou")),
        (3, 3),
        "使えるのは 10 枚（3 刻子と南）。和了まで 4 枚"
    );
    let d = by_hand("7mr 7mr 7mr 8p 8p 8p 4s 4s 4s E E E S");
    assert_eq!((d("toitoi"), d("suuankou")), (0, 0), "7m の刻子は使える");
    let d = by_hand("Fm Fm 8p 8p 8p 4s 4s 4s E E E S C");
    assert_eq!(d("toitoi"), 2, "フィ萬の対子は雀頭にならない");

    // 三暗刻：1m の刻子は数えない
    let d = by_hand("1m 1m 1m 8p 8p 8p 4s 4s 4s 2p 3p E E");
    assert_eq!(
        d("sanankou"),
        3,
        "使えるのは 10 枚。和了まで 4 枚（東・1p か 4p・雀頭 2 枚）。1m の刻子を数えると 0 になる"
    );
}

/// 無作為の手：あと 0 枚（聴牌）⇔ 1 枚足してその形の和了になる（和了の形の判定 `Forms` と比べる）
#[test]
fn zero_means_one_tile_from_the_form() {
    let rules = presets::fever_sanma();
    let (calc, forms) = (ShantenCalc::for_rules(&rules), Forms::of(&rules));
    let mut rng = ChaCha8Rng::seed_from_u64(0x15b3);
    let mut hits = [0usize; 2];
    let all = tile_multiset(&rules.tiles);
    for i in 0..6000 {
        // 和了に近い手：国士無双か七対子の形を作り、1〜3 枚を替える
        let mut hand: KindCounts = [0; NUM_KINDS];
        if i % 2 == 0 {
            for t in "1m 7mr 1p 9p 1s 9s E S W N P F C".split_whitespace() {
                hand[t.parse::<Tile>().unwrap().kind().index()] += 1;
            }
        } else {
            while hand.iter().sum::<u8>() < 14 {
                let k = all[uniform_below(&mut rng, all.len() as u32) as usize].kind();
                if hand[k.index()] + 2 <= copies_of(rules.tiles.manzu, k) {
                    hand[k.index()] += 2;
                }
            }
            let k = (0..NUM_KINDS).find(|&k| hand[k] > 0).unwrap();
            hand[k] -= 1;
        }
        for _ in 0..uniform_below(&mut rng, 3) {
            let out: Vec<usize> = (0..NUM_KINDS).filter(|&k| hand[k] > 0).collect();
            hand[out[uniform_below(&mut rng, out.len() as u32) as usize]] -= 1;
            loop {
                let k = all[uniform_below(&mut rng, all.len() as u32) as usize].kind();
                if hand[k.index()] < copies_of(rules.tiles.manzu, k) {
                    hand[k.index()] += 1;
                    break;
                }
            }
        }
        let d = distance(&rules, &calc, &hand);
        let one_more = |ok: &dyn Fn(&KindCounts) -> bool| {
            TileKind::all().any(|k| {
                let mut h = hand;
                h[k.index()] += 1;
                h[k.index()] <= copies_of(rules.tiles.manzu, k) && ok(&h)
            })
        };
        let kokushi = one_more(&|h| forms.is_kokushi(h));
        let chiitoi = one_more(&|h| forms.is_chiitoi(h));
        // 待つ牌を自分で全部持っている形は、あと 0 枚でも和了できない
        let full = |k: usize| hand[k] >= 4;
        if !(0..NUM_KINDS).any(full) || kokushi {
            assert_eq!(d[7] == 0, kokushi, "kokushi {hand:?} {d:?}");
        }
        if !(0..NUM_KINDS).any(full) || chiitoi {
            assert_eq!(d[6] == 0, chiitoi, "chiitoi {hand:?} {d:?}");
        }
        hits[0] += usize::from(kokushi);
        hits[1] += usize::from(chiitoi);
    }
    eprintln!("{hits:?}");
    assert!(hits.iter().all(|&h| h > 500), "{hits:?}");
}

#[test]
fn the_current_rules_use_the_same_functions() {
    for rules in [presets::tenhou_sanma(), presets::mjsoul_sanma()] {
        let (old, new) = (
            ShantenCalc::new(rules.tiles.manzu),
            ShantenCalc::for_rules(&rules),
        );
        let mut rng = ChaCha8Rng::seed_from_u64(7);
        for _ in 0..500 {
            let mut all = tile_multiset(&rules.tiles);
            let hand: Vec<Tile> = (0..13)
                .map(|_| all.swap_remove(uniform_below(&mut rng, all.len() as u32) as usize))
                .collect();
            let hand = kind_counts(&hand);
            let d = distance(&rules, &new, &hand);
            assert_eq!(d, distance(&rules, &old, &hand));
            assert_eq!(
                (d[6], d[7]),
                (shanten_chiitoi(&hand), shanten_kokushi(&hand))
            );
        }
    }
}
