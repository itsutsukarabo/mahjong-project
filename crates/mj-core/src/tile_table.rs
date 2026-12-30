//! 牌の表（CUSTOM_TILES_PLAN §2.2、段 2 の T1）：種類 × 印ごとの、牌山の枚数。
//!
//! エンジンの中で牌の枚数を読む所（[`crate::wall::kind_copies`]・[`crate::wall::tile_multiset`]）は、ここだけを読む。
//! T1 は作り替えだけで、今のルールのキー（`tiles.manzu`・`tiles.copies`・`tiles.red_fives`・`red_sevens`・
//! `rainbow_sevens`・`pocchi`）から前と同じ枚数を作る（今の 4 つの基本の牌山・配牌の並びは同じ。テストは
//! `crates/mj-core/tests/tile_table_same.rs`）。新しいキー `tiles.set` から作る道は T4。

use crate::rules::{Manzu, RedFives, TileRules};
use crate::tile::{KindCounts, NUM_KINDS, NUM_VARIANTS, Suit, Tile, TileKind, Variant};

/// 種類 × 印ごとの、牌山の枚数
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TileTable {
    count: [[u8; NUM_VARIANTS]; NUM_KINDS],
}

impl TileTable {
    /// 今のルールの牌のキーから作る（T1。前の `tile_multiset` と同じ割り当て：種類ごとに、赤 → 虹 → 白ポッチ → ふつうの順に、
    /// キーの枚数だけ印を付ける。フィ萬・バ萬の卓の 3m・5m の枠は全部フィ萬・バ萬）
    pub fn of(tiles: &TileRules) -> Self {
        let per_suit = |c: &RedFives, s: Suit| match s {
            Suit::Man => c.m,
            Suit::Pin => c.p,
            Suit::Sou => c.s,
        };
        let fi_ba = tiles.manzu == Manzu::OnesSevensFiBa;
        let mut count = [[0u8; NUM_VARIANTS]; NUM_KINDS];
        for (k, &n) in TileKind::all().zip(kind_counts(tiles).iter()) {
            let row = &mut count[k.index()];
            if n == 0 {
                continue;
            }
            if fi_ba && matches!(k.index(), 2 | 4) {
                // フィ萬・バ萬（3m・5m の枠。表記 `Fm`・`Bm`）
                row[Tile::nuki(k).variant().index()] = n;
                continue;
            }
            let marks: [(Variant, u8); 3] = match (k.suit(), k.num()) {
                (Some(s), Some(5)) if !(fi_ba && s == Suit::Man) => [
                    (Variant::Red, per_suit(&tiles.red_fives, s)),
                    (Variant::Rainbow, 0),
                    (Variant::Pocchi, 0),
                ],
                (Some(s), Some(7)) => [
                    (Variant::Red, per_suit(&tiles.red_sevens, s)),
                    (Variant::Rainbow, per_suit(&tiles.rainbow_sevens, s)),
                    (Variant::Pocchi, 0),
                ],
                (None, _) if k.index() == 31 => [
                    (Variant::Red, 0),
                    (Variant::Rainbow, 0),
                    (Variant::Pocchi, tiles.pocchi),
                ],
                _ => [
                    (Variant::Red, 0),
                    (Variant::Rainbow, 0),
                    (Variant::Pocchi, 0),
                ],
            };
            let mut left = n;
            for (v, want) in marks {
                let c = want.min(left);
                row[v.index()] = c;
                left -= c;
            }
            row[Variant::Plain.index()] = left;
        }
        TileTable { count }
    }

    /// 種類 `k` の、印 `v` の牌の枚数
    pub fn count(&self, k: TileKind, v: Variant) -> u8 {
        self.count[k.index()][v.index()]
    }

    /// 種類ごとの牌の枚数（印の合計）
    pub fn kind_counts(&self) -> KindCounts {
        std::array::from_fn(|k| self.count[k].iter().sum())
    }

    /// 牌の多重集合を正規順（種類の昇順、同じ種類では印の並び順 [`Variant::ALL`]）で
    pub fn tiles(&self) -> Vec<Tile> {
        let mut out = Vec::with_capacity(136);
        for k in TileKind::all() {
            for v in Variant::ALL {
                let t = Tile::with_variant(k, v).filter(|_| self.count(k, v) > 0);
                for _ in 0..self.count(k, v) {
                    out.push(t.expect("variant allowed by rules validation"));
                }
            }
        }
        out
    }
}

/// 種類ごとの枚数：`tiles.manzu` で決まる枚数（[`crate::wall::copies_of`]）を `tiles.copies` で置き替えたもの
fn kind_counts(tiles: &TileRules) -> KindCounts {
    let mut out = [0u8; NUM_KINDS];
    for k in TileKind::all() {
        out[k.index()] = crate::wall::copies_of(tiles.manzu, k);
    }
    for (name, &c) in &tiles.copies {
        if let Ok(t) = name.parse::<Tile>() {
            out[t.kind().index()] = c;
        }
    }
    out
}
