//! 観測の版 3 の足した配列（`Observer::observe_with_x3`、OBS_V3_DESIGN §J）の検査。
//! 1. 長さ・有限、打牌・立直の候補の牌の番号（`tile_ids`）が候補と同じ（小さい順・重なりなし・14 まで）
//! 2. 版 2 と同じ欄（`state_x` の始めの 13 とあと何回ツモれるか、`tile_x` の行の始めの 7、`act_x` の枠ごとの始めの 14、`events_x`）が版 2 と同じ
//! 3. 今の観測（`observe`）は版 3 を作っても変わらない
//! 4. 漏れの検査：隠れた牌（他家の手牌・他家のツモ・山・めくっていない表示牌・裏ドラ）を書き換えても版 3 の配列が同じ
//! 5. §D.3（OBS_V3_DESIGN §J.11 の検査 3）：大明槓・暗槓・加槓・北抜きの枠の待ちの残りが、エンジンの手・待ち・見えない枚数から数えた値と同じ。
//!    ポン・ほかの枠の待ちの残りは 0。切れる牌の印・形を保つ牌の印（§J.11 の (a)・(b)）は 0／1 で、形を保つ牌はポンの枠だけ・切れる牌の中に 1 つ
//! 6. 打点の見込み（§B.1 の検査を直した形）：ロンした判断の `state_x3` の見込みのロンの段が、牌譜の和了（`hora`）に付いた役の欄では、
//!    本物の翻の段（`han_step_of(han, limit)`）以下。役が付いたのに見込みが 0（届かない）の数・段の差の分布も出す。フィーバーは 0
//! 9. §D.3 の印とエンジンの合法手（§J.11 の検査 1・2、`call_marks_match_the_engine_legal_discards`）：ポンの枠の切れる牌の印は、ポンが通った直後の
//!    合法の打牌の種類と同じ。槓・北抜きの枠の印は、嶺上牌を引いた直後の合法の手出しの打牌の種類と同じ（打牌のある場面）。
//!    例外［フィーバーの推測］：嶺上牌を除いた手が抜きドラの牌だけで抜けない時は、嶺上牌がそれ以外ならエンジンは抜きドラの牌を切らせない。数えて出す
//! 10. 和了の判断の枠（§J.11b）：全部の判断で観測の側の和了の状況がエンジンと同じ。和了を選べば必ず和了する自己対戦
//!     （`win_slots_match_the_actual_wins`）で、ロン・ツモの枠の点（win_now_v3）が牌譜の和了の点・区分・役満・終わるかと同じ（裏ドラの付いた和了と
//!     ダブロンは点を比べない）。海底・河底・嶺上・槍槓・一発・ダブル立直・天和地和の付いた和了の数を出す。隠れた牌を書き換えても同じ。
//!     フィーバー三麻は、版 2 の `win_now` と同じく点が牌譜と違うことがあるので、違った数を版 2 と並べて出す

use mj_bots::RuleBot;
use mj_core::action::Action;
use mj_core::agari::{Forms, mask_kinds};
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::{YAKU_DIST, han_step_of};
use mj_core::rules::{Rules, presets};
use mj_core::tile::{NUM_KINDS, Tile};
use mj_core::wall::uniform_below;
use mj_core::yaku::{Limit, RiichiKind, Yaku};
use mj_features::obs::{
    ACT_X_PER, ACT_X3_PER, EST3, Observer, REV3, RewardInput, STATE_X, STATE_X3, TILE_HEAD,
    TILE_X_PER, TILE_X_PER_WIDE, TILE_X3_ROWS, YAKU3,
};
use mj_features::wide::is_wide;
use mj_features::yaku_dist::FAMILIES as YAKU_FAMILIES;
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

/// 打点の見込みの欄（役の距離の 19 本の順）に当たる、牌譜の和了の役
fn est_family_has(f: usize, y: Yaku) -> bool {
    use Yaku::*;
    match f {
        0 => matches!(y, Riichi | DoubleRiichi),
        1 => y == Chiitoitsu,
        2 => y == Tanyao,
        3 => matches!(
            y,
            YakuhaiHaku | YakuhaiHatsu | YakuhaiChun | YakuhaiBakaze | YakuhaiJikaze | YakuhaiNorth
        ),
        4 => y == Pinfu,
        5 => y == Iipeikou,
        6 => y == Ryanpeikou,
        7 => y == Chanta,
        8 => y == Junchan,
        9 => y == Ittsu,
        10 => y == SanshokuDoukou,
        11 => y == Toitoi,
        12 => y == Sanankou,
        13 => y == Shousangen,
        14 => y == Honroutou,
        15 => y == Honitsu,
        16 => y == Chinitsu,
        17 => matches!(y, Kokushi | Kokushi13),
        _ => false,
    }
}

/// 判断の数、0 でない役の距離の欄のあった候補の行の数、0 でない点差の条件の行の数、0 でない逆転条件の判断の数
fn check(rules: Rules, games: u64, leak_every: usize) -> (usize, usize, usize, usize) {
    let bot = RuleBot::new(&rules);
    let obs = Observer::new(&rules);
    // フィーバー（han_linear）：1 翻の昇格とリーチのみの出和了の役満を外したルールの観測（局はもとのルールのまま）。
    // 見込みの下限の確かめは、こちらの見込み（昇格の前の翻）で例外なしに行い、もとの見込みとの違いは昇格・役満の所だけと確かめる（オーナー 2026-12-26）
    let linear = rules.points.scoring == mj_core::rules::Scoring::HanLinear;
    let mut plain_rules = rules.clone();
    plain_rules.points.one_han_promote_to = 0;
    plain_rules.yaku.riichi_only_ron_yakuman = false;
    let plain = Observer::new(&plain_rules);
    let reward = RewardInput::default();
    let wide = is_wide(&rules);
    let per = obs.tile_x3_per();
    let per2 = if wide { TILE_X_PER_WIDE } else { TILE_X_PER };
    let slots = obs.act_x3_slots();
    let mut rng = ChaCha8Rng::seed_from_u64(0x0b3);
    let forms = Forms::of(&rules);
    let (mut points, mut rows, mut outlook, mut rev) = (0, 0, 0, 0);
    let (mut kans, mut kan_waits_nonzero) = (0, 0);
    // 6：ロン・ツモの判断の見込み（局の始めの行・判断の時の行の数・席・ツモか・見込みのその道の段 19）と、段の差（本物 − 見込み）の数え
    let est_at = 13 + mj_features::obs::YAKU3;
    // （局の始め、判断の時の行の数、席、ツモか、見込み、昇格を外したルールの見込み）
    #[allow(clippy::type_complexity)]
    let mut rons: Vec<(Event, usize, u8, bool, Vec<f32>, Vec<f32>)> = Vec::new();
    let (mut est_checked, mut est_zero, mut est_diff) = (0usize, 0usize, [0usize; 10]);
    let mut est_tsumo = 0usize;
    let (mut est_nonmono, mut est_changed) = (0usize, 0usize);
    // 逆転条件の始まり（state_x3 の後ろの 45）
    let rev_at = STATE_X3 - REV3;
    // 7：事実の欄（§J.10）の始まりと、値が 1 の場面の数（流し満貫 3・第 1 巡・一発・海底）。海底の確かめの記録
    let facts_at = 13 + YAKU3 + EST3 + 1;
    let tix = |t: Tile| {
        if wide {
            mj_features::wide::wide_tile_index(t)
        } else {
            mj_features::tile_index(t)
        }
    };
    let mut fact_ones = [0usize; 8];
    let mut haitei: Vec<(Event, usize, u8, bool)> = Vec::new();
    let (mut haitei_checked, mut ura_rows, mut doubles) = (0usize, 0usize, 0usize);
    let mut fever_riichi_points = 0usize;
    let mut fever_est_nonzero = 0usize;
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(0x0b3_0000 + seed));
        while !g.is_over() {
            let k = g.current_kyoku();
            let mut acts = Vec::new();
            for d in g.decisions() {
                points += 1;
                let events = k.events();
                let (o3, x3) = obs.observe_with_x3(events, d.seat, &d.choices, &reward);
                // 7：事実の欄がエンジンの本物の値（`seen_facts_engine`）と同じ
                let truth = k.seen_facts_engine(d.seat);
                let fx = &x3.state_x[facts_at..facts_at + 10];
                for r in 0..3 {
                    assert_eq!(fx[r], f32::from(u8::from(truth.nagashi[r])), "nagashi {r}");
                }
                assert_eq!(fx[5], f32::from(u8::from(truth.first_turn)), "first turn");
                assert_eq!(fx[6], f32::from(truth.ippatsu_draws), "ippatsu");
                for (j, c) in fact_ones.iter_mut().enumerate() {
                    let at = [0, 1, 2, 5, 6, 7, 8, 9][j];
                    *c += usize::from(fx[at] == 1.0);
                }
                haitei.push((events[0].clone(), events.len(), d.seat, fx[7] == 1.0));
                let riichi_now = truth.riichi[0] != RiichiKind::None;
                let double = truth.riichi[0] == RiichiKind::Double
                    || truth.riichi_if_declared == RiichiKind::Double;
                doubles += usize::from(double);
                // フィーバー三麻の一発（§J.10 の 6）：立直した人はツモ・ロンが自動（`riichi.auto_win_after_riichi`）で、鳴けもしないので、
                // 判断は自分の手番（引いた後の暗槓・ツモ切り）だけ。だから一発の欄（次に引くまでの回数）が 1 になる判断はない。それを全部の判断で確かめる
                if rules.fever.enabled() && riichi_now {
                    let tiles: u32 = (0..NUM_KINDS)
                        .map(|i| u32::from(k.seat_view(d.seat).hand[i]))
                        .sum();
                    assert_eq!(tiles % 3, 2, "fever riichi decision off turn");
                    assert!(!d.choices.contains(&Action::Ron));
                    assert_eq!(fx[6], 0.0);
                    fever_riichi_points += 1;
                }
                let (o2, x2) = obs.observe_with_x(events, d.seat, &d.choices, &reward);
                // 3：今の観測は同じ
                assert_eq!(o3, o2);
                assert_eq!(o3, obs.observe(events, d.seat, &d.choices, &reward));
                // 1：長さ・有限
                assert_eq!(x3.state_x.len(), obs.state_x3_len());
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
                        // 立直するとフィーバーになるか・ダブルか（版 2 の行の末尾 2 欄と同じ）は、版 3 では道のりの 11 欄の前
                        let fb = r * per + per - 2 - mj_features::fever_dist::FEVER_FIELDS;
                        assert_eq!(
                            x3.tile_x[fb..fb + 2],
                            x2.tile_x[(i + 1) * per2 - 2..(i + 1) * per2]
                        );
                    }
                    let y = &x3.tile_x[r * per + TILE_HEAD..r * per + TILE_HEAD + 19];
                    rows += usize::from(y.iter().any(|&x| x != 0.0));
                    // 点差の条件 40：ダブル立直の場面のほかは、版 2 の tile_x の同じ 40 欄と同じ（OBS_V3_DESIGN §J.9）
                    let o3 = r * per + TILE_HEAD + YAKU3 + EST3;
                    let o2 = i * per2 + TILE_HEAD + YAKU_DIST;
                    if !double {
                        assert_eq!(
                            x3.tile_x[o3..o3 + 40],
                            x2.tile_x[o2..o2 + 40],
                            "outlook row {i}"
                        );
                    }
                    outlook += usize::from(x3.tile_x[o3..o3 + 40].iter().any(|&x| x != 0.0));
                    // 8：裏ドラ 8（§J.8）：0〜1。立直していない・この牌で立直を宣言できない行は 0
                    let ura = &x3.tile_x[o3 + 40..o3 + 48];
                    assert!(ura.iter().all(|&x| (0.0..=1.0).contains(&x)));
                    let reach_row = d
                        .choices
                        .iter()
                        .any(|a| matches!(a, Action::Reach { tile, .. } if tix(*tile) == i));
                    if !(riichi_now || reach_row) || !rules.dora.ura {
                        assert!(ura.iter().all(|&x| x == 0.0), "ura row {i}");
                    }
                    ura_rows += usize::from(ura.iter().any(|&x| x != 0.0));
                }
                let rv = &x3.state_x[rev_at..rev_at + REV3];
                // 広い卓：末尾の道のり 11 欄（(d ＋ 1) ÷ 10）は 0〜1 の 0.1 刻み
                for &x in &x3.state_x[STATE_X3..] {
                    assert!(
                        (0.0..=1.0).contains(&x) && ((x * 10.0).round() - x * 10.0).abs() < 1e-5,
                        "fever dist {x}"
                    );
                }
                assert!(rv.iter().all(|&x| (0.0..=1.0).contains(&x)));
                rev += usize::from(rv.iter().any(|&x| x != 0.0));
                // ロン・ツモの枠（0・1）は版 3 で win_now_v3 の値に書き直す（§J.11b、10 で確かめる）。始めの「その枠がある」は同じ
                for sl in 0..slots {
                    let (a3, a2) = (sl * ACT_X3_PER, sl * ACT_X_PER);
                    if sl < 2 {
                        assert_eq!(x3.act_x[a3], x2.act_x[a2]);
                        continue;
                    }
                    assert_eq!(x3.act_x[a3..a3 + ACT_X_PER], x2.act_x[a2..a2 + ACT_X_PER]);
                }
                // 10：観測の側の和了の状況（`seen_win_situation`）がエンジンの本物（`Kyoku::win_situation`）と同じ（全部の判断）
                assert_eq!(
                    mj_core::kyoku::seen_win_situation(&rules, events, d.seat),
                    k.win_situation(d.seat),
                    "win situation game {seed}"
                );
                // 6：打点の見込み（フィーバーは翻 ÷ 10・役満 4・40 翻で切る〔CURRICULUM_V2 §16 の 4〕ので 0〜4 の 0.1 刻み）
                let est = &x3.state_x[est_at..est_at + EST3];
                if rules.fever.enabled() {
                    assert!(est.iter().all(|&x| (0.0..=4.0).contains(&x)
                        && ((x * 10.0).round() - x * 10.0).abs() < 1e-5));
                    fever_est_nonzero += usize::from(est.iter().any(|&x| x != 0.0));
                } else {
                    assert!(est.iter().all(|&x| (0.0..=1.0).contains(&x)));
                }
                let plain_est = (linear
                    && (d.choices.contains(&Action::Ron) || d.choices.contains(&Action::Tsumo)))
                .then(|| {
                    let (_, xp) = plain.observe_with_x3(events, d.seat, &d.choices, &reward);
                    xp.state_x[est_at..est_at + EST3].to_vec()
                });
                for (tsumo, way) in [(false, Action::Ron), (true, Action::Tsumo)] {
                    if d.choices.contains(&way) {
                        let col = |e: &[f32]| -> Vec<f32> {
                            (0..YAKU_FAMILIES)
                                .map(|f| e[2 * f + usize::from(tsumo)])
                                .collect()
                        };
                        rons.push((
                            events[0].clone(),
                            events.len(),
                            d.seat,
                            tsumo,
                            col(est),
                            plain_est.as_deref().map(col).unwrap_or_default(),
                        ));
                    }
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
                    // 印は 0／1。形を保つ牌の印はポンの枠だけで、切れる牌があればちょうど 1 つ・切れる牌の中、なければ 0
                    // （エンジンの合法手との一致は `call_marks_match_the_engine_legal_discards`）
                    assert!(call[..2 * NUM_KINDS].iter().all(|&x| x == 0.0 || x == 1.0));
                    let active = x3.act_x[sl * ACT_X3_PER] == 1.0;
                    let pon = matches!(sl, 4..=6 | 12..=14);
                    let kan = matches!(sl, 7..=10) || (wide && sl >= 15);
                    if !(active && (pon || kan)) {
                        assert!(
                            call[..2 * NUM_KINDS].iter().all(|&x| x == 0.0),
                            "marks slot {sl}"
                        );
                    }
                    let cut = call[..NUM_KINDS].iter().filter(|&&x| x == 1.0).count();
                    let keep: Vec<usize> = (0..NUM_KINDS)
                        .filter(|&i| call[NUM_KINDS + i] == 1.0)
                        .collect();
                    if pon && active && cut > 0 {
                        assert_eq!(keep.len(), 1, "keep slot {sl}");
                        assert_eq!(call[keep[0]], 1.0, "keep within cut slot {sl}");
                    } else {
                        assert!(keep.is_empty(), "keep slot {sl}");
                    }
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
                let mut a = bot.choose(k, d);
                // フィーバーの奇数の対局は立直しない（同じ牌のダマにする）：フィーバー立直の後の和了はエンジンが自動で行い判断が出ないので、
                // ロン・ツモの判断の見込み（6）を確かめる場面を作る（オーナー 2026-12-26。偶数の対局は RuleBot のまま）
                if linear
                    && seed % 2 == 1
                    && let Action::Reach { tile, tsumogiri } = a
                {
                    let dama = Action::Dahai { tile, tsumogiri };
                    if d.choices.contains(&dama) {
                        a = dama;
                    }
                }
                acts.push((d.seat, a));
            }
            g.step(&acts).expect("legal");
        }
        // 7：海底：荒牌流局で終わった局で、判断の後に鳴き・槓・北抜きがなかったなら、山の最後のツモ（嶺上でない）が自分かどうかと同じ
        for ev in g.kyokus() {
            let exhaustive = ev.iter().any(|e| {
                matches!(e, Event::Ryukyoku(r) if r.reason == mj_core::event::RyukyokuReason::Exhaustive)
            });
            if !exhaustive {
                continue;
            }
            // 山の最後のツモ（その行の位置・引いた人）。判断がそのツモより後（引いた後）なら、もう引く番はないので見ない
            let last = ev.iter().enumerate().rev().find_map(|(at, e)| match e {
                Event::Tsumo { actor, rinshan, .. } => Some((at, *actor, *rinshan)),
                _ => None,
            });
            let Some((last_at, last_actor, false)) = last else {
                continue;
            };
            for (start, len, seat, flag) in haitei.iter() {
                if ev.first() != Some(start) || *len > last_at {
                    continue;
                }
                let calls = ev[*len..].iter().any(|e| {
                    matches!(
                        e,
                        Event::Chi { .. }
                            | Event::Pon { .. }
                            | Event::Daiminkan { .. }
                            | Event::Ankan { .. }
                            | Event::Kakan { .. }
                            | Event::Kita { .. }
                    )
                });
                if !calls {
                    assert_eq!(*flag, last_actor == *seat, "haitei game {seed}");
                    haitei_checked += 1;
                }
            }
        }
        haitei.clear();
        // 6：ロンした判断の見込みと、牌譜の和了
        for ev in g.kyokus() {
            for (start, len, seat, tsumo, est, plain_est) in rons.iter() {
                if ev.first() != Some(start) {
                    continue;
                }
                for e in ev.iter().skip(*len) {
                    let Event::Hora(h) = e else { break };
                    if h.actor != *seat || (h.target == *seat) != *tsumo {
                        continue;
                    }
                    // 見込みの物差し：ふつうは翻の段 ÷ 9、フィーバー（han_linear）は翻 ÷ 10（役満 4、40 翻で切る。CURRICULUM_V2 §16 の 4）。
                    // どちらも見込みは下限の形なので、本物の和了の値以下（nightly 51186065384：フィーバーの見込みを段 ÷ 9 で読んでいた）
                    let linear = rules.points.scoring == mj_core::rules::Scoring::HanLinear;
                    // フィーバーの本物は 1 翻の昇格（`points.one_han_promote_to`、リーチのみは昇格しない）・役満の翻（`yakuman_base`）の後の翻。
                    // real_raw は昇格・リーチのみの役満の前の翻（リーチのみの出和了は 1 翻）
                    let promote = rules.points.one_han_promote_to;
                    let han_value = rules.yakuman.han_value.min(40);
                    let riichi_only_ron = h.yaku.iter().any(|y| y.yaku == Yaku::RiichiOnly);
                    let mut real_raw = 0u8;
                    let (real, scale) = if linear {
                        let riichi_only = h.yaku.len() == 1 && h.yaku[0].yaku == Yaku::Riichi;
                        let r = if h.limit == Limit::Yakuman {
                            mj_core::yaku::yakuman_base(&rules, &h.yaku).clamp(0, 40) as u8
                        } else if h.han == 1 && promote > 0 && !riichi_only {
                            promote.min(40)
                        } else {
                            h.han.min(40)
                        };
                        real_raw = if riichi_only_ron {
                            1
                        } else if h.limit == Limit::Yakuman {
                            r
                        } else {
                            h.han.min(40)
                        };
                        (r, 10.0)
                    } else {
                        (han_step_of(h.han, h.limit), 9.0)
                    };
                    for (f, &x) in est.iter().enumerate() {
                        if !h.yaku.iter().any(|y| est_family_has(f, y.yaku)) {
                            continue;
                        }
                        let e = (x * scale).round() as u8;
                        est_checked += 1;
                        est_tsumo += usize::from(*tsumo);
                        if e == 0 {
                            est_zero += 1;
                            continue;
                        }
                        if linear {
                            // 昇格の前の見込み（plain）は、例外なしに本物の昇格の前の翻以下（下限）
                            let ep = (plain_est[f] * 10.0).round() as u8;
                            assert!(
                                ep <= real_raw,
                                "family {f} plain est {ep} real raw {real_raw} game {seed}"
                            );
                            if e != ep {
                                // もとの見込みが違ってよいのは、昇格（1 翻 → `promote`）とリーチのみの出和了の役満（一般形の欄、1 翻 → han_value）だけ
                                assert!(
                                    ep == 1 && (e == promote || (f == 0 && e == han_value)),
                                    "family {f} est {e} plain {ep}: only promotion / riichi-only may differ (game {seed})"
                                );
                                est_changed += 1;
                                // 昇格と役満は翻が増えると下がるので下限の形でない（一発・裏ドラ・ほかの役が付くと本物の方が小さい。x3.rs の `linear_est`）
                                if e > real {
                                    est_nonmono += 1;
                                    continue;
                                }
                            }
                        }
                        assert!(e <= real, "family {f} est {e} real {real} game {seed}");
                        est_diff[usize::from(real - e).min(9)] += 1;
                    }
                }
            }
        }
        rons.clear();
    }
    eprintln!(
        "estimate: checked {est_checked} (tsumo {est_tsumo}) unreachable {est_zero} real-est {est_diff:?} promoted/riichi-only changed {est_changed} above real {est_nonmono}"
    );
    if games >= 2 {
        assert!(est_checked > 0, "no win to check the estimate");
    }
    eprintln!("kan/kita slots {kans} tenpai after {kan_waits_nonzero}");
    eprintln!(
        "facts ones (nagashi 0/1/2, first turn, ippatsu, haitei, yaku ron/tsumo) {fact_ones:?} haitei checked {haitei_checked} ura rows {ura_rows} double riichi (now or if declared) points {doubles} fever riichi points {fever_riichi_points} fever est nonzero {fever_est_nonzero}"
    );
    if !rules.fever.enabled() && games >= 2 {
        assert!(haitei_checked > 0 && ura_rows > 0 && fact_ones[3] > 0);
    }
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

/// 事実の欄の一発（§J.10 の 6、手で組んだ場面。オーナー 2026-12-19）：天鳳三麻・雀魂三麻で、席 0 が配牌の後のツモで立直し
/// （宣言牌は東、待ちは 9s の単騎）、次の席 1 が 9s を切った時の席 0 のロンの判断では 1。見送って、席 0 が次に引いた後の判断では 0
#[test]
fn ippatsu_fact_is_one_until_the_next_own_draw() {
    use mj_core::scenario::{Scenario, act, auto_until_seat};
    let s0 = "1p 2p 3p 4p 5p 6p 7p 8p 9p 1s 2s 3s 9s";
    let s1 = "9s 9s 1m 9m 2p 6p 3s 7s P F C 1s 2s";
    let s2 = "W N 1p 5p 7p 3s 4s 8s P F C 6s 8p";
    let at = 13 + YAKU3 + EST3 + 1 + 6;
    for rules in [presets::tenhou_sanma(), presets::mjsoul_sanma()] {
        let obs = Observer::new(&rules);
        let reward = RewardInput::default();
        let fact = |k: &mj_core::kyoku::Kyoku, seat: u8| {
            let d = k
                .decisions()
                .iter()
                .find(|d| d.seat == seat)
                .expect("decision")
                .clone();
            let (_, x) = obs.observe_with_x3(k.events(), seat, &d.choices, &reward);
            (x.state_x[at], d.choices)
        };
        let mut k = Scenario::new(rules.clone(), &[s0, s1, s2])
            .draws("E 8s 7p 4s")
            .kyoku();
        assert!(auto_until_seat(&mut k, 0));
        assert_eq!(fact(&k, 0).0, 0.0, "立直の前");
        act(&mut k, 0, "reach:E:tsumogiri");
        assert!(auto_until_seat(&mut k, 1));
        act(&mut k, 1, "dahai:9s");
        // 席 1 の 9s へのロンの判断：一発の巡のうちに自分がまだ引いていない
        let (x, choices) = fact(&k, 0);
        assert!(choices.contains(&Action::Ron), "{choices:?}");
        assert_eq!(x, 1.0, "立直の後、次に引く前");
        assert_eq!(k.seen_facts_engine(0).ippatsu_draws, 1);
        act(&mut k, 0, "pass");
        // 席 0 が次に引いた後（自分の手番）：もう引いたので 0
        assert!(auto_until_seat(&mut k, 0));
        let (x, choices) = fact(&k, 0);
        assert!(
            choices.iter().any(|a| matches!(a, Action::Dahai { .. })),
            "{choices:?}"
        );
        assert_eq!(x, 0.0, "引いた後");
    }
}

/// 合法の打牌の種類（ビット）。`tedashi` なら手出しだけ（嶺上牌のツモ切りを入れない）
fn legal_kinds(choices: &[Action], tedashi: bool) -> u64 {
    choices
        .iter()
        .filter_map(|a| match a {
            Action::Dahai { tile, tsumogiri } | Action::Reach { tile, tsumogiri }
                if !(tedashi && *tsumogiri) =>
            {
                Some(tile.kind().index())
            }
            _ => None,
        })
        .fold(0, |m, i| m | 1 << i)
}

/// 枠の切れる牌の印（34 欄）をビットに
fn mark_bits(act_x: &[f32], sl: usize) -> u64 {
    let at = sl * ACT_X3_PER + ACT_X_PER;
    (0..NUM_KINDS)
        .filter(|&i| act_x[at + i] == 1.0)
        .fold(0, |m, i| m | 1 << i)
}

#[derive(Default, Debug)]
struct CallCount {
    pon: usize,
    kan: usize,
    kan_no_discard: usize,
    /// 例外［フィーバーの推測］：嶺上牌を除いた手が抜きドラの牌だけで抜けない（印が抜きドラの牌だけ）場面の数と、そのうち合法手と違った数
    nuki_only: usize,
    nuki_only_differ: usize,
    leak: usize,
}

/// §D.3 の印とエンジンの合法手（上の 9）。鳴き・槓・北抜きを増やすため、選べれば半分選び、ほかの判断の 1/4 は無作為（`discard_kinds.rs` と同じ）。
/// 印のある判断では、隠れた牌を書き換えても版 3 の配列が同じことも見る
fn check_calls(rules: Rules, games: u64) -> CallCount {
    let bot = RuleBot::new(&rules);
    let obs = Observer::new(&rules);
    let reward = RewardInput::default();
    let wide = is_wide(&rules);
    let nuki = mj_core::kyoku::nuki_kinds(&rules);
    let mut c = CallCount::default();
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(0xd3_0000 + seed));
        let mut rng = ChaCha8Rng::seed_from_u64(0xd3 ^ seed);
        // 席ごとの、通るのを待っている鳴き（ポンなら true）と、その判断の時の切れる牌の印
        let mut want: Vec<Option<(bool, u64)>> = vec![None; usize::from(rules.table.num_players)];
        while !g.is_over() {
            let k = g.current_kyoku();
            let events = k.events();
            let last = events
                .iter()
                .rev()
                .find(|e| !matches!(e, Event::Dora { .. }));
            let mut acts = Vec::new();
            for d in g.decisions() {
                let s = usize::from(d.seat);
                match (last, want[s]) {
                    (Some(Event::Pon { actor, .. }), Some((true, m))) if *actor == d.seat => {
                        assert_eq!(legal_kinds(&d.choices, false), m, "pon game {seed}");
                        c.pon += 1;
                        want[s] = None;
                    }
                    (
                        Some(Event::Tsumo {
                            actor,
                            rinshan: true,
                            ..
                        }),
                        Some((false, m)),
                    ) if *actor == d.seat => {
                        let legal = legal_kinds(&d.choices, true);
                        let nuki_only = nuki != 0 && m != 0 && m & !nuki == 0;
                        c.nuki_only += usize::from(nuki_only);
                        if legal_kinds(&d.choices, false) == 0 {
                            c.kan_no_discard += 1;
                        } else if nuki_only && legal != m {
                            c.nuki_only_differ += 1;
                        } else {
                            assert_eq!(legal, m, "kan game {seed}: {:?}", d.choices);
                        }
                        c.kan += 1;
                        want[s] = None;
                    }
                    _ => {}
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
                    _ => bot.choose(k, d),
                };
                if special.is_some() {
                    let (_, x3) = obs.observe_with_x3(events, d.seat, &d.choices, &reward);
                    // 選んだ行動の枠（同じ枠の行動が 2 つ以上なら先の行動の値なので、先の行動を選んだ時だけ）
                    let slot_of = |a: &Action| match a {
                        Action::Pon(..) => None,
                        Action::Daiminkan => Some(7),
                        Action::Ankan(_) => Some(8),
                        Action::Kakan(_) => Some(9),
                        Action::Kita => Some(10),
                        Action::KitaTile(t) if wide => Some(15 + t.index() / 2),
                        _ => None,
                    };
                    if let Action::Pon(..) = a {
                        // ポンの枠はどれも同じ牌の種類なので、印も同じ
                        let marks: Vec<u64> = [4, 5, 6, 12, 13, 14]
                            .into_iter()
                            .filter(|&sl| {
                                sl < obs.act_x3_slots() && x3.act_x[sl * ACT_X3_PER] == 1.0
                            })
                            .map(|sl| mark_bits(&x3.act_x, sl))
                            .collect();
                        assert!(marks.windows(2).all(|w| w[0] == w[1]));
                        want[usize::from(d.seat)] = Some((true, marks[0]));
                    } else if let Some(sl) = slot_of(&a)
                        && d.choices.iter().find(|b| slot_of(b) == Some(sl)) == Some(&a)
                    {
                        want[usize::from(d.seat)] = Some((false, mark_bits(&x3.act_x, sl)));
                    }
                    let hidden = hide_shuffled(events, d.seat, &rules, &mut rng);
                    let (_, xh) = obs.observe_with_x3(&hidden, d.seat, &d.choices, &reward);
                    assert_eq!(x3, xh, "leak at game {seed}");
                    c.leak += 1;
                }
                acts.push((d.seat, a));
            }
            g.step(&acts).expect("legal");
            // 通らなかった鳴き（ほかの人のロン・槍槓など）と、局が変わった時の待ちは捨てる
            let ev = g.current_kyoku().events();
            let now = ev.iter().rev().find(|e| !matches!(e, Event::Dora { .. }));
            if !matches!(
                now,
                Some(Event::Pon { .. })
                    | Some(Event::Daiminkan { .. })
                    | Some(Event::Ankan { .. })
                    | Some(Event::Kakan { .. })
                    | Some(Event::Kita { .. })
                    | Some(Event::Tsumo { rinshan: true, .. })
            ) {
                want.iter_mut().for_each(|w| *w = None);
            }
        }
    }
    eprintln!("{c:?}");
    c
}

#[test]
fn call_marks_match_the_engine_legal_discards() {
    let full = std::env::var_os("MJ_FULL").is_some();
    for (rules, games) in [
        (presets::tenhou_sanma(), 30),
        (presets::mjsoul_sanma(), 30),
        (presets::fever_sanma(), 60),
    ] {
        let games = if full { games * 20 } else { games };
        let c = check_calls(rules, games);
        assert!(c.pon >= 30 && c.kan >= 20, "{c:?}");
        assert_eq!(c.nuki_only_differ, 0, "例外が起きた：{c:?}");
    }
}

#[derive(Default, Debug)]
struct WinCount {
    decisions: usize,
    compared: usize,
    skipped_ura: usize,
    skipped_double: usize,
    no_yaku: usize,
    /// フィーバー三麻だけ：点が牌譜と違った回数（版 3・版 2）と、違い（牌譜 − 版 3）の分布
    fever_differ: usize,
    fever_differ_v2: usize,
    fever_diff: std::collections::BTreeMap<i32, usize>,
    yaku: std::collections::BTreeMap<&'static str, usize>,
}

/// 上の 10。和了を選べれば必ず選ぶ。鳴き・槓・北抜きは選べれば半分選び（嶺上・槍槓を増やす）、ほかの 1/4 は無作為
fn check_wins(rules: Rules, games: u64) -> WinCount {
    let bot = RuleBot::new(&rules);
    let obs = Observer::new(&rules);
    let reward = RewardInput::default();
    let scale = mj_features::obs::points_scale(&rules);
    let mut c = WinCount::default();
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(0x0b_3a00 + seed));
        let mut rng = ChaCha8Rng::seed_from_u64(0x3a ^ seed);
        while !g.is_over() {
            let k = g.current_kyoku();
            let events = k.events();
            let mut acts = Vec::new();
            // 和了を選んだ席ごとの、枠の 14 欄（版 3・版 2）
            let mut want: Vec<(u8, Vec<f32>, Vec<f32>)> = Vec::new();
            for d in g.decisions() {
                let win = d
                    .choices
                    .iter()
                    .find(|a| matches!(a, Action::Ron | Action::Tsumo))
                    .copied();
                let a = if let Some(w) = win {
                    let (_, x3) = obs.observe_with_x3(events, d.seat, &d.choices, &reward);
                    let (_, x2) = obs.observe_with_x(events, d.seat, &d.choices, &reward);
                    let sl = usize::from(w == Action::Tsumo);
                    want.push((
                        d.seat,
                        x3.act_x[sl * ACT_X3_PER..sl * ACT_X3_PER + ACT_X_PER].to_vec(),
                        x2.act_x[sl * ACT_X_PER..(sl + 1) * ACT_X_PER].to_vec(),
                    ));
                    c.decisions += 1;
                    let hidden = hide_shuffled(events, d.seat, &rules, &mut rng);
                    let (_, xh) = obs.observe_with_x3(&hidden, d.seat, &d.choices, &reward);
                    assert_eq!(x3, xh, "leak at game {seed}");
                    w
                } else {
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
                    match special {
                        Some(a) if uniform_below(&mut rng, 2) == 0 => *a,
                        _ if uniform_below(&mut rng, 4) == 0 => {
                            d.choices[uniform_below(&mut rng, d.choices.len() as u32) as usize]
                        }
                        _ => bot.choose(k, d),
                    }
                };
                acts.push((d.seat, a));
            }
            let before = events.len();
            g.step(&acts).expect("legal");
            if want.is_empty() {
                continue;
            }
            let done = g.recently_finished();
            let kk = done.last().unwrap_or_else(|| g.current_kyoku());
            let horas: Vec<_> = kk.events()[before..]
                .iter()
                .filter_map(|e| match e {
                    Event::Hora(h) => Some(h.clone()),
                    _ => None,
                })
                .collect();
            let Some(h) = horas.first() else { continue };
            let has = |y: Yaku| h.yaku.iter().any(|i| i.yaku == y);
            for (y, name) in [
                (Yaku::Ippatsu, "ippatsu"),
                (Yaku::Haitei, "haitei"),
                (Yaku::Houtei, "houtei"),
                (Yaku::Rinshan, "rinshan"),
                (Yaku::Chankan, "chankan"),
                (Yaku::Tenhou, "tenhou"),
                (Yaku::Chiihou, "chiihou"),
                (Yaku::DoubleRiichi, "double_riichi"),
            ] {
                if has(y) {
                    *c.yaku.entry(name).or_insert(0) += 1;
                }
            }
            if horas.len() > 1 {
                c.skipped_double += 1;
                continue;
            }
            if has(Yaku::Ura) {
                c.skipped_ura += 1;
                continue;
            }
            let (_, f, f2) = want
                .iter()
                .find(|w| w.0 == h.actor)
                .expect("the winner chose to win");
            if f[1..].iter().all(|&x| x == 0.0) {
                // 役がない（点の欄が空）のに和了した：版 2 の「点が空」の場面。版 3 では起きないはず
                c.no_yaku += 1;
                continue;
            }
            let s = usize::from(h.actor);
            if rules.fever.enabled() {
                let got = (f[1] * scale).round() as i32;
                if got != h.deltas[s] {
                    c.fever_differ += 1;
                    *c.fever_diff.entry(h.deltas[s] - got).or_insert(0) += 1;
                }
                c.fever_differ_v2 += usize::from((f2[1] * scale).round() as i32 != h.deltas[s]);
                c.compared += 1;
                continue;
            }
            assert_eq!(
                (f[1] * scale).round() as i32,
                h.deltas[s],
                "points game {seed}: {:?} han {} fu {}",
                h.yaku,
                h.han,
                h.fu
            );
            let lc = mj_core::kyoku::limit_class(h.limit);
            for cl in 0..6u8 {
                assert_eq!(
                    f[3 + usize::from(cl)],
                    f32::from(u8::from(cl == lc)),
                    "limit game {seed}"
                );
            }
            assert_eq!(
                f[2],
                f32::from(u8::from(h.yakuman > 0)),
                "yakuman game {seed}"
            );
            let ended = g.is_over();
            assert_eq!(f[9], f32::from(u8::from(ended)), "ends game {seed}");
            c.compared += 1;
        }
    }
    eprintln!("{c:?}");
    c
}

#[test]
fn win_slots_match_the_actual_wins() {
    let full = std::env::var_os("MJ_FULL").is_some();
    for (rules, games) in [
        (presets::tenhou_sanma(), 40),
        (presets::mjsoul_sanma(), 40),
        (presets::fever_sanma(), 40),
    ] {
        let fever = rules.fever.enabled();
        let games = if full { games * 20 } else { games };
        let c = check_wins(rules, games);
        assert_eq!(c.no_yaku, 0, "{c:?}");
        if fever {
            // フィーバー三麻：立直の人の和了は自動（判断がない）ので和了の判断は少ない。点は版 2 の win_now と同じく牌譜と違うことがある
            // （2026-12-20：40 対局の 8 回すべてで 1〜2 点。版 2 も同じ 8 回。フィーバーに報告）。版 3 が版 2 より多く違わないことだけ確かめる
            assert!(
                c.decisions > 0 && c.fever_differ <= c.fever_differ_v2,
                "{c:?}"
            );
        } else {
            assert!(c.compared >= 100, "{c:?}");
            let seen = |y| c.yaku.get(y).copied().unwrap_or(0);
            assert!(seen("ippatsu") > 0 && seen("rinshan") > 0, "{c:?}");
        }
    }
}
