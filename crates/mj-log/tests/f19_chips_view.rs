//! 卓の状態（`TableView`）の祝儀の欄 `chips`（オーナー 2026-12-28、CUSTOM_RULES_PLAN §7「祝儀を見せる」）。
//!
//! 確かめること：
//! (1) 祝儀のあるルール（`chips.enabled = true`）の牌譜では、`kyoku_end` の後の卓にだけ、その行の `chips`（枚数の移動と内訳）がそのまま入る。
//!     ほかの行の卓にはない。
//! (2) 祝儀のないルール（天鳳三麻・天鳳四麻・フィーバー三麻の今の牌譜）では、どの卓の JSON にも `chips` の欄がない（足す前と 1 バイトも同じ。
//!     値そのものは f15_view_fingerprint の指紋が固定している）。
//! (3) 祝儀ありの見本の牌譜（配信・牌譜の再生の画面の確かめに使う、`web/apps/stream/tests/logs/chips/`）は、天鳳三麻・天鳳四麻の
//!     プリセットの `chips.enabled` だけを true にしたルール（validate を通る）で、席を全部 RuleBot にして打った半荘。
//!     祝儀の動いた局と動かない局の両方があり、コミットしたファイルとバイトまで同じ。
//!
//! 作り直し：`MJ_UPDATE_CHIPS_LOGS=1 cargo test -p mj-log --test f19_chips_view`。
//! 種を探す：`MJ_FIND_CHIPS_LOGS=<種の数> cargo test -p mj-log --test f19_chips_view -- --nocapture`。
//! `wall_salt` はテスト用の固定値（本番は OS の乱数、LOG_FORMAT §4.6）。

use mj_bots::{Player, RuleBot};
use mj_core::game::{Game, WallSource};
use mj_core::rules::{Rules, presets};
use mj_log::schema::parse_events;
use mj_log::view::Replay;
use mj_log::write::{GameMeta, game_log};
use mj_log::{Viewer, redact, to_jsonl, validate_full};
use serde_json::Value;
use std::path::PathBuf;

/// (名前, 四麻か, 牌山の種)
const CASES: &[(&str, bool, u64)] = &[
    // 種は MJ_FIND_CHIPS_LOGS=12 の一覧から選んだ（2026-12-28）：動いた局と動かない局が両方あり、一発・赤・裏の内訳が出る
    ("tenhou-sanma-chips-1", false, 1),
    ("tenhou-yonma-chips-1", true, 1),
];

fn dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../web/apps/stream/tests/logs/chips")
}

fn chips_rules(yonma: bool) -> Rules {
    let mut r = if yonma {
        presets::tenhou_yonma()
    } else {
        presets::tenhou_sanma()
    };
    r.chips.enabled = true;
    r.validate().expect("the chips rules pass validate");
    r
}

fn play(name: &str, yonma: bool, seed: u64) -> Vec<Value> {
    let rules = chips_rules(yonma);
    let n = if yonma { 4 } else { 3 };
    let mut bot = RuleBot::new(&rules);
    let mut g = Game::new(rules, WallSource::Seed(seed));
    while !g.is_over() {
        let ds = g.decisions().to_vec();
        let acts = bot.act(g.current_kyoku(), &ds);
        g.step(&acts).expect("legal");
    }
    let meta = GameMeta::new(
        name.into(),
        (0..n).map(|i| format!("rulebot-{i}")).collect(),
        "0.1.0".into(),
        "fixture".into(),
    );
    game_log(&g, &meta, &mut |k| format!("{:032x}", 0x40_4d_a1 + k))
}

/// 局ごとの祝儀の移動が 0 でない局の数・0 の局の数・内訳の種類
fn chip_kinds(log: &[Value]) -> (usize, usize, Vec<String>) {
    let (mut moved, mut still, mut kinds) = (0, 0, Vec::new());
    for e in log.iter().filter(|e| e["type"] == "kyoku_end") {
        if e["chips"]["deltas"]
            .as_array()
            .unwrap()
            .iter()
            .any(|d| d != 0)
        {
            moved += 1;
        } else {
            still += 1;
        }
        for it in e["chips"]["items"].as_array().unwrap() {
            let k = it["kind"].as_str().unwrap().to_string();
            if !kinds.contains(&k) {
                kinds.push(k);
            }
        }
    }
    kinds.sort();
    (moved, still, kinds)
}

/// 牌譜の全部の卓を JSON にして返す（局ごと、行の順）
fn views(jsonl: &str) -> Vec<Vec<Value>> {
    let r = Replay::from_events(parse_events(jsonl).unwrap()).unwrap();
    r.meta()
        .kyokus
        .iter()
        .map(|k| {
            r.kyoku_states(k.kyoku_idx)
                .unwrap()
                .iter()
                .map(|t| serde_json::to_value(t).unwrap())
                .collect()
        })
        .collect()
}

#[test]
fn chips_logs_carry_the_kyoku_end_chips_only_after_kyoku_end_and_match_the_files() {
    if let Ok(n) = std::env::var("MJ_FIND_CHIPS_LOGS") {
        for yonma in [false, true] {
            for seed in 1..=n.parse::<u64>().unwrap() {
                let log = play("find", yonma, seed);
                println!("yonma {yonma} seed {seed}: {:?}", chip_kinds(&log));
            }
        }
        return;
    }
    let update = std::env::var("MJ_UPDATE_CHIPS_LOGS").as_deref() == Ok("1");
    for &(name, yonma, seed) in CASES {
        let log = play(name, yonma, seed);
        validate_full(&log).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(log[0]["rules"]["chips"]["enabled"], true, "{name}");
        let (moved, still, kinds) = chip_kinds(&log);
        assert!(
            moved > 0 && still > 0,
            "{name}: moved {moved} still {still}"
        );
        for k in ["aka", "ura"] {
            assert!(kinds.iter().any(|x| x == k), "{name}: no {k} in {kinds:?}");
        }
        let ends: Vec<&Value> = log.iter().filter(|e| e["type"] == "kyoku_end").collect();
        // 全情報版・公開情報版・席視点版のどれでも、卓の chips は kyoku_end の行の chips と同じ
        let n = if yonma { 4 } else { 3 };
        let all = std::iter::once(log.clone()).chain(
            std::iter::once(Viewer::Public)
                .chain((0..n).map(Viewer::Seat))
                .map(|v| redact(&log, v).unwrap()),
        );
        for l in all {
            let vs = views(&to_jsonl(&l));
            assert_eq!(vs.len(), ends.len(), "{name}");
            for (k, (ks, end)) in vs.iter().zip(&ends).enumerate() {
                for t in ks {
                    if t["event_type"] == "kyoku_end" {
                        assert_eq!(t["chips"], end["chips"], "{name} kyoku {k}");
                    } else {
                        assert!(
                            t.get("chips").is_none(),
                            "{name} kyoku {k} {}: chips before kyoku_end",
                            t["event_type"]
                        );
                    }
                }
            }
        }
        let text = to_jsonl(&log);
        let path = dir().join(format!("{name}.mjlog.jsonl"));
        if update {
            std::fs::create_dir_all(dir()).unwrap();
            std::fs::write(&path, &text).unwrap();
        } else {
            let file = std::fs::read_to_string(&path)
                .unwrap_or_else(|e| panic!("{}: {e}", path.display()));
            assert!(
                file == text,
                "{name}: the log differs from {} (MJ_UPDATE_CHIPS_LOGS=1 で作り直す)",
                path.display()
            );
        }
    }
}

#[test]
fn logs_without_chips_have_no_chips_field_in_any_table_view() {
    let mut logs: Vec<String> = [
        include_str!("../../../docs/spec/samples/sample_full.jsonl"),
        include_str!("../../../docs/spec/samples/fever_full.jsonl"),
        include_str!("../../../docs/spec/samples/sample_public.jsonl"),
        include_str!("../../../docs/spec/samples/fever_public.jsonl"),
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    // 天鳳三麻・天鳳四麻・フィーバー三麻のプリセットのまま（祝儀なし）で打った半荘
    for (rules, n) in [
        (presets::tenhou_sanma(), 3),
        (presets::tenhou_yonma(), 4),
        (presets::fever_sanma(), 3),
    ] {
        assert!(!rules.chips.enabled);
        let mut bot = RuleBot::new(&rules);
        let mut g = Game::new(rules, WallSource::Seed(7));
        while !g.is_over() {
            let ds = g.decisions().to_vec();
            let acts = bot.act(g.current_kyoku(), &ds);
            g.step(&acts).expect("legal");
        }
        let meta = GameMeta::new(
            "no-chips".into(),
            (0..n).map(|i| format!("p{i}")).collect(),
            "0.1.0".into(),
            "test".into(),
        );
        logs.push(to_jsonl(&game_log(&g, &meta, &mut |k| format!("{k:032x}"))));
    }
    let mut states = 0;
    for l in &logs {
        for ks in views(l) {
            for t in ks {
                assert!(
                    t.get("chips").is_none(),
                    "chips in a table view of a log without chips"
                );
                states += 1;
            }
        }
    }
    assert!(states > 1000, "{states}");
}
