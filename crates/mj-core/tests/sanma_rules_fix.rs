//! 三麻のルールの値の直し（SANMA_RULES_FIX_PLAN、オーナー 2026-12-18）のテスト。
//!
//! - §4.1：点数の確認表の 30 例を、直した天鳳三麻・直した雀魂三麻と、凍結した 2 つ（`*-v1`、古い答えのまま）の 4 通りで
//! - §4.2：本場（1・2 本場のロン・ツモ）・包・ダブロンの本場と供託
//! - §4.3：大明槓の後の打牌へのロン・加槓の連続への槍槓・北へのロンのカンドラ、4 枚使いの単騎の立直と流局の聴牌、
//!   四槓散了の形の後の北抜き
//!
//! 期待値の並びはどれも計画の表の列の順：［天鳳・旧, 天鳳・新, 雀魂・旧, 雀魂・新］

use mj_core::event::{Event, Hora};
use mj_core::game::{TableState, progress};
use mj_core::kyoku::{Kyoku, KyokuOutcome};
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{Scenario, act, auto_to_end, choices};
use mj_core::score::{PayCtx, hora_deltas, noten_deltas};
use mj_core::tile::{Tile, TileKind, kind_counts};
use mj_core::yaku::{self, RiichiKind, WinInput, WinResult, Yaku, base_points};

/// 計画の表の列の順
const NAMES: [&str; 4] = [
    "tenhou-sanma-v1",
    "tenhou-sanma",
    "mjsoul-sanma-v1",
    "mjsoul-sanma",
];

fn rules(name: &str) -> Rules {
    presets::by_name(name).unwrap_or_else(|| panic!("no preset {name}"))
}

/// 4 つのプリセットで `f` を求めて、表の列と比べる
fn each<T: PartialEq + std::fmt::Debug>(what: &str, want: [T; 4], f: impl Fn(&Rules) -> T) {
    for (name, w) in NAMES.iter().zip(want) {
        assert_eq!(f(&rules(name)), w, "{what}：{name}");
    }
}

/// 4 つの列で同じ答え
fn four<T: Clone>(x: T) -> [T; 4] {
    [x.clone(), x.clone(), x.clone(), x]
}

fn ctx(honba: u32) -> PayCtx {
    PayCtx {
        n: 3,
        oya: 0,
        honba,
    }
}

/// 席 `w` が席 `l` からロン（基本点 `base`、本場 `honba`）。放銃者の払い
fn ron_pay(r: &Rules, w: u8, l: u8, base: i64, honba: u32) -> i32 {
    let (d, _) = hora_deltas(r, ctx(honba), w, Some(l), base, None, true);
    -d[usize::from(l)]
}

/// 席 `w` のツモ（基本点 `base`、本場 `honba`）。席ごとの払い（和了者は 0）
fn tsumo_pay(r: &Rules, w: u8, base: i64, honba: u32) -> Vec<i32> {
    let (d, _) = hora_deltas(r, ctx(honba), w, None, base, None, true);
    (0..3)
        .map(|s| if s == usize::from(w) { 0 } else { -d[s] })
        .collect()
}

fn k(s: &str) -> TileKind {
    s.parse::<Tile>().unwrap().kind()
}

fn ks(s: &str) -> Vec<TileKind> {
    s.split_whitespace().map(k).collect()
}

/// 門前の手（和了牌を含む 14 枚）の評価。席 0 が親（東家）、席 1 は南家、東場
#[allow(clippy::too_many_arguments)]
fn eval(
    r: &Rules,
    hand: &str,
    win: &str,
    tsumo: bool,
    seat: u8,
    riichi: bool,
    dora: &str,
    kita: u8,
) -> WinResult {
    let tiles: Vec<Tile> = hand
        .split_whitespace()
        .map(|t| t.parse().unwrap())
        .collect();
    assert_eq!(tiles.len(), 14, "{hand}");
    let d = ks(dora);
    let w = WinInput {
        rules: r,
        hand: kind_counts(&tiles),
        win_tile: k(win),
        sets: &[],
        tsumo,
        riichi: if riichi {
            RiichiKind::Single
        } else {
            RiichiKind::None
        },
        ippatsu: false,
        haitei: false,
        houtei: false,
        rinshan: false,
        chankan: false,
        first_draw: false,
        oya: seat == 0,
        bakaze: k("E"),
        jikaze: TileKind::new(27 + seat).unwrap(),
        dora_indicators: &d,
        ura_indicators: &[],
        aka: 0,
        kita,
    };
    yaku::evaluate(&w).expect("win")
}

// ------------------------------------------------------------------ §4.1 点数の確認表の 30 例

#[test]
fn score_table_1_to_3() {
    each("1 子 1 翻 30 符ロン", [1000; 4], |r| {
        ron_pay(r, 1, 2, base_points(r, 1, 30, 0), 0)
    });
    each("2 親 1 翻 30 符ロン", [1500; 4], |r| {
        ron_pay(r, 0, 1, base_points(r, 1, 30, 0), 0)
    });
    each(
        "3 子 1 翻 30 符ツモ（親 500・子 300）",
        four(vec![500, 0, 300]),
        |r| tsumo_pay(r, 1, base_points(r, 1, 30, 0), 0),
    );
}

#[test]
fn score_table_4_pinfu_tsumo() {
    // 子の平和ツモ（2 翻 20 符）：2p〜4p 5p〜7p 3s〜5s 6s7s＋8s ツモ、9s の雀頭
    let hand = "2p 3p 4p 5p 6p 7p 3s 4s 5s 6s 7s 8s 9s 9s";
    each(
        "4 子 平和ツモ（親 700・子 400、計 1100）",
        four(vec![700, 0, 400]),
        |r| {
            let w = eval(r, hand, "8s", true, 1, false, "W", 0);
            assert_eq!((w.han, w.fu), (2, 20));
            assert!(w.yaku.iter().any(|y| y.yaku == Yaku::Pinfu));
            tsumo_pay(r, 1, w.base, 0)
        },
    );
}

#[test]
fn score_table_5_6_chiitoitsu_ron() {
    let hand = "1p 1p 3p 3p 5p 5p 7p 7p 2s 2s 4s 4s 9s 9s";
    each(
        "5 子 七対子のみロン（2 翻 25 符）",
        [1600; 4],
        |r| {
            let w = eval(r, hand, "9s", false, 1, false, "W", 0);
            assert_eq!((w.han, w.fu), (2, 25));
            assert_eq!(w.yaku.len(), 1, "七対子だけ：{:?}", w.yaku);
            ron_pay(r, 1, 2, w.base, 0)
        },
    );
    each("6 親 七対子のみロン", [2400; 4], |r| {
        let w = eval(r, hand, "9s", false, 0, false, "W", 0);
        ron_pay(r, 0, 1, w.base, 0)
    });
}

#[test]
fn score_table_7_to_18() {
    each("7 子 3 翻 40 符ロン", [5200; 4], |r| {
        ron_pay(r, 1, 2, base_points(r, 3, 40, 0), 0)
    });
    each("8 子 3 翻 60 符ロン", [7700; 4], |r| {
        ron_pay(r, 1, 2, base_points(r, 3, 60, 0), 0)
    });
    each("9 子 3 翻 70 符ロン（満貫）", [8000; 4], |r| {
        ron_pay(r, 1, 2, base_points(r, 3, 70, 0), 0)
    });
    each(
        "10 子 4 翻 30 符ロン（切り上げ満貫なし）",
        [7700; 4],
        |r| ron_pay(r, 1, 2, base_points(r, 4, 30, 0), 0),
    );
    each("11 親 4 翻 30 符ロン", [11600; 4], |r| {
        ron_pay(r, 0, 1, base_points(r, 4, 30, 0), 0)
    });
    each(
        "12 子 4 翻 30 符ツモ",
        four(vec![3900, 0, 2000]),
        |r| tsumo_pay(r, 1, base_points(r, 4, 30, 0), 0),
    );
    each("13 親 満貫ツモ", four(vec![0, 4000, 4000]), |r| {
        tsumo_pay(r, 0, base_points(r, 5, 30, 0), 0)
    });
    each("14 子 跳満ツモ", four(vec![6000, 0, 3000]), |r| {
        tsumo_pay(r, 1, base_points(r, 6, 30, 0), 0)
    });
    each("15 親 倍満ロン", [24000; 4], |r| {
        ron_pay(r, 0, 1, base_points(r, 8, 30, 0), 0)
    });
    each("16 子 三倍満ロン", [24000; 4], |r| {
        ron_pay(r, 1, 2, base_points(r, 11, 30, 0), 0)
    });
    each("17 子 13 翻ロン（数え役満）", [32000; 4], |r| {
        ron_pay(r, 1, 2, base_points(r, 13, 30, 0), 0)
    });
    each("18 子 役満ツモ", four(vec![16000, 0, 8000]), |r| {
        tsumo_pay(r, 1, base_points(r, 0, 0, 1), 0)
    });
}

#[test]
fn score_table_19_triple_yakuman_tsumo() {
    // 字一色＋大三元＋四暗刻単騎（南の単騎をツモ）。天鳳はシングル役満の 3 倍、雀魂は四暗刻単騎が 2 倍で 4 倍
    let hand = "P P P F F F C C C E E E S S";
    let t = vec![48000, 0, 24000];
    let m = vec![64000, 0, 32000];
    each("19 子ツモ", [t.clone(), t, m.clone(), m], |r| {
        let w = eval(r, hand, "S", true, 1, false, "W", 0);
        tsumo_pay(r, 1, w.base, 0)
    });
}

#[test]
fn score_table_20_21_honba() {
    each(
        "20 2 本場、子の 1000 点をロン",
        [3000, 1400, 1600, 1400],
        |r| ron_pay(r, 1, 2, 250, 2),
    );
    each(
        "21 2 本場、子の基本点 250 をツモ",
        [
            vec![1500, 0, 1300],
            vec![700, 0, 500],
            vec![700, 0, 500],
            vec![700, 0, 500],
        ],
        |r| tsumo_pay(r, 1, 250, 2),
    );
}

/// 席1：1〜9p ＋ 2s3s ＋ 5s5s（1s・4s 待ち、一気通貫）
const T0: &str = "1p 2p 3p 4p 5p 6p 7p 8p 9p 2s 3s 5s 5s";

/// 席0（親）の 4s に席1・席2 がダブロン（1 本場・供託 3 本。rules_kyoku.rs の double_ron と同じ局面）。
/// 和了ごとの（和了者の点の動き, 手の値）
fn double_ron(r: &Rules) -> Vec<(i32, i32)> {
    let s0 = "4s 1m 9m 2p 6p 9p 3s 7s S W F F C";
    let s2 = "1s 2s 3s 1m 1m 1m 9m 9m 9m E E E 4s";
    let mut k = Scenario::new(r.clone(), &[s0, T0, s2])
        .draws("8p")
        .honba(1, 3)
        .kyoku();
    act(&mut k, 0, "dahai:4s");
    let acts: Vec<_> = k
        .decisions()
        .iter()
        .map(|d| (d.seat, "ron".parse().unwrap()))
        .collect();
    assert_eq!(acts.len(), 2, "2 人に判断ポイント");
    k.step(&acts).unwrap();
    horas(&k)
        .iter()
        .map(|h| (h.deltas[usize::from(h.actor)], h.points as i32))
        .collect()
}

#[test]
fn score_table_22_double_ron_deposit_and_honba() {
    // 本場・供託は上家取り（放銃者の下家から数えて先の人）。上家側が供託 3000 と本場、下家側は和了の点だけ
    each("22 上家側の本場", [1000, 200, 300, 200], |r| {
        let h = double_ron(r);
        assert_eq!(h.len(), 2);
        assert_eq!(h[1].0, h[1].1, "下家側は和了の点だけ");
        h[0].0 - h[0].1 - 3000
    });
}

#[test]
fn score_table_23_noten() {
    each("23 1 人聴牌", four(vec![2000, -1000, -1000]), |r| {
        noten_deltas(r, &[true, false, false])
    });
    each("23 2 人聴牌", four(vec![1000, 1000, -2000]), |r| {
        noten_deltas(r, &[true, true, false])
    });
}

fn last_ryukyoku(k: &Kyoku) -> mj_core::event::Ryukyoku {
    k.events()
        .iter()
        .rev()
        .find_map(|e| match e {
            Event::Ryukyoku(r) => Some((**r).clone()),
            _ => None,
        })
        .expect("ryukyoku")
}

/// 席2（子）の流し満貫（rules_kyoku.rs の nagashi_run と同じ山）。（流局の点の動き, 次の局の供託）
fn nagashi(r: &Rules, honba: u32, kyotaku: u32) -> (Vec<i32>, u32) {
    let yao = ["1m", "9m", "1p", "9p", "1s", "9s", "E", "S", "W"];
    let simple = [
        "2p", "3p", "4p", "5p", "6p", "7p", "8p", "2s", "3s", "4s", "5s", "6s", "7s", "8s", "2p",
        "3p", "4p", "6p", "7p", "8p",
    ];
    let mut draws = Vec::new();
    let (mut y, mut s) = (0, 0);
    for i in 0..29 {
        if i % 3 == 2 {
            draws.push(yao[y]);
            y += 1;
        } else {
            draws.push(simple[s]);
            s += 1;
        }
    }
    let r = presets::with(r, "[wall]\ndead_wall = 40");
    let s0 = "1m 1m 2p 6p 3s 7s S W F F C N N";
    let s1 = "9m 9m 1p 4p 8p 2s 6s 9s P P C N N";
    let s2 = "1m 9m 1p 5p 7p 3s 4s 8s E S P F C";
    let mut k = Scenario::new(r, &[s0, s1, s2])
        .draws(&draws.join(" "))
        .honba(honba, kyotaku)
        .kyoku();
    auto_to_end(&mut k);
    let rk = last_ryukyoku(&k);
    assert_eq!(rk.reason.as_str(), "nagashi_mangan");
    (rk.deltas.clone(), k.outcome().unwrap().kyotaku_next)
}

#[test]
fn score_table_24_nagashi_mangan() {
    // 本場・供託は払わない・取らない（D-033 B2）
    each(
        "24 子の流し満貫（2 本場・供託 1 本）",
        four((vec![-4000, -2000, 6000], 1)),
        |r| nagashi(r, 2, 1),
    );
}

#[test]
fn score_table_25_to_27_pao() {
    let pao = Some((0u8, 8000));
    each(
        "25 大三元の包、子のロン",
        four(vec![-16000, 32000, -16000]),
        |r| hora_deltas(r, ctx(0), 1, Some(2), 8000, pao, true).0,
    );
    each(
        "26 同、ツモ（包の人が 24000）",
        four(vec![-24000, 24000, 0]),
        |r| hora_deltas(r, ctx(0), 1, None, 8000, pao, true).0,
    );
    each(
        "27 2 本場で包ありロン（本場も包の人）",
        [
            vec![-18000, 34000, -16000],
            vec![-16400, 32400, -16000],
            vec![-16600, 32600, -16000],
            vec![-16400, 32400, -16000],
        ],
        |r| hora_deltas(r, ctx(2), 1, Some(2), 8000, pao, true).0,
    );
}

#[test]
fn score_table_28_double_wind_pair() {
    // 東場の親の東の雀頭は 4 符：20＋門前ロン 10＋1p の暗刻 8＋東の雀頭 4 ＝ 42 → 50 符（2 符なら 40 符）
    let hand = "1p 1p 1p 4p 5p 6p 7p 8p 9p 2s 3s 4s E E";
    each("28 符", [50; 4], |r| {
        eval(r, hand, "2s", false, 0, true, "W", 0).fu
    });
}

#[test]
fn score_table_29_kita_dora() {
    // 北 2 枚抜き、表示牌が西（ドラは北）：抜きドラ 1 × 2 ＋ ドラ 1 × 2 ＝ 4 翻
    let hand = "1p 1p 1p 4p 5p 6p 7p 8p 9p 2s 3s 4s 5s 5s";
    each("29 北 2 枚の翻", [4; 4], |r| {
        let with = eval(r, hand, "2s", false, 1, true, "W", 2);
        let without = eval(r, hand, "2s", false, 1, true, "W", 0);
        with.han - without.han
    });
}

fn outcome(scores: &[i32]) -> KyokuOutcome {
    KyokuOutcome {
        hora: true,
        renchan: false,
        honba_next: 0,
        kyotaku_next: 0,
        scores: scores.to_vec(),
        chip_deltas: vec![0; scores.len()],
        oya_tenpai: false,
    }
}

fn state(scores: &[i32]) -> TableState {
    TableState {
        bakaze: 0,
        kyoku_num: 0,
        honba: 0,
        kyotaku: 0,
        oya: 0,
        scores: scores.to_vec(),
    }
}

#[test]
fn score_table_30_tobi() {
    let zero = [70000, 35000, 0];
    let minus = [71000, 35000, -1000];
    each("30 0 点は続行", [false; 4], |r| {
        progress(r, &mut state(&zero), &outcome(&zero))
    });
    each("30 −1000 点は飛び", [true; 4], |r| {
        progress(r, &mut state(&minus), &outcome(&minus))
    });
}

// ------------------------------------------------------------------ §4.2 本場・包・ダブロン

#[test]
fn honba_one_and_two_ron_and_tsumo() {
    // 直した 2 つ：本場はロン 200・ツモ 1 人 100（親・子とも）
    for name in ["tenhou-sanma", "mjsoul-sanma"] {
        let r = rules(name);
        for h in [1u32, 2] {
            let hi = h as i32;
            assert_eq!(
                ron_pay(&r, 1, 2, 250, h),
                1000 + 200 * hi,
                "{name} 子ロン {h}"
            );
            assert_eq!(
                ron_pay(&r, 0, 1, 250, h),
                1500 + 200 * hi,
                "{name} 親ロン {h}"
            );
            assert_eq!(
                tsumo_pay(&r, 1, 250, h),
                vec![500 + 100 * hi, 0, 300 + 100 * hi],
                "{name} 子ツモ {h}"
            );
            assert_eq!(
                tsumo_pay(&r, 0, 250, h),
                vec![0, 500 + 100 * hi, 500 + 100 * hi],
                "{name} 親ツモ {h}"
            );
        }
    }
}

#[test]
fn honba_with_pao_tsumo() {
    // 包ありツモ：`pao_tsumo_honba = "tsumo_total"` で、包の人が 本場の 1 人分 × 2 人 × 本場
    let pao = Some((0u8, 8000));
    each(
        "包ありツモ 2 本場",
        [
            vec![-26000, 26000, 0],
            vec![-24400, 24400, 0],
            vec![-24400, 24400, 0],
            vec![-24400, 24400, 0],
        ],
        |r| hora_deltas(r, ctx(2), 1, None, 8000, pao, true).0,
    );
}

// ------------------------------------------------------------------ §4.3 カンドラ・立直・流局

fn horas(k: &Kyoku) -> Vec<&Hora> {
    k.events()
        .iter()
        .filter_map(|e| match e {
            Event::Hora(h) => Some(&**h),
            _ => None,
        })
        .collect()
}

fn dora_han(h: &Hora) -> u8 {
    h.yaku
        .iter()
        .filter(|y| y.yaku == Yaku::Dora)
        .map(|y| y.han)
        .sum()
}

fn types(k: &Kyoku) -> Vec<&'static str> {
    k.events()
        .iter()
        .map(|e| match e {
            Event::Tsumo { .. } => "tsumo",
            Event::Dahai { .. } => "dahai",
            Event::Pon { .. } => "pon",
            Event::Daiminkan { .. } => "daiminkan",
            Event::Ankan { .. } => "ankan",
            Event::Kakan { .. } => "kakan",
            Event::Kita { .. } => "kita",
            Event::Dora { .. } => "dora",
            Event::Hora(_) => "hora",
            Event::Ryukyoku(_) => "ryukyoku",
            Event::KyokuEnd(_) => "kyoku_end",
            _ => "other",
        })
        .collect()
}

#[test]
fn ron_after_daiminkan_discard_counts_the_new_kan_dora() {
    // 席1 が中を大明槓 → 嶺上ツモの 1s を切る → 席2 がロン。大明槓のカンドラ表示牌は 8p（ドラ 9p、席2 が 1 枚）。
    // 直した 2 つは打牌の直後・応答の前にめくるので乗る。凍結した 2 つは打牌が通った後なので、ロンされたらめくらない
    let s0 = "E E E 1p 2p 3p 4p 5p 6p 7p 8p C 5s";
    let s1 = "C C C 9m 1p 4p 8p 2s 6s 9s S W P";
    let s2 = "2s 3s F F F 5p 6p 7p 7p 8p 9p 9m 9m";
    each("大明槓のドラ", [0, 1, 0, 1], |r| {
        let mut k = Scenario::new(r.clone(), &[s0, s1, s2])
            .draws("E")
            .rinshan("9s 1s")
            .dora("W S 8p")
            .kyoku();
        act(&mut k, 0, "ankan:E");
        act(&mut k, 0, "dahai:C");
        act(&mut k, 1, "daiminkan");
        act(&mut k, 1, "dahai:1s:tsumogiri");
        act(&mut k, 2, "ron");
        dora_han(horas(&k)[0])
    });
}

#[test]
fn chankan_on_the_second_kakan_and_the_first_kakan_dora() {
    // 席1 が中と 3s をポンし、ツモった中を加槓 → 嶺上牌の 3s を続けて加槓 → 席2 が 3s を槍槓（1s2s の辺張）。
    // 1 つ目の加槓のカンドラ表示牌は 8p（ドラ 9p、席2 が 1 枚）。天鳳（新）は槍槓が先で乗らない、
    // ほかは 2 つ目の加槓の宣言で 1 つ目の分をめくって乗る
    let s0 = "C 3s 1m 9m 2p 6p 9p 7s S W F F E";
    let s1 = "C C 3s 3s 1p 4p 8p 2s 6s 9s S W W";
    let s2 = "1s 2s 4p 5p 6p 7p 8p 9p 5s 6s 7s 9m 9m";
    each(
        "2 つ目の加槓への槍槓のドラ",
        [1, 0, 1, 1],
        |r| {
            let mut k = Scenario::new(r.clone(), &[s0, s1, s2])
                .draws("1m 4p 1m 8p 1m C")
                .rinshan("3s")
                .dora("1p 8p 2p")
                .kyoku();
            act(&mut k, 0, "dahai:C");
            act(&mut k, 1, "pon:C,C");
            act(&mut k, 1, "dahai:1p");
            act(&mut k, 2, "dahai:4p:tsumogiri");
            act(&mut k, 0, "dahai:3s");
            act(&mut k, 1, "pon:3s,3s");
            act(&mut k, 1, "dahai:9s");
            act(&mut k, 2, "dahai:8p:tsumogiri");
            act(&mut k, 0, "dahai:1m:tsumogiri");
            act(&mut k, 1, "kakan:C");
            act(&mut k, 1, "kakan:3s");
            act(&mut k, 2, "ron");
            let h = horas(&k);
            assert_eq!(h.len(), 1);
            assert!(h[0].yaku.iter().any(|y| y.yaku == Yaku::Chankan));
            let tail: Vec<&str> = types(&k)
                .into_iter()
                .skip_while(|t| *t != "kakan")
                .filter(|t| *t != "kyoku_end")
                .collect();
            let want = if r.dora.chankan_precedes_pending_kan_dora {
                vec!["kakan", "tsumo", "kakan", "hora"]
            } else {
                vec!["kakan", "tsumo", "kakan", "dora", "hora"]
            };
            assert_eq!(tail, want);
            dora_han(h[0])
        },
    );
}

#[test]
fn ron_on_kita_after_daiminkan_and_the_pending_kan_dora() {
    // 席1 が中を大明槓 → 嶺上牌の北を抜く → 席2 が北の単騎でロン（一気通貫・發）。大明槓のカンドラ表示牌は 8p（ドラ 9p）。
    // 天鳳は北へのロンの判定が先で乗らない、雀魂（新）は北抜きの宣言でめくって乗る。凍結した 2 つは乗らない
    let s0 = "C 1m 9m 2p 6p 9p 3s 7s S W F 4s 5s";
    let s1 = "C C C 1m 9m 2s 6s 9s S W W E E";
    let s2 = "F F F 1p 2p 3p 4p 5p 6p 7p 8p 9p N";
    each("北へのロンのドラ", [0, 0, 0, 1], |r| {
        let mut k = Scenario::new(r.clone(), &[s0, s1, s2])
            .draws("E")
            .rinshan("N")
            .dora("S 8p")
            .kyoku();
        act(&mut k, 0, "dahai:C");
        act(&mut k, 1, "daiminkan");
        act(&mut k, 1, "kita");
        act(&mut k, 2, "ron");
        let h = horas(&k);
        assert_eq!(h.len(), 1);
        dora_han(h[0])
    });
}

/// 東の 4 枚使いの単騎待ちだけの手（1〜9p の一気通貫 ＋ 東 4 枚）
const PURE_KARATEN: &str = "E E E E 1p 2p 3p 4p 5p 6p 7p 8p 9p";
const J1: &str = "1m 1m 9m 2p 6p 9p 3s 7s S W F F C";
const J2: &str = "9m 9m 1p 4p 8p 2s 6s 9s S W P P C";

#[test]
fn pure_karaten_riichi_and_exhaustive_tenpai() {
    each(
        "4 枚使いの単騎で立直",
        [true, false, true, false],
        |r| {
            let k = Scenario::new(r.clone(), &[PURE_KARATEN, J1, J2])
                .draws("2s")
                .kyoku();
            choices(&k, 0).iter().any(|c| c == "reach:2s:tsumogiri")
        },
    );
    // 流局の聴牌：天鳳三麻は `keishiki_tenpai = "any"` で聴牌（直すかはオーナーの確認待ち、2026-12-18）、雀魂三麻はノーテン
    each(
        "4 枚使いの単騎の流局",
        [true, true, false, false],
        |r| {
            let r = presets::with(r, "[wall]\ndead_wall = 40");
            let mut k = Scenario::new(r, &[PURE_KARATEN, J1, J2]).kyoku();
            auto_to_end(&mut k);
            let rk = last_ryukyoku(&k);
            assert_eq!(rk.reason.as_str(), "exhaustive");
            rk.tenpai[0]
        },
    );
}

#[test]
fn kita_after_the_fourth_kan_by_two_players() {
    // 席0 が東・南、席1 が西・白を暗槓（2 人で 4 回）→ 席1 の嶺上牌が北 → 北抜き。
    // 4 つ目の槓は暗槓なのでドラは見えている。天鳳（新）は北抜きが通ったところで四槓散了、ほかは打牌が通ったところで。
    // 凍結した 2 つが「北抜きでは流局しない」のは、直す前の実装の動き（SANMA_RULES_FIX_PLAN §4.3 の 8 の確かめ）
    let s0 = "E E E E S S S S 1p 2p 3p 4p 5p";
    let s1 = "W W W W P P P P 1s 2s 3s 4s 9m";
    let s2 = "1m 1m 9m 6p 9p 3s 7s F F C C 8s 2s";
    each("北抜きで流局", [false, true, false, false], |r| {
        let mut k = Scenario::new(r.clone(), &[s0, s1, s2])
            .draws("6p 6s")
            .rinshan("7p 8p 7s N 5s")
            .kyoku();
        act(&mut k, 0, "ankan:E");
        act(&mut k, 0, "ankan:S");
        act(&mut k, 0, "dahai:8p:tsumogiri");
        act(&mut k, 1, "ankan:W");
        act(&mut k, 1, "ankan:P");
        act(&mut k, 1, "kita");
        let at_kita = k.is_done();
        if !at_kita {
            act(&mut k, 1, "dahai:5s:tsumogiri");
        }
        assert!(k.is_done());
        assert_eq!(last_ryukyoku(&k).reason.as_str(), "suukaikan");
        let t = types(&k);
        let i = t.iter().position(|x| *x == "kita").unwrap();
        let want: &[&str] = if at_kita {
            &["kita", "ryukyoku", "kyoku_end"]
        } else {
            &["kita", "tsumo", "dahai", "ryukyoku", "kyoku_end"]
        };
        assert_eq!(&t[i..], want);
        at_kita
    });
}
