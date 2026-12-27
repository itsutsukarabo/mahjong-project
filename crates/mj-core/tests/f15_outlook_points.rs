//! 見積もりの点（`SeatView` の `wait_info`・`win_now`・`win_outlook`）を、フィーバー三麻でもエンジンと同じにする（F1-5b の区切り 2、
//! FEVER_RULES_PLAN §20.6・§21.2・§21.8）：点の式・印の枚数・北の役牌・抜いた牌・レーキ。
//!
//! 局の数はふだん少なめ。全部：`MJ_FULL=1 cargo test --release -p mj-core --test f15_outlook_points`

use mj_core::action::Action;
use mj_core::agari::{Forms, mask_kinds};
use mj_core::event::Event;
use mj_core::game::{Game, TableState, WallSource, ranks};
use mj_core::kyoku::{
    FeverSeen, Kyoku, MeldKind, PonYakuLook, SeatExt, SeatView, TableView, WaitInfo,
};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::score::{PayCtx, hora_deltas, points_after_rake, rake_owed, ron_points};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{KindCounts, NUM_KINDS, Tile, TileKind, Variant, kind_counts};
use mj_core::yaku::{OpenKind, OpenSet, RiichiKind, WinExtra, WinInput, Yaku, evaluate_ext};
use rand_chacha::ChaCha8Rng;
use rand_core::{RngCore, SeedableRng};

fn full(n: u64) -> u64 {
    if std::env::var_os("MJ_FULL").is_some() {
        n
    } else {
        n / 30
    }
}

const SEVENS: [&str; 3] = ["7m", "7p", "7s"];

fn kind(s: &str) -> TileKind {
    s.parse::<Tile>().unwrap().kind()
}

// ---------------------------------------------------------------- 点の式

/// 天鳳三麻・雀魂三麻：全部の翻・符・親子で、直す前の式（基本点 × 4・親 6 を 100 点単位に切り上げ）と同じ。
/// 4 翻以下は点数表の値とも比べる
#[test]
fn ron_points_of_the_current_rules_do_not_change() {
    let before = |base: i64, oya: bool| {
        let x = base * if oya { 6 } else { 4 };
        (x + 99) / 100 * 100
    };
    for rules in [presets::tenhou_sanma(), presets::mjsoul_sanma()] {
        let mut n = 0;
        for oya in [false, true] {
            for fu in [20i64, 25, 30, 40, 50, 60, 70, 80, 90, 100, 110] {
                for han in 1..=13u32 {
                    let base = match han {
                        13.. => 8000,
                        11.. => 6000,
                        8.. => 4000,
                        6.. => 3000,
                        5 => 2000,
                        _ => (fu << (2 + han)).min(2000),
                    };
                    for base in [base, base * 2, base * 3] {
                        let p = ron_points(&rules, oya, base);
                        assert_eq!(p, before(base, oya), "fu {fu} han {han} oya {oya}");
                        // 支払い（本場なし）も同じ額
                        let (w, l) = if oya { (0, 1) } else { (1, 0) };
                        let ctx = PayCtx {
                            n: 3,
                            oya: 0,
                            honba: 0,
                        };
                        let (d, points) = hora_deltas(&rules, ctx, w, Some(l), base, None, true);
                        assert_eq!((points, i64::from(d[usize::from(w)])), (p, p));
                        // レーキはない
                        assert_eq!(points_after_rake(&rules, p, None), p);
                        n += 1;
                    }
                }
            }
        }
        assert_eq!(n, 2 * 11 * 13 * 3);
        // 点数表（符・翻・子・親）
        for (fu, han, ko, oya) in [
            (30, 1, 1000, 1500),
            (40, 1, 1300, 2000),
            (25, 2, 1600, 2400),
            (30, 2, 2000, 2900),
            (30, 3, 3900, 5800),
            (40, 3, 5200, 7700),
            (30, 4, 7700, 11600),
            (40, 4, 8000, 12000),
        ] {
            let base = (fu << (2 + han)).min(2000);
            let got = (
                ron_points(&rules, false, base),
                ron_points(&rules, true, base),
            );
            assert_eq!(got, (ko, oya), "{fu} fu {han} han");
        }
    }
}

/// フィーバー：ロンは翻 × 2 で、親の差も切り上げもない（RULES_SOURCE_FEVER §3）。`base` は翻
#[test]
fn ron_points_of_fever_are_two_per_han() {
    let rules = presets::fever_sanma();
    for (han, points) in [
        (2, 4),
        (3, 6),
        (6, 12),
        (7, 14),
        (10, 20),
        (13, 26),
        (30, 60),
        (40, 80),
    ] {
        for oya in [false, true] {
            assert_eq!(ron_points(&rules, oya, han), points, "{han} han");
        }
    }
}

// ---------------------------------------------------------------- レーキ

/// 手で数えたレーキ（RULES_SOURCE_FEVER §5）
#[test]
fn rake_by_hand() {
    let rules = presets::fever_sanma();
    // ふつうの和了：収入 10 点ごとに 1 点、1〜4 点
    for (points, left) in [
        (4, 3),
        (8, 7),
        (19, 18),
        (20, 18),
        (22, 20),
        (34, 31),
        (39, 36),
        (40, 36),
        (80, 76),
    ] {
        assert_eq!(points_after_rake(&rules, points, None), left, "{points}");
    }
    // フィーバーの人：和了 1 回ごとに 2 点、5 回で上限 10 点。その和了で増える分だけを引く
    for (before, left) in [
        (0, 20),
        (1, 20),
        (2, 20),
        (3, 20),
        (4, 20),
        (5, 22),
        (6, 22),
        (200, 22),
        (255, 22),
    ] {
        assert_eq!(
            points_after_rake(&rules, 22, Some(before)),
            left,
            "{before} wins before"
        );
    }
    // 1 回も和了していないフィーバーの人は、収入のレーキ（テンパイ賞など）
    assert_eq!(
        (
            rake_owed(&rules, 10, Some(0)),
            rake_owed(&rules, 62, Some(1))
        ),
        (1, 2)
    );
    assert_eq!(
        (rake_owed(&rules, 0, None), rake_owed(&rules, -5, None)),
        (0, 0)
    );
}

fn view(hand: KindCounts, ext: SeatExt) -> SeatView {
    SeatView {
        hand,
        sets: Vec::new(),
        closed: true,
        seen: hand,
        copies: mj_core::wall::kind_copies(&mj_core::rules::presets::fever_sanma().tiles),
        shape_frozen: mj_core::wall::shape_counts_frozen(&mj_core::rules::presets::fever_sanma()),
        dora_indicators: Vec::new(),
        bakaze: kind("E"),
        jikaze: kind("S"),
        oya: false,
        aka: 0,
        kita: ext.pulled.iter().sum(),
        riichi_genbutsu: Vec::new(),
        ext,
    }
}

fn counts(s: &str) -> KindCounts {
    let t: Vec<Tile> = s.split_whitespace().map(|t| t.parse().unwrap()).collect();
    kind_counts(&t)
}

fn fever_ext(fever: Option<FeverSeen>) -> SeatExt {
    SeatExt {
        north_yakuhai: true,
        fever,
        ..SeatExt::default()
    }
}

/// 席 1 から見た卓。局の始めの持ち点 ＝ 今の持ち点 ＝ `scores`
fn table(rules: &Rules, scores: [i32; 3]) -> TableView {
    TableView {
        start: TableState {
            scores: scores.to_vec(),
            ..TableState::start(rules)
        },
        scores: scores.to_vec(),
        kyotaku: 0,
        seat: 1,
    }
}

/// 手で数えた点：七対子の中の待ち。ダマ・立直の列のレーキの違いと、フィーバーの人の何回目かで変わること
#[test]
fn wait_points_by_hand() {
    let rules = presets::fever_sanma();
    let points = |hand: &str, fever: Option<FeverSeen>| {
        let w = view(counts(hand), fever_ext(fever))
            .wait_info(&rules)
            .expect("tenpai");
        (w.dama_points, w.riichi_points)
    };
    // 七対子 2 ＋ 7s 2 枚 ＝ 4 翻 8 点（レーキ 1）、立直 5 翻 10 点（レーキ 1）
    let h = "1p 1p 3p 3p 7s 7s 8s 8s E E S S C";
    assert_eq!(points(h, None), (7.0, 9.0));
    // 7p 3 枚：4p 待ちの平和でない形。役はない。立直はフィーバーになり、7p 3 枚 ＋ 立直 ＝ 4 翻 8 点から 2 点
    // （ふつうのレーキなら 1 点）
    let h = "7p 7p 7p 2p 3p 1s 2s 3s 6s 6s 6s 9s 9s";
    let (dama, riichi) = points(h, None);
    assert_eq!((dama, riichi), (0.0, 6.0));
    // 始まっているフィーバーの人（立直の列も同じ回数で引く）：4 回目まで 2 点、6 回目からは引かない
    let mine = |wins| Some(FeverSeen { mine: true, wins });
    assert_eq!(points(h, mine(0)).1, 6.0);
    assert_eq!(points(h, mine(4)).1, 6.0);
    assert_eq!(points(h, mine(5)).1, 8.0);
    // ほかの人がフィーバーなら、自分の立直はフィーバーにならない（ふつうのレーキ 1 点）
    let other = Some(FeverSeen {
        mine: false,
        wins: 3,
    });
    assert_eq!(points(h, other).1, 7.0);
}

/// 北の暗刻だけの手は、フィーバーでは役がある。天鳳三麻（北が共通の役牌でない、南家）では役がない
#[test]
fn north_is_yakuhai_only_where_the_rule_says_so() {
    let h = counts("1p 2p 3p 4p 5p 6p 2s 3s 9s 9s N N N");
    let rules = presets::fever_sanma();
    let v = view(h, fever_ext(None));
    let w = v.wait_info(&rules).expect("tenpai");
    assert!(v.has_yaku_now(&rules, &h) && w.remaining > 0);
    assert_eq!(w.dama_remaining, w.remaining);
    // 対子のポン（北）も役牌の副露に数える
    let mut open = view(counts("1p 2p 3p 4p 5p 6p 2s 3s 9s 9s"), fever_ext(None));
    open.closed = false;
    open.sets.push(OpenSet {
        kind: OpenKind::Pon,
        tile: kind("N"),
    });
    assert!(open.open_yakuhai());
    open.ext.north_yakuhai = false;
    assert!(!open.open_yakuhai());
    let rules = presets::tenhou_sanma();
    let v = view(h, SeatExt::default());
    assert!(!v.has_yaku_now(&rules, &h));
    assert_eq!(v.wait_info(&rules).expect("tenpai").dama_remaining, 0);
}

// ---------------------------------------------------------------- 印・抜いた牌：本物の牌から数えた答え

/// 本物の牌（赤・虹の付いた手と副露）から数えた、待ちの情報。ロンの牌は、その種類の 4 枚が印付きなら印 1 つを足す
#[allow(clippy::too_many_arguments)]
fn oracle(
    rules: &Rules,
    v: &SeatView,
    hand: &[Tile],
    meld_tiles: &[Tile],
    sets: &[OpenSet],
    nuki: &KindCounts,
    fever_wins: Option<u8>,
) -> Option<WaitInfo> {
    let h = kind_counts(hand);
    let closed = sets.iter().all(|s| s.kind == OpenKind::Ankan);
    // 待ちは和了の形から（門前の判定はエンジンと同じく、副露がないとき）
    let waits = Forms::of(rules).waits(&h, closed);
    if waits == 0 {
        return None;
    }
    let count = |f: &dyn Fn(&Tile) -> bool| {
        (hand.iter().filter(|t| f(t)).count() + meld_tiles.iter().filter(|t| f(t)).count()) as u8
    };
    let aka = count(&|t| t.variant() == Variant::Red && t.kind().num() == Some(5));
    let red = count(&|t| t.variant() == Variant::Red && t.kind().num() == Some(7));
    let rainbow = count(&|t| t.variant() == Variant::Rainbow);
    let unseen = v.unseen();
    let points = |w: TileKind, riichi: RiichiKind| {
        let mut hh = h;
        hh[w.index()] += 1;
        let five = u8::from(w.num() == Some(5));
        let seven = u8::from(w.num() == Some(7));
        let input = WinInput {
            rules,
            hand: hh,
            win_tile: w,
            sets,
            tsumo: false,
            riichi,
            ippatsu: false,
            haitei: false,
            houtei: false,
            rinshan: false,
            chankan: false,
            first_draw: false,
            oya: v.oya,
            bakaze: v.bakaze,
            jikaze: v.jikaze,
            dora_indicators: &v.dora_indicators,
            ura_indicators: &[],
            aka: aka + five,
            kita: nuki.iter().sum(),
        };
        let x = WinExtra {
            nuki: *nuki,
            red_sevens: red + seven,
            rainbow_sevens: rainbow,
        };
        // 点と、翻の合計（ドラ・赤 7・虹 7・抜きを含む）がちょうど 1 か（WaitInfo::dama_remaining_one_han、2026-12-25 に足された欄）
        evaluate_ext(&input, &x)
            .filter(|r| r.yakuman > 0 || r.yaku_han() > 0)
            .map(|r| (2 * r.base, r.yakuman == 0 && r.han == 1))
    };
    // 規則の文から：フィーバーの人は和了の回数 × 2（上限 10）の増え、ほかは 収入 ÷ 10（1〜4）
    let after = |p: i64, wins: Option<u8>| {
        p - match wins {
            Some(w) => (i64::from(w) * 2 + 2).min(10) - (i64::from(w) * 2).min(10),
            None => (p / 10).clamp(1, 4),
        }
    };
    let sevens = |n: char| {
        let ankan = sets
            .iter()
            .any(|s| s.kind == OpenKind::Ankan && s.tile == kind(&format!("7{n}")));
        hand.iter()
            .filter(|t| t.kind() == kind(&format!("7{n}")))
            .count()
            + 4 * usize::from(ankan)
    };
    let n = |s: &str| nuki[kind(s).index()];
    let triggers = ['m', 'p', 's'].iter().any(|&c| sevens(c) >= 3)
        || (n("1m") >= 2 && n("Fm") >= 1 && n("Bm") >= 1);
    let riichi_wins = fever_wins.or(triggers.then_some(0));
    let (mut kinds, mut remaining, mut dama_remaining, mut dama_remaining_one_han) =
        (0u8, 0u8, 0u8, 0u8);
    let (mut d, mut r) = (0i64, 0i64);
    for w in mask_kinds(waits) {
        let c = unseen[w.index()];
        kinds += 1;
        remaining += c;
        if let Some((p, one_han)) = points(w, RiichiKind::None) {
            dama_remaining += c;
            if one_han {
                dama_remaining_one_han += c;
            }
            d += after(p, fever_wins) * i64::from(c);
        }
        if closed && let Some((p, _)) = points(w, RiichiKind::Single) {
            r += after(p, riichi_wins) * i64::from(c);
        }
    }
    let per = |x: i64| {
        if remaining > 0 {
            x as f32 / f32::from(remaining)
        } else {
            0.0
        }
    };
    // 全部の欄を名前で並べる（`..Default::default()` にしない）：WaitInfo に欄が足されたら、ここがコンパイルで落ちて、
    // 答え合わせの数え漏れに気づく（2026-12-25 の dama_remaining_one_han は、ここが 0 のままで nightly が赤になった。オーナー 2026-12-27 の案 1）
    Some(WaitInfo {
        kinds,
        remaining,
        dama_remaining,
        dama_points: per(d),
        riichi_points: per(r),
        dama_remaining_one_han,
    })
}

/// WaitInfo の欄ごとに、0 でないか（案 2：どの欄も、0 でない答えで少なくとも 1 回確かめる）。全部の欄を名前で取り出す（欄が足されたらコンパイルで落ちる）
fn wait_fields_nonzero(w: &WaitInfo) -> [bool; WAIT_FIELDS] {
    let WaitInfo {
        kinds,
        remaining,
        dama_remaining,
        dama_points,
        riichi_points,
        dama_remaining_one_han,
    } = *w;
    [
        kinds > 0,
        remaining > 0,
        dama_remaining > 0,
        dama_points != 0.0,
        riichi_points != 0.0,
        dama_remaining_one_han > 0,
    ]
}
const WAIT_FIELDS: usize = 6;
const WAIT_FIELD_NAMES: [&str; WAIT_FIELDS] = [
    "kinds",
    "remaining",
    "dama_remaining",
    "dama_points",
    "riichi_points",
    "dama_remaining_one_han",
];

#[derive(Debug, Default)]
struct Seen {
    waits: u32,
    /// 7 を切った後・7 のポンの後・7 の暗槓の後の聴牌
    cut_seven: u32,
    cut_rainbow: u32,
    pon_seven: u32,
    ankan_seven: u32,
    pulled: u32,
    /// ポンの先読み
    pon_look: u32,
    pon_look_seven: u32,
    /// 答え（oracle）の WaitInfo の欄ごとに、0 でない答えに当たった回数（案 2）
    wait_fields: [u32; WAIT_FIELDS],
    /// ポンの先読みで比べる欄（dama_remaining・dama_points）が 0 でない答えに当たった回数
    pon_look_fields: [u32; 2],
    fever_wins: u32,
    reaches: u32,
    marked: u32,
    /// 本物の和了と比べた数（ふつう・フィーバーの 1 回目・2 回目以上・7 のある手）
    wins: u32,
    fever_first: u32,
    fever_more: u32,
    /// 上限（5 回）に届いた後
    fever_capped: u32,
    wins_seven: u32,
    skipped: u32,
}

fn is_special(y: Yaku) -> bool {
    matches!(
        y,
        Yaku::Ippatsu
            | Yaku::Haitei
            | Yaku::Houtei
            | Yaku::Rinshan
            | Yaku::Chankan
            | Yaku::Tenhou
            | Yaku::Chiihou
            | Yaku::DoubleRiichi
            | Yaku::Ura
    )
}

/// 1 つの判断で、見積もりを本物の牌から数えた答えと比べる
fn check(k: &Kyoku, seat: u8, choices: &[Action], calc: &ShantenCalc, seen: &mut Seen, at: &str) {
    let rules = k.rules();
    let v = k.seat_view(seat);
    let hand = k.concealed(seat);
    let melds = k.melds(seat);
    let meld_tiles: Vec<Tile> = melds.iter().flat_map(|m| m.tiles.iter().copied()).collect();
    let mut nuki = [0u8; NUM_KINDS];
    for e in k.events() {
        if let Event::Kita { actor, pai, .. } = e
            && *actor == seat
        {
            nuki[pai.kind().index()] += 1;
        }
    }
    let wins = k.fever().filter(|f| f.seat == seat).map(|f| f.wins);
    // 席の見え方の欄：赤 7・虹 7（m・p・s）・北以外の抜いた牌・北の役牌・フィーバー
    let of = |v: Variant| {
        SEVENS.map(|x| {
            let all = hand.iter().chain(&meld_tiles);
            all.filter(|t| t.variant() == v && t.kind() == kind(x))
                .count() as u8
        })
    };
    let ext = SeatExt {
        pulled: nuki,
        red_sevens: of(Variant::Red),
        rainbow_sevens: of(Variant::Rainbow),
        north_yakuhai: true,
        fever: k.fever().map(|f| FeverSeen {
            mine: f.seat == seat,
            wins: f.wins,
        }),
    };
    assert_eq!(v.ext, ext, "{at}");
    let has = |c: MeldKind| {
        melds
            .iter()
            .any(|m| m.kind == c && m.tiles[0].kind().num() == Some(7))
    };
    let mut note = |w: &Option<WaitInfo>| {
        if let Some(x) = w {
            for (n, on) in seen.wait_fields.iter_mut().zip(wait_fields_nonzero(x)) {
                *n += u32::from(on);
            }
            seen.waits += 1;
            seen.pon_seven += u32::from(has(MeldKind::Pon));
            seen.ankan_seven += u32::from(has(MeldKind::Ankan));
            seen.pulled += u32::from(nuki.iter().any(|&n| n > 0));
            seen.fever_wins += u32::from(wins.is_some_and(|w| w > 0));
        }
        w.is_some()
    };
    if hand.len() % 3 == 1 {
        let want = oracle(rules, &v, &hand, &meld_tiles, &v.sets, &nuki, wins);
        note(&want);
        assert_eq!(v.wait_info(rules), want, "{at} {hand:?}");
    } else {
        let mut cuts = hand.clone();
        cuts.dedup();
        for cut in cuts {
            let mut rest = hand.clone();
            rest.remove(rest.iter().position(|t| *t == cut).unwrap());
            let want = oracle(rules, &v, &rest, &meld_tiles, &v.sets, &nuki, wins);
            if note(&want) && cut.kind().num() == Some(7) {
                seen.cut_seven += 1;
                seen.cut_rainbow += u32::from(cut.variant() == Variant::Rainbow);
            }
            assert_eq!(
                v.discard_wait_info(rules, cut.kind()),
                want,
                "{at} cut {cut} {hand:?}"
            );
        }
    }
    // 立直の候補：席の見え方から数えたフィーバーの条件が、エンジンの印と同じ
    for a in choices {
        if let Action::Reach { tile, .. } = a {
            let mut h = v.hand;
            h[tile.kind().index()] -= 1;
            let mark = k.fever_reach(seat, *a);
            assert_eq!(v.fever_if_riichi(rules, &h, &v.sets), mark, "{at} {a}");
            seen.reaches += 1;
            seen.marked += u32::from(mark.is_some());
        }
    }
    // ポンの先読み：その後に切れる牌のどれかの、本物の牌から数えた答えと同じ
    for a in choices {
        let Action::Pon(x, y) = a else { continue };
        let Some(Event::Dahai { pai, .. }) = k.events().last() else {
            continue;
        };
        let look = v.pon_yaku_lookahead(rules, calc, x.kind()).expect("pair");
        // 全部の欄を名前で取り出す（案 1：欄が足されたらコンパイルで落ちる）。答え合わせで比べるのは discard・dama_remaining・dama_points。
        // shanten は聴牌（0）の時だけ比べるための選り分け。yaku・ukeire・safe_tiles は、ここでは比べない（ほかのテストの持ち分）
        let PonYakuLook {
            discard,
            yaku: _,
            shanten,
            ukeire: _,
            dama_remaining,
            dama_points,
            safe_tiles: _,
        } = look;
        if shanten != 0 {
            continue;
        }
        let mut rest = hand.clone();
        for t in [x, y] {
            rest.remove(rest.iter().position(|u| u == t).unwrap());
        }
        let mut sets = v.sets.clone();
        sets.push(OpenSet {
            kind: OpenKind::Pon,
            tile: x.kind(),
        });
        let mut tiles = meld_tiles.clone();
        tiles.extend([*x, *y, *pai]);
        let same = (0..rest.len())
            .filter(|&i| rest[i].kind() != x.kind())
            .any(|i| {
                let mut after = rest.clone();
                after.remove(i);
                oracle(rules, &v, &after, &tiles, &sets, &nuki, None).is_some_and(|w| {
                    (w.dama_remaining, w.dama_points) == (look.dama_remaining, look.dama_points)
                })
            });
        assert!(same, "{at} {a} {hand:?} {look:?}");
        // 選んだ打牌（`discard`）：ポンした種類でなく手にあり、それを切った後の答えが先読みの値と同じ
        assert_ne!(discard, x.kind(), "{at} {a} {look:?}");
        let i = rest
            .iter()
            .position(|t| t.kind() == discard)
            .expect("the chosen discard is in the hand");
        let mut after = rest.clone();
        after.remove(i);
        let w = oracle(rules, &v, &after, &tiles, &sets, &nuki, None)
            .expect("tenpai after the discard");
        assert_eq!(
            (w.dama_remaining, w.dama_points),
            (dama_remaining, dama_points),
            "{at} {a} {look:?}"
        );
        seen.pon_look_fields[0] += u32::from(dama_remaining > 0);
        seen.pon_look_fields[1] += u32::from(dama_points != 0.0);
        seen.pon_look += 1;
        seen.pon_look_seven += u32::from(x.kind().num() == Some(7));
    }
}

/// フィーバーの人の和了（選択肢が 1 つなのでエンジンが進める）を、終わった局のイベントから 1 回ずつ比べる。
/// 増える点は、本物の点の動き − その和了で増えるレーキ
fn check_fever_wins(rules: &Rules, k: &Kyoku, seen: &mut Seen, at: &str) {
    let Some(f) = k.fever() else { return };
    let s = usize::from(f.seat);
    let (mut dora, mut kita, mut pulled) = (Vec::new(), 0u8, [0u8; NUM_KINDS]);
    let (mut oya, mut wins, mut income) = (0u8, 0u8, 0i32);
    for e in k.events() {
        match e {
            Event::KyokuStart(x) => {
                oya = x.oya;
                dora.push(x.dora_indicator.kind());
            }
            Event::Dora { dora_indicator } => dora.push(dora_indicator.kind()),
            Event::Kita { actor, pai, .. } if *actor == f.seat => {
                kita += 1;
                pulled[pai.kind().index()] += 1;
            }
            Event::Hora(h) if h.actor == f.seat => {
                let at = format!("{at} win {} {:?} {:?}", wins + 1, h.tehai, h.yaku);
                let ron = h.target != h.actor;
                let tiles = || {
                    h.tehai
                        .iter()
                        .chain(h.melds.iter().flat_map(|m| &m.consumed))
                };
                let of = |v: Variant| {
                    SEVENS.map(|x| {
                        tiles()
                            .filter(|t| t.variant() == v && t.kind() == kind(x))
                            .count() as u8
                    })
                };
                let hand = kind_counts(&h.tehai);
                let v = SeatView {
                    sets: h
                        .melds
                        .iter()
                        .map(|m| {
                            assert_eq!(m.kind, "ankan");
                            OpenSet {
                                kind: OpenKind::Ankan,
                                tile: m.consumed[0].kind(),
                            }
                        })
                        .collect(),
                    dora_indicators: dora.clone(),
                    jikaze: TileKind::new(27 + (f.seat + 3 - oya) % 3).unwrap(),
                    oya: oya == f.seat,
                    kita,
                    ..view(
                        hand,
                        SeatExt {
                            pulled,
                            red_sevens: of(Variant::Red),
                            rainbow_sevens: of(Variant::Rainbow),
                            north_yakuhai: true,
                            fever: Some(FeverSeen { mine: true, wins }),
                        },
                    )
                };
                let mut scores = vec![0; 3];
                scores[s] = income;
                let t = TableView {
                    start: TableState {
                        oya,
                        ..TableState::start(rules)
                    },
                    scores,
                    kyotaku: 0,
                    seat: f.seat,
                };
                let loser = ron.then_some(h.target);
                let got = v.win_now(rules, &t, &hand, h.pai.kind(), loser, true, h.pai.is_red());
                // 見積もりが見ないもの：一発など・裏ドラ・白ポッチ・包（アリスのヒットの点は引いて比べる）
                if h.yaku.iter().any(|y| is_special(y.yaku)) || h.drawn.is_some() || h.pao.is_some()
                {
                    seen.skipped += 1;
                } else {
                    let hits = h.alice_hits.unwrap_or(0) as i32 * if ron { 2 } else { 4 };
                    let w = i32::from(wins);
                    let more = (w * 2 + 2).min(10) - (w * 2).min(10);
                    let got = got.unwrap_or_else(|| panic!("{at}: no yaku"));
                    assert_eq!(got.gain, h.deltas[s] - hits - more, "{at}");
                    seen.fever_first += u32::from(wins == 0);
                    seen.fever_more += u32::from(wins > 0);
                    seen.fever_capped += u32::from(wins >= 5);
                }
                income += h.deltas[s];
                wins += 1;
            }
            Event::KyokuEnd(e) if wins > 0 => {
                // その局に払ったレーキの合計は、1 回ごとに増えた分の合計
                let paid = e.rake.as_ref().expect("rake")[s];
                assert_eq!(paid, (i32::from(wins) * 2).min(10), "{at}");
                let sum: i64 = (0..wins)
                    .map(|w| 100 - points_after_rake(rules, 100, Some(w)))
                    .sum();
                assert_eq!(i64::from(paid), sum, "{at}");
            }
            _ => {}
        }
    }
    assert_eq!(wins, f.wins, "{at}");
}

/// 抜き・槓・鳴きの多い無作為の局で、全部の判断を比べる。和了は、本物の点の動き − 規則どおりのレーキと比べる
fn run(rules: &Rules, seeds: impl Iterator<Item = u64>) -> Seen {
    let calc = ShantenCalc::for_rules(rules);
    let mut seen = Seen::default();
    for seed in seeds {
        let mut rng = ChaCha8Rng::seed_from_u64(seed);
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        while !g.is_over() {
            let k = g.current_kyoku();
            let mut acts = Vec::new();
            let mut want = Vec::new();
            for d in g.decisions() {
                check(
                    k,
                    d.seat,
                    &d.choices,
                    &calc,
                    &mut seen,
                    &format!("seed {seed} seat {}", d.seat),
                );
                let opt =
                    d.choices.iter().copied().find(|a| {
                        matches!(a, Action::Kita | Action::KitaTile(_) | Action::Ankan(_))
                    });
                let a = match opt {
                    Some(a) if rng.next_u32() % 100 < 80 => a,
                    _ => {
                        let hand = k.concealed_counts(d.seat);
                        greedy_choice(
                            &mut rng,
                            &d.choices,
                            &hand,
                            k.melds(d.seat).len() as u8,
                            &calc,
                            40,
                        )
                    }
                };
                let win = match (a, k.events().last()) {
                    (Action::Tsumo, Some(Event::Tsumo { pai, .. })) => Some((*pai, None)),
                    (Action::Ron, Some(Event::Dahai { actor, pai, .. })) => {
                        Some((*pai, Some(*actor)))
                    }
                    _ => None,
                };
                if let Some((t, loser)) = win {
                    let v = k.seat_view(d.seat);
                    let mut h = v.hand;
                    if loser.is_none() {
                        h[t.kind().index()] -= 1;
                    }
                    let riichi = k.events().iter().any(
                        |e| matches!(e, Event::ReachAccepted { actor, .. } if *actor == d.seat),
                    );
                    let tv = TableView {
                        start: TableState::start(rules),
                        scores: k.scores().to_vec(),
                        kyotaku: 0,
                        seat: d.seat,
                    };
                    let got = v.win_now(rules, &tv, &h, t.kind(), loser, riichi, t.is_red());
                    let wins = k.fever().filter(|f| f.seat == d.seat).map(|f| f.wins);
                    want.push((d.seat, got, wins));
                }
                acts.push((d.seat, a));
            }
            let before = k.events().len();
            g.step(&acts).unwrap();
            if want.is_empty() {
                continue;
            }
            let done = g.recently_finished();
            let kk = done.last().unwrap_or_else(|| g.current_kyoku());
            let new = &kk.events()[before..];
            let horas: Vec<_> = new
                .iter()
                .filter_map(|e| match e {
                    Event::Hora(h) => Some(h),
                    _ => None,
                })
                .collect();
            let (seat, got, wins) = want.pop().unwrap();
            // 見積もりが見ないもの：ダブロン・一発など・裏ドラ・白ポッチ・包（アリスのヒットの点は、動いた点から引いて比べる）
            if horas.len() != 1
                || !want.is_empty()
                || horas[0].yaku.iter().any(|y| is_special(y.yaku))
                || horas[0].drawn.is_some()
                || horas[0].pao.is_some()
            {
                seen.skipped += 1;
                continue;
            }
            let h = horas[0];
            let at = format!("seed {seed} {:?} {:?}", h.tehai, h.yaku);
            let s = usize::from(seat);
            let got = got.unwrap_or_else(|| panic!("{at}: no yaku"));
            // アリス：ロンはヒット × 2 点、ツモは 2 人から × 2 点ずつ（RULES_SOURCE_FEVER §3）
            let hits = h.alice_hits.unwrap_or(0) as i32;
            let ron = h.target != h.actor;
            let income = h.deltas[s] - hits * if ron { 2 } else { 4 };
            let rake = match wins {
                Some(w) => (i32::from(w) * 2 + 2).min(10) - (i32::from(w) * 2).min(10),
                None => (income / 10).clamp(1, 4),
            };
            assert_eq!(got.gain, income - rake, "{at} wins before {wins:?}");
            let end = new.iter().find_map(|e| match e {
                Event::KyokuEnd(e) => Some(e),
                _ => None,
            });
            if let (Some(e), None, 0) = (end, wins, hits) {
                // 局が終わった和了：本物の持ち点（レーキを引いた後）とも同じ
                assert_eq!(got.gain, e.scores[s], "{at}");
                assert_eq!(got.rank_after, ranks(&e.scores)[s], "{at}");
            }
            let seven = h
                .yaku
                .iter()
                .any(|y| matches!(y.yaku, Yaku::RedSeven | Yaku::RainbowSeven));
            seen.wins_seven += u32::from(seven);
            seen.wins += u32::from(wins.is_none());
        }
        check_fever_wins(rules, g.current_kyoku(), &mut seen, &format!("seed {seed}"));
    }
    seen
}

#[test]
fn estimates_match_the_engine_in_random_fever_kyoku() {
    // 足した種は、和了の後にフィーバーの人の判断がある局（334・335）と、7〜9 回和了する局（レーキの上限に届く。2 万局から探したもの）。
    // 100 は、WaitInfo::dama_remaining_one_han が 0 でない待ちに当たる局（nightly 52008428932、2026-12-27 に答え合わせとずれた局面。
    // ふだんの 0〜99 では 1 回も当たらなかった。オーナー 2026-12-27）。エンジンの変更で局の中身が変わって当たらなくなったら、下の欄ごとの
    // 数え（案 2）でテストが落ちる。その時は、種を選び直すか、手で組んだ局面を足すかを、オーナーが決める
    let seen = if std::env::var_os("MJ_FULL").is_some() {
        run(&presets::fever_sanma(), 0..20_000)
    } else {
        run(
            &presets::fever_sanma(),
            (0..100).chain([100, 334, 335, 1474, 10_765, 11_650]),
        )
    };
    eprintln!("{seen:?}");
    for x in [
        seen.waits,
        seen.cut_seven,
        seen.cut_rainbow,
        seen.pon_seven,
        seen.ankan_seven,
        seen.pulled,
        seen.pon_look,
        seen.pon_look_seven,
        // `fever_wins`（和了した後のフィーバーの人の判断ポイント）は数えない：フィーバーの人の暗槓・抜きは自動になり、フィーバーに
        // 入った後はだれにも判断ポイントがない（オーナー 2026-12-18、RULES_SOURCE_FEVER §6）
        seen.reaches,
        seen.marked,
        seen.wins,
        seen.fever_first,
        seen.fever_more,
        seen.fever_capped,
        seen.wins_seven,
    ] {
        assert!(x > 0, "{seen:?}");
    }
    // 案 2：答えの欄ごとに、0 でない答えで少なくとも 1 回確かめた
    for (n, name) in seen.wait_fields.iter().zip(WAIT_FIELD_NAMES) {
        assert!(*n > 0, "WaitInfo::{name} was never non-zero: {seen:?}");
    }
    for (n, name) in seen
        .pon_look_fields
        .iter()
        .zip(["dama_remaining", "dama_points"])
    {
        assert!(*n > 0, "PonYakuLook::{name} was never non-zero: {seen:?}");
    }
}

// ---------------------------------------------------------------- 打点の欄と点差の欄

/// 学習が足したテスト（OBS_V2_PLAN §11 の 4）：レーキを引いた点が、打点の欄（`wait_info`）と点差の欄（`win_outlook`）と
/// 今の和了の欄（`win_now`）で同じ。自分が 2 位のまま（1 位は 1000 点、3 位は −1000 点）で、3 位からのロンの道の
/// 「上との差」の縮みが、そのまま点になる
#[test]
fn points_and_gaps_agree_after_the_rake() {
    let rules = presets::fever_sanma();
    let t = table(&rules, [1000, 0, -1000]);
    let pool = mj_core::wall::tile_multiset(&rules.tiles);
    let forms = Forms::of(&rules);
    let mut rng = ChaCha8Rng::seed_from_u64(612);
    let (mut tenpai, mut yakuless, mut triggers) = (0u64, 0u64, 0u64);
    for i in 0..full(300_000) {
        // 面子と対子で組んだ 14 枚から 1 枚抜く
        let mut left = pool.clone();
        let mut hand: Vec<Tile> = Vec::new();
        let chiitoi = rng.next_u32().is_multiple_of(4);
        while hand.len() < 14 {
            let t0 = left[rng.next_u32() as usize % left.len()];
            let want: Vec<usize> = match (chiitoi, rng.next_u32() % 2) {
                (true, _) => vec![0, 0],
                _ if hand.len() == 12 => vec![0, 0],
                (_, 0) if t0.kind().index() < 27 && t0.kind().num().unwrap() <= 7 => vec![0, 1, 2],
                _ => vec![0, 0, 0],
            };
            let n = want.len();
            let mut l = left.clone();
            let mut add = Vec::new();
            for o in want {
                if let Some(p) = l
                    .iter()
                    .position(|x| x.kind().index() == t0.kind().index() + o)
                {
                    add.push(l.remove(p));
                }
            }
            if add.len() == n && add.len() + hand.len() <= 14 {
                hand.extend(add);
                left = l;
            }
        }
        hand.remove(rng.next_u32() as usize % 14);
        let h = kind_counts(&hand);
        if forms.waits(&h, true) == 0 {
            continue;
        }
        let mut ext = fever_ext(match i % 4 {
            0 | 1 => None,
            2 => Some(FeverSeen {
                mine: true,
                wins: (rng.next_u32() % 7) as u8,
            }),
            _ => Some(FeverSeen {
                mine: false,
                wins: 1,
            }),
        });
        for (s, n) in [("1m", 3), ("Fm", 2), ("Bm", 2)] {
            ext.pulled[kind(s).index()] = (rng.next_u32() % n) as u8;
        }
        let v = view(h, ext);
        let w = v.wait_info(&rules).expect("tenpai");
        if w.remaining == 0 {
            continue;
        }
        let o = v.win_outlook(&rules, &t, &h, false).expect("tenpai");
        // 相対の席 1（3 位）からのロン
        // 上との差は、局がここで終わったときの全部のレーキを引いた後。フィーバーの人の前の和了の分は、打点の欄には入れない
        let before = rake_owed(&rules, 0, ext.fever.filter(|f| f.mine).map(|f| f.wins));
        // （和了しない待ち〔役なし〕は、持ち点が今のまま）
        let yaku = [f32::from(w.dama_remaining) / f32::from(w.remaining), 1.0];
        let gap = |riichi: usize| {
            1000.0 - o[1][riichi].gap_above * 10000.0 + before as f32 * yaku[riichi]
        };
        let close = |a: f32, b: f32| (a - b).abs() < 0.01;
        assert!(close(gap(0), w.dama_points), "{h:?} {w:?} {}", gap(0));
        assert!(close(gap(1), w.riichi_points), "{h:?} {w:?} {}", gap(1));
        let unseen = v.unseen();
        let sum: i32 = mask_kinds(forms.waits(&h, true))
            .filter_map(|x| {
                let r = v.win_now(&rules, &t, &h, x, Some(2), false, false)?;
                Some(r.gain * i32::from(unseen[x.index()]))
            })
            .sum();
        assert!(
            close(sum as f32 / f32::from(w.remaining), w.dama_points),
            "{h:?}"
        );
        tenpai += 1;
        yakuless += u64::from(w.dama_remaining < w.remaining);
        triggers += u64::from(v.fever_if_riichi(&rules, &h, &v.sets).is_some());
    }
    eprintln!("tenpai {tenpai}, some waits without yaku {yakuless}, riichi makes fever {triggers}");
    assert!(tenpai > full(60_000) && yakuless > full(3_000) && triggers > full(3_000));
}
