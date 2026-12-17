//! D-151・D-152：予測の頭（`model.predict_v2`）が読む、相手ごとの見えている事実（`opp_facts`）と卓の事実（`table_facts`）、
//! エンジンの答え（相手ごとのロン `Kyoku::ron_kinds_by`・ルールの聴牌 `Kyoku::tenpai_by_rule`）。手で組んだ局面で確かめる

use mj_core::action::Action;
use mj_core::kyoku::Kyoku;
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{Scenario, act, auto_until_seat};
use mj_core::tile::{NUM_KINDS, Tile};
use mj_features::obs::{OPP_FACT_WIDTH, Observer, RewardInput};

fn sanma() -> Rules {
    presets::tenhou_sanma()
}

const J0: &str = "1m 9m 2p 6p 9p 3s 7s S W F F C P";
const J1: &str = "1m 1m 9m 2p 6p 9p 3s 7s S W F F C";
const J2: &str = "9m 9m 1p 4p 8p 2s 6s 9s S W P P C";

fn kind(s: &str) -> usize {
    s.parse::<Tile>().expect("tile").kind().index()
}

/// 席 `seat` の判断ポイントの観測の、相対の席 `rel`（1〜）の事実
fn facts(k: &Kyoku, rules: &Rules, seat: u8, rel: usize) -> (Vec<f32>, Vec<f32>) {
    let obs = Observer::new(rules);
    let d = k
        .decisions()
        .iter()
        .find(|d| d.seat == seat)
        .expect("decision");
    let o = obs.observe(k.events(), seat, &d.choices, &RewardInput::default());
    let f = o.opp_facts[(rel - 1) * OPP_FACT_WIDTH..rel * OPP_FACT_WIDTH].to_vec();
    (f, o.table_facts)
}

#[test]
fn river_tiles_are_safe_against_that_opponent_only() {
    // 席0 が W を切り、席1・席2 が切った後、席0 がもう 1 枚切る。席1 の判断で、相対の席 2（＝席0）に W が安全（河）。
    // 相対の席 1（＝席2）には安全でない（席2 は W の後に切ったので同巡のフリテンも消えている）
    let mut k = Scenario::new(sanma(), &[J0, J1, J2])
        .draws("E 1p 4p 5p 8p")
        .kyoku();
    act(&mut k, 0, "dahai:W");
    assert!(auto_until_seat(&mut k, 0));
    act(&mut k, 0, "dahai:5p:tsumogiri");
    assert!(auto_until_seat(&mut k, 1));
    let (f0, _) = facts(&k, &sanma(), 1, 2);
    let (f2, _) = facts(&k, &sanma(), 1, 1);
    assert_eq!(f0[kind("W")], 1.0);
    assert_eq!(f2[kind("W")], 0.0);
    // 席0 の最後の打牌 5p は、まだ切っていない席2 に同巡で安全
    assert_eq!(f2[kind("5p")], 1.0);
    // 門前の枚数 / 13、立直していない
    assert_eq!(f0[NUM_KINDS], 0.0);
    assert_eq!(f0[NUM_KINDS + 1], 1.0);
}

#[test]
fn same_turn_passes_are_safe_until_that_opponent_discards() {
    // 席0 が W、席1 が 1p を切る。席2 の判断で、席0 には 1p が同巡で安全（席0 はまだ次を切っていない）
    let mut k = Scenario::new(sanma(), &[J0, J1, J2])
        .draws("E 1p 4p 5p")
        .kyoku();
    act(&mut k, 0, "dahai:W");
    act(&mut k, 1, "dahai:1p:tsumogiri");
    assert!(auto_until_seat(&mut k, 2));
    let (f, _) = facts(&k, &sanma(), 2, 1); // 席2 から見て相対の席 1 ＝ 席0
    assert_eq!(f[kind("1p")], 1.0, "同巡の見逃し");
    // 席2 が 4p を切り、席0 が次を切ると、席0 の同巡は消える（河の W は残る）
    act(&mut k, 2, "dahai:4p:tsumogiri");
    assert!(auto_until_seat(&mut k, 0));
    act(&mut k, 0, "dahai:5p:tsumogiri");
    assert!(auto_until_seat(&mut k, 1));
    let (f, _) = facts(&k, &sanma(), 1, 2); // 席1 から見て相対の席 2 ＝ 席0
    assert_eq!(
        f[kind("1p")],
        0.0,
        "席0 が次を切ったので同巡のフリテンは消える"
    );
    assert_eq!(f[kind("4p")], 0.0);
    assert_eq!(f[kind("W")], 1.0);
}

#[test]
fn riichi_flag_passes_and_kyotaku() {
    // 席0 が立直（T0 は 1s・4s 待ち）。席1 が 1p を切る → 席0 に対して立直の後の見逃しで安全
    let t0 = "1p 2p 3p 4p 5p 6p 7p 8p 9p 2s 3s 5s 5s";
    let mut k = Scenario::new(sanma(), &[t0, J1, J2])
        .draws("E 1p 9s 3p")
        .kyoku();
    act(&mut k, 0, "reach:E:tsumogiri");
    assert!(auto_until_seat(&mut k, 1));
    act(&mut k, 1, "dahai:1p:tsumogiri");
    assert!(auto_until_seat(&mut k, 2));
    let (f, t) = facts(&k, &sanma(), 2, 1); // 席2 から見て相対の席 1 ＝ 席0
    assert_eq!(f[NUM_KINDS], 1.0, "立直");
    assert_eq!(f[kind("1p")], 1.0);
    // 供託：今 1 本、局の始めは 0 本、聴牌料の合計 2000 点
    assert_eq!(t, vec![1.0, 0.0, 0.2, 0.0]);
}

#[test]
fn melds_reduce_the_concealed_count() {
    let s0 = "N P P 9m 2p 6p 9p 3s 7s S W F C";
    let s1 = "P 1m 9m 1p 4p 8p 2s 6s 9s S W F C";
    let s2 = "9m 9m 1p 4p 8p 2s 6s 9s S W F C C";
    let mut k = Scenario::new(sanma(), &[s0, s1, s2])
        .draws("E 1m 9p")
        .kyoku();
    act(&mut k, 0, "dahai:E:tsumogiri");
    act(&mut k, 1, "dahai:P");
    act(&mut k, 0, "pon:P,P");
    act(&mut k, 0, "dahai:C");
    assert!(auto_until_seat(&mut k, 1));
    let (f, _) = facts(&k, &sanma(), 1, 2); // 席1 から見て相対の席 2 ＝ 席0
    assert!((f[NUM_KINDS + 1] - 10.0 / 13.0).abs() < 1e-6);
}

#[test]
fn kita_pass_is_a_same_turn_pass_when_kita_can_be_ronned() {
    // 席0 が北を抜く（天鳳三麻は北抜きへのロンあり）→ 席1 から見て、席0 以外の相対の席（席2）に北が同巡で安全
    let n0 = "N 1m 9m 2p 6p 9p 3s 7s S W F F C";
    let mut k = Scenario::new(sanma(), &[n0, J1, J2])
        .draws("E 1p 4p")
        .kyoku();
    act(&mut k, 0, "kita");
    act(&mut k, 0, "dahai:E");
    assert!(auto_until_seat(&mut k, 1));
    let (f2, _) = facts(&k, &sanma(), 1, 1); // 席1 から見て相対の席 1 ＝ 席2
    assert_eq!(f2[kind("N")], 1.0);
    let rules = presets::with(&sanma(), "[kita]\nron_on_kita = false");
    let mut k = Scenario::new(rules.clone(), &[n0, J1, J2])
        .draws("E 1p 4p")
        .kyoku();
    act(&mut k, 0, "kita");
    act(&mut k, 0, "dahai:E");
    assert!(auto_until_seat(&mut k, 1));
    let (f2, _) = facts(&k, &rules, 1, 1);
    assert_eq!(
        f2[kind("N")],
        0.0,
        "北抜きへのロンがないルールでは同巡のフリテンにならない"
    );
}

#[test]
fn ron_kinds_by_opponent_add_up_to_deal_in_kinds() {
    // 席1：1p〜9p ＋ 2s3s ＋ 5s5s（1s・4s 待ち）。席0 の判断で、席1 は 1s・4s でロンできる、席2 はできない
    let t1 = "1p 2p 3p 4p 5p 6p 7p 8p 9p 2s 3s 5s 5s";
    let k = Scenario::new(sanma(), &[J0, t1, J2]).draws("E").kyoku();
    let r1 = k.ron_kinds_by(0, 1);
    let r2 = k.ron_kinds_by(0, 2);
    assert_eq!(r1, (1 << kind("1s")) | (1 << kind("4s")));
    assert_eq!(r2, 0);
    assert_eq!(k.ron_kinds_by(0, 0), 0);
    assert_eq!(r1 | r2, k.deal_in_kinds(0));
}

#[test]
fn tenpai_by_rule_follows_keishiki_tenpai() {
    // 4 枚使いの単騎だけの形（1p〜9p ＋ 1s1s1s ＋ 1s：1s 待ちだが 1s は自分で 4 枚）
    let h = "1p 2p 3p 4p 5p 6p 7p 8p 9p 1s 1s 1s 1s";
    // 凍結した天鳳三麻（2026-12-18 の三麻のルールの値の直しの前の値。凍結した名前、SANMA_RULES_FIX_PLAN §2）。直した天鳳三麻は雀魂三麻と同じ no_pure_karaten
    let k = Scenario::new(presets::tenhou_sanma_v1(), &[J0, h, J2])
        .draws("E")
        .kyoku();
    assert!(
        k.tenpai_by_rule(1),
        "天鳳三麻（凍結）：純カラも聴牌（keishiki_tenpai = any）"
    );
    let k = Scenario::new(presets::mjsoul_sanma(), &[J0, h, J2])
        .draws("E")
        .kyoku();
    assert!(
        !k.tenpai_by_rule(1),
        "雀魂三麻：純カラは聴牌でない（no_pure_karaten）"
    );
    // ふつうの聴牌・ノーテン
    let t1 = "1p 2p 3p 4p 5p 6p 7p 8p 9p 2s 3s 5s 5s";
    let k = Scenario::new(sanma(), &[J0, t1, J2]).draws("E").kyoku();
    assert!(k.tenpai_by_rule(1));
    assert!(!k.tenpai_by_rule(2));
    let _ = Action::Pass;
}
