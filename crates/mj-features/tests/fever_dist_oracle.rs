//! フィーバーの道のり（`mj_features::fever_dist`）と、mj-core のエンジンの関数での総当たりとの一致（FEVER_RULES_PLAN §28。オーナー 2026-12-21）。
//!
//! フィーバーの条件の 7 欄：手の牌を 1 枚ずつ入れ替えた 13 枚 T のうち、エンジンの聴牌の判定（`Forms::is_tenpai`）が聴牌で、
//! エンジンの発動の関数（`kyoku::fever_by_counts`。T と暗槓の 7 の枚数、抜いた牌の枚数）がその条件を満たすものを探す。
//! 抜きドラの欄は、手の中の抜きの牌を抜く枚数と、山から引いて抜く枚数を全部試す（引いて抜く牌は 1 枚ずつ数える。抜いた所は空き）。
//! もう立直した手（4 手に 1 つ）は、手を変えずに山から引いた抜きの牌を抜き、エンジンの昇格の関数（`kyoku::fever_promotion`）で判定する。
//! 値はちょうど一致すること（隠れる役がないので、許す差はない）。
//!
//! 特殊役満の 4 欄：役の距離の検査（`yaku_dist_oracle.rs`）と同じく、L 回入れ替えた手に 1 枚足した和了の形を `yaku::evaluate` にかけ、
//! その役満が付けば L。役満を重ねないルール（`yakuman.composite = false`）では別の役満が出て隠れることがあるので、そのときだけ動的計画の値が
//! 総当たりより小さいことを許す。大きいことは一度も許さない。
//!
//! ふだんの検査は 2 回の入れ替えまで（`MJ_FULL=1` で 3 回、手の数も多く。push の検査の debug では手を少なく）。

#![allow(clippy::needless_range_loop)]

use mj_core::agari::Forms;
use mj_core::kyoku::{fever_by_counts, fever_promotion};
use mj_core::rules::{Rules, presets};
use mj_core::tile::{KindCounts, NUM_KINDS, TileKind};
use mj_core::wall::kind_copies;
use mj_core::yaku::{OpenKind, OpenSet, RiichiKind, WinInput, Yaku, evaluate};
use mj_features::fever_dist::{
    FEVER_FIELD_NAMES, FEVER_FIELDS, FEVER_TRIGGER_FIELDS, FeverDist, FeverInput,
};
use rand_chacha::ChaCha8Rng;
use rand_core::{RngCore, SeedableRng};
use std::collections::{HashMap, HashSet};

const SEVENS: [usize; 3] = [6, 15, 24];
const SPECIAL: [Yaku; 4] = [
    Yaku::ChiitoiThreeQuads,
    Yaku::SevensDoukou,
    Yaku::Daisharin,
    Yaku::ManzuHonitsu,
];

struct Case {
    hand: KindCounts,
    sets: Vec<OpenSet>,
    seen: KindCounts,
    nuki: KindCounts,
}

fn total(c: &KindCounts) -> usize {
    c.iter().map(|&n| usize::from(n)).sum()
}

/// `start` の手（13 枚）から `depth` 回までの入れ替えで届く手の、入れ替えの回数ごとの集まり（同じ手は最初の回だけ）
fn levels(
    start: &HashSet<KindCounts>,
    cap: &KindCounts,
    kinds: &[usize],
    depth: usize,
) -> Vec<Vec<KindCounts>> {
    let mut seen: HashSet<KindCounts> = start.clone();
    let mut out = vec![start.iter().copied().collect::<Vec<_>>()];
    for _ in 0..depth {
        let mut next = Vec::new();
        for h in out.last().expect("level") {
            for out_k in 0..NUM_KINDS {
                if h[out_k] == 0 {
                    continue;
                }
                for &inn in kinds {
                    if inn == out_k || h[inn] >= cap[inn] {
                        continue;
                    }
                    let mut x = *h;
                    x[out_k] -= 1;
                    x[inn] += 1;
                    if seen.insert(x) {
                        next.push(x);
                    }
                }
            }
        }
        out.push(next);
    }
    out
}

/// 手 `h` から、聴牌の枚数 `size`（13 − 3 × 副露）にするまでの引く牌・切る牌を入れた、最初の手の集まり（引く牌の数も返す）
fn start_set(
    h: &KindCounts,
    cap: &KindCounts,
    kinds: &[usize],
    size: usize,
) -> (HashSet<KindCounts>, usize) {
    let n = total(h);
    let mut set = HashSet::from([*h]);
    if n > size {
        for _ in size..n {
            let mut next = HashSet::new();
            for x in &set {
                for k in 0..NUM_KINDS {
                    if x[k] > 0 {
                        let mut y = *x;
                        y[k] -= 1;
                        next.insert(y);
                    }
                }
            }
            set = next;
        }
        return (set, 0);
    }
    for _ in n..size {
        let mut next = HashSet::new();
        for x in &set {
            for &k in kinds {
                if x[k] < cap[k] {
                    let mut y = *x;
                    y[k] += 1;
                    next.insert(y);
                }
            }
        }
        set = next;
    }
    (set, size - n)
}

fn sevens_of(t: &KindCounts, sets: &[OpenSet]) -> [u8; 3] {
    SEVENS.map(|s| {
        t[s] + sets
            .iter()
            .filter(|x| x.kind == OpenKind::Ankan && x.tile.index() == s)
            .map(|_| 4u8)
            .sum::<u8>()
    })
}

/// フィーバーの条件の 7 欄の総当たり（見つからなければ None）
fn brute_trigger(rules: &Rules, c: &Case, depth: usize) -> [Option<usize>; FEVER_TRIGGER_FIELDS] {
    let mut best = [None; FEVER_TRIGGER_FIELDS];
    if !c.sets.iter().all(|s| s.kind == OpenKind::Ankan) {
        return best;
    }
    let forms = Forms::of(rules);
    let copies = kind_copies(&rules.tiles);
    let cap0: KindCounts = std::array::from_fn(|k| copies[k].saturating_sub(c.seen[k]));
    let kinds: Vec<usize> = (0..NUM_KINDS).filter(|&k| copies[k] > 0).collect();
    let closed = c.sets.is_empty();
    let mut tenpai_memo: HashMap<KindCounts, bool> = HashMap::new();
    let zero_nuki = [0u8; NUM_KINDS];
    let kita: Vec<usize> = rules.kita.tiles.iter().map(|x| x.kind().index()).collect();
    // 抜く枚数の組：手の中から x、山から r（抜くのは条件に要る枚数まで。抜きの欄 3 つの「全部」の枚数を上限に）
    let mut variants: Vec<(KindCounts, KindCounts)> = vec![([0; NUM_KINDS], [0; NUM_KINDS])];
    for &k in &kita {
        let mut next = Vec::new();
        let room = copies[k].saturating_sub(c.nuki[k]);
        let unseen = cap0[k].saturating_sub(c.hand[k]);
        for (x, r) in &variants {
            for xi in 0..=c.hand[k].min(room) {
                for ri in 0..=unseen.min(room - xi).min(depth as u8) {
                    let (mut x2, mut r2) = (*x, *r);
                    x2[k] = xi;
                    r2[k] = ri;
                    next.push((x2, r2));
                }
            }
        }
        variants = next;
    }
    for (x, r) in &variants {
        let drawn: usize = r.iter().map(|&n| usize::from(n)).sum();
        if drawn > depth {
            continue;
        }
        let mut hand = c.hand;
        let mut cap = cap0;
        let mut nuki = c.nuki;
        for k in 0..NUM_KINDS {
            hand[k] -= x[k];
            cap[k] -= x[k] + r[k];
            nuki[k] += x[k] + r[k];
        }
        let any_nuki = drawn > 0 || x.iter().any(|&n| n > 0);
        let (start, add) = start_set(&hand, &cap, &kinds, 13 - 3 * c.sets.len());
        if drawn + add > depth {
            continue;
        }
        for (l, level) in levels(&start, &cap, &kinds, depth - drawn - add)
            .iter()
            .enumerate()
        {
            let cost = drawn + add + l;
            for t in level {
                let tenpai = *tenpai_memo
                    .entry(*t)
                    .or_insert_with(|| forms.is_tenpai(t, closed));
                if !tenpai {
                    continue;
                }
                let sv = sevens_of(t, &c.sets);
                let only = |i: usize| -> [u8; 3] {
                    std::array::from_fn(|j| if j == i { sv[j] } else { 0 })
                };
                let a: [bool; 3] =
                    std::array::from_fn(|i| fever_by_counts(rules, &only(i), &zero_nuki).is_some());
                let b = fever_by_counts(rules, &[0; 3], &nuki).is_some();
                let mut got = [false; FEVER_TRIGGER_FIELDS];
                if !any_nuki {
                    got[..3].copy_from_slice(&a);
                    got[3] = fever_by_counts(rules, &sv, &zero_nuki) == Some(true);
                }
                got[4] = b;
                got[5] = (0..3)
                    .any(|i| a[i] && b && fever_by_counts(rules, &only(i), &nuki) == Some(true));
                got[6] = fever_by_counts(rules, &[0; 3], &nuki) == Some(true);
                for f in 0..FEVER_TRIGGER_FIELDS {
                    if got[f] && best[f].is_none_or(|v| cost < v) {
                        best[f] = Some(cost);
                    }
                }
            }
        }
    }
    best
}

/// もう立直した手の、フィーバーの条件の 7 欄の総当たり：手は変えず、山から引いた抜きの牌を抜くたびに、エンジンの昇格の関数
/// （`kyoku::fever_promotion`。`Kyoku::fever_by_kita` が使う）で昇格するかを見る。7 の枚数は今の手の中と暗槓（14 枚の手は全部の牌で数える。
/// 7 でない牌を切った 13 枚と同じ）
fn brute_after_riichi(
    rules: &Rules,
    c: &Case,
    depth: usize,
) -> [Option<usize>; FEVER_TRIGGER_FIELDS] {
    let mut best = [None; FEVER_TRIGGER_FIELDS];
    let copies = kind_copies(&rules.tiles);
    let kita: Vec<usize> = rules.kita.tiles.iter().map(|x| x.kind().index()).collect();
    let zero_nuki = [0u8; NUM_KINDS];
    let sv = sevens_of(&c.hand, &c.sets);
    let a = (0..3).any(|i| {
        let only: [u8; 3] = std::array::from_fn(|j| if j == i { sv[j] } else { 0 });
        fever_by_counts(rules, &only, &zero_nuki).is_some()
    });
    // 種類ごとに山から引いて抜く枚数（見えていない枚数まで）を全部試す
    let mut variants: Vec<KindCounts> = vec![[0; NUM_KINDS]];
    for &k in &kita {
        let unseen = copies[k]
            .saturating_sub(c.seen[k])
            .saturating_sub(c.hand[k]);
        let mut next = Vec::new();
        for r in &variants {
            for n in 0..=unseen.min(depth as u8) {
                let mut r2 = *r;
                r2[k] = n;
                next.push(r2);
            }
        }
        variants = next;
    }
    for r in &variants {
        let cost: usize = r.iter().map(|&n| usize::from(n)).sum();
        if cost > depth {
            continue;
        }
        let nuki: KindCounts = std::array::from_fn(|k| c.nuki[k] + r[k]);
        let p = fever_promotion(rules, &sv, &nuki, None);
        let b = fever_by_counts(rules, &[0; 3], &nuki).is_some();
        let all = fever_by_counts(rules, &[0; 3], &nuki) == Some(true);
        let got = [
            false,
            false,
            false,
            false,
            b && p.is_some(),
            a && b && p == Some(true),
            all && p == Some(true),
        ];
        for f in 0..FEVER_TRIGGER_FIELDS {
            if got[f] && best[f].is_none_or(|v| cost < v) {
                best[f] = Some(cost);
            }
        }
    }
    best
}

/// 特殊役満の 4 欄の総当たり：(一番近い距離, 距離ごとの「別の役満が出た」印)
fn brute_special(rules: &Rules, c: &Case, depth: usize) -> ([Option<i32>; 4], Vec<[bool; 4]>) {
    let forms = Forms::of(rules);
    let copies = kind_copies(&rules.tiles);
    let cap: KindCounts = std::array::from_fn(|k| copies[k].saturating_sub(c.seen[k]));
    let kinds: Vec<usize> = (0..NUM_KINDS).filter(|&k| copies[k] > 0).collect();
    let closed = c.sets.is_empty();
    let mut best = [None; 4];
    // 値は「足りない枚数 − 1」（−1 から depth まで）。masked の添字は値 + 1
    let mut masked = vec![[false; 4]; depth + 2];
    let mut memo: HashMap<KindCounts, ([bool; 4], bool)> = HashMap::new();
    let mut judge = |w: &KindCounts| -> ([bool; 4], bool) {
        if let Some(v) = memo.get(w) {
            return *v;
        }
        let mut got = [false; 4];
        let mut other = false;
        if forms.is_agari(w, closed) {
            for win in 0..NUM_KINDS {
                if w[win] == 0 {
                    continue;
                }
                for tsumo in [true, false] {
                    let inp = WinInput {
                        rules,
                        hand: *w,
                        win_tile: TileKind::new(win as u8).expect("kind"),
                        sets: &c.sets,
                        tsumo,
                        riichi: RiichiKind::None,
                        ippatsu: false,
                        haitei: false,
                        houtei: false,
                        rinshan: false,
                        chankan: false,
                        first_draw: false,
                        oya: false,
                        bakaze: TileKind::new(27).expect("E"),
                        jikaze: TileKind::new(28).expect("S"),
                        dora_indicators: &[],
                        ura_indicators: &[],
                        aka: 0,
                        kita: 0,
                    };
                    let Some(r) = evaluate(&inp) else { continue };
                    let items: Vec<Yaku> = r.yaku.iter().map(|y| y.yaku).collect();
                    for (i, y) in SPECIAL.iter().enumerate() {
                        got[i] |= items.contains(y);
                    }
                    other |= r.yakuman > 0;
                }
            }
        }
        memo.insert(*w, (got, other));
        (got, other)
    };
    let mut record =
        |w: &KindCounts, value: i32, best: &mut [Option<i32>; 4], masked: &mut Vec<[bool; 4]>| {
            let (got, other) = judge(w);
            for i in 0..4 {
                if got[i] && best[i].is_none_or(|v| value < v) {
                    best[i] = Some(value);
                }
                if other && !got[i] {
                    masked[(value + 1) as usize][i] = true;
                }
            }
        };
    let size = 13 - 3 * c.sets.len();
    if total(&c.hand) == size + 1 {
        record(&c.hand, -1, &mut best, &mut masked);
    }
    let (start, add) = start_set(&c.hand, &cap, &kinds, size);
    if add > depth {
        return (best, masked);
    }
    for (l, level) in levels(&start, &cap, &kinds, depth - add).iter().enumerate() {
        for t in level {
            for &k in &kinds {
                if t[k] >= cap[k] {
                    continue;
                }
                let mut w = *t;
                w[k] += 1;
                record(&w, (add + l) as i32, &mut best, &mut masked);
            }
        }
    }
    (best, masked)
}

/// 手を作る：7 の多い手・抜きドラの牌の多い手・和了の形に近い手・特殊役満に近い手。副露（暗槓・ポン・大明槓）と抜いた牌も
fn make_case(rng: &mut ChaCha8Rng, rules: &Rules, i: u64) -> Case {
    let copies = kind_copies(&rules.tiles);
    let r = |rng: &mut ChaCha8Rng, n: usize| (rng.next_u32() as usize) % n;
    let kinds: Vec<usize> = (0..NUM_KINDS).filter(|&k| copies[k] > 0).collect();
    let kita: Vec<usize> = rules.kita.tiles.iter().map(|x| x.kind().index()).collect();
    loop {
        let mut used = [0u8; NUM_KINDS];
        let mut sets = Vec::new();
        // 副露：0〜2 個（7 の暗槓が多め）
        let n_sets = match r(rng, 8) {
            0 | 1 => 1,
            2 => 2,
            _ => 0,
        };
        for _ in 0..n_sets {
            let k = if r(rng, 2) == 0 {
                SEVENS[r(rng, 3)]
            } else {
                kinds[r(rng, kinds.len())]
            };
            if kita.contains(&k) || used[k] > 0 || copies[k] < 4 {
                continue;
            }
            let kind = match r(rng, 3) {
                0 => OpenKind::Ankan,
                1 => OpenKind::Pon,
                _ => OpenKind::Minkan,
            };
            used[k] = if kind == OpenKind::Pon { 3 } else { 4 };
            sets.push(OpenSet {
                kind,
                tile: TileKind::new(k as u8).expect("kind"),
            });
        }
        // 抜いた牌
        let mut nuki = [0u8; NUM_KINDS];
        for &k in &kita {
            let n = r(rng, usize::from(copies[k]) + 1) as u8;
            if r(rng, 2) == 0 {
                nuki[k] = n.min(copies[k]);
                used[k] += nuki[k];
            }
        }
        let size = 13 - 3 * sets.len() + usize::from(r(rng, 2) == 0);
        let mut hand = [0u8; NUM_KINDS];
        // 置き方：0 自由、1 7 を多く、2 抜きの牌と国士の牌、3 七対子（4 枚使い）、4 萬子と字牌、5 和了に近い面子
        let mode = (i % 6) as usize;
        let mut tries = 0;
        while total(&hand) < size && tries < 400 {
            tries += 1;
            let k = match mode {
                1 if r(rng, 2) == 0 => SEVENS[r(rng, 3)],
                2 if r(rng, 2) == 0 => {
                    let y: Vec<usize> = kinds
                        .iter()
                        .copied()
                        .filter(|&k| {
                            kita.contains(&k) || k >= 27 || k % 9 == 0 || k % 9 == 8 || k == 6
                        })
                        .collect();
                    y[r(rng, y.len())]
                }
                4 if r(rng, 4) != 0 => {
                    let y: Vec<usize> = kinds
                        .iter()
                        .copied()
                        .filter(|&k| k == 6 || k >= 27)
                        .collect();
                    y[r(rng, y.len())]
                }
                _ => kinds[r(rng, kinds.len())],
            };
            let want = match mode {
                3 => 2 + 2 * r(rng, 2),
                5 => 1 + 2 * r(rng, 2),
                _ => 1 + r(rng, 3),
            };
            for _ in 0..want {
                if total(&hand) < size && used[k] < copies[k] {
                    hand[k] += 1;
                    used[k] += 1;
                }
            }
            // 和了に近い形：順子を置く
            if mode == 5 && r(rng, 2) == 0 && (9..27).contains(&k) && k % 9 <= 6 {
                for d in 1..3 {
                    if total(&hand) < size && used[k + d] < copies[k + d] {
                        hand[k + d] += 1;
                        used[k + d] += 1;
                    }
                }
            }
        }
        if total(&hand) != size {
            continue;
        }
        // 見えている牌：副露・抜いた牌 ＋ 河などの 0〜12 枚
        let mut seen = nuki;
        for s in &sets {
            seen[s.tile.index()] += if s.kind == OpenKind::Pon { 3 } else { 4 };
        }
        for _ in 0..r(rng, 13) {
            let k = kinds[r(rng, kinds.len())];
            if used[k] < copies[k] {
                used[k] += 1;
                seen[k] += 1;
            }
        }
        return Case {
            hand,
            sets,
            seen,
            nuki,
        };
    }
}

fn run(rules: &Rules, cases: u64, depth: usize, seed: u64) {
    let mut rng = ChaCha8Rng::seed_from_u64(seed);
    let mut exact = [0u32; FEVER_FIELDS];
    let mut far = [0u32; FEVER_FIELDS];
    let mut allowed = [0u32; FEVER_FIELDS];
    let mut riichi_exact = [0u32; FEVER_TRIGGER_FIELDS];
    let mut riichi_cases = 0u32;
    let mut dp_time = std::time::Duration::ZERO;
    for i in 0..cases {
        let mut c = make_case(&mut rng, rules, i);
        // 3 手に 1 つは、もう立直した手（副露が暗槓だけの手）。抜きの欄が届く距離になるよう、抜いた牌を足す
        let riichi = i % 3 == 2 && c.sets.iter().all(|s| s.kind == OpenKind::Ankan);
        if riichi {
            let copies = kind_copies(&rules.tiles);
            for x in &rules.kita.tiles {
                let k = x.kind().index();
                let room = copies[k].saturating_sub(c.hand[k] + c.seen[k]);
                let add = ((rng.next_u32() % 4) as u8).min(room);
                c.nuki[k] += add;
                c.seen[k] += add;
            }
        }
        let inp = FeverInput {
            rules,
            hand: c.hand,
            sets: &c.sets,
            seen: c.seen,
            nuki: c.nuki,
            riichi,
            fever_started: false,
        };
        let t0 = std::time::Instant::now();
        let dp = FeverDist::new(&inp).all();
        dp_time += t0.elapsed();
        let ctx = |f: usize, truth: String| {
            format!(
                "{} riichi={riichi} hand={:?} sets={:?} seen={:?} nuki={:?} dp={} brute={}",
                FEVER_FIELD_NAMES[f], c.hand, c.sets, c.seen, c.nuki, dp[f], truth
            )
        };
        riichi_cases += u32::from(riichi);
        let trig = if riichi {
            brute_after_riichi(rules, &c, depth)
        } else {
            brute_trigger(rules, &c, depth)
        };
        for f in 0..FEVER_TRIGGER_FIELDS {
            match trig[f] {
                Some(t) => {
                    assert_eq!(
                        i32::from(dp[f]),
                        t as i32,
                        "フィーバーの条件の欄が総当たりと違う: {}",
                        ctx(f, t.to_string())
                    );
                    exact[f] += 1;
                    riichi_exact[f] += u32::from(riichi);
                }
                None => {
                    assert!(
                        usize::from(dp[f] as u8) > depth,
                        "総当たりで見つからない距離: {}",
                        ctx(f, "None".into())
                    );
                    far[f] += 1;
                }
            }
        }
        let (sp, masked) = brute_special(rules, &c, depth);
        for i in 0..4 {
            let f = FEVER_TRIGGER_FIELDS + i;
            let d = i32::from(dp[f]);
            match sp[i] {
                Some(t) => {
                    assert!(
                        d <= t,
                        "動的計画が総当たりより遠い: {}",
                        ctx(f, t.to_string())
                    );
                    if d == t {
                        exact[f] += 1;
                    } else {
                        assert!(
                            masked[(d + 1) as usize][i],
                            "動的計画が近すぎる（ほかの役満も出ない）: {}",
                            ctx(f, t.to_string())
                        );
                        allowed[f] += 1;
                    }
                }
                None => {
                    if d <= depth as i32 {
                        assert!(
                            masked[(d + 1) as usize][i],
                            "総当たりで見つからない距離: {}",
                            ctx(f, "None".into())
                        );
                        allowed[f] += 1;
                    } else {
                        far[f] += 1;
                    }
                }
            }
        }
    }
    eprintln!(
        "cases={cases} depth={depth} 動的計画 1 回 {:.1} µs（11 欄。release なら参考）",
        dp_time.as_secs_f64() * 1e6 / cases as f64
    );
    eprintln!("もう立直した手 {riichi_cases}：条件の欄の一致（届く値） {riichi_exact:?}");
    for f in 0..FEVER_FIELDS {
        eprintln!(
            "{:>20}: exact {} farther-than-depth {} allowed-by-other-yakuman {}",
            FEVER_FIELD_NAMES[f], exact[f], far[f], allowed[f]
        );
    }
}

#[test]
fn fever_distance_matches_brute_force_fever_sanma() {
    let full = std::env::var_os("MJ_FULL").is_some();
    let (cases, depth) = if full {
        (300, 3)
    } else if cfg!(debug_assertions) {
        (12, 2)
    } else {
        (60, 2)
    };
    run(&presets::fever_sanma(), cases, depth, 0xfe7d);
}
