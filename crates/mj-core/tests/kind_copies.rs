//! 種類ごとの牌の枚数を決め打ちしない守り（オーナー 2026-12-20）。
//!
//! mj-core の中で種類ごとの枚数を使う所は、全部 `wall::kind_copies`（ルールの牌の決まり：`tiles.manzu` と、上書きの `tiles.copies`）を通す。
//! わざと枚数の違う試しのルール（ある種類を 3 枚・1 枚・0 枚にし、使わない種類を 4 枚足して牌の合計をそろえたもの）で自己対戦し、
//! - 山（配牌・ツモ山・表示牌・嶺上牌）の牌を 1 枚ずつ数えた枚数が `kind_copies` と同じ
//! - 全部の判断で、`SeatView::unseen`（見えない枚数）が「山の牌を 1 枚ずつ数えた枚数 − 見えた枚数」と同じ
//! - 聴牌の手の待ちの残り（`wait_info` の `remaining`）が、待ちの種類の上の見えない枚数の合計と同じ。待ちに牌のない種類（0 枚）が入らない
//! - 局が壊れずに終わる（合法手・和了の判定・山の作り）
//!
//! - 受け入れ・良い形の数え方（`current_shape`・`good_shape_count`・槓とポンの先読みの受け入れ）が、山の牌を 1 枚ずつ数えた
//!   見えない枚数から数え直した値と同じ（凍結の数え方〔4 − 見えた枚数〕にするのは天鳳三麻・雀魂三麻だけ。
//!   `wall::shape_counts_frozen`、オーナー 2026-12-21）。フィーバー三麻そのもの（上書きなし）も回す
//!
//! を確かめる。どこかに 4 の決め打ちが残っていれば、3 枚・1 枚の種類で見えない枚数か待ちの残りがずれて落ちる（2026-12-20 に、
//! `SeatView::unseen` をわざと 4 に戻して落ちることを確かめた）。`ura_outlook` の配り直しとの比べは `ura_outlook.rs` が同じ試しのルールで回す

use mj_core::action::Action;
use mj_core::agari::Forms;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::{KanAct, SeatView};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::TileKind;
use mj_core::tile::{KindCounts, NUM_KINDS, Tile};
use mj_core::wall::{kind_copies, shape_counts_frozen, tile_multiset};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

/// 試しのルール：1p を 3 枚、2p を 1 枚、3p を 0 枚にし、使わない種類を 4 枚ずつ 2 種類足す（牌の合計は同じ）
pub fn uneven(base: Rules, added: [&str; 2]) -> Rules {
    let mut r = base;
    for (k, c) in [
        ("1p", 3),
        ("2p", 1),
        ("3p", 0),
        (added[0], 4),
        (added[1], 4),
    ] {
        r.tiles.copies.insert(k.to_string(), c);
    }
    r.validate().expect("the test rules are valid");
    r
}

fn kind(s: &str) -> usize {
    s.parse::<Tile>().unwrap().kind().index()
}

/// 局の始めの山（配牌・ツモ山・表示牌・嶺上牌）の牌を 1 枚ずつ数える
fn wall_counts(events: &[Event]) -> KindCounts {
    let mut out = [0u8; NUM_KINDS];
    for e in events {
        if let Event::KyokuStart(s) = e {
            for t in s
                .tehais
                .iter()
                .flatten()
                .chain(&s.pile)
                .chain(&s.dora_indicators)
                .chain(&s.ura_indicators)
                .chain(&s.rinshan)
            {
                out[t.kind().index()] += 1;
            }
        }
    }
    out
}

#[derive(Debug, Default)]
struct Seen {
    decisions: usize,
    tenpai: usize,
    short_waits: usize,
    wins: usize,
    /// 受け入れを数え直して比べた数（今の形・良い形・槓の先読み・ポンの先読み）
    shapes: [usize; 4],
}

/// 受け入れ（シャンテン数が下がる牌の見えない枚数）を、与えた見えない枚数で数え直す
fn ukeire(calc: &ShantenCalc, h: &KindCounts, melds: u8, unseen: &KindCounts) -> (i8, u8) {
    let sh = calc.shanten(h, melds);
    let mut uk = 0u8;
    for x in 0..NUM_KINDS {
        let mut hh = *h;
        hh[x] += 1;
        if unseen[x] > 0 && calc.shanten(&hh, melds) < sh {
            uk += unseen[x];
        }
    }
    (sh, uk)
}

/// 3n+2 枚形から 1 枚切った一番良い形（シャンテン数が小さく、受け入れが多い）
fn best_cut(
    calc: &ShantenCalc,
    h: &KindCounts,
    melds: u8,
    unseen: &KindCounts,
    skip: Option<usize>,
) -> Option<(i8, u8)> {
    (0..NUM_KINDS)
        .filter(|&d| h[d] > 0 && Some(d) != skip)
        .map(|d| {
            let mut h2 = *h;
            h2[d] -= 1;
            ukeire(calc, &h2, melds, unseen)
        })
        .min_by_key(|&(sh, uk)| (sh, std::cmp::Reverse(uk)))
}

/// 受け入れ・良い形の数え方を、山の牌を 1 枚ずつ数えた見えない枚数 `unseen` で数え直して比べる
fn check_shapes(
    rules: &Rules,
    calc: &ShantenCalc,
    forms: &Forms,
    v: &SeatView,
    unseen: &KindCounts,
    seen: &mut Seen,
    seed: u64,
) {
    let melds = v.sets.len() as u8;
    let total: u32 = v.hand.iter().map(|&x| u32::from(x)).sum();
    // 今の形
    let s = v.current_shape(calc);
    let want = if total % 3 == 1 {
        Some(ukeire(calc, &v.hand, melds, unseen))
    } else {
        best_cut(calc, &v.hand, melds, unseen, None)
    };
    if let Some(w) = want {
        assert_eq!((s.shanten, s.ukeire), w, "seed {seed}: current_shape");
        seen.shapes[0] += 1;
    }
    // 良い形（1 シャンテンの 13 枚形）
    if total % 3 == 1 && calc.shanten(&v.hand, melds) == 1 {
        let h = v.hand;
        let want: u8 = (0..NUM_KINDS)
            .filter(|&k| unseen[k] > 0)
            .filter(|&k| {
                let mut d = h;
                d[k] += 1;
                (0..NUM_KINDS).filter(|&x| d[x] > 0).any(|x| {
                    let mut e = d;
                    e[x] -= 1;
                    let left: u8 = mj_core::agari::mask_kinds(forms.waits(&e, v.closed))
                        .map(|w| unseen[w.index()] - u8::from(w.index() == k))
                        .sum();
                    left >= mj_core::kyoku::GOOD_WAIT_REMAINING
                })
            })
            .map(|k| unseen[k])
            .sum();
        assert_eq!(
            v.good_shape_count(calc, &h),
            want,
            "seed {seed}: good_shape_count"
        );
        seen.shapes[1] += 1;
    }
    for k in 0..NUM_KINDS {
        let kind = TileKind::new(k as u8).expect("kind");
        // 槓・北抜きの先読み（後の 13 枚形の受け入れ）
        for act in [
            KanAct::Kita,
            KanAct::Ankan,
            KanAct::Kakan,
            KanAct::Daiminkan,
        ] {
            let Some(look) = v.kan_lookahead(rules, calc, act, kind) else {
                continue;
            };
            let mut h = v.hand;
            let mut m = melds;
            match act {
                KanAct::Kita | KanAct::Kakan => h[k] -= 1,
                KanAct::Ankan => {
                    h[k] -= 4;
                    m += 1;
                }
                KanAct::Daiminkan => {
                    h[k] -= 3;
                    m += 1;
                }
            }
            assert_eq!(
                (look.shanten, look.ukeire),
                ukeire(calc, &h, m, unseen),
                "seed {seed}: kan_lookahead {act:?} {k}"
            );
            seen.shapes[2] += 1;
        }
        // ポンの先読み（ポンの後に切る一番良い形。同じ種類は切らない）
        if total % 3 == 1 {
            if let Some(look) = v.pon_lookahead(rules, calc, kind) {
                let mut h = v.hand;
                h[k] -= 2;
                let want = best_cut(calc, &h, melds + 1, unseen, Some(k));
                assert_eq!(
                    Some((look.shanten, look.ukeire)),
                    want,
                    "seed {seed}: pon_lookahead {k}"
                );
                seen.shapes[3] += 1;
            }
        }
    }
}

fn play(rules: &Rules, games: u64, shape_games: u64) -> Seen {
    let calc = ShantenCalc::for_rules(rules);
    let forms = Forms::of(rules);
    let copies = kind_copies(&rules.tiles);
    let mut seen = Seen::default();
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0xc0b1e5);
        while !g.is_over() {
            let k = g.current_kyoku();
            let wall = wall_counts(k.events());
            assert_eq!(
                wall, copies,
                "seed {seed}: the wall is the rules' tile counts"
            );
            let mut acts = Vec::new();
            for d in g.decisions() {
                let v = k.seat_view(d.seat);
                let unseen = v.unseen();
                for x in 0..NUM_KINDS {
                    assert_eq!(
                        unseen[x],
                        wall[x] - v.seen[x],
                        "seed {seed}: unseen of kind {x}"
                    );
                }
                // 受け入れの数え方：凍結の卓だけ 4 − 見えた枚数、ほかは山の牌を 1 枚ずつ数えた枚数
                assert_eq!(v.shape_frozen, shape_counts_frozen(rules));
                let shape_unseen = if v.shape_frozen {
                    v.seen.map(|x| 4 - x)
                } else {
                    unseen
                };
                assert_eq!(v.shape_unseen(), shape_unseen, "seed {seed}");
                if seed < shape_games {
                    check_shapes(rules, &calc, &forms, &v, &shape_unseen, &mut seen, seed);
                }
                seen.decisions += 1;
                let total: u32 = v.hand.iter().map(|&x| u32::from(x)).sum();
                if total % 3 == 1 {
                    let waits = forms.waits(&v.hand, v.closed);
                    for x in 0..NUM_KINDS {
                        if waits >> x & 1 == 1 {
                            assert!(copies[x] > 0, "seed {seed}: a wait on a kind with no tiles");
                            assert!(
                                v.hand[x] < copies[x],
                                "seed {seed}: a wait on a kind all in hand"
                            );
                        }
                    }
                    if let Some(w) = k.wait_info(d.seat) {
                        let want: u32 = (0..NUM_KINDS)
                            .filter(|&x| waits >> x & 1 == 1)
                            .map(|x| u32::from(unseen[x]))
                            .sum();
                        assert_eq!(u32::from(w.remaining), want, "seed {seed}: waits left");
                        seen.tenpai += 1;
                        seen.short_waits += usize::from(
                            [kind("1p"), kind("2p")]
                                .iter()
                                .any(|&x| waits >> x & 1 == 1),
                        );
                    }
                }
                let a = d
                    .choices
                    .iter()
                    .copied()
                    .find(|a| matches!(a, Action::Ron | Action::Tsumo))
                    .unwrap_or_else(|| {
                        greedy_choice(
                            &mut rng,
                            &d.choices,
                            &k.concealed_counts(d.seat),
                            k.melds(d.seat).len() as u8,
                            &calc,
                            30,
                        )
                    });
                acts.push((d.seat, a));
            }
            g.step(&acts).expect("legal step");
        }
        for ev in g.kyokus() {
            seen.wins += ev.iter().filter(|e| matches!(e, Event::Hora(_))).count();
        }
    }
    seen
}

fn check(name: &str, rules: Rules, games: u64, shape_games: u64) {
    // 山の牌の多重集合も同じ枚数
    let mut set = [0u8; NUM_KINDS];
    for t in tile_multiset(&rules.tiles) {
        set[t.kind().index()] += 1;
    }
    assert_eq!(set, kind_copies(&rules.tiles));
    assert!(
        !shape_counts_frozen(&rules),
        "tiles.copies: the real counts"
    );
    let s = play(&rules, games, shape_games);
    eprintln!("{name}: {s:?}");
    assert!(
        s.decisions > 1000 && s.tenpai > 50 && s.short_waits > 0 && s.wins > 10,
        "{s:?}"
    );
    assert!(s.shapes.iter().all(|&n| n > 50), "{s:?}");
}

#[test]
fn uneven_tile_counts_tenhou_sanma() {
    check(
        "tenhou_sanma",
        uneven(presets::tenhou_sanma(), ["2m", "8m"]),
        60,
        20,
    );
}

#[test]
fn uneven_tile_counts_fever_sanma() {
    // 立直の後は判断がないので、聴牌の判断が少ない。対局を多めに
    check(
        "fever_sanma",
        uneven(presets::fever_sanma(), ["2m", "4m"]),
        600,
        60,
    );
}

/// フィーバー三麻そのもの（上書きなし）：広い卓なので、受け入れは種類ごとの牌の枚数（フィ萬・バ萬 2 枚、使わない 2m〜8m は 0 枚）で数える
/// （オーナー 2026-12-21）
#[test]
fn shape_counts_use_the_real_tile_counts_fever_sanma() {
    let rules = presets::fever_sanma();
    assert!(!shape_counts_frozen(&rules));
    let s = play(&rules, 60, 60);
    eprintln!("fever_sanma: {s:?}");
    assert!(s.shapes.iter().all(|&n| n > 50), "{s:?}");
}

/// 凍結の卓（天鳳三麻・雀魂三麻・その v1）は、受け入れを版 2 のための凍結の数え方（4 − 見えた枚数）のまま数える（D-147、
/// OBS_V3_DESIGN §J.6）。どのプリセットが凍結かも決めておく（ルールの名前ではなく、`shape_counts_frozen` の中身で決まる）
#[test]
fn frozen_rules_keep_the_v2_shape_counts() {
    for (name, frozen) in [
        ("tenhou-sanma", true),
        ("mjsoul-sanma", true),
        ("tenhou-sanma-v1", true),
        ("mjsoul-sanma-v1", true),
        ("fever-sanma", false),
        ("test-yonma", true),
    ] {
        let r = presets::by_name(name).expect("preset");
        assert_eq!(shape_counts_frozen(&r), frozen, "{name}");
    }
    let mut seen = Seen::default();
    for rules in [presets::tenhou_sanma(), presets::mjsoul_sanma()] {
        let calc = ShantenCalc::for_rules(&rules);
        for seed in 0..10 {
            let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
            let mut rng = ChaCha8Rng::seed_from_u64(seed);
            while !g.is_over() {
                let k = g.current_kyoku();
                let mut acts = Vec::new();
                for d in g.decisions() {
                    let v = k.seat_view(d.seat);
                    assert!(v.shape_frozen);
                    assert_eq!(v.shape_unseen(), v.seen.map(|x| 4 - x));
                    seen.decisions += 1;
                    let a = greedy_choice(
                        &mut rng,
                        &d.choices,
                        &k.concealed_counts(d.seat),
                        k.melds(d.seat).len() as u8,
                        &calc,
                        30,
                    );
                    acts.push((d.seat, a));
                }
                g.step(&acts).expect("legal step");
            }
        }
    }
    assert!(seen.decisions > 1000, "{seen:?}");
}

#[test]
fn tile_counts_over_four_or_a_changed_total_are_rejected() {
    let mut five = presets::tenhou_sanma();
    five.tiles.copies.insert("1p".into(), 5);
    five.tiles.copies.insert("2p".into(), 3);
    assert!(
        five.validate().is_err(),
        "5 copies: the agari tables count up to 4"
    );
    let mut fewer = presets::tenhou_sanma();
    fewer.tiles.copies.insert("1p".into(), 3);
    assert!(fewer.validate().is_err(), "the number of tiles changed");
    let mut bad = presets::tenhou_sanma();
    bad.tiles.copies.insert("1x".into(), 4);
    assert!(bad.validate().is_err(), "not a tile");
    // 赤 5 は、その種類の枚数まで
    let mut red = uneven(presets::tenhou_sanma(), ["2m", "8m"]);
    red.tiles.copies.insert("5p".into(), 0);
    red.tiles.copies.insert("4m".into(), 4);
    assert!(red.validate().is_err(), "a red 5p with no 5p");
    // 今のプリセットは上書きなしで、牌譜にも書かない
    for r in [
        presets::tenhou_sanma(),
        presets::mjsoul_sanma(),
        presets::fever_sanma(),
    ] {
        assert!(r.tiles.copies.is_empty());
    }
}

/// 手にその種類の全部がある種類・牌のない種類は待ちにしない（自己対戦ではまれな形なので、手で組む）。
/// 1p 1p 1p 2p ＋ 456s 789s 東東東：1 種類 4 枚なら 2p（単騎）と 3p（123p ＋ 11p）の待ち。試しのルールでは 2p は 1 枚で手にあり、
/// 3p は 0 枚なので、待ちはない（純カラ）。1p は 3 枚とも手にある。和了の形の決まりのないルール（`Forms` の今の関数）と、あるルール
/// （フィーバー三麻、1 種類ずつ数える関数）の両方
#[test]
fn no_wait_on_a_kind_with_no_tile_left() {
    let mut hand = [0u8; NUM_KINDS];
    for (t, c) in [
        ("1p", 3),
        ("2p", 1),
        ("4s", 1),
        ("5s", 1),
        ("6s", 1),
        ("7s", 1),
        ("8s", 1),
        ("9s", 1),
        ("E", 3),
    ] {
        hand[kind(t)] += c;
    }
    let plain = Forms::of(&presets::tenhou_sanma()).waits(&hand, true);
    assert_eq!(plain, 1 << kind("2p") | 1 << kind("3p"), "4 copies each");
    for (rules, added) in [
        (presets::tenhou_sanma(), ["2m", "8m"]),
        (presets::fever_sanma(), ["2m", "4m"]),
    ] {
        let r = uneven(rules, added);
        assert_eq!(Forms::of(&r).waits(&hand, true), 0, "{added:?}");
        assert_eq!(
            ShantenCalc::for_rules(&r).waits(&hand, true),
            0,
            "{added:?}"
        );
    }
}
