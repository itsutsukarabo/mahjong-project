//! シャンテン数（`ShantenCalc::for_rules`）と和了の形（`agari::Forms`）が食い違わないこと（FEVER_RULES_PLAN §18）。
//! フィーバーの無作為の手で、和了形 ⇔ −1、聴牌 ⇔ 0、1 枚引いて 1 枚切ると聴牌にできる ⇔ 1 以下、聴牌の有効牌 ＝ 待ち。
//! ふだんは 1/30 の数で回す。全部（30 万組）：`MJ_FULL=1 cargo test --release -p mj-core --test f12_shanten`（約 30 秒）。
//! 天鳳三麻・雀魂三麻・テスト用四麻では、今の数え方（`ShantenCalc::new`・`agari::waits`）と同じ。

use mj_core::agari::{self, Forms};
use mj_core::kyoku::{GOOD_WAIT_REMAINING, SeatView};
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{KindCounts, NUM_KINDS, Tile, TileKind, kind_counts};
use mj_core::wall::{kind_in_use, tile_multiset};
use rand_chacha::ChaCha8Rng;
use rand_core::{RngCore, SeedableRng};

/// 手の数（`MJ_FULL` があれば全部、なければ 1/30）
fn full(n: u32) -> u32 {
    if std::env::var_os("MJ_FULL").is_some() {
        n
    } else {
        n / 30
    }
}

/// 山にある枚数（フィ萬・バ萬は 2 枚ずつ）
fn caps(rules: &Rules) -> KindCounts {
    kind_counts(&tile_multiset(&rules.tiles))
}

fn counts(s: &str) -> KindCounts {
    let tiles: Vec<Tile> = s.split_whitespace().map(|t| t.parse().unwrap()).collect();
    kind_counts(&tiles)
}

/// `n` 枚の手。半分は無作為、半分は面子・対子・么九牌で組んでから 0〜3 枚を入れ替えたもの（聴牌・和了を多めに出す）
fn hand(rng: &mut ChaCha8Rng, cap: &KindCounts, n: u8) -> KindCounts {
    let kinds: Vec<usize> = (0..NUM_KINDS).filter(|&k| cap[k] > 0).collect();
    let mut below = |n: usize| (rng.next_u32() as usize) % n;
    let mut c = [0u8; NUM_KINDS];
    let total = |c: &KindCounts| c.iter().sum::<u8>();
    let style = below(6);
    while total(&c) < n && style < 3 {
        let k = kinds[below(kinds.len())];
        let room = n - total(&c);
        let add: &[usize] = match (style, below(3)) {
            (0, _) => &[0, 0],
            (1, _) if TileKind::new(k as u8).unwrap().is_terminal_or_honor() || k == 6 => &[0],
            (1, _) => continue,
            (_, 0) => &[0, 0, 0],
            (_, _) if room == 2 => &[0, 0],
            _ if k < 27 && k % 9 <= 6 => &[0, 1, 2],
            _ => &[0, 0, 0],
        };
        let add = &add[..add.len().min(usize::from(room))];
        let mut d = c;
        for a in add {
            d[k + a] += 1;
        }
        // 国士無双の形（style 1）は同じ牌を重ねない（7m は 2 枚まで、雀頭は 1 組）
        let dup = d.iter().filter(|&&x| x >= 2).count();
        if (0..NUM_KINDS).all(|i| d[i] <= cap[i]) && (style != 1 || dup <= 1) {
            c = d;
        }
    }
    let swap = if style < 3 { below(4) } else { 0 };
    for _ in 0..swap {
        let held: Vec<usize> = (0..NUM_KINDS).filter(|&k| c[k] > 0).collect();
        c[held[below(held.len())]] -= 1;
    }
    while total(&c) < n {
        let k = kinds[below(kinds.len())];
        if c[k] < cap[k] {
            c[k] += 1;
        }
    }
    c
}

#[test]
fn fever_shanten_agrees_with_the_winning_shapes() {
    let rules = presets::fever_sanma();
    let (calc, f, cap) = (
        ShantenCalc::for_rules(&rules),
        Forms::of(&rules),
        caps(&rules),
    );
    let mut rng = ChaCha8Rng::seed_from_u64(18);
    // 和了・聴牌・待ちのある聴牌・1 シャンテン・七対子の和了・国士無双の和了
    let mut seen = [0u32; 6];
    for i in 0..full(300_000) {
        // 副露 0（3 回に 2 回）〜3
        let melds = if i % 3 < 2 { 0 } else { (i / 3 % 3 + 1) as u8 };
        let closed = melds == 0;
        let n = 13 - 3 * melds;
        let w = hand(&mut rng, &cap, n + 1);
        let win = f.is_agari(&w, closed);
        assert_eq!(calc.shanten(&w, melds) == -1, win, "{w:?} {melds}");
        assert_eq!(
            calc.shanten_standard(&w, melds) == -1,
            f.is_standard_agari(&w),
            "{w:?} {melds}"
        );
        seen[0] += u32::from(win);
        seen[4] += u32::from(closed && f.is_chiitoi(&w));
        seen[5] += u32::from(closed && f.is_kokushi(&w));

        let h = hand(&mut rng, &cap, n);
        let s = calc.shanten(&h, melds);
        let tenpai = f.is_tenpai(&h, closed);
        assert_eq!(s == 0, tenpai, "{h:?} {melds}: {s}");
        assert_eq!(calc.waits(&h, closed), f.waits(&h, closed));
        seen[1] += u32::from(tenpai);
        if tenpai {
            let up = calc
                .improving_kinds(&h, melds)
                .iter()
                .fold(0u64, |m, k| m | 1 << k.index());
            assert_eq!(up, f.waits(&h, closed), "{h:?} {melds}");
            seen[2] += u32::from(up != 0);
        } else if i % 10 == 0 {
            // 1 枚引いて 1 枚切ると聴牌（どの種類も 4 枚まで。使う牌だけ）
            let one = (0..NUM_KINDS).any(|k| {
                let usable = kind_in_use(rules.tiles.manzu, TileKind::new(k as u8).unwrap());
                usable && h[k] < 4 && {
                    let mut d = h;
                    d[k] += 1;
                    (0..NUM_KINDS).any(|x| {
                        d[x] > 0 && {
                            d[x] -= 1;
                            let t = f.is_tenpai(&d, closed);
                            d[x] += 1;
                            t
                        }
                    })
                }
            });
            assert_eq!(s == 1, one, "{h:?} {melds}: {s}");
            seen[3] += u32::from(one);
        }
    }
    eprintln!("win, tenpai, with waits, 1-shanten, chiitoi, kokushi: {seen:?}");
    assert!(seen.iter().all(|&n| n > full(600)), "{seen:?}");
}

#[test]
fn fever_hands_counted_by_hand() {
    let rules = presets::fever_sanma();
    let (new, old) = (
        ShantenCalc::for_rules(&rules),
        ShantenCalc::new(rules.tiles.manzu),
    );
    let s = |h: &str| (new.shanten(&counts(h), 0), old.shanten(&counts(h), 0));
    // 7m を 9m と読む国士無双の聴牌（前の数え方は 9m がないと数える）
    assert_eq!(s("1m 7m 1p 9p 1s 9s E S W N P F C"), (0, 1));
    // フィ萬の対子は雀頭にならない（面子 3 つと雀頭だけなので、聴牌まで 2 枚）
    assert_eq!(s("1p 2p 3p 4p 5p 6p 4s 5s 6s E E Fm Fm"), (2, 0));
    // 1m の刻子は面子にならない（面子 2 つと対子 2 つ）
    assert_eq!(s("1m 1m 1m 4p 5p 6p 4s 5s 6s E E S S"), (3, 0));
    // 同じ牌 4 枚を 2 組に数える七対子
    assert_eq!(s("2p 2p 2p 2p 5s 5s 8s 8s E E W W C"), (0, 2));
}

#[test]
fn other_rules_count_as_before() {
    for rules in [
        presets::tenhou_sanma(),
        presets::mjsoul_sanma(),
        presets::test_yonma(),
    ] {
        let (new, old, cap) = (
            ShantenCalc::for_rules(&rules),
            ShantenCalc::new(rules.tiles.manzu),
            caps(&rules),
        );
        let mut rng = ChaCha8Rng::seed_from_u64(5);
        for i in 0..full(60_000) {
            let melds = (i % 4) as u8;
            let h = hand(&mut rng, &cap, 13 - 3 * melds);
            assert_eq!(new.shanten(&h, melds), old.shanten(&h, melds));
            assert_eq!(new.waits(&h, melds == 0), agari::waits(&h, melds == 0));
            if i % 10 == 0 {
                assert_eq!(
                    new.improving_kinds(&h, melds),
                    old.improving_kinds(&h, melds)
                );
            }
        }
    }
}

fn view(hand: KindCounts) -> SeatView {
    let east = "E".parse::<Tile>().unwrap().kind();
    SeatView {
        hand,
        sets: Vec::new(),
        closed: true,
        seen: hand,
        dora_indicators: Vec::new(),
        bakaze: east,
        jikaze: east,
        oya: true,
        aka: 0,
        kita: 0,
        riichi_genbutsu: Vec::new(),
    }
}

/// 席の見え方（`kyoku/analysis.rs`）の待ちも、ルールの和了の形で数える
#[test]
fn the_seat_view_waits_follow_the_winning_shapes() {
    let rules = presets::fever_sanma();
    // フィ萬は待ちにも雀頭にもならない（前の数え方はシャンポンの聴牌）
    let fi = view(counts("1p 2p 3p 4p 5p 6p 4s 5s 6s E E Fm Fm"));
    assert_eq!(fi.wait_info(&rules), None);
    // 7m を 9m と読む国士無双の 13 面待ち（待ちの牌は 13 種、見えない枚数は 13 × 3）
    let k = view(counts("1m 7m 1p 9p 1s 9s E S W N P F C"));
    let w = k.wait_info(&rules).expect("tenpai");
    assert_eq!((w.kinds, w.remaining, w.dama_remaining), (13, 39, 39));

    // 良い形の聴牌になる牌の枚数：待ちを `Forms` で数えた素直な形と同じ
    let (calc, f, cap) = (
        ShantenCalc::for_rules(&rules),
        Forms::of(&rules),
        caps(&rules),
    );
    let mut rng = ChaCha8Rng::seed_from_u64(404);
    let (mut seen, mut differs) = (0, 0);
    while seen < full(3_000) {
        let h = hand(&mut rng, &cap, 13);
        if calc.shanten(&h, 0) != 1 {
            continue;
        }
        seen += 1;
        let v = view(h);
        let unseen = v.unseen();
        let by = |waits: &dyn Fn(&KindCounts) -> u64| -> u8 {
            (0..NUM_KINDS)
                .filter(|&k| unseen[k] > 0 && h[k] < 4)
                .filter(|&k| {
                    let mut d = h;
                    d[k] += 1;
                    (0..NUM_KINDS).filter(|&x| d[x] > 0).any(|x| {
                        let mut e = d;
                        e[x] -= 1;
                        let left: u8 = agari::mask_kinds(waits(&e))
                            .map(|w| unseen[w.index()] - u8::from(w.index() == k))
                            .sum();
                        left >= GOOD_WAIT_REMAINING
                    })
                })
                .map(|k| unseen[k])
                .sum()
        };
        let want = by(&|e| f.waits(e, true));
        assert_eq!(v.good_shape_count(&calc, &h), want, "{h:?}");
        differs += u32::from(want != by(&|e| agari::waits(e, true)));
    }
    assert!(differs > full(150), "{differs}");
}
