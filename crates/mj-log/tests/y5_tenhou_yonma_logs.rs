//! 配信に渡す天鳳四麻の牌譜（YONMA_PLAN の Y5、オーナー 2026-12-26）。
//!
//! `rules/tenhou-yonma.toml`（半荘）で、4 席とも RuleBot（`mj_bots::RuleBot`）が打った半荘を、決まった牌山の種で作る。
//! RuleBot は役牌のポンしか鳴かない（チー・大明槓をしない）ので、チーと大明槓の局は、打ち比べと同じ
//! `mj_bots::explore::MixedBots`（RuleBot と探索用ボットを席ごとに混ぜたもの。牌譜の players の名前が rulebot / explore）で作る。
//! 天鳳の牌譜・データは使わない（うちのエンジンで打ったもの）。置き場は `fixtures/logs/tenhou-yonma/<名前>.mjlog.jsonl`（全情報版）。
//!
//! 確かめること：(1) 全情報版が `validate_full` を通る（LOG_FORMAT のとおり）、(2) 牌譜だけから再生（`mj_log::replay`）しても
//! 判断ポイントの数が同じ、(3) 公開情報版・席視点版に変換できる、(4) コミットしたファイルとバイトまで同じ、
//! (5) それぞれの牌譜に、頼まれた場面（西入・飛びの終わり・チーと大明槓のある局）がある。
//!
//! 作り直し：`MJ_UPDATE_YONMA_LOGS=1 cargo test -p mj-log --test y5_tenhou_yonma_logs`。
//! 種を探す：`MJ_FIND_YONMA_LOGS=<種の数> cargo test -p mj-log --test y5_tenhou_yonma_logs -- --nocapture`（種ごとの場面を出す）。
//! `wall_salt` はテスト用の固定値（本番は OS の乱数、LOG_FORMAT §4.6）。

use mj_bots::explore::MixedBots;
use mj_bots::{Player, RuleBot};
use mj_core::game::{Game, WallSource};
use mj_core::rules::presets;
use mj_log::write::{GameMeta, game_log};
use mj_log::{Viewer, redact, to_jsonl, validate_full};
use serde_json::Value;
use std::path::PathBuf;

/// (名前, 牌山の種, 混ぜた打ち手か, 牌譜にあるはずの場面)
const CASES: &[(&str, u64, bool, &[&str])] = &[
    // 種は MJ_FIND_YONMA_LOGS=300 の一覧から選んだ（2026-12-26）
    ("rulebot-west-1", 1, false, &["west"]),
    ("rulebot-tobi-3", 3, false, &["tobi"]),
    ("rulebot-double-ron-21", 21, false, &["tobi", "double_ron"]),
    ("rulebot-hanchan-2", 2, false, &[]),
    ("mixed-chi-daiminkan-5", 5, true, &["chi_daiminkan"]),
    (
        "mixed-west-chi-daiminkan-35",
        35,
        true,
        &["west", "chi_daiminkan"],
    ),
];

fn dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/logs/tenhou-yonma")
}

fn test_salt(kyoku_idx: u64) -> String {
    format!("{:032x}", 0x40_4d_a1 + kyoku_idx)
}

/// 半荘を打つ（`mixed`：MixedBots、そうでなければ RuleBot 4 席）。（対局, 判断ポイントの数, 席の名前）
fn play(seed: u64, mixed: bool) -> (Game, usize, Vec<String>) {
    let rules = presets::tenhou_yonma();
    let (mut bot, names): (Box<dyn Player>, Vec<String>) = if mixed {
        let m = MixedBots::new(&rules, seed);
        let names = m
            .explore_seats
            .iter()
            .enumerate()
            .map(|(i, &e)| format!("{}-{i}", if e { "explore" } else { "rulebot" }))
            .collect();
        (Box::new(m), names)
    } else {
        (
            Box::new(RuleBot::new(&rules)),
            (0..4).map(|i| format!("rulebot-{i}")).collect(),
        )
    };
    let mut g = Game::new(rules, WallSource::Seed(seed));
    let mut n = 0;
    while !g.is_over() {
        let ds = g.decisions().to_vec();
        n += ds.len();
        let acts = bot.act(g.current_kyoku(), &ds);
        g.step(&acts).expect("legal");
    }
    (g, n, names)
}

fn log_of(name: &str, g: &Game, players: Vec<String>) -> Vec<Value> {
    let meta = GameMeta::new(
        format!("tenhou-yonma-{name}"),
        players,
        "0.1.0".into(),
        "fixture".into(),
    );
    let mut salt = test_salt;
    game_log(g, &meta, &mut salt)
}

/// 牌譜にある場面：west（西場の局がある）・tobi（飛びで終わった）・chi_daiminkan（チーと大明槓が同じ局にある）・
/// chi・daiminkan・double_ron など
fn features(log: &[Value]) -> Vec<&'static str> {
    let mut out = Vec::new();
    if log
        .iter()
        .any(|e| e["type"] == "kyoku_start" && e["bakaze"] == "W")
    {
        out.push("west");
    }
    if log.iter().any(|e| {
        e["type"] == "game_end"
            && e["tobi"]
                .as_array()
                .is_some_and(|t| t.iter().any(|b| b == true))
    }) {
        out.push("tobi");
    }
    let mut kyokus: std::collections::BTreeMap<i64, Vec<&str>> = Default::default();
    for e in log {
        if let (Some(k), Some(t)) = (e["kyoku_idx"].as_i64(), e["type"].as_str()) {
            kyokus.entry(k).or_default().push(t);
        }
    }
    let has = |t: &str| kyokus.values().any(|v| v.contains(&t));
    if kyokus
        .values()
        .any(|v| v.contains(&"chi") && v.contains(&"daiminkan"))
    {
        out.push("chi_daiminkan");
    }
    for t in ["chi", "daiminkan", "kakan", "ankan"] {
        if has(t) {
            out.push(t);
        }
    }
    if kyokus
        .values()
        .any(|v| v.iter().filter(|t| **t == "hora").count() >= 2)
    {
        out.push("double_ron");
    }
    out
}

#[test]
fn tenhou_yonma_logs_follow_log_format_and_match_the_files() {
    if let Ok(n) = std::env::var("MJ_FIND_YONMA_LOGS") {
        for seed in 1..=n.parse::<u64>().unwrap() {
            for mixed in [false, true] {
                let (g, _, p) = play(seed, mixed);
                let log = log_of("find", &g, p);
                let kyoku = log.iter().filter(|e| e["type"] == "kyoku_start").count();
                println!(
                    "seed {seed} mixed {mixed}: kyoku {kyoku} {:?}",
                    features(&log)
                );
            }
        }
        return;
    }
    let update = std::env::var("MJ_UPDATE_YONMA_LOGS").as_deref() == Ok("1");
    assert!(!CASES.is_empty());
    for &(name, seed, mixed, want) in CASES {
        let (g, decisions, players) = play(seed, mixed);
        let log = log_of(name, &g, players);
        validate_full(&log).unwrap_or_else(|e| panic!("{name}: {e}"));
        let replayed = mj_log::replay::replay(&log).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(replayed.len(), decisions, "{name}: decision points");
        for v in std::iter::once(Viewer::Public).chain((0..4).map(Viewer::Seat)) {
            let r = redact(&log, v).unwrap();
            assert_eq!(r.len(), log.len(), "{name}: {v:?}");
        }
        let f = features(&log);
        for w in want {
            assert!(f.contains(w), "{name}: no {w} in {f:?}");
        }
        assert_eq!(log[0]["rules"]["table"]["num_players"], 4);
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
                "{name}: the log differs from {} (MJ_UPDATE_YONMA_LOGS=1 で作り直す)",
                path.display()
            );
        }
    }
}
