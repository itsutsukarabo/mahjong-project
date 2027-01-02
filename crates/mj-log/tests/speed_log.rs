//! スピードアップモードの卓の牌譜（版 1.1、設計 §7。Q-フィーバー-31 の答え、オーナー 2027-01-02 18:20）：受け付けの順を種から乱数で
//! 決めた対局の牌譜が、確かめ（validate_full）・再生（replay_strict、設計 §7.3 の受け付けの列の作り直し）・型・席視点版・見る形を
//! 通る。予告牌の牌は本人の版だけ。モードを切った卓の牌譜には行も版も出ない。ふだんは小さく、`MJ_FULL=1` で多く

use mj_core::game::{Game, WallSource};
use mj_core::kyoku::{Rejected, Submit};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_log::replay::replay_strict;
use mj_log::view::Replay;
use mj_log::write::{GameMeta, game_log};
use mj_log::{
    FORMAT_VERSION_SPEED, HIDDEN, Viewer, check_version, format_version_for, redact, schema,
    to_jsonl, validate_full,
};
use rand_chacha::ChaCha8Rng;
use rand_core::{RngCore, SeedableRng};
use serde_json::Value;

fn games() -> u64 {
    if std::env::var("MJ_FULL").is_ok_and(|v| v == "1") {
        120
    } else {
        8
    }
}

fn speed(base: &Rules) -> Rules {
    presets::with(base, "[speed]\nenabled = true\n")
}

/// 受け付けの順を乱数で決めた 1 対局の全情報版の牌譜
fn play(rules: &Rules, seed: u64) -> Vec<Value> {
    let calc = ShantenCalc::for_rules(rules);
    let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
    let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0x10_6000);
    while !g.is_over() {
        let ki = g.kyoku_idx();
        let k = g.current_kyoku();
        let ds = k.speed_decisions();
        let draw = k.draw_open_window();
        let n = ds.len() + usize::from(draw.is_some());
        let i = (rng.next_u32() as usize) % n;
        let s = if i == ds.len() {
            Submit::DrawOpen {
                window: draw.expect("draw"),
            }
        } else if rng.next_u32() % 8 == 0 {
            Submit::Timeout {
                seat: ds[i].seat,
                window: ds[i].window,
            }
        } else {
            let d = &ds[i];
            let hand = k.concealed_counts(d.seat);
            let melds = k.melds(d.seat).len() as u8;
            Submit::Act {
                seat: d.seat,
                window: d.window,
                action: greedy_choice(&mut rng, &d.choices, &hand, melds, &calc, 40),
            }
        };
        match g.submit(ki, s) {
            Ok(()) | Err(Rejected::Held) => {}
            Err(e) => panic!("seed {seed}: {s:?} {e:?}"),
        }
    }
    let np = usize::from(rules.table.num_players);
    let meta = GameMeta::new(
        format!("speed-{seed}"),
        (0..np).map(|i| format!("p{i}")).collect(),
        "0.1.0".into(),
        "test".into(),
    );
    game_log(&g, &meta, &mut |k| format!("{k:032x}"))
}

#[test]
fn speed_logs_are_v11_and_replay_strictly() {
    for (name, base) in [
        ("tenhou-yonma", presets::tenhou_yonma()),
        ("tenhou-sanma", presets::tenhou_sanma()),
        ("fever-sanma", presets::fever_sanma()),
    ] {
        let rules = speed(&base);
        assert_eq!(format_version_for(&rules), FORMAT_VERSION_SPEED);
        let np = rules.table.num_players;
        let (mut yokoku, mut seen, mut yokoku_tsumo) = (0, 0, 0);
        for seed in 0..games() {
            let log = play(&rules, seed);
            assert_eq!(log[0]["format_version"], "1.1", "{name} seed {seed}");
            validate_full(&log).unwrap_or_else(|e| panic!("{name} seed {seed}: {e}"));
            replay_strict(&log).unwrap_or_else(|e| panic!("{name} seed {seed}: {e}"));
            let text = to_jsonl(&log);
            // 型を通しても 1 バイトも同じ
            let typed = schema::parse_events(&text).unwrap();
            for (t, v) in typed.iter().zip(&log) {
                assert_eq!(&serde_json::to_value(t).unwrap(), v, "{name} seed {seed}");
            }
            for e in &log {
                if e["type"] == "yokoku" {
                    yokoku += 1;
                    seen += u32::from(e["seen"] == true);
                }
                yokoku_tsumo += u32::from(e["type"] == "tsumo" && e["yokoku"] == true);
            }
            // 席視点版・公開情報版：予告牌の牌は本人の版だけ。見る形は全部の局で作れる
            for v in (0..np).map(Viewer::Seat).chain([Viewer::Public]) {
                let r = redact(&log, v).unwrap();
                for e in r.iter().filter(|e| e["type"] == "yokoku") {
                    let own = matches!(v, Viewer::Seat(s) if e["actor"] == u64::from(s));
                    assert_eq!(e["pai"] == HIDDEN, !own, "{name} seed {seed} {v:?}: {e}");
                }
                let rep = Replay::from_jsonl(&to_jsonl(&r)).unwrap();
                for kyoku in rep.meta().kyokus {
                    let states = rep
                        .kyoku_states(kyoku.kyoku_idx)
                        .unwrap_or_else(|e| panic!("{name} seed {seed} {v:?}: {e}"));
                    assert!(states.iter().all(|s| s.live_remaining < 200));
                }
            }
        }
        println!("{name}: yokoku {yokoku} (seen {seen}), yokoku tsumo {yokoku_tsumo}");
        assert!(yokoku > 0 && seen > 0 && yokoku_tsumo > 0, "{name}");
    }
}

/// 見る形の山の残りは、エンジンの残りと同じ（予告牌の取り置きは山から、予告牌のツモは山から引かない）
#[test]
fn the_view_counts_the_wall_like_the_engine() {
    let rules = speed(&presets::tenhou_yonma());
    let mut checked = 0;
    for seed in 0..games() {
        let log = play(&rules, seed);
        let rep = Replay::from_jsonl(&to_jsonl(&log)).unwrap();
        for kyoku in rep.meta().kyokus {
            let states = rep.kyoku_states(kyoku.kyoku_idx).unwrap();
            let ks: Vec<&Value> = log
                .iter()
                .filter(|e| e["kyoku_idx"] == kyoku.kyoku_idx)
                .collect();
            // 局の終わりの山の残り：最初の山の数 − 通常のツモ − 予告牌の取り置き（seen でない）+ 予告牌のツモ − 嶺上
            let pile = ks[0]["wall"]["pile"].as_array().unwrap().len() as i64;
            let count = |f: &dyn Fn(&Value) -> bool| ks.iter().filter(|e| f(e)).count() as i64;
            let used = count(&|e| e["type"] == "tsumo" && e["yokoku"] != true)
                + count(&|e| e["type"] == "yokoku" && e["seen"] == false);
            let want = pile - used - rules.wall.reserve() as i64;
            let last = states.last().unwrap();
            // 嶺上の数えは卓の形で違うので、嶺上のない局だけ比べる
            if count(&|e| e["type"] == "tsumo" && e["rinshan"] == true) == 0 {
                assert_eq!(i64::from(last.live_remaining), want, "seed {seed}");
                checked += 1;
            }
        }
    }
    assert!(checked > 0);
}

/// 版とルールは合わせる：スピードアップモードの卓 ↔ 1.1。モードを切った卓の牌譜には行も欄も出ない
#[test]
fn the_version_goes_with_the_mode() {
    let on = speed(&presets::tenhou_sanma());
    let off = presets::tenhou_sanma();
    assert!(check_version("1.1", &on).is_ok());
    assert!(check_version("0.6", &on).unwrap_err().0.contains("1.1"));
    assert!(
        check_version("1.1", &off)
            .unwrap_err()
            .0
            .contains("speed.enabled")
    );
    assert_eq!(format_version_for(&off), "0.6");
    assert_eq!(format_version_for(&presets::fever_sanma()), "0.9");
    let mut log = play(&on, 1);
    // モードを切った卓に書き替えると、行 yokoku を断る
    log[0]["format_version"] = "0.6".into();
    log[0]["rules"]["speed"]
        .as_object_mut()
        .expect("speed in the rules")
        .remove("enabled");
    if log.iter().any(|e| e["type"] == "yokoku") {
        let e = validate_full(&log).unwrap_err();
        assert!(e.0.contains("yokoku"), "{e}");
    }
}
