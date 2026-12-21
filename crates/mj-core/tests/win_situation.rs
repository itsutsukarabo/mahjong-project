//! 和了の状況（FEVER_RULES_PLAN §25 の 2・3・4・5、OBS_V3_DESIGN §D.1 の 4a・5・7・8）。
//!
//! - `Kyoku::win_situation` と `SeatView::win_now_with_ura`（＝ `win_now_v3` に裏ドラの表示牌を足したもの）で、自己対戦の**全部の**
//!   和了（一発・海底・河底・嶺上・槍槓・天和・地和・ダブル立直・裏ドラ・包を含む）の点の移動・点数の区分・局の後の順位が、
//!   エンジンの牌譜と同じ（`outlook_win.rs` の `win_now` は、これらの付いた和了を比べない）。ダブロンは 2 人目の本場・供託の扱いが
//!   違うので、1 人目だけを比べる
//! - レーキのあるルール（フィーバー三麻）では `gain` ＋ この和了の分のレーキ（局の終わりの `rake`）＝ 牌譜の `deltas`
//! - `win_now_v3` は、裏ドラの付かない和了では、裏ドラを足した版と同じ
//! - 状況の立直がダブル立直なのは、和了の役にダブル立直があるときだけ
//! - `yaku_now`：`ron` は `has_yaku_now` と同じ。立直・河底・槍槓のないロンの選択肢があれば `ron`、
//!   立直・海底・嶺上・天和地和のないツモの選択肢があれば `tsumo` が true。門前なら `tsumo` はいつも true

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, TableState, WallSource, ranks};
use mj_core::kyoku::{TableView, limit_class};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{Scenario, act, auto_until_seat};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::TileKind;
use mj_core::wall::uniform_below;
use mj_core::yaku::{RiichiKind, Yaku};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;
use std::collections::BTreeMap;

#[derive(Default, Debug)]
struct Seen {
    wins: usize,
    compared: usize,
    yaku: BTreeMap<&'static str, usize>,
    pao: usize,
    yaku_now: usize,
    /// レーキを払った和了（gain ＋ レーキ ＝ deltas で比べた数）
    raked: usize,
    /// 自動の和了が先に起きて比べなかった手番（フィーバー三麻だけ）
    auto_first: usize,
}

fn check(rules: Rules, games: u64) -> Seen {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut seen = Seen::default();
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0x51d);
        while !g.is_over() {
            let start = g.state().clone();
            let k = g.current_kyoku();
            let mut want = Vec::new();
            let mut acts = Vec::new();
            for d in g.decisions() {
                let win = d
                    .choices
                    .iter()
                    .any(|a| matches!(a, Action::Ron | Action::Tsumo));
                // 槓・抜きは選べるとき半分選ぶ（嶺上・槍槓・北へのロンを増やす）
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
                let v = k.seat_view(d.seat);
                // 役があるか（13 枚形の手で）
                let sit = k.win_situation(d.seat);
                for c in &d.choices {
                    let Some(s) = &sit else { continue };
                    let plain = s.riichi == RiichiKind::None && !s.ippatsu;
                    match c {
                        Action::Ron if plain && !s.houtei && !s.chankan => {
                            let y = v.yaku_now(&rules, &v.hand);
                            assert_eq!(y.ron, v.has_yaku_now(&rules, &v.hand));
                            assert!(y.ron && y.tsumo, "seed {seed}: ron offered, {y:?}");
                            seen.yaku_now += 1;
                        }
                        Action::Tsumo if plain && !s.haitei && !s.rinshan && !s.first_draw => {
                            if let Some(Event::Tsumo { pai, .. }) = k.events().last() {
                                let mut h = v.hand;
                                h[pai.kind().index()] -= 1;
                                let y = v.yaku_now(&rules, &h);
                                assert!(y.tsumo, "seed {seed}: tsumo offered, {y:?}");
                                assert_eq!(y.ron, v.has_yaku_now(&rules, &h));
                                seen.yaku_now += 1;
                            }
                        }
                        _ => {}
                    }
                }
                if matches!(a, Action::Tsumo | Action::Ron) {
                    let t = TableView {
                        start: start.clone(),
                        scores: k.scores().to_vec(),
                        kyotaku: k.kyotaku(),
                        seat: d.seat,
                    };
                    want.push((d.seat, v, t, sit.expect("a win decision has a situation")));
                }
                acts.push((d.seat, a));
            }
            let before = g.current_kyoku().events().len();
            g.step(&acts).expect("legal step");
            if want.is_empty() {
                continue;
            }
            let done = g.recently_finished();
            let kk = done.last().unwrap_or_else(|| g.current_kyoku());
            let horas: Vec<_> = kk.events()[before..]
                .iter()
                .filter_map(|e| match e {
                    Event::Hora(h) => Some(h.clone()),
                    _ => None,
                })
                .collect();
            seen.wins += horas.len();
            // ダブロンの 2 人目からは本場・供託の扱いが違う（win_now は 1 人で和了したとして数える）ので、1 人目だけ
            let Some(h) = horas.first() else { continue };
            // フィーバー三麻では、自動の和了（フィーバーの人）が判断の和了より先に起きる手番がある。その手番は比べない（数える）
            let Some((seat, v, t, sit)) = want.iter().find(|w| w.0 == h.actor) else {
                assert!(
                    rules.fever.enabled(),
                    "seed {seed}: the winner chose to win"
                );
                seen.auto_first += 1;
                continue;
            };
            let s = usize::from(*seat);
            let loser = (h.target != h.actor).then_some(h.target);
            let w = h.pai.kind();
            let mut hand = v.hand;
            if loser.is_none() {
                hand[w.index()] -= 1;
            }
            let red = loser.is_some() && h.pai.is_red();
            let ura: Vec<TileKind> = h.ura_indicators.iter().map(|x| x.kind()).collect();
            let got = v
                .win_now_with_ura(&rules, t, &hand, w, loser, red, sit, &ura)
                .unwrap_or_else(|| panic!("seed {seed}: engine won but win_now_v3 has no yaku"));
            let has = |y: Yaku| h.yaku.iter().any(|i| i.yaku == y);
            if horas.len() == 1 {
                // レーキのあるルール（フィーバー三麻）：`gain` はこの和了の分のレーキを引いた後、牌譜の `deltas` はレーキの前。
                // 和了の判断（自動でない和了）は局を終わらせるので、その分は局の終わりの `rake`（席ごと）
                let rake = kk.events()[before..]
                    .iter()
                    .find_map(|e| match e {
                        Event::KyokuEnd(end) => Some(end.rake.as_ref().map_or(0, |r| r[s])),
                        _ => None,
                    })
                    .expect("a win by decision ends the kyoku");
                seen.raked += usize::from(rake != 0);
                assert_eq!(
                    got.gain + rake,
                    h.deltas[s],
                    "seed {seed}: points moved {:?} han {} fu {} loser {loser:?} sit {sit:?} got {got:?}",
                    h.yaku,
                    h.han,
                    h.fu
                );
                let (ended, rk) = if g.is_over() {
                    (true, g.end().expect("end").ranks.clone())
                } else {
                    (false, ranks(&h.scores))
                };
                assert_eq!(got.ends, ended, "seed {seed}: ends");
                assert_eq!(got.rank_after, rk[s], "seed {seed}: rank after");
            }
            assert_eq!(got.limit_class, limit_class(h.limit), "seed {seed}: limit");
            assert_eq!(got.yakuman, h.yakuman > 0);
            if h.pao.is_some() {
                assert_eq!(sit.pao_seat(), h.pao, "seed {seed}: pao");
            }
            assert_eq!(
                sit.riichi == RiichiKind::Double,
                has(Yaku::DoubleRiichi),
                "seed {seed}: double riichi"
            );
            if !has(Yaku::Ura) {
                assert_eq!(
                    v.win_now_v3(&rules, t, &hand, w, loser, red, sit),
                    Some(got),
                    "seed {seed}: no ura"
                );
            }
            seen.compared += 1;
            seen.pao += usize::from(h.pao.is_some());
            for (y, name) in [
                (Yaku::Ippatsu, "ippatsu"),
                (Yaku::Haitei, "haitei"),
                (Yaku::Houtei, "houtei"),
                (Yaku::Rinshan, "rinshan"),
                (Yaku::Chankan, "chankan"),
                (Yaku::Tenhou, "tenhou"),
                (Yaku::Chiihou, "chiihou"),
                (Yaku::DoubleRiichi, "double_riichi"),
                (Yaku::Ura, "ura"),
            ] {
                if has(y) {
                    *seen.yaku.entry(name).or_insert(0) += 1;
                }
            }
        }
    }
    seen
}

fn run(rules: Rules, games: u64) -> Seen {
    let seen = check(rules, games);
    println!("{seen:?}");
    // 状況の欄のどれも、実際の和了で 1 回以上比べている
    for y in [
        "ippatsu",
        "haitei",
        "houtei",
        "rinshan",
        "chankan",
        "double_riichi",
        "ura",
    ] {
        assert!(
            seen.yaku.get(y).copied().unwrap_or(0) > 0,
            "no {y} in {seen:?}"
        );
    }
    assert!(seen.yaku_now > 100, "{seen:?}");
    seen
}

#[test]
fn win_now_v3_matches_every_win_tenhou_sanma() {
    run(presets::tenhou_sanma(), 300);
}

#[test]
fn win_now_v3_matches_every_win_mjsoul_sanma() {
    run(presets::mjsoul_sanma(), 300);
}

#[test]
fn win_now_v3_matches_every_win_frozen_presets() {
    run(presets::tenhou_sanma_v1(), 400);
    run(presets::mjsoul_sanma_v1(), 400);
}

/// フィーバー三麻（レーキあり。`gain` ＋ この和了の分のレーキ ＝ 牌譜の `deltas`、オーナー 2026-12-20 の案 (i)）。
/// 立直の和了は自動（フィーバー）で判断がないので、状況の役（一発など）の数は求めない
#[test]
fn win_now_v3_matches_every_win_fever_sanma() {
    let seen = check(presets::fever_sanma(), 1500);
    println!("{seen:?}");
    assert!(seen.compared > 200 && seen.raked > 200, "{seen:?}");
}

#[test]
fn win_now_v3_matches_every_win_yonma() {
    run(presets::test_yonma(), 150);
}

/// 包（大四喜。席 1 が東・西・南・北をポン、北は席 2 から）のツモ：状況に包の人が入り、点は責任払いの分け方（天鳳は全額、
/// 雀魂は包の役満の分だけ）で牌譜と同じ（rules_kyoku.rs の pao_daisuushii と同じ局）
#[test]
fn win_now_v3_pays_pao_like_the_engine() {
    let s0 = "E S 1m 9m 2p 6p 3s 7s P F C 1s 2s";
    let s1 = "E E S S W W N N 9p 4p 5p 9s 9m";
    let s2 = "W N 1p 5p 7p 3s 4s 8s P F C 6s 8p";
    for rules in [presets::tenhou_sanma(), presets::mjsoul_sanma()] {
        let mut k = Scenario::new(rules.clone(), &[s0, s1, s2])
            .draws("8s 6p 7p 7s 4s 2p 3p 9p")
            .kyoku();
        act(&mut k, 0, "dahai:E");
        act(&mut k, 1, "pon:E,E");
        act(&mut k, 1, "dahai:9m");
        act(&mut k, 2, "dahai:W");
        act(&mut k, 1, "pon:W,W");
        act(&mut k, 1, "dahai:9s");
        assert!(auto_until_seat(&mut k, 0));
        act(&mut k, 0, "dahai:S");
        act(&mut k, 1, "pon:S,S");
        act(&mut k, 1, "dahai:5p");
        act(&mut k, 2, "dahai:N");
        act(&mut k, 1, "pon:N,N");
        act(&mut k, 1, "dahai:4p");
        assert!(auto_until_seat(&mut k, 1));
        let sit = k.win_situation(1).expect("tsumo decision");
        assert_eq!(sit.pao_seat(), Some(2));
        let v = k.seat_view(1);
        let t = TableView {
            start: TableState::start(&rules),
            scores: k.scores().to_vec(),
            kyotaku: k.kyotaku(),
            seat: 1,
        };
        let Some(Event::Tsumo { pai, .. }) = k.events().last().cloned() else {
            panic!("tsumo")
        };
        let mut hand = v.hand;
        hand[pai.kind().index()] -= 1;
        let got = v
            .win_now_v3(&rules, &t, &hand, pai.kind(), None, false, &sit)
            .expect("daisuushii");
        act(&mut k, 1, "tsumo");
        let h = k
            .events()
            .iter()
            .rev()
            .find_map(|e| match e {
                Event::Hora(h) => Some(h.clone()),
                _ => None,
            })
            .expect("hora");
        assert_eq!(h.pao, Some(2));
        assert_eq!(got.gain, h.deltas[1], "{h:?}");
        assert!(got.yakuman);
    }
}
