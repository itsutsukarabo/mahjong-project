//! 天鳳四麻の下書きのプリセット（`rules/tenhou-yonma.toml`、YONMA_PLAN の Y1、2026-12-26）で、4 人の半荘が止まらずに終わり、
//! 点の合計と終局の精算が保たれること（YONMA_PLAN §4.3）。天鳳の値かどうかは打ち比べ（Y2）と質問（§6）で確かめる

use mj_core::action::Action;
use mj_core::event::{Event, RyukyokuReason};
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::Decision;
use mj_core::rules::presets;
use mj_core::scenario::default_action;
use mj_core::shanten::ShantenCalc;
use std::collections::BTreeMap;

/// 和了 ＞ 立直 ＞（`calls` なら）チー・ポン ＞ 向聴数が一番小さくなる打牌 ＞ 既定（鳴かない・槓しない）
fn choose(g: &Game, calc: &ShantenCalc, d: &Decision, calls: bool) -> Action {
    let first = |f: &dyn Fn(&Action) -> bool| d.choices.iter().find(|a| f(a)).copied();
    if let Some(a) = first(&|a| matches!(a, Action::Tsumo | Action::Ron))
        .or_else(|| first(&|a| matches!(a, Action::Reach { .. })))
        .or_else(|| {
            calls
                .then(|| first(&|a| matches!(a, Action::Chi(..) | Action::Pon(..))))
                .flatten()
        })
    {
        return a;
    }
    let hand = g.current_kyoku().concealed_counts(d.seat);
    d.choices
        .iter()
        .filter_map(|a| match a {
            Action::Dahai { tile, .. } => {
                let mut c = hand;
                c[tile.kind().index()] -= 1;
                Some((calc.shanten(&c, 0), *a))
            }
            _ => None,
        })
        .min_by_key(|(s, _)| *s)
        .map_or_else(|| default_action(&d.choices), |(_, a)| a)
}

#[test]
fn tenhou_yonma_hanchan_keeps_the_points_and_the_settlement() {
    let rules = presets::tenhou_yonma();
    let dep = rules.points.riichi_deposit;
    let total = rules.points.starting * 4;
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut seen: BTreeMap<&str, u32> = BTreeMap::new();
    for seed in 0..40u64 {
        let calls = seed % 2 == 1;
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        while !g.is_over() {
            let acts: Vec<_> = g
                .decisions()
                .iter()
                .map(|d| (d.seat, choose(&g, &calc, d, calls)))
                .collect();
            g.step(&acts).expect("legal step");
        }
        let mut last = None;
        for k in g.kyokus() {
            for e in k {
                match e {
                    Event::KyokuStart(s) => {
                        if s.bakaze.to_string() == "W" {
                            *seen.entry("west").or_default() += 1;
                        }
                    }
                    Event::Chi { .. } => *seen.entry("chi").or_default() += 1,
                    Event::Hora(_) => *seen.entry("hora").or_default() += 1,
                    Event::Ryukyoku(r) => {
                        let name = match r.reason {
                            RyukyokuReason::Exhaustive => "exhaustive",
                            RyukyokuReason::KyushuKyuhai => "kyushu_kyuhai",
                            RyukyokuReason::Suukaikan => "suukaikan",
                            RyukyokuReason::AllRiichi => "all_riichi",
                            RyukyokuReason::SameWindDiscards => "same_wind_discards",
                            RyukyokuReason::AllRon => "all_ron",
                            RyukyokuReason::NagashiMangan => "nagashi_mangan",
                            RyukyokuReason::NagashiYakuman => "nagashi_yakuman",
                        };
                        *seen.entry(name).or_default() += 1;
                    }
                    Event::KyokuEnd(e) => {
                        // 点数の合計の式（LOG_FORMAT §4、FEVER_RULES_PLAN §12.1g）：scores の合計 ＋ 本数 × riichi_deposit ＝ 持ち点 × 人数
                        assert_eq!(
                            e.scores.iter().sum::<i32>() + e.kyotaku as i32 * dep,
                            total,
                            "seed {seed}"
                        );
                        last = Some(e.clone());
                    }
                    _ => {}
                }
            }
        }
        let last = last.expect("kyoku_end");
        let end = g.end().expect("game_end");
        assert_eq!(end.scores.len(), 4);
        // 残った供託はトップ取り：終局の持ち点の合計 ＝ 持ち点 × 人数
        assert_eq!(end.scores.iter().sum::<i32>(), total, "seed {seed}");
        assert_eq!(
            end.scores.iter().sum::<i32>(),
            last.scores.iter().sum::<i32>() + last.kyotaku as i32 * dep
        );
        // 精算：持ち点 − 30000 ＋ ウマ（20・10・−10・−20）＋ オカ（トップに 20000）。合計は 0
        assert_eq!(end.settlement.iter().sum::<i32>(), 0, "seed {seed}");
        let top = (0..4).find(|&s| end.ranks[s] == 1).unwrap();
        assert_eq!(
            end.settlement[top],
            end.scores[top] - 30000 + 20000 + 20000,
            "seed {seed}"
        );
        let mut ranks = end.ranks.clone();
        ranks.sort();
        assert_eq!(ranks, vec![1, 2, 3, 4], "seed {seed}");
        assert_eq!(end.chips_total, vec![0; 4]);
        *seen.entry("games").or_default() += 1;
    }
    eprintln!("{seen:?}");
    for k in ["games", "hora", "exhaustive", "chi"] {
        assert!(seen.get(k).copied().unwrap_or(0) > 0, "{k}: {seen:?}");
    }
}

/// Q-Y9（オーナー 2026-12-26）：半荘と 1 局戦を `table.length` で選べる。天鳳四麻の値に 1 局戦の上書きをした卓でも、
/// 1 局で終わり、点の合計と精算（合計 0、トップにオカ）が保たれる
#[test]
fn tenhou_yonma_single_kyoku_ends_after_one_kyoku() {
    let rules = presets::with(&presets::tenhou_yonma(), "[table]\nlength = \"single\"");
    let total = rules.points.starting * 4;
    let calc = ShantenCalc::new(rules.tiles.manzu);
    for seed in 0..20u64 {
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        while !g.is_over() {
            let acts: Vec<_> = g
                .decisions()
                .iter()
                .map(|d| (d.seat, choose(&g, &calc, d, seed % 2 == 1)))
                .collect();
            g.step(&acts).expect("legal step");
        }
        assert_eq!(g.kyokus().count(), 1, "seed {seed}");
        let end = g.end().expect("game_end");
        assert_eq!(end.scores.iter().sum::<i32>(), total, "seed {seed}");
        assert_eq!(end.settlement.iter().sum::<i32>(), 0, "seed {seed}");
        let top = (0..4).find(|&s| end.ranks[s] == 1).unwrap();
        assert_eq!(
            end.settlement[top],
            end.scores[top] - 30000 + 20000 + 20000,
            "seed {seed}"
        );
    }
}
