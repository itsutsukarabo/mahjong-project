//! 段 2 の T4e-i（Q29 の答え、オーナー 2027-01-01 11:40 に「Q29 のとおりに作ってよい」）：牌の設定の卓で抜ける牌が 2 つ以上ある時、
//! RuleBot は効果 4・5 の数の合計が大きい方から抜く。同じなら選択肢の並び（牌の順）で先の牌。今の 8 つのプリセットの打ち方が
//! 変わらないことは、D-147 の牌譜のテスト（mj-log の golden_games.rs など）が見る（`KitaPai` は今の形の卓には出ない）。

use mj_bots::RuleBot;
use mj_core::action::Action;
use mj_core::rules::{Rules, TileColor, TileSetRow, presets, tile_set_rows_of};
use mj_core::scenario::Scenario;

/// 北を黒 2 枚・銀 1 枚（効果 4 を `silver`）・金 1 枚（効果 4 を `gold`）にした天鳳三麻の牌の設定の卓
fn rules(silver: u32, gold: u32) -> Rules {
    let mut r = tile_set_rows_of(&presets::tenhou_sanma()).rules;
    r.tiles.set.retain(|x| x.tile != "N");
    for (color, count, fx) in [
        (TileColor::Plain, 2, vec![]),
        (TileColor::Silver, 1, vec![(4, silver)]),
        (TileColor::Gold, 1, vec![(4, gold)]),
    ] {
        r.tiles.set.push(TileSetRow {
            tile: "N".into(),
            color,
            count,
            effects: fx,
        });
    }
    r
}

fn pick(silver: u32, gold: u32) -> Action {
    let r = rules(silver, gold);
    let k = Scenario::new(
        r.clone(),
        &[
            "1m 9m 1p 2p 3p 4s 5s 6s E S W Nv Ng",
            "1m 9m 4p 5p 6p 7s 8s 9s E S W P F",
            "1m 9m 7p 8p 9p 1s 2s 3s E S W P F",
        ],
    )
    .draws("C")
    .kyoku();
    let d = k
        .decisions()
        .iter()
        .find(|d| d.seat == 0)
        .expect("seat 0")
        .clone();
    let pulls: Vec<String> = d
        .choices
        .iter()
        .filter(|a| matches!(a, Action::KitaPai(_)))
        .map(ToString::to_string)
        .collect();
    assert_eq!(pulls, ["kita:Nv", "kita:Ng"], "銀が並びで先");
    RuleBot::new(&r).choose(&k, &d)
}

#[test]
fn rulebot_pulls_the_tile_with_more_nuki_han_first_and_the_first_one_on_a_tie() {
    assert_eq!(pick(1, 2).to_string(), "kita:Ng", "金の方が多い");
    assert_eq!(pick(3, 2).to_string(), "kita:Nv", "銀の方が多い");
    assert_eq!(pick(2, 2).to_string(), "kita:Nv", "同じなら並びで先");
}
