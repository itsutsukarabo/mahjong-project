//! 自動の動きの判断ポイント（CURRICULUM_V2 §16 の 2 番、エンジンの側の ①〜③。オーナー 2026-12-18 の分け方）。
//!
//! 無作為の多い自己対戦（天鳳三麻・雀魂三麻・フィーバー三麻）の全部の判断ポイントで確かめる。
//! - ① フィーバーの人の判断ポイントはない（フィーバーの間は、だれにも判断ポイントがない：ほかの席はツモ切りだけで応じない）
//! - ② 立直している人の選択肢に、ツモ和了・ロン・抜きがない。出るのは、普通の立直の人の暗槓・ツモ切りだけ
//!   （`riichi.auto_win_after_riichi`。天鳳三麻・雀魂三麻はキーが false で、立直の人もツモ和了・ロンを選べる＝前の動き）
//! - ③ 自動の和了（立直の人・フィーバーの人）・抜き・暗槓（フィーバーの人、`fever.auto_kan_kita`）が実際に起きる。
//!   天鳳三麻・雀魂三麻では自動の和了は起きない
//!
//! 「自動」は、`step` に渡していないのに起きた和了・抜き・暗槓（選択肢が 1 つの時はエンジンが判断ポイントにせずに進める）。
//! 局の途中の行は、局の番号と行の番号で見て、終わった局の行も読む（`Game::kyokus`）

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_core::wall::uniform_below;
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

#[derive(Default, Debug)]
struct Count {
    decisions: usize,
    /// フィーバーに入った回数（立直・抜きでの昇格。行から数える）
    fever_started: usize,
    /// ② 立直している人の判断ポイント。そのうち暗槓を選べた数・ツモ和了かロンを選べた数・抜きを選べた数
    riichi: usize,
    riichi_ankan: usize,
    riichi_win: usize,
    riichi_kita: usize,
    /// ③ 自動で起きた行：和了（立直の人・フィーバーの人・ほか）、抜き（同）、暗槓（同）
    auto_win: [usize; 3],
    auto_kita: [usize; 3],
    auto_ankan: [usize; 3],
    /// 選んで起きた行（比べのため）
    chosen_win: usize,
    chosen_kita: usize,
    chosen_ankan: usize,
}

/// 行の種類（和了・抜き・暗槓）。選んだ行動から、それで出る行の種類
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind {
    Win,
    Kita,
    Ankan,
}

fn kind_of_action(a: &Action) -> Option<Kind> {
    match a {
        Action::Tsumo | Action::Ron => Some(Kind::Win),
        Action::Kita
        | Action::KitaTile(_)
        | Action::KitaFrom { .. }
        | Action::KitaTileFrom { .. } => Some(Kind::Kita),
        Action::Ankan(_) => Some(Kind::Ankan),
        _ => None,
    }
}

fn kind_of_event(e: &Event) -> Option<(u8, Kind)> {
    match e {
        Event::Hora(h) => Some((h.actor, Kind::Win)),
        Event::Kita { actor, .. } => Some((*actor, Kind::Kita)),
        Event::Ankan { actor, .. } => Some((*actor, Kind::Ankan)),
        _ => None,
    }
}

/// 局の行を順に読んで、立直の人・フィーバーの人を追う（観測と同じく行だけから）
#[derive(Default, Clone)]
struct Track {
    riichi: [bool; 4],
    fever: Option<u8>,
}

impl Track {
    fn see(&mut self, e: &Event) {
        match e {
            Event::KyokuStart(_) => *self = Track::default(),
            Event::ReachAccepted { actor, fever, .. } => {
                self.riichi[usize::from(*actor)] = true;
                if fever.is_some() {
                    self.fever = Some(*actor);
                }
            }
            // 立直の後の抜きでの昇格（`kita.fever`）：抜きが通ればフィーバー。ロンされたら局が終わる
            Event::Kita {
                actor,
                fever: Some(_),
                ..
            } => self.fever = Some(*actor),
            _ => {}
        }
    }
    /// 0：立直の人（フィーバーでない）、1：フィーバーの人、2：ほか
    fn class(&self, seat: u8) -> usize {
        if self.fever == Some(seat) {
            1
        } else if self.riichi[usize::from(seat)] {
            0
        } else {
            2
        }
    }
}

/// 対局の数（`MJ_FULL=1` で 20 倍。DEV_SETUP §6.2.8）
fn games(n: u64) -> u64 {
    if std::env::var("MJ_FULL").is_ok_and(|v| v == "1") {
        n * 20
    } else {
        n
    }
}

fn run(rules: &Rules, games: u64) -> Count {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let keys_on = rules.riichi.auto_win_after_riichi;
    let mut c = Count::default();
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0xa070);
        // 読み終えた所：局の番号・その局の行の数。読み終えた所までの立直・フィーバー
        let (mut ki, mut ei) = (0usize, 0usize);
        let mut track = Track::default();
        let mut chosen: Vec<(u8, Kind)> = Vec::new();
        loop {
            // 前の step（と対局の始め）で出た行を読む。選んだ行動で出た行を除いたものが自動
            for (i, ev) in g.kyokus().enumerate().skip(ki) {
                let from = if i == ki { ei } else { 0 };
                for e in &ev[from..] {
                    if let Some((actor, kind)) = kind_of_event(e) {
                        let class = track.class(actor);
                        if let Some(p) = chosen.iter().position(|&x| x == (actor, kind)) {
                            chosen.swap_remove(p);
                            match kind {
                                Kind::Win => c.chosen_win += 1,
                                Kind::Kita => c.chosen_kita += 1,
                                Kind::Ankan => c.chosen_ankan += 1,
                            }
                        } else {
                            match kind {
                                Kind::Win => c.auto_win[class] += 1,
                                Kind::Kita => c.auto_kita[class] += 1,
                                Kind::Ankan => c.auto_ankan[class] += 1,
                            }
                        }
                    }
                    let before = track.fever;
                    track.see(e);
                    if before.is_none() && track.fever.is_some() {
                        c.fever_started += 1;
                    }
                }
                ki = i;
                ei = ev.len();
            }
            assert!(
                chosen.is_empty(),
                "seed {seed}: 選んだのに行がない {chosen:?}"
            );
            if g.is_over() {
                break;
            }
            let k = g.current_kyoku();
            assert_eq!(
                k.fever().map(|f| f.seat),
                track.fever,
                "seed {seed}: 行から追ったフィーバーの人がエンジンと違う"
            );
            if !keys_on {
                assert!(k.fever().is_none(), "seed {seed}: フィーバーのないルール");
            }
            let mut acts = Vec::new();
            for d in g.decisions() {
                c.decisions += 1;
                // ① フィーバーの間は判断ポイントがない
                if let Some(f) = k.fever() {
                    panic!(
                        "seed {seed}: フィーバー（席 {}）の間に席 {} の判断ポイント {:?}",
                        f.seat, d.seat, d.choices
                    );
                }
                // ② 立直している人の選択肢
                if track.riichi[usize::from(d.seat)] {
                    c.riichi += 1;
                    let has = |f: fn(&Action) -> bool| d.choices.iter().any(f);
                    if has(|a| matches!(a, Action::Ankan(_))) {
                        c.riichi_ankan += 1;
                    }
                    if has(|a| matches!(a, Action::Tsumo | Action::Ron)) {
                        c.riichi_win += 1;
                    }
                    if has(|a| kind_of_action(a) == Some(Kind::Kita)) {
                        c.riichi_kita += 1;
                    }
                    if keys_on {
                        assert!(
                            d.choices.iter().all(|a| matches!(
                                a,
                                Action::Ankan(_)
                                    | Action::Dahai {
                                        tsumogiri: true,
                                        ..
                                    }
                            )),
                            "seed {seed}: 立直の席 {} の選択肢 {:?}",
                            d.seat,
                            d.choices
                        );
                    }
                }
                // 打ち方：立直・和了・抜き・暗槓を多めに選ぶ（ほかの 1/8 は無作為、残りは欲張り）
                let special: Vec<Action> = d
                    .choices
                    .iter()
                    .copied()
                    .filter(|a| kind_of_action(a).is_some() || matches!(a, Action::Reach { .. }))
                    .collect();
                let a = if !special.is_empty() && uniform_below(&mut rng, 4) != 0 {
                    special[uniform_below(&mut rng, special.len() as u32) as usize]
                } else if uniform_below(&mut rng, 8) == 0 {
                    d.choices[uniform_below(&mut rng, d.choices.len() as u32) as usize]
                } else {
                    let melds = k.melds(d.seat).len() as u8;
                    let hand = k.concealed_counts(d.seat);
                    greedy_choice(&mut rng, &d.choices, &hand, melds, &calc, 30)
                };
                if let Some(kind) = kind_of_action(&a) {
                    chosen.push((d.seat, kind));
                }
                acts.push((d.seat, a));
            }
            g.step(&acts).expect("legal step");
        }
    }
    c
}

#[test]
fn fever_sanma_has_no_choices_for_the_fever_seat_or_wins_for_riichi() {
    let c = run(&presets::fever_sanma(), games(600));
    eprintln!("fever_sanma {c:?}");
    assert!(c.fever_started > 0, "フィーバーに入った局がない");
    // ② 立直の人は和了・抜きを選べない。普通の立直の人の暗槓は選べる
    assert_eq!((c.riichi_win, c.riichi_kita), (0, 0));
    assert!(c.riichi > 0 && c.riichi_ankan > 0, "{c:?}");
    // ③ 自動の和了（立直の人・フィーバーの人）・抜き（立直の人の強制・フィーバーの人）・暗槓（フィーバーの人）
    assert!(c.auto_win[0] > 0 && c.auto_win[1] > 0, "{c:?}");
    assert!(c.auto_kita[0] > 0 && c.auto_kita[1] > 0, "{c:?}");
    assert!(c.auto_ankan[1] > 0, "{c:?}");
    // 立直していない人の和了は自動にならない
    assert_eq!(c.auto_win[2], 0, "{c:?}");
}

fn keys_off(rules: Rules, name: &str) {
    assert!(!rules.riichi.auto_win_after_riichi && !rules.fever.auto_kan_kita);
    let c = run(&rules, games(100));
    eprintln!("{name} {c:?}");
    assert_eq!(c.fever_started, 0);
    // 前の動き：立直の人もツモ和了・ロンを選べる。自動の和了は起きない
    assert!(c.riichi_win > 0, "{c:?}");
    assert_eq!(c.auto_win, [0, 0, 0], "{c:?}");
    assert_eq!(c.auto_ankan[1] + c.auto_kita[1], 0, "{c:?}");
}

#[test]
fn tenhou_sanma_keeps_the_choices() {
    keys_off(presets::tenhou_sanma(), "tenhou_sanma");
}

#[test]
fn mjsoul_sanma_keeps_the_choices() {
    keys_off(presets::mjsoul_sanma(), "mjsoul_sanma");
}
