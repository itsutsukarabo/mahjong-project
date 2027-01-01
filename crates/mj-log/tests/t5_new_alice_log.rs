//! 段 2 の T5：新しいアリス（`alice.on_*`）の卓の牌譜（Q-フィーバー-8 の答えの 2、Q-フィーバー-21 の答え (2)、LOG_FORMAT §3.1・§4.5）。
//!
//! - 新しいアリスの卓の牌譜は版 1.0。版とルールが合わない牌譜は断る。今のプリセットの版は変わらない
//! - `game_start.rules` に `alice.on_*` が入り、既定の `alice.hit_chips`（1）は書かない
//! - RuleBot の自己対戦の牌譜が厳しい再生を通り、和了の行の `alice_mode` は今の値、祝儀の行に `alice_hit` が出る

use mj_bots::{Player, RuleBot};
use mj_core::game::{Game, WallSource};
use mj_core::rules::{NewAlice, Rules, presets};
use mj_log::replay::replay_strict;
use mj_log::write::{GameMeta, game_log};
use mj_log::{FORMAT_VERSION_SET, check_version, format_version_for};
use serde_json::Value;

fn table() -> Rules {
    let mut r = presets::tenhou_sanma();
    r.chips.enabled = true;
    r.alice.on_riichi = NewAlice::Alice;
    r.alice.on_closed = NewAlice::Tulip;
    r.alice.on_open = NewAlice::Tulip;
    assert_eq!(r.validate(), Ok(()));
    r
}

fn play(rules: &Rules, seed: u64) -> Vec<Value> {
    let mut bot = RuleBot::new(rules);
    let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
    let mut steps = 0;
    while !g.is_over() {
        let ds = g.decisions().to_vec();
        let acts = bot.act(g.current_kyoku(), &ds);
        g.step(&acts).expect("legal");
        steps += 1;
        assert!(steps < 100_000, "no progress");
    }
    let meta = GameMeta::new(
        format!("t5-{seed}"),
        (0..3).map(|i| format!("rulebot-{i}")).collect(),
        "0.1.0".into(),
        "fixture".into(),
    );
    game_log(&g, &meta, &mut |k| format!("{:032x}", 0x75a0 + k))
}

#[test]
fn a_new_alice_table_writes_version_one_and_the_versions_must_agree() {
    let r = table();
    assert_eq!(format_version_for(&r), FORMAT_VERSION_SET);
    assert!(check_version("1.0", &r).is_ok());
    for v in ["0.6", "0.9"] {
        let e = check_version(v, &r).unwrap_err();
        assert!(e.0.contains("alice.on_"), "{v}: {e}");
    }
    // 今のプリセットは今の版のまま
    assert_eq!(format_version_for(&presets::tenhou_sanma()), "0.6");
    assert_eq!(format_version_for(&presets::fever_sanma()), "0.9");
}

#[test]
fn rulebot_games_on_a_new_alice_table_replay_and_show_alice_chips() {
    let r = table();
    let (mut flipped, mut chips) = (0, 0);
    for seed in 1..=4 {
        let log = play(&r, seed);
        let rules = &log[0]["rules"]["alice"];
        assert_eq!(rules["on_riichi"], "alice");
        assert_eq!(rules["on_closed"], "tulip");
        assert_eq!(rules["on_open"], "tulip");
        assert!(rules.get("hit_chips").is_none(), "既定の 1 は書かない");
        assert_eq!(log[0]["format_version"], FORMAT_VERSION_SET);
        for e in &log {
            if e["type"] == "hora" && e.get("alice_flipped").is_some() {
                flipped += 1;
                assert!(
                    ["alice_alice", "tulip_tulip"].contains(&e["alice_mode"].as_str().unwrap()),
                    "{e}"
                );
            }
            if let Some(items) = e.get("chips").and_then(|c| c.get("items")) {
                chips += items
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|i| i["kind"] == "alice_hit")
                    .count();
            }
        }
        replay_strict(&log).unwrap_or_else(|e| panic!("{seed}: {e}"));
    }
    assert!(flipped > 0, "アリスをめくった和了がある");
    assert!(chips > 0, "祝儀の行に alice_hit がある");
}
