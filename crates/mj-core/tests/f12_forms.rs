//! 段 F1-2 の 1 つ目の区切り（2026-12-14）：和了の形と待ち。
//! 形に使えない牌（`tiles.dead`、フィ萬・バ萬）、国士無双にだけ使える牌（`tiles.kokushi_only`、1m）、
//! 7m を 9m としても読む（`tiles.seven_as_nine`、1 枚ごと。Q-A7）、4 枚使いの七対子（`yaku.chiitoi_quads`）。
//! 天鳳三麻・雀魂三麻では `agari::Forms` が今の関数と同じ答えになること（FEVER_RULES_PLAN §11.4 の 3）。

#[path = "common/fever.rs"]
mod fever;

use fever::*;
use mj_core::agari::{self, Forms};
use mj_core::rules::{DeadTile, Rules, presets};
use mj_core::scenario::choices;
use mj_core::tile::{KindCounts, NUM_KINDS, Tile, TileKind, kind_counts};
use mj_core::wall::kind_in_use;
use rand_chacha::ChaCha8Rng;
use rand_core::{RngCore, SeedableRng};

fn counts(s: &str) -> KindCounts {
    let tiles: Vec<Tile> = s.split_whitespace().map(|t| t.parse().unwrap()).collect();
    kind_counts(&tiles)
}

fn bit(s: &str) -> u64 {
    1 << s.parse::<Tile>().unwrap().kind().index()
}

fn bits(s: &str) -> u64 {
    s.split_whitespace().map(bit).fold(0, |a, b| a | b)
}

/// 使う牌の種類だけの無作為の手（13 枚か 14 枚。種類ごとの上限は `cap`）。
/// 3 回に 2 回は、面子 4 つ（七対子の形も混ぜる）と雀頭で組んだ和了形から 1 枚抜く・入れ替える（聴牌・和了を多めに出す）
fn random_hand(rng: &mut ChaCha8Rng, kinds: &[usize], cap: &dyn Fn(usize) -> u8) -> KindCounts {
    let pick = |rng: &mut ChaCha8Rng| kinds[(rng.next_u32() as usize) % kinds.len()];
    let mut c = [0u8; NUM_KINDS];
    let put = |c: &mut KindCounts, k: usize, n: u8| -> bool {
        if c[k] + n <= cap(k) {
            c[k] += n;
            true
        } else {
            false
        }
    };
    if rng.next_u32().is_multiple_of(3) {
        let n = 13 + (rng.next_u32() % 2) as usize;
        let mut placed = 0;
        while placed < n {
            if put(&mut c, pick(rng), 1) {
                placed += 1;
            }
        }
        return c;
    }
    let mut total = 0;
    if rng.next_u32().is_multiple_of(4) {
        // 七対子の形（4 枚使いも出る）
        while total < 14 {
            if put(&mut c, pick(rng), 2) {
                total += 2;
            }
        }
    } else {
        while total < 12 {
            let k = pick(rng);
            let seq = k < 27 && k % 9 <= 6 && kinds.contains(&(k + 1)) && kinds.contains(&(k + 2));
            if seq && rng.next_u32().is_multiple_of(2) {
                if c[k] < cap(k) && c[k + 1] < cap(k + 1) && c[k + 2] < cap(k + 2) {
                    for d in 0..3 {
                        c[k + d] += 1;
                    }
                    total += 3;
                }
            } else if put(&mut c, k, 3) {
                total += 3;
            }
        }
        while !put(&mut c, pick(rng), 2) {}
    }
    // 14 枚のまま／1 枚抜く／1 枚入れ替える
    match rng.next_u32() % 3 {
        0 => {}
        r => {
            let held: Vec<usize> = (0..NUM_KINDS).filter(|&k| c[k] > 0).collect();
            let k = held[(rng.next_u32() as usize) % held.len()];
            c[k] -= 1;
            if r == 2 {
                while !put(&mut c, pick(rng), 1) {}
            }
        }
    }
    c
}

/// 立直後の暗槓の `form_unchanged` で使っていた、今の確かめ方
fn old_koutsu_in_every_decomp(c: &KindCounts, k: TileKind) -> bool {
    agari::decompose(c)
        .iter()
        .all(|d| d.sets.contains(&agari::Set::Koutsu(k)))
}

fn same_as_old(f: &Forms, c: &KindCounts, what: &str) {
    let total: u32 = c.iter().map(|&n| u32::from(n)).sum();
    for closed in [true, false] {
        if total % 3 == 2 {
            assert_eq!(
                f.is_agari(c, closed),
                agari::is_agari(c, closed),
                "{what} {c:?}"
            );
        } else {
            assert_eq!(f.waits(c, closed), agari::waits(c, closed), "{what} {c:?}");
            assert_eq!(
                f.is_tenpai(c, closed),
                agari::is_tenpai(c, closed),
                "{what} {c:?}"
            );
        }
    }
    if total % 3 == 2 {
        assert_eq!(
            f.is_standard_agari(c),
            agari::is_standard_agari(c),
            "{what} {c:?}"
        );
        assert_eq!(f.is_chiitoi(c), agari::is_chiitoi(c), "{what} {c:?}");
        assert_eq!(f.is_kokushi(c), agari::is_kokushi(c), "{what} {c:?}");
        if agari::is_standard_agari(c) {
            for k in TileKind::all().filter(|k| c[k.index()] >= 3) {
                assert_eq!(
                    f.koutsu_in_every_decomp(c, k),
                    old_koutsu_in_every_decomp(c, k),
                    "{what} {c:?} {k}"
                );
            }
        }
    } else {
        assert_eq!(
            f.standard_waits(c),
            agari::standard_waits(c),
            "{what} {c:?}"
        );
    }
}

#[test]
fn tenhou_and_mjsoul_forms_are_the_old_functions() {
    for (name, r) in [
        ("tenhou", presets::tenhou_sanma()),
        ("mjsoul", presets::mjsoul_sanma()),
    ] {
        let f = Forms::of(&r);
        assert!(f.is_plain(), "{name}");
        let kinds: Vec<usize> = (0..NUM_KINDS)
            .filter(|&k| kind_in_use(r.tiles.manzu, TileKind::new(k as u8).unwrap()))
            .collect();
        let mut rng = ChaCha8Rng::seed_from_u64(11);
        for _ in 0..20_000 {
            let c = random_hand(&mut rng, &kinds, &|_| 4);
            same_as_old(&f, &c, name);
        }
    }
}

#[test]
fn the_rule_path_gives_the_old_answers_on_hands_without_the_new_tiles() {
    // 今の関数を呼ばない側（ルール版の計算）が、新しい決まりの効かない手で今と同じ答えになること。
    // 天鳳三麻の牌だけの手で、天鳳三麻に出てこない 3m を「形に使えない牌」にしたルールで比べる
    let mut r = presets::tenhou_sanma();
    r.tiles.dead = vec![DeadTile::M3];
    let f = Forms::of(&r);
    assert!(!f.is_plain());
    let kinds: Vec<usize> = (0..NUM_KINDS)
        .filter(|&k| kind_in_use(r.tiles.manzu, TileKind::new(k as u8).unwrap()))
        .collect();
    let mut rng = ChaCha8Rng::seed_from_u64(12);
    let mut agari_or_tenpai = 0;
    for _ in 0..20_000 {
        let c = random_hand(&mut rng, &kinds, &|_| 4);
        same_as_old(&f, &c, "dead 3m");
        if agari::is_agari(&c, true) || agari::is_tenpai(&c, true) {
            agari_or_tenpai += 1;
        }
    }
    // 比べた手に和了・聴牌が十分に入っている（全部ノーテンの比べにならない）
    assert!(agari_or_tenpai > 2_000, "{agari_or_tenpai}");
}

fn fever_forms() -> Forms {
    Forms::of(&fever())
}

fn no_quads() -> Rules {
    fever_with("[yaku]\nchiitoi_quads = 0\nextra_yakuman = []")
}

#[test]
fn fi_ba_and_1m_are_not_in_winning_shapes() {
    let f = fever_forms();
    // フィ萬（3m の枠）・バ萬（5m の枠）の雀頭・刻子、1m の刻子：今の関数では和了形、フィーバーでは和了形でない
    for h in [
        "3m 3m 1p 2p 3p 4p 5p 6p 2s 3s 4s E E E",
        "5m 5m 5m 1p 2p 3p 4p 5p 6p 2s 3s 4s E E",
        "1m 1m 1m 1p 2p 3p 4p 5p 6p 2s 3s 4s E E",
        "1m 1m 3m 3m 1p 1p 2p 2p 3s 3s E E S S",
    ] {
        let c = counts(h);
        assert!(agari::is_agari(&c, true), "{h}");
        assert!(!f.is_agari(&c, true), "{h}");
    }
    // 13 枚：使えない牌があると待ちはなく、聴牌でもない（今の関数では 3m の単騎、5m・7m の嵌張 6m）
    for h in [
        "3m 1p 2p 3p 4p 5p 6p 2s 3s 4s E E E",
        "5m 7m 1p 2p 3p 4p 5p 6p 2s 3s 4s E E",
        "1m 1p 2p 3p 4p 5p 6p 2s 3s 4s E E E",
    ] {
        let c = counts(h);
        assert_ne!(agari::waits(&c, true), 0, "{h}");
        assert_eq!(f.waits(&c, true), 0, "{h}");
        assert!(!f.is_tenpai(&c, true), "{h}");
    }
}

#[test]
fn waits_have_only_tiles_in_use() {
    // 7m の対子と E の対子のシャンポン：7m を 9m と読んでも、8m・9m は待ちに入らない（フィーバーに 8m・9m はない）
    let f = fever_forms();
    let c = counts("7m 7m 1p 2p 3p 4p 5p 6p 2s 3s 4s E E");
    assert_eq!(f.waits(&c, true), bits("7m E"));
    // 無作為の手で：待ちは使う牌の種類だけ。使えない牌（フィ萬・バ萬）は待ちにならない。
    // 1m を持つ手の待ちは国士無双の待ちだけ
    let r = fever();
    let kinds: Vec<usize> = (0..NUM_KINDS)
        .filter(|&k| kind_in_use(r.tiles.manzu, TileKind::new(k as u8).unwrap()))
        .collect();
    let in_use: u64 = kinds.iter().map(|&k| 1u64 << k).sum();
    let cap = |k: usize| if k == 2 || k == 4 { 2 } else { 4 };
    let mut rng = ChaCha8Rng::seed_from_u64(13);
    let mut tenpai = 0;
    for _ in 0..20_000 {
        let c = random_hand(&mut rng, &kinds, &cap);
        if c.iter().map(|&n| u32::from(n)).sum::<u32>() % 3 != 1 {
            continue;
        }
        let w = f.waits(&c, true);
        assert_eq!(w & !in_use, 0, "{c:?}");
        assert_eq!(w & bits("3m 5m"), 0, "{c:?}");
        if c[2] + c[4] > 0 {
            assert_eq!(w, 0, "{c:?}");
        }
        if c[0] > 0 && w != 0 {
            for k in agari::mask_kinds(w) {
                let mut d = c;
                d[k.index()] += 1;
                assert!(f.is_kokushi(&d), "{c:?} + {k}");
            }
        }
        // 待ちの定義：使う牌の種類で、手の中に 4 枚ない種類のうち、足すと和了形になるもの
        for &k in &kinds {
            if c[k] < 4 {
                let mut d = c;
                d[k] += 1;
                assert_eq!(w & (1 << k) != 0, f.is_agari(&d, true), "{c:?} + {k}");
            }
        }
        if w != 0 {
            tenpai += 1;
        }
    }
    assert!(tenpai > 500, "{tenpai}");
}

#[test]
fn kokushi_reads_7m_as_9m_and_uses_1m() {
    let f = fever_forms();
    for h in [
        "1m 7m 1p 9p 1s 9s E S W N P F C C",
        "1m 1m 7m 1p 9p 1s 9s E S W N P F C",
        "1m 7m 7m 1p 9p 1s 9s E S W N P F C",
    ] {
        let c = counts(h);
        assert!(!agari::is_agari(&c, true), "{h}");
        assert!(f.is_agari(&c, true) && f.is_kokushi(&c), "{h}");
        // 門前でなければ国士無双にならない
        assert!(!f.is_agari(&c, false), "{h}");
    }
    // 13 面待ち：1m と 7m を含む 13 種類（9m の枠は入らない）
    let c = counts("1m 7m 1p 9p 1s 9s E S W N P F C");
    assert_eq!(f.waits(&c, true), bits("1m 7m 1p 9p 1s 9s E S W N P F C"));
    // 1m 待ちの国士無双（1m だけが足りない）
    let c = counts("7m 7m 1p 9p 1s 9s E S W N P F C");
    assert_eq!(f.waits(&c, true), bit("1m"));
    // 7m 待ち（7m を 9m として読む）
    let c = counts("1m 1m 1p 9p 1s 9s E S W N P F C");
    assert_eq!(f.waits(&c, true), bit("7m"));
    // フィ萬・バ萬は国士無双にも使えない
    assert!(!f.is_kokushi(&counts("1m 3m 7m 1p 9p 1s 9s E S W N P F C")));
}

#[test]
fn four_7m_make_two_pairs_of_chiitoi() {
    // 7m×4 は 7m の対子と 9m の対子に読める（Q-A7 の例）。4 枚使いの七対子がなくても七対子
    let h = "7m 7m 7m 7m 1p 1p 3p 3p 5s 5s E E S S";
    let c = counts(h);
    assert!(!agari::is_agari(&c, true));
    for (name, r) in [("quads 4", fever()), ("quads 0", no_quads())] {
        let f = Forms::of(&r);
        assert!(f.is_agari(&c, true) && f.is_chiitoi(&c), "{name}");
        // 13 枚の 7m×3 ＋ 対子 5 つ：7m 待ち（7m・9m の対子 ＋ ほかの 5 つ）
        let c13 = counts("7m 7m 7m 1p 1p 3p 3p 5s 5s E E S S");
        assert_eq!(f.waits(&c13, true), bit("7m"), "{name}");
    }
}

#[test]
fn chiitoi_with_quads_follows_the_key() {
    // 4 枚使いの七対子は `yaku.chiitoi_quads > 0` のときだけ（0 なら今の動作）
    let quads = Forms::of(&fever());
    let none = Forms::of(&no_quads());
    for h in [
        "1p 1p 1p 1p 3p 3p 5s 5s E E S S W W",
        "1p 1p 1p 1p 3p 3p 3p 3p 5s 5s 5s 5s E E",
        "7m 7m 7m 7m 1p 1p 1p 1p 3p 3p 3p 3p E E",
    ] {
        let c = counts(h);
        assert!(quads.is_agari(&c, true) && quads.is_chiitoi(&c), "{h}");
        assert!(!quads.is_agari(&c, false), "{h}");
    }
    let c = counts("1p 1p 1p 1p 3p 3p 5s 5s E E S S W W");
    assert!(!none.is_agari(&c, true));
    assert!(!agari::is_agari(&c, true));
    // 13 枚：1p×3 ＋ 対子 5 つは、4 枚使いがあれば 1p 待ち、なければノーテン
    let c13 = counts("1p 1p 1p 3p 3p 5s 5s E E S S W W");
    assert_eq!(quads.waits(&c13, true), bit("1p"));
    assert!(quads.is_tenpai(&c13, true));
    assert_eq!(none.waits(&c13, true), 0);
    assert!(!none.is_tenpai(&c13, true));
    // 鳴いていれば（`closed = false`）七対子の待ちはない
    assert_eq!(quads.waits(&c13, false), 0);
}

#[test]
fn tenpai_on_the_fifth_tile_reads_7m_too() {
    // 手の中に 4 枚ある種類の 5 枚目を待つ形（形式聴牌）：7m×4 も今と同じく聴牌
    let f = fever_forms();
    let c = counts("7m 7m 7m 7m 1p 2p 3p 4p 5p 6p 2s 3s 4s");
    assert_eq!(f.waits(&c, false), 0);
    assert!(f.is_tenpai(&c, false));
    assert!(agari::is_tenpai(&c, false));
    // 使えない牌があれば 5 枚目の形でもノーテン
    let c = counts("1p 1p 1p 1p 3m 2p 3p 4p 5p 6p 2s 3s 4s");
    assert!(!f.is_tenpai(&c, false));
}

#[test]
fn koutsu_of_7m_read_as_9m_counts_for_riichi_ankan() {
    // 立直後の暗槓（`form_unchanged`）：7m の刻子を 9m と読む分解も、7m の刻子として数える
    let f = fever_forms();
    let c = counts("7m 7m 7m 1p 2p 3p 4p 5p 6p 2s 3s 4s E E");
    assert!(f.koutsu_in_every_decomp(&c, "7m".parse::<Tile>().unwrap().kind()));
    // 7m を刻子に使わない分解がある手では false（1p 1p 1p 2p 2p 2p 3p 3p 3p は順子 3 つにも分けられる）
    let c = counts("1p 1p 1p 2p 2p 2p 3p 3p 3p 7m 7m 7m E E");
    assert!(!f.koutsu_in_every_decomp(&c, "1p".parse::<Tile>().unwrap().kind()));
    assert!(f.koutsu_in_every_decomp(&c, "7m".parse::<Tile>().unwrap().kind()));
}

#[test]
fn nagashi_counts_7m_as_a_terminal_only_with_the_key() {
    // 流し満貫・流し役満の么九牌：`tiles.seven_as_nine = ["m"]` なら 7m も（D-171 の「流し役満では 7m を 9m とみなす」）
    let k7 = "7m".parse::<Tile>().unwrap().kind();
    let k7p = "7p".parse::<Tile>().unwrap().kind();
    assert!(fever_forms().is_yaochu_tile(k7));
    assert!(!fever_forms().is_yaochu_tile(k7p));
    let off = Forms::of(&fever_with("[tiles]\nseven_as_nine = []"));
    assert!(!off.is_yaochu_tile(k7));
    for k in ["1m", "1p", "9s", "E", "C"] {
        let k = k.parse::<Tile>().unwrap().kind();
        assert!(fever_forms().is_yaochu_tile(k) && off.is_yaochu_tile(k));
    }
}

#[test]
fn the_engine_uses_the_forms_for_riichi() {
    // 局の中の立直の判定：バ萬と 7m の嵌張（6m 待ち）は聴牌でない。7m の刻子と東の単騎は聴牌
    let riichi_on = |hand: &str| {
        let k = Setup::new(fever(), [hand, J1, J2]).draws("S").kyoku();
        choices(&k, 0).iter().any(|a| a.starts_with("reach:S"))
    };
    assert!(riichi_on("7mr 7mr 7mR 1p 2p 3p 4p 5p 6p 2s 3s 4s E"));
    assert!(!riichi_on("5m 7mr 1p 2p 3p 4p 5p 6p 2s 3s 4s E E"));
    // 7m を 9m と読んだ 2 つの対子（七対子の 6 組 ＋ 東の単騎）
    assert!(riichi_on("7mr 7mr 7mr 7mR 1p 1p 3p 3p 5s 5s W W E"));
}
