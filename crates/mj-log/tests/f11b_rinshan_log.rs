//! 段 F1-1b（2026-12-12）：`wall.layout = "fixed_rinshan"` の牌譜（LOG_FORMAT §4.2.1）。
//! 自己対戦の牌譜に `wall.rinshan` が載り、検査（validate_full）・再生（replay_strict）・局の始まりの往復（kyoku_setup）が通る。
//! 嶺上牌を書き換えると検査が止める。席視点版・公開情報版には牌山（嶺上牌を含む）が載らない。今の形の牌譜には `rinshan` を書かない。

use mj_core::action::Action;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::Kyoku;
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_log::replay::{kyoku_setup, replay_strict};
use mj_log::write::{GameMeta, event_body, game_log};
use mj_log::{Viewer, redact, validate_full};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;
use serde_json::Value;
use std::sync::Arc;

fn fixed() -> Rules {
    fixed_with(false)
}

fn fixed_with(kan_dora_on_kita: bool) -> Rules {
    presets::with(
        &presets::tenhou_sanma(),
        &format!(
            "[table]\nlength = 'tonpuu'\n[dora]\nkan_dora_on_kita = {kan_dora_on_kita}\n[wall]\nlayout = 'fixed_rinshan'\nrinshan_tiles = 12\nrinshan_max = 12"
        ),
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
        format!("f11b-{seed}"),
        (0..rules.table.num_players)
            .map(|i| format!("greedy-{i}"))
            .collect(),
        "0.1.0".into(),
        "test".into(),
    );
    let mut salt = |k: u64| format!("{:032x}", k);
    game_log(&g, &meta, &mut salt)
}

fn count(log: &[Value], ty: &str) -> usize {
    log.iter().filter(|e| e["type"] == ty).count()
}

#[test]
fn fixed_rinshan_logs_validate_replay_and_round_trip() {
    let rules = fixed();
    let arc = Arc::new(rules.clone());
    let (mut kans, mut kitas, mut rinshan_draws, mut kyoku) = (0, 0, 0, 0);
    for seed in 1..=30u64 {
        let log = play(&rules, seed);
        let report = validate_full(&log).unwrap_or_else(|e| panic!("seed {seed}: {e:?}"));
        replay_strict(&log).unwrap_or_else(|e| panic!("seed {seed}: {e:?}"));
        rinshan_draws += report.rinshan_draws;
        kans += count(&log, "ankan") + count(&log, "kakan") + count(&log, "daiminkan");
        kitas += count(&log, "kita");
        for ks in log.iter().filter(|e| e["type"] == "kyoku_start") {
            let w = &ks["wall"];
            assert_eq!(w["rinshan"].as_array().unwrap().len(), 12);
            assert_eq!(w["dora_indicators"].as_array().unwrap().len(), 1);
            assert_eq!(w["pile"].as_array().unwrap().len(), 108 - 39 - 2 - 12);
            // 局の始まりの往復（嶺上牌の別の列を含む）
            let k = Kyoku::new(arc.clone(), kyoku_setup(ks).unwrap());
            let body = event_body(&k.events()[0]);
            for (key, v) in body.as_object().unwrap() {
                assert_eq!(&ks[key], v, "seed {seed} field {key}");
            }
            kyoku += 1;
        }
        // 席視点版・公開情報版には牌山が載らない（原則 4）
        for v in [Viewer::Public, Viewer::Seat(0)] {
            let r = redact(&log, v).unwrap();
            for ks in r.iter().filter(|e| e["type"] == "kyoku_start") {
                assert!(ks["wall"].is_null(), "{v:?}");
            }
        }
    }
    eprintln!("f11b: kyoku {kyoku} kan {kans} kita {kitas} rinshan_draws {rinshan_draws}");
    // 槓・北抜き（嶺上牌の別の列から引く）が実際に起きたこと
    assert!(kyoku >= 60, "kyoku {kyoku}");
    assert!(kitas >= 50, "kita {kitas}");
    assert!(kans >= 3, "kan {kans}");
    // 嶺上ツモは槓・北抜きの数以下（槍槓・北抜きへのロンでは引かない）で、ほとんどが引く
    assert!(
        rinshan_draws <= kans + kitas && rinshan_draws * 10 >= (kans + kitas) * 9,
        "rinshan {rinshan_draws} kan {kans} kita {kitas}"
    );
}

/// 牌譜を書き換えた後に、牌山のコミットを付け直す（コミットではなく中身の検査で止まることを見るため）
fn recommit(log: &mut [Value]) {
    for e in log.iter_mut().filter(|e| e["type"] == "kyoku_start") {
        let salt = e["wall_salt"].as_str().unwrap().to_string();
        e["wall_commit"] = Value::String(mj_log::wall_commit(&salt, &e["tehais"], &e["wall"]));
    }
}

/// 嶺上牌・カンドラの列を書き換えると検査が止める
#[test]
fn validator_checks_rinshan_draws_and_kan_columns() {
    let rules = fixed();
    let log = (1..=30u64)
        .map(|s| play(&rules, s))
        .find(|l| count(l, "kita") > 0)
        .expect("a game with kita");
    // 最初の嶺上ツモの牌を、別の牌と入れ替える（多重集合は同じ。ツモの牌が合わなくなる）
    let i = log
        .iter()
        .position(|e| e["type"] == "tsumo" && e["rinshan"] == true)
        .unwrap();
    let kyoku_idx = log[i]["kyoku_idx"].clone();
    let mut bad = log.clone();
    let ks = bad
        .iter_mut()
        .find(|e| e["type"] == "kyoku_start" && e["kyoku_idx"] == kyoku_idx)
        .unwrap();
    let r = ks["wall"]["rinshan"].as_array_mut().unwrap();
    let pos = r.iter().position(|t| *t != log[i]["pai"]).unwrap();
    r.swap(0, pos);
    recommit(&mut bad);
    let err = validate_full(&bad).unwrap_err();
    assert!(err.0.contains("draw does not match"), "{err:?}");
    // 書き換えなければ通る（付け直しのやり方の確かめ）
    let mut same = log.clone();
    recommit(&mut same);
    validate_full(&same).unwrap();
}

/// カンドラの表示牌が、外した列の上段でなければ検査が止める
#[test]
fn validator_checks_kan_dora_comes_from_the_removed_column() {
    let rules = fixed();
    let log = (1..=60u64)
        .map(|s| play(&rules, s))
        .find(|l| count(l, "dora") > 0)
        .expect("a game with a kan dora");
    let mut bad = log.clone();
    let d = bad.iter_mut().find(|e| e["type"] == "dora").unwrap();
    let was = d["dora_indicator"].as_str().unwrap().to_string();
    d["dora_indicator"] = Value::String(if was == "P" { "F".into() } else { "P".into() });
    let err = validate_full(&bad).unwrap_err();
    assert!(err.0.contains("top of the removed kan column"), "{err:?}");
}

/// 今の形（天鳳三麻）の牌譜には `rinshan` を書かない
#[test]
fn dead_wall_constant_logs_have_no_rinshan_field() {
    let rules = presets::with(&presets::tenhou_sanma(), "[table]\nlength = 'tonpuu'");
    let log = play(&rules, 5);
    validate_full(&log).unwrap();
    for ks in log.iter().filter(|e| e["type"] == "kyoku_start") {
        assert!(ks["wall"].get("rinshan").is_none());
    }
    let gs = log.iter().find(|e| e["type"] == "game_start").unwrap();
    assert!(
        gs["rules"]["wall"].get("layout").is_none(),
        "足す前の値は書かない"
    );
}

/// D-166：`fixed_rinshan` と `dora.kan_dora_on_kita = true`（北抜きの補充の嶺上ツモの直前に後めくりのカンドラをめくる）の牌譜も、
/// 検査（`dora` は槓のときに外した列の上段、の順）と再生を通る
#[test]
fn fixed_rinshan_with_kan_dora_on_kita_validates_and_replays() {
    let rules = fixed_with(true);
    let mut dora_events = 0;
    for seed in 1..=30u64 {
        let log = play(&rules, seed);
        validate_full(&log).unwrap_or_else(|e| panic!("seed {seed}: {e:?}"));
        replay_strict(&log).unwrap_or_else(|e| panic!("seed {seed}: {e:?}"));
        dora_events += count(&log, "dora");
    }
    assert!(dora_events >= 1, "カンドラがめくられた局がある");
}
