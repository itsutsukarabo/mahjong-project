//! 洗い直しの一覧（FEVER_RULES_PLAN §14.8）の 1〜9 を、テストのフィーバーの値（`common/fever.rs`）に入れた（オーナー 2026-12-15）。
//! 値そのものと、エンジンの動きが変わる所（持ち点 0 の立直・フリテンの立直・海底の立直・四槓子の包・1 局戦）を確かめる。
//! 北の役牌・数え役満・役満の重なりは `f12_score.rs`（和了の点の部品で数える）

#[path = "common/fever.rs"]
mod fever;

use fever::*;
use mj_core::game::{Game, WallSource};
use mj_core::rules::{GameLength, presets};
use mj_core::scenario::{act, auto, choices};

#[test]
fn fever_values_follow_the_plan() {
    let r = fever();
    // 1：1 局戦（FS §1）
    assert_eq!(r.table.length, GameLength::Single);
    // 2：持ち点・返し点・順位点なし（FS §1）。持ち点 0 でも立直できるよう `riichi.min_points = 0`
    assert_eq!(
        (r.points.starting, r.points.returning, r.points.uma.clone()),
        (0, 0, vec![0, 0, 0])
    );
    assert_eq!(r.riichi.min_points, 0);
    // 3・8：フリテンの立直なし、残りツモがなくても立直できる（FS §1、Q-B14）
    assert!(!r.riichi.furiten_riichi && !r.riichi.requires_draw);
    // 4：北は共通の役牌（FS §2）
    assert_eq!(r.kita.north_as_meld.as_str(), "yakuhai");
    // 5・6：数え役満なし・役満の複合なし（FS §3）
    assert!(!r.points.kazoe_yakuman && !r.yakuman.composite);
    // 7：包は大三元・大四喜・四槓子（FS §3）
    let pao: Vec<&str> = r.yakuman.pao.iter().map(|p| p.as_str()).collect();
    assert_eq!(pao, vec!["daisangen", "daisuushii", "suukantsu"]);
    // 9：持ち時間 20 ＋ 3.0 秒（D-168。対戦の画面だけが使う）
    assert!(r.time.enabled);
    assert_eq!((r.time.per_action.0, r.time.reserve.0), (30, 200));
    r.validate().expect("valid");
}

#[test]
fn one_game_is_one_hand() {
    // 1 局戦：本場・連荘なしで 1 局で終わる（親が和了っても流局しても）
    for seed in 0..20u64 {
        let mut g = Game::new(fever(), WallSource::Seed(seed));
        while !g.is_over() {
            let acts: Vec<_> = g
                .decisions()
                .iter()
                .map(|d| (d.seat, mj_core::scenario::default_action(&d.choices)))
                .collect();
            g.step(&acts).expect("legal step");
        }
        assert_eq!(g.kyokus().count(), 1, "seed {seed}");
    }
}

/// 席 0（親）：5p 6p ＋ 8s 8s ＋ E の 1 向聴。1 巡目に 4p をツモ切り、2 巡目の 8s で 4p・7p 待ちの聴牌（E を切る）
const FURITEN: &str = "2p 3p 4p 2s 3s 4s 6s 6s 5p 6p 8s 8s E";

#[test]
fn zero_points_can_riichi_but_not_in_furiten() {
    for (furiten_riichi, want) in [(false, false), (true, true)] {
        let r = fever_with(&format!("[riichi]\nfuriten_riichi = {furiten_riichi}"));
        let mut k = Setup::new(r, [FURITEN, J1, J2]).draws("4p E E 8s").kyoku();
        act(&mut k, 0, "dahai:4p:tsumogiri");
        auto(&mut k);
        auto(&mut k);
        // 待ちの 4p を自分で切っている（フリテン）
        assert_eq!(
            has(&k, 0, "reach:E"),
            want,
            "furiten_riichi = {furiten_riichi}: {:?}",
            choices(&k, 0)
        );
        assert!(has(&k, 0, "dahai:E"));
    }
    // フリテンでなければ、持ち点 0（`points.starting = 0`）でも立直できる（`riichi.min_points = 0`）
    let mut k = Setup::new(fever(), [FURITEN, J1, J2])
        .draws("9p E E 8s")
        .kyoku();
    assert_eq!(k.scores(), &[0, 0, 0][..]);
    act(&mut k, 0, "dahai:9p:tsumogiri");
    auto(&mut k);
    auto(&mut k);
    assert!(has(&k, 0, "reach:E"), "{:?}", choices(&k, 0));
    // 持ち点 0 のまま `min_points = 1000`（天鳳三麻の値）なら立直できない
    let r = fever_with("[riichi]\nmin_points = 1000");
    let mut k = Setup::new(r, [FURITEN, J1, J2]).draws("9p E E 8s").kyoku();
    act(&mut k, 0, "dahai:9p:tsumogiri");
    auto(&mut k);
    auto(&mut k);
    assert!(!has(&k, 0, "reach:E"));
}

/// 西の単騎（役がないので、ほかの席の西でロンできない）
const WAIT_W: &str = "2p 3p 4p 2s 3s 4s 6s 6s 6s 8s 8s 8s W";

#[test]
fn riichi_on_the_last_draw() {
    // 海底（ツモ山の最後の 1 枚、席 1 が引く）で立直できる（`riichi.requires_draw = false`、Q-B14）。天鳳三麻の値（true）ではできない
    for (requires_draw, want) in [(false, true), (true, false)] {
        let r = fever_with(&format!("[riichi]\nrequires_draw = {requires_draw}"));
        let last = pile_len(&r) - 1;
        assert_eq!(last % 3, 1);
        // 4 枚目の西はドラ表示牌に置く（席 1 が途中で引いてツモ切りし、フリテンにならないように）
        let mut k = Setup::new(r, [J1, WAIT_W, J2])
            .at(last, "9p")
            .dora("W")
            .kyoku();
        while !(k.live_remaining() == 0 && has(&k, 1, "dahai:9p:tsumogiri")) {
            assert!(!k.is_done());
            auto(&mut k);
        }
        assert_eq!(
            has(&k, 1, "reach:9p:tsumogiri"),
            want,
            "requires_draw = {requires_draw}: {:?}",
            choices(&k, 1)
        );
    }
}

#[test]
fn suukantsu_is_paid_by_the_feeder() {
    // 席 1 が 1p・2p・4p を暗槓し、席 0 の 6s を大明槓（4 つ目の槓 ＝ 包は席 0）、嶺上の 8s 単騎をツモ。
    // フィーバーの値（包に四槓子あり）なら席 0 の包、天鳳三麻の値（大三元・大四喜だけ）なら包なし
    let s0 = "3p 3p 9p 2s 6s 9s E S W P F C N";
    let s1 = "1p 1p 1p 1p 2p 2p 2p 2p 4p 4p 4p 4p 8s";
    let s2 = "5p 9p 9p 3s 3s 4s E S W P F C N";
    let run = |r| {
        let mut k = Setup::new(r, [s0, s1, s2])
            .draws("N 6s E S")
            .rinshan("6s 6s 9s 8s")
            .kyoku();
        act(&mut k, 0, "dahai:N:tsumogiri");
        act(&mut k, 1, "ankan:1p");
        act(&mut k, 1, "ankan:2p");
        act(&mut k, 1, "ankan:4p");
        act(&mut k, 1, "dahai:9s:tsumogiri");
        act(&mut k, 2, "dahai:E:tsumogiri");
        act(&mut k, 0, "dahai:6s");
        act(&mut k, 1, "daiminkan");
        act(&mut k, 1, "tsumo");
        let h = hora(&k).clone();
        assert!(
            h.yaku
                .iter()
                .any(|y| y.yaku == mj_core::yaku::Yaku::Suukantsu),
            "{:?}",
            h.yaku
        );
        (h.pao, h.deltas)
    };
    let (pao, d) = run(fever());
    assert_eq!(pao, Some(0));
    assert_eq!((d[0], d[2]), (-d[1], 0), "包の人が全額: {d:?}");
    let (pao, _) = run(fever_with("[yakuman]\npao = ['daisangen', 'daisuushii']"));
    assert_eq!(pao, None);
}

#[test]
fn tenhou_and_mjsoul_values_are_as_before() {
    for r in [presets::tenhou_sanma(), presets::mjsoul_sanma()] {
        assert_eq!(r.table.length, GameLength::Hanchan);
        assert!(r.yakuman.composite && r.riichi.requires_draw);
        assert!(r.points.starting > 0 && r.riichi.min_points == 1000);
        assert!(!r.time.enabled);
    }
}
