//! シャンテン数（`ShantenCalc::for_rules`）と和了の形（`agari::Forms`）が食い違わないこと（FEVER_RULES_PLAN §18）。
//! フィーバーの無作為の手で、和了形 ⇔ −1、聴牌 ⇔ 0、1 枚引いて 1 枚切ると聴牌にできる ⇔ 1 以下、聴牌の有効牌 ＝ 待ち。
//! ふだんは 1/30 の数で回す。全部（30 万組）：`MJ_FULL=1 cargo test --release -p mj-core --test f12_shanten`（約 30 秒）。
//! 天鳳三麻・雀魂三麻・テスト用四麻では、今の数え方（`ShantenCalc::new`・`agari::waits`）と同じ。

use mj_core::agari::{self, Forms};
use mj_core::game::{TableState, ranks};
use mj_core::kyoku::{GOOD_WAIT_REMAINING, SeatExt, SeatView, TableView};
use mj_core::rules::{RakeMode, RedFives, Rules, presets};
use mj_core::score::{PayCtx, hora_deltas};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{KindCounts, NUM_KINDS, Tile, TileKind, kind_counts};
use mj_core::wall::{kind_in_use, tile_multiset};
use mj_core::yaku::{RiichiKind, WinExtra, WinInput, WinResult, evaluate_ext};
use rand_chacha::ChaCha8Rng;
use rand_core::{RngCore, SeedableRng};

/// 手の数（`MJ_FULL` があれば全部、なければ 1/30）
fn full(n: u32) -> u32 {
    if std::env::var_os("MJ_FULL").is_some() {
        n
    } else {
        n / 30
    }
}

/// 山にある枚数（フィ萬・バ萬は 2 枚ずつ）
fn caps(rules: &Rules) -> KindCounts {
    kind_counts(&tile_multiset(&rules.tiles))
}

fn counts(s: &str) -> KindCounts {
    let tiles: Vec<Tile> = s.split_whitespace().map(|t| t.parse().unwrap()).collect();
    kind_counts(&tiles)
}

/// `n` 枚の手。半分は無作為、半分は面子・対子・么九牌で組んでから 0〜3 枚を入れ替えたもの（聴牌・和了を多めに出す）
fn hand(rng: &mut ChaCha8Rng, cap: &KindCounts, n: u8) -> KindCounts {
    let kinds: Vec<usize> = (0..NUM_KINDS).filter(|&k| cap[k] > 0).collect();
    let mut below = |n: usize| (rng.next_u32() as usize) % n;
    let mut c = [0u8; NUM_KINDS];
    let total = |c: &KindCounts| c.iter().sum::<u8>();
    let style = below(6);
    while total(&c) < n && style < 3 {
        let k = kinds[below(kinds.len())];
        let room = n - total(&c);
        let add: &[usize] = match (style, below(3)) {
            (0, _) => &[0, 0],
            (1, _) if TileKind::new(k as u8).unwrap().is_terminal_or_honor() || k == 6 => &[0],
            (1, _) => continue,
            (_, 0) => &[0, 0, 0],
            (_, _) if room == 2 => &[0, 0],
            _ if k < 27 && k % 9 <= 6 => &[0, 1, 2],
            _ => &[0, 0, 0],
        };
        let add = &add[..add.len().min(usize::from(room))];
        let mut d = c;
        for a in add {
            d[k + a] += 1;
        }
        // 国士無双の形（style 1）は同じ牌を重ねない（7m は 2 枚まで、雀頭は 1 組）
        let dup = d.iter().filter(|&&x| x >= 2).count();
        if (0..NUM_KINDS).all(|i| d[i] <= cap[i]) && (style != 1 || dup <= 1) {
            c = d;
        }
    }
    let swap = if style < 3 { below(4) } else { 0 };
    for _ in 0..swap {
        let held: Vec<usize> = (0..NUM_KINDS).filter(|&k| c[k] > 0).collect();
        c[held[below(held.len())]] -= 1;
    }
    while total(&c) < n {
        let k = kinds[below(kinds.len())];
        if c[k] < cap[k] {
            c[k] += 1;
        }
    }
    c
}

#[test]
fn fever_shanten_agrees_with_the_winning_shapes() {
    let rules = presets::fever_sanma();
    let (calc, f, cap) = (
        ShantenCalc::for_rules(&rules),
        Forms::of(&rules),
        caps(&rules),
    );
    let mut rng = ChaCha8Rng::seed_from_u64(18);
    // 和了・聴牌・待ちのある聴牌・1 シャンテン・七対子の和了・国士無双の和了
    let mut seen = [0u32; 6];
    for i in 0..full(300_000) {
        // 副露 0（3 回に 2 回）〜3
        let melds = if i % 3 < 2 { 0 } else { (i / 3 % 3 + 1) as u8 };
        let closed = melds == 0;
        let n = 13 - 3 * melds;
        let w = hand(&mut rng, &cap, n + 1);
        let win = f.is_agari(&w, closed);
        assert_eq!(calc.shanten(&w, melds) == -1, win, "{w:?} {melds}");
        assert_eq!(
            calc.shanten_standard(&w, melds) == -1,
            f.is_standard_agari(&w),
            "{w:?} {melds}"
        );
        seen[0] += u32::from(win);
        seen[4] += u32::from(closed && f.is_chiitoi(&w));
        seen[5] += u32::from(closed && f.is_kokushi(&w));

        let h = hand(&mut rng, &cap, n);
        let s = calc.shanten(&h, melds);
        let tenpai = f.is_tenpai(&h, closed);
        assert_eq!(s == 0, tenpai, "{h:?} {melds}: {s}");
        assert_eq!(calc.waits(&h, closed), f.waits(&h, closed));
        seen[1] += u32::from(tenpai);
        if tenpai {
            let up = calc
                .improving_kinds(&h, melds)
                .iter()
                .fold(0u64, |m, k| m | 1 << k.index());
            assert_eq!(up, f.waits(&h, closed), "{h:?} {melds}");
            seen[2] += u32::from(up != 0);
        } else if i % 10 == 0 {
            // 1 枚引いて 1 枚切ると聴牌（どの種類も 4 枚まで。使う牌だけ）
            let one = (0..NUM_KINDS).any(|k| {
                let usable = kind_in_use(rules.tiles.manzu, TileKind::new(k as u8).unwrap());
                usable && h[k] < 4 && {
                    let mut d = h;
                    d[k] += 1;
                    (0..NUM_KINDS).any(|x| {
                        d[x] > 0 && {
                            d[x] -= 1;
                            let t = f.is_tenpai(&d, closed);
                            d[x] += 1;
                            t
                        }
                    })
                }
            });
            assert_eq!(s == 1, one, "{h:?} {melds}: {s}");
            seen[3] += u32::from(one);
        }
    }
    eprintln!("win, tenpai, with waits, 1-shanten, chiitoi, kokushi: {seen:?}");
    assert!(seen.iter().all(|&n| n > full(600)), "{seen:?}");
}

#[test]
fn fever_hands_counted_by_hand() {
    let rules = presets::fever_sanma();
    let (new, old) = (
        ShantenCalc::for_rules(&rules),
        ShantenCalc::new(rules.tiles.manzu),
    );
    let s = |h: &str| (new.shanten(&counts(h), 0), old.shanten(&counts(h), 0));
    // 7m を 9m と読む国士無双の聴牌（前の数え方は 9m がないと数える）
    assert_eq!(s("1m 7m 1p 9p 1s 9s E S W N P F C"), (0, 1));
    // フィ萬の対子は雀頭にならない（面子 3 つと雀頭だけなので、聴牌まで 2 枚）
    assert_eq!(s("1p 2p 3p 4p 5p 6p 4s 5s 6s E E Fm Fm"), (2, 0));
    // 1m の刻子は面子にならない（面子 2 つと対子 2 つ）
    assert_eq!(s("1m 1m 1m 4p 5p 6p 4s 5s 6s E E S S"), (3, 0));
    // 同じ牌 4 枚を 2 組に数える七対子
    assert_eq!(s("2p 2p 2p 2p 5s 5s 8s 8s E E W W C"), (0, 2));
}

#[test]
fn other_rules_count_as_before() {
    for rules in [
        presets::tenhou_sanma(),
        presets::mjsoul_sanma(),
        presets::test_yonma(),
    ] {
        let (new, old, cap) = (
            ShantenCalc::for_rules(&rules),
            ShantenCalc::new(rules.tiles.manzu),
            caps(&rules),
        );
        let mut rng = ChaCha8Rng::seed_from_u64(5);
        for i in 0..full(60_000) {
            let melds = (i % 4) as u8;
            let h = hand(&mut rng, &cap, 13 - 3 * melds);
            assert_eq!(new.shanten(&h, melds), old.shanten(&h, melds));
            assert_eq!(new.waits(&h, melds == 0), agari::waits(&h, melds == 0));
            if i % 10 == 0 {
                assert_eq!(
                    new.improving_kinds(&h, melds),
                    old.improving_kinds(&h, melds)
                );
            }
        }
    }
}

fn view(hand: KindCounts) -> SeatView {
    let east = "E".parse::<Tile>().unwrap().kind();
    SeatView {
        hand,
        sets: Vec::new(),
        closed: true,
        seen: hand,
        copies: mj_core::wall::kind_copies(&presets::fever_sanma().tiles),
        shape_frozen: mj_core::wall::shape_counts_frozen(&presets::fever_sanma()),
        dora_indicators: Vec::new(),
        bakaze: east,
        jikaze: east,
        oya: true,
        aka: 0,
        kita: 0,
        riichi_genbutsu: Vec::new(),
        ext: SeatExt::default(),
    }
}

/// 席の見え方（`kyoku/analysis.rs`）の待ちも、ルールの和了の形で数える
#[test]
fn the_seat_view_waits_follow_the_winning_shapes() {
    let rules = presets::fever_sanma();
    // フィ萬は待ちにも雀頭にもならない（前の数え方はシャンポンの聴牌）
    let fi = view(counts("1p 2p 3p 4p 5p 6p 4s 5s 6s E E Fm Fm"));
    assert_eq!(fi.wait_info(&rules), None);
    // 7m を 9m と読む国士無双の 13 面待ち（待ちの牌は 13 種、見えない枚数は 13 × 3）
    let k = view(counts("1m 7m 1p 9p 1s 9s E S W N P F C"));
    let w = k.wait_info(&rules).expect("tenpai");
    assert_eq!((w.kinds, w.remaining, w.dama_remaining), (13, 39, 39));

    // 良い形の聴牌になる牌の枚数：待ちを `Forms` で数えた素直な形と同じ
    let (calc, f, cap) = (
        ShantenCalc::for_rules(&rules),
        Forms::of(&rules),
        caps(&rules),
    );
    let mut rng = ChaCha8Rng::seed_from_u64(404);
    let (mut seen, mut differs) = (0, 0);
    while seen < full(3_000) {
        let h = hand(&mut rng, &cap, 13);
        if calc.shanten(&h, 0) != 1 {
            continue;
        }
        seen += 1;
        let v = view(h);
        // フィーバー三麻は広い卓なので、`good_shape_count` は種類ごとの牌の枚数で数える（凍結は天鳳三麻・雀魂三麻だけ。オーナー 2026-12-21）
        assert!(!v.shape_frozen);
        let unseen = v.unseen();
        let by = |waits: &dyn Fn(&KindCounts) -> u64| -> u8 {
            (0..NUM_KINDS)
                .filter(|&k| unseen[k] > 0 && h[k] < 4)
                .filter(|&k| {
                    let mut d = h;
                    d[k] += 1;
                    (0..NUM_KINDS).filter(|&x| d[x] > 0).any(|x| {
                        let mut e = d;
                        e[x] -= 1;
                        let left: u8 = agari::mask_kinds(waits(&e))
                            .map(|w| unseen[w.index()] - u8::from(w.index() == k))
                            .sum();
                        left >= GOOD_WAIT_REMAINING
                    })
                })
                .map(|k| unseen[k])
                .sum()
        };
        let want = by(&|e| f.waits(e, true));
        assert_eq!(v.good_shape_count(&calc, &h), want, "{h:?}");
        differs += u32::from(want != by(&|e| agari::waits(e, true)));
    }
    assert!(differs > full(150), "{differs}");
}

// ---------------------------------------------------------------- 点差の条件と「役があるか」（`kyoku/outlook.rs`）

/// フィーバーから、赤 5・赤 7・虹 7 の印とレーキを除いたルール。待ちと翻の数え方だけを見るテストで使う
/// （印は `marks_are_in_the_outlook` と `f15_outlook_points.rs`、レーキも `f15_outlook_points.rs` が見る）
fn unmarked() -> Rules {
    let mut r = presets::fever_sanma();
    let none = || RedFives { m: 0, p: 0, s: 0 };
    r.tiles.red_fives = none();
    r.tiles.red_sevens = none();
    r.tiles.rainbow_sevens = none();
    r.rake.mode = RakeMode::None;
    r
}

fn counts_kinds(s: &str) -> Vec<TileKind> {
    s.split_whitespace()
        .map(|t| t.parse::<Tile>().unwrap().kind())
        .collect()
}

/// 席 1（南家、3 位）から見た卓。持ち点 60・−50・20
fn table(rules: &Rules) -> TableView {
    TableView {
        start: TableState::start(rules),
        scores: vec![60, -50, 20],
        kyotaku: 0,
        seat: 1,
    }
}

fn south(hand: KindCounts) -> SeatView {
    SeatView {
        jikaze: "S".parse::<Tile>().unwrap().kind(),
        oya: false,
        ..view(hand)
    }
}

/// 点差の条件 40 欄：[道][ダマ・立直][上がる・下がる・終わる・順位・上との差]
type Fields = [[[f32; 5]; 2]; 4];

fn outlook(v: &SeatView, rules: &Rules) -> Option<Fields> {
    v.win_outlook(rules, &table(rules), &v.hand, false)
        .map(|o| o.map(|way| way.map(|x| x.to_vec())))
}

fn assert_fields(name: &str, got: &Fields, want: &Fields) {
    for (way, cols) in want.iter().enumerate() {
        for (col, vals) in cols.iter().enumerate() {
            for (i, x) in vals.iter().enumerate() {
                let g = got[way][col][i];
                assert!(
                    (g - x).abs() < 1e-5,
                    "{name}: way {way} riichi {col} field {i}: got {g}, want {x}"
                );
            }
        }
    }
}

/// 手で数えた 40 欄。点は、ロンが翻 × 2、ツモが 2 人から翻ずつ、1 翻は 10 翻、役満は 40 翻。差は 10000 で割る
#[test]
fn outlook_fields_by_hand() {
    let rules = unmarked();
    let f = |up: f32, rank: f32, gap: f32| [up, 0.0, 1.0, rank, gap / 10000.0];
    let none = [[0.0; 5]; 2];

    // 7m を 9m と読む国士無双の 13 面待ち：どの牌でも役満。ツモ [20, 30, −20]、西家から [60, 30, −60]、東家から [−20, 30, 20]
    let v = south(counts("1m 7m 1p 9p 1s 9s E S W N P F C"));
    let want = [
        [f(1.0, 1.0, 0.0); 2],
        [f(1.0, 2.0, 30.0); 2],
        [f(1.0, 1.0, 0.0); 2],
        none,
    ];
    assert_fields("kokushi", &outlook(&v, &rules).expect("tenpai"), &want);
    assert!(v.has_yaku_now(&rules, &v.hand));

    // 引くと 4 枚使いになる七対子（1p 待ち）：七対子 2 ＋ 4 枚使い 4 ＝ 6 翻、ツモ・立直は 1 翻ずつ足す
    let v = south(counts("1p 1p 1p 3p 3p 5s 5s 8s 8s E E C C"));
    let want = [
        [f(0.0, 3.0, 49.0), f(0.0, 3.0, 46.0)],
        [f(0.0, 3.0, 46.0), f(0.0, 3.0, 42.0)],
        [f(0.0, 3.0, 58.0), f(0.0, 3.0, 56.0)],
        none,
    ];
    assert_fields("quad", &outlook(&v, &rules).expect("tenpai"), &want);
    assert!(v.has_yaku_now(&rules, &v.hand));
    // もう 4 枚使っている七対子（中の単騎）も同じ点
    let v = south(counts("1p 1p 1p 1p 3p 3p 5s 5s 8s 8s E E C"));
    assert_fields("quad held", &outlook(&v, &rules).expect("tenpai"), &want);

    // 7m と東のシャンポン、ドラ 9p。7m は 9m と読むと混全帯么九 4 翻 ＋ ドラ 1、東なら場風も付いて 6 翻。
    // （ドラがないと、7m のまま読んだ東だけの 1 翻が 10 翻になって、そちらが高い）。
    // 重みは本物の 7m の見えない枚数（1 枚捨てられていて 1 枚）と東の 2 枚
    let mut v = south(counts("7m 7m 1p 2p 3p 7p 8p 9p 1s 2s 3s E E"));
    v.seen[6] += 1;
    v.dora_indicators = counts_kinds("8p");
    let third = |a: f32, b: f32| f(0.0, 3.0, (a + 2.0 * b) / 3.0);
    let want = [
        [third(52.0, 49.0), third(49.0, 46.0)],
        [third(50.0, 46.0), third(46.0, 42.0)],
        [third(60.0, 58.0), third(58.0, 56.0)],
        none,
    ];
    assert_fields("7m as 9m", &outlook(&v, &rules).expect("tenpai"), &want);

    // 役のない待ち（8s）と 1 翻の待ち（中）：ダマの 8s は和了しない、立直の 8s のロンはリーチのみの役満
    let v = south(counts("1p 2p 3p 4p 5p 6p 2s 3s 4s 8s 8s C C"));
    let half = |up: f32, ends: f32, rank: f32, gap: f32| [up, 0.0, ends, rank, gap / 10000.0];
    let want = [
        [half(0.0, 1.0, 3.0, 52.0), half(0.0, 1.0, 3.0, 62.5)],
        [half(0.0, 0.5, 3.0, 50.0), half(0.5, 1.0, 2.5, 46.0)],
        [half(0.0, 0.5, 3.0, 60.0), half(0.5, 1.0, 2.0, 33.0)],
        none,
    ];
    assert_fields("yakuless", &outlook(&v, &rules).expect("tenpai"), &want);

    // 使えない牌（フィ萬・バ萬）・国士無双だけの 1m の入った形は聴牌でない（前の数え方では、どれも聴牌だった）
    for hand in [
        "1p 2p 3p 4p 5p 6p 4s 5s 6s E E Fm Fm",
        "1p 2p 3p 4p 5p 6p 4s 5s 6s E E 1m 1m",
        "1p 2p 3p 4p 5p 6p 4s 5s 6s E E Bm 7m",
        "1p 2p 3p 4p 5p 6p 4s 5s 6s E E E 1m",
    ] {
        let v = south(counts(hand));
        assert_ne!(agari::waits(&v.hand, true), 0, "{hand}");
        assert_eq!(outlook(&v, &rules), None, "{hand}");
        let yakuhai = v.hand[27] >= 3;
        assert_eq!(v.has_yaku_now(&rules, &v.hand), yakuhai, "{hand}");
    }
}

fn win(
    rules: &Rules,
    v: &SeatView,
    w: usize,
    tsumo: bool,
    riichi: bool,
    x: &WinExtra,
) -> Option<WinResult> {
    let mut h = v.hand;
    h[w] += 1;
    let input = WinInput {
        rules,
        hand: h,
        win_tile: TileKind::new(w as u8).unwrap(),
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
        oya: false,
        bakaze: v.bakaze,
        jikaze: v.jikaze,
        dora_indicators: &v.dora_indicators,
        ura_indicators: &[],
        aka: 0,
        kita: 0,
    };
    evaluate_ext(&input, x)
}

/// 無作為の手で、待ちを「1 枚足すと `Forms` の和了形になる、使う牌」で数えた素直な計算と、40 欄・「役があるか」が同じ
#[test]
fn outlook_matches_the_winning_shapes_on_random_hands() {
    let rules = unmarked();
    let (f, cap, t) = (Forms::of(&rules), caps(&rules), table(&rules));
    let mut rng = ChaCha8Rng::seed_from_u64(486);
    let (mut tenpai, mut differs) = (0u32, 0u32);
    for _ in 0..full(150_000) {
        let v = south(hand(&mut rng, &cap, 13));
        let waits: Vec<usize> = (0..NUM_KINDS)
            .filter(|&k| cap[k] > 0 && v.hand[k] < 4)
            .filter(|&k| {
                let mut h = v.hand;
                h[k] += 1;
                f.is_agari(&h, true)
            })
            .collect();
        let trip = [27, 28, 31, 32, 33].iter().any(|&k| v.hand[k] >= 3);
        let x = WinExtra::default();
        let yaku = trip
            || waits
                .iter()
                .any(|&w| win(&rules, &v, w, false, false, &x).is_some());
        assert_eq!(v.has_yaku_now(&rules, &v.hand), yaku, "{:?}", v.hand);
        let got = outlook(&v, &rules);
        assert_eq!(got.is_some(), !waits.is_empty(), "{:?}", v.hand);
        let mask = waits.iter().fold(0u64, |m, w| m | 1 << w);
        differs += u32::from(mask != agari::waits(&v.hand, true));
        let Some(got) = got else { continue };
        tenpai += 1;
        let mut want: Fields = Default::default();
        for (way, loser) in [(0, None), (1, Some(2u8)), (2, Some(0))] {
            for riichi in [false, true] {
                let mut sum = [0f32; 5];
                let mut n = 0f32;
                for &w in &waits {
                    let c = f32::from(cap[w] - v.hand[w]);
                    let r = win(&rules, &v, w, loser.is_none(), riichi, &x);
                    let mut scores = t.scores.clone();
                    if let Some(r) = &r {
                        let ctx = PayCtx {
                            n: 3,
                            oya: 0,
                            honba: 0,
                        };
                        let (d, _) = hora_deltas(&rules, ctx, 1, loser, r.base, None, true);
                        scores.iter_mut().zip(&d).for_each(|(s, x)| *s += x);
                    }
                    let rk = ranks(&scores);
                    let above = (0..3).find(|&p| rk[p] + 1 == rk[1]);
                    let gap = above.map_or(0, |p| scores[p] - scores[1]);
                    let one = |b: bool| f32::from(u8::from(b));
                    let vals = [
                        one(rk[1] < 3),
                        0.0,
                        one(r.is_some()),
                        f32::from(rk[1]),
                        gap as f32 / 10000.0,
                    ];
                    sum.iter_mut().zip(vals).for_each(|(s, x)| *s += c * x);
                    n += c;
                }
                if n > 0.0 {
                    want[way][usize::from(riichi)] = sum.map(|s| s / n);
                }
            }
        }
        assert_fields(&format!("{:?}", v.hand), &got, &want);
    }
    eprintln!("tenpai {tenpai}, waits differ from the plain shapes {differs}");
    assert!(
        tenpai > full(5_000) && differs > full(1_000),
        "{tenpai} {differs}"
    );
}

/// 赤 7・虹 7 と、和了牌の印が点に入っている（FEVER_RULES_PLAN §18.3 のずれを F1-5b の区切り 2 で直した）
#[test]
fn marks_are_in_the_outlook() {
    let mut rules = presets::fever_sanma();
    rules.rake.mode = RakeMode::None;
    // （手、ロンの牌、印を落としたときの翻、印の枚数、本当の翻）。7 は 1 枚 1 翻。
    // 中だけの手は 7p の印で 2 翻だが、印を落とすと 1 翻に見えて 10 翻に上がる
    for (hand, w, seen, marks, real) in [
        ("1p 1p 1p 3p 3p 7s 7s 8s 8s E E C C", "1p", 6, 2, 8),
        ("1p 2p 3p 6p 7p 8p 1s 2s 3s 9s 9s C C", "C", 10, 1, 2),
    ] {
        let v = south(counts(hand));
        let x = WinExtra {
            red_sevens: marks,
            ..WinExtra::default()
        };
        let w = counts_kinds(w)[0].index();
        let han = |x: &WinExtra| win(&rules, &v, w, false, false, x).unwrap().base;
        assert_eq!((han(&WinExtra::default()), han(&x)), (seen, real), "{hand}");
        let kind = TileKind::new(w as u8).unwrap();
        let t = table(&rules);
        let got = v.win_now(&rules, &t, &v.hand, kind, Some(2), false, false);
        assert_eq!(i64::from(got.expect("yaku").gain), real * 2, "{hand}");
    }
}
