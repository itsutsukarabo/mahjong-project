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
    /// ダマのロンの、エンジンの翻（昇格の後。役満は `None`）
    dama_han: Option<u32>,
    /// ダマのロンの見込みを読む役の欄（2 タンヤオ、`FAMILIES - 1` 役満（その前は国士）。役がなければ `None`）
    family: Option<usize>,
}

/// 席 0 は 2 巡目に 9p をツモって 9p を切る（ダマ）か立直する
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
        dama_han: None,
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
            None if dama_pts == 0 => assert_eq!(dama, 0, "{}: no yaku", c.what),
            None => assert_eq!(dama, 40, "{}: yakuman", c.what),
        }
        // 立直のロンの見込み（一般形の欄）は、エンジンの翻以下（ほかの役は足さない下限）。リーチのみの役満は 40 でちょうど
        if let Some(rp) = riichi_pts.filter(|&p| p > 0) {
            if dama == 40 {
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
    let k = setup(&CASES[5]);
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
