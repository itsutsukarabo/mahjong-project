//! 段 2 の T6：牌の設定 `tiles.set` の卓の自動ツモ（効果 6、CUSTOM_TILES_PLAN §7・§12.3 の A、Q20・Q21 の答え）。
//!
//! 天鳳三麻の牌を牌の設定で書き（北抜きなし）、白の 1 枚を金の白 `Pg`（効果 6）にした卓で：
//! - 立直の後に `Pg` をツモったら、選択肢はツモ和了だけで、和了牌は黒の牌（色がなく効果のない牌）から選ぶ
//! - 選び方は 1. 点（裏ドラを含む）2. 和了者の祝儀 3. 牌の並び順
//! - 黒の牌が 0 枚の種類・黒の牌に効果のある種類は候補にならず、候補がなければふつうのツモとして続く
//! - `Pg` 自身のほかの効果（ドラ・祝儀）は、黒の牌に替えても効く
//! - 立直の前のツモでは、ふつうの牌
//! - 牌の設定の卓では `pocchi.auto_tsumo_after_riichi`・`pocchi.win_tile` を読まない（S1 で断る）。今の白ポッチの卓を牌の設定に直すと効果 6 になる
//!
//! 直す前（効果 6 の made が偽）は、卓が validate を通らずに落ちる。

use mj_core::event::{Event, Hora, KyokuEnd};
use mj_core::kyoku::Kyoku;
use mj_core::rules::{
    KitaMode, Manzu, PocchiWinTile, RedFives, Rules, RulesError, TileColor, TileSetRow, presets,
    tile_set_rows_of,
};
use mj_core::scenario::{Scenario, act, auto, choices};
use mj_core::tile::Tile;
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

/// 金の白（効果 6 と `own` の効果）1 枚
fn gold_white(own: &[(u16, u32)]) -> TileSetRow {
    let mut e = vec![(6, 0)];
    e.extend_from_slice(own);
    row("P", TileColor::Gold, 1, &e)
}

/// 天鳳三麻の牌（1m・9m・筒子・索子・字牌の各 4 枚）を牌の設定で書いた卓（北抜きなし）。`extra` の行で種類の一部を色の牌にする
/// （その種類の黒の牌は、4 枚から色の牌の枚数を引いた枚数）
fn set_sanma(extra: &[TileSetRow]) -> Rules {
    let mut r = presets::tenhou_sanma();
    r.tiles.manzu = Manzu::All;
    r.tiles.red_fives = RedFives { m: 0, p: 0, s: 0 };
    r.kita.mode = KitaMode::None;
    let mut kinds: Vec<String> = vec!["1m".into(), "9m".into()];
    for s in ["p", "s"] {
        for n in 1..=9 {
            kinds.push(format!("{n}{s}"));
        }
    }
    for h in ["E", "S", "W", "N", "P", "F", "C"] {
        kinds.push(h.into());
    }
    for k in kinds {
        let colored: u8 = extra.iter().filter(|x| x.tile == k).map(|x| x.count).sum();
        r.tiles
            .set
            .push(row(&k, TileColor::Plain, 4 - colored, &[]));
    }
    r.tiles.set.extend(extra.iter().cloned());
    assert_eq!(r.validate(), Ok(()), "{:?}", r.validate());
    r
}

fn with_chips(mut r: Rules) -> Rules {
    r.chips.enabled = true;
    assert_eq!(r.validate(), Ok(()), "{:?}", r.validate());
    r
}

const H1: &str = "1m 9m 1p 2p 3p 4s 5s 6s S W P F C";
const H2: &str = "1m 9m 7p 8p 9p 7s 8s 9s S W P F C";
/// 3s 4s の両面（2s・5s）
const RYANMEN: &str = "3s 4s 2p 3p 4p 6p 7p 8p 6s 6s 6s E E";

/// 席 0 が 1 巡目に E を切って立直し、次のツモで `second` を引く。席 0 の次の判断か、局の終わりまで進める
/// （選択肢が 1 つの判断は局が自分で進めるので、立直の後のツモ切りだけのツモは止まらずに過ぎる）
fn reach(r: Rules, hand: &str, second: &str, ura: &str) -> Kyoku {
    let draws = format!("E 1m 9m {second}");
    let mut k = Scenario::new(r, &[hand, H1, H2])
        .draws(&draws)
        .dora("W")
        .ura(ura)
        .kyoku();
    act(&mut k, 0, "reach:E:tsumogiri");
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

fn end(k: &Kyoku) -> KyokuEnd {
    k.events()
        .iter()
        .find_map(|e| match e {
            Event::KyokuEnd(x) => Some((**x).clone()),
            _ => None,
        })
        .expect("kyoku end")
}

fn win(r: Rules, hand: &str, ura: &str) -> Hora {
    let k = reach(r, hand, "Pg", ura);
    assert!(k.is_done(), "{:?}", k.decisions());
    horas(&k).into_iter().next().expect("an auto tsumo win")
}

#[test]
fn the_gold_white_after_riichi_wins_by_itself_with_a_black_tile() {
    let h = win(set_sanma(&[gold_white(&[])]), RYANMEN, "W");
    assert_eq!((h.actor, h.target), (0, 0));
    // 2s と 5s は同じ点・同じ祝儀なので、並び順で先の 2s
    assert_eq!(h.pai, t("2s"));
    assert_eq!(h.drawn, Some(t("Pg")));
    assert_eq!(h.tehai.len(), 13);
    assert!(!h.tehai.contains(&t("Pg")) && !h.tehai.contains(&h.pai));
    // 効果 6 のない牌の卓では、金の白はふつうの白（ツモ切りだけで、和了しない）
    let k = reach(
        set_sanma(&[row("P", TileColor::Gold, 1, &[])]),
        RYANMEN,
        "Pg",
        "W",
    );
    assert!(horas(&k).iter().all(|h| h.drawn.is_none()));
    assert!(gold_white_was_discarded(&k));
}

/// 席 0 が立直の後の `Pg` をツモ切りした（和了しなかった）
fn gold_white_was_discarded(k: &Kyoku) -> bool {
    let i = k.events().iter().position(
        |e| matches!(e, Event::Dahai { actor: 0, pai, tsumogiri: true } if *pai == t("Pg")),
    );
    let first_hora = k.events().iter().position(|e| matches!(e, Event::Hora(_)));
    i.is_some_and(|i| first_hora.is_none_or(|h| i < h))
}

#[test]
fn the_winning_tile_is_the_one_with_the_most_points_and_only_black() {
    let r = set_sanma(&[gold_white(&[])]);
    // 裏ドラ表示牌 4s：5s が裏ドラ 1 で点が高い
    assert_eq!(win(r.clone(), RYANMEN, "4s").pai, t("5s"));
    // 裏ドラ表示牌 1s：2s
    assert_eq!(win(r, RYANMEN, "1s").pai, t("2s"));
    // 赤 5s（効果 1 のドラ 1）があっても、候補は黒の 5s だけ（赤にはしない）
    let red = set_sanma(&[gold_white(&[]), row("5s", TileColor::Red, 1, &[(1, 1)])]);
    let h = win(red, RYANMEN, "4s");
    assert_eq!(h.pai, t("5s"));
    assert!(
        !h.yaku.iter().any(|y| y.yaku == Yaku::TileDora),
        "{:?}",
        h.yaku
    );
}

#[test]
fn the_same_points_are_broken_by_the_chips_then_by_the_order() {
    // 混一色の倍満（ダブル立直・一発・門前清自摸和・混一色・ダブ東で 9 翻、裏ドラ 1 で 10 翻。どちらも倍満で点が同じ）。待ち 2p・5p
    let h = "E E E 1p 1p 1p 3p 4p 6p 7p 8p 8p 8p";
    let r = set_sanma(&[gold_white(&[])]);
    // 祝儀なし：点が同じなので並び順の 2p
    let a = win(r.clone(), h, "4p");
    assert_eq!(a.pai, t("2p"));
    // 祝儀あり：5p は裏の祝儀 1 枚が多い
    let b = win(with_chips(r), h, "4p");
    assert_eq!(b.pai, t("5p"));
    assert_eq!(a.points, b.points, "both are baiman");
    assert!(b.yaku.iter().any(|y| y.yaku == Yaku::Ura));
}

#[test]
fn kinds_without_a_black_tile_are_not_candidates() {
    // 2s が全部銀（黒の 2s が 0 枚）：裏ドラで 2s が高くても、候補は 5s だけ
    let silver = set_sanma(&[gold_white(&[]), row("2s", TileColor::Silver, 4, &[])]);
    assert_eq!(win(silver, RYANMEN, "1s").pai, t("5s"));
    // 黒の 2s に効果がある：黒の牌（効果のない牌）ではないので、候補にしない
    let mut marked = set_sanma(&[gold_white(&[])]);
    for x in marked.tiles.set.iter_mut() {
        if x.tile == "2s" && x.color == TileColor::Plain {
            x.effects = vec![(2, 1)];
        }
    }
    assert_eq!(marked.validate(), Ok(()));
    assert_eq!(win(marked, RYANMEN, "1s").pai, t("5s"));
}

#[test]
fn with_no_candidate_the_draw_goes_on_as_a_plain_draw() {
    // 2s の単騎で、2s が全部銀：候補がないので和了せず、ツモ切りだけ（Q21 の答え）
    let h = "1p 2p 3p 4p 5p 6p 7p 8p 9p 6s 6s 6s 2sv";
    let r = set_sanma(&[gold_white(&[]), row("2s", TileColor::Silver, 4, &[])]);
    let k = reach(r, h, "Pg", "W");
    assert!(horas(&k).iter().all(|h| h.drawn.is_none()));
    assert!(gold_white_was_discarded(&k));
}

#[test]
fn the_gold_white_keeps_its_other_effects() {
    // 金の白にドラ 2（効果 1）と祝儀 3（効果 2）：黒の 2s に替えても、翻と祝儀が付く（オーナー 2026-12-31 の A）
    let r = with_chips(set_sanma(&[gold_white(&[(1, 2), (2, 3)])]));
    let k = reach(r, RYANMEN, "Pg", "W");
    let h = &horas(&k)[0];
    assert_eq!(h.pai, t("2s"));
    let dora: u8 = h
        .yaku
        .iter()
        .filter(|y| y.yaku == Yaku::TileDora)
        .map(|y| y.han)
        .sum();
    assert_eq!(dora, 2, "{:?}", h.yaku);
    let tile_chips: Vec<(u8, u32, Option<Tile>)> = end(&k)
        .chip_items
        .iter()
        .filter(|c| c.kind == "tile")
        .map(|c| (c.seat, c.count, c.pai))
        .collect();
    // 払う人 2 人から 3 枚ずつ（並びは払う人ごと）
    assert!(!tile_chips.is_empty(), "{:?}", end(&k).chip_items);
    assert!(
        tile_chips
            .iter()
            .all(|&(s, c, p)| s == 0 && c == 3 && p == Some(t("Pg"))),
        "{tile_chips:?}"
    );
}

#[test]
fn before_riichi_the_gold_white_is_a_plain_tile() {
    // 立直していなければ、手に残せる（ほかの牌を切れる）
    let r = set_sanma(&[gold_white(&[])]);
    let mut k = Scenario::new(r, &[RYANMEN, H1, H2])
        .draws("Pg")
        .dora("W")
        .kyoku();
    let c = choices(&k, 0);
    assert!(
        c.contains(&"dahai:E".to_string()) && c.contains(&"dahai:Pg:tsumogiri".to_string()),
        "{c:?}"
    );
    assert!(!c.contains(&"tsumo".to_string()), "{c:?}");
    act(&mut k, 0, "dahai:E");
    assert!(horas(&k).is_empty());
}

/// `hora.drawn`（LOG_FORMAT §4.7、Q-フィーバー-26 の答え a）：効果 6 の牌を引いて別の牌として和了った時だけ入り、
/// 同じ牌として和了った時は入らない
#[test]
fn hora_drawn_is_written_only_when_the_gold_white_wins_as_another_tile() {
    // P の単騎
    let tanki = "2p 3p 4p 6p 7p 8p 6s 6s 6s N N N P";
    let r = set_sanma(&[gold_white(&[])]);
    // 立直の後：同じ種類でも、和了牌は黒の P（金の白とは違う牌）なので drawn に金の白
    let h = win(r.clone(), tanki, "W");
    assert_eq!((h.pai, h.drawn), (t("P"), Some(t("Pg"))));
    // 立直の前：金の白はふつうの牌で、金の白そのものでツモ和了する。pai が金の白で、drawn はない
    let mut k = Scenario::new(r, &[tanki, H1, H2])
        .draws("E 1m 9m Pg")
        .dora("W")
        .kyoku();
    act(&mut k, 0, "dahai:E:tsumogiri");
    while !k.is_done() && k.decisions().iter().all(|d| d.seat != 0) {
        auto(&mut k);
    }
    assert!(
        choices(&k, 0).contains(&"tsumo".to_string()),
        "{:?}",
        choices(&k, 0)
    );
    act(&mut k, 0, "tsumo");
    let h = &horas(&k)[0];
    assert_eq!((h.pai, h.drawn), (t("Pg"), None));
}

fn errors(r: &Rules) -> Vec<String> {
    match r.validate() {
        Ok(()) => Vec::new(),
        Err(RulesError::Invalid(v)) => v.iter().map(|x| x.to_string()).collect(),
        Err(e) => vec![format!("{e:?}")],
    }
}

fn has(r: &Rules, text: &str) {
    let e = errors(r);
    assert!(e.iter().any(|x| x.contains(text)), "{text}: {e:?}");
}

#[test]
fn the_pocchi_keys_are_not_read_with_a_tile_set() {
    let mut r = set_sanma(&[gold_white(&[])]);
    r.pocchi.auto_tsumo_after_riichi = true;
    has(
        &r,
        "tiles.set: pocchi.auto_tsumo_after_riichi must be its plain value with tiles.set",
    );
    let mut r = set_sanma(&[gold_white(&[])]);
    r.pocchi.win_tile = PocchiWinTile::PointsThenAlice;
    has(
        &r,
        "tiles.set: pocchi.win_tile must be its plain value with tiles.set",
    );
    // 今の白ポッチの卓（天鳳三麻に白ポッチ 1 枚と自動ツモ）を牌の設定に直すと、白ポッチの行が効果 6 になり、直した卓は validate を通る
    let mut p = presets::tenhou_sanma();
    p.tiles.pocchi = 1;
    p.pocchi.auto_tsumo_after_riichi = true;
    assert_eq!(p.validate(), Ok(()));
    let out = tile_set_rows_of(&p);
    let pocchi: Vec<&TileSetRow> = out
        .rows
        .iter()
        .filter(|x| x.color == TileColor::Pocchi)
        .collect();
    assert_eq!(pocchi.len(), 1);
    assert_eq!(pocchi[0].effects, vec![(6, 0)]);
    assert!(out.problems.is_empty(), "{:?}", out.problems);
    assert!(!out.rules.pocchi.auto_tsumo_after_riichi);
    // `pocchi.win_tile` は牌の設定の卓の選び方と違うので、既定の値でなければ理由に出す
    p.pocchi.win_tile = PocchiWinTile::PointsThenAlice;
    let out = tile_set_rows_of(&p);
    assert!(
        out.problems.iter().any(|x| x
            .to_string()
            .contains("pocchi.win_tile must be its plain value")),
        "{:?}",
        out.problems
    );
}
