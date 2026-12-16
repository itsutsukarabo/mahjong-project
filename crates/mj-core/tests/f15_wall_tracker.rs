//! 山の進みを公開のイベントだけから数える部品 [`WallTracker`] が、全部の判断でエンジンと同じこと（オーナー 2026-12-16）。
//! - 通常のツモの残り ＝ `Kyoku::live_remaining`
//! - まだ山にある牌：部品の位置で `KyokuStart` の山を切ると、種類ごとの枚数が `Kyoku::wall_counts` と同じ（嶺上牌の列の残りも）
//!
//! 嶺上牌を引く場面（抜き・暗槓・加槓・大明槓）を多く通すため、抜き・槓は選べるときに必ず選ぶ。

use mj_core::action::Action;
use mj_core::event::{Event, KyokuStart};
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::Kyoku;
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{NUM_KINDS, Tile};
use mj_core::wall_layout::WallTracker;
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

#[derive(Default, Debug)]
struct Seen {
    points: usize,
    after_nuki: usize,
    after_kan: usize,
    min_live: usize,
}

fn counts<'a>(tiles: impl IntoIterator<Item = &'a Tile>) -> [u8; NUM_KINDS] {
    let mut c = [0; NUM_KINDS];
    for t in tiles {
        c[t.kind().index()] += 1;
    }
    c
}

fn compare(k: &Kyoku, seen: &mut Seen) {
    let mut w = WallTracker::new(k.rules());
    let mut start: Option<&KyokuStart> = None;
    let (mut nuki, mut kan, mut revealed) = (0, 0, 1);
    for e in k.events() {
        match e {
            Event::KyokuStart(s) => start = Some(s),
            Event::Tsumo { rinshan, .. } => w.draw(*rinshan),
            Event::Ankan { .. } | Event::Kakan { .. } | Event::Daiminkan { .. } => {
                w.kan();
                kan += 1;
            }
            Event::Kita { .. } => nuki += 1,
            Event::Dora { .. } => revealed += 1,
            _ => {}
        }
    }
    let s = start.expect("kyoku_start");
    let at = format!("nuki {nuki} kan {kan} event {}", k.events().len());
    let live = w.live_remaining();
    assert_eq!(live, k.live_remaining(), "{at}");

    let left = w.pile_left();
    let live_end = left.start + live;
    let (want_live, want_dead) = k.wall_counts();
    assert_eq!(counts(&s.pile[left.start..live_end]), want_live, "{at}");
    // 王牌の側：`pile` の残りの末尾・めくれていない表示牌・裏・嶺上牌の列の残り。`fixed_rinshan` の槓で外れたカンドラの列は、
    // 上段が表示牌、下段がカン裏（1 回目の槓が一番後ろ）
    let mut inds = s.dora_indicators.clone();
    let mut uras = s.ura_indicators.clone();
    if !s.rinshan.is_empty() {
        for i in (left.end..s.pile.len()).step_by(2).rev() {
            inds.push(s.pile[i]);
            uras.push(s.pile[i + 1]);
        }
    }
    let dead = counts(
        s.pile[live_end..left.end]
            .iter()
            .chain(&inds[revealed..])
            .chain(&uras)
            .chain(&s.rinshan[w.rinshan_used()..]),
    );
    assert_eq!(dead, want_dead, "{at}");
    assert_eq!(
        w.rinshan_left(),
        usize::from(k.rules().wall.rinshan_max) - nuki_and_kan_draws(k),
        "{at}"
    );

    seen.points += k.decisions().len();
    seen.after_nuki += usize::from(nuki > 0);
    seen.after_kan += usize::from(kan > 0);
    seen.min_live = seen.min_live.min(live);
}

fn nuki_and_kan_draws(k: &Kyoku) -> usize {
    k.events()
        .iter()
        .filter(|e| matches!(e, Event::Tsumo { rinshan: true, .. }))
        .count()
}

fn check(rules: &Rules, seeds: std::ops::Range<u64>) {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut seen = Seen {
        min_live: usize::MAX,
        ..Seen::default()
    };
    for seed in seeds {
        let mut rng = ChaCha8Rng::seed_from_u64(seed);
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        while !g.is_over() {
            let k = g.current_kyoku();
            compare(k, &mut seen);
            let acts: Vec<(u8, Action)> = g
                .decisions()
                .iter()
                .map(|d| {
                    let win = d
                        .choices
                        .iter()
                        .any(|a| matches!(a, Action::Ron | Action::Tsumo));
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
    }
    eprintln!("{seen:?}");
    assert!(
        seen.after_nuki > 100 && seen.after_kan > 100 && seen.min_live == 0,
        "{seen:?}"
    );
}

#[test]
fn tenhou_sanma() {
    check(&presets::tenhou_sanma(), 0..10);
}

#[test]
fn mjsoul_sanma() {
    check(&presets::mjsoul_sanma(), 0..10);
}

#[test]
fn fever_sanma() {
    check(&presets::fever_sanma(), 0..150);
}

/// カンドラの列がもう引かれていても槓ができるルール（残り 2 枚未満の槓では、列がツモ山から外れない）。
/// プリセットの値（`no_kan`）では通らない枝
#[test]
fn kan_after_the_dora_column_is_drawn() {
    let r = presets::with(
        &presets::fever_sanma(),
        "[wall]\nkan_dora_column_drawn = 'kan_without_dora'",
    );
    check(&r, 0..150);
}
