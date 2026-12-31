//! 学習したモデルの行動の数を、manifest とルールから読む（フィーバー ② の AI の準備、オーナー 2026-12-31 の項目 4）。
//! 1. 今の卓の表（325 個）は前と同じ：番号 → 表記は固定のファイル（fixtures/features/action_ids.txt）と同じで、版は今のモデルの manifest の値
//! 2. 広い卓の表（370 個）：前の 325 個は同じ番号・同じ表記、325〜369 は固定のファイル（action_ids_wide.txt）と同じ。ほかの数は断る
//! 3. 名札の確かめの行動の数は、対局のルールの卓の数（天鳳三麻 325・フィーバー三麻 370）
//! 4. 番号のない手を外す（学習の drop_idless と同じ）：今の卓では何も外さない。広い卓で全部に番号がなければ一番小さい手

use mj_core::action::Action;
use mj_core::rules::presets;
use mj_wasm::model::{
    action_count, action_name, action_name_for, actions_sha256, actions_sha256_for,
    check_manifest_rules, drop_idless,
};
use serde_json::{Value, json};

fn fixture(name: &str) -> Vec<(usize, String)> {
    let p = format!(
        "{}/../../fixtures/features/{name}",
        env!("CARGO_MANIFEST_DIR")
    );
    std::fs::read_to_string(&p)
        .unwrap()
        .lines()
        .filter(|l| l.starts_with(|c: char| c.is_ascii_digit()))
        .map(|l| {
            let (i, n) = l.split_once('\t').unwrap();
            (i.parse().unwrap(), n.to_string())
        })
        .collect()
}

/// 今のモデル（s3c@u150 など、2026-12 の書き出し）の manifest の `actions.names_sha256`
const TABLE_325_SHA256: &str = "136314da6a33d288f0b5d4ca8e3841dff5468bbb1ccb7f5967c5901a28772d67";

#[test]
fn the_table_of_325_is_the_same_as_before() {
    let rows = fixture("action_ids.txt");
    assert_eq!(rows.len(), 325);
    for (i, n) in &rows {
        assert_eq!(&action_name(*i).unwrap(), n, "{i}");
        assert_eq!(&action_name_for(*i, 325).unwrap(), n, "{i}");
    }
    assert_eq!(actions_sha256(), TABLE_325_SHA256);
    assert_eq!(actions_sha256_for(325).unwrap(), TABLE_325_SHA256);
    assert!(action_name(325).is_err());
    assert!(action_name_for(325, 325).is_err());
}

#[test]
fn the_wide_table_keeps_the_first_325_and_adds_the_fixed_45() {
    for (i, n) in fixture("action_ids.txt") {
        assert_eq!(action_name_for(i, 370).unwrap(), n, "{i}");
    }
    let wide = fixture("action_ids_wide.txt");
    let ids: Vec<usize> = wide.iter().map(|(i, _)| *i).filter(|&i| i >= 325).collect();
    assert_eq!(ids, (325..370).collect::<Vec<_>>());
    for (i, n) in wide.iter().filter(|(i, _)| *i >= 325) {
        assert_eq!(&action_name_for(*i, 370).unwrap(), n, "{i}");
    }
    assert!(action_name_for(370, 370).is_err());
    assert!(actions_sha256_for(300).is_err());
    assert!(action_name_for(0, 300).is_err());
    assert_ne!(actions_sha256_for(370).unwrap(), TABLE_325_SHA256);
}

/// 今の形の manifest（天鳳三麻の 1 局戦で学んだ形。行動の数と版だけを替えられる）
fn manifest(count: usize, sha: &str) -> String {
    let rules = presets::tenhou_sanma_v1();
    let engine = check_manifest_rules("{}", &rules)["engine"].clone();
    json!({
        "format": "mj-onnx-policy/1",
        "rules": {"preset": "tenhou-sanma", "overrides": "", "length": "single"},
        "actions": {"count": count, "names_sha256": sha},
        "observation": {"policy_dim": engine["policy_dim"], "rule_feature_keys_sha256": engine["rule_feature_keys_sha256"], "max_events": engine["max_events"]},
        "inputs": [{"name": "policy"}],
        "fixture": {"rows_file": "rows.json"},
        "reward": {"spec": "tenhou-sanma-7dan+"},
    })
    .to_string()
}

fn problems(v: &Value) -> Vec<String> {
    v["problems"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p.as_str().unwrap().to_string())
        .collect()
}

#[test]
fn the_manifest_check_reads_the_count_from_the_rules() {
    let tenhou = presets::tenhou_sanma_v1();
    let fever = presets::fever_sanma();
    assert_eq!(action_count(&tenhou), 325);
    assert_eq!(action_count(&fever), 370);
    // 天鳳三麻：325 の表なら通る（前と同じ）。370 の表は断る
    let ok = check_manifest_rules(&manifest(325, TABLE_325_SHA256), &tenhou);
    assert_eq!(ok["ok"], true, "{ok}");
    assert_eq!(ok["engine"]["actions_count"], 325);
    assert_eq!(ok["engine"]["actions_sha256"], TABLE_325_SHA256);
    let wide = actions_sha256_for(370).unwrap();
    let no = check_manifest_rules(&manifest(370, &wide), &tenhou);
    assert!(
        problems(&no).iter().any(|p| p.starts_with("action table")),
        "{no}"
    );
    // フィーバー三麻：エンジンの側の数は 370。今のモデル（天鳳三麻・325）はプリセットと表の両方で断る
    let f = check_manifest_rules(&manifest(325, TABLE_325_SHA256), &fever);
    assert_eq!(f["engine"]["actions_count"], 370);
    assert_eq!(f["engine"]["actions_sha256"], wide);
    let ps = problems(&f);
    assert!(ps.iter().any(|p| p.starts_with("action table")), "{f}");
    assert!(
        ps.iter()
            .any(|p| p.starts_with("rules differ from the game")),
        "{f}"
    );
    // 知らないプリセット。fever-sanma は 2026-12-31 から知っている（フィーバー ② のモデル fever2b）
    let mut m: Value = serde_json::from_str(&manifest(325, TABLE_325_SHA256)).unwrap();
    m["rules"]["preset"] = json!("nope");
    let u = check_manifest_rules(&m.to_string(), &tenhou);
    assert!(
        problems(&u).contains(
            &"rules preset Some(\"nope\") is not tenhou-sanma or fever-sanma (the only rules of the game)"
                .to_string()
        ),
        "{u}"
    );
    // fever-sanma の名札（報酬なし）は、天鳳三麻の卓ではルールが違うと断り、フィーバー三麻の卓ではルールの違いがない
    m["rules"]["preset"] = json!("fever-sanma");
    m["reward"]["spec"] = json!("none");
    let t = problems(&check_manifest_rules(&m.to_string(), &tenhou));
    assert!(
        t.iter()
            .any(|p| p.starts_with("rules differ from the game")),
        "{t:?}"
    );
    let f = problems(&check_manifest_rules(&m.to_string(), &fever));
    assert!(
        !f.iter()
            .any(|p| p.starts_with("rules") || p.starts_with("reward")),
        "{f:?}"
    );
}

fn acts(v: &[&str]) -> Vec<Action> {
    v.iter().map(|s| s.parse().unwrap()).collect()
}

#[test]
fn hands_without_an_id_are_dropped_as_in_learning() {
    let tenhou = presets::tenhou_sanma_v1();
    let fever = presets::fever_sanma();
    // 今の卓：何も外さない
    let ch = acts(&["dahai:1m", "dahai:5pr", "pass"]);
    assert_eq!(drop_idless(&tenhou, &ch).unwrap(), ch);
    // 広い卓：鳴いた後のフィ萬の手出しには番号がない（mj-features の tests/action_space_wide.rs の after_four_pons…）
    let ch = acts(&["dahai:1m", "dahai:Fm"]);
    assert_eq!(drop_idless(&fever, &ch).unwrap(), acts(&["dahai:1m"]));
    // 全部に番号がない：一番小さい手（学習と同じ）
    let ch = acts(&["dahai:Fm", "dahai:Bm"]);
    let min = *ch.iter().min().unwrap();
    assert_eq!(drop_idless(&fever, &ch).unwrap_err(), min);
}
