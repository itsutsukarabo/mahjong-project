//! 区切り 4（FEVER_RULES_PLAN §21.11）の手で組んだ局：
//! - 自分のフリテンの欄（`state_x` の 0〜2 と `tile_x` の 0）が、打牌・加槓・抜きドラ・暗槓の見送りの前と後で、エンジンの
//!   `Kyoku::furiten_flags` と同じ（天鳳三麻・雀魂三麻・フィーバー、立直の有無）
//! - 和了で見えた裏ドラ表示牌と、アリスでめくった牌の数え方

use mj_core::action::Action;
use mj_core::event::{Event, Hora, KyokuStart};
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::{Kyoku, KyokuSetup};
use mj_core::rules::{Rules, WallLayout, presets};
use mj_core::scenario::{Scenario, act, choices, tiles};
use mj_core::tile::Tile;
use mj_core::wall::{Wall, tile_multiset};
use mj_features::obs::{FEVER_X_SECTIONS, Observer, RewardInput, TILE_X_PER, TILE_X_PER_WIDE};
use mj_features::tile_index;
use mj_features::wide::{is_wide, wide_tile_index};
use std::sync::Arc;

// ---------------------------------------------------------------- 見送りのフリテン

struct Table {
    rules: Rules,
    obs: Observer,
    k: Kyoku,
    /// 見た欄の組（どの列が立ったか）
    seen: [usize; 3],
}

/// 手（足りない分はほかに使わない牌で埋める）・ツモ・嶺上牌を決めた局
fn table(rules: &Rules, hands: [&str; 3], draws: &str, rinshan: &str) -> Table {
    let mut pool = tile_multiset(&rules.tiles);
    let mut take = |t: &Tile| {
        let i = pool.iter().position(|x| x == t);
        pool.remove(i.unwrap_or_else(|| panic!("no {t} left")));
    };
    let mut hands = hands.map(tiles);
    hands.iter().flatten().for_each(&mut take);
    let (draws_t, rinshan_t) = (tiles(draws), tiles(rinshan));
    draws_t.iter().chain(&rinshan_t).for_each(&mut take);
    // 埋める牌：2s〜8s だけ（抜きドラ・字牌・待ちの牌を入れない）
    for h in &mut hands {
        while h.len() < 13 {
            let i = pool
                .iter()
                .position(|t| (19..26).contains(&t.kind().index()));
            h.push(pool.remove(i.expect("filler")));
        }
    }
    let k = if rules.wall.layout == WallLayout::FixedRinshan {
        let mut rest = pool.into_iter().rev();
        let mut more = |v: Vec<Tile>, n: usize| -> Vec<Tile> {
            let short = n - v.len();
            v.into_iter().chain(rest.by_ref().take(short)).collect()
        };
        let (dora, ura) = (more(vec![], 1), more(vec![], 1));
        let rinshan = more(rinshan_t, usize::from(rules.wall.rinshan_tiles));
        let pile = more(draws_t, 59);
        let wall = Wall::new(hands.to_vec(), pile, dora, ura).with_rinshan(rinshan);
        let scores = vec![rules.points.starting; 3];
        Kyoku::new(
            Arc::new(rules.clone()),
            KyokuSetup::new(0, 0, 0, 0, 0, scores, wall),
        )
    } else {
        let text = hands.map(|h| h.iter().map(Tile::to_string).collect::<Vec<_>>().join(" "));
        Scenario::new(rules.clone(), &[&text[0], &text[1], &text[2]])
            .draws(draws)
            .rinshan(rinshan)
            .kyoku()
    };
    Table {
        rules: rules.clone(),
        obs: Observer::new(rules),
        k,
        seen: [0; 3],
    }
}

impl Table {
    fn run(&mut self, steps: &[(u8, &str)]) {
        for &(seat, prefix) in steps {
            self.settle(Some((seat, prefix)));
            let all = choices(&self.k, seat);
            let a = all
                .iter()
                .find(|c| c.starts_with(prefix))
                .unwrap_or_else(|| panic!("seat {seat}: no {prefix} in {all:?}"));
            act(&mut self.k, seat, a);
            self.check();
        }
    }

    /// 席 1・2 の鳴き・ロンを断る（次の手順でその席が選ぶものは残す）
    /// 席 0 も選ぶ番なら何もしない（`act` は、選ばなかった席を見送りにして進める）
    fn settle(&mut self, next: Option<(u8, &str)>) {
        if choices(&self.k, 0).iter().any(|c| c == "pass") {
            return;
        }
        for seat in [1, 2] {
            let all = choices(&self.k, seat);
            let wanted =
                next.is_some_and(|(s, p)| s == seat && all.iter().any(|c| c.starts_with(p)));
            if !wanted && all.iter().any(|c| c == "pass") {
                act(&mut self.k, seat, "pass");
                self.check();
            }
        }
    }

    /// 席 0 の欄を今のエンジンの答えと比べる
    fn check(&mut self) {
        let ev = self.k.events();
        let flags = self.k.furiten_flags(0);
        let drawn = match ev.last() {
            Some(Event::Tsumo { actor: 0, pai, .. }) => Some(*pai),
            _ => None,
        };
        let total: u8 = self.k.concealed_counts(0).iter().sum();
        if total % 3 != 1 && drawn.is_none() {
            return;
        }
        let choice: Vec<Action> = drawn
            .map(|tile| Action::Dahai {
                tile,
                tsumogiri: true,
            })
            .into_iter()
            .collect();
        let x = self.obs.observe_x(ev, 0, &choice);
        let got = [0, 1, 2].map(|i| x.state_x[i] == 1.0);
        assert_eq!(got, flags, "after {:?}", ev.last());
        for (n, f) in self.seen.iter_mut().zip(flags) {
            *n += usize::from(f);
        }
        // 立直の後のツモ切り：手が変わらないので、切った後のフリテンは今の河・立直後の見逃しと同じ（同巡は打牌で消える）
        let riichi = ev
            .iter()
            .any(|e| matches!(e, Event::Reach { actor: 0, .. }));
        if let (Some(t), true) = (drawn, riichi) {
            let i = if is_wide(&self.rules) {
                wide_tile_index(t) * TILE_X_PER_WIDE
            } else {
                tile_index(t) * TILE_X_PER
            };
            assert_eq!(x.tile_x[i] == 1.0, flags[0] || flags[2], "tile_x of {t}");
        }
    }
}

/// 席 0 の手と最初の打牌（聴牌になる）、その後の手順。最後の手順の前に席 0 がロンを見送る
struct Case {
    name: &'static str,
    rules: &'static [fn() -> Rules],
    hands: [&'static str; 3],
    draws: &'static str,
    rinshan: &'static str,
    /// 席 0 の聴牌の打牌
    cut: &'static str,
    /// 聴牌の前・後（見送りまで）・見送りの後
    before: &'static [(u8, &'static str)],
    after: &'static [(u8, &'static str)],
    rest: &'static [(u8, &'static str)],
}

const PLAIN: &[fn() -> Rules] = &[presets::tenhou_sanma, presets::mjsoul_sanma];
const KOKUSHI_ANKAN: &[fn() -> Rules] = &[presets::mjsoul_sanma];
const FEVER: &[fn() -> Rules] = &[fever_before_0_9];

/// フィーバー三麻の、2026-12-18 の 3 つのキー（立直の後の和了の強制・抜きでの昇格・フィーバーの人の自動の暗槓と抜き）を入れる前のルール。
/// 立直の人の見送り・フィーバー中の判断ポイントを確かめるため（新しいキーではどちらも自動で、判断ポイントがない。オーナー 2026-12-18）
fn fever_before_0_9() -> Rules {
    let mut r = presets::fever_sanma();
    r.riichi.auto_win_after_riichi = false;
    r.fever.promote_on_kita = false;
    r.fever.auto_kan_kita = false;
    r
}

const CASES: &[Case] = &[
    Case {
        name: "加槓",
        rules: PLAIN,
        hands: ["1p 2p 3p 4p 5p 6p 7p 9p 3s 4s E E S", "8p 8p W", "8p P"],
        draws: "9s F 9s 9s 5s 8p P F",
        rinshan: "F",
        cut: "S",
        before: &[
            (0, "dahai:9s"),
            (1, "dahai:F"),
            (2, "dahai:8p"),
            (1, "pon:"),
            (1, "dahai:W"),
            (2, "dahai:9s"),
        ],
        after: &[(1, "kakan:8p")],
        rest: &[(1, "dahai:F"), (2, "dahai:P")],
    },
    Case {
        name: "加槓（フィーバー）",
        rules: FEVER,
        hands: ["1p 2p 3p 4p 5pr 6p 7pr 9p 3s 4s E E S", "8p 8p W", "8p P"],
        draws: "9s F 9s 9s 5sr 8p P F",
        rinshan: "F",
        cut: "S",
        before: &[
            (0, "dahai:9s"),
            (1, "dahai:F"),
            (2, "dahai:8p"),
            (1, "pon:"),
            (1, "dahai:W"),
            (2, "dahai:9s"),
        ],
        after: &[(1, "kakan:8p")],
        rest: &[(1, "dahai:F"), (2, "dahai:P")],
    },
    Case {
        name: "打牌",
        rules: PLAIN,
        hands: ["1p 2p 3p 4p 5p 6p 7p 8p 9p 3s 4s N S", "W", "P"],
        draws: "N 8s 2s F F",
        rinshan: "",
        cut: "S",
        before: &[],
        after: &[(1, "dahai:8s"), (2, "dahai:2s")],
        rest: &[],
    },
    Case {
        name: "打牌（フィーバー）",
        rules: FEVER,
        hands: ["1p 2p 3p 4p 5pr 6p 7pr 8p 9p 3s 4s E S", "W", "P"],
        draws: "E W 2s F F",
        rinshan: "",
        cut: "S",
        before: &[],
        after: &[(1, "dahai:W"), (2, "dahai:2s")],
        rest: &[],
    },
    Case {
        name: "抜いた北（一気通貫の単騎）",
        rules: PLAIN,
        hands: ["1p 2p 3p 4p 5p 6p 7p 8p 9p 3s 4s N S", "W", "P"],
        draws: "5s N P F",
        rinshan: "F",
        cut: "S",
        before: &[],
        after: &[(1, "kita")],
        rest: &[(1, "dahai:F"), (2, "dahai:P")],
    },
    Case {
        name: "抜いた 1m（国士無双）",
        rules: FEVER,
        hands: ["7mr 1p 9p 1s 9s E S W N P F C 2s", "W", "P"],
        draws: "1p 1m P F",
        rinshan: "F",
        cut: "2s",
        before: &[],
        after: &[(1, "kita:1m")],
        rest: &[(1, "dahai:F"), (2, "dahai:P")],
    },
    Case {
        name: "暗槓（国士無双）",
        rules: KOKUSHI_ANKAN,
        hands: ["1m 9m 1p 9p 1s 9s E S W N P F 2s", "C C C W", "P"],
        draws: "1p C P E",
        rinshan: "F",
        cut: "2s",
        before: &[],
        after: &[(1, "ankan:C")],
        rest: &[(1, "dahai:F"), (2, "dahai:P")],
    },
    Case {
        name: "暗槓（フィーバーの国士無双）",
        rules: FEVER,
        hands: ["1m 7mr 1p 9p 1s 9s E S W N P F 2s", "C C C W", "P"],
        draws: "1p C P E",
        rinshan: "F",
        cut: "2s",
        before: &[],
        after: &[(1, "ankan:C")],
        rest: &[(1, "dahai:F"), (2, "dahai:P")],
    },
];

#[test]
fn own_furiten_follows_every_kind_of_pass() {
    for c in CASES {
        for rules in c.rules {
            for riichi in [false, true] {
                eprintln!("{} 立直 {riichi}", c.name);
                let mut t = table(&rules(), c.hands, c.draws, c.rinshan);
                t.run(c.before);
                let cut = if riichi {
                    format!("reach:{}", c.cut)
                } else {
                    format!("dahai:{}", c.cut)
                };
                t.run(&[(0, &cut)]);
                t.run(c.after);
                assert!(
                    choices(&t.k, 0).contains(&"ron".to_string()),
                    "{}: {:?}",
                    c.name,
                    choices(&t.k, 0)
                );
                // 判断の時は、今の牌を数えない
                assert_eq!(t.seen, [0; 3], "{}", c.name);
                t.run(&[(0, "pass")]);
                for step in c.rest {
                    t.run(&[*step]);
                }
                t.settle(None);
                // 見送った後は、立直していなければ同巡、していれば立直後。立直していれば自分のツモの後も消えない
                let [_, turn, after] = t.seen;
                assert_eq!((turn > 0, after > 0), (!riichi, riichi), "{}", c.name);
                let own_draw =
                    t.k.events()
                        .iter()
                        .filter(|e| matches!(e, Event::Tsumo { actor: 0, .. }))
                        .count();
                assert!(own_draw >= 2, "{}: 席 0 の次のツモまで", c.name);
            }
        }
    }
}

/// 国士無双だけがロンできる抜きドラ：河のフリテンで選択肢が出ない人は、見送りに数えない
#[test]
fn a_furiten_kokushi_hand_is_not_offered_the_pulled_tile() {
    let mut t = table(
        &presets::fever_sanma(),
        ["1m 7mr 1p 1p 9p 1s 9s E S W N P F", "W", "P"],
        "2s W P C 1m C F",
        "3s",
    );
    t.run(&[
        (0, "dahai:1p"),
        (1, "dahai:W"),
        (2, "dahai:P"),
        (0, "dahai:2s"),
        (1, "kita:1m"),
        (1, "dahai:3s"),
    ]);
    let [river, turn, after] = t.seen;
    assert!(river > 0, "13 面待ちで 1p を切っている");
    assert_eq!((turn, after), (0, 0));
}

// ---------------------------------------------------------------- 裏ドラ・めくった牌

fn hora(actor: u8, target: u8, pai: &str, ura: &str, flipped: &str) -> Event {
    Event::Hora(Box::new(Hora {
        actor,
        target,
        pai: pai.parse().unwrap(),
        tehai: vec![],
        melds: vec![],
        yaku: vec![],
        han: 1,
        fu: 0,
        yakuman: 0,
        limit: mj_core::yaku::Limit::None,
        points: 2,
        ura_indicators: tiles(ura),
        alice_flipped: Some(tiles(flipped)),
        alice_mode: None,
        alice_hits: None,
        alice_steps: None,
        drawn: None,
        continues: Some(true),
        pao: None,
        deltas: vec![0; 3],
        scores: vec![0; 3],
    }))
}

fn draw(actor: u8, pai: &str, rinshan: bool) -> Event {
    Event::Tsumo {
        actor,
        pai: pai.parse().unwrap(),
        rinshan,
    }
}

fn cut(actor: u8, pai: &str) -> Event {
    Event::Dahai {
        actor,
        pai: pai.parse().unwrap(),
        tsumogiri: true,
    }
}

struct Got {
    /// 自分が引くめくった牌（表記と枚数）
    mine: Vec<(usize, f32)>,
    waits: [f32; 2],
    unseen: Vec<f32>,
    seen: [u8; 34],
}

fn look(obs: &Observer, ev: &[Event]) -> Got {
    let o = obs.observe(ev, 0, &[], &RewardInput::default());
    let at = |name: &str| {
        let i = FEVER_X_SECTIONS.iter().position(|s| s.0 == name).unwrap();
        let from: usize = FEVER_X_SECTIONS[..i].iter().map(|s| s.1).sum();
        o.fever_x[from..from + FEVER_X_SECTIONS[i].1].to_vec()
    };
    let w = at("flipped_waits");
    Got {
        mine: at("flipped_mine")
            .into_iter()
            .enumerate()
            .filter(|(_, x)| *x > 0.0)
            .map(|(k, x)| (k, x * 4.0))
            .collect(),
        waits: [w[0] * 12.0, w[1] * 12.0].map(|x: f32| x.round()),
        unseen: at("unseen"),
        seen: obs.seat_view(ev, 0).seen,
    }
}

fn kind(s: &str) -> usize {
    s.parse::<Tile>().unwrap().kind().index()
}

/// 席 0 がフィーバーに入り、E・S（の双ポン）を待つ。ツモ山は 59 枚（位置 0〜58）
fn in_fever() -> Vec<Event> {
    let g = Game::new(presets::fever_sanma(), WallSource::Seed(1));
    let Event::KyokuStart(s) = &g.current_kyoku().events()[0] else {
        panic!("kyoku_start")
    };
    let mut s: KyokuStart = (**s).clone();
    s.oya = 0;
    s.tehais[0] = tiles("7pr 7pr 7pn 1p 1p 1p 2p 3p 4p E E S S");
    s.dora_indicator = "9s".parse().unwrap();
    vec![
        Event::KyokuStart(Box::new(s)),
        draw(0, "W", false),
        Event::Reach {
            actor: 0,
            fever: Some(false),
        },
        cut(0, "W"),
        Event::ReachAccepted {
            actor: 0,
            scores: vec![0; 3],
            kyotaku: 1,
            fever: Some(false),
        },
        draw(1, "P", false),
        cut(1, "P"),
        draw(2, "E", false),
        cut(2, "E"),
    ]
}

#[test]
fn flipped_tiles_are_counted_by_who_draws_them() {
    let obs = Observer::new(&presets::fever_sanma());
    let mut ev = in_fever();
    let s0 = look(&obs, &ev);
    assert_eq!((s0.mine.len(), s0.waits), (0, [0.0; 2]));
    // 1 回目の和了：裏ドラは赤 7s。めくった牌は位置 57・55・53・51（引くのは席 0・1・2・0。次のツモ ＝ 位置 3 が席 0）
    ev.push(hora(0, 2, "E", "7sr", "S 2p S E"));
    ev.push(draw(0, "3p", false));
    let a = look(&obs, &ev);
    assert_eq!(a.mine, [(kind("E"), 1.0), (kind("S"), 1.0)]);
    assert_eq!(a.waits, [2.0, 1.0], "自分が引く S・E、席 2 が引く S");
    assert_eq!(
        a.seen[kind("7sr")],
        s0.seen[kind("7sr")] + 1,
        "裏ドラは見えた牌"
    );
    assert!(
        (s0.unseen[4] - a.unseen[4] - 1.0 / 3.0).abs() < 1e-6,
        "赤 7s"
    );
    assert_eq!(
        a.seen[kind("S")],
        s0.seen[kind("S")],
        "めくった牌は、まだ引ける"
    );
    // 同じ牌がもう一度見えても数え直さない。2 回目は前より多くめくった（位置 49 は席 1）
    let mut again = ev.clone();
    again.push(hora(0, 0, "3p", "7sr", "S 2p S E F"));
    again.push(cut(0, "3p"));
    let b = look(&obs, &again);
    assert_eq!(b.seen[kind("7sr")], a.seen[kind("7sr")]);
    assert_eq!((&b.mine, b.waits), (&a.mine, a.waits));
}

#[test]
fn a_kan_takes_its_column_out_of_the_flipped_tiles() {
    let obs = Observer::new(&presets::fever_sanma());
    let mut ev = in_fever();
    ev.push(hora(0, 2, "E", "7sr", "S 2p S E"));
    ev.push(draw(0, "1p", false));
    let before = look(&obs, &ev);
    // 1p の暗槓：末尾の列（位置 57・58）が外れ、めくってあった S がカンドラの表示牌になる。嶺上牌は別の列なので引く順は変わらない
    ev.push(Event::Ankan {
        actor: 0,
        consumed: tiles("1p 1p 1p 1p"),
        tsumogiri: true,
    });
    ev.push(Event::Dora {
        dora_indicator: "S".parse().unwrap(),
    });
    ev.push(draw(0, "4p", true));
    let a = look(&obs, &ev);
    assert_eq!(a.mine, [(kind("E"), 1.0)]);
    assert_eq!(a.waits, [1.0, 1.0]);
    assert_eq!(a.seen[kind("S")], before.seen[kind("S")] + 1, "表示牌");
    // 次の和了：裏ドラは 2 枚（前の 1 枚とカン裏）。めくりは外れた列の左（位置 55）から
    ev.push(hora(0, 0, "4p", "7sr Pp", "2p S E"));
    ev.push(cut(0, "4p"));
    let b = look(&obs, &ev);
    assert_eq!(b.seen[kind("7sr")], a.seen[kind("7sr")]);
    assert_eq!(b.seen[kind("P")], a.seen[kind("P")] + 1, "カン裏");
    assert_eq!((a.unseen[6], b.unseen[6]), (1.0, 0.0), "白ポッチ");
    assert_eq!((&b.mine, b.waits), (&a.mine, a.waits));
}

#[test]
fn a_flipped_tile_disappears_when_it_is_drawn() {
    let obs = Observer::new(&presets::fever_sanma());
    let mut ev = in_fever();
    // 位置 57 から 1 枚おきに 28 枚めくる。最後の位置 3 は、次に引く牌
    let flipped = vec!["9p"; 27].join(" ") + " E";
    ev.push(hora(0, 2, "E", "7sr", &flipped));
    let a = look(&obs, &ev);
    assert_eq!(a.waits, [1.0, 0.0]);
    ev.push(draw(0, "E", false));
    let b = look(&obs, &ev);
    assert_eq!(b.waits, [0.0, 0.0], "引いたら消える");
    assert_eq!(b.mine, [(kind("9p"), a.mine[0].1)]);
}

// ---------------------------------------------------------------- 無作為の局では出にくい形

fn section(obs: &Observer, ev: &[Event], name: &str) -> Vec<f32> {
    let o = obs.observe(ev, 0, &[], &RewardInput::default());
    let i = FEVER_X_SECTIONS.iter().position(|s| s.0 == name).unwrap();
    let from: usize = FEVER_X_SECTIONS[..i].iter().map(|s| s.1).sum();
    o.fever_x[from..from + FEVER_X_SECTIONS[i].1].to_vec()
}

/// 席 0 の配牌を決めた局の始まり
fn start(hand: &str) -> Event {
    let Event::KyokuStart(mut s) = in_fever().remove(0) else {
        unreachable!()
    };
    s.tehais[0] = tiles(hand);
    assert_eq!(s.tehais[0].len(), 13);
    Event::KyokuStart(s)
}

#[test]
fn a_pulled_tile_has_its_own_candidate_waits() {
    let obs = Observer::new(&presets::fever_sanma());
    let hand = "1p 2p 3p 4p 5pr 6p 7pr 8p 9p 3s 4s E E";
    for (j, pai) in ["1m", "Fm", "Bm"].into_iter().enumerate() {
        let ev = [start(hand), draw(0, pai, false)];
        let pull = Action::KitaTile(pai.parse::<Tile>().unwrap().kind());
        let o = obs.observe(&ev, 0, &[pull], &RewardInput::default());
        let mut want = [0u64; 3];
        want[j] = 1 << kind("2s") | 1 << kind("5s");
        assert_eq!(o.cand_waits[114..], want, "{pai}");
    }
}

#[test]
fn the_trigger_counts_a_concealed_kan_and_stops_at_riichi() {
    let obs = Observer::new(&presets::fever_sanma());
    let mut ev = vec![
        start("7pr 7pr 7pr 1p 1p 2p 3p 4p E E S S W"),
        draw(0, "7pn", false),
        Event::Ankan {
            actor: 0,
            consumed: tiles("7pr 7pr 7pr 7pn"),
            tsumogiri: true,
        },
        draw(0, "9s", true),
    ];
    assert_eq!(section(&obs, &ev, "sevens"), [0.0, 1.0, 0.0]);
    assert_eq!(section(&obs, &ev, "trigger"), [1.0, 1.0, 0.0]);
    ev.push(Event::Reach {
        actor: 0,
        fever: Some(false),
    });
    assert_eq!(section(&obs, &ev, "trigger"), [1.0, 0.0, 0.0]);
}

#[test]
fn a_double_fever_reach_has_its_own_mark() {
    let obs = Observer::new(&presets::fever_sanma());
    for (mark, token, x) in [
        (None, 0, [0.0; 4]),
        (Some(false), 1, [1.0, 0.0, 1.0, 0.0]),
        (Some(true), 2, [1.0; 4]),
    ] {
        let mut ev = in_fever();
        for e in &mut ev {
            if let Event::Reach { fever, .. } | Event::ReachAccepted { fever, .. } = e {
                *fever = mark;
            }
        }
        let o = obs.observe(&ev, 0, &[], &RewardInput::default());
        assert_eq!((o.events[2][3], o.events[4][3]), (token, token));
        assert_eq!(section(&obs, &ev, "seats")[..4], x);
        // 宣言しただけで、まだ成立していない時（宣言牌に応じる判断）
        let seats = section(&obs, &ev[..4], "seats");
        assert_eq!(seats[..4], [x[0], x[1], 0.0, 0.0]);
    }
}

/// 抜いた牌にロンできないルールでは、抜いた待ち牌は見逃しに数えない
#[test]
fn a_pulled_tile_is_no_pass_without_the_rule() {
    for on in [true, false] {
        let mut rules = presets::tenhou_sanma();
        rules.kita.ron_on_kita = on;
        let g = Game::new(rules.clone(), WallSource::Seed(1));
        let Event::KyokuStart(mut s) = g.current_kyoku().events()[0].clone() else {
            panic!("kyoku_start")
        };
        s.oya = 0;
        s.tehais[0] = tiles("1p 2p 3p 4p 5p 6p 7p 8p 9p 3s 4s 5s N");
        let ev = [
            Event::KyokuStart(s),
            draw(0, "W", false),
            cut(0, "W"),
            draw(1, "N", false),
            Event::Kita {
                actor: 1,
                pai: "N".parse().unwrap(),
                tsumogiri: true,
                fever: None,
            },
            draw(1, "P", true),
            cut(1, "P"),
        ];
        let x = Observer::new(&rules).observe_x(&ev, 0, &[]);
        assert_eq!(x.state_x[..3], [0.0, f32::from(u8::from(on)), 0.0]);
    }
}
