//! 段 2 の T5（新しいアリス）：天鳳の山の形（`dead_wall_constant`）でめくる所が、CUSTOM_TILES_PLAN §15.3 の表の全部の行のとおり。
//!
//! 表の「Dm」はドラ表示の列の m 枚目（エンジンの `dora_indicators[m − 1]`）、「[i]」は `pile[i]`。
//! 下の期待は表の行をそのまま写したもの（`P53..P31` は 53 から 31 まで 2 つおき）。

use mj_core::alice::{Spot, dead_wall_spots};

fn spots(s: &str) -> Vec<Spot> {
    let mut out = Vec::new();
    for w in s.split_whitespace() {
        if let Some(m) = w.strip_prefix('D') {
            out.push(Spot::Dora(m.parse::<usize>().unwrap() - 1));
        } else if let Some(p) = w.strip_prefix('P') {
            match p.split_once("..") {
                Some((a, b)) => {
                    let (a, b): (usize, usize) = (
                        a.parse().unwrap(),
                        b.trim_start_matches('P').parse().unwrap(),
                    );
                    let mut i = a;
                    loop {
                        out.push(Spot::Pile(i));
                        if i == b {
                            break;
                        }
                        i -= 2;
                    }
                }
                None => out.push(Spot::Pile(p.parse().unwrap())),
            }
        } else {
            panic!("{w}");
        }
    }
    out
}

/// (槓, 抜き, ツモ, 残り, めくる所)
type Row = (usize, usize, usize, usize, &'static str);

fn check(name: &str, pile_len: usize, r: usize, rows: &[Row]) {
    for &(kans, nuki, front, left, want) in rows {
        let draws = kans + nuki;
        // 通常のツモの残り ＝ L − 4 − 嶺上の回数 − ツモ（表の「残り」と同じ数えであることも見る）
        assert_eq!(
            pile_len - 4 - draws - front,
            left,
            "{name} {kans} {nuki} {front}"
        );
        let got = dead_wall_spots(pile_len, front, draws, kans, r, 14, 5);
        assert_eq!(
            got,
            spots(want),
            "{name} 槓 {kans} 抜き {nuki} ツモ {front}"
        );
    }
}

#[test]
fn tenhou_sanma_r8() {
    check(
        "三麻",
        59,
        8,
        &[
            (0, 0, 30, 25, "D2 D3 P53..P31"),
            (0, 0, 54, 1, "D2 D3"),
            (0, 0, 55, 0, "D2 D3"),
            (1, 0, 30, 24, "D3 P53..P31"),
            (2, 0, 30, 23, "D4 P51..P31"),
            (3, 0, 30, 22, "P51..P31"),
            (4, 0, 30, 21, "P49..P31"),
            (0, 2, 30, 23, "D2 D3 D4 P51..P31"),
            (0, 4, 30, 21, "D2 D3 D4 D5 P49..P31"),
            (2, 2, 30, 21, "D4 D5 P49..P31"),
            (4, 4, 47, 0, "P49 P47"),
            (4, 0, 51, 0, ""),
        ],
    );
}

#[test]
fn tenhou_yonma_r4() {
    check(
        "四麻",
        74,
        4,
        &[
            (0, 0, 30, 40, "D2 D3 D4 D5 P68..P30"),
            (0, 0, 70, 0, "D2 D3 D4 D5"),
            (1, 0, 30, 39, "D3 D4 D5 P68..P30"),
            (4, 0, 30, 36, "P68..P30"),
            (4, 0, 66, 0, "P68 P66"),
        ],
    );
}

#[test]
fn yonma_with_four_north_r8() {
    check(
        "四麻・北 4 枚",
        74,
        8,
        &[
            (0, 0, 30, 40, "D2 D3 P68..P30"),
            (0, 4, 30, 36, "D2 D3 D4 D5 P64..P30"),
            (3, 0, 30, 37, "P66..P30"),
            (4, 0, 30, 36, "P64..P30"),
            (4, 4, 62, 0, "P64 P62"),
            (0, 4, 66, 0, "D2 D3 D4 D5"),
        ],
    );
}
