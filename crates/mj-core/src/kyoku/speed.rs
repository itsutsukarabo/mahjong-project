//! スピードアップモード（`speed.enabled` の卓だけ。2027-01-02、オーナーの答え Q-フィーバー-31）。
//!
//! 今の卓は [`Kyoku::step`] で「判断ポイントの全員の答え」を 1 回で受け取る。この卓は、局を進める側が受け付けた順に
//! 1 つずつ [`Kyoku::submit`] で渡す。エンジンは時刻を持たない（打牌から次のツモまでの `speed.draw_delay_ms`・持ち時間は
//! 局を進める側が数え、[`Submit::DrawOpen`]・[`Submit::Timeout`] で知らせる）。同じ受け付けの列からは同じ局になる。
//!
//! - 並べて進める打牌（通っても何も起きない打牌）：次の人 Y は、`DrawOpen` を受け、Y が打牌への答えを決め、ほかの人の
//!   ロン・鳴きがいったん受け付けられていなければ、ほかの人の答えを待たずにツモる。Y の最初の手番の行動で窓が閉じ、
//!   答えていない人は見送り（ロンできた人は今の見送りと同じ振聴。立直の人は局の終わりまで）。
//! - ロン・鳴き（ポン・大明槓・チー）は、上の順の申し出ができる人がまだ決めていなければ「いったん受け付け」、その間 Y の手番を
//!   待たせる（[`Rejected::Held`]）。鳴きが通ったら、Y の次のツモの牌（もうツモっていればその牌、まだなら山の次の牌）を
//!   予告牌にする（1 人 1 枚まで。[`Event::Yokoku`]）。予告牌は Y の次の通常のツモで引く。
//! - 今と同じ順の打牌（立直の宣言牌・後めくりのカンドラが残る打牌・通ると途中流局になる打牌・河底の打牌）は、全員が決めてから
//!   進む。Y のツモはどの打牌でも `DrawOpen` の後。
//! - 自動で決まる手番（選択肢が 1 つ）は、Y がツモっていても、前の打牌の窓が閉じてから当てる。
//! - 加槓・暗槓・北抜きへの応答と手番は、今と同じ（全員の答えがそろったら進む）。

use super::*;

/// 局を進める側が受け付けた物（受け付けた順に 1 つずつ [`Kyoku::submit`] に渡す）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Submit {
    /// 席の行動。`window` はその判断ポイントの窓の番号（[`SpeedDecision::window`]）
    Act {
        seat: u8,
        window: u32,
        action: Action,
    },
    /// 打牌から `speed.draw_delay_ms` たった（`window` はその打牌の窓の番号。[`Kyoku::draw_open_window`]）
    DrawOpen { window: u32 },
    /// 席の持ち時間が切れた（その判断ポイントを、見送りがあれば見送り、なければ選択肢の先頭で決める）
    Timeout { seat: u8, window: u32 },
}

/// [`Kyoku::submit`] が断った理由
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rejected {
    /// 窓がもう閉じた（遅れた申し出。ロンだったなら、窓を閉じた時に見逃しの振聴になっている）
    Late,
    /// 選択肢にない・その席にその窓の判断ポイントがない・もう答えた
    NotAChoice,
    /// いったん受け付けたロン・鳴きがあるので、次の人の手番はまだ受け付けない（局を進める側は「待ち」として知らせる）
    Held,
    /// スピードアップモードの卓でない（今の卓は [`Kyoku::step`]）
    NotSpeed,
}

/// スピードアップモードの判断ポイント（窓の番号つき。同じ時に何人分も開く）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpeedDecision {
    pub seat: u8,
    /// この判断ポイントを開いたイベントの番号（局の中の番号）。申し出はこの番号を付けて渡す
    pub window: u32,
    pub choices: Vec<Action>,
}

/// 局の中のスピードアップモードの状態（今の卓ではいつも空）
#[derive(Debug, Clone, Default)]
pub(super) struct State {
    /// 開いている打牌の窓
    win: Option<Box<Win>>,
    /// 窓のない判断ポイント（手番・加槓などへの応答）で受け付けた答え。全員そろったら [`Kyoku::step`] に渡す
    answers: Vec<(u8, Action)>,
}

impl State {
    pub(super) fn in_window(&self) -> bool {
        self.win.is_some()
    }
}

/// 打牌の窓
#[derive(Debug, Clone)]
struct Win {
    actor: u8,
    tile: Tile,
    riichi_pending: bool,
    houtei: bool,
    /// 並べて進める打牌か（そうでなければ今と同じ順）
    parallel: bool,
    /// 窓の番号（打牌のイベントの番号）
    window: u32,
    /// 打牌への応答の選択肢（席の昇順。1 つだけの席も）
    opts: Vec<(u8, Vec<Action>)>,
    /// 席ごとの答え（選択肢が 1 つの席は初めから決まっている）
    ans: Vec<Option<Action>>,
    draw_open: bool,
    /// Y がもうツモった：その手番の窓の番号と選択肢
    turn: Option<(u32, Vec<Action>)>,
}

impl Win {
    fn answered(&self, s: u8) -> Option<Action> {
        self.ans[usize::from(s)]
    }

    fn undecided(&self) -> impl Iterator<Item = &(u8, Vec<Action>)> {
        self.opts
            .iter()
            .filter(|(s, _)| self.ans[usize::from(*s)].is_none())
    }

    /// いったん受け付けたロン・鳴きがある（Y の手番を待たせる）
    fn held(&self) -> bool {
        self.ans.iter().any(|a| {
            matches!(
                a,
                Some(Action::Ron | Action::Pon(..) | Action::Chi(..) | Action::Daiminkan)
            )
        })
    }

    /// 答え（答えていない席は見送り）
    fn answers(&self) -> Vec<(u8, Action)> {
        self.opts
            .iter()
            .map(|(s, c)| (*s, self.answered(*s).unwrap_or_else(|| pass_of(c))))
            .collect()
    }
}

/// 見送り（なければ選択肢の先頭）
fn pass_of(c: &[Action]) -> Action {
    if c.contains(&Action::Pass) {
        Action::Pass
    } else {
        c[0]
    }
}

/// 持ち時間切れの手番の行動：ツモ切り、なければ選択肢の先頭
fn timeout_turn(c: &[Action]) -> Action {
    c.iter()
        .copied()
        .find(|a| {
            matches!(
                a,
                Action::Dahai {
                    tsumogiri: true,
                    ..
                }
            )
        })
        .unwrap_or(c[0])
}

impl Kyoku {
    /// スピードアップモードの受け付け（`speed.enabled` の卓だけ）。局を進める側が受け付けた順に 1 つずつ渡す
    pub fn submit(&mut self, s: Submit) -> Result<(), Rejected> {
        if !self.rules.speed.enabled {
            return Err(Rejected::NotSpeed);
        }
        if matches!(self.phase, Phase::Done) {
            return Err(Rejected::Late);
        }
        if self.spd.win.is_some() {
            return self.submit_window(s);
        }
        let now = self.last_event();
        let (seat, window, action) = match s {
            // 窓のない時の DrawOpen は、もう閉じた窓の物
            Submit::DrawOpen { .. } => return Err(Rejected::Late),
            Submit::Act {
                seat,
                window,
                action,
            } => (seat, window, Some(action)),
            Submit::Timeout { seat, window } => (seat, window, None),
        };
        if window < now {
            return Err(Rejected::Late);
        }
        if window > now || self.spd.answers.iter().any(|(t, _)| *t == seat) {
            return Err(Rejected::NotAChoice);
        }
        let Some(d) = self.decisions.iter().find(|d| d.seat == seat) else {
            return Err(Rejected::NotAChoice);
        };
        let a = match action {
            Some(a) => a,
            None => match self.phase {
                Phase::Turn { .. } => timeout_turn(&d.choices),
                _ => pass_of(&d.choices),
            },
        };
        if !self.choice_ok(d, a) {
            return Err(Rejected::NotAChoice);
        }
        self.spd.answers.push((seat, a));
        if self.spd.answers.len() == self.decisions.len() {
            let answers = std::mem::take(&mut self.spd.answers);
            self.step(&answers).expect("answers are checked");
        }
        Ok(())
    }

    /// スピードアップモードの今の判断ポイント（窓の番号つき）。答えた席の物は出ない
    pub fn speed_decisions(&self) -> Vec<SpeedDecision> {
        match self.spd.win.as_deref() {
            Some(w) => {
                let mut out: Vec<SpeedDecision> = w
                    .undecided()
                    .filter(|(_, c)| c.len() >= 2)
                    .map(|(s, c)| SpeedDecision {
                        seat: *s,
                        window: w.window,
                        choices: c.clone(),
                    })
                    .collect();
                if let Some((tw, c)) = &w.turn
                    && c.len() >= 2
                    && !w.held()
                {
                    out.push(SpeedDecision {
                        seat: self.next_seat(w.actor),
                        window: *tw,
                        choices: c.clone(),
                    });
                }
                out.sort_by_key(|d| d.seat);
                out
            }
            None => {
                let now = self.last_event();
                self.decisions
                    .iter()
                    .filter(|d| !self.spd.answers.iter().any(|(t, _)| *t == d.seat))
                    .map(|d| SpeedDecision {
                        seat: d.seat,
                        window: now,
                        choices: d.choices.clone(),
                    })
                    .collect()
            }
        }
    }

    /// `DrawOpen` を待っている打牌の窓の番号（次の人がまだツモっていない打牌の窓。なければ None）。
    /// 局を進める側は、この打牌が画面に見えてから `speed.draw_delay_ms` たったら [`Submit::DrawOpen`] を渡す
    pub fn draw_open_window(&self) -> Option<u32> {
        self.spd
            .win
            .as_deref()
            .filter(|w| !w.draw_open && w.turn.is_none())
            .map(|w| w.window)
    }

    /// 開いている打牌の窓の番号（打牌のイベントの番号。Y がもうツモっていても、窓が閉じるまで）。窓がなければ None
    pub fn speed_window(&self) -> Option<u32> {
        self.spd.win.as_deref().map(|w| w.window)
    }

    /// 次の人の手番を待たせているか（いったん受け付けたロン・鳴きがある。[`Rejected::Held`]）
    pub fn turn_held(&self) -> bool {
        self.spd.win.as_deref().is_some_and(Win::held)
    }

    /// 席の予告牌（全情報。本人以外へは「あること」だけを送る：原則 4）
    pub fn yokoku(&self, seat: u8) -> Option<Tile> {
        self.players[usize::from(seat)].yokoku
    }

    /// 並べて進める打牌か（打った人 `actor`。立直の宣言牌・河底の打牌・後めくりのカンドラが残る打牌・通ると途中流局になる打牌は違う）
    pub(super) fn speed_parallel(&self, actor: u8, riichi_pending: bool, houtei: bool) -> bool {
        let _ = actor;
        !riichi_pending && !houtei && self.pending_dora == 0 && !self.aborts_on_pass()
    }

    /// 打牌が通ると途中流局になるか（[`Kyoku::discard_passed`] の途中流局と同じ条件。立直の宣言牌は別に見る）
    fn aborts_on_pass(&self) -> bool {
        let n = self.n;
        (self.rules.draws.all_riichi && self.players.iter().all(|p| p.riichi_accepted))
            || (self.rules.draws.same_wind_discards
                && self.uninterrupted
                && self.discard_total == usize::from(n)
                && self.first_winds.len() == usize::from(n)
                && (27..31).contains(&self.first_winds[0].index())
                && self.first_winds.iter().all(|k| *k == self.first_winds[0]))
            || (self.suukaikan_pending && self.rules.draws.suukaikan)
    }

    /// 席 `caller` が打牌 (打った人 `actor`) を鳴くと、次の人に予告牌を山から取り置くか（並べて進める打牌で、次の人が予告牌を持たない時）。
    /// 大明槓の選択肢は、取り置いた後の山の残りで見る（Q-速-4 の 2 の答え a）
    pub(super) fn speed_reserves(&self, actor: u8, caller: u8, parallel: bool) -> bool {
        let y = self.next_seat(actor);
        parallel && caller != y && self.players[usize::from(y)].yokoku.is_none() && self.live() > 0
    }

    fn last_event(&self) -> u32 {
        (self.events.len() - 1) as u32
    }

    /// 判断ポイント `d` の選択肢か（人の北抜きの形も。[`Kyoku::step`] と同じ確かめ）
    fn choice_ok(&self, d: &Decision, a: Action) -> bool {
        match a {
            a if d.choices.contains(&a) => true,
            Action::KitaFrom { tsumogiri } => {
                d.choices.contains(&Action::Kita) && self.kita_choice_ok(d.seat, tsumogiri)
            }
            Action::KitaTileFrom { kind, tsumogiri } => {
                d.choices.contains(&Action::KitaTile(kind))
                    && self.nuki_choice_ok(d.seat, kind, tsumogiri)
            }
            Action::KitaPaiFrom { tile, tsumogiri } => {
                self.nuki_pai_choice_ok(d.seat, tile, tsumogiri)
            }
            _ => false,
        }
    }

    // ------------------------------------------------------------ 打牌の窓

    /// 打牌の後（`advance` から）：窓を開く
    pub(super) fn speed_open(&mut self) {
        let Phase::Respond {
            actor,
            tile,
            riichi_pending,
            houtei,
            ..
        } = self.phase
        else {
            unreachable!("speed_open is for a discard");
        };
        self.options = self.compute_options();
        let parallel = self.speed_parallel(actor, riichi_pending, houtei);
        let mut ans = vec![None; usize::from(self.n)];
        for (s, c) in &self.options {
            if c.len() == 1 {
                ans[usize::from(*s)] = Some(c[0]);
            }
        }
        self.spd.win = Some(Box::new(Win {
            actor,
            tile,
            riichi_pending,
            houtei,
            parallel,
            window: self.last_event(),
            opts: self.options.clone(),
            ans,
            draw_open: false,
            turn: None,
        }));
        self.speed_progress();
    }

    fn submit_window(&mut self, s: Submit) -> Result<(), Rejected> {
        let w = self.spd.win.as_deref().expect("window");
        let y = self.next_seat(w.actor);
        let turn_window = w.turn.as_ref().map(|(tw, _)| *tw);
        let (seat, window, action) = match s {
            Submit::DrawOpen { window } => {
                if window != w.window {
                    return Err(if window < w.window {
                        Rejected::Late
                    } else {
                        Rejected::NotAChoice
                    });
                }
                if !w.draw_open {
                    self.spd.win.as_mut().expect("window").draw_open = true;
                    self.speed_progress();
                }
                return Ok(());
            }
            Submit::Act {
                seat,
                window,
                action,
            } => (seat, window, Some(action)),
            Submit::Timeout { seat, window } => (seat, window, None),
        };
        if window == w.window {
            // 打牌への応答
            let Some((_, c)) = w.opts.iter().find(|(t, c)| *t == seat && c.len() >= 2) else {
                return Err(Rejected::NotAChoice);
            };
            if w.answered(seat).is_some() {
                return Err(Rejected::NotAChoice);
            }
            let a = action.unwrap_or_else(|| pass_of(c));
            if !c.contains(&a) {
                return Err(Rejected::NotAChoice);
            }
            self.spd.win.as_mut().expect("window").ans[usize::from(seat)] = Some(a);
            self.speed_progress();
            return Ok(());
        }
        if turn_window == Some(window) && seat == y {
            // Y の手番の最初の行動：窓を閉じる
            if w.held() {
                return Err(Rejected::Held);
            }
            let (_, c) = w.turn.as_ref().expect("turn");
            let a = action.unwrap_or_else(|| timeout_turn(c));
            let d = Decision {
                seat: y,
                choices: c.clone(),
            };
            if c.len() < 2 || !self.choice_ok(&d, a) {
                return Err(Rejected::NotAChoice);
            }
            self.speed_close_after_draw(Some(a));
            return Ok(());
        }
        if window < w.window || turn_window.is_some_and(|tw| window < tw) {
            Err(Rejected::Late)
        } else {
            Err(Rejected::NotAChoice)
        }
    }

    /// 受け付けの後に、窓を閉じられるか・Y がツモれるかを見る
    fn speed_progress(&mut self) {
        let w = self.spd.win.as_deref().expect("window");
        let n = self.n;
        let actor = w.actor;
        let y = self.next_seat(actor);
        // ロン：ロンできる人が全員決めたら和了
        let any_ron = w.ans.contains(&Some(Action::Ron));
        let ron_wait = w.undecided().any(|(_, c)| c.contains(&Action::Ron));
        if any_ron {
            if !ron_wait {
                self.speed_close();
            } else {
                self.speed_set_decisions();
            }
            return;
        }
        // 鳴き：上の順の申し出ができる人が全員決めたら通る（それまでは、いったん受け付け）
        let answered: Vec<(u8, Action)> = w
            .opts
            .iter()
            .filter_map(|(s, _)| w.answered(*s).map(|a| (*s, a)))
            .collect();
        if let Some((cs, ca)) = self.call_of(actor, &answered) {
            let chi = matches!(ca, Action::Chi(..));
            let order = |s: u8| (s + n - actor) % n;
            let blocked = w.undecided().any(|(s, c)| {
                c.iter().any(|a| match a {
                    Action::Ron => true,
                    Action::Pon(..) | Action::Daiminkan => chi || order(*s) < order(cs),
                    _ => false,
                })
            });
            if blocked {
                self.speed_set_decisions();
            } else {
                self.speed_close();
            }
            return;
        }
        if w.undecided().next().is_none() {
            // 全員が見送った
            if w.turn.is_some() {
                self.speed_close_after_draw(None);
            } else if w.draw_open {
                self.speed_close();
            } else {
                self.speed_set_decisions();
            }
            return;
        }
        let y_ready = w
            .opts
            .iter()
            .all(|(s, _)| *s != y || w.answered(*s).is_some());
        if w.parallel && w.draw_open && y_ready && w.turn.is_none() {
            self.speed_early_draw();
        }
        self.speed_set_decisions();
    }

    /// 今の判断ポイント（[`Kyoku::decisions`]）を窓から作る
    fn speed_set_decisions(&mut self) {
        let w = self.spd.win.as_deref().expect("window");
        let mut ds: Vec<Decision> = w
            .undecided()
            .filter(|(_, c)| c.len() >= 2)
            .map(|(s, c)| Decision {
                seat: *s,
                choices: c.clone(),
            })
            .collect();
        if let Some((_, c)) = &w.turn
            && c.len() >= 2
            && !w.held()
        {
            ds.push(Decision {
                seat: self.next_seat(w.actor),
                choices: c.clone(),
            });
        }
        ds.sort_by_key(|d| d.seat);
        self.decisions = ds;
    }

    /// Y が、ほかの人の答えを待たずにツモる（並べて進める打牌）
    fn speed_early_draw(&mut self) {
        let w = self.spd.win.as_deref().expect("window");
        let (actor, tile) = (w.actor, w.tile);
        let y = self.next_seat(actor);
        // Y が見送った振聴を先に当てる（Y のツモの選択肢〔フリテンアガリ禁止〕に効く）。窓を閉じる時にもう一度当てても同じ
        let others: Vec<u8> = (0..self.n).filter(|&s| s != y).collect();
        self.pass_furiten(RespondKind::Discard, actor, tile, &others);
        self.draw(y, false, false);
        let c = self
            .compute_options()
            .into_iter()
            .next()
            .map(|(_, c)| c)
            .expect("turn options");
        let tw = self.last_event();
        self.spd.win.as_mut().expect("window").turn = Some((tw, c));
    }

    /// 窓を閉じて、今と同じく打牌への応答を決める（ロン・鳴き・見送り）。Y がもうツモっていて鳴きが通るなら、その牌は予告牌へ
    fn speed_close(&mut self) {
        let w = *self.spd.win.take().expect("window");
        let y = self.next_seat(w.actor);
        let answers = w.answers();
        self.options = w.opts.clone();
        let rons = self.rons_of(w.actor, &answers);
        let call = if rons.is_empty() {
            self.call_of(w.actor, &answers)
        } else {
            None
        };
        let mut mark: Option<(Tile, bool)> = None;
        if let Some((cs, _)) = call
            && w.parallel
            && cs != y
        {
            if w.turn.is_some() {
                // Y がもうツモった牌を、手から予告牌へ（Y の予告牌は、ツモで使ったので空）
                let t = self.drawn.take().expect("Y drew");
                let p = &mut self.players[usize::from(y)];
                p.remove(t);
                debug_assert!(p.yokoku.is_none());
                p.yokoku = Some(t);
                mark = Some((t, true));
            } else if self.speed_reserves(w.actor, cs, true) {
                // 山の次の牌を取り置く（大明槓の嶺上・カンドラの列より先に）
                let t = self.pile[self.front];
                self.front += 1;
                self.players[usize::from(y)].yokoku = Some(t);
                mark = Some((t, false));
            }
        }
        debug_assert!(
            w.turn.is_none() || call.is_some() || !rons.is_empty(),
            "a window Y drew in closes by a call or a ron here"
        );
        self.decisions.clear();
        let before = self.events.len();
        self.resolve_respond(
            RespondKind::Discard,
            w.actor,
            w.tile,
            w.riichi_pending,
            w.houtei,
            &answers,
        );
        if let Some((t, seen)) = mark {
            // 鳴きの行の直後（設計 §7.1）
            self.events.insert(
                before + 1,
                Event::Yokoku {
                    actor: y,
                    pai: t,
                    seen,
                },
            );
        }
        self.advance();
    }

    /// Y がもうツモった窓を、ロン・鳴きなしで閉じる（ほかの人は見送り）。`turn` は Y の手番の最初の行動（全員が見送っただけなら None）
    fn speed_close_after_draw(&mut self, turn: Option<Action>) {
        let w = *self.spd.win.take().expect("window");
        let y = self.next_seat(w.actor);
        self.options = w.opts.clone();
        self.pass_furiten(RespondKind::Discard, w.actor, w.tile, &[]);
        let ended = self.discard_passed(w.actor, w.riichi_pending);
        debug_assert!(!ended, "a parallel discard does not end the kyoku");
        self.decisions.clear();
        if let Some(a) = turn {
            self.apply(vec![(y, a)]);
        }
        self.advance();
    }
}
