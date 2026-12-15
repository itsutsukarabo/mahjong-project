//! 段 F1-2 の 4 つ目の区切り（2026-12-14）：流し役満（`draws.nagashi_value = "yakuman"`、FS §3）。
//! 払い方は役満のツモと同じ（Q-B6：40 点ずつ 2 人から）、ノーテン罰符はしない（確認 3）、7m の捨て牌は 9m とみなす（D-171）、
//! 流局の理由は `nagashi_yakuman`。天鳳三麻・雀魂三麻（`mangan`）は今のまま。

#[path = "common/fever.rs"]
mod fever;

use fever::*;
use mj_core::event::{Event, KyokuEnd, Ryukyoku};
use mj_core::kyoku::Kyoku;
use mj_core::rules::{NagashiValue, Rules, presets};
use mj_core::scenario::{Scenario, auto_to_end};

fn ryukyoku(k: &Kyoku) -> &Ryukyoku {
    k.events()
        .iter()
        .find_map(|e| match e {
            Event::Ryukyoku(r) => Some(&**r),
            _ => None,
        })
        .expect("ryukyoku")
}

fn kyoku_end(k: &Kyoku) -> &KyokuEnd {
    k.events()
        .iter()
        .find_map(|e| match e {
            Event::KyokuEnd(e) => Some(&**e),
            _ => None,
        })
        .expect("kyoku_end")
}

/// フィーバーの牌の局：席2 は么九牌（7m を 1 枚含む）だけをツモ切りし、席0・席1 は中張牌をツモ切り。
/// 山 59 枚を全部決める（抜きドラの牌は全部手牌に置き、ツモに出さない）。だれも鳴かず、和了らない（既定の行動）
fn fever_nagashi(rules: Rules) -> Kyoku {
    let s0 = "1m 1m Fm Bm 1p 9p 1s 9s E S W N F";
    let s1 = "1m 1m Fm Bm 1p 9p 1s 9s E S W N C";
    let s2 = "F F C C P P P 7mr 7mr 7mn 2p 3p 4p";
    let yao = "1p 9p 1s 9s E S W N F C 1p 9p 1s 9s E S W 7mr N";
    let simple = "2p 2p 3p 3p 3p 4p 4p 4p 5p 5p 5p 5p 6p 6p 6p 6p 7pr 7pr 7pr 7pn 8p 8p 8p 8p \
                  2s 2s 2s 2s 3s 3s 3s 3s 4s 4s 4s 4s 5s 5s 5s 5s";
    let (mut y, mut s) = (yao.split(' '), simple.split_whitespace());
    let draws: Vec<&str> = (0..pile_len(&rules))
        .map(|i| {
            if i % 3 == 2 {
                y.next().expect("yaochu")
            } else {
                s.next().expect("simple")
            }
        })
        .collect();
    assert!(y.next().is_none() && s.next().is_none());
    let draws = draws.join(" ");
    let mut k = Setup::new(rules, [s0, s1, s2])
        .draws(&draws)
        .dora("2p")
        .kyoku();
    auto_to_end(&mut k);
    k
}

#[test]
fn fever_nagashi_yakuman_pays_40_from_each_and_counts_7m_as_a_terminal() {
    let k = fever_nagashi(fever());
    let r = ryukyoku(&k);
    assert_eq!(r.reason.as_str(), "nagashi_yakuman");
    // 役満のツモ（40 翻 × 1 点を 2 人から）。ノーテン罰符はしない（席2 はノーテンでも払わない）
    assert_eq!(r.deltas, vec![-40, -40, 80]);
    // レーキ：収入 80 点 → 上限 4 点
    let e = kyoku_end(&k);
    assert_eq!(e.rake, Some(vec![0, 0, 4]));
    // 持ち点は 0 から（`points.starting = 0`、§14.8 の 2）：−40・−40・80 − レーキ 4 ＝ 76
    assert_eq!(e.scores, vec![-40, -40, 76]);
    // 7m を 9m とみなさなければ、7m を切った席2 の流しは成立しない（ただの荒牌流局。ノーテン罰符）
    let k = fever_nagashi(fever_with("[tiles]\nseven_as_nine = []"));
    assert_eq!(ryukyoku(&k).reason.as_str(), "exhaustive");
}

#[test]
fn fever_nagashi_payment_values() {
    // 等分（`split_mangan`）：ロンの点（40 翻 × 2）を 2 人で等分 → 同じ 40 点ずつ
    let k = fever_nagashi(fever_with("[draws]\nnagashi_payment = 'split_mangan'"));
    assert_eq!(ryukyoku(&k).deltas, vec![-40, -40, 80]);
    // 役満の翻を変えると、その翻で払う
    let k = fever_nagashi(fever_with("[yakuman]\nhan_value = 30"));
    assert_eq!(ryukyoku(&k).deltas, vec![-30, -30, 60]);
    // 流しなし
    let k = fever_nagashi(fever_with("[draws]\nnagashi_mangan = false"));
    assert_eq!(ryukyoku(&k).reason.as_str(), "exhaustive");
}

#[test]
fn han_linear_has_no_nagashi_mangan() {
    let mut r = fever();
    assert!(r.validate().is_ok());
    r.draws.nagashi_value = NagashiValue::Mangan;
    let e = format!("{:?}", r.validate().unwrap_err());
    assert!(e.contains("draws.nagashi_value"), "{e}");
    // 流しがなければ組み合わせてよい
    r.draws.nagashi_mangan = false;
    assert!(r.validate().is_ok());
}

/// 天鳳三麻の牌の流し（`rules_kyoku.rs` の `nagashi_mangan_true_and_false` と同じ形：席2 が么九牌だけをツモ切り）
fn tenhou_nagashi(o: &str) -> Ryukyoku {
    let yao = ["1m", "9m", "1p", "9p", "1s", "9s", "E", "S", "W"];
    let simple = [
        "2p", "3p", "4p", "5p", "6p", "7p", "8p", "2s", "3s", "4s", "5s", "6s", "7s", "8s", "2p",
        "3p", "4p", "6p", "7p", "8p",
    ];
    let mut draws = Vec::new();
    let (mut y, mut s) = (0, 0);
    for i in 0..29 {
        if i % 3 == 2 {
            draws.push(yao[y]);
            y += 1;
        } else {
            draws.push(simple[s]);
            s += 1;
        }
    }
    let s0 = "1m 1m 2p 6p 3s 7s S W F F C N N";
    let s1 = "9m 9m 1p 4p 8p 2s 6s 9s P P C N N";
    let s2 = "1m 9m 1p 5p 7p 3s 4s 8s E S P F C";
    let rules = presets::with(
        &presets::tenhou_sanma(),
        &format!("[wall]\ndead_wall = 40\n{o}"),
    );
    let mut k = Scenario::new(rules, &[s0, s1, s2])
        .draws(&draws.join(" "))
        .kyoku();
    auto_to_end(&mut k);
    ryukyoku(&k).clone()
}

#[test]
fn tenhou_nagashi_is_mangan_and_yakuman_follows_the_key() {
    // 今のまま：流し満貫（子の満貫ツモ、ツモ損）
    let r = tenhou_nagashi("");
    assert_eq!(
        (r.reason.as_str(), r.deltas),
        ("nagashi_mangan", vec![-4000, -2000, 6000])
    );
    // 符と翻の点数での流し役満：子の役満ツモ（親 16000・子 8000、ツモ損）
    let r = tenhou_nagashi("[draws]\nnagashi_value = 'yakuman'");
    assert_eq!(
        (r.reason.as_str(), r.deltas),
        ("nagashi_yakuman", vec![-16000, -8000, 24000])
    );
    // 等分：子の役満のロン 32000 を 2 人で
    let r = tenhou_nagashi("[draws]\nnagashi_value = 'yakuman'\nnagashi_payment = 'split_mangan'");
    assert_eq!(r.deltas, vec![-16000, -16000, 32000]);
    // 等分の流し満貫は今のまま（子の満貫のロン 8000 を 2 人で）
    let r = tenhou_nagashi("[draws]\nnagashi_payment = 'split_mangan'");
    assert_eq!(r.deltas, vec![-4000, -4000, 8000]);
}
