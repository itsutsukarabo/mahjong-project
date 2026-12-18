//! 観測の `rules` 区画（129）と `rules_ext` の列ごとの値の大きさの一覧（FEVER_RULES_PLAN の F1-5 の行「値の大きさのそろえ方」の調べ）。
//!
//! cargo run --release -p mj-features --example rules_scale_table > table.tsv
//!
//! 列ごとに：区画・番号・キー・カタログの形（単位・最小・最大）・割る数・プリセットごとの値・カタログの幅を割った値の範囲。
//! 割る数は `obs.rs` の `push_value` と同じ（点の項目は `points_scale`〔fu_han 10000・han_linear 100〕、ほかの整数は 10、真偽・列挙は 0/1）。

use mj_core::catalog::{CATALOG, Kind};
use mj_core::rules::{Rules, presets};
use mj_features::obs::{
    RULES_V1, V1, points_scale, rule_ext_features, rule_ext_keys, rule_feature_keys, rule_features,
};

const PRESETS: [&str; 6] = [
    "tenhou-sanma",
    "mjsoul-sanma",
    "tenhou-sanma-v1",
    "mjsoul-sanma-v1",
    "fever-sanma",
    "test-yonma",
];

/// 区画の名前・列のキー・プリセットごとの値
type Section = (&'static str, Vec<String>, Vec<Vec<f32>>);

/// キー（`キー=値` は前だけ）のカタログの形
fn kind_of(key: &str) -> Option<Kind> {
    let base = key.split('=').next().unwrap();
    CATALOG.iter().find(|i| i.key == base).map(|i| i.kind)
}

/// 整数の項目の（単位・最小・最大）
fn int_range(k: Kind) -> Option<(&'static str, i64, i64)> {
    match k {
        Kind::Int { min, max, unit } | Kind::IntPerRank { min, max, unit } => {
            Some((unit, min, max))
        }
        _ => None,
    }
}

fn main() {
    let rules: Vec<Rules> = PRESETS
        .iter()
        .map(|n| presets::by_name(n).expect("preset"))
        .collect();
    let v1_points: Vec<bool> = RULES_V1
        .iter()
        .flat_map(|&(_, k)| {
            let (w, p) = match k {
                V1::Bool => (1, false),
                V1::Int { points } => (1, points),
                V1::IntPerRank => (4, true),
                V1::Enum(v) | V1::EnumSet(v) => (v.len(), false),
            };
            std::iter::repeat_n(p, w)
        })
        .collect();
    let sections: [Section; 2] = [
        (
            "rules",
            rule_feature_keys().iter().map(|s| s.to_string()).collect(),
            rules.iter().map(rule_features).collect(),
        ),
        (
            "rules_ext",
            rule_ext_keys(),
            rules.iter().map(rule_ext_features).collect(),
        ),
    ];
    println!(
        "section\tidx\tkey\tform\tunit\tcat_min\tcat_max\tdivisor(fu_han/han_linear)\t{}\tscaled_min\tscaled_max",
        PRESETS.join("\t")
    );
    for (name, keys, vals) in &sections {
        for (i, key) in keys.iter().enumerate() {
            let kind = kind_of(key);
            let (form, unit, lo, hi, points) = match kind.and_then(int_range) {
                Some((unit, lo, hi)) => {
                    let points = if *name == "rules" {
                        v1_points[i]
                    } else {
                        unit == "点" || matches!(kind, Some(Kind::IntPerRank { .. }))
                    };
                    ("int", unit, Some(lo), Some(hi), points)
                }
                None => ("0/1", "", None, None, false),
            };
            let div = |r: &Rules| -> f32 {
                if form == "0/1" {
                    1.0
                } else if points {
                    points_scale(r)
                } else {
                    10.0
                }
            };
            let divs = format!("{}/{}", div(&rules[0]), div(&rules[4]));
            let v: Vec<String> = vals.iter().map(|x| format!("{}", x[i])).collect();
            // カタログの幅を割った値（点の項目は fu_han と han_linear の割る数の両方で、広い方）
            let (smin, smax) = match (lo, hi) {
                (Some(lo), Some(hi)) => {
                    let ds = [div(&rules[0]), div(&rules[4])];
                    let a = ds
                        .iter()
                        .map(|d| lo as f32 / d)
                        .fold(f32::INFINITY, f32::min);
                    let b = ds
                        .iter()
                        .map(|d| hi as f32 / d)
                        .fold(f32::NEG_INFINITY, f32::max);
                    (format!("{a}"), format!("{b}"))
                }
                _ => ("0".into(), "1".into()),
            };
            println!(
                "{name}\t{i}\t{key}\t{form}\t{unit}\t{}\t{}\t{divs}\t{}\t{smin}\t{smax}",
                lo.map(|x| x.to_string()).unwrap_or_default(),
                hi.map(|x| x.to_string()).unwrap_or_default(),
                v.join("\t")
            );
        }
    }
}
