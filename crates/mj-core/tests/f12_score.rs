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
use mj_core::tile::{Tile, TileKind, Variant, kind_counts};
use mj_core::wall::tile_multiset;
use mj_core::yaku::{
    Limit, OpenSet, RiichiKind, WinExtra, WinInput, WinResult, Yaku, evaluate_ext,
};

fn kind(s: &str) -> TileKind {
    s.parse::<Tile>().unwrap().kind()
}

/// 和了（和了牌は `hand` に含める）。子（南家。`oya()` なら親の東家）、東場、本場 0
struct Win<'a> {
    rules: &'a Rules,
    hand: &'a str,
    win: &'a str,
    sets: Vec<OpenSet>,
    dora: &'a str,
    riichi: bool,
    double: bool,
    oya: bool,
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
            double: false,
            oya: false,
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
    /// ダブル立直（第 1 巡の立直）
    fn double_riichi(mut self) -> Self {
        self.riichi = true;
        self.double = true;
        self
    }
    /// 和了者が親（自風は東）
    fn oya(mut self) -> Self {
        self.oya = true;
        self
    }
    fn tsumo(mut self) -> Self {
        self.tsumo = true;
        self
    }
    /// 手の牌は、印（赤 `r`・虹 `R`）まで書いたとおりの牌。そのルールの牌の集合にない牌（フィーバーのふつうの 5p・5s・7）を書いたら止まる。
    /// 赤 5（ドラ）・赤 7・虹 7 は書いた印から数える（オーナー 2026-12-15：フィーバーの 5p・5s は 4 枚とも赤 5）
    fn result(&self) -> WinResult {
        let tiles: Vec<Tile> = self
            .hand
            .split_whitespace()
            .map(|t| t.parse().unwrap())
            .collect();
        let mut pool = tile_multiset(&self.rules.tiles);
        for t in &tiles {
            let i = pool
                .iter()
                .position(|x| x == t)
                .unwrap_or_else(|| panic!("{t} is not in the tile set ({})", self.hand));
            pool.remove(i);
        }
        let sevens = |v: Variant| {
            tiles
                .iter()
                .filter(|t| t.variant() == v && t.kind().num() == Some(7))
                .count() as u8
        };
        let extra = WinExtra {
            red_sevens: sevens(Variant::Red),
            rainbow_sevens: sevens(Variant::Rainbow),
            ..WinExtra::default()
        };
        let inds: Vec<TileKind> = self.dora.split_whitespace().map(kind).collect();
        let w = WinInput {
            rules: self.rules,
            hand: kind_counts(&tiles),
            win_tile: kind(self.win),
            sets: &self.sets,
            tsumo: self.tsumo,
            riichi: if self.double {
                RiichiKind::Double
            } else if self.riichi {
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
            oya: self.oya,
            bakaze: kind("E"),
            jikaze: kind(if self.oya { "E" } else { "S" }),
            dora_indicators: &inds,
            ura_indicators: &[],
            aka: tiles.iter().filter(|t| t.is_red()).count() as u8,
            kita: 0,
        };
        evaluate_ext(&w, &extra).unwrap_or_else(|| panic!("{}", self.hand))
    }
    /// 和了者（席 1）の受け取り：ロンは席 2 から、ツモは 2 人から
    fn points(&self) -> (WinResult, Vec<i32>) {
        let r = self.result();
        let ctx = PayCtx {
            n: 3,
            oya: if self.oya { 1 } else { 0 },
            honba: 0,
        };
        let loser = (!self.tsumo).then_some(2);
        let (d, _) = hora_deltas(self.rules, ctx, 1, loser, r.base, None, true);
        (r, d)
    }
}

#[test]
fn suuankou_tanki_follows_its_key() {
    // 2026-12-19（オーナーの決定、元の文「4 アンコのみ 30」）：`yakuman.suuankou_han_tanki = true` なら単騎も 30 翻。
    // ほかの役満と重なれば 40 翻（フィーバーは複合なしで、点の大きい方の 1 つ）。false（足す前の動作）なら単騎は 40 翻
    let on = fever_with("[yakuman]\nsuuankou_han_tanki = true");
    let off = fever();
    let suuankou = "2p 2p 2p 4p 4p 4p 6s 6s 6s 8s 8s 8s W W";
    // 四暗刻単騎 ＋ 字一色
    let tsuuiisou = "E E E S S S W W W F F F C C";
    for (what, rules, hand, win, tsumo, pay) in [
        ("tanki ron, key on", &on, suuankou, "W", false, 60),
        ("tanki tsumo, key on", &on, suuankou, "W", true, 30),
        ("not tanki, key on", &on, suuankou, "8s", true, 30),
        ("tanki + tsuuiisou, key on", &on, tsuuiisou, "C", false, 80),
        ("tanki ron, key off", &off, suuankou, "W", false, 80),
        (
            "tanki + tsuuiisou, key off",
            &off,
            tsuuiisou,
            "C",
            false,
            80,
        ),
    ] {
        let w = Win::new(rules, hand, win);
        let w = if tsumo { w.tsumo() } else { w };
        let (res, d) = w.points();
        assert_eq!(res.limit, Limit::Yakuman, "{what} {res:?}");
        if tsumo {
            assert_eq!(d, vec![-pay, 2 * pay, -pay], "{what} {res:?}");
        } else {
            assert_eq!(d, vec![0, pay, -pay], "{what} {res:?}");
        }
    }
    // `fu_han`（天鳳三麻）では使わない：キーを入れても点は同じ
    let t = presets::tenhou_sanma();
    let tk = presets::with(&t, "[yakuman]\nsuuankou_han_tanki = true");
    assert_eq!(
        Win::new(&t, suuankou, "W").points().1,
        Win::new(&tk, suuankou, "W").points().1
    );
}

#[test]
fn hand_counted_points_of_han_linear() {
    let r = fever();
    // (説明, 和了, 和了者の受け取り, 支払い〔ロンは放銃者、ツモは 1 人分〕)
    // フィーバーの牌では 5p・5s は全部赤 5、7 は全部赤 7 か虹 7（どれも 1 翻のドラ）。5・7 を使わない手と、使う手を分けて数える
    let tanyao = "2p 2p 2p 3p 3p 3p 2s 3s 4s 6s 6s 8s 8s 8s";
    let shanpon = "2p 2p 2p 4p 5pr 6p 2s 3s 4s 6s 6s 8s 8s 8s";
    let no_yaku = "1p 2p 3p 1s 2s 3s 2s 3s 4s W W W 6s 6s";
    let suuankou = "2p 2p 2p 4p 4p 4p 6s 6s 6s 8s 8s 8s W W";
    let cases: Vec<(&str, Win, i32)> = vec![
        // 1 翻は 10 翻に昇格：ロン 10 × 2 ＝ 20 点（FS §3「タンヤオのみ」。8s のシャンポンのロンなので 888s は明刻、暗刻 2 つ）
        ("tanyao only ron", Win::new(&r, tanyao, "8s"), 20),
        // ドラも翻に数える：タンヤオ ＋ ドラ 1（表示 3s → 4s が 1 枚）＝ 2 翻（昇格しない）→ 4 点
        ("tanyao + dora 1", Win::new(&r, tanyao, "8s").dora("3s"), 4),
        // 赤 5 もドラ：タンヤオ ＋ 赤 5p 1 ＝ 2 翻（昇格しない）→ 4 点（赤 5 がなければ 20 点の手）
        ("tanyao + red five", Win::new(&r, shanpon, "8s"), 4),
        // タンヤオ ＋ 赤 5p 1 ＋ ドラ 1（表示 5p → 6p が 1 枚。表示牌は種類で見る）＝ 3 翻 → 6 点
        (
            "tanyao + red five + dora 1",
            Win::new(&r, shanpon, "8s").dora("5p"),
            6,
        ),
        // リーチ ＋ ドラ 1（表示 2p → 3p が 1 枚）は「リーチのみ」でない：2 翻 → 4 点
        (
            "riichi + dora 1",
            Win::new(&r, no_yaku, "6s").riichi().dora("2p"),
            4,
        ),
        // リーチ ＋ 赤 5 も「リーチのみ」でない：5s を 1 枚入れた手（2s 3s 4s → 3s 4s 5sr）は 2 翻 → 4 点
        (
            "riichi + red five",
            Win::new(&r, "1p 2p 3p 1s 2s 3s 3s 4s 5sr W W W 6s 6s", "6s").riichi(),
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
        // 7m を 9m と読んだ混全帯么九（門前 4 翻）＋ 赤 7m 2・虹 7m 1・赤 7s 1 のドラ 4（読み替えても 7 のドラは数える、Q-A16）＝ 8 翻：ロン 16 点
        (
            "chanta with 7m as 9m",
            Win::new(&r, "7mr 7mr 7mn 1p 2p 3p 1s 2s 3s 7sr 8s 9s E E", "E"),
            16,
        ),
        // 7m を 9m と読んだ国士無双（役満にドラは足さない、Q-A17）：ロン 80 点
        (
            "kokushi with 7m as 9m",
            Win::new(&r, "1m 7mr 1p 9p 1s 9s E S W N P F C C", "C"),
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
    let no_yaku = "1p 2p 3p 1s 2s 3s 2s 3s 4s W W W 6s 6s";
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
    // 昇格なし（0）：タンヤオのみは 1 翻 → 2 点。昇格 13 → 26 点。タンヤオ ＋ 赤 5 の 2 翻はどの値でも昇格しない（4 点）
    let shanpon = "2p 2p 2p 3p 3p 3p 2s 3s 4s 6s 6s 8s 8s 8s";
    let red = "2p 2p 2p 4p 5pr 6p 2s 3s 4s 6s 6s 8s 8s 8s";
    for (v, pay) in [(0, 2), (13, 26)] {
        let rr = fever_with(&format!("[points]\none_han_promote_to = {v}"));
        assert_eq!(Win::new(&rr, shanpon, "8s").points().1[1], pay, "{v}");
        assert_eq!(Win::new(&rr, red, "8s").points().1[1], 4, "{v}");
    }
    // 1 翻あたりの点・役満の翻のキー：ロン 3 点・ツモ 2 点、役満 50・四暗刻 20
    let rr = fever_with(
        "[points]\nron_per_han = 3\ntsumo_each_per_han = 2\n[yakuman]\nhan_value = 50\nsuuankou_han = 20",
    );
    let suuankou = "2p 2p 2p 4p 4p 4p 6s 6s 6s 8s 8s 8s W W";
    assert_eq!(Win::new(&rr, shanpon, "8s").points().1[1], 30);
    // ツモは 888s も暗刻になり、タンヤオ 1 ＋ 門前清自摸和 1 ＋ 三暗刻 2（222p・333p・888s）＝ 4 翻（昇格しない）：1 人 4 × 2 ＝ 8 点
    assert_eq!(Win::new(&rr, shanpon, "8s").tsumo().points().1[0], -8);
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
    // 局の中のツモ和了：赤 7m 2・虹 7m 1・赤 5p 1（フィーバーの 5p は全部赤）・門前清自摸和 ＝ 5 翻（7m の刻子、東の単騎）→ 2 人から 5 点ずつ、
    // 収入 10 点 → レーキ 1 点
    let mut k = Setup::new(
        fever(),
        ["7mr 7mr 7mn 1p 2p 3p 4p 5p 6p 2s 3s 4s E", J1, J2],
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
    assert_eq!(each, 5);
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
    // 持ち点はレーキの後。合計の式：持ち点 ＋ 供託 ＋ レーキ ＝ 始めの合計。
    // フィーバーの持ち点は 0 から（`points.starting = 0`、§14.8 の 2）：受け取り 2 × 5 − レーキ 1 ＝ 9、払い −5・−5
    assert_eq!(end.scores, vec![2 * each - rake, -each, -each]);
    assert_eq!(end.scores.iter().sum::<i32>() + rake, 0);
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

/// フィーバーの 5p・5s は 4 枚とも赤 5（1 枚 1 翻のドラ。オーナー 2026-12-15、RULES_SOURCE_FEVER §2）。バ萬（Bm の枠）は抜きドラで、赤 5 ではない
#[test]
fn fever_fives_are_all_red_and_red_fives_are_validated() {
    let r = fever();
    let set = tile_multiset(&r.tiles);
    for k in ["5p", "5s"] {
        let kind = kind(k);
        let of: Vec<&Tile> = set.iter().filter(|t| t.kind() == kind).collect();
        assert_eq!(of.len(), 4, "{k}");
        assert!(of.iter().all(|t| t.is_red()), "{k}: {of:?}");
    }
    // バ萬：2 枚とも赤 5 でない
    let ba: Vec<&Tile> = set.iter().filter(|t| t.kind() == kind("Bm")).collect();
    assert_eq!(ba.len(), 2);
    assert!(ba.iter().all(|t| t.to_string() == "Bm" && !t.is_red()));
    // 赤 5 の上限は 4 枚。5 枚は断る（前は牌の集合を作る所で黙って 4 枚に切っていた）
    let try_ = |o: &str| {
        let mut t = mj_core::rules::rules_to_table(&r);
        mj_core::rules::merge(&mut t, &o.parse().unwrap());
        mj_core::rules::rules_from_table(t)
    };
    assert!(try_("[tiles]\nred_fives = { m = 0, p = 4, s = 4 }").is_ok());
    for o in [
        "[tiles]\nred_fives = { m = 0, p = 5, s = 4 }",
        "[tiles]\nred_fives = { m = 0, p = 4, s = 5 }",
    ] {
        let e = format!("{:?}", try_(o).unwrap_err());
        assert!(e.contains("must be <= 4"), "{o}: {e}");
    }
    let e = format!(
        "{:?}",
        try_("[tiles]\nred_fives = { m = 1, p = 4, s = 4 }").unwrap_err()
    );
    assert!(
        e.contains("tiles.red_fives.m must be 0 with ones_sevens_fi_ba"),
        "{e}"
    );
}

/// 役満は複合しない（`yakuman.composite = false`、FS §3「ダブル役満以上は採用しない（上限 40）」、FEVER_RULES_PLAN §14.8 の 6）。
/// 四暗刻だけで役満の手は 30 翻、四暗刻とほかの役満が重なれば 40 翻（「通常の四暗刻のみ例外として 30」、オーナー 2026-12-15 の (a)）。
/// 役満を 1 つだけ残すとき、倍数が同じなら翻の大きい方（40）を残す
#[test]
fn yakuman_do_not_add_up_and_suuankou_with_another_is_40() {
    let r = fever();
    assert!(!r.yakuman.composite);
    let one = |hand: &str, win: &str| {
        let w = Win::new(&r, hand, win).tsumo().result();
        (w.yaku.iter().map(|y| y.yaku).collect::<Vec<_>>(), w.base)
    };
    // 四暗刻だけ（8s・W のシャンポンの 8s をツモ）：30 翻
    let suuankou = "2p 2p 2p 4p 4p 4p 6s 6s 6s 8s 8s 8s W W";
    assert_eq!(one(suuankou, "8s"), (vec![Yaku::Suuankou], 30));
    // 四暗刻単騎（W の単騎をツモ）：四暗刻（30）でない役満なので 40 翻
    assert_eq!(one(suuankou, "W"), (vec![Yaku::SuuankouTanki], 40));
    // 四暗刻 ＋ 字一色（F・C のシャンポンの F をツモ。小三元は役満でない）：字一色だけを残して 40 翻
    let honors = "E E E S S S P P P F F F C C";
    assert_eq!(one(honors, "F"), (vec![Yaku::Tsuuiisou], 40));
    // 四暗刻 ＋ 大三元（4p・2p のシャンポンの 2p をツモ）：大三元だけを残して 40 翻
    let sangen = "P P P F F F C C C 2p 2p 2p 4p 4p";
    assert_eq!(one(sangen, "2p"), (vec![Yaku::Daisangen], 40));
    // ほかのルール（天鳳三麻、`composite = true`）は今までどおり重なる：役満 2 つ ＝ 基本点 16000
    let t = presets::tenhou_sanma();
    for (hand, win, other) in [
        (honors, "F", Yaku::Tsuuiisou),
        (sangen, "2p", Yaku::Daisangen),
    ] {
        let w = Win::new(&t, hand, win).tsumo().result();
        let mut y: Vec<_> = w.yaku.iter().map(|y| y.yaku).collect();
        y.sort();
        let mut want = vec![Yaku::Suuankou, other];
        want.sort();
        assert_eq!((y, w.yakuman, w.base), (want, 2, 16000), "{hand}");
    }
}

/// 数え役満なし（`points.kazoe_yakuman = false`、§14.8 の 5）。`han_linear` は 13 翻以上でも翻の数のまま数え、
/// 牌譜の `limit` は `none`（`yaku.rs` の `finish` は `han_linear` で数え役満を見る前に返す）。`kazoe_yakuman = true` でも同じ（実測）
#[test]
fn thirteen_han_is_counted_as_han_with_or_without_kazoe() {
    // 1p〜9p の一気通貫 ＋ 2p 3p 4p ＋ 9p の雀頭、2p 3p に 4p のロン（両面）、立直、ドラ表示 3p（4p 2 枚）：
    // 清一色 6 ＋ 一気通貫 2 ＋ 平和 1 ＋ 立直 1 ＋ ドラ 2 ＋ 赤 5（5pr）1 ＋ 赤 7（7pr）1 ＝ 14 翻 → ロン 14 × 2 ＝ 28 点
    let hand = "1p 2p 3p 4p 5pr 6p 7pr 8p 9p 2p 3p 4p 9p 9p";
    for kazoe in [false, true] {
        let r = fever_with(&format!("[points]\nkazoe_yakuman = {kazoe}"));
        let (w, d) = Win::new(&r, hand, "4p").riichi().dora("3p").points();
        assert_eq!(
            (w.han, w.base, w.limit, w.yakuman, w.kazoe),
            (14, 14, Limit::None, 0, false),
            "kazoe_yakuman = {kazoe}"
        );
        assert_eq!(d[1], 28, "kazoe_yakuman = {kazoe}");
    }
    assert!(!fever().points.kazoe_yakuman);
}

/// 北は共通の役牌（`kita.north_as_meld = "yakuhai"`、FS §2、§14.8 の 4）。フィーバーの抜きドラは 1m・Fm・Bm で、北は抜かない字牌。
/// 南家の北の暗刻 ＋ 8s のシャンポンのロン：役牌（北）1 翻だけ → 10 翻に昇格 → 20 点。オタ風（天鳳三麻の値）なら役がない
#[test]
fn north_triplet_is_yakuhai_for_every_seat() {
    let hand = "N N N 2p 3p 4p 2s 3s 4s 6s 6s 8s 8s 8s";
    let (w, d) = Win::new(&fever(), hand, "8s").points();
    assert_eq!(
        w.yaku.iter().map(|y| y.yaku).collect::<Vec<_>>(),
        vec![Yaku::YakuhaiNorth]
    );
    assert_eq!((w.han, d[1]), (1, 20));
}

/// 親の東は連風牌で 2 翻（場風 1 ＋ 自風 1）。1 翻の昇格（`points.one_han_promote_to`）は 1 翻の和了だけなので、昇格しない
/// （Q-A21 の A、オーナー 2026-12-14。FEVER_RULES_PLAN §12.1d）。点の親の差はない（`han_linear`）。子の南家なら東は場風の 1 翻で、昇格する
#[test]
fn double_east_of_the_dealer_is_two_han_and_not_promoted() {
    let r = fever();
    let hand = "E E E 2p 3p 4p 2s 3s 4s 6s 6s 8s 8s 8s";
    let (w, d) = Win::new(&r, hand, "8s").oya().points();
    let mut y: Vec<_> = w.yaku.iter().map(|y| (y.yaku, y.han)).collect();
    y.sort_by_key(|x| x.0 as u8);
    assert_eq!(y, vec![(Yaku::YakuhaiBakaze, 1), (Yaku::YakuhaiJikaze, 1)]);
    assert_eq!((w.han, d[1]), (2, 4), "2 翻 × ロン 2 点、昇格なし");
    // 同じ手の子（南家）：場風の東 1 翻だけ → 10 翻に昇格 → 20 点
    let (w, d) = Win::new(&r, hand, "8s").points();
    assert_eq!(
        w.yaku.iter().map(|y| y.yaku).collect::<Vec<_>>(),
        vec![Yaku::YakuhaiBakaze]
    );
    assert_eq!((w.han, d[1]), (1, 20));
}

/// ダブル立直だけの出和了は「リーチのみ」（`yaku.riichi_only_ron_yakuman`）ではなく、ダブル立直の 2 翻のまま（Q-A22 の A、
/// オーナー 2026-12-14。FEVER_RULES_PLAN §12.1d）。2 翻なので 1 翻の昇格もしない
#[test]
fn double_riichi_only_ron_stays_two_han() {
    let r = fever();
    assert!(r.yaku.riichi_only_ron_yakuman);
    let no_yaku = "1p 2p 3p 1s 2s 3s 2s 3s 4s W W W 6s 6s";
    let (w, d) = Win::new(&r, no_yaku, "6s").double_riichi().points();
    assert_eq!(
        w.yaku.iter().map(|y| (y.yaku, y.han)).collect::<Vec<_>>(),
        vec![(Yaku::DoubleRiichi, 2)]
    );
    assert_eq!((w.han, d[1]), (2, 4), "2 翻 × ロン 2 点");
    // ふつうの立直だけなら「リーチのみ」（`riichi_only_ron_and_promotion_follow_the_keys`）
    let (w, _) = Win::new(&r, no_yaku, "6s").riichi().points();
    assert_eq!(
        w.yaku.iter().map(|y| y.yaku).collect::<Vec<_>>(),
        [Yaku::RiichiOnly]
    );
}

/// 本場 ≠ 0 から始めても（`KyokuSetup::new` の `honba`）、フィーバーの値（`points.honba_ron = 0`・`honba_tsumo_each = 0`）では
/// 本場の点が出ない（Q-A20 の C、オーナー 2026-12-14。FEVER_RULES_PLAN §12.1d）。本場の値を入れたルールなら同じ局で点が増えるので、
/// 本場が点の計算まで届いていることも確かめる
#[test]
fn honba_at_the_start_gives_no_points_under_fever_values() {
    // 親（席 0）：北の暗刻（全員の役牌）＋ 東の単騎。ロンは席 1 の東、ツモは 2 巡目の東
    let hand = "N N N 2p 3p 4p 2s 3s 4s 6s 6s 6s E";
    let ron = |rules: Rules, honba: u32| -> Vec<i32> {
        let mut k = Setup::new(rules, [hand, J1, J2])
            .draws("8p E")
            .honba(honba)
            .kyoku();
        act(&mut k, 0, "dahai:8p:tsumogiri");
        act(&mut k, 1, "dahai:E:tsumogiri");
        act(&mut k, 0, "ron");
        hora(&k).deltas.clone()
    };
    let tsumo = |rules: Rules, honba: u32| -> Vec<i32> {
        let mut k = Setup::new(rules, [hand, J1, J2])
            .draws("8p 8p 8p E")
            .honba(honba)
            .kyoku();
        act(&mut k, 0, "dahai:8p:tsumogiri");
        act(&mut k, 1, "dahai:8p:tsumogiri");
        act(&mut k, 2, "dahai:8p:tsumogiri");
        act(&mut k, 0, "tsumo");
        hora(&k).deltas.clone()
    };
    let f = fever();
    assert_eq!((f.points.honba_ron, f.points.honba_tsumo_each), (0, 0));
    let (r0, t0) = (ron(f.clone(), 0), tsumo(f.clone(), 0));
    assert_eq!(r0, vec![20, -20, 0], "北 1 翻 → 10 翻に昇格、ロン 20 点");
    for honba in [1, 3, 7] {
        assert_eq!(ron(f.clone(), honba), r0, "ロン、本場 {honba}");
        assert_eq!(tsumo(f.clone(), honba), t0, "ツモ、本場 {honba}");
    }
    let with = fever_with("[points]\nhonba_ron = 1\nhonba_tsumo_each = 1");
    assert_eq!(
        ron(with.clone(), 3)[0],
        r0[0] + 3,
        "本場の値を入れたルールのロン"
    );
    assert!(tsumo(with, 3)[0] > t0[0], "本場の値を入れたルールのツモ");
}
