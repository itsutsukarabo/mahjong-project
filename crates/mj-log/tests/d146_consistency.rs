//! D-146・D-147・D-148：自己対戦の牌譜の全部の北抜き・暗槓・加槓で、`tsumogiri` の欄が全情報の手牌とツモの並びから決まる値と一致する
//! （決まらない北抜きは、エンジンの選択と一致する）。打牌の `tsumogiri` に矛盾がない。全情報版・席の視点の版・公開版で欄の値が同じ。
//! 牌譜を最初から再生して同じ値になる（`replay_strict`）。欄を消した牌譜（v0.5 以前の形）も同じ判断ポイントに再生でき、
//! 暗槓・加槓の欄は後から決められる（`tsumogiri::fill_missing`）。MJAI に送る形では欄が消える
//!
//! 打ち手は `biased_choice`（鳴き・槓・北抜きを多めに選ぶ）。奇数の対局は人の北抜き（D-148、`human_choices` の `KitaFrom`）を混ぜる

use mj_core::action::Action;
use mj_core::game::{Game, WallSource};
use mj_core::policy::biased_choice;
use mj_core::rules::{Rules, presets};
use mj_log::tsumogiri::{Derived, derive, fill_missing};
use mj_log::write::{GameMeta, game_log};
use mj_log::{Viewer, mjai, redact, validate_full};
use rand_chacha::ChaCha8Rng;
use rand_core::{RngCore, SeedableRng};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

const GAMES: u64 = 60;

fn meta(n: u8, g: u64) -> GameMeta {
    GameMeta::new(
        format!("d146-{g}"),
        (0..n).map(|i| format!("p{i}")).collect(),
        "0.1.0".into(),
        "test".into(),
    )
}

/// 1 対局。北抜きで人の選び方をしたときの（北抜きの通し番号 → 選んだ値）も返す
fn play(rules: &Rules, seed: u64, human: bool) -> (Vec<Value>, BTreeMap<usize, bool>) {
    let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0xd146);
    let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
    let mut chosen = BTreeMap::new();
    let mut kitas = 0usize;
    while !g.is_over() {
        let k = g.current_kyoku();
        let acts: Vec<(u8, Action)> = g
            .decisions()
            .iter()
            .map(|d| {
                let mut a = biased_choice(&mut rng, &d.choices);
                if a == Action::Kita {
                    if human {
                        let hc: Vec<Action> = k
                            .human_choices(d.seat)
                            .into_iter()
                            .filter(|x| matches!(x, Action::KitaFrom { .. }))
                            .collect();
                        a = hc[(rng.next_u32() as usize) % hc.len()];
                        if let Action::KitaFrom { tsumogiri } = a {
                            chosen.insert(kitas, tsumogiri);
                        }
                    }
                    kitas += 1;
                }
                (d.seat, a)
            })
            .collect();
        g.step(&acts).unwrap();
    }
    let mut salt = |i: u64| format!("{:032x}", 0xd146 + i);
    (
        game_log(&g, &meta(rules.table.num_players, seed), &mut salt),
        chosen,
    )
}

/// 打牌の `tsumogiri` が、直前のツモと手牌に矛盾しない（ツモ切りなら直前にツモった牌、手出しならツモった牌を除いた手牌にある）
fn check_dahai(log: &[Value], counts: &mut BTreeMap<&'static str, usize>) {
    let mut hands: Vec<BTreeMap<String, i32>> = Vec::new();
    let mut drawn: Option<(u64, String)> = None;
    for e in log {
        let ty = e["type"].as_str().unwrap_or_default();
        let a = e["actor"].as_u64();
        let sub = |hands: &mut Vec<BTreeMap<String, i32>>, s: u64, p: &Value| {
            *hands[s as usize]
                .entry(p.as_str().unwrap().to_string())
                .or_default() -= 1;
        };
        match ty {
            "kyoku_start" => {
                hands = e["tehais"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|h| {
                        let mut m = BTreeMap::new();
                        for p in h.as_array().unwrap() {
                            *m.entry(p.as_str().unwrap().to_string()).or_default() += 1;
                        }
                        m
                    })
                    .collect();
                drawn = None;
            }
            "tsumo" => {
                let p = e["pai"].as_str().unwrap().to_string();
                *hands[a.unwrap() as usize].entry(p.clone()).or_default() += 1;
                drawn = Some((a.unwrap(), p));
            }
            "dahai" => {
                let s = a.unwrap();
                let p = e["pai"].as_str().unwrap().to_string();
                let d = drawn
                    .as_ref()
                    .filter(|(x, _)| *x == s)
                    .map(|(_, t)| t.clone());
                if e["tsumogiri"].as_bool().unwrap() {
                    assert_eq!(d.as_deref(), Some(p.as_str()), "tsumogiri {e}");
                    *counts.entry("dahai_tsumogiri").or_default() += 1;
                } else {
                    let have = hands[s as usize].get(&p).copied().unwrap_or(0)
                        - i32::from(d.as_deref() == Some(p.as_str()));
                    assert!(have >= 1, "tedashi not in hand {e}");
                    *counts.entry("dahai_tedashi").or_default() += 1;
                }
                sub(&mut hands, s, &e["pai"]);
                drawn = None;
            }
            "pon" | "chi" | "daiminkan" | "ankan" => {
                for p in e["consumed"].as_array().unwrap() {
                    sub(&mut hands, a.unwrap(), p);
                }
                drawn = None;
            }
            "kakan" | "kita" => {
                sub(&mut hands, a.unwrap(), &e["pai"]);
                drawn = None;
            }
            _ => {}
        }
    }
}

fn field_values(log: &[Value]) -> Vec<(usize, Option<bool>)> {
    log.iter()
        .enumerate()
        .filter(|(_, e)| matches!(e["type"].as_str(), Some("kita" | "ankan" | "kakan")))
        .map(|(i, e)| (i, e["tsumogiri"].as_bool()))
        .collect()
}

/// `derive` の結果の指紋（FNV-1a。対局・位置・値）
struct Fingerprint {
    n: usize,
    hash: u64,
}

impl Default for Fingerprint {
    fn default() -> Self {
        Self {
            n: 0,
            hash: 0xcbf2_9ce4_8422_2325,
        }
    }
}

impl Fingerprint {
    fn add(&mut self, game: u64, at: usize, d: Derived) {
        self.n += 1;
        for b in format!("{game} {at} {d:?};").bytes() {
            self.hash = (self.hash ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3);
        }
    }
}

fn strip(log: &[Value]) -> Vec<Value> {
    let mut v = mjai::strip_extensions(log);
    v[0]["format_version"] = Value::String("0.5".into());
    v
}

#[test]
fn tsumogiri_fields_are_consistent_in_self_play() {
    let mut counts: BTreeMap<&'static str, usize> = BTreeMap::new();
    for (name, rules, want) in [
        (
            // 指紋は直す前の値で取った：凍結した名前で（2026-12-18 の三麻のルールの値の直しの前の値。凍結した名前、SANMA_RULES_FIX_PLAN §2）
            "tenhou-sanma",
            presets::tenhou_sanma_v1(),
            (1336, 7100800070810730140),
        ),
        (
            "mjsoul-sanma",
            presets::mjsoul_sanma_v1(),
            (1368, 13791395085215958005),
        ),
        // 直した値（D-173、2026-12-18）
        (
            "tenhou-sanma (D-173)",
            presets::tenhou_sanma(),
            (1360, 3233570147321080053),
        ),
        (
            "mjsoul-sanma (D-173)",
            presets::mjsoul_sanma(),
            (1360, 3233570147321080053),
        ),
    ] {
        let mut print = Fingerprint::default();
        for g in 0..GAMES {
            let human = g % 2 == 1;
            let (log, chosen) = play(&rules, 1000 + g, human);
            validate_full(&log).unwrap_or_else(|e| panic!("{name} {g}: {e}"));
            // 1) 全情報から決まる値・エンジンの選択と一致する
            let mut kita_no = 0usize;
            for (i, d) in derive(&log).unwrap() {
                print.add(g, i, d);
                let e = &log[i];
                let ty = e["type"].as_str().unwrap();
                let v = e["tsumogiri"]
                    .as_bool()
                    .unwrap_or_else(|| panic!("no field {e}"));
                match d {
                    Derived::Known(b) => assert_eq!(v, b, "{name} {g}: {e}"),
                    Derived::Ambiguous => {
                        assert_eq!(ty, "kita");
                        // AI は D-148 でツモった北。人は選んだ北
                        let want = if human { chosen[&kita_no] } else { true };
                        assert_eq!(v, want, "{name} {g}: {e}");
                        *counts
                            .entry(if v {
                                "kita_ambiguous_true"
                            } else {
                                "kita_ambiguous_false"
                            })
                            .or_default() += 1;
                    }
                    Derived::Hidden => panic!("full log is hidden {e}"),
                }
                if human && ty == "kita" && chosen.contains_key(&kita_no) {
                    assert_eq!(v, chosen[&kita_no], "人の選んだ北 {e}");
                }
                if ty == "kita" {
                    kita_no += 1;
                }
                *counts
                    .entry(match (ty, v) {
                        ("kita", true) => "kita_true",
                        ("kita", false) => "kita_false",
                        ("ankan", true) => "ankan_true",
                        ("ankan", false) => "ankan_false",
                        ("kakan", true) => "kakan_true",
                        _ => "kakan_false",
                    })
                    .or_default() += 1;
            }
            // 2) 打牌の tsumogiri
            check_dahai(&log, &mut counts);
            // 3) 全情報版・席の視点の版・公開版で欄の値が同じ
            let full = field_values(&log);
            for v in std::iter::once(Viewer::Public)
                .chain((0..rules.table.num_players).map(Viewer::Seat))
            {
                let r = redact(&log, v).unwrap();
                assert_eq!(field_values(&r), full, "{name} {g} {v:?}");
            }
            // 4) 最初から再生して同じ値（欄まで比べる）
            let strict =
                mj_log::replay::replay_strict(&log).unwrap_or_else(|e| panic!("{name} {g}: {e}"));
            // 5) 欄のない牌譜（v0.5 の形）も同じ判断ポイント・選んだ行動に再生できる
            let old = strip(&log);
            assert!(field_values(&old).iter().all(|(_, v)| v.is_none()));
            validate_full(&old).unwrap();
            assert_eq!(mj_log::replay::replay(&old).unwrap(), strict);
            assert_eq!(mj_log::replay::replay(&log).unwrap(), strict);
            // 6) 後から決める：暗槓・加槓は全部、北抜きは決まるものだけ元の値に戻る
            let mut filled = old.clone();
            fill_missing(&mut filled).unwrap();
            for ((i, a), (_, b)) in field_values(&filled).into_iter().zip(full.iter()) {
                match (log[i]["type"].as_str().unwrap(), a) {
                    ("kita", None) => *counts.entry("fill_kita_left_unknown").or_default() += 1,
                    (_, a) => assert_eq!(a, *b, "{name} {g}: fill {}", log[i]),
                }
            }
            // 7) MJAI の形：拡張の欄が消え、kita・ankan・kakan の欄は RiichiEnv の MJAI が読む範囲（＋うちの ID の欄）
            let common: BTreeSet<&str> =
                ["type", "actor", "game_id", "kyoku_idx", "event_idx"].into();
            for e in mjai::strip_extensions(&log) {
                let allowed: BTreeSet<&str> = match e["type"].as_str().unwrap() {
                    "kita" => ["pai"].into(),
                    "ankan" => ["consumed", "pai"].into(),
                    "kakan" => ["pai", "consumed"].into(),
                    "dahai" => {
                        assert!(
                            e["tsumogiri"].is_boolean(),
                            "打牌の tsumogiri は MJAI の欄なので残す"
                        );
                        continue;
                    }
                    _ => continue,
                };
                for k in e.as_object().unwrap().keys() {
                    assert!(
                        common.contains(k.as_str()) || allowed.contains(k.as_str()),
                        "{e}"
                    );
                }
            }
        }
        // 8) 決めた値の全部が、フィーバーの抜きに合わせる前（2026-12-16、a84794e）と同じ
        assert_eq!((print.n, print.hash), want, "{name}");
    }
    eprintln!("d146 consistency: {counts:?}");
    for k in [
        "kita_true",
        "kita_false",
        "ankan_true",
        "ankan_false",
        "kakan_true",
        "kakan_false",
    ] {
        assert!(
            counts.get(k).copied().unwrap_or(0) > 0,
            "{k} が出ていない {counts:?}"
        );
    }
    assert!(
        counts.get("kita_ambiguous_true").copied().unwrap_or(0) > 0,
        "{counts:?}"
    );
    assert!(
        counts.get("kita_ambiguous_false").copied().unwrap_or(0) > 0,
        "{counts:?}"
    );
}
