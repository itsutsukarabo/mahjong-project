//! 卓の残り枚数 `TableView.live_remaining` は、どの判断の時点でもエンジンの「通常のツモで引ける残り」と同じ（オーナー 2026-12-16）。
//! 嶺上牌を引く場面（北抜き・牌ごとの抜き・暗槓・加槓・大明槓）を多く通すため、抜き・槓は選べるときに必ず選ぶ。
//! 天鳳三麻・雀魂三麻（嶺上を引くと海底が 1 枚手前に動く）と、フィーバー（`fixed_rinshan`：嶺上では動かず、槓ごとに 2 枚減る）。

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_log::schema::parse_events;
use mj_log::to_jsonl;
use mj_log::view::Replay;
use mj_log::write::{GameMeta, game_log};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

#[derive(Default, Debug)]
struct Seen {
    points: usize,
    /// 直前までにその局で起きた回数で数えた判断の時点
    after_kita: usize,
    after_kan: usize,
    /// 食い違い（種・局・イベント・エンジン・卓）
    wrong: Vec<(u64, i32, usize, usize, u32)>,
}

fn compare(rules: &Rules, seeds: std::ops::Range<u64>) -> Seen {
    let mut seen = Seen::default();
    let calc = ShantenCalc::new(rules.tiles.manzu);
    for seed in seeds {
        let mut rng = ChaCha8Rng::seed_from_u64(seed);
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        let mut want = Vec::new();
        while !g.is_over() {
            let k = g.current_kyoku();
            let ev = k.events();
            let kita = ev.iter().any(|e| matches!(e, Event::Kita { .. }));
            let kan = ev.iter().any(|e| {
                matches!(
                    e,
                    Event::Ankan { .. } | Event::Kakan { .. } | Event::Daiminkan { .. }
                )
            });
            let idx = g.kyokus().count() as i32 - 1;
            want.push((idx, ev.len() - 1, k.live_remaining(), kita, kan));
            let acts: Vec<(u8, Action)> = g
                .decisions()
                .iter()
                .map(|d| {
                    let eager = d.choices.iter().find(|a| {
                        matches!(
                            a,
                            Action::Kita
                                | Action::KitaTile(_)
                                | Action::Ankan(_)
                                | Action::Kakan(_)
                                | Action::Daiminkan
                        )
                    });
                    let win = d
                        .choices
                        .iter()
                        .any(|a| matches!(a, Action::Ron | Action::Tsumo));
                    let a = match eager {
                        Some(a) if !win => *a,
                        _ => greedy_choice(
                            &mut rng,
                            &d.choices,
                            &k.concealed_counts(d.seat),
                            k.melds(d.seat).len() as u8,
                            &calc,
                            30,
                        ),
                    };
                    (d.seat, a)
                })
                .collect();
            g.step(&acts).unwrap();
        }
        let meta = GameMeta::new(
            format!("f15-{seed}"),
            (0..3).map(|i| format!("p{i}")).collect(),
            "0.1.0".into(),
            "test".into(),
        );
        let log = game_log(&g, &meta, &mut |k| format!("{k:032x}"));
        let r = Replay::from_events(parse_events(&to_jsonl(&log)).unwrap()).unwrap();
        for (idx, ei, live, kita, kan) in want {
            let t = &r.kyoku_states(idx).unwrap()[ei];
            assert_eq!((t.kyoku_idx, t.event_idx as usize), (idx, ei));
            seen.points += 1;
            seen.after_kita += usize::from(kita);
            seen.after_kan += usize::from(kan);
            if t.live_remaining as usize != live {
                seen.wrong.push((seed, idx, ei, live, t.live_remaining));
            }
        }
    }
    seen
}

fn check(rules: &Rules, seeds: std::ops::Range<u64>) {
    let s = compare(rules, seeds);
    eprintln!(
        "points {}, after kita {}, after kan {}, wrong {} {:?}",
        s.points,
        s.after_kita,
        s.after_kan,
        s.wrong.len(),
        &s.wrong[..s.wrong.len().min(5)]
    );
    assert!(s.after_kita > 100 && s.after_kan > 100, "{s:?}");
    assert!(s.wrong.is_empty());
}

#[test]
fn tenhou_sanma() {
    check(&presets::tenhou_sanma(), 0..6);
}

#[test]
fn mjsoul_sanma() {
    check(&presets::mjsoul_sanma(), 0..6);
}

#[test]
fn fever_sanma() {
    check(&presets::fever_sanma(), 0..60);
}
