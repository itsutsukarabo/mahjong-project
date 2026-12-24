//! 段 F1-2（2026-12-14）：`points.scoring = han_linear` とレーキ（`rake.mode`）の牌譜（LOG_FORMAT §4）。
//! フィーバーのルールの牌譜にだけ `kyoku_end.rake` が載り、`hora.fu` は 0・`hora.limit` は `none` か `yakuman`。
//! 検査（validate_full）・再生（replay_strict）が通り、局ごとに「持ち点 ＋ 供託 ＋ 払ったレーキ ＝ 始めの合計」。
//! 今のルール（天鳳三麻）の牌譜には `rake` を書かない。

use mj_core::action::Action;
use mj_core::game::{Game, WallSource};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_log::replay::replay_strict;
use mj_log::validate_full;
use mj_log::write::{GameMeta, game_log};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;
use serde_json::Value;

/// 天鳳三麻の牌で、点数・レーキ・流し役満だけフィーバーの予定の値（`han_linear` には流し満貫がない）
fn linear() -> Rules {
    presets::with(
        &presets::tenhou_sanma(),
        "[table]\nlength = 'tonpuu'\n[points]\nscoring = 'han_linear'\nron_per_han = 2\ntsumo_each_per_han = 1\none_han_promote_to = 10\n\
         [yaku]\nriichi_only_ron_yakuman = true\n[draws]\nnagashi_value = 'yakuman'\n[rake]\nmode = 'income_tens'\nmin = 1\nunit = 10\nmax = 4",
    )
}

fn play(rules: &Rules, seed: u64) -> Vec<Value> {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut rng = ChaCha8Rng::seed_from_u64(seed);
    let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
    while !g.is_over() {
        let acts: Vec<(u8, Action)> = g
            .decisions()
            .iter()
            .map(|d| {
                let k = g.current_kyoku();
                let hand = k.concealed_counts(d.seat);
                let melds = k.melds(d.seat).len() as u8;
                (
                    d.seat,
                    greedy_choice(&mut rng, &d.choices, &hand, melds, &calc, 30),
                )
            })
            .collect();
        g.step(&acts).unwrap();
    }
    let meta = GameMeta::new(
        format!("f12-{seed}"),
        (0..rules.table.num_players)
            .map(|i| format!("greedy-{i}"))
            .collect(),
        "0.1.0".into(),
        "test".into(),
    );
    let mut salt = |k: u64| format!("{:032x}", k);
    game_log(&g, &meta, &mut salt)
}

#[test]
fn han_linear_logs_have_rake_and_fu_zero() {
    let rules = linear();
    let total = rules.points.starting * 3;
    let (mut horas, mut rake_total, mut yakuman) = (0, 0i64, 0);
    for seed in 1..=8u64 {
        let log = play(&rules, seed);
        validate_full(&log).unwrap_or_else(|e| panic!("seed {seed}: {e:?}"));
        replay_strict(&log).unwrap_or_else(|e| panic!("seed {seed}: {e:?}"));
        // 足したキーは今の動作と違う値なので、牌譜の rules に書く
        let r = &log[0]["rules"];
        assert_eq!(r["points"]["scoring"], "han_linear");
        assert_eq!(r["rake"]["mode"], "income_tens");
        assert_eq!(r["draws"]["nagashi_value"], "yakuman");
        let mut paid = 0i64;
        for e in &log {
            match e["type"].as_str() {
                Some("hora") => {
                    horas += 1;
                    assert_eq!(e["fu"], 0, "seed {seed}");
                    let limit = e["limit"].as_str().unwrap();
                    assert!(limit == "none" || limit == "yakuman", "{limit}");
                    yakuman += usize::from(limit == "yakuman");
                }
                Some("ryukyoku") => {
                    // 流しはこのルールでは役満の名前で書く
                    assert_ne!(e["reason"], "nagashi_mangan", "seed {seed}");
                }
                Some("kyoku_end") => {
                    let rake: Vec<i64> = e["rake"]
                        .as_array()
                        .expect("kyoku_end.rake")
                        .iter()
                        .map(|x| x.as_i64().unwrap())
                        .collect();
                    assert_eq!(rake.len(), 3);
                    assert!(rake.iter().all(|&x| (0..=4).contains(&x)));
                    paid += rake.iter().sum::<i64>();
                    let scores: i64 = e["scores"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|x| x.as_i64().unwrap())
                        .sum();
                    let kyotaku =
                        e["kyotaku"].as_i64().unwrap() * i64::from(rules.points.riichi_deposit);
                    assert_eq!(scores + kyotaku + paid, i64::from(total), "seed {seed}");
                }
                _ => {}
            }
        }
        rake_total += paid;
    }
    eprintln!("f12 log: hora {horas} (yakuman {yakuman}) rake {rake_total}");
    assert!(horas >= 10 && rake_total > 0);
}

#[test]
fn tenhou_logs_have_no_rake() {
    let rules = presets::with(&presets::tenhou_sanma(), "[table]\nlength = 'tonpuu'");
    let log = play(&rules, 1);
    let r = &log[0]["rules"];
    assert!(r.get("rake").is_none() && r["points"].get("scoring").is_none());
    for e in log.iter().filter(|e| e["type"] == "kyoku_end") {
        assert!(e.get("rake").is_none());
    }
}

/// 流し役満の牌譜（段 F1-2 の 4 つ目）：1 局戦、手で組んだ牌山（席2 が么九牌だけをツモ切り。`mj-core/tests/f12_nagashi.rs` と同じ形）。
/// `ryukyoku.reason = "nagashi_yakuman"` が書かれ、検査・再生が通る
#[test]
fn nagashi_yakuman_log_is_checked_and_replayed() {
    use mj_core::scenario::{Scenario, default_action};
    let rules = presets::with(
        &linear(),
        "[table]\nlength = 'single'\n[wall]\ndead_wall = 40",
    );
    let yao = ["1m", "9m", "1p", "9p", "1s", "9s", "E", "S", "W"];
    let simple = [
        "2p", "3p", "4p", "5p", "6p", "7p", "8p", "2s", "3s", "4s", "5s", "6s", "7s", "8s", "2p",
        "3p", "4p", "6p", "7p", "8p",
    ];
    let (mut y, mut s) = (yao.iter(), simple.iter());
    let draws: Vec<&str> = (0..29)
        .map(|i| {
            if i % 3 == 2 {
                *y.next().unwrap()
            } else {
                *s.next().unwrap()
            }
        })
        .collect();
    let wall = Scenario::new(
        rules.clone(),
        &[
            "1m 1m 2p 6p 3s 7s S W F F C N N",
            "9m 9m 1p 4p 8p 2s 6s 9s P P C N N",
            "1m 9m 1p 5p 7p 3s 4s 8s E S P F C",
        ],
    )
    .draws(&draws.join(" "))
    .wall();
    let mut g = Game::new(rules.clone(), WallSource::Manual(vec![wall]));
    while !g.is_over() {
        let acts: Vec<(u8, Action)> = g
            .decisions()
            .iter()
            .map(|d| (d.seat, default_action(&d.choices)))
            .collect();
        g.step(&acts).unwrap();
    }
    let meta = GameMeta::new(
        "f12-nagashi".into(),
        vec!["a".into(), "b".into(), "c".into()],
        "0.1.0".into(),
        "test".into(),
    );
    let mut salt = |k: u64| format!("{:032x}", k);
    let log = game_log(&g, &meta, &mut salt);
    validate_full(&log).unwrap();
    replay_strict(&log).unwrap();
    let r = log
        .iter()
        .find(|e| e["type"] == "ryukyoku")
        .expect("ryukyoku");
    assert_eq!(r["reason"], "nagashi_yakuman");
    // 子の役満のツモ（40 翻 × 1 点を 2 人から）。レーキ：収入 80 点 → 4 点
    assert_eq!(r["deltas"], serde_json::json!([-40, -40, 80]));
    let e = log.iter().find(|e| e["type"] == "kyoku_end").unwrap();
    assert_eq!(e["rake"], serde_json::json!([0, 0, 4]));
}
