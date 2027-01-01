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
//! **「/ 10000」と書いた点の欄は、ルールの割る数 [`points_scale`] で割る**（天鳳三麻・雀魂三麻は 10000、フィーバーは 100）。
//!
//! **赤の欄（`state_x` の 5 つと `tile_x` の 1）は翻で数える**：赤 5 ＋ 赤 7・虹 7 × ルールの翻（[`mark_han`]。白ポッチは翻がないので入れない）。
//! 天鳳三麻・雀魂三麻では赤 5 の枚数と同じ
//!
//! 役ごとのあと何枚は (min(d, 9) + 1) / 10（届かないとき 1）。`yakuhai_pairs` だけは数 / 4

use super::*;
use crate::wide::NUM_TILES_WIDE;
use mj_core::game::TableState;
use mj_core::kyoku::{RANK_STATS, TableView, WIN_WAYS, YAKU_DIST, YAKU_IMPOSSIBLE};
use mj_core::rules::KitaMode;
use mj_core::shanten::shanten_kokushi;
use mj_core::yaku::{WinExtra, mark_han};

#[cfg(doc)]
use mj_core::kyoku::YAKU_DIST_NAMES;

/// `state_x` の長さ
pub const STATE_X: usize = 3 + 4 + 2 * 3 + YAKU_DIST + 1;
/// `tile_x` の牌の番号 1 つあたりの欄の数
pub const TILE_X_PER: usize = TILE_HEAD + YAKU_DIST + WIN_WAYS * 2 * RANK_STATS;
/// `tile_x` の候補ごとの始めの欄（版 2・版 3 で同じ。`Observer::tile_head`）
pub const TILE_HEAD: usize = 1 + 3 + 3;
/// `tile_x` の長さ（牌の番号の数は mj-features の定数から取る）
pub const TILE_X: usize = NUM_TILES * TILE_X_PER;
/// 広い卓の `tile_x` の、牌の番号 1 つあたりの欄の数（62）：末尾に、その牌を切って立直するとフィーバーになるか・ダブルか
/// （立直の候補でない牌は 0。`Kyoku::fever_reach` と同じ）。広い卓の `tile_x` は 44 行で、足した牌の打牌は 37〜43 の行だけに入る
pub const TILE_X_PER_WIDE: usize = TILE_X_PER + 2;
/// `act_x` の枠の数
pub const ACT_X_SLOTS: usize = 12;
/// 広い卓の `act_x` の枠の数（[`slot::PON_NEW`]・[`slot::NUKI_NEW`]）
pub const ACT_X_SLOTS_WIDE: usize = ACT_X_SLOTS + 6;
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
    /// 広い卓のポン（欄は [`PON`] と同じ）：赤 7 が 2 枚、赤 7 と虹 7、白ポッチと白
    pub const PON_NEW: usize = 12;
    /// 広い卓の北以外の抜きドラ（欄は [`KITA`] と同じ）：1m・フィ萬・バ萬
    pub const NUKI_NEW: usize = 15;
}

/// 観測の新しい版の足した配列
#[derive(Debug, Clone, PartialEq)]
pub struct ObservationX {
    pub state_x: Vec<f32>,
    pub events_x: Vec<i16>,
    pub tile_x: Vec<f32>,
    pub act_x: Vec<f32>,
}

pub(super) fn yd(d: i8) -> f32 {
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
        self.calc.forget();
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
    pub(super) fn dora_of(&self, st: &State) -> [u8; NUM_KINDS] {
        let mut d = [0u8; NUM_KINDS];
        for t in &st.indicators {
            for k in dora_kinds_from_indicator(self.rules.tiles.manzu, t.kind()) {
                d[k.index()] += 1;
            }
        }
        d
    }

    /// 席 `p` の副露と抜き北のドラの数（抜きドラを含む）
    pub(super) fn meld_dora(&self, st: &State, dora: &[u8; NUM_KINDS], p: usize) -> u32 {
        let mut n: u32 = (0..NUM_KINDS)
            .map(|k| u32::from(st.meld_tiles[p][k]) * u32::from(dora[k]))
            .sum();
        if self.rules.kita.mode == KitaMode::Nukidora {
            n += u32::from(st.kita[p]) * u32::from(self.rules.kita.dora_per_kita);
        }
        n
    }

    /// 赤 5 の枚数と [赤 7, 虹 7] の枚数 → 翻（点の計算と同じ [`mark_han`]）
    pub(super) fn red_han(&self, aka: u8, [red_sevens, rainbow_sevens]: [u8; 2]) -> f32 {
        let x = WinExtra {
            red_sevens,
            rainbow_sevens,
            ..WinExtra::default()
        };
        f32::from(mark_han(&self.rules, aka, &x).iter().sum::<u8>())
    }

    pub(super) fn table_view(&self, st: &State, seat: u8) -> TableView {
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
        let mut f = Vec::with_capacity(STATE_X);
        self.state_head(st, seat, &mut f);
        f.extend(yaku_fields(&v.yaku_distance(
            &self.rules,
            &self.calc,
            &st.own,
        )));
        f.push(self.draws_left(st, seat));
        debug_assert_eq!(f.len(), STATE_X);
        f
    }

    /// `state_x` の始めの 13 欄（版 2・版 3 で同じ）：自分のフリテン 3、自分のドラ・赤 4、相手ごとの副露のドラ・赤 6
    pub(super) fn state_head(&self, st: &State, seat: u8, f: &mut Vec<f32>) {
        let n = st.riichi.len();
        let s = usize::from(seat);
        // 待ち：自分の最後の打牌の後の 13 枚形の待ち（エンジンのフリテンと同じ。鳴き・槓の後も次の打牌まで変えない）
        // フィーバーの人はフリテンにならない（`Kyoku::furiten_flags`）
        let waits = if st.in_fever(seat) { 0 } else { st.own_waits };
        f.push(f32::from(u8::from(waits & st.disc_mask[s] != 0)));
        // 同巡・立直後の見逃しは、今の判断の牌（最後のイベント）を数えない
        f.push(f32::from(u8::from(
            !st.riichi[s] && waits & st.missed_prev.turn != 0,
        )));
        f.push(f32::from(u8::from(
            st.riichi[s] && waits & st.missed_prev.riichi != 0,
        )));
        let dora = self.dora_of(st);
        let hand_dora: u32 = (0..NUM_KINDS)
            .map(|k| u32::from(st.own[k]) * u32::from(dora[k]))
            .sum();
        f.push(hand_dora as f32 / 8.0);
        f.push(self.meld_dora(st, &dora, s) as f32 / 8.0);
        // 赤は翻で数える（赤 5・赤 7・虹 7。天鳳三麻・雀魂三麻では赤 5 の枚数と同じ）
        let in_melds = st.meld_sevens[s];
        let in_hand = [
            st.own_red_sevens.iter().sum::<u8>() - in_melds[0],
            st.own_rainbow_sevens.iter().sum::<u8>() - in_melds[1],
        ];
        f.push(self.red_han(st.own_red.iter().sum(), in_hand) / 3.0);
        f.push(self.red_han(st.own_meld_red, in_melds) / 3.0);
        for r in 1..4usize {
            if r >= n {
                f.extend([0.0; 2]);
                continue;
            }
            let p = (s + r) % n;
            f.push(self.meld_dora(st, &dora, p) as f32 / 8.0);
            f.push(self.red_han(st.meld_red[p], st.meld_sevens[p]) / 3.0);
        }
    }

    /// 自分があと何回ツモれるか / 24（版 2・版 3 で同じ）
    pub(super) fn draws_left(&self, st: &State, seat: u8) -> f32 {
        let (n, live, d) = self.draw_order(st, seat);
        let mine = if live > d { (live - d - 1) / n + 1 } else { 0 };
        mine as f32 / 24.0
    }

    /// あと何回ツモれるかの数え方：次にツモる人から順に山を引くとして（鳴き・槓は見ない）、（人数, ツモ山の残り, 自分が最初に引くのは何枚目〔0 始まり〕）
    pub(super) fn draw_order(&self, st: &State, seat: u8) -> (usize, usize, usize) {
        let n = st.riichi.len();
        let s = usize::from(seat);
        let total: u32 = st.own.iter().map(|&x| u32::from(x)).sum();
        let live = st.wall.live_remaining();
        let d = if total % 3 == 2 {
            n - 1
        } else {
            st.last_actor
                .map_or(0, |a| (s + n - (usize::from(a) + 1) % n) % n)
        };
        (n, live, d)
    }

    fn tile_x(&self, st: &State, v: &SeatView, seat: u8, choices: &[Action]) -> Vec<f32> {
        let rules = &self.rules;
        let s = usize::from(seat);
        let (rows, per) = if self.wide {
            (NUM_TILES_WIDE, TILE_X_PER_WIDE)
        } else {
            (NUM_TILES, TILE_X_PER)
        };
        let mut out = vec![0f32; rows * per];
        let mut done = [false; NUM_TILES_WIDE];
        let dora = self.dora_of(st);
        let table = self.table_view(st, seat);
        let meld_dora = self.meld_dora(st, &dora, s);
        for a in choices {
            let tile = match a {
                Action::Dahai { tile, .. } | Action::Reach { tile, .. } => *tile,
                _ => continue,
            };
            let i = self.ti(tile);
            let k = tile.kind().index();
            if self.wide && matches!(a, Action::Reach { .. }) && st.own[k] > 0 {
                let h = after_cut(v, tile).hand;
                if let Some(double) = v.fever_if_riichi(rules, &h, &v.sets) {
                    out[i * per + TILE_X_PER] = 1.0;
                    out[i * per + TILE_X_PER + 1] = f32::from(u8::from(double));
                }
            }
            if done[i] || st.own[k] == 0 {
                continue;
            }
            done[i] = true;
            let f = &mut out[i * per..(i + 1) * per];
            let after = self.tile_head(st, v, seat, tile, &dora, meld_dora, f);
            let h = after.hand;
            let yo = TILE_HEAD;
            f[yo..yo + YAKU_DIST]
                .copy_from_slice(&yaku_fields(&after.yaku_distance(rules, &self.calc, &h)));
            if let Some(o) = after.win_outlook(rules, &table, &h, st.riichi[s]) {
                let ro = yo + YAKU_DIST;
                for (way, cols) in o.iter().enumerate() {
                    for (c, x) in cols.iter().enumerate() {
                        let b = ro + (way * 2 + c) * RANK_STATS;
                        let mut vals = x.to_vec();
                        vals[3] /= 4.0;
                        // 点差は mj-core（`RankStats::gap_above`）が 10000 で割っている
                        vals[4] *= 10000.0 / self.scale;
                        f[b..b + RANK_STATS].copy_from_slice(&vals);
                    }
                }
            }
        }
        out
    }

    /// 打牌の候補 1 つの、版 2・版 3 で同じ始めの [`TILE_HEAD`] 欄（`f[..7]` に書く）：切った後にフリテンか、切った後のドラ・赤・抜きドラ / 8、
    /// 赤を抜いたダマ・立直の点 2、相手ごとにその牌が安全か 3。戻り値は切った後の見え方
    #[allow(clippy::too_many_arguments)]
    pub(super) fn tile_head(
        &self,
        st: &State,
        v: &SeatView,
        seat: u8,
        tile: Tile,
        dora: &[u8; NUM_KINDS],
        meld_dora: u32,
        f: &mut [f32],
    ) -> SeatView {
        let rules = &self.rules;
        let n = st.riichi.len();
        let s = usize::from(seat);
        let k = tile.kind().index();
        let after = after_cut(v, tile);
        let h = after.hand;
        let waits = self.forms.waits(&h, v.closed);
        let furiten = !st.in_fever(seat)
            && (waits & (st.disc_mask[s] | 1 << k) != 0
                || (st.riichi[s] && waits & st.missed.riichi != 0));
        f[0] = f32::from(u8::from(furiten));
        let hand_dora: u32 = (0..NUM_KINDS)
            .map(|x| u32::from(h[x]) * u32::from(dora[x]))
            .sum();
        let sevens = [
            after.ext.red_sevens.iter().sum(),
            after.ext.rainbow_sevens.iter().sum(),
        ];
        f[1] = ((hand_dora + meld_dora) as f32 + self.red_han(after.aka, sevens)) / 8.0;
        if let Some(w) = after.wait_info(rules) {
            f[2] = w.dama_points / self.scale;
            f[3] = w.riichi_points / self.scale;
        }
        for r in 1..4usize {
            if r < n {
                let p = (s + r) % n;
                let safe = st.disc_mask[p] | st.passed[p] | st.doujun[p];
                f[3 + r] = f32::from(u8::from(safe >> k & 1 == 1));
            }
        }
        after
    }

    pub(super) fn act_x(&self, st: &State, v: &SeatView, seat: u8, choices: &[Action]) -> Vec<f32> {
        let rules = &self.rules;
        let s = usize::from(seat);
        let slots = if self.wide {
            ACT_X_SLOTS_WIDE
        } else {
            ACT_X_SLOTS
        };
        let mut out = vec![0f32; slots * ACT_X_PER];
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
        let win_fields = |w: Option<mj_core::kyoku::WinNow>| self.win_fields(w);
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
                    let yakuhai = ki >= 31
                        || ki == st.bakaze
                        || k == v.jikaze
                        || (ki == NORTH && v.ext.north_yakuhai);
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
                            p.dama_points / self.scale,
                            f32::from(p.safe_tiles) / 14.0,
                        ]);
                    }
                    set(self.pon_slot(*x, *y), &f);
                }
                Action::Daiminkan | Action::Ankan(_) | Action::Kakan(_) => {
                    let Some((sl, act, kind)) = self.kan_slot(st, a) else {
                        continue;
                    };
                    let mut f = vec![1.0, 0.0, 0.0, riichi_opp as f32 / 3.0];
                    if let Some(after) = after_kan(v, act, kind) {
                        f[1] = f32::from(u8::from(after.has_yaku_now(rules, &after.hand)));
                        if let Some(w) = after.wait_info(rules) {
                            f[2] = w.dama_points / self.scale;
                        }
                    }
                    set(sl, &f);
                }
                Action::Kita | Action::KitaTile(_) => {
                    let Some((sl, _, kind)) = self.kan_slot(st, a) else {
                        continue;
                    };
                    let mut f = vec![1.0, 0.0];
                    if let Some(mut after) = after_kan(v, KanAct::Kita, kind)
                        && let Some(w) = after.wait_info(rules)
                    {
                        let with = w.dama_points;
                        pull(&mut after, kind, false);
                        let without = after.wait_info(rules).map_or(0.0, |x| x.dama_points);
                        f[1] = (with - without) / self.scale;
                    }
                    set(sl, &f);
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

impl Observer {
    /// ロン・ツモの枠の欄（和了できる 1・点・役満・区分 6・終わるか・着順・着順の変わり・上下の点差）。版 2 は `win_now`、
    /// 版 3 は `win_now_v3`（OBS_V3_DESIGN §J.11b）の値で同じ形に並べる。役がなければ始めの 1 だけ
    pub(super) fn win_fields(&self, w: Option<mj_core::kyoku::WinNow>) -> Vec<f32> {
        let mut f = vec![1.0];
        if let Some(w) = w {
            f.push(w.gain as f32 / self.scale);
            f.push(f32::from(u8::from(w.yakuman)));
            for c in 0..6 {
                f.push(f32::from(u8::from(w.limit_class == c)));
            }
            f.push(f32::from(u8::from(w.ends)));
            f.push(f32::from(w.rank_after) / 4.0);
            f.push(f32::from(w.rank_change) / 3.0);
            f.push(w.gap_above as f32 / self.scale);
            f.push(w.gap_below as f32 / self.scale);
        }
        f
    }

    /// ポン（手から出す 2 枚 `x`・`y`）の `act_x` の枠。版 2 と版 3（§D.3 の印）で同じ枠に置くため
    pub(super) fn pon_slot(&self, x: Tile, y: Tile) -> usize {
        let has = |v: Variant| x.variant() == v || y.variant() == v;
        let reds = u8::from(x.is_red()) + u8::from(y.is_red());
        if self.wide && has(Variant::Pocchi) {
            slot::PON_NEW + 2
        } else if self.wide && x.kind().num() == Some(7) && has(Variant::Red) {
            slot::PON_NEW + usize::from(has(Variant::Rainbow))
        } else {
            slot::PON + usize::from(reds.min(2))
        }
    }

    /// 槓・北抜きの行動の `act_x` の枠・種類・牌の種類（それ以外の行動・枠のない行動は None）。版 2 と版 3（§D.3 の待ちの残り）で同じ枠に置くため
    pub(super) fn kan_slot(&self, st: &State, a: &Action) -> Option<(usize, KanAct, TileKind)> {
        match a {
            Action::Daiminkan => st
                .last_discard
                .map(|k| (slot::DAIMINKAN, KanAct::Daiminkan, k)),
            Action::Ankan(k) => Some((slot::ANKAN, KanAct::Ankan, *k)),
            Action::Kakan(t) => Some((slot::KAKAN, KanAct::Kakan, t.kind())),
            Action::KitaTile(k) if self.wide => {
                Some((slot::NUKI_NEW + k.index() / 2, KanAct::Kita, *k))
            }
            Action::Kita => Some((slot::KITA, KanAct::Kita, TileKind::new(30).expect("north"))),
            _ => None,
        }
    }
}

/// 打牌の後の席から見える形（赤・赤 7・虹 7 は切った牌の印で減らす）
fn after_cut(v: &SeatView, tile: Tile) -> SeatView {
    let k = tile.kind().index();
    let mut a = v.clone();
    a.hand[k] -= 1;
    a.aka -= u8::from(tile.is_red());
    if k < 27 && k % 9 == 6 {
        a.ext.red_sevens[k / 9] -= u8::from(tile.variant() == Variant::Red);
        a.ext.rainbow_sevens[k / 9] -= u8::from(tile.variant() == Variant::Rainbow);
    }
    a
}

/// 抜いた牌を 1 枚足す（`add`）か戻す。`SeatView::kita` は抜いた牌の全部、`ext.pulled` は北以外の種類ごと
fn pull(v: &mut SeatView, kind: TileKind, add: bool) {
    let step = |n: &mut u8| *n = if add { *n + 1 } else { *n - 1 };
    step(&mut v.kita);
    if kind.index() != NORTH {
        step(&mut v.ext.pulled[kind.index()]);
    }
}

/// 北抜き・槓の後の席から見える形（嶺上牌を引く前）。できなければ None
pub(super) fn after_kan(v: &SeatView, act: KanAct, kind: TileKind) -> Option<SeatView> {
    let k = kind.index();
    let mut a = v.clone();
    match act {
        KanAct::Kita => {
            if a.hand[k] == 0 {
                return None;
            }
            a.hand[k] -= 1;
            pull(&mut a, kind, true);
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

#[cfg(test)]
mod tests {
    use super::*;
    use mj_core::rules::presets;

    /// 虹 7 を切れば虹 7、赤 7 を切れば赤 7、ほかの牌ならどちらも減らない（点は内訳によらないので、配列の値では見えない）
    #[test]
    fn cutting_a_marked_seven_reduces_only_its_own_count() {
        let rules = presets::fever_sanma();
        let obs = Observer::new(&rules);
        let mut st = State::new(&rules);
        for t in ["7pr", "7pn", "7sr", "5pr", "E"] {
            st.add_own(t.parse().unwrap());
        }
        let v = obs.view_of(&st, 0);
        let counts = |v: &SeatView| (v.ext.red_sevens, v.ext.rainbow_sevens, v.aka);
        assert_eq!(counts(&v), ([0, 1, 1], [0, 1, 0], 1));
        let cut = |t: &str| counts(&after_cut(&v, t.parse().unwrap()));
        assert_eq!(cut("7pn"), ([0, 1, 1], [0, 0, 0], 1));
        assert_eq!(cut("7pr"), ([0, 0, 1], [0, 1, 0], 1));
        assert_eq!(cut("7sr"), ([0, 1, 0], [0, 1, 0], 1));
        assert_eq!(cut("5pr"), ([0, 1, 1], [0, 1, 0], 0));
        assert_eq!(cut("E"), counts(&v));
    }
}
