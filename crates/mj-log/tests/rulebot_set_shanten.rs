//! RuleBot のシャンテン数の表（オーナー 2027-01-01 14:35 の答え 1）：牌の設定 `tiles.set` の卓では、`tiles.manzu` ではなく
//! 牌の設定の枚数（`ShantenCalc::for_rules`）で数える。
//!
//! (1) 再現：今の形で書いた P と、`tile_set_rows_of` で新しい形に書いた P′ を、同じ種の牌山で RuleBot に打たせると、牌譜の行は
//!     始めの行（版・ルール）のほかはバイトで同じ。直す前の形（P′ でも `ShantenCalc::new(tiles.manzu)`。P′ の `manzu` は `All` なので、
//!     天鳳三麻・雀魂三麻で 2m〜8m があるとみなす）では、P と違う牌を切って落ちる。
//! (2) 今の 8 つのプリセットの打ち方は 1 局も変わらない：RuleBot の自己対戦の牌譜の sha256 が、直す前の形で取った値と同じ。
//!
//! P′ の北抜きの卓は、T4e-i の間は validate が断る（北抜き × `tiles.set`）。ここでは validate を通さずに Game を直に作る。

use mj_bots::{Player, RuleBot};
use mj_core::game::{Game, WallSource};
use mj_core::rules::{Rules, presets, tile_set_rows_of};
use mj_log::canonical_json;
use mj_log::write::{GameMeta, game_log};
use serde_json::Value;
use sha2::{Digest, Sha256};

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
    let n = usize::from(rules.table.num_players);
    let meta = GameMeta::new(
        format!("rb-{seed}"),
        (0..n).map(|i| format!("rulebot-{i}")).collect(),
        "0.1.0".into(),
        "fixture".into(),
    );
    game_log(&g, &meta, &mut |k| format!("{:032x}", 0x5e70 + k))
}

/// P′：今の形の P を牌の設定の行に直した卓。validate を通らない理由は、T4e-i で残す断り（北抜き・効果 4）だけ
fn p_prime(p: &Rules) -> Rules {
    let out = tile_set_rows_of(p);
    for v in &out.problems {
        assert!(
            v.message
                .contains("kita.mode is not supported with tiles.set yet")
                || v.message.contains("effect 4 is not supported yet"),
            "{}",
            v.message
        );
    }
    out.rules
}

/// P の和了の行の役を、P′ の名前にそろえる：今の形の赤 5 の役 `aka` は、牌の設定の卓では効果 1 の `tile_dora`
/// （T4、CUSTOM_TILES_PLAN §2.3 の表）。役の並びは P′ の並び（役の番号の順）に並べ直す。打ち方の違いは、ほかの行と和了の翻・点で見る
fn same_yaku_names(e: &Value) -> Value {
    let mut e = e.clone();
    if let Some(yaku) = e.get_mut("yaku").and_then(Value::as_array_mut) {
        let mut renamed = Vec::new();
        for y in yaku.drain(..) {
            let mut y = y;
            if y["id"] == "aka" {
                y["id"] = "tile_dora".into();
            }
            renamed.push(y);
        }
        // `tile_dora` は P′ では役の並びの最後（役の番号の順）
        renamed.sort_by_key(|y| y["id"] == "tile_dora");
        *yaku = renamed;
    }
    e
}

#[test]
fn rulebot_plays_the_same_on_the_old_and_new_forms_of_a_table() {
    for (name, p) in [
        ("tenhou-sanma", presets::tenhou_sanma()),
        ("mjsoul-sanma", presets::mjsoul_sanma()),
        ("tenhou-yonma", presets::tenhou_yonma()),
    ] {
        let q = p_prime(&p);
        assert!(!q.tiles.set.is_empty());
        for seed in 1..=4 {
            let a = play(&p, seed);
            let b = play(&q, seed);
            assert_eq!(a[0]["type"], "game_start");
            for (i, (x, y)) in a.iter().zip(&b).enumerate().skip(1) {
                assert_eq!(
                    canonical_json(&same_yaku_names(x)),
                    canonical_json(y),
                    "{name} {seed} line {i}"
                );
            }
            assert_eq!(a.len(), b.len(), "{name} {seed}");
        }
    }
}

/// 直す前の形（2027-01-01、main 94280921）で取った、RuleBot の自己対戦の牌譜の sha256（種 1・2）。
/// 天鳳四麻と天鳳四麻 v1 は同じ値（ルールが同じで、版の名前は牌譜に入らない［推測］）
const DIGESTS: &[(&str, u64, &str)] = &[
    (
        "tenhou-sanma",
        1,
        "01d88e40d1711266fb6901c7552db9da763be429ac862f189a866292bf96e11a",
    ),
    (
        "tenhou-sanma",
        2,
        "c54a21265a07eda77a734738eeef596e7663dea5005375deecc7e139add30d20",
    ),
    (
        "mjsoul-sanma",
        1,
        "21aca34084b6063704992f16613ceddc5c6183230bc8bce9549ff319b28cad73",
    ),
    (
        "mjsoul-sanma",
        2,
        "76a6fe262a0723d02c6b25722cce2c37f11274e657412eb660861eae51907dc0",
    ),
    (
        "tenhou-sanma-v1",
        1,
        "68250eb3479c01ca6bb9589a0ead9ab387048bfcff58c1e9c9c1bc2483c4e1a0",
    ),
    (
        "tenhou-sanma-v1",
        2,
        "1e78bac283f918cb0f3a5c0df8be7d46d893774131eaa43fc0808fcc07d629b6",
    ),
    (
        "mjsoul-sanma-v1",
        1,
        "a79c6d6eaddb6568c0b12256b06efd7dccf91a48281d5dd38ea787730942c288",
    ),
    (
        "mjsoul-sanma-v1",
        2,
        "2194bd1a7392b93e91af25ac41004a9a1e0858c5cd1ed343c1238d3b3a9500a3",
    ),
    (
        "fever-sanma",
        1,
        "eed952e023434aeab02103eab2ee3b853b34e78f0b05451ace8004e3057f6a45",
    ),
    (
        "fever-sanma",
        2,
        "32bcac1b460201af4cdc35d8583bd6b26671543281cbb159c0c519a8cba2bd47",
    ),
    (
        "tenhou-yonma",
        1,
        "697c84f6313f1c20408cc6ae24f1a63b232d04937db38063ee1e49e8ff73b261",
    ),
    (
        "tenhou-yonma",
        2,
        "37ad2f1ada78c066113bc3fdbfb4a090aac9ca7f9ed9b29e6c911fdac2534958",
    ),
    (
        "tenhou-yonma-v1",
        1,
        "697c84f6313f1c20408cc6ae24f1a63b232d04937db38063ee1e49e8ff73b261",
    ),
    (
        "tenhou-yonma-v1",
        2,
        "37ad2f1ada78c066113bc3fdbfb4a090aac9ca7f9ed9b29e6c911fdac2534958",
    ),
    (
        "test-yonma",
        1,
        "2d0f751ea511341e055313421c62ee0c8a46a38f7ead237c78892b8aaec3dafa",
    ),
    (
        "test-yonma",
        2,
        "ba9e0cb5e40a15cab9c9de558f05e8363558d2bb5590eb9381388b2450afc3d7",
    ),
];

fn digest(log: &[Value]) -> String {
    let mut h = Sha256::new();
    for e in log {
        h.update(canonical_json(e).as_bytes());
        h.update(b"\n");
    }
    format!("{:x}", h.finalize())
}

#[test]
fn rulebot_plays_the_same_on_the_eight_presets() {
    let names = [
        "tenhou-sanma",
        "mjsoul-sanma",
        "tenhou-sanma-v1",
        "mjsoul-sanma-v1",
        "fever-sanma",
        "tenhou-yonma",
        "tenhou-yonma-v1",
        "test-yonma",
    ];
    let mut got = Vec::new();
    for name in names {
        let r = presets::by_name(name).expect(name);
        assert!(r.tiles.set.is_empty(), "{name}");
        for seed in 1..=2 {
            got.push((name, seed, digest(&play(&r, seed))));
        }
    }
    if std::env::var_os("MJ_PRINT_DIGESTS").is_some() {
        for (n, s, d) in &got {
            println!("    (\"{n}\", {s}, \"{d}\"),");
        }
    }
    assert_eq!(got.len(), DIGESTS.len());
    for ((n, s, d), (en, es, ed)) in got.iter().zip(DIGESTS) {
        assert_eq!((*n, *s), (*en, *es));
        assert_eq!(d, ed, "{n} {s}");
    }
}
