//! 段 2 の T3（CUSTOM_TILES_PLAN §4・§3）：1 種類 5 枚以上の牌がある卓のエンジン。
//! 今の 4 枚までの卓は今の道のまま（`Forms::is_plain` は 5 枚以上の牌がある時だけ偽になる）。
//! 5 枚以上の卓は、今の詳細設定（`tiles.copies` は 4 枚まで）からは作れないので、ここではルールを直に組む（validate は通さない）。
//!
//! - 和了・待ち・聴牌：1 色の 13 枚の全部の手（どれかの種類が 5 枚以上、1 種類 8 枚まで）と字牌だけの全部の手を、
//!   テストの中の遅い判定（面子と雀頭を 1 つずつ外す深さ優先）と比べる
//! - 暗槓（§4.2）・加槓・ポンの優先（§3）・七対子の 6 枚（§4.4、Q7）・字牌のシャンテン数・対々和の距離

#[path = "common/fever.rs"]
mod fever;

use fever::*;
use mj_core::action::Action;
use mj_core::agari::Forms;
use mj_core::event::Event;
use mj_core::rules::{Rules, presets};
use mj_core::scenario::act;
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{KindCounts, NUM_KINDS, Tile, TileKind, kind_counts};
use mj_core::yaku::{RiichiKind, WinExtra, WinInput, Yaku, evaluate_ext};

/// 天鳳三麻に、`kinds` の種類を `n` 枚にした卓（合計の枚数の決まりは見ない。validate を通さない）
fn many(kinds: &[&str], n: u8) -> Rules {
    let mut r = presets::tenhou_sanma();
    for k in kinds {
        r.tiles.copies.insert((*k).into(), n);
    }
    r
}

const PINS: [&str; 9] = ["1p", "2p", "3p", "4p", "5p", "6p", "7p", "8p", "9p"];
const HONORS: [&str; 7] = ["E", "S", "W", "N", "P", "F", "C"];

fn kind(s: &str) -> TileKind {
    s.parse::<Tile>().unwrap().kind()
}

// ---- テストの中の遅い判定（エンジンの表・分解を使わない） ----

/// `c` が面子だけ（`pair` なら面子 ＋ 雀頭 1 つ）に分けられるか。いちばん小さい種類から刻子・順子・雀頭を外す
fn slow_split(c: &mut KindCounts, pair: bool) -> bool {
    let Some(i) = (0..NUM_KINDS).find(|&k| c[k] > 0) else {
        return !pair;
    };
    if pair && c[i] >= 2 {
        c[i] -= 2;
        let ok = slow_split(c, false);
        c[i] += 2;
        if ok {
            return true;
        }
    }
    if c[i] >= 3 {
        c[i] -= 3;
        let ok = slow_split(c, pair);
        c[i] += 3;
        if ok {
            return true;
        }
    }
    if i < 27 && i % 9 <= 6 && c[i + 1] > 0 && c[i + 2] > 0 {
        for d in 0..3 {
            c[i + d] -= 1;
        }
        let ok = slow_split(c, pair);
        for d in 0..3 {
            c[i + d] += 1;
        }
        if ok {
            return true;
        }
    }
    false
}

/// 一般形の和了形か（遅い判定）
fn slow_agari(c: &KindCounts) -> bool {
    slow_split(&mut c.clone(), true)
}

/// 七対子形か（`yaku.chiitoi_quads` が 0：違う種類の対子 7 つ）
fn slow_chiitoi(c: &KindCounts) -> bool {
    c.iter().filter(|&&n| n == 2).count() == 7
}

/// 待ち（遅い判定）：使う種類で、手の枚数がその種類の枚数より少なく、1 枚足すと和了形
fn slow_waits(c: &KindCounts, copies: &KindCounts, closed: bool) -> u64 {
    let mut w = 0;
    for k in 0..NUM_KINDS {
        if c[k] < copies[k] {
            let mut d = *c;
            d[k] += 1;
            if slow_agari(&d) || (closed && slow_chiitoi(&d)) {
                w |= 1 << k;
            }
        }
    }
    w
}

/// 聴牌か（遅い判定）：待ちがあるか、手にその種類の全部（5 枚以上の種類は枚数、4 枚までは 4 枚）があって、
/// 3 枚を刻子にした残りと「もう 1 枚」で一般形
fn slow_tenpai(c: &KindCounts, copies: &KindCounts, closed: bool) -> bool {
    if slow_waits(c, copies, closed) != 0 {
        return true;
    }
    (0..NUM_KINDS).any(|k| {
        let all = if copies[k] > 4 {
            c[k] >= copies[k]
        } else {
            c[k] == 4
        };
        all && {
            let mut d = *c;
            d[k] -= 2;
            slow_agari(&d)
        }
    })
}

/// `slots` の種類に合わせて `total` 枚を、1 種類 `max` 枚まで配る全部の手
fn every_hand(slots: &[usize], total: u8, max: u8, f: &mut dyn FnMut(&KindCounts)) {
    fn rec(
        slots: &[usize],
        i: usize,
        left: u8,
        max: u8,
        c: &mut KindCounts,
        f: &mut dyn FnMut(&KindCounts),
    ) {
        if i == slots.len() {
            if left == 0 {
                f(c);
            }
            return;
        }
        for n in 0..=left.min(max) {
            c[slots[i]] = n;
            rec(slots, i + 1, left - n, max, c, f);
        }
        c[slots[i]] = 0;
    }
    rec(slots, 0, total, max, &mut [0; NUM_KINDS], f);
}

fn compare_every_hand(rules: &Rules, slots: &[usize], label: &str) -> usize {
    let forms = Forms::of(rules);
    assert!(forms.has_many() && !forms.is_plain(), "{label}");
    let copies = mj_core::wall::kind_copies(&rules.tiles);
    let mut checked = 0;
    let mut tenpai = 0;
    every_hand(slots, 13, 8, &mut |c| {
        if c.iter().all(|&n| n <= 4) {
            return; // 4 枚までの手は今の道の答えと同じ（下の別のテスト）
        }
        checked += 1;
        for closed in [true, false] {
            assert_eq!(
                forms.waits(c, closed),
                slow_waits(c, &copies, closed),
                "{label} waits {c:?} closed={closed}"
            );
            let t = forms.is_tenpai(c, closed);
            assert_eq!(t, slow_tenpai(c, &copies, closed), "{label} tenpai {c:?}");
            tenpai += usize::from(t);
        }
        assert_eq!(
            forms.standard_waits(c),
            slow_waits(c, &copies, false),
            "{label} standard {c:?}"
        );
        // 和了：1 枚足した 14 枚
        for k in slots {
            let mut d = *c;
            d[*k] += 1;
            assert_eq!(
                forms.is_agari(&d, false),
                slow_agari(&d),
                "{label} agari {d:?}"
            );
        }
    });
    assert!(tenpai > 0, "{label}: some hands are tenpai");
    checked
}

#[test]
fn every_pin_hand_with_five_or_more_matches_the_slow_judge() {
    let rules = many(&PINS, 8);
    let slots: Vec<usize> = PINS.iter().map(|k| kind(k).index()).collect();
    let n = compare_every_hand(&rules, &slots, "pins x8");
    assert!(n > 50_000, "{n}");
}

#[test]
fn every_honor_hand_with_five_or_more_matches_the_slow_judge() {
    let rules = many(&HONORS, 8);
    let slots: Vec<usize> = HONORS.iter().map(|k| kind(k).index()).collect();
    let n = compare_every_hand(&rules, &slots, "honors x8");
    assert!(n > 10_000, "{n}");
}

#[test]
fn a_kind_held_whole_is_not_a_wait_but_a_formal_tenpai() {
    // 1p を 5 枚の卓：1p×5 ＋ 2p 3p ＋ 456s 789s。5 枚目の先の 1p は待ちに入らず、4p だけ
    let r = many(&["1p"], 5);
    let f = Forms::of(&r);
    let c = kind_counts(&tiles("1p 1p 1p 1p 1p 2p 3p 4s 5s 6s 7s 8s 9s"));
    assert_eq!(f.waits(&c, true), 1 << kind("4p").index());
    // 5 枚の卓で 4 枚持ちの種類は、5 枚目を待てる（4 枚の卓の 5 枚目と違う）
    let c4 = kind_counts(&tiles("1p 1p 1p 1p 2s 3s 4s 5s 6s 7s 7s 8s 9s"));
    let w = f.waits(&c4, true);
    assert!(w & 1 << kind("1p").index() != 0, "{w:b}");
    let plain = Forms::of(&presets::tenhou_sanma());
    assert_eq!(plain.waits(&c4, true) & 1 << kind("1p").index(), 0);
    // 1p×5（全部）＋ 234s 567s 99s は 1p・9s の双碰の形で、1p はもう引けないので待ちは 9s だけ
    let c5 = kind_counts(&tiles("1p 1p 1p 1p 1p 2s 3s 4s 5s 6s 7s 9s 9s"));
    assert_eq!(f.waits(&c5, true), 1 << kind("9s").index());
    assert!(f.is_tenpai(&c5, true));
}

#[test]
fn the_presets_stay_on_the_old_path() {
    for (name, r) in [
        ("tenhou_sanma", presets::tenhou_sanma()),
        ("fever_sanma", presets::fever_sanma()),
    ] {
        assert!(!Forms::of(&r).has_many(), "{name}");
        assert!(!ShantenCalc::for_rules(&r).has_many(), "{name}");
    }
    assert!(Forms::of(&presets::tenhou_sanma()).is_plain());
    // tiles.copies で 4 枚にした種類があっても、5 枚以上がなければ今の道
    assert!(Forms::of(&many(&["1p"], 4)).is_plain());
    assert!(!Forms::of(&many(&["1p"], 5)).is_plain());
}

#[test]
fn honors_of_five_or_more_count_as_a_set_and_the_rest() {
    let r = many(&["E"], 8);
    let calc = ShantenCalc::for_rules(&r);
    // E×5 ＋ 123p 456p 789p 1s ：面子 4（E の刻子 ＋ 順子 3）＋ 対子（E の残り 2）＋ 孤立 1 → 聴牌（単騎の 1s）
    let c = kind_counts(&tiles("E E E E E 1p 2p 3p 4p 5p 6p 7p 8p"));
    assert_eq!(calc.shanten(&c, 0), 0);
    // E×6 ＋ 123p 456p 7p ：刻子 2 つ ＋ 順子 2 つ ＋ 単騎
    let c6 = kind_counts(&tiles("E E E E E E 1p 2p 3p 4p 5p 6p 7p"));
    assert_eq!(calc.shanten(&c6, 0), 0);
    // 4 枚の卓の 4 枚の字牌は今のまま（面子 1 つ、4 枚目は数えない）
    let old = ShantenCalc::for_rules(&presets::tenhou_sanma());
    let c4 = kind_counts(&tiles("E E E E 1p 2p 3p 4p 5p 6p 7p 8p 9p"));
    assert_eq!(old.shanten(&c4, 0), 0);
    // 同じ手は、5 枚以上の卓でも 4 枚の E を今のまま数える
    assert_eq!(calc.shanten(&c4, 0), 0);
}

#[test]
fn six_of_a_kind_is_three_pairs_only_when_quads_count() {
    let mut r = many(&["1p"], 6);
    let win = |r: &Rules, hand: &str, w: &str| {
        let t = tiles(hand);
        let x = WinInput {
            rules: r,
            hand: kind_counts(&t),
            win_tile: kind(w),
            sets: &[],
            tsumo: false,
            riichi: RiichiKind::None,
            ippatsu: false,
            haitei: false,
            houtei: false,
            rinshan: false,
            chankan: false,
            first_draw: false,
            oya: false,
            bakaze: kind("E"),
            jikaze: kind("S"),
            dora_indicators: &[],
            ura_indicators: &[],
            aka: 0,
            kita: 0,
        };
        evaluate_ext(&x, &WinExtra::default())
    };
    let hand = "1p 1p 1p 1p 1p 1p 3p 3p 5s 5s E E S S";
    // 既定（chiitoi_quads = 0）なら 6 枚は七対子に数えない（Q7 の答え）
    assert!(win(&r, hand, "S").is_none_or(|x| !x.yaku.iter().any(|i| i.yaku == Yaku::Chiitoitsu)));
    // 数える卓では 3 組。翻は 2 組目から 1 組ごと（4 枚の 1 つ分 × 2）
    r.yaku.chiitoi_quads = 2;
    let x = win(&r, hand, "S").expect("chiitoi with six");
    let han = |y: Yaku| -> u8 { x.yaku.iter().filter(|i| i.yaku == y).map(|i| i.han).sum() };
    assert!(han(Yaku::Chiitoitsu) > 0);
    assert_eq!(han(Yaku::ChiitoiQuads), 2 * 2);
    // 4 枚は今のまま 1 つ分
    let x4 = win(&r, "1p 1p 1p 1p 3p 3p 5s 5s E E S S W W", "W").expect("chiitoi with four");
    assert_eq!(
        x4.yaku
            .iter()
            .filter(|i| i.yaku == Yaku::ChiitoiQuads)
            .map(|i| i.han)
            .sum::<u8>(),
        2
    );
}

#[test]
fn an_ankan_from_five_leaves_one_in_hand() {
    // 1p を 5 枚の卓。席 0 は 1p を 4 枚持ち、5 枚目をツモる
    let r = many(&["1p"], 5);
    let mut k = Setup::new(
        r,
        [
            "1p 1p 1p 1p 2s 3s 4s 6s 6s 8s 8s 4p 6p",
            "2p 3p 4s 5s 6s 2s 3s 4s E E E S S",
            "1s 9s 9p E S W N P F C C 7s 7s",
        ],
    )
    .draws("1p")
    .kyoku();
    assert!(has(&k, 0, "ankan:1p"));
    act(&mut k, 0, "ankan:1p");
    let consumed = k.events().iter().find_map(|e| match e {
        Event::Ankan {
            consumed,
            tsumogiri,
            ..
        } => Some((consumed.len(), *tsumogiri)),
        _ => None,
    });
    // 晒すのは 4 枚、ツモった 1p は 4 枚に入る（ふつうの牌だけなので並びの後ろの 1 枚を手に残す）
    assert_eq!(consumed, Some((4, true)));
}

#[test]
fn ankan_keeps_a_marked_tile_in_hand() {
    // K2：効果のある牌（今は印のある牌）を手に残す。赤 5p を含む 5p×5
    let tiles5 = [
        Tile::with_variant(kind("5p"), mj_core::tile::Variant::Red).unwrap(),
        "5p".parse().unwrap(),
        "5p".parse().unwrap(),
        "5p".parse().unwrap(),
        "5p".parse().unwrap(),
    ];
    let mut r = many(&["5p"], 5);
    r.tiles.red_fives.p = 1;
    let mut k = Setup::new(
        r,
        [
            "5pr 5p 5p 5p 2s 3s 4s 6s 6s 8s 8s 1p 1p",
            "2p 3p 4s 5s 6s 2s 3s 4s E E E S S",
            "1s 9s 9p E S W N P F C C 7s 7s",
        ],
    )
    .draws("5p")
    .kyoku();
    act(&mut k, 0, "ankan:5p");
    let consumed = k
        .events()
        .iter()
        .find_map(|e| match e {
            Event::Ankan { consumed, .. } => Some(consumed.clone()),
            _ => None,
        })
        .unwrap();
    assert_eq!(consumed, tiles5[1..].to_vec());
}

#[test]
fn kakan_from_two_held_is_one_choice_per_different_tile() {
    // 1p を 6 枚の卓。席 1 は 1p を 4 枚持ち、ポンしても手に 2 枚残る（ふつうの牌だけなので加槓の選択肢は 1 つ）
    let r = many(&["1p"], 6);
    let mut k = Setup::new(
        r,
        [
            "2s 3s 4s 6s 6s 8s 8s 4p 6p 9p 9p E S",
            "1p 1p 1p 1p 4s 5s 6s 2s 3s 4s E E W",
            "1s 9s 9p E S W N P F C C 7s 7s",
        ],
    )
    .draws("1p 7p 8p 9s")
    .kyoku();
    act(&mut k, 0, "dahai:1p:tsumogiri");
    act(&mut k, 1, "pon:1p,1p");
    act(&mut k, 1, "dahai:W");
    act(&mut k, 2, "dahai:7p:tsumogiri");
    act(&mut k, 0, "dahai:8p:tsumogiri");
    let kakan: Vec<String> = k
        .decisions()
        .iter()
        .filter(|d| d.seat == 1)
        .flat_map(|d| d.choices.iter())
        .map(|a| a.to_string())
        .filter(|a| a.starts_with("kakan"))
        .collect();
    assert_eq!(kakan, ["kakan:1p"]);
    act(&mut k, 1, "kakan:1p");
    // ツモった 9s でなく手の 1p を加えたので、ツモ切りの欄は偽（D-146）
    let tg = k.events().iter().find_map(|e| match e {
        Event::Kakan { tsumogiri, .. } => Some(*tsumogiri),
        _ => None,
    });
    assert_eq!(tg, Some(false));
}

#[test]
fn two_players_can_pon_the_same_tile_and_shimocha_wins() {
    // 1p を 5 枚の卓（三麻）。席 0 が 1p を切り、下家（席 1）と上家（席 2）が両方 1p を 2 枚持つ
    let r = many(&["1p"], 5);
    let mut k = Setup::new(
        r,
        [
            "2s 3s 4s 6s 6s 8s 8s 4p 6p 9p 9p E S",
            "1p 1p 4s 5s 6s 2s 3s 4s E E W W N",
            "1p 1p 9s 9p S W N P F C C 7s 7s",
        ],
    )
    .draws("1p")
    .kyoku();
    act(&mut k, 0, "dahai:1p:tsumogiri");
    assert!(has(&k, 1, "pon:1p,1p") && has(&k, 2, "pon:1p,1p"));
    // 2 人とも同時にポンを返す（上家を先に並べても、下家が採られる）
    let pon: Action = "pon:1p,1p".parse().unwrap();
    k.step(&[(2, pon), (1, pon)]).expect("legal step");
    let pons: Vec<u8> = k
        .events()
        .iter()
        .filter_map(|e| match e {
            Event::Pon { actor, .. } => Some(*actor),
            _ => None,
        })
        .collect();
    assert_eq!(pons, [1], "下家が採られ、上家の応答は消える");
    // 次は下家の打牌
    assert!(k.decisions().iter().all(|d| d.seat == 1));
}

#[test]
fn shimocha_pon_beats_toimen_daiminkan_on_six() {
    // 1p を 6 枚の卓（三麻）。下家（席 1）は 1p を 2 枚（ポン）、上家（席 2）は 3 枚（大明槓）。大明槓とポンは同じ優先なので下家
    let r = many(&["1p"], 6);
    let mut k = Setup::new(
        r,
        [
            "2s 3s 4s 6s 6s 8s 8s 4p 6p 9p 9p E S",
            "1p 1p 4s 5s 6s 2s 3s 4s E E W W N",
            "1p 1p 1p 9s 9p S W N P F C 7s 7s",
        ],
    )
    .draws("1p")
    .kyoku();
    act(&mut k, 0, "dahai:1p:tsumogiri");
    assert!(has(&k, 1, "pon:1p,1p") && has(&k, 2, "daiminkan"));
    let pon: Action = "pon:1p,1p".parse().unwrap();
    k.step(&[(2, Action::Daiminkan), (1, pon)])
        .expect("legal step");
    let calls: Vec<(u8, bool)> = k
        .events()
        .iter()
        .filter_map(|e| match e {
            Event::Pon { actor, .. } => Some((*actor, false)),
            Event::Daiminkan { actor, .. } => Some((*actor, true)),
            _ => None,
        })
        .collect();
    assert_eq!(calls, [(1, false)]);
}

#[test]
fn riichi_on_the_fifth_and_ankan_after_it() {
    // 1p×4 ＋ 234s 678s 999p：1p を 5 枚の卓では 1p の単騎（5 枚目）で聴牌、4 枚の卓では待ちがない
    let hand = "1p 1p 1p 1p 2s 3s 4s 6s 7s 8s 9p 9p 9p";
    let four = Forms::of(&presets::tenhou_sanma());
    let c = kind_counts(&tiles(hand));
    assert_eq!(four.waits(&c, true), 0);
    let r = many(&["1p"], 5);
    assert_eq!(Forms::of(&r).waits(&c, true), 1 << kind("1p").index());
    let mut k = Setup::new(
        r,
        [
            hand,
            "2p 3p 4s 5s 6s 2s 3s 4s E E E S S",
            "1s 9s 5p E S W N P F C C 7s 7s",
        ],
    )
    .draws("N 7p 8p 1p")
    .kyoku();
    act(&mut k, 0, "reach:N:tsumogiri");
    act(&mut k, 1, "dahai:7p:tsumogiri");
    act(&mut k, 2, "dahai:8p:tsumogiri");
    // 5 枚目の 1p をツモ：暗槓しても待ち（1p の単騎）は変わらないので、立直の後でも暗槓できる（wait_unchanged）
    assert!(has(&k, 0, "ankan:1p"), "{:?}", k.decisions());
    act(&mut k, 0, "ankan:1p");
    let kan = k.events().iter().find_map(|e| match e {
        Event::Ankan {
            consumed,
            tsumogiri,
            ..
        } => Some((consumed.len(), *tsumogiri)),
        _ => None,
    });
    assert_eq!(kan, Some((4, true)));
}

fn tiles(s: &str) -> Vec<Tile> {
    s.split_whitespace().map(|t| t.parse().unwrap()).collect()
}
