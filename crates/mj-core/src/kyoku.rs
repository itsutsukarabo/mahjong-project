//! 局進行：局の状態・合法手・状態遷移（判断ポイント単位、D-022）。
//!
//! API の基本単位は判断ポイント（`docs/spec/DECISION_POINTS.md`）：
//! [`Kyoku::decisions`] が「今どの席に、どの選択肢を提示しているか」を返し、
//! [`Kyoku::step`] で選ばれた行動を受け取って次の判断ポイントまで進める。
//! 選択肢が1つしかない席は判断ポイントにせず、エンジンが自動で選ぶ。
//!
//! 選択肢の並びは [`Action`] の順序（DECISION_POINTS §5）で固定する。乱数は使わない（決定論）。
//! 人数は `rules.table.num_players`（3 か 4）。

use crate::action::Action;
use crate::agari;
use crate::effect::{Position, Site};
use crate::event::*;
use crate::rules::*;
use crate::score::{self, PayCtx};
use crate::tile::{KindCounts, NUM_KINDS, NUM_VARIANTS, Tile, TileKind, Variant};
use crate::wall::Wall;
use crate::yaku::{self, OpenKind, OpenSet, RiichiKind, WinInput, WinResult, Yaku};
use std::sync::Arc;

mod analysis;
pub use analysis::{
    FeverSeen, GOOD_WAIT_REMAINING, KanAct, KanLook, PonDetail, PonLook, Safety, SeatExt, SeatView,
    Shape, WaitInfo,
};
// 見えている事実（OBS_V3_DESIGN §J.10）：イベント列だけから作る
mod facts;
mod fever_outlook;
pub use facts::{SeenFacts, seen_facts, seen_win_situation};
pub use fever_outlook::FeverOutlook;
// 観測の新しい版（OBS_V2_PLAN）のための計算。analysis の横に足した（今の関数は変えない）
mod outlook;
// スピードアップモード（`speed.enabled` の卓だけ。受け付けた順に 1 つずつ進める口 `Kyoku::submit`）
mod speed;
pub use outlook::{
    DealIn, PonYakuLook, RANK_STATS, RankStats, ReversalTable, STEP_BASES, STEP_NONE, SkipKind,
    TableView, UraStats, WIN_WAYS, WinNow, WinSituation, YAKU_DIST, YAKU_DIST_NAMES,
    YAKU_IMPOSSIBLE, YakuNow, han_step, han_step_of, han_step_of_step, limit_class, reversal_table,
};
pub use speed::{Rejected, SpeedDecision, Submit};

const NORTH: usize = 30;

fn north() -> TileKind {
    TileKind::new(NORTH as u8).expect("N")
}

/// 局の始まりの状態。外のクレートは [`KyokuSetup::new`] で作る（`#[non_exhaustive]`：欄が増えても外が壊れない。2026-12-11、FEVER_RULES_PLAN §9.3 の C1）
#[derive(Debug, Clone)]
#[non_exhaustive]
pub struct KyokuSetup {
    /// 場風（0 = 東）
    pub bakaze: u8,
    /// その場の何局目か（0 始まり）
    pub kyoku: u8,
    pub honba: u32,
    pub kyotaku: u32,
    pub oya: u8,
    pub scores: Vec<i32>,
    pub wall: Wall,
}

impl KyokuSetup {
    /// 局の始まりの状態（`kyoku` は 0 始まり、`bakaze` は 0 = 東）
    pub fn new(
        bakaze: u8,
        kyoku: u8,
        honba: u32,
        kyotaku: u32,
        oya: u8,
        scores: Vec<i32>,
        wall: Wall,
    ) -> Self {
        KyokuSetup {
            bakaze,
            kyoku,
            honba,
            kyotaku,
            oya,
            scores,
            wall,
        }
    }
}

/// 判断ポイント：ある席に提示した選択肢（2つ以上、DECISION_POINTS §5 の並び）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Decision {
    pub seat: u8,
    pub choices: Vec<Action>,
}

/// 局の結果（次の局を決めるのに使う）。
#[derive(Debug, Clone, PartialEq)]
pub struct KyokuOutcome {
    pub hora: bool,
    pub renchan: bool,
    pub honba_next: u32,
    pub kyotaku_next: u32,
    pub scores: Vec<i32>,
    pub chip_deltas: Vec<i32>,
    /// 荒牌流局（流し満貫を含む）のときの親の聴牌。和了・途中流局なら false（聴牌止めの判定に使う）
    pub oya_tenpai: bool,
}

/// 和了で局が終わったときの（連荘か, 次の本場）。和了した人に親がいれば連荘
/// （エンジンの局の進行と、③ の注釈の仮の局の結果 `game::after_kyoku` が同じものを使う）
pub fn hora_continuation(oya_won: bool, honba: u32) -> (bool, u32) {
    (oya_won, if oya_won { honba + 1 } else { 0 })
}

/// 荒牌流局（流し満貫を含む）で局が終わったときの（連荘か, 次の本場）
pub fn exhaustive_continuation(rules: &Rules, oya_tenpai: bool, honba: u32) -> (bool, u32) {
    let renchan = match rules.draws.renchan {
        Renchan::Agari => false,
        Renchan::Tenpai => oya_tenpai,
        Renchan::Always => true,
    };
    (renchan, honba + 1)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EngineError(pub String);

impl std::fmt::Display for EngineError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "engine error: {}", self.0)
    }
}

impl std::error::Error for EngineError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MeldKind {
    Chi,
    Pon,
    Daiminkan,
    Kakan,
    Ankan,
}

/// 鳴いた手の局の終わりの形（`Kyoku::open_hand_end`）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct OpenHandEnd {
    /// 役牌（三元牌・場風・自風）のポン・大明槓・加槓がある
    pub yakuhai_call: bool,
    /// 聴牌している
    pub tenpai: bool,
    /// ロンで役が付く待ちがある
    pub yaku_wait: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Meld {
    pub kind: MeldKind,
    /// 面子のすべての牌（鳴いた牌を含む）
    pub tiles: Vec<Tile>,
    pub called: Option<Tile>,
    pub from: Option<u8>,
}

impl Meld {
    fn open_set(&self) -> OpenSet {
        let kind = match self.kind {
            MeldKind::Chi => OpenKind::Chi,
            MeldKind::Pon => OpenKind::Pon,
            MeldKind::Daiminkan | MeldKind::Kakan => OpenKind::Minkan,
            MeldKind::Ankan => OpenKind::Ankan,
        };
        let tile = self
            .tiles
            .iter()
            .map(|t| t.kind())
            .min()
            .expect("non-empty meld");
        OpenSet { kind, tile }
    }

    fn is_open(&self) -> bool {
        self.kind != MeldKind::Ankan
    }

    fn is_kan(&self) -> bool {
        matches!(
            self.kind,
            MeldKind::Daiminkan | MeldKind::Kakan | MeldKind::Ankan
        )
    }

    fn view(&self) -> MeldView {
        let kind = match self.kind {
            MeldKind::Chi => "chi",
            MeldKind::Pon => "pon",
            MeldKind::Daiminkan => "daiminkan",
            MeldKind::Kakan => "kakan",
            MeldKind::Ankan => "ankan",
        };
        let mut consumed = self.tiles.clone();
        if let Some(c) = self.called
            && let Some(i) = consumed.iter().position(|t| *t == c)
        {
            consumed.remove(i);
        }
        MeldView {
            kind,
            pai: self.called,
            consumed,
            target: self.from,
        }
    }
}

/// 門前の牌の、種類 × 印ごとの枚数（段 2 の T1、CUSTOM_TILES_PLAN §2.2）。前は印の付く 12 の決まった枠（赤 5・赤 7・虹 7・
/// 白ポッチ・フィ萬・バ萬）だけを持っていた。ふつうの牌（[`Variant::Plain`]）の欄は使わない（0 のまま。種類の枚数 `c` から引いて出す）
type MarkCounts = [[u8; NUM_VARIANTS]; NUM_KINDS];

/// 印の付いた牌の並び順（[`Tile::sort_key`]：赤 → 銀 → 金 → 虹 → 白ポッチ → フィ → バ。ふつうの牌はその後。
/// 銀・金は牌の設定の卓だけ〔段 2 の T4〕で、今のキーの卓では 0 枚なので並びは前と同じ）
const MARKS: [Variant; 7] = [
    Variant::Red,
    Variant::Silver,
    Variant::Gold,
    Variant::Rainbow,
    Variant::Pocchi,
    Variant::Fi,
    Variant::Ba,
];

#[derive(Debug, Clone)]
struct Player {
    c: KindCounts,
    /// 門前の牌のうち、別の牌の印の付いた牌の枚数（種類 × 印。種類の枚数 `c` に含む）
    marked: MarkCounts,
    melds: Vec<Meld>,
    kita: u8,
    /// 抜いた牌の種類ごとの枚数（合計は `kita`。D-171）
    nuki: KindCounts,
    /// 抜いた牌の列（抜いた順。牌の設定の卓だけ。段 2 の T4e、CUSTOM_TILES_PLAN §5.5 の 4。今の形の卓では空）
    pulled: Vec<Tile>,
    discards: Vec<Tile>,
    discard_mask: u64,
    /// 河が么九牌だけで、鳴かれていない（流し満貫の条件）
    nagashi: bool,
    riichi: Option<RiichiKind>,
    riichi_accepted: bool,
    ippatsu: bool,
    furiten_temp: bool,
    furiten_riichi: bool,
    /// 立直の後に他家が切った牌の種類（この人が和了しなかった牌。現物の計算に使う。D-087）
    riichi_passed: u64,
    /// 門前の牌が 3n+1 枚のときの待ち
    waits: u64,
    first_discard_done: bool,
    pao: Vec<(PaoYaku, u8)>,
    declared_noten: bool,
    /// 牌の設定の卓の自動ツモ（段 2 の T6、CUSTOM_TILES_PLAN §7）：効果 6 の牌を黒の和了牌に替えて数えている間の、その効果 6 の牌。
    /// 替えた牌は手の形からは外れるが、その牌のほかの効果（ドラ・祝儀・転落など）はどの場合も効く（オーナー 2026-12-31 の A）ので、
    /// 効果を数える牌（[`Kyoku::win_effect_tiles`]）と新しいアリスの転落の数えにだけ入れる。ほかの時と今の形の卓は、いつも None
    auto_tsumo_from: Option<Tile>,
    /// スピードアップモードの予告牌（鳴きで飛ばされた時に取り置いた、次の通常のツモの牌。1 人 1 枚まで）。今の卓ではいつも None
    yokoku: Option<Tile>,
}

impl Player {
    fn new(hand: &[Tile]) -> Self {
        let mut p = Player {
            c: [0; NUM_KINDS],
            marked: [[0; NUM_VARIANTS]; NUM_KINDS],
            melds: Vec::new(),
            kita: 0,
            nuki: [0; NUM_KINDS],
            pulled: Vec::new(),
            discards: Vec::new(),
            discard_mask: 0,
            nagashi: true,
            riichi: None,
            riichi_accepted: false,
            ippatsu: false,
            furiten_temp: false,
            furiten_riichi: false,
            riichi_passed: 0,
            waits: 0,
            first_discard_done: false,
            pao: Vec::new(),
            declared_noten: false,
            auto_tsumo_from: None,
            yokoku: None,
        };
        for t in hand {
            p.add(*t);
        }
        p
    }

    fn add(&mut self, t: Tile) {
        self.c[t.kind().index()] += 1;
        if t.variant() != Variant::Plain {
            self.marked[t.kind().index()][t.variant().index()] += 1;
        }
    }

    /// 種類 `k` の、印 `v` の付いた牌の枚数
    fn marked_of(&self, k: TileKind, v: Variant) -> u8 {
        if v == Variant::Plain {
            0
        } else {
            self.marked[k.index()][v.index()]
        }
    }

    /// 種類 `k` のふつうの牌の枚数
    fn plain_of(&self, k: TileKind) -> u8 {
        // ふつうの牌の欄は 0 なので、全部の欄の和が印の付いた牌の枚数
        let marked: u8 = self.marked[k.index()].iter().sum();
        self.c[k.index()] - marked
    }

    /// 牌 `t`（種類 × 印）の門前の枚数
    fn count_of(&self, t: Tile) -> u8 {
        match t.variant() {
            Variant::Plain => self.plain_of(t.kind()),
            v => self.marked_of(t.kind(), v),
        }
    }

    fn has(&self, t: Tile) -> bool {
        match t.variant() {
            Variant::Plain => self.plain_of(t.kind()) > 0,
            v => self.marked_of(t.kind(), v) > 0,
        }
    }

    fn remove(&mut self, t: Tile) {
        assert!(self.has(t), "tile {t} not in hand");
        self.c[t.kind().index()] -= 1;
        if t.variant() != Variant::Plain {
            self.marked[t.kind().index()][t.variant().index()] -= 1;
        }
    }

    /// 種類 `k` の門前の牌（整列済み：赤 → 虹 → 白ポッチ → ふつう）
    fn tiles_of(&self, k: TileKind) -> Vec<Tile> {
        let mut out = Vec::new();
        self.push_tiles_of(k, &mut out);
        out
    }

    /// [`Player::tiles_of`] を `out` の後ろに足す
    fn push_tiles_of(&self, k: TileKind, out: &mut Vec<Tile>) {
        if self.c[k.index()] == 0 {
            return;
        }
        for v in MARKS {
            for _ in 0..self.marked_of(k, v) {
                out.push(Tile::colored(k, v).expect("marked tile"));
            }
        }
        for _ in 0..self.plain_of(k) {
            out.push(Tile::plain(k));
        }
    }

    /// 門前の牌（整列済み）
    fn tiles(&self) -> Vec<Tile> {
        let mut out = Vec::with_capacity(14);
        for k in TileKind::all() {
            self.push_tiles_of(k, &mut out);
        }
        out
    }

    /// 牌の効果を数える牌の全部（門前の牌と鳴いた面子の牌。牌の設定の卓の効き所の問い合わせに使う。段 2 の T4）。
    /// ロンの和了牌は入っていない（呼ぶ側が足す）。抜いた牌は、牌の設定の卓ではまだ抜けない（validate が断る）
    fn effect_tiles(&self) -> Vec<Tile> {
        let mut out = self.tiles();
        for m in &self.melds {
            out.extend(m.tiles.iter().copied());
        }
        out
    }

    /// 門前の牌の種類（赤・虹・白ポッチは別）ごとに1つずつ
    fn distinct_tiles(&self) -> Vec<Tile> {
        let mut out = self.tiles();
        out.dedup();
        out
    }

    fn closed(&self) -> bool {
        self.melds.iter().all(|m| !m.is_open())
    }

    fn sets(&self) -> Vec<OpenSet> {
        self.melds.iter().map(Meld::open_set).collect()
    }

    fn update_waits(&mut self, forms: &agari::Forms) {
        self.waits = forms.waits(&self.c, self.melds.is_empty());
    }

    fn furiten(&self) -> bool {
        self.furiten_temp || self.furiten_riichi || self.waits & self.discard_mask != 0
    }

    /// ツモ和了を断るフリテン（`calls.furiten_tsumo = false` の時だけ見る。CUSTOM_TILES_PLAN §14）：捨て牌・立直の後の見逃し。
    /// 同巡のフリテン（`furiten_temp`）は、ツモ和了については自分のツモの時点で解ける扱い（Q42、オーナー 2026-12-28）。
    /// 待ちは、引いた牌 `drawn` を除いた今の手から数え直す（暗槓・抜きの後の嶺上牌では `waits` が前の打牌の時のままなので）
    fn tsumo_furiten(&self, forms: &agari::Forms, drawn: Tile) -> bool {
        if self.furiten_riichi {
            return true;
        }
        let mut c = self.c;
        c[drawn.kind().index()] -= 1;
        forms.waits(&c, self.melds.is_empty()) & self.discard_mask != 0
    }

    fn aka_total(&self) -> u8 {
        let in_melds = self
            .melds
            .iter()
            .flat_map(|m| m.tiles.iter())
            .filter(|t| t.is_red())
            .count() as u8;
        // 赤 5 だけ（赤 7 の翻は段 F1-2）
        FIVE_SUIT_KINDS
            .iter()
            .map(|&k| self.marked[k][Variant::Red.index()])
            .sum::<u8>()
            + in_melds
    }

    /// 手牌・副露の赤 7・虹 7 の枚数（段 F1-2）
    fn seven_marks(&self) -> (u8, u8) {
        let melds = |v: Variant| {
            self.melds
                .iter()
                .flat_map(|m| m.tiles.iter())
                .filter(|t| t.variant() == v && t.kind().num() == Some(7))
                .count() as u8
        };
        (
            SEVEN_KINDS
                .iter()
                .map(|&k| self.marked[k][Variant::Red.index()])
                .sum::<u8>()
                + melds(Variant::Red),
            SEVEN_KINDS
                .iter()
                .map(|&k| self.marked[k][Variant::Rainbow.index()])
                .sum::<u8>()
                + melds(Variant::Rainbow),
        )
    }

    /// 手牌・副露にある種類 k の枚数
    fn held(&self, k: usize) -> u8 {
        self.c[k]
            + self
                .melds
                .iter()
                .flat_map(|m| m.tiles.iter())
                .filter(|t| t.kind().index() == k)
                .count() as u8
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RespondKind {
    Discard,
    Kakan,
    Kita,
    Ankan,
}

#[derive(Debug, Clone)]
enum Phase {
    /// ツモ・嶺上ツモ・鳴いた後の、手番の人の判断
    Turn {
        actor: u8,
        /// 判定の上で嶺上牌のツモか（嶺上開花・海底摸月・天和・地和・九種九牌）
        rinshan: bool,
        /// 鳴いた直後なら、喰い替えで切れない種類（ビット）。`None` ならツモの後
        after_call: Option<(u64, MeldKind)>,
    },
    /// 打牌・加槓・北抜き・暗槓への応答
    Respond {
        kind: RespondKind,
        actor: u8,
        tile: Tile,
        riichi_pending: bool,
        houtei: bool,
    },
    Done,
}

/// フィーバーの状態（段 F1-4、FS §6）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Fever {
    /// フィーバーの人
    pub seat: u8,
    /// ダブルフィーバー（`fever.double_*`）
    pub double: bool,
    /// フィーバーの後の和了の回数
    pub wins: u8,
    /// その和了で見せた裏ドラ表示牌の枚数（F1-5b）。和了の後の槓のカン裏は、次の和了まで見えない
    pub ura_shown: u8,
}

/// 7m・7p・7s
pub(crate) const SEVEN_KINDS: [usize; 3] = [6, 15, 24];

/// 数牌の 5 の種類（m・p・s。赤 5 の数え方）
const FIVE_SUIT_KINDS: [usize; 3] = [4, 13, 22];

/// 枚数から数えたフィーバーの条件（FS §6、Q-A9）：手の中と暗槓の 7m・7p・7s の枚数 `sevens`（宣言牌を切った後）と、
/// 種類ごとの抜いた枚数 `nuki`。発動するなら `Some(ダブルか)`。局の状態（もう始まっているか）は見ない。
/// エンジン（`Kyoku::fever_reach` など）と席から見た見積もり（`SeatView`）の両方が、この関数で数える
pub fn fever_by_counts(rules: &Rules, sevens: &[u8; 3], nuki: &KindCounts) -> Option<bool> {
    let f = &rules.fever;
    let a = f.trigger_sevens > 0 && sevens.iter().any(|&n| n >= f.trigger_sevens);
    let b = !f.trigger_nuki.is_empty()
        && f.trigger_nuki.iter().all(|x| {
            let want = f.trigger_nuki.iter().filter(|y| *y == x).count();
            usize::from(nuki[x.kind().index()]) >= want
        });
    if !(a || b) {
        return None;
    }
    let two_sevens =
        f.trigger_sevens > 0 && sevens.iter().filter(|&&n| n >= f.trigger_sevens).count() >= 2;
    let set = crate::wall::tile_multiset(&rules.tiles);
    let all_nuki = rules.kita.tiles.iter().all(|x| {
        let k = x.kind();
        usize::from(nuki[k.index()]) >= set.iter().filter(|t| t.kind() == k).count()
    });
    Some(
        (f.double_both && a && b)
            || (f.double_two_sevens && two_sevens)
            || (f.double_all_nuki && b && all_nuki),
    )
}

/// 立直が成り立った人の、抜いた後の昇格（RULES_SOURCE_FEVER §6、オーナー 2026-12-18）を枚数から数える：手の中と暗槓の 7 の枚数 `sevens`、
/// 抜いた後の種類ごとの枚数 `nuki`、この局のフィーバー `fever`（`Some((自分のか, ダブルか))`）。昇格するなら `Some(ダブルか)`。
/// フィーバーのない局ではフィーバー（またはダブル）に、自分のフィーバー（ダブルでない）はダブルの条件を満たした時だけ `Some(true)`。
/// エンジン（`Kyoku::fever_by_kita`）とフィーバーの道のりの検査が、この関数で数える
pub fn fever_promotion(
    rules: &Rules,
    sevens: &[u8; 3],
    nuki: &KindCounts,
    fever: Option<(bool, bool)>,
) -> Option<bool> {
    let f = &rules.fever;
    if !f.enabled() || !f.promote_on_kita {
        return None;
    }
    let now = fever_by_counts(rules, sevens, nuki);
    match fever {
        None => now,
        Some((true, false)) => now.filter(|&d| d),
        Some(_) => None,
    }
}

/// 局の状態。
#[derive(Debug, Clone)]
pub struct Kyoku {
    rules: Arc<Rules>,
    /// 和了の形のルール（`tiles.dead`・`kokushi_only`・`seven_as_nine`・`yaku.chiitoi_quads`。段 F1-2）
    forms: agari::Forms,
    /// 牌の設定の卓の抜ける牌（段 2 の T4e。`tiles.set` があって `kita.mode = "nukidora"` の卓だけ。今の形の卓は None で、今の抜きの道を通る）
    nuki_set: Option<crate::tile_table::NukiTable>,
    n: u8,
    bakaze: u8,
    honba: u32,
    kyotaku: u32,
    oya: u8,
    scores: Vec<i32>,
    /// 局の始めの持ち点（レーキの収入を数える。段 F1-2）
    start_scores: Vec<i32>,
    pile: Vec<Tile>,
    front: usize,
    back: usize,
    reserve: usize,
    dora_indicators: Vec<Tile>,
    ura_indicators: Vec<Tile>,
    revealed: usize,
    pending_dora: usize,
    rinshan_draws: u8,
    /// 段 F1-1b：`wall.layout = "fixed_rinshan"` の嶺上牌の別の列（引く順）。今の形では空で、嶺上は `pile` の末尾から
    rinshan: Vec<Tile>,
    kans: Vec<u8>,
    players: Vec<Player>,
    drawn: Option<Tile>,
    /// 抜きドラを抜いた手番の引きが槓の嶺上牌か（`kita.replacement_draw = "inherit"` の補充のツモが引き継ぐ。D-171）
    kita_after_rinshan: bool,
    /// 大明槓させた人（`calls.daiminkan_rinshan_pao`）。大明槓の補充のツモの手番の間だけ。ほかの手番の行動で消す
    daiminkan_liable: Option<u8>,
    /// 第1巡に鳴き・暗槓・（ルールにより）北抜きがまだない
    uninterrupted: bool,
    discard_total: usize,
    first_winds: Vec<TileKind>,
    suukaikan_pending: bool,
    /// 今の北抜きが通ったら四槓散了にするか（`draws.kita_after_fourth_kan_aborts`。宣言の時に決める）
    kita_aborts: bool,
    /// 今の北抜きが通ったら、フィーバーに昇格するか（`Some(ダブルか)`。立直の後の抜き・フィーバー中のダブルへの抜き。
    /// 抜いた時に決め、通った時に入る。RULES_SOURCE_FEVER §6、オーナー 2026-12-18）
    kita_fever: Option<bool>,
    events: Vec<Event>,
    phase: Phase,
    /// 今の場の各席の選択肢（1つだけの席も含む）
    options: Vec<(u8, Vec<Action>)>,
    decisions: Vec<Decision>,
    outcome: Option<KyokuOutcome>,
    /// フィーバーの席（段 F1-4。`fever.*`）。立直の宣言牌が通った時に決まり、局の終わりまで続く
    fever: Option<Fever>,
    chip_deltas: Vec<i32>,
    chip_items: Vec<ChipItem>,
    /// スピードアップモードの打牌の窓と受け付けた答え（今の卓ではいつも空）
    spd: speed::State,
}

impl Kyoku {
    pub fn new(rules: Arc<Rules>, setup: KyokuSetup) -> Self {
        let n = rules.table.num_players;
        assert_eq!(setup.wall.haipai.len(), usize::from(n));
        assert_eq!(setup.scores.len(), usize::from(n));
        let reserve = rules.wall.reserve();
        let forms = agari::Forms::of(&rules);
        let nuki_set = if rules.tiles.set.is_empty() || rules.kita.mode != KitaMode::Nukidora {
            None
        } else {
            crate::tile_table::TileTable::of(&rules.tiles).nuki_table()
        };
        let players: Vec<Player> = setup
            .wall
            .haipai
            .iter()
            .map(|h| {
                let mut p = Player::new(h);
                p.update_waits(&forms);
                if dead_held(nuki_set.as_ref(), &p, None) {
                    p.waits = 0;
                }
                p
            })
            .collect();
        let pile = setup.wall.pile.clone();
        let back = pile.len();
        let mut k = Kyoku {
            forms,
            nuki_set,
            n,
            bakaze: setup.bakaze,
            honba: setup.honba,
            kyotaku: setup.kyotaku,
            oya: setup.oya,
            scores: setup.scores.clone(),
            start_scores: setup.scores.clone(),
            pile,
            front: 0,
            back,
            reserve,
            dora_indicators: setup.wall.dora_indicators.clone(),
            ura_indicators: setup.wall.ura_indicators.clone(),
            revealed: 1,
            pending_dora: 0,
            rinshan_draws: 0,
            rinshan: setup.wall.rinshan.clone(),
            kans: vec![0; usize::from(n)],
            players,
            drawn: None,
            kita_after_rinshan: false,
            daiminkan_liable: None,
            uninterrupted: true,
            discard_total: 0,
            first_winds: Vec::new(),
            suukaikan_pending: false,
            kita_aborts: false,
            kita_fever: None,
            events: Vec::new(),
            phase: Phase::Done,
            options: Vec::new(),
            decisions: Vec::new(),
            outcome: None,
            fever: None,
            chip_deltas: vec![0; usize::from(n)],
            chip_items: Vec::new(),
            spd: speed::State::default(),
            rules,
        };
        k.events.push(Event::KyokuStart(Box::new(KyokuStart {
            bakaze: Tile::plain(TileKind::new(27 + setup.bakaze).expect("wind")),
            kyoku: setup.kyoku + 1,
            honba: setup.honba,
            kyotaku: setup.kyotaku,
            oya: setup.oya,
            scores: setup.scores,
            dora_indicator: k.dora_indicators[0],
            tehais: setup.wall.haipai.clone(),
            pile: setup.wall.pile,
            dora_indicators: setup.wall.dora_indicators,
            ura_indicators: setup.wall.ura_indicators,
            rinshan: setup.wall.rinshan,
        })));
        k.draw(k.oya, false, false);
        k.advance();
        k
    }

    // ------------------------------------------------------------ 公開 API

    /// 今の判断ポイント（席の昇順）。空なら局は終わっている。
    pub fn decisions(&self) -> &[Decision] {
        &self.decisions
    }

    pub fn events(&self) -> &[Event] {
        &self.events
    }

    pub fn outcome(&self) -> Option<&KyokuOutcome> {
        self.outcome.as_ref()
    }

    /// フィーバーの状態（段 F1-4）。フィーバーでなければ `None`
    pub fn fever(&self) -> Option<Fever> {
        self.fever
    }

    pub fn is_done(&self) -> bool {
        matches!(self.phase, Phase::Done)
    }

    pub fn rules(&self) -> &Rules {
        &self.rules
    }

    /// 席の門前の牌（整列済み）。全情報（学習の価値関数・テスト用）で、クライアントへは送らない（原則4）
    pub fn concealed(&self, seat: u8) -> Vec<Tile> {
        self.players[usize::from(seat)].tiles()
    }

    /// 席の門前の牌の種類ごとの枚数
    pub fn concealed_counts(&self, seat: u8) -> KindCounts {
        self.players[usize::from(seat)].c
    }

    /// 通常のツモで引ける残り枚数（ハイテイまで）
    pub fn live_remaining(&self) -> usize {
        self.live()
    }

    /// 場の供託（本数）と各席の持ち点
    pub fn kyotaku(&self) -> u32 {
        self.kyotaku
    }

    pub fn scores(&self) -> &[i32] {
        &self.scores
    }

    /// 席の副露（暗槓を含む）
    pub fn melds(&self, seat: u8) -> &[Meld] {
        &self.players[usize::from(seat)].melds
    }

    /// D-148：人が打つときの選択肢。判断ポイントの選択肢の `Kita` を、選べる北抜き（`KitaFrom`：手牌の北・ツモった北）に置き換える。
    /// AI・ボットは [`Kyoku::decisions`] の選択肢を使う（D-147）。この席の判断ポイントがなければ空
    pub fn human_choices(&self, seat: u8) -> Vec<Action> {
        let Some(d) = self.decisions.iter().find(|d| d.seat == seat) else {
            return Vec::new();
        };
        self.human_choices_for(seat, &d.choices)
    }

    /// [`Kyoku::human_choices`] の、選択肢を渡す形。スピードアップモードの判断ポイント（[`Kyoku::speed_decisions`]。窓の中の Y の手番は
    /// [`Kyoku::decisions`] にない）を人の表記にする（mj-wasm の `speed_pending`）
    pub fn human_choices_for(&self, seat: u8, choices: &[Action]) -> Vec<Action> {
        let mut out: Vec<Action> = Vec::new();
        for a in choices {
            // 牌の設定の卓の抜き（T4e）：ツモった牌か手牌の牌か
            if let Action::KitaPai(t) = *a {
                for tsumogiri in [false, true] {
                    if self.nuki_pai_choice_ok(seat, t, tsumogiri) {
                        out.push(Action::KitaPaiFrom { tile: t, tsumogiri });
                    }
                }
                continue;
            }
            let kind = match *a {
                Action::Kita => Some(north()),
                Action::KitaTile(k) => Some(k),
                _ => None,
            };
            if let Some(k) = kind {
                for tsumogiri in [false, true] {
                    if self.nuki_choice_ok(seat, k, tsumogiri) {
                        out.push(Action::nuki_from(k, tsumogiri));
                    }
                }
            } else {
                out.push(*a);
            }
        }
        out.sort();
        out
    }

    /// D-148：この席が今、ツモった北（`tsumogiri`）／手牌の北を抜けるか。北抜きが選択肢にあるときだけ true になりうる。
    /// ツモった北：ツモった牌が北。手牌の北：立直していなくて、ツモった牌を除いた手牌に北がある（ポンの後はツモった牌がない）
    pub fn kita_choice_ok(&self, seat: u8, tsumogiri: bool) -> bool {
        self.nuki_choice_ok(seat, north(), tsumogiri)
    }

    /// [`Kyoku::kita_choice_ok`] と同じで、抜く牌（`kita.tiles`）を指定する（段 F1-1c）
    pub fn nuki_choice_ok(&self, seat: u8, kind: TileKind, tsumogiri: bool) -> bool {
        let offered = self
            .decisions
            .iter()
            .any(|d| d.seat == seat && d.choices.contains(&Action::nuki(kind)));
        if !offered {
            return false;
        }
        let p = &self.players[usize::from(seat)];
        let drawn = self.drawn == Some(Tile::nuki(kind));
        if tsumogiri {
            drawn
        } else {
            p.riichi.is_none() && p.c[kind.index()] > u8::from(drawn)
        }
    }

    /// [`Kyoku::nuki_choice_ok`] と同じで、牌の設定の卓の抜き（[`Action::KitaPai`]、種類 × 印の牌 `t`。段 2 の T4e）
    pub fn nuki_pai_choice_ok(&self, seat: u8, t: Tile, tsumogiri: bool) -> bool {
        let offered = self
            .decisions
            .iter()
            .any(|d| d.seat == seat && d.choices.contains(&Action::KitaPai(t)));
        if !offered {
            return false;
        }
        let p = &self.players[usize::from(seat)];
        let drawn = self.drawn == Some(t);
        if tsumogiri {
            drawn
        } else {
            p.riichi.is_none() && p.count_of(t) > u8::from(drawn)
        }
    }

    /// 席 `seat` の今の選択肢の中から、表記（[`Action`] の `Display`）が `name` の行動を探す（段 2 の T4e）。`human` なら人の選択肢
    /// （[`Kyoku::human_choices`]）、そうでなければ判断ポイントの選択肢。牌の設定の卓の抜き `kita:<牌>` は、表記だけでは今の形の卓の
    /// 行動（`KitaTile`）と分けられないので、画面・通信から受け取った表記はここで行動に直す。見つからなければ None
    pub fn choice_named(&self, seat: u8, name: &str, human: bool) -> Option<Action> {
        let choices = if human {
            self.human_choices(seat)
        } else {
            self.decisions
                .iter()
                .find(|d| d.seat == seat)
                .map(|d| d.choices.clone())
                .unwrap_or_default()
        };
        choices.into_iter().find(|a| a.to_string() == name)
    }

    /// 牌 `t` が牌の設定の卓の抜ける牌か（今の形の卓はいつも false）
    fn nuki_pai(&self, t: Tile) -> bool {
        self.nuki_set.as_ref().is_some_and(|n| n.is_nuki(t))
    }

    /// 判断ポイントのすべての席の行動を受け取って進める。
    pub fn step(&mut self, actions: &[(u8, Action)]) -> Result<(), EngineError> {
        if self.decisions.is_empty() {
            return Err(EngineError("no decision is pending".into()));
        }
        if self.spd.in_window() {
            return Err(EngineError(
                "a speed-mode discard window is open: use Kyoku::submit".into(),
            ));
        }
        for d in &self.decisions {
            let mine: Vec<&Action> = actions
                .iter()
                .filter(|(s, _)| *s == d.seat)
                .map(|(_, a)| a)
                .collect();
            match mine.as_slice() {
                [a] if d.choices.contains(a) => {}
                // D-148：人の北抜き（ツモった北か手牌の北か）。選択肢には AI の `Kita` だけが出る
                [Action::KitaFrom { tsumogiri }]
                    if d.choices.contains(&Action::Kita)
                        && self.kita_choice_ok(d.seat, *tsumogiri) => {}
                [Action::KitaTileFrom { kind, tsumogiri }]
                    if d.choices.contains(&Action::KitaTile(*kind))
                        && self.nuki_choice_ok(d.seat, *kind, *tsumogiri) => {}
                [Action::KitaPaiFrom { tile, tsumogiri }]
                    if self.nuki_pai_choice_ok(d.seat, *tile, *tsumogiri) => {}
                [a] => return Err(EngineError(format!("seat {}: {a} is not a choice", d.seat))),
                _ => {
                    return Err(EngineError(format!(
                        "seat {} needs exactly one action",
                        d.seat
                    )));
                }
            }
        }
        if let Some((s, _)) = actions
            .iter()
            .find(|(s, _)| !self.decisions.iter().any(|d| d.seat == *s))
        {
            return Err(EngineError(format!("seat {s} has no decision")));
        }
        let answers: Vec<(u8, Action)> = self
            .options
            .iter()
            .map(|(s, c)| {
                let a = actions
                    .iter()
                    .find(|(t, _)| t == s)
                    .map(|(_, a)| *a)
                    .unwrap_or(c[0]);
                (*s, a)
            })
            .collect();
        self.decisions.clear();
        self.apply(answers);
        self.advance();
        Ok(())
    }

    // ------------------------------------------------------------ 進行の骨組み

    fn advance(&mut self) {
        loop {
            if matches!(self.phase, Phase::Done) {
                self.options.clear();
                self.decisions.clear();
                return;
            }
            // スピードアップモードの打牌は、窓を開いて受け付けを待つ（次の人のツモは `Submit::DrawOpen` の後）
            if self.rules.speed.enabled
                && matches!(
                    self.phase,
                    Phase::Respond {
                        kind: RespondKind::Discard,
                        ..
                    }
                )
            {
                self.speed_open();
                return;
            }
            self.options = self.compute_options();
            self.decisions = self
                .options
                .iter()
                .filter(|(_, c)| c.len() >= 2)
                .map(|(s, c)| Decision {
                    seat: *s,
                    choices: c.clone(),
                })
                .collect();
            if !self.decisions.is_empty() {
                return;
            }
            let answers: Vec<(u8, Action)> = self.options.iter().map(|(s, c)| (*s, c[0])).collect();
            self.apply(answers);
        }
    }

    fn apply(&mut self, answers: Vec<(u8, Action)>) {
        match self.phase.clone() {
            Phase::Turn { actor, rinshan, .. } => {
                let a = answers
                    .iter()
                    .find(|(s, _)| *s == actor)
                    .map(|(_, a)| *a)
                    .expect("actor answers");
                self.apply_turn(actor, a, rinshan);
            }
            Phase::Respond {
                kind,
                actor,
                tile,
                riichi_pending,
                houtei,
            } => self.resolve_respond(kind, actor, tile, riichi_pending, houtei, &answers),
            Phase::Done => {}
        }
    }

    fn emit(&mut self, e: Event) {
        self.events.push(e);
    }

    fn next_seat(&self, s: u8) -> u8 {
        (s + 1) % self.n
    }

    /// 通常のツモで引ける残り枚数
    fn live(&self) -> usize {
        (self.back - self.front).saturating_sub(self.reserve)
    }

    fn can_rinshan(&self) -> bool {
        self.live() > 0 && self.rinshan_left()
    }

    /// `s` の次の席が予告牌を持っていない（スピードアップモード。今の卓ではいつも true）
    fn next_has_no_yokoku(&self, s: u8) -> bool {
        self.players[usize::from(self.next_seat(s))]
            .yokoku
            .is_none()
    }

    /// 嶺上牌をまだ引けるか（回数の上限 `wall.rinshan_max`。`fixed_rinshan` は嶺上牌の別の列の残りも）
    fn rinshan_left(&self) -> bool {
        self.rinshan_draws < self.rules.wall.rinshan_max
            && (!self.fixed_rinshan() || usize::from(self.rinshan_draws) < self.rinshan.len())
    }

    /// 嶺上牌の別の列（`fixed_rinshan`）のうち引いた枚数（今の形は列が空なので 0）
    fn rinshan_used(&self) -> usize {
        if self.fixed_rinshan() {
            usize::from(self.rinshan_draws)
        } else {
            0
        }
    }

    fn fixed_rinshan(&self) -> bool {
        self.rules.wall.layout == WallLayout::FixedRinshan
    }

    /// 段 F1-1b：槓ができるか（カンドラの列）。`fixed_rinshan` で、この槓のカンドラの列（`pile` の末尾の 2 枚）の上段がもう
    /// 通常のツモで引かれていたら（通常のツモの残りが 2 枚未満）、`wall.kan_dora_column_drawn = "no_kan"` ならできない。今の形は常にできる
    fn kan_column_ok(&self) -> bool {
        !self.fixed_rinshan()
            || self.live() >= 2
            || self.rules.wall.kan_dora_column_drawn == KanDoraColumnDrawn::KanWithoutDora
    }

    /// 段 F1-1b：`fixed_rinshan` の槓で、カンドラ・カン裏の列（`pile` の末尾の 2 枚：上段がカンドラ、下段がカン裏）をツモ山から外し、
    /// めくる表示牌の列に足す（FEVER_RULES_PLAN §1.2：k 回目は `pile[len − 2k]`・`pile[len − 2k + 1]`）。列がもう引かれていたら
    /// （`kan_without_dora` のときだけ来る）外さず、この槓のカンドラはない
    fn take_kan_dora_column(&mut self) {
        if !self.fixed_rinshan() || self.live() < 2 {
            return;
        }
        let top = self.pile[self.back - 2];
        let bottom = self.pile[self.back - 1];
        self.back -= 2;
        self.dora_indicators.push(top);
        self.ura_indicators.push(bottom);
    }

    /// 手番の北抜き・暗槓・加槓で嶺上牌を引けるか。`haitei_ok`（`kita.on_haitei`・`calls.kan_on_haitei`）なら、海底（通常のツモの残り 0）でも
    /// 嶺上牌が残っていれば引ける。`haitei_ok = false` なら [`Self::can_rinshan`] と同じ（足す前の動作）
    fn can_rinshan_on_turn(&self, haitei_ok: bool) -> bool {
        // `fixed_rinshan` は嶺上牌が別の列なので、海底でも嶺上牌が残っていれば引ける（今の形は `pile` に牌が残っていること）
        let left = self.fixed_rinshan() || self.back > self.front;
        self.rinshan_left() && (self.live() > 0 || (haitei_ok && left))
    }

    fn kan_total(&self) -> u8 {
        self.kans.iter().sum()
    }

    /// 牌をツモる。`rinshan` は嶺上牌を引くか（牌譜の `tsumo.rinshan`）、`as_rinshan` は和了・九種九牌の判定で嶺上牌のツモとして扱うか
    /// （違うのは `kita.replacement_draw = "inherit"` の補充だけ。D-171）
    fn draw(&mut self, seat: u8, rinshan: bool, as_rinshan: bool) {
        let t = if rinshan && self.fixed_rinshan() {
            // 段 F1-1b：嶺上牌の別の列から。海底は動かない
            let t = self.rinshan[usize::from(self.rinshan_draws)];
            self.rinshan_draws += 1;
            t
        } else if rinshan {
            self.back -= 1;
            self.rinshan_draws += 1;
            self.pile[self.back]
        } else if let Some(t) = self.players[usize::from(seat)].yokoku.take() {
            // スピードアップモードの予告牌（取り置いた時に山から外れている）
            t
        } else {
            let t = self.pile[self.front];
            self.front += 1;
            t
        };
        self.players[usize::from(seat)].add(t);
        self.drawn = Some(t);
        self.emit(Event::Tsumo {
            actor: seat,
            pai: t,
            rinshan,
        });
        self.phase = Phase::Turn {
            actor: seat,
            rinshan: as_rinshan,
            after_call: None,
        };
    }

    fn reveal_dora(&mut self) {
        if self.rules.dora.kan_dora && self.revealed < self.dora_indicators.len() {
            let t = self.dora_indicators[self.revealed];
            self.revealed += 1;
            self.emit(Event::Dora { dora_indicator: t });
        }
    }

    fn flush_pending_dora(&mut self) {
        while self.pending_dora > 0 {
            self.pending_dora -= 1;
            self.reveal_dora();
        }
    }

    fn jikaze(&self, s: u8) -> TileKind {
        TileKind::new(27 + (s + self.n - self.oya) % self.n).expect("wind")
    }

    fn bakaze_kind(&self) -> TileKind {
        TileKind::new(27 + self.bakaze).expect("wind")
    }

    fn dora_kinds(&self) -> Vec<TileKind> {
        self.dora_indicators[..self.revealed]
            .iter()
            .map(|t| t.kind())
            .collect()
    }

    fn ura_tiles(&self) -> Vec<Tile> {
        let n = if self.rules.dora.kan_ura {
            self.revealed
        } else {
            1
        };
        self.ura_indicators[..n].to_vec()
    }

    fn break_ippatsu_all(&mut self) {
        for p in &mut self.players {
            p.ippatsu = false;
        }
    }

    // ------------------------------------------------------------ 和了の判定

    /// 和了の評価。`hand` は和了牌を含む門前の牌。`atozuke` の条件も確かめる。
    #[allow(clippy::too_many_arguments)]
    fn evaluate_win(
        &self,
        seat: u8,
        hand: &KindCounts,
        win: Tile,
        tsumo: bool,
        rinshan: bool,
        chankan: bool,
        houtei: bool,
    ) -> Option<WinResult> {
        self.evaluate_win_with(
            &self.rules,
            seat,
            hand,
            win,
            tsumo,
            rinshan,
            chankan,
            houtei,
        )
    }

    /// [`Self::evaluate_win`] をルール `rules` で（アリスでヒットしたリーチのみの出和了を役満にしないとき。段 F1-3）
    #[allow(clippy::too_many_arguments)]
    fn evaluate_win_with(
        &self,
        rules: &Rules,
        seat: u8,
        hand: &KindCounts,
        win: Tile,
        tsumo: bool,
        rinshan: bool,
        chankan: bool,
        houtei: bool,
    ) -> Option<WinResult> {
        let p = &self.players[usize::from(seat)];
        // Q34 の別の道：一部の色だけが効果 5 の種類の、その色の牌が手（ロンなら和了牌も）にあれば和了の形にならない
        if let Some(n) = &self.nuki_set
            && n.partial_dead != 0
            && (dead_held(Some(n), p, None) || (!tsumo && n.is_partial_dead(win)))
        {
            return None;
        }
        let r = self.evaluate_player(rules, p, seat, hand, win, tsumo, rinshan, chankan, houtei)?;
        if !self.rules.calls.atozuke && !p.closed() && !self.all_waits_have_yaku(seat, hand, win) {
            return None;
        }
        Some(r)
    }

    /// 席 `seat` の人の手が `p` だとしたときの和了の評価（白ポッチの和了牌を選ぶとき、ツモった牌を候補に替えた手で。段 F1-4）。
    /// 後付けの条件は見ない
    #[allow(clippy::too_many_arguments)]
    fn evaluate_player(
        &self,
        rules: &Rules,
        p: &Player,
        seat: u8,
        hand: &KindCounts,
        win: Tile,
        tsumo: bool,
        rinshan: bool,
        chankan: bool,
        houtei: bool,
    ) -> Option<WinResult> {
        let sets = p.sets();
        // 和了の状況は観測の新しい版（`Kyoku::win_situation`）と同じ関数で作る（FEVER_RULES_PLAN §25 の 2。式を 2 つにしない）
        let s = self.situation_for(p, seat, tsumo, rinshan, chankan, houtei);
        let ura: Vec<TileKind> = if p.riichi.is_some() {
            self.ura_tiles().iter().map(|t| t.kind()).collect()
        } else {
            Vec::new()
        };
        let dora = self.dora_kinds();
        // 牌の設定の卓（段 2 の T4）：赤 5・赤 7・虹 7 の今の翻は使わず、牌の効果 1 を効き所「翻」から（Q12：役の名前は TileDora）
        let set = !rules.tiles.set.is_empty();
        let aka = if set {
            0
        } else {
            p.aka_total() + u8::from(!tsumo && win.is_red())
        };
        let w = WinInput {
            rules,
            hand: *hand,
            win_tile: win.kind(),
            sets: &sets,
            tsumo,
            riichi: s.riichi,
            ippatsu: s.ippatsu,
            haitei: s.haitei,
            houtei: s.houtei,
            rinshan: s.rinshan,
            chankan: s.chankan,
            first_draw: s.first_draw,
            oya: seat == self.oya,
            bakaze: self.bakaze_kind(),
            jikaze: self.jikaze(seat),
            dora_indicators: &dora,
            ura_indicators: &ura,
            aka,
            kita: p.kita,
        };
        if set {
            // 牌の設定の卓の抜きの翻（段 2 の T4e、§5.5 の 4。役 `Kita` のまま、Q30）：抜いた牌 1 枚ごとの効果 4・5 の数の和。
            // `kita.dora_per_kita` は既定の 1 のまま（validate）なので、役の数え `kita × dora_per_kita` に和をそのまま入れる
            let table = crate::tile_table::TileTable::of(&rules.tiles);
            let nuki_han = table.site_sum(Site::Nuki, &p.pulled, &Position::default());
            let mut w = w;
            w.kita = u8::try_from(nuki_han).unwrap_or(u8::MAX);
            let extra = yaku::WinExtra {
                nuki: p.nuki,
                red_sevens: 0,
                rainbow_sevens: 0,
            };
            // 効果 1（ドラ）は、抜いた所の牌にも効く（§5.2。抜いた牌は `win_effect_tiles` に入る）
            let tiles = Self::win_effect_tiles(p, win, tsumo);
            let han = table.site_sum(Site::Han, &tiles, &Position::default());
            return yaku::evaluate_ext_with(&w, &extra, u8::try_from(han).unwrap_or(u8::MAX));
        }
        // 赤 7・虹 7（ロンの和了牌は手に入っていないので足す）
        let (red, rainbow) = p.seven_marks();
        let is7 = |v: Variant| !tsumo && win.variant() == v && win.kind().num() == Some(7);
        let extra = yaku::WinExtra {
            nuki: p.nuki,
            red_sevens: red + u8::from(is7(Variant::Red)),
            rainbow_sevens: rainbow + u8::from(is7(Variant::Rainbow)),
        };
        yaku::evaluate_ext(&w, &extra)
    }

    /// 和了者の牌の全部：手の中・鳴いた面子・抜いた牌（牌の設定の卓の `pulled`。翻〔§5.2〕にも祝儀〔§5.3、オーナー 2027-01-01 14:35〕にも
    /// 手の中の牌と同じに効く）・ロンの和了牌。今の形の卓は `pulled` が空
    fn win_effect_tiles(p: &Player, win: Tile, tsumo: bool) -> Vec<Tile> {
        let mut tiles = p.effect_tiles();
        tiles.extend(p.pulled.iter().copied());
        if !tsumo {
            tiles.push(win);
        }
        // 自動ツモで黒の牌に替えた効果 6 の牌（T6）：その牌のほかの効果も効く
        tiles.extend(p.auto_tsumo_from);
        tiles
    }

    /// 席 `seat` の人（手が `p`）の和了の状況（本物の和了の評価 `evaluate_player` と、観測の新しい版の `Kyoku::win_situation` の両方が使う）。
    /// 嶺上牌が最後のツモのときの海底は `wall.haitei_on_last_rinshan`（D-171 の 8）
    fn situation_for(
        &self,
        p: &Player,
        seat: u8,
        tsumo: bool,
        rinshan: bool,
        chankan: bool,
        houtei: bool,
    ) -> WinSituation {
        WinSituation {
            haitei: tsumo
                && self.live() == 0
                && (!rinshan || self.rules.wall.haitei_on_last_rinshan)
                && self.next_has_no_yokoku(seat),
            houtei,
            rinshan,
            chankan,
            first_draw: tsumo && !rinshan && self.uninterrupted && !p.first_discard_done,
            ippatsu: p.ippatsu,
            riichi: p.riichi.unwrap_or(RiichiKind::None),
            pao: p.pao.clone(),
        }
    }

    /// 席 `seat` がいまツモった牌を白ポッチとして和了するか（段 F1-4）：立直した人の白ポッチ（`pocchi.auto_tsumo_after_riichi`）、
    /// ダブルフィーバーの人の三元牌（`fever.double_sangen_as_pocchi`）
    fn drawn_as_pocchi(&self, seat: u8) -> Option<Tile> {
        let t = self.drawn?;
        if !self.rules.tiles.set.is_empty() {
            // 牌の設定の卓（段 2 の T6、§7）：立直した人が、効果 6（効き所「自動ツモ」）の付いた牌をツモった時。種類・色は問わない。
            // フィーバーは牌の設定の卓では使えない（validate）ので、三元牌の道はない
            self.players[usize::from(seat)].riichi?;
            let table = crate::tile_table::TileTable::of(&self.rules.tiles);
            return (table.site_sum(Site::AutoTsumo, &[t], &Position::default()) > 0).then_some(t);
        }
        if t.kind().index() < 31 || self.players[usize::from(seat)].riichi.is_none() {
            return None;
        }
        let pocchi = self.rules.pocchi.auto_tsumo_after_riichi && t.variant() == Variant::Pocchi;
        let sangen = self.rules.fever.double_sangen_as_pocchi
            && self.fever.is_some_and(|f| f.seat == seat && f.double);
        (pocchi || sangen).then_some(t)
    }

    /// 白ポッチとして和了するときの和了牌（Q-A8・Q-A29）：和了の形になる牌のすべて（5 枚目も）のうち、`pocchi.win_tile` で選ぶ。
    /// `max_with_alice` は裏ドラ・アリスまで数えた点が一番高い牌、`points_then_alice` は裏ドラまで（アリスなし）の点が一番高い牌で、
    /// 同じ点の中ではアリスまで数えた点が一番高い牌（2026-12-19）。どちらも、なお同じなら牌の番号の小さい方。
    /// 印は、その種類に赤があれば赤、なければふつうの牌（虹にはしない）
    fn pocchi_win_tile(&self, seat: u8, rinshan: bool) -> Option<Tile> {
        let drawn = self.drawn_as_pocchi(seat)?;
        if !self.rules.tiles.set.is_empty() {
            return self.auto_tsumo_win_tile(seat, drawn, rinshan);
        }
        let mut rest = self.players[usize::from(seat)].clone();
        rest.remove(drawn);
        let tiles = &self.rules.tiles;
        let first = self.rules.pocchi.win_tile == crate::rules::PocchiWinTile::PointsThenAlice;
        // 比べる値：(先に比べる点, 次に比べる点)。`max_with_alice` は 2 つとも、アリスまで数えた点
        let mut best: Option<((i32, i32), Tile)> = None;
        for k in agari::mask_kinds(self.forms.waits_with_fifth(&rest.c, rest.melds.is_empty())) {
            let reds = match k.num() {
                Some(5) => &tiles.red_fives,
                Some(7) => &tiles.red_sevens,
                _ => &RedFives { m: 0, p: 0, s: 0 },
            };
            let red = [reds.m, reds.p, reds.s]
                .get(k.index() / 9)
                .is_some_and(|&n| n > 0);
            let t = if red {
                Tile::with_variant(k, Variant::Red).expect("a red five or seven")
            } else {
                Tile::plain(k)
            };
            let mut p = rest.clone();
            p.add(t);
            let Some(r) =
                self.evaluate_player(&self.rules, &p, seat, &p.c, t, true, rinshan, false, false)
            else {
                continue;
            };
            let hits = self.alice_for(&p, t, true).map_or(0, |a| a.hits);
            let gain = self.hora_gain(seat, None, &r, None, true, hits).0[usize::from(seat)];
            let key = if first {
                let plain = self.hora_gain(seat, None, &r, None, true, 0).0[usize::from(seat)];
                (plain, gain)
            } else {
                (gain, gain)
            };
            if best.is_none_or(|(g, _)| key > g) {
                best = Some((key, t));
            }
        }
        best.map(|(_, t)| t)
    }

    /// 牌の設定の卓の自動ツモの和了牌（段 2 の T6、CUSTOM_TILES_PLAN §7）。候補は、和了の形になる種類（手に 4 枚ある種類の 5 枚目も。
    /// 今の白ポッチと同じ `waits_with_fifth`）の**黒の牌**（色がなく〔`Plain`〕、効果の付いていない牌）だけ。牌の表に黒の牌が 0 枚の種類と、
    /// 黒の牌に効果のある種類は候補にしない（Q20 の答え）。選び方（要件 §4.5）は、1. 和了の点（裏ドラを含む）が一番高いもの、
    /// 2. 同じなら、和了者の祝儀が一番多いもの、3. それでも同じなら、牌の並び順（1m から）で先のもの。
    /// 効果 6 の牌そのもののほかの効果は、どの候補でも同じだけ付く（[`Player::auto_tsumo_from`]）。候補がなければ None で、ふつうのツモとして続ける（Q21 の答え）
    fn auto_tsumo_win_tile(&self, seat: u8, drawn: Tile, rinshan: bool) -> Option<Tile> {
        let table = crate::tile_table::TileTable::of(&self.rules.tiles);
        let s = usize::from(seat);
        let mut rest = self.players[s].clone();
        rest.remove(drawn);
        rest.auto_tsumo_from = Some(drawn);
        let mut best: Option<((i32, i32), Tile)> = None;
        for k in agari::mask_kinds(self.forms.waits_with_fifth(&rest.c, rest.melds.is_empty())) {
            let t = Tile::plain(k);
            if table.count(k, Variant::Plain) == 0 || !table.effects_of(t).is_empty() {
                continue;
            }
            let mut p = rest.clone();
            p.add(t);
            let Some(r) =
                self.evaluate_player(&self.rules, &p, seat, &p.c, t, true, rinshan, false, false)
            else {
                continue;
            };
            // 点と祝儀は本物の和了（`win_payment`・`hora_chips`）と同じ数え方：新しいアリスのヒットは祝儀だけ、今のアリスは点
            let hits = self.alice_for(&p, t, true).map_or(0, |a| a.hits);
            let point_hits = if self.rules.alice.enabled { hits } else { 0 };
            let points = self.hora_gain(seat, None, &r, None, true, point_hits).0[s];
            let chips = if self.rules.chips.enabled {
                let alice_hits = if self.rules.alice.new_alice() {
                    hits
                } else {
                    0
                };
                let tiles = Self::win_effect_tiles(&p, t, true);
                let ct = score::ChipTiles {
                    table: &table,
                    tiles: &tiles,
                    pos: Position {
                        score: self.scores[s],
                    },
                };
                score::hora_chips_alice(
                    &self.rules,
                    self.n,
                    seat,
                    None,
                    &r,
                    p.closed(),
                    Some(&ct),
                    alice_hits,
                )
                .0[s]
            } else {
                0
            };
            // 種類は 1m からの順に見るので、同じ値の時は先の牌が残る
            if best.is_none_or(|(g, _)| (points, chips) > g) {
                best = Some(((points, chips), t));
            }
        }
        best.map(|(_, t)| t)
    }

    /// ツモ和了の和了牌。天和で `yakuman.tenhou_win_tile = "best"` なら、手牌14枚のうち
    /// 点数（基本点）が最も高くなる牌（同じならツモった牌、次に牌の順で先の牌）。
    fn tsumo_win_tile(&self, seat: u8, rinshan: bool) -> Tile {
        if let Some(t) = self.pocchi_win_tile(seat, rinshan) {
            return t;
        }
        let drawn = self.drawn.expect("drawn");
        if self.rules.yakuman.tenhou_win_tile != TenhouWinTile::Best {
            return drawn;
        }
        let p = &self.players[usize::from(seat)];
        let eval = |t: Tile| self.evaluate_win(seat, &p.c, t, true, rinshan, false, false);
        let Some(first) = eval(drawn) else {
            return drawn;
        };
        if !first.yaku.iter().any(|i| i.yaku == Yaku::Tenhou) {
            return drawn;
        }
        let mut best = (first.base, drawn);
        let mut tiles = p.tiles();
        tiles.dedup();
        for t in tiles {
            if let Some(r) = eval(t)
                && r.base > best.0
            {
                best = (r.base, t);
            }
        }
        best.1
    }

    /// 後付けなし：13枚の形のすべての待ちで、手の形・場風・自風だけで役が付くか
    fn all_waits_have_yaku(&self, seat: u8, hand: &KindCounts, win: Tile) -> bool {
        let p = &self.players[usize::from(seat)];
        let mut before = *hand;
        before[win.kind().index()] -= 1;
        let waits = self.forms.waits(&before, false);
        let sets = p.sets();
        agari::mask_kinds(waits).all(|w| {
            let mut h = before;
            h[w.index()] += 1;
            let input = WinInput {
                rules: &self.rules,
                hand: h,
                win_tile: w,
                sets: &sets,
                tsumo: false,
                riichi: RiichiKind::None,
                ippatsu: false,
                haitei: false,
                houtei: false,
                rinshan: false,
                chankan: false,
                first_draw: false,
                oya: seat == self.oya,
                bakaze: self.bakaze_kind(),
                jikaze: self.jikaze(seat),
                dora_indicators: &[],
                ura_indicators: &[],
                aka: 0,
                kita: 0,
            };
            yaku::evaluate(&input).is_some()
        })
    }

    /// 鳴いた手（チー・ポン・大明槓・加槓のどれかがある席）の今の形：役牌（三元牌・場風・自風）の鳴きがあるか、
    /// 聴牌か、ロンで役が付く待ちがあるか（ドラは役に数えない。今の立直・場の状態で判定する。フリテンは見ない）。
    /// 鳴いていなければ `None`。学習の統計「鳴いた後に役がない形になった割合」に使う（RL_TRAINING §12）
    pub fn open_hand_end(&self, seat: u8) -> Option<OpenHandEnd> {
        let p = &self.players[usize::from(seat)];
        let open: Vec<&Meld> = p
            .melds
            .iter()
            .filter(|m| m.kind != MeldKind::Ankan)
            .collect();
        if open.is_empty() {
            return None;
        }
        let yakuhai =
            |k: TileKind| k.index() >= 31 || k == self.bakaze_kind() || k == self.jikaze(seat);
        let yakuhai_call = open
            .iter()
            .any(|m| m.kind != MeldKind::Chi && yakuhai(m.tiles[0].kind()));
        let total: u32 = p.c.iter().map(|&x| u32::from(x)).sum();
        if total % 3 != 1 {
            return Some(OpenHandEnd {
                yakuhai_call,
                tenpai: false,
                yaku_wait: false,
            });
        }
        let waits = self.forms.waits(&p.c, false);
        let yaku_wait = agari::mask_kinds(waits).any(|w| {
            let mut h = p.c;
            h[w.index()] += 1;
            self.evaluate_win(seat, &h, Tile::plain(w), false, false, false, false)
                .is_some_and(|r| r.yakuman > 0 || r.yaku_han() > 0)
        });
        Some(OpenHandEnd {
            yakuhai_call,
            tenpai: waits != 0,
            yaku_wait,
        })
    }

    /// 他家の牌でロンできるか（`chankan`：槍槓・北抜きへのロンで槍槓が付く場合）
    fn ron_result(&self, seat: u8, tile: Tile, chankan: bool, houtei: bool) -> Option<WinResult> {
        let p = &self.players[usize::from(seat)];
        // フィーバーの人はフリテンにならない（自分の河・見逃しのどちらでも。FS §6、FEVER_RULES_PLAN §14.2 の 4）
        let fever_seat = self.fever.is_some_and(|f| f.seat == seat);
        if p.waits & (1 << tile.kind().index()) == 0 || (p.furiten() && !fever_seat) {
            return None;
        }
        let mut h = p.c;
        h[tile.kind().index()] += 1;
        self.evaluate_win(seat, &h, tile, false, false, chankan, houtei)
    }

    /// 他家の牌で国士無双をロンできるか（暗槓〔`yakuman.kokushi_ron_on_ankan`〕・抜きドラ〔`kita.ron_on_kita_hands`〕）
    fn kokushi_ron(&self, seat: u8, tile: Tile, chankan: bool) -> bool {
        self.players[usize::from(seat)].melds.is_empty()
            && self
                .ron_result(seat, tile, chankan, false)
                .is_some_and(|r| {
                    r.yaku
                        .iter()
                        .any(|y| matches!(y.yaku, Yaku::Kokushi | Yaku::Kokushi13))
                })
    }

    // ------------------------------------------------------------ 合法手

    fn compute_options(&self) -> Vec<(u8, Vec<Action>)> {
        match &self.phase {
            Phase::Turn {
                actor,
                rinshan,
                after_call,
            } => vec![(*actor, self.turn_options(*actor, *rinshan, *after_call))],
            Phase::Respond {
                kind,
                actor,
                tile,
                riichi_pending,
                houtei,
            } => self.respond_options(*kind, *actor, *tile, *riichi_pending, *houtei),
            Phase::Done => Vec::new(),
        }
    }

    fn kuikae_ok(&self, forbidden: u64, t: Tile) -> bool {
        forbidden & (1 << t.kind().index()) == 0
    }

    fn turn_options(
        &self,
        actor: u8,
        rinshan: bool,
        after_call: Option<(u64, MeldKind)>,
    ) -> Vec<Action> {
        let rules = &self.rules;
        let p = &self.players[usize::from(actor)];
        let mut out = Vec::new();
        let kita_mode = rules.kita.mode == KitaMode::Nukidora;
        // 抜きドラの牌で、手に持っているもの（種類の順）
        // 牌の設定の卓（段 2 の T4e）は、種類でなく牌（種類 × 印）で抜く。今の形の卓の種類の一覧は空にする
        let set = self.nuki_set.as_ref();
        let held_nuki: Vec<TileKind> = if set.is_some() {
            Vec::new()
        } else {
            TileKind::all()
                .filter(|&k| kita_mode && p.c[k.index()] > 0 && rules.kita.is_nuki_tile(k))
                .collect()
        };
        let held_pai: Vec<Tile> = set.map_or_else(Vec::new, |n| {
            p.distinct_tiles()
                .into_iter()
                .filter(|&t| n.is_nuki(t))
                .collect()
        });
        if let Some((forbidden, kind)) = after_call {
            // 鳴いた後：打牌（喰い替えの牌を除く）、北抜き（ポンの後、ルールで許すとき）
            // 抜けるか・切れる牌の種類は観測（OBS_V3_DESIGN §J.11 の (a)）と同じ関数で
            let wall_ok = self.can_rinshan_on_turn(rules.kita.on_haitei);
            if let Some(n) = set {
                let kita_ok = kind == MeldKind::Pon
                    && rules.kita.after_pon
                    && !held_pai.is_empty()
                    && wall_ok;
                if kita_ok {
                    out.extend(held_pai.iter().map(|&t| Action::KitaPai(t)));
                }
                let mut cands: Vec<(Tile, bool)> = p
                    .distinct_tiles()
                    .into_iter()
                    .filter(|&t| self.kuikae_ok(forbidden, t))
                    .map(|t| (t, false))
                    .collect();
                set_nuki_discard_filter(rules, n, &mut cands, kita_ok, true);
                out.extend(cands.into_iter().map(|(t, _)| Action::Dahai {
                    tile: t,
                    tsumogiri: false,
                }));
                out.sort();
                return out;
            }
            let kita_ok =
                kita_mode && kita_after_call_ok(rules, kind == MeldKind::Pon, &p.c, wall_ok);
            if kita_ok {
                out.extend(held_nuki.iter().map(|&k| Action::nuki(k)));
            }
            let tiles = p.distinct_tiles();
            let kinds = tiles
                .iter()
                .filter(|&&t| self.kuikae_ok(forbidden, t))
                .fold(0u64, |m, t| m | 1 << t.kind().index());
            let ok = nuki_discard_filter(rules, kinds, kita_ok, true);
            for t in tiles
                .into_iter()
                .filter(|t| ok >> t.kind().index() & 1 == 1)
            {
                out.push(Action::Dahai {
                    tile: t,
                    tsumogiri: false,
                });
            }
            out.sort();
            return out;
        }
        let drawn = self.drawn.expect("drawn tile after tsumo");
        // フィーバーの後、フィーバーの人でない席はツモ切りだけ（抜きドラの牌・白ポッチも。和了・立直・槓・抜きなし。Q-A10、FS §6）
        if self.fever.is_some_and(|f| f.seat != actor) {
            return vec![Action::Dahai {
                tile: drawn,
                tsumogiri: true,
            }];
        }
        // 白ポッチ（ダブルフィーバーの人は三元牌も）のツモ和了は自動（選択肢を 1 つにする。FS §2、Q-A11 の A）
        if self.pocchi_win_tile(actor, rinshan).is_some() {
            return vec![Action::Tsumo];
        }
        let live = self.live();
        // ツモ和了。フリテンアガリ禁止（`calls.furiten_tsumo = false`）ならフリテンの間は出さない（フィーバーの人はフリテンにならない）
        let tsumo_ok = rules.calls.furiten_tsumo
            || self.fever.is_some()
            || !p.tsumo_furiten(&self.forms, drawn);
        if tsumo_ok
            && self
                .evaluate_win(actor, &p.c, drawn, true, rinshan, false, false)
                .is_some()
        {
            // フィーバーの人の和了は自動（選択肢を 1 つにする。Q-A11 の A）。立直の後の和了は見送れない（`riichi.auto_win_after_riichi`）
            if self.fever.is_some() || (p.riichi.is_some() && rules.riichi.auto_win_after_riichi) {
                return vec![Action::Tsumo];
            }
            out.push(Action::Tsumo);
        }
        // 九種九牌
        if rules.draws.kyushu_kyuhai && self.uninterrupted && !p.first_discard_done && !rinshan {
            let kinds = TileKind::all()
                .filter(|k| k.is_terminal_or_honor() && p.c[k.index()] > 0)
                .count();
            if kinds >= 9 {
                out.push(Action::Kyushu);
            }
        }
        let kan_ok = self.kan_total() < 4
            && self.can_rinshan_on_turn(rules.calls.kan_on_haitei)
            && self.kan_column_ok();
        let riichi = p.riichi.is_some();
        // 暗槓
        if kan_ok {
            // 手に 4 枚以上（5 枚以上の牌がある卓では 5 枚持ちも。4 枚を槓にして残りは手に残る。CUSTOM_TILES_PLAN §4.2）
            for k in TileKind::all().filter(|k| p.c[k.index()] >= 4) {
                // 抜きドラの牌の暗槓（`kita.ankan_north`）
                if set.is_none()
                    && kita_mode
                    && rules.kita.is_nuki_tile(k)
                    && !rules.kita.ankan_north
                {
                    continue;
                }
                // 牌の設定の卓（Q28）：抜ける牌を入れない 4 枚がある時だけ（槓にする 4 枚は `ankan_pick` が抜ける牌を除いて選ぶ）
                if let Some(n) = set
                    && !rules.kita.ankan_north
                    && p.tiles_of(k).iter().filter(|t| !n.is_nuki(**t)).count() < 4
                {
                    continue;
                }
                if riichi && !self.riichi_ankan_ok(actor, k, drawn) {
                    continue;
                }
                out.push(Action::Ankan(k));
            }
            // 加槓
            if !riichi {
                for m in p.melds.iter().filter(|m| m.kind == MeldKind::Pon) {
                    let k = m.tiles[0].kind();
                    // 手の 4 枚目（印の付いた牌ならその牌）。5 枚以上の牌がある卓で手に 2 枚以上ある時は、違う牌ごとに 1 つ
                    // （CUSTOM_TILES_PLAN §4.2。4 枚までの卓は手に 1 枚だけなので今のまま）
                    let tiles = p.tiles_of(k);
                    if tiles.len() <= 1 {
                        if let Some(&t) = tiles.first() {
                            out.push(Action::Kakan(t));
                        }
                    } else {
                        let mut seen: Vec<Tile> = Vec::new();
                        for t in tiles {
                            if !seen.contains(&t) {
                                seen.push(t);
                                out.push(Action::Kakan(t));
                            }
                        }
                    }
                }
            }
        }
        // 抜きドラ（立直後は、ツモった牌だけ）
        let nuki: Vec<TileKind> = if self.can_rinshan_on_turn(rules.kita.on_haitei) {
            held_nuki
                .into_iter()
                .filter(|&k| {
                    !riichi
                        || (rules.kita.after_riichi == KitaAfterRiichi::DrawnOnly
                            && drawn == Tile::nuki(k))
                })
                .collect()
        } else {
            Vec::new()
        };
        // 牌の設定の卓（T4e）：牌で。立直の後はツモった牌だけ
        let pai: Vec<Tile> = if set.is_some() && self.can_rinshan_on_turn(rules.kita.on_haitei) {
            held_pai
                .into_iter()
                .filter(|&t| {
                    !riichi || (rules.kita.after_riichi == KitaAfterRiichi::DrawnOnly && drawn == t)
                })
                .collect()
        } else {
            Vec::new()
        };
        let kita_ok = !nuki.is_empty() || !pai.is_empty();
        // フィーバーの人は選ばない（元の文「誰も選択の余地がない」、`fever.auto_kan_kita`、オーナー 2026-12-18）：できる暗槓は必ず行い、抜きドラの牌は必ず抜く。
        // 抜きドラの牌は暗槓できない（`kita.ankan_north = false`）ので、2 つが同時に出ることはない
        if rules.fever.auto_kan_kita && self.fever.is_some_and(|f| f.seat == actor) {
            if let Some(&a) = out.iter().find(|a| matches!(a, Action::Ankan(_))) {
                return vec![a];
            }
            if let Some(&k) = nuki.first() {
                return vec![Action::nuki(k)];
            }
            if let Some(&t) = pai.first() {
                return vec![Action::KitaPai(t)];
            }
        }
        out.extend(nuki.iter().map(|&k| Action::nuki(k)));
        out.extend(pai.iter().map(|&t| Action::KitaPai(t)));
        // 打牌（立直中はツモ切りだけ）
        let mut discards: Vec<(Tile, bool)> = Vec::new();
        if riichi {
            discards.push((drawn, true));
        } else {
            let mut rest = p.clone();
            rest.remove(drawn);
            for t in rest.distinct_tiles() {
                discards.push((t, false));
            }
            discards.push((drawn, true));
        }
        // 抜きドラの決まり（観測と同じ関数。立直中にツモった北を抜けないときは、ほかに切れる牌がないので切れる）
        if let Some(n) = set {
            set_nuki_discard_filter(rules, n, &mut discards, kita_ok, false);
        } else {
            let kinds = discards
                .iter()
                .fold(0u64, |m, (t, _)| m | 1 << t.kind().index());
            let ok = nuki_discard_filter(rules, kinds, kita_ok, false);
            discards.retain(|(t, _)| ok >> t.kind().index() & 1 == 1);
        }
        // 立直
        let can_riichi = !riichi
            && p.closed()
            && self.scores[usize::from(actor)] >= rules.riichi.min_points
            && (!rules.riichi.requires_draw || live >= usize::from(self.n));
        for &(t, tsumogiri) in &discards {
            if can_riichi {
                let mut c = p.c;
                c[t.kind().index()] -= 1;
                let tenpai = self.forms.is_tenpai(&c, p.melds.is_empty())
                    && !dead_held(set, p, Some(t))
                    && (rules.riichi.pure_karaten_riichi
                        || self.forms.waits(&c, p.melds.is_empty()) != 0);
                let furiten_ok = rules.riichi.furiten_riichi
                    || self.forms.waits(&c, p.melds.is_empty())
                        & (p.discard_mask | (1 << t.kind().index()))
                        == 0;
                if tenpai && furiten_ok {
                    out.push(Action::Reach { tile: t, tsumogiri });
                }
            }
            out.push(Action::Dahai { tile: t, tsumogiri });
        }
        out.sort();
        out.dedup();
        out
    }

    /// 立直後の暗槓：ツモった牌での暗槓で、待ちが変わらない（`form_unchanged` なら面子の取り方も）
    fn riichi_ankan_ok(&self, actor: u8, k: TileKind, drawn: Tile) -> bool {
        let rule = self.rules.riichi.ankan_after_riichi;
        if rule == RiichiAnkan::Forbidden || drawn.kind() != k {
            return false;
        }
        let p = &self.players[usize::from(actor)];
        let mut before = p.c;
        before[k.index()] -= 1;
        let w_before = self.forms.waits(&before, p.melds.is_empty());
        let mut after = before;
        after[k.index()] -= 3;
        let w_after = self.forms.standard_waits(&after);
        if w_before != w_after || w_before == 0 {
            return false;
        }
        if rule == RiichiAnkan::FormUnchanged {
            for w in agari::mask_kinds(w_before) {
                let mut h = before;
                h[w.index()] += 1;
                if !self.forms.is_standard_agari(&h) {
                    return false; // 七対子などの形
                }
                if !self.forms.koutsu_in_every_decomp(&h, k) {
                    return false;
                }
            }
        }
        true
    }

    fn respond_options(
        &self,
        kind: RespondKind,
        actor: u8,
        tile: Tile,
        riichi_pending: bool,
        houtei: bool,
    ) -> Vec<(u8, Vec<Action>)> {
        let rules = &self.rules;
        let mut out = Vec::new();
        let k = tile.kind();
        let ki = k.index();
        // フィーバーになる立直の宣言牌は、ポン・大明槓・チーできない（ロンはできる。Q-A27 の B）
        let fever_declaration = riichi_pending && self.fever_trigger(actor, None).is_some();
        // スピードアップモードの並べて進める打牌（鳴くと次の人に予告牌を取り置く）
        let speed_parallel = rules.speed.enabled
            && kind == RespondKind::Discard
            && self.speed_parallel(actor, riichi_pending, houtei);
        for off in 1..self.n {
            let s = (actor + off) % self.n;
            // フィーバーの後、フィーバーの人でない席は応じない（ロン・鳴きなし。Q-A10）
            if self.fever.is_some_and(|f| f.seat != s) {
                continue;
            }
            let p = &self.players[usize::from(s)];
            let mut opts = Vec::new();
            // ロン
            let can_ron = match kind {
                RespondKind::Discard => {
                    (if self.nuki_set.is_some() {
                        !self.nuki_pai(tile)
                    } else {
                        !rules.kita.is_nuki_tile(k)
                    } || rules.kita.ron_on_discard)
                        && self.ron_result(s, tile, false, houtei).is_some()
                }
                RespondKind::Kakan => self.ron_result(s, tile, true, false).is_some(),
                RespondKind::Kita => {
                    let chankan = rules.kita.ron_counts_as_chankan;
                    rules.kita.ron_on_kita
                        && match rules.kita.ron_on_kita_hands {
                            RonOnKitaHands::Any => {
                                self.ron_result(s, tile, chankan, false).is_some()
                            }
                            RonOnKitaHands::KokushiOnly => self.kokushi_ron(s, tile, chankan),
                        }
                }
                RespondKind::Ankan => {
                    rules.yakuman.kokushi_ron_on_ankan && self.kokushi_ron(s, tile, true)
                }
            };
            if can_ron {
                // フィーバーの人のロンは自動（ほかの席はフィーバーの後は応じないので、ここに来るのはフィーバーの人だけ）。
                // 立直の後のロンは見送れない（`riichi.auto_win_after_riichi`）
                if self.fever.is_some()
                    || (self.players[usize::from(s)].riichi.is_some()
                        && rules.riichi.auto_win_after_riichi)
                {
                    out.push((s, vec![Action::Ron]));
                    continue;
                }
                opts.push(Action::Ron);
            }
            // 鳴き（打牌だけ。立直中・河底（ルールで許さない場合）・四槓散了になる打牌（`draws.suukaikan_ron_only`。D-095）は不可）
            let suukaikan_discard =
                self.suukaikan_pending && rules.draws.suukaikan && rules.draws.suukaikan_ron_only;
            if kind == RespondKind::Discard
                && !suukaikan_discard
                && !fever_declaration
                && p.riichi.is_none()
                && (!houtei || rules.calls.haitei_call)
                // スピードアップモードでは「河底の打牌」（上の行）だけで見る（山の残り 0 でも、次の人が予告牌を持てば河底でない）
                && (rules.speed.enabled || self.live() > 0 || rules.calls.haitei_call)
            {
                let n = p.c[ki];
                // 捨てられた抜きドラの牌のポン・大明槓（`kita.pon_north`・`kita.daiminkan_north`）
                let nuki = match &self.nuki_set {
                    // 牌の設定の卓（Q28）：抜ける牌が入る面子だけに効かせる。手から出す牌は下で絞る
                    Some(_) => self.nuki_pai(tile),
                    None => rules.kita.mode == KitaMode::Nukidora && rules.kita.is_nuki_tile(k),
                };
                let can_pon = !nuki || rules.kita.pon_north;
                let can_daiminkan = (!nuki || rules.kita.daiminkan_north)
                    && self.nuki_set.as_ref().is_none_or(|ns| {
                        rules.kita.daiminkan_north
                            || p.tiles_of(k).iter().filter(|t| !ns.is_nuki(**t)).count() >= 3
                    });
                if can_daiminkan
                    && n >= 3
                    && self.kan_total() < 4
                    // 予告牌を取り置くなら、嶺上・カンドラの列は取り置いた後の山の残りで見る（Q-速-4 の 2 の答え a）
                    && if speed_parallel && self.speed_reserves(actor, s, true) {
                        let live = self.live() - 1;
                        live > 0
                            && self.rinshan_left()
                            && (!self.fixed_rinshan()
                                || live >= 2
                                || rules.wall.kan_dora_column_drawn
                                    == KanDoraColumnDrawn::KanWithoutDora)
                    } else {
                        self.can_rinshan() && self.kan_column_ok()
                    }
                {
                    opts.push(Action::Daiminkan);
                }
                if can_pon && n >= 2 {
                    for (a, b) in self.pon_pairs(p, k) {
                        // 牌の設定の卓（Q28）：`kita.pon_north` でなければ、抜ける牌を出すポンはない
                        if !rules.kita.pon_north && (self.nuki_pai(a) || self.nuki_pai(b)) {
                            continue;
                        }
                        // 喰い替えで切る牌がなくなるポンはできない
                        let mut rest = p.clone();
                        rest.remove(a);
                        rest.remove(b);
                        let forbidden = self.kuikae_mask(k, None);
                        if rest
                            .distinct_tiles()
                            .iter()
                            .any(|t| self.kuikae_ok(forbidden, *t))
                        {
                            opts.push(Action::Pon(a, b));
                        }
                    }
                }
                if rules.calls.chi && s == self.next_seat(actor) && ki < 27 {
                    for (a, b) in self.chi_pairs(p, k) {
                        let mut rest = p.clone();
                        rest.remove(a);
                        rest.remove(b);
                        let forbidden = self.kuikae_mask(k, Some((a.kind(), b.kind())));
                        if rest
                            .distinct_tiles()
                            .iter()
                            .any(|t| self.kuikae_ok(forbidden, *t))
                        {
                            opts.push(Action::Chi(a, b));
                        }
                    }
                }
            }
            let decl = kind == RespondKind::Discard
                && houtei
                && rules.draws.noten_declaration
                && self.forms.is_tenpai(&p.c, p.melds.is_empty())
                && !dead_held(self.nuki_set.as_ref(), p, None);
            if !opts.is_empty() || decl {
                opts.push(Action::Pass);
                if decl {
                    opts.push(Action::PassNoten);
                }
                opts.sort();
                out.push((s, opts));
            }
        }
        // 河底の打牌者のノーテン宣言（フィーバーの後はフィーバーの人だけ）
        if kind == RespondKind::Discard
            && houtei
            && rules.draws.noten_declaration
            && self.fever.is_none_or(|f| f.seat == actor)
        {
            let p = &self.players[usize::from(actor)];
            if self.forms.is_tenpai(&p.c, p.melds.is_empty())
                && !dead_held(self.nuki_set.as_ref(), p, None)
            {
                out.push((actor, vec![Action::DeclareTenpai, Action::DeclareNoten]));
            }
        }
        out.sort_by_key(|(s, _)| *s);
        out
    }

    fn pon_pairs(&self, p: &Player, k: TileKind) -> Vec<(Tile, Tile)> {
        // 手の中の 2 枚の組（印の違う牌は別の組。組の中は牌の順）
        let held = p.tiles_of(k);
        let mut v = Vec::new();
        for (i, &a) in held.iter().enumerate() {
            for &b in &held[i + 1..] {
                v.push((a, b));
            }
        }
        v.sort();
        v.dedup();
        v
    }

    fn chi_pairs(&self, p: &Player, k: TileKind) -> Vec<(Tile, Tile)> {
        let i = k.index();
        let num = i % 9;
        let mut v = Vec::new();
        let mut variants = |a: usize, b: usize| {
            let ka = TileKind::new(a as u8).expect("kind");
            let kb = TileKind::new(b as u8).expect("kind");
            let ta: Vec<Tile> = p
                .distinct_tiles()
                .into_iter()
                .filter(|t| t.kind() == ka)
                .collect();
            let tb: Vec<Tile> = p
                .distinct_tiles()
                .into_iter()
                .filter(|t| t.kind() == kb)
                .collect();
            for x in &ta {
                for y in &tb {
                    v.push((*x, *y));
                }
            }
        };
        if num >= 2 {
            variants(i - 2, i - 1);
        }
        if (1..=7).contains(&num) {
            variants(i - 1, i + 1);
        }
        if num <= 6 {
            variants(i + 1, i + 2);
        }
        v.sort();
        v
    }

    /// 鳴いた直後に切れない種類（ビット）
    fn kuikae_mask(&self, called: TileKind, chi: Option<(TileKind, TileKind)>) -> u64 {
        kuikae_forbidden(&self.rules, called, chi)
    }

    // ------------------------------------------------------------ 遷移：手番

    fn apply_turn(&mut self, actor: u8, a: Action, rinshan: bool) {
        // 大明槓の責任払いは、その補充のツモでの和了だけ（暗槓・加槓・抜き・打牌の後は消す）
        if a != Action::Tsumo {
            self.daiminkan_liable = None;
        }
        match a {
            Action::Tsumo => {
                let t = self.tsumo_win_tile(actor, rinshan);
                self.hora(&[actor], None, t, rinshan, false, false);
            }
            Action::Kyushu => self.abortive(RyukyokuReason::KyushuKyuhai, Some(actor)),
            Action::Dahai { tile, tsumogiri } => self.discard(actor, tile, tsumogiri, false),
            Action::Reach { tile, tsumogiri } => self.discard(actor, tile, tsumogiri, true),
            Action::Ankan(k) => self.ankan(actor, k),
            Action::Kakan(t) => self.kakan(actor, t),
            // D-148：AI・ボットの北抜きは、ツモった牌が北ならツモった北
            Action::Kita => {
                let tsumogiri = self.drawn == Some(Tile::plain(north()));
                self.kita(actor, north(), tsumogiri, rinshan)
            }
            Action::KitaFrom { tsumogiri } => self.kita(actor, north(), tsumogiri, rinshan),
            Action::KitaTile(k) => {
                let tsumogiri = self.drawn == Some(Tile::nuki(k));
                self.kita(actor, k, tsumogiri, rinshan)
            }
            Action::KitaTileFrom { kind, tsumogiri } => self.kita(actor, kind, tsumogiri, rinshan),
            // 牌の設定の卓（T4e）：牌で抜く。AI・ボットは、ツモった牌がその牌ならツモった牌
            Action::KitaPai(t) => {
                let tsumogiri = self.drawn == Some(t);
                self.kita_pai(actor, t, tsumogiri, rinshan)
            }
            Action::KitaPaiFrom { tile, tsumogiri } => {
                self.kita_pai(actor, tile, tsumogiri, rinshan)
            }
            other => panic!("{other} is not a turn action"),
        }
    }

    fn discard(&mut self, actor: u8, tile: Tile, tsumogiri: bool, riichi: bool) {
        if riichi {
            let fever = self.fever_trigger(actor, Some(tile));
            // 観測の新しい版の `riichi_kind_if_declared` と同じ式（FEVER_RULES_PLAN §25 の 3）
            let kind = self.riichi_kind_if_declared(actor);
            self.players[usize::from(actor)].riichi = Some(kind);
            self.emit(Event::Reach { actor, fever });
        }
        // 河底：山の残り 0 で、次にツモる人が予告牌を持っていない（今の卓では予告牌はない）
        let houtei = self.live() == 0 && self.next_has_no_yokoku(actor);
        {
            let p = &mut self.players[usize::from(actor)];
            // 一発は立直の宣言から、次の自分の打牌まで
            p.ippatsu = riichi;
            p.remove(tile);
            p.discards.push(tile);
            p.discard_mask |= 1 << tile.kind().index();
            // 么九牌の数え方：`tiles.seven_as_nine` の 7 は 9 とみなす（流し役満、D-171）
            if !self.forms.is_yaochu_tile(tile.kind()) {
                p.nagashi = false;
            }
            p.furiten_temp = false;
            p.first_discard_done = true;
            p.update_waits(&self.forms);
        }
        // Q34 の別の道（一部の色だけが効果 5 の種類）：その色の牌を持つ間は待ちがない
        if dead_held(
            self.nuki_set.as_ref(),
            &self.players[usize::from(actor)],
            None,
        ) {
            self.players[usize::from(actor)].waits = 0;
        }
        // 立直している他家には、この牌は現物になる（ロンしなければ。現物の計算、D-087）
        let bit = 1u64 << tile.kind().index();
        for (i, q) in self.players.iter_mut().enumerate() {
            if i != usize::from(actor) && q.riichi.is_some() {
                q.riichi_passed |= bit;
            }
        }
        self.drawn = None;
        if self.uninterrupted && self.discard_total < usize::from(self.n) {
            self.first_winds.push(tile.kind());
        }
        self.discard_total += 1;
        self.emit(Event::Dahai {
            actor,
            pai: tile,
            tsumogiri,
        });
        // 後めくりのカンドラ：打牌の直後（ankan_immediate_after_pass なら打牌が通った後。resolve_respond）
        if self.rules.dora.kan_dora_timing != KanDoraTiming::AnkanImmediateAfterPass {
            self.flush_pending_dora();
        }
        self.phase = Phase::Respond {
            kind: RespondKind::Discard,
            actor,
            tile,
            riichi_pending: riichi,
            houtei,
        };
    }

    fn after_kan_dora(&mut self, kind: MeldKind) {
        // 前の槓の後めくりのドラは、次の槓の前にめくる
        self.flush_pending_dora();
        let immediate = match self.rules.dora.kan_dora_timing {
            KanDoraTiming::AllImmediate => true,
            KanDoraTiming::AllDelayed => false,
            KanDoraTiming::AnkanImmediate | KanDoraTiming::AnkanImmediateAfterPass => {
                kind == MeldKind::Ankan
            }
        };
        if immediate {
            self.reveal_dora();
        } else {
            self.pending_dora += 1;
        }
    }

    fn interrupt(&mut self) {
        self.uninterrupted = false;
        self.break_ippatsu_all();
    }

    fn ankan(&mut self, actor: u8, k: TileKind) {
        let mut held = self.players[usize::from(actor)].tiles_of(k);
        // 牌の設定の卓（Q28）：`kita.ankan_north` でなければ、抜ける牌を槓に入れない（選択肢は、入れない 4 枚がある時だけ出る）
        if let Some(n) = &self.nuki_set
            && !self.rules.kita.ankan_north
        {
            held.retain(|t| !n.is_nuki(*t));
        }
        let tiles = ankan_tiles(held);
        // D-146：ツモった牌が槓の 4 枚に入るなら、4 枚目はツモった牌（4 枚ちょうどなら、ツモった牌の種類が槓の種類か、と同じ）
        let tsumogiri = self.drawn.is_some_and(|d| tiles.contains(&d));
        {
            let p = &mut self.players[usize::from(actor)];
            for t in &tiles {
                p.remove(*t);
            }
            p.melds.push(Meld {
                kind: MeldKind::Ankan,
                tiles: tiles.clone(),
                called: None,
                from: None,
            });
        }
        self.kans[usize::from(actor)] += 1;
        self.note_kan();
        self.drawn = None;
        self.interrupt();
        self.emit(Event::Ankan {
            actor,
            consumed: tiles.clone(),
            tsumogiri,
        });
        self.after_kan_dora(MeldKind::Ankan);
        self.phase = Phase::Respond {
            kind: RespondKind::Ankan,
            actor,
            tile: tiles[3],
            riichi_pending: false,
            houtei: false,
        };
    }

    fn kakan(&mut self, actor: u8, t: Tile) {
        // D-146：加えた牌がツモった牌そのものか（4 枚までの卓では手にその種類が 1 枚しかないので、ツモった牌の種類が同じか、と同じ。
        // 5 枚以上の卓で手に 2 枚ある時も、加えた牌で決める。CUSTOM_TILES_PLAN §4.1）
        let tsumogiri = self.drawn == Some(t);
        let consumed = {
            let p = &mut self.players[usize::from(actor)];
            p.remove(t);
            let m = p
                .melds
                .iter_mut()
                .find(|m| m.kind == MeldKind::Pon && m.tiles[0].kind() == t.kind())
                .expect("pon to extend");
            let consumed = m.tiles.clone();
            m.kind = MeldKind::Kakan;
            m.tiles.push(t);
            consumed
        };
        self.kans[usize::from(actor)] += 1;
        self.note_kan();
        self.drawn = None;
        // 一発を消すのは加槓の時点か、加槓が通った後か（`dora.ippatsu_on_chankan`。後なら槍槓に一発が付く。D-090）
        if self.rules.dora.ippatsu_on_chankan {
            self.uninterrupted = false;
        } else {
            self.interrupt();
        }
        self.emit(Event::Kakan {
            actor,
            pai: t,
            consumed,
            tsumogiri,
        });
        // 槍槓の判定を先にするルールなら、前の槓のドラとこの加槓の分は、加槓が通った後（resolve_respond）
        if !self.rules.dora.chankan_precedes_pending_kan_dora {
            self.after_kan_dora(MeldKind::Kakan);
        }
        self.phase = Phase::Respond {
            kind: RespondKind::Kakan,
            actor,
            tile: t,
            riichi_pending: false,
            houtei: false,
        };
    }

    fn note_kan(&mut self) {
        self.take_kan_dora_column();
        if self.kan_total() == 4 && self.kans.iter().filter(|&&n| n > 0).count() >= 2 {
            self.suukaikan_pending = true;
        }
    }

    /// 抜きドラ `kind` を抜く。`rinshan` は、この手番の引きを（判定の上で）嶺上牌のツモとして扱っているか
    fn kita(&mut self, actor: u8, kind: TileKind, tsumogiri: bool, rinshan: bool) {
        self.kita_pai(actor, Tile::nuki(kind), tsumogiri, rinshan);
    }

    /// 牌 `tile` を抜く（今の形の卓は `Tile::nuki(種類)`、牌の設定の卓は効果 4・5 の付いた牌。段 2 の T4e）
    fn kita_pai(&mut self, actor: u8, tile: Tile, tsumogiri: bool, rinshan: bool) {
        let kind = tile.kind();
        let set = self.nuki_set.is_some();
        {
            let p = &mut self.players[usize::from(actor)];
            p.remove(tile);
            p.kita += 1;
            p.nuki[kind.index()] += 1;
            if set {
                p.pulled.push(tile);
            }
            // 抜いた牌を捨て牌とみなすルールなら、その牌の待ちはフリテン（`kita.furiten`）
            if self.rules.kita.furiten {
                p.discard_mask |= 1 << kind.index();
            }
        }
        self.kita_after_rinshan = rinshan;
        self.drawn = None;
        if self.rules.kita.breaks_first_turn {
            self.uninterrupted = false;
        }
        // 一発を消すのは北抜きの時点か、北抜きが通った後か（`kita.ippatsu_on_kita_ron`。後なら北抜きへのロンに一発が付く）
        if self.rules.kita.breaks_ippatsu && !self.rules.kita.ippatsu_on_kita_ron {
            self.break_ippatsu_all();
        }
        // 立直の後の抜きでフィーバーの条件を満たしたか（抜いた後の数で。通った時に入る）
        self.kita_fever = self.fever_by_kita(actor, None);
        self.emit(Event::Kita {
            actor,
            pai: tile,
            tsumogiri,
            fever: self.kita_fever,
        });
        // 四槓散了の形の後、後めくりのドラが残っていない時の北抜きは、通ったら流局（`draws.kita_after_fourth_kan_aborts`。
        // RiichiEnv 0.4.12 と同じく、宣言の時のドラで決める）
        self.kita_aborts = self.rules.draws.kita_after_fourth_kan_aborts
            && self.rules.draws.suukaikan
            && self.suukaikan_pending
            && self.pending_dora == 0;
        // 北へのロンの判定より先に、残っている後めくりのドラをめくる（`dora.kita_ron_precedes_pending_kan_dora = false`）
        if self.rules.dora.kan_dora_on_kita && !self.rules.dora.kita_ron_precedes_pending_kan_dora {
            self.flush_pending_dora();
        }
        self.phase = Phase::Respond {
            kind: RespondKind::Kita,
            actor,
            tile,
            riichi_pending: false,
            houtei: false,
        };
    }

    // ------------------------------------------------------------ 遷移：応答

    /// ロンした席（放銃者の下家から順）
    fn rons_of(&self, actor: u8, answers: &[(u8, Action)]) -> Vec<u8> {
        let n = self.n;
        let mut rons: Vec<u8> = Vec::new();
        for off in 1..n {
            let s = (actor + off) % n;
            if answers.iter().any(|&(t, a)| t == s && a == Action::Ron) {
                rons.push(s);
            }
        }
        rons
    }

    /// ロンできたのに見送った席は振聴（選択肢は `self.options` の、その応答の窓の物）。`calls.furiten_on_yakuless_pass` なら、和了の形になる牌を見送った席も
    /// （役がなくてロンの選択肢がなかった席を含む。国士無双だけがロンできる暗槓・抜きドラ〔`kita.ron_on_kita_hands`〕は除く）
    fn pass_furiten(&mut self, kind: RespondKind, actor: u8, tile: Tile, rons: &[u8]) {
        let kokushi_only = kind == RespondKind::Ankan
            || (kind == RespondKind::Kita
                && self.rules.kita.ron_on_kita_hands == RonOnKitaHands::KokushiOnly);
        for s in (0..self.n).filter(|&s| s != actor && !rons.contains(&s)) {
            let could = self
                .options
                .iter()
                .any(|(t, c)| *t == s && c.contains(&Action::Ron));
            let shape = self.rules.calls.furiten_on_yakuless_pass
                && !kokushi_only
                && self.players[usize::from(s)].waits & (1 << tile.kind().index()) != 0;
            if could || shape {
                let p = &mut self.players[usize::from(s)];
                if p.riichi.is_some() {
                    p.furiten_riichi = true;
                } else {
                    p.furiten_temp = true;
                }
            }
        }
    }

    /// 打牌がロンされずに通った：立直の成立とフィーバーの発動、後めくりのカンドラ、途中流局。局が終わったら true
    fn discard_passed(&mut self, actor: u8, riichi_pending: bool) -> bool {
        let n = self.n;
        if riichi_pending {
            // 宣言牌が通ったら、その手でフィーバーの発動を数える（Q-A9。ロンされたら発動しない）
            let fever = self.fever_trigger(actor, None);
            self.accept_riichi(actor, fever);
            if let Some(double) = fever {
                self.fever = Some(Fever {
                    seat: actor,
                    double,
                    wins: 0,
                    ura_shown: 0,
                });
            }
        }
        // 打牌が通ったので、残っている後めくりのカンドラをめくる（ankan_immediate_after_pass）
        self.flush_pending_dora();
        // 途中流局
        if self.rules.draws.all_riichi && self.players.iter().all(|p| p.riichi_accepted) {
            self.abortive(RyukyokuReason::AllRiichi, None);
            return true;
        }
        if self.rules.draws.same_wind_discards
            && self.uninterrupted
            && self.discard_total == usize::from(n)
            && self.first_winds.len() == usize::from(n)
            && (27..31).contains(&self.first_winds[0].index())
            && self.first_winds.iter().all(|k| *k == self.first_winds[0])
        {
            self.abortive(RyukyokuReason::SameWindDiscards, None);
            return true;
        }
        if self.suukaikan_pending && self.rules.draws.suukaikan {
            self.abortive(RyukyokuReason::Suukaikan, None);
            return true;
        }
        false
    }

    /// 通る鳴き：大明槓・ポン → チー（同じ順なら放銃者の下家から）
    fn call_of(&self, actor: u8, answers: &[(u8, Action)]) -> Option<(u8, Action)> {
        let n = self.n;
        let mut call: Option<(u8, Action)> = None;
        for pri in [0u8, 1] {
            for off in 1..n {
                let s = (actor + off) % n;
                if let Some(&(_, a)) = answers.iter().find(|(t, _)| *t == s) {
                    let hit = match a {
                        Action::Daiminkan | Action::Pon(..) => pri == 0,
                        Action::Chi(..) => pri == 1,
                        _ => false,
                    };
                    if hit && call.is_none() {
                        call = Some((s, a));
                    }
                }
            }
        }
        call
    }

    #[allow(clippy::too_many_arguments)]
    fn resolve_respond(
        &mut self,
        kind: RespondKind,
        actor: u8,
        tile: Tile,
        riichi_pending: bool,
        houtei: bool,
        answers: &[(u8, Action)],
    ) {
        let n = self.n;
        let mut rons = self.rons_of(actor, answers);
        self.pass_furiten(kind, actor, tile, &rons);
        for &(s, a) in answers {
            if a == Action::PassNoten || a == Action::DeclareNoten {
                self.players[usize::from(s)].declared_noten = true;
            }
        }
        if !rons.is_empty() {
            if self.rules.draws.all_ron && rons.len() == usize::from(n - 1) {
                self.abortive(RyukyokuReason::AllRon, None);
                return;
            }
            rons.truncate(usize::from(self.rules.calls.max_ron));
            if riichi_pending && !self.rules.riichi.no_deposit_on_deal_in {
                self.accept_riichi(actor, None);
            }
            let chankan = match kind {
                RespondKind::Kakan | RespondKind::Ankan => true,
                RespondKind::Kita => self.rules.kita.ron_counts_as_chankan,
                RespondKind::Discard => false,
            };
            self.hora(&rons, Some(actor), tile, false, chankan, houtei);
            return;
        }
        match kind {
            RespondKind::Discard => {
                if self.discard_passed(actor, riichi_pending) {
                    return;
                }
                if let Some((s, a)) = self.call_of(actor, answers) {
                    self.apply_call(s, actor, tile, a);
                    return;
                }
                if self.live() == 0 && self.next_has_no_yokoku(actor) {
                    self.exhaustive();
                    return;
                }
                let next = self.next_seat(actor);
                self.draw(next, false, false);
            }
            RespondKind::Kakan | RespondKind::Ankan => {
                if kind == RespondKind::Kakan && self.rules.dora.ippatsu_on_chankan {
                    self.break_ippatsu_all();
                }
                // 槍槓がなかったので、前の槓のドラとこの加槓の分をめくる（`dora.chankan_precedes_pending_kan_dora`）
                if kind == RespondKind::Kakan && self.rules.dora.chankan_precedes_pending_kan_dora {
                    self.after_kan_dora(MeldKind::Kakan);
                }
                self.draw(actor, true, true);
            }
            RespondKind::Kita => {
                if self.rules.kita.breaks_ippatsu && self.rules.kita.ippatsu_on_kita_ron {
                    self.break_ippatsu_all();
                }
                if std::mem::take(&mut self.kita_aborts) {
                    self.abortive(RyukyokuReason::Suukaikan, None);
                    return;
                }
                // 抜きが通った：立直の後の抜きでフィーバーに昇格する（フィーバー中ならダブルに）。補充のツモから、フィーバーの和了・
                // ほかの席のツモ切りだけになる（RULES_SOURCE_FEVER §6、オーナー 2026-12-18）
                if let Some(double) = self.kita_fever.take() {
                    match self.fever.as_mut() {
                        Some(f) => f.double |= double,
                        None => {
                            self.fever = Some(Fever {
                                seat: actor,
                                double,
                                wins: 0,
                                ura_shown: 0,
                            })
                        }
                    }
                }
                // 北抜きが通ったら、補充の嶺上牌をツモる直前に後めくりのカンドラをめくる（オーナー確認 2026-11-28）
                if self.rules.dora.kan_dora_on_kita {
                    self.flush_pending_dora();
                }
                // 補充の嶺上牌の扱い（`kita.replacement_draw`。`inherit` なら元の引きの続き）
                let as_rinshan = match self.rules.kita.replacement_draw {
                    ReplacementDraw::Rinshan => true,
                    ReplacementDraw::Inherit => self.kita_after_rinshan,
                };
                self.draw(actor, true, as_rinshan);
            }
        }
    }

    /// 立直の候補 `action`（`seat` の今の選択肢）を選ぶと「フィーバーリーチ」になるか。なるなら `Some(ダブルか)`。
    /// 立直でない行動・フィーバーにならない立直は `None`。宣言の印（`Event::Reach`）・発動と同じ関数で数える
    pub fn fever_reach(&self, seat: u8, action: Action) -> Option<bool> {
        match action {
            Action::Reach { tile, .. } => self.fever_trigger(seat, Some(tile)),
            _ => None,
        }
    }

    /// `seat` が立直すると、その手でフィーバーが発動するか。発動するなら `Some(ダブルか)`（FS §6、Q-A9）。
    /// `cut`：これから切る宣言牌（まだ手にある）。切った後に呼ぶときは `None`。
    /// 候補の印・宣言の印・宣言牌に応じる側の選択肢・発動の 4 か所が、全部この関数を呼ぶ。
    /// A：手の中と暗槓の 7 のうち、どれか 1 種類（7m・7p・7s）の枚数。種類をまたいで合わせない（オーナー 2026-12-17）。赤・虹は同じ種類。B：抜いた牌（手の中の牌は数えない）
    fn fever_trigger(&self, seat: u8, cut: Option<Tile>) -> Option<bool> {
        let f = &self.rules.fever;
        // フィーバーは局に 1 回だけ（始まった後に立直する人はいない）
        if !f.enabled() || self.fever.is_some() {
            return None;
        }
        let sevens = self.sevens_of(seat, cut.map(|t| t.kind().index()));
        fever_by_counts(&self.rules, &sevens, &self.players[usize::from(seat)].nuki)
    }

    /// 席 `seat` の手の中と暗槓の 7 の種類ごとの枚数（`cut` はこれから切る牌。フィーバーの条件 A の数え方）
    fn sevens_of(&self, seat: u8, cut: Option<usize>) -> [u8; 3] {
        let p = &self.players[usize::from(seat)];
        SEVEN_KINDS.map(|i| {
            let ankan = p
                .melds
                .iter()
                .filter(|m| m.kind == MeldKind::Ankan && m.tiles[0].kind().index() == i)
                .map(|m| m.tiles.len() as u8)
                .sum::<u8>();
            p.c[i] - u8::from(cut == Some(i)) + ankan
        })
    }

    /// 立直の後の抜きでの昇格（RULES_SOURCE_FEVER §6、オーナー 2026-12-18）：席 `seat` が（`extra` を抜いたら、`None` なら今の数で）
    /// 抜いた後に、フィーバーに昇格するなら `Some(ダブルか)`。立直が成り立った、フィーバーのない局の人はフィーバー（またはダブル）に、
    /// フィーバーの人（ダブルでない）はダブルの条件を満たした時だけ `Some(true)`。それ以外は None
    fn fever_by_kita(&self, seat: u8, extra: Option<TileKind>) -> Option<bool> {
        let p = &self.players[usize::from(seat)];
        if !p.riichi_accepted {
            return None;
        }
        let mut nuki = p.nuki;
        if let Some(k) = extra {
            nuki[k.index()] += 1;
        }
        let fever = self.fever.map(|x| (x.seat == seat, x.double));
        fever_promotion(&self.rules, &self.sevens_of(seat, None), &nuki, fever)
    }

    /// 立直の成立。`fever` は、この立直でフィーバーに入ったら `Some(ダブルか)`
    fn accept_riichi(&mut self, actor: u8, fever: Option<bool>) {
        let dep = self.rules.points.riichi_deposit;
        self.scores[usize::from(actor)] -= dep;
        self.kyotaku += 1;
        self.players[usize::from(actor)].riichi_accepted = true;
        self.emit(Event::ReachAccepted {
            actor,
            scores: self.scores.clone(),
            kyotaku: self.kyotaku,
            fever,
        });
    }

    fn apply_call(&mut self, s: u8, target: u8, tile: Tile, a: Action) {
        self.interrupt();
        self.players[usize::from(target)].nagashi = false;
        if !self.rules.draws.nagashi_with_own_calls {
            self.players[usize::from(s)].nagashi = false;
        }
        let (kind, consumed): (MeldKind, Vec<Tile>) = match a {
            Action::Pon(x, y) => (MeldKind::Pon, vec![x, y]),
            Action::Chi(x, y) => (MeldKind::Chi, vec![x, y]),
            Action::Daiminkan => {
                let mut held = self.players[usize::from(s)].tiles_of(tile.kind());
                // 牌の設定の卓（Q28）：`kita.daiminkan_north` でなければ、抜ける牌を出さない
                if let Some(n) = &self.nuki_set
                    && !self.rules.kita.daiminkan_north
                {
                    held.retain(|t| !n.is_nuki(*t));
                }
                held.truncate(3);
                (MeldKind::Daiminkan, held)
            }
            other => panic!("{other} is not a call"),
        };
        {
            let p = &mut self.players[usize::from(s)];
            for t in &consumed {
                p.remove(*t);
            }
            let mut tiles = consumed.clone();
            tiles.push(tile);
            tiles.sort();
            p.melds.push(Meld {
                kind,
                tiles,
                called: Some(tile),
                from: Some(target),
            });
        }
        self.note_pao(s, target, kind, tile.kind());
        let ev = match kind {
            MeldKind::Pon => Event::Pon {
                actor: s,
                target,
                pai: tile,
                consumed: consumed.clone(),
            },
            MeldKind::Chi => Event::Chi {
                actor: s,
                target,
                pai: tile,
                consumed: consumed.clone(),
            },
            _ => Event::Daiminkan {
                actor: s,
                target,
                pai: tile,
                consumed: consumed.clone(),
            },
        };
        self.emit(ev);
        if kind == MeldKind::Daiminkan {
            self.kans[usize::from(s)] += 1;
            self.note_kan();
            self.after_kan_dora(MeldKind::Daiminkan);
            self.daiminkan_liable = Some(target);
            self.draw(s, true, true);
            return;
        }
        let forbidden = match kind {
            MeldKind::Chi => {
                self.kuikae_mask(tile.kind(), Some((consumed[0].kind(), consumed[1].kind())))
            }
            _ => self.kuikae_mask(tile.kind(), None),
        };
        self.phase = Phase::Turn {
            actor: s,
            rinshan: false,
            after_call: Some((forbidden, kind)),
        };
    }

    fn note_pao(&mut self, s: u8, target: u8, kind: MeldKind, k: TileKind) {
        let pao_rules = self.rules.yakuman.pao.clone();
        let p = &mut self.players[usize::from(s)];
        let triplet_kinds: Vec<usize> = p
            .melds
            .iter()
            .filter(|m| m.kind != MeldKind::Chi)
            .map(|m| m.tiles[0].kind().index())
            .collect();
        let ki = k.index();
        if (31..34).contains(&ki)
            && pao_rules.contains(&PaoYaku::Daisangen)
            && (31..34).all(|d| triplet_kinds.contains(&d))
        {
            p.pao.push((PaoYaku::Daisangen, target));
        }
        if (27..31).contains(&ki)
            && pao_rules.contains(&PaoYaku::Daisuushii)
            && (27..31).all(|d| triplet_kinds.contains(&d))
        {
            p.pao.push((PaoYaku::Daisuushii, target));
        }
        if kind == MeldKind::Daiminkan
            && pao_rules.contains(&PaoYaku::Suukantsu)
            && p.melds.iter().filter(|m| m.is_kan()).count() == 4
        {
            p.pao.push((PaoYaku::Suukantsu, target));
        }
    }

    // ------------------------------------------------------------ 和了・流局

    fn hora(
        &mut self,
        winners: &[u8],
        loser: Option<u8>,
        tile: Tile,
        rinshan: bool,
        chankan: bool,
        houtei: bool,
    ) {
        let rules = self.rules.clone();
        let sticks = self.kyotaku;
        let m = winners.len() as u32;
        // 効果 8 の持ち点：この和了の点の受け取りより前（同時のロンでも、先の和了者の受け取りは入れない。§5.7）
        let scores_before = self.scores.clone();
        // 白ポッチ（三元牌）を `tile` として和了するとき：点・アリス・`hora` の手牌を数える間だけ、ツモった牌を `tile` に替える
        let as_pocchi = match (loser, winners) {
            (None, &[w]) => self.drawn_as_pocchi(w).map(|d| (usize::from(w), d)),
            _ => None,
        };
        if let Some((w, d)) = as_pocchi {
            self.players[w].remove(d);
            self.players[w].add(tile);
            // 牌の設定の卓（T6）：替えた効果 6 の牌のほかの効果は、点・祝儀・転落にそのまま効く
            if !rules.tiles.set.is_empty() {
                self.players[w].auto_tsumo_from = Some(d);
            }
        }
        for (i, &w) in winners.iter().enumerate() {
            let tsumo = loser.is_none();
            // 積み棒と供託
            let split = rules.calls.multi_ron_deposit == MultiRonDeposit::Split;
            let honba_on = i == 0 || split;
            let stick_share = if split {
                sticks / m + u32::from((i as u32) < sticks % m)
            } else if i == 0 {
                sticks
            } else {
                0
            };
            let (r, alice, pao, mut deltas, points) = self
                .win_payment(w, loser, tile, rinshan, chankan, houtei, honba_on)
                .expect("hora was a legal choice");
            deltas[usize::from(w)] += stick_share as i32 * rules.points.riichi_deposit;
            for (s, d) in self.scores.iter_mut().zip(&deltas) {
                *s += d;
            }
            if rules.chips.enabled {
                // 新しいアリスのヒット（祝儀の種類 `alice_hit`。今のアリスのヒットは点なので 0。段 2 の T5）
                let alice_hits = if rules.alice.new_alice() {
                    alice.as_ref().map_or(0, |a| a.hits)
                } else {
                    0
                };
                self.hora_chips(
                    w,
                    loser,
                    tile,
                    &r,
                    scores_before[usize::from(w)],
                    alice_hits,
                );
            }
            let p = &self.players[usize::from(w)];
            let mut tehai = p.tiles();
            if tsumo && let Some(i) = tehai.iter().position(|t| *t == tile) {
                tehai.remove(i);
            }
            let ura = if p.riichi.is_some() {
                self.ura_tiles()
            } else {
                Vec::new()
            };
            let continues = self
                .rules
                .fever
                .enabled()
                .then(|| self.fever.is_some_and(|f| winners == [f.seat]));
            let (alice_mode, alice_hits) = (
                alice.as_ref().map(|a| a.mode),
                alice.as_ref().map(|a| a.hits),
            );
            let (alice_flipped, alice_steps) = alice.map(|a| (a.flipped, a.steps)).unzip();
            let ev = Hora {
                actor: w,
                target: loser.unwrap_or(w),
                pai: tile,
                tehai,
                melds: p.melds.iter().map(Meld::view).collect(),
                yaku: r.yaku.clone(),
                han: r.han,
                fu: r.fu,
                yakuman: r.yakuman,
                limit: r.limit,
                points,
                ura_indicators: ura,
                alice_flipped,
                alice_mode,
                alice_hits,
                alice_steps,
                drawn: as_pocchi.map(|(_, d)| d).filter(|d| *d != tile),
                continues,
                pao: pao.map(|(s, _)| s),
                deltas,
                scores: self.scores.clone(),
            };
            self.emit(Event::Hora(Box::new(ev)));
        }
        if let Some((w, d)) = as_pocchi {
            self.players[w].remove(tile);
            self.players[w].add(d);
            self.players[w].auto_tsumo_from = None;
        }
        self.kyotaku = 0;
        let ura_shown = self.fever.map_or(0, |_| self.ura_tiles().len() as u8);
        // フィーバーの人の和了は局を終えない（FS §6、FA）。ツモなら和了牌をツモ切りして次の席へ、ロンなら打牌が通ったのと同じに打った人の下家へ
        if let Some(f) = self.fever.as_mut()
            && winners == [f.seat]
        {
            f.wins = f.wins.saturating_add(1);
            f.ura_shown = ura_shown;
            let seat = f.seat;
            match loser {
                None => {
                    let t = self.drawn.unwrap_or(tile);
                    self.discard(seat, t, true, false);
                }
                Some(l) => {
                    self.flush_pending_dora();
                    if self.live() == 0 {
                        self.exhaustive();
                    } else {
                        let next = self.next_seat(l);
                        self.draw(next, false, false);
                    }
                }
            }
            return;
        }
        let (renchan, honba_next) = hora_continuation(winners.contains(&self.oya), self.honba);
        self.finish("hora", renchan, honba_next, true, false);
    }

    /// 1 人の和了の本物の結果（本物の和了 `hora` と、放銃の打点 `Kyoku::deal_in_by` が同じ関数を使う。FEVER_RULES_PLAN §25 の 9）：
    /// (評価〔裏ドラ・一発などを含む〕、アリス、包、点の移動〔供託を除く。本場は `honba_on` のとき〕、手の値)。和了できなければ None
    #[allow(clippy::too_many_arguments, clippy::type_complexity)]
    fn win_payment(
        &self,
        w: u8,
        loser: Option<u8>,
        tile: Tile,
        rinshan: bool,
        chankan: bool,
        houtei: bool,
        honba_on: bool,
    ) -> Option<(
        WinResult,
        Option<crate::alice::AliceRun>,
        Option<(u8, i64)>,
        Vec<i32>,
        i64,
    )> {
        let tsumo = loser.is_none();
        let p = &self.players[usize::from(w)];
        let mut hand = p.c;
        if !tsumo {
            hand[tile.kind().index()] += 1;
        }
        let r = self.evaluate_win(w, &hand, tile, tsumo, rinshan, chankan, houtei)?;
        // 段 F1-3：アリス（立直した人の和了。裏ドラは `evaluate_win` で開いた後）
        let alice = self.alice_for(p, tile, tsumo);
        let hits = alice.as_ref().map_or(0, |a| a.hits);
        // リーチのみの出和了は、1 ヒットでもしたら役満にしない（立直 1 翻、昇格なし。FS §3）。今のアリス（`alice.enabled`）だけ：
        // 新しいアリスはヒットがあっても役満のまま（CUSTOM_TILES_PLAN §6.1、要件 §2.5）
        let r = if self.rules.alice.enabled
            && hits > 0
            && r.yaku.iter().any(|y| y.yaku == Yaku::RiichiOnly)
        {
            let mut plain = (*self.rules).clone();
            plain.yaku.riichi_only_ron_yakuman = false;
            self.evaluate_win_with(&plain, w, &hand, tile, tsumo, rinshan, chankan, houtei)?
        } else {
            r
        };
        // 包（役満の包が先。なければ大明槓の嶺上開花の責任払い：ツモの全額）
        let pao = self.pao_for(w, &r).or_else(|| {
            (tsumo && rinshan && self.rules.calls.daiminkan_rinshan_pao)
                .then_some(self.daiminkan_liable)
                .flatten()
                .map(|s| (s, r.base))
        });
        // 新しいアリスのヒットは祝儀だけで、点には足さない（§6.1。祝儀は `hora_chips`）
        let point_hits = if self.rules.alice.enabled { hits } else { 0 };
        let (deltas, points) = self.hora_gain(w, loser, &r, pao, honba_on, point_hits);
        Some((r, alice, pao, deltas, points))
    }

    /// 段 F1-3：和了した人のアリス（`alice.enabled` で立直しているときだけ。ほかは `None`）。
    /// 手牌は手の中の牌・和了牌・暗槓（Q-A25）・抜きドラ。めくる列はカンドラの表示牌の左の列から、まだツモっていない上段だけ（Q-A3・A6）。
    /// 毎回同じ位置から（ダブロンも。Q-A5）
    fn alice_for(&self, p: &Player, tile: Tile, tsumo: bool) -> Option<crate::alice::AliceRun> {
        if self.rules.alice.new_alice() {
            return self.new_alice_for(p, tile, tsumo);
        }
        if !self.rules.alice.enabled || !self.fixed_rinshan() || p.riichi.is_none() {
            return None;
        }
        let mut hand = p.tiles();
        if !tsumo {
            hand.push(tile);
        }
        for m in &p.melds {
            hand.extend(m.tiles.iter().copied());
        }
        for k in TileKind::all() {
            hand.extend(std::iter::repeat_n(
                Tile::nuki(k),
                usize::from(p.nuki[k.index()]),
            ));
        }
        let layout = crate::wall_layout::FixedRinshan {
            pile_len: self.pile.len(),
            rinshan_tiles: self.rinshan.len(),
        };
        // カンドラのために外した列の数（`back` は外すたびに 2 減る）
        let columns = (self.pile.len() - self.back) / 2;
        let row = crate::alice::row(&layout, &self.pile, self.front, columns);
        let ippatsu = tsumo && p.ippatsu && self.rules.dora.ippatsu;
        // ツモった牌が白ポッチそのものか（和了牌 `tile` は選んだ牌のことがある）
        let pocchi = tsumo && self.drawn.is_some_and(|d| d.variant() == Variant::Pocchi);
        let mode = crate::alice::mode_for(&self.rules.alice, tsumo, ippatsu, pocchi);
        Some(crate::alice::run_with(&self.rules, mode, &row, &hand))
    }

    /// 段 2 の T5：新しいアリス（CUSTOM_TILES_PLAN §6.1）。立直して門前は `on_riichi`、立直していない門前（暗槓だけも）は `on_closed`、
    /// 副露した手は `on_open`。ヒットと転落は同じ判定。手牌は手の中・和了牌・副露・抜いた牌（今の `alice_for` と同じ範囲。牌の設定の卓は
    /// 抜いた牌の列そのもの）。転落カウントの初期値は手牌の効果 3 の数の和。めくる列は、`fixed_rinshan` なら今のアリスと同じ、
    /// 天鳳の山の形（`dead_wall_constant`）なら §15.3 の順（[`crate::alice::dead_wall_spots`]）
    fn new_alice_for(&self, p: &Player, tile: Tile, tsumo: bool) -> Option<crate::alice::AliceRun> {
        let a = &self.rules.alice;
        let which = if p.riichi.is_some() {
            a.on_riichi
        } else if p.closed() {
            a.on_closed
        } else {
            a.on_open
        };
        let mode = which.mode()?;
        let mut hand = p.tiles();
        if !tsumo {
            hand.push(tile);
        }
        for m in &p.melds {
            hand.extend(m.tiles.iter().copied());
        }
        if self.nuki_set.is_some() {
            hand.extend(p.pulled.iter().copied());
        } else {
            for k in TileKind::all() {
                hand.extend(std::iter::repeat_n(
                    Tile::nuki(k),
                    usize::from(p.nuki[k.index()]),
                ));
            }
        }
        let row: Vec<Tile> = if self.fixed_rinshan() {
            let layout = crate::wall_layout::FixedRinshan {
                pile_len: self.pile.len(),
                rinshan_tiles: self.rinshan.len(),
            };
            let columns = (self.pile.len() - self.back) / 2;
            crate::alice::row(&layout, &self.pile, self.front, columns)
        } else {
            let w = &self.rules.wall;
            let kans: usize = self.kans.iter().map(|&k| usize::from(k)).sum();
            crate::alice::dead_wall_spots(
                self.pile.len(),
                self.front,
                usize::from(self.rinshan_draws),
                kans,
                usize::from(w.rinshan_max),
                usize::from(w.dead_wall),
                usize::from(w.dora_indicator_slots),
            )
            .into_iter()
            .filter_map(|s| match s {
                crate::alice::Spot::Dora(m) => self.dora_indicators.get(m).copied(),
                crate::alice::Spot::Pile(i) => self.pile.get(i).copied(),
            })
            .collect()
        };
        let table = crate::tile_table::TileTable::of(&self.rules.tiles);
        // 転落カウントは、自動ツモで黒の牌に替えた効果 6 の牌の効果 3 も数える（T6。めくった牌との当たりは替えた後の手で見る）
        let mut fall_tiles = hand.clone();
        fall_tiles.extend(p.auto_tsumo_from);
        let fall = table.site_sum(Site::AliceFall, &fall_tiles, &Position::default());
        let fi_ba = crate::wall::has_fi_ba(&self.rules.tiles);
        Some(crate::alice::run(mode, fall, &row, &hand, fi_ba))
    }

    /// 包の人と、包の対象の役満の基本点
    fn pao_for(&self, w: u8, r: &WinResult) -> Option<(u8, i64)> {
        pao_payment(&self.rules, &self.players[usize::from(w)].pao, r)
    }

    /// 和了の点数の移動（供託を除く。アリスのヒットの点を含む）と、手の値。
    /// ヒットの点は、ロンは放銃者、ツモは支払う人それぞれ（FS §3）。立直の手に包はない（包は鳴きの役満だけ）
    fn hora_gain(
        &self,
        w: u8,
        loser: Option<u8>,
        r: &WinResult,
        pao: Option<(u8, i64)>,
        honba_on: bool,
        hits: u32,
    ) -> (Vec<i32>, i64) {
        let (mut deltas, mut points) = self.hora_payment(w, loser, r, pao, honba_on);
        let rules = &self.rules;
        if hits > 0 && (r.yakuman == 0 || rules.alice.hits_on_yakuman) {
            debug_assert!(pao.is_none());
            let hits = i64::from(hits);
            let payers: Vec<(usize, i64)> = match loser {
                Some(l) => vec![(usize::from(l), hits * i64::from(rules.points.ron_per_hit))],
                None => (0..usize::from(self.n))
                    .filter(|&s| s != usize::from(w))
                    .map(|s| (s, hits * i64::from(rules.points.tsumo_each_per_hit)))
                    .collect(),
            };
            for (s, a) in payers {
                deltas[s] -= a as i32;
                deltas[usize::from(w)] += a as i32;
                points += a;
            }
        }
        (deltas, points)
    }

    /// 和了の点数の移動（供託を除く）と、手の値。アリスを含まない
    fn hora_payment(
        &self,
        w: u8,
        loser: Option<u8>,
        r: &WinResult,
        pao: Option<(u8, i64)>,
        honba_on: bool,
    ) -> (Vec<i32>, i64) {
        let ctx = PayCtx {
            n: self.n,
            oya: self.oya,
            honba: self.honba,
        };
        score::hora_deltas(&self.rules, ctx, w, loser, r.base, pao, honba_on)
    }

    fn hora_chips(
        &mut self,
        w: u8,
        loser: Option<u8>,
        tile: Tile,
        r: &WinResult,
        score: i32,
        alice_hits: u32,
    ) {
        let p = &self.players[usize::from(w)];
        let closed = p.closed();
        let (d, items) = if self.rules.tiles.set.is_empty() {
            score::hora_chips_alice(&self.rules, self.n, w, loser, r, closed, None, alice_hits)
        } else {
            // 牌の設定の卓（段 2 の T4）：牌の効果の祝儀（足す段・掛ける段）。ツモの和了牌は手の中にある
            let tiles = Self::win_effect_tiles(p, tile, loser.is_none());
            let table = crate::tile_table::TileTable::of(&self.rules.tiles);
            let ct = score::ChipTiles {
                table: &table,
                tiles: &tiles,
                pos: Position { score },
            };
            score::hora_chips_alice(
                &self.rules,
                self.n,
                w,
                loser,
                r,
                closed,
                Some(&ct),
                alice_hits,
            )
        };
        for (x, y) in self.chip_deltas.iter_mut().zip(d) {
            *x += y;
        }
        self.chip_items.extend(items);
    }

    /// 荒牌流局時の聴牌（形式聴牌・ノーテン宣言のルールに従う）
    fn tenpai_for_draw(&self, s: u8) -> bool {
        !self.players[usize::from(s)].declared_noten && self.tenpai_by_rule(s)
    }

    /// D-152：ルールの聴牌（形式聴牌のルール `draws.keishiki_tenpai` に従う。ノーテン宣言は見ない）。
    /// 流局の聴牌と予測の「聴牌」の答えの両方に使う、ただ 1 つの定義
    pub fn tenpai_by_rule(&self, s: u8) -> bool {
        let p = &self.players[usize::from(s)];
        let closed = p.melds.is_empty();
        if !self.forms.is_tenpai(&p.c, closed) || dead_held(self.nuki_set.as_ref(), p, None) {
            return false;
        }
        match self.rules.draws.keishiki_tenpai {
            KeishikiTenpai::Any => return true,
            // 4枚使いの単騎待ちだけの形を除く（p.waits は手の中に4枚ある種類を含まない）
            KeishikiTenpai::NoPureKaraten => return p.waits != 0,
            KeishikiTenpai::YakuRequired => {}
        }
        // 役のある聴牌で、待ちの牌が残っている（自分でその種類の全部〔ふつうは 4 枚、`wall::kind_copies`〕を使っていない）
        let copies = crate::wall::kind_copies(&self.rules.tiles);
        agari::mask_kinds(p.waits).any(|w| {
            if p.held(w.index()) >= copies[w.index()] {
                return false;
            }
            let mut h = p.c;
            h[w.index()] += 1;
            let sets = p.sets();
            let input = WinInput {
                rules: &self.rules,
                hand: h,
                win_tile: w,
                sets: &sets,
                tsumo: false,
                riichi: p.riichi.unwrap_or(RiichiKind::None),
                ippatsu: false,
                haitei: false,
                houtei: false,
                rinshan: false,
                chankan: false,
                first_draw: false,
                oya: s == self.oya,
                bakaze: self.bakaze_kind(),
                jikaze: self.jikaze(s),
                dora_indicators: &[],
                ura_indicators: &[],
                aka: 0,
                kita: 0,
            };
            yaku::evaluate(&input).is_some()
        })
    }

    fn exhaustive(&mut self) {
        let rules = self.rules.clone();
        let n = usize::from(self.n);
        let tenpai: Vec<bool> = (0..self.n).map(|s| self.tenpai_for_draw(s)).collect();
        let mut deltas = vec![0i32; n];
        // テンパイ賞の点の動き（`deltas` に含む。フィーバーに入った局だけ牌譜に書く）
        let mut bonus = vec![0i32; n];
        let nagashi: Vec<u8> = (0..self.n)
            // フィーバーの局は流しなし（Q-A24 (2) の B）
            .filter(|&s| {
                rules.draws.nagashi_mangan
                    && self.fever.is_none()
                    && self.players[usize::from(s)].nagashi
            })
            .collect();
        let reason;
        if !nagashi.is_empty() {
            // 流し満貫（満貫の和了と同じ点）か流し役満（役満の和了と同じ点。`draws.nagashi_value`、段 F1-2）
            let yakuman = rules.draws.nagashi_value == NagashiValue::Yakuman;
            reason = if yakuman {
                RyukyokuReason::NagashiYakuman
            } else {
                RyukyokuReason::NagashiMangan
            };
            let r = if yakuman {
                WinResult {
                    yaku: Vec::new(),
                    han: 0,
                    fu: 0,
                    yakuman: 1,
                    kazoe: false,
                    // 役満 1 倍（`fu_han` は基本点 8000、`han_linear` は `yakuman.han_value` 翻）
                    base: match rules.points.scoring {
                        Scoring::FuHan => 8000,
                        Scoring::HanLinear => i64::from(rules.yakuman.han_value),
                    },
                    limit: crate::yaku::Limit::Yakuman,
                }
            } else {
                WinResult {
                    yaku: Vec::new(),
                    han: 5,
                    fu: 0,
                    yakuman: 0,
                    kazoe: false,
                    base: 2000,
                    limit: crate::yaku::Limit::Mangan,
                }
            };
            let linear = rules.points.scoring == Scoring::HanLinear;
            // 本場・供託は、流し満貫の人のうち親から順で最初の人だけ（`draws.nagashi_pays_honba`・`nagashi_takes_kyotaku`）
            let first = (0..self.n)
                .map(|i| (self.oya + i) % self.n)
                .find(|s| nagashi.contains(s));
            for &s in &nagashi {
                let honba_on = rules.draws.nagashi_pays_honba && Some(s) == first;
                let d = match rules.draws.nagashi_payment {
                    NagashiPayment::AsTsumo => self.hora_payment(s, None, &r, None, honba_on).0,
                    NagashiPayment::SplitMangan => {
                        // ロンの点を支払う人の人数で等分する（`fu_han` は 100 点単位に切り上げ、`han_linear` は 1 点単位に切り上げ）
                        let payers = i32::from(self.n) - 1;
                        let each = if linear {
                            let total = r.base as i32 * i32::from(rules.points.ron_per_han);
                            (total + payers - 1) / payers
                        } else {
                            let mul = if s == self.oya { 6 } else { 4 };
                            let total = (r.base as i32 * mul + 99) / 100 * 100;
                            (total + 100 * payers - 1) / payers / 100 * 100
                        };
                        let he = if honba_on {
                            rules.points.honba_tsumo_each * self.honba as i32
                        } else {
                            0
                        };
                        (0..self.n)
                            .map(|x| {
                                if x == s {
                                    (each + he) * payers
                                } else {
                                    -(each + he)
                                }
                            })
                            .collect()
                    }
                };
                for (x, y) in deltas.iter_mut().zip(d) {
                    *x += y;
                }
            }
            if rules.draws.nagashi_takes_kyotaku
                && let Some(s) = first
            {
                deltas[usize::from(s)] += self.kyotaku as i32 * rules.points.riichi_deposit;
                self.kyotaku = 0;
            }
        } else if let Some(f) = self.fever {
            // フィーバーの局：ノーテン罰符なし。フィーバーの人が 1 回も和了していなければテンパイ賞（Q-A12）
            reason = RyukyokuReason::Exhaustive;
            if f.wins == 0 {
                let each = i32::from(rules.fever.tenpai_bonus_each);
                for s in (0..self.n).filter(|&s| s != f.seat) {
                    deltas[usize::from(s)] -= each;
                    deltas[usize::from(f.seat)] += each;
                }
            }
            bonus.clone_from(&deltas);
        } else {
            reason = RyukyokuReason::Exhaustive;
            deltas = score::noten_deltas(&rules, &tenpai);
        }
        for (s, d) in self.scores.iter_mut().zip(&deltas) {
            *s += d;
        }
        let oya_tenpai = tenpai[usize::from(self.oya)];
        self.emit(Event::Ryukyoku(Box::new(Ryukyoku {
            reason,
            actor: None,
            tenpai: tenpai.clone(),
            hands: self.players.iter().map(Player::tiles).collect(),
            deltas,
            tenpai_bonus: self.fever.map(|_| bonus),
            scores: self.scores.clone(),
        })));
        let (renchan, honba_next) = exhaustive_continuation(&rules, oya_tenpai, self.honba);
        self.finish("ryukyoku", renchan, honba_next, false, oya_tenpai);
    }

    fn abortive(&mut self, reason: RyukyokuReason, declarer: Option<u8>) {
        let n = usize::from(self.n);
        let tenpai: Vec<bool> = (0..self.n)
            .map(|s| {
                let p = &self.players[usize::from(s)];
                self.forms.is_tenpai(&p.c, p.melds.is_empty())
                    && !dead_held(self.nuki_set.as_ref(), p, None)
            })
            .collect();
        self.emit(Event::Ryukyoku(Box::new(Ryukyoku {
            reason,
            actor: declarer,
            tenpai: tenpai.clone(),
            hands: self.players.iter().map(Player::tiles).collect(),
            deltas: vec![0; n],
            tenpai_bonus: self.fever.map(|_| vec![0; n]),
            scores: self.scores.clone(),
        })));
        let renchan = self.rules.draws.abortive_renchan;
        // 途中流局は聴牌止めの対象にしない（親が聴牌でも false。和了止め・聴牌止めは親の和了・荒牌流局の聴牌だけ）
        self.finish("ryukyoku", renchan, self.honba + 1, false, false);
    }

    fn finish(
        &mut self,
        reason: &'static str,
        renchan: bool,
        honba_next: u32,
        hora: bool,
        oya_tenpai: bool,
    ) {
        // レーキ（`rake.mode`、FS §5）：局の収入が正の人が払い、持ち点から引く。払った点は誰も受け取らない
        let rake = (self.rules.rake.mode != RakeMode::None).then(|| {
            // フィーバーの人が 1 回以上和了した局：その人のレーキは min(和了の回数 × `rake.fever_per_win`, `rake.fever_max`)（Q-B4）
            let fever = self.fever.map(|f| (f.seat, f.wins));
            let r = score::rakes(&self.rules, &self.start_scores, &self.scores, fever);
            for (s, x) in self.scores.iter_mut().zip(&r) {
                *s -= x;
            }
            r
        });
        self.emit(Event::KyokuEnd(Box::new(KyokuEnd {
            reason,
            rake,
            scores: self.scores.clone(),
            kyotaku: self.kyotaku,
            honba_next,
            renchan,
            chip_deltas: self.chip_deltas.clone(),
            chip_items: self.chip_items.clone(),
        })));
        self.outcome = Some(KyokuOutcome {
            hora,
            renchan,
            honba_next,
            kyotaku_next: self.kyotaku,
            scores: self.scores.clone(),
            chip_deltas: self.chip_deltas.clone(),
            oya_tenpai,
        });
        self.phase = Phase::Done;
    }
}

/// 喰い替えで、鳴いた直後に切れない牌の種類（ビット。`calls.kuikae`）：`called` は鳴いた牌、`chi` はチーで手から出した 2 枚
/// （ポン・大明槓は None）。`allowed` なら 0、`suji_allowed` なら鳴いた牌の種類だけ、`forbidden` ならチーの筋の反対側も
/// （例：3 を 45 で鳴いて 6）。エンジンの鳴いた後の打牌の選択肢と同じ関数（OBS_V3_DESIGN §J.11 の 2、2026-12-19 に公開）。
/// 抜きドラの牌を切れない決まり（`kita.discardable = false`）は手によるので、ここには入れない
pub fn kuikae_forbidden(rules: &Rules, called: TileKind, chi: Option<(TileKind, TileKind)>) -> u64 {
    let rule = rules.calls.kuikae;
    if rule == Kuikae::Allowed {
        return 0;
    }
    let mut m = 1u64 << called.index();
    if rule == Kuikae::Forbidden
        && let Some((a, b)) = chi
    {
        let (lo, hi) = if a < b {
            (a.index(), b.index())
        } else {
            (b.index(), a.index())
        };
        let c = called.index();
        let same_suit = |x: usize| x / 9 == c / 9;
        if c < lo && hi + 1 < 27 && same_suit(hi + 1) && (hi + 1) % 9 != 0 {
            // 鳴いた牌が下端：反対側の筋（例：3 を 45 で鳴いて 6）
            m |= 1 << (hi + 1);
        }
        if c > hi && lo >= 1 && same_suit(lo - 1) && lo % 9 != 0 {
            m |= 1 << (lo - 1);
        }
    }
    m
}

/// Q34 の別の道（段 2 の T4e）：一部の色だけが効果 5 の種類の、効果 5 の牌を席 `p` が門前に持つか（`minus` はその牌を 1 枚除いて数える。
/// 切る前の立直の聴牌の確かめなど）。牌の設定の卓でない・そういう種類がない卓はいつも false
fn dead_held(n: Option<&crate::tile_table::NukiTable>, p: &Player, minus: Option<Tile>) -> bool {
    let Some(n) = n else { return false };
    if n.partial_dead == 0 {
        return false;
    }
    agari::mask_kinds(n.partial_dead).any(|k| {
        Variant::ALL.iter().any(|&v| {
            n.dead[k.index()] >> v.index() & 1 == 1
                && Tile::colored(k, v).is_some_and(|t| p.count_of(t) > u8::from(minus == Some(t)))
        })
    })
}

/// [`nuki_discard_filter`] の牌の設定の卓の形（段 2 の T4e、§5.5 の 3 の `kita.mandatory`・`kita.discardable`）：種類でなく牌
/// （種類 × 印）で絞る。抜ける牌でない同じ種類の牌（例 黒の北）はいつも切れる。決まりは今の形と同じ：
/// 鳴いた後に抜けて `mandatory` なら打牌はない、ツモの後に抜けて `mandatory` なら抜ける牌は切れない、`discardable = false` なら
/// 抜ける牌は切れない（ほかに切れる牌がなく、抜けもしなければ切れる）
fn set_nuki_discard_filter(
    rules: &Rules,
    n: &crate::tile_table::NukiTable,
    cands: &mut Vec<(Tile, bool)>,
    kita_ok: bool,
    after_call: bool,
) {
    let must_kita = kita_ok && rules.kita.mandatory;
    if after_call && must_kita {
        cands.clear();
        return;
    }
    if must_kita {
        cands.retain(|(t, _)| !n.is_nuki(*t));
    }
    if !rules.kita.discardable && (kita_ok || cands.iter().any(|(t, _)| !n.is_nuki(*t))) {
        cands.retain(|(t, _)| !n.is_nuki(*t));
    }
}

/// 抜きドラの牌の種類（ビット。`kita.mode = "nukidora"` の卓だけ。ほかは 0）
pub fn nuki_kinds(rules: &Rules) -> u64 {
    if rules.kita.mode != KitaMode::Nukidora {
        return 0;
    }
    TileKind::all()
        .filter(|&k| rules.kita.is_nuki_tile(k))
        .fold(0, |m, k| m | 1 << k.index())
}

/// 鳴いた後に抜けるか（`kita.after_pon`。ポンの後だけ）：`hand` は鳴いた後の手、`wall_ok` は山の状態で嶺上牌を引けるか
/// （エンジンの `can_rinshan_on_turn(kita.on_haitei)`、観測は [`crate::wall_layout::WallTracker::can_rinshan_on_turn`]）
pub fn kita_after_call_ok(rules: &Rules, pon: bool, hand: &KindCounts, wall_ok: bool) -> bool {
    let held = (0..NUM_KINDS).any(|i| hand[i] > 0 && nuki_kinds(rules) >> i & 1 == 1);
    pon && rules.kita.after_pon && held && wall_ok
}

/// 鳴いた後に切れる牌の種類（ビット。OBS_V3_DESIGN §J.11 の (a)）：`hand` は鳴いた後の手、`forbidden` は喰い替え
/// （[`kuikae_forbidden`]）、`pon` はポンか（チーなら false）、`wall_ok` は嶺上牌を引けるか。エンジンの鳴いた後の打牌と同じ部品
/// （[`kita_after_call_ok`]・[`nuki_discard_filter`]）で
pub fn discard_kinds_after_call(
    rules: &Rules,
    hand: &KindCounts,
    forbidden: u64,
    pon: bool,
    wall_ok: bool,
) -> u64 {
    let kinds = (0..NUM_KINDS)
        .filter(|&i| hand[i] > 0)
        .fold(0u64, |m, i| m | 1 << i)
        & !forbidden;
    let kita_ok = nuki_kinds(rules) != 0 && kita_after_call_ok(rules, pon, hand, wall_ok);
    nuki_discard_filter(rules, kinds, kita_ok, true)
}

/// 打牌の候補の種類 `kinds`（ビット）から、抜きドラの決まりで切れない種類を除く（OBS_V3_DESIGN §J.11 の (a)）。エンジンの合法の打牌
/// （鳴いた後・ツモの後）と観測が同じ関数を使う。`kita_ok` は今抜けるか、`after_call` は鳴いた後の手番か。
/// - 鳴いた後に抜けて `kita.mandatory`：打牌はない（0。抜くだけ）
/// - ツモの後に抜けて `kita.mandatory`：抜きドラの牌は切れない
/// - `kita.discardable = false`：抜きドラの牌は切れない。ただしほかに切れる牌がなく、抜けもしなければ切れる（選べる手を 0 にしない）
pub fn nuki_discard_filter(rules: &Rules, kinds: u64, kita_ok: bool, after_call: bool) -> u64 {
    let nuki = nuki_kinds(rules);
    let must_kita = kita_ok && rules.kita.mandatory;
    if after_call && must_kita {
        return 0;
    }
    let mut k = kinds;
    if must_kita {
        k &= !nuki;
    }
    if nuki != 0 && !rules.kita.discardable {
        let keep = k & !nuki;
        if keep != 0 || kita_ok {
            k = keep;
        }
    }
    k
}

/// 包の人と、包の対象の役満の基本点（`pao` は和了者の包の記録〔鳴いた時に決まる〕、`r` は和了の結果）。本物の和了と観測の新しい版
/// （[`SeatView::win_now_v3`]）が同じ関数を使う
pub(crate) fn pao_payment(
    rules: &Rules,
    pao: &[(PaoYaku, u8)],
    r: &WinResult,
) -> Option<(u8, i64)> {
    if r.yakuman == 0 || r.kazoe {
        return None;
    }
    for &(y, seat) in pao {
        let yk = match y {
            PaoYaku::Daisangen => Yaku::Daisangen,
            PaoYaku::Daisuushii => Yaku::Daisuushii,
            PaoYaku::Suukantsu => Yaku::Suukantsu,
        };
        if let Some(item) = r.yaku.iter().find(|i| i.yaku == yk) {
            let base = match rules.yakuman.pao_scope {
                PaoScope::Full => r.base,
                PaoScope::PaoYakuOnly => yaku::yakuman_base(
                    rules,
                    &[yaku::YakuItem {
                        yakuman: item.yakuman.min(r.yakuman),
                        ..*item
                    }],
                ),
            };
            return Some((seat, base));
        }
    }
    None
}

/// 暗槓に晒す 4 枚（段 2 の T3、CUSTOM_TILES_PLAN §4.2 の K2）。`tiles` は手の中のその種類の牌（[`Player::tiles_of`] の並び）。
/// 4 枚ちょうどなら全部。5 枚以上なら、効果のある牌を手に残し、同じなら並び順で後の牌を残す
/// （効果の数の合計で比べるのは、効果の番号表を牌から読む T4 から。今は印のある牌を 1、ふつうの牌を 0 と数える）
fn ankan_tiles(tiles: Vec<Tile>) -> Vec<Tile> {
    assert!(tiles.len() >= 4, "ankan needs four tiles");
    let keep = tiles.len() - 4;
    if keep == 0 {
        return tiles;
    }
    let value = |t: &Tile| u8::from(t.variant() != Variant::Plain);
    // 手に残す牌：値が大きい順、同じなら後ろから
    let mut order: Vec<usize> = (0..tiles.len()).collect();
    order.sort_by(|&a, &b| value(&tiles[b]).cmp(&value(&tiles[a])).then(b.cmp(&a)));
    let kept = &order[..keep];
    (0..tiles.len())
        .filter(|i| !kept.contains(i))
        .map(|i| tiles[i])
        .collect()
}
