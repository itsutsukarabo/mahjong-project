//! 狙った局面（`fixtures/scenarios`）を定義のルールで回し、期待どおりかを確かめる（D-047）。

use mj_scenarios::{Status, fixtures_dir, load_dir, run_spec};

#[test]
fn all_scenarios_meet_expectations() {
    let defs = load_dir(&fixtures_dir()).unwrap();
    assert!(!defs.is_empty());
    let mut failed = Vec::new();
    for d in defs.iter().filter(|d| d.status == Status::Ready) {
        if let Err(e) = run_spec(d) {
            failed.push(format!("{}: {e}", d.id));
        }
    }
    assert!(failed.is_empty(), "{}", failed.join("\n"));
}

/// 牌譜として書き出した局面（`fixtures/scenarios/logs/`、牌譜再生画面のテスト用）が、今のエンジンで書き出したものと同じ。
/// 作り直し：`cargo run -p mj-scenarios -- export <id> fixtures/scenarios/logs`
#[test]
fn exported_scenario_logs_are_up_to_date() {
    let dir = mj_scenarios::fixtures_dir();
    let defs = mj_scenarios::load_dir(&dir).unwrap();
    let logs = dir.join("logs");
    let mut n = 0;
    for e in std::fs::read_dir(&logs).unwrap() {
        let p = e.unwrap().path();
        let name = p.file_name().unwrap().to_string_lossy().into_owned();
        let id = name
            .strip_prefix("scenario-")
            .and_then(|x| x.strip_suffix(".mjlog.jsonl"))
            .unwrap_or_else(|| panic!("unexpected file {name}"));
        let d = defs.iter().find(|d| d.id == id).unwrap();
        let log = mj_scenarios::export_log(d).unwrap();
        let committed = std::fs::read_to_string(&p).unwrap().replace("\r\n", "\n");
        assert_eq!(committed, mj_log::to_jsonl(&log), "{name} is out of date");
        n += 1;
    }
    assert!(n >= 1);
}

/// 3・4 翻の満貫：4翻30符（切り上げ満貫）の和了は hora.limit = mangan
#[test]
fn kiriage_mangan_scenario_has_limit_mangan() {
    let defs = mj_scenarios::load_dir(&mj_scenarios::fixtures_dir()).unwrap();
    let d = defs
        .iter()
        .find(|d| d.id == "mangan-4han30fu-kiriage")
        .unwrap();
    let log = mj_scenarios::export_log(d).unwrap();
    let h = log.iter().find(|e| e["type"] == "hora").unwrap();
    assert_eq!((h["han"].as_u64(), h["fu"].as_u64()), (Some(4), Some(30)));
    assert_eq!(h["limit"], "mangan");
    assert_eq!(h["points"], 12000);
}
