//! 学習の打点の見込み（OBS_V3_DESIGN §B.1 の 1・2）のための 2 つの口：`yaku::form_yaku_han`・`kyoku::han_step_of`。
//! - 本物の和了（自己対戦の全部の和了）の役の翻が、`form_yaku_han(rules, 役, 門前か)` と同じ（翻を書く場所が 1 つになったことの確かめ）
//! - 喰いタンなし（`calls.kuitan = false`）の副露の断么九・門前だけの役の副露は 0
//! - `han_step_of(han, limit)` は、本物の和了の `han_step` と同じ
//!   （和了と点数の計算の結果が 1 ビットも変わらないことは、牌譜の golden・D-147 の A テスト・obs_bench の指紋・差分テストで見る）

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::han_step_of;
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_core::yaku::{Limit, Yaku, form_yaku_han};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

/// 和了できれば和了し、ほかは欲張りの打牌（鳴きは `greedy_choice` のまま）。全部の局のイベント
fn games(rules: &Rules, n: u64) -> Vec<Vec<Event>> {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut out = Vec::new();
    for seed in 0..n {
        let mut rng = ChaCha8Rng::seed_from_u64(seed);
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        while !g.is_over() {
            let k = g.current_kyoku();
            let acts: Vec<(u8, Action)> = g
                .decisions()
                .iter()
                .map(|d| {
                    if let Some(&a) = d
                        .choices
                        .iter()
                        .find(|a| matches!(a, Action::Tsumo | Action::Ron))
                    {
                        return (d.seat, a);
                    }
                    let hand = k.concealed_counts(d.seat);
                    let melds = k.melds(d.seat).len() as u8;
                    (
                        d.seat,
                        greedy_choice(&mut rng, &d.choices, &hand, melds, &calc, 30),
                    )
                })
                .collect();
            g.step(&acts).unwrap();
        }
        out.extend(g.kyokus().map(<[Event]>::to_vec));
    }
    out
}

/// 手の形の役（と七対子）。`form_yaku_han` が翻を返す役
const FORM: [Yaku; 23] = [
    Yaku::Pinfu,
    Yaku::Tanyao,
    Yaku::Iipeikou,
    Yaku::Ryanpeikou,
    Yaku::YakuhaiHaku,
    Yaku::YakuhaiHatsu,
    Yaku::YakuhaiChun,
    Yaku::YakuhaiBakaze,
    Yaku::YakuhaiJikaze,
    Yaku::YakuhaiNorth,
    Yaku::Chanta,
    Yaku::Junchan,
    Yaku::Ittsu,
    Yaku::Sanshoku,
    Yaku::SanshokuDoukou,
    Yaku::Toitoi,
    Yaku::Sanankou,
    Yaku::Sankantsu,
    Yaku::Shousangen,
    Yaku::Honroutou,
    Yaku::Honitsu,
    Yaku::Chinitsu,
    Yaku::Chiitoitsu,
];

#[test]
fn every_real_win_uses_the_one_table() {
    let no_kuitan = presets::with(&presets::tenhou_sanma(), "[calls]\nkuitan = false");
    for (name, rules, n) in [
        ("tenhou-sanma", presets::tenhou_sanma(), 30),
        ("mjsoul-sanma", presets::mjsoul_sanma(), 30),
        ("tenhou-sanma-v1", presets::tenhou_sanma_v1(), 30),
        ("fever-sanma", presets::fever_sanma(), 300),
        ("no-kuitan", no_kuitan, 30),
    ] {
        let (mut wins, mut items, mut open_items, mut steps) = (0, 0, 0, 0);
        for ev in games(&rules, n) {
            for e in &ev {
                let Event::Hora(h) = e else { continue };
                wins += 1;
                let closed = h.melds.iter().all(|m| m.kind == "ankan");
                for y in h.yaku.iter().filter(|y| FORM.contains(&y.yaku)) {
                    assert_eq!(
                        y.han,
                        form_yaku_han(&rules, y.yaku, closed),
                        "{name}: {:?} closed {closed}",
                        y.yaku
                    );
                    items += 1;
                    open_items += u32::from(!closed);
                }
                if h.yakuman == 0 {
                    // 本物の和了の段（han_step と同じ式。ここでは han と limit から引き直す）
                    let s = han_step_of(h.han, h.limit);
                    assert!((1..=9).contains(&s), "{name}");
                    steps += 1;
                }
            }
        }
        eprintln!("{name}: wins {wins}, form yaku {items} (open {open_items}), steps {steps}");
        assert!(wins >= 20 && items >= 20 && open_items >= 5, "{name}");
    }
}

#[test]
fn closed_only_yaku_and_kuitan_are_zero_when_open() {
    let t = presets::tenhou_sanma();
    for y in [
        Yaku::Pinfu,
        Yaku::Iipeikou,
        Yaku::Ryanpeikou,
        Yaku::Chiitoitsu,
    ] {
        assert_eq!(form_yaku_han(&t, y, false), 0, "{y:?}");
        assert!(form_yaku_han(&t, y, true) > 0, "{y:?}");
    }
    assert_eq!(
        form_yaku_han(&t, Yaku::Tanyao, false),
        u8::from(t.calls.kuitan)
    );
    let no = presets::with(&t, "[calls]\nkuitan = false");
    assert_eq!(
        (
            form_yaku_han(&no, Yaku::Tanyao, true),
            form_yaku_han(&no, Yaku::Tanyao, false)
        ),
        (1, 0)
    );
    // 手の形の役でないもの（状況の役・役満）は 0
    for y in [Yaku::Riichi, Yaku::MenzenTsumo, Yaku::Ippatsu, Yaku::Haitei] {
        assert_eq!(
            (form_yaku_han(&t, y, true), form_yaku_han(&t, y, false)),
            (0, 0)
        );
    }
    // ルールで変わる翻（yaku.han）はここから
    let h = t.yaku.han;
    assert_eq!(
        [
            form_yaku_han(&t, Yaku::Chanta, true),
            form_yaku_han(&t, Yaku::Chanta, false),
            form_yaku_han(&t, Yaku::Junchan, true),
            form_yaku_han(&t, Yaku::Junchan, false),
            form_yaku_han(&t, Yaku::Honroutou, true),
            form_yaku_han(&t, Yaku::Honroutou, false),
        ],
        [
            h.chanta_closed,
            h.chanta_open,
            h.junchan_closed,
            h.junchan_open,
            h.honroutou_closed,
            h.honroutou_open,
        ]
    );
}

#[test]
fn han_step_of_follows_the_limit() {
    assert_eq!(
        [0u8, 1, 3, 4, 7].map(|h| han_step_of(h, Limit::None)),
        [1, 1, 3, 4, 4]
    );
    assert_eq!(
        [
            Limit::Mangan,
            Limit::Haneman,
            Limit::Baiman,
            Limit::Sanbaiman
        ]
        .map(|l| han_step_of(6, l)),
        [5, 6, 7, 8]
    );
}
