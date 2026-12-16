//! 広い卓の番号（ACTION_SPACE §7、FEVER_RULES_PLAN §21 の区切り 1）。
//! 1. 325〜369 と牌 37〜43 の対応の固定・表記の往復・0〜324 は今の表と同じ
//! 2. フィーバーの自己対戦の全部の判断で、どの選択肢にも番号があり、重ならず、マスクの数が合う。45 個のどれが出たか
//! 3. 広い卓かの判定と、番号のないルールを見つけること

use mj_bots::RuleBot;
use mj_core::action::Action;
use mj_core::game::{Game, WallSource};
use mj_core::policy::uniform_choice;
use mj_core::rules::{Rules, presets};
use mj_core::wall::tile_multiset;
use mj_features::wide::*;
use mj_features::{ActionId, NUM_ACTIONS, NUM_TILES, action_to_id, id_to_action, tile_index};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;
use std::collections::{BTreeSet, HashSet};

/// 固定した対応（番号・表記）。牌の番号も同じファイルの後ろに書く（`tile 37\t7mr`）
const FIXTURE: &str = include_str!("../../../fixtures/features/action_ids_wide.txt");

#[test]
fn new_ids_are_frozen_and_roundtrip() {
    let mut text = String::new();
    for i in NUM_ACTIONS..NUM_ACTIONS_WIDE {
        let id = ActionId(i as u16);
        let a = wide_id_to_action(id);
        assert_eq!(wide_action_to_id(&a), Some(id));
        assert_eq!(action_to_id(&a), None, "{a} は今の表にはない");
        let s = a.to_string();
        assert_eq!(s.parse::<Action>().unwrap(), a, "{s}");
        text += &format!("{i}\t{s}\n");
    }
    for i in NUM_TILES..NUM_TILES_WIDE {
        text += &format!("tile {i}\t{}\n", wide_tile_of_index(i));
    }
    // 背番号（D-038）：この対応は変えない。足すときは 370 から後ろ
    assert_eq!(text, FIXTURE.replace("\r\n", "\n"));
}

/// ACTION_SPACE §7 の式（牌の番号 i から）
#[test]
fn ids_follow_the_formulas_of_the_spec() {
    for i in NUM_TILES..NUM_TILES_WIDE {
        let tile = wide_tile_of_index(i);
        assert_eq!(wide_tile_index(tile), i);
        let id = |a: Action| usize::from(wide_action_to_id(&a).unwrap().0);
        assert_eq!(id(Action::Kakan(tile)), 325 + (i - 37));
        for (g, tsumogiri) in [false, true].into_iter().enumerate() {
            assert_eq!(
                id(Action::Reach { tile, tsumogiri }),
                339 + 2 * (i - 37) + g
            );
            assert_eq!(
                id(Action::Dahai { tile, tsumogiri }),
                353 + 2 * (i - 37) + g
            );
        }
    }
}

#[test]
fn the_current_ids_do_not_move() {
    assert_eq!((NUM_ACTIONS, NUM_TILES), (325, 37));
    for i in 0..NUM_ACTIONS as u16 {
        let a = id_to_action(ActionId(i));
        assert_eq!(wide_id_to_action(ActionId(i)), a);
        assert_eq!(wide_action_to_id(&a), Some(ActionId(i)));
    }
    for i in 0..NUM_TILES {
        assert_eq!(wide_tile_index(wide_tile_of_index(i)), i);
    }
    // 今の `tile_index` は、足した牌でも今の幅 37 の中の番号を返すまま（観測が使っている。OBS_V2_PLAN §13 の 1）
    for (t, want) in [
        ("7mr", "7m"),
        ("7pn", "7p"),
        ("7sr", "7s"),
        ("Pp", "P"),
        ("Fm", "3m"),
        ("Bm", "5m"),
    ] {
        assert_eq!(
            tile_index(t.parse().unwrap()),
            tile_index(want.parse().unwrap()),
            "{t}"
        );
    }
    for (t, i) in [("Fm", 2), ("Bm", 5), ("P", 34)] {
        assert_eq!(wide_tile_index(t.parse().unwrap()), i, "{t}");
    }
}

/// `games` 局を回し、出た番号を返す
fn play(rules: &Rules, games: u64, random: bool) -> BTreeSet<u16> {
    let bot = RuleBot::new(rules);
    let mut rng = ChaCha8Rng::seed_from_u64(0xf15b);
    let mut seen = BTreeSet::new();
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        while !g.is_over() {
            let k = g.current_kyoku();
            let mut acts = Vec::new();
            for d in g.decisions() {
                let ids: Vec<u16> = d
                    .choices
                    .iter()
                    .map(|a| {
                        wide_action_to_id(a)
                            .unwrap_or_else(|| panic!("{a} has no id"))
                            .0
                    })
                    .collect();
                let set: HashSet<u16> = ids.iter().copied().collect();
                assert_eq!(set.len(), ids.len(), "duplicate ids in {:?}", d.choices);
                let m = wide_legal_mask(&d.choices);
                assert_eq!(m.len(), NUM_ACTIONS_WIDE);
                assert!(ids.iter().all(|&i| m[usize::from(i)]));
                assert_eq!(m.iter().filter(|&&x| x).count(), ids.len());
                seen.extend(ids);
                let a = if random {
                    uniform_choice(&mut rng, &d.choices)
                } else {
                    bot.choose(k, d)
                };
                acts.push((d.seat, a));
            }
            g.step(&acts).expect("legal");
        }
    }
    seen
}

#[test]
fn every_fever_choice_has_an_id() {
    let full = std::env::var("MJ_FULL").as_deref() == Ok("1");
    let n = if full { 20_000 } else { 120 };
    let rules = presets::fever_sanma();
    assert!(actions_without_id(&rules).is_empty());
    let mut seen = play(&rules, n, true);
    seen.extend(play(&rules, n / 3, false));
    let missing: Vec<String> = (NUM_ACTIONS as u16..NUM_ACTIONS_WIDE as u16)
        .filter(|i| !seen.contains(i))
        .map(|i| wide_id_to_action(ActionId(i)).to_string())
        .collect();
    eprintln!("not seen among 325..370: {missing:?}");
    // 立直・加槓は珍しいので、少ない局数では種類ごとに出たことだけを見る
    for (from, to) in [(332, 339), (353, 367), (367, 370)] {
        assert!((from..to).all(|i| seen.contains(&i)), "{missing:?}");
    }
    // `reach:Pp:tsumogiri` のように、1 枚しかない牌を聴牌でツモって切る立直は、2 万局でも出ないことがある（選択肢には出る）
    if full {
        assert!(missing.len() <= 2, "{missing:?}");
    }
}

#[test]
fn wide_tables_and_widths() {
    for (r, wide) in [
        (presets::tenhou_sanma(), false),
        (presets::mjsoul_sanma(), false),
        (presets::test_yonma(), false),
        (presets::fever_sanma(), true),
    ] {
        assert_eq!(is_wide(&r), wide);
        let want = if wide { (370, 44) } else { (325, 37) };
        assert_eq!((num_actions(&r), num_tiles(&r)), want);
        assert!(actions_without_id(&r).is_empty());
        // 広くない卓の牌は、全部今の 37 に入る
        assert_eq!(
            tile_multiset(&r.tiles)
                .iter()
                .any(|&t| wide_tile_index(t) >= NUM_TILES),
            wide
        );
    }
    // 北以外を抜くだけの卓も広い卓
    let r = presets::with(&presets::tenhou_sanma(), "[kita]\ntiles = ['1m']");
    assert!(is_wide(&r));
    let none = presets::with(
        &presets::tenhou_sanma(),
        "[kita]\nmode = 'none'\ntiles = ['1m']",
    );
    assert!(!is_wide(&none));
}

#[test]
fn rules_with_actions_outside_the_table_are_found() {
    let names = |base: &Rules, o: &str| -> Vec<String> {
        actions_without_id(&presets::with(base, o))
            .iter()
            .map(|a| a.to_string())
            .collect()
    };
    let f = presets::fever_sanma();
    // 赤 7 が 2 枚でふつうの 7 が混ざる
    let v = names(&f, "[tiles.red_sevens]\nm = 3\np = 2\ns = 3");
    assert_eq!(v, ["pon:7pr,7p", "pon:7pn,7p"]);
    // 抜きドラの牌を切れるルール：フィ萬・バ萬の打牌・立直・加槓には番号がない（1m は今の番号）
    let v = names(&f, "[kita]\ndiscardable = true");
    assert!(v.contains(&"dahai:Fm".to_string()) && v.contains(&"reach:Bm:tsumogiri".to_string()));
    assert!(!v.iter().any(|x| x.contains("1m")), "{v:?}");
    // 四麻でチーがあり、赤 7 がある
    let v = names(
        &presets::test_yonma(),
        "[tiles.red_sevens]\nm = 0\np = 1\ns = 0",
    );
    assert!(v.contains(&"chi:6p,7pr".to_string()) && v.contains(&"pon:7pr,7p".to_string()));
}
