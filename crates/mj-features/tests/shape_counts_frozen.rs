//! 受け入れの凍結の数え方の判定（mj-core の `wall::shape_counts_frozen`）が、観測の広い卓の判定（`is_wide`）とずれない守り。
//!
//! 凍結（4 − 見えた枚数）にするのは「`tiles.copies` の上書きがなく、広い卓でもない」時だけ（オーナー 2026-12-21）。
//! エンジン（`Kyoku::seat_view`）と観測（`view_of`）は mj-core の関数で決め、観測の幅は `is_wide` で決めるので、2 つが同じ中身で
//! あることをここで確かめる。全部のプリセットと、試しのルール T1・T2（mj-core の `kind_copies.rs` と同じ、枚数の違う卓）、
//! 北以外を抜く卓で比べる。学習の持ち物の中のテストは、オーナーの許しで足した（2026-12-21）

use mj_core::rules::{Rules, presets};
use mj_core::wall::shape_counts_frozen;
use mj_features::wide::is_wide;

/// mj-core の `kind_copies.rs` の試しのルール：1p を 3 枚、2p を 1 枚、3p を 0 枚にし、使わない種類を 4 枚ずつ 2 種類足す
fn uneven(base: Rules, added: [&str; 2]) -> Rules {
    let mut r = base;
    for (k, c) in [
        ("1p", 3),
        ("2p", 1),
        ("3p", 0),
        (added[0], 4),
        (added[1], 4),
    ] {
        r.tiles.copies.insert(k.to_string(), c);
    }
    r.validate().expect("the test rules are valid");
    r
}

#[test]
fn shape_counts_are_frozen_only_on_narrow_tables_without_copies() {
    let mut rules: Vec<(String, Rules)> = [
        "tenhou-sanma",
        "mjsoul-sanma",
        "tenhou-sanma-v1",
        "mjsoul-sanma-v1",
        "fever-sanma",
        "test-yonma",
    ]
    .iter()
    .map(|n| (n.to_string(), presets::by_name(n).expect("preset")))
    .collect();
    rules.push(("T1".into(), uneven(presets::tenhou_sanma(), ["2m", "8m"])));
    rules.push(("T2".into(), uneven(presets::fever_sanma(), ["2m", "4m"])));
    rules.push((
        "tenhou + 1m nuki".into(),
        presets::with(&presets::tenhou_sanma(), "[kita]\ntiles = ['1m']"),
    ));
    rules.push((
        "tenhou, no nuki".into(),
        presets::with(
            &presets::tenhou_sanma(),
            "[kita]\nmode = 'none'\ntiles = ['1m']",
        ),
    ));
    let mut frozen = Vec::new();
    for (name, r) in &rules {
        let want = r.tiles.copies.is_empty() && !is_wide(r);
        assert_eq!(shape_counts_frozen(r), want, "{name}");
        if want {
            frozen.push(name.as_str());
        }
    }
    // 凍結は天鳳三麻・雀魂三麻（v1 も）と、広くない四麻・抜きのない卓だけ。フィーバー三麻・T1・T2 は種類ごとの牌の枚数で数える
    assert_eq!(
        frozen,
        [
            "tenhou-sanma",
            "mjsoul-sanma",
            "tenhou-sanma-v1",
            "mjsoul-sanma-v1",
            "test-yonma",
            "tenhou, no nuki"
        ]
    );
}
