//! 牌の表（CUSTOM_TILES_PLAN §2.2、段 2 の T1）：種類 × 印ごとの、牌山の枚数。
//!
//! エンジンの中で牌の枚数を読む所（[`crate::wall::kind_copies`]・[`crate::wall::tile_multiset`]）は、ここだけを読む。
//! T1 は作り替えだけで、今のルールのキー（`tiles.manzu`・`tiles.copies`・`tiles.red_fives`・`red_sevens`・
//! `rainbow_sevens`・`pocchi`）から前と同じ枚数を作る（今の 4 つの基本の牌山・配牌の並びは同じ。テストは
//! `crates/mj-core/tests/tile_table_same.rs`）。新しいキー `tiles.set`（牌の設定）から作る道と、効果を効き所ごとに引く問い合わせは T4。

use crate::effect::{Position, Site, amount, info_of};
use crate::rules::{Manzu, RedFives, TileRules};
use crate::tile::{KindCounts, NUM_KINDS, NUM_VARIANTS, Suit, Tile, TileKind, Variant};

/// 牌（種類, 印）ごとの効果（番号, 数）の並び
type EffectRows = Vec<((TileKind, Variant), Vec<(u16, u32)>)>;

/// 種類 × 印ごとの、牌山の枚数と効果
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TileTable {
    count: [[u8; NUM_VARIANTS]; NUM_KINDS],
    /// (種類, 印) → 効果（番号, 数）。牌の設定 `tiles.set` の卓だけ（今のキーの卓は空で、効果は今のコードの道が読む）
    effects: EffectRows,
    /// 牌の設定 `tiles.set` から作った表か
    from_set: bool,
}

/// 効き所の問い合わせの 1 つの当たり（[`TileTable::site_hits`]）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SiteHit {
    /// 効果の番号
    pub id: u16,
    /// 効いた牌
    pub tile: Tile,
    /// その牌の量（[`crate::effect::Amount`] で決めた 1 枚あたりの量）
    pub amount: u32,
}

impl TileTable {
    /// ルールの牌の決まりから作る：牌の設定 `tiles.set` があればそれだけから（T4）、なければ今の牌のキーから
    pub fn of(tiles: &TileRules) -> Self {
        if tiles.set.is_empty() {
            Self::of_keys(tiles)
        } else {
            Self::of_set(tiles)
        }
    }

    /// 牌の設定 `tiles.set` から（段 2 の T4、CUSTOM_TILES_PLAN §2.3）。書いていない種類・色は 0 枚。
    /// 確かめ（種類・色・枚数・効果）は `Rules::validate` がする。ここは validate を通った表を前にして、読めない行を飛ばす
    fn of_set(tiles: &TileRules) -> Self {
        let mut count = [[0u8; NUM_VARIANTS]; NUM_KINDS];
        let mut effects = Vec::new();
        for r in &tiles.set {
            let Some(k) = r.kind() else { continue };
            let v = r.color.variant();
            count[k.index()][v.index()] = count[k.index()][v.index()].saturating_add(r.count);
            if !r.effects.is_empty() {
                effects.push(((k, v), r.effects.clone()));
            }
        }
        TileTable {
            count,
            effects,
            from_set: true,
        }
    }

    /// 牌の設定の卓か（効果を表から読む卓）
    pub fn is_set(&self) -> bool {
        self.from_set
    }

    /// 牌 `t` の効果（番号, 数）。今のキーの卓と、効果のない牌は空
    pub fn effects_of(&self, t: Tile) -> &[(u16, u32)] {
        self.effects
            .iter()
            .find(|(kv, _)| *kv == (t.kind(), t.variant()))
            .map_or(&[], |(_, e)| e.as_slice())
    }

    /// 効き所 `site` の問い合わせ（Q-フィーバー-2 の答え。エンジンが効果を読むのはここだけ）：`tiles` の牌 1 枚ずつ、
    /// その牌の効果のうち `site` に効くものを、番号表の行の量の決め方で数えて返す（並びは牌の並び、同じ牌では効果の並び）
    pub fn site_hits(&self, site: Site, tiles: &[Tile], pos: &Position) -> Vec<SiteHit> {
        let mut out = Vec::new();
        if self.effects.is_empty() {
            return out;
        }
        for &t in tiles {
            for &(id, value) in self.effects_of(t) {
                let Some(info) = info_of(id) else { continue };
                for &(s, a) in info.sites {
                    if s == site {
                        out.push(SiteHit {
                            id,
                            tile: t,
                            amount: amount(a, value, pos),
                        });
                    }
                }
            }
        }
        out
    }

    /// 効き所 `site` の量の和
    pub fn site_sum(&self, site: Site, tiles: &[Tile], pos: &Position) -> u32 {
        self.site_hits(site, tiles, pos)
            .iter()
            .map(|h| h.amount)
            .sum()
    }

    /// 今のルールの牌のキーから作る（T1。前の `tile_multiset` と同じ割り当て：種類ごとに、赤 → 虹 → 白ポッチ → ふつうの順に、
    /// キーの枚数だけ印を付ける。フィ萬・バ萬の卓の 3m・5m の枠は全部フィ萬・バ萬）
    fn of_keys(tiles: &TileRules) -> Self {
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
        TileTable {
            count,
            effects: Vec::new(),
            from_set: false,
        }
    }

    /// 種類 `k` の、印 `v` の牌の枚数
    pub fn count(&self, k: TileKind, v: Variant) -> u8 {
        self.count[k.index()][v.index()]
    }

    /// 抜ける牌の表（段 2 の T4e、CUSTOM_TILES_PLAN §5.5 の 1）：効果 4・5（効き所 [`Site::Nuki`]）の付いた (種類, 印)。
    /// 牌の設定の卓でなければ、または抜ける牌が 1 つもなければ None
    pub fn nuki_table(&self) -> Option<NukiTable> {
        if !self.from_set {
            return None;
        }
        let has = |e: &[(u16, u32)], site: Site| {
            e.iter().any(|&(id, _)| {
                info_of(id).is_some_and(|i| i.sites.iter().any(|&(s, _)| s == site))
            })
        };
        let mut n = NukiTable {
            nuki: [0; NUM_KINDS],
            dead: [0; NUM_KINDS],
            kinds: 0,
            uniform_dead: 0,
            partial_dead: 0,
        };
        for ((k, v), e) in &self.effects {
            if self.count(*k, *v) == 0 || !has(e, Site::Nuki) {
                continue;
            }
            n.nuki[k.index()] |= 1 << v.index();
            n.kinds |= 1 << k.index();
            if has(e, Site::Unusable) {
                n.dead[k.index()] |= 1 << v.index();
            }
        }
        if n.kinds == 0 {
            return None;
        }
        for k in TileKind::all() {
            let i = k.index();
            if n.dead[i] == 0 {
                continue;
            }
            // 山にある色の全部が効果 5 なら種類ごと（今の `tiles.dead` と同じ道）、一部の色だけなら Q34 の別の道
            let present = Variant::ALL
                .iter()
                .filter(|v| self.count(k, **v) > 0)
                .fold(0u8, |m, v| m | 1 << v.index());
            if present & !n.dead[i] == 0 {
                n.uniform_dead |= 1 << i;
            } else {
                n.partial_dead |= 1 << i;
            }
        }
        Some(n)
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
                let t = Tile::colored(k, v).filter(|_| self.count(k, v) > 0);
                for _ in 0..self.count(k, v) {
                    out.push(t.expect("variant allowed by rules validation"));
                }
            }
        }
        out
    }
}

/// 牌の設定の卓の、抜ける牌の表（[`TileTable::nuki_table`]。段 2 の T4e）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NukiTable {
    /// 種類ごとの、抜ける印（[`Variant::index`] のビット。効果 4 か 5）
    pub nuki: [u8; NUM_KINDS],
    /// 種類ごとの、和了の形に使えない印（効果 5）
    pub dead: [u8; NUM_KINDS],
    /// 抜ける牌のある種類（ビット）
    pub kinds: u64,
    /// 山にある色の全部が効果 5 の種類（ビット。和了の形の [`crate::agari::Forms`] の `dead` に入る）
    pub uniform_dead: u64,
    /// 一部の色だけが効果 5 の種類（ビット。Q34 の答えの別の道：その色の牌を手に持つ間は和了の形にならない）
    pub partial_dead: u64,
}

impl NukiTable {
    /// 牌 `t` を抜けるか
    pub fn is_nuki(&self, t: Tile) -> bool {
        self.nuki[t.kind().index()] >> t.variant().index() & 1 == 1
    }

    /// 牌 `t` が、一部の色だけが効果 5 の種類の、効果 5 の牌か（Q34 の別の道で見る牌）
    pub fn is_partial_dead(&self, t: Tile) -> bool {
        self.partial_dead >> t.kind().index() & 1 == 1
            && self.dead[t.kind().index()] >> t.variant().index() & 1 == 1
    }
}

/// 種類ごとの枚数：`tiles.manzu` で決まる枚数（[`crate::wall::copies_of`]）を `tiles.copies` で置き替えたもの
fn kind_counts(tiles: &TileRules) -> KindCounts {
    let mut out = [0u8; NUM_KINDS];
    for k in TileKind::all() {
        out[k.index()] = crate::wall::copies_of(tiles.manzu, k);
    }
    for (name, &c) in &tiles.copies {
        // 今の牌のキーで作れる表記だけ（牌の設定の色の表記は前と同じく読まない。段 2 の T4）
        if let Ok(t) = name.parse::<Tile>()
            && Tile::with_variant(t.kind(), t.variant()).is_some()
        {
            out[t.kind().index()] = c;
        }
    }
    out
}

/// テストの中だけの仮の効果番号（[`crate::effect::TEST_EFFECTS`]）を、すでにある効き所に付けたら、番号表の 1 行だけで効く
/// （エンジンのコードは効果の名前・番号で分かれていない。Q-フィーバー-2 の答え）
#[cfg(test)]
mod test_effects {
    use crate::effect::{Position, Site};
    use crate::rules::{KitaMode, Manzu, RedFives, TileColor, TileSetRow, presets};
    use crate::score::{ChipTiles, hora_chips_with};
    use crate::tile::Tile;
    use crate::tile_table::TileTable;
    use crate::yaku::{Limit, WinResult, Yaku, YakuItem};

    fn rules_with(effects: &[(u16, u32)]) -> crate::rules::Rules {
        let mut r = presets::tenhou_sanma();
        r.tiles.manzu = Manzu::All;
        r.tiles.red_fives = RedFives { m: 0, p: 0, s: 0 };
        r.kita.mode = KitaMode::None;
        r.chips.enabled = true;
        for k in [
            "1m", "9m", "1p", "2p", "3p", "4p", "5p", "6p", "7p", "8p", "9p", "1s", "2s", "3s",
            "4s", "5s", "6s", "7s", "8s", "9s", "E", "S", "W", "N", "P", "F", "C",
        ] {
            let gold = u8::from(k == "5p");
            r.tiles.set.push(TileSetRow {
                tile: k.into(),
                color: TileColor::Plain,
                count: 4 - gold,
                effects: Vec::new(),
            });
        }
        r.tiles.set.push(TileSetRow {
            tile: "5p".into(),
            color: TileColor::Gold,
            count: 1,
            effects: effects.to_vec(),
        });
        r
    }

    #[test]
    fn a_test_only_effect_on_an_existing_site_works_by_its_table_row_alone() {
        // 900：祝儀を足す（1 枚あたり行の数）、901：翻を足す（1 枚あたり 1）
        let rules = rules_with(&[(900, 4), (901, 0)]);
        assert!(rules.validate().is_ok(), "{:?}", rules.validate());
        let table = TileTable::of(&rules.tiles);
        let gold: Tile = "5pg".parse().unwrap();
        let pos = Position::default();
        assert_eq!(table.site_sum(Site::Han, &[gold], &pos), 1);
        assert_eq!(table.site_sum(Site::ChipsAdd, &[gold], &pos), 4);
        let r = WinResult {
            yaku: vec![YakuItem {
                yaku: Yaku::YakuhaiChun,
                han: 1,
                yakuman: 0,
            }],
            han: 1,
            fu: 30,
            yakuman: 0,
            kazoe: false,
            base: 240,
            limit: Limit::None,
        };
        let ct = ChipTiles {
            table: &table,
            tiles: &[gold],
            pos,
        };
        let (d, items) = hora_chips_with(&rules, 3, 1, Some(2), &r, true, Some(&ct));
        assert_eq!(d, vec![0, 4, -4]);
        assert_eq!(items.len(), 1);
        assert_eq!((items[0].kind, items[0].count), ("test_tile", 4));
        // 番号表にない番号は、テストの中でも断る
        assert!(rules_with(&[(902, 0)]).validate().is_err());
    }
}
