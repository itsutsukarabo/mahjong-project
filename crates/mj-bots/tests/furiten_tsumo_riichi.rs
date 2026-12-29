//! RuleBot の立直とフリテンアガリ禁止（Q44、オーナー 2026-12-28、CUSTOM_TILES_PLAN §14.3）：
//! `calls.furiten_tsumo = false` の卓でフリテン（待ちの種類を自分で切っている）なら、立直しない。今のプリセット（`true`）は今までどおり立直する

use mj_bots::RuleBot;
use mj_core::action::Action;
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{Scenario, act, auto_until_seat};

/// 5s 6s の両面（4s・7s 待ち）。第 1 ツモの 4s を切り、次のツモの E を切れば聴牌のまま
const TENPAI: &str = "1m 2m 3m 4m 5m 6m 7m 8m 9m 2p 2p 5s 6s";
const S1: &str = "1m 4m 7m 1p 4p 7p 3s 9s E S W N P";
const S2: &str = "1m 4m 7m 2p 5p 8p 3s 9s F S W N F";
const S3: &str = "3m 6m 9m 3p 6p 9p 3s 9s C S W N C";

fn rules(furiten_tsumo: bool) -> Rules {
    presets::with(
        &presets::tenhou_yonma(),
        &format!("[calls]\nfuriten_tsumo = {furiten_tsumo}\n[riichi]\nfuriten_riichi = true"),
    )
}

/// 親の 2 回目のツモ（E）で RuleBot が選ぶ行動。`first` は第 1 ツモの 4s で切る牌（4s ならフリテン）
fn second_turn(furiten_tsumo: bool, first_draw: &str) -> Action {
    let r = rules(furiten_tsumo);
    let bot = RuleBot::new(&r);
    let mut k = Scenario::new(r, &[TENPAI, S1, S2, S3])
        .draws(&format!("{first_draw} 8s 8s 8s E"))
        .kyoku();
    act(&mut k, 0, &format!("dahai:{first_draw}:tsumogiri"));
    assert!(auto_until_seat(&mut k, 0));
    let d = k.decisions()[0].clone();
    assert_eq!(d.seat, 0);
    assert!(
        d.choices.iter().any(|a| matches!(a, Action::Reach { .. })),
        "立直の選択肢がある：{:?}",
        d.choices
    );
    bot.choose(&k, &d)
}

#[test]
fn rule_bot_does_not_riichi_on_furiten_when_furiten_tsumo_is_off() {
    let a = second_turn(false, "4s");
    assert!(matches!(a, Action::Dahai { .. }), "{a}");
    assert_eq!(a.to_string(), "dahai:E:tsumogiri");
}

#[test]
fn rule_bot_still_riichis_on_furiten_with_the_current_presets() {
    // 今の動作（フリテンでもツモ和了できる卓）：フリテンの立直もする
    let a = second_turn(true, "4s");
    assert!(matches!(a, Action::Reach { .. }), "{a}");
}

#[test]
fn rule_bot_riichis_without_furiten_either_way() {
    // 捨て牌に待ちがなければ、キーに関係なく立直する（3s は待ちでない）
    for on in [true, false] {
        let a = second_turn(on, "3s");
        assert!(matches!(a, Action::Reach { .. }), "{on}: {a}");
    }
}
