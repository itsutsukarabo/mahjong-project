//! 牌譜 v1.0（段 2 の T4、Q-フィーバー-8 の答え、オーナー 2026-12-31。LOG_FORMAT §3・§3.1・§4.3・§4.5）：
//! 牌の設定 `tiles.set` の卓の牌譜は版 1.0 で、書く → 検査 → 厳しい再生 → 型を通しても同じ、と通る。版とルールが合わない牌譜は断る。
//! 今のプリセットの牌譜の版は 0.6・0.9 のまま（1 バイトも変わらないことは `golden_games.rs`）。

use mj_core::game::{Game, WallSource};
use mj_core::policy::greedy_choice;
use mj_core::rules::{KitaMode, Manzu, RedFives, Rules, TileColor, TileSetRow, presets};
use mj_core::shanten::ShantenCalc;
use mj_log::replay::replay_strict;
use mj_log::write::{GameMeta, game_log};
use mj_log::{
    FORMAT_VERSION_SET, check_version, format_version_for, schema, to_jsonl, validate_full,
};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;
use serde_json::Value;

fn row(tile: &str, color: TileColor, count: u8, effects: &[(u16, u32)]) -> TileSetRow {
    TileSetRow {
        tile: tile.into(),
        color,
        count,
        effects: effects.to_vec(),
    }
}

/// 天鳳三麻の牌を牌の設定で書き、5p・7s・東・白の一部を色の牌にした卓（祝儀あり。mj-bots の t4_tile_set.rs と同じ形）
fn set_table() -> Rules {
    let mut r = presets::with(&presets::tenhou_sanma(), "[table]\nlength = 'single'");
    r.tiles.manzu = Manzu::All;
    r.tiles.red_fives = RedFives { m: 0, p: 0, s: 0 };
    r.kita.mode = KitaMode::None;
    r.chips.enabled = true;
    let colored = [
        row("5p", TileColor::Gold, 2, &[(1, 1), (2, 2)]),
        row("7s", TileColor::Silver, 1, &[(7, 0)]),
        row("E", TileColor::Rainbow, 1, &[(8, 0)]),
        row("P", TileColor::Red, 1, &[(1, 2)]),
    ];
    let mut kinds: Vec<String> = vec!["1m".into(), "9m".into()];
    for s in ["p", "s"] {
        for n in 1..=9 {
            kinds.push(format!("{n}{s}"));
        }
    }
    for h in ["E", "S", "W", "N", "P", "F", "C"] {
        kinds.push(h.into());
    }
    for k in kinds {
        let c: u8 = colored
            .iter()
            .filter(|x| x.tile == k)
            .map(|x| x.count)
            .sum();
        r.tiles.set.push(row(&k, TileColor::Plain, 4 - c, &[]));
    }
    r.tiles.set.extend(colored);
    r.validate().expect("a valid tile set table");
    r
}

fn play(rules: &Rules, seed: u64) -> Vec<Value> {
    let calc = ShantenCalc::for_rules(rules);
    let mut rng = ChaCha8Rng::seed_from_u64(seed);
    let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
    while !g.is_over() {
        let k = g.current_kyoku();
        let acts: Vec<_> = g
            .decisions()
            .iter()
            .map(|d| {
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
        format!("t4-{seed}"),
        (0..3).map(|i| format!("p{i}")).collect(),
        "0.1.0".into(),
        "test".into(),
    );
    game_log(&g, &meta, &mut |k| format!("{k:032x}"))
}

#[test]
fn tile_set_logs_are_v10_and_replay_strictly() {
    let rules = set_table();
    assert_eq!(format_version_for(&rules), FORMAT_VERSION_SET);
    let (mut colored, mut tile_chips, mut tile_dora, mut set_in_rules) = (0, 0, 0, 0);
    for seed in 0..24 {
        let log = play(&rules, seed);
        assert_eq!(log[0]["format_version"], "1.0", "seed {seed}");
        validate_full(&log).unwrap_or_else(|e| panic!("seed {seed}: {e}"));
        replay_strict(&log).unwrap_or_else(|e| panic!("seed {seed}: {e}"));
        let text = to_jsonl(&log);
        // 型を通しても 1 バイトも同じ（型にない欄・順番の違いがない。祝儀の内訳の pai・mul・score・digit も型にある）
        let typed = schema::parse_events(&text).unwrap();
        for (t, v) in typed.iter().zip(&log) {
            assert_eq!(&serde_json::to_value(t).unwrap(), v, "seed {seed}");
        }
        set_in_rules += u32::from(
            log[0]["rules"]["tiles"]["set"]
                .as_array()
                .is_some_and(|a| !a.is_empty()),
        );
        colored += u32::from(
            ["5pg\"", "7sv\"", "En\"", "Pr\""]
                .iter()
                .any(|x| text.contains(x)),
        );
        tile_dora += u32::from(text.contains("\"id\":\"tile_dora\""));
        for e in &log {
            for it in e["chips"]["items"].as_array().into_iter().flatten() {
                match it["kind"].as_str().unwrap() {
                    "tile" => {
                        tile_chips += 1;
                        assert!(it["pai"].is_string(), "seed {seed}: {it}");
                    }
                    "tile_mul" => assert!(it["mul"].as_u64().unwrap() >= 2, "seed {seed}: {it}"),
                    "score_digit" => {
                        let (d, c) = (it["digit"].as_u64().unwrap(), it["count"].as_u64().unwrap());
                        assert!(
                            it["score"].is_i64() && d <= 9 && c % d.max(1) == 0,
                            "seed {seed}: {it}"
                        );
                    }
                    _ => assert!(
                        it.get("pai").is_none() && it.get("mul").is_none(),
                        "seed {seed}: {it}"
                    ),
                }
            }
        }
    }
    assert_eq!(set_in_rules, 24);
    assert!(
        colored > 0 && tile_chips > 0 && tile_dora > 0,
        "colored {colored} tile_chips {tile_chips} tile_dora {tile_dora}"
    );
}

#[test]
fn versions_and_rules_must_agree() {
    let set = set_table();
    assert!(check_version("1.0", &set).is_ok());
    for v in ["0.6", "0.9"] {
        let e = check_version(v, &set).unwrap_err();
        assert!(e.0.contains("tiles.set"), "{v}: {e}");
    }
    for r in [
        presets::tenhou_sanma(),
        presets::mjsoul_sanma(),
        presets::fever_sanma(),
        presets::tenhou_yonma(),
    ] {
        let e = check_version("1.0", &r).unwrap_err();
        assert!(e.0.contains("1.0"), "{e}");
        // 今のプリセットの書く版は 0.6・0.9 のまま
        assert!(["0.6", "0.9"].contains(&format_version_for(&r)));
        assert!(check_version(format_version_for(&r), &r).is_ok());
    }
    assert_eq!(format_version_for(&presets::tenhou_sanma()), "0.6");
    assert_eq!(format_version_for(&presets::fever_sanma()), "0.9");
}

#[test]
fn a_v10_log_read_by_a_reader_before_v10_is_refused_with_the_version() {
    // 1.0 の牌譜の版を 0.6 と書き替えた牌譜は、版とルールが合わないので読まない（黙って新しい欄を捨てない）
    let mut log = play(&set_table(), 3);
    log[0]["format_version"] = "0.6".into();
    let e = validate_full(&log).unwrap_err();
    assert!(e.to_string().contains("tiles.set"), "{e}");
}
