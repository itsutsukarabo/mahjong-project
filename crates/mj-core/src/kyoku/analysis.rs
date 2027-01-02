//! 局面の分析（学習の観測と計測に使う、席から見た情報だけの計算。D-083〜D-087、D-085）。
//!
//! 計算は [`SeatView`]（席から見える情報）の上の関数として1つだけ持つ。エンジン（`Kyoku::seat_view`）と
//! 観測（mj-features がイベント列から組み立てる）の両方がこれを呼ぶ。和了の判定・役は `yaku::evaluate_ext`、点は `score`（エンジンと同じ）。
//! 「見えない牌」は、その席から見て所在の分からない牌（4 − 自分の手牌・全員の河・副露・北抜き・めくれたドラ表示牌）。
//! 他家の手牌と山の区別はしない。

use super::*;
use crate::agari::Forms;
use crate::rules::Rules;
use crate::shanten::ShantenCalc;

/// 1シャンテンのとき「良い形の聴牌」とみなす待ちの残り枚数（以上。両面で 3 枚まで見えている形）
pub const GOOD_WAIT_REMAINING: u8 = 5;

/// 聴牌の形の待ちの情報（席から見た見えない牌で数える）
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct WaitInfo {
    /// 待ちの牌の種類の数
    pub kinds: u8,
    /// 待ちの牌の見えない枚数の合計（0 は空聴）
    pub remaining: u8,
    /// そのうち、立直しなくてもロンで役が付く待ちの見えない枚数（ダマで和了できる枚数）
    pub dama_remaining: u8,
    /// ダマでロンしたときの点数（待ちの牌の見えない枚数で重み付けした平均。役のない待ちは 0 として数える）。
    /// レーキのあるルールでは、その和了の分のレーキを引いた後（点差の欄〔`win_outlook`〕と同じ数え方。`score::rake_owed`）
    pub dama_points: f32,
    /// 立直してロンしたときの点数（一発・裏ドラを除く、同じ平均。門前でなければ 0）
    pub riichi_points: f32,
    /// `dama_remaining` のうち、ダマのロンの翻の合計（ドラ・赤 7・虹 7・抜きを含む、`points.one_han_promote_to` の昇格の前、役満でない）が
    /// ちょうど 1 の待ちの見えない枚数（2026-12-25、オーナー：配信の打ち方の指標のフィーバーの立直の分け方。観測には入れない：
    /// mj-py の `debug_obs` だけ）。翻は和了の評価と同じ `yaku::evaluate_ext` の `WinResult::han`
    pub dama_remaining_one_han: u8,
}

/// ポンの先読み（ポンした後、切れる牌の中で一番良いもの（シャンテン数が小さく、同じなら受け入れが多い）を切ったとき）
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct PonLook {
    pub shanten: i8,
    /// 次にシャンテン数が下がる牌の見えない枚数
    pub ukeire: u8,
    /// 聴牌なら待ちの見えない枚数（聴牌でなければ 0）
    pub wait_remaining: u8,
    /// 役が確定している（このポンか、すでにある副露が役牌）
    pub yaku_fixed: bool,
}

/// ポンの先読みの詳しい版（2026-12-12、無意味なポンの調べ。観測には入れない：mj-py の `debug_obs` だけ）
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct PonDetail {
    /// 観測に入る先読み（`pon_lookahead` と同じ）
    pub look: PonLook,
    /// 一番良い打牌（`look` を選んだもの）の後が聴牌なら、役の付く待ちの見えない枚数（`WaitInfo::dama_remaining`。聴牌でなければ 0）
    pub best_dama_remaining: u8,
    /// 聴牌になる打牌のうち、役の付く待ちの見えない枚数が一番多いもの（一番良い打牌の選び方が役を見ていないので別に。なければ 0）
    pub any_dama_remaining: u8,
    /// 聴牌になる打牌の数（種類）
    pub tenpai_discards: u8,
    /// タンヤオの形：ある打牌の後、手と副露（このポンを含む）が全部 2〜8 の数牌
    pub tanyao_shape: bool,
}

/// 手の今の形（13枚形ならその形、14枚形なら一番良い打牌の後）
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Shape {
    pub shanten: i8,
    pub ukeire: u8,
}

/// 打牌の候補の牌の安全度（立直している他家に対して。D-087）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Safety {
    /// 立直している他家の数
    pub riichi: u8,
    /// 立直者全員に現物（その人の河にある、またはその人の立直の後に他家が切って和了されなかった牌）
    pub genbutsu_all: bool,
    /// 立直者全員に、両面待ちでは当たらない（筋。ルールにない牌・字牌は両面にならない）
    pub ryanmen_safe_all: bool,
}

/// 北抜き・槓の種類（D-101）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KanAct {
    Kita,
    Ankan,
    Kakan,
    Daiminkan,
}

/// 北抜き・槓の後の形（D-101。嶺上牌を引く前の 13枚形）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KanLook {
    pub shanten: i8,
    pub ukeire: u8,
    /// 聴牌なら待ちの残り枚数（見えていない枚数）、聴牌でなければ 0
    pub wait_remaining: u8,
    /// 前と後の両方で聴牌し、待ちの種類が同じ（前：北抜き・暗槓・加槓はその牌を切った形、大明槓は今の 13枚形）
    pub waits_same: bool,
    /// 後の形の待ち（牌の種類のビット。聴牌でなければ 0）
    pub waits: u64,
}

/// 席から見える情報（自分の手・副露、見えている牌、場の情報、立直者の現物）
#[derive(Debug, Clone, PartialEq)]
pub struct SeatView {
    /// 自分の手の中の牌（3n+1 か 3n+2 枚）
    pub hand: KindCounts,
    /// 自分の副露（暗槓を含む）
    pub sets: Vec<OpenSet>,
    /// 門前（暗槓だけなら門前）
    pub closed: bool,
    /// 見えている牌（自分の手を含む）
    pub seen: KindCounts,
    /// 種類ごとの牌の枚数（ルールの牌の決まり、[`crate::wall::kind_copies`]。見えない枚数は `copies − seen`。2026-12-20）
    pub copies: KindCounts,
    /// 受け入れ・良い形を版 2 のための凍結の数え方で数えるか（[`crate::wall::shape_counts_frozen`] で決める。
    /// 天鳳三麻・雀魂三麻は凍結、フィーバー三麻などの広い卓と `tiles.copies` の上書きのある卓は `copies − seen`。オーナー 2026-12-21）
    pub shape_frozen: bool,
    /// めくれたドラ表示牌
    pub dora_indicators: Vec<TileKind>,
    pub bakaze: TileKind,
    pub jikaze: TileKind,
    pub oya: bool,
    /// 自分の赤牌の数（手と副露）
    pub aka: u8,
    pub kita: u8,
    /// 立直している他家ごとの現物のマスク（牌の種類のビット。席の順）
    pub riichi_genbutsu: Vec<u64>,
    /// 天鳳三麻・雀魂三麻にない情報（その卓ではいつも `SeatExt::default()`）
    pub ext: SeatExt,
}

/// [`SeatView`] のうち、フィーバー三麻などの卓だけの情報（FEVER_RULES_PLAN §21.8）。どれも席から見えるもの。
/// 天鳳三麻・雀魂三麻では全部 0・なしで、見積もりは今までと同じ
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SeatExt {
    /// 抜いた牌のうち**北以外**の種類ごとの枚数（北は `SeatView::kita` − この合計）。
    /// 北抜きの候補は `kita` だけを増減して差を見るので、北をここに入れると、その差が消える
    pub pulled: KindCounts,
    /// 自分の手と副露の赤 7・虹 7 の枚数（m・p・s）。翻はどちらも 1 枚 1 翻だが（RULES_SOURCE_FEVER §2.1、
    /// `dora.red_seven_han`・`rainbow_seven_han`）、アリスの転落カウントの始めの値は虹 7 だけを数える
    /// （同 §4、`alice.fall_start = "rainbow_count"`）ので、分けて持つ
    pub red_sevens: [u8; 3],
    pub rainbow_sevens: [u8; 3],
    /// 北がだれにとっても役牌（`kita.north_as_meld = "yakuhai"`）
    pub north_yakuhai: bool,
    /// フィーバーが始まっているか
    pub fever: Option<FeverSeen>,
}

impl Default for SeatExt {
    fn default() -> Self {
        SeatExt {
            pulled: [0; NUM_KINDS],
            red_sevens: [0; 3],
            rainbow_sevens: [0; 3],
            north_yakuhai: false,
            fever: None,
        }
    }
}

/// 始まっているフィーバー（席から見たもの）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FeverSeen {
    /// 自分がフィーバーの人
    pub mine: bool,
    /// フィーバーの人の、始まった後の和了の回数
    pub wins: u8,
}

/// 赤・虹の枚数（1 組の手の中）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(super) struct Marks {
    pub aka: u8,
    pub red_sevens: u8,
    pub rainbow_sevens: u8,
}

/// 印付きの牌の枚数 `marked`（m・p・s）が、印のある種類ではその種類の牌の全部（ふつうは 4 枚、[`crate::wall::kind_copies`]）か
/// （1 種類もなければ false）。
/// フィーバーの 5p・5s は 4 枚とも赤 5、7m・7p・7s は赤 3 ＋ 虹 1（RULES_SOURCE_FEVER §2.1・§2.1b、
/// `tiles.red_fives`・`red_sevens`・`rainbow_sevens`）。天鳳三麻・雀魂三麻の 5 は 4 枚のうち 1 枚だけ赤なので false
fn all_marked(rules: &Rules, marked: [u8; 3], kinds: [usize; 3]) -> bool {
    let mut any = false;
    let all = crate::wall::kind_copies(&rules.tiles);
    for (n, k) in marked.into_iter().zip(kinds) {
        let copies = all[k];
        if n > 0 && copies > 0 {
            if n < copies {
                return false;
            }
            any = true;
        }
    }
    any
}

/// 5m・5p・5s
const FIVE_KINDS: [usize; 3] = [4, 13, 22];

/// ルールで使う牌か（牌山の牌の集合と同じ判定：その種類の牌が 1 枚以上ある、[`crate::wall::kind_copies`]。D-171）
fn kind_exists(rules: &Rules, k: usize) -> bool {
    if rules.tiles.copies.is_empty() && rules.tiles.set.is_empty() {
        // 上書きのないルールは `tiles.manzu` だけで決まる（同じ答え。表を作らない）。牌の設定の卓は萬子の値を読まず、表の枚数で決める
        // （Q-フィーバー-27 の答え b。前は三麻を元にした卓で萬子の値 `all` を読み、ない 2m〜8m を「ある」とみなしていた）
        return crate::wall::kind_in_use(rules.tiles.manzu, TileKind::new(k as u8).expect("kind"));
    }
    crate::wall::kind_copies(&rules.tiles)[k] > 0
}

impl SeatView {
    /// 版 2 のための凍結の数え方の見えない枚数：4 − 見えた枚数。使わない種類（2m〜8m）も 4 枚と数える。
    /// 版 2 は D-147 で凍結のため前の数え方のまま。版 3 からは wall::kind_copies の数え方（オーナー 2026-12-20）。
    ///
    /// 使うのは受け入れ・良い形の数え方（[`Self::shape_of`] に渡す枚数と [`Self::good_shape_count`]）だけ。
    /// 版 2 の候補の項（`cand_x`）を版 3 も同じ配列で使い、版 3 の行動の欄は版 2 の行動の欄を写すので、天鳳三麻・雀魂三麻の版 3 も
    /// この数え方を通る。学習が動いている間（新②・この後の段も）は、天鳳三麻・雀魂三麻の版 3 の値を変えない。替えるのは段の切れ目で、
    /// オーナーが決める（OBS_V3_DESIGN §J.6、オーナー 2026-12-21）。待ちの残り・裏ドラ・役の距離は [`Self::unseen`]
    ///
    /// 凍結にするのは [`Self::shape_frozen`] の卓だけ（天鳳三麻・雀魂三麻）。受け入れの数え方は [`Self::shape_unseen`] を通す
    pub fn unseen_v2_frozen(&self) -> KindCounts {
        let mut out = [0u8; NUM_KINDS];
        for k in 0..NUM_KINDS {
            out[k] = 4u8.saturating_sub(self.seen[k]);
        }
        out
    }

    /// 受け入れ・良い形の数え方の見えない枚数：凍結の卓（[`Self::shape_frozen`]）では [`Self::unseen_v2_frozen`]、
    /// ほか（フィーバー三麻などの広い卓・`tiles.copies` の上書きのある卓）では [`Self::unseen`]（オーナー 2026-12-21）
    pub fn shape_unseen(&self) -> KindCounts {
        if self.shape_frozen {
            self.unseen_v2_frozen()
        } else {
            self.unseen()
        }
    }

    /// 見えない枚数（種類ごとの牌の枚数 `copies` − 見えた枚数。ルールで使わない種類は 0）
    pub fn unseen(&self) -> KindCounts {
        let mut out = [0u8; NUM_KINDS];
        for k in 0..NUM_KINDS {
            out[k] = self.copies[k].saturating_sub(self.seen[k]);
        }
        out
    }

    fn melds(&self) -> u8 {
        self.sets.len() as u8
    }

    fn yakuhai(&self, k: TileKind) -> bool {
        self.yakuhai_kind(k.index())
    }

    /// 抜いた牌の種類ごとの枚数
    pub(super) fn nuki(&self) -> KindCounts {
        let mut out = self.ext.pulled;
        out[NORTH] = self.kita.saturating_sub(out.iter().sum());
        out
    }

    /// 和了の形 `hand`（和了牌を含む手の中の牌）・副露 `sets` の、赤 5・赤 7・虹 7 の枚数。
    /// **印のある種類が 4 枚とも印付きなら、形にある枚数がそのまま印の枚数**（切った牌・鳴いた牌・和了牌の分も正しい）。
    /// そうでないルール（天鳳三麻・雀魂三麻の赤 5）は、今までどおり持っている枚数の欄（＋ `extra_aka`）で、和了牌の印は数えない。
    /// 7 の赤と虹の内訳：持っている虹 7 は残っていると数え、残りを赤とする（種類だけでは、切る・鳴く・和了する 7 が虹か分からない。
    /// 虹を切ったときは、呼ぶ側が `ext.rainbow_sevens` を直す）。翻は同じなので、点は内訳によらない
    pub(super) fn marks(
        &self,
        rules: &Rules,
        hand: &KindCounts,
        sets: &[OpenSet],
        extra_aka: u8,
    ) -> Marks {
        let t = &rules.tiles;
        let count = |k: usize| {
            let in_sets: u8 = sets
                .iter()
                .map(|s| match s.kind {
                    OpenKind::Chi => u8::from((s.tile.index()..s.tile.index() + 3).contains(&k)),
                    _ if s.tile.index() != k => 0,
                    OpenKind::Pon => 3,
                    OpenKind::Minkan | OpenKind::Ankan => 4,
                })
                .sum();
            hand[k] + in_sets
        };
        let mut out = Marks {
            aka: self.aka + extra_aka,
            red_sevens: self.ext.red_sevens.iter().sum(),
            rainbow_sevens: self.ext.rainbow_sevens.iter().sum(),
        };
        let copies = crate::wall::kind_copies(t);
        // その色の牌が全部印付き（印の枚数 ＝ その種類の枚数）
        let full = |marked: u8, k: usize| marked > 0 && marked == copies[k];
        let fives = [t.red_fives.m, t.red_fives.p, t.red_fives.s];
        if all_marked(rules, fives, FIVE_KINDS) {
            out.aka = (0..3)
                .filter(|&s| full(fives[s], FIVE_KINDS[s]))
                .map(|s| count(FIVE_KINDS[s]))
                .sum();
        }
        let sevens = [
            t.red_sevens.m + t.rainbow_sevens.m,
            t.red_sevens.p + t.rainbow_sevens.p,
            t.red_sevens.s + t.rainbow_sevens.s,
        ];
        if all_marked(rules, sevens, SEVEN_KINDS) {
            (out.red_sevens, out.rainbow_sevens) = (0, 0);
            for s in (0..3).filter(|&s| full(sevens[s], SEVEN_KINDS[s])) {
                let n = count(SEVEN_KINDS[s]);
                let rainbow = self.ext.rainbow_sevens[s].min(n);
                out.rainbow_sevens += rainbow;
                out.red_sevens += n - rainbow;
            }
        }
        out
    }

    /// 和了の評価に足す情報（抜いた牌の種類ごとの枚数、赤 7・虹 7）
    pub(super) fn win_extra(&self, m: Marks) -> yaku::WinExtra {
        yaku::WinExtra {
            nuki: self.nuki(),
            red_sevens: m.red_sevens,
            rainbow_sevens: m.rainbow_sevens,
        }
    }

    /// 13 枚形の手 `hand`（副露 `sets`）で今立直するとフィーバーになるか。なるなら `Some(ダブルか)`。
    /// エンジンの `Kyoku::fever_reach` と同じ関数（[`fever_by_counts`]）で数える。立直できる形かは見ない
    pub fn fever_if_riichi(
        &self,
        rules: &Rules,
        hand: &KindCounts,
        sets: &[OpenSet],
    ) -> Option<bool> {
        if !rules.fever.enabled() || self.ext.fever.is_some() {
            return None;
        }
        let sevens = SEVEN_KINDS.map(|k| {
            let ankan = sets
                .iter()
                .any(|s| s.kind == OpenKind::Ankan && s.tile.index() == k);
            hand[k] + if ankan { 4 } else { 0 }
        });
        fever_by_counts(rules, &sevens, &self.nuki())
    }

    /// レーキの数え方（`score::points_after_rake` の `fever_wins`）：自分がフィーバーの人なら今までの和了の回数、
    /// `riichi`（これから立直する）でフィーバーになる手なら 0 回、ほかは None（ふつうのレーキ）
    pub(super) fn rake_wins(
        &self,
        rules: &Rules,
        hand: &KindCounts,
        sets: &[OpenSet],
        riichi: bool,
    ) -> Option<u8> {
        match self.ext.fever {
            Some(f) => f.mine.then_some(f.wins),
            None => (riichi && self.fever_if_riichi(rules, hand, sets).is_some()).then_some(0),
        }
    }

    /// 副露（暗槓を含む）に役牌の刻子・槓子がある
    pub fn open_yakuhai(&self) -> bool {
        self.sets
            .iter()
            .any(|s| s.kind != OpenKind::Chi && self.yakuhai(s.tile))
    }

    /// 13枚形の手 `hand`（副露は `sets`）が聴牌なら待ちの情報
    pub(super) fn wait_info_sets(
        &self,
        rules: &Rules,
        hand: &KindCounts,
        sets: &[OpenSet],
        closed: bool,
        unseen: &KindCounts,
    ) -> Option<WaitInfo> {
        self.wait_info_sets_kind(rules, hand, sets, closed, unseen, RiichiKind::Single)
    }

    /// [`Self::wait_info_sets`] の、立直の列を立直の種類 `riichi_kind`（今立直を宣言したときの種類。ダブル立直を区別する）で
    /// 数える版（FEVER_RULES_PLAN §25 の 3、OBS_V3_DESIGN §D.1 の 5）。`RiichiKind::Single` なら今の関数と同じ値
    pub(super) fn wait_info_sets_kind(
        &self,
        rules: &Rules,
        hand: &KindCounts,
        sets: &[OpenSet],
        closed: bool,
        unseen: &KindCounts,
        riichi_kind: RiichiKind,
    ) -> Option<WaitInfo> {
        let waits = Forms::of(rules).waits(hand, closed);
        if waits == 0 {
            return None;
        }
        // その牌のロンの点（その和了の分のレーキを引いた後）。役がなければ None
        // 点（レーキの後）と、ちょうど 1 翻（役満でない、昇格の前）か
        let points =
            |w: TileKind, riichi: RiichiKind, rake_wins: Option<u8>| -> Option<(i64, bool)> {
                let mut h = *hand;
                h[w.index()] += 1;
                let marks = self.marks(rules, &h, sets, 0);
                let input = WinInput {
                    rules,
                    hand: h,
                    win_tile: w,
                    sets,
                    tsumo: false,
                    riichi,
                    ippatsu: false,
                    haitei: false,
                    houtei: false,
                    rinshan: false,
                    chankan: false,
                    first_draw: false,
                    oya: self.oya,
                    bakaze: self.bakaze,
                    jikaze: self.jikaze,
                    dora_indicators: &self.dora_indicators,
                    ura_indicators: &[],
                    aka: marks.aka,
                    kita: self.kita,
                };
                yaku::evaluate_ext(&input, &self.win_extra(marks))
                    .filter(|r| r.yakuman > 0 || r.yaku_han() > 0)
                    .map(|r| {
                        let p = score::ron_points(rules, self.oya, r.base);
                        (
                            score::points_after_rake(rules, p, rake_wins),
                            r.yakuman == 0 && r.han == 1,
                        )
                    })
            };
        let dama_rake = self.rake_wins(rules, hand, sets, false);
        let riichi_rake = self.rake_wins(rules, hand, sets, closed);
        let mut info = WaitInfo::default();
        let (mut dama_sum, mut riichi_sum) = (0i64, 0i64);
        for w in agari::mask_kinds(waits) {
            let n = unseen[w.index()];
            info.kinds += 1;
            info.remaining += n;
            if let Some((d, one_han)) = points(w, RiichiKind::None, dama_rake) {
                info.dama_remaining += n;
                if one_han {
                    info.dama_remaining_one_han += n;
                }
                dama_sum += d * i64::from(n);
            }
            if closed {
                let r = points(w, riichi_kind, riichi_rake).map_or(0, |(p, _)| p);
                riichi_sum += r * i64::from(n);
            }
        }
        if info.remaining > 0 {
            info.dama_points = dama_sum as f32 / f32::from(info.remaining);
            info.riichi_points = riichi_sum as f32 / f32::from(info.remaining);
        }
        Some(info)
    }

    /// D-101：北抜き・暗槓・加槓・大明槓（`kind` の牌）をした後の形。できない形なら None
    pub fn kan_lookahead(
        &self,
        rules: &Rules,
        calc: &ShantenCalc,
        act: KanAct,
        kind: TileKind,
    ) -> Option<KanLook> {
        let k = kind.index();
        let mut h = self.hand;
        let mut sets = self.sets.clone();
        let mut closed = self.closed;
        // 前の形（待ちを比べる）
        let mut before = self.hand;
        match act {
            KanAct::Kita | KanAct::Kakan => {
                if h[k] == 0 {
                    return None;
                }
                h[k] -= 1;
                before[k] -= 1;
                if act == KanAct::Kakan {
                    let i = sets
                        .iter()
                        .position(|s| s.kind == OpenKind::Pon && s.tile == kind)?;
                    sets[i].kind = OpenKind::Minkan;
                }
            }
            KanAct::Ankan => {
                if h[k] < 4 {
                    return None;
                }
                h[k] -= 4;
                before[k] -= 1;
                sets.push(OpenSet {
                    kind: OpenKind::Ankan,
                    tile: kind,
                });
            }
            KanAct::Daiminkan => {
                if h[k] < 3 {
                    return None;
                }
                h[k] -= 3;
                sets.push(OpenSet {
                    kind: OpenKind::Minkan,
                    tile: kind,
                });
                closed = false;
            }
        }
        let unseen = self.unseen();
        let melds = sets.len() as u8;
        let sh = Self::shape_of(calc, &h, melds, &self.shape_unseen());
        let wait = self.wait_info_sets(rules, &h, &sets, closed, &unseen);
        let mask = |hand: &KindCounts, m: u8| -> u64 {
            let mut out = 0u64;
            for x in 0..NUM_KINDS {
                // 引けない種類（手にその種類の全部がある、使わない種類）は数えない
                if hand[x] >= self.copies[x] || !kind_exists(rules, x) {
                    continue;
                }
                let mut hh = *hand;
                hh[x] += 1;
                if calc.shanten(&hh, m) == -1 {
                    out |= 1 << x;
                }
            }
            out
        };
        let after_m = mask(&h, melds);
        let before_m = mask(&before, self.melds());
        Some(KanLook {
            shanten: sh.shanten,
            ukeire: sh.ukeire,
            wait_remaining: wait.map_or(0, |w| w.remaining),
            waits_same: after_m != 0 && after_m == before_m,
            waits: after_m,
        })
    }

    /// 自分の手（3n+2 枚形）から `kind` を1枚切ったときの待ち（牌の種類のビット。聴牌でなければ 0）
    pub fn discard_waits(&self, rules: &Rules, calc: &ShantenCalc, kind: TileKind) -> u64 {
        let k = kind.index();
        if self.hand[k] == 0 {
            return 0;
        }
        let mut h = self.hand;
        h[k] -= 1;
        let m = self.melds();
        let mut out = 0u64;
        for x in 0..NUM_KINDS {
            if h[x] >= self.copies[x] || !kind_exists(rules, x) {
                continue;
            }
            let mut hh = h;
            hh[x] += 1;
            if calc.shanten(&hh, m) == -1 {
                out |= 1 << x;
            }
        }
        out
    }

    /// 自分の手（13枚形）が聴牌なら待ちの情報
    pub fn wait_info(&self, rules: &Rules) -> Option<WaitInfo> {
        self.wait_info_sets(rules, &self.hand, &self.sets, self.closed, &self.unseen())
    }

    /// 自分の手（3n+2 枚形）から `kind` を1枚切ったときの待ちの情報（聴牌でなければ None）
    pub fn discard_wait_info(&self, rules: &Rules, kind: TileKind) -> Option<WaitInfo> {
        if self.hand[kind.index()] == 0 {
            return None;
        }
        let mut h = self.hand;
        h[kind.index()] -= 1;
        self.wait_info_sets(rules, &h, &self.sets, self.closed, &self.unseen())
    }

    /// [`Self::wait_info`] の、立直の列を `riichi_kind`（[`Kyoku::riichi_kind_if_declared`]）で数える版（FEVER_RULES_PLAN §25 の 3）
    pub fn wait_info_v3(&self, rules: &Rules, riichi_kind: RiichiKind) -> Option<WaitInfo> {
        let unseen = self.unseen();
        self.wait_info_sets_kind(
            rules,
            &self.hand,
            &self.sets,
            self.closed,
            &unseen,
            riichi_kind,
        )
    }

    /// [`Self::discard_wait_info`] の、立直の列を `riichi_kind` で数える版（FEVER_RULES_PLAN §25 の 3）
    pub fn discard_wait_info_v3(
        &self,
        rules: &Rules,
        kind: TileKind,
        riichi_kind: RiichiKind,
    ) -> Option<WaitInfo> {
        if self.hand[kind.index()] == 0 {
            return None;
        }
        let mut h = self.hand;
        h[kind.index()] -= 1;
        let unseen = self.unseen();
        self.wait_info_sets_kind(rules, &h, &self.sets, self.closed, &unseen, riichi_kind)
    }

    pub(super) fn shape_of(
        calc: &ShantenCalc,
        hand: &KindCounts,
        melds: u8,
        unseen: &KindCounts,
    ) -> Shape {
        let sh = calc.shanten(hand, melds);
        let mut uk = 0u8;
        for k in 0..NUM_KINDS {
            // 見えない枚数が 0 の種類（手にその種類の全部がある種類を含む：見えた牌は自分の手を含む）
            if unseen[k] == 0 {
                continue;
            }
            let mut h = *hand;
            h[k] += 1;
            if calc.shanten(&h, melds) < sh {
                uk += unseen[k];
            }
        }
        Shape {
            shanten: sh,
            ukeire: uk,
        }
    }

    /// 手の今の形（13枚形ならそのまま、3n+2 枚形なら一番良い打牌の後）
    /// 受け入れは [`Self::shape_unseen`]（凍結の卓では版 2 のための凍結の数え方）
    pub fn current_shape(&self, calc: &ShantenCalc) -> Shape {
        let unseen = self.shape_unseen();
        let total: u32 = self.hand.iter().map(|&x| u32::from(x)).sum();
        if total % 3 == 1 {
            return Self::shape_of(calc, &self.hand, self.melds(), &unseen);
        }
        let mut best: Option<Shape> = None;
        for k in 0..NUM_KINDS {
            if self.hand[k] == 0 {
                continue;
            }
            let mut h = self.hand;
            h[k] -= 1;
            let s = Self::shape_of(calc, &h, self.melds(), &unseen);
            if best.is_none_or(|b| {
                (s.shanten, std::cmp::Reverse(s.ukeire)) < (b.shanten, std::cmp::Reverse(b.ukeire))
            }) {
                best = Some(s);
            }
        }
        best.unwrap_or_default()
    }

    /// 1シャンテンの 13枚形 `hand` で、引くと良い形の聴牌（待ちの残り `GOOD_WAIT_REMAINING` 枚以上）を取れる牌の見えない枚数。
    /// 1シャンテンでなければ 0。
    /// 枚数と待ちは [`Self::shape_unseen`]。凍結の卓では待ちも版 2 のための凍結の数え方（[`ShantenCalc::waits_v2_frozen`]）
    pub fn good_shape_count(&self, calc: &ShantenCalc, hand: &KindCounts) -> u8 {
        if calc.shanten(hand, self.melds()) != 1 {
            return 0;
        }
        let unseen = self.shape_unseen();
        let mut out = 0u8;
        // 手にその種類の全部がある種類は引けない（5 枚以上の牌がある卓は牌の表の枚数、ほかは今のまま 4 枚。段 2 の T3）。
        // 5 枚以上の卓かは 1 回だけ読む（Q-フィーバー-7 の答え a）
        let many = calc.has_many();
        for k in 0..NUM_KINDS {
            let full = if many {
                hand[k] >= calc.hand_limit(k)
            } else {
                hand[k] >= 4
            };
            if unseen[k] == 0 || full {
                continue;
            }
            let mut h = *hand;
            h[k] += 1;
            let mut u = unseen;
            u[k] -= 1;
            let mut best = None::<u8>;
            for d in 0..NUM_KINDS {
                if h[d] == 0 {
                    continue;
                }
                let mut h2 = h;
                h2[d] -= 1;
                let w = if self.shape_frozen {
                    calc.waits_v2_frozen(&h2, self.closed)
                } else {
                    calc.waits(&h2, self.closed)
                };
                if w == 0 {
                    continue;
                }
                let rem: u8 = agari::mask_kinds(w).map(|x| u[x.index()]).sum();
                best = Some(best.map_or(rem, |b| b.max(rem)));
            }
            if best.is_some_and(|b| b >= GOOD_WAIT_REMAINING) {
                out += unseen[k];
            }
        }
        out
    }

    /// `kind` をポンした後の先読み（喰い替えになる同じ種類の打牌は除く）。対子がなければ None
    pub fn pon_lookahead(
        &self,
        rules: &Rules,
        calc: &ShantenCalc,
        kind: TileKind,
    ) -> Option<PonLook> {
        self.pon_lookahead_detail(rules, calc, kind).map(|d| d.look)
    }

    /// `pon_lookahead` の詳しい版（`look` は同じ値）
    pub fn pon_lookahead_detail(
        &self,
        rules: &Rules,
        calc: &ShantenCalc,
        kind: TileKind,
    ) -> Option<PonDetail> {
        if self.hand[kind.index()] < 2 {
            return None;
        }
        let mut h = self.hand;
        h[kind.index()] -= 2;
        let melds = self.melds() + 1;
        let unseen = self.unseen();
        // 受け入れは shape_unseen（凍結の卓では版 2 のための凍結の数え方）
        let frozen = self.shape_unseen();
        let mut sets = self.sets.clone();
        sets.push(OpenSet {
            kind: OpenKind::Pon,
            tile: kind,
        });
        let yaku_fixed = self.yakuhai(kind) || self.open_yakuhai();
        let simple = |i: usize| i < 27 && (1..=7).contains(&(i % 9));
        let sets_simple = sets.iter().all(|x| simple(x.tile.index()));
        let mut best: Option<PonLook> = None;
        let mut best_dama = 0u8;
        let (mut any_dama, mut tenpai_discards, mut tanyao_shape) = (0u8, 0u8, false);
        for k in 0..NUM_KINDS {
            if h[k] == 0 || k == kind.index() {
                continue;
            }
            let mut h2 = h;
            h2[k] -= 1;
            tanyao_shape |= sets_simple && (0..NUM_KINDS).all(|i| h2[i] == 0 || simple(i));
            let s = Self::shape_of(calc, &h2, melds, &frozen);
            let info = if s.shanten == 0 {
                self.wait_info_sets(rules, &h2, &sets, false, &unseen)
            } else {
                None
            };
            let wait_remaining = info.map_or(0, |w| w.remaining);
            let dama = info.map_or(0, |w| w.dama_remaining);
            if s.shanten == 0 {
                tenpai_discards += 1;
                any_dama = any_dama.max(dama);
            }
            let cand = PonLook {
                shanten: s.shanten,
                ukeire: s.ukeire,
                wait_remaining,
                yaku_fixed,
            };
            let key = |x: &PonLook| {
                (
                    x.shanten,
                    std::cmp::Reverse(x.ukeire),
                    std::cmp::Reverse(x.wait_remaining),
                )
            };
            if best.as_ref().is_none_or(|b| key(&cand) < key(b)) {
                best = Some(cand);
                best_dama = dama;
            }
        }
        best.map(|look| PonDetail {
            look,
            best_dama_remaining: best_dama,
            any_dama_remaining: any_dama,
            tenpai_discards,
            tanyao_shape,
        })
    }

    /// 牌の種類 `kind` の安全度（立直者全員について。立直者がいなければ riichi = 0 で他は false）
    pub fn safety(&self, rules: &Rules, kind: TileKind) -> Safety {
        let n = self.riichi_genbutsu.len() as u8;
        if n == 0 {
            return Safety::default();
        }
        let k = kind.index();
        let bit = |x: usize| 1u64 << x;
        let genbutsu_all = self.riichi_genbutsu.iter().all(|m| m & bit(k) != 0);
        let ryanmen_safe_all = self.riichi_genbutsu.iter().all(|m| {
            if k >= 27 {
                return true;
            }
            let (base, num) = (k / 9 * 9, k % 9);
            // 下の両面（num-2・num-1 の塔子で num-3・num 待ち）。塔子の牌と num-3 がルールにあるときだけ
            let below = num >= 3
                && kind_exists(rules, base + num - 2)
                && kind_exists(rules, base + num - 1)
                && kind_exists(rules, base + num - 3);
            // 上の両面（num+1・num+2 の塔子で num・num+3 待ち）
            let above = num + 3 <= 8
                && kind_exists(rules, base + num + 1)
                && kind_exists(rules, base + num + 2)
                && kind_exists(rules, base + num + 3);
            (!below || m & bit(base + num - 3) != 0) && (!above || m & bit(base + num + 3) != 0)
        });
        Safety {
            riichi: n,
            genbutsu_all,
            ryanmen_safe_all,
        }
    }
}

impl Kyoku {
    /// エンジンの状態から作った、席 `seat` から見える情報（観測の側の組み立てと突き合わせるテストにも使う）
    pub fn seat_view(&self, seat: u8) -> SeatView {
        let p = &self.players[usize::from(seat)];
        let mut seen = p.c;
        for q in &self.players {
            for t in &q.discards {
                seen[t.kind().index()] += 1;
            }
            for m in &q.melds {
                // 鳴いた牌は河で数えているので、手から出した牌だけ（暗槓は4枚とも）
                let mut skip = m.called;
                for t in &m.tiles {
                    if skip == Some(*t) {
                        skip = None;
                        continue;
                    }
                    seen[t.kind().index()] += 1;
                }
            }
            // 抜いた牌（種類ごと。D-171）
            for (s, n) in seen.iter_mut().zip(&q.nuki) {
                *s += n;
            }
        }
        for t in &self.dora_indicators[..self.revealed] {
            seen[t.kind().index()] += 1;
        }
        // フィーバーの人の和了で見せた裏ドラ表示牌（もう引かれない）。アリスでめくった牌は、まだ引けるので数えない
        let shown = self.fever.map_or(0, |f| usize::from(f.ura_shown));
        for t in &self.ura_indicators[..shown] {
            seen[t.kind().index()] += 1;
        }
        let riichi_genbutsu = self
            .players
            .iter()
            .enumerate()
            .filter(|(i, q)| *i as u8 != seat && q.riichi.is_some())
            .map(|(_, q)| q.discard_mask | q.riichi_passed)
            .collect();
        SeatView {
            hand: p.c,
            sets: p.sets(),
            closed: p.closed(),
            seen,
            copies: crate::wall::kind_copies(&self.rules.tiles),
            shape_frozen: crate::wall::shape_counts_frozen(&self.rules),
            dora_indicators: self.dora_kinds(),
            bakaze: self.bakaze_kind(),
            jikaze: self.jikaze(seat),
            oya: seat == self.oya,
            aka: p.aka_total(),
            kita: p.kita,
            riichi_genbutsu,
            ext: self.seat_ext(seat),
        }
    }

    /// 席 `seat` の見え方のうち、天鳳三麻・雀魂三麻にない情報
    fn seat_ext(&self, seat: u8) -> SeatExt {
        let p = &self.players[usize::from(seat)];
        let mut pulled = p.nuki;
        pulled[NORTH] = 0;
        let sevens = |v: Variant| {
            [0, 1, 2].map(|s| {
                let in_melds = p
                    .melds
                    .iter()
                    .flat_map(|m| m.tiles.iter())
                    .filter(|t| t.variant() == v && t.kind().index() == SEVEN_KINDS[s])
                    .count() as u8;
                p.marked[SEVEN_KINDS[s]][v.index()] + in_melds
            })
        };
        SeatExt {
            pulled,
            red_sevens: sevens(Variant::Red),
            rainbow_sevens: sevens(Variant::Rainbow),
            north_yakuhai: self.rules.kita.north_as_meld == NorthAsMeld::Yakuhai,
            fever: self.fever.map(|f| FeverSeen {
                mine: f.seat == seat,
                wins: f.wins,
            }),
        }
    }

    /// 席 `seat` から見えない牌の枚数（種類ごと）
    pub fn unseen_counts(&self, seat: u8) -> KindCounts {
        self.seat_view(seat).unseen()
    }

    /// 席 `seat` の手（13枚形）が聴牌なら待ちの情報
    pub fn wait_info(&self, seat: u8) -> Option<WaitInfo> {
        self.seat_view(seat).wait_info(&self.rules)
    }

    /// 席 `seat` の手（3n+2 枚形）から `kind` を1枚切ったときの待ちの情報
    pub fn discard_wait_info(&self, seat: u8, kind: TileKind) -> Option<WaitInfo> {
        self.seat_view(seat).discard_wait_info(&self.rules, kind)
    }

    /// 席 `seat` の手の今の形
    pub fn current_shape(&self, calc: &ShantenCalc, seat: u8) -> Shape {
        self.seat_view(seat).current_shape(calc)
    }

    /// 席 `seat` が `kind` をポンした後の先読み
    pub fn pon_lookahead(&self, calc: &ShantenCalc, seat: u8, kind: TileKind) -> Option<PonLook> {
        self.seat_view(seat).pon_lookahead(&self.rules, calc, kind)
    }

    /// 席 `seat` が `kind` をポンした後の先読みの詳しい版（観測には入れない。調べ用）
    pub fn pon_lookahead_detail(
        &self,
        calc: &ShantenCalc,
        seat: u8,
        kind: TileKind,
    ) -> Option<PonDetail> {
        self.seat_view(seat)
            .pon_lookahead_detail(&self.rules, calc, kind)
    }

    /// 立直している他家（`seat` 以外）の数と、その全員の現物のマスク
    pub fn riichi_safe_mask(&self, seat: u8) -> (u8, u64) {
        let v = self.seat_view(seat);
        let n = v.riichi_genbutsu.len() as u8;
        let mask = v.riichi_genbutsu.iter().fold(u64::MAX, |a, m| a & m);
        (n, if n == 0 { 0 } else { mask })
    }

    /// 牌山の進み：（ツモ山の先頭から引いた枚数、末尾から引いた嶺上牌の枚数、めくれたドラ表示牌の枚数）。
    /// 局面から枝分かれさせるときに、まだ誰も見ていない山の牌を混ぜ直すのに使う（D-093。局の状態は変えない）
    pub fn wall_progress(&self) -> (usize, usize, usize) {
        (self.front, self.pile.len() - self.back, self.revealed)
    }

    /// まだ誰も見ていない牌（ツモ山の残り・めくれていないドラ表示牌・裏ドラ表示牌）を、種 `seed` で並べ替える（D-093・D-099：
    /// 局面を複製して枝分かれさせるとき）。手牌・河・副露・めくれた表示牌・山の進み（`wall_progress`）は変えない。
    /// 並べ替えの順（ツモ山の残り → めくれていない表示牌 → 裏ドラ表示牌に、ChaCha8 の Fisher–Yates）は mj-py の `reshuffle_wall` と同じ。
    /// 段 F1-1b：`fixed_rinshan` は嶺上牌の別の列のまだ引いていない牌も（末尾に）混ぜる（今の形では空なので、今の並べ替えは同じ）
    pub fn reshuffle_unseen(&mut self, seed: u64) {
        use rand_core::SeedableRng;
        let used = self.rinshan_used();
        let mut tiles: Vec<Tile> = self.pile[self.front..self.back]
            .iter()
            .chain(&self.dora_indicators[self.revealed..])
            .chain(&self.ura_indicators)
            .chain(&self.rinshan[used..])
            .copied()
            .collect();
        let mut rng = rand_chacha::ChaCha8Rng::seed_from_u64(seed);
        for i in (1..tiles.len()).rev() {
            let j = crate::wall::uniform_below(&mut rng, (i + 1) as u32) as usize;
            tiles.swap(i, j);
        }
        let mut it = tiles.into_iter();
        for t in self.pile[self.front..self.back]
            .iter_mut()
            .chain(self.dora_indicators[self.revealed..].iter_mut())
            .chain(self.ura_indicators.iter_mut())
            .chain(self.rinshan[used..].iter_mut())
        {
            *t = it.next().expect("same length");
        }
    }

    /// D-100 の答えのデータ：席 `seat` が今その種類の牌を切ったら、他家のだれかがロンできるか（待ち・役・フリテン・北のロンの規則を
    /// 今の状態で判定。牌の種類ごとのビット）。見逃しがありうるので「実際に放銃する」とは限らない（実際に切った牌の結果で較正する）
    pub fn deal_in_kinds(&self, seat: u8) -> u64 {
        (0..self.n)
            .filter(|&o| o != seat)
            .fold(0u64, |acc, o| acc | self.ron_kinds_by(seat, o))
    }

    /// D-151 の答えのデータ：席 `seat` が今その種類の牌を切ったら、席 `o` がロンできるか（[`Kyoku::deal_in_kinds`] の相手ごとの内訳）
    pub fn ron_kinds_by(&self, seat: u8, o: u8) -> u64 {
        if o == seat {
            return 0;
        }
        let houtei = self.live() == 0;
        let waits = self.players[usize::from(o)].waits;
        let mut out = 0u64;
        for k in 0..34usize {
            if waits & (1 << k) == 0 {
                continue;
            }
            let t = Tile::plain(TileKind::new(k as u8).expect("kind"));
            // 切られた抜きドラの牌（今は北）へのロンを認めないルール
            if self.rules.kita.is_nuki_tile(t.kind()) && !self.rules.kita.ron_on_discard {
                continue;
            }
            if self.ron_result(o, t, false, houtei).is_some() {
                out |= 1 << k;
            }
        }
        out
    }

    /// D-100 の答えのデータ：席 `seat` が聴牌していれば、その形でつく役（待ちの牌ごとにロンで和了したとしたときの役の和集合。
    /// フリテンは見ない。ドラ・赤・裏・北は役ではないので除く）。聴牌していなければ None。役がない待ちだけなら空
    pub fn tenpai_yaku(&self, seat: u8) -> Option<Vec<crate::yaku::Yaku>> {
        use crate::yaku::Yaku;
        let p = &self.players[usize::from(seat)];
        if p.waits == 0 {
            return None;
        }
        let mut out: Vec<Yaku> = Vec::new();
        for k in 0..34usize {
            if p.waits & (1 << k) == 0 {
                continue;
            }
            let t = Tile::plain(TileKind::new(k as u8).expect("kind"));
            let mut h = p.c;
            h[k] += 1;
            if let Some(w) = self.evaluate_win(seat, &h, t, false, false, false, false) {
                for y in w.yaku {
                    if !matches!(y.yaku, Yaku::Dora | Yaku::Aka | Yaku::Ura | Yaku::Kita)
                        && !out.contains(&y.yaku)
                    {
                        out.push(y.yaku);
                    }
                }
            }
        }
        out.sort();
        Some(out)
    }

    /// 牌山に残っている牌の種類ごとの枚数（隠れた情報。分析だけに使う）：（ツモで引ける山、王牌（嶺上牌・めくれていない表示牌・裏ドラ表示牌））
    pub fn wall_counts(&self) -> (KindCounts, KindCounts) {
        let mut live = [0u8; NUM_KINDS];
        let mut dead = [0u8; NUM_KINDS];
        let end = self.back.saturating_sub(self.reserve).max(self.front);
        for t in &self.pile[self.front..end] {
            live[t.kind().index()] += 1;
        }
        for t in self.pile[end..self.back]
            .iter()
            .chain(&self.dora_indicators[self.revealed..])
            .chain(&self.ura_indicators)
            .chain(&self.rinshan[self.rinshan_used()..])
        {
            dead[t.kind().index()] += 1;
        }
        (live, dead)
    }

    /// 席 `seat` が切った牌の数（巡目の目安）
    pub fn discards_of(&self, seat: u8) -> usize {
        self.players[usize::from(seat)].discards.len()
    }
}

#[cfg(test)]
mod tests {
    use super::{KanAct, NUM_KINDS, SeatExt, SeatView};
    use crate::rules::presets;
    use crate::scenario::Scenario;
    use crate::shanten::ShantenCalc;
    use crate::tile::TileKind;
    use crate::yaku::{OpenKind, OpenSet};

    fn k(s: &str) -> TileKind {
        s.parse::<crate::tile::Tile>().unwrap().kind()
    }

    /// 各判断で選択肢の最初を選んで `n` 回進める（D-099 のテスト用）
    fn advance(g: &mut crate::game::Game, n: usize) {
        for _ in 0..n {
            if g.is_over() {
                return;
            }
            let acts: Vec<_> = g
                .decisions()
                .iter()
                .map(|d| (d.seat, d.choices[0]))
                .collect();
            g.step(&acts).unwrap();
        }
    }

    #[test]
    fn wall_counts_add_up_to_unseen() {
        // 席0 から見えない牌 ＝ ツモで引ける山 ＋ 王牌 ＋ 他家の手（種類ごと）
        use crate::game::{Game, WallSource};
        let mut g = Game::new(presets::tenhou_sanma(), WallSource::Seed(77));
        for n in [0usize, 9, 25] {
            advance(&mut g, n);
            let kk = g.current_kyoku();
            let (live, dead) = kk.wall_counts();
            let unseen = kk.seat_view(0).unseen();
            let (c1, c2) = (kk.concealed_counts(1), kk.concealed_counts(2));
            let rules = presets::tenhou_sanma();
            for x in (0..NUM_KINDS).filter(|&x| super::kind_exists(&rules, x)) {
                assert_eq!(
                    unseen[x],
                    live[x] + dead[x] + c1[x] + c2[x],
                    "kind {x} after {n}"
                );
            }
        }
    }

    #[test]
    fn kind_exists_is_the_wall_set_and_unchanged_for_current_rules() {
        // D-171：前の式（三麻の萬子は 1・9 だけ、四麻は全部）と、今の卓では全 34 種で同じ
        for rules in [
            presets::tenhou_sanma(),
            presets::mjsoul_sanma(),
            presets::test_yonma(),
        ] {
            let all = rules.tiles.manzu == crate::rules::Manzu::All;
            for x in 0..NUM_KINDS {
                assert_eq!(
                    super::kind_exists(&rules, x),
                    x >= 9 || all || x == 0 || x == 8,
                    "{x}"
                );
            }
        }
        // フィーバーの萬子：1m・フィ萬（3m の枠）・バ萬（5m の枠）・7m
        let fever = presets::with(
            &presets::tenhou_sanma(),
            "[tiles]\nmanzu = 'ones_sevens_fi_ba'",
        );
        let man: Vec<usize> = (0..9).filter(|&x| super::kind_exists(&fever, x)).collect();
        assert_eq!(man, [0, 2, 4, 6]);
        assert!((9..NUM_KINDS).all(|x| super::kind_exists(&fever, x)));
    }

    #[test]
    fn seat_view_counts_pulled_tiles_by_kind() {
        // D-171：今の卓では、抜いた牌は北だけで、前の数え方（北に合計を足す）と同じ
        use crate::game::{Game, WallSource};
        for rules in [presets::tenhou_sanma(), presets::mjsoul_sanma()] {
            let mut pulled = 0;
            for seed in 0..20 {
                let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
                for _ in 0..60 {
                    if g.is_over() {
                        break;
                    }
                    for p in &g.current_kyoku().players {
                        let mut want = [0u8; NUM_KINDS];
                        want[super::NORTH] = p.kita;
                        assert_eq!(p.nuki, want);
                        pulled += u32::from(p.kita);
                    }
                    let acts: Vec<_> = g
                        .decisions()
                        .iter()
                        .map(|d| {
                            let kita = d
                                .choices
                                .iter()
                                .find(|a| **a == crate::action::Action::Kita);
                            (d.seat, *kita.unwrap_or(d.choices.last().unwrap()))
                        })
                        .collect();
                    g.step(&acts).unwrap();
                }
            }
            assert!(pulled > 0);
        }
        // 北でない牌を抜いていれば、その種類に数える
        let mut kk = Scenario::new(
            presets::tenhou_sanma(),
            &[
                "1p 2p 3p 4p 5p 6p 7p 8p 9p 2s 3s 5s 5s",
                "1m 1m 9m 2p 6p 9p 3s 7s S W F F C",
                "9m 9m 1p 4p 8p 2s 6s 9s S W P P C",
            ],
        )
        .kyoku();
        let before = kk.seat_view(0).seen;
        kk.players[2].nuki[1] = 2;
        kk.players[2].nuki[super::NORTH] = 1;
        let after = kk.seat_view(0).seen;
        for x in 0..NUM_KINDS {
            let add = [(1, 2), (super::NORTH, 1)]
                .iter()
                .find(|(i, _)| *i == x)
                .map_or(0, |(_, n)| *n);
            assert_eq!(after[x], before[x] + add, "{x}");
        }
    }

    #[test]
    fn ron_kinds_by_skips_only_the_pulled_kind() {
        // 席1 は役牌の F（發）と北のシャンポン待ち。切られた北へのロンは `kita.ron_on_discard` で決まり、發は関係ない
        let hands = [
            "1m 1m 9m 2p 6p 9p 3s 7s S W E W C",
            "2p 3p 4p 6p 7p 8p 3s 4s 5s F F N N",
            "9m 9m 1p 4p 8p 2s 6s 9s S W P P C",
        ];
        for (on, want) in [(true, vec!["N", "F"]), (false, vec!["F"])] {
            let rules = presets::with(
                &presets::tenhou_sanma(),
                &format!("[kita]\nron_on_discard = {on}\nnorth_as_meld = 'yakuhai'"),
            );
            let kk = Scenario::new(rules, &hands).kyoku();
            let m = kk.ron_kinds_by(0, 1);
            let got: Vec<String> = crate::agari::mask_kinds(m).map(|t| t.to_string()).collect();
            assert_eq!(got, want);
        }
    }

    #[test]
    fn reshuffle_unseen_keeps_everything_seen() {
        // D-093・D-099：局面を複製して見ていない牌を混ぜ直しても、手牌・河（イベント列）・山の進み・各席から見て見えない牌の集合は同じ。
        // 同じ種なら同じ混ぜ方（その後の進み方も同じ）、種が違えばその後のツモが変わる
        use crate::game::{Game, WallSource};
        let mut g = Game::new(presets::tenhou_sanma(), WallSource::Seed(4242));
        advance(&mut g, 12);
        let k0 = g.current_kyoku().clone();
        let mut differs = false;
        for seed in 1..6u64 {
            let mut g1 = g.clone();
            g1.reshuffle_unseen(seed);
            let k1 = g1.current_kyoku();
            assert_eq!(k1.wall_progress(), k0.wall_progress());
            assert_eq!(k1.events(), k0.events());
            for s in 0..3 {
                assert_eq!(k1.concealed_counts(s), k0.concealed_counts(s));
                assert_eq!(k1.unseen_counts(s), k0.unseen_counts(s));
            }
            let mut g2 = g.clone();
            g2.reshuffle_unseen(seed);
            advance(&mut g1, 30);
            advance(&mut g2, 30);
            assert_eq!(
                g1.current_kyoku().events(),
                g2.current_kyoku().events(),
                "same seed, same future"
            );
            let mut g0 = g.clone();
            advance(&mut g0, 30);
            differs |= g0.current_kyoku().events() != g1.current_kyoku().events();
        }
        assert!(differs, "reshuffling changes the future draws");
    }

    /// 席1（子、13枚）の手を決めた局
    fn kyoku(seat1: &str, dora: &str) -> super::Kyoku {
        Scenario::new(
            presets::tenhou_sanma(),
            &[
                "1m 1m 1m 9m 9m 9m E E E S S S W",
                seat1,
                "1p 1p 9p 9p 1s 9s 9s C C C F F F",
            ],
        )
        .dora(dora)
        .kyoku()
    }

    #[test]
    fn good_wait_with_pinfu() {
        // 6s・9s の両面、平和：ダマでも和了できる。立直すると 1翻上がる
        let k1 = kyoku("2p 3p 4p 6p 7p 8p 3s 4s 5s 7s 8s 9p 9p", "E");
        let w = k1.wait_info(1).unwrap();
        assert_eq!((w.kinds, w.remaining, w.dama_remaining), (2, 8, 8));
        assert_eq!((w.dama_points, w.riichi_points), (1000.0, 2000.0));
        // 表示牌の 6s が見えているので 6s の残りは 3 枚。ドラ 7s が1枚乗る
        let k2 = kyoku("2p 3p 4p 6p 7p 8p 3s 4s 5s 7s 8s 9p 9p", "6s");
        let w = k2.wait_info(1).unwrap();
        assert_eq!((w.remaining, w.dama_remaining), (7, 7));
        assert_eq!((w.dama_points, w.riichi_points), (2000.0, 3900.0));
    }

    /// 手（と副露）だけを決めた席の視点（見えている牌は自分の手と副露だけ）
    fn view(hand: &str, sets: Vec<OpenSet>) -> SeatView {
        let mut h = [0u8; NUM_KINDS];
        for t in hand.split_whitespace() {
            h[k(t).index()] += 1;
        }
        let mut seen = h;
        for st in &sets {
            let n = if matches!(st.kind, OpenKind::Pon) {
                3
            } else {
                4
            };
            seen[st.tile.index()] += n;
        }
        SeatView {
            hand: h,
            closed: sets.iter().all(|x| x.kind == OpenKind::Ankan),
            sets,
            seen,
            copies: crate::wall::kind_copies(&presets::tenhou_sanma().tiles),
            shape_frozen: crate::wall::shape_counts_frozen(&presets::tenhou_sanma()),
            dora_indicators: vec![k("E")],
            bakaze: k("E"),
            jikaze: k("S"),
            oya: false,
            aka: 0,
            kita: 0,
            riichi_genbutsu: Vec::new(),
            ext: SeatExt::default(),
        }
    }

    #[test]
    fn kan_lookahead_hand_counted() {
        // D-101：北抜き・暗槓・加槓・大明槓の後の形（手で数えた局面）
        let rules = presets::tenhou_sanma();
        let calc = ShantenCalc::new(rules.tiles.manzu);
        // 聴牌（1s・4s 待ち）で北を引いた：北抜きの後も同じ 13枚形で聴牌、待ちは同じ、残りは 1s・4s の見えない 4 ＋ 4 − 手の 0 ＝ 8 枚
        let v = view("1p 2p 3p 4p 5p 6p 7s 8s 9s 2s 3s 9p 9p N", vec![]);
        let l = v
            .kan_lookahead(&rules, &calc, KanAct::Kita, k("N"))
            .unwrap();
        assert_eq!((l.shanten, l.wait_remaining, l.waits_same), (0, 8, true));
        // 暗槓で待ちが変わらない：2p を4枚目を引いて暗槓、9p の単騎のまま（9p の見えない 3 枚）
        let v = view("2p 2p 2p 2p 5p 6p 7p 3s 4s 5s 7s 8s 9s 9p", vec![]);
        let l = v
            .kan_lookahead(&rules, &calc, KanAct::Ankan, k("2p"))
            .unwrap();
        assert_eq!((l.shanten, l.wait_remaining, l.waits_same), (0, 3, true));
        // 暗槓で待ちが変わる：3p を暗槓すると 4p5p の両面（3p・6p）と 9p の対子だけになり、切る前（3p を切った形）の待ちと違う
        let v = view("3p 3p 3p 3p 4p 5p 7s 8s 9s 3s 4s 5s 9p 9p", vec![]);
        let l = v
            .kan_lookahead(&rules, &calc, KanAct::Ankan, k("3p"))
            .unwrap();
        assert_eq!(l.shanten, 0);
        assert!(!l.waits_same);
        // 加槓：ポンしてある白に4枚目を足す。残りは 4p・7p の両面のまま
        let v = view(
            "P 5p 6p 3s 4s 5s 7s 8s 9s 9p 9p",
            vec![OpenSet {
                kind: OpenKind::Pon,
                tile: k("P"),
            }],
        );
        let l = v
            .kan_lookahead(&rules, &calc, KanAct::Kakan, k("P"))
            .unwrap();
        assert_eq!((l.shanten, l.waits_same), (0, true));
        assert_eq!(l.wait_remaining, 8);
        assert_eq!(
            l.waits,
            (1u64 << k("4p").index()) | (1u64 << k("7p").index())
        );
        // できない形：白のポンがないのに加槓、4枚ないのに暗槓
        assert!(
            v.kan_lookahead(&rules, &calc, KanAct::Kakan, k("5p"))
                .is_none()
        );
        assert!(
            v.kan_lookahead(&rules, &calc, KanAct::Ankan, k("9p"))
                .is_none()
        );
        // 大明槓（13枚形から）：3枚持っている 7p を大明槓すると 10枚＋槓
        let v = view("7p 7p 7p 2s 3s 4s 6s 7s 8s 9p 9p 1s 2s", vec![]);
        let l = v
            .kan_lookahead(&rules, &calc, KanAct::Daiminkan, k("7p"))
            .unwrap();
        assert_eq!(l.shanten, 0);
    }

    #[test]
    fn deal_in_and_tenpai_yaku_labels() {
        // D-100 の答えのデータ。席1 が 6s・9s の両面で平和：役は {平和}、席0 が 6s か 9s を切れば放銃
        use crate::yaku::Yaku;
        let k1 = kyoku("2p 3p 4p 6p 7p 8p 3s 4s 5s 7s 8s 9p 9p", "E");
        assert_eq!(k1.tenpai_yaku(1), Some(vec![Yaku::Pinfu]));
        let bits = k1.deal_in_kinds(0);
        let want = (1u64 << k("6s").index()) | (1u64 << k("9s").index());
        assert_eq!(bits, want);
        // 役のないシャンポン：役は空、だれが切ってもロンできない（役がない）
        let k2 = kyoku("1p 2p 3p 4p 5p 6p 7s 8s 9s 9p 9p 1s 1s", "E");
        assert_eq!(k2.tenpai_yaku(1), Some(vec![]));
        assert_eq!(k2.deal_in_kinds(0), 0);
        // 1シャンテン：答えなし
        let k3 = kyoku("1p 2p 3p 4p 5p 6p 7s 8s 9s 9p 2s 1s 1s", "E");
        assert_eq!(k3.tenpai_yaku(1), None);
    }

    #[test]
    fn shanpon_without_yaku_needs_riichi() {
        // 9p・1s のシャンポン（役なし）：ダマでは和了できない（ダマの残り 0、点数 0）、立直すれば和了できる
        let k1 = kyoku("1p 2p 3p 4p 5p 6p 7s 8s 9s 9p 9p 1s 1s", "E");
        let w = k1.wait_info(1).unwrap();
        assert_eq!((w.kinds, w.remaining, w.dama_remaining), (2, 4, 0));
        assert_eq!(w.dama_points, 0.0);
        assert!(w.riichi_points > 0.0);
        // 1シャンテンでは聴牌の情報はない
        let k2 = kyoku("1p 2p 3p 4p 5p 6p 7s 8s 9s 9p 2s 1s 1s", "E");
        assert!(k2.wait_info(1).is_none());
    }

    #[test]
    fn wait_counts_only_seen_tiles() {
        // 中の単騎。中の残り3枚は王牌（ドラ表示牌の列）にあるが、めくれているのは1枚目だけ：見えているのは自分の1枚と表示牌の1枚
        let k1 = Scenario::new(
            presets::tenhou_sanma(),
            &[
                "1m 1m 1m 9m 9m 9m E E E S S S W",
                "2p 3p 4p 5p 6p 7p 3s 4s 5s P P P C",
                "1p 1p 9p 9p 1s 9s 9s 2s 2s 2s F F F",
            ],
        )
        .dora("C C C")
        .kyoku();
        let w = k1.wait_info(1).unwrap();
        assert_eq!((w.kinds, w.remaining), (1, 2));
    }

    #[test]
    fn pon_lookahead_detail_kuitan_wait() {
        // 5p をポン：W を切れば 6p の単騎（全部 2〜8 で喰いタンの役が付く）、6p を切れば W の単騎（役なし）。
        // 待ちの残りは同じ 3 枚なので、一番良い打牌の選び方（シャンテン数・受け入れ・待ちの残り。役を見ない）は先の 6p 切りを選ぶ
        let calc = ShantenCalc::new(presets::tenhou_sanma().tiles.manzu);
        let k1 = kyoku("2p 3p 4p 6s 7s 8s 2s 3s 4s 5p 5p 6p W", "N");
        let d = k1.pon_lookahead_detail(&calc, 1, k("5p")).unwrap();
        assert_eq!(d.look.shanten, 0);
        assert!(!d.look.yaku_fixed);
        assert_eq!(d.tenpai_discards, 2);
        assert_eq!(d.any_dama_remaining, 3);
        assert_eq!(d.best_dama_remaining, 0);
        assert!(d.tanyao_shape);
        // 1p があると喰いタンにならない：役の付く待ちがない
        let k2 = kyoku("1p 2p 3p 6s 7s 8s 2s 3s 4s 5p 5p 6p W", "N");
        let d2 = k2.pon_lookahead_detail(&calc, 1, k("5p")).unwrap();
        assert_eq!(
            (
                d2.look.shanten,
                d2.any_dama_remaining,
                d2.best_dama_remaining
            ),
            (0, 0, 0)
        );
        assert!(!d2.tanyao_shape);
    }

    #[test]
    fn pon_lookahead_yaku() {
        let k1 = kyoku("P P 5p 5p 2s 3s 6s 7s 1p 2p 4p E W", "8s");
        let calc = ShantenCalc::new(presets::tenhou_sanma().tiles.manzu);
        let now = k1.current_shape(&calc, 1);
        let p = k1.pon_lookahead(&calc, 1, k("P")).unwrap();
        assert!(p.yaku_fixed);
        assert!(p.shanten <= now.shanten);
        // 5p のポンは役が確定しない（タンヤオは確定ではない）
        let q = k1.pon_lookahead(&calc, 1, k("5p")).unwrap();
        assert!(!q.yaku_fixed);
        // 対子がなければポンの先読みはない
        assert!(k1.pon_lookahead(&calc, 1, k("6s")).is_none());
        // 詳しい版の look は pon_lookahead と同じ
        assert_eq!(k1.pon_lookahead_detail(&calc, 1, k("5p")).unwrap().look, q);
        assert_eq!(k1.pon_lookahead_detail(&calc, 1, k("P")).unwrap().look, p);
        // 立直者はいない
        assert_eq!(k1.riichi_safe_mask(1), (0, 0));
    }

    #[test]
    fn good_shape_count_counts_tenpai_draws_with_wide_waits() {
        // 2p3p 6p7p 345s 55s 888s 9p（13枚、1シャンテン）
        let k1 = kyoku("2p 3p 6p 7p 3s 4s 5s 5s 5s 8s 8s 8s 9p", "E");
        let calc = ShantenCalc::new(presets::tenhou_sanma().tiles.manzu);
        let v = k1.seat_view(1);
        assert_eq!(calc.shanten(&v.hand, 0), 1);
        // 1p・4p・5p・8p を引けば、9p を切ってもう一方の両面（残り 8 枚）の聴牌
        let g = v.good_shape_count(&calc, &v.hand);
        assert!(g >= 16, "{g}");
        // 13 枚形が聴牌なら 0（1シャンテンだけを数える）
        let t = kyoku("2p 3p 4p 6p 7p 8p 3s 4s 5s 7s 8s 9p 9p", "E").seat_view(1);
        assert_eq!(t.good_shape_count(&calc, &t.hand), 0);
    }

    /// 受け入れの数え方は、版 2 のための凍結の見えない枚数（使わない 2m〜8m も 4 枚）を通る（版 2 は D-147 で凍結、
    /// 天鳳三麻・雀魂三麻の版 3 も、学習が動いている間は同じ。オーナー 2026-12-21）。待ちの残りは新しい数え方（使わない種類は 0）
    #[test]
    fn shape_counts_use_the_v2_frozen_unseen() {
        // 五対子 ＋ 暗刻（6 種類 13 枚）：七対子で 1 シャンテン。手にない種類を引けば、どれでも進む
        let v = view("E E S S W W P P F F C C C", Vec::new());
        let calc = ShantenCalc::new(presets::tenhou_sanma().tiles.manzu);
        assert_eq!(calc.shanten(&v.hand, 0), 1);
        let m5 = k("5m").index();
        assert_eq!((v.unseen()[m5], v.unseen_v2_frozen()[m5]), (0, 4));
        let new = SeatView::shape_of(&calc, &v.hand, 0, &v.unseen()).ukeire;
        // 凍結の数え方は、使わない 7 種類 × 4 枚 ＝ 28 枚も数える（2026-12-20 に版 2 の cand_x の 5 場面で出た差と同じ）
        assert_eq!(v.current_shape(&calc).ukeire, new + 28);
        // 凍結でない卓（フィーバー三麻などの広い卓・tiles.copies の上書き）では、種類ごとの牌の枚数で数える（オーナー 2026-12-21）
        assert!(v.shape_frozen);
        let wide = SeatView {
            shape_frozen: false,
            ..v.clone()
        };
        assert_eq!(wide.current_shape(&calc).ukeire, new);
    }

    /// 台本どおりに進める（台本にない判断は見送り・ツモ切り）
    fn play(k: &mut super::Kyoku, script: &[(u8, &str)]) {
        let mut it = script.iter().peekable();
        while it.peek().is_some() {
            let ds = k.decisions().to_vec();
            let mut acts = Vec::new();
            for d in &ds {
                let a = match it.peek() {
                    Some((s, a)) if *s == d.seat => {
                        let a: crate::action::Action = a.parse().unwrap();
                        let a = if d.choices.contains(&a) {
                            a
                        } else {
                            // 手出しとツモ切りの違いは問わない
                            *d.choices
                                .iter()
                                .find(|c| {
                                    c.to_string()
                                        .split(':')
                                        .take(2)
                                        .eq(a.to_string().split(':').take(2))
                                })
                                .unwrap_or_else(|| panic!("{a} not in {:?}", d.choices))
                        };
                        it.next();
                        a
                    }
                    _ => crate::scenario::default_action(&d.choices),
                };
                acts.push((d.seat, a));
            }
            k.step(&acts).unwrap();
        }
    }

    fn riichi_kyoku(seat1: &str, script: &[(u8, &str)]) -> super::Kyoku {
        let mut k1 = Scenario::new(
            presets::tenhou_sanma(),
            &[
                "2p 3p 4p 6p 7p 8p 3s 4s 5s 7s 8s 9p 9p",
                seat1,
                "1m 9m 1p 5p 3s 4s 6s 8s S W F P P",
            ],
        )
        .draws("E 1s C")
        .dora("N")
        .kyoku();
        play(&mut k1, script);
        k1
    }

    #[test]
    fn safety_genbutsu_passed_and_suji() {
        // 席0 が E で立直、席1 が立直の後に 1s を切って通った。席2 から見て：
        let k1 = riichi_kyoku(
            "1p 2p 3p 4p 5p 6p 7s 8s 9s 9p 9p 2s 2s",
            &[(0, "reach:E"), (1, "dahai:1s")],
        );
        let v = k1.seat_view(2);
        let r = presets::tenhou_sanma();
        let s = |t: &str| v.safety(&r, k(t));
        assert_eq!(s("E").riichi, 1);
        assert!(s("E").genbutsu_all, "立直者の河にある");
        assert!(s("1s").genbutsu_all, "立直の後に他家が切って通った");
        assert!(!s("4s").genbutsu_all);
        // 4s：下の両面（2s3s）は 1s が現物なので当たらないが、上の両面（5s6s）は 7s が現物でないので当たりうる
        assert!(!s("4s").ryanmen_safe_all);
        // 2s：下の両面はない（1s2s… の 1s 待ちは辺張）、上の両面（3s4s）は 5s が現物でないので当たりうる
        assert!(!s("2s").ryanmen_safe_all);
        // 三麻の萬子（1m・9m だけ）は両面にならない。字牌も
        assert!(s("9m").ryanmen_safe_all && !s("9m").genbutsu_all);
        assert!(s("W").ryanmen_safe_all);
        // 立直していない席に対しては安全度の情報はない
        assert_eq!(k1.seat_view(0).safety(&r, k("1s")).riichi, 0);
    }

    #[test]
    fn safety_two_riichi_players() {
        // 席0 が E で立直、席1 も 1s で立直。E は席1 の立直の前に切られたので席1 には現物でない。1s は両方に現物
        let k1 = riichi_kyoku(
            "1p 2p 3p 4p 5p 6p 7s 8s 9s 9p 9p 2s 2s",
            &[(0, "reach:E"), (1, "reach:1s")],
        );
        let v = k1.seat_view(2);
        let r = presets::tenhou_sanma();
        assert_eq!(v.riichi_genbutsu.len(), 2);
        assert_eq!(v.safety(&r, k("E")).riichi, 2);
        assert!(!v.safety(&r, k("E")).genbutsu_all);
        assert!(v.safety(&r, k("1s")).genbutsu_all);
        // 4s：両方に 1s は現物だが 7s はどちらにも現物でない
        assert!(!v.safety(&r, k("4s")).ryanmen_safe_all);
    }

    #[test]
    fn empty_wait_when_all_copies_are_seen() {
        // 中の単騎で、中の残り3枚が見えている（河・表示牌など）：待ちの残り 0（空聴）。ダマの残りも 0
        let mut v = kyoku("2p 3p 4p 5p 6p 7p 3s 4s 5s P P P C", "E").seat_view(1);
        let r = presets::tenhou_sanma();
        assert_eq!(v.wait_info(&r).unwrap().remaining, 1 + 2);
        v.seen[k("C").index()] = 4;
        let w = v.wait_info(&r).unwrap();
        assert_eq!((w.kinds, w.remaining, w.dama_remaining), (1, 0, 0));
        assert_eq!((w.dama_points, w.riichi_points), (0.0, 0.0));
    }
}
