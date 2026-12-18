//! 「フィーバーリーチ」の印（FEVER_RULES_PLAN §19、オーナー 2026-12-16）：候補の印（`Kyoku::fever_reach`）・宣言の印（`Event::Reach`）・
//! 応じる側の選択肢・実際の発動（`Event::ReachAccepted`）が、いつも同じ答えになること。

#[path = "common/fever.rs"]
mod fever;

use fever::*;
use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::Kyoku;
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{act, choices};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::Tile;
use rand_chacha::ChaCha8Rng;
use rand_core::{RngCore, SeedableRng};

/// 最後の立直の行の印
fn declared(k: &Kyoku) -> Option<bool> {
    k.events()
        .iter()
        .rev()
        .find_map(|e| match e {
            Event::Reach { fever, .. } => Some(*fever),
            _ => None,
        })
        .expect("a reach")
}

/// 立直が成り立った行の印（成り立たなければ None）
fn accepted(k: &Kyoku, seat: u8) -> Option<Option<bool>> {
    k.events().iter().find_map(|e| match e {
        Event::ReachAccepted { actor, fever, .. } if *actor == seat => Some(*fever),
        _ => None,
    })
}

fn marks(k: &Kyoku, seat: u8) -> Vec<(String, Option<bool>)> {
    choices(k, seat)
        .iter()
        .filter(|c| c.starts_with("reach:"))
        .map(|c| (c.clone(), k.fever_reach(seat, c.parse().unwrap())))
        .collect()
}

#[derive(Default, Debug)]
struct Seen {
    plain: u32,
    marked: u32,
    double: u32,
    /// 同じ判断に、印のある候補とない候補が並んだ
    mixed: u32,
    ronned: u32,
    ronned_plain: u32,
    /// 立直している人が宣言牌に自動でロンした（`riichi.auto_win_after_riichi`）
    ronned_auto: u32,
    /// 印のない宣言牌を鳴けた（印のある宣言牌は鳴けない）
    called: u32,
    /// 7 が種類をまたいで 3 枚以上あるのに、どの種類も 3 枚ない立直（発動しない。オーナー 2026-12-17）
    across: u32,
}

/// 規則の文（FS §6、フィーバー三麻の値）から別に数え直した答え：`seat` が `cut` を切って立直するとフィーバーか・ダブルか。
/// エンジンの `fever_trigger` を使わず、見える手・副露・抜きのイベントから数える。2 つ目は、7 が種類をまたいでだけ 3 枚以上か
fn by_the_book(k: &Kyoku, seat: u8, cut: Tile) -> (Option<bool>, bool) {
    let mut held = k.concealed(seat);
    held.remove(held.iter().position(|t| *t == cut).expect("in the hand"));
    held.extend(k.melds(seat).iter().flat_map(|m| m.tiles.iter().copied()));
    let of = |p: char| {
        held.iter()
            .filter(|t| t.to_string().starts_with(&format!("7{p}")))
            .count()
    };
    let sevens = [of('m'), of('p'), of('s')];
    let pulled = |name: &str| {
        k.events()
            .iter()
            .filter(|e| matches!(e, Event::Kita { actor, pai, .. } if *actor == seat && pai.to_string() == name))
            .count()
    };
    let (m1, fi, ba) = (pulled("1m"), pulled("Fm"), pulled("Bm"));
    let a = sevens.iter().any(|&n| n >= 3);
    let b = m1 >= 2 && fi >= 1 && ba >= 1;
    let two = sevens.iter().filter(|&&n| n >= 3).count() >= 2;
    let all = (m1, fi, ba) == (4, 2, 2);
    let across = !a && sevens.iter().sum::<usize>() >= 3;
    ((a || b).then_some((a && b) || two || all), across)
}

/// 今の立直の候補を 1 つずつ、写しで試す：宣言する → 応じる側がロンできるなら、ロンと見送りの両方
fn check(k: &Kyoku, seat: u8, reaches: &[Action], seen: &mut Seen, at: &str) {
    let got: Vec<_> = reaches.iter().map(|a| k.fever_reach(seat, *a)).collect();
    if k.rules().fever.enabled() {
        for (a, mark) in reaches.iter().zip(&got) {
            let Action::Reach { tile, .. } = a else {
                unreachable!()
            };
            let (want, across) = by_the_book(k, seat, *tile);
            assert_eq!(*mark, want, "{at} {a}");
            seen.across += u32::from(across);
        }
    }
    seen.mixed += u32::from(got.iter().any(Option::is_some) && got.iter().any(Option::is_none));
    for (a, mark) in reaches.iter().zip(got) {
        let at = format!("{at} {a}");
        let mut after = k.clone();
        after.step(&[(seat, *a)]).unwrap();
        assert_eq!(declared(&after), mark, "{at}");
        let asked = after.decisions().to_vec();
        // 立直が通っていれば次の番に進んでいる。だれかに聞いているなら、まだ通っていない
        let waiting = !asked.is_empty() && accepted(&after, seat).is_none();
        let can = |c: &Action| asked.iter().any(|d| d.choices.contains(c));
        let mut passed = after.clone();
        if waiting {
            let calls = asked
                .iter()
                .flat_map(|d| &d.choices)
                .any(|c| matches!(c, Action::Pon(..) | Action::Daiminkan | Action::Chi(..)));
            assert!(!(calls && mark.is_some()), "{at}");
            seen.called += u32::from(calls);
            if can(&Action::Ron) {
                let acts: Vec<_> = asked
                    .iter()
                    .map(|d| {
                        let ron = d.choices.contains(&Action::Ron);
                        (d.seat, if ron { Action::Ron } else { Action::Pass })
                    })
                    .collect();
                let mut ron = after.clone();
                ron.step(&acts).unwrap();
                // 宣言の印は残り、立直は成り立たず、フィーバーにも入らない
                assert!(ron.is_done(), "{at}");
                assert_eq!(declared(&ron), mark, "{at}");
                assert_eq!(accepted(&ron, seat), None, "{at}");
                assert_eq!(ron.fever(), None, "{at}");
                *(if mark.is_some() {
                    &mut seen.ronned
                } else {
                    &mut seen.ronned_plain
                }) += 1;
            }
            let acts: Vec<_> = asked.iter().map(|d| (d.seat, Action::Pass)).collect();
            passed.step(&acts).unwrap();
        }
        // 立直している人のロンは自動（`riichi.auto_win_after_riichi`、2026-12-18）：宣言牌がロンされて局が終わったら、
        // 宣言の印は残り、立直は成り立たず、フィーバーにも入らない（上の選んだロンと同じ）
        // （フィーバーに入った後は全部が自動なので、立直が通っても局の終わりまで進み、後の和了がある。それは下で見る）
        if passed.is_done()
            && accepted(&passed, seat).is_none()
            && passed
                .events()
                .iter()
                .any(|e| matches!(e, Event::Hora { .. }))
        {
            assert_eq!(declared(&passed), mark, "{at}");
            assert_eq!(passed.fever(), None, "{at}");
            seen.ronned_auto += 1;
            continue;
        }
        assert_eq!(accepted(&passed, seat), Some(mark), "{at}");
        let fever = passed.fever().map(|f| (f.seat, f.double));
        // 立直が通った後、自動で進むうちの抜きで入る・ダブルに上がることがある（`kita.fever`、`fever.promote_on_kita`、2026-12-18）。
        // 入るのは、前から立直しているほかの席のこともある（その人の抜きも自動）
        let by_kita = passed.events().iter().rev().find_map(|e| match e {
            Event::Kita {
                actor,
                fever: Some(d),
                ..
            } => Some((*actor, *d)),
            _ => None,
        });
        let want = match (mark, by_kita) {
            (Some(d), k) => Some((seat, d || k == Some((seat, true)))),
            (None, k) => k,
        };
        assert_eq!(fever, want, "{at}");
        match mark {
            None => seen.plain += 1,
            Some(d) => {
                seen.marked += 1;
                seen.double += u32::from(d);
            }
        }
    }
}

/// 抜き・暗槓を多めに選ぶ無作為の局。立直できる判断のたびに、候補を全部試す
fn run(rules: &Rules, seeds: impl Iterator<Item = u64>) -> Seen {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut seen = Seen::default();
    for seed in seeds {
        let mut rng = ChaCha8Rng::seed_from_u64(seed);
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        while !g.is_over() {
            let k = g.current_kyoku();
            let mut acts = Vec::new();
            for d in g.decisions() {
                let reaches: Vec<Action> = d
                    .choices
                    .iter()
                    .copied()
                    .filter(|a| matches!(a, Action::Reach { .. }))
                    .collect();
                if !reaches.is_empty() {
                    check(k, d.seat, &reaches, &mut seen, &format!("seed {seed}"));
                }
                // 立直でない行動には印がない
                for a in d.choices.iter().filter(|a| !reaches.contains(a)) {
                    assert_eq!(k.fever_reach(d.seat, *a), None);
                }
                let pulls: Vec<Action> = d
                    .choices
                    .iter()
                    .copied()
                    .filter(|a| matches!(a, Action::Kita | Action::KitaTile(_) | Action::Ankan(_)))
                    .collect();
                let a = if !pulls.is_empty() && rng.next_u32() % 100 < 80 {
                    pulls[rng.next_u32() as usize % pulls.len()]
                } else if !reaches.is_empty() && rng.next_u32().is_multiple_of(2) {
                    // 半分は立直しないで打ち続ける（候補の形を多く見る）
                    let cuts: Vec<Action> = d
                        .choices
                        .iter()
                        .copied()
                        .filter(|a| matches!(a, Action::Dahai { .. }))
                        .collect();
                    cuts.get(rng.next_u32() as usize % cuts.len().max(1))
                        .copied()
                        .unwrap_or(reaches[0])
                } else {
                    let hand = k.concealed_counts(d.seat);
                    let melds = k.melds(d.seat).len() as u8;
                    greedy_choice(&mut rng, &d.choices, &hand, melds, &calc, 30)
                };
                acts.push((d.seat, a));
            }
            g.step(&acts).unwrap();
        }
    }
    seen
}

#[test]
fn the_marks_are_the_same_as_what_happens_in_random_kyoku() {
    // 種は、印のある宣言牌がロンされる局（41）・ダブルの局（4・175）・印のある候補とない候補が並ぶ局（101）が入るように 0〜1499 で測ったもの
    // （同じ種類の 7 を 3 枚の条件で測り直した、2026-12-17）
    // 2026-12-18：立直の人のロンは自動になり、選んだロンが減った。印のない宣言牌を選んでロンする局（206）と、印のある宣言牌を
    // 立直していない人が選んでロンする局（3285）を足した（0〜19999 で測った）
    let seen = if std::env::var_os("MJ_FULL").is_some() {
        run(&presets::fever_sanma(), 0..20_000)
    } else {
        run(
            &presets::fever_sanma(),
            (0..60).chain([101, 175, 206, 3285]),
        )
    };
    eprintln!("{seen:?}");
    for x in [
        seen.plain,
        seen.marked,
        seen.double,
        seen.mixed,
        seen.ronned,
        seen.ronned_plain,
        seen.called,
        seen.across,
    ] {
        assert!(x > 0, "{seen:?}");
    }
}

/// 天鳳三麻・雀魂三麻：立直に印が 1 つも付かない
#[test]
fn other_rules_have_no_marks() {
    for rules in [presets::tenhou_sanma(), presets::mjsoul_sanma()] {
        let seen = run(&rules, 0..8);
        assert!(seen.plain > 0 && seen.marked == 0, "{seen:?}");
    }
}

#[test]
fn the_mark_depends_on_the_tile_that_is_cut() {
    let check = |h: &str, seven: Option<bool>, other: Option<bool>| {
        let k = Setup::new(fever(), [h, J1, J2]).draws("4s").kyoku();
        let m = marks(&k, 0);
        let (a, b): (Vec<_>, Vec<_>) = m.iter().partition(|x| x.0.starts_with("reach:7"));
        assert!(!a.is_empty() && !b.is_empty(), "{m:?}");
        assert!(a.iter().all(|x| x.1 == seven), "{m:?}");
        assert!(b.iter().all(|x| x.1 == other), "{m:?}");
    };
    // 7p 3 枚ちょうど：3s・4s を切ればフィーバーリーチ、7p を切れば 2 枚になって普通の立直
    let h = "7pr 7pr 7pr 2p 3p 4p 6s 6s 6s 8s 8s 8s 3s";
    check(h, None, Some(false));
    // 7p 3 枚 ＋ 7s 3 枚：3s・4s を切ればダブル、7 を切ればシングル
    let h = "7pr 7pr 7pr 2p 3p 4p 7sr 7sr 7sr 8s 8s 8s 3s";
    check(h, Some(false), Some(true));
}

#[test]
fn the_mark_is_out_before_the_others_choose_and_stays_after_a_ron() {
    // 席 0 のフィーバーになる立直の宣言牌 2p を、席 1 がロンできる（f14_fever と同じ形）
    let hand = "7pr 7pr 7sr 7sr 7sr 2s 3s 4s 6s 6s 6s W W";
    let ron = "3p 4p 2s 3s 4s 6p 6p 6p 8p 8p 8p 4s 4s";
    let mut k = Setup::new(fever(), [hand, ron, J2]).draws("2p").kyoku();
    act(&mut k, 0, "reach:2p:tsumogiri");
    assert_eq!(choices(&k, 1), ["ron", "pass"]);
    assert!(matches!(
        k.events(),
        [
            ..,
            Event::Reach {
                actor: 0,
                fever: Some(false)
            },
            Event::Dahai { actor: 0, .. }
        ]
    ));
    act(&mut k, 1, "ron");
    assert_eq!((declared(&k), accepted(&k, 0)), (Some(false), None));
    assert_eq!(k.fever(), None);
}
