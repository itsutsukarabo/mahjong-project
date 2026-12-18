//! 段 F1-3 の 2 つ目の区切り：アリスを和了の点につなぐ（FS §3・§4、FEVER_RULES_PLAN §13.2 の 1・7・8）。
//! 山を決めた局を回し、めくった牌（`hora.alice_flipped`）・ヒットの点・リーチのみの降格・役満のヒットを確かめる。
//! めくる列は上段 `pile[57]`・`pile[55]`・`pile[53]`…（槓なし）。

#[path = "common/fever.rs"]
mod fever;

use fever::*;
use mj_core::action::Action;
use mj_core::event::{Event, Hora};
use mj_core::kyoku::Kyoku;
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{act, auto, choices, tiles};
use mj_core::yaku::Yaku;

fn horas(k: &Kyoku) -> Vec<Hora> {
    k.events()
        .iter()
        .filter_map(|e| match e {
            Event::Hora(h) => Some((**h).clone()),
            _ => None,
        })
        .collect()
}

fn off(r: &Rules) -> Rules {
    let mut r = r.clone();
    r.alice.enabled = false;
    r
}

/// 席 0 が第 1 巡に立直（N を切る）し、席 1 が 4p を切ってロン（一発のロン ＝ パターン C）。
/// 和了した手牌：2p 3p 4p 4p 5p 6p 2s 3s 4s 6s 6s 8s 8s 8s
fn riichi_ron(r: Rules, top: [&str; 2]) -> Kyoku {
    let mut k = Setup::new(r, [TENPAI, J1, J2])
        .draws("N 9p")
        .at(57, top[0])
        .at(55, top[1])
        .kyoku();
    act(&mut k, 0, "reach:N:tsumogiri");
    act(&mut k, 1, "dahai:4p");
    act(&mut k, 0, "ron");
    k
}

#[test]
fn alice_ron_adds_hits_and_writes_the_flipped_tiles() {
    // 8s で 3 ヒット（転落の初期値 0 のまま）→ 9p で外れて終わり：ヒット 3 × 2 ＝ 6 点を放銃者が足して払う
    let k = riichi_ron(fever(), ["8s", "9p"]);
    let h = &horas(&k)[0];
    assert_eq!(h.alice_flipped, Some(tiles("8s 9p")));
    let base = &horas(&riichi_ron(off(&fever()), ["8s", "9p"]))[0];
    assert_eq!(base.alice_flipped, None, "アリスのないルールでは書かない");
    assert_eq!(
        (h.han, h.yaku.clone()),
        (base.han, base.yaku.clone()),
        "翻は変わらない"
    );
    assert_eq!(h.points, base.points + 6);
    assert_eq!(h.deltas, vec![base.deltas[0] + 6, base.deltas[1] - 6, 0]);
    // 1 枚目で外れたら 0 ヒット（めくった牌は 1 枚）
    let h = &horas(&riichi_ron(fever(), ["9p", "8s"]))[0];
    assert_eq!(
        (h.alice_flipped.clone(), h.points),
        (Some(tiles("9p")), base.points)
    );
    // 1 ヒットあたりの点はキーに従う
    let h = &horas(&riichi_ron(
        fever_with("[points]\nron_per_hit = 5"),
        ["8s", "9p"],
    ))[0];
    assert_eq!(h.points, base.points + 15);
}

/// 一発ツモ（白ポッチ以外 ＝ パターン B：ヒットはチューリップ、転落はアリス）：支払う人それぞれがヒット × 2 を足す
#[test]
fn a_pulled_nuki_tile_counts_as_a_hit() {
    // Q3（オーナー 2026-12-18）：抜きドラもアリスのヒットに数える。席 0 は第 1 巡に 1m を引いて抜き、補充の 9p で立直（9p を切る）、
    // 席 1 の 4p をロン。手の中・和了牌に萬子はなく、抜いた 1m だけがある
    let ron = |top: &str| {
        let mut k = Setup::new(fever(), [TENPAI, J1, J2])
            .draws("1m")
            .rinshan("9p")
            .at(57, top)
            .at(55, "9p")
            .kyoku();
        act(&mut k, 0, "kita:1m");
        act(&mut k, 0, "reach:9p:tsumogiri");
        act(&mut k, 1, "dahai:4p");
        act(&mut k, 0, "ron");
        horas(&k).remove(0)
    };
    let hit = ron("1m");
    let miss = ron("E");
    // 1m は抜いた 1 枚に当たって 1 ヒット、次の 9p で外れて終わり。E は手牌のどれにも当たらない
    assert_eq!(hit.alice_flipped, Some(tiles("1m 9p")));
    assert_eq!((hit.alice_hits, miss.alice_hits), (Some(1), Some(0)));
    assert_eq!(hit.points, miss.points + 2, "1 ヒット × ロンの 2 点");
}

#[test]
fn ippatsu_tsumo_uses_pattern_b_and_each_pays_hits() {
    let run = |r: Rules| {
        let mut k = Setup::new(r, [TENPAI, J1, J2])
            .draws("N 9s 9s 7pr")
            .at(57, "5s")
            .at(55, "8s")
            .kyoku();
        act(&mut k, 0, "reach:N:tsumogiri");
        auto(&mut k);
        auto(&mut k);
        act(&mut k, 0, "tsumo");
        horas(&k)[0].clone()
    };
    let h = run(fever());
    let base = run(off(&fever()));
    // 5s（フィーバーの 5s は赤 5）：チューリップで 4s・6s 6s の 3 ヒット、アリス（5s）で外れ → 初期値 0 から −1 で終わり。
    // 転落カウントの初期値は虹 7 の枚数だけ（手の赤 5p は数えない）
    assert_eq!(h.alice_flipped, Some(tiles("5sr")));
    assert_eq!(h.points, base.points + 2 * 6);
    assert_eq!(
        h.deltas,
        vec![base.deltas[0] + 12, base.deltas[1] - 6, base.deltas[2] - 6]
    );
    // ツモの 1 ヒットあたりの点はキーに従う（ロンのキーとは別）
    let h = run(fever_with(
        "[points]\ntsumo_each_per_hit = 3\nron_per_hit = 7",
    ));
    assert_eq!(h.points, base.points + 2 * 9);
    // パターン B を alice_alice にすると 0 ヒット
    let h = run(fever_with("[alice]\nmode_ippatsu_tsumo = 'alice_alice'"));
    assert_eq!(
        (h.alice_flipped, h.points),
        (Some(tiles("5sr")), base.points)
    );
    // パターン B を tulip_tulip にすると 5s（3）→ 8s（4s 6s 6s は ±1 にない。7s・8s・9s → 8s 8s 8s の 3）→ 外れの牌まで続く
    let h = run(fever_with("[alice]\nmode_ippatsu_tsumo = 'tulip_tulip'"));
    assert_eq!(h.alice_flipped.as_ref().unwrap()[..2], tiles("5sr 8s")[..]);
    assert!(h.points >= base.points + 2 * 2 * 6);
}

/// リーチのみの出和了（役が立直だけ、一発なし）：0 ヒットなら役満（40 翻 × 2 ＝ 80 点）、1 ヒットでもしたら立直 1 翻（昇格なし）＋ヒット
/// 第 2 巡に立直し（第 1 巡はダブル立直になる）、次のツモ切り（エンジンが進める）で一発が消えた後の S のロン
fn second_turn_ron_on_s(r: Rules, hand: &str, top: [&str; 2]) -> Hora {
    let mut k = Setup::new(r, [hand, J1, J2])
        .draws("N 8p 8p N 8p 9p N 8s")
        .at(57, top[0])
        .at(55, top[1])
        .kyoku();
    act(&mut k, 0, "dahai:N:tsumogiri");
    auto(&mut k);
    auto(&mut k);
    act(&mut k, 0, "reach:N:tsumogiri");
    auto(&mut k);
    auto(&mut k);
    act(&mut k, 1, "dahai:S");
    act(&mut k, 0, "ron");
    horas(&k)[0].clone()
}

/// 赤 5 もドラなので、5p・5s のある手は「リーチのみ」にならない（RULES_SOURCE_FEVER §2 の 2026-12-15 の回答、FA「リーチ＋ドラ 1 は『リーチのみ』ではない」）。
/// 手 1p 2p 3p 4p 5p 6p 1s 2s 3s 9s 9s S S（5p は赤 5）：立直 1 ＋ 赤 5p 1 ＝ 2 翻 → 4 点。1 ヒットで 4 ＋ 2 ＝ 6 点
#[test]
fn a_red_five_makes_it_not_riichi_only() {
    let yaku = |h: &Hora| h.yaku.iter().map(|y| y.yaku).collect::<Vec<_>>();
    const RED: &str = "1p 2p 3p 4p 5p 6p 1s 2s 3s 9s 9s S S";
    let h = second_turn_ron_on_s(fever(), RED, ["9p", "1p"]);
    assert_eq!(yaku(&h), vec![Yaku::Riichi, Yaku::Aka]);
    assert_eq!((h.han, h.yakuman, h.points), (2, 0, 4));
    let h = second_turn_ron_on_s(fever(), RED, ["1p", "9p"]);
    assert_eq!((h.han, h.points), (2, 6));
    // 赤 5 のないルール（5p がふつうの牌）では、同じ手が今までどおりリーチのみの役満
    let plain = fever_with("[tiles]\nred_fives = { m = 0, p = 0, s = 0 }");
    let h = second_turn_ron_on_s(plain, RED, ["9p", "1p"]);
    assert_eq!((yaku(&h), h.points), (vec![Yaku::RiichiOnly], 80));
}

#[test]
fn riichi_only_ron_falls_to_one_han_with_a_hit() {
    // 5・7 を使わない手（フィーバーの 5p・5s・7 はどれもドラ）
    const ONLY: &str = "1p 2p 3p 2p 3p 4p 1s 2s 3s 9s 9s S S";
    // 第 1 巡は立直しない（ダブル立直になる）。第 2 巡に立直し、次のツモ切り（エンジンが進める）で一発が消える
    let run = |r: Rules, top: [&str; 2]| second_turn_ron_on_s(r, ONLY, top);
    let yaku = |h: &Hora| h.yaku.iter().map(|y| y.yaku).collect::<Vec<_>>();
    // 0 ヒット：役満
    let h = run(fever(), ["9p", "1p"]);
    assert_eq!(yaku(&h), vec![Yaku::RiichiOnly]);
    assert_eq!((h.points, h.alice_flipped.clone()), (80, Some(tiles("9p"))));
    // 1p で 1 ヒット → 9p で外れ：立直 1 翻（10 翻に昇格しない）＝ 2 点 ＋ 1 ヒット × 2 ＝ 4 点
    let h = run(fever(), ["1p", "9p"]);
    assert_eq!(yaku(&h), vec![Yaku::Riichi]);
    assert_eq!((h.han, h.yakuman), (1, 0));
    assert_eq!(
        (h.points, h.alice_flipped.clone()),
        (4, Some(tiles("1p 9p")))
    );
    assert_eq!(h.deltas, vec![4, -4, 0]);
    // アリスのないルールでは役満のまま
    let h = run(off(&fever()), ["1p", "9p"]);
    assert_eq!((yaku(&h), h.points), (vec![Yaku::RiichiOnly], 80));
}

/// Q-A26（オーナー 2026-12-14）：「リーチのみ」の役満は、どの読み方でも立直 1 翻だけの手に限る。役の付く読み方が 1 つでもあれば、
/// その中で一番高い読み方（0 ヒットでも）。第 2 巡に立直し、一発の消えた後のロン（`riichi_only_ron_falls_to_one_han_with_a_hit` と同じ流れ）
fn second_turn_riichi_ron(r: Rules, hand: &str, ron: &str) -> Hora {
    let mut k = Setup::new(r, [hand, J1, J2])
        .draws("N 8p 8p N 8p 8s N 8s")
        .at(57, "E")
        .at(55, "E")
        .kyoku();
    act(&mut k, 0, "dahai:N:tsumogiri");
    auto(&mut k);
    auto(&mut k);
    act(&mut k, 0, "reach:N:tsumogiri");
    auto(&mut k);
    auto(&mut k);
    act(&mut k, 1, &format!("dahai:{ron}"));
    act(&mut k, 0, "ron");
    horas(&k)[0].clone()
}

#[test]
fn riichi_only_needs_every_reading_to_be_riichi_only() {
    let yaku = |h: &Hora| h.yaku.iter().map(|y| y.yaku).collect::<Vec<_>>();
    // 1p 1p 2p 3p に 1p のロン：平和の付く両面（2p 3p で 1p 待ち）と、付かない単騎（1p 2p 3p ＋ 1p）の両方に読める → 立直 ＋ 平和
    // （5・7 を使わない手。フィーバーの 5p・5s・7 はどれもドラ）
    let h = second_turn_riichi_ron(fever(), "1p 1p 2p 3p 2p 3p 4p 1s 2s 3s 2s 3s 4s", "1p");
    assert_eq!(h.alice_flipped, Some(tiles("E")), "0 ヒット");
    assert_eq!(yaku(&h), vec![Yaku::Riichi, Yaku::Pinfu]);
    assert_eq!((h.han, h.points), (2, 4));
    // 7m を 7m と読むと立直だけ、9m と読むと純全帯么九（赤 7・虹 7 のドラを 0 翻にしたルール）→ 役満にならず、純全帯么九の読み方
    // 7 が 3 枚の立直はフィーバーになり、席 1 が手から選んで切れなくなる（段 F1-4）ので、7 での発動を外したルールで
    let r = fever_with(
        "[dora]\nred_seven_han = 0\nrainbow_seven_han = 0\n[fever]\ntrigger_sevens = 0\ndouble_both = false\ndouble_two_sevens = false",
    );
    let h = second_turn_riichi_ron(r, "7mr 7mr 7mr 1p 2p 3p 1s 2s 3s 9p 9p 1s 1s", "1s");
    assert!(!yaku(&h).contains(&Yaku::RiichiOnly), "{:?}", yaku(&h));
    assert!(yaku(&h).contains(&Yaku::Junchan), "{:?}", yaku(&h));
    assert_eq!((h.yakuman, h.points), (0, 2 * i64::from(h.han)));
    assert!(h.han > 1);
    // どの読み方でも立直 1 翻だけ：今までどおり役満（0 ヒット）
    let h = second_turn_riichi_ron(fever(), "1p 2p 3p 2p 3p 4p 1s 2s 3s 9s 9s S S", "S");
    assert_eq!((yaku(&h), h.points), (vec![Yaku::RiichiOnly], 80));
}

/// 役満の和了のヒット（Q-A18）：`alice.hits_on_yakuman` に従う。立直した四暗刻単騎のロン 40 翻 × 2 ＋ ヒット × 2
#[test]
fn yakuman_hits_follow_the_key() {
    const SUUANKOU: &str = "2p 2p 2p 3s 3s 3s 5p 5p 5p 6s 6s 6s 8p";
    let run = |r: Rules| {
        let mut k = Setup::new(r, [SUUANKOU, J1, J2])
            .draws("N 9p")
            .at(57, "2p")
            .at(55, "9p")
            .kyoku();
        act(&mut k, 0, "reach:N:tsumogiri");
        act(&mut k, 1, "dahai:8p");
        act(&mut k, 0, "ron");
        horas(&k)[0].clone()
    };
    let h = run(fever());
    assert_eq!(h.yakuman, 1);
    // 2p で 3 ヒット → 9p で外れ
    assert_eq!(
        (h.points, h.alice_flipped.clone()),
        (86, Some(tiles("2p 9p")))
    );
    let h = run(fever_with("[alice]\nhits_on_yakuman = false"));
    assert_eq!((h.points, h.alice_flipped), (80, Some(tiles("2p 9p"))));
}

/// ダブロン：2 人とも同じ位置からめくり（同じ牌を見る。Q-A5 の A'）、それぞれの手牌でヒットを数え、それぞれの hora に書く
#[test]
fn double_ron_both_flip_the_same_tiles() {
    // 席 2：1p・4p 待ち（2p 3p）
    const SEAT2: &str = "2p 3p 5s 5s 5s 6p 7pr 8p 2s 3s 4s E E";
    let mut k = Setup::new(fever(), [TENPAI, J1, SEAT2])
        .draws("N 9s N 9p 9s")
        .at(57, "5s")
        .at(55, "9p")
        .kyoku();
    act(&mut k, 0, "reach:N:tsumogiri");
    auto(&mut k);
    act(&mut k, 2, "reach:N:tsumogiri");
    // 席 0 は立直の後なので pile[3] をエンジンがツモ切りする
    act(&mut k, 1, "dahai:4p");
    assert!(choices(&k, 0).contains(&"ron".into()) && choices(&k, 2).contains(&"ron".into()));
    k.step(&[(0, Action::Ron), (2, Action::Ron)]).unwrap();
    // 和了の順は放銃者の下家から（席 2 → 席 0）。席の番号で並べ直す
    let mut hs = horas(&k);
    hs.sort_by_key(|h| h.actor);
    assert_eq!(hs.len(), 2);
    // 5s（赤 5）：席 0 の手に 5s はない → 0 ヒットで終わり。席 2 の手は 5s 5s 5s（赤 5 3 枚。赤とふつうは区別しない、Q-B9）→ 3 ヒット → 9p で外れ
    assert_eq!(hs[0].alice_flipped, Some(tiles("5sr")));
    assert_eq!(hs[1].alice_flipped, Some(tiles("5sr 9p")));
    let base: Vec<Hora> = {
        let mut k = Setup::new(off(&fever()), [TENPAI, J1, SEAT2])
            .draws("N 9s N 9p 9s")
            .at(57, "5s")
            .at(55, "9p")
            .kyoku();
        act(&mut k, 0, "reach:N:tsumogiri");
        auto(&mut k);
        act(&mut k, 2, "reach:N:tsumogiri");
        act(&mut k, 1, "dahai:4p");
        k.step(&[(0, Action::Ron), (2, Action::Ron)]).unwrap();
        let mut hs = horas(&k);
        hs.sort_by_key(|h| h.actor);
        hs
    };
    assert_eq!(hs[0].points, base[0].points);
    assert_eq!(hs[1].points, base[1].points + 6);
}

/// 立直していない和了はめくらない（欄なし）。めくれる牌がない（海底の後の河底）の立直の和了は空の列
#[test]
fn no_alice_without_riichi_and_an_empty_row_at_the_end() {
    // 立直していないツモ和了（f12_score の engine_win と同じ局）
    let mut k = Setup::new(
        fever(),
        ["7mr 7mr 7mn 1p 2p 3p 4p 5p 6p 2s 3s 4s E", J1, J2],
    )
    .draws("N 9s 9s E")
    .kyoku();
    act(&mut k, 0, "dahai:N:tsumogiri");
    while !choices(&k, 0).iter().any(|a| a == "tsumo") {
        auto(&mut k);
    }
    act(&mut k, 0, "tsumo");
    assert_eq!(horas(&k)[0].alice_flipped, None);

    // 9s・S の待ちで、残りの S は海底（pile[58]、席 1 が引いて切る）だけ。席 0 は第 1 巡に立直してツモ切りを続ける
    const ONLY: &str = "1p 2p 3p 4p 5p 6p 1s 2s 3s 9s 9s S S";
    const J2W: &str = "1p 4p 9p 2s 5s 9s W W P F C 6p 3s";
    let mut k = Setup::new(fever(), [ONLY, J1, J2W])
        .draws("N")
        // 白ポッチを引くと自動で和了する（f14_pocchi.rs）ので、だれも引かない嶺上牌に
        .rinshan("Pp")
        .at(58, "S")
        .kyoku();
    act(&mut k, 0, "reach:N:tsumogiri");
    while !choices(&k, 0).iter().any(|a| a == "ron") {
        assert!(!k.is_done());
        auto(&mut k);
    }
    act(&mut k, 0, "ron");
    let h = &horas(&k)[0];
    assert_eq!(h.alice_flipped, Some(vec![]));
}

/// 天鳳三麻：hora に欄はない（アリスなし）
#[test]
fn tenhou_hora_has_no_alice() {
    let t = presets::tenhou_sanma();
    assert!(!t.alice.enabled && !t.alice.hits_on_yakuman);
    assert_eq!((t.points.ron_per_hit, t.points.tsumo_each_per_hit), (2, 2));
}
