//! フィーバーに入る場合の見込み（`SeatView::fever_outlook`、CURRICULUM_V2 §16 の 4 の続き・案 3、オーナー 2026-12-20）。
//!
//! フィーバー三麻の自己対戦で、フィーバー立直を宣言する判断のたびに見込みを出し、実際のフィーバー（宣言牌が通ってフィーバーに入った局）の
//! 和了の回数・フィーバーの人の点の動き（フィーバーに入った時から局の終わりまで、レーキの後）と比べる。
//! - 隠れた牌：`Kyoku::reshuffle_unseen` で見えない牌を並べ替えても、見込みが同じ（いつも確かめる）
//! - **式**（`fever_outlook_with_counts` に、宣言の時のツモ山の残りの本当の牌の数を入れた値）：見込みの区分（その値の和了の回数）ごと
//!   （50 回以上ある区分だけ）に、|見込みの平均 − 実際の平均| ≤ 0.2 回・≤ 6 点。全体の平均は回数・点とも 5% 以内（オーナー 2026-12-20 の
//!   物差し。幅に入らなければ広げずに止まって元を調べる、D-169）。ここは落ちてはいけない所
//! - **見えている情報だけの値の偏り**（`fever_outlook`、観測に入る値）：区分ごとの見込みと実際を記録として出すだけ（合否に使わない）。
//!   見えない牌を一様と見る前提（ほかの人の手にも山と同じ割合で待ちの牌が入っている）は、見込みの高い区分で多めに出る：
//!   12,000 対局で [3,5) が和了の回数 3.86 対 3.56。宣言の時の山の待ちの牌は、本当 3.43 枚・見込み 3.79 枚（FEVER_RULES_PLAN §26）。
//!   一様の前提のままにして、fever_outlook だけを直すつまみは入れない（D-169、オーナー 2026-12-21）
//! - 区分の比べは数が要るので `MJ_FULL=1` の時だけ（12,000 対局、フィーバー約 1,100 回）。ふだんは 300 対局で隠れた牌と、ツモ山の数え方だけ
//!
//! 打ち方：和了はいつも、フィーバーになる立直はいつも、ほかの立直は半分、抜き・暗槓は半分、ほかは欲張り

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::FeverOutlook;
use mj_core::policy::greedy_choice;
use mj_core::rules::presets;
use mj_core::shanten::ShantenCalc;
use mj_core::tile::NUM_KINDS;
use mj_core::wall::uniform_below;
use mj_core::wall_layout::WallTracker;
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;
use std::collections::BTreeMap;

fn full() -> bool {
    std::env::var("MJ_FULL").is_ok_and(|v| v == "1")
}

fn wall_of(rules: &mj_core::rules::Rules, events: &[Event]) -> WallTracker {
    let mut w = WallTracker::new(rules);
    for e in events {
        match e {
            Event::Tsumo { rinshan, .. } => w.draw(*rinshan),
            Event::Daiminkan { .. } | Event::Ankan { .. } | Event::Kakan { .. } => w.kan(),
            _ => {}
        }
    }
    w
}

/// 宣言の時のツモ山の残り（局の始めのツモ山のうち、まだ引いても槓で外してもいない、通常のツモで引く位置。`WallTracker::pile_left`）の
/// 種類ごとの枚数
fn live_pile_counts(events: &[Event], wall: &WallTracker) -> [u32; NUM_KINDS] {
    let pile = events
        .iter()
        .find_map(|e| match e {
            Event::KyokuStart(s) => Some(s.pile.clone()),
            _ => None,
        })
        .expect("kyoku start");
    let r = wall.pile_left();
    let live = wall.live_remaining();
    assert!(r.len() >= live, "the live wall is in the pile");
    let mut out = [0u32; NUM_KINDS];
    for t in &pile[r.start..r.start + live] {
        out[t.kind().index()] += 1;
    }
    out
}

/// 1 回のフィーバーの見込み（見えている情報だけ・本当のツモ山）と実際
#[derive(Debug, Clone, Copy)]
struct Sample {
    pred: FeverOutlook,
    truth: FeverOutlook,
    wins: u32,
    points: i32,
}

/// 見込みの区分ごとの比べ（`by` で区分を決め、`pred` を実際と比べる）。幅に入らない区分を返す
fn bins(name: &str, samples: &[Sample], pred: &dyn Fn(&Sample) -> FeverOutlook) -> Vec<(f64, f64)> {
    let mean = |f: &dyn Fn(&Sample) -> f64, s: &[&Sample]| {
        s.iter().map(|x| f(x)).sum::<f64>() / s.len() as f64
    };
    let mut bad = Vec::new();
    for (lo, hi) in [
        (0.0, 0.5),
        (0.5, 1.0),
        (1.0, 2.0),
        (2.0, 3.0),
        (3.0, 5.0),
        (5.0, 99.0),
    ] {
        let s: Vec<&Sample> = samples
            .iter()
            .filter(|x| f64::from(pred(x).wins) >= lo && f64::from(pred(x).wins) < hi)
            .collect();
        if s.is_empty() {
            continue;
        }
        let (bpw, baw) = (
            mean(&|x| f64::from(pred(x).wins), &s),
            mean(&|x| f64::from(x.wins), &s),
        );
        let (bpp, bap) = (
            mean(&|x| f64::from(pred(x).points), &s),
            mean(&|x| f64::from(x.points), &s),
        );
        eprintln!(
            "{name} [{lo},{hi}): n {} wins pred {bpw:.2} actual {baw:.2} | points pred {bpp:.2} actual {bap:.2}",
            s.len()
        );
        if s.len() >= 50 && ((bpw - baw).abs() > 0.2 || (bpp - bap).abs() > 6.0) {
            bad.push((lo, hi));
        }
    }
    bad
}

#[test]
fn fever_outlook_matches_self_play() {
    let rules = presets::fever_sanma();
    let calc = ShantenCalc::for_rules(&rules);
    let games: u64 = if full() { 12_000 } else { 300 };
    let mut samples: Vec<Sample> = Vec::new();
    let mut hidden_checked = 0usize;
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0xfe0);
        // (局の番号, 席) → 宣言した時の見込み
        let mut pending: BTreeMap<(usize, u8), (FeverOutlook, FeverOutlook)> = BTreeMap::new();
        while !g.is_over() {
            let ki = g.kyokus().count() - 1;
            let k = g.current_kyoku();
            let mut acts = Vec::new();
            for d in g.decisions() {
                let find = |f: &dyn Fn(&Action) -> bool| d.choices.iter().copied().find(|a| f(a));
                let a = if let Some(w) = find(&|a| matches!(a, Action::Ron | Action::Tsumo)) {
                    w
                } else if let Some(r) = find(&|a| {
                    matches!(a, Action::Reach { .. }) && k.fever_reach(d.seat, *a).is_some()
                }) {
                    let Action::Reach { tile, .. } = r else {
                        unreachable!()
                    };
                    let double = k.fever_reach(d.seat, r).expect("fever");
                    let kind = k.riichi_kind_if_declared(d.seat);
                    let wall = wall_of(&rules, k.events());
                    let view = k.seat_view(d.seat).after_discard(tile).expect("cut");
                    let pred = view
                        .fever_outlook(&rules, kind, double, &wall)
                        .expect("fever rules");
                    let pile = live_pile_counts(k.events(), &wall);
                    let truth = view
                        .fever_outlook_with_counts(&rules, kind, double, &wall, &pile)
                        .expect("fever rules");
                    // 見えない牌を並べ替えても同じ
                    for s in 0..2u64 {
                        let mut k2 = k.clone();
                        k2.reshuffle_unseen(seed * 7 + s);
                        let v2 = k2.seat_view(d.seat).after_discard(tile).expect("cut");
                        let p2 = v2
                            .fever_outlook(&rules, kind, double, &wall)
                            .expect("fever");
                        assert_eq!(p2, pred, "seed {seed}: hidden tiles changed the outlook");
                        hidden_checked += 1;
                    }
                    pending.insert((ki, d.seat), (pred, truth));
                    r
                } else if let Some(r) = find(&|a| matches!(a, Action::Reach { .. }))
                    .filter(|_| uniform_below(&mut rng, 2) == 0)
                {
                    r
                } else if let Some(p) =
                    find(&|a| matches!(a, Action::Kita | Action::KitaTile(_) | Action::Ankan(_)))
                        .filter(|_| uniform_below(&mut rng, 2) == 0)
                {
                    p
                } else {
                    greedy_choice(
                        &mut rng,
                        &d.choices,
                        &k.concealed_counts(d.seat),
                        k.melds(d.seat).len() as u8,
                        &calc,
                        30,
                    )
                };
                acts.push((d.seat, a));
            }
            g.step(&acts).expect("legal step");
        }
        // 実際：宣言牌が通ってフィーバーに入った局だけ
        for (ki, ev) in g.kyokus().enumerate() {
            let mut start: Option<(u8, i32)> = None;
            let mut wins = 0u32;
            for e in ev {
                match e {
                    Event::ReachAccepted {
                        actor,
                        scores,
                        fever: Some(_),
                        ..
                    } if start.is_none() => {
                        start = Some((*actor, scores[usize::from(*actor)]));
                    }
                    Event::Hora(h) if start.is_some_and(|(s, _)| s == h.actor) => wins += 1,
                    Event::KyokuEnd(end) => {
                        if let Some((s, before)) = start
                            && let Some(&(pred, truth)) = pending.get(&(ki, s))
                        {
                            samples.push(Sample {
                                pred,
                                truth,
                                wins,
                                points: end.scores[usize::from(s)] - before,
                            });
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    let n = samples.len() as f64;
    assert!(
        hidden_checked > 0 && !samples.is_empty(),
        "フィーバーがない"
    );
    let mean = |f: &dyn Fn(&Sample) -> f64| samples.iter().map(f).sum::<f64>() / n;
    let aw = mean(&|s| f64::from(s.wins));
    let ap = mean(&|s| f64::from(s.points));
    let (tw, tp) = (
        mean(&|s| f64::from(s.truth.wins)),
        mean(&|s| f64::from(s.truth.points)),
    );
    let (pw, pp) = (
        mean(&|s| f64::from(s.pred.wins)),
        mean(&|s| f64::from(s.pred.points)),
    );
    eprintln!(
        "fevers {n}, hidden checks {hidden_checked}: actual wins {aw:.3} points {ap:.2} | formula (true pile) wins {tw:.3} points {tp:.2} | visible only wins {pw:.3} points {pp:.2}"
    );
    // 式：本当のツモ山の数を入れた値（合否に使う）
    let bad = bins("formula (true pile)", &samples, &|s| s.truth);
    // 見えている情報だけの値の偏り：記録として出すだけ（合否に使わない。オーナー 2026-12-21）
    let _ = bins("visible only (record)", &samples, &|s| s.pred);
    if full() {
        assert!(bad.is_empty(), "式の区分の幅に入らない: {bad:?}");
        assert!(
            (tw - aw).abs() <= 0.05 * aw,
            "式の回数の全体の平均 {tw:.3} と {aw:.3}"
        );
        assert!(
            (tp - ap).abs() <= 0.05 * ap,
            "式の点の全体の平均 {tp:.2} と {ap:.2}"
        );
    }
}
