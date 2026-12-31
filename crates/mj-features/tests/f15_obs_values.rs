//! 今ある観測の欄の値が、フィーバー三麻でもエンジンの答えと同じこと（F1-5b の区切り 3、FEVER_RULES_PLAN §20.5・§20.7・§21.10）。
//! - 無作為の局の全部の判断：山の残り・山の中身・持ち点・フリテン・待ち・シャンテン数・席から見える情報（`ext` も）・点の欄
//! - 手で組んだ形：国士無双の 7m 待ち・4 枚使いの七対子・使えない牌・北のポン・割る数・`rules_ext`
//!
//! 局の数はふだん少なめ。全部：`MJ_FULL=1 cargo test --release -p mj-features --test f15_obs_values`

use mj_bots::RuleBot;
use mj_core::action::Action;
use mj_core::agari::Forms;
use mj_core::event::{Event, KyokuStart};
use mj_core::game::{Game, TableState, WallSource};
use mj_core::kyoku::{KanAct, Kyoku, MeldKind, RANK_STATS, SeatView, TableView, YAKU_DIST};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{Scenario, act, choices};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{KindCounts, NUM_KINDS, Tile, TileKind, Variant};
use mj_features::obs::{
    ACT_X_PER, ACT_X_SLOTS_WIDE, CAND_KAN, CAND_PER_TILE, CAND_WAIT_SLOTS, CAND_WAIT_SLOTS_WIDE,
    CAND_X, CAND_X_WIDE, FEVER_X, FEVER_X_SECTIONS, Observation, ObservationX, Observer,
    RewardInput, TILE_X_PER, TILE_X_PER_WIDE, points_scale, rule_ext_features, rule_ext_keys,
};
use mj_features::tile_index;
use mj_features::wide::{new_tiles, wide_action_to_id, wide_tile_index};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

/// `policy` の区画
fn section<'a>(obs: &Observer, o: &'a Observation, name: &str) -> &'a [f32] {
    let mut at = 0;
    for (n, w) in obs.layout().sections {
        if n == name {
            return &o.policy[at..at + w];
        }
        at += w;
    }
    panic!("no section {name}")
}

fn total(c: &KindCounts) -> u32 {
    c.iter().map(|&x| u32::from(x)).sum()
}

#[derive(Default, Debug)]
struct Seen {
    points: usize,
    after_nuki: usize,
    after_kan: usize,
    in_fever: usize,
    after_fever_win: usize,
    furiten: [usize; 3],
    tenpai_opp: usize,
    red_sevens: usize,
    rainbow_sevens: usize,
    win_now: usize,
    opp_marks: usize,
    no_estimate: usize,
    cut_sevens: usize,
    fever_reach: usize,
    pulls: usize,
    new_pons: usize,
    new_cuts: usize,
    flipped_points: usize,
    flipped_drawn: usize,
    flipped_waits: usize,
    // 本物のプリセット（CURRICULUM_V2 §16 の 2 の 1・2）：自動の和了・抜きでの昇格・フィーバーの人の自動の暗槓と抜きの後の判断、
    // 判断の外で観測した立直の席（フリテンの欄を比べた所）と、そのうち河のフリテンの所
    end_points: usize,
    after_auto_win: usize,
    after_promotion: usize,
    after_auto_kan: usize,
    riichi_points: usize,
    riichi_river_furiten: usize,
}

/// `events[..i]` の時点でフィーバーに入っている席（立直の受け入れか抜きでの昇格の印のある最後の席。局の中でフィーバーの席は 1 人）
fn fever_seat_before(events: &[Event], i: usize) -> Option<u8> {
    events[..i].iter().rev().find_map(|e| match e {
        Event::ReachAccepted {
            actor,
            fever: Some(_),
            ..
        }
        | Event::Kita {
            actor,
            fever: Some(_),
            ..
        } => Some(*actor),
        _ => None,
    })
}

fn riichi_seats(events: &[Event]) -> Vec<u8> {
    events
        .iter()
        .filter_map(|e| match e {
            Event::ReachAccepted { actor, .. } => Some(*actor),
            _ => None,
        })
        .collect()
}

fn table(rules: &Rules, k: &Kyoku, seat: u8) -> TableView {
    TableView {
        start: TableState::start(rules),
        scores: k.scores().to_vec(),
        kyotaku: 0,
        seat,
    }
}

#[allow(clippy::too_many_arguments)]
fn compare(
    rules: &Rules,
    obs: &Observer,
    calc: &ShantenCalc,
    k: &Kyoku,
    seat: u8,
    choices: &[Action],
    seen: &mut Seen,
    at: &str,
) {
    let events = k.events();
    let reward = RewardInput {
        rank_points: [0.0; 4],
        score_coef: 0.01,
        score_base: 5,
    };
    let o = obs.observe(events, seat, choices, &reward);
    let x = obs.observe_x(events, seat, choices);
    let forms = Forms::of(rules);
    let scale = points_scale(rules);
    let (n, s) = (rules.table.num_players, usize::from(seat));

    // 席から見える情報（抜いた牌・赤 7・虹 7・北の役牌・フィーバーも）
    let v = k.seat_view(seat);
    assert_eq!(obs.seat_view(events, seat), v, "{at}: seat_view");

    // 山の残り
    let live = k.live_remaining();
    assert_eq!(
        section(obs, &o, "table")[14],
        live as f32 / 70.0,
        "{at}: live"
    );
    let hand = k.concealed_counts(seat);
    let d = if total(&hand) % 3 == 2 {
        usize::from(n) - 1
    } else {
        let last = events
            .iter()
            .rev()
            .find_map(|e| match e {
                Event::Dahai { actor, .. }
                | Event::Kita { actor, .. }
                | Event::Kakan { actor, .. } => Some(usize::from(*actor)),
                _ => None,
            })
            .expect("a discard");
        (s + usize::from(n) * 2 - last - 1) % usize::from(n)
    };
    let mine = (0..live).filter(|i| i % usize::from(n) == d).count();
    assert_eq!(
        *x.state_x.last().unwrap(),
        mine as f32 / 24.0,
        "{at}: my draws"
    );

    // 持ち点と差（和了の後も今の点）
    let seats = section(obs, &o, "seats");
    for r in 0..n {
        let p = usize::from((seat + r) % n);
        let f = &seats[usize::from(r) * 7..];
        assert_eq!(f[0], k.scores()[p] as f32 / scale, "{at}: score {r}");
        assert_eq!(
            f[1],
            (k.scores()[p] - k.scores()[s]) as f32 / scale,
            "{at}: gap {r}"
        );
    }
    let rw = section(obs, &o, "reward");
    assert_eq!(rw[4], 0.01 * scale, "{at}: score_coef");
    assert_eq!(rw[5], (k.scores()[s] - 5) as f32 / scale, "{at}: base");

    // フリテン
    let flags = k.furiten_flags(seat);
    let own_draw = matches!(events.last(), Some(Event::Tsumo { actor, .. }) if *actor == seat);
    if total(&hand) % 3 == 1 || own_draw {
        for i in 0..3 {
            assert_eq!(x.state_x[i] == 1.0, flags[i], "{at}: furiten {i}");
            seen.furiten[i] += usize::from(flags[i]);
        }
    }
    if total(&hand) % 3 == 1 {
        assert_eq!(
            section(obs, &o, "self")[3] == 1.0,
            flags[0],
            "{at}: self furiten"
        );
    }

    // 自分のシャンテン数と、切った後の待ち・フリテン
    let melds = k.melds(seat).len() as u8;
    assert_eq!(o.shanten, calc.shanten(&hand, melds), "{at}: shanten");
    let closed = k.melds(seat).iter().all(|m| m.kind == MeldKind::Ankan);
    let fever = k.fever().is_some_and(|f| f.seat == seat);
    for a in choices {
        let Action::Dahai { tile, .. } = a else {
            continue;
        };
        let (i, kind) = (wide_tile_index(*tile), tile.kind().index());
        let mut h = hand;
        h[kind] -= 1;
        let w = forms.waits(&h, closed);
        let slot = if i < 37 { i } else { CAND_WAIT_SLOTS + i - 37 };
        assert_eq!(o.cand_waits[slot], w, "{at}: waits after {tile}");
        let river = events.iter().any(|e| {
            matches!(e, Event::Dahai { actor, pai, .. }
                if *actor == seat && w >> pai.kind().index() & 1 == 1)
        });
        // 立直後の見逃しはここでは見ない（立直の後に切り方を選ぶことはない）
        assert_eq!(
            x.tile_x[i * TILE_X_PER_WIDE] == 1.0,
            !fever && (river || w >> kind & 1 == 1),
            "{at}: furiten after {tile}"
        );
    }

    wide_arrays(rules, obs, calc, k, seat, choices, &o, &x, &v, seen, at);

    // 赤の欄：手と副露の牌を 1 枚ずつ見て数えた翻
    let han = |t: &Tile| -> u8 {
        match (t.variant(), t.kind().num()) {
            (Variant::Red, Some(5)) => 1,
            (Variant::Red, Some(7)) => rules.dora.red_seven_han,
            (Variant::Rainbow, _) => rules.dora.rainbow_seven_han,
            _ => 0,
        }
    };
    let in_melds = |p: u8| -> u8 { k.melds(p).iter().flat_map(|m| &m.tiles).map(han).sum() };
    let in_hand: u8 = k.concealed(seat).iter().map(han).sum();
    assert_eq!(x.state_x[5], f32::from(in_hand) / 3.0, "{at}: hand marks");
    assert_eq!(x.state_x[6], f32::from(in_melds(seat)) / 3.0, "{at}: melds");
    for r in 1..n {
        let m = in_melds((seat + r) % n);
        let i = 7 + 2 * usize::from(r - 1) + 1;
        assert_eq!(x.state_x[i], f32::from(m) / 3.0, "{at}: opp melds {r}");
        seen.opp_marks += usize::from(m > 0);
    }
    // 切った後：表示牌のドラ（手・副露・抜いた牌）＋ 抜きドラ ＋ 印の翻
    let ind = |t: &Tile| -> u32 {
        v.dora_indicators
            .iter()
            .flat_map(|i| mj_core::wall::dora_kinds_from_indicator(rules.tiles.manzu, *i))
            .filter(|d| *d == t.kind())
            .count() as u32
    };
    let held = k.concealed(seat).to_vec();
    let melded: Vec<Tile> = k.melds(seat).iter().flat_map(|m| m.tiles.clone()).collect();
    let pulled: u32 = events
        .iter()
        .filter_map(|e| match e {
            Event::Kita { actor, pai, .. } if *actor == seat => Some(1 + ind(pai)),
            _ => None,
        })
        .sum();
    let all: u32 = held
        .iter()
        .chain(&melded)
        .map(|t| ind(t) + u32::from(han(t)))
        .sum();
    for a in choices {
        if let Action::Dahai { tile, .. } = a {
            let want = all + pulled - ind(tile) - u32::from(han(tile));
            let i = wide_tile_index(*tile) * TILE_X_PER_WIDE + 1;
            assert_eq!(x.tile_x[i], want as f32 / 8.0, "{at}: han after {tile}");
            seen.cut_sevens += usize::from(han(tile) > 0 && tile.kind().num() == Some(7));
        }
    }

    // 相手の待ち・シャンテン数（隠れた情報の欄）
    for r in 1..4usize {
        let (sh, w) = if r < usize::from(n) {
            let p = (seat + r as u8) % n;
            let h = k.concealed_counts(p);
            let closed = k.melds(p).iter().all(|m| m.kind == MeldKind::Ankan);
            let w = if total(&h) % 3 == 1 {
                forms.waits(&h, closed)
            } else {
                0
            };
            (Some(calc.shanten(&h, k.melds(p).len() as u8)), w)
        } else {
            (None, 0)
        };
        let a = 3 * NUM_KINDS + r - 1;
        assert_eq!(o.aux[a], sh.map_or(0.0, f32::from), "{at}: opp shanten {r}");
        assert_eq!(o.aux[a + 3] == 1.0, w != 0, "{at}: opp tenpai {r}");
        for t in 0..NUM_KINDS {
            assert_eq!(
                o.aux[3 * NUM_KINDS + 6 + (r - 1) * NUM_KINDS + t] == 1.0,
                w >> t & 1 == 1,
                "{at}: opp waits {r} {t}"
            );
        }
        assert_eq!(
            o.critic[5 * NUM_KINDS + r - 1],
            sh.map_or(0.0, |x| (f32::from(x) + 1.0) / 8.0),
            "{at}: critic shanten {r}"
        );
        seen.tenpai_opp += usize::from(w != 0);
    }

    // 山の中身：`critic` の山 ＋ 裏ドラ（めくれた表示牌の分）＝ エンジンの山。足りないのは、めくれていない槓の分のカン裏だけ
    let (want_live, want_dead) = k.wall_counts();
    let kans = events
        .iter()
        .filter(|e| {
            matches!(
                e,
                Event::Ankan { .. } | Event::Kakan { .. } | Event::Daiminkan { .. }
            )
        })
        .count();
    let revealed = events
        .iter()
        .filter(|e| matches!(e, Event::Dora { .. }))
        .count();
    let mut hidden_ura = 0.0;
    for t in 0..NUM_KINDS {
        let got = (o.critic[3 * NUM_KINDS + t] + o.critic[4 * NUM_KINDS + t]) * 4.0;
        let want = f32::from(want_live[t] + want_dead[t]);
        assert!(want >= got, "{at}: wall {t}: {got} > {want}");
        hidden_ura += want - got;
    }
    assert_eq!(hidden_ura, (kans - revealed) as f32, "{at}: wall");

    // ドラの印：表示牌のドラ ＋ 抜きドラの牌（フィーバーの北は入らない）
    let mut dora = [0u8; NUM_KINDS];
    for i in &v.dora_indicators {
        for t in mj_core::wall::dora_kinds_from_indicator(rules.tiles.manzu, *i) {
            dora[t.index()] += 1;
        }
    }
    for t in ["1m", "Fm", "Bm"] {
        dora[t.parse::<Tile>().unwrap().kind().index()] += 1;
    }
    for (t, &c) in dora.iter().enumerate() {
        assert_eq!(
            section(obs, &o, "tiles")[t],
            f32::from(c) / 4.0,
            "{at}: dora {t}"
        );
    }

    // 今の和了の点（割る数）
    if choices.contains(&Action::Tsumo) {
        let Some(Event::Tsumo { pai, rinshan, .. }) = events.last() else {
            panic!("{at}: a draw")
        };
        let t = pai.kind();
        let mut h = hand;
        h[t.index()] -= 1;
        let riichi = events
            .iter()
            .any(|e| matches!(e, Event::ReachAccepted { actor, .. } if *actor == seat));
        let f = &x.act_x[ACT_X_PER..];
        match v.win_now(rules, &table(rules, k, seat), &h, t, None, riichi, false) {
            Some(w) => {
                assert!(w.gain > 0);
                assert_eq!(f[1], w.gain as f32 / 100.0, "{at}: gain");
                assert_eq!(f[12], w.gap_above as f32 / 100.0, "{at}: gap above");
                assert_eq!(f[13], w.gap_below as f32 / 100.0, "{at}: gap below");
            }
            // 今の和了の見積もりは海底・嶺上を見ない［近似］：役がそれだけの鳴いた手では「なし」
            None => {
                assert!(!closed && (*rinshan || live == 0), "{at}: no estimate");
                assert_eq!(f[1], 0.0, "{at}");
                seen.no_estimate += 1;
            }
        }
        seen.win_now += 1;
    }

    let wins = events
        .iter()
        .filter(|e| matches!(e, Event::Hora(_)))
        .count();
    seen.points += 1;
    seen.after_nuki += usize::from(v.ext.pulled.iter().any(|&c| c > 0));
    seen.after_kan += usize::from(kans > 0);
    seen.in_fever += usize::from(v.ext.fever.is_some());
    seen.after_fever_win += usize::from(wins > 0);
    seen.red_sevens += usize::from(v.ext.red_sevens != [0; 3]);
    seen.rainbow_sevens += usize::from(v.ext.rainbow_sevens != [0; 3]);
}

/// 本物のプリセットで局が終わった時点の観測：全部の席で、席から見える情報（抜いた枚数・フィーバーの席・ダブルか）と持ち点の欄がエンジンと同じ。
/// フィーバー中はだれにも判断ポイントがない（ほかの席はツモ切りだけ、和了・暗槓・抜きは自動。FEVER_RULES_PLAN §2 の表の 33・Q-A10〜A12）ので、
/// 自動の和了・抜きでの昇格・自動の暗槓と抜きの後をエンジンと比べられるのは局の終わり（と次の判断ポイント）
fn compare_at_end(rules: &Rules, obs: &Observer, k: &Kyoku, seen: &mut Seen, at: &str) {
    let events = k.events();
    let (n, scale) = (rules.table.num_players, points_scale(rules));
    let r = RewardInput::default();
    // 観測は局を終えるイベント（続かない和了・流局・局の終わり）を読まない（obs.rs の `replay`）。持ち点の答えは、局を終える最初のイベントの前の点
    // （そのイベントの scores − deltas。続く和了〔フィーバー〕の点の移動・立直の棒は入っている）
    let before_end: Vec<i32> = events
        .iter()
        .find_map(|e| match e {
            Event::Hora(h) if h.continues != Some(true) => {
                Some((h.scores.clone(), h.deltas.clone()))
            }
            Event::Ryukyoku(r) => Some((r.scores.clone(), r.deltas.clone())),
            _ => None,
        })
        .map(|(s, d)| s.iter().zip(&d).map(|(s, d)| s - d).collect())
        .expect("a kyoku end");
    for seat in 0..n {
        assert_eq!(
            obs.seat_view(events, seat),
            k.seat_view(seat),
            "{at} seat {seat}: seat_view at the end"
        );
        let o = obs.observe(events, seat, &[], &r);
        let seats = section(obs, &o, "seats");
        for rel in 0..n {
            let p = usize::from((seat + rel) % n);
            assert_eq!(
                seats[usize::from(rel) * 7],
                before_end[p] as f32 / scale,
                "{at} seat {seat}: score {rel}"
            );
        }
    }
    let riichi = riichi_seats(events);
    let auto_win = events.iter().any(
        |e| matches!(e, Event::Hora(h) if riichi.contains(&h.actor) || h.continues == Some(true)),
    );
    let promotion = events
        .iter()
        .any(|e| matches!(e, Event::Kita { fever: Some(_), .. }));
    let auto_kan = events.iter().enumerate().any(|(i, e)| match e {
        Event::Ankan { actor, .. } | Event::Kita { actor, .. } => {
            fever_seat_before(events, i) == Some(*actor)
        }
        _ => false,
    });
    seen.end_points += 1;
    seen.after_auto_win += usize::from(auto_win);
    seen.after_promotion += usize::from(promotion);
    seen.after_auto_kan += usize::from(auto_kan);
    seen.in_fever += usize::from(k.fever().is_some());
    seen.after_fever_win += usize::from(
        events
            .iter()
            .any(|e| matches!(e, Event::Hora(h) if h.continues == Some(true))),
    );
}

/// `fever_x` の区画
fn fever_section<'a>(o: &'a Observation, name: &str) -> &'a [f32] {
    let mut at = 0;
    for (n, w) in FEVER_X_SECTIONS {
        if n == name {
            return &o.fever_x[at..at + w];
        }
        at += w;
    }
    panic!("no section {name}")
}

/// 広い卓で増えた分（区切り 4）を、牌譜の行とエンジンの牌を 1 枚ずつ数えた値と比べる
#[allow(clippy::too_many_arguments)]
fn wide_arrays(
    rules: &Rules,
    obs: &Observer,
    calc: &ShantenCalc,
    k: &Kyoku,
    seat: u8,
    choices: &[Action],
    o: &Observation,
    x: &ObservationX,
    v: &SeatView,
    seen: &mut Seen,
    at: &str,
) {
    let events = k.events();
    let n = rules.table.num_players;
    let flag = |b: bool| f32::from(u8::from(b));
    assert_eq!(
        (o.mask.len(), o.cand_x.len(), o.cand_waits.len()),
        (370, CAND_X_WIDE, CAND_WAIT_SLOTS_WIDE)
    );
    assert_eq!((CAND_X_WIDE, CAND_WAIT_SLOTS_WIDE), (932, 117));
    assert_eq!(x.tile_x.len(), 44 * 62);
    assert_eq!(x.act_x.len(), ACT_X_SLOTS_WIDE * 14);
    assert_eq!((o.fever_x.len(), FEVER_X), (128, 128));
    for (i, &m) in o.mask.iter().enumerate() {
        let legal = choices
            .iter()
            .any(|a| usize::from(wide_action_to_id(a).unwrap().0) == i);
        assert_eq!(m, legal, "{at}: mask {i}");
    }

    // 出来事の牌の番号と、立直の行の印
    let tok = |t: &Tile| -> i16 {
        match new_tiles().iter().position(|x| x == t) {
            Some(i) => 39 + i as i16,
            None => tile_index(*t) as i16,
        }
    };
    let mark = |f: &Option<bool>| match f {
        None => 0,
        Some(false) => 1,
        Some(true) => 2,
    };
    let want: Vec<(i16, i16)> = events
        .iter()
        .filter_map(|e| match e {
            Event::KyokuStart(s) => Some((tok(&s.dora_indicator), 0)),
            Event::Tsumo {
                actor,
                pai,
                rinshan,
            } => Some((
                if *actor == seat { tok(pai) } else { 37 },
                i16::from(*rinshan),
            )),
            Event::Dahai { pai, tsumogiri, .. } => Some((tok(pai), i16::from(*tsumogiri))),
            Event::Reach { fever, .. } | Event::ReachAccepted { fever, .. } => {
                Some((38, mark(fever)))
            }
            Event::Pon { target, pai, .. } | Event::Daiminkan { target, pai, .. } => {
                Some((tok(pai), i16::from((target + n - seat) % n)))
            }
            Event::Ankan { consumed, .. } => Some((tok(&Tile::plain(consumed[0].kind())), 0)),
            Event::Kakan { pai, .. } | Event::Kita { pai, .. } => Some((tok(pai), 0)),
            Event::Dora { dora_indicator } => Some((tok(dora_indicator), 0)),
            _ => None,
        })
        .collect();
    let got: Vec<(i16, i16)> = o.events.iter().map(|t| (t[2], t[3])).collect();
    assert_eq!(got, want, "{at}: events");

    // 候補の行：立直の候補の印。足した牌の打牌は自分の行だけ
    let mut marks = vec![[0.0; 2]; 44];
    for a in choices {
        if let Action::Reach { tile, .. } = a {
            let f = k.fever_reach(seat, *a);
            marks[wide_tile_index(*tile)] = [flag(f.is_some()), flag(f == Some(true))];
            seen.fever_reach += usize::from(f.is_some());
        }
    }
    for (i, m) in marks.iter().enumerate() {
        let f = &x.tile_x[i * TILE_X_PER_WIDE..(i + 1) * TILE_X_PER_WIDE];
        assert_eq!(f[TILE_X_PER..], *m, "{at}: fever reach of tile {i}");
    }
    let cut = |t: Tile| {
        choices.iter().any(
            |a| matches!(a, Action::Dahai { tile, .. } | Action::Reach { tile, .. } if *tile == t),
        )
    };
    for (j, t) in new_tiles().into_iter().enumerate() {
        let row = |i: usize| &o.cand_x[i..i + CAND_PER_TILE];
        let plain = tile_index(t);
        let want = if cut(t) {
            f32::from(v.seen[t.kind().index()]) / 4.0
        } else {
            0.0
        };
        assert_eq!(row(CAND_X + j * CAND_PER_TILE)[10], want, "{at}: {t}");
        if !cut(Tile::plain(t.kind())) {
            assert!(row(plain * CAND_PER_TILE).iter().all(|&y| y == 0.0));
            assert_eq!(o.cand_waits[plain], 0);
        }
    }
    for (j, t) in ["1m", "Fm", "Bm"].into_iter().enumerate() {
        let kind = t.parse::<Tile>().unwrap().kind();
        let can = choices.contains(&Action::KitaTile(kind));
        let l = v
            .kan_lookahead(rules, calc, KanAct::Kita, kind)
            .filter(|_| can);
        let f = &o.cand_x[CAND_X + 7 * CAND_PER_TILE + j * CAND_KAN..][..CAND_KAN];
        let want = l.map_or([0.0; 6], |l| {
            [
                1.0,
                f32::from(l.shanten) / 8.0,
                f32::from(l.ukeire) / 60.0,
                f32::from(l.wait_remaining) / 12.0,
                1.0,
                flag(l.waits_same),
            ]
        });
        assert_eq!(f, want, "{at}: pull {t}");
        assert_eq!(
            o.cand_waits[CAND_WAIT_SLOTS + 7 + j],
            l.map_or(0, |l| l.waits)
        );
        assert_eq!(x.act_x[(15 + j) * ACT_X_PER], flag(can), "{at}: slot {t}");
        seen.pulls += usize::from(can);
    }
    for (j, pairs) in [
        vec!["7mr 7mr", "7pr 7pr", "7sr 7sr"],
        vec!["7mr 7mn", "7pr 7pn", "7sr 7sn"],
        vec!["Pp P"],
    ]
    .into_iter()
    .enumerate()
    {
        let can = choices.iter().any(|a| {
            pairs.iter().any(|p| {
                let p = tiles(p);
                *a == Action::Pon(p[0], p[1])
            })
        });
        assert_eq!(x.act_x[(12 + j) * ACT_X_PER], flag(can), "{at}: pon {j}");
        seen.new_pons += usize::from(can);
    }

    // `fever_x`：席ごと
    let seats = fever_section(o, "seats");
    for r in 0..4u8 {
        let f = &seats[usize::from(r) * 11..][..11];
        if r >= n {
            assert!(f.iter().all(|&y| y == 0.0));
            continue;
        }
        let p = (seat + r) % n;
        let declared = events.iter().find_map(|e| match e {
            Event::Reach { actor, fever } if *actor == p => *fever,
            _ => None,
        });
        let on = k.fever().filter(|f| f.seat == p);
        let wins = events
            .iter()
            .filter(|e| matches!(e, Event::Hora(h) if h.actor == p))
            .count();
        let pulled = |t: &str| {
            let t: Tile = t.parse().unwrap();
            events
                .iter()
                .filter(|e| matches!(e, Event::Kita { actor, pai, .. } if *actor == p && *pai == t))
                .count() as f32
        };
        let melded = |v: Variant, num: Option<u8>| {
            k.melds(p)
                .iter()
                .flat_map(|m| &m.tiles)
                .filter(|t| t.variant() == v && t.kind().num() == num)
                .count() as f32
        };
        let want = [
            flag(declared.is_some()),
            flag(declared == Some(true)),
            flag(on.is_some()),
            flag(on.is_some_and(|f| f.double)),
            wins as f32 / 5.0,
            pulled("1m") / 4.0,
            pulled("Fm") / 2.0,
            pulled("Bm") / 2.0,
            melded(Variant::Red, Some(7)) / 9.0,
            melded(Variant::Rainbow, Some(7)) / 3.0,
            melded(Variant::Pocchi, None),
        ];
        assert_eq!(f, want, "{at}: seat {r}");
    }
    // 自分の牌・ツモった牌・候補・条件
    let held = k.concealed(seat);
    let copies = [3.0, 1.0, 3.0, 1.0, 3.0, 1.0, 1.0];
    let drawn = match events.last() {
        Some(Event::Tsumo { actor, pai, .. }) if *actor == seat => Some(*pai),
        _ => None,
    };
    // 見えている牌の全部：自分の手の中と、出来事の行（和了の裏ドラは最後の和了の行が全部）
    let mut visible: Vec<Tile> = held.to_vec();
    for e in events {
        match e {
            Event::KyokuStart(s) => visible.push(s.dora_indicator),
            Event::Dahai { pai, .. } | Event::Kakan { pai, .. } | Event::Kita { pai, .. } => {
                visible.push(*pai)
            }
            Event::Pon { consumed, .. }
            | Event::Daiminkan { consumed, .. }
            | Event::Ankan { consumed, .. } => visible.extend(consumed),
            Event::Dora { dora_indicator } => visible.push(*dora_indicator),
            _ => {}
        }
    }
    if let Some(Event::Hora(h)) = events.iter().rfind(|e| matches!(e, Event::Hora(_))) {
        visible.extend(&h.ura_indicators);
    }
    let mut kinds = [0u8; NUM_KINDS];
    for t in &visible {
        kinds[t.kind().index()] += 1;
    }
    assert_eq!(v.seen, kinds, "{at}: seen");
    for (t, &c) in kinds.iter().enumerate() {
        assert_eq!(section(obs, o, "tiles")[NUM_KINDS + t], f32::from(c) / 4.0);
    }
    let hand = k.concealed_counts(seat);
    let melds = k.melds(seat).len() as u8;
    let cands = fever_section(o, "discard_candidates");
    for (j, t) in new_tiles().into_iter().enumerate() {
        let count = |ts: &[Tile]| ts.iter().filter(|x| **x == t).count() as f32;
        assert_eq!(fever_section(o, "own_tiles")[j], count(&held) / copies[j]);
        assert_eq!(fever_section(o, "drawn")[j], flag(drawn == Some(t)));
        assert_eq!(
            fever_section(o, "unseen")[j],
            (copies[j] - count(&visible)) / copies[j],
            "{at}: unseen {t}"
        );
        let can = choices
            .iter()
            .any(|a| matches!(a, Action::Dahai { tile, .. } if *tile == t));
        let mut want = [0.0; 3];
        if can {
            let mut h = hand;
            h[t.kind().index()] -= 1;
            let uk: u32 = calc
                .improving_kinds(&h, melds)
                .iter()
                .map(|k| u32::from(4 - kinds[k.index()].min(4)))
                .sum();
            want = [
                1.0,
                (f32::from(calc.shanten(&h, melds)) + 1.0) / 8.0,
                uk as f32 / 60.0,
            ];
            seen.new_cuts += 1;
        }
        assert_eq!(
            [cands[j], cands[7 + j], cands[14 + j]],
            want,
            "{at}: cut {t}"
        );
    }
    let ankan: Vec<Tile> = k
        .melds(seat)
        .iter()
        .filter(|m| m.kind == MeldKind::Ankan)
        .flat_map(|m| m.tiles.clone())
        .collect();
    let sevens = [6, 15, 24].map(|i| {
        held.iter()
            .chain(&ankan)
            .filter(|t| t.kind().index() == i)
            .count()
    });
    assert_eq!(
        fever_section(o, "sevens"),
        sevens.map(|c| c as f32 / 4.0),
        "{at}"
    );
    let nuki = |t: &str, want: usize| {
        let t: Tile = t.parse().unwrap();
        let have = events
            .iter()
            .filter(|e| matches!(e, Event::Kita { actor, pai, .. } if *actor == seat && *pai == t))
            .count();
        want.saturating_sub(have)
    };
    let short = nuki("1m", 2) + nuki("Fm", 1) + nuki("Bm", 1);
    let trigger = fever_section(o, "trigger");
    assert_eq!(trigger[0], short as f32 / 4.0, "{at}: short");
    let riichi = events
        .iter()
        .any(|e| matches!(e, Event::Reach { actor, .. } if *actor == seat));
    let on = k.fever().is_none() && !riichi && (short == 0 || sevens.iter().any(|&c| c >= 3));
    assert_eq!(trigger[1] == 1.0, on, "{at}: trigger");
    assert!(trigger[1] >= trigger[2]);
    if !events.iter().any(|e| matches!(e, Event::Hora(_))) {
        assert!(o.fever_x[92..].iter().all(|&y| y == 0.0), "{at}: flipped");
    }
}

/// `flipped_*`：和了の後の全部のツモの時点で、3 つの席の欄を、めくった位置の牌を実際に引いた席と比べる
fn check_flipped(rules: &Rules, obs: &Observer, events: &[Event], seen: &mut Seen, at: &str) {
    let Event::KyokuStart(start) = &events[0] else {
        panic!("kyoku_start")
    };
    let Some(first) = events.iter().position(|e| matches!(e, Event::Hora(_))) else {
        return;
    };
    let times =
        (first + 1..=events.len()).filter(|&i| matches!(events[i - 1], Event::Tsumo { .. }));
    for (event, seat) in times.flat_map(|i| [0, 1, 2].map(|s| (i, s))) {
        let got = &obs
            .observe(&events[..event], seat, &[], &RewardInput::default())
            .fever_x[92..];
        let v = obs.seat_view(&events[..event], seat);
        let mut h = v.hand;
        if let Event::Tsumo { actor, pai, .. } = &events[event - 1]
            && *actor == seat
        {
            h[pai.kind().index()] -= 1;
        }
        let own_waits = Forms::of(rules).waits(&h, v.closed);
        // 見えている位置：和了の時までの槓で外れた列の左から、上段を 1 枚おきに
        let (mut kans, mut front) = (0, 0);
        let mut at_pos = std::collections::BTreeMap::new();
        for e in &events[..event] {
            match e {
                Event::Tsumo { rinshan: false, .. } => front += 1,
                Event::Ankan { .. } | Event::Kakan { .. } | Event::Daiminkan { .. } => kans += 1,
                Event::Hora(h) => {
                    for (m, t) in h.alice_flipped.iter().flatten().enumerate() {
                        let i = start.pile.len() - 2 - 2 * (kans + m);
                        assert_eq!(start.pile[i], *t, "{at}: flipped at {i}");
                        at_pos.insert(i, *t);
                    }
                }
                _ => {}
            }
        }
        let (mut mine, mut waits) = ([0.0f32; NUM_KINDS], [0.0f32; 2]);
        let mut later_kan = false;
        for e in &events[event..] {
            match e {
                Event::Tsumo {
                    actor,
                    pai,
                    rinshan: false,
                } => {
                    if let Some(t) = at_pos.get(&front) {
                        assert_eq!(t, pai, "{at}: drawn tile");
                        let k = t.kind().index();
                        if *actor == seat {
                            mine[k] += 1.0;
                        }
                        waits[usize::from(*actor != seat)] += (own_waits >> k & 1) as f32;
                        seen.flipped_drawn += 1;
                    }
                    front += 1;
                }
                Event::Ankan { .. } => later_kan = true,
                _ => {}
            }
        }
        let want: Vec<f32> = mine
            .iter()
            .map(|c| c / 4.0)
            .chain(waits.map(|c| c / 12.0))
            .collect();
        if later_kan {
            // 後の槓で外れた列の牌は、実際には引かれない
            assert!(got.iter().zip(&want).all(|(g, w)| g >= w), "{at}");
        } else {
            assert_eq!(got, want, "{at} event {event} seat {seat}: flipped");
        }
        seen.flipped_points += 1;
        seen.flipped_waits += usize::from(want[NUM_KINDS] + want[NUM_KINDS + 1] > 0.0);
    }
}

/// `eager`：抜き・槓を選べるときに必ず選ぶ（嶺上牌・カンドラの列の道）。ほかは RuleBot（立直・フィーバーの道）
fn run(rules: &Rules, seeds: impl Iterator<Item = u64>, eager: bool, seen: &mut Seen) {
    let (obs, calc) = (Observer::new(rules), ShantenCalc::for_rules(rules));
    let bot = RuleBot::new(rules);
    for seed in seeds {
        let mut rng = ChaCha8Rng::seed_from_u64(seed);
        let mut g = Game::new(rules.clone(), WallSource::Seed(0x15b_0000 + seed));
        while !g.is_over() {
            let k = g.current_kyoku();
            let mut acts = Vec::new();
            for d in g.decisions() {
                if d.choices.len() > 1 {
                    let at = format!("seed {seed} seat {} event {}", d.seat, k.events().len());
                    compare(rules, &obs, &calc, k, d.seat, &d.choices, seen, &at);
                }
                let grab = d.choices.iter().find(|a| {
                    matches!(
                        a,
                        Action::KitaTile(_)
                            | Action::Ankan(_)
                            | Action::Kakan(_)
                            | Action::Daiminkan
                    )
                });
                let a = match grab {
                    Some(a) if eager => *a,
                    _ if eager => greedy_choice(
                        &mut rng,
                        &d.choices,
                        &k.concealed_counts(d.seat),
                        k.melds(d.seat).len() as u8,
                        &calc,
                        30,
                    ),
                    _ => bot.choose(k, d),
                };
                acts.push((d.seat, a));
            }
            g.step(&acts).expect("legal");
        }
        for events in g.kyokus() {
            check_flipped(rules, &obs, events, seen, &format!("seed {seed}"));
        }
    }
}

/// CURRICULUM_V2 §16 の 2 の 1・2：本物のプリセット（3 つのキーが true）。判断ポイントでは `compare` の全部を、判断の外では立直している席の
/// フリテンの欄（`state_x` の 0〜2）をエンジンの `furiten_flags` と比べる。立直の人は和了を見送れないので、見逃しの 2 つはいつも false。
/// あわせて、フィーバーの人の判断ポイントがないことと、立直している人の選択肢にツモ・ロン・抜きがないことを確かめる
fn run_real(rules: &Rules, seeds: impl Iterator<Item = u64>, seen: &mut Seen) {
    let (obs, calc) = (Observer::new(rules), ShantenCalc::for_rules(rules));
    let bot = RuleBot::new(rules);
    for seed in seeds {
        let mut g = Game::new(rules.clone(), WallSource::Seed(0x16c_0000 + seed));
        while !g.is_over() {
            let k = g.current_kyoku();
            let events = k.events();
            let riichi = riichi_seats(events);
            for seat in 0..rules.table.num_players {
                if !riichi.contains(&seat) || k.fever().is_some_and(|f| f.seat == seat) {
                    continue;
                }
                let hand = k.concealed_counts(seat);
                let own_draw =
                    matches!(events.last(), Some(Event::Tsumo { actor, .. }) if *actor == seat);
                if total(&hand) % 3 != 1 && !own_draw {
                    continue;
                }
                let at = format!("seed {seed} seat {seat} event {}", events.len());
                let x = obs.observe_x(events, seat, &[]);
                let flags = k.furiten_flags(seat);
                for i in 0..3 {
                    assert_eq!(x.state_x[i] == 1.0, flags[i], "{at}: riichi furiten {i}");
                }
                assert!(!flags[1] && !flags[2], "{at}: a riichi seat passed a win");
                seen.riichi_points += 1;
                seen.riichi_river_furiten += usize::from(flags[0]);
            }
            let mut acts = Vec::new();
            for d in g.decisions() {
                let at = format!("seed {seed} seat {} event {}", d.seat, events.len());
                assert!(
                    k.fever().is_none_or(|f| f.seat != d.seat),
                    "{at}: a decision for the fever seat"
                );
                if riichi.contains(&d.seat) {
                    assert!(
                        !d.choices.iter().any(|a| matches!(
                            a,
                            Action::Tsumo | Action::Ron | Action::KitaTile(_)
                        )),
                        "{at}: riichi choices {:?}",
                        d.choices
                    );
                }
                if d.choices.len() > 1 {
                    compare(rules, &obs, &calc, k, d.seat, &d.choices, seen, &at);
                }
                acts.push((d.seat, bot.choose(k, d)));
            }
            let before = g.kyokus().count();
            g.step(&acts).expect("legal");
            let k = g.current_kyoku();
            if k.is_done() {
                compare_at_end(rules, &obs, k, seen, &format!("seed {seed} kyoku {before}"));
            }
        }
        for events in g.kyokus() {
            check_flipped(rules, &obs, events, seen, &format!("seed {seed}"));
        }
    }
}

#[test]
fn fields_match_the_engine_in_random_kyoku_on_the_real_fever_preset() {
    let rules = presets::fever_sanma();
    assert!(
        rules.riichi.auto_win_after_riichi
            && rules.fever.promote_on_kita
            && rules.fever.auto_kan_kita
    );
    let mut seen = Seen::default();
    let n = if std::env::var_os("MJ_FULL").is_some() {
        1000
    } else {
        60
    };
    run_real(&rules, 0..n, &mut seen);
    eprintln!("{seen:?}");
    assert!(
        seen.points > 0
            && seen.end_points > 0
            && seen.after_auto_win > 0
            && seen.after_promotion > 0
            && seen.after_auto_kan > 0
            && seen.in_fever > 0
            && seen.after_fever_win > 0
            && seen.riichi_points > 0
            && seen.flipped_points > 0,
        "{seen:?}"
    );
}

/// フィーバー三麻の、2026-12-18 の 3 つのキー（立直の後の和了の強制・抜きでの昇格・フィーバーの人の自動の暗槓と抜き）を入れる前のルール。
/// 立直の人の見送り・フィーバー中の判断ポイントを確かめるため（新しいキーではどちらも自動で、判断ポイントがない。オーナー 2026-12-18）
fn fever_before_0_9() -> Rules {
    let mut r = presets::fever_sanma();
    r.riichi.auto_win_after_riichi = false;
    r.fever.promote_on_kita = false;
    r.fever.auto_kan_kita = false;
    r
}

#[test]
fn fields_match_the_engine_in_random_fever_kyoku() {
    let rules = fever_before_0_9();
    let mut seen = Seen::default();
    if std::env::var_os("MJ_FULL").is_some() {
        run(&rules, 0..2000, false, &mut seen);
        run(&rules, 0..400, true, &mut seen);
    } else {
        // フィーバーに入った後の判断がある局（64・74・389 は和了の後の判断も）と、ふつうの局
        let fever = [33, 51, 64, 74, 77, 193, 389];
        run(&rules, (0..5).chain(fever), false, &mut seen);
        run(&rules, 0..3, true, &mut seen);
    }
    eprintln!("{seen:?}");
    assert!(
        seen.after_nuki > 0
            && seen.after_kan > 0
            && seen.in_fever > 0
            && seen.after_fever_win > 0
            && seen.furiten[0] > 0
            && seen.tenpai_opp > 0
            && seen.red_sevens > 0
            && seen.rainbow_sevens > 0
            && seen.opp_marks > 0
            && seen.cut_sevens > 0
            && seen.fever_reach > 0
            && seen.pulls > 0
            && seen.new_pons > 0
            && seen.new_cuts > 0
            && seen.flipped_points > 0
            && seen.flipped_drawn > 0
            && seen.flipped_waits > 0,
        "{seen:?}"
    );
}

// ---------------------------------------------------------------- 手で組んだ形

fn tiles(s: &str) -> Vec<Tile> {
    s.split_whitespace().map(|t| t.parse().unwrap()).collect()
}

fn bit(s: &str) -> u64 {
    1 << s.parse::<Tile>().unwrap().kind().index()
}

/// 席 0 の配牌だけを替えた局の始まり（ほかの牌は見ない）
fn start(rules: &Rules, hand: &str) -> Event {
    let g = Game::new(rules.clone(), WallSource::Seed(1));
    let Event::KyokuStart(s) = &g.current_kyoku().events()[0] else {
        panic!("kyoku_start")
    };
    let mut s: KyokuStart = (**s).clone();
    s.oya = 0;
    s.tehais[0] = tiles(hand);
    assert_eq!(s.tehais[0].len(), 13);
    Event::KyokuStart(Box::new(s))
}

fn draw(actor: u8, pai: &str) -> Event {
    Event::Tsumo {
        actor,
        pai: pai.parse().unwrap(),
        rinshan: false,
    }
}

fn cut(actor: u8, pai: &str) -> Event {
    Event::Dahai {
        actor,
        pai: pai.parse().unwrap(),
        tsumogiri: true,
    }
}

fn dahai(pai: &str) -> Action {
    Action::Dahai {
        tile: pai.parse().unwrap(),
        tsumogiri: false,
    }
}

#[test]
fn kokushi_waiting_for_the_seven_that_reads_as_nine() {
    let rules = presets::fever_sanma();
    let obs = Observer::new(&rules);
    // 9m だけがない国士無双：7m を 9m と読んで和了できる
    let hand = "1m 1p 9p 1s 9s E S W N P F C C";
    let mut ev = vec![start(&rules, hand), draw(0, "2p")];
    let o = obs.observe(&ev, 0, &[dahai("2p")], &RewardInput::default());
    assert_eq!(
        o.cand_waits[tile_index("2p".parse().unwrap())],
        bit("7m"),
        "7m だけの待ち"
    );
    assert_eq!(o.shanten, 0);
    let x = obs.observe_x(&ev, 0, &[dahai("2p")]);
    let two = tile_index("2p".parse().unwrap()) * TILE_X_PER_WIDE;
    assert_eq!(x.tile_x[two], 0.0, "2p を切ってもフリテンでない");

    // 7m を切ると河のフリテン（`policy` の `self`・`state_x`・切った後の `tile_x`）
    ev[1] = draw(0, "7mr");
    let x = obs.observe_x(&ev, 0, &[dahai("7mr")]);
    let seven = wide_tile_index("7mr".parse().unwrap()) * TILE_X_PER_WIDE;
    assert_eq!(x.tile_x[seven], 1.0, "7m を切った後はフリテン");
    ev.extend([cut(0, "7mr"), draw(1, "7mr"), cut(1, "7mr")]);
    let o = obs.observe(&ev, 0, &[Action::Pass], &RewardInput::default());
    assert_eq!(section(&obs, &o, "self")[3], 1.0);
    let x = obs.observe_x(&ev, 0, &[Action::Pass]);
    assert_eq!(x.state_x[..3], [1.0, 0.0, 0.0]);

    // 補助ラベル：席 1 から見た席 0 の待ち（相対の席 2）
    let o = obs.observe(&ev, 1, &[Action::Pass], &RewardInput::default());
    let w: Vec<usize> = (0..NUM_KINDS)
        .filter(|t| o.aux[3 * NUM_KINDS + 6 + NUM_KINDS + t] == 1.0)
        .collect();
    assert_eq!(w, [6], "7m");
}

#[test]
fn chiitoi_with_four_of_a_kind() {
    let rules = presets::fever_sanma();
    let obs = Observer::new(&rules);
    let mut ev = vec![
        start(&rules, "2p 2p 2p 2p 8p 8p 4s 4s 6s 6s E E S"),
        draw(0, "C"),
    ];
    let o = obs.observe(&ev, 0, &[dahai("C")], &RewardInput::default());
    assert_eq!(o.cand_waits[tile_index("C".parse().unwrap())], bit("S"));
    assert_eq!(o.shanten, 0);
    ev.extend([cut(0, "C"), draw(1, "S"), cut(1, "S")]);
    ev.extend([draw(2, "S"), cut(2, "S")]);
    let x = obs.observe_x(&ev, 0, &[Action::Pass]);
    assert_eq!(x.state_x[..3], [0.0, 1.0, 0.0], "席 1 の南の見逃し（同巡）");
}

/// 加槓のカンドラは槍槓の判断の前にめくれる。まだ答えていない加槓の牌は「見逃した牌」ではない（無作為の局の種 139 で見つけた）
#[test]
fn a_kakan_tile_under_decision_is_not_passed_yet() {
    let rules = presets::fever_sanma();
    let obs = Observer::new(&rules);
    let eight: Tile = "8p".parse().unwrap();
    let mut ev = vec![
        start(&rules, "7pr 9p 1s 2s 3s 4s 5sr 6s 7sr 8s 9s E E"),
        draw(1, "8p"),
        Event::Kakan {
            actor: 1,
            pai: eight,
            consumed: vec![eight; 3],
            tsumogiri: true,
        },
        Event::Dora {
            dora_indicator: "E".parse().unwrap(),
        },
    ];
    let x = obs.observe_x(&ev, 0, &[Action::Ron, Action::Pass]);
    assert_eq!(x.state_x[..3], [0.0; 3], "判断の時はまだ");
    ev.extend([
        Event::Tsumo {
            actor: 1,
            pai: "S".parse().unwrap(),
            rinshan: true,
        },
        cut(1, "S"),
    ]);
    let x = obs.observe_x(&ev, 0, &[Action::Pass]);
    assert_eq!(
        x.state_x[..3],
        [0.0, 1.0, 0.0],
        "見逃した後は同巡のフリテン"
    );
}

/// 席 `seat` の、`prefix` で始まる選択肢を選ぶ
fn act_like(k: &mut Kyoku, seat: u8, prefix: &str) {
    let a = choices(k, seat)
        .into_iter()
        .find(|c| c.starts_with(prefix))
        .unwrap_or_else(|| panic!("seat {seat}: no {prefix} in {:?}", choices(k, seat)));
    act(k, seat, &a);
}

/// 天鳳三麻・雀魂三麻でも、前の槓（大明槓・加槓）の後めくりが残ったまま次の加槓をすると「加槓 → めくり → 槍槓の判断」に並ぶ。
/// まだ答えていない加槓の牌を見逃しに数えず、見逃した後は数える（エンジンの `furiten_flags` と同じ）
#[test]
fn a_pending_kan_dora_before_a_chankan_decision_is_not_a_pass() {
    // 席 0：5s を引いて S を切ると 8p だけの待ち
    let s0 = "1p 2p 3p 4p 5p 6p 7p 9p 3s 4s E E S";
    let s2 = "8p C F F P P W W 6s 6s 2s 2p 3p";
    // この並びになるのは直す前の値（ankan_immediate_after_pass・加槓の宣言でめくる）：凍結した名前で（2026-12-18 の三麻のルールの値の直しの前の値。凍結した名前、SANMA_RULES_FIX_PLAN §2）
    for rules in [presets::tenhou_sanma_v1(), presets::mjsoul_sanma_v1()] {
        let obs = Observer::new(&rules);
        for (daiminkan, riichi) in [(false, false), (false, true), (true, false), (true, true)] {
            let at = format!("daiminkan {daiminkan} riichi {riichi}");
            let (s1, draws) = if daiminkan {
                (
                    "8p 8p C C C 1m 1m 9m 9m 1s 1s 2s 4p",
                    "9s 9s 7s 7s 5s 9s 7s",
                )
            } else {
                (
                    "8p 8p C C 1m 1m 9m 9m 1s 1s 2s 2s 4p",
                    "9s 9s 7s 7s 7s 5s C",
                )
            };
            let mut k = Scenario::new(rules.clone(), &[s0, s1, s2])
                .draws(draws)
                .rinshan("8p E")
                .kyoku();
            act(&mut k, 0, "dahai:9s:tsumogiri");
            act(&mut k, 1, "dahai:9s:tsumogiri");
            act_like(&mut k, 2, "dahai:8p");
            act_like(&mut k, 1, "pon:");
            act_like(&mut k, 1, "dahai:4p");
            if !daiminkan {
                act_like(&mut k, 2, "dahai:C");
                act_like(&mut k, 1, "pon:");
                act_like(&mut k, 1, "dahai:2s");
            }
            act(&mut k, 2, "dahai:7s:tsumogiri");
            act_like(&mut k, 0, if riichi { "reach:S" } else { "dahai:S" });
            if daiminkan {
                act(&mut k, 1, "dahai:9s:tsumogiri");
                act_like(&mut k, 2, "dahai:C");
                act_like(&mut k, 1, "daiminkan");
            } else {
                act_like(&mut k, 1, "kakan:C");
            }
            act_like(&mut k, 1, "kakan:8p");
            let ev = k.events();
            assert!(
                matches!(
                    ev[ev.len() - 2..],
                    [Event::Kakan { .. }, Event::Dora { .. }]
                ),
                "{at}: 加槓 → めくり"
            );
            let d = k.decisions().iter().find(|d| d.seat == 0).expect("chankan");
            assert!(d.choices.contains(&Action::Ron), "{at}");
            assert_eq!(k.furiten_flags(0), [false; 3], "{at}");
            let x = obs.observe_x(ev, 0, &d.choices);
            assert_eq!(x.state_x[..3], [0.0; 3], "{at}: 判断の時はまだ");
            act(&mut k, 0, "pass");
            act(&mut k, 1, "dahai:E:tsumogiri");
            let want = [false, !riichi, riichi];
            assert_eq!(k.furiten_flags(0), want, "{at}");
            let x = obs.observe_x(k.events(), 0, &[Action::Pass]);
            assert_eq!(
                x.state_x[..3],
                want.map(|b| f32::from(u8::from(b))),
                "{at}: 見逃した後"
            );
        }
    }
}

#[test]
fn dead_tiles_do_not_make_a_tenpai() {
    let rules = presets::fever_sanma();
    let obs = Observer::new(&rules);
    // フィ萬 2 枚と 1s 2 枚：使える牌なら双ポンの聴牌。フィ萬は形に使えないので、あと 2 枚（1 向聴）
    let ev = vec![
        start(&rules, "1p 2p 3p 4p 5pr 6p 7pr 8p 9p 1s 1s Fm Fm"),
        draw(0, "C"),
    ];
    let o = obs.observe(&ev, 0, &[dahai("C")], &RewardInput::default());
    assert_eq!(o.cand_waits[tile_index("C".parse().unwrap())], 0);
    assert_eq!(o.shanten, 1);
}

/// 和了した後の持ち点・フィーバーの人のフリテン：`hora` の後の局の続きを、トークンを足さずに読む
#[test]
fn a_fever_win_updates_scores_without_a_token() {
    let rules = presets::fever_sanma();
    let obs = Observer::new(&rules);
    let mut found = 0;
    let bot = RuleBot::new(&rules);
    for seed in 0.. {
        let mut g = Game::new(rules.clone(), WallSource::Seed(0x15b_0000 + seed));
        let mut wins = 0;
        while !g.is_over() {
            let k = g.current_kyoku();
            let acts: Vec<_> = g
                .decisions()
                .iter()
                .map(|d| (d.seat, bot.choose(k, d)))
                .collect();
            g.step(&acts).expect("legal");
            let k = g.current_kyoku();
            // 続く和了のうち、まだ見ていないもの（和了は判断なしで進むので、1 手で何回も起きうる）
            let at: Vec<usize> = (0..k.events().len())
                .filter(|&i| matches!(&k.events()[i], Event::Hora(h) if h.continues == Some(true)))
                .collect();
            let Some(&i) = at.get(wins) else {
                continue;
            };
            wins += 1;
            let Event::Hora(h) = &k.events()[i] else {
                unreachable!()
            };
            let winner = h.actor;
            let (before, after) = (&k.events()[..i], &k.events()[..=i]);
            let r = RewardInput::default();
            let (a, b) = (
                obs.observe(before, winner, &[], &r),
                obs.observe(after, winner, &[], &r),
            );
            assert_eq!(a.events, b.events, "トークンは増えない");
            assert_eq!(
                section(&obs, &b, "seats")[0],
                h.scores[usize::from(winner)] as f32 / 100.0
            );
            let v = obs.seat_view(after, winner).ext.fever.expect("fever");
            assert!(v.mine && usize::from(v.wins) == wins);
            let other = obs.seat_view(after, (winner + 1) % 3).ext.fever;
            assert!(other.is_some_and(|f| !f.mine && usize::from(f.wins) == wins));
            found += 1;
        }
        if found >= 3 {
            break;
        }
    }
}

#[test]
fn north_pon_is_yakuhai_in_fever_only() {
    let field = |rules: &Rules, pair: &str| {
        let ev = vec![
            start(rules, &format!("1p 2p 3p 4p 6p 7p 8p 9p 1s 1s 2s {pair}")),
            draw(1, pair.split(' ').next().unwrap()),
            cut(1, pair.split(' ').next().unwrap()),
        ];
        let t = tiles(pair);
        let x = Observer::new(rules).observe_x(&ev, 0, &[Action::Pon(t[0], t[1]), Action::Pass]);
        x.act_x[4 * ACT_X_PER + 2]
    };
    let mut yonma = presets::test_yonma();
    assert_eq!(field(&presets::fever_sanma(), "N N"), 1.0);
    assert_eq!(field(&presets::fever_sanma(), "S S"), 0.0);
    assert_eq!(field(&yonma, "N N"), 0.0, "席 0 の自風でも場風でもない北");
    yonma.kita.north_as_meld = mj_core::rules::NorthAsMeld::Yakuhai;
    assert_eq!(field(&yonma, "N N"), 1.0);
}

#[test]
fn points_are_scaled_by_the_scoring() {
    for (r, want) in [
        (presets::tenhou_sanma(), 10000.0),
        (presets::mjsoul_sanma(), 10000.0),
        (presets::test_yonma(), 10000.0),
        (presets::fever_sanma(), 100.0),
    ] {
        assert_eq!(points_scale(&r), want);
    }
    let rules = presets::fever_sanma();
    let ext = rule_ext_features(&rules);
    let keys = rule_ext_keys();
    assert_eq!(ext.len(), keys.len());
    let of = |k: &str| -> Vec<f32> {
        keys.iter()
            .zip(&ext)
            .filter(|(x, _)| *x == k)
            .map(|(_, v)| *v)
            .collect()
    };
    assert_eq!(of("rake.fever_per_win"), [0.02]);
    assert_eq!(of("rake.fever_max"), [0.1]);
    assert_eq!(of("fever.tenpai_bonus_each"), [0.05]);
    assert_eq!(of("rake.min"), [rules.rake.min as f32 / 100.0]);
    assert_eq!(of("rake.unit"), [rules.rake.unit as f32 / 100.0]);
    assert_eq!(of("rake.max"), [rules.rake.max as f32 / 100.0]);
    // 1m 2 枚・フィ萬 1 枚・バ萬 1 枚（並びは `KitaTile`）
    let mut nuki = of("fever.trigger_nuki");
    nuki.sort_by(f32::total_cmp);
    assert_eq!(nuki, [0.0, 0.5, 0.5, 1.0]);

    // 聴牌料（10 点）
    let obs = Observer::new(&rules);
    let ev = vec![
        start(&rules, "1p 2p 3p 4p 6p 7pr 8p 9p 1s 1s 2s E E"),
        draw(0, "C"),
    ];
    let o = obs.observe(&ev, 0, &[dahai("C")], &RewardInput::default());
    assert_eq!(o.table_facts[2], 0.1);

    // ダマ・立直の点（割る数 100）と、点差の条件：mj-core の答えを割ったもの
    let ev = vec![
        start(&rules, "1p 2p 3p 4p 6p 8p 9p 9p C C C 3s 3s"),
        draw(0, "5pr"),
    ];
    let c = [dahai("9p")];
    let (o, x) = obs.observe_with_x(&ev, 0, &c, &RewardInput::default());
    let v = obs.seat_view(&ev, 0);
    let nine: TileKind = "9p".parse::<Tile>().unwrap().kind();
    let i = tile_index("9p".parse().unwrap());
    let w = v.discard_wait_info(&rules, nine);
    let w = w.expect("tenpai");
    assert!(w.dama_points >= 2.0);
    assert_eq!(o.cand_x[i * 11 + 4], w.dama_points / 100.0);
    assert_eq!(o.cand_x[i * 11 + 5], w.riichi_points / 100.0);
    assert_eq!(x.tile_x[i * TILE_X_PER_WIDE + 2], w.dama_points / 100.0);
    assert_eq!(x.tile_x[i * TILE_X_PER_WIDE + 3], w.riichi_points / 100.0);
    let mut h = v.hand;
    h[nine.index()] -= 1;
    let mut after = v.clone();
    after.hand = h;
    let scores = [0, -20, 35];
    let mut gaps = 0;
    // 点差（mj-core は 10000 で割っている）：席 2 が 35 点上の卓で、ツモのダマ
    let Event::KyokuStart(mut s) = ev[0].clone() else {
        unreachable!()
    };
    s.scores = scores.to_vec();
    let ev = [Event::KyokuStart(s), ev[1].clone()];
    let x = obs.observe_x(&ev, 0, &c);
    let mut start = TableState::start(&rules);
    start.scores = scores.to_vec();
    let t = TableView {
        start,
        scores: scores.to_vec(),
        kyotaku: 0,
        seat: 0,
    };
    let o = after.win_outlook(&rules, &t, &h, false).expect("tenpai");
    for (way, cols) in o.iter().enumerate().take(3) {
        for (j, s) in cols.iter().enumerate() {
            let at = i * TILE_X_PER_WIDE + 7 + YAKU_DIST + (way * 2 + j) * RANK_STATS + 4;
            let want = s.gap_above * 100.0;
            assert!((x.tile_x[at] - want).abs() < 1e-5, "{way} {j}");
            gaps += usize::from(want > 0.01);
        }
    }
    assert!(gaps > 0);
}

/// CURRICULUM_V2 §16 の 2 の 3（オーナー 2026-12-22）：抜きでの昇格（牌譜の `kita.fever`）の後の観測。本物のフィーバー三麻のプリセットで、
/// 抜きが通った後（次の行が局の続く和了でない）の全部の時点で、全員の観測のフィーバーの状態（`SeatView::ext.fever`）がエンジンと同じで、
/// `fever_x` の席ごとの欄（フィーバーに入った・そのダブル）が `kita.fever` の印のとおり。昇格の前に作っていた観測は昇格を知らない
#[test]
fn promotion_by_kita_reaches_the_observation() {
    let rules = presets::fever_sanma();
    let obs = Observer::new(&rules);
    let bot = RuleBot::new(&rules);
    let r = RewardInput::default();
    let at = FEVER_X_SECTIONS
        .iter()
        .take_while(|(n, _)| *n != "seats")
        .map(|(_, w)| w)
        .sum::<usize>();
    let (mut promotions, mut doubles, mut checked, mut fever_wins) = (0, 0, 0, 0);
    let want = if std::env::var("MJ_FULL").is_ok() {
        40
    } else {
        6
    };
    for seed in 0..4000u64 {
        let mut g = Game::new(rules.clone(), WallSource::Seed(0x16b_0000 + seed));
        let mut counted: Option<(usize, usize)> = None;
        while !g.is_over() {
            let k = g.current_kyoku();
            let acts: Vec<_> = g
                .decisions()
                .iter()
                .map(|d| (d.seat, bot.choose(k, d)))
                .collect();
            g.step(&acts).expect("legal");
            let k = g.current_kyoku();
            let ev = k.events();
            // 通った昇格（次の行が続く和了でない）の最後のもの
            let last = (0..ev.len().saturating_sub(1))
                .rev()
                .find_map(|i| match &ev[i] {
                    Event::Kita {
                        actor,
                        fever: Some(d),
                        ..
                    } if !matches!(&ev[i + 1], Event::Hora(h) if h.continues == Some(true)) => {
                        Some((i, *actor, *d))
                    }
                    _ => None,
                });
            let Some((i, actor, double)) = last else {
                continue;
            };
            for seat in 0..3u8 {
                assert_eq!(
                    obs.seat_view(ev, seat).ext.fever,
                    k.seat_view(seat).ext.fever,
                    "seed {seed} seat {seat}"
                );
                let rel = usize::from((actor + 3 - seat) % 3);
                let fx = &obs.observe(ev, seat, &[], &r).fever_x[at + rel * 11..at + rel * 11 + 5];
                assert_eq!(fx[2], 1.0, "entered fever, seed {seed}");
                if double {
                    assert_eq!(fx[3], 1.0, "double, seed {seed}");
                }
                // 和了の回数 ÷ 5：その席がフィーバーに入ってから（立直で入って和了した後に抜きで二重に昇格した時は、昇格の前の和了も数える。
                // nightly 51186065384 の seed 635）の続く和了（局を終える和了は観測が読まない）
                let entered = ev[..=i]
                    .iter()
                    .position(|e| {
                        matches!(e, Event::ReachAccepted { actor: a, fever: Some(_), .. } if *a == actor)
                            || matches!(e, Event::Kita { actor: a, fever: Some(_), .. } if *a == actor)
                    })
                    .expect("the promotion itself");
                let wins = ev[entered..]
                    .iter()
                    .filter(|e| matches!(e, Event::Hora(h) if h.actor == actor && h.continues == Some(true)))
                    .count();
                assert_eq!(fx[4], wins as f32 / 5.0, "wins, seed {seed}");
                fever_wins += usize::from(wins > 0);
                // 昇格の行の前までの観測（抜きの判断の時点）は、その抜きの昇格を知らない
                let before =
                    &obs.observe(&ev[..i], seat, &[], &r).fever_x[at + rel * 11..at + rel * 11 + 4];
                if !ev[..i].iter().any(|e| matches!(e, Event::ReachAccepted { actor: a, fever: Some(_), .. } if *a == actor)
                    || matches!(e, Event::Kita { actor: a, fever: Some(_), .. } if *a == actor))
                {
                    assert_eq!(before[2], 0.0, "seed {seed}");
                }
                checked += 1;
            }
            // 1 つの昇格を 1 回だけ数える（局が変わると行の数が減る）
            if counted.is_none_or(|(len, j)| ev.len() < len || j != i) {
                promotions += 1;
                doubles += usize::from(double);
            }
            counted = Some((ev.len(), i));
        }
        if promotions >= want {
            break;
        }
    }
    eprintln!(
        "promotions by kita {promotions} (double {doubles}) checked {checked} with fever wins {fever_wins}"
    );
    assert!(promotions >= want, "only {promotions} promotions by kita");
}

/// Q-学習-5 の答え（オーナー 2026-12-31）：フィーバーの観測の版 2 の `fever_opp`。手で作った局面で、相手の席ごとに
/// 抜きでの昇格の条件（`fever.trigger_nuki` ＝ 1m・1m・Fm・Bm）まであと何枚か / 4 と、足りない牌のまだ見えていない枚数 / 4 を確かめる。
/// 席 1 が 1m を 1 枚、席 2 が Fm を 1 枚抜いた後の、席 0 の観測。ふつうの卓では空
#[test]
fn fever_opp_counts_the_nuki_left_for_promotion() {
    use mj_features::obs::{FEVER_OPP, FEVER_OPP_SECTIONS};
    let rules = presets::fever_sanma();
    let mut want = rules
        .fever
        .trigger_nuki
        .iter()
        .map(|t| t.kind().index())
        .collect::<Vec<_>>();
    want.sort();
    let (m1, fm, bm) = (0usize, 2usize, 4usize);
    assert_eq!(
        want,
        [m1, m1, fm, bm],
        "the preset's trigger is 1m 1m Fm Bm"
    );
    let copies = mj_core::wall::kind_copies(&rules.tiles);
    assert_eq!([copies[m1], copies[fm], copies[bm]], [4, 2, 2]);
    let obs = Observer::new(&rules);
    let Event::KyokuStart(s0) = start(&rules, "1p 2p 3p 4p 6p 7p 8p 9p 1s 1s 2s E E") else {
        unreachable!()
    };
    let mut s = *s0;
    // ドラ表示牌は抜きの牌でない牌にする（見えている枚数を手で数えるため）
    s.dora_indicator = "S".parse().unwrap();
    let kita = |actor: u8, pai: &str| Event::Kita {
        actor,
        pai: pai.parse().unwrap(),
        tsumogiri: true,
        fever: None,
    };
    let rinshan = |actor: u8, pai: &str| Event::Tsumo {
        actor,
        pai: pai.parse().unwrap(),
        rinshan: true,
    };
    let ev = vec![
        Event::KyokuStart(Box::new(s)),
        draw(0, "W"),
        cut(0, "W"),
        draw(1, "1m"),
        kita(1, "1m"),
        rinshan(1, "C"),
        cut(1, "C"),
        draw(2, "Fm"),
        kita(2, "Fm"),
        rinshan(2, "C"),
        cut(2, "C"),
        draw(0, "F"),
    ];
    let o = obs.observe(&ev, 0, &[dahai("F")], &RewardInput::default());
    assert_eq!(
        FEVER_OPP_SECTIONS.iter().map(|s| s.1).sum::<usize>(),
        FEVER_OPP
    );
    assert_eq!(o.fever_opp.len(), FEVER_OPP);
    // 並び：相手（相対の席 1・2・3）× 牌（N・1m・Fm・Bm）
    let short = &o.fever_opp[..12];
    let unseen = &o.fever_opp[12..];
    // 席 1：1m があと 1 枚、Fm・Bm が 1 枚ずつ。北は条件にない
    assert_eq!(&short[0..4], &[0.0, 0.25, 0.25, 0.25]);
    // 席 2：1m があと 2 枚、Fm は足りた、Bm が 1 枚
    assert_eq!(&short[4..8], &[0.0, 0.5, 0.0, 0.25]);
    // まだ見えていない枚数：1m は 4 − 抜かれた 1、Fm は 2 − 抜かれた 1、Bm は 2（足りない牌だけ）
    assert_eq!(&unseen[0..4], &[0.0, 0.75, 0.25, 0.5]);
    assert_eq!(&unseen[4..8], &[0.0, 0.75, 0.0, 0.5]);
    // 三麻の 3 つ目の相手はない
    assert!(short[8..].iter().chain(&unseen[8..]).all(|x| *x == 0.0));
    // 自分の手の 1m も見えている枚数に入る（席 2 から見ると、席 0 の手の外の 1m は抜かれた 1 枚だけ見えている）
    let o2 = obs.observe(&ev[..9], 2, &[], &RewardInput::default());
    // 席 2 から見て、相対の席 1 は席 0（何も抜いていない）、2 は席 1
    assert_eq!(&o2.fever_opp[0..4], &[0.0, 0.5, 0.25, 0.25]);
    assert_eq!(&o2.fever_opp[4..8], &[0.0, 0.25, 0.25, 0.25]);
    // 席 2 の見えていない枚数は、席 2 の配牌（手で決めていない）を引いて数える：1m は 4 − 抜かれた 1 − 手、Fm は 2 − 自分で抜いた 1 − 手
    let Event::KyokuStart(s2) = &ev[0] else {
        unreachable!()
    };
    let in_hand = |k: usize| {
        s2.tehais[2]
            .iter()
            .filter(|t| t.kind().index() == k)
            .count() as f32
    };
    let left = |c: f32| c.max(0.0) / 4.0;
    assert_eq!(
        &o2.fever_opp[12..16],
        &[
            0.0,
            left(3.0 - in_hand(m1)),
            left(1.0 - in_hand(fm)),
            left(2.0 - in_hand(bm))
        ]
    );
    // ふつうの卓（広い卓でない）は空
    let plain = presets::tenhou_sanma();
    let po = Observer::new(&plain);
    let o3 = po.observe(
        &[
            start(&plain, "1p 2p 3p 4p 6p 7p 8p 9p 1s 1s 2s E E"),
            draw(0, "F"),
        ],
        0,
        &[dahai("F")],
        &RewardInput::default(),
    );
    assert!(o3.fever_opp.is_empty() && o3.fever_x.is_empty());
}
