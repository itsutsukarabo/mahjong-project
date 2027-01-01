//! 段 2 の T5：新しいアリス（CUSTOM_TILES_PLAN §6.1・§15.3、Q-フィーバー-21 の答え、オーナー 2027-01-01 17:05）。
//!
//! 天鳳三麻（`dead_wall_constant`・`fu_han`）の上で `alice.on_*` を付けた局面で：
//! - めくる牌が §15.3 の順（[`dead_wall_spots`]）で、判定は `alice` なら `alice_alice`（和了の行の `alice_mode` は今の値のまま）
//! - ヒットは祝儀 `alice_hit`（ヒット × `alice.hit_chips`）だけで、点は新しいアリスのない卓と同じ
//! - リーチのみの出和了は、ヒットがあっても役満のまま（今のアリスだけが 1 翻に戻す）
//! - 門前祝儀の卓の鳴いた手：ヒットは祝儀にならず、めくりと転落（効果 3）はそのまま効く
//! - 今のアリス（`alice.enabled`）と一緒には使えない（validate）

use mj_core::alice::{Spot, dead_wall_spots, run};
use mj_core::event::{Event, Hora, KyokuEnd};
use mj_core::kyoku::Kyoku;
use mj_core::rules::{
    AliceMode, NewAlice, Rules, TileColor, TileSetRow, presets, tile_set_rows_of,
};
use mj_core::scenario::{Scenario, act, auto, auto_until_seat, tiles};
use mj_core::tile::Tile;
use mj_core::yaku::Yaku;

fn hora(k: &Kyoku) -> &Hora {
    k.events()
        .iter()
        .find_map(|e| match e {
            Event::Hora(h) => Some(&**h),
            _ => None,
        })
        .expect("hora")
}

fn end(k: &Kyoku) -> &KyokuEnd {
    k.events()
        .iter()
        .find_map(|e| match e {
            Event::KyokuEnd(x) => Some(&**x),
            _ => None,
        })
        .expect("kyoku end")
}

fn alice_chips(k: &Kyoku) -> Vec<(u8, u32)> {
    end(k)
        .chip_items
        .iter()
        .filter(|c| c.kind == "alice_hit")
        .map(|c| (c.seat, c.count))
        .collect()
}

/// 天鳳三麻に祝儀を付け、新しいアリスを `f` で決めた卓
fn sanma(f: impl Fn(&mut Rules)) -> Rules {
    let mut r = presets::tenhou_sanma();
    r.chips.enabled = true;
    f(&mut r);
    assert_eq!(r.validate(), Ok(()), "{:?}", r.validate());
    r
}

/// 山の牌から、その局面のめくる列（§15.3）を作る
fn row_of(sc: &Scenario, front: usize, draws: usize, kans: usize) -> Vec<Tile> {
    let w = sc.wall();
    let rw = &sc.rules.wall;
    dead_wall_spots(
        w.pile.len(),
        front,
        draws,
        kans,
        usize::from(rw.rinshan_max),
        usize::from(rw.dead_wall),
        usize::from(rw.dora_indicator_slots),
    )
    .into_iter()
    .map(|s| match s {
        Spot::Dora(m) => w.dora_indicators[m],
        Spot::Pile(i) => w.pile[i],
    })
    .collect()
}

const H0: &str = "1p 2p 3p 4p 5p 6p 7p 8p 9p 1s 2s 3s E";
const H1: &str = "1m 9m 1p 2p 3p 4s 5s 6s S W P F C";
const H2: &str = "1m 9m 7p 8p 9p 7s 8s 9s S W P F C";

/// 立直していない門前のツモ（`on_closed`）：ドラ表示の隣の D2（東）から §15.3 の順にめくる。ヒットは祝儀だけで、点は変わらない
#[test]
fn a_closed_tsumo_flips_from_beside_the_dora_indicator_and_pays_chips_only() {
    let mk = |on: NewAlice| {
        let r = sanma(|r| {
            r.alice.on_closed = on;
            r.alice.hit_chips = 2;
        });
        // 2 巡目のツモ（1 巡目は天和になる）
        Scenario::new(r, &[H0, H1, H2]).draws("F F S E").dora("W E")
    };
    let second_tsumo = |k: &mut Kyoku| {
        auto(k);
        auto_until_seat(k, 0);
        act(k, 0, "tsumo");
    };
    let sc = mk(NewAlice::Alice);
    let mut k = sc.kyoku();
    second_tsumo(&mut k);
    let h = hora(&k).clone();
    let row = row_of(&sc, 4, 0, 0);
    assert_eq!(
        row[0],
        "E".parse::<Tile>().unwrap(),
        "1 枚目は D2（ドラ表示の隣）"
    );
    let mut hand = tiles(H0);
    hand.push("E".parse().unwrap());
    let want = run(AliceMode::AliceAlice, 0, &row, &hand, false);
    assert_eq!(h.alice_flipped.as_deref(), Some(&want.flipped[..]));
    assert_eq!(h.alice_mode, Some(AliceMode::AliceAlice));
    assert_eq!(h.alice_hits, Some(want.hits));
    assert!(want.hits >= 2, "手の東 2 枚");
    assert_eq!(alice_chips(&k), vec![(0, want.hits * 2)]);
    // 点は新しいアリスのない卓と同じ
    let mut k0 = mk(NewAlice::None).kyoku();
    second_tsumo(&mut k0);
    let h0 = hora(&k0);
    assert_eq!((h.points, &h.deltas), (h0.points, &h0.deltas));
    assert_eq!(h0.alice_flipped, None);
    assert!(alice_chips(&k0).is_empty());
}

/// 立直して門前の和了は `on_riichi`。リーチのみの出和了は、ヒットがあっても役満のまま（今のアリスだけが戻す。§6.1、要件 §2.5）
#[test]
fn riichi_only_ron_stays_yakuman_with_new_alice_hits() {
    let r = sanma(|r| {
        r.alice.on_riichi = NewAlice::Tulip;
        r.yaku.riichi_only_ron_yakuman = true;
        // 一発を付けない（立直の直後のロン）
        r.dora.ippatsu = false;
    });
    // 1s と 9m の双碰。役は立直だけ（ドラ表示 W → 北、裏 C → 白）。立直は 2 巡目（1 巡目はダブル立直になる）
    let h0 = "1p 2p 3p 4p 5p 6p 7s 8s 9s 1s 1s 9m 9m";
    let h1 = "1m 1m 1p 2p 3p 4s 5s 6s S W P F E";
    let h2 = "4p 4p 7p 8p 9p 7s 8s 9s S W P F E";
    let sc = Scenario::new(r, &[h0, h1, h2])
        .draws("C C C F 9m")
        .dora("W 9m")
        .ura("C");
    let mut k = sc.kyoku();
    auto(&mut k);
    auto_until_seat(&mut k, 0);
    act(&mut k, 0, "reach:F:tsumogiri");
    auto_until_seat(&mut k, 1);
    act(&mut k, 1, "dahai:9m:tsumogiri");
    act(&mut k, 0, "ron");
    let h = hora(&k);
    assert!(h.alice_hits.unwrap_or(0) > 0, "D2 の 9m に当たる：{h:?}");
    assert_eq!(h.alice_mode, Some(AliceMode::TulipTulip));
    assert!(
        h.yaku.iter().any(|y| y.yaku == Yaku::RiichiOnly),
        "役満のまま：{:?}",
        h.yaku
    );
    assert!(h.yakuman > 0);
}

/// 門前祝儀（`aka_when_open = false`）の卓で `on_open` にアリス：鳴いた手のヒットは祝儀にならない。
/// めくりと転落（効果 3）はそのまま効く（オーナー 2027-01-01 17:05）
#[test]
fn an_open_hand_on_a_closed_chips_table_flips_but_gets_no_alice_chips() {
    // 牌の設定の卓：東の金 1 枚に効果 3 を 5（転落カウントの初期値 5）
    let mut r = tile_set_rows_of(&presets::tenhou_sanma()).rules;
    r.kita.mode = mj_core::rules::KitaMode::None;
    r.tiles.set.retain(|x| x.tile != "N");
    r.tiles.set.push(TileSetRow {
        tile: "N".into(),
        color: TileColor::Plain,
        count: 4,
        effects: vec![],
    });
    r.tiles.set.retain(|x| x.tile != "E");
    r.tiles.set.push(TileSetRow {
        tile: "E".into(),
        color: TileColor::Plain,
        count: 3,
        effects: vec![],
    });
    r.tiles.set.push(TileSetRow {
        tile: "E".into(),
        color: TileColor::Gold,
        count: 1,
        effects: vec![(3, 5)],
    });
    r.chips.enabled = true;
    r.chips.values.aka_when_open = false;
    r.alice.on_open = NewAlice::Alice;
    assert_eq!(r.validate(), Ok(()), "{:?}", r.validate());
    // 席 0 は 9s をポンして、東の金の単騎でツモ（役は対々和）
    let h0 = "1p 1p 1p 4p 4p 4p 7s 7s 7s 9s 9s 1m Eg";
    let h1 = "9s 1m 9m 2p 3p 4s 5s 6s S W P F C";
    let h2 = "9m 9m 7p 8p 9p 1s 2s 3s S W P F C";
    let sc = Scenario::new(r.clone(), &[h0, h1, h2]).draws("1m S F F E");
    let mut k = sc.kyoku();
    act(&mut k, 0, "dahai:1m");
    act(&mut k, 1, "dahai:9s");
    act(&mut k, 0, "pon:9s,9s");
    act(&mut k, 0, "dahai:1m");
    auto_until_seat(&mut k, 0);
    let h = hora_or_tsumo(&mut k);
    assert!(!h.melds.is_empty(), "鳴いた手");
    assert_eq!(h.alice_mode, Some(AliceMode::AliceAlice));
    let flipped = h.alice_flipped.clone().expect("めくる");
    let steps = h.alice_steps.clone().expect("steps");
    let falls = steps.iter().filter(|s| s.fall).count();
    // 転落カウント 5：外れ 6 回目（か、めくれる牌の終わり）まで続く
    assert!(
        flipped.len() > 1,
        "効果 3 の転落カウントでめくりが続く：{flipped:?}"
    );
    assert!(falls <= 6, "{steps:?}");
    assert!(
        alice_chips(&k).is_empty(),
        "門前祝儀の鳴いた手はヒットの祝儀なし"
    );
}

/// 席 0 がツモ和了するまで進め、和了の行を返す
fn hora_or_tsumo(k: &mut Kyoku) -> Hora {
    act(k, 0, "tsumo");
    hora(k).clone()
}

/// 今のアリス（`alice.enabled`）と新しいアリスは一緒に使えない
#[test]
fn the_old_and_new_alice_cannot_be_used_together() {
    let mut r = presets::fever_sanma();
    r.alice.on_riichi = NewAlice::Alice;
    let e = format!("{:?}", r.validate().expect_err("refused"));
    assert!(
        e.contains(
            "alice.on_riichi, alice.on_closed and alice.on_open must be none with alice.enabled"
        ),
        "{e}"
    );
}

/// 学んだ AI を外す形（学習の 2027-01-01 18:49 のお願い (2)）：`alice.on_*` を既定と違う値にした卓は、カタログの
/// 比べ（`rules_diff`、対戦の model.rs が manifest のルールと比べる所）で打ち方の違いになり、モデルは
/// 「rules differ」で外れる。`alice.hit_chips` は打ち方に効かない違いで、外さない
#[test]
fn a_new_alice_table_differs_in_play_and_hit_chips_does_not() {
    use mj_core::rules_diff::{diff, same_play};
    let base = presets::tenhou_sanma();
    for set in [
        (|r: &mut Rules| r.alice.on_riichi = NewAlice::Alice) as fn(&mut Rules),
        |r: &mut Rules| r.alice.on_closed = NewAlice::Tulip,
        |r: &mut Rules| r.alice.on_open = NewAlice::Alice,
    ] {
        let mut r = base.clone();
        set(&mut r);
        let d = diff(&base, &r);
        assert_eq!(d.len(), 1, "{d:?}");
        assert!(d[0].key.starts_with("alice.on_") && d[0].play, "{d:?}");
        assert!(!same_play(&base, &r));
    }
    let mut r = base.clone();
    r.alice.hit_chips = 3;
    let d = diff(&base, &r);
    assert_eq!(d.len(), 1, "{d:?}");
    assert_eq!((d[0].key, d[0].play), ("alice.hit_chips", false));
    assert!(same_play(&base, &r));
}
