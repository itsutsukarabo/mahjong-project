//! 牌の集合と牌山の生成。
//!
//! 出力は牌譜の正規化した形（`docs/spec/LOG_FORMAT.md` §4「牌山」）：
//! 配牌（席ごとに整列）、ツモ山 `pile`（先頭からツモ、末尾から嶺上）、ドラ表示牌、裏ドラ表示牌。
//!
//! RNG `chacha8-v1` の定義：
//! - 鍵 32 バイト = `b"mjwallv1"` ‖ game_seed (u64 LE) ‖ kyoku_idx (u64 LE) ‖ 0 × 8
//! - `rand_chacha::ChaCha8Rng::from_seed(鍵)`（rand_chacha =0.9.0 に固定）
//! - 正規順（[`tile_multiset`]）の牌を Fisher–Yates（末尾から、[`uniform_below`] で一様に選ぶ）で並べ替える
//! - 並べ替えた列の先頭から 13 枚ずつ席 0, 1, … の配牌、続いてドラ表示 `slots` 枚、裏 `slots` 枚、残りがツモ山
//!
//! 牌譜は牌山そのものを持つので、再生にこの定義は要らない。定義を変えるときは rng 名の版を上げる。

use crate::rules::{Manzu, Rules, TileRules, WallLayout};
use crate::tile::{Suit, Tile, TileKind, Variant};
use rand_chacha::ChaCha8Rng;
use rand_core::{RngCore, SeedableRng};

pub const RNG_NAME: &str = "chacha8-v1";
pub const HAND_SIZE: usize = 13;

/// 牌山の生成に要るルールの部分。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WallSpec {
    pub num_players: u8,
    pub tiles: TileRules,
    pub dora_indicator_slots: u8,
    /// 段 F1-1b（2026-12-12）：山の形（`wall.layout`）と、`fixed_rinshan` の嶺上牌の枚数（`wall.rinshan_tiles`）
    pub layout: WallLayout,
    pub rinshan_tiles: u8,
}

impl WallSpec {
    /// ルールから（外のクレートは欄を並べずにこれを使う）
    pub fn of(rules: &Rules) -> Self {
        WallSpec {
            num_players: rules.table.num_players,
            tiles: rules.tiles.clone(),
            dora_indicator_slots: rules.wall.dora_indicator_slots,
            layout: rules.wall.layout,
            rinshan_tiles: rules.wall.rinshan_tiles,
        }
    }
}

/// フィ萬・バ萬のある卓か。今のキーの卓は `tiles.manzu = "ones_sevens_fi_ba"`、牌の設定 `tiles.set` の卓は、表にフィ萬・バ萬の行が
/// あること（牌の設定の卓では萬子の値を読まず、牌は表だけで決める。Q-フィーバー-27 の答え b、オーナー 2027-01-02）
pub fn has_fi_ba(tiles: &TileRules) -> bool {
    if tiles.set.is_empty() {
        return tiles.manzu == Manzu::OnesSevensFiBa;
    }
    tiles.set.iter().any(|r| {
        r.count > 0
            && matches!(
                r.color,
                crate::rules::TileColor::Fi | crate::rules::TileColor::Ba
            )
    })
}

/// その種類の牌がこのルールで使われるか。
pub fn kind_in_use(manzu: Manzu, k: TileKind) -> bool {
    match (manzu, k.suit(), k.num()) {
        (Manzu::TerminalsOnly, Some(Suit::Man), Some(n)) => n == 1 || n == 9,
        // 段 F1-1a：1m・フィ萬（3m の枠）・バ萬（5m の枠）・7m
        (Manzu::OnesSevensFiBa, Some(Suit::Man), Some(n)) => matches!(n, 1 | 3 | 5 | 7),
        _ => true,
    }
}

/// 種類ごとの牌の枚数（牌山の枚数。ルールの牌の決まり：`tiles.manzu` で決まる枚数を `tiles.copies` で置き替えたもの）。
/// mj-core の中で種類ごとの枚数を使う所は、全部これを通す（1 種類 4 枚と決め打ちしない。オーナー 2026-12-20）。
/// 中身は牌の表（[`crate::tile_table::TileTable`]、段 2 の T1）の種類ごとの合計
pub fn kind_copies(tiles: &TileRules) -> crate::tile::KindCounts {
    crate::tile_table::TileTable::of(tiles).kind_counts()
}

/// 受け入れ・良い形の数え方を、版 2 のための凍結の数え方（4 − 見えた枚数、[`crate::kyoku::SeatView::unseen_v2_frozen`]）にするルールか。
/// 凍結にするのは「`tiles.copies` の上書きと牌の設定 `tiles.set` がなく、広い卓でもない」時だけ。広い卓は、赤 7・虹 7・白ポッチの牌を使うか、
/// 北以外の抜きドラがある卓（mj-features の `is_wide` と同じ中身。ずれないことは mj-features のテストで確かめる）。
/// ルールの名前では分けない。エンジン（`Kyoku::seat_view`）と観測（mj-features の `view_of`）の両方がこれで決める
/// （フィーバー三麻は正しい数え方にする。オーナー 2026-12-21）
pub fn shape_counts_frozen(rules: &Rules) -> bool {
    const NORTH: usize = 30;
    let nuki = rules.kita.mode == crate::rules::KitaMode::Nukidora
        && rules.kita.tiles.iter().any(|t| t.kind().index() != NORTH);
    let new_tile = |t: &Tile| match t.variant() {
        Variant::Red | Variant::Rainbow => t.kind().suit().is_some() && t.kind().num() == Some(7),
        Variant::Pocchi => true,
        _ => false,
    };
    // 牌の設定 `tiles.set` の卓（段 2 の T4）も凍結にしない（CUSTOM_TILES_PLAN §10 の 3）
    rules.tiles.set.is_empty()
        && rules.tiles.copies.is_empty()
        && !nuki
        && !tile_multiset(&rules.tiles).iter().any(new_tile)
}

/// その種類の牌の枚数を、`tiles.manzu` だけから（ふつうは 4。フィ萬・バ萬は 2）。`tiles.copies` の上書きを見ないので、
/// mj-core の中では使わない（[`kind_copies`] を使う）。外のクレートのために残す
pub fn copies_of(manzu: Manzu, k: TileKind) -> u8 {
    match (manzu, k.suit(), k.num()) {
        (Manzu::OnesSevensFiBa, Some(Suit::Man), Some(3 | 5)) => 2,
        _ if kind_in_use(manzu, k) => 4,
        _ => 0,
    }
}

/// 使う牌の多重集合を正規順（種類の昇順、同じ種類では 赤 → 虹 → 白ポッチ → ふつう）で返す。
/// 中身は牌の表（[`crate::tile_table::TileTable`]、段 2 の T1）
pub fn tile_multiset(tiles: &TileRules) -> Vec<Tile> {
    crate::tile_table::TileTable::of(tiles).tiles()
}

/// ドラ表示牌からドラの種類（1 つ。フィ萬・バ萬の表示だけ 2 つ：段 F1-1a、どちらが表示でも両方がドラ）
pub fn dora_kinds_from_indicator(manzu: Manzu, indicator: TileKind) -> Vec<TileKind> {
    if manzu == Manzu::OnesSevensFiBa {
        let man = |n: u8| TileKind::number(Suit::Man, n);
        match (indicator.suit(), indicator.num()) {
            (Some(Suit::Man), Some(1)) => return vec![man(7)],
            (Some(Suit::Man), Some(7)) => return vec![man(1)],
            (Some(Suit::Man), Some(3 | 5)) => return vec![man(3), man(5)],
            _ => {}
        }
    }
    vec![dora_from_indicator(manzu, indicator)]
}

/// ルールのドラ表示牌の次（段 2 の T4、Q-フィーバー-3 の答え c）：牌の設定 `tiles.set` の卓だけ、輪を牌の表の「枚数 > 0」の種類で進める
/// （輪の中に枚数のある種類が表示の牌しかなければ、表示の牌そのもの）。今のキーの卓は [`dora_kinds_from_indicator`] のまま
/// （`tiles.copies` の卓も今のまま）。フィーバー三麻の萬子（`ones_sevens_fi_ba`）の決まった行き先は、牌の設定の卓でも同じ
pub fn dora_kinds_for(rules: &crate::rules::Rules, indicator: TileKind) -> Vec<TileKind> {
    let manzu = rules.tiles.manzu;
    if rules.tiles.set.is_empty() {
        return dora_kinds_from_indicator(manzu, indicator);
    }
    // 牌の設定の卓のフィ萬・バ萬は、萬子の値ではなく表にあるかで決める（Q-フィーバー-27 の答え b）
    if has_fi_ba(&rules.tiles) && indicator.suit() == Some(Suit::Man) {
        return dora_kinds_from_indicator(Manzu::OnesSevensFiBa, indicator);
    }
    let copies = kind_copies(&rules.tiles);
    let (start, len) = match indicator.index() {
        0..=26 => (indicator.index() / 9 * 9, 9),
        27..=30 => (27, 4),
        _ => (31, 3),
    };
    let mut i = indicator.index();
    loop {
        i = start + (i - start + 1) % len;
        if copies[i] > 0 || i == indicator.index() {
            return vec![TileKind::new(i as u8).expect("in range")];
        }
    }
}

/// ドラ表示牌からドラを求める（使われている種類の中で回る。三麻の 1m→9m→1m）。
pub fn dora_from_indicator(manzu: Manzu, indicator: TileKind) -> TileKind {
    let (start, len) = match indicator.index() {
        0..=26 => (indicator.index() / 9 * 9, 9),
        27..=30 => (27, 4),
        _ => (31, 3),
    };
    let mut i = indicator.index();
    loop {
        i = start + (i - start + 1) % len;
        let k = TileKind::new(i as u8).expect("in range");
        if kind_in_use(manzu, k) {
            return k;
        }
    }
}

/// 牌山。外のクレートは [`Wall::new`] で作る（`#[non_exhaustive]`：欄が増えても外が壊れない。2026-12-11、FEVER_RULES_PLAN §9.3 の C1）
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct Wall {
    pub haipai: Vec<Vec<Tile>>,
    pub pile: Vec<Tile>,
    pub dora_indicators: Vec<Tile>,
    pub ura_indicators: Vec<Tile>,
    /// 段 F1-1b（2026-12-12）：`wall.layout = "fixed_rinshan"` の嶺上牌（引く順。ツモ山の外の別の列）。今の形（`dead_wall_constant`）では空
    pub rinshan: Vec<Tile>,
}

impl Wall {
    /// 配牌・ツモ山（引く順）・ドラ表示牌・裏ドラ表示牌から（嶺上牌の別の列は空。入れるときは [`Wall::with_rinshan`]）
    pub fn new(
        haipai: Vec<Vec<Tile>>,
        pile: Vec<Tile>,
        dora_indicators: Vec<Tile>,
        ura_indicators: Vec<Tile>,
    ) -> Self {
        Wall {
            haipai,
            pile,
            dora_indicators,
            ura_indicators,
            rinshan: Vec::new(),
        }
    }

    /// 嶺上牌の別の列（`fixed_rinshan`、引く順）を入れる
    pub fn with_rinshan(mut self, rinshan: Vec<Tile>) -> Self {
        self.rinshan = rinshan;
        self
    }

    /// すべての牌（配牌・ツモ山・表示牌・嶺上牌の別の列）。
    pub fn all_tiles(&self) -> impl Iterator<Item = &Tile> {
        self.haipai
            .iter()
            .flatten()
            .chain(&self.pile)
            .chain(&self.dora_indicators)
            .chain(&self.ura_indicators)
            .chain(&self.rinshan)
    }
}

fn rng_for(game_seed: u64, kyoku_idx: u64) -> ChaCha8Rng {
    let mut key = [0u8; 32];
    key[..8].copy_from_slice(b"mjwallv1");
    key[8..16].copy_from_slice(&game_seed.to_le_bytes());
    key[16..24].copy_from_slice(&kyoku_idx.to_le_bytes());
    ChaCha8Rng::from_seed(key)
}

/// `0..bound` から一様に1つ選ぶ（剰余の偏りを棄却で除く）。
pub fn uniform_below(rng: &mut (impl RngCore + ?Sized), bound: u32) -> u32 {
    assert!(bound > 0);
    let reject_below = bound.wrapping_neg() % bound; // (2^32 - bound) mod bound
    loop {
        let r = rng.next_u32();
        if r >= reject_below {
            return r % bound;
        }
    }
}

/// 牌の集合を `chacha8-v1` で並べ替えた列（山の切り方の前。今の形と `fixed_rinshan` で同じ）
pub fn shuffled_tiles(spec: &WallSpec, game_seed: u64, kyoku_idx: u64) -> Vec<Tile> {
    let mut tiles = tile_multiset(&spec.tiles);
    let mut rng = rng_for(game_seed, kyoku_idx);
    for i in (1..tiles.len()).rev() {
        let j = uniform_below(&mut rng, (i + 1) as u32) as usize;
        tiles.swap(i, j);
    }
    tiles
}

/// 牌山を作る。今の形（`dead_wall_constant`）は「配牌 → ドラ表示 `slots` → 裏 `slots` → 残りがツモ山」、
/// `fixed_rinshan` は [`crate::wall_layout::cut_fixed_rinshan`]（配牌 → ドラ表示 1 → 裏 1 → 嶺上 → 残りがツモ山）。並べ替えはどちらも同じ
pub fn generate_wall(spec: &WallSpec, game_seed: u64, kyoku_idx: u64) -> Wall {
    let tiles = shuffled_tiles(spec, game_seed, kyoku_idx);
    if spec.layout == WallLayout::FixedRinshan {
        let c = crate::wall_layout::cut_fixed_rinshan(
            tiles,
            spec.num_players,
            usize::from(spec.rinshan_tiles),
        );
        return Wall::new(c.haipai, c.pile, c.dora_indicators, c.ura_indicators)
            .with_rinshan(c.rinshan);
    }
    let n = usize::from(spec.num_players);
    let slots = usize::from(spec.dora_indicator_slots);
    let mut rest = tiles.into_iter();
    let haipai = (0..n)
        .map(|_| {
            let mut h: Vec<Tile> = rest.by_ref().take(HAND_SIZE).collect();
            h.sort();
            h
        })
        .collect();
    let dora_indicators = rest.by_ref().take(slots).collect();
    let ura_indicators = rest.by_ref().take(slots).collect();
    let pile = rest.collect();
    Wall::new(haipai, pile, dora_indicators, ura_indicators)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rules::RedFives;
    use crate::tile::kind_counts;

    fn sanma() -> WallSpec {
        WallSpec {
            num_players: 3,
            tiles: TileRules {
                manzu: Manzu::TerminalsOnly,
                red_fives: RedFives { m: 0, p: 1, s: 1 },
                red_sevens: RedFives::default(),
                rainbow_sevens: RedFives::default(),
                pocchi: 0,
                dead: Vec::new(),
                kokushi_only: Vec::new(),
                seven_as_nine: Vec::new(),
                copies: Default::default(),
                set: Vec::new(),
            },
            dora_indicator_slots: 5,
            layout: WallLayout::DeadWallConstant,
            rinshan_tiles: 0,
        }
    }

    fn yonma() -> WallSpec {
        WallSpec {
            num_players: 4,
            tiles: TileRules {
                manzu: Manzu::All,
                red_fives: RedFives { m: 1, p: 1, s: 1 },
                red_sevens: RedFives::default(),
                rainbow_sevens: RedFives::default(),
                pocchi: 0,
                dead: Vec::new(),
                kokushi_only: Vec::new(),
                seven_as_nine: Vec::new(),
                copies: Default::default(),
                set: Vec::new(),
            },
            dora_indicator_slots: 5,
            layout: WallLayout::DeadWallConstant,
            rinshan_tiles: 0,
        }
    }

    /// フィーバーの三麻の牌（段 F1-1a）：萬子 1m 4・フィ萬 2・バ萬 2・7m 4、7 は各色 赤 3・虹 1、白ポッチ 1
    fn fever() -> TileRules {
        TileRules {
            manzu: Manzu::OnesSevensFiBa,
            red_fives: RedFives { m: 0, p: 0, s: 0 },
            red_sevens: RedFives { m: 3, p: 3, s: 3 },
            rainbow_sevens: RedFives { m: 1, p: 1, s: 1 },
            pocchi: 1,
            dead: Vec::new(),
            kokushi_only: Vec::new(),
            seven_as_nine: Vec::new(),
            copies: Default::default(),
            set: Vec::new(),
        }
    }

    #[test]
    fn fever_multiset_has_112_tiles_and_no_plain_seven() {
        let t = tile_multiset(&fever());
        assert_eq!(t.len(), 112);
        let count = |s: &str| t.iter().filter(|x| x.to_string() == s).count();
        for suit in ["m", "p", "s"] {
            assert_eq!(count(&format!("7{suit}")), 0, "ふつうの 7{suit} は出ない");
            assert_eq!(count(&format!("7{suit}r")), 3);
            assert_eq!(count(&format!("7{suit}n")), 1);
        }
        assert_eq!(count("1m"), 4);
        assert_eq!(count("Fm"), 2, "フィ萬");
        assert_eq!(count("Bm"), 2, "バ萬");
        assert_eq!(count("3m") + count("5m"), 0, "ふつうの 3m・5m はない");
        for n in [2, 4, 6, 8, 9] {
            assert_eq!(count(&format!("{n}m")), 0);
        }
        assert_eq!(count("Pp"), 1);
        assert_eq!(count("P"), 3);
        assert!(
            t.iter().all(|x| !x.is_red()),
            "赤 5 はない（赤 7 は赤ドラではない）"
        );
        // 正規順に並んでいる
        let mut sorted = t.clone();
        sorted.sort();
        assert_eq!(sorted, t);
        // 牌山にしても同じ多重集合
        let spec = WallSpec {
            num_players: 3,
            tiles: fever(),
            dora_indicator_slots: 5,
            layout: WallLayout::DeadWallConstant,
            rinshan_tiles: 0,
        };
        let w = generate_wall(&spec, 7, 0);
        let mut all: Vec<Tile> = w.all_tiles().copied().collect();
        all.sort();
        assert_eq!(all, t);
    }

    #[test]
    fn seven_and_pocchi_counts_follow_rules() {
        // tiles.red_sevens.* ・ tiles.rainbow_sevens.* ・ tiles.pocchi：枚数を変えると牌の集合のその牌の枚数が変わる（四麻の萬子すべてで確かめる）
        for (r, rb, po) in [(0, 0, 0), (1, 2, 1), (3, 1, 4), (4, 0, 2)] {
            let tiles = TileRules {
                manzu: Manzu::All,
                red_fives: RedFives { m: 1, p: 1, s: 1 },
                red_sevens: RedFives { m: r, p: r, s: r },
                rainbow_sevens: RedFives {
                    m: rb,
                    p: rb,
                    s: rb,
                },
                pocchi: po,
                dead: Vec::new(),
                kokushi_only: Vec::new(),
                seven_as_nine: Vec::new(),
                copies: Default::default(),
                set: Vec::new(),
            };
            let set = tile_multiset(&tiles);
            assert_eq!(set.len(), 136);
            let count = |s: &str| set.iter().filter(|x| x.to_string() == s).count();
            for suit in ["m", "p", "s"] {
                assert_eq!(count(&format!("7{suit}r")), usize::from(r));
                assert_eq!(count(&format!("7{suit}n")), usize::from(rb));
                assert_eq!(count(&format!("7{suit}")), usize::from(4 - r - rb));
                assert_eq!(count(&format!("5{suit}r")), 1, "赤 5 は変わらない");
            }
            assert_eq!(count("Pp"), usize::from(po));
            assert_eq!(count("P"), usize::from(4 - po));
        }
    }

    /// 2026-12-11（C1）：作る関数は欄を並べて作ったものと同じ
    #[test]
    fn wall_new_is_the_same_as_the_struct() {
        let w = generate_wall(&sanma(), 3, 1);
        let v = Wall::new(
            w.haipai.clone(),
            w.pile.clone(),
            w.dora_indicators.clone(),
            w.ura_indicators.clone(),
        );
        assert_eq!(v, w);
        let s = crate::kyoku::KyokuSetup::new(1, 2, 3, 4, 2, vec![1, 2, 3], v.clone());
        assert_eq!(
            (
                s.bakaze,
                s.kyoku,
                s.honba,
                s.kyotaku,
                s.oya,
                s.scores.clone()
            ),
            (1, 2, 3, 4, 2, vec![1, 2, 3])
        );
        assert_eq!(s.wall, w);
    }

    #[test]
    fn fever_dora_rotation() {
        let k = |s: &str| s.parse::<Tile>().unwrap().kind();
        let m = Manzu::OnesSevensFiBa;
        assert_eq!(dora_kinds_from_indicator(m, k("1m")), vec![k("7m")]);
        assert_eq!(dora_kinds_from_indicator(m, k("7m")), vec![k("1m")]);
        assert_eq!(
            dora_kinds_from_indicator(m, k("Fm")),
            vec![k("Fm"), k("Bm")],
            "フィ萬の表示はフィ萬・バ萬"
        );
        assert_eq!(
            dora_kinds_from_indicator(m, k("Bm")),
            vec![k("Fm"), k("Bm")],
            "バ萬の表示はフィ萬・バ萬"
        );
        assert_eq!(dora_kinds_from_indicator(m, k("9p")), vec![k("1p")]);
        assert_eq!(dora_kinds_from_indicator(m, k("C")), vec![k("P")]);
        // 今のルールは 1 つで、今までの関数と同じ
        for kk in TileKind::all().filter(|&x| kind_in_use(Manzu::TerminalsOnly, x)) {
            assert_eq!(
                dora_kinds_from_indicator(Manzu::TerminalsOnly, kk),
                vec![dora_from_indicator(Manzu::TerminalsOnly, kk)]
            );
        }
    }

    #[test]
    fn multiset_sizes() {
        assert_eq!(tile_multiset(&sanma().tiles).len(), 108);
        assert_eq!(tile_multiset(&yonma().tiles).len(), 136);
        let reds = tile_multiset(&sanma().tiles)
            .iter()
            .filter(|t| t.is_red())
            .count();
        assert_eq!(reds, 2);
    }

    #[test]
    fn wall_is_a_permutation_of_the_multiset() {
        for spec in [sanma(), yonma()] {
            for seed in 0..50 {
                let w = generate_wall(&spec, seed, seed % 7);
                let mut all: Vec<Tile> = w.all_tiles().copied().collect();
                all.sort();
                let mut want = tile_multiset(&spec.tiles);
                want.sort();
                assert_eq!(all, want);
                assert_eq!(w.haipai.len(), usize::from(spec.num_players));
                assert!(w.haipai.iter().all(|h| h.len() == HAND_SIZE));
                assert_eq!(w.dora_indicators.len(), 5);
                assert_eq!(w.ura_indicators.len(), 5);
            }
        }
        assert_eq!(generate_wall(&sanma(), 1, 0).pile.len(), 108 - 39 - 10);
        assert_eq!(generate_wall(&yonma(), 1, 0).pile.len(), 136 - 52 - 10);
    }

    #[test]
    fn deterministic_and_seed_sensitive() {
        let a = generate_wall(&sanma(), 42, 3);
        assert_eq!(a, generate_wall(&sanma(), 42, 3));
        assert_ne!(a, generate_wall(&sanma(), 42, 4));
        assert_ne!(a, generate_wall(&sanma(), 43, 3));
    }

    #[test]
    fn shuffle_is_roughly_uniform() {
        // 1m（正規順の先頭4枚）が配牌の席0に入る回数：期待値 4*13/108*N
        let n = 20_000u64;
        let hits: u64 = (0..n)
            .map(|s| {
                let w = generate_wall(&sanma(), s, 0);
                u64::from(kind_counts(&w.haipai[0])[0])
            })
            .sum();
        let expect = (n as f64) * 4.0 * 13.0 / 108.0;
        assert!(
            (hits as f64 - expect).abs() < expect * 0.05,
            "{hits} vs {expect}"
        );
    }

    #[test]
    fn red_five_counts_follow_rules() {
        // tiles.red_fives.{m,p,s}：枚数を変えると牌の集合の赤の枚数が変わる
        for (m, p, s) in [(0, 0, 0), (1, 2, 3), (4, 0, 1)] {
            let tiles = TileRules {
                manzu: Manzu::All,
                red_fives: RedFives { m, p, s },
                red_sevens: RedFives::default(),
                rainbow_sevens: RedFives::default(),
                pocchi: 0,
                dead: Vec::new(),
                kokushi_only: Vec::new(),
                seven_as_nine: Vec::new(),
                copies: Default::default(),
                set: Vec::new(),
            };
            let set = tile_multiset(&tiles);
            let reds = |suit: &str| {
                set.iter()
                    .filter(|t| t.is_red() && t.to_string().ends_with(&format!("{suit}r")))
                    .count()
            };
            assert_eq!(
                (reds("m"), reds("p"), reds("s")),
                (usize::from(m), usize::from(p), usize::from(s))
            );
            assert_eq!(set.len(), 136);
        }
    }

    #[test]
    fn dora_indicator_slots_set_wall_layout() {
        // wall.dora_indicator_slots：表示牌の枠の枚数だけ表・裏の表示牌があり、ツモ山はその分短い
        for slots in [1u8, 3, 5] {
            let spec = WallSpec {
                dora_indicator_slots: slots,
                layout: WallLayout::DeadWallConstant,
                rinshan_tiles: 0,
                ..sanma()
            };
            let w = generate_wall(&spec, 7, 0);
            assert_eq!(w.dora_indicators.len(), usize::from(slots));
            assert_eq!(w.ura_indicators.len(), usize::from(slots));
            assert_eq!(w.pile.len(), 108 - 39 - 2 * usize::from(slots));
        }
    }

    #[test]
    fn sanma_dora_wraps_1m_9m() {
        let m = Manzu::TerminalsOnly;
        let k = |s: &str| s.parse::<Tile>().unwrap().kind();
        assert_eq!(dora_from_indicator(m, k("1m")), k("9m"));
        assert_eq!(dora_from_indicator(m, k("9m")), k("1m"));
        assert_eq!(dora_from_indicator(Manzu::All, k("9m")), k("1m"));
        assert_eq!(dora_from_indicator(Manzu::All, k("1m")), k("2m"));
        assert_eq!(dora_from_indicator(m, k("9p")), k("1p"));
        assert_eq!(dora_from_indicator(m, k("N")), k("E"));
        assert_eq!(dora_from_indicator(m, k("C")), k("P"));
    }
}
