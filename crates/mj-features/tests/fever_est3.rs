//! フィーバー（`han_linear`）の打点の見込み（est3、x3.rs の `est3`・`linear_est`）が、エンジンの点と同じ向きになること（オーナー 2026-12-26）。
//! 手で組んだ局面（2 巡目にダマか立直、1 巡あけてロン。一発・ダブル立直を付けない）で、
//! 1 翻の昇格（`points.one_han_promote_to`）とリーチのみの出和了の役満（`yaku.riichi_only_ron_yakuman`）を見込みに入れたことを確かめる。

#[path = "../../mj-core/tests/common/fever.rs"]
mod fever;

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::kyoku::Kyoku;
use mj_core::rules::Rules;
use mj_core::scenario::act;
use mj_core::tile::Tile;
use mj_features::obs::{EST3, Observer, RewardInput, TILE_HEAD, YAKU3};

/// 役の欄の数（一般形 0、役満の 2 欄は最後）
const FAMILIES: usize = EST3 / 2;

struct Case {
    what: &'static str,
    hand0: &'static str,
    wait: &'static str,
    /// ダマのロンの、エンジンの翻（昇格・役満の翻の後。ロンできなければ `None`）
    dama_han: Option<u32>,
    /// ダマのロンの見込みを読む役の欄（2 タンヤオ、`FAMILIES - 1` 役満（その前は国士）。役がなければ `None`）
    family: Option<usize>,
}

/// 席 0 は 2 巡目に 9p をツモって 9p を切る（ダマ）か立直する
/// 見込みが本物を超える場面（昇格は翻が増えると下がる）：タンヤオ ＋ 一盃口のロンは本物 2 翻（4 点）だが、タンヤオの欄・一盃口の欄の
/// 見込みはそれぞれ 1 翻 → 昇格 10 翻（一緒に付く役は足さない下限の形のため）
const OVER: &[Case] = &[Case {
    what: "タンヤオ ＋ 一盃口",
    hand0: "2p 2p 3p 3p 4p 4p 2s 3s 4s 6s 6s 8s 8s",
    wait: "8s",
    dama_han: Some(2),
    family: Some(2),
}];

const CASES: &[Case] = &[
    Case {
        what: "タンヤオのみ",
        hand0: "2p 2p 2p 3p 3p 3p 2s 3s 4s 6s 6s 8s 8s",
        wait: "6s",
        dama_han: Some(10),
        family: Some(2),
    },
    Case {
        what: "役なし単騎",
        hand0: "1p 2p 3p 1s 2s 3s 2s 3s 4s 8p 8p 8p 6s",
        wait: "6s",
        dama_han: None,
        family: None,
    },
    Case {
        what: "タンヤオ ＋ 赤 7",
        hand0: "2p 2p 2p 6p 7pr 8p 2s 3s 4s 6s 6s 8s 8s",
        wait: "8s",
        dama_han: Some(2),
        family: Some(2),
    },
    Case {
        what: "タンヤオ ＋ 虹 7",
        hand0: "2p 2p 2p 6p 7pn 8p 2s 3s 4s 6s 6s 8s 8s",
        wait: "6s",
        dama_han: Some(2),
        family: Some(2),
    },
    Case {
        what: "四暗刻単騎",
        hand0: "2p 2p 2p 3p 3p 3p 6p 6p 6p 8s 8s 8s 6s",
        wait: "6s",
        // フィーバーの四暗刻（単騎も）は yakuman.suuankou_han の 30 翻（D-174）
        dama_han: Some(30),
        family: Some(FAMILIES - 1),
    },
    Case {
        what: "緑一色",
        hand0: "2s 3s 4s 2s 3s 4s 6s 6s 6s 8s 8s F F",
        wait: "8s",
        // 四暗刻でない役満は yakuman.han_value の 40 翻
        dama_han: Some(40),
        family: Some(FAMILIES - 1),
    },
    Case {
        what: "7p の暗刻 ＋ タンヤオ",
        hand0: "7pr 7pr 7pn 2p 3p 4p 2s 3s 4s 6s 6s 8s 8s",
        wait: "6s",
        dama_han: Some(4),
        family: Some(2),
    },
];

fn choose(k: &Kyoku, seat: u8, f: impl Fn(&str) -> bool) -> Option<String> {
    k.decisions()
        .iter()
        .find(|d| d.seat == seat)
        .and_then(|d| d.choices.iter().map(|a| a.to_string()).find(|s| f(s)))
}

/// 1 巡目は 3 人とも N をツモ切り、席 0 の 2 巡目のツモが 9p
fn setup(c: &Case) -> Kyoku {
    let h1 = format!("1p 4p 8p 2s 9s S W P F 3p 9p {} 4s", c.wait);
    let draws = format!("N N N 9p C C 5s 9s 9s {}", c.wait);
    let mut k = fever::Setup::new(fever::fever_preset(), [c.hand0, h1.as_str(), fever::J2])
        .draws(&draws)
        .dora("S")
        .kyoku();
    for seat in 0..3u8 {
        act(&mut k, seat, "dahai:N:tsumogiri");
    }
    k
}

/// 席 0 が 9p を切る（`riichi` なら立直）→ 1 巡あける → 席 1 が待ちの牌を切る → 席 0 がロン。席 0 の得た点（ロンできなければ 0）
fn ron_points(c: &Case, riichi: bool) -> Option<i64> {
    let mut k = setup(c);
    let pre = if riichi { "reach:" } else { "dahai:" };
    let a = choose(&k, 0, |s| {
        s == format!("{pre}9p") || s == format!("{pre}9p:tsumogiri")
    })?;
    act(&mut k, 0, &a);
    act(&mut k, 1, "dahai:C:tsumogiri");
    act(&mut k, 2, "dahai:C:tsumogiri");
    // 立直の後のツモ切りはエンジンが自動で行う（ダマなら 5s をツモ切り）
    if let Some(a) = choose(&k, 0, |s| {
        s.starts_with("dahai:5s") && s.ends_with("tsumogiri")
    }) {
        act(&mut k, 0, &a);
    }
    let d1 = choose(&k, 1, |s| {
        s == format!("dahai:{}", c.wait) || s == format!("dahai:{}:tsumogiri", c.wait)
    })
    .expect("seat 1 discards the wait");
    act(&mut k, 1, &d1);
    // 立直の後の和了はエンジンが自動で行うことがある（その時は判断が出ない）
    if choose(&k, 0, |s| s == "ron").is_some() {
        act(&mut k, 0, "ron");
    }
    Some(
        k.events()
            .iter()
            .find_map(|e| match e {
                Event::Hora(h) => Some(i64::from(h.deltas[0])),
                _ => None,
            })
            .unwrap_or(0),
    )
}

/// 9p を切った後の手の est3（席 0 の 2 巡目の判断。立直していない）：［ダマのロン（その局面の役の欄 `family`）、立直のロン（一般形の欄）］の翻
fn est_dama_riichi(obs_rules: &Rules, c: &Case) -> (u32, u32) {
    let k = setup(c);
    let obs = Observer::new(obs_rules);
    let per = obs.tile_x3_per();
    let d = k.decisions().iter().find(|d| d.seat == 0).unwrap().clone();
    let (_, x3) = obs.observe_with_x3(k.events(), 0, &d.choices, &RewardInput::default());
    let t: Tile = "9p".parse().unwrap();
    let wi = mj_features::wide::wide_tile_index(t) as u8;
    let r = x3
        .tile_ids
        .iter()
        .position(|&i| i == wi)
        .expect("row of 9p");
    let est = &x3.tile_x[r * per + TILE_HEAD + YAKU3..r * per + TILE_HEAD + YAKU3 + EST3];
    let han = |x: f32| (x * 10.0).round() as u32;
    let dama = c.family.map_or(0, |i| han(est[2 * i]));
    (dama, han(est[0]))
}

#[test]
fn fever_estimate_follows_promotion_and_riichi_only_yakuman() {
    let rules = fever::fever_preset();
    assert_eq!(rules.points.one_han_promote_to, 10);
    assert!(rules.yaku.riichi_only_ron_yakuman);
    let per_han = i64::from(rules.points.ron_per_han);
    // 昇格とリーチのみの役満を外したルール（観測だけ。局はプリセットのまま）
    let mut plain = rules.clone();
    plain.points.one_han_promote_to = 0;
    plain.yaku.riichi_only_ron_yakuman = false;
    for c in CASES {
        let dama_pts = ron_points(c, false).unwrap();
        // この牌で立直するとフィーバーが発動する局面（7p の暗刻）は、発動の後の進み方が別なので立直のロンは追わない
        let fever = setup(c)
            .fever_reach(
                0,
                Action::Reach {
                    tile: "9p".parse().unwrap(),
                    tsumogiri: false,
                },
            )
            .is_some();
        let riichi_pts = if fever { None } else { ron_points(c, true) };
        let (dama, riichi) = est_dama_riichi(&rules, c);
        eprintln!(
            "{}: est dama {dama} riichi {riichi}, engine dama {dama_pts} riichi {riichi_pts:?}",
            c.what
        );
        match c.dama_han {
            // ダマのロンの見込みは、エンジンの点 ÷ ron_per_han（昇格の後の翻）とちょうど同じ
            Some(h) => {
                assert_eq!(dama_pts, i64::from(h) * per_han, "{}: engine", c.what);
                assert_eq!(dama, h, "{}: est dama", c.what);
            }
            None => assert_eq!((dama, dama_pts), (0, 0), "{}: no yaku", c.what),
        }
        // 立直のロンの見込み（一般形の欄）は、エンジンの翻以下（ほかの役は足さない下限）。リーチのみの役満は 40 でちょうど
        if let Some(rp) = riichi_pts.filter(|&p| p > 0) {
            if c.family == Some(FAMILIES - 1) {
                continue;
            }
            assert!(
                i64::from(riichi) * per_han <= rp,
                "{}: riichi est {riichi} pts {rp}",
                c.what
            );
        }
    }
    // 向き：タンヤオのみはダマ（昇格 10 翻 20 点）＞ 立直（2 翻 4 点）、役なし単騎は立直（役満 80 点）＞ ダマ（ロンできない）
    let order = |r: &Rules, c: &Case| {
        let (d, ri) = est_dama_riichi(r, c);
        d.cmp(&ri)
    };
    let engine = |c: &Case| {
        ron_points(c, false)
            .unwrap()
            .cmp(&ron_points(c, true).unwrap())
    };
    for c in &CASES[..2] {
        assert_eq!(order(&rules, c), engine(c), "{}: direction", c.what);
    }
    // わざと昇格を外すと、タンヤオのみはダマ 1 翻 ＝ 立直 1 翻になり向きが崩れる
    assert_ne!(
        order(&plain, &CASES[0]),
        engine(&CASES[0]),
        "without promotion the direction must break"
    );
    // リーチのみの出和了の役満：見込みは 40 翻（エンジンは 40 翻 × ron_per_han）。外すと 1 翻
    assert_eq!(est_dama_riichi(&rules, &CASES[1]).1, 40);
    assert_eq!(est_dama_riichi(&plain, &CASES[1]).1, 1);
    assert_eq!(ron_points(&CASES[1], true), Some(40 * per_han));
    // 7p の暗刻は、この牌で立直すればフィーバーが発動する（発動の欄は est3 と別。`fever_reach`）
    let k = setup(CASES.iter().find(|c| c.what.starts_with("7p")).unwrap());
    let t: Tile = "9p".parse().unwrap();
    assert!(
        k.fever_reach(
            0,
            Action::Reach {
                tile: t,
                tsumogiri: false
            }
        )
        .is_some()
    );
}

/// 牌譜の和了の役 → 見込みの欄（obs_x3.rs の est_family_has のうち、ここの局面に出るもの）
fn families_of(y: mj_core::yaku::Yaku) -> Option<usize> {
    use mj_core::yaku::Yaku::*;
    Some(match y {
        Riichi | DoubleRiichi => 0,
        Chiitoitsu => 1,
        Tanyao => 2,
        Pinfu => 4,
        Iipeikou => 5,
        Toitoi => 11,
        Sanankou => 12,
        Honitsu => 15,
        Chinitsu => 16,
        _ => return None,
    })
}

/// 見込みが本物を超えてよいのは昇格とリーチのみの役満の所だけ（オーナー 2026-12-26）：席 0 のダマのロンの判断の見込み（state の est3）を、
/// 昇格・役満を外したルールの見込み（plain）と比べる。plain は例外なしに本物の昇格の前の翻以下。もとの見込みが plain と違うのは
/// plain が 1 翻で、もとが昇格（10）か一般形のリーチのみの役満のときだけ。本物を超えた欄の一覧を返す
fn over_real(obs_rules: &Rules, plain_rules: &Rules, c: &Case) -> Vec<(&'static str, usize)> {
    let mut k = setup(c);
    let a = choose(&k, 0, |s| s == "dahai:9p" || s == "dahai:9p:tsumogiri").unwrap();
    act(&mut k, 0, &a);
    act(&mut k, 1, "dahai:C:tsumogiri");
    act(&mut k, 2, "dahai:C:tsumogiri");
    if let Some(a) = choose(&k, 0, |s| {
        s.starts_with("dahai:5s") && s.ends_with("tsumogiri")
    }) {
        act(&mut k, 0, &a);
    }
    let d1 = choose(&k, 1, |s| {
        s == format!("dahai:{}", c.wait) || s == format!("dahai:{}:tsumogiri", c.wait)
    })
    .unwrap();
    act(&mut k, 1, &d1);
    let d = k
        .decisions()
        .iter()
        .find(|d| d.seat == 0)
        .expect("ron decision")
        .clone();
    assert!(d.choices.contains(&Action::Ron), "{}: dama ron", c.what);
    let est_at = 13 + YAKU3;
    let est = |r: &Rules| {
        let (_, x) =
            Observer::new(r).observe_with_x3(k.events(), 0, &d.choices, &RewardInput::default());
        x.state_x[est_at..est_at + EST3].to_vec()
    };
    let (e1, e0) = (est(obs_rules), est(plain_rules));
    act(&mut k, 0, "ron");
    let h = k
        .events()
        .iter()
        .find_map(|e| match e {
            Event::Hora(h) => Some(h.clone()),
            _ => None,
        })
        .unwrap();
    let promote = obs_rules.points.one_han_promote_to;
    let limit = h.limit == mj_core::yaku::Limit::Yakuman;
    let real_raw = if limit {
        mj_core::yaku::yakuman_base(obs_rules, &h.yaku).clamp(0, 40) as u8
    } else {
        h.han.min(40)
    };
    let real = if !limit && h.han == 1 && promote > 0 {
        promote
    } else {
        real_raw
    };
    let mut over = Vec::new();
    for f in h.yaku.iter().filter_map(|y| families_of(y.yaku)) {
        let (e, ep) = (
            (e1[2 * f] * 10.0).round() as u8,
            (e0[2 * f] * 10.0).round() as u8,
        );
        assert!(
            ep <= real_raw,
            "{} family {f}: plain est {ep} real raw {real_raw}",
            c.what
        );
        if e != ep {
            assert!(
                ep == 1 && (e == promote || (f == 0 && e == obs_rules.yakuman.han_value.min(40))),
                "{} family {f}: est {e} plain {ep}: only promotion / riichi-only may differ",
                c.what
            );
        }
        if e > real {
            over.push((c.what, f));
        } else {
            assert!(e <= real, "{} family {f}: est {e} real {real}", c.what);
        }
    }
    over
}

#[test]
fn fever_estimate_exceeds_the_real_win_only_by_promotion() {
    let rules = fever::fever_preset();
    let mut plain = rules.clone();
    plain.points.one_han_promote_to = 0;
    plain.yaku.riichi_only_ron_yakuman = false;
    let mut over = Vec::new();
    for c in CASES.iter().chain(OVER).filter(|c| c.dama_han.is_some()) {
        over.extend(over_real(&rules, &plain, c));
    }
    // 本物を超えたのは、タンヤオ ＋ 一盃口（本物 2 翻）のタンヤオの欄・一盃口の欄の昇格（1 → 10）だけ
    assert_eq!(
        over,
        vec![("タンヤオ ＋ 一盃口", 2), ("タンヤオ ＋ 一盃口", 5)]
    );
    assert_eq!(
        ron_points(&OVER[0], false),
        Some(2 * i64::from(rules.points.ron_per_han))
    );
}
