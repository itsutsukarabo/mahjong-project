//! 段 F1-2 の 2 つ目の区切り（2026-12-14）：役の判定。
//! 7m を 9m と読む手の役（読み方は 1 枚ごとに全部試して点数の最も高いもの、Q-A7）、ドラは読み替える前の牌で数える（Q-A16）、
//! 4 枚使いの七対子（`yaku.chiitoi_quads`、Q-B3）、足した役満（`yaku.extra_yakuman`、FS §3・Q-B7・Q-B8・Q-A19）、
//! 混全帯么九・純全帯么九・混老頭の翻（`yaku.han.*`、Q-B1）、赤 7・虹 7 の翻（`dora.red_seven_han`・`rainbow_seven_han`）。

#[path = "common/fever.rs"]
mod fever;

use fever::*;
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{act, auto, choices};
use mj_core::tile::{Tile, TileKind, kind_counts};
use mj_core::yaku::{
    OpenKind, OpenSet, RiichiKind, WinExtra, WinInput, WinResult, Yaku, evaluate_ext,
};

fn kind(s: &str) -> TileKind {
    s.parse::<Tile>().unwrap().kind()
}

/// 門前・副露の和了（和了牌は `hand` に含める）。ロン、立直なし、東場の南家、ドラ表示は `dora`
struct Win<'a> {
    rules: &'a Rules,
    hand: &'a str,
    win: &'a str,
    sets: Vec<OpenSet>,
    dora: &'a str,
    extra: WinExtra,
    tsumo: bool,
}

impl<'a> Win<'a> {
    fn new(rules: &'a Rules, hand: &'a str, win: &'a str) -> Self {
        Win {
            rules,
            hand,
            win,
            sets: Vec::new(),
            dora: "",
            extra: WinExtra::default(),
            tsumo: false,
        }
    }
    fn pon(mut self, t: &str) -> Self {
        self.sets.push(OpenSet {
            kind: OpenKind::Pon,
            tile: kind(t),
        });
        self
    }
    fn dora(mut self, t: &'a str) -> Self {
        self.dora = t;
        self
    }
    fn sevens(mut self, red: u8, rainbow: u8) -> Self {
        self.extra.red_sevens = red;
        self.extra.rainbow_sevens = rainbow;
        self
    }
    fn eval(&self) -> Option<WinResult> {
        let tiles: Vec<Tile> = self
            .hand
            .split_whitespace()
            .map(|t| t.parse().unwrap())
            .collect();
        let inds: Vec<TileKind> = self.dora.split_whitespace().map(kind).collect();
        let w = WinInput {
            rules: self.rules,
            hand: kind_counts(&tiles),
            win_tile: kind(self.win),
            sets: &self.sets,
            tsumo: self.tsumo,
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
            dora_indicators: &inds,
            ura_indicators: &[],
            aka: 0,
            kita: 0,
        };
        evaluate_ext(&w, &self.extra)
    }
}

fn han(r: &WinResult, y: Yaku) -> u8 {
    r.yaku.iter().filter(|i| i.yaku == y).map(|i| i.han).sum()
}

fn has(r: &WinResult, y: Yaku) -> bool {
    r.yaku.iter().any(|i| i.yaku == y)
}

fn yakuman(r: &WinResult) -> Vec<Yaku> {
    r.yaku
        .iter()
        .filter(|i| i.yakuman > 0)
        .map(|i| i.yaku)
        .collect()
}

#[test]
fn seven_read_as_nine_counts_the_same_dora() {
    // Q-A16：7m は読み替えてもドラの数え方が同じ。ドラ表示 1m（ドラ 7m）なら表示のドラ ＋ 赤 7・虹 7 の 1 翻ずつ
    let r = fever();
    // 7m の刻子を 9m と読むと混全帯么九（門前 4 翻、Q-B1）
    let chanta = Win::new(&r, "7m 7m 7m 1p 2p 3p 1s 2s 3s 7s 8s 9s E E", "E")
        .dora("1m")
        .sevens(2, 1)
        .eval()
        .unwrap();
    assert_eq!(han(&chanta, Yaku::Chanta), 4);
    // 7m のままの読み方（断么九の手）：同じドラの数
    let tanyao = Win::new(&r, "7m 7m 7m 2p 3p 4p 2s 3s 4s 4p 5p 6p 5s 5s", "5s")
        .dora("1m")
        .sevens(2, 1)
        .eval()
        .unwrap();
    assert!(has(&tanyao, Yaku::Tanyao));
    for res in [&chanta, &tanyao] {
        assert_eq!(han(res, Yaku::Dora), 3, "{res:?}");
        assert_eq!(han(res, Yaku::RedSeven), 2, "{res:?}");
        assert_eq!(han(res, Yaku::RainbowSeven), 1, "{res:?}");
    }
    // 9m と読んだ雀頭のドラも同じ（7m 2 枚 → ドラ 2）
    let pair = Win::new(&r, "1p 2p 3p 1s 2s 3s 7s 8s 9s E E E 7m 7m", "7m")
        .dora("1m")
        .eval()
        .unwrap();
    assert_eq!(han(&pair, Yaku::Chanta), 4);
    assert_eq!(han(&pair, Yaku::Dora), 2);
}

#[test]
fn red_and_rainbow_seven_han_follow_the_keys() {
    let hand = "7m 7m 7m 2p 3p 4p 2s 3s 4s 4p 5p 6p 5s 5s";
    let r = fever();
    let on = Win::new(&r, hand, "5s").sevens(2, 1).eval().unwrap();
    assert_eq!(
        (han(&on, Yaku::RedSeven), han(&on, Yaku::RainbowSeven)),
        (2, 1)
    );
    let r0 = fever_with("[dora]\nred_seven_han = 0\nrainbow_seven_han = 0");
    let off = Win::new(&r0, hand, "5s").sevens(2, 1).eval().unwrap();
    assert!(!has(&off, Yaku::RedSeven) && !has(&off, Yaku::RainbowSeven));
    let r2 = fever_with("[dora]\nred_seven_han = 2\nrainbow_seven_han = 3");
    let two = Win::new(&r2, hand, "5s").sevens(2, 1).eval().unwrap();
    assert_eq!(
        (han(&two, Yaku::RedSeven), han(&two, Yaku::RainbowSeven)),
        (4, 3)
    );
    assert_eq!(on.han + 2 + 2, two.han);
}

#[test]
fn red_and_rainbow_sevens_reach_the_win_from_the_engine() {
    // 局の中の和了：手の赤 7m 2 枚・虹 7m 1 枚がそのまま翻になる（7m の刻子、東の単騎をツモ）
    let mut k = Setup::new(
        fever(),
        ["7mr 7mr 7mn 1p 2p 3p 4p 5p 6p 2s 3s 4s E", J1, J2],
    )
    .draws("N 9s 9s E")
    .kyoku();
    // 第 1 ツモの和了は天和（役満）になるので、1 巡回してからツモる
    act(&mut k, 0, "dahai:N:tsumogiri");
    while !choices(&k, 0).iter().any(|a| a == "tsumo") {
        auto(&mut k);
    }
    act(&mut k, 0, "tsumo");
    assert!(yaku_of(&k).contains(&Yaku::MenzenTsumo));
    assert_eq!(han_of(&k, Yaku::RedSeven), 2);
    assert_eq!(han_of(&k, Yaku::RainbowSeven), 1);
}

#[test]
fn kokushi_wins_with_7m_as_9m_and_1m_only_there() {
    let r = fever();
    for (hand, win) in [
        ("1m 7m 1p 9p 1s 9s E S W N P F C C", "C"),
        ("1m 1m 7m 1p 9p 1s 9s E S W N P F C", "1m"),
        ("1m 7m 7m 1p 9p 1s 9s E S W N P F C", "7m"),
    ] {
        let res = Win::new(&r, hand, win).eval().unwrap();
        let ym = yakuman(&res);
        assert!(
            ym.contains(&Yaku::Kokushi) || ym.contains(&Yaku::Kokushi13),
            "{hand}"
        );
    }
    // 1m の刻子・フィ萬・バ萬を使った一般形は和了でない
    for (hand, win) in [
        ("1m 1m 1m 1p 2p 3p 4p 5p 6p 2s 3s 4s E E", "E"),
        ("Fm Fm 1p 2p 3p 4p 5p 6p 2s 3s 4s E E E", "E"),
        ("Bm Bm Bm 1p 2p 3p 4p 5p 6p 2s 3s 4s E E", "E"),
    ] {
        assert!(Win::new(&r, hand, win).eval().is_none(), "{hand}");
    }
}

#[test]
fn chiitoi_with_quads_adds_han_per_quad() {
    // Q-B3：七対子 2 翻 ＋ 4 枚使いの種類ごとに 4 翻
    let r = fever();
    let one = Win::new(&r, "1p 1p 1p 1p 3p 3p 5s 5s E E S S W W", "W")
        .eval()
        .unwrap();
    assert_eq!(han(&one, Yaku::Chiitoitsu), 2);
    assert_eq!(han(&one, Yaku::ChiitoiQuads), 4);
    let two = Win::new(&r, "1p 1p 1p 1p 3p 3p 3p 3p 5s 5s E E S S", "S")
        .eval()
        .unwrap();
    assert_eq!(han(&two, Yaku::ChiitoiQuads), 8);
    // 7m×4：7m・9m の 2 つの対子と読むより、4 枚使い（＋4 翻）が高いのでそちらを選ぶ（Q-A7 の自由記述）
    let sevens = Win::new(&r, "7m 7m 7m 7m 2p 2p 4p 4p 5s 5s 6s 6s 8s 8s", "8s")
        .eval()
        .unwrap();
    assert_eq!(han(&sevens, Yaku::ChiitoiQuads), 4);
    // キーが 0 なら 4 枚使いは七対子にならない。7m×4 は 2 つの対子と読めるので七対子（2 翻）
    let r0 = fever_with("[yaku]\nchiitoi_quads = 0\nextra_yakuman = []");
    assert!(
        Win::new(&r0, "1p 1p 1p 1p 3p 3p 5s 5s E E S S W W", "W")
            .eval()
            .is_none()
    );
    let split = Win::new(&r0, "7m 7m 7m 7m 2p 2p 4p 4p 5s 5s 6s 6s 8s 8s", "8s")
        .eval()
        .unwrap();
    assert_eq!(han(&split, Yaku::Chiitoitsu), 2);
    assert!(!has(&split, Yaku::ChiitoiQuads) && !has(&split, Yaku::Tanyao));
    // 天鳳三麻は今のまま（4 枚使いは七対子でない）
    let t = presets::tenhou_sanma();
    assert!(
        Win::new(&t, "1p 1p 1p 1p 3p 3p 5s 5s E E S S W W", "W")
            .eval()
            .is_none()
    );
}

#[test]
fn extra_yakuman_follow_the_key() {
    let all = fever();
    let none = fever_with("[yaku]\nextra_yakuman = []");
    // (役満, 手, 和了牌, ポン)
    let cases: [(Yaku, &str, &str, &[&str]); 6] = [
        (
            Yaku::ChiitoiThreeQuads,
            "1p 1p 1p 1p 3p 3p 3p 3p 5s 5s 5s 5s E E",
            "E",
            &[],
        ),
        (
            Yaku::SevensDoukou,
            "7m 7m 7m 7p 7p 7p 7s 7s 7s 1p 2p 3p E E",
            "E",
            &[],
        ),
        // ポンの 7p でもよい（Q-B8）
        (
            Yaku::SevensDoukou,
            "7m 7m 7m 7s 7s 7s 1p 2p 3p E E",
            "E",
            &["7p"],
        ),
        (
            Yaku::Daisharin,
            "1p 1p 2p 2p 3p 3p 4p 4p 5p 5p 6p 6p 8p 8p",
            "8p",
            &[],
        ),
        // 萬子のホンイツ：鳴いていてもよい（Q-A19）。萬子は 7m だけ（9m と読んでも萬子）
        (Yaku::ManzuHonitsu, "F F", "F", &["7m", "E", "S", "P"]),
        (
            Yaku::ManzuHonitsu,
            "7m 7m 7m 7m E E S S W W P P F F",
            "F",
            &[],
        ),
    ];
    for (y, hand, win, pons) in cases {
        let mut a = Win::new(&all, hand, win);
        let mut n = Win::new(&none, hand, win);
        for p in pons {
            a = a.pon(p);
            n = n.pon(p);
        }
        let ra = a.eval().unwrap_or_else(|| panic!("{hand}"));
        assert!(yakuman(&ra).contains(&y), "{y:?} {hand} {ra:?}");
        let rn = n.eval().unwrap_or_else(|| panic!("{hand}"));
        assert!(!yakuman(&rn).contains(&y), "{y:?} {hand} {rn:?}");
    }
    // 萬子のホンイツにならない手：字一色（Q-B7）、1m を使う手（1m は国士無双だけ）、7m の刻子＋筒子
    for (hand, win) in [
        ("E E E S S S W W W P P P F F", "F"),
        ("1m 1m 1m 7m 7m 7m E E E S S S P P", "P"),
        ("7m 7m 7m 1p 2p 3p E E E S S S P P", "P"),
    ] {
        if let Some(r) = Win::new(&all, hand, win).eval() {
            assert!(!yakuman(&r).contains(&Yaku::ManzuHonitsu), "{hand}");
        }
    }
    // 大車輪は門前の七対子だけ：鳴いた筒子の清一色はならない
    let open = Win::new(&all, "2p 2p 3p 3p 4p 4p 5p 5p 6p 6p 8p", "8p").pon("1p");
    let r = open.eval();
    assert!(r.is_none_or(|r| !yakuman(&r).contains(&Yaku::Daisharin)));
}

#[test]
fn chanta_junchan_honroutou_han_follow_the_keys() {
    // Q-B1 の読み 1：門前・副露とも今の 2 倍（混全帯么九 4・2、純全帯么九 6・4、混老頭 4）。7m を 9m と読んで作る
    let r = fever();
    let closed = Win::new(&r, "7m 7m 7m 1p 2p 3p 1s 2s 3s 7s 8s 9s E E", "E")
        .eval()
        .unwrap();
    assert_eq!(han(&closed, Yaku::Chanta), 4);
    let open = Win::new(&r, "1p 2p 3p 1s 2s 3s 7s 8s 9s E E", "E")
        .pon("7m")
        .eval()
        .unwrap();
    assert_eq!(han(&open, Yaku::Chanta), 2);
    let junchan = Win::new(&r, "1p 2p 3p 7s 8s 9s 1s 1s 1s 9p 9p 9p 7m 7m", "7m")
        .eval()
        .unwrap();
    assert_eq!(han(&junchan, Yaku::Junchan), 6);
    let junchan_open = Win::new(&r, "1p 2p 3p 7s 8s 9s 1s 1s 1s 7m 7m", "7m")
        .pon("9p")
        .eval()
        .unwrap();
    assert_eq!(han(&junchan_open, Yaku::Junchan), 4);
    // 四暗刻にならないよう南はポン
    let honroutou = Win::new(&r, "1p 1p 1p 9s 9s 9s E E E 7m 7m", "7m")
        .pon("S")
        .eval()
        .unwrap();
    assert_eq!(han(&honroutou, Yaku::Honroutou), 4);
    // 天鳳三麻は今の翻（2・1、3・2、2）
    let t = presets::tenhou_sanma();
    let c = Win::new(&t, "9m 9m 9m 1p 2p 3p 1s 2s 3s 7s 8s 9s E E", "E")
        .eval()
        .unwrap();
    assert_eq!(han(&c, Yaku::Chanta), 2);
    let c = Win::new(&t, "1p 2p 3p 1s 2s 3s 7s 8s 9s E E", "E")
        .pon("9m")
        .eval()
        .unwrap();
    assert_eq!(han(&c, Yaku::Chanta), 1);
    let h = Win::new(&t, "1p 1p 1p 9s 9s 9s E E E 9m 9m", "9m")
        .pon("S")
        .eval()
        .unwrap();
    assert_eq!(han(&h, Yaku::Honroutou), 2);
}

#[test]
fn the_engine_wins_kokushi_with_7m_as_9m() {
    // 局の中：7m を 9m と読む国士無双の 13 面待ちが、手の待ち（局の Forms）に入り、ツモで和了できる
    let mut k = Setup::new(fever(), ["1m 7mr 1p 9p 1s 9s E S W N P F C", J1, J2])
        .draws("8p 2p 2p C")
        .kyoku();
    act(&mut k, 0, "dahai:8p:tsumogiri");
    while !choices(&k, 0).iter().any(|a| a == "tsumo") {
        auto(&mut k);
    }
    act(&mut k, 0, "tsumo");
    let y = yaku_of(&k);
    assert!(
        y.contains(&Yaku::Kokushi13) || y.contains(&Yaku::Kokushi),
        "{y:?}"
    );
}

/// 牌の種類だけで決まる役満（字一色・清老頭・緑一色）は、4 枚使いの七対子の形でも認める（オーナー 2026-12-21、FEVER_RULES_PLAN §27.4）。
/// 面子の形で決まる役満（四暗刻など）は、今までどおり七対子の形では認めない
#[test]
fn chiitoi_with_quads_can_be_ryuuiisou_or_chinroutou() {
    let f = fever();
    // 緑一色：22 33 44 6666 88s 發發
    let g = Win::new(&f, "2s 2s 3s 3s 4s 4s 6s 6s 6s 6s 8s 8s F F", "F")
        .eval()
        .unwrap();
    assert_eq!(yakuman(&g), vec![Yaku::Ryuuiisou], "{:?}", g.yaku);
    // 清老頭：7m の 4 枚を 9m と読む（1p1p 9p9p 1s1s1s1s 9s9s 7m7m7m7m）
    let c = Win::new(&f, "1p 1p 9p 9p 1s 1s 1s 1s 9s 9s 7m 7m 7m 7m", "9s")
        .eval()
        .unwrap();
    assert_eq!(yakuman(&c), vec![Yaku::Chinroutou], "{:?}", c.yaku);
    // 7m の対子を 9m と読む清老頭（1p1p1p1p 9p9p9p9p 1s1s 9s9s 7m7m）
    let c2 = Win::new(&f, "1p 1p 1p 1p 9p 9p 9p 9p 1s 1s 9s 9s 7m 7m", "7m")
        .eval()
        .unwrap();
    assert_eq!(yakuman(&c2), vec![Yaku::Chinroutou], "{:?}", c2.yaku);
    // 4 枚使いの七対子のないルールでは、同じ手は和了の形でない（緑一色も生まれない）
    let r0 = fever_with("[yaku]\nchiitoi_quads = 0\nextra_yakuman = []");
    assert!(
        Win::new(&r0, "2s 2s 3s 3s 4s 4s 6s 6s 6s 6s 8s 8s F F", "F")
            .eval()
            .is_none(),
        "4 枚使いの七対子のないルールでは和了の形でない"
    );
}
