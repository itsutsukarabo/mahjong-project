//! 段 F1-4 の 4 つ目の区切り（2026-12-15）：プリセット `rules/fever-sanma.toml`（D-162）と、終局の精算（FEVER_RULES_PLAN §12.6・§14.4 の 4）。
//! フィーバーの 1 局戦では、`game_end.settlement` ＝ 局の終わりの持ち点（レーキの後）で、合計は −（レーキの合計）

#[path = "common/fever.rs"]
mod fever;

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::Decision;
use mj_core::rules::{PresetFile, presets, rules_to_table};
use mj_core::scenario::default_action;
use mj_core::shanten::ShantenCalc;

#[test]
fn the_preset_has_the_planned_values() {
    // プリセットと、テストが使ってきた予定の値（天鳳三麻への上書き）に 2026-12-18 の 3 つのキーを入れたものが、全部のキーで同じ
    let (a, b) = (
        rules_to_table(&presets::fever_sanma()),
        rules_to_table(&fever::fever_preset()),
    );
    for (sec, v) in &b {
        assert_eq!(a.get(sec), Some(v), "[{sec}]");
    }
    assert_eq!(a, b);
    let p = PresetFile::parse(presets::FEVER_SANMA).unwrap();
    assert_eq!(p.meta.id, "fever-sanma");
    assert!(p.meta.provisional.is_empty(), "仮の値はない");
}

/// 和了 ＞ 立直 ＞ 抜く ＞ 向聴数が一番小さくなる打牌 ＞ 既定（鳴かない・槓しない）
fn choose(g: &Game, calc: &ShantenCalc, d: &Decision) -> Action {
    let first = |f: &dyn Fn(&Action) -> bool| d.choices.iter().find(|a| f(a)).copied();
    if let Some(a) = first(&|a| matches!(a, Action::Tsumo | Action::Ron))
        .or_else(|| first(&|a| matches!(a, Action::Reach { .. })))
        .or_else(|| first(&|a| matches!(a, Action::KitaTile(_))))
    {
        return a;
    }
    let mut hand = g.current_kyoku().concealed_counts(d.seat);
    // 和了の形に使えない牌（1m・フィ萬・バ萬）は数えない
    for k in [0, 2, 4] {
        hand[k] = 0;
    }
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
fn the_settlement_is_the_score_after_the_rake() {
    let rules = presets::fever_sanma();
    let calc = ShantenCalc::new(rules.tiles.manzu);
    // 通ったことを確かめる場面：和了のない局・和了の局・フィーバーの局・2 回以上和了した局・立直の供託が残った局
    let (mut draws, mut wins, mut fevers, mut many, mut sticks) = (0, 0, 0, 0, 0);
    for seed in 0..80u64 {
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        let mut fever = false;
        while !g.is_over() {
            let acts: Vec<_> = g
                .decisions()
                .iter()
                .map(|d| (d.seat, choose(&g, &calc, d)))
                .collect();
            g.step(&acts).expect("legal step");
            fever |= g.current_kyoku().fever().is_some();
            fever |= g.recently_finished().iter().any(|k| k.fever().is_some());
        }
        let kyokus: Vec<&[Event]> = g.kyokus().collect();
        assert_eq!(kyokus.len(), 1, "seed {seed}: 1 局戦");
        // 点の動きを牌譜のイベントから足し直す：和了・流局の deltas − レーキ
        let (mut sum, mut n, mut last) = ([0i32; 3], 0, None);
        for e in kyokus[0] {
            let deltas = match e {
                // 供託は 0 点：立直が成り立っても、点は動かない（本数は増える。案 B、オーナー 2026-12-25、FEVER_RULES_PLAN §12.1g）
                Event::ReachAccepted { scores, .. } => {
                    let now: Vec<i32> = sum.iter().map(|d| rules.points.starting + d).collect();
                    assert_eq!(scores, &now, "seed {seed}: 立直で点が動いた");
                    continue;
                }
                Event::Hora(h) => {
                    n += 1;
                    &h.deltas
                }
                Event::Ryukyoku(r) => &r.deltas,
                Event::KyokuEnd(k) => {
                    last = Some(k);
                    continue;
                }
                _ => continue,
            };
            for (s, d) in sum.iter_mut().zip(deltas) {
                *s += d;
            }
        }
        let k = last.expect("kyoku_end");
        let rake = k.rake.clone().expect("the fever rules always have a rake");
        for (s, r) in sum.iter_mut().zip(&rake) {
            *s -= r;
        }
        let end = g.end().expect("game_end");
        assert_eq!(end.settlement, k.scores, "seed {seed}");
        assert_eq!(end.scores, k.scores, "seed {seed}");
        assert_eq!(k.scores, sum, "seed {seed}");
        // 点数の合計の式（LOG_FORMAT §4）：scores の合計 ＋ 本数 × riichi_deposit ＋ レーキ ＝ 持ち点 × 人数
        assert_eq!(
            k.scores.iter().sum::<i32>()
                + k.kyotaku as i32 * rules.points.riichi_deposit
                + rake.iter().sum::<i32>(),
            rules.points.starting * 3,
            "seed {seed}"
        );
        assert_eq!(
            end.settlement.iter().sum::<i32>(),
            -rake.iter().sum::<i32>(),
            "seed {seed}"
        );
        assert!(end.tobi.iter().all(|t| !t), "飛びはない");
        assert_eq!(end.chips_total, vec![0; 3]);
        draws += u32::from(n == 0);
        wins += u32::from(n > 0);
        many += u32::from(n >= 2);
        fevers += u32::from(fever);
        sticks += u32::from(k.kyotaku > 0);
    }
    eprintln!("draws {draws} wins {wins} fevers {fevers} many {many} sticks {sticks}");
    assert!(draws > 0 && wins > 0 && fevers > 0 && many > 0 && sticks > 0);
}

#[test]
fn equal_scores_do_not_change_the_settlement() {
    // 同点でも、供託が残っていても、順位点・返し点・供託の点が 0 なので持ち点のまま
    let r = presets::fever_sanma();
    for scores in [[0, 0, 0], [-5, -5, 9], [76, -40, -40]] {
        let e = mj_core::game::settle(&r, &scores, 2, vec![0; 3]);
        assert_eq!(e.settlement, scores);
    }
    // 天鳳三麻は今のまま：返し点・順位点・供託が入る
    let e = mj_core::game::settle(
        &presets::tenhou_sanma(),
        &[35000, 35000, 34000],
        1,
        vec![0; 3],
    );
    assert_eq!(e.settlement.iter().sum::<i32>(), 0);
    assert_ne!(e.settlement, e.scores);
}
