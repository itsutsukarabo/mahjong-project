//! `mj_log::replay::kyoku_setup`（2026-12-11）：牌譜の `kyoku_start` から局を始める状態を作る関数。
//! 作った状態から局を始めると、エンジンが同じ `kyoku_start` を出す（牌譜の局の始まりの往復）。牌山のない牌譜はエラー。

use mj_core::action::Action;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::Kyoku;
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_log::replay::kyoku_setup;
use mj_log::write::{GameMeta, event_body, game_log};
use mj_log::{Viewer, redact};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;
use serde_json::Value;
use std::sync::Arc;

fn play(rules: &Rules, seed: u64) -> Vec<Value> {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut rng = ChaCha8Rng::seed_from_u64(seed);
    let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
    while !g.is_over() {
        let acts: Vec<(u8, Action)> = g
            .decisions()
            .iter()
            .map(|d| {
                let k = g.current_kyoku();
                let hand = k.concealed_counts(d.seat);
                let melds = k.melds(d.seat).len() as u8;
                (
                    d.seat,
                    greedy_choice(&mut rng, &d.choices, &hand, melds, &calc, 30),
                )
            })
            .collect();
        g.step(&acts).unwrap();
    }
    let meta = GameMeta {
        game_id: format!("setup-{seed}"),
        players: (0..rules.table.num_players)
            .map(|i| format!("greedy-{i}"))
            .collect(),
        engine_version: "0.1.0".into(),
        engine_git: "test".into(),
    };
    let mut salt = |k: u64| format!("{:032x}", k);
    game_log(&g, &meta, &mut salt)
}

/// 局の始まりの往復：kyoku_setup で作った状態から始めた局の最初のイベントの中身が、牌譜の kyoku_start の中身と同じ
#[test]
fn kyoku_start_round_trips_through_kyoku_setup() {
    let sanma = presets::with(&presets::tenhou_sanma(), "[table]\nlength = 'tonpuu'");
    let yonma = presets::with(&presets::test_yonma(), "[table]\nlength = 'tonpuu'");
    let mut checked = 0;
    for (rules, seed) in [(&sanma, 11), (&sanma, 12), (&yonma, 13)] {
        let log = play(rules, seed);
        let arc = Arc::new(rules.clone());
        for ks in log.iter().filter(|e| e["type"] == "kyoku_start") {
            let setup = kyoku_setup(ks).unwrap();
            let k = Kyoku::new(arc.clone(), setup);
            let body = event_body(&k.events()[0]);
            for (key, v) in body.as_object().unwrap() {
                assert_eq!(
                    &ks[key], v,
                    "seed {seed} kyoku {} field {key}",
                    ks["kyoku_idx"]
                );
            }
            checked += 1;
        }
    }
    assert!(checked >= 12, "checked {checked} kyoku");
}

/// 席視点版・公開情報版（牌山がない）はエラー
#[test]
fn kyoku_setup_needs_the_full_log() {
    let log = play(
        &presets::with(&presets::tenhou_sanma(), "[table]\nlength = 'single'"),
        21,
    );
    for v in [Viewer::Public, Viewer::Seat(0)] {
        let r = redact(&log, v).unwrap();
        let ks = r.iter().find(|e| e["type"] == "kyoku_start").unwrap();
        let e = kyoku_setup(ks).unwrap_err();
        assert!(e.0.contains("no wall"), "{e:?}");
    }
}
