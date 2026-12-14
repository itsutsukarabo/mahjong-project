//! 段 F1-3 の 2 つ目の区切り（2026-12-14）：アリスでめくった牌の欄 `hora.alice_flipped`（LOG_FORMAT §4 のフィーバーの注。形式は 0.6 のまま）。
//! アリスのあるルール（`alice.enabled`）の立直の和了にだけ書き、検査（validate_full）・再生（replay_strict）が通る。
//! 書いた列は、牌譜の山（`wall.pile`）とその時のツモの数・槓の数から決まるめくる列の先頭と同じ。書き換えると再生が止める。
//! アリスのないルール（天鳳三麻）の牌譜には書かない（1 バイトも同じなことは golden_games.rs の sha256）。

use mj_core::action::Action;
use mj_core::game::{Game, WallSource};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_log::replay::replay_strict;
use mj_log::validate_full;
use mj_log::write::{GameMeta, game_log};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;
use serde_json::Value;

/// 天鳳三麻の牌で、山の形・点数・アリスをフィーバーの予定の値に
fn alice_rules() -> Rules {
    presets::with(
        &presets::tenhou_sanma(),
        "[table]\nlength = 'tonpuu'\n[wall]\nlayout = 'fixed_rinshan'\nrinshan_tiles = 12\nrinshan_max = 12\n\
         [points]\nscoring = 'han_linear'\nron_per_han = 2\ntsumo_each_per_han = 1\none_han_promote_to = 10\n\
         [yaku]\nriichi_only_ron_yakuman = true\n[draws]\nnagashi_value = 'yakuman'\n\
         [alice]\nenabled = true\nhits_on_yakuman = true",
    )
}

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
    let meta = GameMeta::new(
        format!("f13-{seed}"),
        (0..3).map(|i| format!("greedy-{i}")).collect(),
        "0.1.0".into(),
        "test".into(),
    );
    let mut salt = |k: u64| format!("{:032x}", k);
    game_log(&g, &meta, &mut salt)
}

/// 牌譜だけから：その和了の時点のめくれる列（まだツモっていない列の上段を、カンドラの列の左から）
fn row_from_log(kyoku: &[&Value], upto: usize) -> Vec<String> {
    let pile: Vec<String> = kyoku[0]["wall"]["pile"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t.as_str().unwrap().to_string())
        .collect();
    let before = &kyoku[..upto];
    let drawn = before
        .iter()
        .filter(|e| e["type"] == "tsumo" && e["rinshan"] != true)
        .count();
    let kans = before
        .iter()
        .filter(|e| matches!(e["type"].as_str(), Some("ankan" | "kakan" | "daiminkan")))
        .count();
    let back = pile.len() - 2 * kans;
    (0..)
        .map(|m| back as i64 - 2 - 2 * m)
        .take_while(|&i| i >= drawn as i64)
        .map(|i| pile[i as usize].clone())
        .collect()
}

#[test]
fn alice_logs_write_the_flipped_row_and_replay() {
    let rules = alice_rules();
    let (mut with, mut riichi_wins, mut others, mut empty) = (0, 0, 0, 0);
    for seed in 0..40 {
        let log = play(&rules, seed);
        validate_full(&log).unwrap_or_else(|e| panic!("seed {seed}: {e}"));
        replay_strict(&log).unwrap_or_else(|e| panic!("seed {seed}: {e}"));
        // 局ごとに（kyoku_idx で分ける）
        let mut kyokus: std::collections::BTreeMap<i64, Vec<&Value>> = Default::default();
        for e in &log {
            let k = e["kyoku_idx"].as_i64().unwrap_or(-1);
            if k >= 0 {
                kyokus.entry(k).or_default().push(e);
            }
        }
        for kyoku in kyokus.values() {
            for (i, e) in kyoku.iter().enumerate() {
                if e["type"] != "hora" {
                    continue;
                }
                let actor = &e["actor"];
                let reached = kyoku[..i]
                    .iter()
                    .any(|x| x["type"] == "reach_accepted" && &x["actor"] == actor);
                match e.get("alice_flipped") {
                    Some(Value::Array(f)) => {
                        assert!(reached, "seed {seed}: alice without riichi");
                        let f: Vec<String> =
                            f.iter().map(|t| t.as_str().unwrap().to_string()).collect();
                        let row = row_from_log(kyoku, i);
                        assert!(
                            f.len() <= row.len() && f[..] == row[..f.len()],
                            "seed {seed}"
                        );
                        with += 1;
                        riichi_wins += 1;
                        empty += usize::from(f.is_empty());
                    }
                    None => {
                        assert!(!reached, "seed {seed}: riichi win without alice_flipped");
                        others += 1;
                    }
                    Some(v) => panic!("seed {seed}: alice_flipped {v}"),
                }
            }
        }
    }
    // 自己対戦の 40 局の実測（greedy は聴牌で立直する）：立直の和了がいくつもあり、立直でない和了には欄がない
    assert!(
        with >= 20 && riichi_wins == with && others > 0,
        "{with} {others} {empty}"
    );
    eprintln!("alice hora {with}, other hora {others}, empty rows {empty}");
}

#[test]
fn a_changed_flipped_row_is_stopped_by_replay() {
    let rules = alice_rules();
    let mut log = (0..40)
        .map(|s| play(&rules, s))
        .find(|l| {
            l.iter()
                .any(|e| e["alice_flipped"].as_array().is_some_and(|a| !a.is_empty()))
        })
        .expect("a log with flipped tiles");
    let e = log
        .iter_mut()
        .find(|e| e["alice_flipped"].as_array().is_some_and(|a| !a.is_empty()))
        .unwrap();
    e["alice_flipped"].as_array_mut().unwrap().pop();
    let err = replay_strict(&log).unwrap_err().to_string();
    assert!(err.contains("alice_flipped"), "{err}");
}

#[test]
fn tenhou_logs_have_no_alice_field() {
    let rules = presets::with(&presets::tenhou_sanma(), "[table]\nlength = 'tonpuu'");
    for seed in 0..5 {
        let log = play(&rules, seed);
        assert!(log.iter().any(|e| e["type"] == "hora"));
        assert!(log.iter().all(|e| e.get("alice_flipped").is_none()));
        assert!(
            log[0]["rules"].get("alice").is_none(),
            "足す前の値なら区画も書かない"
        );
    }
}
