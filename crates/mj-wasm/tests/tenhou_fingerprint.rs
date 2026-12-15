//! 天鳳三麻の対戦が 1 ビットも変わらないことの指紋（GAME_UI §10.1.5、オーナーの決定 2026-12-15 の A-2）。
//! 対戦の画面の局を進める側（`GameSession`）を、天鳳三麻の 1 局戦・半荘・持ち時間あり（1 局戦）で、種 0〜19 を最後まで打つ。
//! 人の席は RuleBot（画面の代わりの打ち手と同じ選び方：rebuild.ts の asHuman）、相手も RuleBot。
//! 全情報版の牌譜と、人の席の席視点版の行を、種の順につなげた sha256 を固定する。
//! フィーバーの段（F1-4・F1-5 など）のどの commit でも変わらないこと。変わったら、天鳳三麻の対戦の何かが変わった（直す前にオーナーに報告）。
//! 牌譜の `game_start.engine.version`（crate の版）だけは比べない（版の番号を上げても対局は同じ）
use mj_core::rules::{DeciSeconds, TimeRules};
use mj_wasm::game::{Config, Length, Preset, Session};
use serde_json::Value;
use sha2::{Digest, Sha256};

const SEEDS: u64 = 20;

fn cfg(seed: u64, length: Length, time: Option<TimeRules>) -> Config {
    Config {
        seed,
        human_seat: (seed % 3) as u8,
        salt: format!("{:032x}", seed.wrapping_mul(0x9e37_79b9_7f4a_7c15)),
        game_id: format!("fp-{seed}"),
        players: vec!["you".into(), "RuleBot".into(), "RuleBot".into()],
        engine_git: "fingerprint".into(),
        reward_preset: None,
        length,
        rules: Preset::Tenhou,
        time,
    }
}

/// 人の席の行動：RuleBot の行動を人の表記に（ツモった北の抜きは人の表記では kita:tsumogiri）
fn as_human(a: String, choices: &[String]) -> String {
    if a == "kita" && choices.iter().any(|c| c == "kita:tsumogiri") {
        return "kita:tsumogiri".into();
    }
    a
}

fn play(s: &mut Session) {
    let mut guard = 0;
    while !s.is_over() {
        guard += 1;
        assert!(guard < 20_000, "the game did not end");
        let p = s.pending();
        let mut acts = Vec::new();
        if let Some(ch) = &p.human {
            let a = as_human(s.rulebot(s.human_seat()).unwrap(), ch);
            acts.push((s.human_seat(), a));
        }
        for (seat, _) in &p.bots {
            acts.push((*seat, s.rulebot(*seat).unwrap()));
        }
        s.act(&acts).unwrap();
    }
}

/// game_start の engine.version を抜いた行
fn line(mut v: Value) -> String {
    if v["type"] == "game_start" {
        v["engine"].as_object_mut().unwrap().remove("version");
    }
    serde_json::to_string(&v).unwrap()
}

/// (全情報版の sha256, 席視点版の sha256, 全情報版の行の数)
fn fingerprint(length: Length, time: Option<TimeRules>) -> (String, String, usize) {
    let (mut full, mut seat) = (Sha256::new(), Sha256::new());
    let mut lines = 0;
    for seed in 0..SEEDS {
        let mut s = Session::new(cfg(seed, length, time)).unwrap();
        play(&mut s);
        for l in s.finished_log().unwrap().lines() {
            full.update(line(serde_json::from_str(l).unwrap()));
            full.update(b"\n");
            lines += 1;
        }
        for v in s.seat_events().unwrap() {
            seat.update(line(v));
            seat.update(b"\n");
        }
    }
    let hex = |h: Sha256| {
        h.finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    };
    (hex(full), hex(seat), lines)
}

fn timed() -> Option<TimeRules> {
    Some(TimeRules {
        enabled: true,
        per_action: DeciSeconds::from_secs(3.0).unwrap(),
        reserve: DeciSeconds::from_secs(20.0).unwrap(),
    })
}

#[test]
fn tenhou_sanma_single_kyoku_games_are_unchanged() {
    let got = fingerprint(Length::Single, None);
    assert_eq!(got.2, 1675, "lines");
    assert_eq!(
        got.0, "6fdf72a2766a91e3cdb69a4b4038f70eb8028750387e6415b2234e1d91e121e0",
        "full log"
    );
    assert_eq!(
        got.1, "b95b560e33227ba35ae2fd49d8df65e436635f4aea0e69ef3434482b0e814156",
        "seat view"
    );
}

#[test]
fn tenhou_sanma_hanchan_games_are_unchanged() {
    let got = fingerprint(Length::Hanchan, None);
    assert_eq!(got.2, 16091, "lines");
    assert_eq!(
        got.0, "71e6d690e8da67399aebd9842d50c0935edc7c05994f85ec649f7f3c1174bcff",
        "full log"
    );
    assert_eq!(
        got.1, "5d8085b8c7b84f1319dde4a2a0da94abcc28592dd88a6e33841b888f5e62f785",
        "seat view"
    );
}

#[test]
fn tenhou_sanma_timed_single_kyoku_games_are_unchanged() {
    let got = fingerprint(Length::Single, timed());
    assert_eq!(got.2, 1675, "lines");
    assert_eq!(
        got.0, "b14ebc1a94d53c9f1a67463ee25ebc951e69bcad64ae4a1a6d34fc33941c7c4f",
        "full log"
    );
    assert_eq!(
        got.1, "ebabd45841fa213794d86f12656cc254c4cf670e18e98f21f372986b0e146be9",
        "seat view"
    );
}
