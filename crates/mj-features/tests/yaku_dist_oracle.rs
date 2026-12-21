//! 役の距離（`mj_features::yaku_dist`）と、mj-core の役の判定（`yaku::evaluate`）の総当たりとの一致（OBS_V3_DESIGN §C.3 の 1。必須）。
//!
//! 総当たり：手の牌を 1 枚ずつ入れ替え（足す牌は見えている枚数の上限まで）、L 回入れ替えた手に 1 枚足して和了の形になり、
//! その和了を `yaku::evaluate` にかけて（和了牌・ツモかロンを全部試す）役が付けば、その役の距離は L。
//! 一般形・七対子・国士無双は役でなく形なので、シャンテン数の計算（`ShantenCalc`）で和了の形かを見る。
//!
//! `evaluate` は点数の一番高い読み方だけを返すので、役満が普通の役を消す（四暗刻と対々和など）・別の読み方が勝つ（二盃口と七対子、
//! 順子の読みと刻子の読み）ことがある。動的計画の値が総当たりより小さいのは、その距離の和了の形で、そういう「隠す役」が出たときだけ許す
//! （[`masks`]。許した数は数えて出す）。動的計画の値が総当たりより大きいことは、一度も許さない。
//!
//! ふだんの検査は 2 回の入れ替えまで（`MJ_FULL=1` で 3 回、手の数も多く。push の検査の debug では手を 1/3 に）。

#![allow(clippy::needless_range_loop)] // 役・距離の番号で複数の配列を引く

use mj_core::agari::Forms;
use mj_core::rules::{NorthAsMeld, Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{KindCounts, NUM_KINDS, TileKind};
use mj_core::wall::kind_in_use;
use mj_core::yaku::{OpenKind, OpenSet, RiichiKind, WinInput, Yaku, evaluate};
use mj_features::yaku_dist::{DistInput, FAMILIES, FAMILY_NAMES, YAKU_IMPOSSIBLE, YakuDist};
use rand_chacha::ChaCha8Rng;
use rand_core::{RngCore, SeedableRng};
use std::collections::{HashMap, HashSet};

const STANDARD: usize = 0;
const CHIITOI: usize = 1;
const KOKUSHI: usize = 17;
const YAKUMAN: usize = 18;

/// 役ごとの、その役が付いたと見る判定の役（`evaluate` の役の一覧に 1 つでもあれば）
fn witnesses(f: usize) -> &'static [Yaku] {
    use Yaku::*;
    match f {
        2 => &[Tanyao],
        3 => &[
            YakuhaiHaku,
            YakuhaiHatsu,
            YakuhaiChun,
            YakuhaiBakaze,
            YakuhaiJikaze,
            YakuhaiNorth,
        ],
        4 => &[Pinfu],
        5 => &[Iipeikou, Ryanpeikou],
        6 => &[Ryanpeikou],
        7 => &[Chanta, Junchan],
        8 => &[Junchan],
        9 => &[Ittsu],
        10 => &[SanshokuDoukou],
        11 => &[Toitoi],
        12 => &[Sanankou, Suuankou, SuuankouTanki],
        13 => &[Shousangen],
        14 => &[Honroutou],
        15 => &[Honitsu, Chinitsu],
        16 => &[Chinitsu],
        18 => &[
            Daisangen,
            Suuankou,
            SuuankouTanki,
            Shousuushii,
            Daisuushii,
            Tsuuiisou,
            Ryuuiisou,
            Chinroutou,
            Chuuren,
            JunseiChuuren,
        ],
        _ => &[],
    }
}

/// 役ごとの、その役を隠しうる役（点数の一番高い読み方で、その役の代わりに出る役）。役満は普通の役を全部隠す
fn masks(f: usize) -> &'static [Yaku] {
    use Yaku::*;
    match f {
        4 => &[Sanankou, Toitoi, Chiitoitsu, Chanta, Junchan],
        5 => &[Sanankou, Toitoi, Chiitoitsu],
        // 4 枚使いの七対子（フィーバー三麻、1 つごとに ＋4 翻）は、同じ手の二盃口より点数が高い（その役のないルールでは出ない）
        6 => &[ChiitoiQuads],
        7 | 8 => &[Sanankou, Toitoi, Honroutou, Chiitoitsu, Ittsu],
        9 => &[Sanankou, Toitoi, Chiitoitsu, Chanta, Junchan],
        11 => &[
            Iipeikou, Ryanpeikou, Pinfu, Chanta, Junchan, Ittsu, Chiitoitsu,
        ],
        12 => &[
            Pinfu, Iipeikou, Ryanpeikou, Ittsu, Chanta, Junchan, Chiitoitsu,
        ],
        // 足した役満（フィーバー三麻の特殊役満）。役満を重ねないルール（yakuman.composite = false）では、翻の高い方だけが出る
        // （四暗刻 30 翻より特殊役満 40 翻が高い）。足した役満のないルールでは出ない
        18 => &[ChiitoiThreeQuads, SevensDoukou, Daisharin, ManzuHonitsu],
        _ => &[],
    }
}

struct Ctx<'a> {
    rules: &'a Rules,
    calc: ShantenCalc,
    sets: &'a [OpenSet],
    cap: KindCounts,
    bakaze: TileKind,
    jikaze: TileKind,
}

/// 和了の形の手 1 つについて、役ごとの (付いた, 隠された)
fn judge(
    c: &Ctx,
    t: &KindCounts,
    cache: &mut HashMap<KindCounts, ([bool; FAMILIES], [bool; FAMILIES])>,
) -> ([bool; FAMILIES], [bool; FAMILIES]) {
    if let Some(v) = cache.get(t) {
        return *v;
    }
    let melds = c.sets.len() as u8;
    let mut got = [false; FAMILIES];
    let mut masked = [false; FAMILIES];
    let std_ok = c.calc.shanten_standard(t, melds) == -1;
    let chi_ok = melds == 0 && c.calc.shanten_chiitoi(t) == -1;
    let kok_ok = melds == 0 && c.calc.shanten_kokushi(t) == -1;
    got[STANDARD] = std_ok;
    got[CHIITOI] = chi_ok;
    got[KOKUSHI] = kok_ok;
    if std_ok || chi_ok || kok_ok {
        for win in 0..NUM_KINDS {
            if t[win] == 0 {
                continue;
            }
            for tsumo in [true, false] {
                let w = WinInput {
                    rules: c.rules,
                    hand: *t,
                    win_tile: TileKind::new(win as u8).unwrap(),
                    sets: c.sets,
                    tsumo,
                    riichi: RiichiKind::None,
                    ippatsu: false,
                    haitei: false,
                    houtei: false,
                    rinshan: false,
                    chankan: false,
                    first_draw: false,
                    oya: false,
                    bakaze: c.bakaze,
                    jikaze: c.jikaze,
                    dora_indicators: &[],
                    ura_indicators: &[],
                    aka: 0,
                    kita: 0,
                };
                let Some(r) = evaluate(&w) else { continue };
                let items: Vec<Yaku> = r.yaku.iter().map(|y| y.yaku).collect();
                for f in 2..FAMILIES {
                    if f == KOKUSHI {
                        continue;
                    }
                    if witnesses(f).iter().any(|y| items.contains(y)) {
                        got[f] = true;
                    }
                    let yakuman_hides = f != YAKUMAN && r.yakuman > 0;
                    if yakuman_hides || masks(f).iter().any(|y| items.contains(y)) {
                        masked[f] = true;
                    }
                }
            }
        }
    }
    cache.insert(*t, (got, masked));
    (got, masked)
}

/// 総当たり：役ごとの (一番近い距離〔depth 回の入れ替えまでで見つからなければ None〕, 距離ごとの「隠された」印)
fn brute(
    c: &Ctx,
    hand: &KindCounts,
    depth: usize,
) -> ([Option<usize>; FAMILIES], Vec<[bool; FAMILIES]>) {
    let mut best = [None; FAMILIES];
    let mut masked_at = vec![[false; FAMILIES]; depth + 1];
    let mut cache = HashMap::new();
    let mut level: HashSet<KindCounts> = HashSet::from([*hand]);
    for l in 0..=depth {
        for h in &level {
            for k in 0..NUM_KINDS {
                if h[k] >= c.cap[k] {
                    continue;
                }
                let mut t = *h;
                t[k] += 1;
                let (got, masked) = judge(c, &t, &mut cache);
                for f in 0..FAMILIES {
                    if got[f] && best[f].is_none() {
                        best[f] = Some(l);
                    }
                    masked_at[l][f] |= masked[f];
                }
            }
        }
        if l == depth || best.iter().all(Option::is_some) {
            break;
        }
        let mut next = HashSet::new();
        for h in &level {
            for out in 0..NUM_KINDS {
                if h[out] == 0 {
                    continue;
                }
                for inn in 0..NUM_KINDS {
                    if inn == out || h[inn] >= c.cap[inn] {
                        continue;
                    }
                    let mut x = *h;
                    x[out] -= 1;
                    x[inn] += 1;
                    next.insert(x);
                }
            }
        }
        level = next;
    }
    (best, masked_at)
}

/// 么九牌の種類か（7 を 9 とも読む色の 7 を含む。フィーバー三麻の 7m。ほかのルールでは么九牌だけ）
fn yaochu_of(rules: &Rules) -> impl Fn(usize) -> bool {
    let forms = Forms::of(rules);
    move |k| forms.is_yaochu_tile(TileKind::new(k as u8).unwrap())
}

/// 手の作り方：完成した形から数枚を入れ替える（近い距離を多く試すため）か、種類を絞った手
fn make_case(
    rng: &mut ChaCha8Rng,
    rules: &Rules,
    i: u64,
) -> (KindCounts, Vec<OpenSet>, KindCounts) {
    let exists: Vec<usize> = (0..NUM_KINDS)
        .filter(|&k| kind_in_use(rules.tiles.manzu, TileKind::new(k as u8).unwrap()))
        .collect();
    let pick = |rng: &mut ChaCha8Rng, pool: &[usize]| pool[(rng.next_u32() as usize) % pool.len()];
    let yaochu = yaochu_of(rules);
    // 種類の絞り方：全部・一色＋字牌・么九牌・字牌の多い手
    let pool: Vec<usize> = match i % 4 {
        0 => exists.clone(),
        1 => {
            let s = 1 + (rng.next_u32() % 2) as usize;
            exists
                .iter()
                .copied()
                .filter(|&k| k >= 27 || k / 9 == s)
                .collect()
        }
        2 => exists.iter().copied().filter(|&k| yaochu(k)).collect(),
        _ => exists
            .iter()
            .copied()
            .filter(|&k| k >= 27 || rng.next_u32().is_multiple_of(3))
            .collect(),
    };
    let mut all = [0u8; NUM_KINDS];
    let mut sets = Vec::new();
    // 副露（三麻はポン・暗槓・明槓だけ）を 0〜2 個
    let n_melds = match rng.next_u32() % 6 {
        0 => 2,
        1 | 2 => 1,
        _ => 0,
    };
    // 形に使えない牌・国士無双だけの牌（フィーバー三麻の 1m・フィ萬・バ萬。抜きドラで、切れず・鳴けない）は副露にしない
    let forms = Forms::of(rules);
    let unusable = forms.dead_kinds() | forms.kokushi_only_kinds();
    for _ in 0..n_melds {
        let k = pick(rng, &pool);
        if all[k] > 0 || unusable >> k & 1 != 0 {
            continue;
        }
        let kind = match rng.next_u32() % 4 {
            0 => OpenKind::Ankan,
            1 => OpenKind::Minkan,
            _ => OpenKind::Pon,
        };
        all[k] = if kind == OpenKind::Pon { 3 } else { 4 };
        sets.push(OpenSet {
            kind,
            tile: TileKind::new(k as u8).unwrap(),
        });
    }
    let n = 13 - 3 * sets.len();
    let mut hand = [0u8; NUM_KINDS];
    let mut placed = 0;
    while placed < n {
        let k = pick(rng, &pool);
        // 対子・刻子ができやすいよう、同じ種類を続けて置くことがある
        let want = 1 + (rng.next_u32() % 3) as usize;
        for _ in 0..want {
            if placed < n && all[k] < 4 {
                hand[k] += 1;
                all[k] += 1;
                placed += 1;
            }
        }
    }
    // 見えている牌（他家の河など）：残りから 0〜24 枚
    let mut seen = [0u8; NUM_KINDS];
    for s in &sets {
        seen[s.tile.index()] += if s.kind == OpenKind::Pon { 3 } else { 4 };
    }
    let extra = rng.next_u32() % 25;
    for _ in 0..extra {
        let k = pick(rng, &exists);
        if all[k] < 4 {
            all[k] += 1;
            seen[k] += 1;
        }
    }
    (hand, sets, seen)
}

/// 完成した形（面子 4 つ＋雀頭、または国士・七対子）を作り、1 枚抜いてから `swaps` 回入れ替える。副露なし
fn make_near(
    rng: &mut ChaCha8Rng,
    rules: &Rules,
    i: u64,
) -> (KindCounts, Vec<OpenSet>, KindCounts) {
    let exists: Vec<usize> = (0..NUM_KINDS)
        .filter(|&k| kind_in_use(rules.tiles.manzu, TileKind::new(k as u8).unwrap()))
        .collect();
    let r = |rng: &mut ChaCha8Rng, n: usize| (rng.next_u32() as usize) % n;
    let yaochu = yaochu_of(rules);
    let suit = 1 + r(rng, 2);
    // 形の種類：0 一色の順子の多い手（清一色・一気通貫・平和）、1 断么九、2 一盃口・二盃口、3 国士、4 七対子、5 么九の順子（全帯）、6 自由
    let shape = (i / 2) % 7;
    let mut hand: KindCounts;
    let ok = |h: &KindCounts| h.iter().all(|&x| x <= 4);
    loop {
        hand = [0u8; NUM_KINDS];
        match shape {
            3 => {
                for &k in exists.iter().filter(|&&k| yaochu(k)) {
                    hand[k] = 1;
                }
                let y: Vec<usize> = exists.iter().copied().filter(|&k| hand[k] == 1).collect();
                hand[y[r(rng, y.len())]] += 1;
            }
            4 => {
                let mut ks = exists.clone();
                for _ in 0..7 {
                    let j = r(rng, ks.len());
                    hand[ks.remove(j)] = 2;
                }
            }
            _ => {
                let seq_start = |rng: &mut ChaCha8Rng| -> usize {
                    match shape {
                        0 => suit * 9 + r(rng, 7),
                        1 => (1 + r(rng, 2)) * 9 + 1 + r(rng, 5),
                        5 => (1 + r(rng, 2)) * 9 + [0, 6][r(rng, 2)],
                        _ => (1 + r(rng, 2)) * 9 + r(rng, 7),
                    }
                };
                let pool: Vec<usize> = match shape {
                    0 => exists
                        .iter()
                        .copied()
                        .filter(|&k| k < 27 && k / 9 == suit)
                        .collect(),
                    1 => exists
                        .iter()
                        .copied()
                        .filter(|&k| k < 27 && k % 9 != 0 && k % 9 != 8)
                        .collect(),
                    5 => exists.iter().copied().filter(|&k| yaochu(k)).collect(),
                    _ => exists.clone(),
                };
                if shape == 2 {
                    let s1 = seq_start(rng);
                    let s2 = if r(rng, 2) == 0 { seq_start(rng) } else { 99 };
                    for d in 0..3 {
                        hand[s1 + d] += 2;
                        if s2 != 99 {
                            hand[s2 + d] += 2;
                        }
                    }
                    let rest = if s2 == 99 { 2 } else { 0 };
                    for _ in 0..rest {
                        let s = seq_start(rng);
                        for d in 0..3 {
                            hand[s + d] += 1;
                        }
                    }
                } else {
                    for _ in 0..4 {
                        if r(rng, 4) != 0 {
                            let s = seq_start(rng);
                            for d in 0..3 {
                                hand[s + d] += 1;
                            }
                        } else {
                            hand[pool[r(rng, pool.len())]] += 3;
                        }
                    }
                }
                hand[pool[r(rng, pool.len())]] += 2;
            }
        }
        if ok(&hand) {
            break;
        }
    }
    // 1 枚抜いて 13 枚に
    let held: Vec<usize> = (0..NUM_KINDS).filter(|&k| hand[k] > 0).collect();
    hand[held[r(rng, held.len())]] -= 1;
    // 0〜2 回の入れ替え
    for _ in 0..r(rng, 3) {
        let held: Vec<usize> = (0..NUM_KINDS).filter(|&k| hand[k] > 0).collect();
        let out = held[r(rng, held.len())];
        let inn = exists[r(rng, exists.len())];
        if inn != out && hand[inn] < 4 {
            hand[out] -= 1;
            hand[inn] += 1;
        }
    }
    let mut seen = [0u8; NUM_KINDS];
    for _ in 0..r(rng, 20) {
        let k = exists[r(rng, exists.len())];
        if hand[k] + seen[k] < 4 {
            seen[k] += 1;
        }
    }
    (hand, Vec::new(), seen)
}

/// 4 枚使いの七対子の形の、牌の種類だけで決まる役満（緑一色・清老頭。オーナー 2026-12-21、FEVER_RULES_PLAN §27.4）に近い手。
/// 緑の牌か老頭牌（7m は 9m とも読む）だけで、4 枚使いを 1〜3 種類含む七対子を作り、1 枚抜いてから 0〜2 回入れ替える。副露なし
fn make_quads_chiitoi(
    rng: &mut ChaCha8Rng,
    rules: &Rules,
    i: u64,
) -> (KindCounts, Vec<OpenSet>, KindCounts) {
    let exists: Vec<usize> = (0..NUM_KINDS)
        .filter(|&k| kind_in_use(rules.tiles.manzu, TileKind::new(k as u8).unwrap()))
        .collect();
    let r = |rng: &mut ChaCha8Rng, n: usize| (rng.next_u32() as usize) % n;
    let green = [19usize, 20, 21, 23, 25, 32];
    let terminal = [6usize, 9, 17, 18, 26]; // 7m（9m と読む）・1p・9p・1s・9s
    let mut pool: Vec<usize> = if i.is_multiple_of(2) {
        green.to_vec()
    } else {
        terminal.to_vec()
    };
    // 4 枚使いの数：14 = 4q + 2p、種類は q + p 個
    let quads = loop {
        let q = 1 + r(rng, 3);
        if q + (14 - 4 * q) / 2 <= pool.len() {
            break q;
        }
    };
    let mut hand = [0u8; NUM_KINDS];
    for j in 0..(quads + (14 - 4 * quads) / 2) {
        let k = pool.remove(r(rng, pool.len()));
        hand[k] = if j < quads { 4 } else { 2 };
    }
    let held: Vec<usize> = (0..NUM_KINDS).filter(|&k| hand[k] > 0).collect();
    hand[held[r(rng, held.len())]] -= 1;
    for _ in 0..r(rng, 3) {
        let held: Vec<usize> = (0..NUM_KINDS).filter(|&k| hand[k] > 0).collect();
        let out = held[r(rng, held.len())];
        let inn = exists[r(rng, exists.len())];
        if inn != out && hand[inn] < 4 {
            hand[out] -= 1;
            hand[inn] += 1;
        }
    }
    let mut seen = [0u8; NUM_KINDS];
    for _ in 0..r(rng, 12) {
        let k = exists[r(rng, exists.len())];
        if hand[k] + seen[k] < 4 {
            seen[k] += 1;
        }
    }
    (hand, Vec::new(), seen)
}

fn run(rules: &Rules, cases: u64, depth: usize, seed: u64) {
    run_with(rules, cases, depth, seed, |rng, i| {
        if i % 2 == 0 {
            make_case(rng, rules, i / 2)
        } else {
            make_near(rng, rules, i)
        }
    });
}

fn run_with(
    rules: &Rules,
    cases: u64,
    depth: usize,
    seed: u64,
    mut make: impl FnMut(&mut ChaCha8Rng, u64) -> (KindCounts, Vec<OpenSet>, KindCounts),
) {
    let calc = ShantenCalc::for_rules(rules);
    let mut rng = ChaCha8Rng::seed_from_u64(seed);
    let mut allowed = [0u32; FAMILIES];
    let mut checked = [0u32; FAMILIES];
    let mut exact = [0u32; FAMILIES];
    let mut dp_time = std::time::Duration::ZERO;
    for i in 0..cases {
        let (hand, sets, seen) = make(&mut rng, i);
        let exists: [bool; NUM_KINDS] = std::array::from_fn(|k| {
            kind_in_use(rules.tiles.manzu, TileKind::new(k as u8).unwrap())
        });
        let bakaze = TileKind::new(27).unwrap();
        let jikaze = TileKind::new(27 + (i % 3) as u8).unwrap();
        let mut yakuhai = [false; NUM_KINDS];
        for k in [31, 32, 33, bakaze.index(), jikaze.index()] {
            yakuhai[k] = true;
        }
        yakuhai[30] |= rules.kita.north_as_meld == NorthAsMeld::Yakuhai;
        let inp = DistInput {
            hand,
            sets: &sets,
            seen,
            exists,
            yakuhai,
            kuitan: rules.calls.kuitan,
            forms: Forms::of(rules),
        };
        let t0 = std::time::Instant::now();
        let dp = YakuDist::new(&inp).all();
        dp_time += t0.elapsed();
        let mut cap = [0u8; NUM_KINDS];
        for k in 0..NUM_KINDS {
            if exists[k] {
                cap[k] = 4u8.saturating_sub(seen[k]);
            }
        }
        let c = Ctx {
            rules,
            calc: calc.clone(),
            sets: &sets,
            cap,
            bakaze,
            jikaze,
        };
        let (best, masked_at) = brute(&c, &hand, depth);
        for f in 0..FAMILIES {
            let d = dp[f];
            let truth = best[f].map(|l| l as i8);
            let ctx = || {
                format!(
                    "{} hand={:?} sets={:?} seen={:?} dp={} brute={:?}",
                    FAMILY_NAMES[f], hand, sets, seen, d, truth
                )
            };
            match truth {
                Some(t) => {
                    assert!(d <= t, "動的計画が総当たりより遠い: {}", ctx());
                    if d == t {
                        exact[f] += 1;
                    } else {
                        assert!(
                            masked_at[d as usize][f],
                            "動的計画が近すぎる（隠す役もない）: {}",
                            ctx()
                        );
                        allowed[f] += 1;
                    }
                }
                None => {
                    if (d as usize) <= depth && d != YAKU_IMPOSSIBLE {
                        assert!(
                            masked_at[d as usize][f],
                            "総当たりで見つからない距離: {}",
                            ctx()
                        );
                        allowed[f] += 1;
                    }
                }
            }
            checked[f] += 1;
        }
    }
    eprintln!(
        "cases={cases} depth={depth} 動的計画 1 回 {:.1} µs（19 欄、release なら参考）",
        dp_time.as_secs_f64() * 1e6 / cases as f64
    );
    for f in 0..FAMILIES {
        eprintln!(
            "{:>16}: checked {} exact(<= depth) {} allowed-by-mask {}",
            FAMILY_NAMES[f], checked[f], exact[f], allowed[f]
        );
    }
}

#[test]
fn yaku_distance_matches_brute_force_tenhou_sanma() {
    let full = std::env::var_os("MJ_FULL").is_some();
    // push の検査（debug）は 1/3 の手（約 1 分）。release のふだんは 60 手、MJ_FULL=1 は 600 手・3 回の入れ替えまで
    let (cases, depth) = if full {
        (600, 3)
    } else if cfg!(debug_assertions) {
        (20, 2)
    } else {
        (60, 2)
    };
    run(&presets::tenhou_sanma(), cases, depth, 0xd157);
}

#[test]
fn yaku_distance_matches_brute_force_mjsoul_sanma() {
    let full = std::env::var_os("MJ_FULL").is_some();
    let (cases, depth) = if full {
        (300, 3)
    } else if cfg!(debug_assertions) {
        (10, 2)
    } else {
        (30, 2)
    };
    run(&presets::mjsoul_sanma(), cases, depth, 0x5017);
}

/// フィーバー三麻の和了の形（フィ萬・バ萬は使えない、1m は国士無双だけ、7m は 9m とも読む、4 枚使いの七対子。2026-12-21）
#[test]
fn yaku_distance_matches_brute_force_fever_sanma() {
    let full = std::env::var_os("MJ_FULL").is_some();
    let (cases, depth) = if full {
        (600, 3)
    } else if cfg!(debug_assertions) {
        (20, 2)
    } else {
        (60, 2)
    };
    run(&presets::fever_sanma(), cases, depth, 0xfe7e);
}

/// フィーバー三麻の、4 枚使いの七対子の形の緑一色・清老頭に近い手（オーナー 2026-12-21、FEVER_RULES_PLAN §27.4）
#[test]
fn yaku_distance_matches_brute_force_fever_quads_chiitoi() {
    let full = std::env::var_os("MJ_FULL").is_some();
    let (cases, depth) = if full {
        (200, 3)
    } else if cfg!(debug_assertions) {
        (10, 2)
    } else {
        (40, 2)
    };
    let rules = presets::fever_sanma();
    run_with(&rules, cases, depth, 0x7a11, |rng, i| {
        make_quads_chiitoi(rng, &rules, i)
    });
}
