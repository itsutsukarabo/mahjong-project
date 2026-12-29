//! 版 3 の `rules_x3`（CURRICULUM_V2 §16 の 1〔案 A〕・3〔案 1〕、OBS_V3_DESIGN §J.2）：
//! `rules_ext` の列の固定の一覧（名前と割る数）と、そろえた値の確かめ

use mj_core::rules::presets;
use mj_features::obs::{
    RULES_EXT_COLUMNS, RULES_EXT_START, RULES_V1, RULES_X3_CLIP, V1, points_scale,
    rule_ext_features, rule_ext_keys, rule_feature_keys, rule_features, rules_ext_catalog_columns,
    rules_x3, rules_x3_keys, rules_x3_len, rules_x3_unclipped,
};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

const PRESETS: [&str; 6] = [
    "tenhou-sanma",
    "mjsoul-sanma",
    "tenhou-sanma-v1",
    "mjsoul-sanma-v1",
    "fever-sanma",
    "test-yonma",
];

/// 始まりの 95 列（名前:割る数）の指紋。7f1f8a6 のカタログで作った値（2026-12-19）。書き換えるとここで落ちる
const START_SHA256: &str = "ebfd66ca28c2fda54e1d1070a0ebfdbae6cb6fd5928dffe2fe1fdffc514e129c";

#[test]
fn the_first_95_columns_are_frozen() {
    assert_eq!(RULES_EXT_START, 95);
    assert!(RULES_EXT_COLUMNS.len() >= RULES_EXT_START);
    let spec: Vec<String> = RULES_EXT_COLUMNS[..RULES_EXT_START]
        .iter()
        .map(|(n, d)| format!("{n}:{d}"))
        .collect();
    assert_eq!(
        hex(&Sha256::digest(spec.join("\n").as_bytes())),
        START_SHA256
    );
    // CURRICULUM_V2 §16 の 1 の並び
    assert_eq!(RULES_EXT_COLUMNS[58].0, "yakuman.suuankou_han");
    assert_eq!(RULES_EXT_COLUMNS[59].0, "yakuman.suuankou_han_tanki");
    assert_eq!(RULES_EXT_COLUMNS[60].0, "rake.mode=none");
    assert_eq!(RULES_EXT_COLUMNS[93].0, "pocchi.win_tile=max_with_alice");
    assert_eq!(RULES_EXT_COLUMNS[94].0, "pocchi.win_tile=points_then_alice");
}

/// カタログから出る列と一覧の列が、名前も割る数も同じ（割る数を決めていない列・カタログにない列があれば落ちる）。
/// カタログに項目・値を足したら、一覧の末尾に足す
#[test]
fn the_list_covers_the_catalog_and_nothing_else() {
    let cat = rules_ext_catalog_columns();
    let names: HashSet<&str> = RULES_EXT_COLUMNS.iter().map(|(n, _)| *n).collect();
    assert_eq!(names.len(), RULES_EXT_COLUMNS.len(), "名前が重なっている");
    for (n, d) in &cat {
        let got = RULES_EXT_COLUMNS.iter().find(|(m, _)| m == n);
        assert!(
            got.is_some(),
            "{n} は RULES_EXT_COLUMNS にない（割る数を決めて末尾に足す）"
        );
        assert_eq!(got.unwrap().1, *d, "{n} の割る数");
    }
    assert_eq!(
        cat.len(),
        RULES_EXT_COLUMNS.len(),
        "一覧にカタログにない列がある"
    );
}

#[test]
fn names_are_unique_and_the_width_starts_at_224() {
    let keys = rules_x3_keys();
    let set: HashSet<&String> = keys.iter().collect();
    assert_eq!(set.len(), keys.len());
    assert_eq!(keys.len(), rules_x3_len());
    assert_eq!(rule_feature_keys().len(), 129);
    assert_eq!(rules_x3_len(), 129 + RULES_EXT_COLUMNS.len());
    assert_eq!(129 + RULES_EXT_START, 224);
}

/// 値は ±4 に収まり、今の `rules`・`rules_ext` と、割る数の違いだけで同じ
#[test]
fn values_match_the_current_sections_up_to_the_divisor() {
    let ext_keys = rule_ext_keys();
    let v1_points: Vec<bool> = RULES_V1
        .iter()
        .flat_map(|&(_, k)| match k {
            V1::Int { points } => vec![points],
            V1::IntPerRank => vec![true; 4],
            V1::Bool => vec![false],
            V1::Enum(v) | V1::EnumSet(v) => vec![false; v.len()],
        })
        .collect();
    for name in PRESETS {
        let r = presets::by_name(name).unwrap();
        let x = rules_x3(&r);
        assert_eq!(x.len(), rules_x3_len(), "{name}");
        assert!(x.iter().all(|v| v.abs() <= RULES_X3_CLIP), "{name}");
        // rules 区画：点の項目の割る数は 10000 で固定（天鳳三麻・雀魂三麻は今の値と同じ。切った列はない）
        let v1 = rule_features(&r);
        let ps = points_scale(&r);
        for (i, (a, b)) in x[..129].iter().zip(&v1).enumerate() {
            let want = if v1_points[i] {
                (b * ps / 10000.0).clamp(-4.0, 4.0)
            } else {
                *b
            };
            assert!((a - want).abs() < 1e-5, "{name} rules {i}: {a} vs {b}");
        }
        // rules_ext：今の並び（カタログの順）は始まりの 95 列と同じ。点の列だけ割る数が違う
        let e = rule_ext_features(&r);
        // 2026-12-28：カタログの末尾に calls.furiten_tsumo を足したので、rules_ext は始まりの 95 列 ＋ 末尾に足した列（一覧と同じ数）
        assert_eq!(e.len(), RULES_EXT_COLUMNS.len(), "{name}");
        for i in 0..RULES_EXT_COLUMNS.len() {
            let (col, div) = RULES_EXT_COLUMNS[i];
            assert_eq!(
                col.split('=').next().unwrap(),
                ext_keys[i].split('=').next().unwrap()
            );
            let a = x[129 + i];
            let want = if div == 10.0 && col_is_points(col) {
                (e[i] * ps / 10.0).clamp(-4.0, 4.0)
            } else {
                e[i]
            };
            assert!((a - want).abs() < 1e-5, "{name} {col}: {a} vs {want}");
        }
    }
}

fn col_is_points(col: &str) -> bool {
    [
        "points.ron_per_han",
        "points.tsumo_each_per_han",
        "points.ron_per_hit",
        "points.tsumo_each_per_hit",
        "rake.min",
        "rake.unit",
        "rake.max",
        "rake.fever_per_win",
        "rake.fever_max",
        "fever.tenpai_bonus_each",
    ]
    .contains(&col)
}

/// フィーバー三麻の値の例（割る数がルールに依らない）
#[test]
fn fever_values_are_on_one_scale() {
    let r = presets::fever_sanma();
    let keys = rules_x3_keys();
    let x = rules_x3(&r);
    let at = |k: &str| {
        x[keys
            .iter()
            .position(|n| n == k)
            .unwrap_or_else(|| panic!("{k}"))]
    };
    assert_eq!(at("table.extension_threshold"), 4.0);
    assert_eq!(at("points.ron_per_han"), 0.2);
    assert_eq!(at("rake.fever_max"), 1.0);
    assert_eq!(at("yakuman.han_value"), 4.0);
    assert_eq!(at("yakuman.suuankou_han_tanki"), 1.0);
    assert_eq!(at("pocchi.win_tile=points_then_alice"), 1.0);
    assert_eq!(at("pocchi.win_tile=max_with_alice"), 0.0);
    let t = rules_x3(&presets::tenhou_sanma());
    assert_eq!(
        t[keys.iter().position(|n| n == "points.starting").unwrap()],
        3.5
    );
    assert_eq!(
        t[keys.iter().position(|n| n == "points.uma[0]").unwrap()],
        2.0
    );
}

/// 守り（オーナー 2026-12-19）：どのプリセットの `rules_x3` にも、±4 で切られる列がない。
/// プリセットは `rules/` の toml の全部と試しの四麻（これから足すプリセットも、`rules/` に置けばここで見る。
/// `presets::by_name` に名前がなければ落ちる）。切られたら列の名前と切る前の値を書いて落ちる
#[test]
fn no_preset_is_clipped() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../rules");
    let mut names: Vec<String> = std::fs::read_dir(&dir)
        .expect("rules/")
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|x| x == "toml"))
        .map(|p| {
            let t: toml::Table = toml::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap();
            t["meta"]["id"].as_str().unwrap().to_string()
        })
        .collect();
    names.sort();
    names.push("test-yonma".into());
    assert!(names.len() >= 6, "{names:?}");
    let keys = rules_x3_keys();
    let mut bad = Vec::new();
    for name in &names {
        let r =
            presets::by_name(name).unwrap_or_else(|| panic!("{name} は presets::by_name にない"));
        let x = rules_x3_unclipped(&r);
        assert_eq!(x.len(), keys.len());
        for (k, v) in keys.iter().zip(&x) {
            if v.abs() > RULES_X3_CLIP {
                bad.push(format!(
                    "{name} の {k} = {v}（±{RULES_X3_CLIP} で切られる）"
                ));
            }
        }
    }
    assert!(
        bad.is_empty(),
        "rules_x3 で切られる列：\n{}",
        bad.join("\n")
    );
}
