//! 立直の列の裏ドラ（OBS_V3_DESIGN §J.8、§D.1 の 4b）：`SeatView::ura_outlook`。
//!
//! 自己対戦の判断から、立直の宣言の候補（切った後の 13 枚。まだ立直していない）と、もう立直している人の応答の場面（13 枚形。
//! フィーバー三麻はロンだけの判断、`riichi.auto_win_after_riichi`）を集め、
//! 見えない牌を配り直して数えた値と比べる。
//!
//! - 表示牌が 1・2 枚：和了牌と表示牌の並びを全部数え上げた値と同じ（差 1e-4 以下）。2 枚は表示牌を足した場面も作る
//! - 表示牌が 3 枚（表示牌を足した場面）：無作為に配り直した平均と、標準誤差の 4.5 倍以内
//! - 和了牌・表示牌は自分から見えない牌から戻さずに取る。翻と順位はエンジンの和了の評価（`win_result_with_ura`）と
//!   本物の点（`win_now_with_ura`）で数える（`ura_outlook` の中の計算とは別の道）
//! - 見えない牌は山の牌を 1 枚ずつ数える（フィ萬・バ萬は 2 枚。`ura_outlook` は `SeatView::unseen_in`、オーナー 2026-12-20）。
//!   宣言するとフィーバーになる立直の和了は、フィーバーの人のレーキで数える。純カラの立直（フィーバー三麻の `pure_karaten_riichi`）は None。
//!   どちらも場面を 300 個ずつ集めると出る（30 個では出ない）。乗る翻はツモとロンで別に数える（ツモだけ役満になる形、
//!   `ura_outlook_counts_ron_apart_from_a_yakuman_tsumo`。2026-12-20）
//! - 天鳳三麻・雀魂三麻・フィーバー三麻。順位が上がる場面（`up` > 0）が、どのルールでも 1 つ以上ある。フィーバー三麻の自己対戦は
//!   全員 0 点の最初の局で終わることが多く、和了すれば裏によらず 1 位なので、自分を 4〜24 点（フィーバーの点の単位。和了 1 回で 9〜24 点ほど動く）下げた卓で数える

#![allow(clippy::needless_range_loop)] // 牌の種類・道の番号で複数の配列を同時に引く

use mj_core::action::Action;
use mj_core::game::{Game, TableState, WallSource};
use mj_core::kyoku::{FeverSeen, SeatView, TableView, UraStats, WIN_WAYS, WinSituation};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{KindCounts, NUM_KINDS, TileKind};
use mj_core::wall::{kind_in_use, tile_multiset, uniform_below};
use mj_core::yaku::{RiichiKind, Yaku};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;
use std::collections::HashMap;

struct Case {
    v: SeatView,
    t: TableView,
    hand: KindCounts,
    riichi_now: RiichiKind,
    if_declared: RiichiKind,
}

impl Case {
    fn declare(&self) -> bool {
        self.riichi_now == RiichiKind::None
    }
    fn kind(&self) -> RiichiKind {
        if self.declare() {
            self.if_declared
        } else {
            self.riichi_now
        }
    }
    /// 立直の棒を出した後の卓（宣言の候補のとき）。`win_now_with_ura` は棒をもう出した卓で数える
    fn table_after_stick(&self, rules: &Rules) -> TableView {
        let mut t = self.t.clone();
        if self.declare() {
            t.scores[usize::from(t.seat)] -= rules.points.riichi_deposit;
            t.kyotaku += 1;
        }
        t
    }
}

/// 自己対戦で場面を集める（宣言の候補 `want` 個と、立直している人の応答 `want` 個まで）
fn cases(rules: &Rules, want: usize, uneven: bool) -> Vec<Case> {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let (mut dec, mut now) = (Vec::new(), Vec::new());
    for seed in 0..400u64 {
        if dec.len() >= want && now.len() >= want {
            break;
        }
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0x0a7);
        let mut kinds = [RiichiKind::None; 4];
        while !g.is_over() {
            let start = g.state().clone();
            let k = g.current_kyoku();
            let mut acts = Vec::new();
            for d in g.decisions() {
                let v = k.seat_view(d.seat);
                let t = TableView {
                    start: start.clone(),
                    scores: k.scores().to_vec(),
                    kyotaku: k.kyotaku(),
                    seat: d.seat,
                };
                let mut tiles: Vec<_> = d
                    .choices
                    .iter()
                    .filter_map(|a| match a {
                        Action::Reach { tile, .. } => Some(*tile),
                        _ => None,
                    })
                    .collect();
                tiles.dedup_by_key(|x| x.kind());
                if dec.len() < want {
                    for tile in tiles.iter().take(2) {
                        let Some(v2) = v.after_discard(*tile) else {
                            continue;
                        };
                        dec.push(Case {
                            hand: v2.hand,
                            v: v2,
                            t: t.clone(),
                            riichi_now: RiichiKind::None,
                            if_declared: k.riichi_kind_if_declared(d.seat),
                        });
                    }
                }
                let a = greedy_choice(
                    &mut rng,
                    &d.choices,
                    &k.concealed_counts(d.seat),
                    k.melds(d.seat).len() as u8,
                    &calc,
                    30,
                );
                if matches!(a, Action::Reach { .. }) {
                    kinds[usize::from(d.seat)] = k.riichi_kind_if_declared(d.seat);
                }
                acts.push((d.seat, a));
            }
            // もう立直している席（フィーバー三麻では判断が回らない席もある）から見た 13 枚形の場面。ほかの席の判断の時に取る
            if now.len() < want
                && let Some(d) = g.decisions().first()
            {
                for s in 0..k.scores().len() as u8 {
                    let v = k.seat_view(s);
                    if s == d.seat
                        || kinds[usize::from(s)] == RiichiKind::None
                        || v.hand.iter().map(|&x| u32::from(x)).sum::<u32>() % 3 != 1
                    {
                        continue;
                    }
                    now.push(Case {
                        hand: v.hand,
                        v,
                        t: TableView {
                            start: start.clone(),
                            scores: k.scores().to_vec(),
                            kyotaku: k.kyotaku(),
                            seat: s,
                        },
                        riichi_now: kinds[usize::from(s)],
                        if_declared: RiichiKind::Single,
                    });
                    break;
                }
            }
            let before = k.events().len();
            g.step(&acts).expect("legal step");
            if g.current_kyoku().events().len() < before {
                kinds = [RiichiKind::None; 4];
            }
        }
    }
    assert!(
        dec.len() >= want && now.len() >= want,
        "{} {}",
        dec.len(),
        now.len()
    );
    dec.truncate(want);
    now.truncate(want);
    let mut all: Vec<Case> = dec.into_iter().chain(now).collect();
    if uneven {
        // 自分を下げ、ほかの席を上げる（局の始めも同じだけ）。差は場面ごとに 4 通り（フィーバーの点の単位）
        for (i, c) in all.iter_mut().enumerate() {
            let d = [4, 8, 14, 24][i % 4];
            let me = usize::from(c.t.seat);
            for (s, (x, y)) in
                c.t.scores
                    .iter_mut()
                    .zip(c.t.start.scores.iter_mut())
                    .enumerate()
            {
                let o = if s == me { -d } else { d / 2 };
                *x += o;
                *y += o;
            }
        }
    }
    all
}

/// 配り直しの側の数え方（`ura_outlook` とは別の道）
struct Truth<'a> {
    rules: &'a Rules,
    c: &'a Case,
    t: TableView,
    waits: Vec<TileKind>,
    one: HashMap<(usize, usize, bool), u8>,
    rank: HashMap<(usize, usize, Vec<usize>), Option<u8>>,
}

impl<'a> Truth<'a> {
    fn new(rules: &'a Rules, c: &'a Case) -> Self {
        // 山の牌を 1 枚ずつ数えた枚数（種類ごとの枚数を決め打ちしない）
        let mut set = [0u8; NUM_KINDS];
        for t in tile_multiset(&rules.tiles) {
            set[t.kind().index()] += 1;
        }
        let waits = (0..NUM_KINDS)
            .map(|k| TileKind::new(k as u8).unwrap())
            .filter(|&w| {
                let mut h = c.hand;
                h[w.index()] += 1;
                h[w.index()] <= set[w.index()]
                    && c.v
                        .win_result_with_ura(rules, &c.hand, w, true, c.kind(), &[])
                        .is_some()
            })
            .collect();
        Truth {
            rules,
            c,
            t: c.table_after_stick(rules),
            waits,
            one: HashMap::new(),
            rank: HashMap::new(),
        }
    }
    /// 表示牌 1 枚の裏の翻（ツモかロンか。ツモだけ役満になる形では、ツモに裏が乗らない）
    fn han1(&mut self, w: TileKind, ind: TileKind, tsumo: bool) -> u8 {
        let (rules, c) = (self.rules, self.c);
        *self
            .one
            .entry((w.index(), ind.index(), tsumo))
            .or_insert_with(|| {
                c.v.win_result_with_ura(rules, &c.hand, w, tsumo, c.kind(), &[ind])
                    .map_or(0, |r| {
                        r.yaku
                            .iter()
                            .filter(|y| y.yaku == Yaku::Ura)
                            .map(|y| y.han)
                            .sum()
                    })
            })
    }
    /// 道 `way` で和了した後の順位
    fn rank(&mut self, w: TileKind, way: usize, ura: &[TileKind]) -> Option<u8> {
        let mut key: Vec<usize> = ura.iter().map(|x| x.index()).collect();
        key.sort_unstable();
        let (rules, c, t) = (self.rules, self.c, &self.t);
        *self.rank.entry((w.index(), way, key)).or_insert_with(|| {
            let n = t.scores.len();
            let loser = (way > 0).then(|| ((usize::from(t.seat) + way) % n) as u8);
            let sit = WinSituation {
                haitei: false,
                houtei: false,
                rinshan: false,
                chankan: false,
                first_draw: false,
                ippatsu: false,
                riichi: c.kind(),
                pao: Vec::new(),
            };
            // 宣言するとフィーバーになる立直なら、和了はフィーバーの人の 1 回目（レーキはフィーバーの数え方。エンジンと同じ）
            let mut v = c.v.clone();
            if c.declare() && v.fever_if_riichi(rules, &c.hand, &v.sets).is_some() {
                v.ext.fever = Some(FeverSeen {
                    mine: true,
                    wins: 0,
                });
            }
            v.win_now_with_ura(rules, t, &c.hand, w, loser, false, &sit, ura)
                .map(|x| x.rank_after)
        })
    }
    /// 見えない牌：山の牌を 1 枚ずつ数えた枚数（`tile_multiset`）− 見えた枚数（フィ萬・バ萬は 2 枚）
    fn pool(&self) -> KindCounts {
        let mut p = [0u8; NUM_KINDS];
        for t in tile_multiset(&self.rules.tiles) {
            p[t.kind().index()] += 1;
        }
        for k in 0..NUM_KINDS {
            p[k] = p[k].saturating_sub(self.c.v.seen[k]);
        }
        p
    }
    fn ways(&self) -> usize {
        self.t.scores.len()
    }
    /// 全部の並びを数え上げる（表示牌 `n` 枚、1 か 2）
    fn exact(&mut self, n: usize) -> [UraStats; WIN_WAYS] {
        let pool = self.pool();
        let (mut wsum, mut han) = (0f64, [0f64; WIN_WAYS]);
        let mut up = [0f64; WIN_WAYS];
        for w in self.waits.clone() {
            let cw = f64::from(pool[w.index()]);
            if cw == 0.0 {
                continue;
            }
            wsum += cw;
            let mut p = pool;
            p[w.index()] -= 1;
            let total: f64 = p.iter().map(|&x| f64::from(x)).sum();
            let mut seqs: Vec<(f64, Vec<TileKind>)> = Vec::new();
            for a in 0..NUM_KINDS {
                if p[a] == 0 {
                    continue;
                }
                let ka = TileKind::new(a as u8).unwrap();
                let pa = f64::from(p[a]) / total;
                if n == 1 {
                    seqs.push((pa, vec![ka]));
                    continue;
                }
                for b in 0..NUM_KINDS {
                    let left = p[b] - u8::from(a == b);
                    if left == 0 {
                        continue;
                    }
                    let kb = TileKind::new(b as u8).unwrap();
                    seqs.push((pa * f64::from(left) / (total - 1.0), vec![ka, kb]));
                }
            }
            let plain: Vec<Option<u8>> =
                (0..self.ways()).map(|way| self.rank(w, way, &[])).collect();
            let mut h = [0f64; WIN_WAYS];
            let mut u = [0f64; WIN_WAYS];
            for (pr, seq) in &seqs {
                for way in 0..self.ways() {
                    let s: u8 = seq.iter().map(|&x| self.han1(w, x, way == 0).min(4)).sum();
                    h[way] += pr * f64::from(s);
                }
                for way in 0..self.ways() {
                    if let (Some(r), Some(p0)) = (self.rank(w, way, seq), plain[way])
                        && r < p0
                    {
                        u[way] += pr;
                    }
                }
            }
            for way in 0..WIN_WAYS {
                han[way] += cw * h[way];
            }
            for way in 0..WIN_WAYS {
                up[way] += cw * u[way];
            }
        }
        self.finish(wsum, han, up)
    }
    /// 無作為に配り直す（表示牌 `n` 枚、`draws` 回）
    fn sampled(&mut self, n: usize, draws: usize, rng: &mut ChaCha8Rng) -> [UraStats; WIN_WAYS] {
        let pool = self.pool();
        let tiles: Vec<usize> = (0..NUM_KINDS)
            .flat_map(|k| std::iter::repeat_n(k, usize::from(pool[k])))
            .collect();
        let (mut got, mut han) = (0f64, [0f64; WIN_WAYS]);
        let mut up = [0f64; WIN_WAYS];
        if self.waits.iter().all(|w| pool[w.index()] == 0) {
            return self.finish(0.0, han, up);
        }
        while (got as usize) < draws {
            let mut bag = tiles.clone();
            let i = uniform_below(rng, bag.len() as u32) as usize;
            let w = TileKind::new(bag.swap_remove(i) as u8).unwrap();
            if !self.waits.contains(&w) {
                continue;
            }
            let mut ura = Vec::new();
            for _ in 0..n {
                let j = uniform_below(rng, bag.len() as u32) as usize;
                ura.push(TileKind::new(bag.swap_remove(j) as u8).unwrap());
            }
            got += 1.0;
            for way in 0..self.ways() {
                han[way] += ura
                    .iter()
                    .map(|&x| f64::from(self.han1(w, x, way == 0).min(4)))
                    .sum::<f64>();
            }
            for way in 0..self.ways() {
                if let (Some(r), Some(p0)) = (self.rank(w, way, &ura), self.rank(w, way, &[]))
                    && r < p0
                {
                    up[way] += 1.0;
                }
            }
        }
        self.finish(got, han, up)
    }
    fn finish(&self, wsum: f64, han: [f64; WIN_WAYS], up: [f64; WIN_WAYS]) -> [UraStats; WIN_WAYS] {
        let mut out = [UraStats::default(); WIN_WAYS];
        if wsum == 0.0 {
            return out;
        }
        for way in 0..self.ways() {
            out[way] = UraStats {
                han: (han[way] / wsum / 4.0).min(1.0) as f32,
                up: (up[way] / wsum) as f32,
            };
        }
        out
    }
}

/// 表示牌を `n` 枚にした場面（足す表示牌は見えない牌の中にない種類でもよい。見えている牌は変えない）
fn with_indicators(c: &Case, n: usize) -> Case {
    let mut v = c.v.clone();
    while v.dora_indicators.len() < n {
        let k = v.dora_indicators[0];
        v.dora_indicators.push(k);
    }
    v.dora_indicators.truncate(n);
    Case {
        v,
        t: c.t.clone(),
        hand: c.hand,
        riichi_now: c.riichi_now,
        if_declared: c.if_declared,
    }
}

fn got(rules: &Rules, c: &Case) -> [UraStats; WIN_WAYS] {
    c.v.ura_outlook(rules, &c.t, &c.hand, c.riichi_now, c.if_declared)
        .expect("a tenpai riichi hand has an outlook")
}

fn close(a: &[UraStats; WIN_WAYS], b: &[UraStats; WIN_WAYS], tol: [f32; 2], what: &str) {
    for way in 0..WIN_WAYS {
        assert!(
            (a[way].han - b[way].han).abs() <= tol[0] && (a[way].up - b[way].up).abs() <= tol[1],
            "{what}: way {way}: {:?} vs {:?}",
            a[way],
            b[way]
        );
    }
}

fn run(name: &str, rules: Rules, uneven: bool) {
    let all = cases(&rules, 300, uneven);
    let mut rng = ChaCha8Rng::seed_from_u64(20261219);
    let (mut ups, mut hans, mut karaten) = (0usize, 0usize, 0usize);
    for (i, c) in all.iter().enumerate() {
        // 純カラの立直（`riichi.pure_karaten_riichi`、フィーバー三麻）：待ちの牌が手に全部あるので和了できず、None
        if mj_core::agari::Forms::of(&rules).waits(&c.hand, c.v.closed) == 0 {
            assert!(
                c.v.ura_outlook(&rules, &c.t, &c.hand, c.riichi_now, c.if_declared)
                    .is_none(),
                "case {i}: no waits"
            );
            karaten += 1;
            continue;
        }
        let n0 = c.v.dora_indicators.len();
        // 表示牌がいまの枚数（1 か 2）
        if n0 <= 2 {
            let have = got(&rules, c);
            let want = Truth::new(&rules, c).exact(n0);
            close(&have, &want, [1e-4, 1e-4], &format!("case {i} n={n0}"));
            ups += usize::from(have.iter().any(|x| x.up > 0.0));
            hans += usize::from(have[0].han > 0.0);
        }
        // 表示牌 2 枚（数え上げ）・3 枚（配り直し）
        if i % 3 == 0 {
            let c2 = with_indicators(c, 2);
            close(
                &got(&rules, &c2),
                &Truth::new(&rules, &c2).exact(2),
                [1e-4, 1e-4],
                &format!("case {i} n=2"),
            );
        }
        if i % 6 == 0 {
            let c3 = with_indicators(c, 3);
            let have = got(&rules, &c3);
            let draws = 4000;
            let want = Truth::new(&rules, &c3).sampled(3, draws, &mut rng);
            // 標準誤差：翻 ÷ 4 は 1 回あたりの幅 ≦ 3、順位は 0.5
            let se = |s: f32| 4.5 * s / (draws as f32).sqrt();
            close(
                &have,
                &want,
                [se(3.0 / 4.0 * 1.0), se(0.5)],
                &format!("case {i} n=3"),
            );
        }
    }
    // 1 回の呼び出しの時間（目安。観測の時間の見積もりに）
    let t0 = std::time::Instant::now();
    for c in &all {
        std::hint::black_box(c.v.ura_outlook(&rules, &c.t, &c.hand, c.riichi_now, c.if_declared));
    }
    let us = t0.elapsed().as_secs_f64() * 1e6 / all.len() as f64;
    eprintln!(
        "{}: {} cases ({karaten} pure karaten), han > 0 in {hans}, up > 0 in {ups}, {us:.0} us a call",
        name,
        all.len()
    );
    assert!(ups > 0 && hans > 0, "ups {ups} hans {hans}");
}

#[test]
fn ura_outlook_matches_redeals_tenhou_sanma() {
    run("tenhou_sanma", presets::tenhou_sanma(), false);
}

#[test]
fn ura_outlook_matches_redeals_mjsoul_sanma() {
    run("mjsoul_sanma", presets::mjsoul_sanma(), false);
}

#[test]
fn ura_outlook_matches_redeals_fever_sanma() {
    run("fever_sanma", presets::fever_sanma(), true);
}

/// 裏ドラのないルール・門前でない手・聴牌でない手は None
#[test]
fn ura_outlook_is_none_where_it_does_not_apply() {
    let rules = presets::tenhou_sanma();
    let c = &cases(&rules, 1, false)[0];
    let mut off = rules.clone();
    off.dora.ura = false;
    assert!(
        c.v.ura_outlook(&off, &c.t, &c.hand, c.riichi_now, c.if_declared)
            .is_none()
    );
    let mut open = c.v.clone();
    open.closed = false;
    assert!(
        open.ura_outlook(&rules, &c.t, &c.hand, RiichiKind::None, RiichiKind::Single)
            .is_none()
    );
    // 手の 1 枚を別の種類に替えた形：聴牌でなければ None、聴牌なら Some
    let mut checked = 0;
    for k in (0..NUM_KINDS).filter(|&k| c.hand[k] > 0) {
        for j in (0..NUM_KINDS).filter(|&j| j != k && c.hand[j] < 4) {
            if !kind_in_use(rules.tiles.manzu, TileKind::new(j as u8).unwrap()) {
                continue;
            }
            let mut h = c.hand;
            h[k] -= 1;
            h[j] += 1;
            let waits = mj_core::agari::Forms::of(&rules).waits(&h, c.v.closed);
            let r =
                c.v.ura_outlook(&rules, &c.t, &h, c.riichi_now, c.if_declared);
            assert_eq!(r.is_none(), waits == 0);
            checked += usize::from(waits == 0);
        }
    }
    assert!(checked > 0);
}

/// ツモなら四暗刻（役満で裏が乗らない）、ロンなら四暗刻にならず裏が乗る形（シャンポン待ち。2026-12-20 に見つけた case 226 の形）。
/// 乗る翻はツモとロンで別に数える：ツモの道は 0 翻、ロンの道は配り直しの数え上げと同じ（前は全部の道をツモの評価で組に分けて 0 にしていた）
#[test]
fn ura_outlook_counts_ron_apart_from_a_yakuman_tsumo() {
    for (rules, scores) in [
        (presets::tenhou_sanma(), vec![35_000, 35_000, 35_000]),
        (presets::fever_sanma(), vec![7, -14, 7]),
    ] {
        // 222p 33p 777p 發發 中中中：3p・發のシャンポン待ち。表示牌は 9s（裏ドラは 1s、手にない）
        let mut hand = [0u8; NUM_KINDS];
        for (k, c) in [(10, 3), (11, 2), (16, 3), (32, 2), (33, 3)] {
            hand[k] = c;
        }
        let mut seen = hand;
        seen[26] += 1;
        let v = SeatView {
            hand,
            sets: Vec::new(),
            closed: true,
            seen,
            copies: mj_core::wall::kind_copies(&rules.tiles),
            shape_frozen: mj_core::wall::shape_counts_frozen(&rules),
            dora_indicators: vec![TileKind::new(26).unwrap()],
            bakaze: TileKind::new(27).unwrap(),
            jikaze: TileKind::new(29).unwrap(),
            oya: false,
            aka: 0,
            kita: 0,
            riichi_genbutsu: Vec::new(),
            ext: Default::default(),
        };
        let mut start = TableState::start(&rules);
        start.scores = scores.clone();
        let c = Case {
            hand,
            v,
            t: TableView {
                start,
                scores,
                kyotaku: 0,
                seat: 1,
            },
            riichi_now: RiichiKind::None,
            if_declared: RiichiKind::Single,
        };
        let have = got(&rules, &c);
        assert_eq!(have[0].han, 0.0, "ツモは四暗刻で裏が乗らない: {have:?}");
        assert!(
            have[1].han > 0.0 && have[2].han > 0.0,
            "ロンは裏が乗る: {have:?}"
        );
        close(
            &have,
            &Truth::new(&rules, &c).exact(1),
            [1e-4, 1e-4],
            "suuankou shanpon",
        );
    }
}

/// 種類ごとの枚数を決め打ちしない守り（オーナー 2026-12-20、`kind_copies.rs` と同じ試しのルール：1p を 3 枚、2p を 1 枚、3p を 0 枚、
/// 使わない種類を 4 枚ずつ 2 種類足す）。配り直しの側は山の牌を 1 枚ずつ数える
#[test]
fn ura_outlook_matches_redeals_with_uneven_tile_counts() {
    for (base, added) in [
        (presets::tenhou_sanma(), ["2m", "8m"]),
        (presets::fever_sanma(), ["2m", "4m"]),
    ] {
        let fever = base.fever.enabled();
        let mut r = base;
        for (k, c) in [
            ("1p", 3),
            ("2p", 1),
            ("3p", 0),
            (added[0], 4),
            (added[1], 4),
        ] {
            r.tiles.copies.insert(k.to_string(), c);
        }
        r.validate().expect("valid test rules");
        run("uneven tile counts", r, fever);
    }
}
