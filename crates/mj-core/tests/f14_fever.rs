//! 段 F1-4 の 1 つ目の区切り（2026-12-15）：フィーバーのキー（`fever.*`）・発動（Q-A9）・宣言牌（Q-A27 の B）・
//! ほかの席はツモ切りだけ（Q-A10）・フィーバーの局は流しなし（Q-A24 (2) の B）。FEVER_RULES_PLAN §14
//! （局が続く・自動の和了・テンパイ賞・レーキは 2 つ目の区切り）

#[path = "common/fever.rs"]
mod fever;

use fever::*;
use mj_core::event::Event;
use mj_core::kyoku::{Fever, Kyoku};
use mj_core::rules::{FeverRules, KitaTile, Rules, presets};
use mj_core::scenario::{act, auto, auto_to_end, choices};
use mj_core::tile::Tile;

/// 席 0（親）の 1 巡目：`hand` に `draw` を引き、`pre` を選んでから `reach` で立直。席 1・席 2 は J1・J2
fn riichi_first(
    r: Rules,
    hand: &str,
    draw: &str,
    rinshan: &str,
    pre: &[&str],
    reach: &str,
) -> Kyoku {
    let mut k = Setup::new(r, [hand, J1, J2])
        .draws(draw)
        .rinshan(rinshan)
        .kyoku();
    for a in pre {
        act(&mut k, 0, a);
    }
    act(&mut k, 0, reach);
    k
}

/// フィーバーの席とダブルか（和了の回数は見ない。2 つ目の区切りから、フィーバーの人の和了は自動で進む）
fn fv(f: Option<Fever>) -> Option<(u8, bool)> {
    f.map(|f| (f.seat, f.double))
}

fn single(seat: u8) -> Option<(u8, bool)> {
    Some((seat, false))
}

fn double(seat: u8) -> Option<(u8, bool)> {
    Some((seat, true))
}

/// 7s 3 枚と 7p 2 枚：同じ種類の 7 が 3 枚で発動。7p・W のシャンポン待ち
const THREE_7S: &str = "7pr 7pr 7sr 7sr 7sr 2s 3s 4s 6s 6s 6s W W";
/// 7p 2 枚と 7s 1 枚：合わせて 3 枚でも、種類をまたぐので発動しない（オーナー 2026-12-17）。同じ待ち
const CROSS: &str = "7pr 7pr 7sr 8s 9s 2s 3s 4s 6s 6s 6s W W";

#[test]
fn three_sevens_start_fever_when_the_declaration_tile_passes() {
    // 同じ種類の 7 が 3 枚：宣言牌（E）が通った時に発動
    let k = riichi_first(fever(), THREE_7S, "E", "", &[], "reach:E:tsumogiri");
    assert_eq!(fv(k.fever()), single(0));
    // 宣言牌に 7 を切って 3 枚になる：7p 7p 7p ＋ 7s の手から 7s を切る
    let h = "7pr 7pr 7pr 7sr 2s 3s 4s 6s 6s 6s 8s 8s W";
    let k = riichi_first(fever(), h, "W", "", &[], "reach:7sr");
    assert_eq!(fv(k.fever()), single(0));
    // 2 枚では発動しない
    let h = "7pr 7pr 2s 3s 4s 6s 6s 6s 8s 8s 8s W 9p";
    let k = riichi_first(fever(), h, "W", "", &[], "reach:9p");
    assert_eq!(fv(k.fever()), None);
    // 暗槓の 7 も数える（Q-A9 の A）：7p を暗槓して手の 7 は 0 枚
    let h = "7pr 7pr 7pr 7pn 2s 3s 4s 6s 6s 6s 8s 8s W";
    let k = riichi_first(fever(), h, "W", "9p", &["ankan:7p"], "reach:9p:tsumogiri");
    assert_eq!(fv(k.fever()), single(0));
    // 7 の発動がないルール（`trigger_sevens = 0`）では発動しない
    let r =
        fever_with("[fever]\ntrigger_sevens = 0\ndouble_both = false\ndouble_two_sevens = false");
    assert_eq!(
        riichi_first(r, THREE_7S, "E", "", &[], "reach:E:tsumogiri").fever(),
        None
    );
    // 立直しなければ 7 を持っていても発動しない
    let mut k = Setup::new(fever(), [THREE_7S, J1, J2]).draws("E").kyoku();
    act(&mut k, 0, "dahai:E:tsumogiri");
    auto(&mut k);
    assert_eq!(fv(k.fever()), None);
}

/// 7m・7p・7s をまたいで合わせた枚数では発動しない（FS §6 の A は同じ種類の 7 を 3 枚以上。オーナー 2026-12-17）。
/// どの手も、2026-12-17 までの数え方（3 種類の合計）では発動していた
#[test]
fn sevens_of_different_kinds_do_not_add_up() {
    let run = |h: &str, draw: &str, reach: &str| {
        fv(riichi_first(fever(), h, draw, "", &[], reach).fever())
    };
    for (h, n) in [
        (CROSS, 3),                                         // 7p 7p 7s
        ("7mr 7pr 8p 9p 7sr 8s 9s 2s 3s 4s 6s 6s 6s", 3),   // 1 枚ずつ
        ("7mr 7mn 7pr 7pr 2p 3p 4p 2s 3s 4s 6s 6s 6s", 4),  // 7m 7m 7p 7p
        ("7mr 7mn 7pr 7pn 7sr 8s 9s 2s 3s 4s 6s 6s 6s", 5), // 7m 7m 7p 7p 7s
    ] {
        assert_eq!(h.split(' ').filter(|t| t.starts_with('7')).count(), n);
        assert_eq!(run(h, "E", "reach:E:tsumogiri"), None, "{h}");
    }
    // 宣言牌に 7 を切る：切った後で数える。7p 3 枚から 7p を切ると 2 枚（残りは 7s 1 枚と合わせて 3 枚）
    let h = "7pr 7pr 7pr 7sr 8s 9s 2s 3s 4s 6s 6s 6s 2p";
    assert_eq!(run(h, "3p", "reach:7pr"), None);
    // 7p 4 枚から 1 枚切っても 3 枚（虹 7 も同じ種類に数える）
    let h = "7pr 7pr 7pr 7pn 2p 2s 3s 4s 6s 6s 6s W W";
    assert_eq!(run(h, "3p", "reach:7pr"), single(0));
}

/// 赤 7・虹 7・ふつうの 7 は同じ種類として数える
#[test]
fn red_rainbow_and_plain_sevens_are_the_same_kind() {
    let h = "7pr 7pn 7pr 2s 3s 4s 6s 6s 6s 8s 8s W W";
    let k = riichi_first(fever(), h, "E", "", &[], "reach:E:tsumogiri");
    assert_eq!(fv(k.fever()), single(0));
    let r = fever_with("[tiles]\nred_sevens = { m = 3, p = 1, s = 3 }");
    let h = "7p 7pr 7pn 2s 3s 4s 6s 6s 6s 8s 8s W W";
    let k = riichi_first(r, h, "E", "", &[], "reach:E:tsumogiri");
    assert_eq!(fv(k.fever()), single(0));
}

#[test]
fn pulled_nuki_tiles_start_fever() {
    // 1m 2 枚・フィ萬・バ萬を抜いてから立直（FS §6 の B）。7 はないのでダブルでない
    let h = "1m 1m Fm Bm 2s 3s 4s 6s 6s 6s 8s 8s W";
    let pulls = ["kita:1m", "kita:1m", "kita:Fm", "kita:Bm"];
    let k = riichi_first(fever(), h, "9p", "2p 3p 4p W", &pulls, "reach:9p");
    assert_eq!(fv(k.fever()), single(0));
    // 1m を 1 枚しか抜いていなければ発動しない（試しのルール：1m 2 枚だけで発動、1m を手で使える天鳳三麻の牌）。
    // 手に 1m の刻子があっても、手の中の牌は数えない（FS §6「抜いた状態でのリーチ」）
    let r = tenhou_tiles("[fever]\ntrigger_nuki = ['1m', '1m']");
    let h = "1m 1m 1m 1m 2s 3s 4s 6s 6s 6s 8s 8s W";
    let k = riichi_first(r.clone(), h, "9p", "W", &["kita:1m"], "reach:9p");
    assert_eq!(fv(k.fever()), None);
    let h = "1m 1m 2s 3s 4s 6s 6s 6s 8s 8s W W 3p";
    let k = riichi_first(r, h, "E", "1p 2p", &["kita:1m", "kita:1m"], "reach:E");
    assert_eq!(fv(k.fever()), single(0));
    // 北を抜きドラにしたルールで北 2 枚（`trigger_nuki = ["N", "N"]`）
    let r = tenhou_tiles("[kita]\ntiles = ['N']\n[fever]\ntrigger_nuki = ['N', 'N']");
    let h = "N N 2s 3s 4s 6s 6s 6s 8s 8s W W 3p";
    let k = riichi_first(r.clone(), h, "E", "1p 2p", &["kita", "kita"], "reach:E");
    assert_eq!(fv(k.fever()), single(0));
    let h = "N N N N 2s 3s 4s 6s 6s 6s 8s 8s W";
    let k = riichi_first(r, h, "9p", "W", &["kita"], "reach:9p");
    assert_eq!(
        fv(k.fever()),
        None,
        "抜いた北 1 枚（手の北の刻子は数えない）"
    );
}

#[test]
fn double_fever_follows_each_key() {
    let off = |key: &str| fever_with(&format!("[fever]\n{key} = false"));
    // 7 が 3 枚 ＋ 抜いた 1m 1m Fm Bm（`double_both`）
    let h = "1m 1m Fm Bm 7pr 7pr 7pr 6s 6s 6s 8s 8s W";
    let pulls = ["kita:1m", "kita:1m", "kita:Fm", "kita:Bm"];
    let run = |r: Rules| {
        riichi_first(r, h, "9p", "2s 3s 4s W", &pulls, "reach:9p")
            .fever()
            .map(|f| (f.seat, f.double))
    };
    assert_eq!(run(fever()), double(0));
    assert_eq!(run(off("double_both")), single(0));
    // 抜いた牌で発動しても、7 が種類をまたいで 3 枚（7p 7p 7s）なら「A と B の両方」ではない（オーナー 2026-12-17）
    let h = "1m 1m Fm Bm 7pr 7pr 7sr 8s 9s 6s 6s 6s W";
    let k = riichi_first(fever(), h, "9p", "2s 3s 4s W", &pulls, "reach:9p");
    assert_eq!(fv(k.fever()), single(0));
    // 7p 3 枚 ＋ 7s 3 枚（`double_two_sevens`）
    let h = "7pr 7pr 7pr 7sr 7sr 7sr 2s 3s 4s 8s 8s W W";
    let run = |r: Rules| {
        riichi_first(r, h, "9p", "", &[], "reach:9p:tsumogiri")
            .fever()
            .map(|f| (f.seat, f.double))
    };
    assert_eq!(run(fever()), double(0));
    assert_eq!(run(off("double_two_sevens")), single(0));
    // 7p 2 枚 ＋ 7s 3 枚は、2 種類とも 3 枚ではないのでダブルでない
    let k = riichi_first(fever(), THREE_7S, "9p", "", &[], "reach:9p:tsumogiri");
    assert_eq!(fv(k.fever()), single(0));
    // 暗槓の 7p ＋ 手の 7s 3 枚（`double_two_sevens` も暗槓を数える）
    let h = "7pr 7pr 7pr 7pn 7sr 7sr 7sr 2s 3s 4s 8s 8s W";
    let k = riichi_first(fever(), h, "W", "9p", &["ankan:7p"], "reach:9p:tsumogiri");
    assert_eq!(fv(k.fever()), double(0));
    // 抜きドラ 8 枚を全部抜く（`double_all_nuki`）
    let h = "1m 1m 1m 1m Fm Fm Bm Bm 6s 6s 6s 8s 8s";
    let pulls = [
        "kita:1m", "kita:1m", "kita:1m", "kita:1m", "kita:Fm", "kita:Fm", "kita:Bm", "kita:Bm",
    ];
    let run = |r: Rules| {
        riichi_first(r, h, "9p", "2s 3s 4s W W 2p 3p 4p", &pulls, "reach:9p")
            .fever()
            .map(|f| (f.seat, f.double))
    };
    assert_eq!(run(fever()), double(0));
    assert_eq!(run(off("double_all_nuki")), single(0));
}

/// 席 1：3p 4p の両面（2p・5p）・タンヤオ。2p の対子も持つ席 1 の別の手
const RON_2P: &str = "3p 4p 2s 3s 4s 6p 6p 6p 8p 8p 8p 4s 4s";
const PON_2P: &str = "2p 2p 1p 4p 9p 3s 9s S P F C E N";

#[test]
fn the_fever_declaration_tile_can_be_ronned_but_not_called() {
    // フィーバーになる立直（7 が 3 枚）の宣言牌 2p：ポンできない（判断ポイントもない）、ロンはできる（Q-A27 の B）
    let fever_hand = THREE_7S;
    let mut k = Setup::new(fever(), [fever_hand, PON_2P, J2])
        .draws("2p")
        .kyoku();
    act(&mut k, 0, "reach:2p:tsumogiri");
    assert!(choices(&k, 1).is_empty(), "{:?}", choices(&k, 1));
    assert_eq!(fv(k.fever()), single(0));
    let mut k = Setup::new(fever(), [fever_hand, RON_2P, J2])
        .draws("2p")
        .kyoku();
    act(&mut k, 0, "reach:2p:tsumogiri");
    assert_eq!(choices(&k, 1), ["ron", "pass"]);
    act(&mut k, 1, "ron");
    assert_eq!(hora(&k).actor, 1);
    assert_eq!(fv(k.fever()), None, "ロンされたらフィーバーは成り立たない");
    // フィーバーにならない立直（7 なし）の宣言牌は今までどおりポンできる
    let plain = "1p 2p 3p 2s 3s 4s 6s 6s 6s 8s 8s W W";
    let mut k = Setup::new(fever(), [plain, PON_2P, J2]).draws("2p").kyoku();
    act(&mut k, 0, "reach:2p:tsumogiri");
    assert!(has(&k, 1, "pon:2p,2p"), "{:?}", choices(&k, 1));
}

fn dahai(k: &Kyoku) -> Vec<(u8, Tile, bool)> {
    k.events()
        .iter()
        .filter_map(|e| match e {
            Event::Dahai {
                actor,
                pai,
                tsumogiri,
            } => Some((*actor, *pai, *tsumogiri)),
            _ => None,
        })
        .collect()
}

#[test]
fn others_only_discard_what_they_draw() {
    // 席 1 が先に立直（7 なし、2p・5p 待ち）、席 0 が 2 巡目にフィーバーの立直。その後、席 2 の 2p に席 1 はロンできず、
    // 席 1 は当たり牌 5p を引いてもツモ切り、席 2 は抜きドラの牌（1m、`kita.discardable = false`）を引いてもツモ切り。
    // フィーバーの人のほかに判断ポイントは出ない
    let mut k = Setup::new(fever(), [THREE_7S, RON_2P, J2])
        .draws("E 9s N S 9p 2p 1p 5p 1m")
        .kyoku();
    act(&mut k, 0, "dahai:E:tsumogiri");
    act(&mut k, 1, "reach:9s:tsumogiri");
    act(&mut k, 2, "dahai:N:tsumogiri");
    // 宣言牌の後は、席 1・席 2 に判断ポイントがないので、次の席 0 の手番まで進む
    let n = dahai(&k).len() + 1;
    act(&mut k, 0, "reach:S:tsumogiri");
    assert_eq!(fv(k.fever()), single(0));
    for _ in 0..30 {
        if k.is_done() {
            break;
        }
        for d in k.decisions() {
            assert_eq!(d.seat, 0, "{:?}", k.decisions());
        }
        auto(&mut k);
    }
    let after = &dahai(&k)[n..];
    assert!(
        after.iter().all(|&(_, _, tsumogiri)| tsumogiri),
        "{after:?}"
    );
    let t = |s: &str| s.parse::<Tile>().unwrap();
    assert_eq!(after[1], (2, t("2p"), true), "席 1 の当たり牌");
    assert_eq!(after[3], (1, t("5pr"), true), "席 1 は当たり牌をツモ切り");
    assert_eq!(
        after[4],
        (2, t("1m"), true),
        "席 2 は抜きドラの牌をツモ切り"
    );
    // 和了はフィーバーの人だけ（自動。2 つ目の区切り）。抜き・ポンはない
    assert!(k.events().iter().all(|e| match e {
        Event::Hora(h) => h.actor == 0,
        Event::Kita { .. } | Event::Pon { .. } => false,
        _ => true,
    }));
}

#[test]
fn no_nagashi_in_a_fever_hand() {
    // 席 2 は么九牌だけを引いてツモ切り（だれも鳴かない）。席 0 が 1 巡目にフィーバーの立直なら荒牌流局、立直しなければ流し役満
    let s0 = "7pr 7pr 7pr 2s 3s 4s 6s 6s 6s 8s 8s W W";
    let s2 = "3p 4p 5p 6p 8p 3s 4s 5s 2s 8s 2p 9p 1s";
    let yao: Vec<&str> = "1p 9p 1s 9s E S N F C 1p 9p 1s 9s E S N F C 7mr"
        .split(' ')
        .collect();
    let run = |riichi: bool| {
        let r = fever();
        let mut s = Setup::new(r.clone(), [s0, J1, s2]).at(0, "2p");
        for (j, t) in yao.iter().enumerate() {
            s = s.at(3 * j + 2, t);
        }
        assert_eq!(3 * (yao.len() - 1) + 2, pile_len(&r) - 3);
        let mut k = s.kyoku();
        act(
            &mut k,
            0,
            if riichi {
                "reach:2p:tsumogiri"
            } else {
                "dahai:2p:tsumogiri"
            },
        );
        auto_to_end(&mut k);
        (fv(k.fever()), reason(&k))
    };
    assert_eq!(run(false), (None, Some("nagashi_yakuman".to_string())));
    assert_eq!(run(true), (single(0), Some("exhaustive".to_string())));
}

#[test]
fn fever_keys_are_validated_and_off_by_default() {
    let bad = |f: &dyn Fn(&mut FeverRules)| {
        let mut r = fever();
        f(&mut r.fever);
        format!("{:?}", r.validate().unwrap_err())
    };
    assert!(
        bad(&|f| f.trigger_nuki = vec![KitaTile::N])
            .contains("fever.trigger_nuki N must be in kita.tiles")
    );
    assert!(bad(&|f| f.trigger_nuki = vec![KitaTile::Fi; 3]).contains("more Fm than the tile set"));
    assert!(
        bad(&|f| f.trigger_sevens = 0).contains("double_two_sevens needs fever.trigger_sevens")
    );
    assert!(bad(&|f| f.trigger_sevens = 0).contains("double_both needs both"));
    assert!(bad(&|f| f.trigger_nuki.clear()).contains("double_all_nuki needs fever.trigger_nuki"));
    assert!(
        bad(&|f| {
            *f = FeverRules {
                double_both: true,
                ..FeverRules::default()
            }
        })
        .contains("fever.double_* needs")
    );
    for r in [
        presets::tenhou_sanma(),
        presets::mjsoul_sanma(),
        presets::test_yonma(),
    ] {
        assert!(!r.fever.enabled());
        assert_eq!(r.fever, Default::default());
    }
    let f = fever().fever;
    assert_eq!(f.trigger_sevens, 3);
    let nuki: Vec<&str> = f.trigger_nuki.iter().map(|t| t.as_str()).collect();
    assert_eq!(nuki, ["1m", "1m", "Fm", "Bm"]);
    assert!(f.double_both && f.double_two_sevens && f.double_all_nuki);
}

// ------------------------------------------------------------------ 2 つ目の区切り（局が続く・自動の和了・テンパイ賞・レーキ）

fn horas(k: &Kyoku) -> Vec<mj_core::event::Hora> {
    k.events()
        .iter()
        .filter_map(|e| match e {
            Event::Hora(h) => Some((**h).clone()),
            _ => None,
        })
        .collect()
}

fn kyoku_end(k: &Kyoku) -> mj_core::event::KyokuEnd {
    k.events()
        .iter()
        .find_map(|e| match e {
            Event::KyokuEnd(e) => Some((**e).clone()),
            _ => None,
        })
        .expect("kyoku_end")
}

fn ryukyoku(k: &Kyoku) -> mj_core::event::Ryukyoku {
    k.events()
        .iter()
        .find_map(|e| match e {
            Event::Ryukyoku(r) => Some((**r).clone()),
            _ => None,
        })
        .expect("ryukyoku")
}

/// 7p 7p ＋ 7s 7s 7s ＋ N N：7p・N のシャンポン待ち（N は J1・J2 が持たない。フィーバーの抜きドラは 1m・Fm・Bm で、北はふつうの字牌）
const WAIT_7P_N: &str = "7pr 7pr 7sr 7sr 7sr 2s 3s 4s 6s 6s 6s N N";

#[test]
fn the_hand_goes_on_after_each_fever_win() {
    // 席 0 が 1 巡目にフィーバーの立直（E）。席 0 が 7pr をツモ（自動の和了 1 回目、和了牌をツモ切り）→ 席 1 が 7pn をツモ切り →
    // 席 0 がロン（自動、2 回目。自分の河に 7p があってもフリテンにならない）→ 打った席 1 の下家の席 2 がツモ → … → 荒牌
    let r = fever();
    let mut k = Setup::new(r.clone(), [WAIT_7P_N, J1, J2])
        .draws("E 9p 9s 7pr 7pn 2p")
        .at(pile_len(&r) - 1, "3s")
        .dora("1p")
        // 残りの当たり牌（N 2 枚）と白ポッチ（引けば自動の和了、f14_pocchi.rs）はだれも引かない嶺上牌に
        .rinshan("N N Pp")
        .kyoku();
    act(&mut k, 0, "reach:E:tsumogiri");
    // ほかに判断ポイントがない（フィーバーの人の和了も自動）ので、局の終わりまで進む
    assert!(k.is_done(), "{:?}", k.decisions());
    let h = horas(&k);
    assert_eq!(h.len(), 2);
    assert_eq!(
        (h[0].actor, h[0].target, h[0].pai),
        (0, 0, "7pr".parse().unwrap())
    );
    assert_eq!(
        (h[1].actor, h[1].target, h[1].pai),
        (0, 1, "7pn".parse().unwrap())
    );
    // ツモの和了の後は和了牌のツモ切り、ロンの和了の後は打った人の下家のツモ
    let ev = k.events();
    let at = |n: usize| {
        ev.iter()
            .enumerate()
            .filter(|(_, e)| matches!(e, Event::Hora(_)))
            .nth(n)
            .unwrap()
            .0
    };
    assert!(
        matches!(ev[at(0) + 1], Event::Dahai { actor: 0, tsumogiri: true, pai } if pai == "7pr".parse().unwrap())
    );
    assert!(
        matches!(ev[at(1) + 1], Event::Tsumo { actor: 2, .. }),
        "{:?}",
        ev[at(1) + 1]
    );
    // アリスは和了のたびに同じ位置（カンドラの表示牌の左の列）からめくる
    let (a, b) = (
        h[0].alice_flipped.clone().unwrap(),
        h[1].alice_flipped.clone().unwrap(),
    );
    assert!(!a.is_empty() && !b.is_empty());
    assert_eq!(a[0], b[0]);
    // 荒牌：ノーテン罰符なし（席 1・席 2 はノーテン）、和了したのでテンパイ賞なし
    let rk = ryukyoku(&k);
    assert_eq!(
        (rk.reason.as_str(), rk.deltas.clone()),
        ("exhaustive", vec![0, 0, 0])
    );
    assert_eq!(rk.tenpai, vec![true, false, false]);
    // レーキ：和了 2 回 × 2 ＝ 4（上限 10）。持ち点 ＝ 和了ごとの点の合計 − レーキ（持ち点は 0 から）
    let end = kyoku_end(&k);
    assert_eq!(end.rake, Some(vec![4, 0, 0]));
    let sum: Vec<i32> = (0..3)
        .map(|s| h.iter().map(|x| x.deltas[s]).sum())
        .collect();
    assert_eq!(end.scores, vec![sum[0] - 4, sum[1], sum[2]]);
    assert!(sum[0] > 0 && sum.iter().sum::<i32>() == 0);
    assert_eq!(k.fever().map(|f| f.wins), Some(2));
}

/// フィーバーの人は、待ちの牌が自分の河にあってもフリテンの答え（`Kyoku::furiten_flags`）が 3 つとも `false`。
/// 同じ手・同じ河でも、フィーバーにならないルールなら河のフリテン。立直の前から待ちの牌を河に置くため、フリテンの立直ができるルールで試す
#[test]
fn the_fever_seat_is_never_furiten() {
    for (trigger, river) in [
        ("", false),
        (
            "[fever]\ntrigger_sevens = 0\ndouble_both = false\ndouble_two_sevens = false",
            true,
        ),
    ] {
        let r = fever_with(&format!("[riichi]\nfuriten_riichi = true\n{trigger}"));
        // 1 巡目に 7p を切り、2 巡目に 6s を引いて E を切って立直：待ちは 7p・N
        let hand = "7pr 7pr 7sr 7sr 7sr 2s 3s 4s 6s 6s E N N";
        let mut k = Setup::new(r, [hand, J1, J2])
            .draws("7pn 9p 9s 6s")
            .rinshan("N N Pp")
            .kyoku();
        act(&mut k, 0, "dahai:7pn:tsumogiri");
        while !choices(&k, 0).iter().any(|a| a == "reach:E") {
            auto(&mut k);
        }
        act(&mut k, 0, "reach:E");
        assert_eq!(k.fever().is_some(), !river);
        assert_eq!(k.furiten_flags(0), [river, false, false]);
    }
}

#[test]
fn a_fever_without_a_win_gets_the_tenpai_bonus() {
    // 当たり牌（7p 2 枚・N 2 枚）をドラ表示牌と嶺上牌に置き、だれも和了しない。テンパイ賞を 7 点にしたルールで、
    // ほかの 2 人から 7 点ずつ（ノーテン罰符〔合計 10〕ではない）。レーキは通常（収入 14 → 1）
    let r = fever_with("[fever]\ntenpai_bonus_each = 7");
    let mut k = Setup::new(r, [WAIT_7P_N, J1, J2])
        .draws("E")
        .dora("7pn")
        .rinshan("7pr N N Pp")
        .kyoku();
    act(&mut k, 0, "reach:E:tsumogiri");
    auto_to_end(&mut k);
    assert!(horas(&k).is_empty());
    let rk = ryukyoku(&k);
    assert_eq!(
        (rk.reason.as_str(), rk.deltas.clone()),
        ("exhaustive", vec![14, -7, -7])
    );
    let end = kyoku_end(&k);
    assert_eq!(
        (end.rake, end.scores),
        (Some(vec![1, 0, 0]), vec![13, -7, -7])
    );
}

#[test]
fn wins_keep_ippatsu() {
    // Q-A28 の A：和了では一発は消えない。席 1 のツモ切りにロン（一発）、続く席 2 のツモ切りにもロン（一発）、
    // 席 0 の立直後の最初のツモも一発ツモ
    let mut k = Setup::new(fever(), [WAIT_7P_N, J1, J2])
        .draws("E N 7pr N")
        .dora("2p")
        .kyoku();
    act(&mut k, 0, "reach:E:tsumogiri");
    auto_to_end(&mut k);
    let h = horas(&k);
    assert!(h.len() >= 3, "{}", h.len());
    for (i, x) in h[..3].iter().enumerate() {
        assert!(
            x.yaku
                .iter()
                .any(|y| y.yaku == mj_core::yaku::Yaku::Ippatsu),
            "和了 {i}: {:?}",
            x.yaku
        );
    }
    assert_eq!([h[0].target, h[1].target, h[2].target], [1, 2, 0]);
}

#[test]
fn fever_rake_by_wins() {
    let rk = fever().rake;
    let got: Vec<i32> = [1, 2, 5, 6].iter().map(|&w| rk.of_fever_wins(w)).collect();
    assert_eq!(got, [2, 4, 10, 10]);
    assert_eq!(rk.of_fever_wins(0), 0);
    assert_eq!(
        presets::tenhou_sanma().rake.of_fever_wins(3),
        0,
        "レーキなし"
    );
    let f = fever();
    assert_eq!(
        (
            f.fever.tenpai_bonus_each,
            f.rake.fever_per_win,
            f.rake.fever_max
        ),
        (5, 2, 10)
    );
}
