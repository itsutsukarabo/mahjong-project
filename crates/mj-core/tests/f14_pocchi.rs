//! 段 F1-4 の 3 つ目の区切り（2026-12-15）：白ポッチの自動のツモ和了（`pocchi.auto_tsumo_after_riichi`、FS §2・Q-A8・Q-A29）と、
//! ダブルフィーバーの三元牌（`fever.double_sangen_as_pocchi`、FS §6・Q-A11）。FEVER_RULES_PLAN §14.2 の 8・9

#[path = "common/fever.rs"]
mod fever;

use fever::*;
use mj_core::event::{Event, Hora};
use mj_core::kyoku::Kyoku;
use mj_core::rules::Rules;
use mj_core::scenario::{act, auto, auto_to_end};
use mj_core::tile::Tile;
use mj_core::yaku::Yaku;

fn t(s: &str) -> Tile {
    s.parse().unwrap()
}

/// 7 が 2 枚以下の手（フィーバーにならない）で、席 0 が 1 巡目に E を切って立直し、次のツモで `second` を引く
fn second_draw<'a>(r: Rules, hand: &'a str, second: &'a str) -> Setup<'a> {
    Setup::new(r, [hand, J1, J2]).draws("E 9p 9s").at(3, second)
}

fn reach(s: Setup) -> Kyoku {
    let mut k = s.kyoku();
    act(&mut k, 0, "reach:E:tsumogiri");
    // ほかの席はツモ切り（鳴ける・和了れる人はいない）。席 0 の次の判断か、局の終わりまで
    while !k.is_done() && k.decisions().iter().all(|d| d.seat != 0) {
        auto(&mut k);
    }
    k
}

fn horas(k: &Kyoku) -> Vec<Hora> {
    k.events()
        .iter()
        .filter_map(|e| match e {
            Event::Hora(h) => Some((**h).clone()),
            _ => None,
        })
        .collect()
}

/// 3s 4s の両面（2s・5s）、ほかは 2p 3p 4p・6p 7p 8p・6s 6s 6s・N N
const RYANMEN: &str = "3s 4s 2p 3p 4p 6p 7pr 8p 6s 6s 6s N N";

#[test]
fn the_pocchi_after_riichi_wins_by_itself() {
    // 立直の後に白ポッチ：判断ポイントなしでツモ和了し、局が終わる（フィーバーではない）。手牌に白ポッチは残らない
    let k = reach(second_draw(fever(), RYANMEN, "Pp"));
    assert!(k.is_done(), "{:?}", k.decisions());
    assert_eq!(k.fever(), None);
    let h = &horas(&k)[0];
    assert_eq!((h.actor, h.target), (0, 0));
    assert!([t("2s"), t("5sr")].contains(&h.pai), "{}", h.pai);
    assert_eq!(h.tehai.len(), 13);
    assert!(!h.tehai.contains(&t("Pp")) && !h.tehai.contains(&h.pai));
    // キーが false なら、ふつうの白（ツモ切りだけ）
    let off = fever_with("[pocchi]\nauto_tsumo_after_riichi = false");
    let k = reach(second_draw(off, RYANMEN, "Pp"));
    assert!(!k.is_done() && horas(&k).is_empty());
    assert!(
        k.events().iter().any(
            |e| matches!(e, Event::Dahai { actor: 0, pai, tsumogiri: true } if *pai == t("Pp"))
        )
    );
    // ふつうの白では和了しない
    let k = reach(second_draw(fever(), RYANMEN, "P"));
    assert!(horas(&k).is_empty());
    // 立直していなければ、白として手に残せる
    let mut k = second_draw(fever(), RYANMEN, "Pp").kyoku();
    act(&mut k, 0, "dahai:E:tsumogiri");
    while k.decisions().iter().all(|d| d.seat != 0) {
        auto(&mut k);
    }
    assert!(horas(&k).is_empty());
    assert!(has(&k, 0, "dahai:N") && has(&k, 0, "dahai:Pp:tsumogiri"));
}

/// `hand` の立直の後に白ポッチを引いた和了。ドラ表示牌・裏ドラ表示牌を置く
fn win(r: Rules, hand: &str, dora: &str, ura: &str) -> Hora {
    let k = reach(second_draw(r, hand, "Pp").dora(dora).ura(ura));
    horas(&k).into_iter().next().expect("a pocchi win")
}

/// アリスを切ったフィーバーのルール
fn no_alice() -> Rules {
    fever_with("[alice]\nenabled = false")
}

#[test]
fn the_winning_tile_is_the_one_with_the_most_points() {
    // アリスなし。待ち 2s・5s：赤 5s はドラ 1 翻なので、ふつうは 5s
    assert_eq!(win(no_alice(), RYANMEN, "1p", "9p").pai, t("5sr"));
    // 裏ドラ表示牌 1s（ドラ 2s）とドラ表示牌 1s：2s はドラ 2 翻で、赤 5s より高い
    assert_eq!(win(no_alice(), RYANMEN, "1s", "1s").pai, t("2s"));
    // 裏ドラだけ（表は関係ない牌）：2s は裏 1、5s は赤 1 で同じ点 → 牌の番号の小さい 2s
    assert_eq!(win(no_alice(), RYANMEN, "9p", "1s").pai, t("2s"));
    // 点は選んだ牌で数える：裏ドラで 2s を選んだ手は、2s を引いたツモ和了と同じ点
    let a = win(no_alice(), RYANMEN, "1s", "1s");
    let k = reach(second_draw(no_alice(), RYANMEN, "2s").dora("1s").ura("1s"));
    let mut k = k;
    act(&mut k, 0, "tsumo");
    let b = &horas(&k)[0];
    assert_eq!(
        (a.han, a.points, &a.deltas, &a.yaku, &a.tehai),
        (b.han, b.points, &b.deltas, &b.yaku, &b.tehai)
    );
}

#[test]
fn alice_hits_choose_the_winning_tile() {
    // 4s 5s の両面 3s・6s。ドラなし、どちらも印のない牌なので、アリスがなければ同じ点で、番号の小さい 3s。
    // アリスの 1 枚目（ドラ表示牌の隣のツモ山の末尾の列の上段）に 6s を置くと、6s を選んだ方がヒットが多い
    let h = "4s 5s 2p 3p 4p 6p 7pr 8p 1s 1s 1s N N";
    assert_eq!(win(no_alice(), h, "1p", "9p").pai, t("3s"));
    let r = fever();
    let n = pile_len(&r);
    let pai = |first: &str| {
        let s = second_draw(r.clone(), h, "Pp").dora("1p").ura("9p");
        let k = reach(s.at(n - 2, first));
        let h = horas(&k).remove(0);
        assert_eq!(h.alice_flipped.as_ref().unwrap()[0], t(first));
        h.pai
    };
    assert_eq!(pai("9p"), t("3s"));
    // 一発の白ポッチはパターン A（チューリップ：±1 の牌もヒット）。8p は手の 7p・8p にだけ関係し、3s・6s の差が出ない
    assert_eq!(pai("6s"), t("6s"), "6s・7s・5s に当たる");
}

#[test]
fn points_then_alice_puts_the_points_before_the_hits() {
    // 2026-12-19（オーナーの決定、元の文「裏ドラまでの打点で決め、決まらない時だけアリスで」）：`pocchi.win_tile = "points_then_alice"`
    let h = "4s 5s 2p 3p 4p 6p 7pr 8p 1s 1s 1s N N";
    let r = fever();
    let first = fever_with("[pocchi]\nwin_tile = 'points_then_alice'");
    let n = pile_len(&r);
    let pai = |r: &Rules, dora: &str, flipped: &str| {
        let s = second_draw(r.clone(), h, "Pp").dora(dora).ura("9p");
        let k = reach(s.at(n - 2, flipped));
        let h = horas(&k).remove(0);
        assert_eq!(h.alice_flipped.as_ref().unwrap()[0], t(flipped));
        (h.pai, h.alice_hits)
    };
    // 打点が同じ（ドラなし）：アリスで決まる。どちらの値でも、ヒットの多い 6s（alice_hits_choose_the_winning_tile と同じ場面）
    assert_eq!(pai(&r, "1p", "6s").0, t("6s"));
    assert_eq!(pai(&first, "1p", "6s").0, t("6s"));
    // ドラ表示牌 2s（ドラ 3s）：3s はドラ 1 翻だけ打点が高い。アリスの 1 枚目は 6s
    let (old, old_hits) = pai(&r, "2s", "6s");
    let (new, new_hits) = pai(&first, "2s", "6s");
    assert_eq!(new, t("3s"), "打点の高い 3s");
    assert_eq!(old, t("6s"), "足す前の動作は、ヒットまで数えて高い 6s");
    assert!(old_hits > new_hits, "{old_hits:?} {new_hits:?}");
}

#[test]
fn the_fifth_tile_can_be_the_winning_tile() {
    // 4s を 4 枚持つ手：2s3s(4s) ＋ (4s)5s6s ＋ 4s4s4s。待ちは 1s・7s と、5 枚目の 4s（`waits` には入らない）
    let h = "4s 4s 4s 4s 2s 3s 5s 6s 8s 8s 8s N N";
    // ドラ・裏ドラの表示牌が 3s（ドラ 4s）：1s・7s ならドラ 4 枚 × 2（7s は赤 1 も）、5 枚目の 4s なら 5 枚 × 2
    let w = win(no_alice(), h, "3s", "3s");
    assert_eq!(w.pai, t("4s"), "{:?}", w.yaku);
    let han = |y: Yaku| w.yaku.iter().find(|i| i.yaku == y).map_or(0, |i| i.han);
    assert_eq!((han(Yaku::Dora), han(Yaku::Ura)), (5, 5));
    // ドラが関係なければ、赤の付く 7s
    assert_eq!(win(no_alice(), h, "1p", "9p").pai, t("7sr"));
    assert_eq!(w.tehai.iter().filter(|x| **x == t("4s")).count(), 4);
}

#[test]
fn the_chosen_tile_is_red_when_its_kind_has_reds() {
    // 7s を選ぶ：赤 7s（虹にはしない）。待ち 7s だけ（8s 9s のペンチャン）
    let h = "8s 9s 2p 3p 4p 6p 7pr 8p 1s 1s 1s N N";
    let w = win(no_alice(), h, "1p", "9p");
    assert_eq!(w.pai, t("7sr"));
    // 5p を選ぶ：赤 5p（4p 6p のカンチャン）
    let h = "4p 6p 2p 3p 4p 8s 8s 8s 2s 3s 4s N N";
    assert_eq!(win(no_alice(), h, "1s", "9p").pai, t("5pr"));
    // 赤のないルールの 5p はふつうの 5p
    let r = fever_with("[alice]\nenabled = false\n[tiles]\nred_fives = { m = 0, p = 0, s = 4 }");
    let w = win(r, h, "1s", "9p");
    assert_eq!(w.pai, t("5p"));
}

/// 7p 3 枚 ＋ 7s 3 枚（`double_two_sevens` でダブル）。8s・N のシャンポン
const DOUBLE: &str = "7pr 7pr 7pr 7sr 7sr 7sr 2s 3s 4s 8s 8s N N";
/// 7p 3 枚だけ（ダブルでない）。同じ待ち
const SINGLE: &str = "7pr 7pr 7pr 6s 6s 6s 2s 3s 4s 8s 8s N N";

#[test]
fn dragons_win_like_the_pocchi_in_a_double_fever() {
    let r = fever();
    let first = |hand: &str, r: &Rules, draw: &str| -> (Kyoku, Option<Hora>) {
        let mut k = reach(second_draw(r.clone(), hand, draw).dora("1p").ura("9p"));
        auto_to_end(&mut k);
        let h = k
            .events()
            .iter()
            .skip_while(|e| !matches!(e, Event::Tsumo { actor: 0, pai, .. } if *pai == t(draw)))
            .nth(1)
            .and_then(|e| match e {
                Event::Hora(h) => Some((**h).clone()),
                _ => None,
            });
        (k, h)
    };
    for d in ["P", "F", "C", "Pp"] {
        let (k, h) = first(DOUBLE, &r, d);
        assert!(k.fever().unwrap().double);
        let h = h.unwrap_or_else(|| panic!("no win on {d}"));
        assert!([t("8s"), t("N")].contains(&h.pai), "{d} {}", h.pai);
        // 和了の後は、ツモった三元牌そのものをツモ切りして局が続く
        let i = k
            .events()
            .iter()
            .position(|e| matches!(e, Event::Hora(_)))
            .unwrap();
        assert!(
            matches!(&k.events()[i + 1], Event::Dahai { actor: 0, pai, tsumogiri: true } if *pai == t(d)),
            "{:?}",
            k.events()[i + 1]
        );
    }
    // ダブルでないフィーバー：發・中・ふつうの白では和了しない。白ポッチでは和了する
    for d in ["P", "F", "C"] {
        assert!(first(SINGLE, &r, d).1.is_none(), "{d}");
    }
    assert!(first(SINGLE, &r, "Pp").1.is_some());
    // キーが false なら、ダブルでも發では和了しない
    let off = fever_with("[fever]\ndouble_sangen_as_pocchi = false");
    assert!(first(DOUBLE, &off, "F").1.is_none());
}

#[test]
fn only_the_real_pocchi_uses_pattern_a() {
    // 一発ツモ。パターン A（チューリップで外れたときだけ転落）と B（アリスで外れたら転落）を、めくった枚数で見分ける。
    // 虹 7 がないので転落カウントは 0：B は 1 枚目がチューリップだけの当たり（同じ牌でない）なら 1 枚で終わり、A は続く
    let r = fever();
    let n = pile_len(&r);
    let flipped = |draw: &str| {
        let s = second_draw(r.clone(), DOUBLE, draw)
            .dora("1p")
            .ura("9p")
            // 1 枚目は 9s（8s に ±1 で当たる。手に 9s はない）、2 枚目は 1p（どれにも当たらない）
            .at(n - 2, "9s")
            .at(n - 4, "1p");
        horas(&reach(s)).remove(0).alice_flipped.unwrap().len()
    };
    assert_eq!((flipped("Pp"), flipped("F")), (2, 1));
}

#[test]
fn others_never_win_with_the_pocchi_in_a_fever() {
    // 席 1 が先に立直し、席 0 がフィーバーの立直。その後に席 1 が白ポッチを引いてもツモ切り（Q-A10）
    let s1 = "3p 4p 2s 3s 4s 6p 6p 6p 8p 8p 8p 4s 4s";
    let mut k = Setup::new(fever(), [SINGLE, s1, J2])
        .draws("E 9s S S 9s 9p 1p Pp")
        .kyoku();
    act(&mut k, 0, "dahai:E:tsumogiri");
    act(&mut k, 1, "reach:9s:tsumogiri");
    auto(&mut k);
    act(&mut k, 0, "reach:S:tsumogiri");
    auto_to_end(&mut k);
    assert!(k.fever().is_some());
    assert!(
        k.events().iter().any(
            |e| matches!(e, Event::Dahai { actor: 1, pai, tsumogiri: true } if *pai == t("Pp"))
        )
    );
    assert!(horas(&k).iter().all(|h| h.actor == 0));
}

#[test]
fn pocchi_keys_are_validated() {
    let err = |f: &dyn Fn(&mut Rules)| {
        let mut r = fever();
        f(&mut r);
        format!("{:?}", r.validate().unwrap_err())
    };
    assert!(err(&|r| r.tiles.pocchi = 0).contains("needs tiles.pocchi"));
    assert!(
        err(&|r| {
            r.fever.double_both = false;
            r.fever.double_two_sevens = false;
            r.fever.double_all_nuki = false;
        })
        .contains("double_sangen_as_pocchi needs a double fever")
    );
    for r in [
        mj_core::rules::presets::tenhou_sanma(),
        mj_core::rules::presets::mjsoul_sanma(),
        mj_core::rules::presets::test_yonma(),
    ] {
        assert!(!r.pocchi.auto_tsumo_after_riichi && !r.fever.double_sangen_as_pocchi);
    }
}
