//! 見えている事実（OBS_V3_DESIGN §J.10）：`kyoku::seen_facts`（イベント列だけから作る）。
//!
//! - 自己対戦の**全部の**判断の時点で、**全部の**席について、エンジンの本物の値（`Kyoku::seen_facts_engine`：`Player` の
//!   `nagashi`・`ippatsu`・`first_discard_done`・`riichi`・`pao`、局の `uninterrupted`・フィーバー）と同じ
//! - 隠れた牌（他家の配牌・他家のツモ・山・嶺上牌・めくっていない表示牌・裏ドラ）を書き換えたイベント列でも同じ
//! - 天鳳三麻・雀魂三麻・フィーバー三麻で、流し満貫・第 1 巡・一発の回数が 1 になる場面がそれぞれ 20 以上。ダブル立直も 20 以上
//!   （フィーバー三麻は局が少ないので `MJ_FULL=1` の時だけ：`MJ_FULL=1 cargo test --release -p mj-core --test seen_facts`、約 40 秒）
//!   （鳴き・槓・抜きを増やすため、判断の 1/4 は合法手から無作為に選ぶ。和了・立直は選べればいつも選ぶ）
//! - 包：大四喜の包の局（`win_situation.rs` の `win_now_v3_pays_pao_like_the_engine` と同じ）で、一手ごとに同じで、包の人が入る

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::Kyoku;
use mj_core::kyoku::{SeenFacts, seen_facts};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{Scenario, act, auto_until_seat};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{Tile, TileKind};
use mj_core::wall::uniform_below;
use mj_core::yaku::RiichiKind;
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

/// 席 `seat` から見えない牌を、全部 1m に書き換える
fn hide(events: &[Event], seat: u8) -> Vec<Event> {
    let x = Tile::new(TileKind::new(0).unwrap(), false).unwrap();
    events
        .iter()
        .map(|e| match e {
            Event::KyokuStart(k) => {
                let mut k = k.clone();
                for (s, h) in k.tehais.iter_mut().enumerate() {
                    if s != usize::from(seat) {
                        h.iter_mut().for_each(|t| *t = x);
                    }
                }
                k.pile.iter_mut().for_each(|t| *t = x);
                k.rinshan.iter_mut().for_each(|t| *t = x);
                k.ura_indicators.iter_mut().for_each(|t| *t = x);
                k.dora_indicators.iter_mut().skip(1).for_each(|t| *t = x);
                Event::KyokuStart(k)
            }
            Event::Tsumo { actor, rinshan, .. } if *actor != seat => Event::Tsumo {
                actor: *actor,
                pai: x,
                rinshan: *rinshan,
            },
            other => other.clone(),
        })
        .collect()
}

#[derive(Default, Debug)]
struct Count {
    checks: usize,
    nagashi: usize,
    first_turn: usize,
    ippatsu: usize,
    double: usize,
    pao: usize,
    riichi: usize,
}

fn full() -> bool {
    std::env::var_os("MJ_FULL").is_some()
}

fn run(rules: Rules, games: u64, double_needs_full: bool) -> Count {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut c = Count::default();
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0xfac7);
        while !g.is_over() {
            let k = g.current_kyoku();
            let n = k.scores().len() as u8;
            for s in 0..n {
                let want = k.seen_facts_engine(s);
                let have = seen_facts(&rules, k.events(), s);
                assert_eq!(
                    have,
                    want,
                    "seed {seed} seat {s} after {:?}",
                    k.events().last()
                );
                let hidden = seen_facts(&rules, &hide(k.events(), s), s);
                assert_eq!(
                    hidden, want,
                    "seed {seed} seat {s}: hidden tiles changed the facts"
                );
                c.checks += 1;
                let f: &SeenFacts = &have;
                c.nagashi += usize::from(f.nagashi[0]);
                c.first_turn += usize::from(f.first_turn);
                c.ippatsu += usize::from(f.ippatsu_draws > 0);
                c.double += usize::from(f.riichi[0] == RiichiKind::Double);
                c.riichi += usize::from(f.riichi[0] != RiichiKind::None);
                c.pao += usize::from(f.pao[0].is_some());
            }
            let mut acts = Vec::new();
            for d in g.decisions() {
                // 和了と立直は選べればいつも選ぶ（一発・ダブル立直を増やす）
                let win = d
                    .choices
                    .iter()
                    .find(|a| matches!(a, Action::Ron | Action::Tsumo | Action::Reach { .. }));
                let a = match win {
                    Some(a) => *a,
                    None if uniform_below(&mut rng, 4) == 0 => {
                        d.choices[uniform_below(&mut rng, d.choices.len() as u32) as usize]
                    }
                    None => greedy_choice(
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
            g.step(&acts).expect("legal step");
        }
    }
    eprintln!("{c:?}");
    for (name, v) in [
        ("nagashi", c.nagashi),
        ("first_turn", c.first_turn),
        ("ippatsu", c.ippatsu),
        (
            "double",
            if double_needs_full && !full() {
                20
            } else {
                c.double
            },
        ),
    ] {
        assert!(v >= 20, "{name}: {v}");
    }
    c
}

#[test]
fn seen_facts_match_the_engine_tenhou_sanma() {
    run(presets::tenhou_sanma(), 120, false);
}

#[test]
fn seen_facts_match_the_engine_mjsoul_sanma() {
    run(presets::mjsoul_sanma(), 120, false);
}

#[test]
fn seen_facts_match_the_engine_fever_sanma() {
    run(
        presets::fever_sanma(),
        if full() { 3000 } else { 300 },
        true,
    );
}

/// 四麻（席が 4 つ）でも同じ
#[test]
fn seen_facts_match_the_engine_yonma() {
    run(presets::test_yonma(), if full() { 120 } else { 40 }, true);
}

fn same_everywhere(rules: &Rules, k: &Kyoku) {
    for s in 0..k.scores().len() as u8 {
        assert_eq!(
            seen_facts(rules, k.events(), s),
            k.seen_facts_engine(s),
            "seat {s}"
        );
    }
}

/// 包（大四喜。席 1 が東・西・南・北をポン、北は席 2 から）：一手ごとにエンジンと同じで、席 1 の包の人は席 2
#[test]
fn seen_facts_follow_pao() {
    let s0 = "E S 1m 9m 2p 6p 3s 7s P F C 1s 2s";
    let s1 = "E E S S W W N N 9p 4p 5p 9s 9m";
    let s2 = "W N 1p 5p 7p 3s 4s 8s P F C 6s 8p";
    for rules in [presets::tenhou_sanma(), presets::mjsoul_sanma()] {
        let mut k = Scenario::new(rules.clone(), &[s0, s1, s2])
            .draws("8s 6p 7p 7s 4s 2p 3p 9p")
            .kyoku();
        for (seat, a) in [
            (0, "dahai:E"),
            (1, "pon:E,E"),
            (1, "dahai:9m"),
            (2, "dahai:W"),
            (1, "pon:W,W"),
            (1, "dahai:9s"),
        ] {
            same_everywhere(&rules, &k);
            act(&mut k, seat, a);
        }
        assert!(auto_until_seat(&mut k, 0));
        for (seat, a) in [
            (0, "dahai:S"),
            (1, "pon:S,S"),
            (1, "dahai:5p"),
            (2, "dahai:N"),
            (1, "pon:N,N"),
        ] {
            same_everywhere(&rules, &k);
            assert_eq!(seen_facts(&rules, k.events(), 1).pao[0], None);
            act(&mut k, seat, a);
        }
        same_everywhere(&rules, &k);
        // 席 1 から見て自分（相対 0）の包の人は相対 1（席 2）。席 0 から見て相対 1（席 1）の包の人は相対 2（席 2）
        assert_eq!(
            seen_facts(&rules, k.events(), 1).pao,
            [Some(1), None, None, None]
        );
        assert_eq!(
            seen_facts(&rules, k.events(), 0).pao,
            [None, Some(2), None, None]
        );
        assert_eq!(
            seen_facts(&rules, k.events(), 2).pao,
            [None, None, Some(0), None]
        );
    }
}
