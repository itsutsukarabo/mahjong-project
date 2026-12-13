//! 段 F1-2 の 3 つ目の区切り（2026-12-14）：点数（`points.scoring = han_linear`）とレーキ（`rake.*`）。
//! 手で数えた和了の表（FEVER_RULES_PLAN §5 の F1-2：タンヤオのみ 20 点、タンヤオ＋ドラ 1 で 2 翻、リーチ＋ドラ 1、四暗刻 30・単騎 40、
//! 7m を 9m にしたチャンタ・国士無双）、リーチのみの出和了（役満）、役満にドラを足さない（Q-A17）、包、レーキの区切り（19・20・39・40 点）。

#[path = "common/fever.rs"]
mod fever;

use fever::*;
use mj_core::event::Event;
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{act, auto, choices};
use mj_core::score::{PayCtx, hora_deltas};
use mj_core::tile::{Tile, TileKind, kind_counts};
use mj_core::yaku::{
    Limit, OpenSet, RiichiKind, WinExtra, WinInput, WinResult, Yaku, evaluate_ext,
};

fn kind(s: &str) -> TileKind {
    s.parse::<Tile>().unwrap().kind()
}

/// 和了（和了牌は `hand` に含める）。子（南家）、東場、本場 0
struct Win<'a> {
    rules: &'a Rules,
    hand: &'a str,
    win: &'a str,
    sets: Vec<OpenSet>,
    dora: &'a str,
    riichi: bool,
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
            riichi: false,
            tsumo: false,
        }
    }
    fn dora(mut self, t: &'a str) -> Self {
        self.dora = t;
        self
    }
    fn riichi(mut self) -> Self {
        self.riichi = true;
        self
    }
    fn tsumo(mut self) -> Self {
        self.tsumo = true;
        self
    }
    fn result(&self) -> WinResult {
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
            riichi: if self.riichi {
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
            oya: false,
            bakaze: kind("E"),
            jikaze: kind("S"),
            dora_indicators: &inds,
            ura_indicators: &[],
            aka: 0,
            kita: 0,
        };
        evaluate_ext(&w, &WinExtra::default()).unwrap_or_else(|| panic!("{}", self.hand))
    }
    /// 和了者（席 1）の受け取り：ロンは席 2 から、ツモは 2 人から
    fn points(&self) -> (WinResult, Vec<i32>) {
        let r = self.result();
        let ctx = PayCtx {
            n: 3,
            oya: 0,
            honba: 0,
        };
        let loser = (!self.tsumo).then_some(2);
        let (d, _) = hora_deltas(self.rules, ctx, 1, loser, r.base, None, true);
        (r, d)
    }
}

#[test]
fn hand_counted_points_of_han_linear() {
    let r = fever();
    // (説明, 和了, 和了者の受け取り, 支払い〔ロンは放銃者、ツモは 1 人分〕)
    let shanpon = "2p 2p 2p 4p 5p 6p 2s 3s 4s 6s 6s 8s 8s 8s";
    let no_yaku = "1p 2p 3p 7p 8p 9p 2s 3s 4s W W W 6s 6s";
    let suuankou = "2p 2p 2p 4p 4p 4p 6s 6s 6s 8s 8s 8s W W";
    let cases: Vec<(&str, Win, i32)> = vec![
        // 1 翻は 10 翻に昇格：ロン 10 × 2 ＝ 20 点（FS §3「タンヤオのみ」）
        ("tanyao only ron", Win::new(&r, shanpon, "8s"), 20),
        // ドラも翻に数える：タンヤオ ＋ ドラ 1 ＝ 2 翻（昇格しない）→ 4 点
        ("tanyao + dora 1", Win::new(&r, shanpon, "8s").dora("5p"), 4),
        // リーチ ＋ ドラ 1 は「リーチのみ」でない：2 翻 → 4 点
        (
            "riichi + dora 1",
            Win::new(&r, no_yaku, "6s").riichi().dora("1s"),
            4,
        ),
        // リーチのみの出和了は役満：40 × 2 ＝ 80 点
        ("riichi only ron", Win::new(&r, no_yaku, "6s").riichi(), 80),
        // リーチのみのツモは リーチ ＋ 門前清自摸和 の 2 翻：1 人 2 点
        (
            "riichi only tsumo",
            Win::new(&r, no_yaku, "6s").riichi().tsumo(),
            2,
        ),
        // 四暗刻（単騎でない）は 30 翻：ツモ 1 人 30 点
        ("suuankou tsumo", Win::new(&r, suuankou, "8s").tsumo(), 30),
        // 四暗刻単騎は 40 翻：ロン 80 点
        ("suuankou tanki ron", Win::new(&r, suuankou, "W"), 80),
        // 7m を 9m と読んだ混全帯么九（門前 4 翻）：ロン 8 点
        (
            "chanta with 7m as 9m",
            Win::new(&r, "7m 7m 7m 1p 2p 3p 1s 2s 3s 7s 8s 9s E E", "E"),
            8,
        ),
        // 7m を 9m と読んだ国士無双：ロン 80 点
        (
            "kokushi with 7m as 9m",
            Win::new(&r, "1m 7m 1p 9p 1s 9s E S W N P F C C", "C"),
            80,
        ),
        // 役満にドラを足さない（Q-A17）：大三元 ＋ ドラ 3 も 40 翻
        (
            "daisangen + dora 3",
            Win::new(&r, "P P P F F F C C C 2p 3p 4p 6s 6s", "6s").dora("C"),
            80,
        ),
    ];
    for (what, w, pay) in cases {
        let (res, d) = w.points();
        if w.tsumo {
            assert_eq!(d, vec![-pay, 2 * pay, -pay], "{what} {res:?}");
        } else {
            assert_eq!(d, vec![0, pay, -pay], "{what} {res:?}");
        }
        // 牌譜の欄：符は 0、区分は役満か none
        assert_eq!(res.fu, 0, "{what}");
        let want = if res.yakuman > 0 {
            Limit::Yakuman
        } else {
            Limit::None
        };
        assert_eq!(res.limit, want, "{what}");
    }
}

#[test]
fn riichi_only_ron_and_promotion_follow_the_keys() {
    let no_yaku = "1p 2p 3p 7p 8p 9p 2s 3s 4s W W W 6s 6s";
    let on = fever();
    let (res, _) = Win::new(&on, no_yaku, "6s").riichi().points();
    assert_eq!(
        res.yaku.iter().map(|y| y.yaku).collect::<Vec<_>>(),
        [Yaku::RiichiOnly]
    );
    // キーなし：リーチのみは 1 翻のまま（昇格もしない、FS §3）→ 2 点
    let off = fever_with("[yaku]\nriichi_only_ron_yakuman = false");
    let (res, d) = Win::new(&off, no_yaku, "6s").riichi().points();
    assert_eq!((res.han, d[1]), (1, 2));
    // 昇格なし（0）：タンヤオのみは 1 翻 → 2 点。昇格 13 → 26 点
    let shanpon = "2p 2p 2p 4p 5p 6p 2s 3s 4s 6s 6s 8s 8s 8s";
    for (v, pay) in [(0, 2), (13, 26)] {
        let rr = fever_with(&format!("[points]\none_han_promote_to = {v}"));
        assert_eq!(Win::new(&rr, shanpon, "8s").points().1[1], pay, "{v}");
    }
    // 1 翻あたりの点・役満の翻のキー：ロン 3 点・ツモ 2 点、役満 50・四暗刻 20
    let rr = fever_with(
        "[points]\nron_per_han = 3\ntsumo_each_per_han = 2\n[yakuman]\nhan_value = 50\nsuuankou_han = 20",
    );
    let suuankou = "2p 2p 2p 4p 4p 4p 6s 6s 6s 8s 8s 8s W W";
    assert_eq!(Win::new(&rr, shanpon, "8s").points().1[1], 30);
    // ツモは タンヤオ ＋ 門前清自摸和 の 2 翻（昇格しない）：1 人 2 × 2 ＝ 4 点
    assert_eq!(Win::new(&rr, shanpon, "8s").tsumo().points().1[0], -4);
    assert_eq!(Win::new(&rr, suuankou, "8s").tsumo().points().1[0], -40);
    assert_eq!(Win::new(&rr, suuankou, "W").points().1[1], 150);
}

#[test]
fn pao_under_han_linear() {
    // 大三元の包（ロン折半・ツモ全額、FS §3）：ロン 80 点を包の人（席 0）と放銃者（席 2）が 40 点ずつ、ツモは包の人が 80 点
    let r = fever_with("[yakuman]\npao_ron_split = true");
    let w = Win::new(&r, "P P P F F F C C C 2p 3p 4p 6s 6s", "6s");
    let res = w.result();
    let ctx = PayCtx {
        n: 3,
        oya: 0,
        honba: 0,
    };
    let (ron, pts) = hora_deltas(&r, ctx, 1, Some(2), res.base, Some((0, res.base)), true);
    assert_eq!((ron, pts), (vec![-40, 80, -40], 80));
    let (tsumo, pts) = hora_deltas(&r, ctx, 1, None, res.base, Some((0, res.base)), true);
    assert_eq!((tsumo, pts), (vec![-80, 80, 0], 80));
}

#[test]
fn rake_brackets() {
    // FS §5：収入 1〜19 点は 1 点、20〜29 は 2、30〜39 は 3、40 以上は 4。収入がなければ払わない
    let r = fever().rake;
    for (income, want) in [
        (-30, 0),
        (0, 0),
        (1, 1),
        (19, 1),
        (20, 2),
        (29, 2),
        (39, 3),
        (40, 4),
        (200, 4),
    ] {
        assert_eq!(r.of_income(income), want, "{income}");
    }
    // 数のキー：最低 2・単位 5・上限 6
    let custom = fever_with("[rake]\nmin = 2\nunit = 5\nmax = 6").rake;
    for (income, want) in [(1, 2), (12, 2), (15, 3), (20, 4), (100, 6)] {
        assert_eq!(custom.of_income(income), want, "{income}");
    }
    // レーキなし（天鳳三麻）はいつも 0
    let none = presets::tenhou_sanma().rake;
    assert_eq!(none.of_income(80), 0);
}

#[test]
fn engine_win_pays_rake_and_writes_han_linear_fields() {
    // 局の中のツモ和了：赤 7m 2・虹 7m 1・門前清自摸和 ＝ 4 翻（7m の刻子、東の単騎）→ 2 人から 4 点ずつ、収入 8 点 → レーキ 1 点
    let mut k = Setup::new(
        fever(),
        ["7mr 7mr 7mR 1p 2p 3p 4p 5p 6p 2s 3s 4s E", J1, J2],
    )
    .draws("N 9s 9s E")
    .kyoku();
    act(&mut k, 0, "dahai:N:tsumogiri");
    while !choices(&k, 0).iter().any(|a| a == "tsumo") {
        auto(&mut k);
    }
    act(&mut k, 0, "tsumo");
    let h = hora(&k).clone();
    assert_eq!((h.fu, h.limit), (0, Limit::None));
    let each = i32::from(h.han);
    assert_eq!(h.deltas, vec![2 * each, -each, -each]);
    let end = k
        .events()
        .iter()
        .find_map(|e| match e {
            Event::KyokuEnd(e) => Some(e.clone()),
            _ => None,
        })
        .unwrap();
    let rake = fever().rake.of_income(2 * each);
    assert_eq!(end.rake, Some(vec![rake, 0, 0]));
    // 持ち点はレーキの後。合計の式：持ち点 ＋ 供託 ＋ レーキ ＝ 始めの合計
    assert_eq!(
        end.scores,
        vec![35000 + 2 * each - rake, 35000 - each, 35000 - each]
    );
    assert_eq!(end.scores.iter().sum::<i32>() + rake, 3 * 35000);
}

#[test]
fn tenhou_has_no_rake_and_fu_han_points() {
    // 天鳳三麻：kyoku_end にレーキはなく、点数は今の方式（子のロン 1 翻 30 符 ＝ 1000 点）
    let t = presets::tenhou_sanma();
    let (res, d) = Win::new(&t, "2p 2p 2p 4p 5p 6p 2s 3s 4s 6s 6s 8s 8s 8s", "8s").points();
    assert_eq!((res.han, res.fu), (1, 40));
    assert_eq!(d, vec![0, 1300, -1300]);
    assert_eq!(t.rake.of_income(1300), 0);
}
