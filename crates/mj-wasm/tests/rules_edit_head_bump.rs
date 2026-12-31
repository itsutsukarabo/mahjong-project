//! 頭ハネ（同時に和了できる人数 1、`calls.max_ron = 1`）を詳細設定から選んだ時の対局（オーナー 2026-12-31 の列の 2）。
//! 詳細設定の表（`rules/edit/table.toml`）で選べること、`rules_full` で作ったルールの局で、2 人がロンできる時に
//! 放銃者の下家に近い 1 人だけが和了ること（放銃者の席を替えて、三麻と四麻で）。近い人が見送れば、次の人が和了る

use mj_core::event::Event;
use mj_core::kyoku::Kyoku;
use mj_core::rules::Rules;
use mj_core::scenario::{Scenario, act};
use mj_wasm::rules_edit::{Edits, Table};

/// 放銃する手（ツモ 8p の後に 4s を切る）と、4s で和了れる 2 つの手（一気通貫・場風の東）
const DISCARDER: &str = "4s 1m 9m 2p 6p 9p 3s 7s S W F F C";
const RON_A: &str = "1p 2p 3p 4p 5p 6p 7p 8p 9p 2s 3s 5s 5s";
const RON_B: &str = "1s 2s 3s 1m 1m 1m 9m 9m 9m E E E 4s";
/// 四麻の 4 人目（聴牌していない）
const OTHER: &str = "2m 3m 4m 6m 7m 8m 2p 5p 8p N N W C";

fn rules(base: &str, max_ron: Option<i64>) -> Rules {
    let mut e = Edits::new();
    if let Some(n) = max_ron {
        e.insert("calls.max_ron".into(), toml::Value::Integer(n));
    }
    Table::repo().rules_full(base, &e).expect("rules")
}

/// 親 `oya` が 4s を切り、下家から順に RON_A・RON_B（四麻は 4 人目に OTHER）を持つ局。答え（席 → ロンか見送りか）で 1 回進めた局
fn after_discard(r: Rules, oya: u8, answer: impl Fn(u8) -> &'static str) -> (Kyoku, Vec<u8>) {
    let n = r.table.num_players;
    let mut hands = vec![""; usize::from(n)];
    hands[usize::from(oya)] = DISCARDER;
    hands[usize::from((oya + 1) % n)] = RON_A;
    hands[usize::from((oya + 2) % n)] = RON_B;
    if n == 4 {
        hands[usize::from((oya + 3) % n)] = OTHER;
    }
    let mut k = Scenario::new(r, &hands).oya(oya).draws("8p").kyoku();
    act(&mut k, oya, "dahai:4s");
    let asked: Vec<u8> = k.decisions().iter().map(|d| d.seat).collect();
    let acts: Vec<_> = asked
        .iter()
        .map(|&s| (s, answer(s).parse().unwrap()))
        .collect();
    k.step(&acts).unwrap();
    (k, asked)
}

fn hora_seats(k: &Kyoku) -> Vec<u8> {
    k.events()
        .iter()
        .filter_map(|e| match e {
            Event::Hora(h) => Some(h.actor),
            _ => None,
        })
        .collect()
}

#[test]
fn the_detailed_settings_offer_one_winner() {
    let t = Table::repo();
    for base in ["tenhou-sanma", "tenhou-yonma"] {
        // 選べる値に 1 があり、選ぶと validate を通る（今の基本の値は 2：三麻は両方、四麻はダブロンまで）
        assert!(
            t.rules_full(base, &Edits::new()).unwrap().calls.max_ron >= 2,
            "{base}"
        );
        assert_eq!(rules(base, Some(1)).calls.max_ron, 1, "{base}");
    }
}

#[test]
fn with_one_winner_only_the_nearest_downstream_ron_wins() {
    for base in ["tenhou-sanma", "tenhou-yonma"] {
        let n = rules(base, None).table.num_players;
        for oya in 0..n {
            let near = (oya + 1) % n;
            let far = (oya + 2) % n;
            // 今の基本の値：2 人とも和了る（ダブロン）
            let (k, asked) = after_discard(rules(base, None), oya, |_| "ron");
            assert_eq!(asked.len(), 2, "{base} 親 {oya}：2 人に聞く");
            assert_eq!(hora_seats(&k), vec![near, far], "{base} 親 {oya}：ダブロン");
            // 頭ハネ：2 人がロンしても、放銃者の下家に近い 1 人だけ
            let (k, asked) = after_discard(rules(base, Some(1)), oya, |_| "ron");
            assert_eq!(asked.len(), 2, "{base} 親 {oya}：頭ハネでも 2 人に聞く");
            assert_eq!(
                hora_seats(&k),
                vec![near],
                "{base} 親 {oya}：頭ハネは下家に近い人"
            );
            // 近い人が見送れば、遠い人が和了る
            let (k, _) = after_discard(rules(base, Some(1)), oya, |s| {
                if s == near { "pass" } else { "ron" }
            });
            assert_eq!(hora_seats(&k), vec![far], "{base} 親 {oya}：近い人が見送り");
        }
    }
}
