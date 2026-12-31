//! 観測の新しい版（OBS_V2_PLAN、D-170・D-171）のための、席から見た計算。[`analysis`](super::analysis) の横に足した
//! （今の関数は変えない。今の観測は 1 ビットも変わらない）。
//!
//! - 役ごとの「あと何枚」（[`SeatView::yaku_distance`]、OBS_V2_PLAN §3）
//! - 和了したときの順位の条件（[`SeatView::win_outlook`]・[`SeatView::win_now`]、§2.4）
//! - 役を見たポンの先読み（[`SeatView::pon_yaku_lookahead`]、§2.3）
//!
//! どれも見えている情報（[`SeatView`]）と卓の状態（[`TableView`]）だけから計算する。和了の判定・役・点数・支払い・局の後の進み方は
//! エンジンと同じ関数（`yaku::evaluate_ext`・`score::hora_deltas`・`score::rakes`・`game::after_kyoku`）を呼ぶ。

#![allow(clippy::needless_range_loop)] // 牌の種類・道の番号で複数の配列を同時に引く

use super::*;
use crate::game::{AfterKyoku, KyokuResult, TableState, after_kyoku, ranks};
use crate::shanten::ShantenCalc;

/// 役ごとの「あと何枚」の並び（OBS_V2_PLAN §3、◆ の決定 2026-12-13：一気通貫・三暗刻・小三元を足す）
pub const YAKU_DIST_NAMES: [&str; 13] = [
    "tanyao",
    "yakuhai",
    "yakuhai_pairs",
    "toitoi",
    "honitsu",
    "chinitsu",
    "chiitoi",
    "kokushi",
    "daisangen",
    "suuankou",
    "ittsu",
    "sanankou",
    "shousangen",
];
/// [`YAKU_DIST_NAMES`] の数
pub const YAKU_DIST: usize = YAKU_DIST_NAMES.len();
/// その役にもう届かない（副露・ルールで形が作れない）ときの値
pub const YAKU_IMPOSSIBLE: i8 = 9;

/// 和了の道の数（ツモ ＋ 相手ごとのロン。相対の席 1〜3、三麻の 4 つ目は空き）
pub const WIN_WAYS: usize = 4;
/// 道ごとの順位の条件の数（[`RankStats`]）
pub const RANK_STATS: usize = 5;

/// 局の始めの卓の状態と、今の持ち点・供託（判断の時点）。席から見える
#[derive(Debug, Clone, PartialEq)]
pub struct TableView {
    /// 局の始めの状態（`after_kyoku` に渡す）
    pub start: TableState,
    /// 今の持ち点（成立した立直の棒を引いた後）
    pub scores: Vec<i32>,
    /// 今の供託の本数
    pub kyotaku: u32,
    /// 自分の席
    pub seat: u8,
}

/// 1 つの道（ツモか、ある相手からのロン）の順位の条件（待ちの牌の見えない枚数で重み付けした平均。役がなく和了できない牌は
/// 「和了しない」として、順位は今のまま・半荘は終わらないとして数える）
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct RankStats {
    /// 局の後（終わるなら最終）の順位が今より上がる割合
    pub up: f32,
    /// 下がる割合
    pub down: f32,
    /// その和了で半荘が終わる割合
    pub ends: f32,
    /// 和了した後の順位の期待値（1 始まり）
    pub rank: f32,
    /// すぐ上の人との点差の残り / 10000（1 位なら 0）
    pub gap_above: f32,
}

impl RankStats {
    pub fn to_vec(self) -> [f32; RANK_STATS] {
        [self.up, self.down, self.ends, self.rank, self.gap_above]
    }
}

/// 立直の列の裏ドラ（OBS_V3_DESIGN §J.8、§D.1 の 4b）：1 つの道（ツモか、ある相手からのロン）の 2 つの値。
/// 待ちの牌の見えない枚数で重み付けした平均（[`RankStats`] と同じ重み。役がなく和了できない待ちは 0 として数える）
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct UraStats {
    /// 裏ドラの期待翻 ÷ 4（0..=1、1 を超えたら 1）。表示牌 1 枚ごとに 0〜4 翻で切り、表示牌の枚数（1 ＋ 槓の数。槓裏がなければ 1）分足す。道（ツモ・ロン）ごとの評価で数える
    pub han: f32,
    /// 裏ドラの分布で平均して、和了した後の順位（局の後、終わるなら最終）が、裏なしで和了したときより上になる割合
    pub up: f32,
}

/// 1 つの和了の結果（本物の点数・本物の道。ロン・ツモの判断の `act_x`）
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WinNow {
    /// 和了者が受け取る点（本場・供託を含む）。レーキのあるルールでは、この和了で増える分のレーキを引いた後（前の和了の分のレーキは
    /// 引かない。牌譜の `Hora.deltas` はレーキの前で、局の終わりの `KyokuEnd.rake` に分けて書く。案 (i)、オーナー 2026-12-20）
    pub gain: i32,
    pub yakuman: bool,
    /// 点数の区分（`yaku::Limit` の順の番号 0〜5：満貫未満・満貫・跳満・倍満・三倍満・役満）
    pub limit_class: u8,
    /// その和了で半荘が終わるか
    pub ends: bool,
    /// 局の後（終わるなら最終）の順位
    pub rank_after: u8,
    /// 今の順位からの変化（正なら上がる）
    pub rank_change: i8,
    /// 局の後のすぐ上の人との点差（1 位なら 0）
    pub gap_above: i32,
    /// 局の後のすぐ下の人との点差（最下位なら 0）
    pub gap_below: i32,
}

/// 和了の状況（FEVER_RULES_PLAN §25 の 2・3・5、OBS_V3_DESIGN §D.1 の 4a・5・8）。本物の和了の評価（`Kyoku::evaluate_player`）と
/// 同じ関数（`Kyoku::situation_for`）で作る。どれも和了を選ぶ時点で見えている事実（裏ドラは入れない）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinSituation {
    /// 海底摸月（ツモで、山の最後の牌。嶺上牌が最後のときは `wall.haitei_on_last_rinshan`）
    pub haitei: bool,
    /// 河底撈魚（最後の打牌へのロン）
    pub houtei: bool,
    /// 嶺上牌のツモ
    pub rinshan: bool,
    /// 槍槓（加槓・暗槓へのロン、北抜きへのロンで `kita.ron_counts_as_chankan`）
    pub chankan: bool,
    /// 第 1 巡の鳴きのないツモ（天和・地和）
    pub first_draw: bool,
    /// 一発の権利がある（立直の宣言から次の自分の打牌まで、鳴き・槓で消えていない）
    pub ippatsu: bool,
    /// 和了者の立直（ダブル立直を区別する）
    pub riichi: RiichiKind,
    /// 包の記録（鳴いた時に決まる：(役満, 包の人)）。点の分け方は和了の結果で決まる（`kyoku::pao_payment`）
    pub pao: Vec<(PaoYaku, u8)>,
}

impl WinSituation {
    /// 包の人（記録の 1 つ目。ふつうは 1 つしかない）
    pub fn pao_seat(&self) -> Option<u8> {
        self.pao.first().map(|&(_, s)| s)
    }
}

/// 今の手に役があるか（FEVER_RULES_PLAN §25 の 4、OBS_V3_DESIGN §D.1 の 7）：ロン（ダマ）とツモのそれぞれ
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct YakuNow {
    pub ron: bool,
    pub tsumo: bool,
}

/// 逆転条件の段の基本点（15 段、FEVER_RULES_PLAN §25 の 1・§25.4 の 1）：1 翻 30・40・50 符、2 翻 30・40・50 符、3 翻 30・40・50 符、
/// 4 翻 30 符、満貫、跳満、倍満、三倍満、役満
pub const STEP_BASES: [i64; 15] = [
    240, 320, 400, 480, 640, 800, 960, 1280, 1600, 1920, 2000, 3000, 4000, 6000, 8000,
];
/// 逆転条件の表の「届かない・終わらない」
pub const STEP_NONE: u8 = 16;

/// 全員の逆転条件（FEVER_RULES_PLAN §25 の 1、OBS_V3_DESIGN A.2）。席は判断する人（`TableView::seat`）から見た相対
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReversalTable {
    /// [和了する席][抜く相手（和了する席から見た次の席・その次）][道（その相手から直撃のロン・もう 1 人からのロン・ツモ）]
    /// ＝ 抜くのに要る最小の段（0 ＝ 今もう上、1..=15、16 ＝ どの段でも抜けない）
    pub need: [[[u8; 3]; 2]; 3],
    /// [和了する席][道（ツモ・次の席からのロン・その次の席からのロン）] ＝ 半荘が終わる最小の段（16 ＝ どの段でも終わらない）
    pub ends: [[u8; 3]; 3],
}

/// 逆転条件の表（FEVER_RULES_PLAN §25 の 1）。段ごと・道ごとに、エンジンの `hora_deltas`（本場あり）・供託を和了者へ・`after_kyoku` で
/// 局の後（終わるなら最終）の順位を出す。同点は席 0 から近い席が上（`ranks`）。`pao`：和了する席（相対）ごとの包の人（役満の段だけ、
/// 全額を対象。§25.4 の 2）。三麻で点数の方式が `fu_han` のルールだけ（ほかは None）
pub fn reversal_table(rules: &Rules, t: &TableView, pao: [Option<u8>; 3]) -> Option<ReversalTable> {
    let n = t.scores.len();
    if n != 3 || rules.points.scoring != Scoring::FuHan {
        return None;
    }
    let seat = |rel: usize| ((usize::from(t.seat) + rel) % n) as u8;
    let ctx = PayCtx {
        n: n as u8,
        oya: t.start.oya,
        honba: t.start.honba,
    };
    // 和了 w・放銃 loser・段 step（1..=15）の局の後：(順位、終わるか)
    let after = |w: u8, loser: Option<u8>, step: usize, pao: Option<u8>| -> (Vec<u8>, bool) {
        let base = STEP_BASES[step - 1];
        let pao = pao.filter(|_| step == STEP_BASES.len()).map(|p| (p, base));
        let (d, _) = score::hora_deltas(rules, ctx, w, loser, base, pao, true);
        let mut scores: Vec<i32> = t.scores.iter().zip(&d).map(|(s, x)| s + x).collect();
        scores[usize::from(w)] += t.kyotaku as i32 * rules.points.riichi_deposit;
        let oya_won = w == t.start.oya;
        match after_kyoku(rules, &t.start, &scores, 0, KyokuResult::Hora { oya_won }) {
            AfterKyoku::End(e) => (e.ranks, true),
            AfterKyoku::Next(_) => (ranks(&scores), false),
        }
    };
    let now = ranks(&t.scores);
    let mut out = ReversalTable {
        need: [[[STEP_NONE; 3]; 2]; 3],
        ends: [[STEP_NONE; 3]; 3],
    };
    for wr in 0..3 {
        let w = seat(wr);
        let wi = usize::from(w);
        let others = [(w + 1) % 3, (w + 2) % 3];
        // 道：ツモ・次の席からのロン・その次の席からのロン
        let ways = [None, Some(others[0]), Some(others[1])];
        let mut ranks_by: Vec<Vec<(Vec<u8>, bool)>> = Vec::new();
        for loser in ways {
            ranks_by.push(
                (1..=STEP_BASES.len())
                    .map(|step| after(w, loser, step, pao[wr]))
                    .collect::<Vec<_>>(),
            );
        }
        for (wi_way, r) in ranks_by.iter().enumerate() {
            if let Some(i) = r.iter().position(|(_, e)| *e) {
                out.ends[wr][wi_way] = i as u8 + 1;
            }
        }
        for (ti, &target) in others.iter().enumerate() {
            let tg = usize::from(target);
            // 道：その相手から直撃・もう 1 人からのロン・ツモ
            let other = others[1 - ti];
            let by = [Some(target), Some(other), None];
            for (k, loser) in by.iter().enumerate() {
                if now[wi] < now[tg] {
                    out.need[wr][ti][k] = 0;
                    continue;
                }
                let r = &ranks_by[ways.iter().position(|x| x == loser).expect("way")];
                if let Some(i) = r.iter().position(|(rk, _)| rk[wi] < rk[tg]) {
                    out.need[wr][ti][k] = i as u8 + 1;
                }
            }
        }
    }
    Some(out)
}

/// 翻の段（FEVER_RULES_PLAN §25 の 9、OBS_V3_DESIGN §H.2）：1..=4 ＝ 翻（満貫未満）、5 満貫、6 跳満、7 倍満、8 三倍満、
/// 9 役満（数え役満・ダブル役満を含む）。区分はエンジンの `base_and_limit` が決めた `WinResult::limit`（切り上げ満貫・数え役満のルールを見る）。
/// 0（当たらない）は呼ぶ側
pub fn han_step(w: &WinResult) -> u8 {
    han_step_of(w.han, w.limit)
}

/// 翻と点数の区分から翻の段（1〜9、OBS_V3_DESIGN §H.2・§B.1 の 2）。区分がなければ翻を 1〜4 に収め、満貫 5・跳満 6・倍満 7・
/// 三倍満 8・役満（数え役満を含む）9。[`han_step`] の中身（和了の結果から翻と区分だけを抜き出す形）
pub fn han_step_of(han: u8, limit: crate::yaku::Limit) -> u8 {
    use crate::yaku::Limit;
    match limit {
        Limit::None => han.clamp(1, 4),
        Limit::Mangan => 5,
        Limit::Haneman => 6,
        Limit::Baiman => 7,
        Limit::Sanbaiman => 8,
        _ => 9,
    }
}

/// 逆転条件の段の番号（1..=15、[`STEP_BASES`]）→ 翻の段（OBS_V3_DESIGN §H.2 の 1 対 1 の表）。4 翻 30 符（10 段目）は、
/// このルールで切り上げ満貫なら満貫（5）。範囲の外は 0
pub fn han_step_of_step(rules: &Rules, step: u8) -> u8 {
    match step {
        1..=3 => 1,
        4..=6 => 2,
        7..=9 => 3,
        10 => {
            if yaku::base_and_limit(rules, 4, 30, 0).1 == yaku::Limit::None {
                4
            } else {
                5
            }
        }
        11..=15 => step - 6,
        _ => 0,
    }
}

/// 放銃の答え（FEVER_RULES_PLAN §25 の 9）：席 `seat` が牌を切ったら、相手がロンしたときの本物の結果。学習の答えのデータにだけ使う
/// （裏ドラ・槓裏を山から見るので、観測には入れない）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DealIn {
    /// 翻の段（[`han_step`]、1..=9）
    pub han_step: u8,
    pub han: u8,
    pub fu: u8,
    pub yakuman: u8,
    /// `seat` が払う点（本場を含み、包があれば包の分け方どおり。供託・立直の棒は含めない）
    pub pay: i64,
}

/// AI の手から外す和了の種類（FEVER_RULES_PLAN §25 の 7、CURRICULUM_V2 §5）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SkipKind {
    Tsumo,
    Ron,
    KitaRon,
    Chankan,
}

/// 役を見たポンの先読み（OBS_V2_PLAN §2.3）
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PonYakuLook {
    /// 選んだ打牌の種類（下の値はどれもこの牌を切った後。OBS_V3_DESIGN §J.11 の「形を保つ牌」、2026-12-19 に足した。ほかの値は前と同じ）
    pub discard: TileKind,
    /// 鳴いた後に役があるか（役牌の刻子、喰いタンの形、手の中の役牌の暗刻）
    pub yaku: bool,
    /// 役がある打牌の中で一番良いもの（なければ全部の中で一番良いもの）の後のシャンテン数
    pub shanten: i8,
    pub ukeire: u8,
    /// その打牌の後が聴牌なら、役の付く待ちの見えない枚数
    pub dama_remaining: u8,
    /// その打牌の後が聴牌なら、ダマの点数（待ちの見えない枚数で重み付けした平均）
    pub dama_points: f32,
    /// 鳴いた後に、立直者全員に現物の牌の手の中の枚数（立直者がいなければ 0）
    pub safe_tiles: u8,
}

/// `yaku::Limit` → 0〜5（満貫未満・満貫・跳満・倍満・三倍満・役満）
pub fn limit_class(l: crate::yaku::Limit) -> u8 {
    use crate::yaku::Limit;
    match l {
        Limit::None => 0,
        Limit::Mangan => 1,
        Limit::Haneman => 2,
        Limit::Baiman => 3,
        Limit::Sanbaiman => 4,
        _ => 5,
    }
}

fn simple(i: usize) -> bool {
    i < 27 && (1..=7).contains(&(i % 9))
}

fn dragon(i: usize) -> bool {
    (31..=33).contains(&i)
}

/// 手の牌の数を合わせた（不足を引く牌として数える）、決まった形を先に取った後のシャンテン数。
/// `need`：先に取る牌の枚数（種類ごと）、`sets`：それで作る面子の数。足りない牌は引く枚数として足す
fn forced(calc: &ShantenCalc, hand: &KindCounts, melds: u8, need: &KindCounts, sets: u8) -> i8 {
    if melds + sets > 4 {
        return YAKU_IMPOSSIBLE;
    }
    let mut rest = *hand;
    let mut missing = 0i32;
    for k in 0..NUM_KINDS {
        let take = rest[k].min(need[k]);
        missing += i32::from(need[k] - take);
        rest[k] -= take;
    }
    (i32::from(calc.shanten_standard(&rest, melds + sets)) + missing)
        .min(i32::from(YAKU_IMPOSSIBLE)) as i8
}

/// 面子だけ（雀頭を除く）を作る形のシャンテン数：雀頭の分の牌を、ほかと面子にならない字牌の対子として足して数える
fn sets_only(calc: &ShantenCalc, hand: &KindCounts, melds: u8) -> i8 {
    let mut h = *hand;
    let x = (27..NUM_KINDS).find(|&k| h[k] == 0);
    match x {
        Some(x) => {
            h[x] = 2;
            calc.shanten_standard(&h, melds)
        }
        None => YAKU_IMPOSSIBLE,
    }
}

/// 対々和の形（`m` 個の刻子・槓子がすでにある）のシャンテン数。手の中で (4 − m) 個の刻子と雀頭を作る。
/// `copies` は 5 枚以上の牌がある卓（段 2 の T3）の牌の枚数：5 枚以上ある種類は、手の枚数を 3 枚ごとの刻子と残りに分けて数える
/// （6 枚 ＝ 刻子 2 つ、5 枚 ＝ 刻子 ＋ 対子）。`None` と 4 枚までの種類は今のまま（3 枚より多い分は数えない）
fn toitoi_shanten(hand: &KindCounts, m: u8, copies: Option<&KindCounts>) -> i8 {
    if m > 4 {
        return YAKU_IMPOSSIBLE;
    }
    let t = usize::from(4 - m);
    let mut c: Vec<u8> = match copies {
        // 4 枚までの卓は今のまま（Q-フィーバー-7 の答え a）
        None => hand.iter().map(|&x| x.min(3)).collect(),
        Some(cp) => {
            let mut c = Vec::with_capacity(NUM_KINDS);
            for (k, &x) in hand.iter().enumerate() {
                if cp[k] > 4 {
                    c.extend(std::iter::repeat_n(3, usize::from(x / 3)));
                    if x % 3 > 0 {
                        c.push(x % 3);
                    }
                } else {
                    c.push(x.min(3));
                }
            }
            c
        }
    };
    c.sort_unstable_by(|a, b| b.cmp(a));
    // 雀頭に使う種類を上から t+1 個のどれか（か、まだ持っていない種類）として、残りの上から t 個を刻子にする
    let mut best = i32::MAX;
    for h in 0..=(t + 1).min(c.len()) {
        let head = c.get(h).copied().unwrap_or(0);
        let mut cost = i32::from(2 - head.min(2));
        let mut used = 0;
        for (i, &x) in c.iter().enumerate() {
            if used == t {
                break;
            }
            if i == h {
                continue;
            }
            cost += i32::from(3 - x);
            used += 1;
        }
        cost += 3 * (t - used) as i32;
        best = best.min(cost);
    }
    (best - 1).min(i32::from(YAKU_IMPOSSIBLE)) as i8
}

impl SeatView {
    pub(super) fn yakuhai_kind(&self, k: usize) -> bool {
        k >= 31
            || k == self.bakaze.index()
            || k == self.jikaze.index()
            || (k == NORTH && self.ext.north_yakuhai)
    }

    /// 役ごとの「あと何枚」（OBS_V2_PLAN §3）：その役の形だけを目指したときの、聴牌までの枚数（シャンテン数）。並びは [`YAKU_DIST_NAMES`]。
    /// `hand` は手の中の牌（3n+1 枚か 3n+2 枚。打牌の候補ごとには切った後の 3n+1 枚）、副露は `self.sets`。
    /// 届かない役は [`YAKU_IMPOSSIBLE`]。`yakuhai_pairs` だけは数（役牌の対子以上の種類の数）。
    /// フィーバーの和了の形（使えない牌・7 の 9 読み・4 枚使いの七対子）は `calc`（[`ShantenCalc::for_rules`]）が見る
    pub fn yaku_distance(
        &self,
        rules: &Rules,
        calc: &ShantenCalc,
        hand: &KindCounts,
    ) -> [i8; YAKU_DIST] {
        let mut out = [YAKU_IMPOSSIBLE; YAKU_DIST];
        let melds = self.sets.len() as u8;
        let exists = |k: usize| self.copies[k] > 0;
        let filtered = |keep: &dyn Fn(usize) -> bool| -> i8 {
            let mut h = *hand;
            for (k, x) in h.iter_mut().enumerate() {
                if !keep(k) {
                    *x = 0;
                }
            }
            calc.shanten_standard(&h, melds)
        };
        let set_kinds: Vec<(OpenKind, usize)> =
            self.sets.iter().map(|s| (s.kind, s.tile.index())).collect();
        let open = !self.closed;
        // タンヤオ（副露があれば喰いタンのルールのときだけ）
        let sets_simple = set_kinds.iter().all(|&(kd, k)| {
            if kd == OpenKind::Chi {
                simple(k) && simple(k + 2)
            } else {
                simple(k)
            }
        });
        if (self.closed || rules.calls.kuitan) && sets_simple {
            out[0] = filtered(&simple);
        }
        // 役牌：一番近い 1 つ（副露にあれば今のシャンテン数）と、対子以上の種類の数
        let yk: Vec<usize> = (27..NUM_KINDS)
            .filter(|&k| exists(k) && self.yakuhai_kind(k))
            .collect();
        if set_kinds
            .iter()
            .any(|&(kd, k)| kd != OpenKind::Chi && self.yakuhai_kind(k))
        {
            out[1] = calc.shanten_standard(hand, melds);
        } else {
            for &k in &yk {
                let mut need = [0u8; NUM_KINDS];
                need[k] = 3;
                out[1] = out[1].min(forced(calc, hand, melds, &need, 1));
            }
        }
        out[2] = yk.iter().filter(|&&k| hand[k] >= 2).count() as i8;
        // 対々和
        if set_kinds.iter().all(|&(kd, _)| kd != OpenKind::Chi) {
            let cp = calc.has_many().then(|| calc.copies());
            out[3] = calc.min_over_shapes(hand, |h| toitoi_shanten(h, melds, cp));
        }
        // 混一色・清一色（色ごとの一番近いもの）
        for s in 0..3usize {
            let in_suit = |k: usize| k / 9 == s && k < 27;
            if !(s * 9..s * 9 + 9).any(|k| exists(k) && k % 9 != 0 && k % 9 != 8) {
                continue; // 三麻の萬子（1・9 だけ）では染め手は作らない
            }
            let sets_ok = |honors: bool| {
                set_kinds
                    .iter()
                    .all(|&(_, k)| in_suit(k) || (honors && k >= 27))
            };
            if sets_ok(true) {
                out[4] = out[4].min(filtered(&|k| in_suit(k) || k >= 27));
            }
            if sets_ok(false) {
                out[5] = out[5].min(filtered(&in_suit));
            }
        }
        // 七対子・国士無双（門前だけ）
        if melds == 0 {
            out[6] = calc.shanten_chiitoi(hand);
            out[7] = calc.shanten_kokushi(hand);
        }
        // 大三元
        let dragons_in_sets = set_kinds
            .iter()
            .filter(|&&(kd, k)| kd != OpenKind::Chi && dragon(k))
            .count() as u8;
        if set_kinds
            .iter()
            .all(|&(kd, k)| !dragon(k) || kd != OpenKind::Chi)
        {
            let mut need = [0u8; NUM_KINDS];
            for k in 31..=33 {
                if !set_kinds.iter().any(|&(_, x)| x == k) {
                    need[k] = 3;
                }
            }
            out[8] = forced(calc, hand, melds, &need, 3 - dragons_in_sets);
        }
        // 四暗刻（門前。暗槓は刻子として数える）
        if !open {
            let cp = calc.has_many().then(|| calc.copies());
            out[9] = calc.min_over_shapes(hand, |h| toitoi_shanten(h, melds, cp));
        }
        // 一気通貫（色ごとの一番近いもの。チーした 123・456・789 は済み）
        for s in 0..3usize {
            if !(s * 9..s * 9 + 9).all(exists) {
                continue;
            }
            let mut need = [0u8; NUM_KINDS];
            let mut n_sets = 0u8;
            for start in [0usize, 3, 6] {
                let k = s * 9 + start;
                if set_kinds
                    .iter()
                    .any(|&(kd, x)| kd == OpenKind::Chi && x == k)
                {
                    continue;
                }
                n_sets += 1;
                for d in 0..3 {
                    need[k + d] = 1;
                }
            }
            out[10] = out[10].min(forced(calc, hand, melds, &need, n_sets));
        }
        // 三暗刻：暗槓のほかに、手の中の枚数の多い種類から刻子を取る（上から 5 種類の組み合わせの一番近いもの）
        let ankans = set_kinds
            .iter()
            .filter(|&&(kd, _)| kd == OpenKind::Ankan)
            .count() as u8;
        if ankans >= 3 {
            out[11] = calc.shanten_standard(hand, melds);
        } else {
            let want = usize::from(3 - ankans);
            let mut order: Vec<usize> = (0..NUM_KINDS)
                .filter(|&k| exists(k) && calc.can_shape(k))
                .collect();
            order.sort_by(|&a, &b| hand[b].cmp(&hand[a]).then(a.cmp(&b)));
            let top: Vec<usize> = order.into_iter().take(5).collect();
            let mut pick = vec![0usize; want];
            fn combos(
                top: &[usize],
                want: usize,
                from: usize,
                pick: &mut Vec<usize>,
                depth: usize,
                f: &mut dyn FnMut(&[usize]),
            ) {
                if depth == want {
                    f(pick);
                    return;
                }
                for i in from..top.len() {
                    pick[depth] = top[i];
                    combos(top, want, i + 1, pick, depth + 1, f);
                }
            }
            let mut best = YAKU_IMPOSSIBLE;
            combos(&top, want, 0, &mut pick, 0, &mut |p: &[usize]| {
                let mut need = [0u8; NUM_KINDS];
                for &k in p {
                    need[k] = 3;
                }
                best = best.min(forced(calc, hand, melds, &need, want as u8));
            });
            out[11] = best;
        }
        // 小三元：三元牌の 1 つを雀頭、残り 2 つを刻子（副露にあれば済み）
        if set_kinds
            .iter()
            .filter(|&&(kd, k)| kd != OpenKind::Chi && dragon(k))
            .count()
            <= 2
        {
            let mut best = YAKU_IMPOSSIBLE;
            for head in 31..=33usize {
                if set_kinds.iter().any(|&(_, x)| x == head) {
                    continue;
                }
                let mut rest = *hand;
                let mut missing = i32::from(2 - rest[head].min(2));
                rest[head] -= rest[head].min(2);
                let mut n_sets = 0u8;
                for k in 31..=33usize {
                    if k == head || set_kinds.iter().any(|&(_, x)| x == k) {
                        continue;
                    }
                    let take = rest[k].min(3);
                    missing += i32::from(3 - take);
                    rest[k] -= take;
                    n_sets += 1;
                }
                if melds + n_sets > 4 {
                    continue;
                }
                let s = i32::from(sets_only(calc, &rest, melds + n_sets)) + missing;
                best = best.min(s.min(i32::from(YAKU_IMPOSSIBLE)) as i8);
            }
            out[12] = best;
        }
        out
    }

    /// 13 枚形の手 `hand` の和了の評価（`tsumo`・`riichi`。一発・裏ドラ・海底などなし）。役がなければ None
    fn win_eval(
        &self,
        rules: &Rules,
        hand: &KindCounts,
        w: TileKind,
        tsumo: bool,
        riichi: bool,
        extra_aka: u8,
    ) -> Option<WinResult> {
        let kind = if riichi {
            RiichiKind::Single
        } else {
            RiichiKind::None
        };
        self.win_eval_in(rules, hand, w, tsumo, kind, extra_aka, None, &[])
    }

    /// [`Self::win_eval`] の、立直の種類・和了の状況（`sit`、なければ一発・海底などなし）・裏ドラの表示牌（`ura`）を渡す版
    #[allow(clippy::too_many_arguments)]
    pub(super) fn win_eval_in(
        &self,
        rules: &Rules,
        hand: &KindCounts,
        w: TileKind,
        tsumo: bool,
        riichi: RiichiKind,
        extra_aka: u8,
        sit: Option<&WinSituation>,
        ura: &[TileKind],
    ) -> Option<WinResult> {
        let mut h = *hand;
        h[w.index()] += 1;
        let marks = self.marks(rules, &h, &self.sets, extra_aka);
        let input = WinInput {
            rules,
            hand: h,
            win_tile: w,
            sets: &self.sets,
            tsumo,
            riichi,
            ippatsu: sit.is_some_and(|s| s.ippatsu),
            haitei: sit.is_some_and(|s| s.haitei),
            houtei: sit.is_some_and(|s| s.houtei),
            rinshan: sit.is_some_and(|s| s.rinshan),
            chankan: sit.is_some_and(|s| s.chankan),
            first_draw: sit.is_some_and(|s| s.first_draw),
            oya: self.oya,
            bakaze: self.bakaze,
            jikaze: self.jikaze,
            dora_indicators: &self.dora_indicators,
            ura_indicators: ura,
            aka: marks.aka,
            kita: self.kita,
        };
        yaku::evaluate_ext(&input, &self.win_extra(marks))
            .filter(|r| r.yakuman > 0 || r.yaku_han() > 0)
    }

    /// 和了したときの局の後：(局の後の持ち点、終わるか、局の後か最終の順位)。局はこの和了で終わるとして、エンジンの `finish` と
    /// 同じにレーキを引く（フィーバーの続きの和了は数えない）。`rake_wins` は自分の、この和了の前のフィーバーの和了の回数（[`SeatView::rake_wins`]）。
    /// ほかの席がフィーバーの人のときは、自分に和了の判断がない（Q-A10）ので考えない
    fn settle_win(
        rules: &Rules,
        t: &TableView,
        loser: Option<u8>,
        base: i64,
        pao: Option<(u8, i64)>,
        riichi: bool,
        rake_wins: Option<u8>,
    ) -> (Vec<i32>, bool, Vec<u8>) {
        let n = t.scores.len();
        let me = usize::from(t.seat);
        let mut scores = t.scores.clone();
        let mut sticks = t.kyotaku;
        if riichi {
            scores[me] -= rules.points.riichi_deposit;
            sticks += 1;
        }
        let ctx = PayCtx {
            n: n as u8,
            oya: t.start.oya,
            honba: t.start.honba,
        };
        let (d, _) = score::hora_deltas(rules, ctx, t.seat, loser, base, pao, true);
        for (s, x) in scores.iter_mut().zip(&d) {
            *s += x;
        }
        scores[me] += sticks as i32 * rules.points.riichi_deposit;
        if rules.rake.mode != RakeMode::None {
            let fever = rake_wins.map(|w| (t.seat, w.saturating_add(1)));
            let rakes = score::rakes(rules, &t.start.scores, &scores, fever);
            for (s, x) in scores.iter_mut().zip(&rakes) {
                *s -= x;
            }
        }
        let oya_won = t.seat == t.start.oya;
        match after_kyoku(rules, &t.start, &scores, 0, KyokuResult::Hora { oya_won }) {
            AfterKyoku::End(e) => (e.scores, true, e.ranks),
            AfterKyoku::Next(_) => {
                let r = ranks(&scores);
                (scores, false, r)
            }
        }
    }

    /// 13 枚形の手 `hand` が聴牌のとき、道（ツモ、相対の席 1〜3 のロン）× （ダマ・立直）ごとの順位の条件（OBS_V2_PLAN §2.4）。
    /// 並びは [道][立直か]。いない席の道と、門前でないとき・もう立直しているときの立直の列は 0。
    /// `riichi_now`：もう立直している（ダマの列を、立直の役あり・新しい供託なしで数える）。聴牌でなければ None
    pub fn win_outlook(
        &self,
        rules: &Rules,
        t: &TableView,
        hand: &KindCounts,
        riichi_now: bool,
    ) -> Option<[[RankStats; 2]; WIN_WAYS]> {
        let now = if riichi_now {
            RiichiKind::Single
        } else {
            RiichiKind::None
        };
        self.outlook_in(rules, t, hand, now, RiichiKind::Single)
    }

    /// [`Self::win_outlook`] の、立直の種類を見る版（FEVER_RULES_PLAN §25 の 3、OBS_V3_DESIGN §D.1 の 5）：
    /// `riichi_now` はもう立直しているならその種類（ダブル立直を区別）、`if_declared` は今立直を宣言したときの種類
    /// （[`Kyoku::riichi_kind_if_declared`]）。並びと 0 の列は `win_outlook` と同じ
    pub fn win_outlook_v3(
        &self,
        rules: &Rules,
        t: &TableView,
        hand: &KindCounts,
        riichi_now: RiichiKind,
        if_declared: RiichiKind,
    ) -> Option<[[RankStats; 2]; WIN_WAYS]> {
        self.outlook_in(rules, t, hand, riichi_now, if_declared)
    }

    /// 立直の列の裏ドラ（OBS_V3_DESIGN §J.8、§D.1 の 4b）：13 枚形の手 `hand` が聴牌のとき、道（ツモ、相対の席 1〜3 のロン。並びは
    /// [`WIN_WAYS`]）ごとの [`UraStats`]。立直は、もうしていれば `riichi_now`（その種類）、していなければ今宣言したとき（`if_declared`、
    /// 立直の棒を出す）。いない席の道と、待ちの牌がもう見えない所にないときは 0。聴牌でない・門前でなく立直していない・
    /// 裏ドラのないルールなら None。
    ///
    /// - 表示牌：見えない牌（自分から見て。和了牌の 1 枚を除く。種類ごとの枚数はルールから：[`Self::unseen`]、フィ萬・バ萬は 2 枚。
    ///   オーナー 2026-12-20）から、戻さずにめくる。枚数は `dora.kan_ura` なら今のドラ表示牌と同じ、
    ///   ほかは 1。めくれた表示牌の次の牌の種類が裏ドラ（[`crate::wall::dora_kinds_from_indicator`]）
    /// - 乗る翻はエンジンの数え方（手・副露の牌と、抜いた牌。`yaku.rs` の `dora_items`。オーナー 2026-12-19）
    /// - 乗る翻は道ごと（ツモかロンか）の評価で数える。ツモだけ役満になる形（四暗刻のシャンポン待ち）では、ツモの道は 0 翻で、ロンの道に乗る
    ///   （2026-12-20 に直した。前はどの道もツモの評価だった）
    /// - 順位が上がる割合は、乗る翻の数で種類を組に分けて多変量超幾何で正確に数える。点は本物の和了の点（`hora_deltas`、本場・供託を含む）。
    ///   一発・海底などの状況は入れない（[`Self::win_outlook_v3`] と同じ）
    pub fn ura_outlook(
        &self,
        rules: &Rules,
        t: &TableView,
        hand: &KindCounts,
        riichi_now: RiichiKind,
        if_declared: RiichiKind,
    ) -> Option<[UraStats; WIN_WAYS]> {
        let declare = riichi_now == RiichiKind::None;
        if !rules.dora.ura || (declare && !self.closed) {
            return None;
        }
        let waits = agari::Forms::of(rules).waits(hand, self.closed);
        if waits == 0 {
            return None;
        }
        let kind = if declare { if_declared } else { riichi_now };
        let n_ind = if rules.dora.kan_ura {
            self.dora_indicators.len().max(1)
        } else {
            1
        };
        let n = t.scores.len() as u8;
        let me = usize::from(t.seat);
        let unseen = self.unseen();
        let rake_wins = self.rake_wins(rules, hand, &self.sets, declare);
        let ura_han = |r: &WinResult| -> u8 {
            r.yaku
                .iter()
                .filter(|y| y.yaku == Yaku::Ura)
                .map(|y| y.han)
                .sum()
        };
        let (mut wsum, mut han_acc) = (0f64, [0f64; WIN_WAYS]);
        let mut up_acc = [0f64; WIN_WAYS];
        fn choose(n: u32, k: usize) -> f64 {
            let k = k as u32;
            if k > n {
                return 0.0;
            }
            (0..k).fold(1.0, |a, i| a * f64::from(n - i) / f64::from(i + 1))
        }
        fn walk(
            classes: &[(u8, u32, TileKind)],
            i: usize,
            left: usize,
            p: f64,
            list: &mut Vec<TileKind>,
            out: &mut Vec<(f64, Vec<TileKind>)>,
        ) {
            if i == classes.len() {
                if left == 0 {
                    out.push((p, list.clone()));
                }
                return;
            }
            let (_, m, kk) = classes[i];
            for take in 0..=left.min(m as usize) {
                for _ in 0..take {
                    list.push(kk);
                }
                walk(classes, i + 1, left - take, p * choose(m, take), list, out);
                list.truncate(list.len() - take);
            }
        }
        for w in agari::mask_kinds(waits) {
            let c = unseen[w.index()];
            if c == 0 {
                continue;
            }
            let cw = f64::from(c);
            let mut pool = unseen;
            pool[w.index()] -= 1;
            // 乗る翻ごとの組：(翻, 枚数, その組の種類の 1 つ)。ツモとロンで別に分ける（ツモだけ役満になる形〔四暗刻のシャンポン待ち〕では、
            // ツモに裏が乗らずロンに乗る。2026-12-20 に直した）
            let classes_of = |tsumo: bool| -> (Vec<(u8, u32, TileKind)>, u32) {
                let mut classes: Vec<(u8, u32, TileKind)> = Vec::new();
                let mut total = 0u32;
                for k in 0..NUM_KINDS {
                    let kk = TileKind::new(k as u8).expect("kind");
                    if pool[k] == 0 {
                        continue;
                    }
                    let Some(r) = self.win_eval_in(rules, hand, w, tsumo, kind, 0, None, &[kk])
                    else {
                        continue;
                    };
                    let h = ura_han(&r);
                    total += u32::from(pool[k]);
                    match classes.iter_mut().find(|x| x.0 == h) {
                        Some(x) => x.1 += u32::from(pool[k]),
                        None => classes.push((h, u32::from(pool[k]), kk)),
                    }
                }
                (classes, total)
            };
            wsum += cw;
            let by_tsumo = [classes_of(false), classes_of(true)];
            if by_tsumo[1].1 == 0 || (by_tsumo[1].1 as usize) < n_ind {
                continue;
            }
            for way in 0..WIN_WAYS {
                let loser = match way {
                    0 => None,
                    r if (r as u8) < n => Some((t.seat + r as u8) % n),
                    _ => continue,
                };
                let tsumo = loser.is_none();
                let (classes, total) = (
                    &by_tsumo[usize::from(tsumo)].0,
                    by_tsumo[usize::from(tsumo)].1,
                );
                if total == 0 || (total as usize) < n_ind {
                    continue;
                }
                let all = choose(total, n_ind);
                // 期待翻：1 枚あたりの期待値（4 翻で切る）× 枚数（戻さずにめくっても 1 枚ごとの分布は同じ）
                let per: f64 = classes
                    .iter()
                    .map(|&(h, m, _)| f64::from(h.min(4)) * f64::from(m))
                    .sum::<f64>()
                    / f64::from(total);
                han_acc[way] += cw * per * n_ind as f64;
                // 組ごとの枚数の組み合わせ（多変量超幾何）：(確率, 裏の表示牌の代表の並び)
                let mut comps: Vec<(f64, Vec<TileKind>)> = Vec::new();
                walk(classes, 0, n_ind, 1.0, &mut Vec::new(), &mut comps);
                let rank_of = |ura: &[TileKind]| -> Option<u8> {
                    let r = self.win_eval_in(rules, hand, w, tsumo, kind, 0, None, ura)?;
                    let (_, _, rk) =
                        Self::settle_win(rules, t, loser, r.base, None, declare, rake_wins);
                    Some(rk[me])
                };
                let Some(plain) = rank_of(&[]) else { continue };
                let mut by_han: Vec<(u8, bool)> = Vec::new();
                let mut up = 0f64;
                for (p, list) in &comps {
                    let h: u8 = list
                        .iter()
                        .map(|x| classes.iter().find(|c| c.2 == *x).expect("class").0)
                        .sum();
                    let better = match by_han.iter().find(|x| x.0 == h) {
                        Some(x) => x.1,
                        None => {
                            let b = rank_of(list).is_some_and(|rk| rk < plain);
                            by_han.push((h, b));
                            b
                        }
                    };
                    if better {
                        up += p / all;
                    }
                }
                up_acc[way] += cw * up;
            }
        }
        let mut out = [UraStats::default(); WIN_WAYS];
        if wsum == 0.0 {
            return Some(out);
        }
        for way in 0..WIN_WAYS {
            if way != 0 && way as u8 >= n {
                continue;
            }
            out[way] = UraStats {
                han: (han_acc[way] / wsum / 4.0).min(1.0) as f32,
                up: (up_acc[way] / wsum) as f32,
            };
        }
        Some(out)
    }

    /// 和了牌 `w` で、道 `tsumo`（ツモかロンか）で和了したときの裏ドラの期待翻（[`Self::ura_outlook`] と同じ式：見えない牌
    /// 〔[`Self::unseen`]〕から和了牌の 1 枚を除き、表示牌 1 枚ごとに 4 翻で切った期待値 × 表示牌の枚数。道ごとの評価で数える〔ツモだけ
    /// 役満になる形ではツモの道は 0 翻〕。[`Self::ura_outlook`] は待ちで平均して ÷ 4 で 1 を超えたら 1 にするが、こちらは切らない）。
    /// 表示牌が足りなければ 0。フィーバーの見込み（[`Self::fever_outlook`]）が使う
    pub(super) fn ura_han_expected(
        &self,
        rules: &Rules,
        hand: &KindCounts,
        w: TileKind,
        tsumo: bool,
        kind: RiichiKind,
    ) -> f64 {
        let n_ind = if rules.dora.kan_ura {
            self.dora_indicators.len().max(1)
        } else {
            1
        };
        let mut pool = self.unseen();
        if pool[w.index()] == 0 {
            return 0.0;
        }
        pool[w.index()] -= 1;
        let (mut acc, mut total) = (0f64, 0u32);
        for k in 0..NUM_KINDS {
            if pool[k] == 0 {
                continue;
            }
            let kk = TileKind::new(k as u8).expect("kind");
            let Some(r) = self.win_eval_in(rules, hand, w, tsumo, kind, 0, None, &[kk]) else {
                continue;
            };
            let h: u8 = r
                .yaku
                .iter()
                .filter(|y| y.yaku == Yaku::Ura)
                .map(|y| y.han)
                .sum();
            total += u32::from(pool[k]);
            acc += f64::from(h.min(4)) * f64::from(pool[k]);
        }
        if total == 0 || (total as usize) < n_ind {
            return 0.0;
        }
        acc / f64::from(total) * n_ind as f64
    }

    /// テストだけに使う：和了の評価（13 枚形の手 `hand` ＋ 和了牌 `w`、立直の種類 `riichi`、裏ドラの表示牌 `ura`。一発・海底などなし）。
    /// [`Self::ura_outlook`] を配り直しで確かめる
    #[doc(hidden)]
    pub fn win_result_with_ura(
        &self,
        rules: &Rules,
        hand: &KindCounts,
        w: TileKind,
        tsumo: bool,
        riichi: RiichiKind,
        ura: &[TileKind],
    ) -> Option<WinResult> {
        self.win_eval_in(rules, hand, w, tsumo, riichi, 0, None, ura)
    }

    fn outlook_in(
        &self,
        rules: &Rules,
        t: &TableView,
        hand: &KindCounts,
        riichi_kind: RiichiKind,
        if_declared: RiichiKind,
    ) -> Option<[[RankStats; 2]; WIN_WAYS]> {
        let riichi_now = riichi_kind != RiichiKind::None;
        let waits = agari::Forms::of(rules).waits(hand, self.closed);
        if waits == 0 {
            return None;
        }
        let n = t.scores.len() as u8;
        let unseen = self.unseen();
        let now = ranks(&t.scores);
        let me = usize::from(t.seat);
        let gap = |scores: &[i32], r: &[u8]| -> i32 {
            let mine = r[me];
            if mine == 1 {
                return 0;
            }
            let above = (0..scores.len())
                .find(|&p| r[p] == mine - 1)
                .expect("rank above");
            scores[above] - scores[me]
        };
        let mut out = [[RankStats::default(); 2]; WIN_WAYS];
        for way in 0..WIN_WAYS {
            let loser = match way {
                0 => None,
                r if (r as u8) < n => Some((t.seat + r as u8) % n),
                _ => continue,
            };
            for riichi in [false, true] {
                if riichi && (!self.closed || riichi_now) {
                    continue;
                }
                let rake_wins = self.rake_wins(rules, hand, &self.sets, riichi);
                let (mut wsum, mut acc) = (0f32, RankStats::default());
                for w in agari::mask_kinds(waits) {
                    let c = f32::from(unseen[w.index()]);
                    if c == 0.0 {
                        continue;
                    }
                    wsum += c;
                    let kind = if riichi { if_declared } else { riichi_kind };
                    match self.win_eval_in(rules, hand, w, loser.is_none(), kind, 0, None, &[]) {
                        Some(r) => {
                            let (scores, ends, rk) =
                                Self::settle_win(rules, t, loser, r.base, None, riichi, rake_wins);
                            acc.up += c * f32::from(u8::from(rk[me] < now[me]));
                            acc.down += c * f32::from(u8::from(rk[me] > now[me]));
                            acc.ends += c * f32::from(u8::from(ends));
                            acc.rank += c * f32::from(rk[me]);
                            acc.gap_above += c * gap(&scores, &rk) as f32 / 10000.0;
                        }
                        None => {
                            acc.rank += c * f32::from(now[me]);
                            acc.gap_above += c * gap(&t.scores, &now) as f32 / 10000.0;
                        }
                    }
                }
                if wsum > 0.0 {
                    out[way][usize::from(riichi)] = RankStats {
                        up: acc.up / wsum,
                        down: acc.down / wsum,
                        ends: acc.ends / wsum,
                        rank: acc.rank / wsum,
                        gap_above: acc.gap_above / wsum,
                    };
                }
            }
        }
        Some(out)
    }

    /// 今の和了の判断（ロン・ツモ）の本物の結果。`hand` は和了牌を含まない手の中の牌、`w` は和了牌、`loser` はロンなら放銃者の席、
    /// `riichi` は自分が立直しているか、`red_ron` はロンの牌が赤か（ツモの牌は `self.aka` にもう入っている）。一発・海底・嶺上・槍槓・裏ドラは見ない［近似］。役がなければ None
    #[allow(clippy::too_many_arguments)]
    pub fn win_now(
        &self,
        rules: &Rules,
        t: &TableView,
        hand: &KindCounts,
        w: TileKind,
        loser: Option<u8>,
        riichi: bool,
        red_ron: bool,
    ) -> Option<WinNow> {
        let r = self.win_eval(
            rules,
            hand,
            w,
            loser.is_none(),
            riichi,
            u8::from(red_ron && loser.is_some()),
        )?;
        Some(self.win_now_of(rules, t, hand, &r, loser, None))
    }

    /// 今の和了の判断の本物の結果で、和了の状況（`sit`：一発・海底・河底・嶺上・槍槓・天和・地和・ダブル立直・包）を入れたもの
    /// （FEVER_RULES_PLAN §25 の 2、OBS_V3_DESIGN §D.1 の 4a・5・8）。引数は [`Self::win_now`] と同じで、立直は `sit.riichi`。
    /// 裏ドラは入れない（和了を選ぶ時には見えていない）。役がなければ None
    #[allow(clippy::too_many_arguments)]
    pub fn win_now_v3(
        &self,
        rules: &Rules,
        t: &TableView,
        hand: &KindCounts,
        w: TileKind,
        loser: Option<u8>,
        red_ron: bool,
        sit: &WinSituation,
    ) -> Option<WinNow> {
        self.win_now_with_ura(rules, t, hand, w, loser, red_ron, sit, &[])
    }

    /// テストだけに使う：[`Self::win_now_v3`] に裏ドラの表示牌（`ura`、種類）を入れたもの。全部の和了で牌譜の点と一致することを確かめる
    #[doc(hidden)]
    #[allow(clippy::too_many_arguments)]
    pub fn win_now_with_ura(
        &self,
        rules: &Rules,
        t: &TableView,
        hand: &KindCounts,
        w: TileKind,
        loser: Option<u8>,
        red_ron: bool,
        sit: &WinSituation,
        ura: &[TileKind],
    ) -> Option<WinNow> {
        let r = self.win_eval_in(
            rules,
            hand,
            w,
            loser.is_none(),
            sit.riichi,
            u8::from(red_ron && loser.is_some()),
            Some(sit),
            ura,
        )?;
        let pao = super::pao_payment(rules, &sit.pao, &r);
        Some(self.win_now_of(rules, t, hand, &r, loser, pao))
    }

    fn win_now_of(
        &self,
        rules: &Rules,
        t: &TableView,
        hand: &KindCounts,
        r: &WinResult,
        loser: Option<u8>,
        pao: Option<(u8, i64)>,
    ) -> WinNow {
        let me = usize::from(t.seat);
        // 点の増えは、この和了で増える分のレーキだけを引く（前の和了の分のレーキは、局がここで終わっても払うもの）
        let rake_wins = self.rake_wins(rules, hand, &self.sets, false);
        let before =
            t.scores[me] - score::rake_owed(rules, t.scores[me] - t.start.scores[me], rake_wins);
        // 立直の棒はもう `t.scores` から引いてある（成立した立直）
        let (scores, ends, rk) = Self::settle_win(rules, t, loser, r.base, pao, false, rake_wins);
        let now = ranks(&t.scores);
        let mine = rk[me];
        let by_rank = |x: u8| (0..scores.len()).find(|&p| rk[p] == x);
        WinNow {
            gain: scores[me] - before,
            yakuman: r.yakuman > 0,
            limit_class: limit_class(r.limit),
            ends,
            rank_after: mine,
            rank_change: now[me] as i8 - mine as i8,
            gap_above: if mine == 1 {
                0
            } else {
                by_rank(mine - 1).map_or(0, |p| scores[p] - scores[me])
            },
            gap_below: by_rank(mine + 1).map_or(0, |p| scores[me] - scores[p]),
        }
    }

    /// 今の手（13 枚形）に役があるか（手の中の役牌の暗刻・副露の役牌・喰いタンの形・門前のツモ）：
    /// 待ちのどれかで、ダマのロンで役が付くか、副露の役牌・手の中の役牌の暗刻があれば true
    pub fn has_yaku_now(&self, rules: &Rules, hand: &KindCounts) -> bool {
        if self.open_yakuhai() || (27..NUM_KINDS).any(|k| hand[k] >= 3 && self.yakuhai_kind(k)) {
            return true;
        }
        agari::mask_kinds(agari::Forms::of(rules).waits(hand, self.closed))
            .any(|w| self.win_eval(rules, hand, w, false, false, 0).is_some())
    }

    /// 手の中の牌 `t` を切った後の写し（FEVER_RULES_PLAN §25 の 6、OBS_V3_DESIGN §D.2 の 6・§25.4 の 4）：手の中の数を 1 枚減らし、
    /// `t` が赤 5 なら `aka`、赤 7・虹 7 なら `ext.red_sevens`・`ext.rainbow_sevens` も 1 枚減らす。ほかの欄（見えている牌など）は
    /// そのまま（切った牌は河に出て見えるが、候補ごとの点の見込みは手の中だけを見る）。手にない牌なら None
    pub fn after_discard(&self, t: Tile) -> Option<SeatView> {
        let k = t.kind().index();
        if self.hand[k] == 0 {
            return None;
        }
        let mut v = self.clone();
        v.hand[k] -= 1;
        if t.is_red() {
            v.aka = v.aka.checked_sub(1)?;
        }
        if let Some(s) = SEVEN_KINDS.iter().position(|&x| x == k) {
            match t.variant() {
                Variant::Red => v.ext.red_sevens[s] = v.ext.red_sevens[s].checked_sub(1)?,
                Variant::Rainbow => {
                    v.ext.rainbow_sevens[s] = v.ext.rainbow_sevens[s].checked_sub(1)?
                }
                _ => {}
            }
        }
        Some(v)
    }

    /// 今の手（13 枚形）に役があるか、ロン（ダマ）とツモで別に（FEVER_RULES_PLAN §25 の 4）。`ron` は [`Self::has_yaku_now`] と同じ。
    /// `tsumo` は、門前ならいつも true（門前清自摸和）、副露していれば `ron` か、待ちのどれかでツモの評価に役がある
    pub fn yaku_now(&self, rules: &Rules, hand: &KindCounts) -> YakuNow {
        let ron = self.has_yaku_now(rules, hand);
        let tsumo = self.closed
            || ron
            || agari::mask_kinds(agari::Forms::of(rules).waits(hand, self.closed))
                .any(|w| self.win_eval(rules, hand, w, true, false, 0).is_some());
        YakuNow { ron, tsumo }
    }

    /// ポンした後に切れる牌の種類（ビット。OBS_V3_DESIGN §J.11 の (a)）：`kind` をポンした後の手から、喰い替えで切れない種類
    /// `forbidden`（[`super::kuikae_forbidden`]）と、抜きドラの決まり（[`super::nuki_discard_filter`]。エンジンの合法の打牌と同じ関数）で
    /// 切れない種類を除く。`wall_ok` は今の山で嶺上牌を引けるか（[`crate::wall_layout::WallTracker::can_rinshan_on_turn`] に
    /// `kita.on_haitei`）。ポンの後に抜けて `kita.mandatory` なら 0（打牌はない）。対子がなければ 0
    pub fn discard_kinds_after_pon(
        &self,
        rules: &Rules,
        kind: TileKind,
        forbidden: u64,
        wall_ok: bool,
    ) -> u64 {
        let k = kind.index();
        if self.hand[k] < 2 {
            return 0;
        }
        let mut h = self.hand;
        h[k] -= 2;
        super::discard_kinds_after_call(rules, &h, forbidden, true, wall_ok)
    }

    /// 槓・北抜きの後（嶺上牌を引く前）の手 `self` で切れる牌の種類（ビット。OBS_V3_DESIGN §J.11 の (a)）。嶺上牌はまだ見えないので入れず、
    /// 抜きドラの決まり（[`super::nuki_discard_filter`]）の「ほかに切れる牌がない」「抜ける」も嶺上牌なしの手で見る［近似］。
    /// `riichi`（自分が立直している）なら 0（ツモ切りだけ）。フィーバーの人が抜ける（`fever.auto_kan_kita`）なら 0（抜くだけ）。
    /// `wall_ok` は嶺上牌を引いた後の山で嶺上牌をまた引けるか（`kita.on_haitei`）
    pub fn discard_kinds_after_kan(&self, rules: &Rules, riichi: bool, wall_ok: bool) -> u64 {
        if riichi {
            return 0;
        }
        let kinds = (0..NUM_KINDS)
            .filter(|&i| self.hand[i] > 0)
            .fold(0u64, |m, i| m | 1 << i);
        let kita_ok = wall_ok && kinds & super::nuki_kinds(rules) != 0;
        if kita_ok && rules.fever.auto_kan_kita && self.ext.fever.is_some_and(|f| f.mine) {
            return 0;
        }
        super::nuki_discard_filter(rules, kinds, kita_ok, false)
    }

    /// 役を見たポンの先読み（`kind` をポン。喰い替えになる同じ種類の打牌は除く）。対子がなければ None
    pub fn pon_yaku_lookahead(
        &self,
        rules: &Rules,
        calc: &ShantenCalc,
        kind: TileKind,
    ) -> Option<PonYakuLook> {
        self.pon_look(rules, calc, kind, None)
    }

    /// 版 3 の観測の「形を保つ牌」（OBS_V3_DESIGN §J.11 の (b)）：[`Self::pon_yaku_lookahead`] と同じ選び方で、打牌を `allowed`
    /// （ビット。[`Self::discard_kinds_after_pon`] の値）の中だけから選ぶ。切れる牌がなければ None。
    /// 版 2 の観測は [`Self::pon_yaku_lookahead`] のまま（D-147。そちらは鳴いた牌の種類だけを除く）
    pub fn pon_yaku_lookahead_within(
        &self,
        rules: &Rules,
        calc: &ShantenCalc,
        kind: TileKind,
        allowed: u64,
    ) -> Option<PonYakuLook> {
        self.pon_look(rules, calc, kind, Some(allowed))
    }

    /// `allowed` が None なら鳴いた牌の種類だけを除く（版 2 の形）、Some なら打牌をその種類の中だけから選ぶ
    fn pon_look(
        &self,
        rules: &Rules,
        calc: &ShantenCalc,
        kind: TileKind,
        allowed: Option<u64>,
    ) -> Option<PonYakuLook> {
        let k = kind.index();
        if self.hand[k] < 2 {
            return None;
        }
        let mut after = self.clone();
        after.hand[k] -= 2;
        after.sets.push(OpenSet {
            kind: OpenKind::Pon,
            tile: kind,
        });
        after.closed = false;
        let unseen = self.unseen();
        // 受け入れ（形を保つ打牌の比べ）は shape_unseen（凍結の卓では版 2 のための凍結の数え方）
        let frozen = self.shape_unseen();
        let melds = after.sets.len() as u8;
        let yakuhai_set = after.open_yakuhai();
        let sets_simple = after.sets.iter().all(|s| simple(s.tile.index()));
        let mut best: Option<(bool, PonYakuLook)> = None;
        for d in 0..NUM_KINDS {
            let skip = match allowed {
                None => d == k,
                Some(m) => m >> d & 1 == 0,
            };
            if after.hand[d] == 0 || skip {
                continue;
            }
            let mut h = after.hand;
            h[d] -= 1;
            let tanyao =
                rules.calls.kuitan && sets_simple && (0..NUM_KINDS).all(|i| h[i] == 0 || simple(i));
            let anko = (27..NUM_KINDS).any(|i| h[i] >= 3 && after.yakuhai_kind(i));
            let s = Self::shape_of(calc, &h, melds, &frozen);
            let info = if s.shanten == 0 {
                after.wait_info_sets(rules, &h, &after.sets, false, &unseen)
            } else {
                None
            };
            let dama = info.map_or(0, |w| w.dama_remaining);
            let yaku = yakuhai_set || tanyao || anko || dama > 0;
            let cand = PonYakuLook {
                discard: TileKind::new(d as u8).expect("kind"),
                yaku,
                shanten: s.shanten,
                ukeire: s.ukeire,
                dama_remaining: dama,
                dama_points: info.map_or(0.0, |w| w.dama_points),
                safe_tiles: 0,
            };
            let key = |y: bool, x: &PonYakuLook| {
                (
                    !y,
                    x.shanten,
                    std::cmp::Reverse(x.ukeire),
                    std::cmp::Reverse(x.dama_remaining),
                )
            };
            if best
                .as_ref()
                .is_none_or(|(by, b)| key(yaku, &cand) < key(*by, b))
            {
                best = Some((yaku, cand));
            }
        }
        let (_, mut look) = best?;
        if !self.riichi_genbutsu.is_empty() {
            let all = self.riichi_genbutsu.iter().fold(u64::MAX, |a, m| a & m);
            look.safe_tiles = (0..NUM_KINDS)
                .filter(|&i| all >> i & 1 == 1)
                .map(|i| after.hand[i])
                .sum();
        }
        Some(look)
    }
}

impl Kyoku {
    /// 今の判断で席 `seat` が和了するときの状況（FEVER_RULES_PLAN §25 の 2）：手番のツモの後ならツモ、打牌・加槓・北抜き・暗槓への
    /// 応答ならロン。本物の和了の評価と同じ関数で作る。和了の判断の場面でなければ None（和了できるかは見ない）
    pub fn win_situation(&self, seat: u8) -> Option<WinSituation> {
        let p = &self.players[usize::from(seat)];
        match &self.phase {
            Phase::Turn {
                actor,
                rinshan,
                after_call: None,
            } if *actor == seat => Some(self.situation_for(p, seat, true, *rinshan, false, false)),
            Phase::Respond {
                kind,
                actor,
                houtei,
                ..
            } if *actor != seat => {
                let (chankan, houtei) = match kind {
                    RespondKind::Discard => (false, *houtei),
                    RespondKind::Kakan | RespondKind::Ankan => (true, false),
                    RespondKind::Kita => (self.rules.kita.ron_counts_as_chankan, false),
                };
                Some(self.situation_for(p, seat, false, false, chankan, houtei))
            }
            _ => None,
        }
    }

    /// 放銃の答え（FEVER_RULES_PLAN §25 の 9）：手番の席 `seat` が今 `tile`（赤を区別。打牌・立直の宣言牌）を切ったら、相手 `o` が
    /// ロンしたときの本物の結果。ロンできるかは本物の応答の選択肢と同じ判定（フリテン・役なし・抜きドラの牌の打牌・フィーバーの後など）、
    /// 点は本物の和了と同じ関数（裏ドラ・槓裏・一発・河底・包・切る牌の赤を含む）。本場は 1 人目として数える。ロンできなければ None
    pub fn deal_in_by(&self, seat: u8, o: u8, tile: Tile) -> Option<DealIn> {
        if o == seat || o >= self.n || !self.deal_in_can_ron(seat, tile).contains(&o) {
            return None;
        }
        let houtei = self.live() == 0;
        let (r, _, _, d, _) = self.win_payment(o, Some(seat), tile, false, false, houtei, true)?;
        Some(DealIn {
            han_step: han_step(&r),
            han: r.han,
            fu: r.fu,
            yakuman: r.yakuman,
            pay: -i64::from(d[usize::from(seat)]),
        })
    }

    /// 放銃の答えの全員まとめ（FEVER_RULES_PLAN §25 の 9）：ロンできる全員が和了するとして、ルールどおり（`calls.max_ron` の頭跳ね・
    /// ダブロン、2 人目からの本場は `calls.multi_ron_deposit`）に和了する人を決めた後の、`seat` の払いの合計と一番高い翻の段。
    /// 誰もロンできないとき、全員のロンで流局（`draws.all_ron`）のときは None
    pub fn deal_in_total(&self, seat: u8, tile: Tile) -> Option<(u8, i64)> {
        let mut rons = self.deal_in_can_ron(seat, tile);
        if rons.is_empty() || (self.rules.draws.all_ron && rons.len() == usize::from(self.n - 1)) {
            return None;
        }
        rons.truncate(usize::from(self.rules.calls.max_ron));
        let houtei = self.live() == 0;
        let split = self.rules.calls.multi_ron_deposit == MultiRonDeposit::Split;
        let (mut step, mut pay) = (0u8, 0i64);
        for (i, &w) in rons.iter().enumerate() {
            let (r, _, _, d, _) =
                self.win_payment(w, Some(seat), tile, false, false, houtei, i == 0 || split)?;
            step = step.max(han_step(&r));
            pay -= i64::from(d[usize::from(seat)]);
        }
        Some((step, pay))
    }

    /// `seat` が `tile` を切ったとき、ロンの選択肢がある席（放銃者の下家から順。本物の応答の選択肢と同じ関数）
    fn deal_in_can_ron(&self, seat: u8, tile: Tile) -> Vec<u8> {
        let houtei = self.live() == 0;
        self.respond_options(RespondKind::Discard, seat, tile, false, houtei)
            .into_iter()
            .filter(|(_, c)| c.contains(&Action::Ron))
            .map(|(s, _)| s)
            .collect()
    }

    /// 3 着確定の和了を AI の手から外すか（FEVER_RULES_PLAN §25 の 7、CURRICULUM_V2 §5 の 2〜5）：`action` がこの判断の和了
    /// （ツモ・ロン）で、次の全部が成り立てば `Some`。条件 1（天鳳の報酬か）は呼ぶ側が決める。合法手は変えない
    /// - 2・3・4：この和了の点（自分から見える情報と自分の手だけで数える。包を含む）で半荘が終わり、最終の順位が 3 着。立直していれば
    ///   裏ドラ・槓裏の表示牌が 0 枚から全部まで同じ種類で乗る場合のどれでも（種類は、自分から 4 枚とも見えている種類を除いた全部）
    /// - 5：ツモ、または和了者でも放銃者でもない席の全員が、その牌と同じ種類の牌を自分の河に捨てている（鳴かれた捨て牌を含む）
    ///
    /// `t` は局の始めの状態と今の持ち点（`win_now_v3` と同じ）。三麻だけ。アリス・フィーバーのルール（見えない山で点が増える）と、
    /// カンドラが後めくりで残っている時は、外さない（None）
    pub fn ai_skip_win(&self, t: &TableView, seat: u8, action: &Action) -> Option<SkipKind> {
        if self.n != 3
            || self.rules.alice.enabled
            || self.rules.fever.enabled()
            || self.pending_dora > 0
            || t.seat != seat
        {
            return None;
        }
        let (kind, loser, tile) = match (action, &self.phase) {
            (
                Action::Tsumo,
                Phase::Turn {
                    actor,
                    after_call: None,
                    ..
                },
            ) if *actor == seat => (SkipKind::Tsumo, None, self.drawn?),
            (
                Action::Ron,
                Phase::Respond {
                    kind, actor, tile, ..
                },
            ) if *actor != seat => {
                let k = match kind {
                    RespondKind::Discard => SkipKind::Ron,
                    RespondKind::Kakan | RespondKind::Ankan => SkipKind::Chankan,
                    RespondKind::Kita => SkipKind::KitaRon,
                };
                (k, Some(*actor), *tile)
            }
            _ => return None,
        };
        // 5：ほかの席がダブロンできないことが、河だけで言える
        if let Some(l) = loser {
            let safe = (0..self.n).filter(|&o| o != seat && o != l).all(|o| {
                self.players[usize::from(o)]
                    .discards
                    .iter()
                    .any(|d| d.kind() == tile.kind())
            });
            if !safe {
                return None;
            }
        }
        let sit = self.win_situation(seat)?;
        let v = self.seat_view(seat);
        let w = tile.kind();
        let mut hand = v.hand;
        if loser.is_none() {
            hand[w.index()] = hand[w.index()].checked_sub(1)?;
        }
        let red = tile.is_red();
        let third = |ura: &[TileKind]| {
            v.win_now_with_ura(&self.rules, t, &hand, w, loser, red, &sit, ura)
                .is_some_and(|x| x.ends && usize::from(x.rank_after) == usize::from(self.n))
        };
        if !third(&[]) {
            return None;
        }
        if sit.riichi != RiichiKind::None {
            let unseen = v.unseen();
            let most = self.revealed;
            for k in (0..NUM_KINDS).filter(|&k| unseen[k] > 0) {
                let Some(ind) = TileKind::new(k as u8) else {
                    continue;
                };
                for c in 1..=most {
                    if !third(&vec![ind; c]) {
                        return None;
                    }
                }
            }
        }
        Some(kind)
    }

    /// 席 `seat` が今立直を宣言したら、ダブル立直になるか（FEVER_RULES_PLAN §25 の 3）：宣言の時のエンジンの条件
    /// （第 1 巡で、局の始めから鳴き・槓がない）と同じ。立直できるかは見ない
    pub fn riichi_kind_if_declared(&self, seat: u8) -> RiichiKind {
        if self.uninterrupted && !self.players[usize::from(seat)].first_discard_done {
            RiichiKind::Double
        } else {
            RiichiKind::Single
        }
    }

    /// 席 `seat` のフリテン（OBS_V2 の観測の欄の答え。テストだけが使う）：[河、同巡の見逃し、立直後の見逃し]。
    /// フィーバーの人は 3 つとも `false`：和了の後も待ちは変わらず「フリテンにもならない」（RULES_SOURCE_FEVER §6、FEVER_RULES_PLAN §2 の表の 34・§14.2 の 4）。
    /// ロンの判定（`Kyoku::ron_result`）も、フィーバーの人ではフリテンを見ない
    pub fn furiten_flags(&self, seat: u8) -> [bool; 3] {
        if self.fever.is_some_and(|f| f.seat == seat) {
            return [false; 3];
        }
        let p = &self.players[usize::from(seat)];
        [
            p.waits & p.discard_mask != 0,
            p.furiten_temp,
            p.furiten_riichi,
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rules::presets;
    use crate::shanten::{shanten_chiitoi, shanten_kokushi};

    fn k(s: &str) -> usize {
        s.parse::<crate::tile::Tile>().unwrap().kind().index()
    }

    fn view(tiles: &[(&str, u8)]) -> SeatView {
        let mut h = [0u8; NUM_KINDS];
        for &(t, c) in tiles {
            h[k(t)] += c;
        }
        SeatView {
            hand: h,
            sets: Vec::new(),
            closed: true,
            seen: h,
            copies: crate::wall::kind_copies(&presets::tenhou_sanma().tiles),
            shape_frozen: crate::wall::shape_counts_frozen(&presets::tenhou_sanma()),
            dora_indicators: vec![TileKind::new(0).expect("1m")],
            bakaze: TileKind::new(27).expect("east"),
            jikaze: TileKind::new(28).expect("south"),
            oya: false,
            aka: 0,
            kita: 0,
            riichi_genbutsu: Vec::new(),
            ext: SeatExt::default(),
        }
    }

    #[test]
    fn toitoi_counts() {
        let mut h = [0u8; NUM_KINDS];
        // 111 222 333 44 55（筒子）：対々和の形で聴牌
        for (x, c) in [(9, 3), (10, 3), (11, 3), (12, 2), (13, 2)] {
            h[x] = c;
        }
        assert_eq!(toitoi_shanten(&h, 0, None), 0);
        // 全部ばらばらの 13 枚：5 組 × 2 + 雀頭 1 … 4 刻子（2 枚ずつ不足）＋雀頭（1 枚不足）− 1 = 8
        let mut s = [0u8; NUM_KINDS];
        for k in [9, 11, 13, 15, 17, 18, 20, 22, 24, 26, 27, 28, 29] {
            s[k] = 1;
        }
        assert_eq!(toitoi_shanten(&s, 0, None), 8);
    }

    #[test]
    fn distances_on_simple_hands() {
        let rules = presets::tenhou_sanma();
        let calc = ShantenCalc::new(rules.tiles.manzu);
        // 234p 456p 678s 2s 中中中（13 枚、2s の単騎で聴牌）
        let v = view(&[
            ("2p", 1),
            ("3p", 1),
            ("4p", 1),
            ("4p", 1),
            ("5p", 1),
            ("6p", 1),
            ("6s", 1),
            ("7s", 1),
            ("8s", 1),
            ("2s", 1),
            ("C", 3),
        ]);
        assert_eq!(calc.shanten_standard(&v.hand, 0), 0);
        let d = v.yaku_distance(&rules, &calc, &v.hand);
        assert_eq!(d[1], 0, "中の暗刻：役牌は今のシャンテン数");
        assert_eq!(d[2], 1, "役牌の対子以上は中の 1 種類");
        let mut no_c = v.hand;
        no_c[k("C")] = 0;
        assert_eq!(
            d[0],
            calc.shanten_standard(&no_c, 0),
            "タンヤオは中を除いた手"
        );
        assert_eq!(d[6], shanten_chiitoi(&v.hand));
        assert_eq!(d[7], shanten_kokushi(&v.hand));
        assert!(
            d[10] > 0 && d[10] < YAKU_IMPOSSIBLE,
            "一気通貫（筒子・索子）はまだ遠い"
        );
        assert!(d[12] >= 2, "小三元は白か發の対子と刻子が要る");
        assert_eq!(
            d[8], 5,
            "大三元：白・發を 3 枚ずつ引く 6 枚（残りの手はもう面子と雀頭）で、聴牌まで 5"
        );
    }

    #[test]
    fn honitsu_counts_off_suit_tiles() {
        let rules = presets::tenhou_sanma();
        let calc = ShantenCalc::new(rules.tiles.manzu);
        // 123p 456s 789s 1s 東東東（13 枚、1s の単騎で聴牌）
        let v = view(&[
            ("1p", 1),
            ("2p", 1),
            ("3p", 1),
            ("4s", 1),
            ("5s", 1),
            ("6s", 1),
            ("7s", 1),
            ("8s", 1),
            ("9s", 1),
            ("1s", 1),
            ("E", 3),
        ]);
        assert_eq!(calc.shanten_standard(&v.hand, 0), 0);
        let d = v.yaku_distance(&rules, &calc, &v.hand);
        assert_eq!(
            d[4], 3,
            "混一色（索子）：123p の代わりに面子 1 つ（3 枚）と 1s の対子（1 枚）を引く 4 枚"
        );
        assert_eq!(
            d[5], 6,
            "清一色（索子）：東も除き、面子 2 つと 1s の対子で 7 枚"
        );
        assert_eq!(
            d[10], 1,
            "一気通貫（索子）：123s のうち 2s・3s が要る（1s はある）"
        );
    }

    #[test]
    fn pon_lookahead_sees_kuitan_and_yakuhai() {
        let mut rules = presets::tenhou_sanma();
        let calc = ShantenCalc::new(rules.tiles.manzu);
        // 234p 3p 456s 66s 77s 9s 中：6s をポンして 9s か中を切るとタンヤオの形は 中 を残すと崩れる
        let v = view(&[
            ("2p", 1),
            ("3p", 2),
            ("4p", 1),
            ("4s", 1),
            ("5s", 1),
            ("6s", 3),
            ("7s", 2),
            ("9s", 1),
            ("C", 1),
        ]);
        let six = TileKind::new(k("6s") as u8).unwrap();
        let p = v.pon_yaku_lookahead(&rules, &calc, six).expect("pair");
        assert!(
            !p.yaku,
            "9s と中の両方は切れないので、ポンした直後の一番良い打牌の後はまだタンヤオの形でない"
        );
        let v2 = view(&[
            ("2p", 1),
            ("3p", 2),
            ("4p", 1),
            ("4s", 1),
            ("5s", 1),
            ("6s", 2),
            ("7s", 2),
            ("8s", 1),
            ("9s", 1),
            ("5p", 1),
        ]);
        let p2 = v2.pon_yaku_lookahead(&rules, &calc, six).expect("pair");
        assert!(p2.yaku, "9s を切ればタンヤオの形（喰いタンあり）");
        assert_eq!(
            p2.discard,
            TileKind::new(k("9s") as u8).unwrap(),
            "選んだ打牌は 9s"
        );
        rules.calls.kuitan = false;
        let p3 = v2.pon_yaku_lookahead(&rules, &calc, six).expect("pair");
        assert!(
            !p3.yaku || p3.dama_remaining > 0,
            "喰いタンなしでは役の付く待ちがあるときだけ"
        );
        let v4 = view(&[
            ("2p", 1),
            ("3p", 1),
            ("4p", 1),
            ("4s", 1),
            ("5s", 1),
            ("6s", 1),
            ("7s", 1),
            ("8s", 1),
            ("9s", 1),
            ("1p", 1),
            ("1p", 1),
            ("C", 2),
        ]);
        let c = TileKind::new(k("C") as u8).unwrap();
        assert!(
            v4.pon_yaku_lookahead(&rules, &calc, c).expect("pair").yaku,
            "中のポンは役"
        );
        assert!(
            v4.pon_yaku_lookahead(&rules, &calc, TileKind::new(k("1p") as u8).unwrap())
                .is_some_and(|p| !p.yaku || p.dama_remaining > 0)
        );
    }
}
