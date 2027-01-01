//! ルールベースのボット（Q-007）。評価の基準点と、差分テスト・性能計測の対局の生成に使う。
//!
//! 判断の材料は**その席が見てよい情報だけ**（自分の手牌、全員の河・副露・北抜き・立直、ドラ表示牌）。
//! 局のイベント列から公開の情報を取り出し、他家の手牌・ツモ・牌山は読まない（[`PublicView`]）。
//! 乱数を使わないので、同じ局面なら同じ行動を選ぶ（決定論）。
//!
//! 打ち方（[`RuleBot::choose`]）：
//! 1. 和了（ツモ・ロン）は必ず選ぶ
//! 2. 押し引き：自分以外に立直者がいて、自分が聴牌でなければ「降り」：立直者に最も安全な牌を切る
//!    （現物・立直後の通過牌 → 3枚見えた字牌 → 2枚見えた字牌・筋の么九牌 → 筋 → 么九牌 → その他）
//! 3. 打牌：切った後のシャンテン数が最小、次に受け入れ（見えていない枚数で数える）が最大、
//!    次に孤立した字牌・么九牌を先に切る
//! 4. 立直：聴牌で、待ちの牌が1枚以上見えずに残っていて、門前なら立直する
//! 5. 鳴き：役牌（三元牌・場風・自風）の対子だけポンする。大明槓・チーはしない。
//!    暗槓・加槓はシャンテン数が悪くならなければする（降りているときはしない）。抜きドラ（北、フィーバーの 1m・フィ萬・バ萬）は必ず抜く
//! 6. 九種九牌：シャンテン数が3以上なら流局にする
//! 7. ノーテン宣言はしない（聴牌のまま）
//! 8. フィーバーのあるルールでは、3・4・5 で発動を狙う（[`fever`]）。ほかのルールの打ち方は変わらない

pub mod explore;
pub mod fever;
pub mod stats;

use crate::fever::FeverPlay;
use mj_core::action::Action;
use mj_core::agari;
use mj_core::event::Event;
use mj_core::kyoku::{Decision, Kyoku};
use mj_core::rules::Rules;
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{KindCounts, NUM_KINDS, TileKind};

const EAST: usize = 27;
const NORTH: usize = 30;
const HAKU: usize = 31;

/// その席から見える公開の情報。
#[derive(Debug, Clone)]
pub struct PublicView {
    pub seat: u8,
    pub n: u8,
    pub oya: u8,
    pub bakaze: usize,
    /// 席ごとの河（種類）
    pub discards: Vec<Vec<usize>>,
    /// 立直した席と、立直の宣言牌の河での位置
    pub riichi_at: Vec<Option<usize>>,
    /// 立直者ごとの、立直の後に誰かが切った牌（通過牌）
    pub passed_after_riichi: Vec<[bool; NUM_KINDS]>,
    /// 見えている枚数（自分の手牌・全員の河・副露・北抜き・ドラ表示牌）
    pub visible: [u8; NUM_KINDS],
    /// 自分が抜いた牌の枚数
    pub my_nuki: KindCounts,
}

impl PublicView {
    /// 局のイベント列から作る。自分以外の `tsumo` の牌と、`kyoku_start` の他家の配牌・牌山は読まない。
    pub fn new(k: &Kyoku, seat: u8) -> Self {
        let n = k.rules().table.num_players;
        let mut v = PublicView {
            seat,
            n,
            oya: 0,
            bakaze: EAST,
            discards: vec![Vec::new(); usize::from(n)],
            riichi_at: vec![None; usize::from(n)],
            passed_after_riichi: vec![[false; NUM_KINDS]; usize::from(n)],
            visible: k.concealed_counts(seat),
            my_nuki: [0; NUM_KINDS],
        };
        let mut pending_reach: Option<u8> = None;
        for e in k.events() {
            match e {
                Event::KyokuStart(s) => {
                    v.oya = s.oya;
                    v.bakaze = s.bakaze.kind().index();
                    v.visible[s.dora_indicator.kind().index()] += 1;
                }
                Event::Reach { actor, .. } => pending_reach = Some(*actor),
                Event::Dahai { actor, pai, .. } => {
                    let k = pai.kind().index();
                    let a = usize::from(*actor);
                    if pending_reach == Some(*actor) {
                        v.riichi_at[a] = Some(v.discards[a].len());
                        pending_reach = None;
                    }
                    v.discards[a].push(k);
                    for (r, passed) in v.riichi_at.iter().zip(v.passed_after_riichi.iter_mut()) {
                        if r.is_some() {
                            passed[k] = true;
                        }
                    }
                    v.visible[k] += 1;
                }
                // 鳴いた牌は河から消えるが、見えている枚数には副露として数える（下の副露の加算で
                // 鳴かれた牌を数えるので、ここでは河の分を1枚戻す）
                Event::Pon { pai, .. } | Event::Chi { pai, .. } | Event::Daiminkan { pai, .. } => {
                    v.visible[pai.kind().index()] -= 1;
                }
                // 抜いた北は手牌から消えるので、自分の分も数える
                Event::Kita { actor, pai, .. } => {
                    v.visible[pai.kind().index()] += 1;
                    if *actor == seat {
                        v.my_nuki[pai.kind().index()] += 1;
                    }
                }
                Event::Dora { dora_indicator } => v.visible[dora_indicator.kind().index()] += 1,
                _ => {}
            }
        }
        // 副露（暗槓を含む）は全員分。自分の副露も手牌（concealed）には含まれない
        for s in 0..n {
            for m in k.melds(s) {
                for t in &m.tiles {
                    v.visible[t.kind().index()] += 1;
                }
            }
        }
        for x in v.visible.iter_mut() {
            *x = (*x).min(4);
        }
        v
    }

    /// 見えていない枚数
    pub fn remaining(&self, k: usize) -> u8 {
        4 - self.visible[k]
    }

    fn seat_wind(&self) -> usize {
        EAST + usize::from((self.seat + self.n - self.oya) % self.n)
    }

    fn is_yakuhai(&self, k: usize) -> bool {
        k >= HAKU || k == self.bakaze || k == self.seat_wind()
    }

    /// 自分以外の立直者
    fn riichi_opponents(&self) -> Vec<usize> {
        (0..usize::from(self.n))
            .filter(|&s| s != usize::from(self.seat) && self.riichi_at[s].is_some())
            .collect()
    }

    /// 牌の種類 `k` の、立直者 `r` に対する危険度（0 が安全）。
    fn danger(&self, r: usize, k: usize) -> u8 {
        if self.discards[r].contains(&k) || self.passed_after_riichi[r][k] {
            return 0;
        }
        let kind = TileKind::new(k as u8).expect("kind");
        if kind.is_honor() {
            return match self.visible[k] {
                3.. => 1,
                2 => 2,
                _ => 4,
            };
        }
        let num = kind.num().expect("number");
        let suji = |d: i8| {
            let m = num as i8 + d;
            (1..=9).contains(&m) && self.discards[r].contains(&((k as i8 + d) as usize))
        };
        // 筋：1・9 は 4・6、2〜8 は両側（片方だけなら半分の筋）
        let both = match num {
            1..=3 => suji(3),
            7..=9 => suji(-3),
            _ => suji(3) && suji(-3),
        };
        let terminal = num == 1 || num == 9;
        match (both, terminal) {
            (true, true) => 2,
            (true, false) => 3,
            (false, true) => 4,
            (false, false) => 5,
        }
    }
}

/// 打ち手：その場の判断ポイント（席ごと）にまとめて行動を返す。差分テスト・計測の対局を回す道具が使う
pub trait Player {
    fn act(&mut self, k: &Kyoku, ds: &[Decision]) -> Vec<(u8, Action)>;
}

impl Player for RuleBot {
    fn act(&mut self, k: &Kyoku, ds: &[Decision]) -> Vec<(u8, Action)> {
        ds.iter().map(|d| (d.seat, self.choose(k, d))).collect()
    }
}

/// ルールベースのボット。
pub struct RuleBot {
    calc: ShantenCalc,
    /// フリテンアガリ禁止の卓（`calls.furiten_tsumo = false`）では、フリテンの立直をしない（Q44、オーナー 2026-12-28）。
    /// 今のプリセットはどれも true なので、打ち方は変わらない
    no_furiten_riichi: bool,
    /// 抜いた牌を捨て牌とみなす（`kita.furiten`。フリテンの数え方をエンジンと同じにする）
    nuki_furiten: bool,
    /// フィーバーの打ち方（発動の条件のあるルールだけ。ほかのルールは `None` で、打ち方は変わらない）
    fever: Option<FeverPlay>,
}

impl RuleBot {
    pub fn new(rules: &Rules) -> Self {
        // 牌の設定 `tiles.set` の卓は、`tiles.manzu` ではなく牌の設定の枚数で数える（`tiles.manzu` は設定の卓では `All` のままなので、
        // ない牌〔天鳳三麻の 2m〜8m など〕をあるとみなしていた。T4 からの不具合、オーナー 2027-01-01 14:35）。
        // 今のプリセットは `tiles.set` が空なので、今と同じ表
        let calc = if rules.tiles.set.is_empty() {
            ShantenCalc::new(rules.tiles.manzu)
        } else {
            ShantenCalc::for_rules(rules)
        };
        Self {
            calc,
            no_furiten_riichi: !rules.calls.furiten_tsumo,
            nuki_furiten: rules.kita.furiten,
            fever: FeverPlay::of(rules),
        }
    }

    /// フィーバーのルールでも、フィーバーを考えない打ち方（強さを比べる相手）
    pub fn without_fever_play(rules: &Rules) -> Self {
        Self {
            fever: None,
            ..Self::new(rules)
        }
    }

    /// 打ち方は同じで、シャンテン数・待ちをルールの和了の形（`agari::Forms`）に合わせて数えるもの。
    /// フィーバーの卓では今の数え方より少し弱い（6 万山で 1 局 −0.071 ± 0.020 点、FEVER_RULES_PLAN §18）ので、ふだんは使わない
    pub fn with_rule_shanten(rules: &Rules) -> Self {
        Self {
            calc: ShantenCalc::for_rules(rules),
            ..Self::new(rules)
        }
    }

    /// フィーバーの打ち方の値を替える（値を測るとき）
    pub fn with_fever_params(rules: &Rules, params: fever::Params) -> Self {
        let mut b = Self::new(rules);
        if let Some(f) = b.fever.as_mut() {
            f.params = params;
        }
        b
    }

    /// 判断ポイント `d` での行動。
    pub fn choose(&self, k: &Kyoku, d: &Decision) -> Action {
        let ch = &d.choices;
        if let Some(a) = ch.iter().find(|a| matches!(a, Action::Tsumo | Action::Ron)) {
            return *a;
        }
        let view = PublicView::new(k, d.seat);
        let hand = k.concealed_counts(d.seat);
        let melds = k.melds(d.seat).len() as u8;
        let has_discard = ch
            .iter()
            .any(|a| matches!(a, Action::Dahai { .. } | Action::Reach { .. }));
        if !has_discard {
            return self.respond(&view, &hand, melds, ch);
        }
        // ツモ後・鳴いた後の判断
        let cur = self.calc.shanten(&hand, melds);
        let opponents = view.riichi_opponents();
        let pushes = self
            .fever
            .as_ref()
            .is_some_and(|f| f.pushes(&view, &hand, k.melds(d.seat), cur));
        let folding = !opponents.is_empty() && cur >= 1 && !pushes;
        if ch.contains(&Action::Kyushu) && cur >= 3 {
            return Action::Kyushu;
        }
        // 抜きドラは必ず抜く（北、フィーバーの 1m・フィ萬・バ萬）
        if let Some(a) = ch
            .iter()
            .find(|a| matches!(a, Action::Kita | Action::KitaTile(_)))
        {
            return *a;
        }
        // 牌の設定の卓（段 2 の T4e、Q29 の答え）：抜ける牌が 2 つ以上なら、効果 4・5 の数の合計が大きい方から。同じなら並び順で先の牌
        // （選択肢は並び順）。今の形の卓には `KitaPai` が出ないので、今の打ち方は変わらない
        if let Some(a) = best_nuki_pai(k.rules(), ch) {
            return a;
        }
        if !folding {
            for a in ch {
                if let Action::Ankan(t) = a {
                    let mut c = hand;
                    c[t.index()] -= 4;
                    if self.calc.shanten(&c, melds + 1) <= cur {
                        return *a;
                    }
                }
                if let Action::Kakan(t) = a
                    && opponents.is_empty()
                {
                    let mut c = hand;
                    c[t.kind().index()] -= 1;
                    if self.calc.shanten(&c, melds) <= cur {
                        return *a;
                    }
                }
            }
        }
        if !folding
            && let Some(f) = &self.fever
            && let Some(a) = f.discard(&self.calc, &view, &hand, k.melds(d.seat), ch)
        {
            return a;
        }
        self.discard(&view, &hand, melds, ch, folding, &opponents)
    }

    fn respond(&self, view: &PublicView, hand: &KindCounts, melds: u8, ch: &[Action]) -> Action {
        let pass = ch
            .iter()
            .copied()
            .find(|a| *a == Action::Pass)
            .unwrap_or(ch[0]);
        if !view.riichi_opponents().is_empty() {
            return pass;
        }
        if let Some(f) = &self.fever
            && melds == 0
            && f.stays_closed(view, hand)
        {
            return pass;
        }
        for a in ch {
            if let Action::Pon(x, _) = a {
                let k = x.kind().index();
                if view.is_yakuhai(k) && k != NORTH {
                    let mut c = *hand;
                    c[k] -= 2;
                    // ポンして1枚切った形が今より悪くならないとき
                    let before = self.calc.shanten(hand, melds);
                    let after = (0..NUM_KINDS)
                        .filter(|&i| c[i] > 0)
                        .map(|i| {
                            let mut d = c;
                            d[i] -= 1;
                            self.calc.shanten(&d, melds + 1)
                        })
                        .min()
                        .unwrap_or(i8::MAX);
                    if after <= before {
                        return *a;
                    }
                }
            }
        }
        pass
    }

    fn discard(
        &self,
        view: &PublicView,
        hand: &KindCounts,
        melds: u8,
        ch: &[Action],
        folding: bool,
        opponents: &[usize],
    ) -> Action {
        // (選択肢, 切る種類, 切った後のシャンテン数)
        let cands: Vec<(Action, usize, i8)> = ch
            .iter()
            .filter_map(|a| match a {
                Action::Dahai { tile, .. } | Action::Reach { tile, .. } => {
                    let k = tile.kind().index();
                    let mut c = *hand;
                    c[k] -= 1;
                    Some((*a, k, self.calc.shanten(&c, melds)))
                }
                _ => None,
            })
            .collect();
        if folding {
            let danger = |k: usize| -> u32 {
                opponents
                    .iter()
                    .map(|&r| u32::from(view.danger(r, k)))
                    .sum()
            };
            return cands
                .iter()
                .filter(|(a, ..)| matches!(a, Action::Dahai { .. }))
                .min_by_key(|(_, k, s)| (danger(*k), *s))
                .map(|(a, ..)| *a)
                .unwrap_or(cands[0].0);
        }
        let best_s = cands.iter().map(|c| c.2).min().expect("a discard");
        let mut best: Option<(Action, (u32, u8))> = None;
        for &(a, k, s) in &cands {
            if s != best_s || matches!(a, Action::Reach { .. }) {
                continue;
            }
            let mut c = *hand;
            c[k] -= 1;
            let ukeire: u32 = self
                .calc
                .improving_kinds(&c, melds)
                .iter()
                .map(|t| u32::from(view.remaining(t.index())))
                .sum();
            let score = (ukeire, isolation(hand, k));
            if best.is_none_or(|(_, b)| score > b) {
                best = Some((a, score));
            }
        }
        let (chosen, _) = best.expect("a discard at the best shanten");
        // 立直：同じ牌の立直があり、待ちが残っているなら立直する
        if best_s == 0
            && let Action::Dahai { tile, tsumogiri } = chosen
        {
            let reach = Action::Reach { tile, tsumogiri };
            if ch.contains(&reach) {
                let mut c = *hand;
                c[tile.kind().index()] -= 1;
                let waits = self.calc.waits(&c, melds == 0);
                // フリテンアガリ禁止の卓では、フリテン（待ちの種類を自分で切っている）の立直はしない（Q44）
                let furiten = self.no_furiten_riichi
                    && agari::mask_kinds(waits).any(|w| {
                        let i = w.index();
                        i == tile.kind().index()
                            || view.discards[usize::from(view.seat)].contains(&i)
                            || (self.nuki_furiten && view.my_nuki[i] > 0)
                    });
                if !furiten && agari::mask_kinds(waits).any(|w| view.remaining(w.index()) > 0) {
                    return reach;
                }
            }
        }
        chosen
    }
}

/// 孤立した牌ほど大きい（同じ受け入れなら先に切る）：字牌・么九牌で、近くに牌がないもの。
fn isolation(hand: &KindCounts, k: usize) -> u8 {
    let kind = TileKind::new(k as u8).expect("kind");
    let alone = hand[k] == 1;
    if kind.is_honor() {
        return if alone { 4 } else { 1 };
    }
    let num = kind.num().expect("number");
    let near = (-2i8..=2)
        .filter(|&d| d != 0)
        .filter(|&d| {
            let m = num as i8 + d;
            (1..=9).contains(&m) && hand[(k as i8 + d) as usize] > 0
        })
        .count();
    let terminal = num == 1 || num == 9;
    match (alone && near == 0, terminal) {
        (true, true) => 3,
        (true, false) => 2,
        _ => 0,
    }
}

/// [`RuleBot::choose`] の牌の設定の卓の抜き（Q29）：選択肢の `KitaPai` のうち、効果 4・5 の数（効き所 `Nuki`）の合計が最も大きいもの。
/// 同じなら選択肢の並びで先のもの。`KitaPai` がなければ None
fn best_nuki_pai(rules: &Rules, ch: &[Action]) -> Option<Action> {
    let pai: Vec<mj_core::tile::Tile> = ch
        .iter()
        .filter_map(|a| match a {
            Action::KitaPai(t) => Some(*t),
            _ => None,
        })
        .collect();
    if pai.is_empty() {
        return None;
    }
    let table = mj_core::tile_table::TileTable::of(&rules.tiles);
    let value = |t: mj_core::tile::Tile| {
        table.site_sum(
            mj_core::effect::Site::Nuki,
            &[t],
            &mj_core::effect::Position::default(),
        )
    };
    let mut best = pai[0];
    for &t in &pai[1..] {
        if value(t) > value(best) {
            best = t;
        }
    }
    Some(Action::KitaPai(best))
}
