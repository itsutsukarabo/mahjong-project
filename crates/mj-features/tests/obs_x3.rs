//! 観測の版 3 の足した配列（`Observer::observe_with_x3`、OBS_V3_DESIGN §J）の検査。
//! 1. 長さ・有限、打牌・立直の候補の牌の番号（`tile_ids`）が候補と同じ（小さい順・重なりなし・14 まで）
//! 2. 版 2 と同じ欄（`state_x` の始めの 13 とあと何回ツモれるか、`tile_x` の行の始めの 7、`act_x` の枠ごとの始めの 14、`events_x`）が版 2 と同じ
//! 3. 今の観測（`observe`）は版 3 を作っても変わらない
//! 4. 漏れの検査：隠れた牌（他家の手牌・他家のツモ・山・めくっていない表示牌・裏ドラ）を書き換えても版 3 の配列が同じ
//! 5. §D.3（OBS_V3_DESIGN §J.11 の検査 3）：大明槓・暗槓・加槓・北抜きの枠の待ちの残りが、エンジンの手・待ち・見えない枚数から数えた値と同じ。
//!    切れる牌の印・形を保つ牌の印はエンジンの関数が入るまで 0、ポン・ほかの枠の待ちの残りも 0

use mj_bots::RuleBot;
use mj_core::action::Action;
use mj_core::agari::{Forms, mask_kinds};
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::YAKU_DIST;
use mj_core::rules::{Rules, presets};
use mj_core::tile::{NUM_KINDS, Tile};
use mj_core::wall::uniform_below;
use mj_features::obs::{
    ACT_X_PER, ACT_X3_PER, EST3, Observer, REV3, RewardInput, STATE_X, STATE_X3, TILE_HEAD,
    TILE_X_PER, TILE_X_PER_WIDE, TILE_X3_ROWS, YAKU3,
};
use mj_features::wide::is_wide;
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

fn random_tile(rng: &mut ChaCha8Rng, rules: &Rules) -> Tile {
    let all = mj_core::wall::tile_multiset(&rules.tiles);
    all[uniform_below(rng, all.len() as u32) as usize]
}

/// 席 `seat` から見えない牌を書き換えたイベント列（`obs_x.rs` と同じ）
fn hide_shuffled(events: &[Event], seat: u8, rules: &Rules, rng: &mut ChaCha8Rng) -> Vec<Event> {
    events
        .iter()
        .map(|e| match e {
            Event::KyokuStart(s) => {
                let mut s = s.clone();
                for (p, h) in s.tehais.iter_mut().enumerate() {
                    if p != usize::from(seat) {
                        for t in h.iter_mut() {
                            *t = random_tile(rng, rules);
                        }
                    }
                }
                for t in s.pile.iter_mut() {
                    *t = random_tile(rng, rules);
                }
                for t in s.rinshan.iter_mut() {
                    *t = random_tile(rng, rules);
                }
                for t in s.dora_indicators.iter_mut().skip(1) {
                    *t = random_tile(rng, rules);
                }
                for t in s.ura_indicators.iter_mut() {
                    *t = random_tile(rng, rules);
                }
                Event::KyokuStart(s)
            }
            Event::Tsumo { actor, rinshan, .. } if *actor != seat => Event::Tsumo {
                actor: *actor,
                pai: random_tile(rng, rules),
                rinshan: *rinshan,
            },
            other => other.clone(),
        })
        .collect()
}

/// 槓・北抜きの後（嶺上牌を引く前）の 13 枚の形の待ちの見えない枚数 ÷ 12（聴牌でなければ 0）。エンジンの手と見えない枚数から数える。
/// 枠は `act_x` の大明槓 7・暗槓 8・加槓 9・北抜き 10（広い卓の北以外の抜きは見ない）
fn kan_waits(
    k: &mj_core::kyoku::Kyoku,
    forms: &Forms,
    seat: u8,
    a: &Action,
) -> Option<(usize, f32)> {
    let sv = k.seat_view(seat);
    let mut h = sv.hand;
    let (sl, kind, n, closed) = match a {
        Action::Daiminkan => {
            let t = k.events().iter().rev().find_map(|e| match e {
                Event::Dahai { pai, .. } => Some(*pai),
                _ => None,
            })?;
            (7, t.kind(), 3, false)
        }
        Action::Ankan(x) => (8, *x, 4, sv.closed),
        Action::Kakan(t) => (9, t.kind(), 1, sv.closed),
        Action::Kita => (10, mj_core::tile::TileKind::new(30)?, 1, sv.closed),
        _ => return None,
    };
    h[kind.index()] = h[kind.index()].checked_sub(n)?;
    let unseen = k.unseen_counts(seat);
    let left: u32 = mask_kinds(forms.waits(&h, closed))
        .map(|w| u32::from(unseen[w.index()]))
        .sum();
    Some((sl, left as f32 / 12.0))
}

/// 判断の数、0 でない役の距離の欄のあった候補の行の数、0 でない点差の条件の行の数、0 でない逆転条件の判断の数
fn check(rules: Rules, games: u64, leak_every: usize) -> (usize, usize, usize, usize) {
    let bot = RuleBot::new(&rules);
    let obs = Observer::new(&rules);
    let reward = RewardInput::default();
    let wide = is_wide(&rules);
    let per = obs.tile_x3_per();
    let per2 = if wide { TILE_X_PER_WIDE } else { TILE_X_PER };
    let slots = obs.act_x3_slots();
    let mut rng = ChaCha8Rng::seed_from_u64(0x0b3);
    let forms = Forms::of(&rules);
    let (mut points, mut rows, mut outlook, mut rev) = (0, 0, 0, 0);
    let (mut kans, mut kan_waits_nonzero) = (0, 0);
    // 逆転条件の始まり（state_x3 の後ろの 45）
    let rev_at = STATE_X3 - REV3;
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(0x0b3_0000 + seed));
        while !g.is_over() {
            let k = g.current_kyoku();
            let mut acts = Vec::new();
            for d in g.decisions() {
                points += 1;
                let events = k.events();
                let (o3, x3) = obs.observe_with_x3(events, d.seat, &d.choices, &reward);
                let (o2, x2) = obs.observe_with_x(events, d.seat, &d.choices, &reward);
                // 3：今の観測は同じ
                assert_eq!(o3, o2);
                assert_eq!(o3, obs.observe(events, d.seat, &d.choices, &reward));
                // 1：長さ・有限
                assert_eq!(x3.state_x.len(), STATE_X3);
                assert_eq!(x3.tile_x.len(), x3.tile_ids.len() * per);
                assert_eq!(x3.act_x.len(), slots * ACT_X3_PER);
                assert!(
                    x3.state_x
                        .iter()
                        .chain(&x3.tile_x)
                        .chain(&x3.act_x)
                        .all(|x| x.is_finite())
                );
                // 候補の牌の番号：版 2 の tile_x の 0 でない行と同じ並び（版 2 は候補でない行が 0）
                assert!(x3.tile_ids.len() <= TILE_X3_ROWS);
                assert!(x3.tile_ids.windows(2).all(|w| w[0] < w[1]));
                let cand2: Vec<u8> = (0..x2.tile_x.len() / per2)
                    .filter(|&i| {
                        x2.tile_x[i * per2..(i + 1) * per2]
                            .iter()
                            .any(|&x| x != 0.0)
                    })
                    .map(|i| i as u8)
                    .collect();
                for i in &cand2 {
                    assert!(x3.tile_ids.contains(i), "candidate row {i} missing");
                }
                let has_cut = d
                    .choices
                    .iter()
                    .any(|a| matches!(a, Action::Dahai { .. } | Action::Reach { .. }));
                assert_eq!(x3.tile_ids.is_empty(), !has_cut);
                // 2：版 2 と同じ欄
                assert_eq!(x3.state_x[..13], x2.state_x[..13]);
                assert_eq!(x3.state_x[13 + 20 + 38], x2.state_x[STATE_X - 1]);
                assert_eq!(x3.events_x, x2.events_x);
                for (r, &i) in x3.tile_ids.iter().enumerate() {
                    let i = usize::from(i);
                    assert_eq!(
                        x3.tile_x[r * per..r * per + TILE_HEAD],
                        x2.tile_x[i * per2..i * per2 + TILE_HEAD],
                        "tile row {i}"
                    );
                    if wide {
                        assert_eq!(
                            x3.tile_x[r * per + per - 2..(r + 1) * per],
                            x2.tile_x[(i + 1) * per2 - 2..(i + 1) * per2]
                        );
                    }
                    let y = &x3.tile_x[r * per + TILE_HEAD..r * per + TILE_HEAD + 19];
                    rows += usize::from(y.iter().any(|&x| x != 0.0));
                    // 点差の条件 40：ダブル立直を見ない間は、版 2 の tile_x の同じ 40 欄と同じ（OBS_V3_DESIGN §J.9）
                    let o3 = r * per + TILE_HEAD + YAKU3 + EST3;
                    let o2 = i * per2 + TILE_HEAD + YAKU_DIST;
                    assert_eq!(
                        x3.tile_x[o3..o3 + 40],
                        x2.tile_x[o2..o2 + 40],
                        "outlook row {i}"
                    );
                    outlook += usize::from(x3.tile_x[o3..o3 + 40].iter().any(|&x| x != 0.0));
                }
                let rv = &x3.state_x[rev_at..];
                assert!(rv.iter().all(|&x| (0.0..=1.0).contains(&x)));
                rev += usize::from(rv.iter().any(|&x| x != 0.0));
                for sl in 0..slots {
                    assert_eq!(
                        x3.act_x[sl * ACT_X3_PER..sl * ACT_X3_PER + ACT_X_PER],
                        x2.act_x[sl * ACT_X_PER..(sl + 1) * ACT_X_PER]
                    );
                }
                // 5：§D.3 の 69 欄（切れる牌の印 34・形を保つ牌の印 34・待ちの残り 1）
                let mut want = vec![0f32; slots];
                let mut seen = vec![false; slots];
                for a in &d.choices {
                    let sl = match a {
                        Action::Daiminkan => 7,
                        Action::Ankan(_) => 8,
                        Action::Kakan(_) => 9,
                        Action::Kita => 10,
                        _ => continue,
                    };
                    if std::mem::replace(&mut seen[sl], true) {
                        continue;
                    }
                    if let Some((_, w)) = kan_waits(k, &forms, d.seat, a) {
                        want[sl] = w;
                        kans += 1;
                        kan_waits_nonzero += usize::from(w > 0.0);
                    }
                }
                let kita_tile = d.choices.iter().any(|a| matches!(a, Action::KitaTile(_)));
                for sl in 0..slots {
                    let call = &x3.act_x[sl * ACT_X3_PER + ACT_X_PER..(sl + 1) * ACT_X3_PER];
                    assert!(
                        call[..2 * NUM_KINDS].iter().all(|&x| x == 0.0),
                        "marks slot {sl}"
                    );
                    if !(kita_tile && sl >= 15) {
                        assert_eq!(
                            call[2 * NUM_KINDS],
                            want[sl],
                            "kan waits slot {sl} game {seed}"
                        );
                    }
                }
                // 4：漏れ
                if leak_every > 0 && points % leak_every == 0 {
                    let hidden = hide_shuffled(events, d.seat, &rules, &mut rng);
                    let (_, xh) = obs.observe_with_x3(&hidden, d.seat, &d.choices, &reward);
                    assert_eq!(x3, xh, "leak at game {seed}");
                }
                acts.push((d.seat, bot.choose(k, d)));
            }
            g.step(&acts).expect("legal");
        }
    }
    eprintln!("kan/kita slots {kans} tenpai after {kan_waits_nonzero}");
    (points, rows, outlook, rev)
}

#[test]
fn version_3_arrays_keep_version_2_fields_and_do_not_leak() {
    let full = std::env::var_os("MJ_FULL").is_some();
    let games = if full { 40 } else { 2 };
    for (rules, mult) in [
        (presets::tenhou_sanma(), 1),
        (presets::mjsoul_sanma(), 1),
        (presets::fever_sanma(), 8),
    ] {
        let fever = rules.fever.enabled();
        let (points, rows, outlook, rev) = check(rules, games * mult, 5);
        eprintln!("points {points} rows {rows} outlook {outlook} reversal {rev}");
        assert!(
            points > 100 && rows > 100 && outlook > 20,
            "{points} {rows} {outlook}"
        );
        // 逆転条件は三麻の符と翻のルールだけ（フィーバーは han_linear なので 0）
        if fever {
            assert_eq!(rev, 0);
        } else {
            assert!(rev * 2 > points, "{rev} / {points}");
        }
    }
}
