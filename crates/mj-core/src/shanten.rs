//! シャンテン数と有効牌（聴牌なら待ち）。
//!
//! 数え方の定義（`docs/spec/LOG_FORMAT.md` とは独立した、エンジンの仕様）：
//! - 一般形：手牌を面子 m・搭子 d・孤立牌 g に分け、`13 - 3m - 2d - g` の最小値。
//!   副露は面子に数える。上限：m ≤ 4（超過分は搭子へ）、m + d ≤ 4（超過分は孤立牌へ）、
//!   m + d + g ≤ 5（雀頭を確定した場合は 4、そのうえで d に雀頭 1 を足す）
//! - 字牌（三麻の 1m・9m も同じ扱い）は種類ごとに：3枚以上 = 面子（4枚目は数えない）、2枚 = 搭子、1枚 = 孤立牌
//! - 数牌は面子・搭子（対子・両面/辺張・嵌張）・孤立牌への分け方を全探索する
//! - 七対子：`13 - 2×対子の種類数 - 孤立牌`（対子 ≤ 7、対子＋孤立 ≤ 7）。副露があれば対象外
//! - 国士無双：么九牌の種類数 n、么九の対子があれば `12 - n`、なければ `13 - n`。副露があれば対象外
//! - 有効牌：13枚形（3n+1枚）で、その牌を1枚足すとシャンテン数が下がる種類。
//!   ルールで使わない種類と、手牌に4枚ある種類は除く
//!
//! 和了の形のルール（[`Forms`]：使えない牌・国士無双だけの牌・7 の 9 読み・4 枚使いの七対子）があるルールでは
//! （[`ShantenCalc::for_rules`]、フィーバー）、使えない牌を除き、7 の読み方を全部試した最小を取る。和了形 ⇔ −1、聴牌 ⇔ 0 が
//! [`Forms`] の判定と一致する（`tests/f12_shanten.rs`）。
//!
//! この定義は @kobalab/majiang-core の `Util.xiangting` / `Util.tingpai` と同じ数え方で、
//! 差分テスト（`tools/difftest-majiang`）で突き合わせる。実装は独立（数牌の分解を全探索する）。
//! 1色の分解の結果は [`ShantenCalc`] の中に覚えておく（同じ形を2回目からは探索しない）。
//! そのため `ShantenCalc` はスレッドをまたいで共有できない（スレッドごとに作る）。

use crate::agari::{self, Forms};
use crate::rules::{Manzu, Rules};
use crate::tile::{KindCounts, NUM_KINDS, Suit, TileKind};
use crate::wall::kind_in_use;
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Arc;

/// シャンテン数の計算に要るルールの情報。
#[derive(Debug, Clone)]
pub struct ShantenCalc {
    /// 順子を作れない種類（字牌、三麻の 1m・9m）
    honor_like: [bool; NUM_KINDS],
    in_use: [bool; NUM_KINDS],
    /// 種類ごとの牌の枚数（`new` は `tiles.manzu` から〔[`crate::wall::copies_of`]〕、`for_rules` はルールの牌の決まりから
    /// 〔[`crate::wall::kind_copies`]〕）。受け入れで「もう 1 枚引けるか」に使う
    copies: KindCounts,
    /// 和了の形のルール（今の形のままのルールでは `None` で、数え方は変わらない）
    forms: Option<Forms>,
    /// 1 種類 5 枚以上の牌がある卓か（段 2 の T3。作る時に 1 回だけ数える：Q-フィーバー-7 の答え a）
    many: bool,
    /// 1色の枚数（5進数の符号）→ 分解の候補（パレート最小）
    cache: RefCell<HashMap<u32, Arc<[Mdg]>>>,
    /// 頼んだ時だけ覚える答え（[`Self::with_memo`]）。`new`・`for_rules` では `None` で、今の道のまま
    memo: Option<RefCell<Memo>>,
}

/// [`ShantenCalc::shanten`]・[`ShantenCalc::waits`] の答えの覚え（手と副露の数・門前かが鍵。ルールは計算器が持つので鍵に入れない）
#[derive(Debug, Clone, Default)]
struct Memo {
    shanten: HashMap<(KindCounts, u8), i8>,
    waits: HashMap<(KindCounts, bool), u64>,
}

/// 面子・搭子・孤立牌の数。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
struct Mdg {
    m: u8,
    d: u8,
    g: u8,
}

impl Mdg {
    fn add(self, o: Mdg) -> Mdg {
        Mdg {
            m: self.m + o.m,
            d: self.d + o.d,
            g: self.g + o.g,
        }
    }

    fn dominated_by(self, o: Mdg) -> bool {
        self != o && self.m <= o.m && self.d <= o.d && self.g <= o.g
    }
}

fn formula(x: Mdg, with_pair: bool) -> i8 {
    let (mut m, mut d, mut g) = (i32::from(x.m), i32::from(x.d), i32::from(x.g));
    let n = if with_pair { 4 } else { 5 };
    if m > 4 {
        d += m - 4;
        m = 4;
    }
    if m + d > 4 {
        g += m + d - 4;
        d = 4 - m;
    }
    if m + d + g > n {
        g = n - m - d;
    }
    if with_pair {
        d += 1;
    }
    (13 - m * 3 - d * 2 - g) as i8
}

fn pareto(mut v: Vec<Mdg>) -> Vec<Mdg> {
    v.sort();
    v.dedup();
    let keep: Vec<Mdg> = v
        .iter()
        .copied()
        .filter(|a| !v.iter().any(|b| a.dominated_by(*b)))
        .collect();
    keep
}

/// 1色（9種）の数牌の分け方をすべて列挙する。
fn suit_partitions(c: &mut [u8; 9]) -> Vec<Mdg> {
    fn rec(c: &mut [u8; 9], i: usize, acc: Mdg, out: &mut Vec<Mdg>) {
        let Some(i) = (i..9).find(|&k| c[k] > 0) else {
            out.push(acc);
            return;
        };
        let one = |m, d, g| Mdg { m, d, g };
        // 孤立牌
        c[i] -= 1;
        rec(c, i, acc.add(one(0, 0, 1)), out);
        c[i] += 1;
        // 刻子
        if c[i] >= 3 {
            c[i] -= 3;
            rec(c, i, acc.add(one(1, 0, 0)), out);
            c[i] += 3;
        }
        // 順子
        if i <= 6 && c[i + 1] > 0 && c[i + 2] > 0 {
            c[i] -= 1;
            c[i + 1] -= 1;
            c[i + 2] -= 1;
            rec(c, i, acc.add(one(1, 0, 0)), out);
            c[i] += 1;
            c[i + 1] += 1;
            c[i + 2] += 1;
        }
        // 対子の搭子
        if c[i] >= 2 {
            c[i] -= 2;
            rec(c, i, acc.add(one(0, 1, 0)), out);
            c[i] += 2;
        }
        // 両面・辺張、嵌張
        for gap in [1, 2] {
            if i + gap <= 8 && c[i + gap] > 0 {
                c[i] -= 1;
                c[i + gap] -= 1;
                rec(c, i, acc.add(one(0, 1, 0)), out);
                c[i] += 1;
                c[i + gap] += 1;
            }
        }
    }
    let mut out = Vec::new();
    rec(c, 0, Mdg { m: 0, d: 0, g: 0 }, &mut out);
    pareto(out)
}

impl ShantenCalc {
    pub fn new(manzu: Manzu) -> Self {
        let mut honor_like = [false; NUM_KINDS];
        let mut in_use = [false; NUM_KINDS];
        let mut copies = [0u8; NUM_KINDS];
        for k in TileKind::all() {
            in_use[k.index()] = kind_in_use(manzu, k);
            copies[k.index()] = crate::wall::copies_of(manzu, k);
            honor_like[k.index()] =
                k.is_honor() || (manzu == Manzu::TerminalsOnly && k.suit() == Some(Suit::Man));
        }
        Self {
            honor_like,
            in_use,
            copies,
            forms: None,
            many: false,
            cache: RefCell::new(HashMap::new()),
            memo: None,
        }
    }

    /// 同じ手の [`Self::shanten`]・[`Self::waits`] の答えを覚える計算器にする（観測を作る所だけが使う。
    /// 1 行の観測で同じ手を何度も数えるため）。答えは覚えない時と同じ。覚えは [`Self::forget`] で捨てる
    pub fn with_memo(mut self) -> Self {
        self.memo = Some(RefCell::new(Memo::default()));
        self
    }

    /// 覚える計算器か（[`Self::with_memo`]）
    pub fn has_memo(&self) -> bool {
        self.memo.is_some()
    }

    /// 覚えた答えを捨てる（覚えない計算器では何もしない）
    pub fn forget(&self) {
        if let Some(m) = &self.memo {
            let mut m = m.borrow_mut();
            m.shanten.clear();
            m.waits.clear();
        }
    }

    /// ルールの和了の形（[`Forms`]）に合わせた数え方。今の形のままのルール（天鳳三麻・雀魂三麻など）では [`Self::new`] と同じ
    pub fn for_rules(rules: &Rules) -> Self {
        let mut calc = Self::new(rules.tiles.manzu);
        // 枚数・使う種類は、ルールの牌の決まり（`tiles.copies` の上書きを含む）から
        calc.copies = crate::wall::kind_copies(&rules.tiles);
        for k in 0..NUM_KINDS {
            calc.in_use[k] = calc.copies[k] > 0;
        }
        // 牌の設定 `tiles.set` の卓は萬子の値を読まない（Q-フィーバー-27 の答え b）：字牌と同じに数える種類（順子に入らない種類）を、
        // 萬子の値ではなく表の枚数から決める。数牌は、使える種類が 3 つ続く所に入らなければ順子を作れない。
        // 表が空の卓は今のまま（萬子の値の `terminals_only` の 1m・9m だけ）
        if !rules.tiles.set.is_empty() {
            let in_use = calc.in_use;
            for (k, alone) in calc.honor_like.iter_mut().enumerate() {
                let run = |lo: usize| lo / 9 == (lo + 2) / 9 && (lo..lo + 3).all(|j| in_use[j]);
                *alone = k >= 27 || !(k.saturating_sub(2)..=k).any(|lo| lo < 25 && run(lo));
            }
        }
        let forms = Forms::of(rules);
        if forms.is_plain() {
            return calc;
        }
        // 順子を作れるのは、使える牌が 3 つ続く所だけ（フィーバーの萬子は 7m と、7m を読み替えた 9m だけで、順子はない）
        let usable = forms.shape_kinds();
        for (k, alone) in calc.honor_like.iter_mut().enumerate() {
            let run = |lo: usize| lo / 9 == (lo + 2) / 9 && usable >> lo & 0b111 == 0b111;
            *alone = k >= 27 || !(k.saturating_sub(2)..=k).any(|lo| lo < 25 && run(lo));
        }
        calc.many = forms.has_many();
        calc.forms = Some(forms);
        calc
    }

    /// 1 種類 5 枚以上の牌がある卓か（段 2 の T3。[`Forms::has_many`]）
    pub fn has_many(&self) -> bool {
        self.many
    }

    /// 種類ごとの牌の枚数
    pub fn copies(&self) -> &KindCounts {
        &self.copies
    }

    /// 種類 `k` を手に持てる上限：5 枚以上の牌がある卓では牌の枚数、ほかは今のまま 4
    pub fn hand_limit(&self, k: usize) -> u8 {
        if self.many { self.copies[k] } else { 4 }
    }

    /// 待ち（34 種のビット）。シャンテン数と同じ和了の形で数える
    pub fn waits(&self, hand: &KindCounts, closed: bool) -> u64 {
        let Some(memo) = &self.memo else {
            return self.waits_uncached(hand, closed);
        };
        if let Some(&w) = memo.borrow().waits.get(&(*hand, closed)) {
            return w;
        }
        let w = self.waits_uncached(hand, closed);
        memo.borrow_mut().waits.insert((*hand, closed), w);
        w
    }

    fn waits_uncached(&self, hand: &KindCounts, closed: bool) -> u64 {
        match &self.forms {
            // 引けない種類（使わない種類・手にその種類の全部がある種類）は待ちにしない（1 種類 4 枚のルールでは `agari::waits` のまま）
            None => {
                agari::waits(hand, closed)
                    & (0..NUM_KINDS)
                        .filter(|&k| self.in_use[k] && hand[k] < self.copies[k])
                        .fold(0u64, |m, k| m | 1 << k)
            }
            Some(f) => f.waits(hand, closed),
        }
    }

    /// 版 2 のための凍結の数え方の待ち：和了の形の決まりのないルールでは、引けない種類も落とさない（[`agari::waits`] のまま）。
    /// 版 2 は D-147 で凍結のため前の数え方のまま。版 3 からは wall::kind_copies の数え方（オーナー 2026-12-20）。
    /// 使うのは [`crate::kyoku::SeatView::good_shape_count`] だけ（凍結の見えない枚数で、使わない種類を引いた手の待ちを数える）
    /// 学習が動いている間（新②・この後の段も）は、天鳳三麻・雀魂三麻の版 3 の値を変えない。替えるのは段の切れ目で、オーナーが決める
    /// （OBS_V3_DESIGN §J.6、オーナー 2026-12-21）
    pub fn waits_v2_frozen(&self, hand: &KindCounts, closed: bool) -> u64 {
        match &self.forms {
            None => agari::waits(hand, closed),
            Some(f) => f.waits(hand, closed),
        }
    }

    /// 一般形・七対子・国士無双の最小。`melds` は副露（暗槓を含む）の数。
    pub fn shanten(&self, hand: &KindCounts, melds: u8) -> i8 {
        let Some(memo) = &self.memo else {
            return self.shanten_uncached(hand, melds);
        };
        if let Some(&s) = memo.borrow().shanten.get(&(*hand, melds)) {
            return s;
        }
        let s = self.shanten_uncached(hand, melds);
        memo.borrow_mut().shanten.insert((*hand, melds), s);
        s
    }

    fn shanten_uncached(&self, hand: &KindCounts, melds: u8) -> i8 {
        let mut s = self.shanten_standard(hand, melds);
        if melds == 0 {
            s = s.min(self.closed_forms(hand));
        }
        s
    }

    /// 七対子・国士無双の小さい方
    fn closed_forms(&self, hand: &KindCounts) -> i8 {
        self.shanten_chiitoi(hand).min(self.shanten_kokushi(hand))
    }

    /// 七対子のシャンテン数（[`shanten_chiitoi`] のルール版：使えない牌・7 の 9 読み・4 枚使い）。今の形のままのルールでは同じ関数
    pub fn shanten_chiitoi(&self, hand: &KindCounts) -> i8 {
        match &self.forms {
            None => shanten_chiitoi(hand),
            Some(f) => self.min_over_shapes(hand, |c| f.shanten_chiitoi(c)),
        }
    }

    /// 国士無双のシャンテン数（[`shanten_kokushi`] のルール版：7 の 9 読み）。今の形のままのルールでは同じ関数
    pub fn shanten_kokushi(&self, hand: &KindCounts) -> i8 {
        match &self.forms {
            None => shanten_kokushi(hand),
            Some(f) => f
                .readings(&f.strip(hand, true))
                .iter()
                .map(shanten_kokushi)
                .min()
                .expect("a reading"),
        }
    }

    /// 面子・雀頭・七対子に使える牌だけを残し、7 の読み方を全部試した手での `f` の最小。今の形のままのルールでは `f(hand)`
    pub(crate) fn min_over_shapes(&self, hand: &KindCounts, f: impl Fn(&KindCounts) -> i8) -> i8 {
        match &self.forms {
            None => f(hand),
            Some(x) => x
                .readings(&x.strip(hand, false))
                .iter()
                .map(f)
                .min()
                .expect("a reading"),
        }
    }

    /// 面子・雀頭に使える種類か（今の形のままのルールでは全部）
    pub(crate) fn can_shape(&self, k: usize) -> bool {
        self.forms
            .as_ref()
            .is_none_or(|f| f.shape_kinds() >> k & 1 == 1)
    }

    pub fn shanten_standard(&self, hand: &KindCounts, melds: u8) -> i8 {
        self.min_over_shapes(hand, |c| self.standard_plain(c, melds))
    }

    fn standard_plain(&self, hand: &KindCounts, melds: u8) -> i8 {
        let mut c = *hand;
        let mut best = self.standard_with(&mut c, melds, false);
        for k in 0..NUM_KINDS {
            if c[k] >= 2 {
                c[k] -= 2;
                best = best.min(self.standard_with(&mut c, melds, true));
                c[k] += 2;
            }
        }
        best
    }

    fn standard_with(&self, c: &mut KindCounts, melds: u8, with_pair: bool) -> i8 {
        // 字牌扱いの種類は数え方が決まっている
        let mut fixed = Mdg {
            m: melds,
            d: 0,
            g: 0,
        };
        if self.many {
            // 1 種類 5 枚以上の牌がある卓（段 2 の T3）だけ、5 枚以上の字牌を 3 枚ごとに面子、残りを対子・孤立と数える
            // （5 枚 ＝ 面子 ＋ 対子、6 枚 ＝ 面子 2 つ）。4 枚までは下の今のまま（3・4 枚は面子 1 つ）
            for k in 0..NUM_KINDS {
                if self.honor_like[k] {
                    match c[k] {
                        0 => {}
                        1 => fixed.g += 1,
                        2 => fixed.d += 1,
                        n if n >= 5 => {
                            fixed.m += n / 3;
                            match n % 3 {
                                1 => fixed.g += 1,
                                2 => fixed.d += 1,
                                _ => {}
                            }
                        }
                        _ => fixed.m += 1,
                    }
                }
            }
        } else {
            for k in 0..NUM_KINDS {
                if self.honor_like[k] {
                    match c[k] {
                        0 => {}
                        1 => fixed.g += 1,
                        2 => fixed.d += 1,
                        _ => fixed.m += 1,
                    }
                }
            }
        }
        // 数牌は色ごとに全探索し、組み合わせの最小を取る
        let mut groups: [Arc<[Mdg]>; 3] = [Arc::from([]), Arc::from([]), Arc::from([])];
        for (s, group) in groups.iter_mut().enumerate() {
            let mut suit = [0u8; 9];
            for (n, slot) in suit.iter_mut().enumerate() {
                let k = s * 9 + n;
                if !self.honor_like[k] {
                    *slot = c[k];
                }
            }
            // 覚える鍵は5進数の符号なので、5枚以上の種類がある（ありえない手）ときは覚えない（鍵が重なるため）
            if suit.iter().any(|&x| x > 4) {
                *group = Arc::from(suit_partitions(&mut suit));
                continue;
            }
            let code = suit.iter().fold(0u32, |a, &x| a * 5 + u32::from(x));
            // 覚えた分解は Arc で共有する（引くたびに Vec を複製しない）
            let cached = self.cache.borrow().get(&code).cloned();
            *group = match cached {
                Some(p) => p,
                None => {
                    let p: Arc<[Mdg]> = Arc::from(suit_partitions(&mut suit));
                    self.cache.borrow_mut().insert(code, p.clone());
                    p
                }
            };
        }
        let mut best = i8::MAX;
        for a in groups[0].iter() {
            for b in groups[1].iter() {
                for d in groups[2].iter() {
                    let x = fixed.add(*a).add(*b).add(*d);
                    best = best.min(formula(x, with_pair));
                }
            }
        }
        best
    }

    /// 13枚形（3n+1）で、1枚足すとシャンテン数が下がる牌の種類（昇順）。
    ///
    /// 手の中に同じ種類がなく、同じ色の ±2 以内にも牌がない種類（孤立する牌）は、一般形のシャンテン数を変えない：
    /// 13枚形はどの分け方でも 面子＋搭子＋孤立牌 ≥ 上限（雀頭なし 5、あり 4）なので、足した孤立牌は式の上限で切られ、
    /// 雀頭にもならない。その種類は一般形の計算を省き、七対子・国士無双だけを数え直す
    /// （全種類を数え直す [`Self::improving_kinds_naive`] と同じ結果になることをテストで確かめる）。
    pub fn improving_kinds(&self, hand: &KindCounts, melds: u8) -> Vec<TileKind> {
        // 7 を 9 と読むと離れた牌も効くので、上の省き方は使わない
        if self.forms.is_some() {
            return self.improving_kinds_naive(hand, melds);
        }
        let base_std = self.shanten_standard(hand, melds);
        let other = |c: &KindCounts| shanten_chiitoi(c).min(shanten_kokushi(c));
        let base = if melds == 0 {
            base_std.min(other(hand))
        } else {
            base_std
        };
        let mut c = *hand;
        let mut out = Vec::new();
        for k in TileKind::all() {
            let i = k.index();
            if !self.in_use[i] || c[i] >= self.copies[i] {
                continue;
            }
            let near = c[i] > 0
                || (!self.honor_like[i] && {
                    let (lo, hi) = (i / 9 * 9, i / 9 * 9 + 8);
                    (i.saturating_sub(2).max(lo)..=(i + 2).min(hi)).any(|j| c[j] > 0)
                });
            c[i] += 1;
            let std = if near {
                self.shanten_standard(&c, melds)
            } else {
                base_std
            };
            let s = if melds == 0 { std.min(other(&c)) } else { std };
            if s < base {
                out.push(k);
            }
            c[i] -= 1;
        }
        out
    }

    /// [`Self::improving_kinds`] の素直な形（全種類でシャンテン数を数え直す）。テストの基準
    pub fn improving_kinds_naive(&self, hand: &KindCounts, melds: u8) -> Vec<TileKind> {
        let base = self.shanten(hand, melds);
        let mut c = *hand;
        let mut out = Vec::new();
        for k in TileKind::all() {
            let i = k.index();
            if !self.in_use[i] || c[i] >= self.copies[i] {
                continue;
            }
            c[i] += 1;
            if self.shanten(&c, melds) < base {
                out.push(k);
            }
            c[i] -= 1;
        }
        out
    }
}

impl Forms {
    /// 七対子のシャンテン数（読み替えた後の手）。4 枚使いを認めるルールでは、同じ種類の 2 枚ごとに 1 組、余りを孤立牌に数える
    fn shanten_chiitoi(&self, hand: &KindCounts) -> i8 {
        if !self.chiitoi_quads() {
            return shanten_chiitoi(hand);
        }
        let pairs = hand.iter().map(|&n| i32::from(n / 2)).sum::<i32>().min(7);
        let singles = hand.iter().map(|&n| i32::from(n % 2)).sum::<i32>();
        (13 - pairs * 2 - singles.min(7 - pairs)) as i8
    }
}

pub fn shanten_chiitoi(hand: &KindCounts) -> i8 {
    let pairs = hand.iter().filter(|&&n| n >= 2).count() as i32;
    let singles = hand.iter().filter(|&&n| n == 1).count() as i32;
    let pairs = pairs.min(7);
    let singles = singles.min(7 - pairs);
    (13 - pairs * 2 - singles) as i8
}

pub fn shanten_kokushi(hand: &KindCounts) -> i8 {
    let yaochu = TileKind::all().filter(|k| k.is_terminal_or_honor());
    let (mut kinds, mut pair) = (0, false);
    for k in yaochu {
        let n = hand[k.index()];
        if n >= 1 {
            kinds += 1;
        }
        if n >= 2 {
            pair = true;
        }
    }
    if pair { 12 - kinds } else { 13 - kinds }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tile::{Tile, kind_counts};

    /// テスト用の簡易表記："123m456p11z" 形式（z は 1..7 = 東南西北白發中）。
    fn hand(s: &str) -> KindCounts {
        let mut tiles = Vec::new();
        let mut digits = Vec::new();
        for ch in s.chars() {
            if ch.is_ascii_digit() {
                digits.push(ch);
                continue;
            }
            for d in digits.drain(..) {
                let t = match ch {
                    'z' => {
                        ["E", "S", "W", "N", "P", "F", "C"][d as usize - '1' as usize].to_string()
                    }
                    _ => format!("{d}{ch}"),
                };
                tiles.push(t.parse::<Tile>().unwrap());
            }
        }
        kind_counts(&tiles)
    }

    fn names(v: &[TileKind]) -> Vec<String> {
        v.iter().map(|k| k.to_string()).collect()
    }

    /// 覚える計算器（`with_memo`）の答えは、副露の数・門前かが違う同じ手でも、覚えない計算器と同じ。`forget` で覚えが空になる
    #[test]
    fn memo_keeps_melds_and_closed_apart() {
        for rules in [
            crate::rules::presets::tenhou_sanma(),
            crate::rules::presets::fever_sanma(),
        ] {
            let plain = ShantenCalc::for_rules(&rules);
            let memo = ShantenCalc::for_rules(&rules).with_memo();
            let hands = [
                "19m19p19s1234567z",
                "19m19p19s123456z",
                "1199m1199p1199s7z",
                "99m123p45678s",
                "123m456p789s1112z",
            ];
            // 2 回ずつ：1 回目は覚え、2 回目は覚えから引く
            for _ in 0..2 {
                for h in hands.map(hand) {
                    for m in 0..=2 {
                        assert_eq!(memo.shanten(&h, m), plain.shanten(&h, m), "{h:?} {m}");
                    }
                    for closed in [true, false] {
                        assert_eq!(
                            memo.waits(&h, closed),
                            plain.waits(&h, closed),
                            "{h:?} {closed}"
                        );
                    }
                }
            }
            let h = hand("19m19p19s1234567z");
            assert_ne!(
                plain.shanten(&h, 0),
                plain.shanten(&h, 1),
                "the test needs melds to matter"
            );
            let h = hand("19m19p19s1234567z");
            assert_ne!(
                plain.waits(&h, true),
                plain.waits(&h, false),
                "the test needs closed to matter"
            );
            let m = memo.memo.as_ref().expect("memo");
            assert!(!m.borrow().shanten.is_empty() && !m.borrow().waits.is_empty());
            memo.forget();
            assert!(m.borrow().shanten.is_empty() && m.borrow().waits.is_empty());
            assert!(plain.memo.is_none());
        }
    }

    #[test]
    fn complete_and_tenpai_hands() {
        let c = ShantenCalc::new(Manzu::All);
        assert_eq!(c.shanten(&hand("123m456p789s11122z"), 0), -1);
        assert_eq!(c.shanten(&hand("123m456p789s1112z"), 0), 0);
        assert_eq!(c.shanten(&hand("19m19p19s1234567z"), 0), 0);
        assert_eq!(c.shanten(&hand("1133557799m1122z"), 0), -1);
        // LOG_FORMAT のサンプル：99m123p45678s + 中ポン → 3s6s9s 待ち
        let h = hand("99m123p45678s");
        assert_eq!(c.shanten(&h, 1), 0);
        assert_eq!(names(&c.improving_kinds(&h, 1)), ["3s", "6s", "9s"]);
    }

    #[test]
    fn worst_cases() {
        let c = ShantenCalc::new(Manzu::All);
        // 么九牌がばらばら：国士 13-? / 一般形
        assert_eq!(c.shanten(&hand("147m258p369s1234z"), 0), 6);
        assert_eq!(c.shanten_standard(&hand("147m258p369s1234z"), 0), 8);
    }

    #[test]
    fn exhausted_waits_still_count_like_majiang_core() {
        // この定義は牌の残り枚数を考えない（majiang-core と同じ）。
        // 3面子＋1111z：雀頭 11z ＋搭子 11z と数えるので聴牌（待ちの 1z は残っていない）
        let c = ShantenCalc::new(Manzu::All);
        let h = hand("123m456p789s1111z");
        assert_eq!(c.shanten(&h, 0), 0);
        assert!(c.improving_kinds(&h, 0).is_empty());
        let h = hand("1111m456p789s111z");
        assert_eq!(c.shanten(&h, 0), 0);
        assert!(c.improving_kinds(&h, 0).is_empty());
    }

    #[test]
    fn sanma_terminals_and_missing_kinds() {
        // RiichiEnv README の例 1111m111122233z は、RiichiEnv（残り枚数を考える）では 4麻 1 / 3麻 2。
        // この定義ではどちらも 1（雀頭 11m＋搭子 11m と数える）。三麻の差分テストではこの差を扱う必要がある
        let h = hand("1111m111122233z");
        assert_eq!(ShantenCalc::new(Manzu::All).shanten(&h, 0), 1);
        assert_eq!(ShantenCalc::new(Manzu::TerminalsOnly).shanten(&h, 0), 1);
        // 三麻では 2m〜8m は有効牌にならない
        let s = ShantenCalc::new(Manzu::TerminalsOnly);
        let h = hand("19m123p456s11223z");
        assert!(
            s.improving_kinds(&h, 0)
                .iter()
                .all(|k| !(1..=7).contains(&k.index()))
        );
    }

    #[test]
    fn improving_kinds_pruned_equals_naive() {
        // 乱数の 3n+1 枚の手（副露 0〜4）で、枝刈りした受け入れの種類が全種類の数え直しと一致する
        let mut x: u64 = 0x2545_F491_4F6C_DD1D;
        let mut next = |m: u64| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            x % m
        };
        for manzu in [Manzu::All, Manzu::TerminalsOnly] {
            let c = ShantenCalc::new(manzu);
            let kinds: Vec<usize> = TileKind::all()
                .filter(|k| kind_in_use(manzu, *k))
                .map(|k| k.index())
                .collect();
            for n in 0..4_000 {
                let melds = (n % 5) as u8;
                let len = 13 - 3 * usize::from(melds);
                let mut h = [0u8; NUM_KINDS];
                let mut placed = 0;
                // 半分は1色に寄せた手（搭子・面子が多い形）
                let narrow = n % 2 == 0;
                while placed < len {
                    let k = if narrow {
                        kinds[(next(9) as usize + 9 * (n % 3)).min(kinds.len() - 1)]
                    } else {
                        kinds[next(kinds.len() as u64) as usize]
                    };
                    if h[k] < 4 {
                        h[k] += 1;
                        placed += 1;
                    }
                }
                assert_eq!(
                    c.improving_kinds(&h, melds),
                    c.improving_kinds_naive(&h, melds),
                    "{h:?} melds {melds}"
                );
            }
        }
    }
}
