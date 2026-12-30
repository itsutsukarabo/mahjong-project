//! 牌の表（`TileTable`、CUSTOM_TILES_PLAN §2.2・段 2 の T1）は作り替えだけ：前の `wall::tile_multiset`・`kind_copies` と同じ牌を作る。
//!
//! 前の作り（2b00cb06 の `wall.rs`）をここに写して神託にし、全部のプリセットと、枚数・印の数を変えた試しのルールで、
//! 牌の多重集合（並びまで）と種類ごとの枚数が同じことを確かめる。今の 6 つの印の互いの順（赤 → 虹 → 白ポッチ → フィ → バ → ふつう）と、
//! 銀・金がまだ牌にならないこと（表記は T4）も確かめる。

use mj_core::rules::{Manzu, RedFives, Rules, TileRules, presets};
use mj_core::tile::{KindCounts, NUM_KINDS, Suit, Tile, TileKind, Variant};
use mj_core::tile_table::TileTable;
use mj_core::wall::{copies_of, kind_copies, tile_multiset};

/// 前の `kind_copies`（神託）
fn old_kind_copies(tiles: &TileRules) -> KindCounts {
    let mut out = [0u8; NUM_KINDS];
    for k in TileKind::all() {
        out[k.index()] = copies_of(tiles.manzu, k);
    }
    for (name, &c) in &tiles.copies {
        if let Ok(t) = name.parse::<Tile>() {
            out[t.kind().index()] = c;
        }
    }
    out
}

/// 前の `tile_multiset`（神託）
fn old_tile_multiset(tiles: &TileRules) -> Vec<Tile> {
    let mut out = Vec::with_capacity(136);
    let per_suit = |c: &RedFives, s: Suit| match s {
        Suit::Man => c.m,
        Suit::Pin => c.p,
        Suit::Sou => c.s,
    };
    let copies = old_kind_copies(tiles);
    for k in TileKind::all().filter(|&k| copies[k.index()] > 0) {
        let (red, rainbow, pocchi) = match (k.suit(), k.num()) {
            (Some(s), Some(5)) if !(tiles.manzu == Manzu::OnesSevensFiBa && s == Suit::Man) => {
                (per_suit(&tiles.red_fives, s), 0, 0)
            }
            (Some(s), Some(7)) => (
                per_suit(&tiles.red_sevens, s),
                per_suit(&tiles.rainbow_sevens, s),
                0,
            ),
            (None, _) if k.index() == 31 => (0, 0, tiles.pocchi),
            _ => (0, 0, 0),
        };
        for i in 0..copies[k.index()] {
            let v = if tiles.manzu == Manzu::OnesSevensFiBa && matches!(k.index(), 2 | 4) {
                Tile::nuki(k).variant()
            } else if i < red {
                Variant::Red
            } else if i < red + rainbow {
                Variant::Rainbow
            } else if i < red + rainbow + pocchi {
                Variant::Pocchi
            } else {
                Variant::Plain
            };
            out.push(Tile::with_variant(k, v).unwrap());
        }
    }
    out
}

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

/// プリセットに、印の数・枚数を変えたもの（印の数が枚数より多い形も：前の作りは枚数で打ち切る）
fn variants() -> Vec<(String, TileRules)> {
    let mut out = Vec::new();
    for name in PRESETS {
        let base = presets::by_name(name).unwrap();
        out.push((name.to_string(), base.tiles.clone()));
        for (i, (red5, red7, rainbow, pocchi)) in
            [(0, 0, 0, 0), (1, 2, 1, 1), (4, 4, 0, 4), (3, 3, 3, 2)]
                .into_iter()
                .enumerate()
        {
            let mut t = base.tiles.clone();
            t.red_fives = RedFives {
                m: red5,
                p: red5,
                s: red5,
            };
            t.red_sevens = RedFives {
                m: red7,
                p: red7,
                s: red7,
            };
            t.rainbow_sevens = RedFives {
                m: rainbow,
                p: rainbow,
                s: rainbow,
            };
            t.pocchi = pocchi;
            out.push((format!("{name} marks#{i}"), t));
        }
        let mut t = base.tiles.clone();
        for (k, c) in [("1p", 3u8), ("5p", 1), ("7s", 2), ("3p", 0), ("P", 1)] {
            t.copies.insert(k.into(), c);
        }
        out.push((format!("{name} copies"), t));
    }
    out
}

#[test]
fn the_tile_table_makes_the_same_tiles_as_before() {
    let vs = variants();
    for (name, t) in &vs {
        assert_eq!(kind_copies(t), old_kind_copies(t), "{name}: kind counts");
        assert_eq!(
            tile_multiset(t),
            old_tile_multiset(t),
            "{name}: tiles in order"
        );
        let table = TileTable::of(t);
        assert_eq!(table.tiles(), old_tile_multiset(t), "{name}: table tiles");
        for k in TileKind::all() {
            let by_variant: u8 = Variant::ALL.iter().map(|&v| table.count(k, v)).sum();
            assert_eq!(by_variant, old_kind_copies(t)[k.index()], "{name}: {k}");
            for v in [Variant::Silver, Variant::Gold] {
                assert_eq!(table.count(k, v), 0, "{name}: no {v:?} yet");
            }
        }
    }
    assert_eq!(vs.len(), PRESETS.len() * 6);
}

/// 今のルールの牌山の作り（牌山の sha は golden.rs も見ている）：全部のプリセットで、配牌・ツモ山が前と同じ並び
#[test]
fn the_walls_of_every_preset_are_the_same_tiles() {
    for name in PRESETS {
        let r: Rules = presets::by_name(name).unwrap();
        assert_eq!(
            tile_multiset(&r.tiles),
            old_tile_multiset(&r.tiles),
            "{name}"
        );
    }
}

#[test]
fn the_old_marks_keep_their_order_and_silver_and_gold_are_not_tiles_yet() {
    let order = [
        Variant::Red,
        Variant::Rainbow,
        Variant::Pocchi,
        Variant::Fi,
        Variant::Ba,
        Variant::Plain,
    ];
    assert!(order.windows(2).all(|w| w[0] < w[1]));
    assert_eq!(Variant::ALL.len(), mj_core::tile::NUM_VARIANTS);
    for (i, v) in Variant::ALL.iter().enumerate() {
        assert_eq!(v.index(), i);
    }
    assert!(Variant::ALL.windows(2).all(|w| w[0] < w[1]));
    for k in TileKind::all() {
        assert!(Tile::with_variant(k, Variant::Silver).is_none());
        assert!(Tile::with_variant(k, Variant::Gold).is_none());
    }
}
