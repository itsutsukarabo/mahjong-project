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
//! まだ入れていないもの：四麻の三色同順（三麻だけを先に作る）、フィーバーの和了の形（使えない牌・7 の 9 読み）、
//! 平和の聴牌での両面の確かめ（§C.2。聴牌の評価は呼ぶ側が本物の和了の評価で行う）。

use mj_core::tile::{KindCounts, NUM_KINDS};
use mj_core::yaku::{OpenKind, OpenSet};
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

/// 七対子の形（種類の違う 7 つの対子）。`allow` の種類だけ
fn chiitoi_need(hand: &KindCounts, cap: &KindCounts, allow: &[bool; NUM_KINDS]) -> i32 {
    let mut costs: Vec<i32> = (0..NUM_KINDS)
        .filter(|&k| allow[k] && cap[k] >= 2)
        .map(|k| i32::from(2u8.saturating_sub(hand[k])))
        .collect();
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
    cap: KindCounts,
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
        let mut cap = [0u8; NUM_KINDS];
        for k in 0..NUM_KINDS {
            if inp.exists[k] {
                cap[k] = 4u8.saturating_sub(inp.seen[k]);
            }
        }
        YakuDist {
            inp,
            cap,
            sets: 4u8.saturating_sub(inp.sets.len() as u8),
            no_melds: inp.sets.is_empty(),
            menzen: inp.sets.iter().all(|s| s.kind == OpenKind::Ankan),
            reference: false,
            prep: RefCell::new(Vec::new()),
            shared: None,
            std_need: Cell::new(None),
            iipeikou_need: Cell::new(None),
        }
    }

    /// 組の表を `shared` で共有する（1 回の判断の、今の手と打牌の候補ごとの手。どの手にも正しい：表は手・上限の違う組だけ作り直す。
    /// 速いのは、手どうしが少しの組しか違わないとき）
    pub fn with_shared(inp: &'a DistInput<'a>, shared: &'a Shared) -> Self {
        YakuDist {
            shared: Some(shared),
            ..Self::new(inp)
        }
    }

    /// 答え合わせ用：同じ役の条件を、素朴な動的計画（[`dp_reference`]）で計算する。速い形との突き合わせのテストだけに使う
    pub fn new_reference(inp: &'a DistInput<'a>) -> Self {
        YakuDist {
            reference: true,
            ..Self::new(inp)
        }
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
                let p = fast::Prepared::new(&self.inp.hand, &self.cap, spec);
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
        self.inp.exists
    }

    fn only(&self, f: impl Fn(usize) -> bool) -> [bool; NUM_KINDS] {
        let mut a = self.inp.exists;
        for (k, x) in a.iter_mut().enumerate() {
            *x = *x && f(k);
        }
        a
    }

    fn run(&self, spec: &Spec) -> i32 {
        self.solve(&self.inp.hand, &self.cap, spec, self.sets, 1, false)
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
        match take_forced(&self.inp.hand, &self.cap, need) {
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
        self.inp.sets.iter().all(f)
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
        self.run(&Spec::new(self.exists()))
    }

    pub fn chiitoi(&self) -> i32 {
        if !self.no_melds {
            return INF;
        }
        chiitoi_need(&self.inp.hand, &self.cap, &self.exists())
    }

    pub fn tanyao(&self) -> i32 {
        let melds_ok = self.melds_all(|s| set_kinds(s).iter().all(|&k| is_simple(k)));
        if !melds_ok || !(self.menzen || self.inp.kuitan) {
            return INF;
        }
        let allow = self.only(is_simple);
        let spec = Spec::new(allow);
        let mut n = self.run(&spec);
        if self.no_melds {
            n = n.min(chiitoi_need(&self.inp.hand, &self.cap, &allow));
        }
        n
    }

    pub fn yakuhai(&self) -> i32 {
        if self
            .inp
            .sets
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
                    .map(|d| i32::from(2u8.saturating_sub(self.inp.hand[s + d])))
                    .sum();
                (c, s)
            })
            .collect();
        v.sort_unstable();
        v
    }

    pub fn ryanpeikou(&self) -> i32 {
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
        let chi = self.inp.sets.iter().any(|s| s.kind == OpenKind::Chi);
        spec.min_seqs = if chi { 0 } else { 1 };
        self.run(&spec)
    }

    pub fn ittsu(&self) -> i32 {
        let lb = self.std_lb();
        let spec = Spec::new(self.exists());
        let mut best = INF;
        for s in 0..3usize {
            if !(s * 9..s * 9 + 9).all(|k| self.inp.exists[k]) {
                continue;
            }
            let mut need = [0u8; NUM_KINDS];
            let mut n = 0u8;
            for start in [0usize, 3, 6] {
                let k = s * 9 + start;
                if self
                    .inp
                    .sets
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
        let lb = self.std_lb();
        let spec = Spec::new(self.exists());
        let mut best = INF;
        for r in 0..9usize {
            if !(0..3).all(|s| self.inp.exists[s * 9 + r]) {
                continue;
            }
            let mut need = [0u8; NUM_KINDS];
            let mut n = 0u8;
            for s in 0..3 {
                let k = s * 9 + r;
                if self
                    .inp
                    .sets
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
        if !self.melds_all(is_triplet) {
            return INF;
        }
        self.run(&Spec::new(self.exists()).no_seq())
    }

    pub fn sanankou(&self) -> i32 {
        let ankan = self
            .inp
            .sets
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
                .inp
                .sets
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
            if self.inp.sets.iter().any(|x| x.tile.index() == k) {
                return INF;
            }
            need[k] += 2;
            np = 1;
        }
        self.run_forced(spec, &need, n, np, bound)
    }

    pub fn shousangen(&self) -> i32 {
        if !DRAGONS.iter().all(|&k| self.inp.exists[k]) {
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
        if !self.melds_all(|s| is_triplet(s) && is_yaochu(s.tile.index())) {
            return INF;
        }
        let allow = self.only(is_yaochu);
        let mut n = self.run(&Spec::new(allow).no_seq());
        if self.no_melds {
            n = n.min(chiitoi_need(&self.inp.hand, &self.cap, &allow));
        }
        n
    }

    /// 混一色（`pure` なら清一色）。色ごとの一番近いもの
    pub fn honitsu(&self, pure: bool) -> i32 {
        let mut best = INF;
        for s in 0..3usize {
            let in_suit = |k: usize| k < HONOR && k / 9 == s;
            if !(s * 9..s * 9 + 9).any(|k| self.inp.exists[k]) {
                continue;
            }
            let ok = |k: usize| in_suit(k) || (!pure && k >= HONOR);
            if !self.melds_all(|x| set_kinds(x).iter().all(|&k| ok(k))) {
                continue;
            }
            let allow = self.only(ok);
            let mut n = self.run(&Spec::new(allow));
            if self.no_melds {
                n = n.min(chiitoi_need(&self.inp.hand, &self.cap, &allow));
            }
            best = best.min(n);
        }
        best
    }

    pub fn kokushi(&self) -> i32 {
        if !self.no_melds {
            return INF;
        }
        let kinds: Vec<usize> = (0..NUM_KINDS)
            .filter(|&k| is_yaochu(k) && self.inp.exists[k])
            .collect();
        if kinds.iter().any(|&k| self.cap[k] == 0) {
            return INF;
        }
        let missing: i32 = kinds
            .iter()
            .map(|&k| i32::from(1u8.saturating_sub(self.inp.hand[k])))
            .sum();
        let extra = if kinds.iter().any(|&k| self.inp.hand[k] >= 2) {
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
        let ex = self.exists();
        let free = Spec::new(ex);
        let mut best = INF;
        // 大三元
        if DRAGONS.iter().all(|&k| ex[k]) {
            best = best.min(self.honor_forced(&DRAGONS, None, &free, best));
        }
        // 四暗刻（副露は暗槓だけ）
        if self.menzen {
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
                best = best.min(chiitoi_need(&self.inp.hand, &self.cap, &allow));
            }
        }
        // 清老頭
        if self.melds_all(|s| is_triplet(s) && is_terminal(s.tile.index())) {
            best = best.min(self.run(&Spec::new(self.only(is_terminal)).no_seq()));
        }
        // 緑一色（2・3・4・6・8 索と發）
        let green = |k: usize| matches!(k, 19 | 20 | 21 | 23 | 25 | 32);
        if self.melds_all(|s| set_kinds(s).iter().all(|&k| green(k))) {
            let allow = self.only(green);
            best = best.min(self.run(&Spec::new(allow)));
            if self.no_melds {
                best = best.min(chiitoi_need(&self.inp.hand, &self.cap, &allow));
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
                    miss += i32::from(need.saturating_sub(self.inp.hand[k]));
                    surplus |= self.inp.hand[k] > need;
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
