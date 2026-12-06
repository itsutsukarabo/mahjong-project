//! 段 F1-0（2026-12-07）で足したルールの項目のテスト：海底での北抜き（`kita.on_haitei`）、海底での槓（`calls.kan_on_haitei`）、
//! 北（抜きドラの牌）の打牌（`kita.discardable`）。どの値の組み合わせでも、選べる手が 1 つもない判断を作らないこと。
//! テスト対応表 `fixtures/rules/coverage.toml` に載せる。

use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::Kyoku;
use mj_core::policy::{greedy_choice, uniform_choice};
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{Scenario, act, auto, choices};
use mj_core::shanten::ShantenCalc;
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

/// ツモを縮めて海底に早く着く（rules_kyoku.rs の荒牌流局のテストと同じ）
const SHORT: &str = "[wall]\ndead_wall = 40";
/// 何もできない手（rules_kyoku.rs と同じ）
const J1: &str = "1m 1m 9m 2p 6p 9p 3s 7s S W F F C";
const J2: &str = "9m 9m 1p 4p 8p 2s 6s 9s S W P P C";
/// 席0（親）：1〜9p ＋ 2s3s ＋ 5s5s（1s・4s 待ち）
const T0: &str = "1p 2p 3p 4p 5p 6p 7p 8p 9p 2s 3s 5s 5s";

fn with(o: &str) -> Rules {
    presets::with(&presets::tenhou_sanma(), o)
}

fn has(k: &Kyoku, seat: u8, a: &str) -> bool {
    choices(k, seat).iter().any(|c| c == a)
}

/// 海底（通常のツモの残り 0）で `seat` の判断になるまで進める。着かなければ None
fn to_haitei(k: &mut Kyoku, seat: u8) -> Option<()> {
    loop {
        if k.live_remaining() == 0 && k.decisions().iter().any(|d| d.seat == seat) {
            return Some(());
        }
        if k.is_done() {
            return None;
        }
        auto(k);
    }
}

fn kinds_after(k: &Kyoku, from: usize) -> Vec<&'static str> {
    k.events()[from..]
        .iter()
        .map(|e| match e {
            Event::Tsumo { rinshan: true, .. } => "rinshan",
            Event::Tsumo { .. } => "tsumo",
            Event::Dahai { .. } => "dahai",
            Event::Kita { .. } => "kita",
            Event::Ankan { .. } => "ankan",
            Event::Dora { .. } => "dora",
            Event::Ryukyoku(_) => "ryukyoku",
            Event::KyokuEnd(_) => "kyoku_end",
            _ => "other",
        })
        .collect()
}

#[test]
fn kita_on_haitei_true_and_false() {
    // 海底（席1 の最後のツモ）が北。抜けるか。抜けるなら：北抜き → 嶺上牌 → 打牌 → ロンがなければ荒牌流局
    let run = |rules: Rules| {
        let mut k = Scenario::new(rules, &[T0, J1, J2]).haitei("N").kyoku();
        to_haitei(&mut k, 1).expect("haitei");
        k
    };
    let k = run(with(SHORT));
    assert!(
        !has(&k, 1, "kita"),
        "天鳳三麻（今の動作）：海底では抜けない"
    );
    let mut k = run(with(&format!("{SHORT}\n[kita]\non_haitei = true")));
    assert!(has(&k, 1, "kita"));
    let n = k.events().len();
    act(&mut k, 1, "kita");
    while !k.is_done() {
        auto(&mut k);
    }
    assert_eq!(
        kinds_after(&k, n),
        ["kita", "rinshan", "dahai", "ryukyoku", "kyoku_end"]
    );
}

#[test]
fn calls_kan_on_haitei_true_and_false() {
    // 席1 が發を 3 枚持ち、海底で 4 枚目をツモる。暗槓できるか。できるなら：暗槓 → 嶺上牌 → 打牌 → 荒牌流局
    let j1 = "1m 1m 9m 2p 6p 9p 3s 7s S W F F F";
    let run = |rules: Rules| {
        let mut k = Scenario::new(rules, &[T0, j1, J2]).haitei("F").kyoku();
        to_haitei(&mut k, 1).expect("haitei");
        k
    };
    let k = run(with(SHORT));
    assert!(
        !has(&k, 1, "ankan:F"),
        "天鳳三麻（今の動作）：海底では槓できない"
    );
    let mut k = run(with(&format!("{SHORT}\n[calls]\nkan_on_haitei = true")));
    assert!(has(&k, 1, "ankan:F"));
    let n = k.events().len();
    act(&mut k, 1, "ankan:F");
    while !k.is_done() {
        auto(&mut k);
    }
    let got = kinds_after(&k, n);
    assert_eq!(got.first(), Some(&"ankan"));
    assert!(
        got.ends_with(&["rinshan", "dahai", "ryukyoku", "kyoku_end"])
            || got.ends_with(&["rinshan", "dahai", "dora", "ryukyoku", "kyoku_end"]),
        "{got:?}"
    );
    // 海底の北抜きのキーとは別（槓を許しても北は抜けない）
    let k = Scenario::new(
        with(&format!("{SHORT}\n[calls]\nkan_on_haitei = true")),
        &[T0, J1, J2],
    )
    .haitei("N")
    .kyoku();
    let mut k = k;
    to_haitei(&mut k, 1).expect("haitei");
    assert!(!has(&k, 1, "kita"));
}

/// 席0：北を持つ何もできない手
const N0: &str = "N 1m 9m 2p 6p 9p 3s 7s S W F F C";

#[test]
fn kita_discardable_true_and_false() {
    let run = |rules: Rules| {
        Scenario::new(rules, &[N0, J1.replace("S W", "S E").as_str(), J2])
            .draws("E")
            .kyoku()
    };
    let k = run(presets::tenhou_sanma());
    assert!(
        has(&k, 0, "dahai:N") && has(&k, 0, "kita"),
        "天鳳三麻（今の動作）：北を切れる"
    );
    let k = run(with("[kita]\ndiscardable = false"));
    assert!(!has(&k, 0, "dahai:N"), "北は切れない");
    assert!(
        has(&k, 0, "kita") && has(&k, 0, "dahai:E:tsumogiri"),
        "ほかの手は残る"
    );

    // 立直中にツモった北：抜けるなら北抜きだけ（切れない）。抜けない（立直後の北抜きなし）ならツモ切りできる（選べる手を 0 にしない）
    let s1 = T0;
    let riichi = |rules: Rules| {
        // ツモの順：席0 E、席1 E（立直）、席2 1m、席0 9m、席1 N
        let mut k = Scenario::new(rules, &[J1, s1, J2])
            .draws("E E 1m 9m N")
            .kyoku();
        auto(&mut k); // 席0 の E をツモ切り
        act(&mut k, 1, "reach:E:tsumogiri");
        while !k.is_done() {
            auto(&mut k);
        }
        let north =
            |e: &Event| matches!(e, Event::Dahai { actor: 1, pai, .. } if pai.to_string() == "N");
        (
            k.events()
                .iter()
                .any(|e| matches!(e, Event::Kita { actor: 1, .. })),
            k.events().iter().any(north),
        )
    };
    // 立直中の北：抜けるなら北抜きだけ（選択肢が 1 つなので判断ポイントにならず、エンジンが北を抜く）
    assert_eq!(
        riichi(with(
            "[kita]
discardable = false"
        )),
        (true, false),
        "抜いた"
    );
    // 抜けない（立直後の北抜きなし）なら、ほかに手がないのでツモ切りできる
    assert_eq!(
        riichi(with(
            "[kita]
discardable = false
after_riichi = 'forbidden'"
        )),
        (false, true),
        "切った"
    );
    // 天鳳三麻（今の動作）：立直中の北は抜くかツモ切りかを選べる（既定の行動はツモ切り）
    assert_eq!(riichi(presets::tenhou_sanma()), (false, true));
}

#[test]
fn riichi_draws_north_at_haitei_and_cannot_kita_still_has_a_choice() {
    // 立直中に海底で北をツモり、海底では抜けない（on_haitei = false）・北は切れない（discardable = false）：ツモ切りで荒牌流局まで進む
    let rules = with(&format!("{SHORT}\n[kita]\ndiscardable = false"));
    let mut k = Scenario::new(rules, &[J1, T0, J2])
        .draws("E E")
        .haitei("N")
        .kyoku();
    auto(&mut k);
    act(&mut k, 1, "reach:E:tsumogiri");
    let mut steps = 0;
    while !k.is_done() {
        auto(&mut k);
        steps += 1;
        assert!(steps < 10_000);
    }
    let last_tsumo = k.events().iter().rev().find_map(|e| match e {
        Event::Tsumo { actor, pai, .. } => Some((*actor, pai.to_string())),
        _ => None,
    });
    assert_eq!(last_tsumo, Some((1, "N".to_string())), "海底は立直者の北");
    assert!(k.events().iter().any(|e| matches!(e, Event::Ryukyoku(_))));
}

/// 足したキーの全部の値の組み合わせ（と、関係する北抜きのキー）で無作為に打ち、どの判断にも選択肢が 2 つ以上あり、止まらずに終わる
#[test]
fn no_decision_without_choices_for_every_haitei_and_discard_combination() {
    let mut games = 0;
    for bits in 0..64u32 {
        let b = |i: u32| if bits >> i & 1 == 1 { "true" } else { "false" };
        let o = format!(
            "[table]\nlength = 'single'\n{SHORT}\n[calls]\nkan_on_haitei = {}\n[kita]\non_haitei = {}\ndiscardable = {}\nmandatory = {}\nafter_pon = {}\nafter_riichi = '{}'",
            b(0),
            b(1),
            b(2),
            b(3),
            b(4),
            if bits >> 5 & 1 == 1 {
                "forbidden"
            } else {
                "drawn_only"
            }
        );
        let rules = with(&o);
        let calc = ShantenCalc::new(rules.tiles.manzu);
        for seed in 0..8u64 {
            let mut g = Game::new(
                rules.clone(),
                WallSource::Seed(seed * 131 + u64::from(bits)),
            );
            let mut rng = ChaCha8Rng::seed_from_u64(seed ^ u64::from(bits));
            let mut steps = 0;
            while !g.is_over() {
                let acts: Vec<_> = g
                    .decisions()
                    .iter()
                    .map(|d| {
                        assert!(d.choices.len() >= 2, "decision without enough choices: {o}");
                        let a = if seed % 2 == 0 {
                            let k = g.current_kyoku();
                            greedy_choice(
                                &mut rng,
                                &d.choices,
                                &k.concealed_counts(d.seat),
                                k.melds(d.seat).len() as u8,
                                &calc,
                                30,
                            )
                        } else {
                            uniform_choice(&mut rng, &d.choices)
                        };
                        (d.seat, a)
                    })
                    .collect();
                g.step(&acts).expect("legal step");
                steps += 1;
                assert!(steps < 10_000, "game does not terminate: {o}");
            }
            games += 1;
        }
    }
    assert_eq!(games, 512);
}
