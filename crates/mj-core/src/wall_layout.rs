//! 段 F1-1b の準備（2026-12-11）：`wall.layout = "fixed_rinshan"`（フィーバーの山の形）の位置の関数と、山の切り方。
//! FEVER_RULES_PLAN §1.1・§1.2。嶺上牌はツモ山の外の別の列で、嶺上を引いても海底は動かない。k 回目の槓のカンドラ・カン裏は
//! ツモ山の末尾の列 c(k−1) の上段・下段で、その 2 枚はツモ山から外れる。
//!
//! 段 F1-1b（2026-12-12）で牌山の型（[`crate::wall::Wall`] の `rinshan`）・山の生成（[`crate::wall::generate_wall`]）・
//! 局の進行（[`crate::kyoku::Kyoku`]）につないだ。局の進行は位置をこの型で数えず、`pile` の末尾から列を外す形で同じ位置になる（テスト `kyoku_follows_plan_table`）。

use crate::rules::{Rules, WallLayout};
use crate::tile::Tile;
use crate::wall::{HAND_SIZE, tile_multiset};
use std::collections::BTreeMap;
use std::ops::Range;

/// `fixed_rinshan` の山の位置。`pile` は通常のツモ山（引く順）、`pile[0]` が最初のツモ
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FixedRinshan {
    /// 配牌の後のツモ山の枚数（フィーバーの三麻：59）
    pub pile_len: usize,
    /// 嶺上牌の枚数（`wall.rinshan_tiles`。フィーバーの三麻：12）
    pub rinshan_tiles: usize,
}

impl FixedRinshan {
    /// 槓が `kans` 回あったときの海底（最後の通常のツモ）の `pile` の位置。槓 1 回ごとに 2 枚手前。嶺上を引いても動かない
    pub fn haitei_index(&self, kans: usize) -> Option<usize> {
        self.pile_len.checked_sub(1 + 2 * kans)
    }

    /// 槓が `kans` 回あり、通常のツモで `drawn` 枚引いたときの、通常のツモの残り
    pub fn live_remaining(&self, drawn: usize, kans: usize) -> usize {
        self.pile_len.saturating_sub(2 * kans).saturating_sub(drawn)
    }

    /// `k` 回目（1 始まり）の槓のカンドラ表示牌・カン裏表示牌の `pile` の位置（列 c(k−1) の上段・下段）。
    /// 通常のツモで `drawn` 枚引いた後で、その列の牌がもう引かれていたら `None`（そのときの扱いはキー `wall.kan_dora_column_drawn`。
    /// フィーバーは `no_kan`：その槓はできない。オーナー確認（2026-12-11）、FEVER_RULES_PLAN §9.2）
    pub fn kan_dora_index(&self, k: usize, drawn: usize) -> Option<(usize, usize)> {
        if k == 0 {
            return None;
        }
        let top = self.pile_len.checked_sub(2 * k)?;
        (top >= drawn).then_some((top, top + 1))
    }

    /// アリスで `m` 回目（0 始まり）にめくる牌の `pile` の位置（カンドラの列を `kans` 列外したとき、列 c(kans + m) の上段。めくり始めはいつもカンドラの表示牌の左。Q-A3、オーナー 2026-12-14）
    pub fn alice_index(&self, kans: usize, m: usize) -> Option<usize> {
        self.pile_len.checked_sub(2 + 2 * (kans + m))
    }

    /// アリスでめくれる上限（まだツモっていない列の上段の数 ＝ ⌊通常のツモの残り ÷ 2⌋）
    pub fn alice_limit(&self, drawn: usize, kans: usize) -> usize {
        self.live_remaining(drawn, kans) / 2
    }

    /// 嶺上牌を `used` 枚使った後に、まだ嶺上牌を引けるか（使い切ったら抜きドラ・槓はできない。Q-B12）
    pub fn rinshan_left(&self, used: usize) -> bool {
        used < self.rinshan_tiles
    }
}

/// 山の進みを、公開のイベント（ツモと槓）だけから数える。牌の中身は持たず、`pile` と嶺上牌の列の位置だけを数える。
/// 卓の状態（`mj-log` の `view.rs`）のように、[`crate::kyoku::Kyoku`] を持たない所が使う（FEVER_RULES_PLAN §20.1 の 1・5）。
///
/// | | 嶺上牌を引く | 槓 |
/// |---|---|---|
/// | `dead_wall_constant` | `pile` の末尾から 1 枚（海底が 1 枚手前に動く） | 動かない |
/// | `fixed_rinshan` | 別の列から 1 枚（海底は動かない） | `pile` の末尾の 2 枚（カンドラ・カン裏の列）が外れる |
///
/// 全部の判断でエンジンと同じ値になることは `tests/f15_wall_tracker.rs`
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WallTracker {
    fixed: bool,
    /// まだ引いていない `pile` の先頭と末尾（末尾は含まない）
    front: usize,
    back: usize,
    /// `pile` の末尾に残す枚数（[`crate::rules::WallRules::reserve`]）
    reserve: usize,
    /// 引いた嶺上牌と、引ける上限
    rinshan_draws: usize,
    rinshan_limit: usize,
}

impl WallTracker {
    /// 配牌の直後
    pub fn new(rules: &Rules) -> Self {
        let w = &rules.wall;
        let fixed = w.layout == WallLayout::FixedRinshan;
        // `pile` の外：配牌と表示牌（ドラ・裏の枠）。`fixed_rinshan` は表示牌 1 枚ずつと嶺上牌の列（[`cut_fixed_rinshan`]）
        let outside = if fixed {
            2 + usize::from(w.rinshan_tiles)
        } else {
            2 * usize::from(w.dora_indicator_slots)
        };
        let haipai = HAND_SIZE * usize::from(rules.table.num_players);
        let max = usize::from(w.rinshan_max);
        Self {
            fixed,
            front: 0,
            back: tile_multiset(&rules.tiles).len() - haipai - outside,
            reserve: w.reserve(),
            rinshan_draws: 0,
            rinshan_limit: if fixed {
                max.min(usize::from(w.rinshan_tiles))
            } else {
                max
            },
        }
    }

    /// ツモ（`rinshan` は牌譜の `tsumo.rinshan`）
    pub fn draw(&mut self, rinshan: bool) {
        if !rinshan {
            self.front += 1;
            return;
        }
        self.rinshan_draws += 1;
        if !self.fixed {
            self.back = self.back.saturating_sub(1);
        }
    }

    /// 槓（暗槓・加槓・大明槓）。カンドラの列がもう引かれていたら（通常のツモの残りが 2 枚未満）外れない
    pub fn kan(&mut self) {
        if self.fixed && self.live_remaining() >= 2 {
            self.back -= 2;
        }
    }

    /// 通常のツモで引ける残り枚数（[`crate::kyoku::Kyoku::live_remaining`] と同じ）
    pub fn live_remaining(&self) -> usize {
        self.back
            .saturating_sub(self.front)
            .saturating_sub(self.reserve)
    }

    /// `pile` のうち、まだ引いても外してもいない位置。`dead_wall_constant` では末尾の `reserve` 枚（王牌の側）も入る
    pub fn pile_left(&self) -> Range<usize> {
        self.front.min(self.back)..self.back
    }

    /// 嶺上牌の別の列（`KyokuStart::rinshan`）のうち引いた枚数（`dead_wall_constant` は列がないので 0）
    pub fn rinshan_used(&self) -> usize {
        if self.fixed { self.rinshan_draws } else { 0 }
    }

    /// 嶺上牌をあと何枚引けるか（`wall.rinshan_max` と、`fixed_rinshan` は列の枚数まで）
    pub fn rinshan_left(&self) -> usize {
        self.rinshan_limit.saturating_sub(self.rinshan_draws)
    }

    /// 手番で嶺上牌を引けるか（槓・北抜き）。エンジンの `Kyoku::can_rinshan_on_turn` と同じ：嶺上牌が残っていて、通常のツモが残っているか、
    /// `haitei_ok`（`calls.kan_on_haitei`・`kita.on_haitei`）で嶺上牌の置き場が残っている（`fixed_rinshan` は別の列なので常に）
    pub fn can_rinshan_on_turn(&self, haitei_ok: bool) -> bool {
        let left = self.fixed || self.back > self.front;
        self.rinshan_left() > 0 && (self.live_remaining() > 0 || (haitei_ok && left))
    }
}

/// アリスでめくって見えた牌のうち、まだツモ山にある牌の `pile` の位置（F1-5b、FEVER_RULES_PLAN §21.11）。牌は和了の行
/// （`hora.alice_flipped`）から受け取り、山の中身は読まない。めくった牌は伏せて同じ位置に戻り、その位置のツモで引かれる
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FlippedTiles {
    at: BTreeMap<usize, Tile>,
}

impl FlippedTiles {
    /// 和了の行を受け取る。`wall` はその和了の時点の山の進み。`m` 番目の牌の位置は [`FixedRinshan::alice_index`] と同じ
    /// （カンドラのために外した列の左の列の上段から、左へ 1 列ずつ）。めくりは毎回同じ位置からなので、前に見た牌は重ねない
    pub fn flip(&mut self, wall: &WallTracker, flipped: &[Tile]) {
        for (m, &t) in flipped.iter().enumerate() {
            if let Some(i) = wall.back.checked_sub(2 * (m + 1)) {
                self.at.insert(i, t);
            }
        }
    }

    /// まだ引かれる牌と、それを引く席。`next` は次にツモる席、`n` は人数。
    /// もう引かれた牌と、槓でツモ山から外れた列（カンドラの表示牌になった）の牌は出ない。
    /// 席は「鳴きがなく、1 人ずつ順にツモる」として数える：フィーバーの後は鳴きも、ほかの席の槓・抜きもないので必ずこのとおりになる。
    /// 嶺上牌は別の列なので、フィーバーの人の槓・抜きでも順はずれない
    pub fn left(&self, wall: &WallTracker, next: u8, n: u8) -> impl Iterator<Item = (u8, Tile)> {
        let front = wall.front;
        self.at
            .range(front..front + wall.live_remaining())
            .map(move |(&i, &t)| (((usize::from(next) + i - front) % usize::from(n)) as u8, t))
    }
}

/// `fixed_rinshan` の山の切り方の結果（[`crate::wall::generate_wall`] が `Wall` に入れる）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FixedRinshanCut {
    pub haipai: Vec<Vec<Tile>>,
    pub dora_indicators: Vec<Tile>,
    pub ura_indicators: Vec<Tile>,
    /// 嶺上牌（引く順）
    pub rinshan: Vec<Tile>,
    pub pile: Vec<Tile>,
}

/// 並べ替えた列（[`crate::wall::shuffled_tiles`]）を「配牌 → ドラ表示 1 → 裏 1 → 嶺上 → 残りがツモ山」に切る（FEVER_RULES_PLAN §4.3。
/// 乱数の定義 `chacha8-v1` と並べ替えは今の形と同じ）
pub fn cut_fixed_rinshan(
    tiles: Vec<Tile>,
    num_players: u8,
    rinshan_tiles: usize,
) -> FixedRinshanCut {
    let mut rest = tiles.into_iter();
    let haipai = (0..num_players)
        .map(|_| {
            let mut h: Vec<Tile> = rest.by_ref().take(HAND_SIZE).collect();
            h.sort();
            h
        })
        .collect();
    let dora_indicators = rest.by_ref().take(1).collect();
    let ura_indicators = rest.by_ref().take(1).collect();
    let rinshan = rest.by_ref().take(rinshan_tiles).collect();
    let pile = rest.collect();
    FixedRinshanCut {
        haipai,
        dora_indicators,
        ura_indicators,
        rinshan,
        pile,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rules::{Manzu, RedFives, TileRules};
    use crate::wall::{WallSpec, generate_wall, shuffled_tiles};

    const FEVER: FixedRinshan = FixedRinshan {
        pile_len: 59,
        rinshan_tiles: 12,
    };

    fn fever_spec() -> WallSpec {
        WallSpec {
            num_players: 3,
            tiles: TileRules {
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
            },
            dora_indicator_slots: 1,
            layout: WallLayout::DeadWallConstant,
            rinshan_tiles: 0,
        }
    }

    /// FEVER_RULES_PLAN §1.2 の表の全部の行（槓 0〜4 回）
    #[test]
    fn plan_table_rows() {
        for k in 0..=4usize {
            // 海底 pile[58 − 2k]
            assert_eq!(FEVER.haitei_index(k), Some(58 - 2 * k));
            if k >= 1 {
                // k 回目のカンドラ・カン裏 pile[59 − 2k]・pile[60 − 2k]
                assert_eq!(FEVER.kan_dora_index(k, 0), Some((59 - 2 * k, 60 - 2 * k)));
            }
            for m in 0..3 {
                // アリスの m 回目 pile[57 − 2(k + m)]
                assert_eq!(FEVER.alice_index(k, m), Some(57 - 2 * (k + m)));
            }
        }
        // 列 c_j の上段 ＝ pile[57 − 2j]、下段 ＝ pile[58 − 2j]。c29 の下段は pile[0]
        assert_eq!(FEVER.alice_index(0, 28), Some(1));
        assert_eq!(FEVER.alice_index(0, 29), None, "c29 の上段は配牌");
        assert_eq!(FEVER.kan_dora_index(0, 0), None);
    }

    /// 嶺上を引いても海底は動かない（位置は槓の回数だけで決まる）。槓の列はツモ山から外れる
    #[test]
    fn haitei_moves_only_with_kans() {
        assert_eq!(FEVER.live_remaining(0, 0), 59);
        assert_eq!(FEVER.live_remaining(10, 1), 47);
        // 海底まで引いたら残り 0
        for k in 0..=4 {
            let h = FEVER.haitei_index(k).unwrap();
            assert_eq!(FEVER.live_remaining(h + 1, k), 0);
            assert_eq!(FEVER.live_remaining(h, k), 1);
        }
        // 嶺上牌は 12 枚まで
        assert!(FEVER.rinshan_left(11));
        assert!(!FEVER.rinshan_left(12));
    }

    /// カンドラの列がもう引かれていたら None（扱いはキー `wall.kan_dora_column_drawn`）
    #[test]
    fn kan_dora_column_already_drawn() {
        // 1 回目の槓：列 c0（pile[57]・pile[58]）。57 枚引いた後（残り 2）なら取れる、58 枚引いた後（残り 1）は上段が引かれている
        assert_eq!(FEVER.kan_dora_index(1, 57), Some((57, 58)));
        assert_eq!(FEVER.kan_dora_index(1, 58), None);
    }

    /// アリスの上限 ＝ まだ引いていない列の上段の数（総当たりで確かめる）
    #[test]
    fn alice_limit_counts_undrawn_tops() {
        for k in 0..=4 {
            for drawn in 0..=FEVER.haitei_index(k).unwrap() + 1 {
                let live = FEVER.live_remaining(drawn, k);
                let brute = (0..30)
                    .filter_map(|m| FEVER.alice_index(k, m))
                    .filter(|&i| i >= drawn && i < drawn + live)
                    .count();
                assert_eq!(FEVER.alice_limit(drawn, k), brute, "k={k} drawn={drawn}");
            }
        }
    }

    /// 切り方：配牌 39 ＋ ツモ山 59 ＋ 表示牌 2 ＋ 嶺上 12 ＝ 112。並べ替えは今の形と同じ乱数
    #[test]
    fn cut_has_the_plan_sizes_and_the_same_multiset() {
        let spec = fever_spec();
        let tiles = shuffled_tiles(&spec, 7, 0);
        let cut = cut_fixed_rinshan(tiles.clone(), 3, 12);
        assert_eq!(
            cut.haipai.iter().map(Vec::len).collect::<Vec<_>>(),
            vec![13, 13, 13]
        );
        assert_eq!(
            (
                cut.dora_indicators.len(),
                cut.ura_indicators.len(),
                cut.rinshan.len(),
                cut.pile.len()
            ),
            (1, 1, 12, 59)
        );
        let mut all: Vec<Tile> = cut
            .haipai
            .iter()
            .flatten()
            .chain(&cut.dora_indicators)
            .chain(&cut.ura_indicators)
            .chain(&cut.rinshan)
            .chain(&cut.pile)
            .copied()
            .collect();
        all.sort();
        assert_eq!(all, tile_multiset(&spec.tiles));
        // 並べ替えの列は今の形（generate_wall）と同じ：配牌は同じ、その後の列の切り方だけが違う
        let w = generate_wall(&spec, 7, 0);
        assert_eq!(w.haipai, cut.haipai);
        assert_eq!(w.dora_indicators, cut.dora_indicators);
        assert_eq!(w.ura_indicators, cut.ura_indicators);
        assert_eq!(&tiles[41..53], cut.rinshan.as_slice());
        assert_eq!(&tiles[53..], cut.pile.as_slice());
        assert_eq!(
            FixedRinshan {
                pile_len: cut.pile.len(),
                rinshan_tiles: cut.rinshan.len()
            },
            FEVER
        );
    }

    /// `wall.layout = "fixed_rinshan"` の牌山の生成（`generate_wall`）は切り方（`cut_fixed_rinshan`）と同じで、嶺上牌は `Wall::rinshan` に入る
    #[test]
    fn generate_wall_cuts_fixed_rinshan() {
        let mut spec = fever_spec();
        spec.layout = WallLayout::FixedRinshan;
        spec.rinshan_tiles = 12;
        let w = generate_wall(&spec, 7, 0);
        let cut = cut_fixed_rinshan(shuffled_tiles(&spec, 7, 0), 3, 12);
        assert_eq!(w.haipai, cut.haipai);
        assert_eq!(w.pile, cut.pile);
        assert_eq!(w.dora_indicators, cut.dora_indicators);
        assert_eq!(w.ura_indicators, cut.ura_indicators);
        assert_eq!(w.rinshan, cut.rinshan);
        assert_eq!(w.all_tiles().count(), 112);
        // 今の形の牌山は嶺上牌の別の列を持たない
        assert!(generate_wall(&fever_spec(), 7, 0).rinshan.is_empty());
    }
}
