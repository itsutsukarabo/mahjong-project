//! 和了の状況（OBS_V3_DESIGN §J.11b、オーナー 2026-12-20）：`kyoku::seen_win_situation`（イベント列だけから作る）。
//!
//! - 自己対戦（天鳳三麻・雀魂三麻・フィーバー三麻、凍結の v1 の 2 つ）の**全部の**判断の時点で、**全部の**席について、エンジンの
//!   `Kyoku::win_situation`（本物の和了の評価と同じ `situation_for`）と同じ。和了を選ぶ場面でない席は両方 None
//! - 隠れた牌（他家の配牌・他家のツモ・山・嶺上牌・めくっていない表示牌・裏ドラ）を書き換えたイベント列でも同じ
//! - 海底・河底・嶺上・槍槓・一発・天和地和の場面・包が、それぞれ実際に出ること（数は `MJ_FULL=1` で 20 倍）
//!   （和了は 1/4 だけ選び、立直はいつも、槓・抜きは半分選ぶ。ほかの判断の 1/4 は合法手から無作為）
//! - 包：大四喜の包の局（`seen_facts.rs` の `seen_facts_follow_pao` と同じ）で、一手ごとに同じ。席 1 の手番で包の記録（席 2）が入る

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::{Kyoku, seen_win_situation};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{Scenario, act, auto_until_seat};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{Tile, TileKind};
use mj_core::wall::uniform_below;
use mj_core::yaku::RiichiKind;
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

/// 席 `seat` から見えない牌を、全部 1m に書き換える（`seen_facts.rs` と同じ）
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
    some: usize,
    haitei: usize,
    houtei: usize,
    rinshan: usize,
    chankan: usize,
    first_draw: usize,
    ippatsu: usize,
    double: usize,
    pao: usize,
}

/// 対局の数（`MJ_FULL=1` で 20 倍。DEV_SETUP §6.2.8）
fn games(n: u64) -> u64 {
    if std::env::var("MJ_FULL").is_ok_and(|v| v == "1") {
        n * 20
    } else {
        n
    }
}

fn same_for_all(rules: &Rules, k: &Kyoku, at: &str, c: &mut Count) {
    for s in 0..k.scores().len() as u8 {
        let want = k.win_situation(s);
        let have = seen_win_situation(rules, k.events(), s);
        assert_eq!(have, want, "{at} seat {s} after {:?}", k.events().last());
        let hidden = seen_win_situation(rules, &hide(k.events(), s), s);
        assert_eq!(hidden, want, "{at} seat {s}: hidden tiles changed it");
        c.checks += 1;
        if let Some(w) = &have {
            c.some += 1;
            c.haitei += usize::from(w.haitei);
            c.houtei += usize::from(w.houtei);
            c.rinshan += usize::from(w.rinshan);
            c.chankan += usize::from(w.chankan);
            c.first_draw += usize::from(w.first_draw);
            c.ippatsu += usize::from(w.ippatsu);
            c.double += usize::from(w.riichi == RiichiKind::Double);
            c.pao += usize::from(!w.pao.is_empty());
        }
    }
}

fn run(rules: Rules, games: u64) -> Count {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut c = Count::default();
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0x5e1);
        while !g.is_over() {
            let k = g.current_kyoku();
            same_for_all(&rules, k, &format!("seed {seed}"), &mut c);
            let mut acts = Vec::new();
            for d in g.decisions() {
                let pick = |f: fn(&Action) -> bool| d.choices.iter().copied().find(f);
                let win = pick(|a| matches!(a, Action::Ron | Action::Tsumo));
                let reach = pick(|a| matches!(a, Action::Reach { .. }));
                let pull = pick(|a| {
                    matches!(
                        a,
                        Action::Ankan(_)
                            | Action::Kakan(_)
                            | Action::Daiminkan
                            | Action::Kita
                            | Action::KitaTile(_)
                    )
                });
                let a = match (win, reach, pull) {
                    (Some(a), _, _) if uniform_below(&mut rng, 4) == 0 => a,
                    (_, Some(a), _) => a,
                    (_, _, Some(a)) if uniform_below(&mut rng, 2) == 0 => a,
                    _ if uniform_below(&mut rng, 4) == 0 => {
                        d.choices[uniform_below(&mut rng, d.choices.len() as u32) as usize]
                    }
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
            g.step(&acts).expect("legal step");
        }
    }
    c
}

fn check(name: &str, rules: Rules, n: u64) -> Count {
    let c = run(rules, games(n));
    eprintln!("{name} {c:?}");
    for (what, v) in [
        ("some", c.some),
        ("haitei", c.haitei),
        ("houtei", c.houtei),
        ("rinshan", c.rinshan),
        ("first_draw", c.first_draw),
        ("ippatsu", c.ippatsu),
    ] {
        assert!(v > 0, "{name}: {what} がない {c:?}");
    }
    c
}

#[test]
fn seen_win_situation_matches_the_engine_tenhou_sanma() {
    let c = check("tenhou_sanma", presets::tenhou_sanma(), 150);
    assert!(c.chankan > 0, "{c:?}");
}

#[test]
fn seen_win_situation_matches_the_engine_mjsoul_sanma() {
    let c = check("mjsoul_sanma", presets::mjsoul_sanma(), 150);
    assert!(c.chankan > 0, "{c:?}");
}

#[test]
fn seen_win_situation_matches_the_engine_fever_sanma() {
    check("fever_sanma", presets::fever_sanma(), 600);
}

/// 包（大四喜。席 1 が東・西・南・北をポン、北は席 2 から）：一手ごとにエンジンと同じで、席 1 の次の手番で包の記録が入る
#[test]
fn seen_win_situation_follows_pao() {
    let s0 = "E S 1m 9m 2p 6p 3s 7s P F C 1s 2s";
    let s1 = "E E S S W W N N 9p 4p 5p 9s 9m";
    let s2 = "W N 1p 5p 7p 3s 4s 8s P F C 6s 8p";
    for rules in [presets::tenhou_sanma(), presets::mjsoul_sanma()] {
        let mut c = Count::default();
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
            same_for_all(&rules, &k, "pao", &mut c);
            act(&mut k, seat, a);
        }
        assert!(auto_until_seat(&mut k, 0));
        for (seat, a) in [
            (0, "dahai:S"),
            (1, "pon:S,S"),
            (1, "dahai:5p"),
            (2, "dahai:N"),
            (1, "pon:N,N"),
            (1, "dahai:9p"),
        ] {
            same_for_all(&rules, &k, "pao", &mut c);
            act(&mut k, seat, a);
        }
        same_for_all(&rules, &k, "pao", &mut c);
        // 席 1 の次の手番（ツモの後）まで進める：席 1 の和了の状況に包の記録（大四喜、席 2）が入る
        assert!(auto_until_seat(&mut k, 1));
        same_for_all(&rules, &k, "pao", &mut c);
        let w = k.win_situation(1).expect("席 1 の手番");
        assert_eq!(w.pao.iter().map(|&(_, s)| s).collect::<Vec<_>>(), [2]);
        assert!(c.pao > 0, "{c:?}");
    }
}

/// 凍結の版（天鳳三麻 v1・雀魂三麻 v1）でも同じ
#[test]
fn seen_win_situation_matches_the_engine_frozen_v1() {
    check("tenhou_sanma_v1", presets::tenhou_sanma_v1(), 60);
    check("mjsoul_sanma_v1", presets::mjsoul_sanma_v1(), 60);
}
