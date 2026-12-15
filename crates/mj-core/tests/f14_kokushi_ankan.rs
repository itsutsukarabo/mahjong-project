//! フィーバーでは暗槓に国士無双でロンできる（Q-A31、オーナー 2026-12-16）。天鳳三麻はできない。

#[path = "common/fever.rs"]
mod fever_common;

use fever_common::*;
use mj_core::event::Event;
use mj_core::kyoku::Kyoku;
use mj_core::rules::{Rules, presets};
use mj_core::scenario::act;
use mj_core::yaku::Yaku;

/// 席 0 が 1p を 4 枚そろえて暗槓する。席 1 は 1p 待ちの国士無双（9m の代わりに 7m）。席 2 は 1p 待ちのふつうの聴牌
const KAN_1P: &str = "1p 1p 1p 2s 3s 4s 6s 6s 8s 8s 4p 6p 8p";
const KOKUSHI_1P: &str = "1m 7mr 9p 1s 9s E S W N P F C C";
const RYANMEN_1P: &str = "2p 3p 4s 5s 6s 2s 3s 4s E E E S S";

fn after_ankan(rules: Rules) -> Kyoku {
    let mut k = Setup::new(rules, [KAN_1P, KOKUSHI_1P, RYANMEN_1P])
        .draws("1p")
        .kyoku();
    act(&mut k, 0, "ankan:1p");
    k
}

#[test]
fn kokushi_wins_on_an_ankan_under_the_fever_rules() {
    for rules in [presets::fever_sanma(), fever()] {
        let mut k = after_ankan(rules);
        assert!(has(&k, 1, "ron") && has(&k, 1, "pass"));
        // 国士無双でない手はロンできない
        assert!(!has(&k, 2, "ron"));
        act(&mut k, 1, "ron");
        let h = hora(&k);
        assert_eq!((h.actor, h.target, h.pai.to_string()), (1, 0, "1p".into()));
        assert_eq!(yaku_of(&k), [Yaku::Kokushi]);
        // 役満 40 翻 × 2 点を、暗槓した人が払う
        assert_eq!(h.points, 80);
        assert_eq!(h.deltas, [-80, 80, 0]);
        // レーキ：収入 80 点 → 4 点
        let end = k.events().iter().find_map(|e| match e {
            Event::KyokuEnd(e) => Some(e.scores.clone()),
            _ => None,
        });
        assert_eq!(end.unwrap(), [-80, 76, 0]);
    }
}

#[test]
fn passing_the_ankan_lets_the_kan_go_on() {
    let mut k = after_ankan(presets::fever_sanma());
    act(&mut k, 1, "pass");
    assert_eq!(rinshan_draws(&k), 1);
    assert!(!k.events().iter().any(|e| matches!(e, Event::Hora(_))));
}

#[test]
fn the_tenhou_value_keeps_the_ankan_safe() {
    // 同じ場面で、このキーだけを天鳳三麻の値に
    let off = "[yakuman]\nkokushi_ron_on_ankan = false";
    let k = after_ankan(fever_with(off));
    assert!(!has(&k, 1, "ron"));
    assert_eq!(rinshan_draws(&k), 1);
    assert!(!presets::tenhou_sanma().yakuman.kokushi_ron_on_ankan);
    // 天鳳三麻のルールそのもの（ふつうの国士無双の形）でも出ない
    let mut k = mj_core::scenario::Scenario::new(
        presets::tenhou_sanma(),
        &[KAN_1P, "1m 9m 9p 1s 9s E S W N P F C C", RYANMEN_1P],
    )
    .draws("1p")
    .kyoku();
    act(&mut k, 0, "ankan:1p");
    assert!(!has(&k, 1, "ron"));
}

#[test]
fn an_ankan_of_7m_is_won_as_9m() {
    // 席 1 は 9m（＝7m）待ちの国士無双。席 0 が 7m を 4 枚（赤 3・虹 1）暗槓する
    let mut k = Setup::new(
        presets::fever_sanma(),
        [
            "7mr 7mr 7mr 2s 3s 4s 6s 6s 8s 8s 4p 6p 8p",
            "1m 1p 9p 1s 9s E S W N P F C C",
            RYANMEN_1P,
        ],
    )
    .draws("7mn")
    .kyoku();
    act(&mut k, 0, "ankan:7m");
    act(&mut k, 1, "ron");
    assert_eq!(yaku_of(&k), [Yaku::Kokushi]);
    assert_eq!(hora(&k).deltas, [-80, 80, 0]);
}
