//! 段 2 の T4e-i（CUSTOM_TILES_PLAN §5.5、Q26〜Q34 の答え、Q-フィーバー-19・20 の答え、オーナー 2027-01-01）：牌の設定 `tiles.set` の卓で、
//! 効果 4・5 の付いた牌（種類 × 色）だけを抜く。天鳳三麻を `tile_set_rows_of` で牌の設定に書き、北の行を「黒の北 2 枚（効果なし）」と
//! 「金の北 `Ng` 2 枚（効果 4 か 5）」に替えた卓で、狙った局面を組む。
//!
//! T4e-i の間は validate が `tiles.set` と `kita.mode` の組を断る（対戦の game.rs が追いつくまで。オーナー 2027-01-01 11:50）ので、
//! 卓は validate を通さずに `Kyoku` を直に作る。直す前（`Action::KitaPai` と `Kyoku::choice_named` がない形）は、このファイルが組み立たずに落ちる。
//!
//! 対戦のテストの局面も同じ作り方（`gold_north` の卓で `Scenario` を組み、人の席の `human_choices` に `KitaPaiFrom` が出る所まで進める）。

use mj_core::action::Action;
use mj_core::event::{Event, Hora};
use mj_core::kyoku::Kyoku;
use mj_core::rules::{Rules, TileColor, TileSetRow, presets, tile_set_rows_of};
use mj_core::scenario::{Scenario, choices, default_action};
use mj_core::tile::Tile;
use mj_core::yaku::Yaku;

/// 天鳳三麻を牌の設定の行に直し、北を黒 2 枚（効果なし）と金 2 枚（効果 `gold`）にした卓
fn gold_north(gold: &[(u16, u32)]) -> Rules {
    let mut r = tile_set_rows_of(&presets::tenhou_sanma()).rules;
    r.tiles.set.retain(|x| x.tile != "N");
    r.tiles.set.push(TileSetRow {
        tile: "N".into(),
        color: TileColor::Plain,
        count: 2,
        effects: vec![],
    });
    r.tiles.set.push(TileSetRow {
        tile: "N".into(),
        color: TileColor::Gold,
        count: 2,
        effects: gold.to_vec(),
    });
    r
}

fn t(s: &str) -> Tile {
    s.parse().expect("tile")
}

/// 席 `seat` が表記 `name` の行動を選ぶ（`human` なら人の選択肢から。ほかの席は既定の行動）
fn act_named(k: &mut Kyoku, seat: u8, name: &str, human: bool) {
    let a = k
        .choice_named(seat, name, human)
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

fn hora(k: &Kyoku) -> &Hora {
    k.events()
        .iter()
        .find_map(|e| match e {
            Event::Hora(h) => Some(&**h),
            _ => None,
        })
        .expect("hora")
}

fn han_of(k: &Kyoku, y: Yaku) -> u8 {
    hora(k)
        .yaku
        .iter()
        .find(|i| i.yaku == y)
        .map_or(0, |i| i.han)
}

const H0: &str = "1m 9m 1p 2p 3p 4s 5s 6s E S W N Ng";
const H1: &str = "1m 9m 4p 5p 6p 7s 8s 9s E S W P F";
const H2: &str = "1m 9m 7p 8p 9p 1s 2s 3s E S W P F";

fn hands(a: &str, b: &str, c: &str) -> Vec<Vec<Tile>> {
    [a, b, c]
        .iter()
        .map(|h| h.split_whitespace().map(t).collect())
        .collect()
}

fn kyoku(r: Rules, h: [&str; 3], draws: &str) -> Kyoku {
    let hs = hands(h[0], h[1], h[2]);
    let strs: Vec<String> = hs
        .iter()
        .map(|v| {
            v.iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join(" ")
        })
        .collect();
    let refs: Vec<&str> = strs.iter().map(String::as_str).collect();
    Scenario::new(r, &refs).draws(draws).kyoku()
}

/// 金の北だけ抜けて、黒の北はふつうの字牌（切れる、抜けない）。人の選択肢はツモった牌か手牌の牌か。表記から行動を探せる
#[test]
fn only_the_gold_north_is_pulled_and_the_black_north_is_a_plain_honor() {
    let mut k = kyoku(gold_north(&[(4, 1)]), [H0, H1, H2], "Ng");
    let c = choices(&k, 0);
    assert!(c.contains(&"kita:Ng".to_string()), "{c:?}");
    assert!(!c.iter().any(|x| x == "kita" || x == "kita:N"), "{c:?}");
    assert!(c.contains(&"dahai:N".to_string()) && c.contains(&"dahai:Ng".to_string()));
    let hc = k.human_choices(0);
    for ts in [false, true] {
        assert!(hc.contains(&Action::KitaPaiFrom {
            tile: t("Ng"),
            tsumogiri: ts
        }));
    }
    assert!(
        !hc.iter()
            .any(|a| matches!(a, Action::KitaFrom { .. } | Action::KitaTileFrom { .. }))
    );
    assert_eq!(
        k.choice_named(0, "kita:Ng", false),
        Some(Action::KitaPai(t("Ng")))
    );
    assert_eq!(
        k.choice_named(0, "kita:Ng:tsumogiri", true),
        Some(Action::KitaPaiFrom {
            tile: t("Ng"),
            tsumogiri: true
        })
    );
    assert_eq!(k.choice_named(0, "kita", false), None);
    assert_eq!(
        k.choice_named(0, "kita:Ng", true)
            .map(|a| a.to_string())
            .as_deref(),
        Some("kita:Ng")
    );
    act_named(&mut k, 0, "kita:Ng:tsumogiri", true);
    let last_kita = k.events().iter().rev().find_map(|e| match e {
        Event::Kita { pai, tsumogiri, .. } => Some((*pai, *tsumogiri)),
        _ => None,
    });
    assert_eq!(last_kita, Some((t("Ng"), true)));
}

/// §5.5 の 4：抜きの翻は抜いた牌の効果 4 の数の和（役 `Kita`、Q30）。ドラ表示の分は種類で数える（抜いた金の北 2 枚と手の黒の北 2 枚）
#[test]
fn the_nuki_han_is_the_sum_of_effect_four_and_the_dora_counts_by_kind() {
    let h0 = "Ng Ng N 1p 2p 3p 4p 5p 6p 7s 8s 9s E";
    let h1 = "1m 9m 1p 2p 3p 4s 5s 6s S W P F C";
    let h2 = "1m 9m 7p 8p 9p 1s 2s 3s S W P F C";
    let hs = [h0, h1, h2];
    let mut k = Scenario::new(gold_north(&[(4, 2)]), &hs)
        .draws("E")
        .rinshan("N E")
        .dora("W")
        .kyoku();
    act_named(&mut k, 0, "kita:Ng", false);
    while !k.decisions().iter().any(|d| d.seat == 0) {
        let acts: Vec<(u8, Action)> = k
            .decisions()
            .iter()
            .map(|d| (d.seat, default_action(&d.choices)))
            .collect();
        k.step(&acts).unwrap();
    }
    act_named(&mut k, 0, "kita:Ng", false);
    while !k.decisions().iter().any(|d| d.seat == 0) {
        let acts: Vec<(u8, Action)> = k
            .decisions()
            .iter()
            .map(|d| (d.seat, default_action(&d.choices)))
            .collect();
        k.step(&acts).unwrap();
    }
    act_named(&mut k, 0, "tsumo", false);
    assert_eq!(han_of(&k, Yaku::Kita), 4, "金の北 2 枚 × 効果 4 の 2");
    assert_eq!(
        han_of(&k, Yaku::Dora),
        4,
        "表示牌が北を指す：手の黒の北 2 枚と抜いた金の北 2 枚"
    );
    assert_eq!(han_of(&k, Yaku::TileDora), 0);
}

/// Q34：効果 5 を金の北だけに付けると、金の北を手に持つ間は和了の形にならない（黒の北は使える）。効果 4 なら同じ手で和了できる
#[test]
fn a_dead_gold_north_in_hand_blocks_the_win_until_it_is_pulled() {
    let h0 = "N N Ng 1p 2p 3p 4p 5p 6p 7s 8s 9s E";
    let hs = [
        h0,
        "1m 9m 1p 2p 3p 4s 5s 6s S W P F C",
        "1m 9m 7p 8p 9p 1s 2s 3s S W P F C",
    ];
    let usable = Scenario::new(gold_north(&[(4, 1)]), &hs).draws("E").kyoku();
    assert!(
        choices(&usable, 0).contains(&"tsumo".to_string()),
        "効果 4 の金の北は刻子に使える"
    );
    let mut k = Scenario::new(gold_north(&[(5, 1)]), &hs)
        .draws("E")
        .rinshan("E")
        .kyoku();
    let c = choices(&k, 0);
    assert!(!c.contains(&"tsumo".to_string()), "{c:?}");
    assert!(c.contains(&"kita:Ng".to_string()), "{c:?}");
    act_named(&mut k, 0, "kita:Ng", false);
    while !k.decisions().iter().any(|d| d.seat == 0) {
        let acts: Vec<(u8, Action)> = k
            .decisions()
            .iter()
            .map(|d| (d.seat, default_action(&d.choices)))
            .collect();
        k.step(&acts).unwrap();
    }
    assert!(
        choices(&k, 0).contains(&"tsumo".to_string()),
        "抜いた後は黒の北 2 枚が雀頭"
    );
}

/// `kita.discardable = false`・`kita.mandatory = true`（§5.5 の 3）：抜ける金の北だけが切れない。黒の北はいつも切れる
#[test]
fn discardable_and_mandatory_apply_to_the_gold_north_only() {
    for (key, val) in [("discardable", false), ("mandatory", true)] {
        let mut r = gold_north(&[(4, 1)]);
        match key {
            "discardable" => r.kita.discardable = val,
            _ => r.kita.mandatory = val,
        }
        let k = kyoku(r, [H0, H1, H2], "C");
        let c = choices(&k, 0);
        assert!(c.contains(&"kita:Ng".to_string()), "{key} {c:?}");
        assert!(!c.contains(&"dahai:Ng".to_string()), "{key} {c:?}");
        assert!(c.contains(&"dahai:N".to_string()), "{key} {c:?}");
    }
}

/// Q28：`kita.pon_north`・`ankan_north` は、抜ける牌が入る面子だけに効く
#[test]
fn pon_and_ankan_rules_apply_only_to_melds_with_the_gold_north() {
    let h1 = "N Ng 4p 5p 6p 7s 8s 9s E S W P F";
    for pon_north in [true, false] {
        let mut r = gold_north(&[(4, 1)]);
        r.kita.pon_north = pon_north;
        let mut k = kyoku(r, [H0, h1, H2], "C");
        act_named(&mut k, 0, "dahai:N", false);
        let c = choices(&k, 1);
        assert_eq!(c.contains(&"pon:Ng,N".to_string()), pon_north, "{c:?}");
    }
    let h0 = "N N Ng 1p 2p 3p 4s 5s 6s E S W 1m";
    for ankan_north in [true, false] {
        let mut r = gold_north(&[(4, 1)]);
        r.kita.ankan_north = ankan_north;
        let k = kyoku(r, [h0, H1, H2], "Ng");
        let c = choices(&k, 0);
        assert_eq!(c.contains(&"ankan:N".to_string()), ankan_north, "{c:?}");
    }
}

/// Q31：抜いた金の北へのロンは、和了した人の手の牌として効果 1 を数え、効果 4 は数えない（役 `Kita` はない）
#[test]
fn a_ron_on_the_pulled_gold_north_counts_effect_one_but_not_four() {
    let h0 = "1m 9m 1p 2p 3p 4s 5s 6s E S W F Ng";
    let h1 = "N 1p 2p 3p 4p 5p 6p 7s 8s 9s P P P";
    let h2 = "1m 9m 7p 8p 9p 1s 2s 3s E S W F C";
    let mut k = Scenario::new(gold_north(&[(1, 1), (4, 1)]), &[h0, h1, h2])
        .draws("Ng")
        .kyoku();
    act_named(&mut k, 0, "kita:Ng", false);
    assert!(
        choices(&k, 1).contains(&"ron".to_string()),
        "{:?}",
        choices(&k, 1)
    );
    act_named(&mut k, 1, "ron", false);
    let h = hora(&k);
    assert_eq!((h.actor, h.pai), (1, t("Ng")));
    assert_eq!(han_of(&k, Yaku::TileDora), 1);
    assert_eq!(han_of(&k, Yaku::Kita), 0);
}

/// 他家の打牌を待って、席 0 の番まで既定の行動で進める
fn until_seat0(k: &mut Kyoku) {
    while !k.decisions().iter().any(|d| d.seat == 0) {
        let acts: Vec<(u8, Action)> = k
            .decisions()
            .iter()
            .map(|d| (d.seat, default_action(&d.choices)))
            .collect();
        k.step(&acts).unwrap();
    }
}

/// 席 0 が金の北を 2 枚抜いてツモ和了した局の、祝儀の内訳（席・種類・牌・枚数）
fn chips_after_pulling_two(gold: &[(u16, u32)]) -> Vec<(u8, &'static str, Option<Tile>, u32)> {
    let mut r = gold_north(gold);
    r.chips.enabled = true;
    let h0 = "Ng Ng N 1p 2p 3p 4p 5p 6p 7s 8s 9s E";
    let h1 = "1m 9m 1p 2p 3p 4s 5s 6s S W P F C";
    let h2 = "1m 9m 7p 8p 9p 1s 2s 3s S W P F C";
    let mut k = Scenario::new(r, &[h0, h1, h2])
        .draws("E")
        .rinshan("N E")
        .kyoku();
    act_named(&mut k, 0, "kita:Ng", false);
    until_seat0(&mut k);
    act_named(&mut k, 0, "kita:Ng", false);
    until_seat0(&mut k);
    act_named(&mut k, 0, "tsumo", false);
    let end = k
        .events()
        .iter()
        .find_map(|e| match e {
            Event::KyokuEnd(x) => Some(&**x),
            _ => None,
        })
        .expect("kyoku end");
    end.chip_items
        .iter()
        .map(|c| (c.seat, c.kind, c.pai, c.count))
        .collect()
}

/// 抜いた牌の祝儀（オーナー 2027-01-01 14:35、CUSTOM_TILES_PLAN §5.3）：効果 2 の付いた金の北を抜いて和了ると、その祝儀を数える
/// （手の中の牌と同じ）。効果 7 の掛ける段も抜いた牌に効く（足す段 → 掛ける段の順）。直す前の形（祝儀の牌に抜いた牌を入れない）では
/// 内訳に金の北が出ずに落ちる
#[test]
fn the_chips_of_a_pulled_tile_count_like_a_tile_in_hand() {
    // 金の北 1 枚ごとに効果 4 を 1・効果 2 を 3：抜いた 2 枚で 6 枚
    assert_eq!(
        chips_after_pulling_two(&[(4, 1), (2, 3)]),
        vec![(0, "tile", Some(t("Ng")), 6)]
    );
    // 効果 2 を 1・効果 7（枚数で掛ける）：足す段 2、掛ける段 ×(1 ＋ 2) で増えた分 4
    assert_eq!(
        chips_after_pulling_two(&[(4, 1), (2, 1), (7, 0)]),
        vec![(0, "tile", Some(t("Ng")), 2), (0, "tile_mul", None, 4)]
    );
}
