//! 自動の抜き・暗槓の行の形（CURRICULUM_V2 §16 の 2 番、エンジンの側の ④。オーナー 2026-12-18 の分け方）。
//!
//! フィーバー三麻（`presets::fever_sanma`：`fever.auto_kan_kita`・`riichi.auto_win_after_riichi`・`fever.promote_on_kita`）の
//! 自己対戦の牌譜で、自動で起きた抜き・暗槓の行（立直の人の強制の抜き・フィーバーの人の抜き・暗槓）が、手で選んだ時の行と
//! **同じ欄・同じ並び**であることを確かめる。違ってよいのは `kita.fever`（立直の後の抜きでの昇格の印、LOG_FORMAT §4.7）だけ。
//! 欄の並びは、ファイルに書く形（`to_jsonl`）を読み直して見る。牌譜は検査（`validate_full`）と厳しい再生（`replay_strict`）を通す。
//!
//! 「自動」は、`step` に渡していないのに起きた抜き・暗槓。エンジンの行と牌譜の行は `kyoku_idx`・`event_idx` で突き合わせ、
//! 席・種類が同じことも確かめる

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::policy::greedy_choice;
use mj_core::rules::presets;
use mj_core::shanten::ShantenCalc;
use mj_core::wall::uniform_below;
use mj_log::replay::replay_strict;
use mj_log::write::{GameMeta, game_log};
use mj_log::{to_jsonl, validate_full};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

/// 行の種類（抜き・暗槓）
fn kind_of_action(a: &Action) -> Option<&'static str> {
    match a {
        Action::Kita
        | Action::KitaTile(_)
        | Action::KitaFrom { .. }
        | Action::KitaTileFrom { .. } => Some("kita"),
        Action::Ankan(_) => Some("ankan"),
        _ => None,
    }
}

fn kind_of_event(e: &Event) -> Option<(u8, &'static str)> {
    match e {
        Event::Kita { actor, .. } => Some((*actor, "kita")),
        Event::Ankan { actor, .. } => Some((*actor, "ankan")),
        _ => None,
    }
}

/// 対局の数（`MJ_FULL=1` で 20 倍。DEV_SETUP §6.2.8）
fn games(n: u64) -> u64 {
    if std::env::var("MJ_FULL").is_ok_and(|v| v == "1") {
        n * 20
    } else {
        n
    }
}

/// 抜き・暗槓・立直を多めに選ぶ自己対戦。返すのは牌譜と、自動で起きた抜き・暗槓の行の (kyoku_idx, event_idx)
fn play(seed: u64) -> (Vec<Value>, BTreeSet<(usize, usize)>, usize) {
    let rules = presets::fever_sanma();
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0xa070);
    let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
    let mut auto = BTreeSet::new();
    let mut chosen_rows = 0;
    let (mut ki, mut ei) = (0usize, 0usize);
    let mut chosen: Vec<(u8, &'static str)> = Vec::new();
    loop {
        for (i, ev) in g.kyokus().enumerate().skip(ki) {
            let from = if i == ki { ei } else { 0 };
            for (j, e) in ev.iter().enumerate().skip(from) {
                if let Some(x) = kind_of_event(e) {
                    if let Some(p) = chosen.iter().position(|&y| y == x) {
                        chosen.swap_remove(p);
                        chosen_rows += 1;
                    } else {
                        auto.insert((i, j));
                    }
                }
            }
            ki = i;
            ei = ev.len();
        }
        assert!(
            chosen.is_empty(),
            "seed {seed}: 選んだのに行がない {chosen:?}"
        );
        if g.is_over() {
            break;
        }
        let k = g.current_kyoku();
        let mut acts = Vec::new();
        for d in g.decisions() {
            let special: Vec<Action> = d
                .choices
                .iter()
                .copied()
                .filter(|a| {
                    kind_of_action(a).is_some()
                        || matches!(a, Action::Reach { .. } | Action::Tsumo | Action::Ron)
                })
                .collect();
            let a = if !special.is_empty() && uniform_below(&mut rng, 4) != 0 {
                special[uniform_below(&mut rng, special.len() as u32) as usize]
            } else {
                let melds = k.melds(d.seat).len() as u8;
                let hand = k.concealed_counts(d.seat);
                greedy_choice(&mut rng, &d.choices, &hand, melds, &calc, 30)
            };
            if let Some(kind) = kind_of_action(&a) {
                chosen.push((d.seat, kind));
            }
            acts.push((d.seat, a));
        }
        g.step(&acts).expect("legal step");
    }
    let meta = GameMeta::new(
        format!("f18-auto-{seed}"),
        (0..3).map(|i| format!("p{i}")).collect(),
        "0.1.0".into(),
        "test".into(),
    );
    (
        game_log(&g, &meta, &mut |k| format!("{k:032x}")),
        auto,
        chosen_rows,
    )
}

#[test]
fn automatic_kita_and_ankan_rows_have_the_same_fields_as_chosen_ones() {
    // (行の種類, 自動か) → 欄の並び（`fever` を除く）ごとの行の数
    let mut shapes: BTreeMap<(String, bool), BTreeMap<Vec<String>, usize>> = BTreeMap::new();
    let (mut fever_marks, mut chosen_total) = (0, 0);
    for seed in 0..games(500) {
        let (log, auto, chosen_rows) = play(seed);
        chosen_total += chosen_rows;
        validate_full(&log).unwrap_or_else(|e| panic!("seed {seed}: {e:?}"));
        replay_strict(&log).unwrap_or_else(|e| panic!("seed {seed}: {e:?}"));
        // ファイルに書く形を読み直す（欄の並びはこの形で比べる）
        let text = to_jsonl(&log);
        let mut found = BTreeSet::new();
        for line in text.lines() {
            let row: Value = serde_json::from_str(line).expect("json");
            let ty = row["type"].as_str().unwrap_or_default().to_string();
            if ty != "kita" && ty != "ankan" {
                continue;
            }
            let at = (
                row["kyoku_idx"].as_u64().expect("kyoku_idx") as usize,
                row["event_idx"].as_u64().expect("event_idx") as usize,
            );
            let is_auto = auto.contains(&at);
            if is_auto {
                found.insert(at);
            }
            let keys: Vec<String> = row
                .as_object()
                .expect("object")
                .keys()
                .filter(|k| *k != "fever")
                .cloned()
                .collect();
            if row.get("fever").is_some() {
                assert_eq!(ty, "kita", "seed {seed} {at:?}: fever の欄は抜きの行だけ");
                fever_marks += 1;
            }
            *shapes
                .entry((ty, is_auto))
                .or_default()
                .entry(keys)
                .or_default() += 1;
        }
        assert_eq!(found, auto, "seed {seed}: 自動の行が牌譜にない");
    }
    eprintln!("chosen rows {chosen_total}, kita.fever {fever_marks}");
    for ((ty, is_auto), m) in &shapes {
        eprintln!("{ty} auto={is_auto}: {m:?}");
    }
    for ty in ["kita", "ankan"] {
        let chosen = &shapes[&(ty.to_string(), false)];
        let auto = shapes
            .get(&(ty.to_string(), true))
            .unwrap_or_else(|| panic!("自動の {ty} の行がない"));
        // どちらも欄の並びは 1 通りで、同じ
        assert_eq!(chosen.len(), 1, "{ty}: 選んだ行の形 {chosen:?}");
        assert_eq!(
            chosen.keys().collect::<Vec<_>>(),
            auto.keys().collect::<Vec<_>>(),
            "{ty}: 自動の行の形が違う"
        );
    }
    assert!(fever_marks > 0, "kita.fever の付いた行がない");
}
