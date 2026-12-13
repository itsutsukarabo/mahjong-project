//! 観測の新しい版の足した配列（OBS_V2_PLAN §1・§2、D-170・D-171）。
//!
//! 今の配列（`policy`・`events`・`mask`・`cand_x`・`cand_waits`・`opp_facts`・`opp_facts_ext`・`table_facts`）は 1 ビットも変えず、
//! 別の 4 つの配列を [`Observer::observe_x`] で作る（今の [`Observer::observe`] は呼ばない限り何も変わらない）。どれも見えている情報だけから。
//! 計算は mj-core の `SeatView` の関数（`kyoku/analysis.rs`・`kyoku/outlook.rs`）を呼ぶ（D-085。Python にルールを書かない）。
//!
//! - `state_x`（[`STATE_X`]）：自分の本当のフリテン 3（河・同巡の見逃し・立直後の見逃し）、自分のドラ・赤 4（手・副露〔抜き北を含む〕のドラ / 8、
//!   手・副露の赤 / 3。フリテンの待ちは自分の最後の打牌の後の 13 枚形の待ち）、相手ごと（相対の席 1〜3）の副露と抜き北で見えているドラ / 8・赤 / 3 の 6、役ごとのあと何枚 13（[`YAKU_DIST_NAMES`]）、
//!   自分があと何回ツモれるか / 24 の 1
//! - `events_x`：トークンごとの、手から出した赤の枚数（ポン・チー・大明槓・暗槓・加槓。ほかは 0）。`events` と同じ位置
//! - `tile_x`（牌の番号 [`NUM_TILES`] × [`TILE_X_PER`]。打牌・立直の候補でない牌は 0）：切った後にフリテンか 1、切った後のドラ・赤・抜きドラの合計 / 8 と、
//!   赤を切った後の正しいダマ・立直の点 / 10000 の 2、相手ごとにその牌が安全か 3、切った後の役ごとのあと何枚 13、
//!   点差の条件（道 4 × ダマ・立直 2 × [上がる割合・下がる割合・終わる割合・順位の期待値 / 4・すぐ上との点差 / 10000]）40
//! - `act_x`（枠 [`ACT_X_SLOTS`] × [`ACT_X_PER`]。枠の並びは [`slot`]。その行動ができない枠は 0）
//!
//! 役ごとのあと何枚は (min(d, 9) + 1) / 10（届かないとき 1）。`yakuhai_pairs` だけは数 / 4

use super::*;
use crate::NUM_TILES;
use mj_core::game::TableState;
use mj_core::kyoku::{RANK_STATS, TableView, WIN_WAYS, YAKU_DIST, YAKU_IMPOSSIBLE};
use mj_core::rules::KitaMode;
use mj_core::shanten::shanten_kokushi;

#[cfg(doc)]
use mj_core::kyoku::YAKU_DIST_NAMES;

/// `state_x` の長さ
pub const STATE_X: usize = 3 + 4 + 2 * 3 + YAKU_DIST + 1;
/// `tile_x` の牌の番号 1 つあたりの欄の数
pub const TILE_X_PER: usize = 1 + 3 + 3 + YAKU_DIST + WIN_WAYS * 2 * RANK_STATS;
/// `tile_x` の長さ（牌の番号の数は mj-features の定数から取る）
pub const TILE_X: usize = NUM_TILES * TILE_X_PER;
/// `act_x` の枠の数
pub const ACT_X_SLOTS: usize = 12;
/// `act_x` の枠 1 つあたりの欄の数
pub const ACT_X_PER: usize = 14;
/// `act_x` の長さ
pub const ACT_X: usize = ACT_X_SLOTS * ACT_X_PER;

/// `act_x` の枠の並びと、枠ごとの欄
pub mod slot {
    /// ロン：[1、受け取る点 / 10000、役満か、区分 6（満貫未満・満貫・跳満・倍満・三倍満・役満）、半荘が終わるか、局の後の順位 / 4、
    /// 順位の変化 / 3、すぐ上との点差 / 10000、すぐ下との点差 / 10000]（一発・裏ドラ・海底などは見ない）
    pub const RON: usize = 0;
    /// ツモ：ロンと同じ欄
    pub const TSUMO: usize = 1;
    /// 見送り（和了できるとき）：[1、見送ると同巡のフリテン、見送ると立直後のフリテン]
    pub const PASS_WIN: usize = 2;
    /// 見送り（鳴けるとき）：[1、今の手に役があるか（手の中の役牌の暗刻・副露の役牌・ダマの役の付く待ち）]
    pub const PASS_CALL: usize = 3;
    /// ポン（手から出す赤の数 0・1・2）：[1、字牌か、役牌か、手の枚数 / 3、暗刻を崩すか、その牌のドラの数 / 4、使う赤 / 2、
    /// 鳴いた後に役があるか、役の付く待ちの残り / 12、役を見た一番良い打牌の後のシャンテン数 / 8・受け入れ / 60・ダマの点 / 10000、
    /// 鳴いた後に残る立直者全員の現物の枚数 / 14]
    pub const PON: usize = 4;
    /// 大明槓・暗槓・加槓：[1、鳴いた後に役があるか、聴牌ならダマの点 / 10000、立直している相手の数 / 3]（暗槓・加槓が何通りもあるときは最初の 1 つ）
    pub const DAIMINKAN: usize = 7;
    pub const ANKAN: usize = 8;
    pub const KAKAN: usize = 9;
    /// 北抜き：[1、抜いた後が聴牌なら、抜きドラで増えるダマの点 / 10000]
    pub const KITA: usize = 10;
    /// 九種九牌：[1、么九牌の種類の数 / 13、国士無双のシャンテン数 / 13]
    pub const KYUSHU: usize = 11;
}

/// 観測の新しい版の足した配列
#[derive(Debug, Clone, PartialEq)]
pub struct ObservationX {
    pub state_x: Vec<f32>,
    pub events_x: Vec<i16>,
    pub tile_x: Vec<f32>,
    pub act_x: Vec<f32>,
}

fn yd(d: i8) -> f32 {
    (f32::from(d.clamp(-1, YAKU_IMPOSSIBLE)) + 1.0) / 10.0
}

fn yaku_fields(d: &[i8; YAKU_DIST]) -> [f32; YAKU_DIST] {
    let mut out = [0f32; YAKU_DIST];
    for (i, x) in d.iter().enumerate() {
        out[i] = if i == 2 { f32::from(*x) / 4.0 } else { yd(*x) };
    }
    out
}

impl Observer {
    /// OBS_V2 の足した配列（[`ObservationX`]）。引数は [`Observer::observe`] と同じ
    pub fn observe_x(&self, events: &[Event], seat: u8, choices: &[Action]) -> ObservationX {
        let view = seat_view(&self.rules, events, seat);
        let (st, tokens) = self.replay(&view, seat);
        debug_assert_eq!(st.token_red.len(), tokens.len());
        self.x_from_state(&st, seat, choices)
    }

    /// 今の観測と足した配列を、イベント列を 1 回なぞって両方作る（`observe` と `observe_x` を別に呼んだときと同じ値）
    pub fn observe_with_x(
        &self,
        events: &[Event],
        seat: u8,
        choices: &[Action],
        reward: &RewardInput,
    ) -> (Observation, ObservationX) {
        let (o, st) = self.observe_state(events, seat, choices, reward);
        let x = self.x_from_state(&st, seat, choices);
        (o, x)
    }

    fn x_from_state(&self, st: &State, seat: u8, choices: &[Action]) -> ObservationX {
        let v = self.view_of(st, seat);
        ObservationX {
            state_x: self.state_x(st, &v, seat),
            events_x: st.token_red.clone(),
            tile_x: self.tile_x(st, &v, seat, choices),
            act_x: self.act_x(st, &v, seat, choices),
        }
    }

    /// 種類ごとのドラの数（表示牌から。抜きドラは別）
    fn dora_of(&self, st: &State) -> [u8; NUM_KINDS] {
        let mut d = [0u8; NUM_KINDS];
        for t in &st.indicators {
            for k in dora_kinds_from_indicator(self.rules.tiles.manzu, t.kind()) {
                d[k.index()] += 1;
            }
        }
        d
    }

    /// 席 `p` の副露と抜き北のドラの数（抜きドラを含む）
    fn meld_dora(&self, st: &State, dora: &[u8; NUM_KINDS], p: usize) -> u32 {
        let mut n: u32 = (0..NUM_KINDS)
            .map(|k| u32::from(st.meld_tiles[p][k]) * u32::from(dora[k]))
            .sum();
        if self.rules.kita.mode == KitaMode::Nukidora {
            n += u32::from(st.kita[p]) * u32::from(self.rules.kita.dora_per_kita);
        }
        n
    }

    fn table_view(&self, st: &State, seat: u8) -> TableView {
        TableView {
            start: TableState {
                bakaze: (st.bakaze - 27) as u8,
                kyoku_num: st.kyoku.saturating_sub(1),
                honba: st.honba,
                kyotaku: st.start_kyotaku,
                oya: st.oya,
                scores: st.start_scores.clone(),
            },
            scores: st.scores.clone(),
            kyotaku: st.kyotaku,
            seat,
        }
    }

    fn state_x(&self, st: &State, v: &SeatView, seat: u8) -> Vec<f32> {
        let n = st.riichi.len();
        let s = usize::from(seat);
        let mut f = Vec::with_capacity(STATE_X);
        let total: u32 = st.own.iter().map(|&x| u32::from(x)).sum();
        // 待ち：自分の最後の打牌の後の 13 枚形の待ち（エンジンのフリテンと同じ。鳴き・槓の後も次の打牌まで変えない）
        let waits = st.own_waits;
        f.push(f32::from(u8::from(waits & st.disc_mask[s] != 0)));
        // 同巡・立直後の見逃しは、今の判断の牌（最後のイベント）を数えない
        f.push(f32::from(u8::from(
            !st.riichi[s] && waits & st.doujun_prev[s] != 0,
        )));
        f.push(f32::from(u8::from(
            st.riichi[s] && waits & st.passed_prev[s] != 0,
        )));
        let dora = self.dora_of(st);
        let hand_dora: u32 = (0..NUM_KINDS)
            .map(|k| u32::from(st.own[k]) * u32::from(dora[k]))
            .sum();
        f.push(hand_dora as f32 / 8.0);
        f.push(self.meld_dora(st, &dora, s) as f32 / 8.0);
        f.push(f32::from(st.own_red.iter().sum::<u8>()) / 3.0);
        f.push(f32::from(st.own_meld_red) / 3.0);
        for r in 1..4usize {
            if r >= n {
                f.extend([0.0; 2]);
                continue;
            }
            let p = (s + r) % n;
            f.push(self.meld_dora(st, &dora, p) as f32 / 8.0);
            f.push(f32::from(st.meld_red[p]) / 3.0);
        }
        f.extend(yaku_fields(&v.yaku_distance(
            &self.rules,
            &self.calc,
            &st.own,
        )));
        // あと何回ツモれるか：次にツモる人から順に山を引くとして（鳴き・槓は見ない）
        let live = self.live0.saturating_sub(st.draws as usize);
        let d = if total % 3 == 2 {
            n - 1
        } else {
            st.last_actor
                .map_or(0, |a| (s + n - (usize::from(a) + 1) % n) % n)
        };
        let mine = if live > d { (live - d - 1) / n + 1 } else { 0 };
        f.push(mine as f32 / 24.0);
        debug_assert_eq!(f.len(), STATE_X);
        f
    }

    fn tile_x(&self, st: &State, v: &SeatView, seat: u8, choices: &[Action]) -> Vec<f32> {
        let rules = &self.rules;
        let n = st.riichi.len();
        let s = usize::from(seat);
        let mut out = vec![0f32; TILE_X];
        let mut done = [false; NUM_TILES];
        let dora = self.dora_of(st);
        let table = self.table_view(st, seat);
        let meld_dora = self.meld_dora(st, &dora, s);
        for a in choices {
            let tile = match a {
                Action::Dahai { tile, .. } | Action::Reach { tile, .. } => *tile,
                _ => continue,
            };
            let i = tile_index(tile);
            let k = tile.kind().index();
            if done[i] || st.own[k] == 0 {
                continue;
            }
            done[i] = true;
            let mut after = v.clone();
            after.hand[k] -= 1;
            after.aka -= u8::from(tile.is_red());
            let h = after.hand;
            let f = &mut out[i * TILE_X_PER..(i + 1) * TILE_X_PER];
            let waits = agari::waits(&h, v.closed);
            let furiten = waits & (st.disc_mask[s] | 1 << k) != 0
                || (st.riichi[s] && waits & st.passed[s] != 0);
            f[0] = f32::from(u8::from(furiten));
            let hand_dora: u32 = (0..NUM_KINDS)
                .map(|x| u32::from(h[x]) * u32::from(dora[x]))
                .sum();
            f[1] = (hand_dora + meld_dora + u32::from(after.aka)) as f32 / 8.0;
            if let Some(w) = after.wait_info(rules) {
                f[2] = w.dama_points / 10000.0;
                f[3] = w.riichi_points / 10000.0;
            }
            for r in 1..4usize {
                if r < n {
                    let p = (s + r) % n;
                    let safe = st.disc_mask[p] | st.passed[p] | st.doujun[p];
                    f[3 + r] = f32::from(u8::from(safe >> k & 1 == 1));
                }
            }
            let yo = 7;
            f[yo..yo + YAKU_DIST]
                .copy_from_slice(&yaku_fields(&after.yaku_distance(rules, &self.calc, &h)));
            if let Some(o) = after.win_outlook(rules, &table, &h, st.riichi[s]) {
                let ro = yo + YAKU_DIST;
                for (way, cols) in o.iter().enumerate() {
                    for (c, x) in cols.iter().enumerate() {
                        let b = ro + (way * 2 + c) * RANK_STATS;
                        let mut vals = x.to_vec();
                        vals[3] /= 4.0;
                        f[b..b + RANK_STATS].copy_from_slice(&vals);
                    }
                }
            }
        }
        out
    }

    fn act_x(&self, st: &State, v: &SeatView, seat: u8, choices: &[Action]) -> Vec<f32> {
        let rules = &self.rules;
        let s = usize::from(seat);
        let mut out = vec![0f32; ACT_X];
        let table = self.table_view(st, seat);
        let riichi_opp = (0..st.riichi.len())
            .filter(|&p| p != s && st.riichi[p])
            .count();
        let dora = self.dora_of(st);
        let mut set = |slot: usize, vals: &[f32]| {
            let f = &mut out[slot * ACT_X_PER..(slot + 1) * ACT_X_PER];
            if f[0] == 0.0 {
                f[..vals.len()].copy_from_slice(vals);
            }
        };
        let win_fields = |w: Option<mj_core::kyoku::WinNow>| -> Vec<f32> {
            let mut f = vec![1.0];
            if let Some(w) = w {
                f.push(w.gain as f32 / 10000.0);
                f.push(f32::from(u8::from(w.yakuman)));
                for c in 0..6 {
                    f.push(f32::from(u8::from(w.limit_class == c)));
                }
                f.push(f32::from(u8::from(w.ends)));
                f.push(f32::from(w.rank_after) / 4.0);
                f.push(f32::from(w.rank_change) / 3.0);
                f.push(w.gap_above as f32 / 10000.0);
                f.push(w.gap_below as f32 / 10000.0);
            }
            f
        };
        let can_win = choices
            .iter()
            .any(|a| matches!(a, Action::Ron | Action::Tsumo));
        let can_call = choices
            .iter()
            .any(|a| matches!(a, Action::Pon(..) | Action::Chi(..) | Action::Daiminkan));
        for a in choices {
            match a {
                Action::Ron => {
                    if let (Some(t), Some(l)) = (st.last_tile, st.last_actor) {
                        let w = v.win_now(
                            rules,
                            &table,
                            &st.own,
                            t.kind(),
                            Some(l),
                            st.riichi[s],
                            t.is_red(),
                        );
                        set(slot::RON, &win_fields(w));
                    }
                }
                Action::Tsumo => {
                    if let Some(t) = st.drawn {
                        let mut h = st.own;
                        h[t.kind().index()] -= 1;
                        let w = v.win_now(rules, &table, &h, t.kind(), None, st.riichi[s], false);
                        set(slot::TSUMO, &win_fields(w));
                    }
                }
                Action::Pass if can_win => {
                    let ron = choices.iter().any(|x| matches!(x, Action::Ron));
                    set(
                        slot::PASS_WIN,
                        &[
                            1.0,
                            f32::from(u8::from(ron && !st.riichi[s])),
                            f32::from(u8::from(ron && st.riichi[s])),
                        ],
                    );
                }
                Action::Pass if can_call => {
                    set(
                        slot::PASS_CALL,
                        &[1.0, f32::from(u8::from(v.has_yaku_now(rules, &st.own)))],
                    );
                }
                Action::Pon(x, y) => {
                    let k = x.kind();
                    let ki = k.index();
                    let reds = u8::from(x.is_red()) + u8::from(y.is_red());
                    let yakuhai = ki >= 31 || ki == st.bakaze || k == v.jikaze;
                    let mut f = vec![
                        1.0,
                        f32::from(u8::from(ki >= 27)),
                        f32::from(u8::from(yakuhai)),
                        f32::from(st.own[ki]) / 3.0,
                        f32::from(u8::from(st.own[ki] >= 3)),
                        f32::from(dora[ki]) / 4.0,
                        f32::from(reds) / 2.0,
                    ];
                    if let Some(p) = v.pon_yaku_lookahead(rules, &self.calc, k) {
                        f.extend([
                            f32::from(u8::from(p.yaku)),
                            f32::from(p.dama_remaining) / 12.0,
                            f32::from(p.shanten) / 8.0,
                            f32::from(p.ukeire) / 60.0,
                            p.dama_points / 10000.0,
                            f32::from(p.safe_tiles) / 14.0,
                        ]);
                    }
                    set(slot::PON + usize::from(reds.min(2)), &f);
                }
                Action::Daiminkan | Action::Ankan(_) | Action::Kakan(_) => {
                    let (sl, act, kind) = match a {
                        Action::Daiminkan => match st.last_discard {
                            Some(k) => (slot::DAIMINKAN, KanAct::Daiminkan, k),
                            None => continue,
                        },
                        Action::Ankan(k) => (slot::ANKAN, KanAct::Ankan, *k),
                        Action::Kakan(t) => (slot::KAKAN, KanAct::Kakan, t.kind()),
                        _ => unreachable!(),
                    };
                    let mut f = vec![1.0, 0.0, 0.0, riichi_opp as f32 / 3.0];
                    if let Some(after) = after_kan(v, act, kind) {
                        f[1] = f32::from(u8::from(after.has_yaku_now(rules, &after.hand)));
                        if let Some(w) = after.wait_info(rules) {
                            f[2] = w.dama_points / 10000.0;
                        }
                    }
                    set(sl, &f);
                }
                Action::Kita => {
                    let mut f = vec![1.0, 0.0];
                    if let Some(mut after) =
                        after_kan(v, KanAct::Kita, TileKind::new(30).expect("north"))
                        && let Some(w) = after.wait_info(rules)
                    {
                        let with = w.dama_points;
                        after.kita -= 1;
                        let without = after.wait_info(rules).map_or(0.0, |x| x.dama_points);
                        f[1] = (with - without) / 10000.0;
                    }
                    set(slot::KITA, &f);
                }
                Action::Kyushu => {
                    let kinds = (0..NUM_KINDS)
                        .filter(|&k| {
                            st.own[k] > 0
                                && TileKind::new(k as u8).expect("kind").is_terminal_or_honor()
                        })
                        .count();
                    set(
                        slot::KYUSHU,
                        &[
                            1.0,
                            kinds as f32 / 13.0,
                            f32::from(shanten_kokushi(&st.own)) / 13.0,
                        ],
                    );
                }
                _ => {}
            }
        }
        out
    }
}

/// 北抜き・槓の後の席から見える形（嶺上牌を引く前）。できなければ None
fn after_kan(v: &SeatView, act: KanAct, kind: TileKind) -> Option<SeatView> {
    let k = kind.index();
    let mut a = v.clone();
    match act {
        KanAct::Kita => {
            if a.hand[k] == 0 {
                return None;
            }
            a.hand[k] -= 1;
            a.kita += 1;
        }
        KanAct::Kakan => {
            if a.hand[k] == 0 {
                return None;
            }
            a.hand[k] -= 1;
            let i = a
                .sets
                .iter()
                .position(|s| s.kind == OpenKind::Pon && s.tile == kind)?;
            a.sets[i].kind = OpenKind::Minkan;
        }
        KanAct::Ankan => {
            if a.hand[k] < 4 {
                return None;
            }
            a.hand[k] -= 4;
            a.sets.push(OpenSet {
                kind: OpenKind::Ankan,
                tile: kind,
            });
        }
        KanAct::Daiminkan => {
            if a.hand[k] < 3 {
                return None;
            }
            a.hand[k] -= 3;
            a.sets.push(OpenSet {
                kind: OpenKind::Minkan,
                tile: kind,
            });
            a.closed = false;
        }
    }
    Some(a)
}
