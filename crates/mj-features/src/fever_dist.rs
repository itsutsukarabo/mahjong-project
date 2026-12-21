//! フィーバーの道のり（FEVER_RULES_PLAN §28、オーナーの決定 2026-12-21・2026-12-22。置き場は mj-features）。
//!
//! 1 つの手について 11 欄を出す（並びは [`FEVER_FIELD_NAMES`]）：
//! - フィーバーの条件の 7 欄：「立直できる聴牌（門前。暗槓はよい）で、その条件を満たす 13 枚」までに引く必要のある、役に立つ牌の数。
//!   0 は今そうなっている（14 枚の手なら、切ればそうなる）こと、9 は届かない（9 枚以上を含む）こと。
//!   - A（7m・7p・7s）：聴牌の 13 枚と暗槓で、その種類の 7 が `fever.trigger_sevens` 枚以上。待ちがその 7 そのものなら、13 枚の中の枚数で数える
//!     （エンジンの `Kyoku::fever_trigger` は宣言牌を切った後の手で数える）。
//!   - ダブル（違う種類の 7 を 2 種類）：2 つの種類で同じ数え方（`fever.double_two_sevens`）。
//!   - B（抜きドラ）：「まだ抜いていない条件の牌の数」＋「手の中の条件の牌を抜いた後の手の距離」。手の中の条件の牌はすぐ抜けるものとし、
//!     抜いた所の嶺上牌は選べないので、形に効かない空きとして数える。山から引いて抜く牌は 1 枚ごとに 1 と数え、見えていない枚数までしか引けない。
//!     立直の後の抜きで昇格できる（`fever.promote_on_kita`）ので、引く順番は問わない。
//!   - ダブル（A と B）：抜いた後の手で A を数え、引いて抜く牌の数を足す（`fever.double_both`）。
//!   - ダブル（全部の抜き）：抜きドラの牌を全部抜く形（`fever.double_all_nuki`）。
//! - 特殊役満の 4 欄（`yaku.extra_yakuman`）：役の距離（`yaku_dist`）と同じく、その役満の付く和了の形までのシャンテン数（和了の形は −1）。
//!   4 枚使いが 3 種類の七対子・7 の三色同刻・大車輪・萬子の混一色。
//!
//! 和了の形はエンジン（`agari::Forms`）と同じ：フィ萬・バ萬（`tiles.dead`）は使えず、1m（`tiles.kokushi_only`）は国士無双だけ、7m は国士無双で 9m と
//! 読める（7m は順子を作れないので、一般形・七対子では 7 と読んでも 9 と読んでも同じ枚数の形）。4 枚使いの七対子は `yaku.chiitoi_quads` のときだけ。
//! 聴牌はエンジンの `Forms::is_tenpai` と同じく、手の中に 4 枚ある種類の 5 枚目の待ち（純カラ）も聴牌（`riichi.pure_karaten_riichi` のとき）。
//!
//! 決まりの値（オーナー 2026-12-21）：暗槓のほかの副露がある手・フィーバーが始まった後の局では、フィーバーの条件の 7 欄は 9。
//! もう立直した手は、エンジンの抜きでの昇格（`kyoku::fever_promotion`）の道だけを数える（A・ダブル〔7 を 2 種類〕は 9、抜きの欄は山から引いて抜く牌の数。2026-12-22）。
//! 特殊役満のうち 7 の三色同刻・萬子の混一色は鳴いた後も数え、4 枚使いが 3 種類の七対子・大車輪は門前だけ（暗槓があっても 9）。
//! フリテンの立直の禁止（`riichi.furiten_riichi = false`）は形の距離に入れない。
//!
//! 計算：一般形は色ごと（萬子・筒子・索子・字牌）に「面子の数・雀頭・待ちの牌を含むか」ごとの最小の足りない枚数の表を作り、表を合わせる。
//! 色の表は手・引ける枚数・要る枚数が同じなら使い回す（[`FeverCache`]。打牌の候補では切った牌の色だけを作り直す）。七対子・国士無双は全部の種類で数える。

use mj_core::agari::Forms;
use mj_core::rules::{ExtraYakuman, KitaAfterRiichi, Rules};
use mj_core::tile::{KindCounts, NUM_KINDS, TileKind};
use mj_core::wall::kind_copies;
use mj_core::yaku::{OpenKind, OpenSet};
use std::cell::RefCell;
use std::collections::HashMap;

/// 欄の並び
pub const FEVER_FIELD_NAMES: [&str; 11] = [
    "a_7m",
    "a_7p",
    "a_7s",
    "double_two_sevens",
    "b_nuki",
    "double_a_b",
    "double_all_nuki",
    "chiitoi_three_quads",
    "sevens_doukou",
    "daisharin",
    "manzu_honitsu",
];
pub const FEVER_FIELDS: usize = FEVER_FIELD_NAMES.len();
/// フィーバーの条件の欄の数（前から 7 つ）
pub const FEVER_TRIGGER_FIELDS: usize = 7;
/// 届かない
pub const UNREACHABLE: i8 = 9;

const INF: i32 = 1_000;
const SEVENS: [usize; 3] = [6, 15, 24];
/// 色の範囲（萬子・筒子・索子・字牌）と、順子を作れるか
const GROUPS: [(usize, usize, bool); 4] =
    [(0, 9, true), (9, 18, true), (18, 27, true), (27, 34, false)];

/// 1 つの手の入力
#[derive(Debug, Clone)]
pub struct FeverInput<'a> {
    pub rules: &'a Rules,
    /// 手の中の牌（13 枚か 14 枚。副露・抜いた牌は含まない）
    pub hand: KindCounts,
    /// 副露（暗槓を含む）
    pub sets: &'a [OpenSet],
    /// この席から見える、手の外の牌（自分の副露・自分と他家の抜いた牌・河・他家の副露・ドラ表示牌）
    pub seen: KindCounts,
    /// 自分の抜いた牌
    pub nuki: KindCounts,
    /// もう立直している
    pub riichi: bool,
    /// この局のフィーバーが始まった（フィーバーは局に 1 回）
    pub fever_started: bool,
}

/// 色の表の使い回し（同じ判断の今の手と打牌の候補で共有する）
#[derive(Debug, Default)]
pub struct FeverCache {
    std: RefCell<HashMap<GroupKey, StdTable>>,
    pairs: RefCell<HashMap<GroupKey, PairTable>>,
}

impl FeverCache {
    pub fn new() -> Self {
        Self::default()
    }
}

/// 一般形の色の表：[面子の数 0..=4][雀頭 0/1][待ちの牌を含む 0/1] の最小の足りない枚数
type StdTable = [[[i32; 2]; 2]; 5];
/// 七対子の色の表：[対子の数 0..=7][待ちの牌を含む 0/1]
type PairTable = [[i32; 2]; 8];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct GroupKey {
    g: u8,
    /// 形に使えるか（色の中の番号ごとのビット）
    allow: u16,
    /// 4 枚を 2 組の対子に数える種類（七対子の表だけ）
    double: u16,
    /// 純カラの 5 枚目の待ちを認めるか
    karaten: bool,
    h: [u8; 9],
    cap: [u8; 9],
    need: [u8; 9],
}

pub struct FeverDist<'a> {
    inp: &'a FeverInput<'a>,
    forms: Forms,
    copies: KindCounts,
    /// 13 枚の形が使える牌の数の上限（手の中 ＋ 見えていない枚数）
    cap: KindCounts,
    /// 一般形・七対子に使える種類
    shape: [bool; NUM_KINDS],
    /// 副露が暗槓だけ（立直できる）
    riichi_closed: bool,
    own: FeverCache,
    shared: Option<&'a FeverCache>,
}

impl<'a> FeverDist<'a> {
    pub fn new(inp: &'a FeverInput<'a>) -> Self {
        Self::build(inp, None)
    }

    pub fn with_cache(inp: &'a FeverInput<'a>, cache: &'a FeverCache) -> Self {
        Self::build(inp, Some(cache))
    }

    fn build(inp: &'a FeverInput<'a>, shared: Option<&'a FeverCache>) -> Self {
        let forms = Forms::of(inp.rules);
        let copies = kind_copies(&inp.rules.tiles);
        let cap = std::array::from_fn(|k| copies[k].saturating_sub(inp.seen[k]));
        let unusable = forms.dead_kinds() | forms.kokushi_only_kinds();
        let shape = std::array::from_fn(|k| copies[k] > 0 && unusable >> k & 1 == 0);
        FeverDist {
            inp,
            forms,
            copies,
            cap,
            shape,
            riichi_closed: inp.sets.iter().all(|s| s.kind == OpenKind::Ankan),
            own: FeverCache::default(),
            shared,
        }
    }

    fn cache(&self) -> &FeverCache {
        self.shared.unwrap_or(&self.own)
    }

    /// 11 欄
    pub fn all(&self) -> [i8; FEVER_FIELDS] {
        self.all_skipping([false; FEVER_FIELDS])
    }

    /// 打牌の候補の値：切る前（14 枚の手）に 9 の欄は、切った後も 9（切る前の値は、切った後の値の最小）
    pub fn all_after_discard(&self, before: &[i8; FEVER_FIELDS]) -> [i8; FEVER_FIELDS] {
        self.all_skipping(std::array::from_fn(|f| before[f] >= UNREACHABLE))
    }

    fn all_skipping(&self, skip: [bool; FEVER_FIELDS]) -> [i8; FEVER_FIELDS] {
        std::array::from_fn(|f| {
            if skip[f] {
                return UNREACHABLE;
            }
            let n = self.field(f);
            if f < FEVER_TRIGGER_FIELDS {
                n.clamp(0, 9) as i8
            } else {
                // 役の距離と同じ（足りない枚数 − 1。和了の形は −1）
                (n - 1).clamp(-1, 9) as i8
            }
        })
    }

    /// 欄 `f` の値（フィーバーの条件の欄は引く牌の数、特殊役満の欄は足りない枚数。届かないときは大きな数）
    pub fn field(&self, f: usize) -> i32 {
        if f < FEVER_TRIGGER_FIELDS && self.inp.riichi {
            return self.after_riichi(f);
        }
        match f {
            0..=2 => self.a(&[SEVENS[f]]),
            3 => {
                if !self.inp.rules.fever.double_two_sevens {
                    return INF;
                }
                let mut best = INF;
                for (i, &x) in SEVENS.iter().enumerate() {
                    for &y in &SEVENS[i + 1..] {
                        best = best.min(self.a(&[x, y]));
                    }
                }
                best
            }
            4 => self.b(&[]),
            5 => {
                if !self.inp.rules.fever.double_both {
                    return INF;
                }
                SEVENS.iter().map(|&s| self.b(&[s])).min().unwrap_or(INF)
            }
            6 => self.all_nuki(),
            7 => self.chiitoi_three_quads(),
            8 => self.sevens_doukou(),
            9 => self.daisharin(),
            10 => self.manzu_honitsu(),
            _ => panic!("field {f}"),
        }
    }

    /// フィーバーの条件の欄を数えられる手か（暗槓のほかの副露がない、まだ立直していない、この局のフィーバーがまだない）
    fn trigger_ok(&self) -> bool {
        self.inp.rules.fever.enabled()
            && self.riichi_closed
            && !self.inp.riichi
            && !self.inp.fever_started
    }

    /// もう立直した手（オーナー 2026-12-22）：エンジンの昇格（`kyoku::fever_promotion`。立直の後にツモった抜きの牌を抜いた時）の道だけを数える。
    /// 手は聴牌のまま変わらないので、値は「まだ山から引いて抜く牌の数」。A・ダブル（7 を 2 種類）は 9。ダブル（A と B）は、今の手の中と暗槓の 7 が
    /// 条件を満たす時だけ（14 枚の手は、7 でない牌を切った 13 枚で数える）。立直の後は手の中の抜きの牌を抜けない（`kita.after_riichi = "drawn_only"`）
    fn after_riichi(&self, f: usize) -> i32 {
        let fv = &self.inp.rules.fever;
        if !fv.enabled()
            || self.inp.fever_started
            || !fv.promote_on_kita
            || self.inp.rules.kita.after_riichi != KitaAfterRiichi::DrawnOnly
            || fv.trigger_nuki.is_empty()
        {
            return INF;
        }
        let mut trigger = [0u8; NUM_KINDS];
        for x in &fv.trigger_nuki {
            trigger[x.kind().index()] += 1;
        }
        match f {
            4 => self.draw_to_nuki(&trigger),
            5 => {
                let t = fv.trigger_sevens;
                let a = t > 0
                    && self
                        .seven_need(&SEVENS)
                        .is_some_and(|need| SEVENS.iter().any(|&s| self.inp.hand[s] >= need[s]));
                if fv.double_both && a {
                    self.draw_to_nuki(&trigger)
                } else {
                    INF
                }
            }
            6 if fv.double_all_nuki => {
                let mut target = trigger;
                for x in &self.inp.rules.kita.tiles {
                    let k = x.kind().index();
                    target[k] = target[k].max(self.copies[k]);
                }
                self.draw_to_nuki(&target)
            }
            _ => INF,
        }
    }

    /// 種類ごとに `target` 枚まで、山から引いて抜く牌の数（手の中と見えている牌は引けない）
    fn draw_to_nuki(&self, target: &KindCounts) -> i32 {
        let mut n = 0;
        for k in 0..NUM_KINDS {
            let req = target[k].saturating_sub(self.inp.nuki[k]);
            if req > self.cap[k].saturating_sub(self.inp.hand[k]) {
                return INF;
            }
            n += i32::from(req);
        }
        n
    }

    /// 7 の種類 `kinds` がどれも `trigger_sevens` 枚以上の聴牌まで
    fn a(&self, kinds: &[usize]) -> i32 {
        let t = self.inp.rules.fever.trigger_sevens;
        if !self.trigger_ok() || t == 0 {
            return INF;
        }
        match self.seven_need(kinds) {
            Some(need) => self.tenpai(&self.inp.hand, &self.cap, &need),
            None => INF,
        }
    }

    /// 7 の種類ごとの、13 枚の中に要る枚数（暗槓の分を引く）。その種類の牌がないルールでは None
    fn seven_need(&self, kinds: &[usize]) -> Option<KindCounts> {
        let t = self.inp.rules.fever.trigger_sevens;
        let mut need = [0u8; NUM_KINDS];
        for &s in kinds {
            if self.copies[s] < t {
                return None;
            }
            let ankan: u8 = self
                .inp
                .sets
                .iter()
                .filter(|x| x.kind == OpenKind::Ankan && x.tile.index() == s)
                .map(|_| 4)
                .sum();
            need[s] = t.saturating_sub(ankan);
        }
        Some(need)
    }

    /// B（`sevens` が空）とダブル（A と B。`sevens` は 7 の種類 1 つ）
    fn b(&self, sevens: &[usize]) -> i32 {
        let f = &self.inp.rules.fever;
        if !self.trigger_ok() || f.trigger_nuki.is_empty() {
            return INF;
        }
        if !sevens.is_empty() && f.trigger_sevens == 0 {
            return INF;
        }
        let mut target = [0u8; NUM_KINDS];
        for x in &f.trigger_nuki {
            target[x.kind().index()] += 1;
        }
        let Some(need) = self.seven_need(sevens) else {
            return INF;
        };
        self.nuki_then_tenpai(&target, &need)
    }

    /// 抜きドラの牌を全部抜く形（B も満たす）
    fn all_nuki(&self) -> i32 {
        let f = &self.inp.rules.fever;
        if !self.trigger_ok() || f.trigger_nuki.is_empty() || !f.double_all_nuki {
            return INF;
        }
        let mut target = [0u8; NUM_KINDS];
        for x in &self.inp.rules.kita.tiles {
            let k = x.kind().index();
            target[k] = self.copies[k];
        }
        for x in &f.trigger_nuki {
            let k = x.kind().index();
            target[k] = target[k].max(f.trigger_nuki.iter().filter(|y| *y == x).count() as u8);
        }
        self.nuki_then_tenpai(&target, &[0; NUM_KINDS])
    }

    /// 種類ごとに `target` 枚まで抜いて（手の中の牌を抜く・山から引いて抜く）、13 枚が `need` を満たす聴牌になるまでの引く牌の数
    fn nuki_then_tenpai(&self, target: &KindCounts, need: &KindCounts) -> i32 {
        let h = &self.inp.hand;
        let mut cap = self.cap;
        let mut base = *h;
        let mut drawn = 0i32;
        // 形に使える抜きの牌（国士無双の 1m など）は、手の中から抜く枚数を全部試す
        let mut choices: Vec<(usize, u8, u8)> = Vec::new(); // (種類, 抜く枚数の上限, まだ抜く枚数)
        for k in 0..NUM_KINDS {
            let req = target[k].saturating_sub(self.inp.nuki[k]);
            if req == 0 {
                continue;
            }
            // 見えていない枚数（手の外）より多くは引けない
            let unseen = cap[k].saturating_sub(h[k]);
            let usable = self.shape[k] || self.forms.kokushi_only_kinds() >> k & 1 != 0;
            cap[k] = cap[k].saturating_sub(req);
            if usable {
                let lo = req.saturating_sub(unseen);
                if lo > h[k].min(req) {
                    return INF;
                }
                choices.push((k, h[k].min(req), req));
                // 抜く枚数の最小は、引ける分を全部引く形
                let _ = lo;
            } else {
                // 形に使えない牌は、手の中のものを先に抜く（手に残しても形に効かない）
                let x = h[k].min(req);
                if req - x > unseen {
                    return INF;
                }
                base[k] -= x;
                drawn += i32::from(req - x);
            }
        }
        let mut best = INF;
        let mut pick = vec![0u8; choices.len()];
        loop {
            let mut hand = base;
            let mut extra = drawn;
            let mut ok = true;
            for (i, &(k, _, req)) in choices.iter().enumerate() {
                let x = pick[i];
                let unseen = self.cap[k].saturating_sub(h[k]);
                if req - x > unseen {
                    ok = false;
                }
                hand[k] -= x;
                extra += i32::from(req - x);
            }
            if ok {
                best = best.min(extra + self.tenpai(&hand, &cap, need));
            }
            // 次の組
            let mut i = 0;
            loop {
                if i == choices.len() {
                    return best;
                }
                if pick[i] < choices[i].1 {
                    pick[i] += 1;
                    break;
                }
                pick[i] = 0;
                i += 1;
            }
        }
    }

    /// 13 枚の聴牌 T（`need` ≤ T ≤ `cap`。副露は暗槓だけ）までに引く牌の数 Σ max(0, T − hand)
    fn tenpai(&self, hand: &KindCounts, cap: &KindCounts, need: &KindCounts) -> i32 {
        let melds = self.inp.sets.len();
        if melds > 4 {
            return INF;
        }
        let karaten = self.inp.rules.riichi.pure_karaten_riichi;
        let tables: Vec<StdTable> = (0..4)
            .map(|g| self.std_table(g, hand, cap, need, &self.shape, karaten))
            .collect();
        let mut best = combine_std(&tables, 4 - melds, true, |_, _, _| true);
        if self.inp.sets.is_empty() {
            best = best.min(self.chiitoi(hand, cap, need, &self.shape, true, |_, _| true));
            best = best.min(self.kokushi(hand, cap, need));
        }
        best
    }

    #[allow(clippy::too_many_arguments)] // 色の表の鍵は、手・引ける枚数・要る枚数・使える種類・読み方の全部で決まる
    fn group_key(
        &self,
        g: usize,
        hand: &KindCounts,
        cap: &KindCounts,
        need: &KindCounts,
        allow: &[bool; NUM_KINDS],
        double: bool,
        karaten: bool,
    ) -> GroupKey {
        let (lo, hi, _) = GROUPS[g];
        let mut key = GroupKey {
            g: g as u8,
            allow: 0,
            double: 0,
            karaten,
            h: [0; 9],
            cap: [0; 9],
            need: [0; 9],
        };
        for k in lo..hi {
            let i = k - lo;
            if allow[k] {
                key.allow |= 1 << i;
                // 7 は七対子で 7 と 9 の 2 組に読める（4 枚使いのないルールでも）
                if double && (self.forms.chiitoi_quads() || self.forms.seven_kinds() >> k & 1 != 0)
                {
                    key.double |= 1 << i;
                }
            }
            key.h[i] = hand[k];
            key.cap[i] = cap[k];
            key.need[i] = need[k];
        }
        key
    }

    fn std_table(
        &self,
        g: usize,
        hand: &KindCounts,
        cap: &KindCounts,
        need: &KindCounts,
        allow: &[bool; NUM_KINDS],
        karaten: bool,
    ) -> StdTable {
        let key = self.group_key(g, hand, cap, need, allow, false, karaten);
        if let Some(t) = self.cache().std.borrow().get(&key) {
            return *t;
        }
        let t = std_group(&key, GROUPS[g].1 - GROUPS[g].0, GROUPS[g].2);
        self.cache().std.borrow_mut().insert(key, t);
        t
    }

    fn pair_table(
        &self,
        g: usize,
        hand: &KindCounts,
        cap: &KindCounts,
        need: &KindCounts,
        allow: &[bool; NUM_KINDS],
    ) -> PairTable {
        let key = self.group_key(g, hand, cap, need, allow, true, false);
        if let Some(t) = self.cache().pairs.borrow().get(&key) {
            return *t;
        }
        let t = pair_group(&key, GROUPS[g].1 - GROUPS[g].0);
        self.cache().pairs.borrow_mut().insert(key, t);
        t
    }

    /// 七対子（`wait`：13 枚の聴牌まで、でなければ 14 枚の和了の形までの足りない枚数）。`ok(色, 対子の数)` で色ごとの条件
    fn chiitoi(
        &self,
        hand: &KindCounts,
        cap: &KindCounts,
        need: &KindCounts,
        allow: &[bool; NUM_KINDS],
        wait: bool,
        ok: impl Fn(usize, usize) -> bool,
    ) -> i32 {
        let tables: Vec<PairTable> = (0..4)
            .map(|g| self.pair_table(g, hand, cap, need, allow))
            .collect();
        // [対子の数][待ち]
        let mut acc = [[INF; 2]; 8];
        acc[0][0] = 0;
        for (g, t) in tables.iter().enumerate() {
            let mut next = [[INF; 2]; 8];
            for u in 0..8 {
                for w in 0..2 {
                    if acc[u][w] >= INF {
                        continue;
                    }
                    for (du, row) in t.iter().enumerate() {
                        if u + du > 7 || !ok(g, du) {
                            continue;
                        }
                        for dw in 0..2 {
                            if w + dw > 1 || row[dw] >= INF {
                                continue;
                            }
                            let v = acc[u][w] + row[dw];
                            if v < next[u + du][w + dw] {
                                next[u + du][w + dw] = v;
                            }
                        }
                    }
                }
            }
            acc = next;
        }
        acc[7][usize::from(wait)]
    }

    /// 国士無双の 13 枚の聴牌まで
    fn kokushi(&self, hand: &KindCounts, cap: &KindCounts, need: &KindCounts) -> i32 {
        let in_use = |k: usize| self.copies[k] > 0 && self.forms.dead_kinds() >> k & 1 == 0;
        // 么九牌の席（7 を 9 と読む種類は、9 の牌がないときだけ 9 の席に座る）
        let slots: Vec<usize> = (0..NUM_KINDS)
            .filter(|&k| {
                in_use(k)
                    && self
                        .forms
                        .is_yaochu_tile(TileKind::new(k as u8).expect("kind"))
                    && !(self.forms.seven_kinds() >> k & 1 != 0 && in_use(k + 2))
            })
            .collect();
        if slots.len() != 13 {
            return INF;
        }
        if (0..NUM_KINDS).any(|k| need[k] > 0 && !slots.contains(&k)) {
            return INF;
        }
        let mut best = INF;
        for &j in &slots {
            for &i in &slots {
                let mut n = 0;
                let mut ok = true;
                for &k in &slots {
                    let t = 1 + u8::from(k == j) - u8::from(k == i);
                    if t > cap[k] || t < need[k] {
                        ok = false;
                        break;
                    }
                    n += i32::from(t.saturating_sub(hand[k]));
                }
                if ok {
                    best = best.min(n);
                }
            }
        }
        best
    }

    /// 4 枚使いが 3 種類の七対子（門前・副露なし）
    fn chiitoi_three_quads(&self) -> i32 {
        if !self.extra(ExtraYakuman::ChiitoiThreeQuads) || !self.inp.sets.is_empty() {
            return INF;
        }
        let h = &self.inp.hand;
        let kinds: Vec<usize> = (0..NUM_KINDS).filter(|&k| self.shape[k]).collect();
        let quad = |k: usize| {
            if self.cap[k] >= 4 {
                i32::from(4 - h[k].min(4))
            } else {
                INF
            }
        };
        let pair = |k: usize| {
            if self.cap[k] >= 2 {
                i32::from(2u8.saturating_sub(h[k]))
            } else {
                INF
            }
        };
        let mut by_quad: Vec<(i32, usize)> = kinds.iter().map(|&k| (quad(k), k)).collect();
        by_quad.sort();
        let mut best = INF;
        for &j in &kinds {
            let p = pair(j);
            if p >= INF {
                continue;
            }
            let q: Vec<i32> = by_quad
                .iter()
                .filter(|&&(_, k)| k != j)
                .take(3)
                .map(|&(c, _)| c)
                .collect();
            if q.len() == 3 && q.iter().all(|&c| c < INF) {
                best = best.min(p + q.iter().sum::<i32>());
            }
        }
        best
    }

    /// 7 の三色同刻（鳴いてもよい）：7m・7p・7s の刻子（副露の刻子・槓子も）＋ 面子 1 つ ＋ 雀頭
    fn sevens_doukou(&self) -> i32 {
        if !self.extra(ExtraYakuman::SevensDoukou) {
            return INF;
        }
        let mut hand = self.inp.hand;
        let mut cap = self.cap;
        let mut n = 0;
        let mut seven_sets = 0;
        for &s in &SEVENS {
            if !self.shape[s] {
                return INF;
            }
            if self
                .inp
                .sets
                .iter()
                .any(|x| x.kind != OpenKind::Chi && x.tile.index() == s)
            {
                seven_sets += 1;
                continue;
            }
            if cap[s] < 3 {
                return INF;
            }
            n += i32::from(3u8.saturating_sub(hand[s]));
            hand[s] = hand[s].saturating_sub(3);
            cap[s] -= 3;
        }
        let others = self.inp.sets.len() - seven_sets;
        if others > 1 {
            return INF;
        }
        let tables: Vec<StdTable> = (0..4)
            .map(|g| self.std_table(g, &hand, &cap, &[0; NUM_KINDS], &self.shape, false))
            .collect();
        n + combine_std(&tables, 1 - others, false, |_, _, _| true)
    }

    /// 大車輪（門前・副露なし）：1 つの色の数牌だけの七対子
    fn daisharin(&self) -> i32 {
        if !self.extra(ExtraYakuman::Daisharin) || !self.inp.sets.is_empty() {
            return INF;
        }
        (0..3)
            .map(|g| {
                let allow: [bool; NUM_KINDS] = std::array::from_fn(|k| {
                    self.shape[k] && (GROUPS[g].0..GROUPS[g].1).contains(&k)
                });
                self.chiitoi(
                    &self.inp.hand,
                    &self.cap,
                    &[0; NUM_KINDS],
                    &allow,
                    false,
                    |_, _| true,
                )
            })
            .min()
            .unwrap_or(INF)
    }

    /// 萬子の混一色（鳴いてもよい）：萬子と字牌だけで、どちらも 1 枚以上（一般形・七対子）
    fn manzu_honitsu(&self) -> i32 {
        if !self.extra(ExtraYakuman::ManzuHonitsu) {
            return INF;
        }
        let sets = self.inp.sets;
        if sets.iter().any(|s| (9..27).contains(&s.tile.index())) {
            return INF;
        }
        let set_m = sets.iter().any(|s| s.tile.index() < 9);
        let set_z = sets.iter().any(|s| s.tile.index() >= 27);
        let allow: [bool; NUM_KINDS] =
            std::array::from_fn(|k| self.shape[k] && !(9..27).contains(&k));
        let tables: Vec<StdTable> = (0..4)
            .map(|g| self.std_table(g, &self.inp.hand, &self.cap, &[0; NUM_KINDS], &allow, false))
            .collect();
        let present = |g: usize, used: bool| match g {
            0 => used || set_m,
            3 => used || set_z,
            _ => true,
        };
        let mut best = combine_std(
            &tables,
            4usize.saturating_sub(sets.len()),
            false,
            |g, m, p| present(g, m + p > 0),
        );
        if sets.len() > 4 {
            best = INF;
        }
        if sets.is_empty() {
            best = best.min(self.chiitoi(
                &self.inp.hand,
                &self.cap,
                &[0; NUM_KINDS],
                &allow,
                false,
                |g, u| present(g, u > 0),
            ));
        }
        best
    }

    fn extra(&self, y: ExtraYakuman) -> bool {
        self.inp.rules.yaku.extra_yakuman.contains(&y)
    }
}

/// 色の表を合わせる：面子 `melds`・雀頭 1・待ち（`wait`）の最小。`ok(色, 面子, 雀頭)` は色ごとの条件（萬子の混一色の、色の牌があるか）。
/// 条件が要るときは、条件を満たさない色の取り方を外す
fn combine_std(
    tables: &[StdTable],
    melds: usize,
    wait: bool,
    ok: impl Fn(usize, usize, usize) -> bool,
) -> i32 {
    let mut acc = [[[INF; 2]; 2]; 5];
    acc[0][0][0] = 0;
    for (g, t) in tables.iter().enumerate() {
        let mut next = [[[INF; 2]; 2]; 5];
        for m in 0..5 {
            for p in 0..2 {
                for w in 0..2 {
                    let a = acc[m][p][w];
                    if a >= INF {
                        continue;
                    }
                    for dm in 0..5 - m {
                        for dp in 0..2 - p {
                            if !ok(g, dm, dp) {
                                continue;
                            }
                            for dw in 0..2 - w {
                                let b = t[dm][dp][dw];
                                if b >= INF {
                                    continue;
                                }
                                let v = a + b;
                                let x = &mut next[m + dm][p + dp][w + dw];
                                if v < *x {
                                    *x = v;
                                }
                            }
                        }
                    }
                }
            }
        }
        acc = next;
    }
    if melds > 4 {
        return INF;
    }
    acc[melds][1][usize::from(wait)]
}

/// 一般形の色の表。`n` は色の種類の数、`seq` は順子を作れるか。
/// 13 枚の聴牌 T と待ちの牌 w（14 枚 C = T ＋ w が和了の形）で、色の中の種類 k ごとに使う枚数 u（C の枚数）・T の枚数 u − [w が k]。
/// 同じ順子 3 つは 3 つの刻子と使う枚数が同じなので、同じ所から始まる順子は 2 つまで数える
fn std_group(key: &GroupKey, n: usize, seq: bool) -> StdTable {
    // 状態：[面子][雀頭][待ち][k で終わる順子の数 0..=2][k と k+1 を待つ順子の数 0..=2]
    const S: usize = 5 * 2 * 2 * 3 * 3;
    let idx =
        |m: usize, p: usize, w: usize, a: usize, b: usize| (((m * 2 + p) * 2 + w) * 3 + a) * 3 + b;
    let mut dp = [INF; S];
    dp[idx(0, 0, 0, 0, 0)] = 0;
    for i in 0..n {
        let allow = key.allow >> i & 1 != 0;
        let can_seq = seq
            && i + 2 < n
            && allow
            && key.allow >> (i + 1) & 1 != 0
            && key.allow >> (i + 2) & 1 != 0;
        let h = key.h[i];
        let cap = key.cap[i];
        let need = key.need[i];
        let mut next = [INF; S];
        for m in 0..5 {
            for p in 0..2 {
                for w in 0..2 {
                    for a in 0..3 {
                        for b in 0..3 {
                            let v = dp[idx(m, p, w, a, b)];
                            if v >= INF {
                                continue;
                            }
                            for t in 0..2usize {
                                for pp in 0..2 - p {
                                    for q in 0..if can_seq { 3 } else { 1 } {
                                        if m + t + q > 4 {
                                            continue;
                                        }
                                        let u = a + b + q + 3 * t + 2 * pp;
                                        if u > 0 && !allow {
                                            continue;
                                        }
                                        for wh in 0..2 - w {
                                            if wh == 1 && u == 0 {
                                                continue;
                                            }
                                            let tt = u - wh;
                                            if tt > usize::from(cap) || tt < usize::from(need) {
                                                continue;
                                            }
                                            // 待ちの牌：手の中の枚数がその種類の枚数（4）より少ない待ちか、純カラ（手の中の 4 枚と刻子の 5 枚目）
                                            if wh == 1
                                                && u > 4
                                                && !(key.karaten && u == 5 && t == 1)
                                            {
                                                continue;
                                            }
                                            let cost = (tt as i32 - i32::from(h)).max(0);
                                            let j = idx(m + t + q, p + pp, w + wh, b, q);
                                            if v + cost < next[j] {
                                                next[j] = v + cost;
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        dp = next;
    }
    let mut out = [[[INF; 2]; 2]; 5];
    for m in 0..5 {
        for p in 0..2 {
            for w in 0..2 {
                out[m][p][w] = dp[idx(m, p, w, 0, 0)];
            }
        }
    }
    out
}

/// 七対子の色の表：種類ごとに対子を 0・1・2 組（2 組は 4 枚使い・7 と 9 の読み）、待ちの牌はその中の 1 枚
fn pair_group(key: &GroupKey, n: usize) -> PairTable {
    let mut dp = [[INF; 2]; 8];
    dp[0][0] = 0;
    for i in 0..n {
        let allow = key.allow >> i & 1 != 0;
        let max_u = if !allow {
            0
        } else if key.double >> i & 1 != 0 {
            2
        } else {
            1
        };
        let mut next = [[INF; 2]; 8];
        for u in 0..8 {
            for w in 0..2 {
                let v = dp[u][w];
                if v >= INF {
                    continue;
                }
                for du in 0..=max_u {
                    if u + du > 7 {
                        continue;
                    }
                    for wh in 0..2 - w {
                        if wh == 1 && du == 0 {
                            continue;
                        }
                        let tt = 2 * du - wh;
                        if tt > usize::from(key.cap[i]) || tt < usize::from(key.need[i]) {
                            continue;
                        }
                        let cost = (tt as i32 - i32::from(key.h[i])).max(0);
                        let x = &mut next[u + du][w + wh];
                        if v + cost < *x {
                            *x = v + cost;
                        }
                    }
                }
            }
        }
        dp = next;
    }
    dp
}

#[cfg(test)]
mod tests {
    use super::*;
    use mj_core::rules::presets;
    use mj_core::tile::Tile;

    fn counts(s: &str) -> KindCounts {
        let mut c = [0u8; NUM_KINDS];
        for t in s.split_whitespace() {
            c[t.parse::<Tile>().expect("tile").kind().index()] += 1;
        }
        c
    }

    fn set(kind: OpenKind, t: &str) -> OpenSet {
        OpenSet {
            kind,
            tile: t.parse::<Tile>().expect("tile").kind(),
        }
    }

    fn input<'a>(rules: &'a Rules, hand: &str, sets: &'a [OpenSet], nuki: &str) -> FeverInput<'a> {
        let nuki = counts(nuki);
        let mut seen = nuki;
        for s in sets {
            seen[s.tile.index()] += if s.kind == OpenKind::Pon { 3 } else { 4 };
        }
        FeverInput {
            rules,
            hand: counts(hand),
            sets,
            seen,
            nuki,
            riichi: false,
            fever_started: false,
        }
    }

    fn dist(inp: &FeverInput) -> [i8; FEVER_FIELDS] {
        FeverDist::new(inp).all()
    }

    #[test]
    fn three_sevens_in_a_riichi_tenpai_is_zero() {
        let f = presets::fever_sanma();
        // W を切ると 777p 123s 456s EE SS の聴牌（7p が 3 枚）
        let d = dist(&input(&f, "7p 7p 7p 1s 2s 3s 4s 5s 6s E E S S W", &[], ""));
        assert_eq!(d[1], 0, "{d:?}");
    }

    #[test]
    fn a_seven_that_is_the_wait_does_not_count() {
        let f = presets::fever_sanma();
        // 7p 7p 8p 9p の待ちは 7p だけ：13 枚の 7p は 2 枚なので、7p をもう 1 枚引いて 777p 89p の形にする
        let d = dist(&input(&f, "7p 7p 8p 9p 1s 2s 3s 4s 5s 6s E E E", &[], ""));
        assert_eq!(d[1], 1, "{d:?}");
    }

    #[test]
    fn an_ankan_only_hand_can_riichi_and_its_sevens_count() {
        let f = presets::fever_sanma();
        let sets = [set(OpenKind::Ankan, "7s")];
        // 123p 456p 12s EE ＋ 7s の暗槓：3s 待ちの聴牌、7s は暗槓の 4 枚
        let d = dist(&input(&f, "1p 2p 3p 4p 5p 6p 1s 2s E E", &sets, ""));
        assert_eq!(d[2], 0, "{d:?}");
        // 門前だけの特殊役満（4 枚使いが 3 種類の七対子・大車輪）は、暗槓があると 9
        assert_eq!(d[7], 9);
        assert_eq!(d[9], 9);
    }

    #[test]
    fn a_ponned_hand_has_no_riichi_fields_but_keeps_open_yakuman() {
        let f = presets::fever_sanma();
        let sets = [set(OpenKind::Pon, "E")];
        let d = dist(&input(&f, "7m 7m 7m 7p 7p 7p 7s 7s 1p 1p", &sets, ""));
        for (i, v) in d.iter().enumerate().take(FEVER_TRIGGER_FIELDS) {
            assert_eq!(*v, 9, "{} {d:?}", FEVER_FIELD_NAMES[i]);
        }
        // 7 の三色同刻：777m 777p 77s 11p ＋ 東のポンで、7s と 1p のシャンポンの聴牌
        assert_eq!(d[8], 0, "{d:?}");
        assert_eq!(d[7], 9);
        assert_eq!(d[9], 9);
    }

    #[test]
    fn a_daiminkan_hand_has_no_riichi_fields_but_keeps_open_yakuman() {
        let f = presets::fever_sanma();
        let sets = [set(OpenKind::Minkan, "7m")];
        let d = dist(&input(&f, "7p 7p 7p 7s 7s 7s 2p 3p 5s 5s", &sets, ""));
        for v in d.iter().take(FEVER_TRIGGER_FIELDS) {
            assert_eq!(*v, 9, "{d:?}");
        }
        // 7m の大明槓 ＋ 777p 777s 23p 55s：1p・4p 待ちの 7 の三色同刻
        assert_eq!(d[8], 0, "{d:?}");
        assert_eq!(d[7], 9);
        assert_eq!(d[9], 9);
    }

    #[test]
    fn b_counts_the_tiles_still_to_draw_and_nuki() {
        let f = presets::fever_sanma();
        let hand = "2p 3p 4p 5p 6p 7p 2s 3s 4s 5s 6s E E";
        // 1m 2 枚・フィ萬・バ萬をもう抜いた聴牌
        assert_eq!(dist(&input(&f, hand, &[], "1m 1m Fm Bm"))[4], 0);
        // バ萬がまだ：山から引いて抜く 1 枚
        assert_eq!(dist(&input(&f, hand, &[], "1m 1m Fm"))[4], 1);
        // バ萬が 2 枚とも見えている（引けない）なら届かない
        let mut inp = input(&f, hand, &[], "1m 1m Fm");
        inp.seen[4] = 2;
        assert_eq!(dist(&inp)[4], 9);
        // 手の中のバ萬はすぐ抜ける（抜いた所は形に効かない空き）：聴牌の 12 枚 ＋ バ萬は、空きを埋める 1 枚
        assert_eq!(
            dist(&input(
                &f,
                "2p 3p 4p 5p 6p 7p 2s 3s 4s 5s 6s E Bm",
                &[],
                "1m 1m Fm"
            ))[4],
            1
        );
    }

    #[test]
    fn a_started_fever_and_plain_rules_have_no_trigger_fields() {
        let f = presets::fever_sanma();
        let mut inp = input(&f, "7p 7p 7p 1s 2s 3s 4s 5s 6s E E S S", &[], "");
        assert_eq!(dist(&inp)[1], 0);
        inp.fever_started = true;
        assert!(dist(&inp)[..FEVER_TRIGGER_FIELDS].iter().all(|&v| v == 9));
        // フィーバーのないルールでは全部 9
        let t = presets::tenhou_sanma();
        let inp = input(&t, "7p 7p 7p 1s 2s 3s 4s 5s 6s E E S S", &[], "");
        assert!(dist(&inp)[..FEVER_TRIGGER_FIELDS].iter().all(|&v| v == 9));
    }

    /// もう立直した手：エンジンの昇格（抜き）の道だけ。A・ダブル（7 を 2 種類）は 9、抜きの欄は山から引いて抜く牌の数（オーナー 2026-12-22）
    #[test]
    fn after_riichi_only_nuki_promotion_counts() {
        let f = presets::fever_sanma();
        let hand = "2p 3p 4p 5p 6p 7p 2s 3s 4s 5s 6s E E";
        // 抜きが 1 枚（バ萬）足りない立直の手
        let mut inp = input(&f, hand, &[], "1m 1m Fm");
        inp.riichi = true;
        let d = dist(&inp);
        assert!(d[..4].iter().all(|&v| v == 9), "{d:?}");
        assert_eq!(d[4], 1, "{d:?}");
        // 7 が条件を満たさないので、ダブル（A と B）は 9。全部の抜きは 1m 2・フィ萬 1・バ萬 2 の 5 枚
        assert_eq!(d[5], 9);
        assert_eq!(d[6], 5);
        // 残りのバ萬が見えている、または手の中にある（立直の後は、ツモった牌しか抜けない）と届かない
        let mut seen = inp.clone();
        seen.seen[4] = 2;
        assert_eq!(dist(&seen)[4], 9);
        let mut held = input(&f, "2p 3p 4p 5p 6p 7p 2s 3s 4s 5s 6s E Bm", &[], "1m 1m Fm");
        held.riichi = true;
        held.seen[4] += 1;
        assert_eq!(dist(&held)[4], 9);
        // 立直の時の 7（暗槓を含む）が条件を満たす手のダブル（A と B）は、抜く牌の数
        let sets = [set(OpenKind::Ankan, "7s")];
        let mut seven = input(&f, "2p 3p 4p 5p 6p 7p 2s 3s 4s E", &sets, "1m 1m Fm");
        seven.riichi = true;
        assert_eq!(dist(&seven)[5], 1);
        // 全部そろった時（昇格する抜きの手番）は 0、昇格してフィーバーが始まった後は 9
        let mut done = input(&f, hand, &[], "1m 1m Fm Bm");
        done.riichi = true;
        assert_eq!(dist(&done)[4], 0);
        done.fever_started = true;
        assert!(dist(&done)[..FEVER_TRIGGER_FIELDS].iter().all(|&v| v == 9));
    }

    #[test]
    fn all_nuki_needs_every_kita_tile() {
        let f = presets::fever_sanma();
        let hand = "2p 3p 4p 5p 6p 7p 2s 3s 4s 5s 6s E E";
        // 1m 4・フィ萬 2・バ萬 2 を全部抜いた聴牌
        assert_eq!(dist(&input(&f, hand, &[], "1m 1m 1m 1m Fm Fm Bm Bm"))[6], 0);
        // 1m が 1 枚足りない
        assert_eq!(dist(&input(&f, hand, &[], "1m 1m 1m Fm Fm Bm Bm"))[6], 1);
        // 足りない 1m がドラ表示牌で見えていると届かない
        let mut inp = input(&f, hand, &[], "1m 1m 1m Fm Fm Bm Bm");
        inp.seen[0] += 1;
        assert_eq!(dist(&inp)[6], 9);
    }
}
