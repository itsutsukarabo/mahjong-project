//! 観測の新しい版（OBS_V2_PLAN §7 の 4）：ロン・ツモの判断の欄（`SeatView::win_now`）が、エンジンで実際に和了した局の
//! 点の移動（供託・本場を含む）・点数の区分・局の後の順位・半荘の終わりと同じになること。
//! 一発・海底・河底・嶺上・槍槓・天和・地和・ダブル立直・裏ドラが付いた和了とダブロンは、欄が見ない（近似）ので比べない

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource, ranks};
use mj_core::kyoku::{TableView, limit_class};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_core::yaku::Yaku;
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

#[derive(Default, Debug)]
struct Seen {
    tsumo: usize,
    ron: usize,
    riichi: usize,
    ends: usize,
    rank_up: usize,
    skipped: usize,
    outlook: usize,
}

fn check(rules: Rules, games: u64) -> Seen {
    let n = rules.table.num_players;
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut seen = Seen::default();
    let mut outlook_checked = 0usize;
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0x0b5);
        while !g.is_over() {
            let start = g.state().clone();
            let k = g.current_kyoku();
            // 和了できる判断の、和了の前の見込み（席ごと）
            let mut want = Vec::new();
            let acts: Vec<_> = g
                .decisions()
                .iter()
                .map(|d| {
                    let hand = k.concealed_counts(d.seat);
                    let melds = k.melds(d.seat).len() as u8;
                    let a = greedy_choice(&mut rng, &d.choices, &hand, melds, &calc, 30);
                    if matches!(a, Action::Tsumo | Action::Ron) {
                        let v = k.seat_view(d.seat);
                        let ev = k.events();
                        let riichi = ev.iter().any(
                            |e| matches!(e, Event::ReachAccepted { actor, .. } if *actor == d.seat),
                        );
                        let (w, loser, red) = match (a, ev.last()) {
                            (Action::Tsumo, Some(Event::Tsumo { pai, .. })) => {
                                (Some(pai.kind()), None, false)
                            }
                            (Action::Ron, Some(Event::Dahai { actor, pai, .. })) => {
                                (Some(pai.kind()), Some(*actor), pai.is_red())
                            }
                            _ => (None, None, false),
                        };
                        if let Some(w) = w {
                            let mut h = v.hand;
                            if loser.is_none() {
                                h[w.index()] -= 1;
                            }
                            let t = TableView {
                                start: start.clone(),
                                scores: k.scores().to_vec(),
                                kyotaku: k.kyotaku(),
                                seat: d.seat,
                            };
                            // 聴牌の候補の欄（win_outlook）のダマの列は、待ちごとの win_now を見えない枚数で重み付けした平均と同じ
                            if !riichi {
                                let way = loser.map_or(0, |l| usize::from((l + n - d.seat) % n));
                                let o = v.win_outlook(&rules, &t, &h, false).expect("tenpai");
                                let unseen = v.unseen();
                                let now = ranks(&t.scores)[usize::from(d.seat)];
                                let (mut ws, mut up, mut ends, mut rank) = (0f32, 0f32, 0f32, 0f32);
                                for x in
                                    mj_core::agari::mask_kinds(mj_core::agari::waits(&h, v.closed))
                                {
                                    let c = f32::from(unseen[x.index()]);
                                    if c == 0.0 {
                                        continue;
                                    }
                                    ws += c;
                                    match v.win_now(&rules, &t, &h, x, loser, false, false) {
                                        Some(r) => {
                                            up += c * f32::from(u8::from(r.rank_change > 0));
                                            ends += c * f32::from(u8::from(r.ends));
                                            rank += c * f32::from(r.rank_after);
                                        }
                                        None => rank += c * f32::from(now),
                                    }
                                }
                                if ws > 0.0 {
                                    let s = o[way][0];
                                    assert!(
                                        (s.up - up / ws).abs() < 1e-5,
                                        "seed {seed}: outlook up"
                                    );
                                    assert!(
                                        (s.ends - ends / ws).abs() < 1e-5,
                                        "seed {seed}: outlook ends"
                                    );
                                    assert!(
                                        (s.rank - rank / ws).abs() < 1e-5,
                                        "seed {seed}: outlook rank"
                                    );
                                    outlook_checked += 1;
                                }
                            }
                            want.push((
                                d.seat,
                                v.win_now(&rules, &t, &h, w, loser, riichi, red),
                                riichi,
                                loser,
                            ));
                        }
                    }
                    (d.seat, a)
                })
                .collect();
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
            if horas.len() != 1 || want.len() != 1 {
                seen.skipped += 1;
                continue;
            }
            let h = &horas[0];
            let (seat, got, riichi, loser) = want.pop().expect("one");
            assert_eq!(h.actor, seat);
            let special = h.yaku.iter().any(|y| {
                matches!(
                    y.yaku,
                    Yaku::Ippatsu
                        | Yaku::Haitei
                        | Yaku::Houtei
                        | Yaku::Rinshan
                        | Yaku::Chankan
                        | Yaku::Tenhou
                        | Yaku::Chiihou
                        | Yaku::DoubleRiichi
                        | Yaku::Ura
                )
            });
            if special {
                seen.skipped += 1;
                continue;
            }
            let got =
                got.unwrap_or_else(|| panic!("seed {seed}: engine won but win_now has no yaku"));
            let s = usize::from(seat);
            assert_eq!(
                got.gain, h.deltas[s],
                "seed {seed}: points moved {:?} han {} fu {} riichi {riichi} loser {loser:?} got {got:?}",
                h.yaku, h.han, h.fu
            );
            assert_eq!(got.limit_class, limit_class(h.limit), "seed {seed}: limit");
            assert_eq!(got.yakuman, h.yakuman > 0);
            let (ended, rk, scores) = if g.is_over() {
                let e = g.end().expect("end");
                (true, e.ranks.clone(), e.scores.clone())
            } else {
                (false, ranks(&h.scores), h.scores.clone())
            };
            assert_eq!(got.ends, ended, "seed {seed}: ends");
            assert_eq!(got.rank_after, rk[s], "seed {seed}: rank after");
            let above = (0..usize::from(n)).find(|&p| rk[p] + 1 == rk[s]);
            assert_eq!(
                got.gap_above,
                above.map_or(0, |p| scores[p] - scores[s]),
                "seed {seed}: gap above"
            );
            seen.tsumo += usize::from(loser.is_none());
            seen.ron += usize::from(loser.is_some());
            seen.riichi += usize::from(riichi);
            seen.ends += usize::from(ended);
            seen.rank_up += usize::from(got.rank_change > 0);
        }
    }
    seen.outlook = outlook_checked;
    seen
}

#[test]
fn win_now_matches_the_engine_sanma() {
    let seen = check(presets::tenhou_sanma(), 300);
    eprintln!("{seen:?}");
    for (name, v) in [
        ("tsumo", seen.tsumo),
        ("ron", seen.ron),
        ("riichi", seen.riichi),
        ("ends", seen.ends),
        ("rank_up", seen.rank_up),
        ("outlook", seen.outlook),
    ] {
        assert!(v > 0, "{name} not covered: {seen:?}");
    }
}

#[test]
fn win_now_matches_the_engine_yonma() {
    let seen = check(presets::test_yonma(), 150);
    eprintln!("{seen:?}");
    assert!(seen.tsumo > 0 && seen.ron > 0 && seen.ends > 0, "{seen:?}");
}
