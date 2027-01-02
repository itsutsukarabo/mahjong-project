//! Q-フィーバー-27 の答え b（オーナー 2027-01-02 10:50）：牌の設定 `tiles.set` の卓では `tiles.manzu` を読まず、どの牌が何枚あるかは
//! 表だけで決める。三麻を元にした卓（`tile_set_rows_of(tenhou_sanma)`、萬子の値は `terminals_only` のまま）が組めて、2m〜8m の行も足せる。
//!
//! 直す前の形（S1 が `tiles.manzu` に `all` を求め、`tile_set_rows_of` が `terminals_only` を `all` に替える）では、
//! どのテストも初めの validate の確かめで「tiles.set: tiles.manzu must be its plain value with tiles.set」で落ちる。

use mj_core::action::Action;
use mj_core::event::{Event, Hora};
use mj_core::kyoku::Kyoku;
use mj_core::rules::{Manzu, Rules, TileColor, TileSetRow, presets, tile_set_rows_of};
use mj_core::scenario::{Scenario, choices, default_action};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{KindCounts, Tile};
use mj_core::yaku::Yaku;

fn t(s: &str) -> Tile {
    s.parse().expect("tile")
}

fn row(tile: &str, color: TileColor, count: u8, effects: &[(u16, u32)]) -> TileSetRow {
    TileSetRow {
        tile: tile.into(),
        color,
        count,
        effects: effects.to_vec(),
    }
}

/// 天鳳三麻の卓に、`tile_set_rows_of(tenhou_sanma)` の行を書いた卓。北は黒 3 枚（効果なし）と銀の北 `Nv` 1 枚（効果 4 の 1）。
/// 萬子の値は天鳳三麻の `terminals_only` のまま（萬子の欄が固定の卓の「使う」と同じ形）
fn sanma_set(extra: &[TileSetRow]) -> Rules {
    let base = presets::tenhou_sanma();
    let out = tile_set_rows_of(&base);
    assert!(out.problems.is_empty(), "{:?}", out.problems);
    let mut r = out.rules.clone();
    // 萬子の欄が固定の卓（対戦の「使う」）と同じく、萬子の値は元の卓のまま
    r.tiles.manzu = base.tiles.manzu;
    r.tiles.set.retain(|x| x.tile != "N");
    r.tiles.set.push(row("N", TileColor::Plain, 3, &[]));
    r.tiles.set.push(row("N", TileColor::Silver, 1, &[(4, 1)]));
    r.tiles.set.extend(extra.iter().cloned());
    assert_eq!(r.validate(), Ok(()), "{:?}", r.validate());
    assert_eq!(
        out.rules.tiles.manzu,
        Manzu::TerminalsOnly,
        "萬子の値は替えない"
    );
    r
}

/// 三麻で萬子が全部ある卓（`sanma_set` に 2m〜8m の黒の行を 4 枚ずつ）
fn sanma_all_manzu() -> Rules {
    let extra: Vec<TileSetRow> = (2..=8)
        .map(|n| row(&format!("{n}m"), TileColor::Plain, 4, &[]))
        .collect();
    sanma_set(&extra)
}

fn counts(hand: &str) -> KindCounts {
    let mut c = [0u8; 34];
    for s in hand.split_whitespace() {
        c[t(s).kind().index()] += 1;
    }
    c
}

fn kinds(bits: u64) -> Vec<String> {
    (0..34u8)
        .filter(|k| bits >> k & 1 == 1)
        .map(|k| Tile::plain(mj_core::tile::TileKind::new(k).expect("kind")).to_string())
        .collect()
}

fn hora(k: &Kyoku) -> Hora {
    k.events()
        .iter()
        .find_map(|e| match e {
            Event::Hora(h) => Some((**h).clone()),
            _ => None,
        })
        .expect("hora")
}

fn act_named(k: &mut Kyoku, seat: u8, name: &str) {
    let a = k
        .choice_named(seat, name, false)
        .unwrap_or_else(|| panic!("seat {seat}: no {name} in {:?}", choices(k, seat)));
    let acts: Vec<(u8, Action)> = k
        .decisions()
        .iter()
        .map(|d| {
            if d.seat == seat {
                (seat, a)
            } else {
                (d.seat, default_action(&d.choices))
            }
        })
        .collect();
    k.step(&acts).expect("legal step");
}

const H1: &str = "1m 9m 1p 2p 3p 4s 5s 6s S W P F C";
const H2: &str = "1m 9m 7p 8p 9p 1s 2s 3s S W P F C";

#[test]
fn a_tile_set_table_built_from_tenhou_sanma_pulls_the_silver_north_and_wins() {
    let r = sanma_set(&[]);
    // 銀の北を抜き、嶺上の E で E の刻子ができてツモ和了
    let h0 = "Nv 1p 2p 3p 4p 5p 6p 7s 8s 9s E E S";
    let mut k = Scenario::new(r, &[h0, H1, H2])
        .draws("S")
        .rinshan("E")
        .dora("W")
        .kyoku();
    act_named(&mut k, 0, "kita:Nv");
    while !k.decisions().iter().any(|d| d.seat == 0) {
        let acts: Vec<(u8, Action)> = k
            .decisions()
            .iter()
            .map(|d| (d.seat, default_action(&d.choices)))
            .collect();
        k.step(&acts).expect("legal step");
    }
    act_named(&mut k, 0, "tsumo");
    let h = hora(&k);
    assert_eq!((h.actor, h.pai), (0, t("E")));
    let kita: u8 = h
        .yaku
        .iter()
        .filter(|y| y.yaku == Yaku::Kita)
        .map(|y| y.han)
        .sum();
    assert_eq!(kita, 1, "銀の北 1 枚 × 効果 4 の 1：{:?}", h.yaku);
    // 黒の北は抜けない（ふつうの字牌）
    let k2 = Scenario::new(
        sanma_set(&[]),
        &["N 1p 2p 3p 4p 5p 6p 7s 8s 9s E E S", H1, H2],
    )
    .draws("S")
    .kyoku();
    assert!(
        !choices(&k2, 0).iter().any(|c| c.starts_with("kita")),
        "{:?}",
        choices(&k2, 0)
    );
}

#[test]
fn the_tile_set_decides_the_kinds_and_the_manzu_value_is_not_read() {
    // 三麻の牌の設定の卓（萬子は 1m・9m だけ）：1m は順子に入らない。待ちに 2m〜8m は出ない
    let calc = ShantenCalc::for_rules(&sanma_set(&[]));
    let h = counts("1m 1m 1p 2p 3p 4p 5p 6p 7s 8s 9s E E");
    assert_eq!(calc.shanten(&h, 0), 0);
    assert_eq!(kinds(calc.waits(&h, true)), ["1m", "E"]);
    // 1m 9m の手は、萬子の順子を作れないので 1 向聴（1m・9m は字牌と同じに数える）
    let h = counts("1m 9m 1p 2p 3p 4p 5p 6p 7s 8s 9s E E");
    assert_eq!(calc.shanten(&h, 0), 1);

    // 萬子が全部ある三麻の卓（萬子の値は terminals_only のまま）：2m〜8m が「ある」。萬子の順子・両面の待ちを数える
    let r = sanma_all_manzu();
    assert_eq!(r.tiles.manzu, Manzu::TerminalsOnly);
    let calc = ShantenCalc::for_rules(&r);
    let h = counts("2m 3m 1p 2p 3p 4p 5p 6p 7s 8s 9s E E");
    assert_eq!(calc.shanten(&h, 0), 0);
    assert_eq!(kinds(calc.waits(&h, true)), ["1m", "4m"]);
    let h = counts("1m 2m 3m 1p 2p 3p 4p 5p 6p 7s 8s 9s E");
    assert_eq!(calc.shanten(&h, 0), 0);
    assert_eq!(kinds(calc.waits(&h, true)), ["E"]);

    // エンジンの和了の判定：萬子の両面で、4m をツモって和了れる（ない牌と見ない）
    let h0 = "2m 3m 1p 2p 3p 4p 5p 6p 7s 8s 9s E E";
    let mut k = Scenario::new(r.clone(), &[h0, H1, H2]).draws("4m").kyoku();
    assert!(
        choices(&k, 0).contains(&"tsumo".to_string()),
        "{:?}",
        choices(&k, 0)
    );
    act_named(&mut k, 0, "tsumo");
    assert_eq!(hora(&k).pai, t("4m"));
    // 萬子が 1m・9m だけの卓に、萬子の値を all にしても、2m〜8m は「ない」（萬子の値を読まない）
    let mut all = sanma_set(&[]);
    all.tiles.manzu = Manzu::All;
    assert_eq!(all.validate(), Ok(()));
    let calc = ShantenCalc::for_rules(&all);
    let h = counts("1m 9m 1p 2p 3p 4p 5p 6p 7s 8s 9s E E");
    assert_eq!(calc.shanten(&h, 0), 1);
    let h = counts("1m 1m 1p 2p 3p 4p 5p 6p 7s 8s 9s E E");
    assert_eq!(kinds(calc.waits(&h, true)), ["1m", "E"]);
}

#[test]
fn the_fi_ba_and_seven_as_nine_checks_read_the_table_not_the_manzu_value() {
    // 萬子の値の断りは、牌の設定の卓では出ない（ones_sevens_fi_ba の 3 人の断りなど）
    let mut r = sanma_set(&[]);
    r.tiles.manzu = Manzu::OnesSevensFiBa;
    assert_eq!(r.validate(), Ok(()), "{:?}", r.validate());
    // 7 を 9 と読むのは、表に 8m・9m がない時だけ（天鳳三麻の行には 9m がある）
    let mut r = sanma_set(&[]);
    r.tiles.seven_as_nine = vec![mj_core::rules::SevenSuit::M];
    let e = format!("{:?}", r.validate());
    assert!(
        e.contains("tiles.set: tiles.seven_as_nine needs no 8m, 9m in tiles.set"),
        "{e}"
    );
}
