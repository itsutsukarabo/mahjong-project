//! 段 F1-1c（2026-12-13、D-171）：フィーバーの予定の値で、どの槓でもすぐめくるカンドラ（加槓への槍槓にも乗る）、途中流局なし、
//! Q-B10（槓 4 回と抜きドラ 8 枚で嶺上牌 12 枚）、牌の印を保つ自己対戦。

#[path = "common/fever.rs"]
mod fever;

use fever::*;
use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::Kyoku;
use mj_core::policy::{biased_choice, uniform_choice};
use mj_core::rules::Rules;
use mj_core::scenario::{act, auto, default_action};
use mj_core::tile::{Tile, TileKind, Variant};
use mj_core::yaku::Yaku;
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

// ------------------------------------------------------------------ カンドラ

/// 最初の槓から 3 つのイベントの種類
fn after_kan(k: &Kyoku) -> Vec<&'static str> {
    let t: Vec<&'static str> = k
        .events()
        .iter()
        .map(|e| match e {
            Event::Daiminkan { .. } | Event::Ankan { .. } | Event::Kakan { .. } => "kan",
            Event::Dora { .. } => "dora",
            Event::Tsumo { .. } => "tsumo",
            _ => "other",
        })
        .collect();
    let i = t.iter().position(|x| *x == "kan").expect("kan");
    t[i..].iter().take(3).copied().collect()
}

/// 席 0 の 1p を席 1 がポンした後、席 1 が 4 枚目の 1p をツモって加槓できる所まで。`top` はこの槓のカンドラ表示牌
fn until_kakan(r: Rules, s2: &str, top: &str) -> Kyoku {
    let s0 = "1p E E S 2p 3p 6s 8s 9s W F C P";
    let s1 = "1p 1p 4p 8p 8p 2s 6s 9s S W F C P";
    let last = pile_len(&r) - 2;
    let mut k = Setup::new(r, [s0, s1, s2])
        .draws("9p N 9s 1p")
        .at(last, top)
        .kyoku();
    act(&mut k, 0, "dahai:1p");
    act(&mut k, 1, "pon:1p,1p");
    act(&mut k, 1, "dahai:S");
    while !has(&k, 1, "kakan:1p") {
        auto(&mut k);
    }
    k
}

#[test]
fn every_kan_reveals_its_dora_at_once() {
    // 暗槓
    let mut k = Setup::new(fever(), [TENPAI, J1, J2]).draws("8s").kyoku();
    act(&mut k, 0, "ankan:8s");
    assert_eq!(after_kan(&k), ["kan", "dora", "tsumo"]);
    // 大明槓
    let mut k = Setup::new(fever(), [SEVEN_0, SEVEN_1, J2])
        .draws("9p")
        .kyoku();
    act(&mut k, 0, "dahai:7pr");
    act(&mut k, 1, "daiminkan");
    assert_eq!(after_kan(&k), ["kan", "dora", "tsumo"]);
    // 加槓
    let mut k = until_kakan(fever(), "4p 9p 9p 2s 5s 8s S W P F C 6p 3s", "N");
    act(&mut k, 1, "kakan:1p");
    assert_eq!(after_kan(&k), ["kan", "dora", "tsumo"]);
}

#[test]
fn chankan_counts_the_dora_of_that_kakan() {
    // 席 2 は 2p3p（1p・4p 待ち）。加槓のカンドラ表示牌は 9s → ドラは 1s（席 2 の 1s 1s で 2 翻）
    let s2 = "2p 3p 1s 1s 2s 3s 4s 3s 4s 5s 5s 6s 7sr";
    let run = |o: &str| {
        let mut k = until_kakan(fever_with(o), s2, "9s");
        act(&mut k, 1, "kakan:1p");
        act(&mut k, 2, "ron");
        assert!(yaku_of(&k).contains(&Yaku::Chankan));
        han_of(&k, Yaku::Dora)
    };
    assert_eq!(run(""), 2, "その加槓のカンドラが乗る");
    assert_eq!(
        run("[dora]\nkan_dora_timing = 'ankan_immediate_after_pass'"),
        0,
        "天鳳三麻の値では、ロンされたらめくらない"
    );
}

// ------------------------------------------------------------------ 途中流局なし

#[test]
fn fever_has_no_kyushu_kyuhai() {
    let s0 = "1p 9p 1s 9s E S W N P F 2p 3p 5s";
    for (o, want) in [("", false), ("[draws]\nkyushu_kyuhai = true", true)] {
        let k = Setup::new(fever_with(o), [s0, J1, J2]).draws("C").kyoku();
        assert_eq!(has(&k, 0, "kyushu"), want);
    }
}

/// 席ごとに `split` 回の暗槓（合計 4）をする。5 つ目の槓子を、槓子が 2 つまでの最初の席に足しておく。
/// 戻り値：（局の終わり, 4 回の槓の後に槓子を持ったまま迎えた手番の数）
fn kan_run(rules: Rules, split: [usize; 3]) -> (Option<String>, usize) {
    assert_eq!(split.iter().sum::<usize>(), 4);
    let fifth = split.iter().position(|&n| n < 3).expect("a seat with room");
    let mut names = ["E", "S", "W", "N", "F"].iter();
    let filler = "1p 2p 4p 5p 8p 1s 2s 4s 5s 8s P 3p 6p";
    let hands = [0usize, 1, 2].map(|s| {
        let mut h: Vec<&str> = Vec::new();
        for _ in 0..split[s] + usize::from(s == fifth) {
            h.extend([*names.next().unwrap(); 4]);
        }
        let n = 13 - h.len();
        h.extend(filler.split(' ').take(n));
        h.join(" ")
    });
    let mut k = Setup::new(rules, [&hands[0], &hands[1], &hands[2]])
        .dora("C")
        .kyoku();
    let mut held_after_four = 0;
    while !k.is_done() {
        let total: usize = (0..3).map(|s| k.melds(s).len()).sum();
        let mut acts = Vec::new();
        for d in k.decisions() {
            let kan = d.choices.iter().find(|a| matches!(a, Action::Ankan(_)));
            if total == 4 {
                assert!(
                    !d.choices.iter().any(|a| a.to_string().contains("kan")),
                    "5 つ目の槓は出ない：{:?}",
                    d.choices
                );
                let own_turn = !d.choices.contains(&Action::Pass);
                held_after_four += usize::from(own_turn && k.concealed_counts(d.seat).contains(&4));
            }
            let want = k.melds(d.seat).len() < split[usize::from(d.seat)];
            let a = match kan {
                Some(a) if want => *a,
                _ => default_action(&d.choices),
            };
            acts.push((d.seat, a));
        }
        k.step(&acts).unwrap();
    }
    assert_eq!([0, 1, 2].map(|s| k.melds(s).len()), split);
    (reason(&k), held_after_four)
}

#[test]
fn the_game_goes_on_after_the_fourth_kan_for_every_split_of_seats() {
    // 別々の人の槓が合計 4 回になる分け方の全部：3・1 が 6 通り、2・2 が 3 通り、2・1・1 が 3 通り（1 人で 4 回は次のテスト）
    let mut n = 0;
    for a in 0..=3usize {
        for b in 0..=(4 - a).min(3) {
            let split = [a, b, 4 - a - b];
            if split[2] == 4 {
                continue;
            }
            n += 1;
            let (why, held) = kan_run(fever(), split);
            assert_eq!(
                why.as_deref(),
                Some("exhaustive"),
                "{split:?}：最後まで続く"
            );
            assert!(held > 0, "{split:?}：5 つ目の槓子を持つ人の手番があった");
            // 四開槓のあるルールなら、同じ場面が、4 つ目の槓の後の打牌で流れる
            let (why, _) = kan_run(fever_with("[draws]\nsuukaikan = true"), split);
            assert_eq!(why.as_deref(), Some("suukaikan"), "{split:?}");
        }
    }
    assert_eq!(n, 12);
}

#[test]
fn one_player_with_four_kans_and_all_eight_nuki_tiles_uses_exactly_twelve_rinshan() {
    // Q-B10：槓 4 回（1 人）と抜きドラ 8 枚で嶺上牌 12 枚をちょうど使い切る。その後は槓も抜きドラも出ず、局は荒牌まで続く
    let s0 = "1m 1m 1m 1m Fm Fm Bm Bm E E E E N";
    let s1 = "1p 4p 8p 2s 6s 9s 2p P F C 3p 1s 5s";
    let s2 = "1p 4p 9p 2s 5s 8s 2p P F C 6p 3s 8p";
    let mut k = Setup::new(fever(), [s0, s1, s2])
        .draws("N")
        .rinshan("S S S S W W W W N N 9s 9p")
        .kyoku();
    for a in [
        "kita:1m", "kita:Fm", "kita:1m", "kita:Bm", "kita:1m", "kita:Fm", "kita:1m", "kita:Bm",
        "ankan:E", "ankan:S", "ankan:W", "ankan:N",
    ] {
        act(&mut k, 0, a);
    }
    assert_eq!(rinshan_draws(&k), 12);
    assert_eq!(k.melds(0).len(), 4);
    let dora = k
        .events()
        .iter()
        .filter(|e| matches!(e, Event::Dora { .. }))
        .count();
    assert_eq!(dora, 4);
    while !k.is_done() {
        for d in k.decisions() {
            for a in d.choices.iter().map(|a| a.to_string()) {
                assert!(!a.contains("kan") && !a.starts_with("kita"), "{a}");
            }
        }
        auto(&mut k);
    }
    assert_eq!(rinshan_draws(&k), 12);
    assert_eq!(reason(&k).as_deref(), Some("exhaustive"));
}

#[test]
fn three_riichi_do_not_end_the_hand() {
    let s1 = "2p 3p 4p 2s 3s 4s 9s 9s 5s 6s 1p 1p 1p";
    let s2 = "1s 2s 3s 4s 5s 6s 9p 9p 3p 4p 8p 8p 8p";
    for all_riichi in [false, true] {
        let r = fever_with(&format!("[draws]\nall_riichi = {all_riichi}"));
        let mut k = Setup::new(r, [TENPAI, s1, s2]).draws("E S W C C C").kyoku();
        act(&mut k, 0, "reach:E:tsumogiri");
        act(&mut k, 1, "reach:S:tsumogiri");
        act(&mut k, 2, "reach:W:tsumogiri");
        let count = |f: &dyn Fn(&Event) -> bool| k.events().iter().filter(|e| f(e)).count();
        assert_eq!(count(&|e| matches!(e, Event::ReachAccepted { .. })), 3);
        let tsumo = count(&|e| matches!(e, Event::Tsumo { .. }));
        if all_riichi {
            assert_eq!(reason(&k).as_deref(), Some("all_riichi"));
            assert_eq!(tsumo, 3);
        } else {
            assert_ne!(reason(&k).as_deref(), Some("all_riichi"));
            assert!(tsumo > 3, "3 人の立直の後もツモが続く");
        }
    }
}

// ------------------------------------------------------------------ 自己対戦

/// イベント列だけから各席の手牌（別の牌の印を含む）を作り、エンジンの手牌と同じことを確かめる
fn check_hands(k: &Kyoku) {
    let mut hands: Vec<Vec<Tile>> = Vec::new();
    let take = |h: &mut Vec<Tile>, t: &Tile| {
        let i = h
            .iter()
            .position(|x| x == t)
            .unwrap_or_else(|| panic!("{t} not in {h:?}"));
        h.remove(i);
    };
    for e in k.events() {
        match e {
            Event::KyokuStart(s) => hands = s.tehais.clone(),
            Event::Tsumo { actor, pai, .. } => hands[usize::from(*actor)].push(*pai),
            Event::Dahai { actor, pai, .. }
            | Event::Kita { actor, pai, .. }
            | Event::Kakan { actor, pai, .. } => take(&mut hands[usize::from(*actor)], pai),
            Event::Pon {
                actor, consumed, ..
            }
            | Event::Daiminkan {
                actor, consumed, ..
            }
            | Event::Ankan {
                actor, consumed, ..
            } => {
                for t in consumed {
                    take(&mut hands[usize::from(*actor)], t);
                }
            }
            _ => {}
        }
    }
    for (s, h) in hands.iter_mut().enumerate() {
        h.sort();
        assert_eq!(*h, k.concealed(s as u8), "seat {s}");
    }
}

#[test]
fn fever_selfplay_keeps_the_tiles_and_has_no_abortive_draw() {
    let rules = fever();
    let nuki: Vec<TileKind> = rules.kita.tiles.iter().map(|t| t.kind()).collect();
    let marked = |v: &[Tile]| usize::from(v.iter().any(|t| t.variant() != Variant::Plain));
    let (mut pulls, mut kans, mut horas, mut marked_calls) = ([0usize; 3], 0, 0, 0);
    // フィーバーは 1 局戦（`table.length = "single"`、FEVER_RULES_PLAN §14.8 の 1）なので、1 対局が 1 局。
    // 半荘で 60 対局だったときと数が揃うよう 300 対局回す（半荘 60 対局は和了 28・カン 270）
    for seed in 0..300u64 {
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0xf11c);
        let mut steps = 0;
        while !g.is_over() {
            check_hands(g.current_kyoku());
            let mut acts = Vec::new();
            for d in g.decisions() {
                assert!(d.choices.len() >= 2);
                let mut sorted = d.choices.clone();
                sorted.sort();
                sorted.dedup();
                assert_eq!(sorted, d.choices);
                for a in &d.choices {
                    match a {
                        Action::Dahai { tile, .. } | Action::Reach { tile, .. } => {
                            assert!(!nuki.contains(&tile.kind()), "{a}")
                        }
                        Action::Ankan(k) => assert!(!nuki.contains(k), "{a}"),
                        Action::Kita | Action::Kyushu => panic!("{a} in fever"),
                        _ => {}
                    }
                }
                let a = if seed % 2 == 0 {
                    uniform_choice(&mut rng, &d.choices)
                } else {
                    biased_choice(&mut rng, &d.choices)
                };
                acts.push((d.seat, a));
            }
            g.step(&acts).expect("legal step");
            steps += 1;
            assert!(steps < 100_000);
        }
        for ev in g.kyokus() {
            let mut kan = 0;
            for e in ev {
                match e {
                    Event::Kita { pai, .. } => {
                        let i = nuki.iter().position(|k| *k == pai.kind());
                        pulls[i.expect("nuki tile")] += 1
                    }
                    Event::Ankan { consumed, .. }
                    | Event::Daiminkan { consumed, .. }
                    | Event::Kakan { consumed, .. } => {
                        kan += 1;
                        marked_calls += marked(consumed);
                    }
                    Event::Pon { consumed, .. } => marked_calls += marked(consumed),
                    Event::Ryukyoku(r) => assert!(
                        r.reason.as_str() == "exhaustive"
                            || r.reason.as_str().starts_with("nagashi"),
                        "{}",
                        r.reason.as_str()
                    ),
                    Event::Hora(_) => horas += 1,
                    _ => {}
                }
            }
            assert!(kan <= 4);
            kans += kan;
        }
    }
    println!("pulls {pulls:?} kans {kans} horas {horas} marked calls {marked_calls}");
    assert!(pulls.iter().all(|&n| n > 50) && kans > 30 && horas > 10 && marked_calls > 30);
}
