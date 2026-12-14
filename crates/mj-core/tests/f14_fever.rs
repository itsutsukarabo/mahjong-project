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

fn single(seat: u8) -> Option<Fever> {
    Some(Fever {
        seat,
        double: false,
    })
}

fn double(seat: u8) -> Option<Fever> {
    Some(Fever { seat, double: true })
}

/// 7p 7p ＋ 7s 8s 9s：種類をまたいで 7 が 3 枚（Q-A9 の例）。7p・W のシャンポン待ち
const CROSS: &str = "7pr 7pr 7sr 8s 9s 2s 3s 4s 6s 6s 6s W W";

#[test]
fn three_sevens_start_fever_when_the_declaration_tile_passes() {
    // 種類をまたいで 3 枚：宣言牌（E）が通った時に発動
    let k = riichi_first(fever(), CROSS, "E", "", &[], "reach:E:tsumogiri");
    assert_eq!(k.fever(), single(0));
    // 宣言牌に 7 を切って 3 枚になる：7p 7p 7p ＋ 7s の手から 7s を切る
    let h = "7pr 7pr 7pr 7sr 2s 3s 4s 6s 6s 6s 8s 8s W";
    let k = riichi_first(fever(), h, "W", "", &[], "reach:7sr");
    assert_eq!(k.fever(), single(0));
    // 2 枚では発動しない
    let h = "7pr 7pr 2s 3s 4s 6s 6s 6s 8s 8s 8s W 9p";
    let k = riichi_first(fever(), h, "W", "", &[], "reach:9p");
    assert_eq!(k.fever(), None);
    // 暗槓の 7 も数える（Q-A9 の A）：7p を暗槓して手の 7 は 0 枚
    let h = "7pr 7pr 7pr 7pR 2s 3s 4s 6s 6s 6s 8s 8s W";
    let k = riichi_first(fever(), h, "W", "9p", &["ankan:7p"], "reach:9p:tsumogiri");
    assert_eq!(k.fever(), single(0));
    // 7 の発動がないルール（`trigger_sevens = 0`）では発動しない
    let r =
        fever_with("[fever]\ntrigger_sevens = 0\ndouble_both = false\ndouble_two_sevens = false");
    assert_eq!(
        riichi_first(r, CROSS, "E", "", &[], "reach:E:tsumogiri").fever(),
        None
    );
    // 立直しなければ 7 を持っていても発動しない
    let mut k = Setup::new(fever(), [CROSS, J1, J2]).draws("E").kyoku();
    act(&mut k, 0, "dahai:E:tsumogiri");
    auto(&mut k);
    assert_eq!(k.fever(), None);
}

#[test]
fn pulled_nuki_tiles_start_fever() {
    // 1m 2 枚・フィ萬・バ萬を抜いてから立直（FS §6 の B）。7 はないのでダブルでない
    let h = "1m 1m 3m 5m 2s 3s 4s 6s 6s 6s 8s 8s W";
    let pulls = ["kita:1m", "kita:1m", "kita:3m", "kita:5m"];
    let k = riichi_first(fever(), h, "9p", "2p 3p 4p W", &pulls, "reach:9p");
    assert_eq!(k.fever(), single(0));
    // 1m を 1 枚しか抜いていなければ発動しない（試しのルール：1m 2 枚だけで発動、1m を手で使える天鳳三麻の牌）。
    // 手に 1m の刻子があっても、手の中の牌は数えない（FS §6「抜いた状態でのリーチ」）
    let r = tenhou_tiles("[fever]\ntrigger_nuki = ['1m', '1m']");
    let h = "1m 1m 1m 1m 2s 3s 4s 6s 6s 6s 8s 8s W";
    let k = riichi_first(r.clone(), h, "9p", "W", &["kita:1m"], "reach:9p");
    assert_eq!(k.fever(), None);
    let h = "1m 1m 2s 3s 4s 6s 6s 6s 8s 8s W W 3p";
    let k = riichi_first(r, h, "E", "1p 2p", &["kita:1m", "kita:1m"], "reach:E");
    assert_eq!(k.fever(), single(0));
    // 北を抜きドラにしたルールで北 2 枚（`trigger_nuki = ["N", "N"]`）
    let r = tenhou_tiles("[kita]\ntiles = ['N']\n[fever]\ntrigger_nuki = ['N', 'N']");
    let h = "N N 2s 3s 4s 6s 6s 6s 8s 8s W W 3p";
    let k = riichi_first(r.clone(), h, "E", "1p 2p", &["kita", "kita"], "reach:E");
    assert_eq!(k.fever(), single(0));
    let h = "N N N N 2s 3s 4s 6s 6s 6s 8s 8s W";
    let k = riichi_first(r, h, "9p", "W", &["kita"], "reach:9p");
    assert_eq!(k.fever(), None, "抜いた北 1 枚（手の北の刻子は数えない）");
}

#[test]
fn double_fever_follows_each_key() {
    let off = |key: &str| fever_with(&format!("[fever]\n{key} = false"));
    // 7 が 3 枚 ＋ 抜いた 1m 1m 3m 5m（`double_both`）
    let h = "1m 1m 3m 5m 7pr 7pr 7pr 6s 6s 6s 8s 8s W";
    let pulls = ["kita:1m", "kita:1m", "kita:3m", "kita:5m"];
    let run = |r: Rules| riichi_first(r, h, "9p", "2s 3s 4s W", &pulls, "reach:9p").fever();
    assert_eq!(run(fever()), double(0));
    assert_eq!(run(off("double_both")), single(0));
    // 7p 3 枚 ＋ 7s 3 枚（`double_two_sevens`）
    let h = "7pr 7pr 7pr 7sr 7sr 7sr 2s 3s 4s 8s 8s W W";
    let run = |r: Rules| riichi_first(r, h, "9p", "", &[], "reach:9p:tsumogiri").fever();
    assert_eq!(run(fever()), double(0));
    assert_eq!(run(off("double_two_sevens")), single(0));
    // 抜きドラ 8 枚を全部抜く（`double_all_nuki`）
    let h = "1m 1m 1m 1m 3m 3m 5m 5m 6s 6s 6s 8s 8s";
    let pulls = [
        "kita:1m", "kita:1m", "kita:1m", "kita:1m", "kita:3m", "kita:3m", "kita:5m", "kita:5m",
    ];
    let run =
        |r: Rules| riichi_first(r, h, "9p", "2s 3s 4s W W 2p 3p 4p", &pulls, "reach:9p").fever();
    assert_eq!(run(fever()), double(0));
    assert_eq!(run(off("double_all_nuki")), single(0));
}

/// 席 1：3p 4p の両面（2p・5p）・タンヤオ。2p の対子も持つ席 1 の別の手
const RON_2P: &str = "3p 4p 2s 3s 4s 6p 6p 6p 8p 8p 8p 4s 4s";
const PON_2P: &str = "2p 2p 1p 4p 9p 3s 9s S P F C E N";

#[test]
fn the_fever_declaration_tile_can_be_ronned_but_not_called() {
    // フィーバーになる立直（7 が 3 枚）の宣言牌 2p：ポンできない（判断ポイントもない）、ロンはできる（Q-A27 の B）
    let fever_hand = "7pr 7pr 7sr 8s 9s 2s 3s 4s 6s 6s 6s W W";
    let mut k = Setup::new(fever(), [fever_hand, PON_2P, J2])
        .draws("2p")
        .kyoku();
    act(&mut k, 0, "reach:2p:tsumogiri");
    assert!(choices(&k, 1).is_empty(), "{:?}", choices(&k, 1));
    assert_eq!(k.fever(), single(0));
    let mut k = Setup::new(fever(), [fever_hand, RON_2P, J2])
        .draws("2p")
        .kyoku();
    act(&mut k, 0, "reach:2p:tsumogiri");
    assert_eq!(choices(&k, 1), ["ron", "pass"]);
    act(&mut k, 1, "ron");
    assert_eq!(hora(&k).actor, 1);
    assert_eq!(k.fever(), None, "ロンされたらフィーバーは成り立たない");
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
    let mut k = Setup::new(fever(), [CROSS, RON_2P, J2])
        .draws("E 9s N S 9p 2p 1p 5p 1m")
        .kyoku();
    act(&mut k, 0, "dahai:E:tsumogiri");
    act(&mut k, 1, "reach:9s:tsumogiri");
    act(&mut k, 2, "dahai:N:tsumogiri");
    // 宣言牌の後は、席 1・席 2 に判断ポイントがないので、次の席 0 の手番まで進む
    let n = dahai(&k).len() + 1;
    act(&mut k, 0, "reach:S:tsumogiri");
    assert_eq!(k.fever(), single(0));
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
    assert!(
        !k.events()
            .iter()
            .any(|e| matches!(e, Event::Hora(_) | Event::Kita { .. } | Event::Pon { .. }))
    );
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
        (k.fever(), reason(&k))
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
    assert!(bad(&|f| f.trigger_nuki = vec![KitaTile::M3; 3]).contains("more 3m than the tile set"));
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
    assert_eq!(nuki, ["1m", "1m", "3m", "5m"]);
    assert!(f.double_both && f.double_two_sevens && f.double_all_nuki);
}
