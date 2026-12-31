//! 牌譜 v0.9・v0.8・v0.7（LOG_FORMAT §3・§3.1・§4.7・§5、F1-5a の区切り 3、オーナー 2026-12-16）。
//! フィーバーの対局を 書く → 検査 → 厳しい再生 → 席視点版・公開版 → 卓 と通し、欄の中身を牌譜のイベントだけから確かめる。
//! 天鳳三麻・雀魂三麻の牌譜は 0.6 のままで、フィーバーの欄・表記が出ない（1 バイトも変わらないことは `golden_games.rs`）。

use mj_core::action::Action;
use mj_core::game::{Game, WallSource};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_core::wall::{WallSpec, generate_wall};
use mj_log::replay::replay_strict;
use mj_log::tsumogiri::{Derived, derive};
use mj_log::view::Replay;
use mj_log::write::{GameMeta, game_log};
use mj_log::{Viewer, redact, schema, to_jsonl, validate_full};
use rand_chacha::ChaCha8Rng;
use rand_core::{RngCore, SeedableRng};
use serde_json::{Value, json};

/// 抜き・槓を選べるときは `eager` の割合（%）で選び、ほかは greedy。人の抜き（手牌の牌か、ツモった牌か）も混ぜる
fn play(rules: &Rules, seed: u64, eager: u32) -> Vec<Value> {
    play_on(
        rules,
        WallSource::Seed(seed),
        seed,
        eager,
        format!("f15-{seed}"),
    )
}

/// `seed` は打ち方の乱数の種
fn play_on(rules: &Rules, walls: WallSource, seed: u64, eager: u32, id: String) -> Vec<Value> {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut rng = ChaCha8Rng::seed_from_u64(seed);
    let mut g = Game::new(rules.clone(), walls);
    while !g.is_over() {
        let k = g.current_kyoku();
        let acts: Vec<(u8, Action)> = g
            .decisions()
            .iter()
            .map(|d| {
                let win = d
                    .choices
                    .iter()
                    .any(|a| matches!(a, Action::Ron | Action::Tsumo));
                let human = k.human_choices(d.seat);
                let pulls: Vec<Action> = human
                    .into_iter()
                    .filter(|a| {
                        matches!(
                            a,
                            Action::KitaFrom { .. }
                                | Action::KitaTileFrom { .. }
                                | Action::Ankan(_)
                        )
                    })
                    .collect();
                if !win && !pulls.is_empty() && rng.next_u32() % 100 < eager {
                    return (d.seat, pulls[rng.next_u32() as usize % pulls.len()]);
                }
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
        id,
        (0..3).map(|i| format!("p{i}")).collect(),
        "0.1.0".into(),
        "test".into(),
    );
    game_log(&g, &meta, &mut |k| format!("{k:032x}"))
}

fn ints(v: &Value) -> Vec<i64> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|x| x.as_i64().unwrap())
        .collect()
}

/// フィーバーになる立直の宣言牌がロンされる局（0〜1499 で測った）
const RONNED: u64 = 928;

#[derive(Default, Debug)]
struct Seen {
    fever: u32,
    double: u32,
    tsumo_on: u32,
    ron_on: u32,
    ended: u32,
    drawn: u32,
    steps: u32,
    fall: u32,
    paid_bonus: u32,
    zero_bonus: u32,
    fi_ba: u32,
    rainbow: u32,
    pulled_drawn: u32,
    pulled_hand: u32,
    pulled_either: u32,
    declared: u32,
    plain_reach: u32,
    ronned: u32,
    sticks_without_points: u32,
}

#[test]
fn fever_logs_are_v09_and_replay_strictly() {
    let rules = presets::fever_sanma();
    let mut seen = Seen::default();
    // 175 はダブルフィーバーの局、98 はテンパイ賞の動いた局（0〜1499 で測った）
    for seed in (0..60).chain([98, 175, RONNED]) {
        let log = play(&rules, seed, 80);
        assert_eq!(log[0]["format_version"], "0.9");
        validate_full(&log).unwrap_or_else(|e| panic!("seed {seed}: {e}"));
        replay_strict(&log).unwrap_or_else(|e| panic!("seed {seed}: {e}"));
        let text = to_jsonl(&log);
        // 古い表記が 1 つも出ない（ルールの値も）
        for old in ["\"3m\"", "\"5m\"", "mR\"", "pR\"", "sR\""] {
            assert!(!text.contains(old), "seed {seed}: {old}");
        }
        seen.fi_ba += u32::from(text.contains("\"pai\":\"Fm\"") && text.contains("\"pai\":\"Bm\""));
        seen.rainbow += u32::from(text.contains("7pn\""));
        // 型を通しても 1 バイトも同じ（型にない欄・順番の違いがない）
        let typed = schema::parse_events(&text).unwrap();
        for (t, v) in typed.iter().zip(&log) {
            assert_eq!(&serde_json::to_value(t).unwrap(), v, "seed {seed}");
        }
        check_fields(&log, seed, &mut seen);
        check_views(&log, seed);
        check_drawn(&log, &format!("seed {seed}"), &mut seen);
        check_points(&log, seed, &mut seen);
    }
    eprintln!("{seen:?}");
    let s = &seen;
    for n in [
        s.fever,
        s.double,
        s.tsumo_on,
        s.ron_on,
        s.ended,
        s.drawn,
        s.steps,
        s.fall,
        s.paid_bonus,
        s.zero_bonus,
        s.fi_ba,
        s.rainbow,
        s.pulled_drawn,
        s.pulled_hand,
        s.pulled_either,
        s.declared,
        s.plain_reach,
        s.ronned,
        s.sticks_without_points,
    ] {
        assert!(n > 0, "{s:?}");
    }
}

/// 抜き（1m・フィ萬・バ萬）・槓の `tsumogiri` の欄が、手牌とツモの並びから決まる値と合う（牌譜再生が照らし合わせる値）
fn check_drawn(log: &[Value], at: &str, seen: &mut Seen) {
    let used = derive(log).unwrap();
    let lines = log
        .iter()
        .filter(|e| matches!(e["type"].as_str(), Some("kita" | "ankan" | "kakan")));
    assert_eq!(used.len(), lines.count(), "{at}");
    for (i, d) in used {
        let e = &log[i];
        let v = e["tsumogiri"].as_bool().unwrap();
        let kita = e["type"] == "kita";
        match d {
            Derived::Known(b) => {
                assert_eq!(v, b, "{at}: {e}");
                seen.pulled_drawn += u32::from(kita && v);
                seen.pulled_hand += u32::from(kita && !v);
            }
            // 同じ種類をツモった牌と手牌の両方に持っていたときだけ
            Derived::Ambiguous => {
                assert!(kita, "{at}: {e}");
                seen.pulled_either += 1;
            }
            Derived::Hidden => assert_ne!(log[0]["visibility"], "full", "{at}: {e}"),
        }
    }
}

/// 見本の牌譜（全情報版・席 1 の視点版・公開版）が、最後まで再生でき、抜きの欄も食い違わない
#[test]
fn the_sample_logs_play_to_the_end() {
    for name in ["fever_full", "fever_seat1", "fever_public"] {
        let path = format!(
            "{}/../../docs/spec/samples/{name}.jsonl",
            env!("CARGO_MANIFEST_DIR")
        );
        let text = std::fs::read_to_string(&path).unwrap();
        let log: Vec<Value> = text
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        let mut seen = Seen::default();
        check_drawn(&log, name, &mut seen);
        if name == "fever_full" {
            assert!(seen.pulled_drawn > 0 && seen.pulled_hand > 0, "{seen:?}");
        }
        let replay = Replay::from_jsonl(&text).unwrap();
        let states = replay.kyoku_states(0).unwrap();
        let end = log.iter().filter(|e| e["kyoku_idx"] == 0).count();
        assert_eq!(states.len(), end, "{name}");
        assert_eq!(states.last().unwrap().event_type, "kyoku_end", "{name}");
    }
}

fn check_fields(log: &[Value], seed: u64, seen: &mut Seen) {
    // この局のフィーバーの席と、その人の和了の数
    let mut fever: Option<(u64, u32)> = None;
    for (i, e) in log.iter().enumerate() {
        let at = format!("seed {seed} line {i}");
        let next = log.get(i + 1).map(|n| n["type"].as_str().unwrap());
        match e["type"].as_str().unwrap() {
            "kyoku_start" => fever = None,
            "reach" => {
                // 宣言の行の印は、通れば発動の印と同じ。ロンされたら発動の印はどこにもなく、局が終わる
                let mark = e.get("fever");
                assert_eq!(next, Some("dahai"), "{at}");
                let after = &log[i + 2];
                if after["type"] == "hora" {
                    assert_eq!(after["continues"], false, "{at}");
                    let rest = &log[i + 2..];
                    assert!(rest.iter().all(|x| x["type"] != "reach_accepted"), "{at}");
                    seen.ronned += u32::from(mark.is_some());
                } else {
                    assert_eq!(after["type"], "reach_accepted", "{at}");
                    assert_eq!(after.get("fever"), mark, "{at}");
                }
                seen.declared += u32::from(mark.is_some());
                seen.plain_reach += u32::from(mark.is_none());
            }
            // 立直の後の抜きで入る・ダブルに上がる（v0.9、`kita.fever`）。抜きがロンされたら入らない
            "kita" if e.get("fever").is_some() => {
                let ronned = next == Some("hora");
                if !ronned {
                    let double = e["fever"]["double"].as_bool().unwrap();
                    match fever {
                        Some((s, _)) => {
                            assert_eq!(s, e["actor"].as_u64().unwrap(), "{at}");
                            assert!(double, "{at}");
                        }
                        None => {
                            fever = Some((e["actor"].as_u64().unwrap(), 0));
                            seen.fever += 1;
                        }
                    }
                    seen.double += u32::from(double);
                }
            }
            "reach_accepted" => {
                if let Some(f) = e.get("fever") {
                    assert!(fever.is_none(), "{at}");
                    fever = Some((e["actor"].as_u64().unwrap(), 0));
                    seen.fever += 1;
                    seen.double += u32::from(f["double"].as_bool().unwrap());
                }
            }
            "hora" => {
                let actor = e["actor"].as_u64().unwrap();
                let tsumo = e["actor"] == e["target"];
                let on = e["continues"].as_bool().expect("always on fever rules");
                assert_eq!(on, fever.is_some(), "{at}");
                if on {
                    let f = fever.as_mut().unwrap();
                    assert_eq!(f.0, actor, "{at}");
                    f.1 += 1;
                    assert_ne!(next, Some("kyoku_end"), "{at}");
                    if tsumo {
                        // その人が引いた牌をツモ切り
                        let d = &log[i + 1];
                        assert_eq!((&d["type"], &d["actor"]), (&json!("dahai"), &e["actor"]));
                        let drawn = e.get("drawn").unwrap_or(&e["pai"]);
                        assert_eq!((&d["pai"], &d["tsumogiri"]), (drawn, &json!(true)), "{at}");
                        seen.tsumo_on += 1;
                    } else {
                        assert!(matches!(next, Some("tsumo" | "dora" | "ryukyoku")), "{at}");
                        seen.ron_on += 1;
                    }
                } else {
                    assert!(matches!(next, Some("hora" | "kyoku_end")), "{at}");
                    seen.ended += 1;
                }
                if let Some(d) = e.get("drawn") {
                    assert!(tsumo, "{at}");
                    assert_ne!(d, &e["pai"], "{at}");
                    assert!(matches!(d.as_str(), Some("Pp" | "P" | "F" | "C")), "{at}");
                    seen.drawn += 1;
                }
                if tsumo {
                    let t = log[..i]
                        .iter()
                        .rev()
                        .find(|x| x["type"] == "tsumo")
                        .unwrap();
                    assert_eq!(&t["pai"], e.get("drawn").unwrap_or(&e["pai"]), "{at}");
                }
                let n = e.get("alice_flipped").map(|f| f.as_array().unwrap().len());
                for k in ["alice_mode", "alice_hits", "alice_steps"] {
                    assert_eq!(e.get(k).is_some(), n.is_some(), "{at} {k}");
                }
                if let Some(n) = n {
                    let steps = e["alice_steps"].as_array().unwrap();
                    assert_eq!(steps.len(), n, "{at}");
                    let sum: u64 = steps.iter().map(|s| s["hits"].as_u64().unwrap()).sum();
                    assert_eq!(Some(sum), e["alice_hits"].as_u64(), "{at}");
                    let mode = e["alice_mode"].as_str().unwrap();
                    assert!(
                        ["alice_alice", "tulip_alice", "tulip_tulip"].contains(&mode),
                        "{at}"
                    );
                    seen.steps += n as u32;
                    seen.fall += steps.iter().filter(|s| s["fall"] == true).count() as u32;
                }
                assert_eq!(
                    ints(&e["deltas"]).iter().sum::<i64>(),
                    stick(log, i),
                    "{at}"
                );
            }
            "ryukyoku" => {
                assert_eq!(e.get("tenpai_bonus").is_some(), fever.is_some(), "{at}");
                if let Some((seat, wins)) = fever {
                    let b = ints(&e["tenpai_bonus"]);
                    assert_eq!(b.iter().sum::<i64>(), 0, "{at}");
                    if b.iter().all(|&x| x == 0) {
                        seen.zero_bonus += 1;
                    } else {
                        assert_eq!(wins, 0, "{at}");
                        assert!(b[seat as usize] > 0, "{at}");
                        assert_eq!(b, ints(&e["deltas"]), "{at}");
                        seen.paid_bonus += 1;
                    }
                }
            }
            _ => {}
        }
    }
}

/// 牌譜だけから点を追う（LOG_FORMAT §4.7：`kyotaku` は供託の棒の本数で、点は 本数 × `points.riichi_deposit`）。
/// フィーバー三麻は供託 0 点なので、立直で本数が増えても点は動かない（案 B、オーナー 2026-12-25、FEVER_RULES_PLAN §12.1g）
fn check_points(log: &[Value], seed: u64, seen: &mut Seen) {
    let points = &log[0]["rules"]["points"];
    let dep = points["riichi_deposit"].as_i64().unwrap();
    let starting = points["starting"].as_i64().unwrap();
    let (mut scores, mut raked) = (Vec::new(), 0i64);
    for (i, e) in log.iter().enumerate() {
        let at = format!("seed {seed} line {i}");
        match e["type"].as_str().unwrap() {
            "kyoku_start" => scores = ints(&e["scores"]),
            "reach_accepted" => {
                scores[e["actor"].as_u64().unwrap() as usize] -= dep;
                assert_eq!(ints(&e["scores"]), scores, "{at}");
            }
            "hora" | "ryukyoku" => {
                for (s, d) in scores.iter_mut().zip(ints(&e["deltas"])) {
                    *s += d;
                }
            }
            "kyoku_end" => {
                let rake = e.get("rake").map_or_else(Vec::new, ints);
                for (s, r) in scores.iter_mut().zip(&rake) {
                    *s -= r;
                }
                raked += rake.iter().sum::<i64>();
                assert_eq!(ints(&e["scores"]), scores, "{at}");
                let sticks = e["kyotaku"].as_i64().unwrap();
                let total: i64 = scores.iter().sum::<i64>() + sticks * dep + raked;
                assert_eq!(total, starting * scores.len() as i64, "{at}");
                seen.sticks_without_points += u32::from(sticks > 0 && dep == 0);
            }
            _ => {}
        }
    }
}

/// `hora.deltas` の合計は、和了した人が受け取った供託の分だけ（フィーバーの供託は `riichi_deposit`）
fn stick(log: &[Value], i: usize) -> i64 {
    let dep = log[0]["rules"]["points"]["riichi_deposit"]
        .as_i64()
        .unwrap();
    // 直前の hora か局の始まりから後の立直の成立の数 ＋ 局の始まりの供託
    let mut n = 0;
    for e in log[..i].iter().rev() {
        match e["type"].as_str().unwrap() {
            "reach_accepted" => n += 1,
            "hora" => break,
            "kyoku_start" => {
                n += e["kyotaku"].as_i64().unwrap();
                break;
            }
            _ => {}
        }
    }
    n * dep
}

/// 席視点版・公開版：隠すのは LOG_FORMAT §5 の表の所だけ。卓は全情報版と同じフィーバーの欄になる
fn check_views(log: &[Value], seed: u64) {
    let full = Replay::from_jsonl(&to_jsonl(log)).unwrap();
    let states = full.kyoku_states(0).unwrap();
    for v in [
        Viewer::Seat(0),
        Viewer::Seat(1),
        Viewer::Seat(2),
        Viewer::Public,
    ] {
        let sees = |s: u64| v == Viewer::Seat(s as u8);
        let out = redact(log, v).unwrap();
        for (o, f) in out.iter().zip(log) {
            let at = format!("seed {seed} {v:?} {o}");
            let mut want = f.clone();
            let w = want.as_object_mut().unwrap();
            match f["type"].as_str().unwrap() {
                "game_start" => {
                    w.insert("visibility".into(), o["visibility"].clone());
                    w["seed"].as_object_mut().unwrap().shift_remove("game_seed");
                }
                "kyoku_start" => {
                    w.shift_remove("wall");
                    w.shift_remove("wall_salt");
                    for (i, h) in w["tehais"].as_array_mut().unwrap().iter_mut().enumerate() {
                        if !sees(i as u64) {
                            *h = json!(vec!["?"; 13]);
                        }
                    }
                }
                "tsumo" if !sees(f["actor"].as_u64().unwrap()) => {
                    w.insert("pai".into(), json!("?"));
                }
                "ryukyoku" => {
                    let tenpai = f["tenpai"].clone();
                    for (i, h) in w["hands"].as_array_mut().unwrap().iter_mut().enumerate() {
                        if !sees(i as u64) && tenpai[i] != true {
                            *h = Value::Null;
                        }
                    }
                }
                _ => {}
            }
            assert_eq!(o, &want, "{at}");
        }
        let seat = Replay::from_jsonl(&to_jsonl(&out)).unwrap();
        for (a, b) in states.iter().zip(seat.kyoku_states(0).unwrap()) {
            for (x, y) in a.seats.iter().zip(&b.seats) {
                assert_eq!((&x.fever, x.tsumogiri_only), (&y.fever, y.tsumogiri_only));
                assert_eq!(x.fever_reach, y.fever_reach);
                assert_eq!(x.hand_open, y.hand_open);
                let marks = |r: &[mj_log::view::RiverTile]| {
                    r.iter().map(|t| t.tsumo_hora).collect::<Vec<_>>()
                };
                assert_eq!(marks(&x.river), marks(&y.river));
            }
        }
    }
    // 卓のフィーバーの欄：発動まで全員 null・false、その後は 1 人だけがフィーバーで、ほかの席はツモ切りだけ
    let kyoku: Vec<&Value> = log.iter().filter(|e| e["kyoku_idx"] == 0).collect();
    let (mut who, mut wins, mut points) = (None, 0u64, 0i64);
    let mut declared = vec![Value::Null; 3];
    // 立直の後の抜きでの昇格（v0.9、`kita.fever`）：印はその行から、入る・ダブルに上がるのは次の行が和了でない時
    let mut pending: Option<(u64, Value)> = None;
    for (e, t) in kyoku.iter().zip(&states) {
        if let Some((a, d)) = pending.take()
            && e["type"] != "hora"
        {
            match &mut who {
                Some((w, now)) if *w == a => *now = json!(now == &json!(true) || d == json!(true)),
                _ => who = Some((a, d)),
            }
        }
        if e["type"] == "kita"
            && let Some(f) = e.get("fever")
        {
            declared[e["actor"].as_u64().unwrap() as usize] = f.clone();
            pending = Some((e["actor"].as_u64().unwrap(), f["double"].clone()));
        }
        if e["type"] == "reach"
            && let Some(f) = e.get("fever")
        {
            declared[e["actor"].as_u64().unwrap() as usize] = f.clone();
        }
        if e["type"] == "reach_accepted"
            && let Some(f) = e.get("fever")
        {
            who = Some((e["actor"].as_u64().unwrap(), f["double"].clone()));
        }
        if e["type"] == "hora" && who.is_some() {
            wins += 1;
            points += e["points"].as_i64().unwrap();
        }
        let v = serde_json::to_value(t).unwrap();
        for (s, x) in v["seats"].as_array().unwrap().iter().enumerate() {
            let (fever, only) = match &who {
                Some((w, d)) if *w == s as u64 => {
                    (json!({"double": d, "wins": wins, "points": points}), false)
                }
                Some(_) => (Value::Null, true),
                None => (Value::Null, false),
            };
            // 0・空でも欄を省かない
            assert_eq!(x.get("fever"), Some(&fever), "seed {seed}");
            assert_eq!(x.get("tsumogiri_only"), Some(&json!(only)), "seed {seed}");
            assert_eq!(x.get("fever_reach"), Some(&declared[s]), "seed {seed}");
        }
    }
}

#[test]
fn tenhou_and_mjsoul_logs_stay_v06_without_the_new_fields() {
    for rules in [presets::tenhou_sanma(), presets::mjsoul_sanma()] {
        for seed in 0..10 {
            let log = play(&rules, seed, 50);
            assert_eq!(log[0]["format_version"], "0.6");
            replay_strict(&log).unwrap();
            let text = to_jsonl(&log);
            for new in [
                "\"fever\"",
                "\"continues\"",
                "\"drawn\"",
                "alice",
                "tenpai_bonus",
                "Fm",
                "Bm",
                "Pp",
                "mn\"",
                "pn\"",
                "sn\"",
            ] {
                assert!(!text.contains(new), "{new}");
            }
            let r = Replay::from_jsonl(&text).unwrap();
            for t in r.kyoku_states(0).unwrap() {
                let v = serde_json::to_value(&t).unwrap();
                let s = &v["seats"][0];
                assert!(s.get("fever").is_none() && s.get("tsumogiri_only").is_none());
                assert!(s.get("fever_reach").is_none());
                assert!(s.get("hand_open").is_none());
                assert!(!v.to_string().contains("tsumo_hora"));
            }
        }
    }
}

/// 版の決まり（§3.1）：4 つの読み手（検査・再生・変換・卓）が同じように断る
#[test]
fn readers_refuse_unknown_versions_and_versions_that_do_not_fit_the_rules() {
    let refused = |log: &[Value], part: &str| {
        let es = [
            validate_full(log).unwrap_err().to_string(),
            replay_strict(log).unwrap_err().to_string(),
            redact(log, Viewer::Public).unwrap_err().to_string(),
            Replay::from_jsonl(&to_jsonl(log)).err().unwrap(),
        ];
        for e in es {
            assert!(e.contains(part), "{e}");
        }
    };
    let with = |log: &[Value], v: &str| {
        let mut l = log.to_vec();
        l[0]["format_version"] = json!(v);
        l
    };
    let fever = play(&presets::fever_sanma(), 1, 80);
    let tenhou = play(&presets::tenhou_sanma(), 1, 80);
    // 知らない版の例は 9.9（1.0 は T4 から牌の設定〔tiles.set〕の卓の版。LOG_FORMAT §3.1）
    for v in ["9.9", "x", ""] {
        refused(&with(&fever, v), "読めません");
        refused(&with(&tenhou, v), "読めません");
    }
    // 1.0 は tiles.set の卓の牌譜だけ：フィーバー・天鳳三麻の牌譜に付いていれば断る
    refused(&with(&fever, "1.0"), "tiles.set");
    refused(&with(&tenhou, "1.0"), "tiles.set");
    // 知らない版は、知らないルールのキーがあっても版の文で断る
    let mut newer = with(&tenhou, "9.9");
    newer[0]["rules"]["table"]["no_such_key"] = json!(1);
    refused(&newer, "9.9");
    refused(&with(&fever, "0.6"), "試しのフィーバー");
    for v in ["0.7", "0.8", "0.9"] {
        refused(&with(&tenhou, v), "フィーバーのルールの牌譜だけ");
    }
    // 欄がないときは 0.6 とみなす：天鳳三麻は読め、フィーバーは断る
    for (log, ok) in [(&tenhou, true), (&fever, false)] {
        let mut l = log.clone();
        l[0].as_object_mut().unwrap().shift_remove("format_version");
        assert_eq!(validate_full(&l).is_ok(), ok);
    }
    // 0.5 以前の天鳳三麻の牌譜は今までどおり読める
    for v in ["0.4", "0.5", "0.6"] {
        validate_full(&with(&tenhou, v)).unwrap();
        Replay::from_jsonl(&to_jsonl(&with(&tenhou, v))).unwrap();
    }
}

/// 0.9 より前のルール：2026-12-18 の 3 つのキーがない（＝ false。牌譜の `rules` にも書かれない）
fn before_0_9() -> Rules {
    let mut r = presets::fever_sanma();
    r.fever.promote_on_kita = false;
    r.fever.auto_kan_kita = false;
    r.riichi.auto_win_after_riichi = false;
    r
}

/// 前の版の牌譜：宣言の印を消して 0.7 と書いたもの（0.7 の書き手が出していた形）
fn as_v07(log: &[Value]) -> Vec<Value> {
    let mut l = log.to_vec();
    l[0]["format_version"] = json!("0.7");
    for e in l.iter_mut().filter(|e| e["type"] == "reach") {
        e.as_object_mut().unwrap().shift_remove("fever");
    }
    l
}

/// 0.7 の牌譜は今までどおり読める。宣言の印だけがなく、卓の `fever_reach` は立直が成り立った時から入る
#[test]
fn v07_fever_logs_are_still_read() {
    let mut waits = 0;
    for seed in (0..20).chain([175, RONNED]) {
        let log = play(&before_0_9(), seed, 80);
        let old = as_v07(&log);
        validate_full(&old).unwrap_or_else(|e| panic!("seed {seed}: {e}"));
        replay_strict(&old).unwrap_or_else(|e| panic!("seed {seed}: {e}"));
        redact(&old, Viewer::Seat(1)).unwrap();
        let view = |l: &[Value]| {
            Replay::from_jsonl(&to_jsonl(l))
                .unwrap()
                .kyoku_states(0)
                .unwrap()
        };
        for (mut a, mut b) in view(&old).into_iter().zip(view(&log)) {
            for (x, y) in a.seats.iter_mut().zip(&mut b.seats) {
                if x.fever_reach != y.fever_reach {
                    // 違うのは、宣言してから成り立つまで（ロンされたら終わりまで）
                    assert_eq!((&x.fever_reach, &x.fever), (&Some(None), &Some(None)));
                    waits += 1;
                    x.fever_reach = y.fever_reach.clone();
                }
            }
            assert_eq!(a, b, "seed {seed}");
        }
    }
    assert!(waits > 0);
}

/// 0.8 では、宣言の印がない・発動の印と違う・フィーバーでない立直に付いている牌譜を断る
#[test]
fn v08_logs_with_wrong_declaration_marks_are_refused() {
    let (mut fever, mut plain) = (0, 0);
    for seed in (0..20).chain([175]) {
        let log = play(&presets::fever_sanma(), seed, 80);
        for (i, e) in log.iter().enumerate().filter(|(_, e)| e["type"] == "reach") {
            let marks = match e.get("fever") {
                Some(f) => {
                    fever += 1;
                    vec![None, Some(json!({"double": f["double"] != true}))]
                }
                None => {
                    plain += 1;
                    vec![Some(json!({"double": false}))]
                }
            };
            for m in marks {
                let mut bad = log.clone();
                let o = bad[i].as_object_mut().unwrap();
                o.shift_remove("fever");
                if let Some(m) = m {
                    o.insert("fever".into(), m);
                }
                assert!(replay_strict(&bad).is_err(), "seed {seed} line {i}");
                // 通った立直なら、エンジンなしの検査でも分かる
                if log[i + 2]["type"] == "reach_accepted" {
                    assert!(validate_full(&bad).is_err(), "seed {seed} line {i}");
                }
            }
        }
    }
    assert!(fever > 0 && plain > 0);
}

/// 注釈の `fever_reaches`（LOG_FORMAT §6）：候補の印が、選んだ立直の宣言の印と同じ。検査はエンジンの答えと比べる
#[test]
fn annotations_can_carry_the_marks_of_the_candidates() {
    use mj_log::replay::check_annotations;
    let (mut marked, mut empty) = (0, 0);
    for seed in (0..20).chain([175]) {
        let log = play(&presets::fever_sanma(), seed, 80);
        let ds = replay_strict(&log).unwrap();
        for d in &ds {
            let marks = d.fever_reaches.clone().expect("fever rules");
            let names: Vec<String> = d.choices.iter().map(ToString::to_string).collect();
            if d.chosen.to_string().starts_with("reach:") {
                let at = log
                    .iter()
                    .position(|e| e["kyoku_idx"] == 0 && e["event_idx"] == d.event_idx + 1)
                    .unwrap();
                assert_eq!(log[at]["type"], "reach");
                assert_eq!(log[at].get("fever"), marks.get(d.chosen.to_string()));
            }
            if d.choices.len() < 2 {
                continue;
            }
            let mut a = json!({
                "game_id": log[0]["game_id"], "kyoku_idx": 0, "event_idx": d.event_idx, "seat": d.seat,
                "decision": d.chosen.to_string(), "choices": names, "fever_reaches": marks,
            });
            let text = serde_json::to_string(&a).unwrap();
            let typed = schema::parse_annotations(&text).unwrap();
            assert_eq!(serde_json::to_value(&typed[0]).unwrap(), a);
            mj_log::validate_annotations(std::slice::from_ref(&a), &log).unwrap();
            check_annotations(std::slice::from_ref(&a), &ds).unwrap();
            let n = a["fever_reaches"].as_object().unwrap().len();
            (marked, empty) = (marked + usize::from(n > 0), empty + usize::from(n == 0));
            // エンジンと違う印・選択肢にない印は断る
            a["fever_reaches"] = if n > 0 {
                json!({})
            } else {
                json!({"reach:9s": {"double": false}})
            };
            assert!(check_annotations(std::slice::from_ref(&a), &ds).is_err());
            a["fever_reaches"] = json!({"dahai:E": {"double": false}});
            assert!(mj_log::validate_annotations(&[a], &log).is_err());
        }
    }
    assert!(marked > 0 && empty > 0);
    // フィーバーのないルールには印の欄がない
    let log = play(&presets::tenhou_sanma(), 1, 50);
    let ds = replay_strict(&log).unwrap();
    assert!(ds.iter().all(|d| d.fever_reaches.is_none()));
}

/// 0.9 と書くのは、フィーバーの発動・フィ萬とバ萬・虹・アリスのどれかがあるルール（オーナー 2026-12-16・2026-12-18）
#[test]
fn only_rules_with_fever_things_write_v09() {
    let v = |r: &Rules| mj_log::format_version_for(r);
    let t = presets::tenhou_sanma();
    assert_eq!(
        (
            v(&t),
            v(&presets::mjsoul_sanma()),
            v(&presets::test_yonma())
        ),
        ("0.6", "0.6", "0.6")
    );
    let f = presets::fever_sanma();
    assert_eq!(v(&f), "0.9");
    let mut r = t.clone();
    r.tiles.rainbow_sevens.p = 1;
    assert_eq!(v(&r), "0.9");
    let mut r = t.clone();
    r.alice.enabled = true;
    assert_eq!(v(&r), "0.9");
    let mut r = t.clone();
    r.tiles.manzu = f.tiles.manzu;
    assert_eq!(v(&r), "0.9");
    let mut r = t.clone();
    r.fever.trigger_sevens = 3;
    assert_eq!(v(&r), "0.9");
    // 赤 7・白ポッチ・レーキだけでは 0.6（0.6 で書ける）
    let mut r = t;
    r.tiles.red_sevens.p = 1;
    r.tiles.pocchi = 1;
    r.rake = f.rake;
    assert_eq!(v(&r), "0.6");
}

/// フィーバーの牌譜のサンプル（LOG_FORMAT §7）：`docs/spec/samples/fever_full.jsonl`・`fever_seat1.jsonl`・`fever_public.jsonl`。
/// 作り直し：`MJ_UPDATE_SAMPLES=1 cargo test -p mj-log --test f15_fever_log fever_samples`
/// 山は種 58 の山の 2 枚（ツモ山の 13 枚目の 1s と 28 枚目の 7mn）を入れ替えたもの（`rng: "manual"`）。席 0 が 7m を 3 枚持ってフィーバーになる。
/// 種 58 のままの局は 7m 7m 7p で発動していた（7 を種類をまたいで数えた誤り、FEVER_RULES_PLAN §23）。入れ替えは、見本に要る場面・
/// 抜きの並び・牌の絵の種類（画面のテスト `replay.spec.ts` が見る）が前の見本と同じになるものを選んだ
#[test]
fn fever_samples_are_up_to_date() {
    const SEED: u64 = 58;
    let rules = presets::fever_sanma();
    let mut wall = generate_wall(&WallSpec::of(&rules), SEED, 0);
    assert_eq!(
        [wall.pile[12], wall.pile[27]].map(|t| t.to_string()),
        ["1s", "7mn"]
    );
    wall.pile.swap(12, 27);
    let log = play_on(
        &rules,
        WallSource::Manual(vec![wall]),
        SEED,
        80,
        // 名前は前の見本のまま（配信の固定レイアウトのテストが見る）
        format!("f15-{SEED}"),
    );
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/spec/samples");
    for (name, text) in [
        ("fever_full", to_jsonl(&log)),
        (
            "fever_seat1",
            to_jsonl(&redact(&log, Viewer::Seat(1)).unwrap()),
        ),
        (
            "fever_public",
            to_jsonl(&redact(&log, Viewer::Public).unwrap()),
        ),
    ] {
        let p = dir.join(format!("{name}.jsonl"));
        if std::env::var_os("MJ_UPDATE_SAMPLES").is_some() {
            std::fs::write(&p, &text).unwrap();
        }
        let have = std::fs::read_to_string(&p).unwrap().replace("\r\n", "\n");
        assert!(
            have == text,
            "{name}.jsonl is out of date (MJ_UPDATE_SAMPLES=1)"
        );
    }
    // 見本として要る場面が入っている：宣言の印と発動、局が続く和了、引いた牌と違う和了牌、抜き、アリス
    let text = to_jsonl(&log);
    for part in [
        "\"type\":\"reach\",\"actor\":0,\"fever\":{",
        "\"kyotaku\":2,\"fever\":{",
        "\"continues\":true",
        "\"drawn\":",
        "\"type\":\"kita\"",
        "\"alice_steps\":[{",
    ] {
        assert!(text.contains(part), "{part}");
    }
}
