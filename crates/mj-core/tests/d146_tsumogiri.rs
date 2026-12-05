//! D-146・D-148：北抜き・暗槓・加槓の「ツモった牌を使ったか」（イベントの `tsumogiri`）と、人の北抜きの受け口。
//! 手で組んだ局面（答えがはっきりしているもの）。AI・ボットの選択肢は変えない（D-147）ことも確かめる

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::kyoku::Kyoku;
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{Scenario, act, act_human, auto_until_seat, choices, human_choices};

fn sanma() -> Rules {
    presets::tenhou_sanma()
}

fn with(o: &str) -> Rules {
    presets::with(&sanma(), o)
}

/// 何もできない手（席1・席2）
const J1: &str = "1m 1m 9m 2p 6p 9p 3s 7s S W F F C";
const J2: &str = "9m 9m 1p 4p 8p 2s 6s 9s S W P P C";
/// 席1：白を1枚持つ（席0 にポンさせる）
const P1: &str = "P 1m 9m 1p 4p 8p 2s 6s 9s S W F C";
const P2: &str = "1m 1p 5p 7p 3s 4s 8s E W W 1s 2s 6s";

/// 種類 `ty` のイベントの `tsumogiri`（出た順）
fn fields(k: &Kyoku, ty: &str) -> Vec<bool> {
    k.events()
        .iter()
        .filter_map(|e| match (ty, e) {
            ("kita", Event::Kita { tsumogiri, .. })
            | ("ankan", Event::Ankan { tsumogiri, .. })
            | ("kakan", Event::Kakan { tsumogiri, .. }) => Some(*tsumogiri),
            _ => None,
        })
        .collect()
}

fn last_dahai(k: &Kyoku) -> (String, bool) {
    k.events()
        .iter()
        .rev()
        .find_map(|e| match e {
            Event::Dahai { pai, tsumogiri, .. } => Some((pai.to_string(), *tsumogiri)),
            _ => None,
        })
        .expect("dahai")
}

fn has(v: &[String], a: &str) -> bool {
    v.iter().any(|c| c == a)
}

/// AI の選択肢の北抜きは `kita` 1 つだけ（D-147）
fn ai_kita_only(k: &Kyoku, seat: u8) {
    let c = choices(k, seat);
    assert!(has(&c, "kita"), "{c:?}");
    assert!(
        !has(&c, "kita:tsumogiri"),
        "AI の選択肢に kita:tsumogiri を出さない {c:?}"
    );
}

// 1. ツモった北を抜く（手牌に北なし）
#[test]
fn kita_of_the_drawn_north() {
    let s = Scenario::new(sanma(), &["1m 9m 2p 6p 9p 3s 7s S W F F C P", J1, J2]).draws("N");
    let k0 = s.kyoku();
    ai_kita_only(&k0, 0);
    assert_eq!(
        human_choices(&k0, 0)
            .iter()
            .filter(|c| c.starts_with("kita"))
            .collect::<Vec<_>>(),
        ["kita:tsumogiri"]
    );
    let mut k = s.kyoku();
    act(&mut k, 0, "kita");
    assert_eq!(fields(&k, "kita"), [true]);
    let mut k = s.kyoku();
    act_human(&mut k, 0, "kita:tsumogiri");
    assert_eq!(fields(&k, "kita"), [true]);
    // 手牌の北はない
    let mut k = s.kyoku();
    let st = k.step(&[(0, Action::KitaFrom { tsumogiri: false })]);
    assert!(st.is_err());
}

// 2. 手牌の北を抜く。その後の嶺上牌の打牌のツモ切りの印
#[test]
fn kita_of_a_hand_north_then_rinshan_discards() {
    let s = Scenario::new(sanma(), &["N 1m 9m 2p 6p 9p 3s 7s S W F F C", J1, J2])
        .draws("5p")
        .rinshan("7p");
    let k0 = s.kyoku();
    ai_kita_only(&k0, 0);
    assert_eq!(
        human_choices(&k0, 0)
            .iter()
            .filter(|c| c.starts_with("kita"))
            .collect::<Vec<_>>(),
        ["kita"]
    );
    for human in [false, true] {
        let mut k = s.kyoku();
        if human {
            act_human(&mut k, 0, "kita");
        } else {
            act(&mut k, 0, "kita");
        }
        assert_eq!(fields(&k, "kita"), [false]);
        let c = choices(&k, 0);
        // さっきツモった 5p はもう手牌の 1 枚。ツモった牌は嶺上牌の 7p
        assert!(
            has(&c, "dahai:5p") && !has(&c, "dahai:5p:tsumogiri"),
            "{c:?}"
        );
        assert!(
            has(&c, "dahai:7p:tsumogiri") && !has(&c, "dahai:7p"),
            "{c:?}"
        );
        let mut k2 = k.clone();
        act(&mut k, 0, "dahai:5p");
        assert_eq!(last_dahai(&k), ("5p".into(), false));
        act(&mut k2, 0, "dahai:7p:tsumogiri");
        assert_eq!(last_dahai(&k2), ("7p".into(), true));
    }
    // ツモった北はない
    let mut k = s.kyoku();
    assert!(
        k.step(&[(0, Action::KitaFrom { tsumogiri: true })])
            .is_err()
    );
}

// 3. 手牌にも北があり、ツモも北：人は両方を選べる。AI は kita 1 つで、ツモった北（D-148）。どちらでも局の状態は同じ
#[test]
fn kita_when_both_the_draw_and_the_hand_are_north() {
    let s = Scenario::new(sanma(), &["N 1m 9m 2p 6p 9p 3s 7s S W F F C", J1, J2])
        .draws("N")
        .rinshan("7p");
    let k0 = s.kyoku();
    ai_kita_only(&k0, 0);
    let hc = human_choices(&k0, 0);
    assert!(has(&hc, "kita") && has(&hc, "kita:tsumogiri"), "{hc:?}");
    let mut ai = s.kyoku();
    act(&mut ai, 0, "kita");
    let mut hand = s.kyoku();
    act_human(&mut hand, 0, "kita");
    let mut drawn = s.kyoku();
    act_human(&mut drawn, 0, "kita:tsumogiri");
    assert_eq!(fields(&ai, "kita"), [true]);
    assert_eq!(fields(&hand, "kita"), [false]);
    assert_eq!(fields(&drawn, "kita"), [true]);
    for k in [&hand, &drawn] {
        assert_eq!(k.concealed(0), ai.concealed(0));
        assert_eq!(k.decisions(), ai.decisions());
    }
}

// 4. ツモった牌で暗槓
#[test]
fn ankan_with_the_drawn_tile() {
    let mut k = Scenario::new(sanma(), &["E E E 1m 9m 2p 6p 9p 3s 7s S W F", J1, J2])
        .draws("E")
        .kyoku();
    act(&mut k, 0, "ankan:E");
    assert_eq!(fields(&k, "ankan"), [true]);
}

// 5. 手の 4 枚で暗槓（ツモった牌は別）。その後にさっきツモった牌を切ると手出し
#[test]
fn ankan_from_the_hand_then_the_previous_draw_is_tedashi() {
    let mut k = Scenario::new(sanma(), &["E E E E 1m 9m 2p 6p 9p 3s 7s S W", J1, J2])
        .draws("5p")
        .rinshan("7p")
        .kyoku();
    act(&mut k, 0, "ankan:E");
    assert_eq!(fields(&k, "ankan"), [false]);
    let c = choices(&k, 0);
    assert!(
        has(&c, "dahai:5p") && !has(&c, "dahai:5p:tsumogiri"),
        "{c:?}"
    );
    act(&mut k, 0, "dahai:5p");
    assert_eq!(last_dahai(&k), ("5p".into(), false));
}

/// 席0 が席1 の白をポンして C を切り、席1・席2 がツモった後、席0 が `draw` をツモるまで進める
fn after_pon(s0: &str, draw: &str, rinshan: &str) -> Kyoku {
    let mut k = Scenario::new(sanma(), &[s0, P1, P2])
        .draws(&format!("E 1m 9p 9p {draw}"))
        .rinshan(rinshan)
        .kyoku();
    act(&mut k, 0, "dahai:E:tsumogiri");
    act(&mut k, 1, "dahai:P");
    act(&mut k, 0, "pon:P,P");
    act(&mut k, 0, "dahai:C");
    assert!(auto_until_seat(&mut k, 0));
    k
}

// 6. ツモった牌で加槓
#[test]
fn kakan_with_the_drawn_tile() {
    let mut k = after_pon("1p P P 9m 2p 6p 9p 3s 7s S W F C", "P", "7p");
    act(&mut k, 0, "kakan:P");
    assert_eq!(fields(&k, "kakan"), [true]);
}

// 7. 手に持っていた牌で加槓（ツモは別の牌）
#[test]
fn kakan_with_a_held_tile() {
    let mut k = after_pon("P P P 9m 2p 6p 9p 3s 7s S W F C", "5p", "7p");
    act(&mut k, 0, "kakan:P");
    assert_eq!(fields(&k, "kakan"), [false]);
    act(&mut k, 0, "dahai:5p");
    assert_eq!(last_dahai(&k), ("5p".into(), false));
}

// 8. 赤 5 を含む暗槓・加槓
#[test]
fn ankan_and_kakan_with_red_fives() {
    // 赤をツモって暗槓
    let mut k = Scenario::new(sanma(), &["5p 5p 5p 1m 9m 2p 6p 9p 3s 7s S W F", J1, J2])
        .draws("5pr")
        .kyoku();
    act(&mut k, 0, "ankan:5p");
    assert_eq!(fields(&k, "ankan"), [true]);
    // 赤が手牌で、普通の 5 をツモって暗槓
    let mut k = Scenario::new(sanma(), &["5pr 5p 5p 1m 9m 2p 6p 9p 3s 7s S W F", J1, J2])
        .draws("5p")
        .kyoku();
    act(&mut k, 0, "ankan:5p");
    assert_eq!(fields(&k, "ankan"), [true]);
    // 赤を含む 4 枚が手牌（ツモは別）
    let mut k = Scenario::new(sanma(), &["5pr 5p 5p 5p 1m 9m 2p 6p 9p 3s 7s S W", J1, J2])
        .draws("1p")
        .kyoku();
    act(&mut k, 0, "ankan:5p");
    assert_eq!(fields(&k, "ankan"), [false]);
    // 赤をツモって加槓（5s のポン）
    let s1 = "5s 1m 9m 1p 4p 8p 2s 6s 9s S W F C";
    let run = |s0: &str, draw: &str| {
        let mut k = Scenario::new(sanma(), &[s0, s1, P2])
            .draws(&format!("E 1m 9p 9p {draw}"))
            .rinshan("7p")
            .kyoku();
        act(&mut k, 0, "dahai:E:tsumogiri");
        act(&mut k, 1, "dahai:5s");
        let pon = choices(&k, 0)
            .into_iter()
            .find(|c| c.starts_with("pon:"))
            .expect("pon");
        act(&mut k, 0, &pon);
        act(&mut k, 0, "dahai:C");
        assert!(auto_until_seat(&mut k, 0));
        let kakan = choices(&k, 0)
            .into_iter()
            .find(|c| c.starts_with("kakan:"))
            .expect("kakan");
        act(&mut k, 0, &kakan);
        fields(&k, "kakan")
    };
    assert_eq!(run("5s 5s 1p 9m 2p 6p 9p 3s 7s S W F C", "5sr"), [true]);
    // 赤を含むポン（5sr 5s）に、普通の 5 をツモって加槓
    assert_eq!(run("5sr 5s 1p 9m 2p 6p 9p 3s 7s S W F C", "5s"), [true]);
}

/// 席0：1〜9p ＋ 北北 ＋ 2s3s（1s・4s 待ち）。立直して、後で `later` をツモる
fn riichi_then(hand: &str, later: &str) -> Kyoku {
    let mut k = Scenario::new(sanma(), &[hand, J1, J2])
        .draws(&format!("C 1m 9m {later}"))
        .kyoku();
    act(&mut k, 0, "reach:C:tsumogiri");
    assert!(auto_until_seat(&mut k, 0));
    k
}

// 9. 立直中の暗槓（ツモった牌でしかできない）・北抜き（ツモった北だけ。手牌に北があっても手牌の北は抜けない）
#[test]
fn riichi_ankan_and_kita() {
    let mut k = riichi_then("1p 2p 3p 4p 5p 6p 7p 8p 9p E E E 2s", "E");
    act(&mut k, 0, "ankan:E");
    assert_eq!(fields(&k, "ankan"), [true]);
    let k0 = riichi_then("1p 2p 3p 4p 5p 6p 7p 8p 9p N N 2s 3s", "N");
    ai_kita_only(&k0, 0);
    let hc = human_choices(&k0, 0);
    assert!(has(&hc, "kita:tsumogiri") && !has(&hc, "kita"), "{hc:?}");
    let mut k = k0.clone();
    assert!(
        k.step(&[(0, Action::KitaFrom { tsumogiri: false })])
            .is_err()
    );
    let mut k = k0.clone();
    act(&mut k, 0, "kita");
    assert_eq!(fields(&k, "kita"), [true]);
}

// 10. 嶺上牌で続けて北抜き（暗槓 → 嶺上牌の北 → 北抜き → 嶺上牌を切る）
#[test]
fn kita_with_a_rinshan_north() {
    let mut k = Scenario::new(sanma(), &["E E E 1m 9m 2p 6p 9p 3s 7s S W F", J1, J2])
        .draws("E")
        .rinshan("N 7p")
        .kyoku();
    act(&mut k, 0, "ankan:E");
    let hc = human_choices(&k, 0);
    assert!(has(&hc, "kita:tsumogiri") && !has(&hc, "kita"), "{hc:?}");
    act(&mut k, 0, "kita");
    assert_eq!(fields(&k, "ankan"), [true]);
    assert_eq!(fields(&k, "kita"), [true]);
    act(&mut k, 0, "dahai:7p:tsumogiri");
    assert_eq!(last_dahai(&k), ("7p".into(), true));
}

// 11. 北の暗槓（`kita.ankan_north = true`）は暗槓の決まりどおり
#[test]
fn ankan_of_north() {
    assert!(sanma().kita.ankan_north);
    let s = Scenario::new(sanma(), &["N N N 1m 9m 2p 6p 9p 3s 7s S W F", J1, J2]).draws("N");
    let mut k = s.kyoku();
    act(&mut k, 0, "ankan:N");
    assert_eq!(fields(&k, "ankan"), [true]);
    let mut k = Scenario::new(sanma(), &["N N N N 1m 9m 2p 6p 9p 3s 7s S W", J1, J2])
        .draws("1p")
        .kyoku();
    act(&mut k, 0, "ankan:N");
    assert_eq!(fields(&k, "ankan"), [false]);
}

// 12. ポンの後の北抜き（`kita.after_pon = true`）：ツモった牌がないので手牌の北だけ
#[test]
fn kita_after_pon() {
    let s0 = "N P P 9m 2p 6p 9p 3s 7s S W F C";
    let mut k = Scenario::new(with("[kita]\nafter_pon = true"), &[s0, P1, P2])
        .draws("E 1m")
        .kyoku();
    act(&mut k, 0, "dahai:E:tsumogiri");
    act(&mut k, 1, "dahai:P");
    act(&mut k, 0, "pon:P,P");
    ai_kita_only(&k, 0);
    let hc = human_choices(&k, 0);
    assert!(has(&hc, "kita") && !has(&hc, "kita:tsumogiri"), "{hc:?}");
    let mut k2 = k.clone();
    act(&mut k, 0, "kita");
    assert_eq!(fields(&k, "kita"), [false]);
    act_human(&mut k2, 0, "kita");
    assert_eq!(fields(&k2, "kita"), [false]);
}

// 人の行動の表記と受け口
#[test]
fn human_notation_and_engine_receptacle() {
    assert_eq!(
        Action::parse_human("kita").unwrap(),
        Action::KitaFrom { tsumogiri: false }
    );
    assert_eq!(
        Action::parse_human("kita:tsumogiri").unwrap(),
        Action::KitaFrom { tsumogiri: true }
    );
    assert_eq!(
        "kita".parse::<Action>().unwrap(),
        Action::Kita,
        "AI・注釈の表記は今のまま"
    );
    assert_eq!(
        Action::KitaFrom { tsumogiri: true }.to_string(),
        "kita:tsumogiri"
    );
    assert_eq!(Action::KitaFrom { tsumogiri: false }.to_string(), "kita");
    assert_eq!(
        Action::parse_human("dahai:5p:tsumogiri").unwrap(),
        "dahai:5p:tsumogiri".parse().unwrap()
    );
    // 北抜きが選択肢にないときは、どちらも受け付けない
    let mut k = Scenario::new(sanma(), &["1m 9m 2p 6p 9p 3s 7s S W F F C P", J1, J2])
        .draws("E")
        .kyoku();
    assert!(!k.kita_choice_ok(0, true) && !k.kita_choice_ok(0, false));
    assert!(
        k.step(&[(0, Action::KitaFrom { tsumogiri: true })])
            .is_err()
    );
    assert!(human_choices(&k, 0) == choices(&k, 0));
    // 判断ポイントのない席は空
    assert!(k.human_choices(1).is_empty());
}
