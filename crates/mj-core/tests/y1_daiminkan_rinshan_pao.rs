//! 大明槓の嶺上開花の責任払い（`calls.daiminkan_rinshan_pao`、YONMA_PLAN Q-Y4、オーナー 2026-12-26）。
//! 手で組んだ 4 人打ちの局（天鳳四麻相当のプリセット）で、あり・なしの両方の払い方を確かめる。
//!
//! 局：親（席 0）が第 1 ツモの 2s を切り、席 1 が 222s で大明槓、嶺上牌の 9s で単騎のツモ和了（嶺上開花 1 翻 40 符。
//! 子のツモ：親 700・子 400・400、合計 1500）。ドラ表示は北・南（ドラは東・西で、だれの手にもない）

use mj_core::event::{Event, Hora};
use mj_core::kyoku::Kyoku;
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{Scenario, act};
use mj_core::yaku::Yaku;

const OYA: &str = "1m 4m 7m 1p 4p 7p 3s 6s E S W N P";
const KAN: &str = "2s 2s 2s 1m 2m 3m 4m 5m 6m 7p 8p 9p 9s";
const S2: &str = "1m 4m 7m 2p 5p 8p 3s 6s E S W N F";
const S3: &str = "3m 6m 9m 3p 6p 9p 4s 7s E S W N C";

fn rules(on: bool) -> Rules {
    presets::with(
        &presets::tenhou_yonma(),
        &format!("[calls]\ndaiminkan_rinshan_pao = {on}"),
    )
}

fn hora(k: &Kyoku) -> &Hora {
    k.events()
        .iter()
        .find_map(|e| match e {
            Event::Hora(h) => Some(&**h),
            _ => None,
        })
        .expect("hora")
}

/// 親の 2s に大明槓して、嶺上牌でツモ和了するまで
fn rinshan_after_daiminkan(on: bool, honba: u32) -> Kyoku {
    let mut k = Scenario::new(rules(on), &[OYA, KAN, S2, S3])
        .draws("2s")
        .rinshan("9s")
        .dora("N S")
        .honba(honba, 0)
        .kyoku();
    act(&mut k, 0, "dahai:2s:tsumogiri");
    act(&mut k, 1, "daiminkan");
    act(&mut k, 1, "tsumo");
    let h = hora(&k);
    assert_eq!((h.actor, h.target), (1, 1));
    let yaku: Vec<Yaku> = h.yaku.iter().map(|y| y.yaku).collect();
    assert_eq!(yaku, vec![Yaku::Rinshan]);
    assert_eq!((h.han, h.fu), (1, 40));
    k
}

#[test]
fn the_daiminkan_discarder_pays_the_whole_rinshan_tsumo() {
    let k = rinshan_after_daiminkan(true, 0);
    let h = hora(&k);
    assert_eq!(h.pao, Some(0), "払うのは 2s を切った親");
    assert_eq!(
        h.deltas,
        vec![-1500, 1500, 0, 0],
        "ツモの合計 700 + 400 + 400"
    );
    assert_eq!(h.points, 1500);
    // 積み棒もツモの合計（100 × 3 人 × 2 本場）を払う人が全部
    let k = rinshan_after_daiminkan(true, 2);
    let h = hora(&k);
    assert_eq!(h.pao, Some(0));
    assert_eq!(h.deltas, vec![-2100, 2100, 0, 0]);
}

#[test]
fn without_the_key_the_rinshan_tsumo_after_a_daiminkan_is_a_plain_tsumo() {
    let k = rinshan_after_daiminkan(false, 0);
    let h = hora(&k);
    assert_eq!(h.pao, None);
    assert_eq!(h.deltas, vec![-700, 1500, -400, -400]);
    let k = rinshan_after_daiminkan(false, 2);
    let h = hora(&k);
    assert_eq!(h.deltas, vec![-900, 2100, -600, -600]);
}

#[test]
fn a_rinshan_tsumo_after_an_ankan_has_no_liable_player_even_with_the_key() {
    // 親が第 1 ツモの 2s で暗槓、嶺上牌の 9s でツモ和了（大明槓ではないので、キーがあってもふつうの払い）
    let mut k = Scenario::new(rules(true), &[KAN, OYA, S2, S3])
        .draws("2s")
        .rinshan("9s")
        .dora("N S")
        .kyoku();
    act(&mut k, 0, "ankan:2s");
    act(&mut k, 0, "tsumo");
    let h = hora(&k);
    assert_eq!(h.actor, 0);
    assert_eq!(h.pao, None);
    let total: i32 = h.deltas[1..].iter().sum();
    assert_eq!(h.deltas[0], -total);
    assert!(
        h.deltas[1..].iter().all(|&d| d == h.deltas[1] && d < 0),
        "親のツモは子 3 人が同じ額：{:?}",
        h.deltas
    );
}

#[test]
fn every_current_preset_keeps_the_key_off() {
    // 天鳳三麻・雀魂三麻（直した版・凍結の版）・フィーバー三麻・天鳳四麻は「なし」（今の動作のまま）
    for name in [
        "tenhou-sanma",
        "tenhou-sanma-v1",
        "mjsoul-sanma",
        "mjsoul-sanma-v1",
        "fever-sanma",
        "tenhou-yonma",
    ] {
        let r = presets::by_name(name).unwrap();
        assert!(!r.calls.daiminkan_rinshan_pao, "{name}");
    }
}
