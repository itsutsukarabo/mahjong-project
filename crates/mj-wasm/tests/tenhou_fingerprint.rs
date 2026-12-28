//! 天鳳三麻の対戦が 1 ビットも変わらないことの指紋（GAME_UI §10.1.5、オーナーの決定 2026-12-15 の A-2）。
//! 対戦の画面の局を進める側（`GameSession`）を、天鳳三麻の 1 局戦・半荘・持ち時間あり（1 局戦）で、種 0〜19 を最後まで打つ。
//! 人の席は RuleBot（画面の代わりの打ち手と同じ選び方：rebuild.ts の asHuman）、相手も RuleBot。
//! 全情報版の牌譜と、人の席の席視点版の行を、種の順につなげた sha256 を固定する。
//! フィーバーの段（F1-4・F1-5 など）のどの commit でも変わらないこと。変わったら、天鳳三麻の対戦の何かが変わった（直す前にオーナーに報告）。
//! 牌譜の `game_start.engine.version`（crate の版）だけは比べない（版の番号を上げても対局は同じ）
//! 2026-12-19（友人戦の F2、GAME_PROTOCOL 第20版）：人の席が複数の卓は、天鳳三麻でも和了・流局の後で `update` を切るようにした。
//! 全情報版の指紋と行の数は変わらない。届いたもの（`update` ごとの選択肢・判断の番号・終わりの印の行）の指紋だけを撮り直した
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
        detail: None,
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

/// 人の席が 2〜3 の卓（オンライン対戦、GAME_UI §10.2.10 の O4 の前に固定）：全情報版と、`update_of` で席ごとに届く行・選択肢・判断の番号。
/// 返すのは (全情報版の sha256, 届いたものの sha256, 全情報版の行の数)
fn table_fingerprint(length: Length, seeds: u64, tables: &[&[u8]]) -> (String, String, usize) {
    let (mut full, mut sent) = (Sha256::new(), Sha256::new());
    let mut lines = 0;
    for seed in 0..seeds {
        for &seats in tables {
            let mut s = Session::with_humans(cfg(seed, length, timed()), seats).unwrap();
            let mut from = 0;
            loop {
                for st in s.send_plan_table(from) {
                    for &seat in seats {
                        let u = s.update_of(seat, from, Some(st.to)).unwrap();
                        sent.update([seat]);
                        for e in u["events"].as_array().unwrap() {
                            sent.update(line(e.clone()));
                            sent.update(b"\n");
                        }
                        sent.update(format!(
                            "{} {} {}\n",
                            u["choices"], u["decision"], u["over"]
                        ));
                    }
                    from = st.to;
                }
                if s.is_over() {
                    break;
                }
                let p = s.pending_all();
                let mut acts = Vec::new();
                for (seat, ch) in &p.humans {
                    acts.push((*seat, as_human(s.rulebot(*seat).unwrap(), ch)));
                }
                for (seat, _) in &p.bots {
                    acts.push((*seat, s.rulebot(*seat).unwrap()));
                }
                s.act(&acts).unwrap();
            }
            for l in s.finished_log().unwrap().lines() {
                full.update(line(serde_json::from_str(l).unwrap()));
                full.update(b"\n");
                lines += 1;
            }
        }
    }
    let hex = |h: Sha256| {
        h.finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    };
    (hex(full), hex(sent), lines)
}

#[test]
fn tenhou_sanma_tables_with_two_or_three_people_are_unchanged() {
    let single = table_fingerprint(Length::Single, 10, &[&[0, 1], &[1, 2], &[0, 2], &[0, 1, 2]]);
    let hanchan = table_fingerprint(Length::Hanchan, 1, &[&[0, 2], &[0, 1, 2]]);
    assert_eq!(
        single,
        (
            "cdaac776e6f2ce3eb7dbde1ee24d346774f83339aa6a9b55cfbe51d1770a7c84".into(),
            "1cdc56051e90e87f5570d946231d564b366e7740b4bedc8efada3a0c0f101be4".into(),
            2956
        ),
        "single"
    );
    assert_eq!(
        hanchan,
        (
            "1783367b1577af58c0876899a41d59953878c1e69ec67f7ea95a8077ffca714c".into(),
            "9c1e65bd2129b287244db802c7abdfd7e5cc54f6e32ab5c66f4af33dc2bcbbac".into(),
            1322
        ),
        "hanchan"
    );
}
