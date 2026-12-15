//! 段 F1-1d（2026-12-13、Q-A14・D-171）：海底で抜いた後の打牌は河底（河底撈魚の 1 翻）、海底で抜いた後の補充のツモ和了は海底摸月だけ。
//! 槓で山がなくなり嶺上牌が最後のツモになったら、嶺上開花と海底摸月の両方（`wall.haitei_on_last_rinshan`、D-171 の 8）。
//! 抜き牌は空牌なので、抜いても「最後のツモ」「最後の打牌」は変わらない。`fixed_rinshan` では抜いても海底の位置は動かず、槓 1 回で 2 枚手前になる。

#[path = "common/fever.rs"]
mod fever;

use std::sync::Arc;

use fever::*;
use mj_core::event::Event;
use mj_core::kyoku::Kyoku;
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{Scenario, act, auto, choices};
use mj_core::yaku::Yaku;

/// 西の単騎待ち。役がないので、ロンできるのは河底の役が付くときだけ。
/// 西は J1・J2 に 1 枚ずつあり、最後の 1 枚の場所をテストが決める（途中で切られてフリテンになることがない）
const WAIT_W: &str = "2p 3p 4p 2s 3s 4s 6s 6s 6s 8s 8s 8s W";

/// 通常のツモの残りが `left` で、`seat` が `a` を選べるところまで、ツモ切りで進める
fn advance(k: &mut Kyoku, seat: u8, left: usize, a: &str) {
    while !(k.live_remaining() == left && has(k, seat, a)) {
        assert!(!k.is_done(), "席 {seat} が残り {left} で {a} を選べない");
        auto(k);
    }
}

/// ツモ山の `at` の牌を Bm にして、それを引いた席が抜いた場面。`hands` の WAIT_W の席が西を待つ
fn pulled_at(rules: Rules, hands: [&str; 3], at: usize, rinshan: &str) -> (Kyoku, u8) {
    let left = pile_len(&rules) - 1 - at;
    let seat = (at % 3) as u8;
    let mut k = Setup::new(rules, hands)
        .at(at, "Bm")
        .rinshan(rinshan)
        .kyoku();
    advance(&mut k, seat, left, "kita:Bm");
    act(&mut k, seat, "kita:Bm");
    assert_eq!(k.live_remaining(), left, "抜いても海底は動かない");
    (k, seat)
}

#[test]
fn discard_after_pulling_at_haitei_is_houtei() {
    // 席 1 が海底で抜く → 補充のツモ → 打牌 → 席 0・席 2 がロン。2 つの `replacement_draw` のどちらでも河底（Q-A14）
    for value in ["inherit", "rinshan"] {
        let r = fever_with(&format!("[kita]\nreplacement_draw = '{value}'"));
        let last = pile_len(&r) - 1;
        for (winner, hands) in [(0u8, [WAIT_W, J1, J2]), (2, [J1, J2, WAIT_W])] {
            // (嶺上牌, 続けて抜く牌, 打牌)：補充の牌をそのまま切る、手の牌を切る、2 回続けて抜いてから切る
            let cases: [(&str, &[&str], &str); 3] = [
                ("W", &[], "dahai:W:tsumogiri"),
                ("9p", &[], "dahai:W"),
                ("Fm W", &["kita:Fm"], "dahai:W:tsumogiri"),
            ];
            for (rinshan, more, discard) in cases {
                let (mut k, seat) = pulled_at(r.clone(), hands, last, rinshan);
                assert_eq!(seat, 1);
                for a in more {
                    act(&mut k, seat, a);
                }
                act(&mut k, seat, discard);
                act(&mut k, winner, "ron");
                let what = format!("{value} 席 {winner} {rinshan} {discard}");
                assert_eq!(han_of(&k, Yaku::Houtei), 1, "{what}");
                let y = yaku_of(&k);
                for no in [Yaku::Haitei, Yaku::Rinshan, Yaku::Chankan] {
                    assert!(!y.contains(&no), "{what}");
                }
            }
        }
    }
}

#[test]
fn one_tile_before_haitei_is_neither_haitei_nor_houtei() {
    // 残り 1 で抜いた後の打牌は最後の打牌でない：役がないのでロンできない。補充のツモ和了に海底摸月も付かない
    let r = fever();
    let at = pile_len(&r) - 2;
    assert_eq!(at % 3, 0);
    let (mut k, seat) = pulled_at(r.clone(), [J1, WAIT_W, J2], at, "W");
    act(&mut k, seat, "dahai:W:tsumogiri");
    assert!(!has(&k, 1, "ron"), "{:?}", choices(&k, 1));

    let (mut k, seat) = pulled_at(r, [WAIT_W, J1, J2], at, "W");
    act(&mut k, seat, "tsumo");
    let y = yaku_of(&k);
    assert!(y.contains(&Yaku::MenzenTsumo));
    assert!(!y.contains(&Yaku::Haitei) && !y.contains(&Yaku::Rinshan));
}

#[test]
fn win_on_the_replacement_at_haitei_is_haitei_only() {
    // 海底で 1 回・2 回・3 回抜いて和了：海底摸月 1 翻だけ（嶺上開花は付かない）。抜きドラは枚数だけ付く
    let r = fever();
    let last = pile_len(&r) - 1;
    for (rinshan, more) in [
        ("W", &[][..]),
        ("Fm W", &["kita:Fm"][..]),
        ("Fm 1m W", &["kita:Fm", "kita:1m"][..]),
    ] {
        let (mut k, seat) = pulled_at(r.clone(), [J1, WAIT_W, J2], last, rinshan);
        for a in more {
            act(&mut k, seat, a);
        }
        act(&mut k, seat, "tsumo");
        assert_eq!(han_of(&k, Yaku::Haitei), 1, "{rinshan}");
        assert_eq!(han_of(&k, Yaku::MenzenTsumo), 1, "{rinshan}");
        assert_eq!(
            usize::from(han_of(&k, Yaku::Kita)),
            more.len() + 1,
            "{rinshan}"
        );
        let y = yaku_of(&k);
        assert!(
            !y.contains(&Yaku::Rinshan) && !y.contains(&Yaku::Houtei),
            "{rinshan}"
        );
    }
}

#[test]
fn haitei_after_a_kan_is_two_tiles_earlier() {
    // 席 0 が第 1 巡に 9p を暗槓：海底は pile[len − 3]。そこで抜いた後も、河底・海底摸月は同じ
    const KAN: &str = "9p 9p 9p 2p 5p 8p 2s 5s 9s S W F C";
    const WIN: &str = "2p 3p 4p 2s 3s 4s 6s 6s 6s 8s 8s 8s W";
    const REST: &str = "1p 4p 7pr 1s 5s 9s S W P F C 6p 3s";
    let r = fever();
    let at = pile_len(&r) - 3;
    assert_eq!(at % 3, 2);
    let start = |hands: [&str; 3], rinshan: &str| {
        let mut k = Setup::new(r.clone(), hands)
            .draws("9p")
            .at(at, "Bm")
            .rinshan(rinshan)
            .kyoku();
        act(&mut k, 0, "ankan:9p");
        advance(&mut k, 2, 0, "kita:Bm");
        act(&mut k, 2, "kita:Bm");
        k
    };
    // 嶺上牌の先頭は槓の補充
    let mut k = start([KAN, WIN, REST], "E W");
    act(&mut k, 2, "dahai:W:tsumogiri");
    act(&mut k, 1, "ron");
    assert_eq!(han_of(&k, Yaku::Houtei), 1);

    let mut k = start([KAN, REST, WIN], "E W");
    act(&mut k, 2, "tsumo");
    let y = yaku_of(&k);
    assert!(y.contains(&Yaku::Haitei) && !y.contains(&Yaku::Rinshan));
}

/// 残り 2 で席 2 が暗槓し、カンドラの列で山が 0 になった場面（嶺上牌の列は `rinshan`）
fn kan_with_two_left(r: &Rules, hands: [&str; 3], drawn: &str, rinshan: &str) -> Kyoku {
    let kan = format!("ankan:{drawn}");
    let mut k = Setup::new(r.clone(), hands)
        .at(pile_len(r) - 3, drawn)
        .rinshan(rinshan)
        .kyoku();
    advance(&mut k, 2, 2, &kan);
    act(&mut k, 2, &kan);
    assert_eq!(k.live_remaining(), 0);
    k
}

const KAN_9P: &str = "9p 9p 9p 2p 5p 1p 2s 5s 9s S W F C";
const REST: &str = "1p 4p 7pr 1s 5s 9s S W P F C 6p 3s";

#[test]
fn win_on_the_last_rinshan_tile_follows_the_key() {
    // D-171 の 8：最後のツモになった嶺上牌での和了は、フィーバーでは嶺上開花と海底摸月の両方、既定では嶺上開花だけ。切れば、どちらも河底
    for both in [true, false] {
        let r = fever_with(&format!("[wall]\nhaitei_on_last_rinshan = {both}"));
        // 嶺上牌でそのまま和了、嶺上牌が抜き牌で補充で和了（元の引きの続き）、2 回続けて抜いて和了
        for (rinshan, pulls) in [
            ("W", &[][..]),
            ("1m W", &["kita:1m"][..]),
            ("1m Fm W", &["kita:1m", "kita:Fm"][..]),
        ] {
            let mut k = kan_with_two_left(&r, [KAN_9P, REST, WAIT_W], "8s", rinshan);
            for a in pulls {
                act(&mut k, 2, a);
            }
            act(&mut k, 2, "tsumo");
            assert_eq!(han_of(&k, Yaku::Rinshan), 1, "{both} {rinshan}");
            assert_eq!(han_of(&k, Yaku::Haitei), u8::from(both), "{both} {rinshan}");

            let mut k = kan_with_two_left(&r, [REST, WAIT_W, KAN_9P], "9p", rinshan);
            for a in pulls {
                act(&mut k, 2, a);
            }
            act(&mut k, 2, "dahai:W:tsumogiri");
            act(&mut k, 1, "ron");
            assert_eq!(han_of(&k, Yaku::Houtei), 1, "{both} {rinshan}");
            assert!(!yaku_of(&k).contains(&Yaku::Haitei));
        }
    }
    // フィーバーの予定の値は「両方」
    assert!(fever().wall.haitei_on_last_rinshan);
}

#[test]
fn the_key_does_not_change_other_last_tiles() {
    // 山が残っている嶺上牌での和了は嶺上開花だけ、海底で抜いた補充での和了は海底摸月だけ（元の引きが通常のツモ）。どちらの値でも同じ
    for both in [true, false] {
        let r = fever_with(&format!("[wall]\nhaitei_on_last_rinshan = {both}"));
        let mut k = Setup::new(r.clone(), [WAIT_W, J1, J2])
            .draws("E 9p 9p 8s")
            .rinshan("W")
            .kyoku();
        advance(&mut k, 0, pile_len(&r) - 4, "ankan:8s");
        act(&mut k, 0, "ankan:8s");
        act(&mut k, 0, "tsumo");
        assert_eq!(
            (han_of(&k, Yaku::Rinshan), han_of(&k, Yaku::Haitei)),
            (1, 0)
        );

        let last = pile_len(&r) - 1;
        let (mut k, seat) = pulled_at(r, [J1, WAIT_W, J2], last, "W");
        act(&mut k, seat, "tsumo");
        assert_eq!(
            (han_of(&k, Yaku::Rinshan), han_of(&k, Yaku::Haitei)),
            (0, 1)
        );
    }
}

#[test]
fn the_houtei_tile_cannot_be_called_and_the_hand_ends_in_a_draw() {
    // 海底で抜いた後の打牌：ポンの形があっても鳴けず（`calls.haitei_call = false`）、ロンがなければ荒牌流局
    const PAIR: &str = "E E 1p 4p 8p 2s 6s 9s S P F C 3p";
    for (call, can_pon) in [(false, false), (true, true)] {
        let r = fever_with(&format!("[calls]\nhaitei_call = {call}"));
        let last = pile_len(&r) - 1;
        let (mut k, seat) = pulled_at(r, [J1, J2, PAIR], last, "E");
        act(&mut k, seat, "dahai:E:tsumogiri");
        assert_eq!(
            choices(&k, 2).iter().any(|c| c.starts_with("pon")),
            can_pon,
            "haitei_call = {call}"
        );
        if !call {
            let n = k.events().len();
            while !k.is_done() {
                auto(&mut k);
            }
            assert_eq!(reason(&k).as_deref(), Some("exhaustive"));
            assert!(
                !k.events()[n..]
                    .iter()
                    .any(|e| matches!(e, Event::Tsumo { .. }))
            );
        }
    }
}

#[test]
fn tenhou_and_mjsoul_last_tiles_are_as_before() {
    // 天鳳三麻・雀魂三麻（北抜き、王牌は常に 14 枚）：残り 1 で抜くと補充が最後のツモになる。和了は嶺上開花だけ、切れば河底（今の動作）
    for r in [presets::tenhou_sanma(), presets::mjsoul_sanma()] {
        for tsumo in [true, false] {
            // 残り 1 になるツモ（席 `seat`）を北にする
            let at = Scenario::new(r.clone(), &[WAIT_W, J1, J2])
                .kyoku()
                .live_remaining()
                - 1;
            let seat = (at % 3) as u8;
            let winner = if tsumo { seat } else { (seat + 1) % 3 };
            let mut hands = vec![J1, J2];
            hands.insert(usize::from(winner), WAIT_W);
            let mut setup = Scenario::new(r.clone(), &hands).rinshan("W").setup();
            let pile = &mut setup.wall.pile;
            let north = pile
                .iter()
                .position(|t| t.to_string() == "N")
                .expect("N in the wall");
            pile.swap(at, north);
            let mut k = Kyoku::new(Arc::new(r.clone()), setup);
            advance(&mut k, seat, 1, "kita");
            act(&mut k, seat, "kita");
            assert_eq!(k.live_remaining(), 0);
            if tsumo {
                act(&mut k, seat, "tsumo");
                let y = yaku_of(&k);
                assert!(y.contains(&Yaku::Rinshan) && !y.contains(&Yaku::Haitei));
            } else {
                act(&mut k, seat, "dahai:W:tsumogiri");
                act(&mut k, winner, "ron");
                assert_eq!(han_of(&k, Yaku::Houtei), 1);
            }
        }
    }
}
