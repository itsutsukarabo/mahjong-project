//! フリテンアガリ禁止（`calls.furiten_tsumo`、CUSTOM_TILES_PLAN §14、要件 3 版 §2.6、オーナー 2026-12-28）。
//! 手で組んだ 4 人打ちの局（天鳳四麻相当のプリセット）で、フリテンの種類ごとにツモ和了の選択肢を確かめる。
//!
//! - 捨て牌のフリテン：`false` ならツモ和了できない（`true` は今までどおりできる）
//! - 同巡のフリテン（ロンできる牌を見送った）：ツモ和了については自分のツモの時点で解ける（Q42）
//! - 立直の後の見逃し：`false` なら局の終わりまでツモ和了できない
//! - 暗槓の後の嶺上牌：待ちを今の手から数え直す（前の打牌の時の待ちを使わない）

use mj_core::event::Event;
use mj_core::kyoku::Kyoku;
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{Scenario, act, auto_to_end, auto_until_seat, choices};

/// 5s 6s の両面（4s・7s 待ち）で、門前の聴牌
const TENPAI: &str = "1m 2m 3m 4m 5m 6m 7m 8m 9m 2p 2p 5s 6s";
const S1: &str = "1m 4m 7m 1p 4p 7p 3s 9s E S W N P";
const S2: &str = "1m 4m 7m 2p 5p 8p 3s 9s E S W N F";
const S3: &str = "3m 6m 9m 3p 6p 9p 3s 9s E S W N C";

fn rules(furiten_tsumo: bool) -> Rules {
    presets::with(
        &presets::tenhou_yonma(),
        &format!(
            "[calls]\nfuriten_tsumo = {furiten_tsumo}\n[riichi]\nauto_win_after_riichi = false"
        ),
    )
}

fn can_tsumo(k: &Kyoku, seat: u8) -> bool {
    choices(k, seat).iter().any(|c| c == "tsumo")
}

/// 親が第 1 ツモの 4s を切り（捨て牌のフリテン）、次のツモで 7s を引くまで
fn discard_furiten(furiten_tsumo: bool) -> Kyoku {
    let mut k = Scenario::new(rules(furiten_tsumo), &[TENPAI, S1, S2, S3])
        .draws("4s 8s 8s 8s 7s")
        .kyoku();
    act(&mut k, 0, "dahai:4s:tsumogiri");
    assert!(auto_until_seat(&mut k, 0));
    k
}

#[test]
fn a_discard_furiten_hand_cannot_win_by_tsumo() {
    let k = discard_furiten(false);
    let c = choices(&k, 0);
    assert!(!can_tsumo(&k, 0), "{c:?}");
    // ツモ切り・ほかの打牌はできる（局は続く）
    assert!(c.iter().any(|c| c.starts_with("dahai:7s")), "{c:?}");
}

#[test]
fn with_the_key_on_a_furiten_hand_can_still_win_by_tsumo() {
    let mut k = discard_furiten(true);
    assert!(can_tsumo(&k, 0), "{:?}", choices(&k, 0));
    act(&mut k, 0, "tsumo");
    assert!(k.is_done());
}

#[test]
fn a_hand_that_is_not_furiten_wins_by_tsumo_either_way() {
    // 捨て牌に待ちがない（第 1 ツモの E を切る）なら、キーに関係なくツモ和了できる
    for on in [true, false] {
        let mut k = Scenario::new(rules(on), &[TENPAI, S1, S2, S3])
            .draws("E 8s 8s 8s 7s")
            .kyoku();
        act(&mut k, 0, "dahai:E:tsumogiri");
        assert!(auto_until_seat(&mut k, 0));
        assert!(can_tsumo(&k, 0), "{on}: {:?}", choices(&k, 0));
    }
}

#[test]
fn same_turn_furiten_is_lifted_for_tsumo_at_the_own_draw() {
    // Q42：席 1 は親の 4s を見送る（同巡のフリテン。ロンについては自分の打牌まで続く）。次の自分のツモの 7s では和了できる
    let oya = "1p 4p 7p 2s 9s E S W N P C F 3m";
    for on in [true, false] {
        let mut k = Scenario::new(rules(on), &[oya, TENPAI, S2, S3])
            .draws("4s 7s")
            .kyoku();
        act(&mut k, 0, "dahai:4s:tsumogiri");
        assert!(
            choices(&k, 1).iter().any(|c| c == "ron"),
            "{:?}",
            choices(&k, 1)
        );
        act(&mut k, 1, "pass");
        assert!(auto_until_seat(&mut k, 1));
        assert!(can_tsumo(&k, 1), "{on}: {:?}", choices(&k, 1));
    }
}

#[test]
fn a_missed_win_after_riichi_blocks_tsumo_until_the_end() {
    // 席 1 は第 1 ツモの E で立直（4s・7s 待ち）。席 2 の 4s を見送る（立直の後の見逃し）。次の自分のツモの 7s
    let oya = "1p 4p 7p 2s 9s E S W N P C F 3m";
    for on in [true, false] {
        let mut k = Scenario::new(rules(on), &[oya, TENPAI, S2, S3])
            .draws("F E 4s 8s 8s 7s")
            .kyoku();
        act(&mut k, 0, "dahai:F:tsumogiri");
        act(&mut k, 1, "reach:E:tsumogiri");
        assert!(auto_until_seat(&mut k, 1));
        assert!(
            choices(&k, 1).iter().any(|c| c == "ron"),
            "{:?}",
            choices(&k, 1)
        );
        act(&mut k, 1, "pass");
        // 立直の後は、ツモ切りしかない番に判断の時点がない（エンジンが進める）。`false` なら 7s もツモ切りになり、局は和了なしで流れる
        let reached = auto_until_seat(&mut k, 1);
        if on {
            assert!(reached && can_tsumo(&k, 1), "{:?}", choices(&k, 1));
        } else {
            assert!(!reached || !can_tsumo(&k, 1), "{:?}", choices(&k, 1));
            auto_to_end(&mut k);
            assert!(
                !k.events()
                    .iter()
                    .any(|e| matches!(e, Event::Hora(h) if h.actor == 1)),
                "席 1 はフリテンの立直なので和了しない"
            );
        }
    }
}

#[test]
fn the_rinshan_draw_after_an_ankan_counts_the_waits_of_the_hand_now() {
    // 親は第 1 ツモの 4p で 2p を切る：3p 3p 3p 4p の待ちは 2p・4p・5p で、捨て牌の 2p でフリテン。
    // 次のツモの 3p で暗槓すると、待ちは 4p の単騎だけになり、捨て牌の 2p は待ちでなくなる（フリテンでない）。
    // 嶺上牌の 4p は、キーに関係なくツモ和了できる（暗槓の前の打牌の時の待ちを使うと、`false` で断ってしまう）
    let hand = "1m 2m 3m 4m 5m 6m 7m 8m 9m 3p 3p 3p 2p";
    let s3 = "3m 6m 9m 6p 9p 1s 3s 9s E S W N C";
    for on in [true, false] {
        let mut k = Scenario::new(rules(on), &[hand, S1, S2, s3])
            .draws("4p 8s 8s 8s 3p")
            .rinshan("4p")
            .kyoku();
        act(&mut k, 0, "dahai:2p");
        assert!(auto_until_seat(&mut k, 0));
        // 暗槓の前は、捨て牌の 2p でフリテン（3p を引いた形は和了でないので、ここではツモ和了の選択肢そのものがない）
        act(&mut k, 0, "ankan:3p");
        assert!(can_tsumo(&k, 0), "{on}: {:?}", choices(&k, 0));
    }
}

#[test]
fn every_current_preset_keeps_tsumo_on_furiten() {
    // 天鳳三麻・雀魂三麻（直した版・凍結の版）・フィーバー三麻・天鳳四麻（凍結の版も）はフリテンでもツモ和了できる（今の動作のまま）
    for name in [
        "tenhou-sanma",
        "tenhou-sanma-v1",
        "mjsoul-sanma",
        "mjsoul-sanma-v1",
        "fever-sanma",
        "tenhou-yonma",
        "tenhou-yonma-v1",
        "test-yonma",
    ] {
        let r = presets::by_name(name).unwrap();
        assert!(r.calls.furiten_tsumo, "{name}");
    }
}
