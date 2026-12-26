//! 観測の版 3 の足した配列（OBS_V3_DESIGN §J。案 L1・行の大きさの案 (b)、オーナー 2026-12-18）。
//!
//! 版 2（[`super::x`]、`observe_with_x`）の配列は 1 ビットも変えず、版 3 は別の関数 [`Observer::observe_with_x3`] で作る。
//! 版 3 では版 2 の今の 13 種の役の距離・古い点差の条件などは計算しない。どれも見えている情報だけから。
//!
//! - `state_x`（[`STATE_X3`]）：版 2 の始めの 13 欄（[`Observer::state_head`]）／役の距離 19（[`crate::yaku_dist`]）＋ 役牌の対子以上の種類の数 / 4／
//!   打点の見込み 19 × 2（§B.1。役ごとに［ロン・ツモの翻の段 ÷ 9］。フィーバー〔`han_linear`〕は翻 ÷ 10・役満はルールの翻（四暗刻だけなら suuankou_han）・40 翻で切る、CURRICULUM_V2 §16 の 4・オーナー 2026-12-26）／
//!   あと何回ツモれるか／事実の欄 10／逆転条件 45／（広い卓だけ）今の手のフィーバーの道のり 11（[`crate::fever_dist`]、(d ＋ 1) ÷ 10）
//! - `tile_ids`・`tile_x`：打牌・立直の候補の牌の番号（`policy` の牌の番号、重なりなし、小さい順）と、その行（[`TILE_X3_PER`] 欄）だけ（案 (b)）。
//!   行は 版 2 の始めの 7 欄（[`Observer::tile_head`]）／役の距離 19 ＋ 役牌の数／打点の見込み 38（切った後の手）／点差の条件 40／裏ドラ 8／
//!   （広い卓だけ）立直するとフィーバーか・ダブルか 2 ＋ 切った後の手のフィーバーの道のり 11
//! - `act_x`（枠 × [`ACT_X3_PER`]）：版 2 の 14 欄 ＋ 鳴き・槓・北抜きの後の打牌の項 69（§D.3）
//!
//! **まだ 0 の欄**（エンジンの口・決めることを待つ。OBS_V3_DESIGN §J.9）：§D.3 の切れる牌・形を保つ牌（§J.11。抜きドラの牌を切れない
//! 決まりの口を決める）、フィーバーの逆転条件。事実の欄・ダブル立直・包は `seen_facts`（§J.10）、
//! 裏ドラは `ura_outlook`（§J.8）

use super::x::yd;
use super::*;
use crate::fever_dist::{FEVER_FIELDS, FeverCache, FeverDist, FeverInput};
use crate::yaku_dist::YAKU_IMPOSSIBLE;
use crate::yaku_dist::{DistInput, FAMILIES, Shared, YakuDist, to_value};
use mj_core::kyoku::{
    RANK_STATS, STEP_NONE, SeenFacts, WIN_WAYS, han_step_of, han_step_of_step, kuikae_forbidden,
    reversal_table, seen_facts, seen_win_situation,
};
use mj_core::rules::Scoring;
use mj_core::wall::kind_in_use;
use mj_core::yaku::{
    RiichiKind, Yaku, YakuItem, base_and_limit, form_yaku_han, linear_han, yakuman_base,
};

/// 打点の見込みの欄（[`crate::yaku_dist::FAMILY_NAMES`] の順）の役。`None` は一般形（立直して和了）、役満の 2 欄は別に扱う
const EST_YAKU: [Option<Yaku>; FAMILIES] = [
    None,
    Some(Yaku::Chiitoitsu),
    Some(Yaku::Tanyao),
    Some(Yaku::YakuhaiHaku),
    Some(Yaku::Pinfu),
    Some(Yaku::Iipeikou),
    Some(Yaku::Ryanpeikou),
    Some(Yaku::Chanta),
    Some(Yaku::Junchan),
    Some(Yaku::Ittsu),
    Some(Yaku::SanshokuDoukou),
    Some(Yaku::Toitoi),
    Some(Yaku::Sanankou),
    Some(Yaku::Shousangen),
    Some(Yaku::Honroutou),
    Some(Yaku::Honitsu),
    Some(Yaku::Chinitsu),
    None,
    None,
];

/// 役の距離の欄（19 ＋ 役牌の対子以上の種類の数）
pub const YAKU3: usize = FAMILIES + 1;
/// 打点の見込みの欄（役ごとに ロン・ツモ の翻の段）
pub const EST3: usize = FAMILIES * 2;
/// 事実の欄（流し満貫 3・槓の数と槓にできる組の数 2・第 1 巡 1・一発の巡のツモ 1・海底の順番 1・役がある ロン/ツモ 2）
pub const FACTS3: usize = 10;
/// 逆転条件の欄（抜くのに要る段 18・その翻の段 18・終わる段 9）
pub const REV3: usize = 45;
/// `state_x`（版 3）の長さ：始めの 13 ＋ 役の距離 ＋ 打点の見込み ＋ あと何回ツモれるか ＋ 事実 ＋ 逆転条件
pub const STATE_X3: usize = 13 + YAKU3 + EST3 + 1 + FACTS3 + REV3;
/// 裏ドラの欄（道 4 × ［裏の期待翻、裏で順位が上がる割合］。§J.8）
pub const URA3: usize = WIN_WAYS * 2;
/// `tile_x`（版 3）の行の欄の数
pub const TILE_X3_PER: usize = TILE_HEAD + YAKU3 + EST3 + WIN_WAYS * 2 * RANK_STATS + URA3;
/// 広い卓の行の欄の数（末尾に、その牌を切って立直するとフィーバーになるか・ダブルか〔版 2 と同じ〕と、
/// 切った後の手のフィーバーの道のり 11〔[`crate::fever_dist`]、(d ＋ 1) ÷ 10。CURRICULUM_V2 §16・オーナー 2026-12-22〕）
pub const TILE_X3_PER_WIDE: usize = TILE_X3_PER + 2 + FEVER_FIELDS;
/// 広い卓の `state_x` の長さ（末尾に、今の手のフィーバーの道のり 11。(d ＋ 1) ÷ 10）
pub const STATE_X3_WIDE: usize = STATE_X3 + FEVER_FIELDS;
/// 1 つの判断の打牌・立直の候補の牌の番号の数の上限（手の中の牌は 14 枚まで。案 (b) の行の数）
pub const TILE_X3_ROWS: usize = 14;
/// §D.3 の欄（その後に切れる牌の印 34、形を保つ牌の印 34、その牌を切った後の待ちの残り 1）
pub const CALL3: usize = NUM_KINDS * 2 + 1;
/// `act_x`（版 3）の枠 1 つあたりの欄の数
pub const ACT_X3_PER: usize = ACT_X_PER + CALL3;

/// 観測の版 3 の足した配列
#[derive(Debug, Clone, PartialEq)]
pub struct ObservationX3 {
    pub state_x: Vec<f32>,
    /// 版 2 と同じ（トークンごとの、手から出した赤の枚数）
    pub events_x: Vec<i16>,
    /// 打牌・立直の候補の牌の番号（小さい順、[`TILE_X3_ROWS`] まで）
    pub tile_ids: Vec<u8>,
    /// `tile_ids` の行（`tile_ids.len()` × 行の欄の数）
    pub tile_x: Vec<f32>,
    pub act_x: Vec<f32>,
}

impl Observer {
    /// 今の観測と版 3 の足した配列を、イベント列を 1 回なぞって作る（今の観測は `observe` と同じ値）
    pub fn observe_with_x3(
        &self,
        events: &[Event],
        seat: u8,
        choices: &[Action],
        reward: &RewardInput,
    ) -> (Observation, ObservationX3) {
        let (o, st) = self.observe_state(events, seat, choices, reward);
        let x = self.x3_from_state(&st, events, seat, choices);
        (o, x)
    }

    /// 版 3 の行の欄の数（広い卓は 2 つ多い）
    pub fn tile_x3_per(&self) -> usize {
        if self.wide {
            TILE_X3_PER_WIDE
        } else {
            TILE_X3_PER
        }
    }

    /// 版 3 の `state_x` の長さ（広い卓は道のりの 11 欄が多い）
    pub fn state_x3_len(&self) -> usize {
        if self.wide { STATE_X3_WIDE } else { STATE_X3 }
    }

    /// 版 3 の `act_x` の枠の数（版 2 と同じ）
    pub fn act_x3_slots(&self) -> usize {
        if self.wide {
            ACT_X_SLOTS_WIDE
        } else {
            ACT_X_SLOTS
        }
    }

    fn x3_from_state(
        &self,
        st: &State,
        events: &[Event],
        seat: u8,
        choices: &[Action],
    ) -> ObservationX3 {
        let v = self.view_of(st, seat);
        let shared = Shared::default();
        // 見えている事実（§J.10。エンジンの `seen_facts`、イベント列だけから）
        let sf = seen_facts(&self.rules, events, seat);
        let (mut state_x, now) = self.state_x3(st, &v, seat, &shared, &sf);
        // フィーバーの道のり（広い卓だけ。今の手と、打牌・立直の候補の行の切った後の手。色の表は同じ判断で使い回す）
        let fcache = FeverCache::new();
        let fnow = self.wide.then(|| {
            let d = FeverDist::with_cache(&self.fever_input(st, &v, seat, st.own), &fcache).all();
            state_x.extend(d.iter().map(|&x| fever_value(x)));
            d
        });
        debug_assert_eq!(state_x.len(), self.state_x3_len());
        let (tile_ids, tile_x) = self.tile_x3(
            st,
            &v,
            seat,
            choices,
            &shared,
            Now {
                dist: &now,
                sf: &sf,
                fever: fnow.as_ref().map(|d| (d, &fcache)),
            },
        );
        ObservationX3 {
            state_x,
            events_x: st.token_red.clone(),
            tile_ids,
            tile_x,
            act_x: self.act_x3(st, events, &v, seat, choices),
        }
    }

    /// フィーバーの道のりの入力（手 `hand`、見えている枚数は席から見える枚数 − 手。役の距離と同じ）
    fn fever_input<'a>(
        &'a self,
        st: &State,
        v: &'a SeatView,
        seat: u8,
        hand: KindCounts,
    ) -> FeverInput<'a> {
        let s = usize::from(seat);
        FeverInput {
            rules: &self.rules,
            hand,
            sets: &v.sets,
            seen: std::array::from_fn(|k| v.seen[k].saturating_sub(hand[k])),
            nuki: st.nuki[s],
            riichi: st.riichi[s],
            fever_started: st.fever.is_some(),
        }
    }

    /// 役の距離の入力（手 `hand`、見えている枚数は席から見える枚数 − 手）
    fn dist_input<'a>(&self, v: &'a SeatView, hand: KindCounts) -> DistInput<'a> {
        let mut seen = [0u8; NUM_KINDS];
        for (k, s) in seen.iter_mut().enumerate() {
            *s = v.seen[k].saturating_sub(hand[k]);
        }
        DistInput {
            hand,
            sets: &v.sets,
            seen,
            exists: std::array::from_fn(|k| {
                kind_in_use(
                    self.rules.tiles.manzu,
                    TileKind::new(k as u8).expect("kind"),
                )
            }),
            yakuhai: std::array::from_fn(|k| yakuhai_kind(v, k)),
            kuitan: self.rules.calls.kuitan,
            forms: mj_core::agari::Forms::of(&self.rules),
        }
    }

    /// 役の距離 19 ＋ 役牌の対子以上の種類の数（`f` に書く）。戻り値は 19 欄の値（打牌の候補の省き方に使う）
    fn yaku3(
        &self,
        v: &SeatView,
        hand: KindCounts,
        shared: &Shared,
        before: Option<&[i8; FAMILIES]>,
        f: &mut [f32],
    ) -> ([i8; FAMILIES], bool) {
        let inp = self.dist_input(v, hand);
        let y = YakuDist::with_shared(&inp, shared);
        let d = match before {
            Some(b) => y.all_after_discard(b),
            None => y.all(),
        };
        // フィーバー（han_linear）だけ：役満のまとめの欄が四暗刻だけで届くか（ほかの役満がそれより遠い）。打点の見込みの翻を
        // `yakuman.suuankou_han` と `yakuman.han_value` で分ける（オーナー 2026-12-26）。天鳳三麻・雀魂三麻では数えない
        let suuankou_only = self.rules.points.scoring == Scoring::HanLinear
            && d[FAMILIES - 1] < YAKU_IMPOSSIBLE
            && to_value(y.yakuman_but_suuankou()) > d[FAMILIES - 1];
        for (i, x) in d.iter().enumerate() {
            f[i] = yd(*x);
        }
        let pairs = (27..NUM_KINDS)
            .filter(|&k| inp.exists[k] && inp.yakuhai[k] && hand[k] >= 2)
            .count();
        f[FAMILIES] = pairs as f32 / 4.0;
        (d, suuankou_only)
    }

    fn state_x3(
        &self,
        st: &State,
        v: &SeatView,
        seat: u8,
        shared: &Shared,
        sf: &SeenFacts,
    ) -> (Vec<f32>, [i8; FAMILIES]) {
        let mut f = Vec::with_capacity(STATE_X3);
        self.state_head(st, seat, &mut f);
        let mut y = [0f32; YAKU3];
        let (now, suuankou_only) = self.yaku3(v, st.own, shared, None, &mut y);
        f.extend(y);
        // 打点の見込み（§B.1）
        let mut est = [0f32; EST3];
        let s = usize::from(seat);
        let dora = self.dora_of(st);
        let dh = self.dora_han(v, &st.own, &dora, self.meld_dora(st, &dora, s));
        self.est3(
            v.closed,
            sf.riichi[0],
            sf.riichi_if_declared,
            dh,
            &now,
            suuankou_only,
            &mut est,
        );
        f.extend(est);
        f.push(self.draws_left(st, seat));
        // 事実の欄
        let mut facts = [0f32; FACTS3];
        // 流し満貫がまだ可能か（自分、相対の席 1・2）・第 1 巡か・一発の巡のうちに自分が引く回数（§J.10、エンジンの `seen_facts`）
        for (i, &x) in sf.nagashi.iter().take(3).enumerate() {
            facts[i] = f32::from(u8::from(x));
        }
        facts[5] = f32::from(u8::from(sf.first_turn));
        facts[6] = f32::from(sf.ippatsu_draws);
        // 自分が海底を引く順番か：あと何回ツモれるかと同じ数え方（鳴き・槓は見ない）で、これから引く山の最後の牌が自分に当たるか（引いた後は 0）
        let (n, live, d) = self.draw_order(st, seat);
        facts[7] = f32::from(u8::from(live > d && (live - 1 - d) % n == 0));
        // 槓の数と、槓にできる組の数（手の中の 4 枚・暗刻、4 枚目が見えていないポン）/ 4
        let kans = v
            .sets
            .iter()
            .filter(|s| matches!(s.kind, OpenKind::Ankan | OpenKind::Minkan))
            .count();
        let can = (0..NUM_KINDS).filter(|&k| st.own[k] >= 3).count()
            + v.sets
                .iter()
                .filter(|s| s.kind == OpenKind::Pon && v.seen[s.tile.index()] < 4)
                .count();
        facts[3] = kans as f32 / 4.0;
        facts[4] = can as f32 / 4.0;
        // 役がある（ロン・ツモ）：今の手が 3n+1 枚のとき（D.1 の 7、`yaku_now`）
        let total: u32 = st.own.iter().map(|&x| u32::from(x)).sum();
        if total % 3 == 1 {
            let y = v.yaku_now(&self.rules, &st.own);
            facts[8] = f32::from(u8::from(y.ron));
            facts[9] = f32::from(u8::from(y.tsumo));
        }
        f.extend(facts);
        // 逆転条件（§A）：三麻の符と翻のルールだけ（ほかは 0）。包は見えている事実（§J.10）の相対の席ごとの包の人
        f.extend(self.reversal3(st, seat, [sf.pao[0], sf.pao[1], sf.pao[2]]));
        debug_assert_eq!(f.len(), STATE_X3);
        (f, now)
    }

    /// 手の中・副露・抜いた北のドラと、赤 5・赤 7・虹 7 の翻（裏ドラは入れない。版 2 の `tile_x` の 1 欄と同じ数え方）
    fn dora_han(
        &self,
        v: &SeatView,
        hand: &KindCounts,
        dora: &[u8; NUM_KINDS],
        meld_dora: u32,
    ) -> u32 {
        let hand_dora: u32 = (0..NUM_KINDS)
            .map(|k| u32::from(hand[k]) * u32::from(dora[k]))
            .sum();
        let sevens = [
            v.ext.red_sevens.iter().sum(),
            v.ext.rainbow_sevens.iter().sum(),
        ];
        hand_dora + meld_dora + self.red_han(v.aka, sevens) as u32
    }

    /// 打点の見込み 38（OBS_V3_DESIGN §B.1）：役の距離 `dist` の欄ごとに［ロンの翻の段 ÷ 9、ツモの翻の段 ÷ 9］。
    /// 翻 ＝ その役の翻（`form_yaku_han`。門前か副露か）＋ ドラ `dora_han` ＋ 立直していれば 1（ダブル立直は 2）＋（ツモの列で門前なら門前ツモ 1）。
    /// 一般形は門前なら「立直して和了」（立直 1）、副露していれば届かない。役満の 2 欄は 9（フィーバーは下の翻）。
    /// 符は 30 符とみなす（七対子 25、平和のツモ 20）。区分は `base_and_limit`、段は `han_step_of`。届かない欄は 0。
    /// 一緒に付きやすい役は足さない（見込みは下限の形）。`han_linear`（フィーバー）は段ではなく翻 ÷ 10（40 翻で切る）、役満の 2 欄はルールの役満の翻 ÷ 10（四暗刻だけで届くなら `suuankou_han`）、アリスは入れない。
    /// フィーバーの 1 翻の昇格とリーチのみの出和了の役満は `linear_est`（エンジンと同じ決め方）
    #[allow(clippy::too_many_arguments)]
    fn est3(
        &self,
        closed: bool,
        riichi_now: RiichiKind,
        if_declared: RiichiKind,
        dora_han: u32,
        dist: &[i8; FAMILIES],
        suuankou_only: bool,
        f: &mut [f32],
    ) {
        let han_of = |k: RiichiKind| match k {
            RiichiKind::None => 0u32,
            RiichiKind::Single => 1,
            RiichiKind::Double => 2,
        };
        // フィーバー（`han_linear`）：翻 ÷ 10、役満はルールの翻（2026-12-26 の前は 4 に決め打ち）、40 翻を超えたら 4 で切る、アリスは入れない（CURRICULUM_V2 §16 の 4、オーナー 2026-12-22）
        let linear = self.rules.points.scoring == Scoring::HanLinear;
        if !linear && self.rules.points.scoring != Scoring::FuHan {
            return;
        }
        for (i, &d) in dist.iter().enumerate() {
            if d >= YAKU_IMPOSSIBLE {
                continue;
            }
            if i >= FAMILIES - 2 {
                // フィーバーの役満の翻はルールの値（`yakuman.han_value`。まとめの欄が四暗刻だけで届くなら `yakuman.suuankou_han`、
                // エンジンの `yakuman_base` と同じ。単騎の扱い〔`suuankou_han_tanki`〕は待ちが決まるまで分からないので、四暗刻の翻を下限にする）
                let v = if linear {
                    let y = &self.rules.yakuman;
                    let han = if i == FAMILIES - 1 && suuankou_only {
                        y.suuankou_han
                    } else {
                        y.han_value
                    };
                    (u32::from(han).min(40)) as f32 / 10.0
                } else {
                    1.0
                };
                f[2 * i] = v;
                f[2 * i + 1] = v;
                continue;
            }
            let yaku_han = match EST_YAKU[i] {
                Some(y) => u32::from(form_yaku_han(&self.rules, y, closed)),
                None if closed => 0,
                None => continue,
            };
            // 立直（ダブル立直は 2 翻。§J.10）：今立直していればその種類。していなければ、一般形だけ「今立直して和了」（`if_declared`）
            let riichi_han = if riichi_now != RiichiKind::None {
                han_of(riichi_now)
            } else if EST_YAKU[i].is_none() {
                han_of(if_declared).max(1)
            } else {
                0
            };
            if yaku_han + riichi_han == 0 {
                continue;
            }
            for tsumo in [false, true] {
                let han = yaku_han + riichi_han + dora_han + u32::from(tsumo && closed);
                if linear {
                    f[2 * i + usize::from(tsumo)] = self
                        .linear_est(
                            i,
                            yaku_han,
                            riichi_han,
                            dora_han,
                            tsumo && closed,
                            tsumo,
                            dist,
                        )
                        .min(40) as f32
                        / 10.0;
                    continue;
                }
                let fu = match EST_YAKU[i] {
                    Some(Yaku::Chiitoitsu) => 25,
                    Some(Yaku::Pinfu) if tsumo => 20,
                    _ => 30,
                };
                let han = han.min(u32::from(u8::MAX)) as u8;
                let (_, limit) = base_and_limit(&self.rules, han, fu, 0);
                f[2 * i + usize::from(tsumo)] = f32::from(han_step_of(han, limit)) / 9.0;
            }
        }
    }

    /// フィーバー（`han_linear`）の見込みの翻：エンジンと同じ決め方（`yaku::linear_han`・`yakuman_base`）で、
    /// 翻の合計が 1 なら `points.one_han_promote_to` に昇格（立直だけの形は昇格しない）、
    /// 一般形（`i == 0`）の立直のロンで立直 1 翻だけ（役・ドラ・門前ツモなし）なら、リーチのみの出和了の役満（`yaku.riichi_only_ron_yakuman`）。
    /// 一般形の「立直だけ」は、ほかの役の欄（役満の 2 欄を除く）がこの欄より遠いときだけ（近い役があれば、その役が付く読み方が先：Q-A26）。
    /// 昇格・役満は翻が増えると下がるので、この 2 つの場合だけ見込みは下限の形でない（一発・裏ドラ・海底などが付くと外れる。オーナー 2026-12-26）
    #[allow(clippy::too_many_arguments)]
    fn linear_est(
        &self,
        i: usize,
        yaku_han: u32,
        riichi_han: u32,
        dora_han: u32,
        menzen_tsumo: bool,
        tsumo: bool,
        dist: &[i8; FAMILIES],
    ) -> u32 {
        let mut items = Vec::with_capacity(4);
        let mut add = |yaku, han: u32| {
            if han > 0 {
                items.push(YakuItem {
                    yaku,
                    han: han.min(u32::from(u8::MAX)) as u8,
                    yakuman: 0,
                });
            }
        };
        if let Some(y) = EST_YAKU[i] {
            add(y, yaku_han);
        }
        add(
            if riichi_han >= 2 {
                Yaku::DoubleRiichi
            } else {
                Yaku::Riichi
            },
            riichi_han,
        );
        add(Yaku::Dora, dora_han);
        add(Yaku::MenzenTsumo, u32::from(menzen_tsumo));
        let han = yaku_han + riichi_han + dora_han + u32::from(menzen_tsumo);
        let riichi_only = items.len() == 1 && items[0].yaku == Yaku::Riichi;
        if riichi_only && EST_YAKU[i].is_none() {
            let other_near =
                (1..FAMILIES - 2).any(|j| dist[j] < YAKU_IMPOSSIBLE && dist[j] <= dist[i]);
            if !other_near && !tsumo && self.rules.yaku.riichi_only_ron_yakuman {
                let ron = [YakuItem {
                    yaku: Yaku::RiichiOnly,
                    han: 0,
                    yakuman: 1,
                }];
                return yakuman_base(&self.rules, &ron).max(0) as u32;
            }
        }
        linear_han(&self.rules, &items, han.min(u32::from(u8::MAX)) as u8).max(0) as u32
    }

    /// 逆転条件 45：抜くのに要る段 ÷ 16（18。[和了する席][抜く相手][道]）、その翻の段 ÷ 9（18。届かないは 0）、終わる段 ÷ 16（9）
    fn reversal3(&self, st: &State, seat: u8, pao: [Option<u8>; 3]) -> [f32; REV3] {
        let mut out = [0f32; REV3];
        let t = self.table_view(st, seat);
        let Some(r) = reversal_table(&self.rules, &t, pao) else {
            return out;
        };
        let mut i = 0;
        for w in &r.need {
            for opp in w {
                for &step in opp {
                    out[i] = f32::from(step) / f32::from(STEP_NONE);
                    out[18 + i] = f32::from(han_step_of_step(&self.rules, step)) / 9.0;
                    i += 1;
                }
            }
        }
        for (j, &step) in r.ends.iter().flatten().enumerate() {
            out[36 + j] = f32::from(step) / f32::from(STEP_NONE);
        }
        out
    }

    fn tile_x3(
        &self,
        st: &State,
        v: &SeatView,
        seat: u8,
        choices: &[Action],
        shared: &Shared,
        now: Now,
    ) -> (Vec<u8>, Vec<f32>) {
        let Now {
            dist: now,
            sf,
            fever,
        } = now;
        let per = self.tile_x3_per();
        let s = usize::from(seat);
        let dora = self.dora_of(st);
        let meld_dora = self.meld_dora(st, &dora, s);
        let table = self.table_view(st, seat);
        // 今の立直の種類・今立直したときの種類（ダブル立直か。§J.10 の見えている事実）
        let riichi_now = sf.riichi[0];
        let if_declared = sf.riichi_if_declared;
        // 候補の牌の番号と、その牌（同じ番号の牌は同じ）。立直の宣言の牌も
        let mut cands: Vec<(usize, Tile, bool)> = Vec::new();
        for a in choices {
            let (tile, reach) = match a {
                Action::Dahai { tile, .. } => (*tile, false),
                Action::Reach { tile, .. } => (*tile, true),
                _ => continue,
            };
            let i = self.ti(tile);
            match cands.iter_mut().find(|c| c.0 == i) {
                Some(c) => c.2 |= reach,
                None => cands.push((i, tile, reach)),
            }
        }
        cands.sort_unstable_by_key(|c| c.0);
        cands.retain(|c| st.own[c.1.kind().index()] > 0);
        debug_assert!(cands.len() <= TILE_X3_ROWS);
        let mut ids = Vec::with_capacity(cands.len());
        let mut out = vec![0f32; cands.len() * per];
        for (r, &(i, tile, reach)) in cands.iter().enumerate() {
            ids.push(i as u8);
            let f = &mut out[r * per..(r + 1) * per];
            let after = self.tile_head(st, v, seat, tile, &dora, meld_dora, f);
            let o = TILE_HEAD;
            let (d, suuankou_only) =
                self.yaku3(v, after.hand, shared, Some(now), &mut f[o..o + YAKU3]);
            // 打点の見込み 38（§B.1。切った後の手。立直の宣言牌の行も、今立直していなければ立直は数えない：一般形の欄が立直を含む）
            let dh = self.dora_han(&after, &after.hand, &dora, meld_dora);
            self.est3(
                v.closed,
                riichi_now,
                if_declared,
                dh,
                &d,
                suuankou_only,
                &mut f[o + YAKU3..o + YAKU3 + EST3],
            );
            // 点差の条件 40（版 2 と同じ値の直し。ダブル立直を入れた版）
            let ro = o + YAKU3 + EST3;
            if let Some(w) =
                after.win_outlook_v3(&self.rules, &table, &after.hand, riichi_now, if_declared)
            {
                for (way, cols) in w.iter().enumerate() {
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
            // 裏ドラ 8（§J.8）：立直の列だけ。すでに立直しているか、この牌で立直を宣言できる行（合法手に立直がある）だけ。
            // 道ごとに［裏の期待翻 ÷ 4、裏で順位が上がる割合］
            if riichi_now != RiichiKind::None || reach {
                let uo = ro + WIN_WAYS * 2 * RANK_STATS;
                if let Some(u) =
                    after.ura_outlook(&self.rules, &table, &after.hand, riichi_now, if_declared)
                {
                    for (way, x) in u.iter().enumerate() {
                        f[uo + 2 * way] = x.han;
                        f[uo + 2 * way + 1] = x.up;
                    }
                }
            }
            if self.wide && reach {
                let base = TILE_X3_PER;
                if let Some(double) = v.fever_if_riichi(&self.rules, &after.hand, &v.sets) {
                    f[base] = 1.0;
                    f[base + 1] = f32::from(u8::from(double));
                }
            }
            // 切った後の手のフィーバーの道のり 11（候補の行は全部。切る前に届かない欄は切った後も届かない、`all_after_discard`）
            if let Some((before, cache)) = fever {
                let d = FeverDist::with_cache(&self.fever_input(st, v, seat, after.hand), cache)
                    .all_after_discard(before);
                let base = TILE_X3_PER + 2;
                for (j, &x) in d.iter().enumerate() {
                    f[base + j] = fever_value(x);
                }
            }
        }
        (ids, out)
    }

    fn act_x3(
        &self,
        st: &State,
        events: &[Event],
        v: &SeatView,
        seat: u8,
        choices: &[Action],
    ) -> Vec<f32> {
        let v2 = self.act_x(st, v, seat, choices);
        let slots = self.act_x3_slots();
        let mut out = vec![0f32; slots * ACT_X3_PER];
        for sl in 0..slots {
            out[sl * ACT_X3_PER..sl * ACT_X3_PER + ACT_X_PER]
                .copy_from_slice(&v2[sl * ACT_X_PER..(sl + 1) * ACT_X_PER]);
        }
        // §J.11b（§D.1 の 4a）：ロン・ツモの枠の点は、和了の状況（海底・河底・嶺上・槍槓・天和地和・一発・ダブル立直・包）を入れた
        // `win_now_v3` の値で書き直す（版 2 は状況のない `win_now` のまま、D-147）。状況はエンジンの `seen_win_situation`（イベント列だけから）
        let ron = choices.contains(&Action::Ron);
        let tsumo = choices.contains(&Action::Tsumo);
        if (ron || tsumo)
            && let Some(sit) = seen_win_situation(&self.rules, events, seat)
        {
            let rules = &self.rules;
            let table = self.table_view(st, seat);
            let mut put = |sl: usize, w| {
                let f = self.win_fields(w);
                let row = &mut out[sl * ACT_X3_PER..sl * ACT_X3_PER + ACT_X_PER];
                row.fill(0.0);
                row[..f.len()].copy_from_slice(&f);
            };
            if ron && let (Some(t), Some(l)) = (st.last_tile, st.last_actor) {
                let w = v.win_now_v3(rules, &table, &st.own, t.kind(), Some(l), t.is_red(), &sit);
                put(super::x::slot::RON, w);
            }
            if tsumo && let Some(t) = st.drawn {
                let mut h = st.own;
                h[t.kind().index()] -= 1;
                let w = v.win_now_v3(rules, &table, &h, t.kind(), None, false, &sit);
                put(super::x::slot::TSUMO, w);
            }
        }
        // §D.3（§J.11）：枠ごとに［切れる牌の印 34・形を保つ牌の印 34・待ちの残り 1］。同じ枠の行動が 2 つ以上なら、版 2 と同じく先の行動の値
        // - ポン：切れる牌の印は `discard_kinds_after_pon`（喰い替えは `kuikae_forbidden`、抜けるかは今の山の `can_rinshan_on_turn`）、
        //   形を保つ牌は `pon_yaku_lookahead_within` の打牌（切れる牌の中から）。待ちの残りは版 2 の欄（dama_remaining）にあるので 0
        // - 槓・北抜き：切れる牌の印は `discard_kinds_after_kan`（嶺上牌を引く前の手。立直していれば 0）。抜けるかは、山の写しに
        //   槓（槓のときだけ）と嶺上牌のツモをした後の `can_rinshan_on_turn`。形を保つ牌は 0（嶺上牌を引く前は決まらない）。
        //   待ちの残り：槓・北抜きの後の 13 枚の形（嶺上牌を引く前）が聴牌なら、待ちの見えない枚数 ÷ 12（役のない待ちも数える）
        let rules = &self.rules;
        let s = usize::from(seat);
        let mut done = vec![false; slots];
        for a in choices {
            match a {
                Action::Pon(x, y) => {
                    let sl = self.pon_slot(*x, *y);
                    if sl >= slots || std::mem::replace(&mut done[sl], true) {
                        continue;
                    }
                    let k = x.kind();
                    let f = kuikae_forbidden(rules, k, None);
                    let wall_ok = st.wall.can_rinshan_on_turn(rules.kita.on_haitei);
                    let ok = v.discard_kinds_after_pon(rules, k, f, wall_ok);
                    let at = sl * ACT_X3_PER + ACT_X_PER;
                    put_bits(&mut out[at..at + NUM_KINDS], ok);
                    if let Some(p) = v.pon_yaku_lookahead_within(rules, &self.calc, k, ok) {
                        out[at + NUM_KINDS + p.discard.index()] = 1.0;
                    }
                }
                _ => {
                    let Some((sl, act, kind)) = self.kan_slot(st, a) else {
                        continue;
                    };
                    if sl >= slots || std::mem::replace(&mut done[sl], true) {
                        continue;
                    }
                    let Some(after) = super::x::after_kan(v, act, kind) else {
                        continue;
                    };
                    let mut wall = st.wall.clone();
                    if act != KanAct::Kita {
                        wall.kan();
                    }
                    wall.draw(true);
                    let wall_ok = wall.can_rinshan_on_turn(rules.kita.on_haitei);
                    let ok = after.discard_kinds_after_kan(rules, st.riichi[s], wall_ok);
                    let at = sl * ACT_X3_PER + ACT_X_PER;
                    put_bits(&mut out[at..at + NUM_KINDS], ok);
                    if let Some(w) = after.wait_info(rules) {
                        out[at + 2 * NUM_KINDS] = f32::from(w.remaining) / 12.0;
                    }
                }
            }
        }
        out
    }
}

/// ビット `bits` の種類を 1 にする（34 欄）
fn put_bits(f: &mut [f32], bits: u64) {
    for (i, x) in f.iter_mut().enumerate() {
        if bits >> i & 1 == 1 {
            *x = 1.0;
        }
    }
}

/// 今の手の役の距離（打牌の候補の省き方に使う）と見えている事実（§J.10）
#[derive(Clone, Copy)]
struct Now<'a> {
    dist: &'a [i8; FAMILIES],
    sf: &'a SeenFacts,
    /// 広い卓：今の手のフィーバーの道のりと、色の表の使い回し
    fever: Option<(&'a [i8; FEVER_FIELDS], &'a FeverCache)>,
}

/// フィーバーの道のりの欄の値：(d ＋ 1) ÷ 10（条件の欄は 0〜9 → 0.1〜1、特殊役満の欄は −1〜9 → 0〜1。届かない 9 は 1）
fn fever_value(d: i8) -> f32 {
    (f32::from(d) + 1.0) / 10.0
}

/// 役牌の種類（三元牌・場風・自風、`kita.north_as_meld = "yakuhai"` なら北）。版 2 の `act_x` のポンの「役牌か」と同じ
fn yakuhai_kind(v: &SeatView, k: usize) -> bool {
    k >= 31 || k == v.bakaze.index() || k == v.jikaze.index() || (k == NORTH && v.ext.north_yakuhai)
}
