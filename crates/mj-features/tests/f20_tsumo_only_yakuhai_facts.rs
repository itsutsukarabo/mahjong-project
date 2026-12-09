//! 2026-12-10（調査 ④B・L3、③ から使う）：相手ごとの事実 `opp_facts` の末尾に足した「通った牌」（その相手の最後の手の変化の後にほかの人が切り、
//! その後その相手はツモ切りだけ）と「役牌の副露」。手で組んだ局面で、印が立つ・残る・消えることを確かめる

use mj_core::kyoku::Kyoku;
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{Scenario, act, auto, auto_until_seat};
use mj_core::tile::{NUM_KINDS, Tile};
use mj_features::obs::{OPP_FACT_EXT_WIDTH, OPP_FACT_WIDTH, Observer, RewardInput};

fn sanma() -> Rules {
    presets::tenhou_sanma()
}

fn kind(s: &str) -> usize {
    s.parse::<Tile>().expect("tile").kind().index()
}

/// 席 `seat` の判断ポイントの観測の、相対の席 `rel` の足した事実（通った牌 34 ＋ 役牌の副露 6）と、D-151 の事実
fn facts2(k: &Kyoku, rules: &Rules, seat: u8, rel: usize) -> (Vec<f32>, Vec<f32>) {
    let d = k
        .decisions()
        .iter()
        .find(|d| d.seat == seat)
        .expect("decision");
    let o = Observer::new(rules).observe(k.events(), seat, &d.choices, &RewardInput::default());
    assert_eq!(
        o.opp_facts.len(),
        3 * OPP_FACT_WIDTH,
        "D-151 の事実の形は変えない（36）"
    );
    assert_eq!(o.opp_facts_ext.len(), 3 * OPP_FACT_EXT_WIDTH);
    (
        o.opp_facts_ext[(rel - 1) * OPP_FACT_EXT_WIDTH..rel * OPP_FACT_EXT_WIDTH].to_vec(),
        o.opp_facts[(rel - 1) * OPP_FACT_WIDTH..rel * OPP_FACT_WIDTH].to_vec(),
    )
}

fn facts(k: &Kyoku, rules: &Rules, seat: u8, rel: usize) -> Vec<f32> {
    facts2(k, rules, seat, rel).0
}

fn passed(f: &[f32]) -> Vec<usize> {
    (0..NUM_KINDS).filter(|&k| f[k] > 0.5).collect()
}

fn yakuhai(f: &[f32]) -> Vec<f32> {
    f[NUM_KINDS..].to_vec()
}

const H0: &str = "1m 9m 2p 6p 9p 3s 7s S W E P F C";
const H1: &str = "1m 1m 9m 2p 6p 9p 3s 7s E E F F C";
const H2: &str = "9m 9m 1p 4p 8p 2s 6s 9s W W P P C";

#[test]
fn passed_tiles_stay_while_the_opponent_only_tsumogiris_and_clear_on_tedashi() {
    // ツモの順：席0 1p、席1 4p、席2 5p、席0 8p、席1 2p、席2 3p、席0 1s
    let mut k = Scenario::new(sanma(), &[H0, H1, H2])
        .draws("1p 4p 5p 8p 2p 3p 1s")
        .kyoku();
    act(&mut k, 0, "dahai:E"); // 手出し。席1 は E をポンできるが見送る（既定の行動）
    assert!(auto_until_seat(&mut k, 0)); // 席1・席2 はツモ切り
    let f1 = facts(&k, &sanma(), 0, 1);
    assert_eq!(
        passed(&f1),
        vec![kind("5p"), kind("E")],
        "席0 の E と席2 の 5p が席1 に通った（席1 自身の 4p は入らない）"
    );
    act(&mut k, 0, "dahai:8p:tsumogiri");
    assert!(auto_until_seat(&mut k, 1));
    act(&mut k, 1, "dahai:9p"); // 席1 の手出し：手が変わったので、それまでの通った牌は消える
    assert!(auto_until_seat(&mut k, 0));
    let f1 = facts(&k, &sanma(), 0, 1);
    assert_eq!(
        passed(&f1),
        vec![kind("3p")],
        "席1 の手出しの後に通った席2 の 3p だけ"
    );
    // 席0 から見た席2（相対の席 2）：席1 の手出しの 9p は、その後ツモ切りだけの席2 に通った
    let f2 = facts(&k, &sanma(), 0, 2);
    assert!(
        passed(&f2).contains(&kind("9p")),
        "席1 の 9p は席2 に通った（席2 はその後ツモ切りだけ）"
    );
}

#[test]
fn pon_clears_passed_tiles_and_sets_yakuhai_bits() {
    let mut k = Scenario::new(sanma(), &[H0, H1, H2])
        .draws("1p 4p 5p 8p")
        .kyoku();
    act(&mut k, 0, "dahai:W");
    act(&mut k, 2, "pon:W,W"); // 席2（西家）が西をポン：自風
    act(&mut k, 2, "dahai:C");
    assert!(auto_until_seat(&mut k, 0));
    let f2 = facts(&k, &sanma(), 0, 2);
    // 白・發・中・場風・自風・北
    assert_eq!(yakuhai(&f2), vec![0.0, 0.0, 0.0, 0.0, 1.0, 0.0]);
    // 席2 はポンと手出しをしたので、その前に通った牌は消え、その後の席0 の打牌はまだない
    assert!(!passed(&f2).contains(&kind("W")));
    // 役牌の副露のない相手は全部 0
    assert_eq!(yakuhai(&facts(&k, &sanma(), 0, 1)), vec![0.0; 6]);
}

#[test]
fn bakaze_dragon_and_north_bits() {
    // 席1（南家）が東をポン：場風（自風ではない）
    let mut k = Scenario::new(sanma(), &[H0, H1, H2]).draws("1p").kyoku();
    act(&mut k, 0, "dahai:E");
    act(&mut k, 1, "pon:E,E");
    act(&mut k, 1, "dahai:C");
    auto(&mut k);
    assert!(auto_until_seat(&mut k, 0));
    assert_eq!(
        yakuhai(&facts(&k, &sanma(), 0, 1)),
        vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0]
    );
    // 席2 が白をポン
    let mut k = Scenario::new(sanma(), &[H0, H1, H2]).draws("1p").kyoku();
    act(&mut k, 0, "dahai:P");
    act(&mut k, 2, "pon:P,P");
    act(&mut k, 2, "dahai:C");
    assert!(auto_until_seat(&mut k, 0));
    assert_eq!(
        yakuhai(&facts(&k, &sanma(), 0, 2)),
        vec![1.0, 0.0, 0.0, 0.0, 0.0, 0.0]
    );
    // 北のポンは、北を面子に使うと役牌のルールだけ
    let h0 = "1m 9m 2p 6p 9p 3s 7s S W E N F C";
    let h2 = "9m 9m 1p 4p 8p 2s 6s 9s W W N N C";
    for (rules, want) in [
        (sanma(), 0.0),
        (
            presets::with(&sanma(), "[kita]\nnorth_as_meld = 'yakuhai'"),
            1.0,
        ),
    ] {
        let mut k = Scenario::new(rules.clone(), &[h0, H1, h2])
            .draws("1p")
            .kyoku();
        act(&mut k, 0, "dahai:N");
        act(&mut k, 2, "pon:N,N");
        act(&mut k, 2, "dahai:C");
        assert!(auto_until_seat(&mut k, 0));
        assert_eq!(yakuhai(&facts(&k, &rules, 0, 2))[5], want);
    }
}

#[test]
fn tsumogiri_riichi_keeps_passed_tiles() {
    // 席1：1〜9p ＋ 2s3s ＋ 5s5s の聴牌。席0 の W が通った後、席1 が E をツモ切りで立直（手は変わらない）→ W の印は残る
    let t1 = "1p 2p 3p 4p 5p 6p 7p 8p 9p 2s 3s 5s 5s";
    let h2 = "9m 9m 1p 4p 8p 2s 6s 9s S P P C C";
    let mut k = Scenario::new(sanma(), &[H0, t1, h2])
        .draws("1m E 4p 8s")
        .kyoku();
    act(&mut k, 0, "dahai:W");
    act(&mut k, 1, "reach:E:tsumogiri");
    assert!(auto_until_seat(&mut k, 0));
    let (f1, v1) = facts2(&k, &sanma(), 0, 1);
    assert!(passed(&f1).contains(&kind("W")));
    assert_eq!(v1[NUM_KINDS], 1.0, "立直");
}
