//! 対局：局の移り変わり（連荘・親流れ・延長戦・和了止め・飛び）と終局の精算。
//!
//! 終了の判定（[`progress`]、ルールの項目）：
//! - `table.length`：`single` は1局で終わる。`tonpuu` は東場、`hanchan` は南場が規定の最後の場
//! - `table.tobi`：局の終わりに条件に当たる人がいれば終わる（`single` では使わない。D-012）
//! - 規定の最後の局が親流れで終わったとき：`table.extension = none` なら終了。`sudden_death` なら、
//!   終了点数（`table.extension_threshold`、`extension_threshold_counts_kyotaku` ならトップに供託を足して判定）
//!   以上の人がいれば終了、いなければ次の場（延長戦）へ
//! - 延長戦では、親流れの局の終わりに終了点数以上の人がいれば終了。親が連荘するときは `table.extension_renchan`
//!   （`continue` なら続ける。オーナー確認 2026-11-28 I-2）。`table.extension_last_wind` の最後の局が親流れで終われば終了
//! - 和了止め・聴牌止め（`table.oorasu_stop = auto`）：規定の最後の局か延長戦の局で親が和了・聴牌で連荘したとき（途中流局の連荘は除く）、
//!   親が単独トップ（同点は起家に近い席が上）で、延長戦ありなら親が終了点数以上なら終了
//!
//! 精算（[`settle`]）：残った供託（`table.leftover_kyotaku`）→ 順位（同点は起家に近い席が上）→
//! 持ち点 − 返し点 ＋ ウマ ＋ オカ（トップに（返し点 − 配給原点）× 人数）。
//! 同点で `table.tie_break = split` なら、同点の人どうしでウマ・オカを等分する（余りは起家に近い席から）。

use crate::action::Action;
use crate::event::Event;
use crate::kyoku::{
    Decision, EngineError, Kyoku, KyokuOutcome, KyokuSetup, Rejected, Submit,
    exhaustive_continuation, hora_continuation,
};
use crate::rules::*;
use crate::wall::{Wall, WallSpec, generate_wall};
use std::sync::Arc;

/// 各局の牌山の作り方。
#[derive(Debug, Clone)]
pub enum WallSource {
    /// `chacha8-v1`（`game_seed`, `kyoku_idx`）
    Seed(u64),
    /// 手で組んだ牌山（局の順）
    Manual(Vec<Wall>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GameEnd {
    /// 残った供託の精算後の持ち点
    pub scores: Vec<i32>,
    /// 席ごとの順位（1 始まり）
    pub ranks: Vec<u8>,
    /// 持ち点 − 返し点 ＋ ウマ ＋ オカ（点）
    pub settlement: Vec<i32>,
    pub chips_total: Vec<i32>,
    /// 飛んだ席（1局戦は `table.tobi_single_kyoku`、それ以外は `table.tobi` の条件。1局戦では終了の判定には使わない）
    pub tobi: Vec<bool>,
}

fn busted(rule: Tobi, scores: &[i32]) -> Vec<bool> {
    scores
        .iter()
        .map(|&x| match rule {
            Tobi::None => false,
            Tobi::BelowZero => x < 0,
            Tobi::ZeroOrBelow => x <= 0,
        })
        .collect()
}

/// 卓の状態（局と局の間）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TableState {
    /// 場風（0 = 東）
    pub bakaze: u8,
    /// その場の何局目か（0 始まり）
    pub kyoku_num: u8,
    pub honba: u32,
    pub kyotaku: u32,
    pub oya: u8,
    pub scores: Vec<i32>,
}

impl TableState {
    pub fn start(rules: &Rules) -> Self {
        let n = usize::from(rules.table.num_players);
        TableState {
            bakaze: 0,
            kyoku_num: 0,
            honba: 0,
            kyotaku: 0,
            oya: 0,
            scores: vec![rules.points.starting; n],
        }
    }

    /// この状態から局を始められるか（FEVER_RULES_PLAN §22.1）。だめなら理由。直して進めることはしない
    /// - 点数：人数分、合計 ＋ 供託 × 立直の棒 ＝ 配給原点 × 人数（レーキのあるルールは以下）、飛びの条件に当たる人がいない、
    ///   レーキのない翻と符の点の計算なら 100 点単位
    /// - `oya = kyoku_num`（`kyoku_num` は人数未満）、場風はルールの最後の場まで（延長戦のあるルールは `extension_last_wind` まで）
    /// - 延長戦の場の 0 本場で終了点数に届いた人がいれば断る（親が流れた時に終わっているので、起きない状態）
    pub fn check(&self, rules: &Rules) -> Result<(), String> {
        let t = &rules.table;
        let n = usize::from(t.num_players);
        if self.scores.len() != n {
            return Err(format!(
                "scores has {} seats, the rules have {n}",
                self.scores.len()
            ));
        }
        let total: i64 = self.scores.iter().map(|&x| i64::from(x)).sum::<i64>()
            + i64::from(self.kyotaku) * i64::from(rules.points.riichi_deposit);
        let want = i64::from(rules.points.starting) * n as i64;
        let raked = rules.rake.mode != RakeMode::None;
        if total > want || (!raked && total != want) {
            return Err(format!(
                "scores + kyotaku = {total}, the rules start with {want} in all"
            ));
        }
        let tobi = if t.length == GameLength::Single {
            t.tobi_single_kyoku
        } else {
            t.tobi
        };
        if let Some(s) = busted(tobi, &self.scores).iter().position(|&b| b) {
            return Err(format!("seat {s} is already busted ({})", self.scores[s]));
        }
        if !raked
            && rules.points.scoring == Scoring::FuHan
            && let Some(x) = self.scores.iter().find(|&&x| x % 100 != 0)
        {
            return Err(format!("{x} is not a multiple of 100"));
        }
        if usize::from(self.kyoku_num) >= n || self.oya != self.kyoku_num {
            return Err(format!(
                "oya {} must equal kyoku_num {} (below {n})",
                self.oya, self.kyoku_num
            ));
        }
        let regular_last_wind = if t.length == GameLength::Tonpuu { 0 } else { 1 };
        let last_wind = if t.extension == Extension::SuddenDeath {
            (t.extension_last_wind as u8).max(regular_last_wind)
        } else {
            regular_last_wind
        };
        if self.bakaze > last_wind {
            return Err(format!(
                "bakaze {} is past the last wind {last_wind}",
                self.bakaze
            ));
        }
        if self.bakaze > regular_last_wind && self.honba == 0 && someone_reached(rules, self) {
            return Err("someone had reached the end score before this extension kyoku".into());
        }
        Ok(())
    }
}

/// 席の順位（1 始まり）。持ち点の高い順、同点は起家に近い席が上。
pub fn ranks(scores: &[i32]) -> Vec<u8> {
    let n = scores.len();
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&a, &b| scores[b].cmp(&scores[a]).then(a.cmp(&b)));
    let mut r = vec![0u8; n];
    for (i, &s) in order.iter().enumerate() {
        r[s] = i as u8 + 1;
    }
    r
}

fn top_seat(scores: &[i32]) -> usize {
    ranks(scores)
        .iter()
        .position(|&r| r == 1)
        .expect("someone is top")
}

/// 終了点数に届いた人がいるか（供託を含める設定ならトップに足して判定）
fn someone_reached(rules: &Rules, st: &TableState) -> bool {
    let t = &rules.table;
    let top = top_seat(&st.scores);
    st.scores.iter().enumerate().any(|(s, &x)| {
        let bonus = if t.extension_threshold_counts_kyotaku && s == top {
            st.kyotaku as i32 * rules.points.riichi_deposit
        } else {
            0
        };
        x + bonus >= t.extension_threshold
    })
}

/// 局の結果を受けて卓の状態を次の局へ進める。終局なら `true`（状態は終局時の持ち点・供託になる）。
pub fn progress(rules: &Rules, st: &mut TableState, o: &KyokuOutcome) -> bool {
    let t = &rules.table;
    let n = t.num_players;
    st.scores = o.scores.clone();
    st.kyotaku = o.kyotaku_next;
    if t.length == GameLength::Single {
        return true;
    }
    if busted(t.tobi, &st.scores).contains(&true) {
        return true;
    }
    let regular_last_wind = if t.length == GameLength::Tonpuu { 0 } else { 1 };
    let in_extension = st.bakaze > regular_last_wind;
    let regular_last = st.bakaze == regular_last_wind && st.kyoku_num + 1 == n;
    let extension_on = t.extension == Extension::SuddenDeath;
    if o.renchan {
        // 和了止め・聴牌止め：親の和了・聴牌の連荘だけ（途中流局の連荘では止めない）
        let by_hora_or_tenpai = o.hora || o.oya_tenpai;
        if (regular_last || in_extension) && t.oorasu_stop == OorasuStop::Auto && by_hora_or_tenpai
        {
            let oya = usize::from(st.oya);
            let sole_top = top_seat(&st.scores) == oya;
            let reached = !extension_on || {
                let bonus = if t.extension_threshold_counts_kyotaku {
                    st.kyotaku as i32 * rules.points.riichi_deposit
                } else {
                    0
                };
                st.scores[oya] + bonus >= t.extension_threshold
            };
            if sole_top && reached {
                return true;
            }
        }
        // 親が連荘するときは、延長戦の局で誰かが終了点数に届いていても続ける（`continue`。オーナー確認 2026-11-28 I-2。
        // 延長戦でない最終局と同じ扱い）。`end_if_reached` なら届いた人がいれば終わる
        if in_extension
            && extension_on
            && t.extension_renchan == ExtensionRenchan::EndIfReached
            && someone_reached(rules, st)
        {
            return true;
        }
        st.honba = o.honba_next;
        return false;
    }
    if in_extension && someone_reached(rules, st) {
        return true;
    }
    if regular_last && (!extension_on || someone_reached(rules, st)) {
        return true;
    }
    st.honba = o.honba_next;
    st.oya = (st.oya + 1) % n;
    st.kyoku_num += 1;
    if st.kyoku_num == n {
        st.kyoku_num = 0;
        st.bakaze += 1;
    }
    let last_wind = t.extension_last_wind as u8;
    st.bakaze > last_wind.max(regular_last_wind)
}

/// 終局の精算。
pub fn settle(rules: &Rules, scores: &[i32], kyotaku: u32, chips_total: Vec<i32>) -> GameEnd {
    let n = scores.len();
    let mut scores = scores.to_vec();
    if rules.table.leftover_kyotaku == LeftoverKyotaku::Top {
        let top = top_seat(&scores);
        scores[top] += kyotaku as i32 * rules.points.riichi_deposit;
    }
    let ranks = ranks(&scores);
    let oka = (rules.points.returning - rules.points.starting) * n as i32;
    let bonus_of_rank = |r: u8| rules.points.uma[usize::from(r - 1)] + if r == 1 { oka } else { 0 };
    let mut settlement: Vec<i32> = (0..n)
        .map(|s| scores[s] - rules.points.returning + bonus_of_rank(ranks[s]))
        .collect();
    if rules.table.tie_break == TieBreak::Split {
        let mut seen = vec![false; n];
        for s in 0..n {
            if seen[s] {
                continue;
            }
            let group: Vec<usize> = (0..n).filter(|&t| scores[t] == scores[s]).collect();
            for &g in &group {
                seen[g] = true;
            }
            if group.len() < 2 {
                continue;
            }
            let total: i32 = group.iter().map(|&g| bonus_of_rank(ranks[g])).sum();
            let m = group.len() as i32;
            let (q, r) = (total.div_euclid(m), total.rem_euclid(m));
            for (i, &g) in group.iter().enumerate() {
                let share = q + i32::from((i as i32) < r);
                settlement[g] = scores[g] - rules.points.returning + share;
            }
        }
    }
    let tobi_rule = if rules.table.length == GameLength::Single {
        rules.table.tobi_single_kyoku
    } else {
        rules.table.tobi
    };
    GameEnd {
        tobi: busted(tobi_rule, &scores),
        scores,
        ranks,
        settlement,
        chips_total,
    }
}

/// 仮の局の結果（③ の注釈の「半荘の最後の着順の予測」、2026-12-10、オーナーの判断 案 A）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KyokuResult {
    /// 和了（`oya_won`：和了した人に親がいる）
    Hora { oya_won: bool },
    /// 荒牌流局（流し満貫を含む）
    Exhaustive { oya_tenpai: bool },
}

/// 局の後：次の局の始まりの状態か、半荘の終わり
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AfterKyoku {
    Next(TableState),
    End(GameEnd),
}

/// 局の始まりの状態 `start` と仮の局の結果（局の後の持ち点 `scores_after`・次の局の供託 `kyotaku_next`・和了か流局か）から、
/// 次の局の始まりの状態か半荘の終わりを返す。局の進行（`Game` の局の後始末）と同じ `progress`・`settle` を使う（ルールを Python に書かない）。
/// 途中流局は扱わない。祝儀は 0 とする
pub fn after_kyoku(
    rules: &Rules,
    start: &TableState,
    scores_after: &[i32],
    kyotaku_next: u32,
    result: KyokuResult,
) -> AfterKyoku {
    let n = scores_after.len();
    let (renchan, honba_next, hora, oya_tenpai) = match result {
        KyokuResult::Hora { oya_won } => {
            let (r, h) = hora_continuation(oya_won, start.honba);
            (r, h, true, false)
        }
        KyokuResult::Exhaustive { oya_tenpai } => {
            let (r, h) = exhaustive_continuation(rules, oya_tenpai, start.honba);
            (r, h, false, oya_tenpai)
        }
    };
    let o = KyokuOutcome {
        hora,
        renchan,
        honba_next,
        kyotaku_next,
        scores: scores_after.to_vec(),
        chip_deltas: vec![0; n],
        oya_tenpai,
    };
    let mut st = start.clone();
    if progress(rules, &mut st, &o) {
        AfterKyoku::End(settle(rules, &st.scores, st.kyotaku, vec![0; n]))
    } else {
        AfterKyoku::Next(st)
    }
}

#[derive(Debug, Clone)]
pub struct Game {
    rules: Arc<Rules>,
    walls: WallSource,
    spec: WallSpec,
    kyoku_idx: u64,
    state: TableState,
    chips_total: Vec<i32>,
    current: Kyoku,
    finished: Vec<Vec<Event>>,
    end: Option<GameEnd>,
    /// 直前の `step`（と `new`）の間に終わって次の局に入れ替わった局（局の終わりの状態。③ の局ごとの答え・報酬に使う。2026-12-10）。
    /// 終局した局は入らない（`current_kyoku` が最後の局のまま）
    recent: Vec<Kyoku>,
}

impl Game {
    pub fn new(rules: Rules, walls: WallSource) -> Self {
        let state = TableState::start(&rules);
        Self::begin(rules, walls, state)
    }

    /// 局の始まりの状態 `start` から始める（FEVER_RULES_PLAN §22、CURRICULUM_V2 §2・§3）。`start` が [`TableState::check`] に
    /// 合わなければ `Err(理由)` で、卓を作らない。後はふつうの半荘と同じ進み方で、`kyoku_idx`（種から作る山の番号）は 0 から。
    /// 祝儀の累計は 0 から。席 0 が起家（同点の順位）のまま
    pub fn from_state(rules: Rules, walls: WallSource, start: TableState) -> Result<Self, String> {
        start.check(&rules)?;
        Ok(Self::begin(rules, walls, start))
    }

    /// 今の `new` の中身（`new` からは `check` を通さない）
    fn begin(rules: Rules, walls: WallSource, state: TableState) -> Self {
        let n = rules.table.num_players;
        let spec = WallSpec::of(&rules);
        let rules = Arc::new(rules);
        let current = Kyoku::new(
            rules.clone(),
            Self::setup(&state, Self::wall_for(&walls, &spec, 0)),
        );
        let mut g = Game {
            rules,
            walls,
            spec,
            kyoku_idx: 0,
            state,
            chips_total: vec![0; usize::from(n)],
            current,
            finished: Vec::new(),
            end: None,
            recent: Vec::new(),
        };
        g.settle_done_kyoku();
        g
    }

    fn setup(st: &TableState, wall: Wall) -> KyokuSetup {
        KyokuSetup {
            bakaze: st.bakaze,
            kyoku: st.kyoku_num,
            honba: st.honba,
            kyotaku: st.kyotaku,
            oya: st.oya,
            scores: st.scores.clone(),
            wall,
        }
    }

    fn wall_for(src: &WallSource, spec: &WallSpec, kyoku_idx: u64) -> Wall {
        match src {
            WallSource::Seed(seed) => generate_wall(spec, *seed, kyoku_idx),
            WallSource::Manual(walls) => walls
                .get(kyoku_idx as usize)
                .cloned()
                .unwrap_or_else(|| panic!("no manual wall for kyoku {kyoku_idx}")),
        }
    }

    pub fn rules(&self) -> &Rules {
        &self.rules
    }

    pub fn wall_source(&self) -> &WallSource {
        &self.walls
    }

    pub fn state(&self) -> &TableState {
        &self.state
    }

    pub fn decisions(&self) -> &[Decision] {
        if self.end.is_some() {
            &[]
        } else {
            self.current.decisions()
        }
    }

    pub fn is_over(&self) -> bool {
        self.end.is_some()
    }

    pub fn end(&self) -> Option<&GameEnd> {
        self.end.as_ref()
    }

    /// 局ごとのイベント（`kyoku_idx` の順。進行中の局を含む）
    pub fn kyokus(&self) -> impl Iterator<Item = &[Event]> {
        self.finished
            .iter()
            .map(Vec::as_slice)
            .chain((self.end.is_none()).then(|| self.current.events()))
    }

    /// 直前の `step` の間に終わって次の局に入れ替わった局（終わった順）。終局した最後の局は入らない（[`Self::current_kyoku`]）
    pub fn recently_finished(&self) -> &[Kyoku] {
        &self.recent
    }

    /// 進行中の局（終局後は最後の局）
    pub fn current_kyoku(&self) -> &Kyoku {
        &self.current
    }

    /// 今の局のまだ誰も見ていない牌を並べ替える（`Kyoku::reshuffle_unseen`。D-099 の枝分かれ）
    pub fn reshuffle_unseen(&mut self, seed: u64) {
        self.current.reshuffle_unseen(seed);
    }

    pub fn step(&mut self, actions: &[(u8, Action)]) -> Result<(), EngineError> {
        if self.end.is_some() {
            return Err(EngineError("game is over".into()));
        }
        self.recent.clear();
        self.current.step(actions)?;
        self.settle_done_kyoku();
        Ok(())
    }

    /// スピードアップモードの受け付け（[`Kyoku::submit`]）。`kyoku` は申し出の局の番号（`kyoku_idx`。窓の番号は局ごとに 0 から
    /// なので、前の局への遅れた申し出を今の局の窓と取り違えない）。局が終わったら次の局へ進む
    pub fn submit(&mut self, kyoku: u64, s: Submit) -> Result<(), Rejected> {
        if self.end.is_some() || kyoku != self.kyoku_idx {
            return Err(if kyoku < self.kyoku_idx || self.end.is_some() {
                Rejected::Late
            } else {
                Rejected::NotAChoice
            });
        }
        self.recent.clear();
        self.current.submit(s)?;
        self.settle_done_kyoku();
        Ok(())
    }

    /// 今の局の番号（`kyoku_idx`。スピードアップモードの申し出に付ける）
    pub fn kyoku_idx(&self) -> u64 {
        self.kyoku_idx
    }

    /// 局が終わっていれば、次の局を始めるか終局する（判断ポイントのある局まで）。
    fn settle_done_kyoku(&mut self) {
        while self.current.is_done() && self.end.is_none() {
            let o = self
                .current
                .outcome()
                .expect("done kyoku has outcome")
                .clone();
            for (c, d) in self.chips_total.iter_mut().zip(&o.chip_deltas) {
                *c += d;
            }
            let over = progress(&self.rules, &mut self.state, &o);
            self.finished.push(self.current.events().to_vec());
            if over {
                self.end = Some(settle(
                    &self.rules,
                    &self.state.scores,
                    self.state.kyotaku,
                    self.chips_total.clone(),
                ));
                return;
            }
            self.kyoku_idx += 1;
            let wall = Self::wall_for(&self.walls, &self.spec, self.kyoku_idx);
            let prev = std::mem::replace(
                &mut self.current,
                Kyoku::new(self.rules.clone(), Self::setup(&self.state, wall)),
            );
            self.recent.push(prev);
        }
    }
}
