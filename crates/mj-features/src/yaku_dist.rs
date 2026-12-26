//! 役の距離を全部の役に（OBS_V3_DESIGN §C・§G、オーナーの決定 2026-12-18：計算の場所は mj-features）。
//!
//! 役ごとに「その役の付く和了の形だけを目指したときの、聴牌までの枚数」（シャンテン数の形。和了の形は −1、届かない役は
//! [`YAKU_IMPOSSIBLE`]）を出す。手の中の牌を 1 枚ずつ入れ替える回数で数え、**足す牌は見えている枚数で数える**
//! （その種類の 4 枚から、手の外で見えている枚数〔自分の副露・抜いた北・他家の河と副露・ドラ表示牌〕を引いた数まで。§C.2）。
//!
//! 計算は、牌の種類の順に「順子の始まり・刻子・雀頭」を置いていく動的計画（[`Spec`]）。役ごとの条件は
//! 使える牌・順子の始まり・刻子・雀頭の制限と、決まった面子（一気通貫の 3 つの順子など）で表す。
//! 決まった面子の牌は手の牌から先に使う（どの牌も、決まった面子に使って損をしない）。
//!
//! 役の条件をここに書くので、**mj-core の役の判定（`yaku::evaluate`）との総当たりの一致の検査（`tests/yaku_dist_oracle.rs`）を
//! 必ず通す**（CLAUDE.md の原則 1 を守るため。OBS_V3_DESIGN §C.3 の 1）。
//!
//! フィーバーの和了の形（[`DistInput::forms`]、エンジンの `agari::Forms::of(rules)` と同じ決まり。2026-12-21）：
//! 形に使えない牌（フィ萬・バ萬）はどの欄にも使わない。国士無双にだけ使える牌（1m）は国士無双の欄だけで使う。
//! 7 を 9 とも読む色では、7 の牌（手・引く牌・副露の刻子）の読み方を分けた手（`YakuDist::views`）ごとに数えて一番近いものを取る。
//! 4 枚使いの七対子（`yaku.chiitoi_quads`）は、その決まりのあるルールだけで 4 枚を 2 組の対子に数える。
//! 決まりのないルール（天鳳三麻・雀魂三麻など、`Forms::is_plain`）では、前と同じ計算の道だけを通る（値は変わらない）。
//!
//! まだ入れていないもの：四麻の三色同順（三麻だけを先に作る）、
//! 平和の聴牌での両面の確かめ（§C.2。聴牌の評価は呼ぶ側が本物の和了の評価で行う）。

use mj_core::agari::Forms;
use mj_core::tile::{KindCounts, NUM_KINDS};
use mj_core::yaku::{OpenKind, OpenSet};
use std::borrow::Cow;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;

mod fast;
#[doc(hidden)]
pub use fast::stats as fast_stats;

/// 届かない役の値（今の `outlook::YAKU_IMPOSSIBLE` と同じ）
pub const YAKU_IMPOSSIBLE: i8 = 9;

/// 距離の欄の並び（OBS_V3_DESIGN §G の三麻 19 本）
pub const FAMILY_NAMES: [&str; 19] = [
    "standard",
    "chiitoitsu",
    "tanyao",
    "yakuhai",
    "pinfu",
    "iipeikou",
    "ryanpeikou",
    "chanta",
    "junchan",
    "ittsu",
    "sanshoku_doukou",
    "toitoi",
    "sanankou",
    "shousangen",
    "honroutou",
    "honitsu",
    "chinitsu",
    "kokushi",
    "yakuman",
];
pub const FAMILIES: usize = FAMILY_NAMES.len();

const INF: i32 = 1 << 20;

/// 動的計画の状態（種類・繰り越しの順子 2 つ・残りの面子・雀頭・刻子・順子・役牌の刻子）
type Key = (u8, u8, u8, u8, u8, u8, u8, bool);
type Memo = HashMap<Key, i32>;
const HONOR: usize = 27;
const DRAGONS: [usize; 3] = [31, 32, 33];
const WINDS: [usize; 4] = [27, 28, 29, 30];

/// 距離を出すのに使う、見えている情報
#[derive(Debug, Clone)]
pub struct DistInput<'a> {
    /// 手の中の牌（3n+1 枚か 3n+2 枚）
    pub hand: KindCounts,
    /// 自分の副露（暗槓を含む）
    pub sets: &'a [OpenSet],
    /// 手の中の牌のほかに見えている枚数（自分の副露・抜いた北・他家の河と副露・ドラ表示牌）
    pub seen: KindCounts,
    /// 卓で使う種類（三麻の 2〜8 萬は false）
    pub exists: [bool; NUM_KINDS],
    /// 役牌の種類（三元牌・場風・自風、ルールによっては北）
    pub yakuhai: [bool; NUM_KINDS],
    /// 喰いタン
    pub kuitan: bool,
    /// 和了の形の決まり（`Forms::of(rules)`。決まりのないルール〔天鳳三麻・雀魂三麻など〕は `Forms::default()` と同じ）
    pub forms: Forms,
}

fn is_yaochu(k: usize) -> bool {
    k >= HONOR || k.is_multiple_of(9) || k % 9 == 8
}

fn is_terminal(k: usize) -> bool {
    k < HONOR && (k.is_multiple_of(9) || k % 9 == 8)
}

fn is_simple(k: usize) -> bool {
    !is_yaochu(k)
}

/// 刻子・槓子の副露か
fn is_triplet(s: &OpenSet) -> bool {
    s.kind != OpenKind::Chi
}

/// 副露の牌（順子は 3 種類）
fn set_kinds(s: &OpenSet) -> Vec<usize> {
    let k = s.tile.index();
    if s.kind == OpenKind::Chi {
        vec![k, k + 1, k + 2]
    } else {
        vec![k]
    }
}

/// 手どうしで共有する組の表（[`YakuDist::with_shared`]）
#[derive(Default)]
pub struct Shared(RefCell<Vec<(Spec, fast::Prepared)>>);

/// 種類の集まり（ビット k が種類 k）
type Kinds = u64;

fn has(m: Kinds, k: usize) -> bool {
    m >> k & 1 != 0
}

fn kinds_where(f: impl Fn(usize) -> bool) -> Kinds {
    (0..NUM_KINDS).filter(|&k| f(k)).fold(0, |m, k| m | 1 << k)
}

fn kinds_of(a: &[bool; NUM_KINDS]) -> Kinds {
    kinds_where(|k| a[k])
}

/// 動的計画の条件（種類の集まりはビットで持つ：作るのと、共有の表を探すときの比べが速い）
#[derive(Clone, PartialEq, Eq)]
struct Spec {
    /// 手の中で使える種類
    allow: Kinds,
    /// 順子を始めてよい種類（その順子の 3 種類が全部使える）
    seq: Kinds,
    /// 刻子にしてよい種類
    trip: Kinds,
    /// 雀頭にしてよい種類
    pair: Kinds,
    /// 手の中に要る刻子の数（三暗刻）
    min_trips: u8,
    /// 手の中に要る順子の数（混全帯・純全帯で副露に順子がないとき）
    min_seqs: u8,
    /// 役牌の刻子が手の中に要る
    need_yakuhai: bool,
    yakuhai: Kinds,
}

impl Spec {
    /// 使える種類だけで、順子・刻子・雀頭のどれも制限しない
    fn new(allow_kinds: [bool; NUM_KINDS]) -> Self {
        let allow = kinds_of(&allow_kinds);
        let seq = kinds_where(|k| k < HONOR && k % 9 <= 6 && allow >> k & 0b111 == 0b111);
        Spec {
            allow,
            seq,
            trip: allow,
            pair: allow,
            min_trips: 0,
            min_seqs: 0,
            need_yakuhai: false,
            yakuhai: 0,
        }
    }

    fn no_seq(mut self) -> Self {
        self.seq = 0;
        self
    }

    fn no_trip(mut self) -> Self {
        self.trip = 0;
        self
    }
}

/// 足りない枚数の下限：面子 `sets` 個・雀頭 `pair` 個の牌の数 − 使える種類にある手の牌の数（種類ごとに使える枚数まで）
fn quick_lb(hand: &KindCounts, spec: &Spec, sets: u8, pair: u8) -> i32 {
    let mut have = 0i32;
    let in_seqs = spec.seq | spec.seq << 1 | spec.seq << 2;
    for (k, &h) in hand.iter().enumerate() {
        if h == 0 || !has(spec.allow, k) {
            continue;
        }
        let in_seq = has(in_seqs, k);
        let most = if in_seq {
            4
        } else if has(spec.trip, k) {
            3
        } else if has(spec.pair, k) {
            2
        } else {
            0
        };
        have += i32::from(h.min(most));
    }
    (3 * i32::from(sets) + 2 * i32::from(pair) - have).max(0)
}

/// 手の牌から決まった牌を先に使ったあとの、残りの手・上限と、足りない枚数
struct Forced {
    hand: KindCounts,
    cap: KindCounts,
    cost: i32,
}

fn take_forced(hand: &KindCounts, cap: &KindCounts, need: &KindCounts) -> Option<Forced> {
    let mut h = *hand;
    let mut c = *cap;
    let mut cost = 0;
    for k in 0..NUM_KINDS {
        if need[k] == 0 {
            continue;
        }
        if need[k] > c[k] {
            return None;
        }
        let use_ = need[k].min(h[k]);
        cost += i32::from(need[k] - use_);
        h[k] -= use_;
        c[k] -= need[k];
    }
    Some(Forced {
        hand: h,
        cap: c,
        cost,
    })
}

/// 牌の種類の順に置いていく動的計画（答え合わせ用の素朴な形。34 種類を通して HashMap で覚える）。
/// `sets` 個の面子と `pair` 個の雀頭を作るのに足りない枚数の最小（作れなければ INF）。速い形は [`fast::dp`]
fn dp_reference(hand: &KindCounts, cap: &KindCounts, spec: &Spec, sets: u8, pair: u8) -> i32 {
    let mut memo: Memo = HashMap::new();
    go(
        hand,
        cap,
        spec,
        0,
        0,
        0,
        sets,
        pair,
        0,
        0,
        !spec.need_yakuhai,
        &mut memo,
    )
}

#[allow(clippy::too_many_arguments)]
fn go(
    hand: &KindCounts,
    cap: &KindCounts,
    spec: &Spec,
    k: usize,
    a: u8, // k−1 で始めた順子の数（k を使う）
    b: u8, // k−2 で始めた順子の数（k を使う）
    sets: u8,
    pair: u8,
    trips: u8,
    seqs: u8,
    yh: bool,
    memo: &mut Memo,
) -> i32 {
    if k == NUM_KINDS {
        return if a == 0
            && b == 0
            && sets == 0
            && pair == 0
            && trips >= spec.min_trips
            && seqs >= spec.min_seqs
            && yh
        {
            0
        } else {
            INF
        };
    }
    let key = (k as u8, a, b, sets, pair, trips, seqs, yh);
    if let Some(&v) = memo.get(&key) {
        return v;
    }
    let mut best = INF;
    let carry = a + b;
    let max_st = if has(spec.seq, k) { sets } else { 0 };
    for st in 0..=max_st {
        let left1 = sets - st;
        let max_t = if has(spec.trip, k) && left1 > 0 { 1 } else { 0 };
        for t in 0..=max_t {
            let left2 = left1 - t;
            let max_p = if has(spec.pair, k) { pair } else { 0 };
            for p in 0..=max_p {
                let dem = carry + st + 3 * t + 2 * p;
                if dem == 0 {
                    // 置かない
                } else if !has(spec.allow, k) || dem > cap[k] {
                    continue;
                }
                let cost = i32::from(dem.saturating_sub(hand[k]));
                let trips2 = (trips + t).min(spec.min_trips);
                let seqs2 = (seqs + st).min(spec.min_seqs);
                let yh2 = yh || (t == 1 && has(spec.yakuhai, k));
                let rest = go(
                    hand,
                    cap,
                    spec,
                    k + 1,
                    st,
                    a,
                    left2,
                    pair - p,
                    trips2,
                    seqs2,
                    yh2,
                    memo,
                );
                best = best.min(cost + rest);
            }
        }
    }
    memo.insert(key, best);
    best
}

/// 七対子の形（種類の違う 7 つの対子。`quads` なら同じ種類 4 枚を 2 組に数える）。`allow` の種類だけ
fn chiitoi_need(
    hand: &KindCounts,
    cap: &KindCounts,
    allow: &[bool; NUM_KINDS],
    quads: bool,
) -> i32 {
    let mut costs: Vec<i32> = (0..NUM_KINDS)
        .filter(|&k| allow[k] && cap[k] >= 2)
        .map(|k| i32::from(2u8.saturating_sub(hand[k])))
        .collect();
    if quads {
        // 2 組目の対子（同じ種類の 3・4 枚目）。1 組目より安くならないので、安い順に 7 つ取れば 1 組目も入る
        costs.extend(
            (0..NUM_KINDS)
                .filter(|&k| allow[k] && cap[k] >= 4)
                .map(|k| i32::from(4u8.saturating_sub(hand[k].max(2)))),
        );
    }
    if costs.len() < 7 {
        return INF;
    }
    costs.sort_unstable();
    costs[..7].iter().sum()
}

/// 足りない枚数を欄の値に（足りない枚数 − 1、9 で止める。届かなければ [`YAKU_IMPOSSIBLE`]）
pub fn to_value(n: i32) -> i8 {
    if n >= INF {
        YAKU_IMPOSSIBLE
    } else {
        (n - 1).min(i32::from(YAKU_IMPOSSIBLE)) as i8
    }
}

/// 計算の本体
pub struct YakuDist<'a> {
    inp: &'a DistInput<'a>,
    /// 手（7 の読み方を分けた手では、読んだ 9 の分を 9 の種類に移したもの。形に使えない牌は 0）
    hand: KindCounts,
    cap: KindCounts,
    /// 面子・雀頭・七対子に使える種類（決まりのないルールでは `inp.exists`）
    exists_shape: [bool; NUM_KINDS],
    /// 国士無双に使える種類
    exists_kokushi: [bool; NUM_KINDS],
    /// 副露（7 の刻子を 9 と読んだもの）
    sets_read: Cow<'a, [OpenSet]>,
    /// 4 枚使いの七対子
    quads: bool,
    /// 7 の読み方を分けた手（決まりのないルールでは空。あれば欄の値はこの手どうしの一番近いもの）
    views: Vec<YakuDist<'a>>,
    /// 手の中で作る面子の数
    sets: u8,
    /// 副露がない（暗槓もない）
    no_melds: bool,
    /// 門前（副露は暗槓だけ）
    menzen: bool,
    /// 答え合わせ用の素朴な動的計画で計算する（テストだけ）
    reference: bool,
    /// 役の条件ごとに作った組の表（同じ条件の決まった牌の形で使い回す）
    prep: RefCell<Vec<(Spec, fast::Prepared)>>,
    /// ほかの手と共有する組の表（[`Shared`]。あればこちらを使う）
    shared: Option<&'a Shared>,
    /// 一般形の足りない枚数（4 面子 1 雀頭の役の下限）
    std_need: Cell<Option<i32>>,
    /// 一盃口の足りない枚数（二盃口の下限）
    iipeikou_need: Cell<Option<i32>>,
}

impl<'a> YakuDist<'a> {
    pub fn new(inp: &'a DistInput<'a>) -> Self {
        Self::build(inp, false, None)
    }

    /// 組の表を `shared` で共有する（1 回の判断の、今の手と打牌の候補ごとの手。どの手にも正しい：表は手・上限の違う組だけ作り直す。
    /// 速いのは、手どうしが少しの組しか違わないとき）
    pub fn with_shared(inp: &'a DistInput<'a>, shared: &'a Shared) -> Self {
        Self::build(inp, false, Some(shared))
    }

    /// 答え合わせ用：同じ役の条件を、素朴な動的計画（[`dp_reference`]）で計算する。速い形との突き合わせのテストだけに使う
    pub fn new_reference(inp: &'a DistInput<'a>) -> Self {
        Self::build(inp, true, None)
    }

    fn build(inp: &'a DistInput<'a>, reference: bool, shared: Option<&'a Shared>) -> Self {
        let mut cap = [0u8; NUM_KINDS];
        for k in 0..NUM_KINDS {
            if inp.exists[k] {
                cap[k] = 4u8.saturating_sub(inp.seen[k]);
            }
        }
        let mut d = YakuDist {
            inp,
            hand: inp.hand,
            cap,
            exists_shape: inp.exists,
            exists_kokushi: inp.exists,
            sets_read: Cow::Borrowed(inp.sets),
            quads: false,
            views: Vec::new(),
            sets: 4u8.saturating_sub(inp.sets.len() as u8),
            no_melds: inp.sets.is_empty(),
            menzen: inp.sets.iter().all(|s| s.kind == OpenKind::Ankan),
            reference,
            prep: RefCell::new(Vec::new()),
            shared,
            std_need: Cell::new(None),
            iipeikou_need: Cell::new(None),
        };
        if !inp.forms.is_plain() {
            d.views = d.views();
        }
        d
    }

    /// 和了の形の決まりのあるルールの、7 の読み方を分けた手（`agari::Forms` の `readings`・`set_readings` と同じ読み方）。
    ///
    /// 形に使えない牌は手・上限から除き、国士無双にだけ使える牌は国士無双の欄だけで使う。7 を 9 とも読む色では、9 の種類を使う種類に足し、
    /// 7 の牌（手の牌と引ける枚数）を「7 として使う分」と「9 として使う分」に分ける。分け方は 7 として使う枚数 `c` を決めて、
    /// 手の 7 は `min(手の枚数, c)` 枚を 7 に、残りを 9 に、引ける枚数は `c` と残りに分ける（7 として `c` 枚・9 として残りを使う和了の形は、
    /// この分け方で足りない枚数がいちばん少なくなる）。`c` は「全部 9（0）」「全部 7」と、七対子の 7 と 9 の対子を 1 組ずつ作る「2」（引ける枚数が 4 の時）。
    /// 一般形の面子・雀頭に 7 と 9 を両方使うと 5 枚以上が要るので、ほかの分け方は要らない（総当たりの検査 `yaku_dist_oracle.rs` で確かめる）。
    /// 副露の 7 の刻子・槓子は、7 と 9 の両方の読み方を試す
    fn views(&self) -> Vec<YakuDist<'a>> {
        let f = &self.inp.forms;
        let bit = |m: u64, k: usize| m >> k & 1 != 0;
        let mut hand = self.hand;
        let mut cap = self.cap;
        let mut shape = self.exists_shape;
        for k in 0..NUM_KINDS {
            if bit(f.dead_kinds(), k) {
                hand[k] = 0;
                cap[k] = 0;
                shape[k] = false;
            }
        }
        let mut kokushi = shape;
        for (k, x) in shape.iter_mut().enumerate() {
            if bit(f.kokushi_only_kinds(), k) {
                *x = false;
            }
        }
        // 7 の種類ごとの分け方（手, 上限）の候補
        let mut splits: Vec<(KindCounts, KindCounts)> = vec![(hand, cap)];
        let sevens: Vec<usize> = (0..NUM_KINDS)
            .filter(|&k| bit(f.seven_kinds(), k) && shape[k])
            .collect();
        for s in sevens {
            let n = s + 2;
            shape[n] = true;
            kokushi[n] = true;
            let total = cap[s];
            let mut cs = vec![0, total];
            if total >= 4 {
                cs.push(2);
            }
            cs.dedup();
            splits = splits
                .into_iter()
                .flat_map(|(h, c)| {
                    cs.iter().map(move |&c7| {
                        let (mut h2, mut c2) = (h, c);
                        let h7 = h[s].min(c7);
                        h2[n] += h[s] - h7;
                        h2[s] = h7;
                        c2[n] += total - c7;
                        c2[s] = c7;
                        (h2, c2)
                    })
                })
                .collect();
        }
        let readings = f.set_readings(self.inp.sets);
        let mut out = Vec::with_capacity(splits.len() * readings.len());
        for sets in &readings {
            for &(h, c) in &splits {
                out.push(YakuDist {
                    inp: self.inp,
                    hand: h,
                    cap: c,
                    exists_shape: shape,
                    exists_kokushi: kokushi,
                    sets_read: Cow::Owned(sets.clone()),
                    quads: f.chiitoi_quads(),
                    views: Vec::new(),
                    sets: self.sets,
                    no_melds: self.no_melds,
                    menzen: self.menzen,
                    reference: self.reference,
                    prep: RefCell::new(Vec::new()),
                    shared: self.shared,
                    std_need: Cell::new(None),
                    iipeikou_need: Cell::new(None),
                });
            }
        }
        out
    }

    /// 7 の読み方を分けた手があれば、その手どうしの一番近いもの（なければ `None`：この手で数える）
    fn over_views(&self, f: impl Fn(&Self) -> i32) -> Option<i32> {
        (!self.views.is_empty()).then(|| self.views.iter().map(f).min().expect("a view"))
    }

    /// `forced`：決まった牌を取った手（その役でしか使わないので、ほかの役と共有するための大きい組の表を作らない）
    fn solve(
        &self,
        hand: &KindCounts,
        cap: &KindCounts,
        spec: &Spec,
        sets: u8,
        pair: u8,
        forced: bool,
    ) -> i32 {
        if self.reference {
            return dp_reference(hand, cap, spec, sets, pair);
        }
        // 足りない枚数が 10 以上と分かれば、欄の値は届かないとき（9）と同じなので、表を作らない
        if quick_lb(hand, spec, sets, pair) >= fast::LIMIT_I32 {
            return INF;
        }
        let mut prep = match self.shared {
            Some(sh) => sh.0.borrow_mut(),
            None => self.prep.borrow_mut(),
        };
        let i = match prep.iter().position(|(s, _)| s == spec) {
            Some(i) => i,
            None => {
                let p = fast::Prepared::new(&self.hand, &self.cap, spec);
                prep.push((spec.clone(), p));
                prep.len() - 1
            }
        };
        prep[i].1.solve(hand, cap, sets, pair, !forced)
    }

    /// 一般形の足りない枚数（4 面子 1 雀頭の形の役は、これより近くならない）
    fn std_lb(&self) -> i32 {
        if let Some(v) = self.std_need.get() {
            return v;
        }
        let v = self.standard();
        self.std_need.set(Some(v));
        v
    }

    fn exists(&self) -> [bool; NUM_KINDS] {
        self.exists_shape
    }

    fn only(&self, f: impl Fn(usize) -> bool) -> [bool; NUM_KINDS] {
        let mut a = self.exists_shape;
        for (k, x) in a.iter_mut().enumerate() {
            *x = *x && f(k);
        }
        a
    }

    fn run(&self, spec: &Spec) -> i32 {
        self.solve(&self.hand, &self.cap, spec, self.sets, 1, false)
    }

    /// 決まった牌（`need`、面子 `n_sets` 個・雀頭 `n_pairs` 個分）を先に取り、残りを `spec` で
    /// `bound` 以上にしかならない（決まった牌だけで `bound` 以上足りない）ときは計算せずに INF（最小を探すときの枝刈り。答えは変わらない）
    fn run_forced(
        &self,
        spec: &Spec,
        need: &KindCounts,
        n_sets: u8,
        n_pairs: u8,
        bound: i32,
    ) -> i32 {
        if n_sets > self.sets || n_pairs > 1 {
            return INF;
        }
        match take_forced(&self.hand, &self.cap, need) {
            None => INF,
            Some(f)
                if f.cost + quick_lb(&f.hand, spec, self.sets - n_sets, 1 - n_pairs) >= bound =>
            {
                INF
            }
            Some(f) => f.cost.saturating_add(self.solve(
                &f.hand,
                &f.cap,
                spec,
                self.sets - n_sets,
                1 - n_pairs,
                true,
            )),
        }
    }

    fn melds_all(&self, f: impl Fn(&OpenSet) -> bool) -> bool {
        self.sets_read.iter().all(f)
    }

    /// 全部の欄（足りない枚数 − 1、届かなければ [`YAKU_IMPOSSIBLE`]）
    pub fn all(&self) -> [i8; FAMILIES] {
        self.all_skipping([false; FAMILIES])
    }

    /// 打牌の候補の手の全部の欄。`before` は切る前の手（この手 ＋ 切った牌 1 枚、切った牌はこの手では見えている牌に入る）の [`Self::all`]。
    /// 1 枚切ると足りない枚数は同じか 1 増えるだけなので、切る前に届かない（[`YAKU_IMPOSSIBLE`]）欄は計算せずに届かない
    pub fn all_after_discard(&self, before: &[i8; FAMILIES]) -> [i8; FAMILIES] {
        self.all_skipping(before.map(|v| v == YAKU_IMPOSSIBLE))
    }

    /// 欄 `f`（[`FAMILY_NAMES`] の順）の足りない枚数（届かなければ INF 以上）
    pub fn family(&self, f: usize) -> i32 {
        match f {
            0 => self.standard(),
            1 => self.chiitoi(),
            2 => self.tanyao(),
            3 => self.yakuhai(),
            4 => self.pinfu(),
            5 => self.iipeikou(),
            6 => self.ryanpeikou(),
            7 => self.chanta(false),
            8 => self.chanta(true),
            9 => self.ittsu(),
            10 => self.sanshoku_doukou(),
            11 => self.toitoi(),
            12 => self.sanankou(),
            13 => self.shousangen(),
            14 => self.honroutou(),
            15 => self.honitsu(false),
            16 => self.honitsu(true),
            17 => self.kokushi(),
            18 => self.yakuman(),
            _ => panic!("family {f}"),
        }
    }

    fn all_skipping(&self, skip: [bool; FAMILIES]) -> [i8; FAMILIES] {
        std::array::from_fn(|f| {
            if skip[f] {
                return YAKU_IMPOSSIBLE;
            }
            to_value(self.family(f))
        })
    }

    pub fn standard(&self) -> i32 {
        if let Some(v) = self.over_views(Self::standard) {
            return v;
        }
        self.run(&Spec::new(self.exists()))
    }

    pub fn chiitoi(&self) -> i32 {
        if let Some(v) = self.over_views(Self::chiitoi) {
            return v;
        }
        if !self.no_melds {
            return INF;
        }
        chiitoi_need(&self.hand, &self.cap, &self.exists(), self.quads)
    }

    pub fn tanyao(&self) -> i32 {
        if let Some(v) = self.over_views(Self::tanyao) {
            return v;
        }
        let melds_ok = self.melds_all(|s| set_kinds(s).iter().all(|&k| is_simple(k)));
        if !melds_ok || !(self.menzen || self.inp.kuitan) {
            return INF;
        }
        let allow = self.only(is_simple);
        let spec = Spec::new(allow);
        let mut n = self.run(&spec);
        if self.no_melds {
            n = n.min(chiitoi_need(&self.hand, &self.cap, &allow, self.quads));
        }
        n
    }

    pub fn yakuhai(&self) -> i32 {
        if let Some(v) = self.over_views(Self::yakuhai) {
            return v;
        }
        if self
            .sets_read
            .iter()
            .any(|s| is_triplet(s) && self.inp.yakuhai[s.tile.index()])
        {
            return self.standard();
        }
        let mut spec = Spec::new(self.exists());
        spec.need_yakuhai = true;
        spec.yakuhai = kinds_of(&self.inp.yakuhai);
        self.run(&spec)
    }

    pub fn pinfu(&self) -> i32 {
        if let Some(v) = self.over_views(Self::pinfu) {
            return v;
        }
        if !self.no_melds {
            return INF;
        }
        let mut spec = Spec::new(self.exists()).no_trip();
        spec.pair &= !kinds_of(&self.inp.yakuhai);
        self.run(&spec)
    }

    fn seq_starts(&self) -> Vec<usize> {
        let s = Spec::new(self.exists());
        (0..HONOR).filter(|&k| has(s.seq, k)).collect()
    }

    pub fn iipeikou(&self) -> i32 {
        if let Some(v) = self.over_views(Self::iipeikou) {
            return v;
        }
        if let Some(v) = self.iipeikou_need.get() {
            return v;
        }
        let v = self.iipeikou_calc();
        self.iipeikou_need.set(Some(v));
        v
    }

    fn iipeikou_calc(&self) -> i32 {
        if !self.menzen {
            return INF;
        }

        let lb = self.std_lb();
        let spec = Spec::new(self.exists());
        let mut best = INF;
        for (c, s) in self.peikou_starts() {
            // 決まった牌の足りない枚数（ちょうど c）だけで今の最良に届かない。並びは c の小さい順なので、後も同じ
            if c >= best {
                break;
            }
            let mut need = [0u8; NUM_KINDS];
            for d in 0..3 {
                need[s + d] += 2;
            }
            best = best.min(self.run_forced(&spec, &need, 2, 0, best));
            if best <= lb {
                break;
            }
        }
        best
    }

    /// 順子の始まりと、その順子 2 つ分の決まった牌の足りない枚数（上限で置けない始まりは除く）。足りない枚数の小さい順
    fn peikou_starts(&self) -> Vec<(i32, usize)> {
        let mut v: Vec<(i32, usize)> = self
            .seq_starts()
            .into_iter()
            .filter(|&s| (0..3).all(|d| self.cap[s + d] >= 2))
            .map(|s| {
                let c = (0..3)
                    .map(|d| i32::from(2u8.saturating_sub(self.hand[s + d])))
                    .sum();
                (c, s)
            })
            .collect();
        v.sort_unstable();
        v
    }

    pub fn ryanpeikou(&self) -> i32 {
        if let Some(v) = self.over_views(Self::ryanpeikou) {
            return v;
        }
        if !self.no_melds {
            return INF;
        }
        // 二盃口の手は一盃口の手でもあるので、一盃口より近くならない
        let lb = self.iipeikou();
        let spec = Spec::new(self.exists());
        let starts = self.peikou_starts();
        let mut best = INF;
        for (i, &(c1, s1)) in starts.iter().enumerate() {
            if 2 * c1 >= best {
                break;
            }
            for &(c2, s2) in &starts[i..] {
                // 2 つの順子の決まった牌の足りない枚数は c1 + c2 以上（重なる種類では 4 枚要るので、もっと多い）
                if c1 + c2 >= best {
                    break;
                }
                let mut need = [0u8; NUM_KINDS];
                for d in 0..3 {
                    need[s1 + d] += 2;
                    need[s2 + d] += 2;
                }
                best = best.min(self.run_forced(&spec, &need, 4, 0, best));
                if best <= lb {
                    return best;
                }
            }
        }
        best
    }

    /// 混全帯么九（`pure` なら純全帯么九）：全部の面子・雀頭に么九牌、順子が 1 つ以上
    pub fn chanta(&self, pure: bool) -> i32 {
        if let Some(v) = self.over_views(|y| y.chanta(pure)) {
            return v;
        }
        let ok = |k: usize| if pure { is_terminal(k) } else { is_yaochu(k) };
        let melds_ok = self.melds_all(|s| {
            let k = s.tile.index();
            if s.kind == OpenKind::Chi {
                k % 9 == 0 || k % 9 == 6
            } else {
                ok(k)
            }
        });
        if !melds_ok {
            return INF;
        }
        let allow = if pure {
            self.only(|k| k < HONOR)
        } else {
            self.exists()
        };
        let mut spec = Spec::new(allow);
        spec.seq &= kinds_where(|k| k % 9 == 0 || k % 9 == 6);
        let ok_kinds = kinds_where(ok);
        spec.trip &= ok_kinds;
        spec.pair &= ok_kinds;
        let chi = self.sets_read.iter().any(|s| s.kind == OpenKind::Chi);
        spec.min_seqs = if chi { 0 } else { 1 };
        self.run(&spec)
    }

    pub fn ittsu(&self) -> i32 {
        if let Some(v) = self.over_views(Self::ittsu) {
            return v;
        }
        let lb = self.std_lb();
        let spec = Spec::new(self.exists());
        let mut best = INF;
        for s in 0..3usize {
            if !(s * 9..s * 9 + 9).all(|k| self.exists_shape[k]) {
                continue;
            }
            let mut need = [0u8; NUM_KINDS];
            let mut n = 0u8;
            for start in [0usize, 3, 6] {
                let k = s * 9 + start;
                if self
                    .sets_read
                    .iter()
                    .any(|x| x.kind == OpenKind::Chi && x.tile.index() == k)
                {
                    continue;
                }
                n += 1;
                for d in 0..3 {
                    need[k + d] += 1;
                }
            }
            best = best.min(self.run_forced(&spec, &need, n, 0, best));
            if best <= lb {
                break;
            }
        }
        best
    }

    pub fn sanshoku_doukou(&self) -> i32 {
        if let Some(v) = self.over_views(Self::sanshoku_doukou) {
            return v;
        }
        let lb = self.std_lb();
        let spec = Spec::new(self.exists());
        let mut best = INF;
        for r in 0..9usize {
            if !(0..3).all(|s| self.exists_shape[s * 9 + r]) {
                continue;
            }
            let mut need = [0u8; NUM_KINDS];
            let mut n = 0u8;
            for s in 0..3 {
                let k = s * 9 + r;
                if self
                    .sets_read
                    .iter()
                    .any(|x| is_triplet(x) && x.tile.index() == k)
                {
                    continue;
                }
                n += 1;
                need[k] = 3;
            }
            best = best.min(self.run_forced(&spec, &need, n, 0, best));
            if best <= lb {
                break;
            }
        }
        best
    }

    pub fn toitoi(&self) -> i32 {
        if let Some(v) = self.over_views(Self::toitoi) {
            return v;
        }
        if !self.melds_all(is_triplet) {
            return INF;
        }
        self.run(&Spec::new(self.exists()).no_seq())
    }

    pub fn sanankou(&self) -> i32 {
        if let Some(v) = self.over_views(Self::sanankou) {
            return v;
        }
        let ankan = self
            .sets_read
            .iter()
            .filter(|s| s.kind == OpenKind::Ankan)
            .count() as u8;
        let mut spec = Spec::new(self.exists());
        spec.min_trips = 3u8.saturating_sub(ankan);
        self.run(&spec)
    }

    /// 決まった刻子（副露にあれば済み）と雀頭
    fn honor_forced(&self, trips: &[usize], pair: Option<usize>, spec: &Spec, bound: i32) -> i32 {
        let mut need = [0u8; NUM_KINDS];
        let mut n = 0u8;
        for &k in trips {
            if self
                .sets_read
                .iter()
                .any(|x| is_triplet(x) && x.tile.index() == k)
            {
                continue;
            }
            n += 1;
            need[k] = 3;
        }
        let mut np = 0;
        if let Some(k) = pair {
            if self.sets_read.iter().any(|x| x.tile.index() == k) {
                return INF;
            }
            need[k] += 2;
            np = 1;
        }
        self.run_forced(spec, &need, n, np, bound)
    }

    pub fn shousangen(&self) -> i32 {
        if let Some(v) = self.over_views(Self::shousangen) {
            return v;
        }
        if !DRAGONS.iter().all(|&k| self.exists_shape[k]) {
            return INF;
        }
        let spec = Spec::new(self.exists());
        let mut best = INF;
        for &p in &DRAGONS {
            let trips: Vec<usize> = DRAGONS.iter().copied().filter(|&k| k != p).collect();
            best = best.min(self.honor_forced(&trips, Some(p), &spec, best));
        }
        best
    }

    pub fn honroutou(&self) -> i32 {
        if let Some(v) = self.over_views(Self::honroutou) {
            return v;
        }
        if !self.melds_all(|s| is_triplet(s) && is_yaochu(s.tile.index())) {
            return INF;
        }
        let allow = self.only(is_yaochu);
        let mut n = self.run(&Spec::new(allow).no_seq());
        if self.no_melds {
            n = n.min(chiitoi_need(&self.hand, &self.cap, &allow, self.quads));
        }
        n
    }

    /// 混一色（`pure` なら清一色）。色ごとの一番近いもの
    pub fn honitsu(&self, pure: bool) -> i32 {
        if let Some(v) = self.over_views(|y| y.honitsu(pure)) {
            return v;
        }
        let mut best = INF;
        for s in 0..3usize {
            let in_suit = |k: usize| k < HONOR && k / 9 == s;
            if !(s * 9..s * 9 + 9).any(|k| self.exists_shape[k]) {
                continue;
            }
            let ok = |k: usize| in_suit(k) || (!pure && k >= HONOR);
            if !self.melds_all(|x| set_kinds(x).iter().all(|&k| ok(k))) {
                continue;
            }
            let allow = self.only(ok);
            let mut n = self.run(&Spec::new(allow));
            if self.no_melds {
                n = n.min(chiitoi_need(&self.hand, &self.cap, &allow, self.quads));
            }
            best = best.min(n);
        }
        best
    }

    pub fn kokushi(&self) -> i32 {
        if let Some(v) = self.over_views(Self::kokushi) {
            return v;
        }
        if !self.no_melds {
            return INF;
        }
        let kinds: Vec<usize> = (0..NUM_KINDS)
            .filter(|&k| is_yaochu(k) && self.exists_kokushi[k])
            .collect();
        if kinds.iter().any(|&k| self.cap[k] == 0) {
            return INF;
        }
        let missing: i32 = kinds
            .iter()
            .map(|&k| i32::from(1u8.saturating_sub(self.hand[k])))
            .sum();
        let extra = if kinds.iter().any(|&k| self.hand[k] >= 2) {
            0
        } else if kinds.iter().any(|&k| self.cap[k] >= 2) {
            1
        } else {
            return INF;
        };
        missing + extra
    }

    /// 役満のまとめ（国士無双は別の欄）：大三元・四暗刻・小四喜・大四喜・字一色・清老頭・緑一色・九蓮宝燈の一番近いもの
    pub fn yakuman(&self) -> i32 {
        if let Some(v) = self.over_views(Self::yakuman) {
            return v;
        }
        self.yakuman_of(true)
    }

    /// 四暗刻を除いた役満のまとめ（フィーバーの打点の見込みで、四暗刻だけで届く手〔`yakuman.suuankou_han` 翻〕とほかの役満
    /// 〔`yakuman.han_value` 翻〕を分ける。オーナー 2026-12-26）
    pub fn yakuman_but_suuankou(&self) -> i32 {
        if let Some(v) = self.over_views(Self::yakuman_but_suuankou) {
            return v;
        }
        self.yakuman_of(false)
    }

    fn yakuman_of(&self, suuankou: bool) -> i32 {
        let ex = self.exists();
        let free = Spec::new(ex);
        let mut best = INF;
        // 大三元
        if DRAGONS.iter().all(|&k| ex[k]) {
            best = best.min(self.honor_forced(&DRAGONS, None, &free, best));
        }
        // 四暗刻（副露は暗槓だけ）
        if suuankou && self.menzen {
            best = best.min(self.run(&Spec::new(ex).no_seq()));
        }
        // 小四喜・大四喜
        if WINDS.iter().all(|&k| ex[k]) {
            best = best.min(self.honor_forced(&WINDS, None, &free, best));
            for &p in &WINDS {
                let trips: Vec<usize> = WINDS.iter().copied().filter(|&k| k != p).collect();
                best = best.min(self.honor_forced(&trips, Some(p), &free, best));
            }
        }
        // 字一色
        if self.melds_all(|s| s.tile.index() >= HONOR) {
            let allow = self.only(|k| k >= HONOR);
            best = best.min(self.run(&Spec::new(allow).no_seq()));
            if self.no_melds {
                best = best.min(chiitoi_need(&self.hand, &self.cap, &allow, self.quads));
            }
        }
        // 清老頭
        if self.melds_all(|s| is_triplet(s) && is_terminal(s.tile.index())) {
            let allow = self.only(is_terminal);
            best = best.min(self.run(&Spec::new(allow).no_seq()));
            // 七対子の形の清老頭（字一色・緑一色と同じく牌の種類だけで決まる役満。オーナー 2026-12-21、FEVER_RULES_PLAN §27.4）。
            // 4 枚使いのないルールでは、老頭牌の 6 種類で 7 つの対子は作れないので、もともと届かない
            if self.no_melds {
                best = best.min(chiitoi_need(&self.hand, &self.cap, &allow, self.quads));
            }
        }
        // 緑一色（2・3・4・6・8 索と發）
        let green = |k: usize| matches!(k, 19 | 20 | 21 | 23 | 25 | 32);
        if self.melds_all(|s| set_kinds(s).iter().all(|&k| green(k))) {
            let allow = self.only(green);
            best = best.min(self.run(&Spec::new(allow)));
            // 七対子の形の緑一色も数える（オーナー 2026-12-21、FEVER_RULES_PLAN §27.4）。
            // 4 枚使いのないルールでは、緑の 6 種類で 7 つの対子は作れないので、もともと届かない
            if self.no_melds {
                best = best.min(chiitoi_need(&self.hand, &self.cap, &allow, self.quads));
            }
        }
        // 九蓮宝燈（門前・副露なし）：1112345678999 ＋ 同じ色の 1 枚
        if self.no_melds {
            for s in 0..3usize {
                if !(s * 9..s * 9 + 9).all(|k| ex[k]) {
                    continue;
                }
                let base = [3u8, 1, 1, 1, 1, 1, 1, 1, 3];
                let mut miss = 0i32;
                let mut ok = true;
                let mut surplus = false;
                let mut room = false;
                for (r, &need) in base.iter().enumerate() {
                    let k = s * 9 + r;
                    if need > self.cap[k] {
                        ok = false;
                    }
                    miss += i32::from(need.saturating_sub(self.hand[k]));
                    surplus |= self.hand[k] > need;
                    room |= self.cap[k] > need;
                }
                if !ok {
                    continue;
                }
                let extra = if surplus {
                    0
                } else if room {
                    1
                } else {
                    continue;
                };
                best = best.min(miss + extra);
            }
        }
        best
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use mj_core::rules::{Rules, presets};
    use mj_core::shanten::ShantenCalc;
    use mj_core::tile::{Tile, TileKind};
    use mj_core::wall::kind_in_use;

    fn counts(s: &str) -> KindCounts {
        let mut c = [0u8; NUM_KINDS];
        for t in s.split_whitespace() {
            c[t.parse::<Tile>().expect("tile").kind().index()] += 1;
        }
        c
    }

    fn input<'a>(rules: &Rules, hand: &str, sets: &'a [OpenSet]) -> DistInput<'a> {
        let hand = counts(hand);
        let mut seen = [0u8; NUM_KINDS];
        for s in sets {
            seen[s.tile.index()] += if s.kind == OpenKind::Pon { 3 } else { 4 };
        }
        DistInput {
            hand,
            sets,
            seen,
            exists: std::array::from_fn(|k| {
                kind_in_use(rules.tiles.manzu, TileKind::new(k as u8).expect("kind"))
            }),
            yakuhai: std::array::from_fn(|k| (31..34).contains(&k) || k == 27),
            kuitan: rules.calls.kuitan,
            forms: Forms::of(rules),
        }
    }

    /// 一般形・七対子・国士無双が、エンジンのシャンテン数（`ShantenCalc::for_rules`）と同じ（見えている牌がない手）
    fn same_as_engine(rules: &Rules, hand: &str) -> [i8; FAMILIES] {
        let inp = input(rules, hand, &[]);
        let d = YakuDist::new(&inp).all();
        let calc = ShantenCalc::for_rules(rules);
        let h = inp.hand;
        assert_eq!(d[0], calc.shanten_standard(&h, 0).min(9), "standard {hand}");
        assert_eq!(d[1], calc.shanten_chiitoi(&h).min(9), "chiitoi {hand}");
        assert_eq!(d[17], calc.shanten_kokushi(&h).min(9), "kokushi {hand}");
        d
    }

    #[test]
    fn fever_kokushi_reads_seven_as_nine_and_uses_one_man() {
        let f = presets::fever_sanma();
        // 1m（国士無双だけ）・7m（9m と読む）で 13 面待ち
        let d = same_as_engine(&f, "1m 7m 1p 9p 1s 9s E S W N P F C");
        assert_eq!(d[17], 0);
        // 1m は面子・雀頭に使えない：1m の刻子は一般形に使わず、面子 1 つと雀頭の 4 枚が足りない
        let d = same_as_engine(&f, "1m 1m 1m 2p 3p 4p 5p 6p 7p 2s 3s 4s E");
        assert_eq!(d[0], 3);
    }

    #[test]
    fn fever_dead_tiles_are_never_used() {
        let f = presets::fever_sanma();
        // フィ萬の対子は雀頭にも面子の一部にもならない：面子 3 つと E E の雀頭のほかに、面子 1 つの 3 枚が足りない
        let d = same_as_engine(&f, "Fm Fm 2p 3p 4p 5p 6p 7p 2s 3s 4s E E");
        assert_eq!(d[0], 2);
        let d = same_as_engine(&f, "Fm Bm 2p 3p 4p 5p 6p 7p 2s 3s 4s E E");
        assert_eq!(d[0], 2);
        // ふつうの牌なら 1 枚足りないだけ（フィ萬の所を 5s 5s に）
        let d = same_as_engine(&f, "5s 5s 2p 3p 4p 5p 6p 7p 2s 3s 4s E E");
        assert_eq!(d[0], 0);
    }

    #[test]
    fn fever_sevens_read_as_nines_for_terminal_yaku() {
        let f = presets::fever_sanma();
        // 7m の刻子を 9m と読むと混老頭・対々和の聴牌。7m のままでは断么九の牌
        let d = same_as_engine(&f, "7m 7m 7m 1p 1p 1p 9s 9s 9s E E S S");
        assert_eq!(d[14], 0, "honroutou");
        assert_eq!(d[11], 0, "toitoi");
        // 鳴いた 7m の刻子も 9m と読む
        let sets = [OpenSet {
            kind: OpenKind::Pon,
            tile: TileKind::new(6).expect("7m"),
        }];
        let inp = input(&f, "1p 1p 1p 9s 9s 9s E E S S", &sets);
        let d = YakuDist::new(&inp).all();
        assert_eq!(d[14], 0, "honroutou with a 7m pon");
        assert_eq!(d[11], 0, "toitoi with a 7m pon");
        // 7m を 7 と読む刻子の断么九（喰いタンあり）
        let inp = input(&f, "2p 3p 4p 5s 6s 7s 3s 3s 4p 4p", &sets);
        let d = YakuDist::new(&inp).all();
        assert_eq!(d[2], 0, "tanyao with a 7m pon");
    }

    #[test]
    fn fever_chiitoi_counts_four_of_a_kind_as_two_pairs() {
        let f = presets::fever_sanma();
        let hand = "1p 1p 1p 1p 2s 2s 3s 3s 4s 4s 5s 5s E";
        let d = same_as_engine(&f, hand);
        assert_eq!(d[1], 0);
        // 4 枚使いのない天鳳三麻では 1p の 4 枚は 1 組だけ：E の対子と、もう 1 種類の対子の 3 枚が足りない
        let d = same_as_engine(&presets::tenhou_sanma(), hand);
        assert_eq!(d[1], 2);
    }

    /// 七対子の形の緑一色・清老頭も役満の欄に数える（オーナー 2026-12-21、FEVER_RULES_PLAN §27.4）
    #[test]
    fn fever_chiitoi_with_quads_counts_for_ryuuiisou_and_chinroutou() {
        let f = presets::fever_sanma();
        // 緑一色の聴牌（22 33 44 6666 88s 發 の 13 枚。發待ち）
        let d = same_as_engine(&f, "2s 2s 3s 3s 4s 4s 6s 6s 6s 6s 8s 8s F");
        assert_eq!(d[18], 0, "ryuuiisou chiitoi");
        // 清老頭の聴牌（1p1p 9p9p 1s1s1s1s 9s 7m7m7m7m。7m を 9m と読む、9s 待ち）
        let d = same_as_engine(&f, "1p 1p 9p 9p 1s 1s 1s 1s 9s 7m 7m 7m 7m");
        assert_eq!(d[18], 0, "chinroutou chiitoi, 7m read as 9m");
        // 7m の対子を 9m と読む清老頭（1p1p1p1p 9p9p9p9p 1s1s 9s 7m7m）
        let d = same_as_engine(&f, "1p 1p 1p 1p 9p 9p 9p 9p 1s 1s 9s 7m 7m");
        assert_eq!(d[18], 0, "chinroutou chiitoi with a 7m pair");
        // 4 枚使いのない天鳳三麻では、同じ緑の手は役満に届かない形のまま（4 枚を 1 組に数える）
        let t = presets::tenhou_sanma();
        let inp = input(&t, "2s 2s 3s 3s 4s 4s 6s 6s 6s 6s 8s 8s F", &[]);
        assert!(YakuDist::new(&inp).all()[18] > 0);
    }

    #[test]
    fn plain_rules_take_the_old_path() {
        let t = presets::tenhou_sanma();
        let a = input(&t, "1m 9m 1p 2p 3p 9p 1s 1s 5s E E P C", &[]);
        assert!(YakuDist::new(&a).views.is_empty());
        let mut b = a.clone();
        b.forms = Forms::default();
        assert_eq!(YakuDist::new(&a).all(), YakuDist::new(&b).all());
        let f = presets::fever_sanma();
        let c = input(&f, "1m 7m 1p 2p 3p 9p 1s 1s 5s E E P C", &[]);
        assert!(!YakuDist::new(&c).views.is_empty());
    }
}
