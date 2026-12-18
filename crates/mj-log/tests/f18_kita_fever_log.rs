//! 牌譜 v0.9（2026-12-18、オーナーの決定。RULES_SOURCE_FEVER §6・LOG_FORMAT §4.7）：
//! - 立直の後の抜きでの昇格の印 `kita.fever`（`fever.promote_on_kita`）。エンジンの出す値と同じ（打ち直しで比べる）
//! - 0.8 の牌譜（新しいキーがない＝前の動き）は、今のエンジンでも打ち直せる。0.8 に `kita.fever` があれば断る
//! - 卓の状態：抜きが通ったらフィーバーに入る、局が続く和了の後は手を表にする（`hand_open`）、
//!   ツモ和了の後のツモ切りに `tsumo_hora`

use mj_core::action::Action;
use mj_core::game::{Game, WallSource};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_log::replay::replay_strict;
use mj_log::view::Replay;
use mj_log::write::{GameMeta, game_log};
use mj_log::{to_jsonl, validate_full};
use rand_chacha::ChaCha8Rng;
use rand_core::{RngCore, SeedableRng};
use serde_json::{Value, json};

/// f15_fever_log.rs の打ち方（和了できれば和了、抜き・暗槓は `eager`％で、ほかは欲張り）に、立直できれば立直を足したもの
fn play(rules: &Rules, seed: u64) -> Vec<Value> {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut rng = ChaCha8Rng::seed_from_u64(seed);
    let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
    while !g.is_over() {
        let k = g.current_kyoku();
        let acts: Vec<(u8, Action)> = g
            .decisions()
            .iter()
            .map(|d| {
                if let Some(&a) = d
                    .choices
                    .iter()
                    .find(|a| matches!(a, Action::Ron | Action::Tsumo))
                {
                    return (d.seat, a);
                }
                if let Some(&a) = d.choices.iter().find(|a| matches!(a, Action::Reach { .. })) {
                    return (d.seat, a);
                }
                let pulls: Vec<Action> = k
                    .human_choices(d.seat)
                    .into_iter()
                    .filter(|a| {
                        matches!(
                            a,
                            Action::KitaFrom { .. }
                                | Action::KitaTileFrom { .. }
                                | Action::Ankan(_)
                        )
                    })
                    .collect();
                if !pulls.is_empty() && rng.next_u32() % 100 < 80 {
                    return (d.seat, pulls[rng.next_u32() as usize % pulls.len()]);
                }
                let melds = k.melds(d.seat).len() as u8;
                let hand = k.concealed_counts(d.seat);
                (
                    d.seat,
                    greedy_choice(&mut rng, &d.choices, &hand, melds, &calc, 30),
                )
            })
            .collect();
        g.step(&acts).unwrap();
    }
    let meta = GameMeta::new(
        format!("f18-{seed}"),
        (0..3).map(|i| format!("p{i}")).collect(),
        "0.1.0".into(),
        "test".into(),
    );
    game_log(&g, &meta, &mut |k| format!("{k:032x}"))
}

fn kita_marks(log: &[Value]) -> Vec<&Value> {
    log.iter()
        .filter(|e| e["type"] == "kita" && e.get("fever").is_some())
        .collect()
}

/// 立直の後の抜きで昇格した局を、種を回して探す（見つかった種、昇格の数、ダブルへの数）
fn promoted_logs() -> Vec<(u64, Vec<Value>)> {
    let rules = presets::fever_sanma();
    (0..400)
        .map(|seed| (seed, play(&rules, seed)))
        .filter(|(_, l)| !kita_marks(l).is_empty())
        .collect()
}

#[test]
fn kita_marks_follow_the_engine_and_the_view_starts_fever_when_the_pull_goes_through() {
    let logs = promoted_logs();
    assert!(!logs.is_empty(), "no promotion in 400 games");
    let (mut started, mut ronned, mut opened, mut marked) = (0, 0, 0, 0);
    for (seed, log) in &logs {
        assert_eq!(log[0]["format_version"], "0.9");
        validate_full(log).unwrap_or_else(|e| panic!("seed {seed}: {e}"));
        replay_strict(log).unwrap_or_else(|e| panic!("seed {seed}: {e:?}"));
        let replay = Replay::from_jsonl(&to_jsonl(log)).unwrap();
        for k in log.iter().filter(|e| e["type"] == "kyoku_start") {
            let ki = k["kyoku_idx"].as_i64().unwrap() as i32;
            let rows: Vec<&Value> = log.iter().filter(|e| e["kyoku_idx"] == ki).collect();
            let states = replay.kyoku_states(ki).unwrap();
            assert_eq!(states.len(), rows.len());
            for (i, e) in rows.iter().enumerate() {
                let Some(f) = (e["type"] == "kita").then(|| e.get("fever")).flatten() else {
                    continue;
                };
                let a = e["actor"].as_u64().unwrap() as usize;
                let at = &states[i].seats[a];
                assert_eq!(
                    serde_json::to_value(&at.fever_reach).unwrap(),
                    *f,
                    "seed {seed}"
                );
                let Some(next) = rows.get(i + 1) else {
                    continue;
                };
                let after = &states[i + 1].seats;
                if next["type"] == "hora" && next["actor"] != e["actor"] {
                    // 抜きがロンされた：フィーバーに入らない（前にフィーバーでなければ）
                    ronned += 1;
                    if at.fever == Some(None) {
                        assert_eq!(after[a].fever, Some(None), "seed {seed}");
                    }
                    continue;
                }
                started += 1;
                let sf = after[a]
                    .fever
                    .clone()
                    .flatten()
                    .expect("fever after the pull");
                assert_eq!(
                    sf.double,
                    f["double"] == true || at.fever.clone().flatten().is_some_and(|x| x.double)
                );
                for s in after {
                    assert_eq!(s.tsumogiri_only, Some(s.seat as usize != a), "seed {seed}");
                }
            }
            // 局が続く和了の後は、和了者の手を表にする。ツモ和了なら次のその人のツモ切りに印
            for (i, e) in rows.iter().enumerate() {
                if e["type"] != "hora" || e["continues"] != true {
                    continue;
                }
                let a = e["actor"].as_u64().unwrap() as usize;
                for st in &states[i..] {
                    assert_eq!(st.seats[a].hand_open, Some(true), "seed {seed}");
                    assert!(!st.seats[a].hand.iter().any(|t| t == "?"), "seed {seed}");
                }
                opened += 1;
                if e["actor"] == e["target"] {
                    let j = rows[i + 1..]
                        .iter()
                        .position(|r| r["type"] == "dahai" && r["actor"] == e["actor"])
                        .map(|j| i + 1 + j)
                        .expect("tsumogiri after the win");
                    assert_eq!(rows[j]["tsumogiri"], true);
                    let river = &states[j].seats[a].river;
                    let last = river.last().unwrap();
                    assert_eq!(last.tsumo_hora, Some(true), "seed {seed}");
                    marked += 1;
                }
            }
        }
    }
    println!(
        "promoted games {}, started {started}, ronned {ronned}, opened {opened}, marked {marked}",
        logs.len()
    );
    assert!(started > 0 && opened > 0 && marked > 0);
}

/// 0.8 の牌譜：新しいキー（`fever.promote_on_kita`・`fever.auto_kan_kita`・`riichi.auto_win_after_riichi`）がない＝前の動き。
/// 今のエンジンでも打ち直せる。0.8 の牌譜に `kita.fever` があれば断る
#[test]
fn v08_logs_without_the_new_keys_still_replay() {
    let mut old = presets::fever_sanma();
    old.fever.promote_on_kita = false;
    old.fever.auto_kan_kita = false;
    old.riichi.auto_win_after_riichi = false;
    for seed in 0..20 {
        let mut log = play(&old, seed);
        let rules = log[0]["rules"].to_string();
        for key in ["promote_on_kita", "auto_kan_kita", "auto_win_after_riichi"] {
            assert!(
                !rules.contains(key),
                "{key} is written though it is the old behavior"
            );
        }
        assert!(kita_marks(&log).is_empty());
        log[0]["format_version"] = json!("0.8");
        validate_full(&log).unwrap_or_else(|e| panic!("seed {seed}: {e}"));
        replay_strict(&log).unwrap_or_else(|e| panic!("seed {seed}: {e:?}"));
        Replay::from_jsonl(&to_jsonl(&log)).unwrap();
    }
    let (_, mut log) = promoted_logs().swap_remove(0);
    log[0]["format_version"] = json!("0.8");
    let e = validate_full(&log).unwrap_err().to_string();
    assert!(e.contains("kita.fever"), "{e}");
}
