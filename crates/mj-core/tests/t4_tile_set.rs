//! 段 2 の T4：牌の設定 `tiles.set`・効果の番号表と効き所・祝儀の足す段と掛ける段・効果 7・8・門前祝儀と鳴き祝儀・
//! ドラ表示の次（CUSTOM_TILES_PLAN §2.3・§2.4・§5.1〜§5.9、Q-フィーバー-2・Q-フィーバー-3 の答え、オーナー 2026-12-31 の A〜E）。
//! 今の 8 つのプリセット（`tiles.set` が空）の動きは変えない（D-147）：祝儀は前の関数の写しと全部の局面で比べる
use mj_core::effect::{Position, Site};
use mj_core::event::ChipItem;
use mj_core::rules::{
    KitaMode, KitaTile, Manzu, RedFives, Rules, RulesError, TileColor, TileSetRow, presets,
};
use mj_core::score::{ChipTiles, hora_chips, hora_chips_with};
use mj_core::tile::{Tile, TileKind};
use mj_core::tile_table::TileTable;
use mj_core::wall::{dora_kinds_for, dora_kinds_from_indicator, kind_copies, tile_multiset};
use mj_core::yaku::{Limit, WinResult, Yaku, YakuItem};

const PRESETS: [&str; 8] = [
    "tenhou-sanma",
    "mjsoul-sanma",
    "tenhou-sanma-v1",
    "mjsoul-sanma-v1",
    "fever-sanma",
    "tenhou-yonma",
    "tenhou-yonma-v1",
    "test-yonma",
];

fn t(s: &str) -> Tile {
    s.parse().unwrap()
}

fn row(tile: &str, color: TileColor, count: u8, effects: &[(u16, u32)]) -> TileSetRow {
    TileSetRow {
        tile: tile.into(),
        color,
        count,
        effects: effects.to_vec(),
    }
}

/// 天鳳三麻の牌（1m・9m・筒子・索子・字牌の各 4 枚、108 枚）を牌の設定で書いた卓。`extra` の行で種類の一部を色の牌にする
/// （その種類のふつうの牌は、4 枚から色の牌の枚数を引いた枚数）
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
    r
}

fn errors(r: &Rules) -> Vec<String> {
    match r.validate() {
        Ok(()) => Vec::new(),
        Err(RulesError::Invalid(v)) => v.iter().map(|x| x.to_string()).collect(),
        Err(e) => vec![format!("{e:?}")],
    }
}

#[test]
fn presets_have_no_tile_set_and_read_no_effects() {
    for name in PRESETS {
        let r = presets::by_name(name).unwrap();
        assert!(r.tiles.set.is_empty(), "{name}");
        let table = TileTable::of(&r.tiles);
        assert!(!table.is_set(), "{name}");
        for x in tile_multiset(&r.tiles) {
            assert!(table.effects_of(x).is_empty(), "{name} {x}");
        }
        // ドラ表示の次は今の関数のまま
        for k in TileKind::all() {
            assert_eq!(
                dora_kinds_for(&r, k),
                dora_kinds_from_indicator(r.tiles.manzu, k),
                "{name} {k}"
            );
        }
    }
}

#[test]
fn a_tile_set_table_makes_the_wall_and_effects() {
    let r = set_sanma(&[
        row("5p", TileColor::Gold, 1, &[(1, 2), (2, 3)]),
        row("E", TileColor::Silver, 2, &[(7, 0)]),
    ]);
    assert_eq!(errors(&r), Vec::<String>::new());
    let table = TileTable::of(&r.tiles);
    assert!(table.is_set());
    assert_eq!(table.count(t("5p").kind(), t("5pg").variant()), 1);
    assert_eq!(table.count(t("5p").kind(), t("5p").variant()), 3);
    assert_eq!(table.count(t("E").kind(), t("Ev").variant()), 2);
    // 牌山の牌：108 枚、金の 5p 1 枚・銀の東 2 枚、2m〜8m なし
    let wall = tile_multiset(&r.tiles);
    assert_eq!(wall.len(), 108);
    assert_eq!(wall.iter().filter(|&&x| x == t("5pg")).count(), 1);
    assert_eq!(wall.iter().filter(|&&x| x == t("Ev")).count(), 2);
    assert_eq!(kind_copies(&r.tiles)[t("2m").kind().index()], 0);
    // 効き所の問い合わせ：翻（効果 1）・祝儀を足す（効果 2）・祝儀を掛ける（効果 7）
    let hand = [t("5pg"), t("5p"), t("Ev"), t("Ev"), t("1m")];
    let pos = Position::default();
    assert_eq!(table.site_sum(Site::Han, &hand, &pos), 2);
    assert_eq!(table.site_sum(Site::ChipsAdd, &hand, &pos), 3);
    assert_eq!(table.site_sum(Site::ChipsMul, &hand, &pos), 2);
    assert_eq!(table.site_sum(Site::AutoTsumo, &hand, &pos), 0);
}

#[test]
fn tile_set_validation_refuses_with_a_reason() {
    let has = |r: &Rules, want: &str| {
        let e = errors(r);
        assert!(e.iter().any(|x| x.contains(want)), "{want}: {e:?}");
    };
    // S1：今の牌のキーは何もない値
    let mut r = set_sanma(&[]);
    r.tiles.red_fives.p = 1;
    has(&r, "tiles.red_fives must be its plain value");
    // 萬子の値は牌の設定の卓では読まない（どの値でもよい。Q-フィーバー-27 の答え b、オーナー 2027-01-02）
    for m in [Manzu::TerminalsOnly, Manzu::OnesSevensFiBa] {
        let mut r = set_sanma(&[]);
        r.tiles.manzu = m;
        assert_eq!(r.validate(), Ok(()), "{m:?}");
    }
    let mut r = set_sanma(&[]);
    r.tiles.copies.insert("1p".into(), 3);
    has(&r, "tiles.copies must be its plain value");
    // 抜き（T4e-ii、CUSTOM_TILES_PLAN §5.5 の 3 の表）：nukidora なら効果 4・5 の牌が要り、効果 4・5 の牌があるなら nukidora が要る
    let mut r = set_sanma(&[]);
    r.kita.mode = KitaMode::Nukidora;
    has(&r, "kita.mode = nukidora needs a tile with effect 4 or 5");
    has(
        &set_sanma(&[row("N", TileColor::Gold, 1, &[(4, 1)])]),
        "effect 4 or 5 needs kita.mode = nukidora",
    );
    has(
        &set_sanma(&[row("N", TileColor::Silver, 1, &[(5, 1)])]),
        "effect 4 or 5 needs kita.mode = nukidora",
    );
    let mut r = set_sanma(&[row("N", TileColor::Gold, 1, &[(4, 1)])]);
    r.kita.mode = KitaMode::Nukidora;
    assert_eq!(errors(&r), Vec::<String>::new());
    // 抜ける牌と抜きの翻は表から決めるので、kita.tiles・kita.dora_per_kita は既定の値でなければ断る（S1）
    let mut r2 = r.clone();
    r2.kita.tiles.push(KitaTile::M1);
    has(&r2, "kita.tiles must be its plain value");
    let mut r2 = r.clone();
    r2.kita.dora_per_kita = 2;
    has(&r2, "kita.dora_per_kita must be its plain value");
    // まだ作っていない所
    let mut r = set_sanma(&[]);
    r.alice.enabled = true;
    has(&r, "alice.enabled is not supported");
    // 効果 6 は T6 で作った（白ポッチの色に付けても通る）。自動ツモのキーは牌の設定の卓では読まない（S1）
    assert_eq!(
        errors(&set_sanma(&[row("P", TileColor::Pocchi, 1, &[(6, 0)])])),
        Vec::<String>::new()
    );
    let mut r = set_sanma(&[row("P", TileColor::Pocchi, 1, &[(6, 0)])]);
    r.pocchi.auto_tsumo_after_riichi = true;
    has(&r, "pocchi.auto_tsumo_after_riichi must be its plain value");
    // 行の確かめ
    has(
        &set_sanma(&[row("5pr", TileColor::Gold, 1, &[])]),
        "5pr is not a tile kind",
    );
    has(
        &set_sanma(&[row("C", TileColor::Red, 1, &[])]),
        "C cannot be red",
    );
    has(
        &set_sanma(&[row("F", TileColor::Pocchi, 1, &[])]),
        "F cannot be pocchi",
    );
    // フィ萬・バ萬の行は 3 人の卓だけ（萬子の値は読まない。Q-フィーバー-27 の答え b）
    assert_eq!(
        set_sanma(&[row("3m", TileColor::Fi, 1, &[])]).validate(),
        Ok(())
    );
    let mut four = set_sanma(&[row("3m", TileColor::Fi, 1, &[])]);
    four.table.num_players = 4;
    has(&four, "3m cannot be fi");
    has(
        &set_sanma(&[
            row("5p", TileColor::Gold, 1, &[]),
            row("5p", TileColor::Gold, 1, &[]),
        ]),
        "5p gold is given twice",
    );
    has(
        &set_sanma(&[row("5p", TileColor::Gold, 1, &[(9, 0)])]),
        "effect 9 is not known",
    );
    has(
        &set_sanma(&[row("5p", TileColor::Gold, 1, &[(1, 14)])]),
        "must be 0..=13",
    );
    has(
        &set_sanma(&[row("5p", TileColor::Gold, 1, &[(2, 1), (2, 1)])]),
        "is given twice",
    );
    // Q3：1 種類 8 枚・合計 200 枚まで
    let mut r = set_sanma(&[]);
    r.tiles.set.push(row("5p", TileColor::Silver, 5, &[]));
    has(&r, "5p must be <= 8 in all colors (got 9)");
    let mut r = set_sanma(&[]);
    for k in [
        "1p", "2p", "3p", "4p", "5p", "6p", "7p", "8p", "9p", "1s", "2s", "3s", "4s", "5s", "6s",
        "7s", "8s", "9s", "E", "S", "W", "N", "P",
    ] {
        r.tiles.set.push(row(k, TileColor::Gold, 4, &[]));
    }
    assert!(
        !errors(&r).iter().any(|x| x.contains("must be <= 200")),
        "200 枚ちょうどは通る"
    );
    r.tiles.set.push(row("F", TileColor::Silver, 1, &[]));
    has(&r, "the number of tiles must be <= 200 (got 201)");
}

#[test]
fn dora_after_the_indicator_skips_kinds_without_tiles_only_in_a_set_table() {
    let mut r = set_sanma(&[]);
    // 2p を 0 枚にする（行を消す）
    r.tiles.set.retain(|x| x.tile != "2p");
    let k = |s: &str| t(s).kind();
    assert_eq!(dora_kinds_for(&r, k("1p")), vec![k("3p")]);
    assert_eq!(dora_kinds_for(&r, k("9p")), vec![k("1p")]);
    // 萬子は 1m・9m だけ（2m〜8m なし）：1m → 9m → 1m（今の天鳳三麻と同じ答え）
    assert_eq!(dora_kinds_for(&r, k("1m")), vec![k("9m")]);
    assert_eq!(dora_kinds_for(&r, k("9m")), vec![k("1m")]);
    // tiles.copies の卓は今のまま（2p を飛ばさない。Q-フィーバー-3 の答え c）
    let mut c = presets::tenhou_sanma();
    c.tiles.copies.insert("2p".into(), 0);
    c.tiles.copies.insert("E".into(), 8);
    assert_eq!(dora_kinds_for(&c, k("1p")), vec![k("2p")]);
}

fn result(items: &[(Yaku, u8, u8)]) -> WinResult {
    let yaku: Vec<YakuItem> = items
        .iter()
        .map(|&(yaku, han, yakuman)| YakuItem { yaku, han, yakuman })
        .collect();
    let yakuman = yaku.iter().map(|y| y.yakuman).sum::<u8>();
    WinResult {
        han: yaku.iter().map(|y| y.han).sum(),
        yaku,
        fu: 30,
        yakuman,
        kazoe: false,
        base: 2000,
        limit: Limit::Mangan,
    }
}

/// 前の祝儀の関数の写し（T4 の前の main、`score.rs` の `hora_chips`）。今のプリセットの答えが 1 ビットも変わらないことを比べる
fn old_hora_chips(
    rules: &Rules,
    n: u8,
    w: u8,
    loser: Option<u8>,
    r: &WinResult,
    closed: bool,
) -> (Vec<i32>, Vec<(u8, &'static str, u32)>) {
    let v = &rules.chips.values;
    let mut per = Vec::new();
    if r.count(Yaku::Ippatsu) > 0 {
        per.push(("ippatsu", u32::from(v.ippatsu)));
    }
    let aka = u32::from(r.count(Yaku::Aka));
    if aka > 0 && (closed || v.aka_when_open) {
        per.push(("aka", aka * u32::from(v.aka)));
    }
    let ura = u32::from(r.count(Yaku::Ura));
    if ura > 0 {
        per.push(("ura", ura * u32::from(v.ura)));
    }
    if r.yakuman > 0 && (!r.kazoe || v.kazoe_yakuman_counts) {
        let c = if loser.is_some() {
            v.yakuman_ron
        } else {
            v.yakuman_tsumo_each
        };
        per.push(("yakuman", u32::from(c)));
    }
    let payers: Vec<u8> = match loser {
        Some(l) => vec![l],
        None => (0..n).filter(|&s| s != w).collect(),
    };
    let mut deltas = vec![0i32; usize::from(n)];
    let mut items = Vec::new();
    for (kind, count) in per {
        if count == 0 {
            continue;
        }
        for &ps in &payers {
            deltas[usize::from(ps)] -= count as i32;
            deltas[usize::from(w)] += count as i32;
        }
        items.push((w, kind, count));
    }
    (deltas, items)
}

fn items(v: &[ChipItem]) -> Vec<(u8, &'static str, u32)> {
    v.iter().map(|c| (c.seat, c.kind, c.count)).collect()
}

/// CUSTOM_TILES_PLAN §5.3 の確かめの 1（オーナー 2026-12-28・12-31 の E）：全部のプリセットに祝儀を入れ、
/// `aka_when_open` を真・偽の両方にして、門前・副露 × 赤 0〜3 枚 × ロン・ツモ × 一発・裏・役満の有無で、前の関数と同じ
#[test]
fn chips_of_presets_are_unchanged_for_both_values_of_aka_when_open() {
    let mut cases = 0;
    for name in PRESETS {
        let base = presets::by_name(name).unwrap();
        let n = base.table.num_players;
        for when_open in [true, false] {
            let mut rules = base.clone();
            rules.chips.enabled = true;
            rules.chips.values.aka_when_open = when_open;
            for closed in [true, false] {
                for aka in 0..=3u8 {
                    for loser in [Some(2u8), None] {
                        for extras in 0..8u8 {
                            let mut it = vec![(Yaku::YakuhaiChun, 1, 0)];
                            if aka > 0 {
                                it.push((Yaku::Aka, aka, 0));
                            }
                            // 一発・裏は立直が要るので門前だけ（副露の手には付かない：局面として起きない形は作らない）
                            if closed && extras & 1 != 0 {
                                it.push((Yaku::Riichi, 1, 0));
                                it.push((Yaku::Ippatsu, 1, 0));
                            }
                            if closed && extras & 2 != 0 {
                                it.push((Yaku::Ura, 2, 0));
                            }
                            if extras & 4 != 0 {
                                it = vec![(Yaku::Daisangen, 0, 1)];
                            }
                            let r = result(&it);
                            let (d, i) = hora_chips(&rules, n, 1, loser, &r, closed);
                            let (od, oi) = old_hora_chips(&rules, n, 1, loser, &r, closed);
                            assert_eq!(
                                (d, items(&i)),
                                (od, oi),
                                "{name} {when_open} {closed} {aka} {loser:?} {extras}"
                            );
                            assert!(i.iter().all(|c| c.pai.is_none()));
                            cases += 1;
                        }
                    }
                }
            }
        }
    }
    assert_eq!(cases, 8 * 2 * 2 * 4 * 2 * 8);
}

fn chip_rules(extra: &[TileSetRow]) -> Rules {
    let mut r = set_sanma(extra);
    r.chips.enabled = true;
    r
}

/// 効果 2（祝儀を足す）・効果 7（掛ける）・効果 8（持ち点の数字）と、足す段 → 掛ける段の順（§5.6〜§5.8）
#[test]
fn tile_chips_are_added_then_multiplied() {
    let rules = chip_rules(&[
        row("5p", TileColor::Gold, 1, &[(2, 3)]),
        row("7s", TileColor::Silver, 2, &[(7, 0)]),
        row("E", TileColor::Rainbow, 1, &[(8, 0)]),
    ]);
    assert_eq!(errors(&rules), Vec::<String>::new());
    let table = TileTable::of(&rules.tiles);
    let r = result(&[(Yaku::Riichi, 1, 0), (Yaku::Ippatsu, 1, 0)]);
    // ロン、金の 5p（祝儀 3）・銀の 7s 2 枚（×3）・虹の東（持ち点 29,500 → 9）
    let tiles = [t("5pg"), t("7sv"), t("7sv"), t("En"), t("1p")];
    let ct = ChipTiles {
        table: &table,
        tiles: &tiles,
        pos: Position { score: 29_500 },
    };
    let (d, i) = hora_chips_with(&rules, 3, 1, Some(2), &r, true, Some(&ct));
    // 足す段：一発 1 ＋ 牌 3 ＋ 数字 9 ＝ 13、掛ける段：×(1 ＋ 2) ＝ 39
    assert_eq!(d, vec![0, 39, -39]);
    assert_eq!(
        items(&i),
        vec![
            (1, "ippatsu", 1),
            (1, "tile", 3),
            (1, "score_digit", 9),
            (1, "tile_mul", 26)
        ]
    );
    assert_eq!(i[1].pai, Some(t("5pg")));
    // 牌譜に書く欄（LOG_FORMAT §4.5、版 1.0）：数字は持ち点と数字、掛けるは倍率。ほかの内訳には付かない
    assert_eq!(
        (i[2].score, i[2].digit, i[2].pai, i[2].mul),
        (Some(29_500), Some(9), None, None)
    );
    assert_eq!((i[3].mul, i[3].pai, i[3].score), (Some(3), None, None));
    assert_eq!(
        (i[0].pai, i[0].mul, i[0].score, i[0].digit),
        (None, None, None, None)
    );
    // ツモ：払う 2 人がそれぞれ 39
    let (d, _) = hora_chips_with(&rules, 3, 1, None, &r, true, Some(&ct));
    assert_eq!(d, vec![-39, 78, -39]);
    // 掛ける牌がなければ掛けない
    let plain = [t("5pg"), t("En")];
    let ct2 = ChipTiles {
        table: &table,
        tiles: &plain,
        pos: Position { score: 30_000 },
    };
    let (d, _) = hora_chips_with(&rules, 3, 1, Some(2), &r, true, Some(&ct2));
    assert_eq!(d, vec![0, 1 + 3 + 3, -(1 + 3 + 3)]);
}

/// 効果 8 の例の表（オーナー 2026-12-31 の C）を、祝儀の内訳でそのまま確かめる
#[test]
fn score_digit_follows_the_owner_table() {
    let rules = chip_rules(&[row("E", TileColor::Gold, 2, &[(8, 0)])]);
    let table = TileTable::of(&rules.tiles);
    let r = result(&[(Yaku::YakuhaiChun, 1, 0)]);
    for (score, digit) in [
        (29_000, 9),
        (30_000, 3),
        (105_000, 5),
        (29_500, 9),
        (900, 9),
        (0, 0),
        (-5_000, 0),
    ] {
        // 2 枚なら 2 倍
        let tiles = [t("Eg"), t("Eg")];
        let ct = ChipTiles {
            table: &table,
            tiles: &tiles,
            pos: Position { score },
        };
        let (d, i) = hora_chips_with(&rules, 3, 1, Some(2), &r, true, Some(&ct));
        assert_eq!(d, vec![0, 2 * digit, -2 * digit], "{score}");
        // 2 枚の当たりは 1 つの内訳（count ＝ digit × 2）。数字が 0 なら内訳は出ない
        let sd: Vec<_> = i.iter().filter(|x| x.kind == "score_digit").collect();
        if digit > 0 {
            assert_eq!(sd.len(), 1, "{score}");
            assert_eq!(
                (sd[0].count, sd[0].score, sd[0].digit),
                (2 * digit as u32, Some(score), Some(digit as u32)),
                "{score}"
            );
        } else {
            assert!(sd.is_empty(), "{score}");
        }
    }
}

/// 門前祝儀（`aka_when_open = false`）の鳴いた手：役満のほかは付かず、掛けない（オーナー 2026-12-31 の D）
#[test]
fn open_hands_with_closed_only_chips_get_only_yakuman() {
    let mut rules = chip_rules(&[
        row("5p", TileColor::Gold, 1, &[(2, 3)]),
        row("7s", TileColor::Silver, 1, &[(7, 0)]),
    ]);
    rules.chips.values.aka_when_open = false;
    let table = TileTable::of(&rules.tiles);
    let tiles = [t("5pg"), t("7sv")];
    let ct = ChipTiles {
        table: &table,
        tiles: &tiles,
        pos: Position::default(),
    };
    let small = result(&[(Yaku::YakuhaiChun, 1, 0)]);
    assert_eq!(
        hora_chips_with(&rules, 3, 1, Some(2), &small, false, Some(&ct)).0,
        vec![0, 0, 0]
    );
    let ym = result(&[(Yaku::Daisangen, 0, 1)]);
    let (d, i) = hora_chips_with(&rules, 3, 1, Some(2), &ym, false, Some(&ct));
    assert_eq!(
        items(&i),
        vec![(1, "yakuman", 10)],
        "役満の祝儀にも掛けない"
    );
    assert_eq!(d, vec![0, 10, -10]);
    // 門前なら全部付いて掛ける：(10 ＋ 3) × 2
    let (d, _) = hora_chips_with(&rules, 3, 1, Some(2), &ym, true, Some(&ct));
    assert_eq!(d, vec![0, 26, -26]);
    // 鳴き祝儀（true）なら鳴いた手にも全部
    rules.chips.values.aka_when_open = true;
    let (d, _) = hora_chips_with(&rules, 3, 1, Some(2), &ym, false, Some(&ct));
    assert_eq!(d, vec![0, 26, -26]);
}
