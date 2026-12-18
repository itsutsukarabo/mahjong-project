//! 役の距離の動的計画の速い形（OBS_V3_DESIGN §C.4、オーナー 2026-12-18 の 7 回目：色ごとの表を組み合わせる形）。
//!
//! 34 種類を、順子がまたがらない 4 つの組（萬子・筒子・索子・字牌）に分け、組ごとに
//! 「面子の数（0〜4）× 雀頭（0・1）× 補助の数」の足りない枚数の最小の表を作り、表どうしを組み合わせる。
//! 補助の数は、役の条件で 1 つだけ使う：手の中の刻子の数（三暗刻、上限まで）・順子があるか（混全帯）・役牌の刻子があるか（役牌）。
//!
//! 組の表は、その組の手の枚数・上限・役の制限で決まるので、スレッドごとの表に覚えて使い回す
//! （打牌の候補どうしは 1 つの組しか違わない）。役の条件ごとに 4 つの組の表と「その組以外を合わせた表」を 1 回作り（[`Prepared`]）、
//! 決まった牌を先に取る形（一盃口・一気通貫など）は、変わった組の表だけを作り直して合わせる。
//! 答えは素朴な形（`dp_reference`）と同じ（テスト `yaku_dist_fast_matches_reference`）。

// 表の添え字（面子・雀頭・補助の数）で回す所が多いので、添え字の回し方をそのまま使う
#![allow(clippy::needless_range_loop)]

use super::{INF, Spec};
use mj_core::tile::KindCounts;
use std::cell::RefCell;
use std::collections::HashMap;
use std::hash::{BuildHasherDefault, Hasher};

/// 表の値の「作れない」（足りない枚数は 14 を超えない）
const NO: u8 = u8::MAX;
/// これ以上足りない形は捨てる：足りない枚数が 10 以上なら、欄の値（足りない枚数 − 1 を 9 で止める）は届かないとき（9）と同じ
const LIMIT: u8 = 10;
pub(super) const LIMIT_I32: i32 = LIMIT as i32;
/// 補助の数の幅（刻子の数 0〜3）
const XN: usize = 4;

/// 組の表：[面子の数][雀頭][補助の数] → 足りない枚数の最小
type Rows = [[[u8; XN]; 2]; 5];

#[derive(Clone, Copy, PartialEq, Eq)]
enum Extra {
    None,
    /// 手の中の刻子の数（`cap` まで数える）
    Trips(u8),
    /// 順子があるか
    Seq,
    /// 役牌の刻子があるか
    Yakuhai,
}

impl Extra {
    fn of(spec: &Spec) -> Extra {
        if spec.min_trips > 0 {
            Extra::Trips(spec.min_trips.min(XN as u8 - 1))
        } else if spec.min_seqs > 0 {
            Extra::Seq
        } else if spec.need_yakuhai {
            Extra::Yakuhai
        } else {
            Extra::None
        }
    }

    fn id(self) -> u128 {
        match self {
            Extra::None => 0,
            Extra::Trips(n) => 1 + u128::from(n),
            Extra::Seq => 5,
            Extra::Yakuhai => 6,
        }
    }

    /// 1 つの組の中で、刻子 `t`・順子の始まり `st` を置いたときの補助の数
    fn step(self, x: usize, t: u8, st: u8, yakuhai: bool) -> usize {
        match self {
            Extra::None => 0,
            Extra::Trips(c) => (x + usize::from(t)).min(usize::from(c)),
            Extra::Seq => x | usize::from(st > 0),
            Extra::Yakuhai => x | usize::from(t > 0 && yakuhai),
        }
    }

    /// 組どうしを合わせたときの補助の数
    fn join(self, x: usize, y: usize) -> usize {
        match self {
            Extra::None => 0,
            Extra::Trips(c) => (x + y).min(usize::from(c)),
            Extra::Seq | Extra::Yakuhai => x | y,
        }
    }

    /// 最後に要る補助の数
    fn want(self) -> usize {
        match self {
            Extra::None => 0,
            Extra::Trips(c) => usize::from(c),
            Extra::Seq | Extra::Yakuhai => 1,
        }
    }
}

/// 1 つの組の入力（種類は `first..first + n`）
#[derive(Clone, Copy)]
struct Group {
    hand: [u8; 9],
    cap: [u8; 9],
    allow: u16,
    seq: u16,
    trip: u16,
    pair: u16,
    yakuhai: u16,
    n: usize,
}

impl Group {
    fn take(hand: &KindCounts, cap: &KindCounts, spec: &Spec, first: usize, n: usize) -> Group {
        let mut g = Group {
            hand: [0; 9],
            cap: [0; 9],
            allow: 0,
            seq: 0,
            trip: 0,
            pair: 0,
            yakuhai: 0,
            n,
        };
        for r in 0..n {
            let k = first + r;
            g.hand[r] = hand[k];
            g.cap[r] = cap[k];
            let bit = 1u16 << r;
            if spec.allow[k] {
                g.allow |= bit;
            }
            if spec.seq[k] {
                g.seq |= bit;
            }
            if spec.trip[k] {
                g.trip |= bit;
            }
            if spec.pair[k] {
                g.pair |= bit;
            }
            if spec.yakuhai[k] {
                g.yakuhai |= bit;
            }
        }
        // 使えない種類（どの順子・刻子・雀頭にも入らない）は、手・上限を見ない（置く枚数がいつも 0）。鍵をそろえて表を使い回す
        let usable = (g.trip | g.pair | g.seq | (g.seq << 1) | (g.seq << 2)) & g.allow;
        g.allow = usable;
        for r in 0..n {
            if usable >> r & 1 == 0 {
                g.hand[r] = 0;
                g.cap[r] = 0;
            }
        }
        g.yakuhai &= g.trip;
        g
    }

    /// この組で補助の数が動かないなら、補助のない表と同じ（鍵をそろえる）
    fn effective(&self, extra: Extra) -> Extra {
        match extra {
            Extra::Yakuhai if self.yakuhai == 0 => Extra::None,
            Extra::Seq if self.seq == 0 => Extra::None,
            Extra::Trips(_) if self.trip == 0 => Extra::None,
            e => e,
        }
    }

    fn key(&self, extra: Extra) -> u128 {
        let mut k: u128 = 0;
        for r in 0..self.n {
            k = (k << 3) | u128::from(self.hand[r].min(7));
            k = (k << 3) | u128::from(self.cap[r].min(7));
        }
        for m in [self.allow, self.seq, self.trip, self.pair, self.yakuhai] {
            k = (k << 9) | u128::from(m & 0x1ff);
        }
        // 54 + 45 = 99 ビット ＋ 補助の種類 3 ビット ＋ 組の大きさ 1 ビット
        (k << 3 | extra.id()) << 1 | u128::from(self.n == 9)
    }

    /// 組の中の動的計画：[順子の繰り越し a][b][面子][雀頭][補助] → 最小の足りない枚数。
    /// 生きている状態（値のある所）だけを並べてなぞる。[`LIMIT`] 枚以上足りない状態は捨てる
    fn rows(&self, extra: Extra) -> Rows {
        const S: usize = 5 * 5 * 5 * 2 * XN;
        let idx = |a: usize, b: usize, m: usize, p: usize, x: usize| {
            (((a * 5 + b) * 5 + m) * 2 + p) * XN + x
        };
        let mut val = [[NO; S]; 2];
        let mut live = [[0u16; S]; 2];
        let mut len = [1usize, 0];
        val[0][0] = 0;
        for r in 0..self.n {
            let (cur, nxt) = (r % 2, 1 - r % 2);
            len[nxt] = 0;
            let bit = 1u16 << r;
            let allow = self.allow & bit != 0;
            let can_seq = self.seq & bit != 0;
            let can_trip = self.trip & bit != 0;
            let can_pair = self.pair & bit != 0;
            let yk = self.yakuhai & bit != 0;
            let (h, c) = (usize::from(self.hand[r]), usize::from(self.cap[r]));
            let c = if allow { c } else { 0 };
            for li in 0..len[cur] {
                let si = usize::from(live[cur][li]);
                let v = val[cur][si];
                val[cur][si] = NO;
                let x = si % XN;
                let p = si / XN % 2;
                let m = si / (XN * 2) % 5;
                let b = si / (XN * 2 * 5) % 5;
                let a = si / (XN * 2 * 25);
                let base = a + b;
                if base > c {
                    continue;
                }
                let max_t = usize::from(can_trip && m < 4);
                for t in 0..=max_t {
                    let max_p = usize::from(can_pair && p == 0);
                    for pp in 0..=max_p {
                        let fixed = base + 3 * t + 2 * pp;
                        if fixed > c {
                            break;
                        }
                        let max_st = if can_seq {
                            (4 - m - t).min(c - fixed)
                        } else {
                            0
                        };
                        for st in 0..=max_st {
                            let cost = v + (fixed + st).saturating_sub(h) as u8;
                            if cost >= LIMIT {
                                break;
                            }
                            let x2 = extra.step(x, t as u8, st as u8, yk);
                            let j = idx(st, a, m + st + t, p + pp, x2);
                            let slot = &mut val[nxt][j];
                            if *slot == NO {
                                live[nxt][len[nxt]] = j as u16;
                                len[nxt] += 1;
                                *slot = cost;
                            } else if cost < *slot {
                                *slot = cost;
                            }
                        }
                    }
                }
            }
        }
        let fin = self.n % 2;
        let mut out: Rows = [[[NO; XN]; 2]; 5];
        for m in 0..5 {
            for p in 0..2 {
                for x in 0..XN {
                    out[m][p][x] = val[fin][idx(0, 0, m, p, x)];
                }
            }
        }
        out
    }
}

/// 鍵（u128）の混ぜ方だけの速いハッシュ（覚えの表を引くのが一番多い）
#[derive(Default)]
struct MixHasher(u64);

impl Hasher for MixHasher {
    fn finish(&self) -> u64 {
        self.0
    }
    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.0 = (self.0.rotate_left(5) ^ u64::from(b)).wrapping_mul(0x517c_c1b7_2722_0a95);
        }
    }
    fn write_u128(&mut self, x: u128) {
        let h = (x as u64) ^ ((x >> 64) as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15);
        let h = (h ^ (h >> 31)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        self.0 = h ^ (h >> 29);
    }
}

type Cache = HashMap<u128, Rows, BuildHasherDefault<MixHasher>>;

thread_local! {
    static CACHE: RefCell<Cache> = RefCell::new(Cache::default());
    static STATS: RefCell<[u64; 4]> = const { RefCell::new([0; 4]) };
}

/// 測る用：[組み合わせの数, 組の表の覚えからの取り出し, 組の表を作った数, Prepared を作った数]（スレッドごと）
#[doc(hidden)]
pub fn stats() -> [u64; 4] {
    STATS.with(|s| *s.borrow())
}

/// 覚えておく表の数の上限（超えたら空にする。1 つ 40 バイトほど）
const CACHE_MAX: usize = 1 << 16;

fn rows_cached(g: &Group, extra: Extra) -> Rows {
    let key = g.key(extra);
    CACHE.with(|c| {
        let mut c = c.borrow_mut();
        if let Some(r) = c.get(&key) {
            STATS.with(|s| s.borrow_mut()[1] += 1);
            return *r;
        }
        STATS.with(|s| s.borrow_mut()[2] += 1);
        let r = g.rows(extra);
        if c.len() >= CACHE_MAX {
            c.clear();
        }
        c.insert(key, r);
        r
    })
}

/// 何も置かない表（使える種類のない組）
const ID: Rows = {
    let mut r = [[[NO; XN]; 2]; 5];
    r[0][0][0] = 0;
    r
};

const GROUPS: [(usize, usize); 4] = [(0, 9), (9, 9), (18, 9), (27, 7)];

/// 2 つの表を合わせた表
fn join(a: &Rows, b: &Rows, extra: Extra) -> Rows {
    let mut out: Rows = [[[NO; XN]; 2]; 5];
    for m1 in 0..5 {
        for p1 in 0..2 {
            for x1 in 0..XN {
                let v1 = a[m1][p1][x1];
                if v1 == NO {
                    continue;
                }
                for m2 in 0..5 - m1 {
                    for p2 in 0..2 - p1 {
                        for x2 in 0..XN {
                            let v2 = b[m2][p2][x2];
                            if v2 == NO {
                                continue;
                            }
                            let v = v1 + v2;
                            if v >= LIMIT {
                                continue;
                            }
                            let slot = &mut out[m1 + m2][p1 + p2][extra.join(x1, x2)];
                            *slot = (*slot).min(v);
                        }
                    }
                }
            }
        }
    }
    out
}

/// 2 つの表を合わせたときの、面子 `sets`・雀頭 `pair`・最後の補助の数の 1 か所だけ
fn pick(a: &Rows, b: &Rows, extra: Extra, sets: usize, pair: usize) -> i32 {
    let want = extra.want();
    let mut best = NO;
    for m1 in 0..=sets {
        for p1 in 0..=pair {
            for x1 in 0..XN {
                let v1 = a[m1][p1][x1];
                if v1 == NO {
                    continue;
                }
                let row = &b[sets - m1][pair - p1];
                for (x2, &v2) in row.iter().enumerate() {
                    if v2 != NO && extra.join(x1, x2) == want {
                        best = best.min(v1 + v2);
                    }
                }
            }
        }
    }
    if best >= LIMIT { INF } else { i32::from(best) }
}

/// 組の 2 つずつの並び（`PAIRS[i]` の 2 つの組を合わせた表を `pair[i]` に持つ）
const PAIRS: [(usize, usize); 6] = [(0, 1), (0, 2), (0, 3), (1, 2), (1, 3), (2, 3)];

fn pair_index(g: usize, h: usize) -> usize {
    let (g, h) = if g < h { (g, h) } else { (h, g) };
    PAIRS.iter().position(|&x| x == (g, h)).unwrap()
}

/// 1 つの役の条件で作った 4 つの組の表と、その組み合わせ（最初に作った手が元。ほかの手は違う組だけ作り直す）
pub(super) struct Prepared {
    spec: Spec,
    extra: Extra,
    hand: KindCounts,
    cap: KindCounts,
    rows: [Rows; 4],
    /// `pair[i]`：`PAIRS[i]` の 2 つの組を合わせた表
    pair: [Rows; 6],
    /// `except[g]`：組 g 以外の 3 つを合わせた表
    except: [Rows; 4],
}

impl Prepared {
    fn group_rows(
        hand: &KindCounts,
        cap: &KindCounts,
        spec: &Spec,
        extra: Extra,
        g: usize,
    ) -> Rows {
        let (first, n) = GROUPS[g];
        let grp = Group::take(hand, cap, spec, first, n);
        if grp.allow == 0 {
            return ID;
        }
        let e = grp.effective(extra);
        // 一般形・三暗刻・平和（刻子なし）の組の表は、刻子の数（3 まで）を数える 1 つの表から作れる（作る表の数を減らす）
        let derivable = grp.pair == grp.allow
            && match e {
                Extra::None => grp.trip == grp.allow || grp.trip == 0,
                Extra::Trips(_) => grp.trip == grp.allow,
                _ => false,
            };
        if !derivable {
            return rows_cached(&grp, e);
        }
        let mut base = Group {
            trip: grp.allow,
            yakuhai: 0,
            ..grp
        };
        base.yakuhai = 0;
        let full = rows_cached(&base, Extra::Trips(XN as u8 - 1));
        let mut out: Rows = [[[NO; XN]; 2]; 5];
        for m in 0..5 {
            for p in 0..2 {
                if grp.trip == 0 {
                    out[m][p][0] = full[m][p][0];
                    continue;
                }
                for x in 0..XN {
                    let to = match e {
                        Extra::Trips(c) => x.min(usize::from(c)),
                        _ => 0,
                    };
                    out[m][p][to] = out[m][p][to].min(full[m][p][x]);
                }
            }
        }
        out
    }

    pub(super) fn new(hand: &KindCounts, cap: &KindCounts, spec: &Spec) -> Prepared {
        let extra = Extra::of(spec);
        let rows: [Rows; 4] = std::array::from_fn(|g| Self::group_rows(hand, cap, spec, extra, g));
        let pair: [Rows; 6] =
            std::array::from_fn(|i| join(&rows[PAIRS[i].0], &rows[PAIRS[i].1], extra));
        // 組 g 以外 ＝ 残りの 2 つの組の表 ＋ もう 1 つの組
        let except: [Rows; 4] = std::array::from_fn(|g| {
            let others: Vec<usize> = (0..4).filter(|&h| h != g).collect();
            join(
                &pair[pair_index(others[0], others[1])],
                &rows[others[2]],
                extra,
            )
        });
        STATS.with(|s| s.borrow_mut()[3] += 1);
        Prepared {
            spec: spec.clone(),
            extra,
            hand: *hand,
            cap: *cap,
            rows,
            pair,
            except,
        }
    }

    /// 手・上限が `new` のときと組単位で違ってよい（違う組だけ表を作り直す）
    pub(super) fn solve(&self, hand: &KindCounts, cap: &KindCounts, sets: u8, pair: u8) -> i32 {
        STATS.with(|s| s.borrow_mut()[0] += 1);
        let (sets, pair) = (usize::from(sets), usize::from(pair));
        let mut changed = [0usize; 4];
        let mut n_changed = 0;
        for (g, &(first, n)) in GROUPS.iter().enumerate() {
            let r = first..first + n;
            if hand[r.clone()] != self.hand[r.clone()] || cap[r.clone()] != self.cap[r] {
                changed[n_changed] = g;
                n_changed += 1;
            }
        }
        let fresh = |g: usize| Self::group_rows(hand, cap, &self.spec, self.extra, g);
        match n_changed {
            0 => pick(&self.except[0], &self.rows[0], self.extra, sets, pair),
            1 => pick(
                &self.except[changed[0]],
                &fresh(changed[0]),
                self.extra,
                sets,
                pair,
            ),
            2 => {
                let (g, h) = (changed[0], changed[1]);
                let others: Vec<usize> = (0..4).filter(|&x| x != g && x != h).collect();
                let gh = join(&fresh(g), &fresh(h), self.extra);
                pick(
                    &self.pair[pair_index(others[0], others[1])],
                    &gh,
                    self.extra,
                    sets,
                    pair,
                )
            }
            _ => {
                let rows: [Rows; 4] = std::array::from_fn(|g| {
                    if changed[..n_changed].contains(&g) {
                        fresh(g)
                    } else {
                        self.rows[g]
                    }
                });
                let r01 = join(&rows[0], &rows[1], self.extra);
                let r23 = join(&rows[2], &rows[3], self.extra);
                pick(&r01, &r23, self.extra, sets, pair)
            }
        }
    }
}
