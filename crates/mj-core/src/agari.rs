//! 和了形の判定・待ち・面子への分解。
//!
//! 局進行で毎打牌に使うので速さを優先する：
//! - 数牌は色ごとに、9種の枚数を5進数にした番号で表を引く（`5^9` 通り）。
//!   表には「面子だけに分けられる」「面子＋雀頭1つに分けられる」と、
//!   「1枚足すとそうなる牌」を持たせ、和了・聴牌・待ちを色の組み合わせだけで求める
//! - 字牌（三麻で使わない 2m〜8m は枚数が常に0なので、萬子の表がそのまま 1m・9m を字牌と同じに扱う）は種類ごとに数える
//! - 役と符を数えるための面子の分解は、和了した手だけで全列挙する（[`decompose`]）
//!
//! 待ちの定義（D-018：残り枚数を考えない）：[`waits`] は「1枚足すと和了形になる種類」で、
//! 手の中に4枚ある種類（5枚目）は含めない（majiang-core の `Util.tingpai` と同じ）。
//! 5枚目を待つ形も聴牌とするかは [`is_tenpai`]（形式聴牌、`draws.keishiki_tenpai`）。

use crate::tile::{KindCounts, NUM_KINDS, TileKind};
use std::sync::OnceLock;

const SUIT_STATES: usize = 1_953_125; // 5^9

/// 面子だけに分けられる
const F_M: u32 = 1;
/// 面子＋雀頭に分けられる
const F_P: u32 = 2;
/// 1枚足すと面子だけになる牌（9 ビット）
const W_M_SHIFT: u32 = 2;
/// 1枚足すと面子＋雀頭になる牌（9 ビット）
const W_P_SHIFT: u32 = 11;

struct Tables {
    suit: Vec<u32>,
}

fn tables() -> &'static Tables {
    static T: OnceLock<Tables> = OnceLock::new();
    T.get_or_init(build_tables)
}

fn encode(c: &[u8]) -> usize {
    c.iter()
        .rev()
        .fold(0usize, |acc, &n| acc * 5 + usize::from(n))
}

fn build_tables() -> Tables {
    let mut suit = vec![0u32; SUIT_STATES];
    // 面子（刻子 9 種・順子 7 種）を最大4つ、昇順に選んで並べた形を全部作る
    let mut melds: Vec<[u8; 9]> = Vec::new();
    for i in 0..9 {
        let mut m = [0u8; 9];
        m[i] = 3;
        melds.push(m);
    }
    for i in 0..7 {
        let mut m = [0u8; 9];
        m[i] = 1;
        m[i + 1] = 1;
        m[i + 2] = 1;
        melds.push(m);
    }
    fn rec(melds: &[[u8; 9]], start: usize, depth: usize, c: &mut [u8; 9], suit: &mut [u32]) {
        suit[encode(c)] |= F_M;
        // 雀頭を足した形
        for p in 0..9 {
            if c[p] + 2 <= 4 {
                c[p] += 2;
                suit[encode(c)] |= F_P;
                c[p] -= 2;
            }
        }
        if depth == 4 {
            return;
        }
        for (mi, m) in melds.iter().enumerate().skip(start) {
            if (0..9).all(|k| c[k] + m[k] <= 4) {
                for k in 0..9 {
                    c[k] += m[k];
                }
                rec(melds, mi, depth + 1, c, suit);
                for k in 0..9 {
                    c[k] -= m[k];
                }
            }
        }
    }
    rec(&melds, 0, 0, &mut [0u8; 9], &mut suit);
    // 1枚足すと和了形の部分になる牌
    let mut c = [0u8; 9];
    for idx in 0..SUIT_STATES {
        let mut x = idx;
        let mut total = 0;
        for slot in c.iter_mut() {
            *slot = (x % 5) as u8;
            x /= 5;
            total += *slot;
        }
        if total > 13 {
            continue;
        }
        let mut wm = 0u32;
        let mut wp = 0u32;
        let mut pow = 1usize;
        for (k, &ck) in c.iter().enumerate() {
            if ck < 4 {
                let f = suit[idx + pow];
                if f & F_M != 0 {
                    wm |= 1 << k;
                }
                if f & F_P != 0 {
                    wp |= 1 << k;
                }
            }
            pow *= 5;
        }
        suit[idx] |= (wm << W_M_SHIFT) | (wp << W_P_SHIFT);
    }
    Tables { suit }
}

/// 色ごと・字牌の種類ごとの「部分」の状態（`F_M`/`F_P` と、1枚足したときの待ち）。
#[derive(Clone, Copy)]
struct Part {
    flags: u32,
    /// 1枚足すと面子だけ（34 種のビット）
    wait_m: u64,
    /// 1枚足すと面子＋雀頭
    wait_p: u64,
}

fn parts(c: &KindCounts) -> [Part; 10] {
    let t = tables();
    let mut out = [Part {
        flags: 0,
        wait_m: 0,
        wait_p: 0,
    }; 10];
    for (s, slot) in out.iter_mut().enumerate().take(3) {
        let v = t.suit[encode(&c[s * 9..s * 9 + 9])];
        *slot = Part {
            flags: v & (F_M | F_P),
            wait_m: u64::from((v >> W_M_SHIFT) & 0x1ff) << (s * 9),
            wait_p: u64::from((v >> W_P_SHIFT) & 0x1ff) << (s * 9),
        };
    }
    // 字牌は7種を1つの部分にまとめる（雀頭は高々1つ）
    let mut m_ok = true;
    let mut pairs = 0;
    let mut singles = 0u64;
    let mut doubles = 0u64;
    for (k, &ck) in c.iter().enumerate().skip(27) {
        match ck {
            0 | 3 => {}
            2 => {
                pairs += 1;
                doubles |= 1 << k;
            }
            1 => {
                m_ok = false;
                singles |= 1 << k;
            }
            _ => {
                m_ok = false;
                singles |= 1 << 63; // 4枚：字牌では和了形にならない（印だけ付ける）
            }
        }
    }
    let four = singles & (1 << 63) != 0;
    let singles = singles & !(1 << 63);
    let mut h = Part {
        flags: 0,
        wait_m: 0,
        wait_p: 0,
    };
    if !four {
        let n_single = singles.count_ones();
        if m_ok && pairs == 0 {
            h.flags |= F_M;
        }
        if m_ok && pairs == 1 {
            h.flags |= F_P;
        }
        // 1枚足す：対子 → 刻子、孤立 → 対子
        if n_single == 0 && pairs == 1 {
            h.wait_m |= doubles;
        }
        if n_single == 0 && pairs == 2 {
            h.wait_p |= doubles;
        }
        if n_single == 1 && pairs == 0 {
            h.wait_p |= singles;
        }
    }
    out[3] = h;
    // 残りの枠は使わない（面子だけ扱い）
    for slot in out.iter_mut().skip(4) {
        slot.flags = F_M;
    }
    out
}

/// 一般形（4面子1雀頭。副露の分は面子が少なくてよい）の和了形か。
///
/// 同じ種類が 5 枚ある手（白ポッチを 5 枚目の牌として数えるとき、段 F1-4）は表の番号にできないので、分解して調べる。
pub fn is_standard_agari(c: &KindCounts) -> bool {
    if c.iter().any(|&n| n > 4) {
        return !decompose(c).is_empty();
    }
    let p = parts(c);
    let mut pair_used = false;
    for x in &p[..4] {
        if x.flags & F_M != 0 {
            continue;
        }
        if x.flags & F_P != 0 && !pair_used {
            pair_used = true;
            continue;
        }
        return false;
    }
    pair_used
}

pub fn is_chiitoi(c: &KindCounts) -> bool {
    c.iter().filter(|&&n| n == 2).count() == 7
}

pub fn is_kokushi(c: &KindCounts) -> bool {
    let mut pair = false;
    for k in TileKind::all() {
        let n = c[k.index()];
        if k.is_terminal_or_honor() {
            match n {
                1 => {}
                2 if !pair => pair = true,
                _ => return false,
            }
        } else if n != 0 {
            return false;
        }
    }
    pair
}

/// 和了形か（門前なら七対子・国士無双も）。`c` は 3n+2 枚。
pub fn is_agari(c: &KindCounts, closed: bool) -> bool {
    is_standard_agari(c) || (closed && (is_chiitoi(c) || is_kokushi(c)))
}

/// 一般形の待ち（34 種のビット）。`c` は 3n+1 枚。
pub fn standard_waits(c: &KindCounts) -> u64 {
    let p = parts(c);
    let mut waits = 0u64;
    for s in 0..4 {
        // 部分 s に1枚足し、ほかの部分はそのまま
        let others_m = (0..4).filter(|&t| t != s).all(|t| p[t].flags & F_M != 0);
        if others_m {
            waits |= p[s].wait_p;
        }
        for q in (0..4).filter(|&q| q != s) {
            if p[q].flags & F_P != 0
                && (0..4)
                    .filter(|&t| t != s && t != q)
                    .all(|t| p[t].flags & F_M != 0)
            {
                waits |= p[s].wait_m;
            }
        }
    }
    waits
}

/// 待ち（34 種のビット）。門前なら七対子・国士無双の待ちも含む。手の中に4枚ある種類は含まない。
pub fn waits(c: &KindCounts, closed: bool) -> u64 {
    let mut w = standard_waits(c);
    if closed {
        let total: u32 = c.iter().map(|&n| u32::from(n)).sum();
        if total == 13 {
            // 七対子：対子6つ＋孤立1つ（4枚使いは認めない）
            let pairs = c.iter().filter(|&&n| n == 2).count();
            let singles: Vec<usize> = (0..NUM_KINDS).filter(|&k| c[k] == 1).collect();
            if pairs == 6 && singles.len() == 1 {
                w |= 1 << singles[0];
            }
            // 国士無双
            let yao: Vec<usize> = TileKind::all()
                .filter(|k| k.is_terminal_or_honor())
                .map(|k| k.index())
                .collect();
            if (0..NUM_KINDS).all(|k| yao.contains(&k) || c[k] == 0) {
                let missing: Vec<usize> = yao.iter().copied().filter(|&k| c[k] == 0).collect();
                let has_pair = yao.iter().any(|&k| c[k] == 2);
                if yao.iter().all(|&k| c[k] <= 2) {
                    if missing.is_empty() {
                        for k in &yao {
                            w |= 1 << k;
                        }
                    } else if missing.len() == 1 && has_pair {
                        w |= 1 << missing[0];
                    }
                }
            }
        }
    }
    w
}

/// 聴牌か（`c` は 3n+1 枚）。[`waits`] に加え、手の中に4枚ある種類の5枚目を待つ形も聴牌とする
/// （形式聴牌。4枚のうち3枚を刻子とし、残り1枚と5枚目で雀頭か面子を作る）。
pub fn is_tenpai(c: &KindCounts, closed: bool) -> bool {
    if waits(c, closed) != 0 {
        return true;
    }
    (0..NUM_KINDS).filter(|&k| c[k] == 4).any(|k| {
        let mut d = *c;
        d[k] = 2;
        is_standard_agari(&d)
    })
}

/// 面子（手の中の部分。副露は別に持つ）
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Set {
    /// 順子（最小の牌）
    Shuntsu(TileKind),
    Koutsu(TileKind),
}

/// 一般形の分解の1つ：雀頭と手の中の面子。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Decomp {
    pub pair: TileKind,
    pub sets: Vec<Set>,
}

/// 一般形の分解をすべて列挙する（`c` は和了形）。
pub fn decompose(c: &KindCounts) -> Vec<Decomp> {
    fn rec(
        c: &mut KindCounts,
        i: usize,
        acc: &mut Vec<Set>,
        pair: TileKind,
        out: &mut Vec<Decomp>,
    ) {
        let Some(i) = (i..NUM_KINDS).find(|&k| c[k] > 0) else {
            out.push(Decomp {
                pair,
                sets: acc.clone(),
            });
            return;
        };
        let k = TileKind::new(i as u8).expect("in range");
        if c[i] >= 3 {
            c[i] -= 3;
            acc.push(Set::Koutsu(k));
            rec(c, i, acc, pair, out);
            acc.pop();
            c[i] += 3;
        }
        let seq_ok = i < 27 && i % 9 <= 6 && c[i + 1] > 0 && c[i + 2] > 0;
        if seq_ok {
            c[i] -= 1;
            c[i + 1] -= 1;
            c[i + 2] -= 1;
            acc.push(Set::Shuntsu(k));
            rec(c, i, acc, pair, out);
            acc.pop();
            c[i] += 1;
            c[i + 1] += 1;
            c[i + 2] += 1;
        }
    }
    let mut out = Vec::new();
    let mut c = *c;
    for p in 0..NUM_KINDS {
        if c[p] >= 2 {
            c[p] -= 2;
            let pair = TileKind::new(p as u8).expect("in range");
            rec(&mut c, 0, &mut Vec::new(), pair, &mut out);
            c[p] += 2;
        }
    }
    out
}

/// 和了の形のルール（段 F1-2）：形に使えない牌、国士無双にだけ使える牌、7 を 9 として読む色、4 枚使いの七対子。
///
/// どれも使わないルール（天鳳三麻・雀魂三麻など）では、どの関数も上の [`is_agari`]・[`waits`]・[`is_tenpai`]・
/// [`standard_waits`] をそのまま呼ぶ（答えも速さも今と同じ）。使うルールでは、7 の読み替えを 1 枚ごとに全部試し
/// （RULES_QUESTIONS_FEVER Q-A7）、どれかの読み方で和了形なら和了形とする。待ちは「使う牌の種類のうち、1 枚足すと
/// 和了形になるもの」（手の中にその種類の全部〔ふつうは 4 枚、`wall::kind_copies`〕がある種類は含めない、D-018）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Forms {
    /// 形に使えない牌（34 種のビット。`tiles.dead`）
    dead: u64,
    /// 国士無双にだけ使える牌（`tiles.kokushi_only`）
    kokushi_only: u64,
    /// 9 として読める 7 の種類（`tiles.seven_as_nine`）
    sevens: u64,
    /// 同じ種類 4 枚を七対子の 2 組に数える（`yaku.chiitoi_quads > 0`）
    chiitoi_quads: bool,
    /// 使う牌の種類（待ちの候補。牌が 1 枚以上ある種類）
    in_use: u64,
    /// 種類ごとの牌の枚数（[`crate::wall::kind_copies`]。2026-12-20）
    copies: KindCounts,
    /// 1 種類 5 枚以上の牌がある（段 2 の T3、CUSTOM_TILES_PLAN §4.1）。5 進の表は 4 枚までなので、
    /// この時は表を使う今の関数を通さず、1 枚ずつ足して分解で調べる道（`waits_by`）を通る
    many: bool,
    /// 牌の設定 `tiles.set` の卓（段 2 の T4）。枚数 0 の種類を待ちに数えないよう、今の表の道を通さない
    set: bool,
}

impl Default for Forms {
    fn default() -> Self {
        Forms {
            dead: 0,
            kokushi_only: 0,
            sevens: 0,
            chiitoi_quads: false,
            in_use: 0,
            copies: [4; NUM_KINDS],
            many: false,
            set: false,
        }
    }
}

impl Forms {
    pub fn of(rules: &crate::rules::Rules) -> Self {
        let t = &rules.tiles;
        let copies = crate::wall::kind_copies(t);
        let bits =
            |ks: &mut dyn Iterator<Item = TileKind>| ks.fold(0u64, |m, k| m | 1 << k.index());
        // 牌の設定の卓（段 2 の T4e）：山にある色の全部が効果 5 の種類は、今の `tiles.dead` と同じく種類ごとに使えない。
        // 一部の色だけが効果 5 の種類（Q34）は、ここに入れず、局が席の手で見る（`Kyoku` の別の道）
        let set_dead = if t.set.is_empty() || rules.kita.mode != crate::rules::KitaMode::Nukidora {
            0
        } else {
            crate::tile_table::TileTable::of(t)
                .nuki_table()
                .map_or(0, |n| n.uniform_dead)
        };
        Forms {
            dead: bits(&mut t.dead.iter().map(|x| x.kind())) | set_dead,
            kokushi_only: bits(&mut t.kokushi_only.iter().map(|x| x.kind())),
            sevens: bits(&mut t.seven_as_nine.iter().map(|x| x.seven())),
            chiitoi_quads: rules.yaku.chiitoi_quads > 0,
            in_use: bits(&mut TileKind::all().filter(|&k| copies[k.index()] > 0)),
            copies,
            many: copies.iter().any(|&n| n > 4),
            set: !t.set.is_empty(),
        }
    }

    /// 手 `c` にもう 1 枚引ける種類（使う種類で、手の中の枚数がその種類の枚数より少ない）
    fn drawable(&self, c: &KindCounts) -> u64 {
        mask_kinds(self.in_use)
            .filter(|k| c[k.index()] < self.copies[k.index()])
            .fold(0, |m, k| m | 1 << k.index())
    }

    /// 今の関数と同じ答えになるルールか（1 種類 5 枚以上の牌がある卓は、今の関数の待ちが 5 枚目を外すので違う）
    pub fn is_plain(&self) -> bool {
        self.dead == 0
            && self.kokushi_only == 0
            && self.sevens == 0
            && !self.chiitoi_quads
            && !self.many
            && !self.set
    }

    /// 1 種類 5 枚以上の牌がある卓か（段 2 の T3）
    pub fn has_many(&self) -> bool {
        self.many
    }

    /// 種類 `k` の牌を、手の中に全部（その種類の枚数）持っているか。4 枚までの卓は今のまま「手に 4 枚」
    /// （`tiles.copies` で 3 枚にした種類の 3 枚持ちは、今の答えと同じく全部と見ない）。5 枚以上の種類は枚数と比べる
    fn holds_all(&self, c: &KindCounts, k: usize) -> bool {
        if self.copies[k] > 4 {
            c[k] >= self.copies[k]
        } else {
            c[k] == 4
        }
    }

    /// 同じ種類 4 枚を七対子の 2 組に数えるか（`yaku.chiitoi_quads > 0`）
    pub fn chiitoi_quads(&self) -> bool {
        self.chiitoi_quads
    }

    /// 形に使えない牌の種類（34 種のビット。`tiles.dead`。mj-features の役の距離が同じ決まりで数えるため）
    pub fn dead_kinds(&self) -> u64 {
        self.dead
    }

    /// 国士無双にだけ使える牌の種類（34 種のビット。`tiles.kokushi_only`）
    pub fn kokushi_only_kinds(&self) -> u64 {
        self.kokushi_only
    }

    /// 9 として読める 7 の種類（34 種のビット。`tiles.seven_as_nine`。読んだ 9 は種類の番号 ＋ 2）
    pub fn seven_kinds(&self) -> u64 {
        self.sevens
    }

    /// 面子・雀頭・七対子に使える牌の種類（読み替えた 9 を含む）
    pub(crate) fn shape_kinds(&self) -> u64 {
        let nines = mask_kinds(self.sevens).fold(0, |m, k| m | 1 << (k.index() + 2));
        (self.in_use & !(self.dead | self.kokushi_only)) | nines
    }

    /// 国士無双に使える牌だけ（`kokushi` が true）・面子と七対子に使える牌だけを残した手
    pub(crate) fn strip(&self, c: &KindCounts, kokushi: bool) -> KindCounts {
        let drop = self.dead | if kokushi { 0 } else { self.kokushi_only };
        let mut out = *c;
        for k in mask_kinds(drop) {
            out[k.index()] = 0;
        }
        out
    }

    /// 7 の読み替えを全部試した手（7 の枚数を 7 と 9 に分ける。読み替えがなければ `c` だけ）
    pub fn readings(&self, c: &KindCounts) -> Vec<KindCounts> {
        let mut out = vec![*c];
        for k in mask_kinds(self.sevens) {
            let (s, n) = (k.index(), k.index() + 2);
            out = out
                .into_iter()
                .flat_map(|d| {
                    (0..=d[s]).map(move |a| {
                        let mut e = d;
                        e[n] += e[s] - a;
                        e[s] = a;
                        e
                    })
                })
                .collect();
        }
        out
    }

    fn has(c: &KindCounts, mask: u64) -> bool {
        mask_kinds(mask).any(|k| c[k.index()] > 0)
    }

    fn chiitoi(&self, c: &KindCounts) -> bool {
        if !self.chiitoi_quads {
            return is_chiitoi(c);
        }
        c.iter().all(|&n| n % 2 == 0) && c.iter().map(|&n| u32::from(n / 2)).sum::<u32>() == 7
    }

    /// 一般形の和了形か（形に使えない牌・国士無双だけの牌があれば和了形でない）
    pub fn is_standard_agari(&self, c: &KindCounts) -> bool {
        if self.is_plain() {
            return is_standard_agari(c);
        }
        if Self::has(c, self.dead | self.kokushi_only) {
            return false;
        }
        self.readings(c).iter().any(is_standard_agari)
    }

    /// 七対子形か（4 枚使いは `yaku.chiitoi_quads` のときだけ）
    pub fn is_chiitoi(&self, c: &KindCounts) -> bool {
        if self.is_plain() {
            return is_chiitoi(c);
        }
        if Self::has(c, self.dead | self.kokushi_only) {
            return false;
        }
        self.readings(c).iter().any(|d| self.chiitoi(d))
    }

    /// 国士無双形か（7 を 9 として読める。国士無双にだけ使える牌も使える）
    pub fn is_kokushi(&self, c: &KindCounts) -> bool {
        if self.is_plain() {
            return is_kokushi(c);
        }
        if Self::has(c, self.dead) {
            return false;
        }
        self.readings(c).iter().any(is_kokushi)
    }

    /// 和了形か（[`is_agari`] のルール版）。`c` は 3n+2 枚
    pub fn is_agari(&self, c: &KindCounts, closed: bool) -> bool {
        if self.is_plain() {
            return is_agari(c, closed);
        }
        self.is_standard_agari(c) || (closed && (self.is_chiitoi(c) || self.is_kokushi(c)))
    }

    /// 待ち（[`waits`] のルール版）。`c` は 3n+1 枚
    pub fn waits(&self, c: &KindCounts, closed: bool) -> u64 {
        if self.is_plain() {
            // 1 種類 4 枚で全部の種類を使うルールでは、`waits` の答えのまま（引けない種類はもう含まない）
            return waits(c, closed) & self.drawable(c);
        }
        self.waits_by(c, |d| self.is_agari(d, closed))
    }

    /// 一般形の待ち（[`standard_waits`] のルール版）
    pub fn standard_waits(&self, c: &KindCounts) -> u64 {
        if self.is_plain() {
            return standard_waits(c) & self.drawable(c);
        }
        self.waits_by(c, |d| self.is_standard_agari(d))
    }

    fn waits_by(&self, c: &KindCounts, agari: impl Fn(&KindCounts) -> bool) -> u64 {
        let mut w = 0u64;
        for k in mask_kinds(self.in_use) {
            let i = k.index();
            if c[i] < self.copies[i] {
                let mut d = *c;
                d[i] += 1;
                if agari(&d) {
                    w |= 1 << i;
                }
            }
        }
        w
    }

    /// 1 枚足すと和了形になる種類のすべて（[`Self::waits`] に、手の中に 4 枚ある種類の「5 枚目」も足したもの）。
    /// 白ポッチの和了牌の候補（RULES_QUESTIONS_FEVER Q-A8 の B）。`c` は 3n+1 枚
    pub fn waits_with_fifth(&self, c: &KindCounts, closed: bool) -> u64 {
        mask_kinds(self.in_use)
            .filter(|k| {
                let mut d = *c;
                d[k.index()] += 1;
                self.is_agari(&d, closed)
            })
            .fold(0, |m, k| m | 1 << k.index())
    }

    /// 聴牌か（[`is_tenpai`] のルール版。手の中に 4 枚ある種類の 5 枚目を待つ形も聴牌）
    pub fn is_tenpai(&self, c: &KindCounts, closed: bool) -> bool {
        if self.is_plain() {
            return is_tenpai(c, closed);
        }
        if self.waits(c, closed) != 0 {
            return true;
        }
        if !self.many {
            // 4 枚までの卓は今のまま（Q-フィーバー-7 の答え a）
            return (0..NUM_KINDS).filter(|&k| c[k] == 4).any(|k| {
                let mut d = *c;
                d[k] = 2;
                self.is_standard_agari(&d)
            });
        }
        // 形式の聴牌（純カラ）：手にその種類の全部があり、3 枚を刻子にして残りと「もう 1 枚」で和了の形
        (0..NUM_KINDS).filter(|&k| self.holds_all(c, k)).any(|k| {
            let mut d = *c;
            d[k] -= 2;
            self.is_standard_agari(&d)
        })
    }

    /// 一般形のどの分解でも、種類 `k` が刻子か（立直後の暗槓の `form_unchanged`。7 を 9 と読んだ刻子も `k` の刻子）
    pub fn koutsu_in_every_decomp(&self, c: &KindCounts, k: TileKind) -> bool {
        let nine = (self.sevens & (1 << k.index()) != 0)
            .then(|| TileKind::new(k.index() as u8 + 2).expect("9"));
        let readings = if self.is_plain() {
            vec![*c]
        } else {
            self.readings(c)
        };
        readings
            .iter()
            .filter(|d| is_standard_agari(d))
            .flat_map(decompose)
            .all(|d| {
                d.sets.contains(&Set::Koutsu(k))
                    || nine.is_some_and(|n| d.sets.contains(&Set::Koutsu(n)))
            })
    }

    /// 読み替えた後の手（[`Self::readings`] の 1 つ）が和了形か。国士無双だけの牌があれば国士無双だけ
    pub fn is_agari_reading(&self, c: &KindCounts, closed: bool) -> bool {
        if Self::has(c, self.dead) {
            return false;
        }
        if Self::has(c, self.kokushi_only) {
            return closed && is_kokushi(c);
        }
        is_standard_agari(c) || (closed && (self.chiitoi(c) || is_kokushi(c)))
    }

    /// 読み替えた後の手の七対子形（4 枚使いは `yaku.chiitoi_quads` のとき）
    pub fn is_chiitoi_reading(&self, c: &KindCounts) -> bool {
        self.chiitoi(c)
    }

    /// 副露の読み方：7 の刻子・槓子を 9 の刻子・槓子と読むか（副露の 3・4 枚は同じ読み方）
    pub fn set_readings(&self, sets: &[crate::yaku::OpenSet]) -> Vec<Vec<crate::yaku::OpenSet>> {
        let mut out = vec![sets.to_vec()];
        for (i, s) in sets.iter().enumerate() {
            if s.kind != crate::yaku::OpenKind::Chi && self.sevens & (1 << s.tile.index()) != 0 {
                let nine = TileKind::new(s.tile.index() as u8 + 2).expect("9");
                out = out
                    .into_iter()
                    .flat_map(|v| {
                        let mut w = v.clone();
                        w[i].tile = nine;
                        [v, w]
                    })
                    .collect();
            }
        }
        out
    }

    /// 和了牌の読み方：7 なら、読み替えた手に 7 が残っていれば 7、9 があれば 9
    pub fn win_readings(&self, win: TileKind, hand: &KindCounts) -> Vec<TileKind> {
        if self.sevens & (1 << win.index()) == 0 {
            return vec![win];
        }
        let nine = TileKind::new(win.index() as u8 + 2).expect("9");
        [win, nine]
            .into_iter()
            .filter(|k| hand[k.index()] > 0)
            .collect()
    }

    /// 7 を 9 として読める種類か（流し満貫・流し役満の么九牌の数え方にも使う。D-171）
    pub fn is_yaochu_tile(&self, k: TileKind) -> bool {
        k.is_terminal_or_honor() || self.sevens & (1 << k.index()) != 0
    }
}

pub fn mask_kinds(mask: u64) -> impl Iterator<Item = TileKind> {
    (0..NUM_KINDS as u8)
        .filter(move |&k| mask & (1 << k) != 0)
        .map(|k| TileKind::new(k).expect("in range"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rules::Manzu;
    use crate::shanten::ShantenCalc;
    use crate::tile::{Tile, kind_counts};
    use rand_chacha::ChaCha8Rng;
    use rand_core::{RngCore, SeedableRng};

    fn counts(s: &str) -> KindCounts {
        let tiles: Vec<Tile> = s.split_whitespace().map(|t| t.parse().unwrap()).collect();
        kind_counts(&tiles)
    }

    #[test]
    fn agari_examples() {
        assert!(is_agari(
            &counts("1m 2m 3m 4p 5p 6p 7s 8s 9s E E E C C"),
            true
        ));
        assert!(!is_agari(
            &counts("1m 2m 3m 4p 5p 6p 7s 8s 9s E E E C F"),
            true
        ));
        assert!(is_agari(
            &counts("1m 1m 2p 2p 3s 3s 4s 4s E E S S C C"),
            true
        ));
        assert!(!is_agari(
            &counts("1m 1m 2p 2p 3s 3s 4s 4s E E S S C C"),
            false
        ));
        assert!(is_agari(&counts("1m 9m 1p 9p 1s 9s E S W N P F C C"), true));
        // 副露1つ（11枚）
        assert!(is_agari(&counts("2p 3p 4p 5s 5s 5s 7s 8s 9s P P"), false));
    }

    #[test]
    fn waits_examples() {
        let k = |s: &str| s.parse::<Tile>().unwrap().kind().index();
        let w = waits(&counts("1m 1m 1m 2m 3m 4m 5m 6m 7m 8m 9m 9m 9m"), true);
        let want: u64 = (0..9).map(|i| 1u64 << i).sum();
        assert_eq!(w, want); // 九蓮宝燈
        let w = waits(&counts("1m 9m 1p 9p 1s 9s E S W N P F C"), true);
        assert_eq!(w.count_ones(), 13);
        // 5枚目待ち（4枚使いの単騎）は待ちに含めないが、聴牌ではある
        let c = counts("1p 1p 1p 1p 5s 6s 7s E E E C C C");
        assert_eq!(waits(&c, false), 0);
        assert!(is_tenpai(&c, false));
        assert!(!is_tenpai(
            &counts("1p 1p 1p 1p 5s 6s 7s E E E C C F"),
            false
        ));
        let w = waits(&counts("1p 1p 1p 1p 2p 3p 4p 5s 6s 7s E E E"), false);
        assert_eq!(w, 1 << k("4p"));
        // 七対子
        let w = waits(&counts("1m 1m 2p 2p 3s 3s 4s 4s E E S S C"), true);
        assert_eq!(w, 1 << k("C"));
    }

    /// 無作為な手で、表を引く判定と、シャンテン数（全探索）の判定が一致すること。
    #[test]
    fn agrees_with_shanten_on_random_hands() {
        let calc = ShantenCalc::new(Manzu::All);
        let mut rng = ChaCha8Rng::seed_from_u64(7);
        for _ in 0..20_000 {
            let mut c = [0u8; NUM_KINDS];
            let n = if rng.next_u32() % 2 == 0 { 13 } else { 14 };
            let mut placed = 0;
            // 偏りを付けて聴牌・和了を多めに出す
            let pool: Vec<usize> = (0..6).map(|_| (rng.next_u32() % 34) as usize).collect();
            while placed < n {
                let k = if rng.next_u32() % 3 == 0 {
                    (rng.next_u32() % 34) as usize
                } else {
                    let base = pool[(rng.next_u32() % 6) as usize];
                    if base < 27 && rng.next_u32() % 2 == 0 {
                        (base / 9) * 9 + ((base % 9 + (rng.next_u32() % 3) as usize).min(8))
                    } else {
                        base
                    }
                };
                if c[k] < 4 {
                    c[k] += 1;
                    placed += 1;
                }
            }
            if n == 14 {
                assert_eq!(is_agari(&c, true), calc.shanten(&c, 0) == -1, "{c:?}");
                assert_eq!(
                    is_standard_agari(&c),
                    calc.shanten_standard(&c, 0) == -1,
                    "{c:?}"
                );
            } else {
                let w = waits(&c, true);
                assert_eq!(is_tenpai(&c, true), calc.shanten(&c, 0) == 0, "{c:?}");
                for k in 0..NUM_KINDS {
                    if c[k] < 4 {
                        let mut d = c;
                        d[k] += 1;
                        assert_eq!(w & (1 << k) != 0, is_agari(&d, true), "{c:?} + {k}");
                    }
                }
            }
        }
    }

    #[test]
    fn decompositions_are_complete() {
        // 111222333m：刻子3つと順子3つの2通り（×雀頭）
        let d = decompose(&counts("1m 1m 1m 2m 2m 2m 3m 3m 3m 5p 6p 7p E E"));
        assert_eq!(d.len(), 2);
        let d = decompose(&counts("1m 1m 2m 2m 3m 3m 4p 5p 6p 7s 8s 9s E E"));
        assert_eq!(d.len(), 1);
    }
}
