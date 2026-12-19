//! 自動の抜き・暗槓の行の形（CURRICULUM_V2 §16 の 2 番、エンジンの側の ④。オーナー 2026-12-18 の分け方）。
//!
//! フィーバー三麻（`presets::fever_sanma`：`fever.auto_kan_kita`・`riichi.auto_win_after_riichi`・`fever.promote_on_kita`）の
//! 自己対戦の牌譜で、自動で起きた抜き・暗槓の行（立直の人の強制の抜き・フィーバーの人の抜き・暗槓）が、手で選んだ時の行と
//! **同じ欄・同じ並び**であることを確かめる。違ってよいのは `kita.fever`（立直の後の抜きでの昇格の印、LOG_FORMAT §4.7）だけ。
//! 欄の並びは、ファイルに書く形（`to_jsonl`）を読み直して見る。牌譜は検査（`validate_full`）と厳しい再生（`replay_strict`）を通す。
//!
//! あわせて、見せた手（`SeatView.hand_open`）が立った後に判断ポイントがないことも確かめる（CURRICULUM_V2 §16 の 5、オーナー 2026-12-20）。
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
use mj_log::view::Replay;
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

/// 自己対戦の結果
struct Played {
    log: Vec<Value>,
    /// 自動で起きた抜き・暗槓の行の (kyoku_idx, event_idx)
    auto: BTreeSet<(usize, usize)>,
    /// 選んで起きた抜き・暗槓の行の数
    chosen_rows: usize,
    /// 判断ポイントがあった所：(kyoku_idx, その時の局の行の数)。卓は `event_idx` ＝ 行の数 − 1 の行を当てた直後
    decisions_at: Vec<(usize, usize)>,
}

/// 抜き・暗槓・立直を多めに選ぶ自己対戦
fn play(seed: u64) -> Played {
    let rules = presets::fever_sanma();
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0xa070);
    let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
    let mut auto = BTreeSet::new();
    let mut decisions_at = Vec::new();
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
        if !g.decisions().is_empty() {
            decisions_at.push((g.kyokus().count() - 1, k.events().len()));
        }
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
    Played {
        log: game_log(&g, &meta, &mut |k| format!("{k:032x}")),
        auto,
        chosen_rows,
        decisions_at,
    }
}

#[test]
fn automatic_kita_and_ankan_rows_have_the_same_fields_as_chosen_ones() {
    // (行の種類, 自動か) → 欄の並び（`fever` を除く）ごとの行の数
    let mut shapes: BTreeMap<(String, bool), BTreeMap<Vec<String>, usize>> = BTreeMap::new();
    let (mut fever_marks, mut chosen_total) = (0, 0);
    for seed in 0..games(500) {
        let Played {
            log,
            auto,
            chosen_rows,
            ..
        } = play(seed);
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

/// 見せた手（`SeatView.hand_open`、牌譜 v0.9。フィーバーの人が和了して局が続いた後、和了した人の手が全員に見える）が立った後は、
/// 局の終わりまでだれにも判断ポイントがない（フィーバーの間は、ほかの席はツモ切りだけで、フィーバーの人の動きは全部自動）。
/// だから、フィーバーのモデルの観測には見せた手を入れていない（CURRICULUM_V2 §16 の 5、オーナー 2026-12-20：観測には足さない）。
///
/// **このテストが落ちたら**：見せた手が見える場面で、だれかが判断するようになった（ルールのキーや自動の動きが変わった）。
/// 「人と AI は同じ情報を見る」原則のため、見せた手を観測に入れる形を作る時が来た。エンジンの `Kyoku::seat_view` の `seen`
/// （見えない枚数、`analysis.rs`）は今は見せた手を数えていない。`SeatView` に見せた手の種類ごとの枚数を足して `seen` に入れ、
/// 観測（`mj-features`）も同じものを読む形を、オーナーと学習に報告してから作る
#[test]
fn no_one_decides_after_a_hand_is_opened() {
    let (mut checked, mut opened_rows) = (0usize, 0usize);
    for seed in 0..games(300) {
        let p = play(seed);
        let replay = Replay::from_jsonl(&to_jsonl(&p.log)).expect("replay");
        let mut states = BTreeMap::new();
        for &(ki, len) in &p.decisions_at {
            let st = states
                .entry(ki)
                .or_insert_with(|| replay.kyoku_states(ki as i32).expect("states"));
            let at = &st[len - 1];
            for (s, seat) in at.seats.iter().enumerate() {
                assert_ne!(
                    seat.hand_open,
                    Some(true),
                    "seed {seed} kyoku {ki} event {}: 席 {s} が手を見せた後に判断ポイントがある",
                    len - 1
                );
            }
            checked += 1;
        }
        // 見せた手が実際に立った行の数（この確かめが空振りでないこと）
        let kyokus: BTreeSet<i64> = p
            .log
            .iter()
            .filter_map(|e| e["kyoku_idx"].as_i64())
            .filter(|&k| k >= 0)
            .collect();
        for ki in kyokus {
            let st = replay.kyoku_states(ki as i32).expect("states");
            opened_rows += st
                .iter()
                .filter(|t| t.seats.iter().any(|s| s.hand_open == Some(true)))
                .count();
        }
    }
    eprintln!("decisions checked {checked}, rows with an open hand {opened_rows}");
    assert!(checked > 0 && opened_rows > 0, "見せた手の行がない");
}
