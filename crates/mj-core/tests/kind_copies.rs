//! 種類ごとの牌の枚数を決め打ちしない守り（オーナー 2026-12-20）。
//!
//! mj-core の中で種類ごとの枚数を使う所は、全部 `wall::kind_copies`（ルールの牌の決まり：`tiles.manzu` と、上書きの `tiles.copies`）を通す。
//! わざと枚数の違う試しのルール（ある種類を 3 枚・1 枚・0 枚にし、使わない種類を 4 枚足して牌の合計をそろえたもの）で自己対戦し、
//! - 山（配牌・ツモ山・表示牌・嶺上牌）の牌を 1 枚ずつ数えた枚数が `kind_copies` と同じ
//! - 全部の判断で、`SeatView::unseen`（見えない枚数）が「山の牌を 1 枚ずつ数えた枚数 − 見えた枚数」と同じ
//! - 聴牌の手の待ちの残り（`wait_info` の `remaining`）が、待ちの種類の上の見えない枚数の合計と同じ。待ちに牌のない種類（0 枚）が入らない
//! - 局が壊れずに終わる（合法手・和了の判定・山の作り）
//!
//! を確かめる。どこかに 4 の決め打ちが残っていれば、3 枚・1 枚の種類で見えない枚数か待ちの残りがずれて落ちる（2026-12-20 に、
//! `SeatView::unseen` をわざと 4 に戻して落ちることを確かめた）。`ura_outlook` の配り直しとの比べは `ura_outlook.rs` が同じ試しのルールで回す

use mj_core::action::Action;
use mj_core::agari::Forms;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{KindCounts, NUM_KINDS, Tile};
use mj_core::wall::{kind_copies, tile_multiset};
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
}

fn play(rules: &Rules, games: u64) -> Seen {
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

fn check(name: &str, rules: Rules, games: u64) {
    // 山の牌の多重集合も同じ枚数
    let mut set = [0u8; NUM_KINDS];
    for t in tile_multiset(&rules.tiles) {
        set[t.kind().index()] += 1;
    }
    assert_eq!(set, kind_copies(&rules.tiles));
    let s = play(&rules, games);
    eprintln!("{name}: {s:?}");
    assert!(
        s.decisions > 1000 && s.tenpai > 50 && s.short_waits > 0 && s.wins > 10,
        "{s:?}"
    );
}

#[test]
fn uneven_tile_counts_tenhou_sanma() {
    check(
        "tenhou_sanma",
        uneven(presets::tenhou_sanma(), ["2m", "8m"]),
        60,
    );
}

#[test]
fn uneven_tile_counts_fever_sanma() {
    // 立直の後は判断がないので、聴牌の判断が少ない。対局を多めに
    check(
        "fever_sanma",
        uneven(presets::fever_sanma(), ["2m", "4m"]),
        600,
    );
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
