//! 牌譜の再生の `draws.all_ron`（放銃者のほかの全員のロンで途中流局）。オーナー 2026-12-31 の 1。
//!
//! 前は `read_action` が、次のイベントが `ryukyoku reason=all_ron` の応答でロンを読まず、全員が見送ったことに
//! なっていた：河底なら牌が尽きた流局（`exhaustive`）、河底でなければ次のツモに進んで、牌譜と食い違った。
//! nightly の形（`MJ_RULES_EDIT_LENGTHS=single,tonpuu,hanchan MJ_RULES_EDIT_SEEDS=20`）で
//! `tenhou-sanma:single:draws.all_ron=true#7`（局 0 の event 118、河底）が見つけた。

use mj_bots::RuleBot;
use mj_core::action::Action;
use mj_core::game::{Game, WallSource};
use mj_core::rules::{Rules, presets};
use mj_log::replay::{ReplayedDecision, replay_strict};
use mj_log::validate_full;
use mj_log::write::{GameMeta, game_log};
use serde_json::Value;

/// rules_edit_rulebot の種（`SEED + n`）
const SEED: u64 = 0x5eed_0001;

/// 打った牌譜と、エンジンで数えた全員のロン（河底のもの・河底でないもの）
struct Played {
    log: Vec<Value>,
    houtei: usize,
    before: usize,
}

/// `ron_first`：ロンできる時はいつもロンする（全員のロンを起こしやすくする）。ほかは RuleBot
fn play(rules: &Rules, seed: u64, ron_first: bool) -> Played {
    let n = rules.table.num_players as usize;
    let (mut houtei, mut before) = (0, 0);
    let bot = RuleBot::new(rules);
    let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
    let mut steps = 0u32;
    while !g.is_over() {
        let k = g.current_kyoku();
        let acts: Vec<_> = g
            .decisions()
            .iter()
            .map(|d| {
                let a = if ron_first && d.choices.contains(&Action::Ron) {
                    Action::Ron
                } else {
                    bot.choose(k, d)
                };
                (d.seat, a)
            })
            .collect();
        // 放銃者のほかの全員がロン（kyoku.rs の応答の処理：all_ron なら途中流局）
        if rules.draws.all_ron && acts.len() == n - 1 && acts.iter().all(|(_, a)| *a == Action::Ron)
        {
            if k.live_remaining() == 0 {
                houtei += 1;
            } else {
                before += 1;
            }
        }
        g.step(&acts).unwrap();
        steps += 1;
        assert!(steps < 200_000, "the game does not end");
    }
    let meta = GameMeta::new(
        format!("all-ron-{seed}"),
        (0..n).map(|i| format!("RuleBot{i}")).collect(),
        "0.1.0".into(),
        "test".into(),
    );
    let log = game_log(&g, &meta, &mut |k| format!("{k:032x}"));
    Played {
        log,
        houtei,
        before,
    }
}

fn all_rons(log: &[Value]) -> usize {
    log.iter()
        .filter(|e| e["type"] == "ryukyoku" && e["reason"] == "all_ron")
        .count()
}

/// 再生で、ロンを選び次のイベントが all_ron の応答の数
fn ron_answers(log: &[Value], ds: &[ReplayedDecision]) -> usize {
    ds.iter()
        .filter(|d| d.chosen == Action::Ron)
        .filter(|d| {
            log.iter().any(|e| {
                e["kyoku_idx"].as_i64() == Some(d.kyoku_idx)
                    && e["event_idx"].as_u64() == Some(d.event_idx + 1)
                    && e["reason"] == "all_ron"
            })
        })
        .count()
}

fn sanma_all_ron(length: &str) -> Rules {
    presets::with(
        &presets::tenhou_sanma(),
        &format!("[draws]\nall_ron = true\n[table]\nlength = '{length}'"),
    )
}

/// nightly で落ちた形そのもの：天鳳三麻に all_ron=true の 1 局戦、RuleBot、種 SEED + 7。河底の全員のロン
#[test]
fn the_nightly_case_replays() {
    let p = play(&sanma_all_ron("single"), SEED + 7, false);
    assert_eq!(
        (all_rons(&p.log), p.houtei, p.before),
        (1, 1, 0),
        "the case still has its all_ron at houtei"
    );
    let e = p.log.iter().find(|e| e["reason"] == "all_ron").unwrap();
    assert_eq!(
        (e["kyoku_idx"].as_i64(), e["event_idx"].as_u64()),
        (Some(0), Some(118))
    );
    validate_full(&p.log).unwrap();
    let ds = replay_strict(&p.log).unwrap();
    assert_eq!(ron_answers(&p.log, &ds), 2, "both others' rons are read");
}

/// 河底でない全員のロン（ふつうの打牌へのロン）と河底のもの：天鳳三麻に all_ron=true の東風戦、ロンできればいつもロン、種 40 個
#[test]
fn sanma_all_ron_replays_at_houtei_and_before() {
    let rules = sanma_all_ron("tonpuu");
    let (mut houtei, mut before, mut logs) = (0, 0, 0);
    for seed in 0..40 {
        let p = play(&rules, SEED + seed, true);
        assert_eq!(
            all_rons(&p.log),
            p.houtei + p.before,
            "#{seed}: the engine's count"
        );
        if all_rons(&p.log) == 0 {
            continue;
        }
        logs += 1;
        validate_full(&p.log).unwrap_or_else(|e| panic!("#{seed}: {e}"));
        let ds = replay_strict(&p.log).unwrap_or_else(|e| panic!("#{seed}: {e}"));
        assert_eq!(
            ron_answers(&p.log, &ds),
            all_rons(&p.log) * 2,
            "#{seed}: every all_ron is read as both others' rons"
        );
        houtei += p.houtei;
        before += p.before;
    }
    eprintln!("tenhou-sanma all_ron: {logs} logs, all_ron at houtei {houtei}, before {before}");
    assert!(houtei > 0 && before > 0, "both kinds are checked");
}

/// 天鳳四麻（all_ron = true、三家和了）：手で組んだ牌山で、親の 1 打目の 4s に 3 人がロン（河底でない）
#[test]
fn tenhou_yonma_triple_ron_replays() {
    use mj_core::scenario::{Scenario, default_action};
    let rules = presets::with(&presets::tenhou_yonma(), "[table]\nlength = 'single'");
    assert!(rules.draws.all_ron, "tenhou-yonma has all_ron");
    let wall = Scenario::new(
        rules.clone(),
        &[
            "1m 1m 9m 9p 9p 1s E S W N P F 4s",
            "2m 3m 4m 5p 6p 7p 2s 3s 5s 6s 7s 8s 8s",
            "3m 4m 5m 6p 7p 8p 2s 3s 6s 6s 6s 7p 7p",
            "4m 5m 6m 3p 4p 5p 6m 6m 2s 2s 3s 3s 4s",
        ],
    )
    .draws("C")
    .wall();
    let mut g = Game::new(rules.clone(), WallSource::Manual(vec![wall]));
    let mut first = true;
    while !g.is_over() {
        let acts: Vec<(u8, Action)> = g
            .decisions()
            .iter()
            .map(|d| {
                let a = if first && d.seat == 0 {
                    *d.choices
                        .iter()
                        .find(|c| c.to_string() == "dahai:4s")
                        .unwrap()
                } else if d.choices.contains(&Action::Ron) {
                    Action::Ron
                } else {
                    default_action(&d.choices)
                };
                (d.seat, a)
            })
            .collect();
        first = false;
        g.step(&acts).unwrap();
    }
    let meta = GameMeta::new(
        "all-ron-yonma".into(),
        (0..4).map(|i| format!("p{i}")).collect(),
        "0.1.0".into(),
        "test".into(),
    );
    let log = game_log(&g, &meta, &mut |k| format!("{k:032x}"));
    assert_eq!(all_rons(&log), 1, "the triple ron is an abortive draw");
    validate_full(&log).unwrap();
    let ds = replay_strict(&log).unwrap();
    assert_eq!(ron_answers(&log, &ds), 3, "all three rons are read");
}
