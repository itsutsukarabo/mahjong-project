//! 卓の状態（`Replay::kyoku_states` の `TableView`）の出す値が変わらないことの指紋（オーナー 2026-12-16）。
//! `view.rs` の残り枚数の数え方を `mj_core::wall_layout::WallTracker` に替える前の値で固定した。
//! 見本の牌譜と、天鳳三麻・雀魂三麻・フィーバー三麻の無作為の局（抜き・槓は選べるときに半分選ぶ）を、
//! 全情報・席視点版 3 つ・公開情報版で読み、全部のイベントの卓を JSON にして並べた sha256。
//! `TableView` の欄を足す・値を直すなど、わざと変えたときだけ、理由をコミットに書いて値を替える。
//! 2026-12-17：見本とフィーバー三麻の値を替えた（発動の条件を「同じ種類の 7 を 3 枚以上」に直し、局の中身が変わったため。FEVER_RULES_PLAN §23）
//! 2026-12-18：見本とフィーバー三麻の値を替えた（フィーバーのルールの卓に `hand_open`・`tsumo_hora` の欄を足し、フィーバー三麻の
//! プリセットに立直の後の和了の強制・抜きでの昇格・フィーバーの人の自動の暗槓と抜きを入れたため。LOG_FORMAT §4.7 の v0.9）。
//! 天鳳三麻・雀魂三麻の 4 つの値は変えていない

use mj_core::action::Action;
use mj_core::game::{Game, WallSource};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_core::wall::uniform_below;
use mj_log::schema::parse_events;
use mj_log::view::Replay;
use mj_log::write::{GameMeta, game_log};
use mj_log::{Viewer, parse_jsonl, redact, to_jsonl};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;
use serde_json::Value;
use sha2::{Digest, Sha256};

/// 牌譜の全部の局の卓を `h` に足し、卓の数を返す
fn add(h: &mut Sha256, jsonl: &str) -> usize {
    let r = Replay::from_events(parse_events(jsonl).unwrap()).unwrap();
    let mut n = 0;
    for k in r.meta().kyokus {
        for t in r.kyoku_states(k.kyoku_idx).unwrap() {
            h.update(serde_json::to_string(&t).unwrap());
            h.update(b"\n");
            n += 1;
        }
    }
    n
}

/// 全情報の牌譜と、そこから作る席視点版・公開情報版
fn add_all_views(h: &mut Sha256, log: &[Value]) -> usize {
    let mut n = add(h, &to_jsonl(log));
    for v in [
        Viewer::Seat(0),
        Viewer::Seat(1),
        Viewer::Seat(2),
        Viewer::Public,
    ] {
        n += add(h, &to_jsonl(&redact(log, v).unwrap()));
    }
    n
}

fn short(h: Sha256) -> String {
    hex::encode(h.finalize())[..16].to_string()
}

fn games(rules: &Rules, seeds: std::ops::Range<u64>) -> (usize, String) {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut h = Sha256::new();
    let mut n = 0;
    for seed in seeds {
        let mut rng = ChaCha8Rng::seed_from_u64(seed);
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        while !g.is_over() {
            let k = g.current_kyoku();
            let mut acts = Vec::new();
            for d in g.decisions() {
                let win = d
                    .choices
                    .iter()
                    .any(|a| matches!(a, Action::Ron | Action::Tsumo));
                let eager = d.choices.iter().find(|a| {
                    matches!(
                        a,
                        Action::Kita
                            | Action::KitaTile(_)
                            | Action::Ankan(_)
                            | Action::Kakan(_)
                            | Action::Daiminkan
                    )
                });
                let a = match eager {
                    Some(a) if !win && uniform_below(&mut rng, 2) == 0 => *a,
                    _ => greedy_choice(
                        &mut rng,
                        &d.choices,
                        &k.concealed_counts(d.seat),
                        k.melds(d.seat).len() as u8,
                        &calc,
                        30,
                    ),
                };
                acts.push((d.seat, a));
            }
            g.step(&acts).unwrap();
        }
        let meta = GameMeta::new(
            format!("fp-{seed}"),
            (0..3).map(|i| format!("p{i}")).collect(),
            "0.1.0".into(),
            "test".into(),
        );
        n += add_all_views(&mut h, &game_log(&g, &meta, &mut |k| format!("{k:032x}")));
    }
    (n, short(h))
}

#[test]
fn samples() {
    let mut h = Sha256::new();
    let mut n = 0;
    for s in [
        include_str!("../../../docs/spec/samples/sample_full.jsonl"),
        include_str!("../../../docs/spec/samples/fever_full.jsonl"),
    ] {
        n += add_all_views(&mut h, &parse_jsonl(s).unwrap());
    }
    for s in [
        include_str!("../../../docs/spec/samples/sample_public.jsonl"),
        include_str!("../../../docs/spec/samples/fever_public.jsonl"),
        include_str!("../../../docs/spec/samples/fever_seat1.jsonl"),
    ] {
        n += add(&mut h, s);
    }
    assert_eq!((n, short(h).as_str()), (1118, "d84238eff90e11fb"));
}

#[test]
fn tenhou_sanma_v1() {
    // 指紋は直す前の値で取った：凍結した名前で（2026-12-18 の三麻のルールの値の直しの前の値。凍結した名前、SANMA_RULES_FIX_PLAN §2）
    let (n, h) = games(&presets::tenhou_sanma_v1(), 0..6);
    assert_eq!((n, h.as_str()), (23325, "892a9ac11a25be1c"));
}

#[test]
fn mjsoul_sanma_v1() {
    let (n, h) = games(&presets::mjsoul_sanma_v1(), 0..6);
    assert_eq!((n, h.as_str()), (23325, "f73db26616d7fefd"));
}

// 直した値（D-173、2026-12-18）で取った指紋
#[test]
fn tenhou_sanma() {
    let (n, h) = games(&presets::tenhou_sanma(), 0..6);
    assert_eq!((n, h.as_str()), (23325, "13516d9a6c24e75e"));
}

#[test]
fn mjsoul_sanma() {
    let (n, h) = games(&presets::mjsoul_sanma(), 0..6);
    assert_eq!((n, h.as_str()), (23325, "13516d9a6c24e75e"));
}

#[test]
fn fever_sanma() {
    let (n, h) = games(&presets::fever_sanma(), 0..60);
    assert_eq!((n, h.as_str()), (32845, "6724de7b08cfb111"));
}
