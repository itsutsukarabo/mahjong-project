//! 牌の設定の卓の打ち比べ（Q-フィーバー-30 の答えの 1、オーナー 2027-01-02 14:10）。
//!
//! 種から乱数で牌の設定 `tiles.set` の卓を作り（三麻・四麻、色の牌・効果 1〜8・北抜き・新しいアリス・自動ツモ・萬子を全部入れた三麻など）、
//! `validate` を通る物だけを RuleBot 同士で打つ。確かめること：
//! - 止まらない（判断の数の上限）・panic しない
//! - 牌譜が検査（`validate_full`）と厳しい再生（`replay_strict`）を通る
//! - 局ごとに持ち点 ＋ 供託 ＋ 払ったレーキ ＝ 始めの合計、祝儀の差の合計が 0
//! - ツモ和了が選べる時、その卓のシャンテン数の表（`ShantenCalc::for_rules`）で手が和了の形（-1）
//!
//! 落ちた時は、卓の種・牌山の種・卓の中身（TOML）を出す。`MJ_SET_FUZZ_TABLE=<卓の種>` でその卓だけを回せる。
//! ふだんは卓 24 個（1 局戦が主。東風・半荘も少し）、`MJ_FULL=1`（nightly の mj-full）で卓 1,200 個（DEV_SETUP §6.2.8）。

use mj_bots::RuleBot;
use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::rules::{
    GameLength, KitaMode, NewAlice, RakeMode, Rules, RulesError, TileColor, TileSetRow, presets,
    tile_set_rows_of,
};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{Tile, TileKind};
use mj_log::replay::replay_strict;
use mj_log::validate_full;
use mj_log::write::{GameMeta, game_log};
use rand_chacha::ChaCha8Rng;
use rand_core::{RngCore, SeedableRng};
use serde_json::Value;
use std::collections::BTreeMap;
use std::panic::{AssertUnwindSafe, catch_unwind};

/// 卓の数（`MJ_FULL=1` で 50 倍）
fn tables() -> u64 {
    if std::env::var("MJ_FULL").is_ok_and(|v| v == "1") {
        1200
    } else {
        24
    }
}

fn below(rng: &mut ChaCha8Rng, n: u32) -> u32 {
    rng.next_u32() % n
}

fn chance(rng: &mut ChaCha8Rng, percent: u32) -> bool {
    below(rng, 100) < percent
}

fn kind_name(i: usize) -> String {
    TileKind::new(i as u8).expect("kind").to_string()
}

/// 乱数の卓（validate を通るかは見ない）
fn random_table(seed: u64) -> Rules {
    let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0x5e7_f022);
    let base = match below(&mut rng, 4) {
        0 => presets::tenhou_sanma(),
        1 => presets::mjsoul_sanma(),
        2 => presets::tenhou_yonma(),
        _ => presets::test_yonma(),
    };
    let mut r = tile_set_rows_of(&base).rules;
    let sanma = r.table.num_players == 3;
    r.table.length = match below(&mut rng, 20) {
        0 => GameLength::Hanchan,
        1 | 2 => GameLength::Tonpuu,
        _ => GameLength::Single,
    };
    // 種類ごとの黒の枚数（今の行から）
    let mut plain = [0u8; 34];
    for row in &r.tiles.set {
        if row.color == TileColor::Plain {
            plain[row.kind().expect("kind").index()] = row.count;
        }
    }
    let mut colored: Vec<TileSetRow> = r
        .tiles
        .set
        .iter()
        .filter(|x| x.color != TileColor::Plain)
        .cloned()
        .collect();
    // 三麻：萬子の 2m〜8m を入れる（Q-フィーバー-27 の答え b）
    if sanma && chance(&mut rng, 40) {
        for c in plain.iter_mut().take(8).skip(1) {
            *c = 1 + below(&mut rng, 4) as u8;
        }
    }
    // 黒の枚数を少し動かす（0 枚の種類・5〜8 枚の種類も）
    for c in plain.iter_mut() {
        if *c > 0 && chance(&mut rng, 15) {
            *c = below(&mut rng, 9) as u8;
        }
    }
    // 色の牌
    let colors = [
        TileColor::Red,
        TileColor::Silver,
        TileColor::Gold,
        TileColor::Rainbow,
        TileColor::Pocchi,
        TileColor::Fi,
        TileColor::Ba,
    ];
    for _ in 0..below(&mut rng, 13) {
        let k = below(&mut rng, 34) as usize;
        let color = colors[below(&mut rng, colors.len() as u32) as usize];
        let kind = TileKind::new(k as u8).expect("kind");
        if Tile::colored(kind, color.variant()).is_none()
            || colored
                .iter()
                .any(|x| x.tile == kind_name(k) && x.color == color)
        {
            continue;
        }
        let count = 1 + below(&mut rng, 3) as u8;
        // 黒から回す（なければ足す）
        plain[k] = plain[k].saturating_sub(count);
        let mut effects = Vec::new();
        for (id, max) in [(1u16, 3u32), (2, 3), (3, 3), (6, 0), (7, 0), (8, 0)] {
            if chance(&mut rng, 25) {
                effects.push((
                    id,
                    if max == 0 {
                        0
                    } else {
                        1 + below(&mut rng, max)
                    },
                ));
            }
        }
        if chance(&mut rng, 25) {
            let id = if chance(&mut rng, 50) { 4 } else { 5 };
            effects.push((id, below(&mut rng, 3)));
        }
        effects.sort();
        colored.push(TileSetRow {
            tile: kind_name(k),
            color,
            count,
            effects,
        });
    }
    let mut set: Vec<TileSetRow> = (0..34)
        .filter(|&k| plain[k] > 0)
        .map(|k| TileSetRow {
            tile: kind_name(k),
            color: TileColor::Plain,
            count: plain[k],
            effects: Vec::new(),
        })
        .collect();
    set.extend(colored);
    // 黒の北に抜きの効果を付ける（北抜きの卓）
    if chance(&mut rng, 20)
        && let Some(n) = set
            .iter_mut()
            .find(|x| x.tile == "N" && x.color == TileColor::Plain)
        && !n.effects.iter().any(|e| e.0 == 4 || e.0 == 5)
    {
        n.effects.push((4, 1));
    }
    let nuki = set
        .iter()
        .any(|x| x.effects.iter().any(|e| e.0 == 4 || e.0 == 5));
    r.kita.mode = if nuki {
        KitaMode::Nukidora
    } else {
        KitaMode::None
    };
    r.tiles.set = set;
    // 新しいアリス
    if chance(&mut rng, 40) {
        let pick = |rng: &mut ChaCha8Rng| match below(rng, 3) {
            0 => NewAlice::None,
            1 => NewAlice::Tulip,
            _ => NewAlice::Alice,
        };
        r.alice.on_riichi = pick(&mut rng);
        r.alice.on_closed = pick(&mut rng);
        r.alice.on_open = pick(&mut rng);
        r.alice.hit_chips = 1 + below(&mut rng, 3) as u8;
    }
    r.chips.enabled = chance(&mut rng, 70);
    r
}

fn to_toml(r: &Rules) -> String {
    toml::to_string(r).unwrap_or_else(|e| format!("(toml: {e}) {r:?}"))
}

#[derive(Default)]
struct Counts {
    kyoku: usize,
    hora: usize,
    auto_tsumo: usize,
    kita: usize,
    alice_hit: usize,
    tile_chips: usize,
}

/// 1 対局を打ち、牌譜を確かめる。落ちたら理由の文
fn play_and_check(rules: &Rules, wall_seed: u64, counts: &mut Counts) -> Result<(), String> {
    let bot = RuleBot::new(rules);
    let calc = ShantenCalc::for_rules(rules);
    let mut g = Game::new(rules.clone(), WallSource::Seed(wall_seed));
    let mut steps = 0;
    while !g.is_over() {
        let k = g.current_kyoku();
        let mut acts = Vec::new();
        for d in g.decisions() {
            if d.choices.contains(&Action::Tsumo) {
                let hand = k.concealed_counts(d.seat);
                let melds = k.melds(d.seat).len() as u8;
                let s = calc.shanten(&hand, melds);
                if s != -1 {
                    return Err(format!(
                        "tsumo is offered but for_rules shanten is {s} (seat {}, hand {hand:?}, melds {melds})",
                        d.seat
                    ));
                }
            }
            let a = bot.choose(k, d);
            if !d.choices.contains(&a) {
                return Err(format!("RuleBot chose {a} not in {:?}", d.choices));
            }
            acts.push((d.seat, a));
        }
        g.step(&acts).map_err(|e| format!("step: {e:?}"))?;
        steps += 1;
        if steps >= 100_000 {
            return Err("game does not terminate".into());
        }
    }
    // 点と祝儀（selfplay.rs の check_kyoku_points と同じ式）
    let n = i32::from(rules.table.num_players);
    let total = rules.points.starting * n;
    let mut rake_paid = 0;
    for ev in g.kyokus() {
        counts.kyoku += 1;
        for e in ev {
            match e {
                Event::Hora(_) => counts.hora += 1,
                Event::KyokuEnd(end) => {
                    if end.rake.is_some() != (rules.rake.mode != RakeMode::None) {
                        return Err("rake is written iff the rule has rake".into());
                    }
                    rake_paid += end.rake.iter().flatten().sum::<i32>();
                    let now = end.scores.iter().sum::<i32>()
                        + end.kyotaku as i32 * rules.points.riichi_deposit;
                    if now + rake_paid != total {
                        return Err(format!(
                            "points: {now} + rake {rake_paid} != {total} ({:?})",
                            end.scores
                        ));
                    }
                    let chips: i32 = end.chip_deltas.iter().sum();
                    if chips != 0 {
                        return Err(format!("chip deltas sum to {chips}"));
                    }
                    for c in &end.chip_items {
                        counts.alice_hit += usize::from(c.kind == "alice_hit");
                        counts.tile_chips += usize::from(c.kind == "tile");
                    }
                }
                _ => {}
            }
        }
    }
    let meta = GameMeta::new(
        format!("set-fuzz-{wall_seed}"),
        (0..rules.table.num_players)
            .map(|i| format!("rulebot-{i}"))
            .collect(),
        "0.1.0".into(),
        "test".into(),
    );
    let mut salt = |k: u64| format!("{:032x}", k);
    let log: Vec<Value> = game_log(&g, &meta, &mut salt);
    counts.kita += log.iter().filter(|e| e["type"] == "kita").count();
    counts.auto_tsumo += log
        .iter()
        .filter(|e| e["type"] == "hora" && !e["drawn"].is_null())
        .count();
    validate_full(&log).map_err(|e| format!("validate_full: {e:?}"))?;
    replay_strict(&log).map_err(|e| format!("replay_strict: {e:?}"))?;
    Ok(())
}

#[test]
fn random_tile_set_tables_play_through_and_replay() {
    let only: Option<u64> = std::env::var("MJ_SET_FUZZ_TABLE")
        .ok()
        .map(|v| v.parse().expect("MJ_SET_FUZZ_TABLE is a number"));
    let seeds: Vec<u64> = match only {
        Some(s) => vec![s],
        None => (0..tables()).collect(),
    };
    let (mut tried, mut played) = (0usize, 0usize);
    let mut refused: BTreeMap<String, usize> = BTreeMap::new();
    let mut counts = Counts::default();
    let (mut sanma, mut manzu_all, mut nuki, mut alice, mut auto) = (0, 0, 0, 0, 0);
    let mut failures = Vec::new();
    for seed in seeds {
        // validate を通る卓が出るまで、同じ卓の種から作り直す（種 × 1000 ＋ 回）
        let mut found = None;
        for j in 0..50u64 {
            tried += 1;
            let r = random_table(seed * 1000 + j);
            match r.validate() {
                Ok(()) => {
                    found = Some((seed * 1000 + j, r));
                    break;
                }
                Err(RulesError::Invalid(es)) => {
                    for e in es {
                        *refused.entry(e.message).or_default() += 1;
                    }
                }
                Err(e) => *refused.entry(e.to_string()).or_default() += 1,
            }
        }
        let Some((table_seed, rules)) = found else {
            continue;
        };
        played += 1;
        let has = |id: u16| {
            rules
                .tiles
                .set
                .iter()
                .any(|x| x.effects.iter().any(|e| e.0 == id))
        };
        sanma += usize::from(rules.table.num_players == 3);
        manzu_all += usize::from(
            rules.table.num_players == 3
                && rules
                    .tiles
                    .set
                    .iter()
                    .any(|x| x.tile == "5m" && x.color == TileColor::Plain),
        );
        nuki += usize::from(rules.kita.mode == KitaMode::Nukidora);
        alice += usize::from(rules.alice.new_alice());
        auto += usize::from(has(6));
        for wall_seed in 0..2u64 {
            let out = catch_unwind(AssertUnwindSafe(|| {
                play_and_check(&rules, wall_seed, &mut counts)
            }));
            let why = match out {
                Ok(Ok(())) => continue,
                Ok(Err(e)) => e,
                Err(p) => format!(
                    "panic: {}",
                    p.downcast_ref::<String>()
                        .cloned()
                        .or_else(|| p.downcast_ref::<&str>().map(|s| s.to_string()))
                        .unwrap_or_default()
                ),
            };
            failures.push(format!(
                "table seed {table_seed} (MJ_SET_FUZZ_TABLE={seed}), wall seed {wall_seed}: {why}\n{}",
                to_toml(&rules)
            ));
        }
    }
    eprintln!(
        "set fuzz: tables {played} (tried {tried}; sanma {sanma}, all manzu {manzu_all}, nuki {nuki}, new alice {alice}, auto tsumo {auto}), \
         kyoku {}, hora {}, auto tsumo wins {}, kita {}, alice_hit {}, tile chips {}",
        counts.kyoku,
        counts.hora,
        counts.auto_tsumo,
        counts.kita,
        counts.alice_hit,
        counts.tile_chips
    );
    let mut top: Vec<_> = refused.into_iter().collect();
    top.sort_by_key(|x| std::cmp::Reverse(x.1));
    for (m, c) in top.iter().take(8) {
        eprintln!("  refused {c}: {m}");
    }
    assert!(
        failures.is_empty(),
        "{} failures:\n{}",
        failures.len(),
        failures.join("\n\n")
    );
    if only.is_none() {
        // 卓の半分より多くが validate を通り、三麻・四麻の両方を打ったこと（作り方が壊れて確かめが空にならないように）
        assert!(played * 2 > seeds_len(), "played {played}");
        assert!(sanma > 0 && played > sanma, "sanma {sanma} / {played}");
        assert!(counts.hora > 0, "no hora");
    }
}

fn seeds_len() -> usize {
    tables() as usize
}
