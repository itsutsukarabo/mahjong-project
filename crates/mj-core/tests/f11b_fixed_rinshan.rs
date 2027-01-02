//! 段 F1-1b（2026-12-12）：`wall.layout = "fixed_rinshan"` の局の進行。手で組んだ山で FEVER_RULES_PLAN §1.2 の位置を確かめる：
//! 嶺上牌は別の列から引き、嶺上を引いても海底は動かない。k 回目の槓のカンドラ・カン裏は `pile` の末尾の列で、その 2 枚はツモ山から外れる。
//! カンドラの列がもう引かれていたときの槓は `wall.kan_dora_column_drawn`（フィーバーは `no_kan`：オーナー確認 2026-12-11、§9.2 の (a)）。
//! 指定しない判断は「見送り → ツモ切り」（`mj_core::scenario::auto`）。

use std::sync::Arc;

use mj_core::event::Event;
use mj_core::kyoku::{Kyoku, KyokuSetup};
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{act, auto, auto_to_end, auto_until_seat, choices, tiles};
use mj_core::tile::Tile;
use mj_core::wall::{Wall, tile_multiset};

const RINSHAN: usize = 12;

/// 天鳳三麻の牌（108 枚）で fixed_rinshan（嶺上 12 枚）。ツモ山は 108 − 39 − 2 − 12 ＝ 55 枚
fn rules(extra: &str) -> Rules {
    rules_n(RINSHAN, extra)
}

fn rules_n(rinshan: usize, extra: &str) -> Rules {
    rules_full(rinshan, false, extra)
}

fn rules_full(rinshan: usize, kan_dora_on_kita: bool, extra: &str) -> Rules {
    presets::with(
        &presets::tenhou_sanma(),
        &format!(
            "[dora]\nkan_dora_on_kita = {kan_dora_on_kita}\n[wall]\nlayout = 'fixed_rinshan'\nrinshan_tiles = {rinshan}\nrinshan_max = {rinshan}\n{extra}"
        ),
    )
}

const PILE: usize = 108 - 39 - 2 - RINSHAN;

/// 牌山を組む：配牌と、`pile`・`rinshan` の決めた位置の牌（残りは牌の集合の残りを正規順に詰める）
fn wall(
    r: &Rules,
    hands: [&str; 3],
    pile_at: &[(usize, &str)],
    rinshan_at: &[(usize, &str)],
) -> Wall {
    let mut pool = tile_multiset(&r.tiles);
    let mut take = |t: Tile| {
        let i = pool
            .iter()
            .position(|x| *x == t)
            .unwrap_or_else(|| panic!("no {t} left"));
        pool.remove(i)
    };
    let haipai: Vec<Vec<Tile>> = hands
        .iter()
        .map(|h| {
            let mut v: Vec<Tile> = tiles(h).into_iter().map(&mut take).collect();
            v.sort();
            v
        })
        .collect();
    let mut pile: Vec<Option<Tile>> = vec![None; PILE];
    let mut rinshan: Vec<Option<Tile>> = vec![None; RINSHAN];
    for (i, t) in pile_at {
        pile[*i] = Some(take(tiles(t)[0]));
    }
    for (i, t) in rinshan_at {
        rinshan[*i] = Some(take(tiles(t)[0]));
    }
    let dora = vec![take(tiles("P")[0])];
    let ura = vec![take(tiles("F")[0])];
    let mut rest = pool.into_iter();
    let mut fill = |v: Vec<Option<Tile>>| -> Vec<Tile> {
        v.into_iter()
            .map(|x| x.unwrap_or_else(|| rest.next().expect("enough tiles")))
            .collect()
    };
    let pile = fill(pile);
    let rinshan = fill(rinshan);
    assert!(rest.next().is_none());
    Wall::new(haipai, pile, dora, ura).with_rinshan(rinshan)
}

fn kyoku(r: Rules, w: Wall) -> Kyoku {
    Kyoku::new(
        Arc::new(r),
        KyokuSetup::new(0, 0, 0, 0, 0, vec![35000; 3], w),
    )
}

/// 通常のツモ（嶺上でない）の牌の列と、嶺上のツモの牌の列
fn draws(k: &Kyoku) -> (Vec<Tile>, Vec<Tile>) {
    let (mut normal, mut rinshan) = (Vec::new(), Vec::new());
    for e in k.events() {
        if let Event::Tsumo {
            pai, rinshan: r, ..
        } = e
        {
            if *r {
                rinshan.push(*pai);
            } else {
                normal.push(*pai);
            }
        }
    }
    (normal, rinshan)
}

fn dora_events(k: &Kyoku) -> Vec<Tile> {
    k.events()
        .iter()
        .filter_map(|e| match e {
            Event::Dora { dora_indicator } => Some(*dora_indicator),
            _ => None,
        })
        .collect()
}

fn exhaustive(k: &Kyoku) -> bool {
    k.events()
        .iter()
        .any(|e| matches!(e, Event::Ryukyoku(r) if r.reason.as_str() == "exhaustive"))
}

const OYA_ANKAN: &str = "1p 1p 1p 1p 2s 3s 9m 9m S S W C C";
const J1: &str = "1m 1m 9m 2p 6p 9p 3s 7s S W F F C";
const J2: &str = "9m 1s 4p 8p 2s 6s 9s E E W P P C";

/// 槓なし：通常のツモは pile[0] から pile[54]（海底 ＝ pile[PILE − 1]）まで全部、嶺上牌は引かない
#[test]
fn no_kan_draws_the_whole_pile() {
    let r = rules("");
    let w = wall(&r, [OYA_ANKAN, J1, J2], &[], &[]);
    let pile = w.pile.clone();
    let mut k = kyoku(r, w);
    auto_to_end(&mut k);
    let (normal, rinshan) = draws(&k);
    assert_eq!(normal, pile, "通常のツモ ＝ pile の全部（王牌を残さない）");
    assert!(rinshan.is_empty());
    assert!(exhaustive(&k));
}

/// 暗槓 1 回：嶺上牌は rinshan[0]、カンドラ ＝ pile[PILE − 2]（列 c0 の上段）、海底 ＝ pile[PILE − 3]（2 枚手前）。
/// 嶺上を引いても海底は動かない（通常のツモは PILE − 2 枚）
#[test]
fn ankan_takes_the_last_column_and_rinshan_row() {
    let r = rules("");
    let w = wall(
        &r,
        [OYA_ANKAN, J1, J2],
        &[(0, "7p"), (PILE - 2, "E"), (PILE - 1, "N")],
        &[(0, "8s")],
    );
    let pile = w.pile.clone();
    let rin = w.rinshan.clone();
    let mut k = kyoku(r, w);
    assert!(choices(&k, 0).contains(&"ankan:1p".to_string()));
    act(&mut k, 0, "ankan:1p");
    auto_until_seat(&mut k, 0);
    assert_eq!(
        dora_events(&k),
        vec![pile[PILE - 2]],
        "1 回目のカンドラ ＝ pile[len − 2]"
    );
    let (_, rinshan) = draws(&k);
    assert_eq!(rinshan, vec![rin[0]], "嶺上牌は別の列の先頭");
    auto_to_end(&mut k);
    let (normal, _) = draws(&k);
    assert_eq!(
        normal.len(),
        PILE - 2,
        "槓 1 回で通常のツモは 2 枚減る（嶺上の 1 枚では減らない）"
    );
    assert_eq!(normal, pile[..PILE - 2].to_vec());
    assert_eq!(
        *normal.last().unwrap(),
        pile[PILE - 3],
        "海底 ＝ pile[len − 1 − 2k]"
    );
    assert!(exhaustive(&k));
}

/// 北抜きは嶺上牌の別の列から引き、ツモ山の列を外さない（海底は動かない）。嶺上牌を使い切ったら北抜きはできない
#[test]
fn kita_uses_rinshan_row_and_stops_when_it_runs_out() {
    let r = rules_n(2, "");
    // 嶺上 2 枚のルールなので、組み立ての嶺上の列の長さを合わせる
    let hands = ["N N N 2s 3s 4s 9m 9m S S W C C", J1, J2];
    let mut w = wall(&rules(""), hands, &[], &[(0, "7p"), (1, "8p")]);
    // 嶺上 12 枚のうち 3 枚目以降をツモ山の先頭に回し、嶺上を 2 枚にする（牌の合計は同じ）
    let extra: Vec<Tile> = w.rinshan.drain(2..).collect();
    let mut pile = extra;
    pile.append(&mut w.pile);
    w.pile = pile;
    let first = w.pile[0];
    let mut k = kyoku(r, w);
    act(&mut k, 0, "kita");
    auto_until_seat(&mut k, 0);
    act(&mut k, 0, "kita");
    auto_until_seat(&mut k, 0);
    let (normal, rinshan) = draws(&k);
    assert_eq!(normal, vec![first]);
    assert_eq!(rinshan, tiles("7p 8p"));
    assert!(
        dora_events(&k).is_empty(),
        "北抜きでカンドラはめくらない（kan_dora_on_kita = false）"
    );
    assert!(
        !choices(&k, 0).contains(&"kita".to_string()),
        "嶺上牌を使い切ったら北抜きはできない: {:?}",
        choices(&k, 0)
    );
}

/// カンドラの列（pile の末尾の 2 枚）の上段がもう引かれていたら（通常のツモの残り 1）、`no_kan` では暗槓できない
#[test]
fn no_kan_when_the_kan_dora_column_is_drawn() {
    // 席 2 が 1p を 3 枚持ち、4 枚目は pile[PILE − 2]（席 2 が引く：PILE − 2 ＝ 53、53 % 3 ＝ 2）。引いた後の通常のツモの残り 1
    let s2 = "1p 1p 1p 1m 3p 7p 9p 2s 8s 9s S W C";
    let s0 = "9m 9m 3p 3p 5s 6s 7s E E S N W F";
    let s1 = "2p 2p 9m 4p 6p 8p 1s 4s 9s W P C C";
    assert_eq!((PILE - 2) % 3, 2);
    let r = rules("");
    let w = wall(&r, [s0, s1, s2], &[(PILE - 2, "1p")], &[]);
    let pile = w.pile.clone();
    let mut k = kyoku(r, w);
    while !k.is_done() {
        let at = k
            .decisions()
            .iter()
            .find(|d| d.seat == 2)
            .map(|d| d.choices.clone());
        if let Some(c) = at {
            assert!(
                !c.iter().any(|a| a.to_string().starts_with("ankan")),
                "no_kan: 列が引かれた後は暗槓できない"
            );
        }
        auto(&mut k);
    }
    assert!(dora_events(&k).is_empty());
    // 席 2 が pile[PILE − 2]（4 枚目の 1p）を引いたことを確かめる（その場面で暗槓が出なかった）
    let tsumo: Vec<(u8, Tile)> = k
        .events()
        .iter()
        .filter_map(|e| match e {
            Event::Tsumo {
                actor,
                pai,
                rinshan: false,
            } => Some((*actor, *pai)),
            _ => None,
        })
        .collect();
    assert_eq!(tsumo.len(), PILE);
    assert_eq!(tsumo[PILE - 2], (2, pile[PILE - 2]));
}

/// 同じ場面で `kan_without_dora` なら暗槓でき、カンドラ・カン裏はなく、ツモ山の列を外さない（海底は pile[PILE − 1] のまま）
#[test]
fn kan_without_dora_when_the_column_is_drawn() {
    let s2 = "1p 1p 1p 1m 3p 7p 9p 2s 8s 9s S W C";
    let s0 = "9m 9m 3p 3p 5s 6s 7s E E S N W F";
    let s1 = "2p 2p 9m 4p 6p 8p 1s 4s 9s W P C C";
    let r = rules("kan_dora_column_drawn = 'kan_without_dora'");
    let w = wall(&r, [s0, s1, s2], &[(PILE - 2, "1p")], &[(0, "8p")]);
    let pile = w.pile.clone();
    let mut k = kyoku(r, w);
    let mut kanned = false;
    while !k.is_done() {
        let can = k
            .decisions()
            .iter()
            .any(|d| d.seat == 2 && d.choices.iter().any(|a| a.to_string() == "ankan:1p"));
        if can && !kanned {
            act(&mut k, 2, "ankan:1p");
            kanned = true;
        } else {
            auto(&mut k);
        }
    }
    assert!(kanned);
    assert!(dora_events(&k).is_empty(), "この槓のカンドラはない");
    let (normal, rinshan) = draws(&k);
    assert_eq!(rinshan, tiles("8p"));
    assert_eq!(
        normal, pile,
        "列を外さないので、海底は pile[len − 1] のまま"
    );
}

/// 境目：通常のツモの残りがちょうど 2 枚（列 c0 の 2 枚とも残っている）なら `no_kan` でも暗槓でき、その列がカンドラ・カン裏になり、
/// 通常のツモはそこで終わる（残り 0）
#[test]
fn kan_with_exactly_the_column_left() {
    // 席 1 が 2p を 3 枚、4 枚目は pile[PILE − 3]（席 1 が引く：52 % 3 ＝ 1）。引いた後の残り 2
    let s0 = "9m 9m 3p 3p 5s 6s 7s E E S N W F";
    let s1 = "2p 2p 2p 9m 4p 6p 8p 1s 4s 9s W P C";
    let s2 = "1p 1p 1m 3p 7p 9p 2s 8s 9s S W C C";
    assert_eq!((PILE - 3) % 3, 1);
    let r = rules("");
    let w = wall(
        &r,
        [s0, s1, s2],
        &[(PILE - 3, "2p"), (PILE - 2, "E"), (PILE - 1, "N")],
        &[(0, "8p")],
    );
    let pile = w.pile.clone();
    let mut k = kyoku(r, w);
    assert!(auto_until_draw(&mut k, PILE - 2));
    assert!(
        choices(&k, 1).contains(&"ankan:2p".to_string()),
        "{:?}",
        choices(&k, 1)
    );
    act(&mut k, 1, "ankan:2p");
    auto_to_end(&mut k);
    assert_eq!(dora_events(&k), vec![pile[PILE - 2]]);
    let (normal, rinshan) = draws(&k);
    assert_eq!(normal, pile[..PILE - 2].to_vec());
    assert_eq!(rinshan, tiles("8p"));
    assert!(exhaustive(&k));
}

/// 通常のツモを `n` 枚引いたところまで既定の行動で進める
fn auto_until_draw(k: &mut Kyoku, n: usize) -> bool {
    for _ in 0..10_000 {
        if k.is_done() {
            return false;
        }
        if draws(k).0.len() == n {
            return true;
        }
        auto(k);
    }
    panic!("no progress")
}

/// イベントの種類の列（種類 `from` が最初に出たところから）
fn types_from(k: &Kyoku, from: &str) -> Vec<&'static str> {
    let t: Vec<&'static str> = k
        .events()
        .iter()
        .map(|e| match e {
            Event::KyokuStart(_) => "kyoku_start",
            Event::Tsumo { .. } => "tsumo",
            Event::Dahai { .. } => "dahai",
            Event::Yokoku { .. } => "yokoku",
            Event::Reach { .. } => "reach",
            Event::ReachAccepted { .. } => "reach_accepted",
            Event::Chi { .. } => "chi",
            Event::Pon { .. } => "pon",
            Event::Daiminkan { .. } => "daiminkan",
            Event::Ankan { .. } => "ankan",
            Event::Kakan { .. } => "kakan",
            Event::Kita { .. } => "kita",
            Event::Dora { .. } => "dora",
            Event::Hora(_) => "hora",
            Event::Ryukyoku(_) => "ryukyoku",
            Event::KyokuEnd(_) => "kyoku_end",
        })
        .collect();
    let i = t.iter().position(|x| *x == from).expect(from);
    t[i..].to_vec()
}

const DMK_S0: &str = "C 1m 9m 2p 6p 9p 3s 7s S W F F P";
const DMK_S1: &str = "C C C 1p 2p 3p 4p 5p 6p 7p 8p 9s 2s";
const DMK_S2: &str = "1m 1m 9m 3p 4p 8p 3s 7s S W F E E";

/// 席 0 の中を席 1 が大明槓 → 嶺上牌 N → 北抜き → 補充の嶺上牌 9m を切り、席 2 のツモまで
fn daiminkan_then_kita(
    kan_dora_on_kita: bool,
) -> (Vec<&'static str>, Vec<Tile>, Vec<Tile>, Vec<Tile>) {
    let r = rules_full(RINSHAN, kan_dora_on_kita, "");
    let w = wall(
        &r,
        [DMK_S0, DMK_S1, DMK_S2],
        &[(0, "E"), (PILE - 2, "8s"), (PILE - 1, "N")],
        &[(0, "N"), (1, "9m")],
    );
    let pile = w.pile.clone();
    let mut k = kyoku(r, w);
    act(&mut k, 0, "dahai:C");
    act(&mut k, 1, "daiminkan");
    act(&mut k, 1, "kita");
    // 北抜きが通る（ロンなし）→ 補充の嶺上ツモ
    assert!(auto_until_seat(&mut k, 1));
    act(&mut k, 1, "dahai:9m:tsumogiri");
    assert!(auto_until_seat(&mut k, 2));
    let t = types_from(&k, "daiminkan")[..7].to_vec();
    (t, dora_events(&k), vec![pile[PILE - 2]], draws(&k).1)
}

/// D-166（オーナー確認 2026-12-12）：`fixed_rinshan` で、大明槓 → 嶺上ツモ → 打牌の前に北抜き なら、後めくりのカンドラは
/// 北抜きの補充の嶺上牌をツモる直前にめくる（天鳳三麻の `dora.kan_dora_on_kita = true` と同じ）。めくるのは槓のときに外した列の上段
/// （pile[len − 2]。槓から北抜きまでにツモ山からは引かないので、めくる時機を変えても列は同じ）。打牌の後にもう一度めくらない
#[test]
fn kita_after_daiminkan_flips_the_kan_dora_before_the_replacement_draw() {
    let (t, dora, column_top, rinshan) = daiminkan_then_kita(true);
    assert_eq!(
        t,
        [
            "daiminkan",
            "tsumo",
            "kita",
            "dora",
            "tsumo",
            "dahai",
            "tsumo"
        ],
        "補充の嶺上ツモの直前にめくり、打牌の後にはめくらない"
    );
    assert_eq!(dora, column_top, "槓のときに外した列の上段");
    assert_eq!(rinshan, tiles("N 9m"));
    // false なら北抜きではめくらず、打牌の後にめくる（列は同じ）
    let (t, dora, column_top, _) = daiminkan_then_kita(false);
    assert_eq!(
        t,
        [
            "daiminkan",
            "tsumo",
            "kita",
            "tsumo",
            "dahai",
            "dora",
            "tsumo"
        ]
    );
    assert_eq!(dora, column_top);
}

/// 加槓 → 嶺上ツモ → 北抜きでも同じ（補充の嶺上ツモの直前にめくる。列は槓のときに外した pile[len − 2]）
#[test]
fn kita_after_kakan_flips_the_kan_dora_before_the_replacement_draw() {
    // 席 0 が 1p を 2 枚持ち、席 1 の 1p をポン → 4 枚目の 1p（pile[4]）を引いて加槓 → 嶺上牌 N → 北抜き → 補充の嶺上牌
    let s0 = "1p 1p 9m 2p 6p 9p 3s 7s S W F F P";
    let s1 = "1p 2s 3s 4s 5s 6s 7s 8s 9s E E W C";
    let s2 = "1m 1m 9m 3p 4p 8p 3s 7s S W F E C";
    let r = rules_full(RINSHAN, true, "");
    let w = wall(
        &r,
        [s0, s1, s2],
        &[
            (0, "C"),
            (1, "9s"),
            (2, "8p"),
            (3, "1m"),
            (4, "1p"),
            (PILE - 2, "5p"),
            (PILE - 1, "N"),
        ],
        &[(0, "N"), (1, "9m")],
    );
    let pile = w.pile.clone();
    let mut k = kyoku(r, w);
    act(&mut k, 0, "dahai:C:tsumogiri");
    assert!(auto_until_seat(&mut k, 1));
    act(&mut k, 1, "dahai:1p");
    act(&mut k, 0, "pon:1p,1p");
    act(&mut k, 0, "dahai:P");
    assert!(auto_until_seat(&mut k, 0));
    act(&mut k, 0, "kakan:1p");
    assert!(auto_until_seat(&mut k, 0));
    act(&mut k, 0, "kita");
    assert!(auto_until_seat(&mut k, 0));
    assert_eq!(
        types_from(&k, "kakan")[..5].to_vec(),
        ["kakan", "tsumo", "kita", "dora", "tsumo"]
    );
    assert_eq!(dora_events(&k), vec![pile[PILE - 2]]);
}

/// 北抜きにロンされたら、その北抜きではめくらない（めくるのは北抜きが通った後、補充の嶺上ツモの直前）
#[test]
fn ron_on_kita_after_daiminkan_reveals_no_kan_dora() {
    // 席 2 は北の単騎待ち（東は場風の役牌）
    let s2 = "1m 1m 1m 2p 3p 4p 5s 6s 7s E E E N";
    let r = rules_full(RINSHAN, true, "");
    let w = wall(
        &r,
        [DMK_S0, DMK_S1, s2],
        &[(0, "W")],
        &[(0, "N"), (1, "9m")],
    );
    let mut k = kyoku(r, w);
    act(&mut k, 0, "dahai:C");
    act(&mut k, 1, "daiminkan");
    act(&mut k, 1, "kita");
    act(&mut k, 2, "ron");
    assert!(k.is_done());
    assert!(dora_events(&k).is_empty(), "ロンされたらめくらない");
    assert_eq!(
        types_from(&k, "daiminkan"),
        ["daiminkan", "tsumo", "kita", "hora", "kyoku_end"]
    );
}
