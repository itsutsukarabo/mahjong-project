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
use mj_core::kyoku::{Kyoku, MeldKind, RANK_STATS, TableView, YAKU_DIST};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{Scenario, act, choices};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{KindCounts, NUM_KINDS, Tile, TileKind, Variant};
use mj_features::obs::{
    ACT_X_PER, Observation, Observer, RewardInput, TILE_X_PER, points_scale, rule_ext_features,
    rule_ext_keys,
};
use mj_features::{action_to_id, tile_index};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

/// 今の表（325）に番号のある選択肢だけ（`observe` は番号のない行動で止まる。FEVER_RULES_PLAN §21 の区切り 4）
fn known(choices: &[Action]) -> Vec<Action> {
    choices
        .iter()
        .copied()
        .filter(|a| action_to_id(a).is_some())
        .collect()
}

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
    let o = obs.observe(events, seat, &known(choices), &reward);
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
        let (i, kind) = (tile_index(*tile), tile.kind().index());
        let mut h = hand;
        h[kind] -= 1;
        let w = forms.waits(&h, closed);
        if action_to_id(a).is_some() {
            assert_eq!(o.cand_waits[i], w, "{at}: waits after {tile}");
        }
        let river = events.iter().any(|e| {
            matches!(e, Event::Dahai { actor, pai, .. }
                if *actor == seat && w >> pai.kind().index() & 1 == 1)
        });
        // 立直後の見逃しはここでは見ない（立直の後に切り方を選ぶことはない）
        assert_eq!(
            x.tile_x[i * TILE_X_PER] == 1.0,
            !fever && (river || w >> kind & 1 == 1),
            "{at}: furiten after {tile}"
        );
    }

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
            let i = tile_index(*tile) * TILE_X_PER + 1;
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
    }
}

#[test]
fn fields_match_the_engine_in_random_fever_kyoku() {
    let rules = presets::fever_sanma();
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
            && seen.cut_sevens > 0,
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
    let two = tile_index("2p".parse().unwrap()) * TILE_X_PER;
    assert_eq!(x.tile_x[two], 0.0, "2p を切ってもフリテンでない");

    // 7m を切ると河のフリテン（`policy` の `self`・`state_x`・切った後の `tile_x`）
    ev[1] = draw(0, "7mr");
    let x = obs.observe_x(&ev, 0, &[dahai("7mr")]);
    let seven = tile_index("7mr".parse().unwrap()) * TILE_X_PER;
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
    for rules in [presets::tenhou_sanma(), presets::mjsoul_sanma()] {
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
            // 立直した人が槍槓を見逃した後の欄（2）は、エンジンと違って 0 のまま（前からのずれ。FEVER_RULES_PLAN §21.10）
            if riichi {
                continue;
            }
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
    assert_eq!(x.tile_x[i * TILE_X_PER + 2], w.dama_points / 100.0);
    assert_eq!(x.tile_x[i * TILE_X_PER + 3], w.riichi_points / 100.0);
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
            let at = i * TILE_X_PER + 7 + YAKU_DIST + (way * 2 + j) * RANK_STATS + 4;
            let want = s.gap_above * 100.0;
            assert!((x.tile_x[at] - want).abs() < 1e-5, "{way} {j}");
            gaps += usize::from(want > 0.01);
        }
    }
    assert!(gaps > 0);
}
