//! 段 F1-3：アリス／チューリップ（FS §4、FEVER_RULES_PLAN §13）。
//!
//! 立直した人の和了で、裏ドラの後にツモ山の上段を順にめくり、和了した手牌と比べてヒットを数える。
//! ここは数え方とめくる列だけ（局の状態は持たない。毎回同じ位置からめくり直す〔Q-A5〕）。和了の点への組み込みは 2 つ目の区切り。
//!
//! - めくる位置：カンドラの表示牌の左の列（槓がなければドラ表示牌の隣）から（Q-A3。オーナー 2026-12-14：ほかの始め方は作らない）。
//!   めくれるのはまだツモっていない列の上段だけ（Q-A6）。めくった牌は動かさない（Q-A4）
//! - 手牌：手の中の牌・和了牌・暗槓（4 枚とも）・抜きドラ（FS §2、Q-A8、Q-A25）。赤・虹・白ポッチは区別しない（Q-B9）
//! - 1 枚ごとに：ヒットを足す → 転落の判定で外れなら転落カウント −1 → −1 になったら終わり（FS §4 の手順 2〜4）

use crate::rules::{AliceFallStart, AliceMode, AliceRules, Manzu, Rules};
use crate::tile::{Suit, Tile, TileKind, Variant};
use crate::wall_layout::FixedRinshan;

/// ヒット（または外れ）の判定の種類
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Judge {
    /// めくった牌と同じ牌
    Alice,
    /// めくった牌と同じ種類で ±1（めくった牌も含む）
    Tulip,
}

impl AliceMode {
    /// ヒットの判定
    pub fn hit(self) -> Judge {
        match self {
            AliceMode::AliceAlice => Judge::Alice,
            AliceMode::TulipAlice | AliceMode::TulipTulip => Judge::Tulip,
        }
    }

    /// 転落カウントを減らす判定（この判定で外れたら −1）
    pub fn fall(self) -> Judge {
        match self {
            AliceMode::AliceAlice | AliceMode::TulipAlice => Judge::Alice,
            AliceMode::TulipTulip => Judge::Tulip,
        }
    }
}

/// フィ萬・バ萬の枠（`tiles.manzu = "ones_sevens_fi_ba"` の 3m・5m）
fn is_fi_ba(k: TileKind) -> bool {
    k.suit() == Some(Suit::Man) && matches!(k.num(), Some(3 | 5))
}

/// 種類 `t` の牌が、めくった種類 `f` に当たるか。`fi_ba` は `tiles.manzu = "ones_sevens_fi_ba"`
pub fn matches(judge: Judge, f: TileKind, t: TileKind, fi_ba: bool) -> bool {
    match judge {
        Judge::Alice => f == t || (fi_ba && is_fi_ba(f) && is_fi_ba(t)),
        Judge::Tulip => {
            if fi_ba && f.suit() == Some(Suit::Man) {
                // 萬子：どの萬子がめくれても、手の萬子（1m・7m・フィ萬・バ萬）全部
                return t.suit() == Some(Suit::Man);
            }
            match (f.suit(), f.num(), t.suit(), t.num()) {
                // 数牌：1 と 9 がつながる輪（1 なら 9・1・2、9 なら 8・9・1）
                (Some(fs), Some(fn_), Some(ts), Some(tn)) => {
                    fs == ts && matches!((tn + 9 - fn_) % 9, 0 | 1 | 8)
                }
                (None, None, None, None) => {
                    // 東南西北（27〜30）・白發中（31〜33）の輪
                    let ring = |i: usize| if i < 31 { (27, 4) } else { (31, 3) };
                    let ((fb, len), (tb, _)) = (ring(f.index()), ring(t.index()));
                    fb == tb && {
                        let d = (t.index() - tb + len - (f.index() - fb)) % len;
                        d == 0 || d == 1 || d == len - 1
                    }
                }
                _ => false,
            }
        }
    }
}

/// めくった牌 `flipped` に当たる手牌の枚数
pub fn hits(judge: Judge, flipped: Tile, hand: &[Tile], fi_ba: bool) -> u32 {
    hand.iter()
        .filter(|t| matches(judge, flipped.kind(), t.kind(), fi_ba))
        .count() as u32
}

/// 転落カウントの初期値（`alice.fall_start`）
pub fn fall_start(rules: &AliceRules, hand: &[Tile]) -> u32 {
    match rules.fall_start {
        AliceFallStart::RainbowCount => hand
            .iter()
            .filter(|t| t.variant() == Variant::Rainbow)
            .count() as u32,
        AliceFallStart::Zero => 0,
    }
}

/// 和了のしかたから判定の種類を選ぶ。`pocchi` はツモった牌が白ポッチそのもの
/// （ダブルフィーバーで三元牌を白ポッチとして和了したときは白ポッチではない。FS §6 の最後の注）
pub fn mode_for(rules: &AliceRules, tsumo: bool, ippatsu: bool, pocchi: bool) -> AliceMode {
    match (tsumo && ippatsu, pocchi) {
        (true, true) => rules.mode_pocchi_ippatsu_tsumo,
        (true, false) => rules.mode_ippatsu_tsumo,
        (false, _) => rules.mode_other,
    }
}

/// めくれる牌の列（めくる順）。`pile` は通常のツモ山（引く順）、`drawn` は通常のツモで引いた枚数、
/// `columns` はカンドラのためにツモ山の末尾から外した列の数
pub fn row(layout: &FixedRinshan, pile: &[Tile], drawn: usize, columns: usize) -> Vec<Tile> {
    (0..layout.alice_limit(drawn, columns))
        .filter_map(|m| layout.alice_index(columns, m))
        .filter_map(|i| pile.get(i).copied())
        .collect()
}

/// めくった 1 枚の結果
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AliceStep {
    /// この 1 枚で足したヒット
    pub hits: u32,
    /// この 1 枚で転落カウントが減ったか
    pub fall: bool,
}

/// 1 回のアリスの結果
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AliceRun {
    /// 実際にめくった牌（めくった順。めくれる牌がなければ空）
    pub flipped: Vec<Tile>,
    pub hits: u32,
    /// 使った判定
    pub mode: AliceMode,
    /// 1 枚ごとの結果（`flipped` と同じ順・同じ数。`hits` の合計は上の `hits`）
    pub steps: Vec<AliceStep>,
}

/// めくれる列 `row` を順にめくる。`fall` は転落カウントの初期値
pub fn run(mode: AliceMode, fall: u32, row: &[Tile], hand: &[Tile], fi_ba: bool) -> AliceRun {
    let mut count = i64::from(fall);
    let mut out = AliceRun {
        flipped: Vec::new(),
        hits: 0,
        mode,
        steps: Vec::new(),
    };
    for &f in row {
        out.flipped.push(f);
        let n = hits(mode.hit(), f, hand, fi_ba);
        let fall = hits(mode.fall(), f, hand, fi_ba) == 0;
        out.hits += n;
        out.steps.push(AliceStep { hits: n, fall });
        if fall {
            count -= 1;
            if count < 0 {
                break;
            }
        }
    }
    out
}

/// ルールから：判定の種類 `mode` で、手牌 `hand` に対して `row` をめくる
pub fn run_with(rules: &Rules, mode: AliceMode, row: &[Tile], hand: &[Tile]) -> AliceRun {
    let fi_ba = rules.tiles.manzu == Manzu::OnesSevensFiBa;
    run(mode, fall_start(&rules.alice, hand), row, hand, fi_ba)
}

/// 新しいアリス（段 2 の T5、CUSTOM_TILES_PLAN §6・§15.3）でめくる所：ドラ表示の枠（`dora_indicators` の添字）か、ツモ山の位置（`pile` の添字）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Spot {
    Dora(usize),
    Pile(usize),
}

/// 天鳳の山の形（`dead_wall_constant`）の卓の、新しいアリスのめくる順（§15.3 の決まり、オーナー 2026-12-29）。
///
/// - `pile_len` ＝ L（ツモ山の長さ）、`front` ＝ 通常のツモで引いた枚数、`rinshan_draws` ＝ 嶺上を引いた回数（槓 ＋ 抜き）、
///   `kans` ＝ 槓の回数（めくり始めは槓の数で決める、Q39）、`r` ＝ `wall.rinshan_max`、`dead_wall` ＝ `wall.dead_wall`、`slots` ＝ `wall.dora_indicator_slots`
/// - 卓の上の王牌は、嶺上牌の列 `r` 枚とドラ表示の列 `c` ＝ ⌊(王牌 − r) ÷ 2⌋ 列（§15.1 の d）。ツモ山の海底の側から j 列目（ツj）の上段は
///   `pile[L − 4 − 2j]`。嶺上を 2j 回引くとツj の列が王牌に入り、`c + j` ≤ 枠の数なら、その列がカンドラの枠 D(c+j)
///   （エンジンの `dora_indicators[c + j − 1]`）になる（§15.2 の当てはめ）
/// - めくる順：1. まだ出ていないカンドラの枠 D(k+2)〜Dc、2・3. ツ1・ツ2・… の上段を海底の側から（王牌に入ってカンドラの枠になった列は、
///   まだ出ていなければその枠の牌。出ていれば飛ばす）。上段だけ。通常のツモで引いた所に着いたら終わり
#[allow(clippy::too_many_arguments)]
pub fn dead_wall_spots(
    pile_len: usize,
    front: usize,
    rinshan_draws: usize,
    kans: usize,
    r: usize,
    dead_wall: usize,
    slots: usize,
) -> Vec<Spot> {
    let c = (dead_wall.saturating_sub(r) / 2).min(slots);
    let shown = kans + 1;
    let mut out: Vec<Spot> = (shown + 1..=c).map(|m| Spot::Dora(m - 1)).collect();
    for j in 1.. {
        let slot = c + j;
        if slot <= slots && rinshan_draws >= 2 * j {
            // 王牌に入ってカンドラの枠になった列
            if slot > shown {
                out.push(Spot::Dora(slot - 1));
            }
            continue;
        }
        let Some(i) = pile_len.checked_sub(4 + 2 * j) else {
            break;
        };
        if i < front {
            break;
        }
        // 嶺上で引かれた牌（§15.3：嶺上牌の列はめくらないので、この決まりの卓では起きない。念のため飛ばす）
        if i + rinshan_draws >= pile_len {
            continue;
        }
        out.push(Spot::Pile(i));
    }
    out
}
