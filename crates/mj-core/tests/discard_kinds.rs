//! 鳴き・槓・北抜きの後に切れる牌の種類（OBS_V3_DESIGN §J.11 の (a)）と、版 3 の「形を保つ牌」（同 (b)）。
//!
//! 自己対戦（天鳳三麻・雀魂三麻・フィーバー三麻）で次を確かめる。鳴き・槓・北抜きを増やすため、それらは選べれば半分選び、
//! ほかの判断の 1/4 は合法手から無作為に選ぶ。
//! - ポン：ポンの判断の時の `SeatView::discard_kinds_after_pon`（喰い替えは `kuikae_forbidden`、山は `WallTracker`）が、
//!   ポンが通った直後の合法の打牌の種類と**同じ**
//! - 槓・北抜き：嶺上牌を引いた直後の合法の打牌の種類と、嶺上牌を除いた手の `SeatView::discard_kinds_after_kan` ∪ 嶺上牌の種類を比べる。
//!   嶺上牌を引く前の判断なので［近似］。違った場面は、違う元（嶺上牌が抜きドラの牌・打牌のない自動の和了や抜き）ごとに数え、
//!   それ以外の元で違えば落ちる
//! - `WallTracker::can_rinshan_on_turn` が、エンジンの抜けるか（北抜きの選択肢があるか）と同じ
//! - (b) `pon_yaku_lookahead_within` の打牌は切れる牌の中にある。フィーバー三麻では、ほかに切れる牌があれば抜きドラの牌を選ばない
//!   （版 2 の `pon_yaku_lookahead` は抜きドラの牌を選ぶことがあり、その回数も数える。版 2 の値は変えない、D-147）

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::{Kyoku, kita_after_call_ok, kuikae_forbidden, nuki_kinds};
use mj_core::policy::greedy_choice;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{NUM_KINDS, TileKind};
use mj_core::wall::uniform_below;
use mj_core::wall_layout::WallTracker;
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;
use std::collections::BTreeMap;

#[derive(Default, Debug)]
struct Count {
    /// ポンが通った直後（全部一致を確かめる）
    pon: usize,
    /// そのうち抜きドラの決まりで切れない種類があった
    pon_nuki_blocked: usize,
    /// 槓・北抜きの後の嶺上牌の直後
    kan: usize,
    kan_exact: usize,
    /// ［近似］の違い：嶺上牌が抜きドラの牌（抜ける・切れないが嶺上牌で変わる）
    kan_rinshan_nuki: usize,
    /// ［近似］の違い：嶺上牌で打牌のない形になった（自動のツモ和了・フィーバーの人の自動の暗槓・抜き）
    kan_no_discard: usize,
    /// 印そのもの（手出しの打牌の種類）が合法の手出しと同じだった回数と、嶺上牌で打牌がなくなったのに印が 0 でなかった回数
    kan_mark_exact: usize,
    kan_mark_no_discard: usize,
    /// 抜けるかの比べ（ツモの後・ポンの後）
    kita_checked: usize,
    /// (b)：版 3 の形を保つ牌を選んだ回数・版 2 の牌が切れない牌だった回数
    within: usize,
    v2_not_allowed: usize,
    v2_nuki: usize,
}

fn bits(it: impl IntoIterator<Item = usize>) -> u64 {
    it.into_iter().fold(0, |m, i| m | 1 << i)
}

/// 手出しの合法の打牌の種類（嶺上牌の後なら、嶺上牌を除いた手の牌。ツモ切りは入れない）
fn legal_tedashi(choices: &[Action]) -> u64 {
    bits(choices.iter().filter_map(|a| match a {
        Action::Dahai {
            tile,
            tsumogiri: false,
        }
        | Action::Reach {
            tile,
            tsumogiri: false,
        } => Some(tile.kind().index()),
        _ => None,
    }))
}

fn legal_discards(choices: &[Action]) -> u64 {
    bits(choices.iter().filter_map(|a| match a {
        Action::Dahai { tile, .. } | Action::Reach { tile, .. } => Some(tile.kind().index()),
        _ => None,
    }))
}

/// 局の山の進み（観測と同じく、イベントだけから）
fn wall_of(rules: &Rules, events: &[Event]) -> WallTracker {
    let mut w = WallTracker::new(rules);
    for e in events {
        match e {
            Event::Tsumo { rinshan, .. } => w.draw(*rinshan),
            Event::Daiminkan { .. } | Event::Ankan { .. } | Event::Kakan { .. } => w.kan(),
            _ => {}
        }
    }
    w
}

fn riichi_of(events: &[Event], seat: u8) -> bool {
    events
        .iter()
        .any(|e| matches!(e, Event::ReachAccepted { actor, .. } if *actor == seat))
}

/// Dora の行を飛ばした最後のイベント
fn last_play(events: &[Event]) -> Option<&Event> {
    events
        .iter()
        .rev()
        .find(|e| !matches!(e, Event::Dora { .. }))
}

/// 対局の数（`MJ_FULL=1` で 20 倍。DEV_SETUP §6.2.8）
fn games(n: u64) -> u64 {
    if std::env::var("MJ_FULL").is_ok_and(|v| v == "1") {
        n * 20
    } else {
        n
    }
}

fn run(rules: Rules, games: u64) -> Count {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let nuki = nuki_kinds(&rules);
    let mut c = Count::default();
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0xd15c);
        // ポンの判断の時に見積もった、席・鳴く牌の種類ごとの切れる牌の種類
        let mut want_pon: BTreeMap<(u8, usize), u64> = BTreeMap::new();
        while !g.is_over() {
            let k: &Kyoku = g.current_kyoku();
            let ev = k.events();
            let wall = wall_of(&rules, ev);
            let mut acts = Vec::new();
            for d in g.decisions() {
                let legal = legal_discards(&d.choices);
                let has_kita = d
                    .choices
                    .iter()
                    .any(|a| matches!(a, Action::Kita | Action::KitaTile(_)));
                match last_play(ev) {
                    // ポンが通った直後の手番
                    Some(Event::Pon { actor, pai, .. }) if *actor == d.seat => {
                        let want = want_pon
                            .remove(&(d.seat, pai.kind().index()))
                            .expect("見積もったポン");
                        assert_eq!(legal, want, "seed {seed} seat {} pon {pai}", d.seat);
                        c.pon += 1;
                        let hand = k.concealed_counts(d.seat);
                        if bits((0..NUM_KINDS).filter(|&i| hand[i] > 0)) & nuki & !want != 0 {
                            c.pon_nuki_blocked += 1;
                        }
                        let ok = nuki != 0
                            && kita_after_call_ok(
                                &rules,
                                true,
                                &hand,
                                wall.can_rinshan_on_turn(rules.kita.on_haitei),
                            );
                        assert_eq!(has_kita, ok, "seed {seed} seat {} pon {pai}", d.seat);
                        c.kita_checked += 1;
                    }
                    // 嶺上牌を引いた直後（槓・北抜きの後）
                    Some(Event::Tsumo {
                        actor,
                        pai,
                        rinshan: true,
                    }) if *actor == d.seat => {
                        let mut v = k.seat_view(d.seat);
                        let r = pai.kind().index();
                        v.hand[r] -= 1;
                        let pred = v.discard_kinds_after_kan(
                            &rules,
                            riichi_of(ev, d.seat),
                            wall.can_rinshan_on_turn(rules.kita.on_haitei),
                        );
                        c.kan += 1;
                        if legal == pred | 1 << r {
                            c.kan_exact += 1;
                        } else if nuki >> r & 1 == 1 {
                            c.kan_rinshan_nuki += 1;
                        } else if legal == 0 {
                            c.kan_no_discard += 1;
                        }
                        // 印そのもの（嶺上牌を除いた手から切る＝手出しの打牌の種類）は、打牌のある場面ではいつも合法の手出しと同じ
                        if legal != 0 {
                            assert_eq!(
                                legal_tedashi(&d.choices),
                                pred,
                                "seed {seed} seat {} rinshan {pai}: choices {:?}",
                                d.seat,
                                d.choices
                            );
                            c.kan_mark_exact += 1;
                        } else if pred != 0 {
                            c.kan_mark_no_discard += 1;
                        }
                    }
                    // ふつうのツモの後：抜けるかが WallTracker と同じ（打牌の選択肢がない自動の形・立直は除く）
                    Some(Event::Tsumo { actor, .. }) if *actor == d.seat => {
                        let hand = k.concealed_counts(d.seat);
                        let holds = bits((0..NUM_KINDS).filter(|&i| hand[i] > 0)) & nuki != 0;
                        if holds && legal != 0 && !riichi_of(ev, d.seat) {
                            assert_eq!(
                                has_kita,
                                wall.can_rinshan_on_turn(rules.kita.on_haitei),
                                "seed {seed} seat {}",
                                d.seat
                            );
                            c.kita_checked += 1;
                        }
                    }
                    _ => {}
                }
                // ポンの判断：切れる牌の種類の見積もりと、版 3 の形を保つ牌
                let v = k.seat_view(d.seat);
                for a in &d.choices {
                    let Action::Pon(x, _) = a else { continue };
                    let kind = x.kind();
                    let forbidden = kuikae_forbidden(&rules, kind, None);
                    let allowed = v.discard_kinds_after_pon(
                        &rules,
                        kind,
                        forbidden,
                        wall.can_rinshan_on_turn(rules.kita.on_haitei),
                    );
                    want_pon.insert((d.seat, kind.index()), allowed);
                    let look = v.pon_yaku_lookahead_within(&rules, &calc, kind, allowed);
                    if allowed == 0 {
                        assert!(look.is_none());
                        continue;
                    }
                    let look = look.expect("切れる牌がある");
                    let dk = look.discard.index();
                    assert_eq!(allowed >> dk & 1, 1, "seed {seed}: {look:?} {allowed:b}");
                    if !rules.kita.discardable && nuki >> dk & 1 == 1 {
                        assert_eq!(allowed & !nuki, 0, "seed {seed}: 抜きドラの牌を選んだ");
                    }
                    c.within += 1;
                    let v2 = v.pon_yaku_lookahead(&rules, &calc, kind).expect("対子");
                    let d2 = v2.discard.index();
                    c.v2_not_allowed += usize::from(allowed >> d2 & 1 == 0);
                    c.v2_nuki += usize::from(nuki >> d2 & 1 == 1 && allowed >> d2 & 1 == 0);
                }
                let special = d.choices.iter().find(|a| {
                    matches!(
                        a,
                        Action::Pon(..)
                            | Action::Daiminkan
                            | Action::Ankan(_)
                            | Action::Kakan(_)
                            | Action::Kita
                            | Action::KitaTile(_)
                    )
                });
                let a = match special {
                    Some(a) if uniform_below(&mut rng, 2) == 0 => *a,
                    _ if uniform_below(&mut rng, 4) == 0 => {
                        d.choices[uniform_below(&mut rng, d.choices.len() as u32) as usize]
                    }
                    _ => greedy_choice(
                        &mut rng,
                        &d.choices,
                        &k.concealed_counts(d.seat),
                        k.melds(d.seat).len() as u8,
                        &calc,
                        30,
                    ),
                };
                acts.push((d.seat, a));
            }
            // 通らなかったポン（ほかの人のロンなど）の見積もりは捨てる
            g.step(&acts).expect("legal step");
            if !matches!(
                last_play(g.current_kyoku().events()),
                Some(Event::Pon { .. })
            ) {
                want_pon.clear();
            }
        }
    }
    eprintln!("{c:?}");
    assert!(c.pon >= 50 && c.kan >= 20 && c.within >= 50, "{c:?}");
    c
}

#[test]
fn discard_kinds_match_the_engine_tenhou_sanma() {
    let c = run(presets::tenhou_sanma(), games(40));
    assert_eq!(c.pon_nuki_blocked + c.v2_nuki, 0, "{c:?}");
}

#[test]
fn discard_kinds_match_the_engine_mjsoul_sanma() {
    let c = run(presets::mjsoul_sanma(), games(40));
    assert_eq!(c.pon_nuki_blocked + c.v2_nuki, 0, "{c:?}");
}

/// フィーバー三麻は抜きドラの牌を切れない（`kita.discardable = false`）。版 2 の先読みが抜きドラの牌を選ぶ場面があり、版 3 は選ばない
#[test]
fn discard_kinds_match_the_engine_fever_sanma() {
    let c = run(presets::fever_sanma(), games(150));
    assert!(c.pon_nuki_blocked > 0 && c.v2_nuki > 0, "{c:?}");
}

/// 版 2 の `pon_yaku_lookahead` と、何も除かない版 3（鳴いた牌の種類だけを除く）は同じ値
#[test]
fn within_all_but_the_called_kind_is_the_v2_lookahead() {
    let rules = presets::fever_sanma();
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut n = 0;
    for seed in 0..20 {
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        let mut rng = ChaCha8Rng::seed_from_u64(seed);
        while !g.is_over() {
            let k = g.current_kyoku();
            let mut acts = Vec::new();
            for d in g.decisions() {
                let v = k.seat_view(d.seat);
                for kind in TileKind::all().filter(|t| v.hand[t.index()] >= 2) {
                    let all = !(1u64 << kind.index()) & ((1 << NUM_KINDS) - 1);
                    assert_eq!(
                        v.pon_yaku_lookahead(&rules, &calc, kind),
                        v.pon_yaku_lookahead_within(&rules, &calc, kind, all)
                    );
                    n += 1;
                }
                let a = greedy_choice(
                    &mut rng,
                    &d.choices,
                    &k.concealed_counts(d.seat),
                    k.melds(d.seat).len() as u8,
                    &calc,
                    30,
                );
                acts.push((d.seat, a));
            }
            g.step(&acts).expect("legal step");
        }
    }
    assert!(n > 1000, "{n}");
}
