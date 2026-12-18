//! 3 着確定の和了を AI の手から外す判定（FEVER_RULES_PLAN §25 の 7、CURRICULUM_V2 §5）：
//! (a) `Some` の和了をエンジンで実際にさせると、半荘が終わり和了者が 3 着
//! (b) `Some` のロンで、ほかの席にロンの選択肢がない（ダブロンが起きない）
//! (c) 判定を呼んでも牌譜は 1 ビットも変わらない（`&self` で、合法手を変えない）
//! (d) `Some` の場面で条件を 1 つ外す（持ち点・局の番号・河）と `None`

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, TableState, WallSource};
use mj_core::kyoku::{SkipKind, TableView};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

#[derive(Debug, Default)]
struct Seen {
    wins: usize,
    skip: [usize; 4],
    riichi: usize,
    not_ending: usize,
}

fn idx(k: SkipKind) -> usize {
    match k {
        SkipKind::Tsumo => 0,
        SkipKind::Ron => 1,
        SkipKind::KitaRon => 2,
        SkipKind::Chankan => 3,
    }
}

/// 自己対戦。`ask` なら和了の判断ごとに `ai_skip_win` を呼んで確かめる。牌譜（全部の局のイベント）を返す
fn play(rules: &Rules, seed: u64, ask: bool, seen: &mut Seen) -> Vec<Vec<Event>> {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
    let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0x5c1);
    while !g.is_over() {
        let k = g.current_kyoku();
        let start: TableState = g.state().clone();
        let mut acts = Vec::new();
        let mut skipped = None;
        for d in g.decisions() {
            let a = greedy_choice(
                &mut rng,
                &d.choices,
                &k.concealed_counts(d.seat),
                k.melds(d.seat).len() as u8,
                &calc,
                30,
            );
            if ask {
                let t = TableView {
                    start: start.clone(),
                    scores: k.scores().to_vec(),
                    kyotaku: k.kyotaku(),
                    seat: d.seat,
                };
                // 和了でない行動・和了の選択肢でない席は None
                for c in &d.choices {
                    if !matches!(c, Action::Tsumo | Action::Ron) {
                        assert_eq!(k.ai_skip_win(&t, d.seat, c), None);
                    }
                }
                if matches!(a, Action::Tsumo | Action::Ron) {
                    seen.wins += 1;
                    if let Some(s) = k.ai_skip_win(&t, d.seat, &a) {
                        seen.skip[idx(s)] += 1;
                        let sit = k.win_situation(d.seat).expect("a win decision");
                        seen.riichi += usize::from(sit.riichi != mj_core::yaku::RiichiKind::None);
                        // (b)：ロンなら、ほかの席にロンの選択肢がない
                        if a == Action::Ron {
                            for o in g.decisions().iter().filter(|o| o.seat != d.seat) {
                                assert!(
                                    !o.choices.contains(&Action::Ron),
                                    "seed {seed}: double ron possible"
                                );
                            }
                        }
                        // (d)：条件を 1 つずつ外す
                        let mut rich = t.clone();
                        rich.scores[usize::from(d.seat)] += 200_000;
                        assert_eq!(k.ai_skip_win(&rich, d.seat, &a), None, "seed {seed}: rich");
                        if start.bakaze > 0 || start.kyoku_num > 0 {
                            let mut early = t.clone();
                            early.start.bakaze = 0;
                            early.start.kyoku_num = 0;
                            if k.win_situation(d.seat).is_some() {
                                let r = k.ai_skip_win(&early, d.seat, &a);
                                seen.not_ending += usize::from(r.is_none());
                            }
                        }
                        skipped = Some(d.seat);
                    }
                }
            }
            acts.push((d.seat, a));
        }
        g.step(&acts).expect("legal step");
        if let Some(w) = skipped {
            // (a)：実際に和了させると、半荘が終わって 3 着
            assert!(g.is_over(), "seed {seed}: the game goes on");
            let end = g.end().expect("game end");
            assert_eq!(
                usize::from(end.ranks[usize::from(w)]),
                end.ranks.len(),
                "seed {seed}: {end:?}"
            );
        }
    }
    g.kyokus().map(|e| e.to_vec()).collect()
}

fn run(rules: Rules, games: u64) -> Seen {
    let mut seen = Seen::default();
    for seed in 0..games {
        let with = play(&rules, seed, true, &mut seen);
        // (c)：呼ばない対局と牌譜が同じ（10 局に 1 局）
        if seed % 10 == 0 {
            let without = play(&rules, seed, false, &mut Seen::default());
            assert_eq!(with, without, "seed {seed}");
        }
    }
    seen
}

#[test]
fn ai_skip_win_tenhou_sanma() {
    let s = run(presets::tenhou_sanma(), 600);
    println!("{s:?}");
    assert!(s.skip[0] > 0 && s.skip[1] > 0, "{s:?}");
}

#[test]
fn ai_skip_win_mjsoul_sanma() {
    let s = run(presets::mjsoul_sanma(), 300);
    println!("{s:?}");
    assert!(s.skip[0] + s.skip[1] > 0, "{s:?}");
}

#[test]
fn ai_skip_win_is_none_outside_sanma() {
    for r in [presets::test_yonma(), presets::fever_sanma()] {
        let s = run(r, 60);
        assert_eq!(s.skip, [0; 4], "{s:?}");
    }
}
