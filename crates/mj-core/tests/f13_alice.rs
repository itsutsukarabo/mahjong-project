//! 段 F1-3 の 1 つ目の区切り：アリス／チューリップの数え方とめくる列（FS §4、FEVER_RULES_PLAN §13）。
//! 和了の点への組み込みは 2 つ目の区切り（ここは関数だけ）。

#[path = "common/fever.rs"]
mod fever;

use fever::*;
use mj_core::alice::{self, Judge};
use mj_core::rules::{AliceFallStart, AliceMode, AliceRules, Rules, WallLayout, presets};
use mj_core::tile::Tile;
use mj_core::wall_layout::FixedRinshan;

fn t(s: &str) -> Tile {
    s.parse().unwrap()
}

fn ts(s: &str) -> Vec<Tile> {
    s.split_whitespace().map(t).collect()
}

/// 和了した手牌（手の中の牌・和了牌・暗槓・抜きドラをまとめた列）。虹 7 が 1 枚、抜きドラ 1m・フィ萬（3m）
const HAND: &str = "5p 5p 6p 7pR 1s 9s E N P 1m 3m 7m";

fn h(judge: Judge, flipped: &str, fi_ba: bool) -> u32 {
    alice::hits(judge, t(flipped), &ts(HAND), fi_ba)
}

/// アリス（同じ牌）とチューリップ（同じ種類で ±1、めくった牌も含む）の数え方を、牌の種類ごとに手で数えた値と比べる
#[test]
fn alice_and_tulip_count_by_kind() {
    use Judge::{Alice, Tulip};
    // (めくった牌, アリス, チューリップ)
    let table = [
        ("5p", 2, 3),  // 4p 5p 6p → 5p 5p 6p
        ("4p", 0, 2),  // 3p 4p 5p
        ("9p", 0, 0),  // 8p 9p 1p（1 と 9 がつながる）
        ("8p", 0, 1),  // 7p 8p 9p → 7pR
        ("7pr", 1, 2), // 赤・虹を区別しない（Q-B9）。6p 7p 8p
        ("2s", 0, 1),  // 1s 2s 3s
        ("1s", 1, 2),  // 9s 1s 2s
        ("8s", 0, 1),  // 7s 8s 9s
        ("S", 0, 1),   // 東 南 西 → 東
        ("W", 0, 1),   // 南 西 北 → 北
        ("N", 1, 2),   // 西 北 東
        ("C", 0, 1),   // 發 中 白 → 白
        ("Pp", 1, 1),  // 白ポッチは白と同じ（Q-B9）
        ("1m", 1, 3),  // 抜きドラも数える。萬子は手の萬子全部（1m・3m・7m）
        ("5m", 1, 3),  // バ萬：アリスは手のフィ萬・バ萬の両方
        ("3m", 1, 3),  // フィ萬
        ("7mR", 1, 3),
    ];
    for (f, a, tu) in table {
        assert_eq!(h(Alice, f, true), a, "alice {f}");
        assert_eq!(h(Tulip, f, true), tu, "tulip {f}");
    }
    // フィ萬・バ萬の枠でない萬子（`tiles.manzu = "all"`）はふつうの数牌：5m はアリス 0（3m は別の牌）、1m のチューリップは 9m 1m 2m
    assert_eq!(h(Alice, "5m", false), 0);
    assert_eq!(h(Tulip, "5m", false), 0);
    assert_eq!(h(Tulip, "1m", false), 1);
    assert_eq!(h(Tulip, "2m", false), 2); // 1m 2m 3m
}

/// 手で組んだ列で、判定の種類（パターン A・B・C）・転落カウントの初期値 0〜2・めくれる残り 0〜3 枚ごとに、めくった枚数とヒットを比べる
#[test]
fn alice_runs_follow_the_mode_and_the_fall_count() {
    use AliceMode::{AliceAlice as C, TulipAlice as B, TulipTulip as A};
    let hand = ts(HAND);
    // (判定, 初期値, 列, めくった枚数, ヒット)
    let table: [(AliceMode, u32, &str, usize, u32); 17] = [
        // パターン C（アリス・アリス）
        (C, 0, "4p 5p 9p 2s", 1, 0),
        (C, 1, "4p 5p 9p 2s", 3, 2), // 4p 外れ（0）→ 5p 2 → 9p 外れ（−1）
        (C, 2, "4p 5p 9p 2s", 4, 2),
        (C, 0, "5p 1s N 9p 2s", 4, 4), // 当たりの間は続く
        // パターン B（チューリップ・アリス）：4p はチューリップで 2 ヒットだが、アリスで外れなのでカウントは減る
        (B, 0, "4p 2s 9p 5p", 1, 2),
        (B, 1, "4p 2s 9p 5p", 2, 3),
        (B, 2, "4p 2s 9p 5p", 3, 3),
        (B, 0, "5p 4p", 2, 5),
        // パターン A（チューリップ・チューリップ）：チューリップで外れたときだけ減る
        (A, 0, "4p 2s 9p 5p", 3, 3),
        (A, 1, "4p 2s 9p 5p", 4, 6),
        (A, 2, "4p 2s 9p 5p", 4, 6), // めくれる牌が尽きて終わり
        // めくれる残り 0〜3 枚
        (C, 0, "", 0, 0),
        (A, 2, "", 0, 0),
        (C, 2, "5p", 1, 2),
        (B, 2, "4p 2s", 2, 3),
        (A, 0, "9p 5p 5p", 1, 0),
        (A, 2, "9p 9p 5p", 3, 3),
    ];
    for (mode, fall, row, n, hits) in table {
        let r = alice::run(mode, fall, &ts(row), &hand, true);
        assert_eq!(
            (r.flipped.len(), r.hits),
            (n, hits),
            "{mode:?} fall={fall} row={row}"
        );
        assert_eq!(r.flipped, ts(row)[..n].to_vec(), "めくった牌はめくった順");
    }
    // ルールから：転落カウントの初期値は手の虹 7 の枚数（1）、`zero` なら 0
    let fever = fever();
    let row = ts("4p 5p 9p 2s");
    assert_eq!(alice::run_with(&fever, C, &row, &hand).hits, 2);
    let zero = fever_with("[alice]\nfall_start = 'zero'");
    assert_eq!(alice::run_with(&zero, C, &row, &hand).flipped.len(), 1);
}

/// Q-A25 の A（オーナー 2026-12-14）：暗槓の牌も手牌に数える。和了牌・抜きドラも数える。
/// 例：立直して 7p を暗槓（赤 3・虹 1）、めくった牌が 7p → 4 ヒット、転落カウントの初期値 1
#[test]
fn fall_start_counts_rainbows_in_ankan_and_the_win_tile() {
    let rules = fever();
    // 手の中の牌 ＋ 和了牌（2s）＋ 暗槓（7pr 7pr 7pr 7pR）
    let hand = ts("5p 6p 1s 2s 3s 4s 4s E E E 7pr 7pr 7pr 7pR");
    assert_eq!(alice::fall_start(&rules.alice, &hand), 1);
    let r = alice::run_with(&rules, AliceMode::AliceAlice, &ts("7p 9p 9p"), &hand);
    assert_eq!(
        (r.flipped.len(), r.hits),
        (3, 4),
        "7p で 4 ヒット → 外れ（0）→ 外れ（−1）"
    );
    // 和了牌の虹 7 も数える
    let hand = ts("7sR 7s 7s 1p 2p 3p E E 7pR");
    assert_eq!(alice::fall_start(&rules.alice, &hand), 2);
    let zero = fever_with("[alice]\nfall_start = 'zero'");
    assert_eq!(alice::fall_start(&zero.alice, &hand), 0);
}

/// 判定の種類は和了のしかたで決まる：白ポッチの一発ツモ ＝ A、ほかの一発ツモ ＝ B、ロン・一発でないツモ ＝ C
#[test]
fn mode_follows_the_win() {
    let r = AliceRules::default();
    assert_eq!(alice::mode_for(&r, true, true, true), AliceMode::TulipTulip);
    assert_eq!(
        alice::mode_for(&r, true, true, false),
        AliceMode::TulipAlice
    );
    assert_eq!(
        alice::mode_for(&r, true, false, true),
        AliceMode::AliceAlice
    );
    assert_eq!(
        alice::mode_for(&r, true, false, false),
        AliceMode::AliceAlice
    );
    assert_eq!(
        alice::mode_for(&r, false, true, false),
        AliceMode::AliceAlice
    );
    assert_eq!(
        alice::mode_for(&r, false, false, false),
        AliceMode::AliceAlice
    );
    // キーの値に従う（どの値も、どのパターンに置ける）
    for &m in AliceMode::ALL {
        let k = AliceRules {
            mode_pocchi_ippatsu_tsumo: m,
            mode_ippatsu_tsumo: m,
            mode_other: m,
            ..r
        };
        for (tsumo, ippatsu, pocchi) in [
            (true, true, true),
            (true, true, false),
            (false, false, false),
        ] {
            assert_eq!(alice::mode_for(&k, tsumo, ippatsu, pocchi), m);
        }
        assert_eq!(
            (m.hit(), m.fall()).0 == Judge::Alice,
            m == AliceMode::AliceAlice
        );
    }
    assert_eq!(AliceMode::TulipAlice.fall(), Judge::Alice);
    assert_eq!(AliceMode::TulipTulip.fall(), Judge::Tulip);
}

/// めくる列：カンドラの列を k 列外したら c(k) の上段から、まだツモっていない上段だけ（Q-A3・A6）
#[test]
fn alice_row_starts_left_of_the_kan_dora() {
    let fever = fever();
    assert_eq!(fever.wall.layout, WallLayout::FixedRinshan);
    let layout = FixedRinshan {
        pile_len: pile_len(&fever),
        rinshan_tiles: 12,
    };
    assert_eq!(layout.pile_len, 59);
    // 位置が分かるよう、上段（pile の奇数の位置）に数の牌を順に置いた山
    let kinds =
        ts("1p 2p 3p 4p 5p 6p 7p 8p 9p 1s 2s 3s 4s 5s 6s 7s 8s 9s E S W N P F C 1m 3m 5m 7m");
    let pile: Vec<Tile> = (0..59)
        .map(|i| {
            if i % 2 == 1 {
                kinds[(57 - i) / 2]
            } else {
                t("2s")
            }
        })
        .collect();
    let before = pile.clone();
    for k in 0..=2 {
        for drawn in [0, 10, 50, 53, 54, 55, 56, 57, 59 - 2 * k] {
            let row = alice::row(&layout, &pile, drawn, k);
            let want: Vec<Tile> = (0..layout.alice_limit(drawn, k))
                .map(|m| kinds[k + m])
                .collect();
            assert_eq!(row, want, "k={k} drawn={drawn}");
            assert!(row.len() <= (59 - 2 * k).saturating_sub(drawn) / 2);
        }
    }
    // 槓なしで残り 3 枚（c1 の下段・c0 の上段・c0 の下段）なら c0 の上段の 1 枚だけ（Q-A6 の例）、残り 1 枚以下なら 0 枚
    assert_eq!(alice::row(&layout, &pile, 56, 0), vec![kinds[0]]);
    assert!(alice::row(&layout, &pile, 58, 0).is_empty());
    assert_eq!(pile, before, "めくった牌は動かさない（Q-A4）");
}

/// アリスは、めくる位置の決まりと点の式のあるルールだけ（`Rules::validate`）
#[test]
fn alice_needs_fixed_rinshan_and_han_linear() {
    let mut r = fever();
    assert!(r.alice.enabled && r.validate().is_ok());
    r.alice.enabled = false;
    assert!(r.validate().is_ok());
    // 符と翻の点数（天鳳三麻の点）
    let mut fu_han = tenhou_tiles("");
    fu_han.alice.enabled = true;
    let e = format!("{:?}", fu_han.validate().unwrap_err());
    assert!(
        e.contains("alice.enabled needs points.scoring han_linear"),
        "{e}"
    );
    assert!(!e.contains("fixed_rinshan"), "{e}");
    // 今の王牌の形
    let mut tenhou = presets::tenhou_sanma();
    tenhou.alice.enabled = true;
    let e = format!("{:?}", tenhou.validate().unwrap_err());
    assert!(
        e.contains("alice.enabled needs wall.layout fixed_rinshan"),
        "{e}"
    );
}

/// 天鳳三麻・雀魂三麻・四麻のプリセットはアリスなしで、値は足す前の動作（区画の既定）と同じ
#[test]
fn tenhou_has_no_alice() {
    let all: [Rules; 3] = [
        presets::tenhou_sanma(),
        presets::mjsoul_sanma(),
        presets::test_yonma(),
    ];
    for r in all {
        assert!(!r.alice.enabled);
        assert_eq!(r.alice, AliceRules::default());
    }
    let d = AliceRules::default();
    assert_eq!(d.fall_start, AliceFallStart::RainbowCount);
    assert_eq!(
        (
            d.mode_pocchi_ippatsu_tsumo,
            d.mode_ippatsu_tsumo,
            d.mode_other
        ),
        (
            AliceMode::TulipTulip,
            AliceMode::TulipAlice,
            AliceMode::AliceAlice
        )
    );
}
