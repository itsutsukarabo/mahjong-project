//! ルール設定。
//!
//! **この構造体と列挙型がルールの「正」**（D-025）。項目の説明・取りうる値・既定値は
//! [`crate::catalog`] にあり、そこから `docs/spec/RULES_CATALOG.md` を生成する。
//! プリセットは `rules/*.toml`（値の出典は `docs/spec/RULES_PRESETS.md`）。
//!
//! 読み込みは `PresetFile`（TOML の木）→ 上書きの合成 → `Rules` の2段階で行い、
//! 足りない項目があれば全件を `RulesError::Missing` で返す。

use crate::catalog;
use crate::tile::{TileKind, Variant};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

/// ルールの列挙型を定義する。値の名前（TOML・牌譜での表記）と意味をここに一緒に書き、
/// カタログはこの定義から作る（値の一覧が二重管理にならないように）。
macro_rules! rule_enum {
    ($(#[$m:meta])* $name:ident { $($var:ident = $s:literal => $desc:literal),+ $(,)? }) => {
        $(#[$m])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
        pub enum $name {
            $(#[doc = $desc] #[serde(rename = $s)] $var),+
        }

        impl $name {
            pub const ALL: &'static [$name] = &[$($name::$var),+];
            /// （TOML での表記, 意味）
            pub const VALUES: &'static [(&'static str, &'static str)] = &[$(($s, $desc)),+];

            pub fn as_str(self) -> &'static str {
                match self {
                    $($name::$var => $s),+
                }
            }
        }
    };
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rules {
    pub table: TableRules,
    pub points: PointRules,
    pub tiles: TileRules,
    pub wall: WallRules,
    pub calls: CallRules,
    pub riichi: RiichiRules,
    pub dora: DoraRules,
    pub kita: KitaRules,
    pub draws: DrawRules,
    /// 2026-12-14 に足した（段 F1-2）。区画ごと足したので、ない牌譜は足す前の動作として読む（[`ADDED_KEYS`]）
    #[serde(default)]
    pub yaku: YakuRules,
    pub yakuman: YakumanRules,
    pub chips: ChipRules,
    /// 2026-12-14 に足した（段 F1-2）。区画ごと足したので、ない牌譜はレーキなしとして読む（[`ADDED_KEYS`]）
    #[serde(default)]
    pub rake: RakeRules,
    /// 2026-12-14 に足した（段 F1-3）。区画ごと足したので、ない牌譜はアリスなしとして読む（[`ADDED_KEYS`]）
    #[serde(default)]
    pub alice: AliceRules,
    /// 2026-12-15 に足した（段 F1-4）。区画ごと足したので、ない牌譜はフィーバーなしとして読む（[`ADDED_KEYS`]）
    #[serde(default)]
    pub fever: FeverRules,
    /// 2026-12-15 に足した（段 F1-4）。区画ごと足したので、ない牌譜は白ポッチの自動のツモ和了なしとして読む（[`ADDED_KEYS`]）
    #[serde(default)]
    pub pocchi: PocchiRules,
    pub log_visibility: LogVisibility,
    /// 2026-12-12 に足した（D-168）。区画ごと足したので、ない牌譜は持ち時間なしとして読む（[`ADDED_KEYS`]）
    #[serde(default)]
    pub time: TimeRules,
    /// 2027-01-02 に足した（スピードアップモード）。区画ごと足したので、ない牌譜はモードなしとして読む（[`ADDED_KEYS`]）
    #[serde(default)]
    pub speed: SpeedRules,
}

/// A. 対局の形
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TableRules {
    pub num_players: u8,
    pub length: GameLength,
    pub extension: Extension,
    pub extension_threshold: i32,
    pub extension_threshold_counts_kyotaku: bool,
    pub extension_last_wind: Wind,
    pub extension_renchan: ExtensionRenchan,
    pub oorasu_stop: OorasuStop,
    pub tobi: Tobi,
    pub tobi_single_kyoku: Tobi,
    pub tie_break: TieBreak,
    pub leftover_kyotaku: LeftoverKyotaku,
}

rule_enum! {
    ExtensionRenchan {
        Continue = "continue" => "延長戦の局で誰かが終了点数に届いていても、親が連荘するときは続ける（和了止め・聴牌止めと飛びを除く。連荘優先）",
        EndIfReached = "end_if_reached" => "延長戦の局の終わりに終了点数以上の人がいれば、親が連荘しても終わる",
    }
}

rule_enum! {
    GameLength {
        Single = "single" => "1局戦（1局だけで終わる。本場・連荘なし）",
        Tonpuu = "tonpuu" => "東風戦（東場だけ）",
        Hanchan = "hanchan" => "東南戦（半荘。東場と南場）",
    }
}

rule_enum! {
    Extension {
        None = "none" => "延長戦なし。規定の局数で必ず終わる",
        SuddenDeath = "sudden_death" => "延長戦あり。規定の局数が終わった時点で終了点数に届いた人がいなければ次の場に入り、届いた人が出た局の終わりで終了（サドンデス）",
    }
}

rule_enum! {
    Wind {
        East = "east" => "東",
        South = "south" => "南",
        West = "west" => "西",
        North = "north" => "北",
    }
}

rule_enum! {
    OorasuStop {
        None = "none" => "和了止め・聴牌止めなし（最終局で親が和了・聴牌すれば続行）",
        Auto = "auto" => "最終局で親が和了または聴牌で終えたとき、親が単独トップで終了の条件を満たしていれば自動で終了する",
    }
}

rule_enum! {
    Tobi {
        None = "none" => "飛びなし（持ち点がマイナスでも続ける）",
        BelowZero = "below_zero" => "誰かの持ち点が0点未満になったら終了（ちょうど0点は続行）",
        ZeroOrBelow = "zero_or_below" => "誰かの持ち点が0点以下になったら終了",
    }
}

rule_enum! {
    TieBreak {
        SeatOrder = "seat_order" => "同点なら起家に近い席（東1局の風順）が上位",
        Split = "split" => "同点の人どうしでウマ・オカを等分する（順位は起家に近い方を上として表示）",
    }
}

rule_enum! {
    LeftoverKyotaku {
        Top = "top" => "終了時に場に残った供託（立直棒）はトップが受け取る",
        Discard = "discard" => "終了時に場に残った供託は誰も受け取らない",
    }
}

/// B. 点数
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PointRules {
    pub starting: i32,
    pub returning: i32,
    pub uma: Vec<i32>,
    pub tsumo_payment: TsumoPayment,
    pub honba_ron: i32,
    pub honba_tsumo_each: i32,
    pub noten_penalty_total: i32,
    pub riichi_deposit: i32,
    pub kiriage_mangan: bool,
    pub kazoe_yakuman: bool,
    pub min_han: u8,
    pub double_wind_pair_fu: u8,
    pub rinshan_tsumo_fu: bool,
    /// 2026-12-14（段 F1-2。下の 3 つも）：点数の方式（フィーバーは `han_linear`、FS §3）。足す前の動作は `fu_han`
    #[serde(default)]
    pub scoring: Scoring,
    /// `han_linear` のロンの 1 翻あたりの点（放銃者が払う。親の差なし）。`fu_han` では使わない
    #[serde(default = "default_ron_per_han")]
    pub ron_per_han: u16,
    /// `han_linear` のツモの 1 翻あたりの点（支払う人それぞれ。親の差なし）。`fu_han` では使わない
    #[serde(default = "default_tsumo_each_per_han")]
    pub tsumo_each_per_han: u16,
    /// `han_linear` で翻の合計が 1 の和了を何翻として数えるか（0 なら昇格しない。フィーバーは 10、FS §3）。`fu_han` では使わない
    #[serde(default)]
    pub one_han_promote_to: u8,
    /// 2026-12-14（段 F1-3。下も）：アリスの 1 ヒットあたりの点（ロン、放銃者が払う。FS §3）。`alice.enabled = false` では使わない
    #[serde(default = "default_per_hit")]
    pub ron_per_hit: u16,
    /// アリスの 1 ヒットあたりの点（ツモ、支払う人それぞれ。FS §3）
    #[serde(default = "default_per_hit")]
    pub tsumo_each_per_hit: u16,
}

fn default_per_hit() -> u16 {
    2
}

fn default_ron_per_han() -> u16 {
    2
}

fn default_tsumo_each_per_han() -> u16 {
    1
}

rule_enum! {
    Scoring {
        FuHan = "fu_han" => "翻と符から基本点（満貫・跳満などの区切り）を出し、ロンは子 ×4・親 ×6、ツモは親 ×2・子 ×1 を 100 点単位に切り上げる",
        HanLinear = "han_linear" => "点 ＝ 翻 × `points.ron_per_han`（ロン）／翻 × `points.tsumo_each_per_han`（ツモ、支払う人それぞれ）。符・親の差・切り上げ・区切りなし。役満は `yakuman.han_value` 翻（四暗刻は `yakuman.suuankou_han`）",
    }
}

impl Default for Scoring {
    /// 足す前の動作（[`ADDED_KEYS`]）
    fn default() -> Self {
        Scoring::FuHan
    }
}

rule_enum! {
    TsumoPayment {
        Standard = "standard" => "四麻の支払い（子のツモは親が2人分・子が1人分、親のツモは子が2人分ずつ）。四麻専用",
        Loss = "loss" => "ツモ損。四麻と同じ1人あたりの額を払い、いない北家の分は誰も払わない",
        Split = "split" => "いない北家の分を、残りの支払う人で等分して上乗せする（100点単位に切り上げ）",
    }
}

/// C. 牌
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TileRules {
    pub manzu: Manzu,
    pub red_fives: RedFives,
    /// 2026-12-11（段 F1-1a）：色ごとの赤 7 の枚数（フィーバーの三麻は各 3）。足す前の動作は 0
    #[serde(default)]
    pub red_sevens: RedFives,
    /// 2026-12-11（段 F1-1a）：色ごとの虹 7 の枚数（フィーバーの三麻は各 1）。足す前の動作は 0
    #[serde(default)]
    pub rainbow_sevens: RedFives,
    /// 2026-12-11（段 F1-1a）：白のうち白ポッチの枚数（フィーバーの三麻は 1）。足す前の動作は 0
    #[serde(default)]
    pub pocchi: u8,
    /// 2026-12-14（段 F1-2。下の 2 つも）：和了の形（一般形・七対子・国士無双）に使えない牌（フィーバーの三麻はフィ萬・バ萬）。足す前の動作は空
    #[serde(default)]
    pub dead: Vec<DeadTile>,
    /// 国士無双の構成牌としてだけ使える牌（フィーバーの三麻は 1m）。足す前の動作は空
    #[serde(default)]
    pub kokushi_only: Vec<KokushiOnlyTile>,
    /// 7 を 9 としても読める色（和了の判定で 1 枚ごとに、点数の高い方。フィーバーの三麻は萬子）。足す前の動作は空
    #[serde(default)]
    pub seven_as_nine: Vec<SevenSuit>,
    /// 2026-12-20：種類ごとの枚数の上書き（牌の表記 → 0〜4 枚。`tiles.manzu` で決まる枚数を置き替える）。
    /// 今のプリセットは使わない（空）。種類ごとの枚数を決め打ちしない守りのテストの試しのルールのためにある（オーナー 2026-12-20）。
    /// 足す前の動作は空（牌譜には、空なら書かない：[`ADDED_KEYS`]）。枚数は [`crate::wall::kind_copies`] だけが読む
    #[serde(default)]
    pub copies: BTreeMap<String, u8>,
    /// 2026-12-31（段 2 の T4、CUSTOM_TILES_PLAN §2.3）：牌の設定。「牌・色・枚数・効果」の行の列（CSV の 1 行と同じ中身）。
    /// 空でなければ、牌山の牌と効果はこの表だけから作り、今の牌のキーは何もない値でなければ断る（S1、Q2 の答え）。
    /// 足す前の動作は空（今の全部のプリセット。牌譜には、空なら書かない：[`ADDED_KEYS`]）。
    /// 空の列はルールの木（[`rules_to_table`]）の葉のキーに出さない（カタログの項目に足すかは Q-フィーバー-9。空の `tiles.copies` が葉にならないのと同じ）
    #[serde(default)]
    pub set: Vec<TileSetRow>,
}

rule_enum! {
    /// 牌の設定の色（CUSTOM_TILES_PLAN §2.1。フィ・バはフィーバー三麻だけの印：`tiles.manzu = "ones_sevens_fi_ba"` の 3m・5m の枠）
    TileColor {
        Plain = "plain" => "ふつう（黒）",
        Red = "red" => "赤（中は断る）",
        Silver = "silver" => "銀",
        Gold = "gold" => "金",
        Rainbow = "rainbow" => "虹",
        Pocchi = "pocchi" => "白ポッチ（白だけ）",
        Fi = "fi" => "フィ萬（3m の枠、フィーバー三麻の萬子だけ）",
        Ba = "ba" => "バ萬（5m の枠、フィーバー三麻の萬子だけ）",
    }
}

impl TileColor {
    /// エンジンの印
    pub fn variant(self) -> Variant {
        match self {
            TileColor::Plain => Variant::Plain,
            TileColor::Red => Variant::Red,
            TileColor::Silver => Variant::Silver,
            TileColor::Gold => Variant::Gold,
            TileColor::Rainbow => Variant::Rainbow,
            TileColor::Pocchi => Variant::Pocchi,
            TileColor::Fi => Variant::Fi,
            TileColor::Ba => Variant::Ba,
        }
    }

    /// エンジンの印から（[`TileColor::variant`] の逆）
    pub fn of_variant(v: Variant) -> Self {
        match v {
            Variant::Plain => TileColor::Plain,
            Variant::Red => TileColor::Red,
            Variant::Silver => TileColor::Silver,
            Variant::Gold => TileColor::Gold,
            Variant::Rainbow => TileColor::Rainbow,
            Variant::Pocchi => TileColor::Pocchi,
            Variant::Fi => TileColor::Fi,
            Variant::Ba => TileColor::Ba,
        }
    }
}

/// 牌の設定の 1 行（`{ tile = "5p", color = "gold", count = 1, effects = [[1, 2]] }`）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TileSetRow {
    /// 牌の種類（ふつうの牌の表記：`5p`・`E` など）
    pub tile: String,
    pub color: TileColor,
    pub count: u8,
    /// 効果（番号, 数）。番号は [`crate::effect::EFFECTS`]
    #[serde(default)]
    pub effects: Vec<(u16, u32)>,
}

impl TileSetRow {
    /// 種類（ふつうの牌の表記でなければ None）
    pub fn kind(&self) -> Option<TileKind> {
        let t: crate::tile::Tile = self.tile.parse().ok()?;
        (t.variant() == Variant::Plain && t.to_string() == self.tile).then(|| t.kind())
    }
}

rule_enum! {
    /// 和了の形に使えない牌にできる牌（段 F1-2。`kita.tiles` と同じく、フィ萬・バ萬は `Fm`・`Bm`）
    DeadTile {
        M1 = "1m" => "1m",
        Fi = "Fm" => "フィ萬（`tiles.manzu = \"ones_sevens_fi_ba\"` の牌）",
        Ba = "Bm" => "バ萬（`tiles.manzu = \"ones_sevens_fi_ba\"` の牌）",
    }
}

impl DeadTile {
    pub fn kind(self) -> TileKind {
        let i = match self {
            DeadTile::M1 => 0,
            DeadTile::Fi => 2,
            DeadTile::Ba => 4,
        };
        TileKind::new(i).expect("kind")
    }
}

rule_enum! {
    /// 国士無双にだけ使える牌にできる牌（段 F1-2）
    KokushiOnlyTile {
        M1 = "1m" => "1m",
    }
}

impl KokushiOnlyTile {
    pub fn kind(self) -> TileKind {
        TileKind::new(0).expect("1m")
    }
}

rule_enum! {
    /// 7 を 9 として読める色（段 F1-2。8 も 9 もない萬子だけ）
    SevenSuit {
        M = "m" => "萬子（7m を 9m としても読む）",
    }
}

impl SevenSuit {
    /// その色の 7 の種類
    pub fn seven(self) -> TileKind {
        TileKind::new(6).expect("7m")
    }
}

/// G'. 役（段 F1-2 で足した区画。ないときは足す前の動作の値で読む。[`ADDED_KEYS`]）
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct YakuRules {
    /// 4 枚使いの七対子：同じ種類 4 枚を 2 組に数え、その種類 1 つごとに足す翻。0 なら 4 枚使いは七対子にならない（足す前の動作）
    pub chiitoi_quads: u8,
    /// 役ごとの翻の上書き（門前・副露。Q-B1）。既定は今の翻
    pub han: YakuHan,
    /// 足した役満（FS §3 の特殊役）。足す前の動作は空
    pub extra_yakuman: Vec<ExtraYakuman>,
    /// リーチのみの出和了（ロンで、翻の合計が 1 で役が立直だけ）を役満にする（FS §3）。足す前の動作は false
    pub riichi_only_ron_yakuman: bool,
}

/// 混全帯么九・純全帯么九・混老頭の翻（門前・副露。Q-B1「必ずカスタマイズできるように」）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct YakuHan {
    pub chanta_closed: u8,
    pub chanta_open: u8,
    pub junchan_closed: u8,
    pub junchan_open: u8,
    pub honroutou_closed: u8,
    pub honroutou_open: u8,
}

impl Default for YakuHan {
    /// 今の翻（天鳳三麻・雀魂三麻）
    fn default() -> Self {
        YakuHan {
            chanta_closed: 2,
            chanta_open: 1,
            junchan_closed: 3,
            junchan_open: 2,
            honroutou_closed: 2,
            honroutou_open: 2,
        }
    }
}

rule_enum! {
    /// 足せる役満（段 F1-2。FS §3 の特殊役）
    ExtraYakuman {
        ChiitoiThreeQuads = "chiitoi_three_quads" => "4 枚使いが 3 種類の七対子（`yaku.chiitoi_quads` が 1 以上のときだけ）",
        SevensDoukou = "sevens_doukou" => "7 の三色同刻（7m・7p・7s の刻子・槓子。ポン・明槓でもよい、Q-B8）",
        Daisharin = "daisharin" => "大車輪：門前の清一色の七対子（数牌 1 色。4 枚使いも）",
        ManzuHonitsu = "manzu_honitsu" => "萬子の混一色：萬子と字牌だけで、萬子と字牌を 1 枚以上ずつ（字一色は含まない、Q-B7）。鳴いてもよい（Q-A19）",
    }
}

rule_enum! {
    Manzu {
        All = "all" => "萬子を1m〜9mまですべて使う（四麻）",
        TerminalsOnly = "terminals_only" => "2m〜8mを抜き、1m・9mだけを使う（三麻）。ドラは1m→9m→1mと回る",
        OnesSevensFiBa = "ones_sevens_fi_ba" => "1m・7m を各 4 枚、フィ萬・バ萬を各 2 枚（萬子 12 枚、フィーバーの三麻）。フィ萬・バ萬は 3m・5m の枠に置く。ドラは 1m→7m→1m、フィ萬・バ萬はどちらが表示でも両方",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RedFives {
    pub m: u8,
    pub p: u8,
    pub s: u8,
}

/// 王牌
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WallRules {
    pub dora_indicator_slots: u8,
    pub dead_wall: u8,
    pub rinshan_max: u8,
    /// 2026-12-12 に足した（段 F1-1b。下の 2 つも）。ないときは今までの動作の値で読む（[`ADDED_KEYS`]）
    #[serde(default)]
    pub layout: WallLayout,
    #[serde(default)]
    pub rinshan_tiles: u8,
    #[serde(default)]
    pub kan_dora_column_drawn: KanDoraColumnDrawn,
    /// 2026-12-13 に足した（段 F1-1d、D-171 の 8）。ないときは足す前の動作の値で読む（[`ADDED_KEYS`]）
    #[serde(default)]
    pub haitei_on_last_rinshan: bool,
}

rule_enum! {
    WallLayout {
        DeadWallConstant = "dead_wall_constant" => "王牌は常に `wall.dead_wall` 枚（D-017）。嶺上ツモは `pile` の末尾から取り、そのたびにハイテイが1枚手前にずれる。カンドラは表示牌の枠（`wall.dora_indicator_slots`）",
        FixedRinshan = "fixed_rinshan" => "嶺上牌 `wall.rinshan_tiles` 枚をツモ山と別の列に持つ（牌譜の `wall.rinshan`）。嶺上を引いてもハイテイは動かない。k 回目の槓のカンドラ・カン裏はツモ山の末尾の列（`pile` の末尾から 2 枚ずつ）で、その 2 枚はツモ山から外れる。ドラ表示牌・裏は 1 枚ずつ。使い切ったら槓・北抜きはできない（FEVER_RULES_PLAN §1）",
    }
}

impl Default for WallLayout {
    /// 足す前の動作（[`ADDED_KEYS`]）
    fn default() -> Self {
        WallLayout::DeadWallConstant
    }
}

rule_enum! {
    KanDoraColumnDrawn {
        NoKan = "no_kan" => "その槓のカンドラの列（ツモ山の末尾の 2 枚）の牌がもう通常のツモで引かれていたら、その槓はできない（通常のツモの残りが 2 枚以上のときだけ槓できる）",
        KanWithoutDora = "kan_without_dora" => "槓はでき、その槓のカンドラ・カン裏はない（ツモ山から列を外さない）",
    }
}

impl Default for KanDoraColumnDrawn {
    /// 足す前の動作の値（`fixed_rinshan` でないルールでは使わない。[`ADDED_KEYS`]）
    fn default() -> Self {
        KanDoraColumnDrawn::NoKan
    }
}

/// 対局になる牌の合計の下限（段 2 の T2、CUSTOM_TILES_PLAN §2.4 の 1・Q4）：13 × 人数 ＋ 王牌 ＋ 人数（1 巡は回る）。
/// 王牌は、`dead_wall_constant` なら `wall.dead_wall`、`fixed_rinshan` ならドラ表示・裏の 2 枚 ＋ 嶺上牌の列 `wall.rinshan_tiles`。
/// 王牌が表示の枠より小さいなど、王牌の数が決まらない時は None（その誤りは validate の別の行が言う）
pub fn min_tiles(num_players: u8, wall: &WallRules) -> Option<u32> {
    let n = u32::from(num_players);
    let dead = match wall.layout {
        WallLayout::DeadWallConstant => {
            if u16::from(wall.dead_wall) < 2 * u16::from(wall.dora_indicator_slots) {
                return None;
            }
            u32::from(wall.dead_wall)
        }
        WallLayout::FixedRinshan => 2 + u32::from(wall.rinshan_tiles),
    };
    Some(13 * n + dead + n)
}

impl WallRules {
    /// `pile` の末尾に残す枚数（ハイテイの位置）＝王牌 −（ドラ表示の枠 ＋ 裏の枠）。
    /// 嶺上ツモは `pile` の末尾から取るので、嶺上を引くたびにハイテイが1枚手前にずれ、
    /// 王牌は常に `dead_wall` 枚を保つ（LOG_FORMAT §4.2、D-017）。
    pub fn reserve(&self) -> usize {
        match self.layout {
            WallLayout::DeadWallConstant => {
                usize::from(self.dead_wall) - 2 * usize::from(self.dora_indicator_slots)
            }
            // `fixed_rinshan`：`pile` は全部が通常のツモ（嶺上牌は別の列。カンドラの列は槓のたびに末尾から外す）
            WallLayout::FixedRinshan => 0,
        }
    }
}

/// E. 鳴き
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CallRules {
    pub chi: bool,
    pub kuitan: bool,
    pub atozuke: bool,
    pub kuikae: Kuikae,
    pub haitei_call: bool,
    /// 2026-12-07 に足した（段 F1-0）。足す前の牌譜にはないので、ないときは今までの動作の値で読む（[`ADDED_KEYS`]）
    #[serde(default)]
    pub kan_on_haitei: bool,
    pub max_ron: u8,
    pub multi_ron_deposit: MultiRonDeposit,
    pub furiten_on_yakuless_pass: bool,
    /// 2026-12-26 に足した（YONMA_PLAN Q-Y4、オーナー）：大明槓の直後の嶺上牌でツモ和了したら、大明槓させた人（槓材を切った人）が
    /// ツモの支払いの合計を 1 人で払う（責任払い。積み棒は `yakuman.pao_tsumo_honba`）。役満の包があればそちらが先。
    /// false は払いを変えない（足す前の動作、[`ADDED_KEYS`]）
    #[serde(default)]
    pub daiminkan_rinshan_pao: bool,
    /// 2026-12-28 に足した（CUSTOM_TILES_PLAN §14、要件 3 版 §2.6、オーナー）：false はフリテンアガリ禁止（捨て牌のフリテン・
    /// 立直の後の見逃しの間は、ツモ和了もできない。同巡のフリテンは、ツモ和了については自分のツモの時点で解ける〔Q42〕）。
    /// true はフリテンでもツモ和了できる（足す前の動作、[`ADDED_KEYS`]）
    #[serde(default = "yes")]
    pub furiten_tsumo: bool,
}

rule_enum! {
    Kuikae {
        Forbidden = "forbidden" => "喰い替えなし。鳴いた牌と同じ種類の牌も、チーの筋の牌も、その打牌では切れない",
        SujiAllowed = "suji_allowed" => "鳴いた牌と同じ種類の牌（現物）は切れないが、チーの筋の牌は切れる",
        Allowed = "allowed" => "喰い替えあり。制限なし",
    }
}

rule_enum! {
    MultiRonDeposit {
        Upstream = "upstream" => "上家取り。複数の和了のとき、積み棒と供託は頭ハネで最優先の和了者（放銃者の下家から数えて最初の和了者。ほかの和了者から見て上家）が全部受け取る",
        Split = "split" => "積み棒は各和了者がそれぞれ受け取り、供託は和了者で等分する（1000点単位、余りは上家側から）",
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RiichiRules {
    pub min_points: i32,
    pub requires_draw: bool,
    pub furiten_riichi: bool,
    pub ankan_after_riichi: RiichiAnkan,
    pub no_deposit_on_deal_in: bool,
    pub pure_karaten_riichi: bool,
    /// 2026-12-18（フィーバー、オーナーの決定）：立直の後は和了を見送れない。ツモ和了できる時はツモ和了だけ、ロンできる時（打牌・抜き・
    /// 槍槓）はロンだけを選択肢にする（選択肢が 1 つなので自動）。白ポッチの自動のツモ（`pocchi.auto_tsumo_after_riichi`）とは別のキー。
    /// false は見送れる（足す前の動作）
    #[serde(default)]
    pub auto_win_after_riichi: bool,
}

rule_enum! {
    RiichiAnkan {
        Forbidden = "forbidden" => "立直後の暗槓はできない",
        WaitUnchanged = "wait_unchanged" => "ツモった牌での暗槓で、待ちが変わらなければできる（牌姿・役の増減は問わない。送り槓は不可）",
        FormUnchanged = "form_unchanged" => "ツモった牌での暗槓で、待ちが変わらず、どの面子の取り方でもその牌が刻子のときだけできる",
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DoraRules {
    pub ippatsu: bool,
    pub ura: bool,
    pub kan_dora: bool,
    pub kan_ura: bool,
    pub kan_dora_timing: KanDoraTiming,
    pub kan_dora_on_kita: bool,
    /// 加槓への槍槓に一発が付く（加槓が一発を消すのは、加槓が通った後。D-090）。
    /// この項目のない牌譜（2026-12-03 より前）は false として読む（そのときのエンジンは加槓の時点で一発を消していた）
    #[serde(default)]
    pub ippatsu_on_chankan: bool,
    /// 2026-12-14（段 F1-2）：赤 7 の 1 枚あたりの翻（フィーバーは 1、FA）。足す前の動作は 0
    #[serde(default)]
    pub red_seven_han: u8,
    /// 2026-12-14（段 F1-2）：虹 7 の 1 枚あたりの翻（フィーバーは 1、FA）。足す前の動作は 0
    #[serde(default)]
    pub rainbow_seven_han: u8,
    /// 2026-12-18（SANMA_RULES_FIX_PLAN §3.1）：前の槓の後めくりのドラが残っているときに加槓したら、槍槓の判定を先にし、
    /// 前のドラ（とその加槓の分）は加槓が通った後にめくる（槍槓に前のドラは乗らない）。false は加槓の宣言でめくる（足す前の動作）
    #[serde(default)]
    pub chankan_precedes_pending_kan_dora: bool,
    /// 2026-12-18（SANMA_RULES_FIX_PLAN §3.1）：前の槓の後めくりのドラが残っているときに北を抜いたら、北へのロンの判定を先にし、
    /// 前のドラは北抜きが通った後にめくる（足す前の動作）。false は北抜きの宣言でめくる（北へのロンに乗る）。
    /// `dora.kan_dora_on_kita` が true のときだけ効く
    #[serde(default = "yes")]
    pub kita_ron_precedes_pending_kan_dora: bool,
}

rule_enum! {
    KanDoraTiming {
        AnkanImmediate = "ankan_immediate" => "暗槓はその場でめくる（即乗り）。大明槓・加槓は嶺上ツモの後の打牌（または次の槓）でめくる（後めくり）",
        AllImmediate = "all_immediate" => "どの槓もその場でめくる",
        AllDelayed = "all_delayed" => "どの槓も嶺上ツモの後の打牌（または次の槓）でめくる",
        AnkanImmediateAfterPass = "ankan_immediate_after_pass" => "暗槓はその場でめくる（即乗り）。大明槓・加槓は嶺上ツモの後の打牌が通った後（ロンがなかった場合。ロンされたらめくらない）、または次の槓の前にめくる",
    }
}

/// D. 北
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct KitaRules {
    pub mode: KitaMode,
    pub mandatory: bool,
    pub after_pon: bool,
    pub after_riichi: KitaAfterRiichi,
    pub ron_on_kita: bool,
    pub ron_on_discard: bool,
    pub ron_counts_as_chankan: bool,
    pub breaks_ippatsu: bool,
    pub ippatsu_on_kita_ron: bool,
    pub breaks_first_turn: bool,
    pub north_as_meld: NorthAsMeld,
    pub dora_per_kita: u8,
    pub furiten: bool,
    pub pon_north: bool,
    pub daiminkan_north: bool,
    pub ankan_north: bool,
    /// 2026-12-07 に足した（段 F1-0。下の 2 つも）。ないときは今までの動作の値で読む（[`ADDED_KEYS`]）
    #[serde(default)]
    pub on_haitei: bool,
    #[serde(default = "yes")]
    pub discardable: bool,
    /// 2026-12-13 に足した（段 F1-1c、D-171。下の 2 つも）。ないときは足す前の動作の値で読む（[`ADDED_KEYS`]）
    #[serde(default = "north_only")]
    pub tiles: Vec<KitaTile>,
    #[serde(default = "replacement_rinshan")]
    pub replacement_draw: ReplacementDraw,
    #[serde(default = "any_hand")]
    pub ron_on_kita_hands: RonOnKitaHands,
}

fn north_only() -> Vec<KitaTile> {
    vec![KitaTile::N]
}

fn replacement_rinshan() -> ReplacementDraw {
    ReplacementDraw::Rinshan
}

fn any_hand() -> RonOnKitaHands {
    RonOnKitaHands::Any
}

rule_enum! {
    /// 抜きドラにできる牌（行動の番号を決めた牌だけ。D-171 の 1）
    KitaTile {
        N = "N" => "北",
        M1 = "1m" => "1m",
        Fi = "Fm" => "フィ萬（`tiles.manzu = \"ones_sevens_fi_ba\"` の牌）",
        Ba = "Bm" => "バ萬（`tiles.manzu = \"ones_sevens_fi_ba\"` の牌）",
    }
}

impl KitaTile {
    pub fn kind(self) -> TileKind {
        let i = match self {
            KitaTile::M1 => 0,
            KitaTile::Fi => 2,
            KitaTile::Ba => 4,
            KitaTile::N => 30,
        };
        TileKind::new(i).expect("kind")
    }
}

rule_enum! {
    ReplacementDraw {
        Rinshan = "rinshan" => "いつも嶺上牌のツモ（ツモ和了に嶺上開花が付く。海底摸月・天和・地和・九種九牌はない）",
        Inherit = "inherit" => "元の引きの続き。通常のツモで抜いたなら通常のツモ（海底で抜いたなら海底摸月が付く。第1巡の天和・地和・九種九牌も残る）、槓の嶺上牌で抜いたなら嶺上牌のツモ",
    }
}

rule_enum! {
    RonOnKitaHands {
        Any = "any" => "その牌で役があって和了できる手なら、どの手でも",
        KokushiOnly = "kokushi_only" => "国士無双だけ",
    }
}

fn yes() -> bool {
    true
}

impl KitaRules {
    /// 抜きドラの牌か（`kita.*` のキーが効く牌。`kita.tiles`）
    pub fn is_nuki_tile(&self, k: TileKind) -> bool {
        self.tiles.iter().any(|t| t.kind() == k)
    }
}

/// 牌譜の形式 0.6 の後に足したキーと、足す前の動作の値（TOML の表記）。
/// - 牌譜を書くとき（`game_start.rules`）は、値がこの値と同じならキーを書かない（足す前の牌譜と 1 バイトも同じ。LOG_FORMAT §4.3）
/// - 牌譜を読むとき、ないキーはこの値で読む（`Rules` の serde の既定値。テスト `added_keys_default_to_legacy_values` で同じことを確かめる）
/// - プリセット（`rules/*.toml`）には、どの値でも書く（D-025）
pub const ADDED_KEYS: &[(&str, &str)] = &[
    ("calls.kan_on_haitei", "false"),
    ("kita.on_haitei", "false"),
    ("kita.discardable", "true"),
    // 段 F1-1a（2026-12-11）
    ("tiles.red_sevens", r#"{"m":0,"p":0,"s":0}"#),
    ("tiles.rainbow_sevens", r#"{"m":0,"p":0,"s":0}"#),
    ("tiles.pocchi", "0"),
    // 段 F1-1b（2026-12-12）
    ("wall.layout", r#""dead_wall_constant""#),
    ("wall.rinshan_tiles", "0"),
    ("wall.kan_dora_column_drawn", r#""no_kan""#),
    // 段 F1-1c（2026-12-13、D-171）
    ("kita.tiles", r#"["N"]"#),
    ("kita.replacement_draw", r#""rinshan""#),
    ("kita.ron_on_kita_hands", r#""any""#),
    // 段 F1-1d（2026-12-13、D-171 の 8）
    ("wall.haitei_on_last_rinshan", "false"),
    // 段 F1-2（2026-12-14）
    ("tiles.dead", "[]"),
    ("tiles.kokushi_only", "[]"),
    ("tiles.seven_as_nine", "[]"),
    ("yaku.chiitoi_quads", "0"),
    (
        "yaku.han",
        r#"{"chanta_closed":2,"chanta_open":1,"junchan_closed":3,"junchan_open":2,"honroutou_closed":2,"honroutou_open":2}"#,
    ),
    ("yaku.extra_yakuman", "[]"),
    ("dora.red_seven_han", "0"),
    ("dora.rainbow_seven_han", "0"),
    // 段 F1-2 の 3 つ目の区切り（2026-12-14）：点数とレーキ
    ("points.scoring", "\"fu_han\""),
    ("points.ron_per_han", "2"),
    ("points.tsumo_each_per_han", "1"),
    ("points.one_han_promote_to", "0"),
    ("yakuman.han_value", "40"),
    ("yakuman.suuankou_han", "30"),
    ("yaku.riichi_only_ron_yakuman", "false"),
    ("rake.mode", "\"none\""),
    ("rake.min", "1"),
    ("rake.unit", "10"),
    ("rake.max", "4"),
    // 段 F1-2 の 4 つ目の区切り（2026-12-14）：流し役満
    ("draws.nagashi_value", "\"mangan\""),
    // 段 F1-3 の 1 つ目の区切り（2026-12-14）：アリス／チューリップ
    ("alice.enabled", "false"),
    ("alice.mode_pocchi_ippatsu_tsumo", "\"tulip_tulip\""),
    ("alice.mode_ippatsu_tsumo", "\"tulip_alice\""),
    ("alice.mode_other", "\"alice_alice\""),
    ("alice.fall_start", "\"rainbow_count\""),
    // 段 F1-3 の 2 つ目の区切り（2026-12-14）：アリスの点
    ("alice.hits_on_yakuman", "false"),
    ("points.ron_per_hit", "2"),
    ("points.tsumo_each_per_hit", "2"),
    // 段 F1-4 の 1 つ目の区切り（2026-12-15）：フィーバーの発動
    ("fever.trigger_sevens", "0"),
    ("fever.trigger_nuki", "[]"),
    ("fever.double_both", "false"),
    ("fever.double_two_sevens", "false"),
    ("fever.double_all_nuki", "false"),
    // 段 F1-4 の 2 つ目の区切り（2026-12-15）：テンパイ賞・フィーバーのレーキ
    ("fever.tenpai_bonus_each", "5"),
    ("rake.fever_per_win", "2"),
    ("rake.fever_max", "10"),
    // 段 F1-4 の 3 つ目の区切り（2026-12-15）：白ポッチの自動のツモ和了・ダブルフィーバーの三元牌
    ("fever.double_sangen_as_pocchi", "false"),
    ("pocchi.auto_tsumo_after_riichi", "false"),
    // 持ち時間（D-168、2026-12-12）。3 つとも足す前の値なら、牌譜には `time` の区画も書かない
    ("time.enabled", "false"),
    ("time.per_action", "0.0"),
    ("time.reserve", "0.0"),
    // 三麻のルールの値の直し（2026-12-18、SANMA_RULES_FIX_PLAN §3.1・§4.3 の 8）
    ("dora.chankan_precedes_pending_kan_dora", "false"),
    ("dora.kita_ron_precedes_pending_kan_dora", "true"),
    ("draws.kita_after_fourth_kan_aborts", "false"),
    // フィーバーの立直の後（2026-12-18、オーナーの決定。RULES_SOURCE_FEVER §6）
    ("riichi.auto_win_after_riichi", "false"),
    ("fever.promote_on_kita", "false"),
    ("fever.auto_kan_kita", "false"),
    // 白ポッチの和了牌・四暗刻単騎（2026-12-19、オーナーの決定。RULES_SOURCE_FEVER の元の文）
    ("pocchi.win_tile", "\"max_with_alice\""),
    ("yakuman.suuankou_han_tanki", "false"),
    // 2026-12-20：種類ごとの枚数の上書き（試しのルールだけ。空なら書き出さない）
    ("tiles.copies", "{}"),
    // 2026-12-26：大明槓の嶺上開花の責任払い（YONMA_PLAN Q-Y4、オーナー。今のプリセットはどれも false）
    ("calls.daiminkan_rinshan_pao", "false"),
    // 2026-12-28：フリテンアガリ禁止（CUSTOM_TILES_PLAN §14、オーナー。今のプリセットはどれも true）
    ("calls.furiten_tsumo", "true"),
    // 2026-12-31：牌の設定（段 2 の T4、CUSTOM_TILES_PLAN §2.3。今のプリセットはどれも空、空なら書き出さない）
    ("tiles.set", "[]"),
    // 2027-01-01：新しいアリス（段 2 の T5、CUSTOM_TILES_PLAN §6.1。今のプリセットはどれも none）
    ("alice.on_riichi", "\"none\""),
    ("alice.on_closed", "\"none\""),
    ("alice.on_open", "\"none\""),
    ("alice.hit_chips", "1"),
    // 2027-01-02：スピードアップモード（今のプリセットはどれも切ってあり、既定の 200）
    ("speed.enabled", "false"),
    ("speed.draw_delay_ms", "200"),
];

rule_enum! {
    KitaMode {
        None = "none" => "北抜きなし（北はふつうの字牌）",
        Nukidora = "nukidora" => "北抜きあり。北を抜いて脇に置くとドラになり、嶺上牌を1枚ツモる",
    }
}

rule_enum! {
    KitaAfterRiichi {
        Forbidden = "forbidden" => "立直後は北を抜けない",
        DrawnOnly = "drawn_only" => "立直後は、ツモってきた北だけを抜ける（抜かずにツモ切りも選べる）",
    }
}

rule_enum! {
    NorthAsMeld {
        Otakaze = "otakaze" => "北を刻子・雀頭に使ったら、自風・場風でなければ役も符もない字牌（オタ風）",
        Yakuhai = "yakuhai" => "北の刻子は常に役牌（1翻）",
    }
}

/// F. 流局
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DrawRules {
    pub kyushu_kyuhai: bool,
    pub suukaikan: bool,
    /// 四槓散了になる打牌（別々の人による4つ目の槓の後の打牌）では、ロンだけを聞き、ポン・チー・大明槓は出さない（D-095）。
    /// 項目のない古い牌譜は false（鳴きを聞くが、鳴いても流局の判定が先なので何も起きない）
    #[serde(default)]
    pub suukaikan_ron_only: bool,
    pub all_riichi: bool,
    pub same_wind_discards: bool,
    pub all_ron: bool,
    pub abortive_renchan: bool,
    pub nagashi_mangan: bool,
    /// 2026-12-14（段 F1-2 の 4 つ目の区切り）：流しの役の大きさ（フィーバーは `yakuman`、FS §3「流し役満」）。足す前の動作は `mangan`
    #[serde(default)]
    pub nagashi_value: NagashiValue,
    pub nagashi_payment: NagashiPayment,
    pub nagashi_pays_honba: bool,
    pub nagashi_takes_kyotaku: bool,
    pub nagashi_with_own_calls: bool,
    pub renchan: Renchan,
    pub keishiki_tenpai: KeishikiTenpai,
    pub noten_declaration: bool,
    /// 2026-12-18（SANMA_RULES_FIX_PLAN §4.3 の 8）：四槓散了の形（2 人以上で合わせて 4 回の槓）の後、
    /// 後めくりのドラが残っていない時に宣言した北抜きが通ったら、そこで四槓散了。false は北抜きでは流局しない（足す前の動作）。
    /// `draws.suukaikan` が true のときだけ効く
    #[serde(default)]
    pub kita_after_fourth_kan_aborts: bool,
}

rule_enum! {
    NagashiPayment {
        AsTsumo = "as_tsumo" => "満貫のツモ和了と同じ払い方（子なら親が 4000・子が 2000、`points.tsumo_payment` に従う）",
        SplitMangan = "split_mangan" => "満貫のロンの点数（子 8000・親 12000）を、支払う人の人数で等分する（100点単位に切り上げ）",
    }
}

rule_enum! {
    NagashiValue {
        Mangan = "mangan" => "流し満貫：満貫の和了と同じ点（`points.scoring = \"fu_han\"` だけ。`han_linear` には満貫がない）。流局の理由は `nagashi_mangan`",
        Yakuman = "yakuman" => "流し役満：役満の和了と同じ点（`fu_han` なら役満 1 倍、`han_linear` なら `yakuman.han_value` 翻）。流局の理由は `nagashi_yakuman`",
    }
}

impl Default for NagashiValue {
    /// 足す前の動作（[`ADDED_KEYS`]）
    fn default() -> Self {
        NagashiValue::Mangan
    }
}

rule_enum! {
    KeishikiTenpai {
        Any = "any" => "役のない聴牌も、自分で4枚使っている牌の単騎待ち（5枚目を待つ形）も聴牌とする",
        NoPureKaraten = "no_pure_karaten" => "役のない聴牌は聴牌とする。自分で4枚使っている牌しか待ちがない形（4枚使いの単騎待ち）はノーテン",
        YakuRequired = "yaku_required" => "役のある聴牌で、自分で4枚使っていない待ちがある場合だけ聴牌とする",
    }
}

rule_enum! {
    Renchan {
        Agari = "agari" => "和了連荘。親が和了したときだけ連荘（流局なら聴牌でも親流れ）",
        Tenpai = "tenpai" => "聴牌連荘。親が和了または流局時に聴牌なら連荘（ノーテンなら親流れ）",
        Always = "always" => "流局なら親が聴牌でもノーテンでも連荘",
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct YakumanRules {
    pub composite: bool,
    pub double_special: bool,
    pub pao: Vec<PaoYaku>,
    pub pao_ron_split: bool,
    pub pao_scope: PaoScope,
    pub pao_honba: PaoHonba,
    pub pao_tsumo_honba: PaoTsumoHonba,
    pub kokushi_ron_on_ankan: bool,
    pub tenhou_win_tile: TenhouWinTile,
    /// 2026-12-14（段 F1-2。下も）：`han_linear` での役満の翻（フィーバーは 40、FS §3）。`fu_han` では使わない
    #[serde(default = "default_yakuman_han")]
    pub han_value: u8,
    /// `han_linear` での四暗刻（単騎でない）の翻（フィーバーは 30）。ほかの役満と重なれば `han_value`。`fu_han` では使わない
    #[serde(default = "default_suuankou_han")]
    pub suuankou_han: u8,
    /// 2026-12-19（フィーバー、オーナーの決定。RULES_SOURCE_FEVER の元の文「4 アンコのみ 30」）：`han_linear` で、四暗刻単騎も
    /// `suuankou_han` にする（役満が四暗刻・四暗刻単騎だけのとき。ほかの役満と重なれば `han_value`）。false は単騎を `han_value`（足す前の動作）
    #[serde(default)]
    pub suuankou_han_tanki: bool,
}

fn default_yakuman_han() -> u8 {
    40
}

fn default_suuankou_han() -> u8 {
    30
}

rule_enum! {
    PaoScope {
        Full = "full" => "包の役満を含む和了の全額が責任払いの対象（複合役満なら全部）",
        PaoYakuOnly = "pao_yaku_only" => "包の対象の役満の分だけが責任払い。複合したほかの役満の分は通常の和了として払う（ツモなら包の人も分担する）",
    }
}

rule_enum! {
    PaoHonba {
        Pao = "pao" => "包があれば、ロンでもツモでも積み棒は包の人が全部払う",
        Normal = "normal" => "積み棒は通常どおり（ロンは放銃者、ツモは支払う人それぞれ）。ただしツモの全額が包の対象なら包の人が払う",
    }
}

rule_enum! {
    PaoTsumoHonba {
        TsumoTotal = "tsumo_total" => "包の人が払うツモの積み棒は、支払う人全員の分の合計（`points.honba_tsumo_each` × 本場 × 支払う人数）",
        RonAmount = "ron_amount" => "包の人が払うツモの積み棒は、ロンと同じ額（`points.honba_ron` × 本場）",
    }
}

rule_enum! {
    TenhouWinTile {
        Drawn = "drawn" => "天和の和了牌は親の第1ツモの牌",
        Best = "best" => "天和は手牌14枚のうち、和了牌とみなしたときに最も高い点数になる牌を和了牌とする",
    }
}

rule_enum! {
    PaoYaku {
        Daisangen = "daisangen" => "大三元（三元牌の3つ目の刻子・槓子を鳴かせた人が責任を負う）",
        Daisuushii = "daisuushii" => "大四喜（風牌の4つ目の刻子・槓子を鳴かせた人が責任を負う）",
        Suukantsu = "suukantsu" => "四槓子（4つ目の槓子を大明槓させた人が責任を負う）",
    }
}

/// 祝儀（D-013：点数とは別の帳簿。RL の報酬には入れない）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChipRules {
    pub enabled: bool,
    /// `enabled = false` のときは使わない（値は書いておく）
    pub values: ChipValues,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChipValues {
    pub ippatsu: u8,
    pub aka: u8,
    pub ura: u8,
    pub aka_when_open: bool,
    pub yakuman_ron: u8,
    pub yakuman_tsumo_each: u8,
    pub kazoe_yakuman_counts: bool,
    pub point_value: i32,
}

/// 牌譜での公開範囲（LOG_FORMAT §5）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LogVisibility {
    pub ankan: AnkanVisibility,
    pub ryukyoku_reveal: RyukyokuReveal,
}

rule_enum! {
    AnkanVisibility {
        Open = "open" => "暗槓した牌の種類を公開版の牌譜にも書く",
        Closed = "closed" => "暗槓した牌を、本人以外の牌譜では \"?\" にする",
    }
}

rule_enum! {
    RyukyokuReveal {
        TenpaiOnly = "tenpai_only" => "流局時は聴牌者の手牌だけを公開する（九種九牌は宣言者の手牌も）",
        All = "all" => "流局時は全員の手牌を公開する",
        None = "none" => "流局時に手牌を公開しない（九種九牌の宣言者を除く）",
    }
}

/// 対戦の持ち時間（D-168）。数えるのは対戦の画面の局を進める側で、エンジン（局の状態・合法手・状態遷移）と学習は読まない。
/// レーキ（局の終わりに、収入のあった人が場に払う点。FS §5）。段 F1-2 で足した区画
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct RakeRules {
    pub mode: RakeMode,
    /// 収入があれば最低これだけ払う
    pub min: u16,
    /// 収入をこの点で割った商（切り捨て）を払う（`min` より少なければ `min`）
    pub unit: u16,
    /// 払う点の上限
    pub max: u16,
    /// フィーバーの人が 1 回以上和了した局：その人のレーキは min(和了の回数 × これ, `fever_max`)（通常のレーキの代わり。Q-B4）
    pub fever_per_win: u16,
    /// フィーバーのレーキの上限
    pub fever_max: u16,
}

impl Default for RakeRules {
    /// 今の動作（レーキなし）。数の値はフィーバーの値（`none` では使わない）
    fn default() -> Self {
        RakeRules {
            mode: RakeMode::None,
            min: 1,
            unit: 10,
            max: 4,
            fever_per_win: 2,
            fever_max: 10,
        }
    }
}

rule_enum! {
    RakeMode {
        None = "none" => "レーキなし",
        IncomeTens = "income_tens" => "局の収入（局の始めから終わりまでの持ち点の増え）が正の人が、min(max(収入 ÷ `rake.unit`〔切り捨て〕, `rake.min`), `rake.max`) を払う。払った点は誰も受け取らない（点数の合計が減る）",
    }
}

impl RakeRules {
    /// 局の収入（増えた点）に対して払うレーキ
    pub fn of_income(&self, income: i32) -> i32 {
        if self.mode == RakeMode::None || income <= 0 {
            return 0;
        }
        let by_unit = if self.unit == 0 {
            0
        } else {
            income / i32::from(self.unit)
        };
        by_unit.max(i32::from(self.min)).min(i32::from(self.max))
    }

    /// フィーバーの人が `wins` 回（1 以上）和了した局の、その人のレーキ：min(`wins` × `fever_per_win`, `fever_max`)（Q-B4 の例 1 の A）
    pub fn of_fever_wins(&self, wins: u8) -> i32 {
        if self.mode == RakeMode::None || wins == 0 {
            return 0;
        }
        (i32::from(wins) * i32::from(self.fever_per_win)).min(i32::from(self.fever_max))
    }
}

/// アリス／チューリップ（立直した人の和了で、王牌の隣からツモ山の上段をめくり、手牌と比べてヒットを数える。FS §4）。段 F1-3 で足した区画。
/// めくり始めはいつもカンドラの表示牌の左の列（槓がなければドラ表示牌の隣。Q-A3、オーナー 2026-12-14：ほかの始め方は作らない）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct AliceRules {
    pub enabled: bool,
    /// 白ポッチの一発ツモ（パターン A）
    pub mode_pocchi_ippatsu_tsumo: AliceMode,
    /// 白ポッチ以外の一発ツモ（パターン B）
    pub mode_ippatsu_tsumo: AliceMode,
    /// それ以外の立直の和了（ロン・一発でないツモ。パターン C）
    pub mode_other: AliceMode,
    pub fall_start: AliceFallStart,
    /// 役満の和了にもヒットの点を足す（Q-A18 の A）。リーチのみの出和了は、ヒットがあれば役満でなくなる（FS §3）ので別
    pub hits_on_yakuman: bool,
    /// 新しいアリス（段 2 の T5、CUSTOM_TILES_PLAN §6.1）：立直して門前の和了でめくるか・どの判定か。2027-01-01 に足した。足す前の動作は `none`
    pub on_riichi: NewAlice,
    /// 新しいアリス：立直していない門前の和了（暗槓だけの手も門前）
    pub on_closed: NewAlice,
    /// 新しいアリス：副露した手の和了
    pub on_open: NewAlice,
    /// 新しいアリスの 1 ヒットあたりの祝儀の枚数（祝儀の種類 `alice_hit`。点には足さない。CUSTOM_TILES_PLAN §6.1、Q17・Q-フィーバー-21 の答え）。
    /// 2027-01-01 に足した。足す前の動作は 1（新しいアリスのない卓では使わない）
    pub hit_chips: u8,
}

impl AliceRules {
    /// 新しいアリス（`on_riichi`・`on_closed`・`on_open` のどれか）を使う卓か
    pub fn new_alice(&self) -> bool {
        [self.on_riichi, self.on_closed, self.on_open]
            .iter()
            .any(|m| *m != NewAlice::None)
    }
}

impl Default for AliceRules {
    /// 今の動作（アリスなし）。判定の種類はフィーバーの値（`enabled = false` では使わない）
    fn default() -> Self {
        AliceRules {
            enabled: false,
            mode_pocchi_ippatsu_tsumo: AliceMode::TulipTulip,
            mode_ippatsu_tsumo: AliceMode::TulipAlice,
            mode_other: AliceMode::AliceAlice,
            fall_start: AliceFallStart::RainbowCount,
            hits_on_yakuman: false,
            on_riichi: NewAlice::None,
            on_closed: NewAlice::None,
            on_open: NewAlice::None,
            hit_chips: 1,
        }
    }
}

/// フィーバー（立直が成り立った時に手の 7 か抜いた牌で発動し、ほかの席はツモ切りだけになる。FS §6）。段 F1-4 で足した区画。
/// `trigger_sevens = 0` で `trigger_nuki` が空なら発動しない（今の動作）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct FeverRules {
    /// A：立直が成り立った時の手（宣言牌を切った後の 13 枚 ＋ 暗槓）に、同じ種類の 7（7m・7p・7s のどれか。赤・虹を問わない）がこれ以上で発動。種類をまたいで合わせない（オーナー 2026-12-17）。0 なら A はない
    pub trigger_sevens: u8,
    /// B：抜いた牌がこの牌をすべて含む（同じ牌は枚数ぶん）と発動。空なら B はない。手の中の牌は数えない
    pub trigger_nuki: Vec<KitaTile>,
    /// ダブルフィーバー：A と B の両方を満たす
    pub double_both: bool,
    /// ダブルフィーバー：違う種類の 7 をそれぞれ `trigger_sevens` 枚以上（2 種類以上）
    pub double_two_sevens: bool,
    /// ダブルフィーバー：`kita.tiles` の牌を山にある枚数ぶん全部抜いた
    pub double_all_nuki: bool,
    /// フィーバーの局の荒牌で、フィーバーの人が 1 回も和了していなければ、ほかの人それぞれから受け取る点（テンパイ賞。Q-A12）
    pub tenpai_bonus_each: u16,
    /// ダブルフィーバーの人が三元牌（白・發・中）をツモったら、白ポッチをツモったのと同じに自動でツモ和了する（Q-A11 の A）
    pub double_sangen_as_pocchi: bool,
    /// 2026-12-18（RULES_SOURCE_FEVER §6、オーナーの決定）：立直が成り立った後の抜きで発動の条件を満たしたら、抜きが通った時に
    /// フィーバーに昇格する（フィーバーの人がダブルの条件を満たしたらダブルに）。false は立直の宣言の時だけで決める（足す前の動作）
    #[serde(default)]
    pub promote_on_kita: bool,
    /// 2026-12-18（RULES_SOURCE_FEVER §6「誰も選択の余地がない」、オーナーの決定）：フィーバーの人は、できる暗槓を必ず行い、
    /// 抜きドラの牌を必ず抜く（選択肢を 1 つにする）。false は選べる（足す前の動作）
    #[serde(default)]
    pub auto_kan_kita: bool,
}

impl Default for FeverRules {
    /// 今の動作（フィーバーなし）
    fn default() -> Self {
        FeverRules {
            trigger_sevens: 0,
            trigger_nuki: Vec::new(),
            double_both: false,
            double_two_sevens: false,
            double_all_nuki: false,
            tenpai_bonus_each: 5,
            double_sangen_as_pocchi: false,
            promote_on_kita: false,
            auto_kan_kita: false,
        }
    }
}

/// 白ポッチ（`tiles.pocchi`）の働き（FS §2）。段 F1-4 で足した区画。`false` ならふつうの白（今の動作）
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct PocchiRules {
    /// 立直した人が白ポッチをツモったら、自動でツモ和了する。和了牌は、和了の形になる牌のすべて（5 枚目も）のうち、
    /// 裏ドラ・アリスまで数えた点の一番高い牌（Q-A8。同じ点なら牌の番号の小さい方）。印は、その種類に赤があれば赤（Q-A29）
    pub auto_tsumo_after_riichi: bool,
    /// 2026-12-19（フィーバー、オーナーの決定。RULES_SOURCE_FEVER の元の文）：白ポッチ（三元牌）として和了するときの和了牌の決め方。
    /// 候補（和了の形になる牌のすべて、5 枚目も）と赤の印は変わらない
    pub win_tile: PocchiWinTile,
}

rule_enum! {
    /// 白ポッチの和了牌の決め方（`pocchi.win_tile`）
    PocchiWinTile {
        MaxWithAlice = "max_with_alice" => "裏ドラ・アリスまで数えた点が一番高い牌（同じ点なら牌の番号の小さい方）",
        PointsThenAlice = "points_then_alice" => "裏ドラまで数えた点（アリスなし）が一番高い牌。同じ点の牌の中では、アリスまで数えた点が一番高い牌（それも同じなら牌の番号の小さい方）",
    }
}

impl Default for PocchiWinTile {
    /// 足す前の動作
    fn default() -> Self {
        PocchiWinTile::MaxWithAlice
    }
}

impl FeverRules {
    /// 発動の条件があるか
    pub fn enabled(&self) -> bool {
        self.trigger_sevens > 0 || !self.trigger_nuki.is_empty()
    }
}

rule_enum! {
    /// アリスの判定の種類（ヒットの判定 _ 転落の判定）
    AliceMode {
        AliceAlice = "alice_alice" => "ヒットはアリス（同じ牌）、アリスで外れたら転落カウント −1",
        TulipAlice = "tulip_alice" => "ヒットはチューリップ（同じ種類で ±1）、アリスで外れたら（チューリップでヒットしても）転落カウント −1",
        TulipTulip = "tulip_tulip" => "ヒットはチューリップ、チューリップで外れたときだけ転落カウント −1",
    }
}

rule_enum! {
    /// 新しいアリスの判定（ヒットと転落は同じ判定。CUSTOM_TILES_PLAN §6.1）
    NewAlice {
        None = "none" => "めくらない",
        Tulip = "tulip" => "チューリップ（ヒットも転落も、同じ種類で ±1）",
        Alice = "alice" => "アリス（ヒットも転落も、同じ牌）",
    }
}

impl NewAlice {
    /// 今の判定の種類に当てる（`alice` は `alice_alice`、`tulip` は `tulip_tulip`。§6.1）。`none` は None
    pub fn mode(self) -> Option<AliceMode> {
        match self {
            NewAlice::None => None,
            NewAlice::Tulip => Some(AliceMode::TulipTulip),
            NewAlice::Alice => Some(AliceMode::AliceAlice),
        }
    }
}

rule_enum! {
    AliceFallStart {
        RainbowCount = "rainbow_count" => "転落カウントの初期値は、和了した手牌（暗槓・抜きドラ・和了牌を含む）の虹 7 の枚数",
        Zero = "zero" => "転落カウントの初期値は 0（1 度外れたら終わり）",
    }
}

/// スピードアップモード（鳴き・ロンの返事を待たずに次の人がツモる。2027-01-02、オーナーの答え Q-フィーバー-31）。
/// エンジンは時刻を持たず、`enabled` の卓だけ [`crate::kyoku::Kyoku::submit`] で受け付けた順に進める。時刻（`draw_delay_ms` など）は局を進める側が数える
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct SpeedRules {
    pub enabled: bool,
    /// 打牌から次の人にツモらせるまで（ミリ秒、0〜5000、10 きざみ）。局を進める側だけが読む
    pub draw_delay_ms: u32,
}

impl Default for SpeedRules {
    /// 足す前の動作（モードなし）。`draw_delay_ms` はモードの既定の 0.2 秒
    fn default() -> Self {
        SpeedRules {
            enabled: false,
            draw_delay_ms: 200,
        }
    }
}

/// 予備の持ち越し（対局の始めに満タン、局の始めに戻さない）と時間切れの動き（打牌はツモ切り、鳴き・ロン・ツモ和了を聞かれていれば見送り）は
/// キーにせず固定の決まり（説明は [`catalog`]）
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct TimeRules {
    pub enabled: bool,
    pub per_action: DeciSeconds,
    pub reserve: DeciSeconds,
}

/// 0.1 秒を 1 とする時間。TOML・牌譜では秒の小数（`3.0`・`2.5`。整数 `3` も読める）で書く。
/// 0.1 の倍数でない値・負の値は作れない（小数の誤差を持ち込まない）
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct DeciSeconds(pub u32);

impl DeciSeconds {
    /// 秒から。0.1 の倍数でない・負・大きすぎる値は None
    pub fn from_secs(x: f64) -> Option<Self> {
        let t = (x * 10.0).round();
        // `x` が「0.1 の倍数を書いた小数」なら、その倍数を 10 で割った値と一致する（近さでなく一致で見る）
        let ok = (0.0..=f64::from(u32::MAX)).contains(&t) && t / 10.0 == x;
        ok.then_some(Self(t as u32))
    }

    pub fn as_secs(self) -> f64 {
        f64::from(self.0) / 10.0
    }
}

impl fmt::Display for DeciSeconds {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}", self.0 / 10, self.0 % 10)
    }
}

impl Serialize for DeciSeconds {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_f64(self.as_secs())
    }
}

impl<'de> Deserialize<'de> for DeciSeconds {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let x = f64::deserialize(d)?;
        Self::from_secs(x).ok_or_else(|| {
            serde::de::Error::custom(format!("{x} is not a non-negative multiple of 0.1 seconds"))
        })
    }
}

impl Rules {
    /// 設定値どうしの整合を確かめる（型だけでは表せない制約）。
    /// 数値の範囲は [`catalog::CATALOG`] の `Int { min, max }` で一括して確かめる。
    pub fn validate(&self) -> Result<(), RulesError> {
        let mut errs = Errs(
            catalog::range_errors(self)
                .into_iter()
                .map(Violation::one_key)
                .collect(),
        );
        let n = self.table.num_players;
        if self.points.uma.len() != usize::from(n) {
            errs.push(
                &["table.num_players", "points.uma"],
                format!("points.uma must have {n} entries"),
            );
        }
        if self.points.uma.iter().sum::<i32>() != 0 {
            errs.push(&["points.uma"], "points.uma must sum to 0".into());
        }
        // R3（オーナー 2026-12-28、GAME_RULES_EDIT §11 の 1）：エンジンはどの組でも打てる（払いは `score.rs` の、いない席の数
        // 〔4 − 人数〕だけで分かれる。3 人の standard は loss と、4 人の loss・split は standard と牌譜まで同じ）。それでも残すのは、
        // 同じ動きになる書き方を 1 つにそろえるため（外すと、ルールの文字列や成績のタブで、同じルールが別のものとして扱われる）
        if n == 3 && self.points.tsumo_payment == TsumoPayment::Standard {
            errs.push(
                &["table.num_players", "points.tsumo_payment"],
                "points.tsumo_payment = standard is only for 4 players".into(),
            );
        }
        if n == 4 && self.points.tsumo_payment != TsumoPayment::Standard {
            errs.push(
                &["table.num_players", "points.tsumo_payment"],
                "points.tsumo_payment must be standard for 4 players".into(),
            );
        }
        // R4（4 人なら萬子は全部）は外した（オーナー 2026-12-28）：エンジンの限りではない（4 人の terminals_only で打てる。
        // テスト `crates/mj-core/tests/people_relations.rs`）
        // 牌の設定 `tiles.set` の卓では萬子の値を読まない（牌は表だけで決める。Q-フィーバー-27 の答え b、オーナー 2027-01-02）。
        // 下の萬子の値の断りは、どれも表が空の卓だけ
        let keys_decide = self.tiles.set.is_empty();
        if keys_decide && self.tiles.manzu == Manzu::TerminalsOnly && self.tiles.red_fives.m != 0 {
            errs.push(
                &["tiles.manzu", "tiles.red_fives.m"],
                "tiles.red_fives.m must be 0 when 5m is not used".into(),
            );
        }
        // 赤 5 の枚数は種類の枚数（4）まで（RULES_CATALOG「0〜4（枚）」。フィーバーの 5p・5s は 4、オーナー 2026-12-15）
        for (key, r) in [
            ("tiles.red_fives.m", self.tiles.red_fives.m),
            ("tiles.red_fives.p", self.tiles.red_fives.p),
            ("tiles.red_fives.s", self.tiles.red_fives.s),
        ] {
            if r > 4 {
                errs.push(&[key], format!("{key} must be <= 4"));
            }
        }
        // 段 F1-1a：赤 7・虹 7・白ポッチ
        let t = &self.tiles;
        for (suit, rk, rbk, r, rb) in [
            (
                "m",
                "tiles.red_sevens.m",
                "tiles.rainbow_sevens.m",
                t.red_sevens.m,
                t.rainbow_sevens.m,
            ),
            (
                "p",
                "tiles.red_sevens.p",
                "tiles.rainbow_sevens.p",
                t.red_sevens.p,
                t.rainbow_sevens.p,
            ),
            (
                "s",
                "tiles.red_sevens.s",
                "tiles.rainbow_sevens.s",
                t.red_sevens.s,
                t.rainbow_sevens.s,
            ),
        ] {
            if u16::from(r) + u16::from(rb) > 4 {
                errs.push(
                    &[rk, rbk],
                    format!("tiles.red_sevens.{suit} + tiles.rainbow_sevens.{suit} must be <= 4"),
                );
            }
        }
        if keys_decide
            && t.manzu == Manzu::TerminalsOnly
            && (t.red_sevens.m != 0 || t.rainbow_sevens.m != 0)
        {
            errs.push(
                &[
                    "tiles.manzu",
                    "tiles.red_sevens.m",
                    "tiles.rainbow_sevens.m",
                ],
                "tiles.red_sevens.m / rainbow_sevens.m need 7m (manzu all or ones_sevens_fi_ba)"
                    .into(),
            );
        }
        if t.pocchi > 4 {
            errs.push(&["tiles.pocchi"], "tiles.pocchi must be <= 4".into());
        }
        if keys_decide && t.manzu == Manzu::OnesSevensFiBa && n != 3 {
            errs.push(
                &["table.num_players", "tiles.manzu"],
                "tiles.manzu = ones_sevens_fi_ba is for 3 players".into(),
            );
        }
        if keys_decide && t.manzu == Manzu::OnesSevensFiBa && t.red_fives.m != 0 {
            errs.push(
                &["tiles.manzu", "tiles.red_fives.m"],
                "tiles.red_fives.m must be 0 with ones_sevens_fi_ba (no 5m)".into(),
            );
        }
        // 段 2 の T4：牌の設定（CUSTOM_TILES_PLAN §2.3・§2.4・§5.1・§5.4。今のプリセットはどれも空で、ここを通らない）
        if !t.set.is_empty() {
            // S1（Q2 の答え）：今の牌のキーは何もない値（フィーバーのキー kokushi_only・seven_as_nine は一緒に書ける）。
            // `tiles.manzu` は読まないので、どの値でもよい（Q-フィーバー-27 の答え b：三麻を元にした卓でも萬子を全部入れられる）
            let plain_marks = RedFives { m: 0, p: 0, s: 0 };
            for (key, plain) in [
                ("tiles.red_fives", t.red_fives == plain_marks),
                ("tiles.red_sevens", t.red_sevens == plain_marks),
                ("tiles.rainbow_sevens", t.rainbow_sevens == plain_marks),
                ("tiles.pocchi", t.pocchi == 0),
                ("tiles.copies", t.copies.is_empty()),
                ("tiles.dead", t.dead.is_empty()),
                ("dora.red_seven_han", self.dora.red_seven_han == 0),
                ("dora.rainbow_seven_han", self.dora.rainbow_seven_han == 0),
                // T4e-ii（§5.5 の 3 の表）：抜ける牌と抜きの翻は表の効果 4・5 から決めるので、この 2 つは読まない
                ("kita.tiles", self.kita.tiles == north_only()),
                ("kita.dora_per_kita", self.kita.dora_per_kita == 1),
                // T6（§7）：自動ツモは表の効果 6 から決め、和了牌の選び方は牌の設定の卓の決まり（黒の牌だけ）なので、この 2 つは読まない
                (
                    "pocchi.auto_tsumo_after_riichi",
                    !self.pocchi.auto_tsumo_after_riichi,
                ),
                (
                    "pocchi.win_tile",
                    self.pocchi.win_tile == PocchiWinTile::default(),
                ),
            ] {
                if !plain {
                    errs.push(
                        &["tiles.set"],
                        format!("tiles.set: {key} must be its plain value with tiles.set"),
                    );
                }
            }
            // 抜き（T4e-ii、§5.5 の 3 の表の kita.mode の行）：nukidora なら効果 4・5 の牌が 1 つ以上要り、効果 4・5 の牌があるのに none なら断る
            let nuki_rows = t.set.iter().any(|r| {
                r.effects.iter().any(|&(id, _)| {
                    id == crate::effect::Effect::NukiUsable.id()
                        || id == crate::effect::Effect::NukiDead.id()
                })
            });
            match (self.kita.mode != KitaMode::None, nuki_rows) {
                (true, false) => errs.push(
                    &["tiles.set"],
                    "tiles.set: kita.mode = nukidora needs a tile with effect 4 or 5".into(),
                ),
                (false, true) => errs.push(
                    &["tiles.set"],
                    "tiles.set: effect 4 or 5 needs kita.mode = nukidora".into(),
                ),
                _ => {}
            }
            // まだ作っていない所（今のアリス・フィーバー：T6 の後の区切り）
            for (key, used) in [
                ("alice.enabled", self.alice.enabled),
                ("fever", self.fever.enabled()),
            ] {
                if used {
                    errs.push(
                        &["tiles.set"],
                        format!("tiles.set: {key} is not supported with tiles.set yet"),
                    );
                }
            }
            let mut seen: Vec<(TileKind, Variant)> = Vec::new();
            let mut per_kind = [0u32; crate::tile::NUM_KINDS];
            for r in &t.set {
                let Some(k) = r.kind() else {
                    errs.push(
                        &["tiles.set"],
                        format!("tiles.set: {} is not a tile kind", r.tile),
                    );
                    continue;
                };
                let v = r.color.variant();
                let fi_ba = matches!(v, Variant::Fi | Variant::Ba);
                // フィ萬・バ萬は 3 人の卓だけ（今のキーの卓の `ones_sevens_fi_ba is for 3 players` と同じ。萬子の値は読まない）
                if crate::tile::Tile::colored(k, v).is_none() || (fi_ba && n != 3) {
                    errs.push(
                        &["tiles.set"],
                        format!("tiles.set: {} cannot be {}", r.tile, r.color.as_str()),
                    );
                }
                if seen.contains(&(k, v)) {
                    errs.push(
                        &["tiles.set"],
                        format!("tiles.set: {} {} is given twice", r.tile, r.color.as_str()),
                    );
                }
                seen.push((k, v));
                per_kind[k.index()] += u32::from(r.count);
                if let Err(e) = crate::effect::check_tile_effects(&r.effects) {
                    errs.push(
                        &["tiles.set"],
                        format!("tiles.set: {} {}: {e}", r.tile, r.color.as_str()),
                    );
                }
                for &(id, _) in &r.effects {
                    if crate::effect::info_of(id).is_some_and(|i| !i.made) {
                        errs.push(
                            &["tiles.set"],
                            format!("tiles.set: effect {id} is not supported yet"),
                        );
                    }
                }
            }
            // Q3 の答え：1 種類 8 枚、合計 200 枚まで
            for (i, &c) in per_kind.iter().enumerate() {
                if c > 8 {
                    let name = TileKind::new(i as u8).expect("kind");
                    errs.push(
                        &["tiles.set"],
                        format!("tiles.set: {name} must be <= 8 in all colors (got {c})"),
                    );
                }
            }
            let total: u32 = per_kind.iter().sum();
            if total > 200 {
                errs.push(
                    &["tiles.set"],
                    format!("tiles.set: the number of tiles must be <= 200 (got {total})"),
                );
            }
        }
        // 種類ごとの枚数の上書き（2026-12-20）：牌の表記で、0〜4 枚（5 枚以上は和了の判定の表が数えられない：agari.rs の 5 進の表）。
        // 牌の合計は上書きの前と同じ（山の並べ方の枚数が変わらないように）。赤・虹・白ポッチは、その種類の枚数まで
        if !t.copies.is_empty() {
            let mut plain = t.clone();
            plain.copies.clear();
            let before: u32 = crate::wall::kind_copies(&plain)
                .iter()
                .map(|&x| u32::from(x))
                .sum();
            for (name, &c) in &t.copies {
                // 今の牌のキーで作れる表記だけ（牌の設定の色の表記〔段 2 の T4〕は、前と同じく種類と見ない）
                match name.parse::<crate::tile::Tile>() {
                    Ok(x)
                        if x.to_string() == *name
                            && crate::tile::Tile::with_variant(x.kind(), x.variant()).is_some() => {
                    }
                    _ => errs.push(
                        &["tiles.copies"],
                        format!("tiles.copies: {name} is not a tile kind"),
                    ),
                }
                if c > 4 {
                    errs.push(
                        &["tiles.copies"],
                        format!("tiles.copies.{name} must be <= 4"),
                    );
                }
            }
            let copies = crate::wall::kind_copies(t);
            let after: u32 = copies.iter().map(|&x| u32::from(x)).sum();
            if after != before {
                errs.push(
                    &["tiles.copies"],
                    format!(
                        "tiles.copies must keep the number of tiles ({after}, without it {before})"
                    ),
                );
            }
            let k = |i: usize| copies[i];
            for (name, keys, kind, marked) in [
                (
                    "tiles.red_fives.m",
                    &["tiles.red_fives.m", "tiles.copies"][..],
                    4,
                    t.red_fives.m,
                ),
                (
                    "tiles.red_fives.p",
                    &["tiles.red_fives.p", "tiles.copies"][..],
                    13,
                    t.red_fives.p,
                ),
                (
                    "tiles.red_fives.s",
                    &["tiles.red_fives.s", "tiles.copies"][..],
                    22,
                    t.red_fives.s,
                ),
                (
                    "tiles.red_sevens.m + rainbow_sevens.m",
                    &[
                        "tiles.red_sevens.m",
                        "tiles.rainbow_sevens.m",
                        "tiles.copies",
                    ][..],
                    6,
                    t.red_sevens.m + t.rainbow_sevens.m,
                ),
                (
                    "tiles.red_sevens.p + rainbow_sevens.p",
                    &[
                        "tiles.red_sevens.p",
                        "tiles.rainbow_sevens.p",
                        "tiles.copies",
                    ][..],
                    15,
                    t.red_sevens.p + t.rainbow_sevens.p,
                ),
                (
                    "tiles.red_sevens.s + rainbow_sevens.s",
                    &[
                        "tiles.red_sevens.s",
                        "tiles.rainbow_sevens.s",
                        "tiles.copies",
                    ][..],
                    24,
                    t.red_sevens.s + t.rainbow_sevens.s,
                ),
                (
                    "tiles.pocchi",
                    &["tiles.pocchi", "tiles.copies"][..],
                    31,
                    t.pocchi,
                ),
            ] {
                if marked > k(kind) {
                    errs.push(keys, format!("{name} must be <= tiles.copies of that kind"));
                }
            }
        }
        // 段 F1-2：形に使えない牌・国士無双だけの牌・7 の読み替え
        for x in &t.dead {
            if keys_decide
                && matches!(x, DeadTile::Fi | DeadTile::Ba)
                && t.manzu != Manzu::OnesSevensFiBa
            {
                errs.push(
                    &["tiles.dead", "tiles.manzu"],
                    format!(
                        "tiles.dead {} needs tiles.manzu = ones_sevens_fi_ba",
                        x.as_str()
                    ),
                );
            }
        }
        for (name, dup) in [
            (
                "tiles.dead",
                t.dead
                    .iter()
                    .enumerate()
                    .any(|(i, x)| t.dead[..i].contains(x)),
            ),
            (
                "tiles.kokushi_only",
                t.kokushi_only
                    .iter()
                    .enumerate()
                    .any(|(i, x)| t.kokushi_only[..i].contains(x)),
            ),
            (
                "tiles.seven_as_nine",
                t.seven_as_nine
                    .iter()
                    .enumerate()
                    .any(|(i, x)| t.seven_as_nine[..i].contains(x)),
            ),
        ] {
            if dup {
                errs.push(&[name], format!("{name} has a value twice"));
            }
        }
        if t.kokushi_only
            .iter()
            .any(|x| t.dead.iter().any(|d| d.kind() == x.kind()))
        {
            errs.push(
                &["tiles.dead", "tiles.kokushi_only"],
                "tiles.dead and tiles.kokushi_only must not share a tile".into(),
            );
        }
        if self.draws.nagashi_mangan
            && self.draws.nagashi_value == NagashiValue::Mangan
            && self.points.scoring == Scoring::HanLinear
        {
            errs.push(
                &[
                    "draws.nagashi_mangan",
                    "draws.nagashi_value",
                    "points.scoring",
                ],
                "draws.nagashi_value mangan needs points.scoring fu_han (han_linear has no mangan)"
                    .into(),
            );
        }
        // 段 2 の T5：新しいアリス（`alice.on_*`）は、今のアリス（`alice.enabled`、フィーバー）と一緒に使えない（CUSTOM_TILES_PLAN §6.1）
        if self.alice.enabled && self.alice.new_alice() {
            errs.push(
                &["alice.enabled", "alice.on_riichi"],
                "alice.on_riichi, alice.on_closed and alice.on_open must be none with alice.enabled"
                    .into(),
            );
        }
        // 段 F1-3：アリスは、めくる位置の決まり（FEVER_RULES_PLAN §1.2）と点の式（FS §3）のあるルールだけ
        if self.alice.enabled && self.wall.layout != WallLayout::FixedRinshan {
            errs.push(
                &["alice.enabled", "wall.layout"],
                "alice.enabled needs wall.layout fixed_rinshan".into(),
            );
        }
        if self.alice.enabled && self.points.scoring != Scoring::HanLinear {
            errs.push(
                &["alice.enabled", "points.scoring"],
                "alice.enabled needs points.scoring han_linear".into(),
            );
        }
        // 段 F1-4：抜いた牌で発動するのは、抜きドラの牌（`kita.tiles`）を、山にある枚数までだけ
        let fv = &self.fever;
        if !fv.trigger_nuki.is_empty() {
            if self.kita.mode != KitaMode::Nukidora {
                errs.push(
                    &["fever.trigger_nuki", "kita.mode"],
                    "fever.trigger_nuki needs kita.mode nukidora".into(),
                );
            }
            let set = crate::wall::tile_multiset(t);
            for x in &fv.trigger_nuki {
                if !self.kita.tiles.contains(x) {
                    errs.push(
                        &["fever.trigger_nuki", "kita.tiles"],
                        format!("fever.trigger_nuki {} must be in kita.tiles", x.as_str()),
                    );
                }
                let want = fv.trigger_nuki.iter().filter(|y| *y == x).count();
                if want > set.iter().filter(|u| u.kind() == x.kind()).count() {
                    errs.push(
                        &["fever.trigger_nuki", "tiles.manzu", "tiles.copies"],
                        format!(
                            "fever.trigger_nuki has more {} than the tile set",
                            x.as_str()
                        ),
                    );
                }
            }
        }
        if !fv.enabled() && (fv.double_both || fv.double_two_sevens || fv.double_all_nuki) {
            errs.push(
                &[
                    "fever.double_both",
                    "fever.double_two_sevens",
                    "fever.double_all_nuki",
                    "fever.trigger_sevens",
                    "fever.trigger_nuki",
                ],
                "fever.double_* needs fever.trigger_sevens or fever.trigger_nuki".into(),
            );
        }
        if fv.double_both && (fv.trigger_sevens == 0 || fv.trigger_nuki.is_empty()) {
            errs.push(
                &[
                    "fever.double_both",
                    "fever.trigger_sevens",
                    "fever.trigger_nuki",
                ],
                "fever.double_both needs both fever.trigger_sevens and fever.trigger_nuki".into(),
            );
        }
        if fv.double_two_sevens && fv.trigger_sevens == 0 {
            errs.push(
                &["fever.double_two_sevens", "fever.trigger_sevens"],
                "fever.double_two_sevens needs fever.trigger_sevens".into(),
            );
        }
        if fv.double_all_nuki && fv.trigger_nuki.is_empty() {
            errs.push(
                &["fever.double_all_nuki", "fever.trigger_nuki"],
                "fever.double_all_nuki needs fever.trigger_nuki".into(),
            );
        }
        if fv.double_sangen_as_pocchi
            && !(fv.double_both || fv.double_two_sevens || fv.double_all_nuki)
        {
            errs.push(&["fever.double_sangen_as_pocchi", "fever.double_both", "fever.double_two_sevens", "fever.double_all_nuki"], 
                "fever.double_sangen_as_pocchi needs a double fever (fever.double_both, double_two_sevens or double_all_nuki)"
                    .into(),
            );
        }
        if self.pocchi.auto_tsumo_after_riichi && t.pocchi == 0 {
            errs.push(
                &["pocchi.auto_tsumo_after_riichi", "tiles.pocchi"],
                "pocchi.auto_tsumo_after_riichi needs tiles.pocchi".into(),
            );
        }
        let ex = &self.yaku.extra_yakuman;
        if ex.iter().enumerate().any(|(i, x)| ex[..i].contains(x)) {
            errs.push(
                &["yaku.extra_yakuman"],
                "yaku.extra_yakuman has a value twice".into(),
            );
        }
        if ex.contains(&ExtraYakuman::ChiitoiThreeQuads) && self.yaku.chiitoi_quads == 0 {
            errs.push(
                &["yaku.extra_yakuman", "yaku.chiitoi_quads"],
                "yaku.extra_yakuman chiitoi_three_quads needs yaku.chiitoi_quads >= 1".into(),
            );
        }
        if keys_decide && !t.seven_as_nine.is_empty() && t.manzu != Manzu::OnesSevensFiBa {
            errs.push(
                &["tiles.seven_as_nine", "tiles.manzu"],
                "tiles.seven_as_nine needs tiles.manzu = ones_sevens_fi_ba (no 8m, 9m)".into(),
            );
        }
        // 牌の設定の卓は、萬子の値ではなく表で決める（Q-フィーバー-27 の答え b）：7 を 9 と読むのは、表に 8m・9m がない時だけ
        if !keys_decide && !t.seven_as_nine.is_empty() {
            let c = crate::wall::kind_copies(t);
            if c[7] > 0 || c[8] > 0 {
                errs.push(
                    &["tiles.seven_as_nine", "tiles.set"],
                    "tiles.set: tiles.seven_as_nine needs no 8m, 9m in tiles.set".into(),
                );
            }
        }
        // R15（4 人なら北抜きなし）は外した（オーナー 2026-12-28）：4 人の北抜きで打てる。北の役は `kita.north_as_meld` のとおり
        // （手牌の北の刻子は、自風・場風なら役牌。抜いた北には何枚でも役がない。テスト `crates/mj-core/tests/people_relations.rs`）
        // 段 F1-1c：抜きドラの牌
        if self.kita.mode == KitaMode::Nukidora {
            if self.kita.tiles.is_empty() {
                errs.push(
                    &["kita.mode", "kita.tiles"],
                    "kita.tiles must not be empty with kita.mode = nukidora".into(),
                );
            }
            for (i, x) in self.kita.tiles.iter().enumerate() {
                if self.kita.tiles[..i].contains(x) {
                    errs.push(
                        &["kita.tiles"],
                        format!("kita.tiles has {} twice", x.as_str()),
                    );
                }
                // フィ萬・バ萬は、その牌のある山だけ（ふつうの 3m・5m は抜きドラにできない）
                let fi_ba = matches!(x, KitaTile::Fi | KitaTile::Ba);
                if keys_decide && fi_ba && t.manzu != Manzu::OnesSevensFiBa {
                    errs.push(
                        &["kita.tiles", "tiles.manzu"],
                        format!(
                            "kita.tiles {} needs tiles.manzu = ones_sevens_fi_ba",
                            x.as_str()
                        ),
                    );
                }
            }
        }
        // 段 2 の T2：対局にならない枚数を断る（CUSTOM_TILES_PLAN §2.4 の 1、Q4 の答え）。配牌の後に、王牌のほかに
        // 1 巡（人数ぶん）のツモが残ること。今の牌のキーは合計を変えないので、どのプリセットも通る
        if let Some(need) = min_tiles(n, &self.wall) {
            let have: u32 = crate::wall::kind_copies(&self.tiles)
                .iter()
                .map(|&x| u32::from(x))
                .sum();
            if have < need {
                errs.push(
                    &["tiles.copies", "table.num_players", "wall.dead_wall", "wall.rinshan_tiles"],
                    format!("too few tiles for a game: {have} tiles, need >= {need} (13 x players + dead wall + one draw each)"),
                );
            }
        }
        if usize::from(self.wall.dead_wall) < 2 * usize::from(self.wall.dora_indicator_slots) {
            errs.push(
                &["wall.dead_wall", "wall.dora_indicator_slots"],
                "wall.dead_wall must be >= 2 * wall.dora_indicator_slots".into(),
            );
        }
        // 段 F1-1b：嶺上牌の別の列は `fixed_rinshan` のときだけ
        match self.wall.layout {
            WallLayout::DeadWallConstant => {
                if self.wall.rinshan_tiles != 0 {
                    errs.push(
                        &["wall.layout", "wall.rinshan_tiles"],
                        "wall.rinshan_tiles must be 0 unless wall.layout = fixed_rinshan".into(),
                    );
                }
            }
            WallLayout::FixedRinshan => {
                if self.wall.rinshan_tiles == 0 {
                    errs.push(
                        &["wall.layout", "wall.rinshan_tiles"],
                        "wall.rinshan_tiles must be >= 1 with wall.layout = fixed_rinshan".into(),
                    );
                }
                if self.wall.rinshan_max > self.wall.rinshan_tiles {
                    errs.push(&["wall.layout", "wall.rinshan_max", "wall.rinshan_tiles"], "wall.rinshan_max must be <= wall.rinshan_tiles with wall.layout = fixed_rinshan".into());
                }
            }
        }
        if self.calls.max_ron >= n {
            errs.push(
                &["calls.max_ron", "table.num_players"],
                "calls.max_ron must be < num_players".into(),
            );
        }
        if self.time.enabled
            && self.time.per_action == DeciSeconds(0)
            && self.time.reserve == DeciSeconds(0)
        {
            errs.push(
                &["time.enabled", "time.per_action", "time.reserve"],
                "time.per_action or time.reserve must be > 0 with time.enabled".into(),
            );
        }
        // スピードアップモードの打牌から次のツモまで（モードを切っていても、値の範囲は断る）
        if self.speed.draw_delay_ms > 5000 || !self.speed.draw_delay_ms.is_multiple_of(10) {
            errs.push(
                &["speed.draw_delay_ms"],
                "speed.draw_delay_ms must be 0..=5000 in steps of 10".into(),
            );
        }
        // 聴牌料は、聴牌者・ノーテン者が何人でも等分できること
        for k in 1..i32::from(n) {
            if self.points.noten_penalty_total % k != 0 {
                errs.push(
                    &["points.noten_penalty_total", "table.num_players"],
                    format!("points.noten_penalty_total must be divisible by {k}"),
                );
            }
        }
        if errs.is_empty() {
            Ok(())
        } else {
            Err(RulesError::Invalid(errs.0))
        }
    }
}

/// `Rules` を埋めるのに必要な葉のキー（カタログの順）。[`OMITTED_WHEN_EMPTY`] も含む（書いてもよいキー）
pub fn required_keys() -> impl Iterator<Item = &'static str> {
    catalog::CATALOG.iter().map(|i| i.key)
}

/// [`tile_set_rows_of`] の答え
#[derive(Debug, Clone, PartialEq)]
pub struct TileSetRowsOf {
    /// 牌の設定の行（牌の種類の順、同じ種類では印の並び順 [`Variant::ALL`]。0 枚の色は書かない）
    pub rows: Vec<TileSetRow>,
    /// その行で書いた卓：`tiles.set` に `rows` を入れ、今の牌のキーを何もない値にしたもの（S1、Q2 の答え）。ほかのキーは元のまま
    pub rules: Rules,
    /// `rules` が今の [`Rules::validate`] を通らない理由（通れば空）。抜き・アリス・フィーバー・自動ツモのある卓や、
    /// まだ作っていない効果（made でない 3〜6）が行にある時など。言葉と関係の番号は validate と同じ
    pub problems: Vec<Violation>,
}

/// 今の牌のキーを、牌の設定 `tiles.set` の行に直す（段 2 の T4d、CUSTOM_TILES_PLAN §2.3 の「今のキー → 表に入る所」の表。
/// Q-フィーバー-19 の答え a、オーナー 2027-01-01）。枚数と色は [`crate::tile_table::TileTable::of`] と同じ。効果は：
/// 赤 5 は効果 1 の 1 と（祝儀があって `chips.values.aka` が 1 以上なら）効果 2 の `chips.values.aka`、赤 7・虹 7 は効果 1 の
/// `dora.red_seven_han`・`rainbow_seven_han`（0 なら付けない）、抜く牌（`kita.mode` が `none` でない時の `kita.tiles` の種類の
/// 全部の色。`tiles.kokushi_only` の種類は除く）は効果 4（`tiles.dead` にあれば 5）の `kita.dora_per_kita`、虹 7 は `alice` があって `fall_start = rainbow_count` なら
/// 効果 3 の 1、白ポッチは `pocchi.auto_tsumo_after_riichi` なら効果 6。`tiles.set` がもうある卓は、その行をそのまま返す。
/// どこの動きも変えない（呼ぶのは段 3 の画面の初めの表 G6 と、対局中の牌の一覧 G3）
pub fn tile_set_rows_of(rules: &Rules) -> TileSetRowsOf {
    use crate::effect::Effect;
    let rows = if !rules.tiles.set.is_empty() {
        rules.tiles.set.clone()
    } else {
        let t = &rules.tiles;
        let table = crate::tile_table::TileTable::of(t);
        let alice_rainbow =
            rules.alice.enabled && rules.alice.fall_start == AliceFallStart::RainbowCount;
        let nuki: Vec<TileKind> = if rules.kita.mode == KitaMode::None {
            Vec::new()
        } else {
            rules.kita.tiles.iter().map(|k| k.kind()).collect()
        };
        let mut rows = Vec::new();
        for k in TileKind::all() {
            for v in Variant::ALL {
                let count = table.count(k, v);
                if count == 0 {
                    continue;
                }
                let num = k.suit().and(k.num());
                let mut effects: Vec<(u16, u32)> = Vec::new();
                let mut add = |e: Effect, n: u32| effects.push((e as u16, n));
                match (v, num) {
                    (Variant::Red, Some(5)) => {
                        add(Effect::Dora, 1);
                        if rules.chips.enabled && rules.chips.values.aka > 0 {
                            add(Effect::Chips, u32::from(rules.chips.values.aka));
                        }
                    }
                    (Variant::Red, Some(7)) if rules.dora.red_seven_han > 0 => {
                        add(Effect::Dora, u32::from(rules.dora.red_seven_han));
                    }
                    (Variant::Rainbow, Some(7)) => {
                        if rules.dora.rainbow_seven_han > 0 {
                            add(Effect::Dora, u32::from(rules.dora.rainbow_seven_han));
                        }
                        if alice_rainbow {
                            add(Effect::AliceFall, 1);
                        }
                    }
                    (Variant::Pocchi, _) if rules.pocchi.auto_tsumo_after_riichi => {
                        add(Effect::AutoTsumo, 0);
                    }
                    _ => {}
                }
                // フィーバーの 1m（tiles.kokushi_only）は効果 4・5 のどちらにも当たらない（§2.3。kokushi_only のキーで表す）
                if nuki.contains(&k) && !t.kokushi_only.iter().any(|x| x.kind() == k) {
                    let dead = t.dead.iter().any(|d| d.kind() == k);
                    let e = if dead {
                        Effect::NukiDead
                    } else {
                        Effect::NukiUsable
                    };
                    add(e, u32::from(rules.kita.dora_per_kita));
                }
                rows.push(TileSetRow {
                    tile: crate::tile::Tile::plain(k).to_string(),
                    color: TileColor::of_variant(v),
                    count,
                    effects,
                });
            }
        }
        rows
    };
    let mut r = rules.clone();
    r.tiles.set = rows.clone();
    // S1：今の牌のキーは何もない値（kokushi_only・seven_as_nine はフィーバーの決まりなのでそのまま）。
    // `tiles.manzu` は牌の設定の卓では読まないので替えない（天鳳三麻から作った行は 1m・9m のまま。人が 2m〜8m の行を足せる。
    // 萬子の欄が固定の卓でも、対戦の「使う」で萬子の値が変わらない。Q-フィーバー-27 の答え b、オーナー 2027-01-02）
    let plain = RedFives { m: 0, p: 0, s: 0 };
    r.tiles.red_fives = plain.clone();
    r.tiles.red_sevens = plain.clone();
    r.tiles.rainbow_sevens = plain;
    r.tiles.pocchi = 0;
    r.tiles.copies.clear();
    r.tiles.dead.clear();
    r.dora.red_seven_han = 0;
    r.dora.rainbow_seven_han = 0;
    // 白ポッチの自動ツモは行の効果 6 に入れた（T6 からは牌の設定の卓ではキーを読まず、S1 で何もない値を求める）。
    // `pocchi.win_tile` は牌の設定の卓の選び方と違うので、既定の値でなければそのまま残し、validate の理由に出す
    r.pocchi.auto_tsumo_after_riichi = false;
    let problems = match r.validate() {
        Ok(()) => Vec::new(),
        Err(RulesError::Invalid(v)) => v,
        Err(e) => vec![Violation {
            keys: vec!["tiles.set"],
            message: e.to_string(),
        }],
    };
    TileSetRowsOf {
        rows,
        rules: r,
        problems,
    }
}

/// カタログの項目のうち、空の時はルールの木（[`rules_to_table`]）の葉のキーに出さず、プリセットの文書でも書かなくてよいもの
/// （空の牌の設定。今の全部のプリセットと牌譜が変わらないように：D-147。カタログに足したのは Q-対戦-8 の答え 1a）
pub const OMITTED_WHEN_EMPTY: &[&str] = &["tiles.set"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RulesError {
    Parse(String),
    /// プリセット＋上書きで値が決まっていないキー
    Missing(Vec<String>),
    /// 定義にないキー
    Unknown(Vec<String>),
    /// 値どうしが合わない・範囲の外（`Rules::validate` と秒の確かめ）。言葉は [`Violation::message`]、関係の番号は [`Violation::id`]
    Invalid(Vec<Violation>),
}

/// `Rules::validate` の誤りの 1 つ（GAME_RULES_EDIT §11 の 2、2026-12-28）：今までの言葉と、関係に出てくるキーの組。
/// 対戦の直し方の表と、言葉ではなく番号で突き合わせるため
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Violation {
    /// 関係に出てくるカタログのキー（`catalog::CATALOG` の `key`）。人数で決まる関係は `table.num_players` を含む
    pub keys: Vec<&'static str>,
    /// 今までの言葉（`RulesError` の表示はこれを `; ` でつないだもの。前と 1 文字も変わらない）
    pub message: String,
}

impl Violation {
    /// 関係の番号：キーを名前の順に並べて `+` でつないだもの（例 `table.num_players+points.tsumo_payment`）。
    /// 同じキーの組の確かめ（3 人と 4 人の払いなど）は同じ番号
    pub fn id(&self) -> String {
        let mut k = self.keys.clone();
        k.sort_unstable();
        k.dedup();
        k.join("+")
    }

    /// 範囲・秒の確かめ（`catalog::range_errors`・`seconds_errors`）の言葉は、どれもカタログのキーと ` = ` で始まる。その 1 つのキー
    fn one_key(message: String) -> Self {
        let keys = catalog::CATALOG
            .iter()
            .find(|it| {
                message
                    .strip_prefix(it.key)
                    .is_some_and(|r| r.starts_with(" = "))
            })
            .map(|it| vec![it.key])
            .unwrap_or_default();
        Violation { keys, message }
    }
}

impl fmt::Display for Violation {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

/// validate の中で誤りを集める
struct Errs(Vec<Violation>);

impl Errs {
    fn push(&mut self, keys: &[&'static str], message: String) {
        self.0.push(Violation {
            keys: keys.to_vec(),
            message,
        });
    }

    fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

impl fmt::Display for RulesError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RulesError::Parse(e) => write!(f, "rules parse error: {e}"),
            RulesError::Missing(k) => write!(f, "rules keys not set: {}", k.join(", ")),
            RulesError::Unknown(k) => write!(f, "unknown rules keys: {}", k.join(", ")),
            RulesError::Invalid(e) => {
                let m: Vec<&str> = e.iter().map(|v| v.message.as_str()).collect();
                write!(f, "invalid rules: {}", m.join("; "))
            }
        }
    }
}

impl std::error::Error for RulesError {}

/// プリセットの TOML ファイル（`[meta]` ＋ルールの部分木）。
#[derive(Debug, Clone)]
pub struct PresetFile {
    pub meta: PresetMeta,
    /// `[meta]` を除いたルールの木
    pub body: toml::Table,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PresetMeta {
    pub id: String,
    pub name: String,
    /// 値はあるが、サービスの公式説明・オーナーの確認がまだのキー（本PJの仮の値）
    #[serde(default)]
    pub provisional: Vec<String>,
    /// テスト専用のファイルなら true（本番のプリセットとして使わない）
    #[serde(default)]
    pub test_only: bool,
}

impl PresetFile {
    pub fn parse(text: &str) -> Result<Self, RulesError> {
        let mut t: toml::Table = text
            .parse()
            .map_err(|e: toml::de::Error| RulesError::Parse(e.to_string()))?;
        let meta = t
            .remove("meta")
            .ok_or_else(|| RulesError::Parse("missing [meta]".into()))?;
        let meta: PresetMeta = meta
            .try_into()
            .map_err(|e: toml::de::Error| RulesError::Parse(format!("[meta]: {e}")))?;
        let unknown: Vec<String> = leaf_keys(&t)
            .into_iter()
            .filter(|k| !is_known_key(k))
            .collect();
        if !unknown.is_empty() {
            return Err(RulesError::Unknown(unknown));
        }
        Ok(Self { meta, body: t })
    }

    /// まだ値がないキー（カタログのキーのうち木にないもの）。
    pub fn missing_keys(&self) -> Vec<String> {
        missing_keys(&self.body)
    }

    /// 上書きを重ねてから `Rules` にする。上書きは後ろほど優先。
    pub fn resolve(&self, overrides: &[&toml::Table]) -> Result<Rules, RulesError> {
        let mut body = self.body.clone();
        for o in overrides {
            merge(&mut body, o);
        }
        rules_from_table(body)
    }

    /// 牌の集合と牌山の生成に要る部分だけを取り出す（他の項目が欠けていても使える）。
    pub fn wall_spec(&self) -> Result<crate::wall::WallSpec, RulesError> {
        let get = |k: &str| -> Result<toml::Value, RulesError> {
            lookup(&self.body, k)
                .cloned()
                .ok_or_else(|| RulesError::Missing(vec![k.to_string()]))
        };
        let num_players = get("table.num_players")?
            .try_into()
            .map_err(|e: toml::de::Error| RulesError::Parse(e.to_string()))?;
        let tiles: TileRules = get("tiles")?
            .try_into()
            .map_err(|e: toml::de::Error| RulesError::Parse(e.to_string()))?;
        let dora_indicator_slots = get("wall.dora_indicator_slots")?
            .try_into()
            .map_err(|e: toml::de::Error| RulesError::Parse(e.to_string()))?;
        // 段 F1-1b で足したキー（ないときは足す前の動作の値。ADDED_KEYS）
        let layout: WallLayout = match lookup(&self.body, "wall.layout") {
            Some(v) => v
                .clone()
                .try_into()
                .map_err(|e: toml::de::Error| RulesError::Parse(e.to_string()))?,
            None => WallLayout::default(),
        };
        let rinshan_tiles: u8 = match lookup(&self.body, "wall.rinshan_tiles") {
            Some(v) => v
                .clone()
                .try_into()
                .map_err(|e: toml::de::Error| RulesError::Parse(e.to_string()))?,
            None => 0,
        };
        Ok(crate::wall::WallSpec {
            num_players,
            tiles,
            dora_indicator_slots,
            layout,
            rinshan_tiles,
        })
    }
}

/// TOML の木（全項目）から `Rules` を作る。
pub fn rules_from_table(body: toml::Table) -> Result<Rules, RulesError> {
    let unknown: Vec<String> = leaf_keys(&body)
        .into_iter()
        .filter(|k| !is_known_key(k))
        .collect();
    if !unknown.is_empty() {
        return Err(RulesError::Unknown(unknown));
    }
    let missing = missing_keys(&body);
    if !missing.is_empty() {
        return Err(RulesError::Missing(missing));
    }
    // 0.1 秒の倍数でない値は `Rules` の型では持てないので、変える前の木で確かめる
    let errs = catalog::seconds_errors(&body);
    if !errs.is_empty() {
        return Err(RulesError::Invalid(
            errs.into_iter().map(Violation::one_key).collect(),
        ));
    }
    let rules: Rules = toml::Value::Table(body)
        .try_into()
        .map_err(|e: toml::de::Error| RulesError::Parse(e.to_string()))?;
    rules.validate()?;
    Ok(rules)
}

/// `Rules` を TOML の木にする（キーはプリセットと同じ）。
pub fn rules_to_table(rules: &Rules) -> toml::Table {
    let mut t: toml::Table = toml::Value::try_from(rules)
        .expect("Rules serializes")
        .try_into()
        .expect("Rules is a table");
    // 空の牌の設定（段 2 の T4。今の全部のプリセット）は葉のキーに出さない（空の表 `tiles.copies` と同じ扱い）
    if let Some(tiles) = t.get_mut("tiles").and_then(toml::Value::as_table_mut)
        && tiles
            .get("set")
            .and_then(toml::Value::as_array)
            .is_some_and(|a| a.is_empty())
    {
        tiles.remove("set");
    }
    t
}

fn is_known_key(k: &str) -> bool {
    catalog::item(k).is_some()
}

fn missing_keys(body: &toml::Table) -> Vec<String> {
    let have: BTreeSet<String> = leaf_keys(body).into_iter().collect();
    required_keys()
        .filter(|k| !have.contains(*k) && !OMITTED_WHEN_EMPTY.contains(k))
        .map(|k| k.to_string())
        .collect()
}

/// 木の葉のキーを `a.b.c` 形式で列挙する（配列は葉として扱う）。
pub fn leaf_keys(t: &toml::Table) -> Vec<String> {
    fn walk(prefix: &str, t: &toml::Table, out: &mut Vec<String>) {
        for (k, v) in t {
            let key = if prefix.is_empty() {
                k.clone()
            } else {
                format!("{prefix}.{k}")
            };
            match v {
                toml::Value::Table(sub) => walk(&key, sub, out),
                _ => out.push(key),
            }
        }
    }
    let mut out = Vec::new();
    walk("", t, &mut out);
    out
}

pub fn lookup<'a>(t: &'a toml::Table, key: &str) -> Option<&'a toml::Value> {
    let mut parts = key.split('.');
    let mut cur = t.get(parts.next()?)?;
    for p in parts {
        cur = cur.as_table()?.get(p)?;
    }
    Some(cur)
}

/// `key`（`a.b.c`）に値を入れる（途中の表がなければ作る）。
pub fn set_key(t: &mut toml::Table, key: &str, v: toml::Value) {
    let mut parts: Vec<&str> = key.split('.').collect();
    let last = parts.pop().expect("non-empty key");
    let mut cur = t;
    for p in parts {
        cur = cur
            .entry(p)
            .or_insert_with(|| toml::Value::Table(toml::Table::new()))
            .as_table_mut()
            .expect("intermediate key is a table");
    }
    cur.insert(last.to_string(), v);
}

pub fn merge(base: &mut toml::Table, over: &toml::Table) {
    for (k, v) in over {
        match (base.get_mut(k), v) {
            (Some(toml::Value::Table(b)), toml::Value::Table(o)) => merge(b, o),
            _ => {
                base.insert(k.clone(), v.clone());
            }
        }
    }
}

/// テストで使うプリセット（リポジトリに含まれるファイル）。
pub mod presets {
    use super::*;

    pub const TENHOU_SANMA: &str = include_str!("../../../rules/tenhou-sanma.toml");
    pub const MJSOUL_SANMA: &str = include_str!("../../../rules/mjsoul-sanma.toml");
    /// 直す前（2026-12）の天鳳三麻・雀魂三麻の値の凍結（SANMA_RULES_FIX_PLAN §2）。古いモデルを同じ条件で確かめるとき・
    /// 古い牌譜を読み直すときだけに使う。D-147 の A テストはこちらで守る
    pub const TENHOU_SANMA_V1: &str = include_str!("../../../rules/tenhou-sanma-v1.toml");
    pub const MJSOUL_SANMA_V1: &str = include_str!("../../../rules/mjsoul-sanma-v1.toml");
    /// フィーバー三麻（1 局戦。段 F1-4 の終わりに置いた、D-162）
    pub const FEVER_SANMA: &str = include_str!("../../../rules/fever-sanma.toml");
    /// 天鳳四麻相当（段位戦 4 人打ち・東南戦。値はオーナーの答え〔2026-12-26、YONMA_PLAN §6.1〕で、仮の値はない）
    pub const TENHOU_YONMA: &str = include_str!("../../../rules/tenhou-yonma.toml");
    /// 天鳳四麻の値の凍結（2026-12-28、GAME_RULES_EDIT §11 の 3）。対戦の詳細設定の `base` に使う版の名前。
    /// `tenhou-yonma` を直しても、こちらは直さない（`tenhou-sanma-v1` と同じ扱い）
    pub const TENHOU_YONMA_V1: &str = include_str!("../../../rules/tenhou-yonma-v1.toml");
    /// テスト専用の四麻（majiang-core との差分テストに合わせた値）
    pub const TEST_YONMA: &str = include_str!("../../../fixtures/rules/test-yonma.toml");

    pub fn tenhou_sanma() -> Rules {
        PresetFile::parse(TENHOU_SANMA)
            .and_then(|p| p.resolve(&[]))
            .expect("rules/tenhou-sanma.toml is complete")
    }

    pub fn mjsoul_sanma() -> Rules {
        PresetFile::parse(MJSOUL_SANMA)
            .and_then(|p| p.resolve(&[]))
            .expect("rules/mjsoul-sanma.toml is complete")
    }

    pub fn tenhou_sanma_v1() -> Rules {
        PresetFile::parse(TENHOU_SANMA_V1)
            .and_then(|p| p.resolve(&[]))
            .expect("rules/tenhou-sanma-v1.toml is complete")
    }

    pub fn mjsoul_sanma_v1() -> Rules {
        PresetFile::parse(MJSOUL_SANMA_V1)
            .and_then(|p| p.resolve(&[]))
            .expect("rules/mjsoul-sanma-v1.toml is complete")
    }

    /// 名前（`meta.id`）からプリセットを引く。テスト専用の四麻（`test-yonma`）も含む
    pub fn by_name(name: &str) -> Option<Rules> {
        Some(match name {
            "tenhou-sanma" => tenhou_sanma(),
            "mjsoul-sanma" => mjsoul_sanma(),
            "tenhou-sanma-v1" => tenhou_sanma_v1(),
            "mjsoul-sanma-v1" => mjsoul_sanma_v1(),
            "fever-sanma" => fever_sanma(),
            "tenhou-yonma" => tenhou_yonma(),
            "tenhou-yonma-v1" => tenhou_yonma_v1(),
            "test-yonma" => test_yonma(),
            _ => return None,
        })
    }

    pub fn fever_sanma() -> Rules {
        PresetFile::parse(FEVER_SANMA)
            .and_then(|p| p.resolve(&[]))
            .expect("rules/fever-sanma.toml is complete")
    }

    pub fn tenhou_yonma() -> Rules {
        PresetFile::parse(TENHOU_YONMA)
            .and_then(|p| p.resolve(&[]))
            .expect("rules/tenhou-yonma.toml is complete")
    }

    pub fn tenhou_yonma_v1() -> Rules {
        PresetFile::parse(TENHOU_YONMA_V1)
            .and_then(|p| p.resolve(&[]))
            .expect("rules/tenhou-yonma-v1.toml is complete")
    }

    pub fn test_yonma() -> Rules {
        PresetFile::parse(TEST_YONMA)
            .and_then(|p| p.resolve(&[]))
            .expect("fixtures/rules/test-yonma.toml is complete")
    }

    /// `base` の一部のキーを TOML の断片で上書きしたルール（テスト用）。
    pub fn with(base: &Rules, overrides: &str) -> Rules {
        let mut t = rules_to_table(base);
        let o: toml::Table = overrides.parse().expect("override TOML");
        merge(&mut t, &o);
        rules_from_table(t).expect("valid override")
    }
}

#[cfg(test)]
mod tests {
    use super::presets::*;
    use super::*;

    #[test]
    fn too_few_tiles_for_a_game_are_refused() {
        // 段 2 の T2（CUSTOM_TILES_PLAN §2.4 の 1、Q4）：合計 ≥ 13 × 人数 ＋ 王牌 ＋ 人数。どのプリセットも、ちょうどの線より多い
        for text in [
            TENHOU_SANMA,
            MJSOUL_SANMA,
            TENHOU_SANMA_V1,
            MJSOUL_SANMA_V1,
            FEVER_SANMA,
            TENHOU_YONMA,
            TENHOU_YONMA_V1,
            TEST_YONMA,
        ] {
            let file = PresetFile::parse(text).unwrap();
            let id = file.meta.id.clone();
            let r = file.resolve(&[]).unwrap();
            let need = min_tiles(r.table.num_players, &r.wall).unwrap();
            let have: u32 = crate::wall::kind_copies(&r.tiles)
                .iter()
                .map(|&x| u32::from(x))
                .sum();
            assert!(have >= need, "{}: {have} < {need}", id);
            // 王牌をちょうど線の上・下に動かす（dead_wall_constant は wall.dead_wall、fixed_rinshan は wall.rinshan_tiles）
            for (extra, ok) in [(0u32, true), (1, false)] {
                let mut c = r.clone();
                let room = have - need + extra;
                match c.wall.layout {
                    WallLayout::DeadWallConstant => c.wall.dead_wall += u8::try_from(room).unwrap(),
                    WallLayout::FixedRinshan => {
                        c.wall.rinshan_tiles += u8::try_from(room).unwrap();
                        c.wall.rinshan_max = c.wall.rinshan_max.min(c.wall.rinshan_tiles);
                    }
                }
                let few = |e: &RulesError| match e {
                    RulesError::Invalid(v) => v
                        .iter()
                        .any(|x| x.message.starts_with("too few tiles for a game")),
                    _ => false,
                };
                match (c.validate(), ok) {
                    (Ok(()), true) => {}
                    (Err(e), true) => assert!(!few(&e), "{}: {e:?}", id),
                    (Err(e), false) => assert!(few(&e), "{}: {e:?}", id),
                    (Ok(()), false) => panic!("{}: one tile short must be refused", id),
                }
            }
        }
    }

    #[test]
    fn presets_are_complete_and_valid() {
        for text in [
            TENHOU_SANMA,
            MJSOUL_SANMA,
            TENHOU_SANMA_V1,
            MJSOUL_SANMA_V1,
            FEVER_SANMA,
            TENHOU_YONMA,
            TENHOU_YONMA_V1,
            TEST_YONMA,
        ] {
            let p = PresetFile::parse(text).unwrap();
            assert_eq!(
                p.missing_keys(),
                Vec::<String>::new(),
                "preset {}",
                p.meta.id
            );
            p.resolve(&[]).unwrap();
            for k in &p.meta.provisional {
                assert!(
                    catalog::item(k).is_some(),
                    "{}: unknown provisional {k}",
                    p.meta.id
                );
            }
        }
    }

    #[test]
    fn tenhou_preset_has_no_provisional_values() {
        // D-026：オーナーの回答で天鳳三麻の値はすべて決まった
        let p = PresetFile::parse(TENHOU_SANMA).unwrap();
        assert!(p.meta.provisional.is_empty());
        let r = tenhou_sanma();
        assert_eq!(r.table.num_players, 3);
        assert_eq!(r.wall.rinshan_max, 8);
        assert_eq!(r.wall.reserve(), 4);
        assert_eq!(r.tiles.manzu, Manzu::TerminalsOnly);
    }

    /// 凍結の写し（GAME_RULES_EDIT §11 の 3）：値が全部 `tenhou-yonma` と同じで、違うのは `[meta]` の id・name だけ
    /// （`tenhou-yonma` の値を直す時は、`tenhou-yonma-v1.toml` は直さずに、このテストを違うキーの一覧に書き替える）
    #[test]
    fn tenhou_yonma_v1_is_a_frozen_copy() {
        let v1 = PresetFile::parse(TENHOU_YONMA_V1).unwrap();
        let now = PresetFile::parse(TENHOU_YONMA).unwrap();
        assert_eq!(v1.meta.id, "tenhou-yonma-v1");
        assert!(v1.meta.provisional.is_empty());
        // 書いた木が同じ（既定値で埋めた所もない）
        assert_eq!(v1.body, now.body);
        assert_eq!(v1.missing_keys(), Vec::<String>::new());
        let r = tenhou_yonma_v1();
        assert_eq!(r, tenhou_yonma());
        assert_eq!(r, by_name("tenhou-yonma-v1").unwrap());
        // 全部の項目の値が同じ（カタログのキーごと）
        let (a, b) = (rules_to_table(&r), rules_to_table(&tenhou_yonma()));
        for it in catalog::CATALOG {
            assert_eq!(lookup(&a, it.key), lookup(&b, it.key), "{}", it.key);
        }
    }

    #[test]
    fn tenhou_yonma_preset_is_four_players_with_no_provisional_values() {
        // YONMA_PLAN §3・§6.1：Q-Y1〜Q-Y4 はオーナーが答えた（2026-12-26）。仮の値はない
        let p = PresetFile::parse(TENHOU_YONMA).unwrap();
        assert_eq!(p.meta.id, "tenhou-yonma");
        assert!(p.meta.provisional.is_empty());
        let r = tenhou_yonma();
        assert_eq!(r, by_name("tenhou-yonma").unwrap());
        assert_eq!(r.table.num_players, 4);
        assert_eq!(r.table.length, GameLength::Hanchan);
        assert_eq!(r.table.extension_threshold, 30000);
        assert_eq!((r.points.starting, r.points.returning), (25000, 30000));
        assert_eq!(r.points.uma, vec![20000, 10000, -10000, -20000]);
        assert_eq!(r.points.tsumo_payment, TsumoPayment::Standard);
        assert_eq!(r.tiles.manzu, Manzu::All);
        assert!(r.calls.chi);
        assert!(!r.calls.daiminkan_rinshan_pao);
        assert_eq!(r.kita.mode, KitaMode::None);
        assert_eq!(r.wall.rinshan_max, 4);
        assert_eq!(r.wall.reserve(), 4);
        assert!(r.draws.all_riichi && r.draws.same_wind_discards && r.draws.all_ron);
        assert!(!r.chips.enabled);
    }

    #[test]
    fn serialized_keys_equal_catalog_keys() {
        // 構造体の葉のキー ＝ カタログのキー
        // 空の牌の設定（今の全部のプリセット）は葉に出ない（OMITTED_WHEN_EMPTY）
        for r in [tenhou_sanma(), mjsoul_sanma(), tenhou_yonma(), test_yonma()] {
            let got: BTreeSet<String> = leaf_keys(&rules_to_table(&r)).into_iter().collect();
            let want: BTreeSet<String> = required_keys()
                .filter(|k| !OMITTED_WHEN_EMPTY.contains(k))
                .map(String::from)
                .collect();
            assert_eq!(got, want);
        }
        // 空でなければ葉に出る（カタログのキー全部）
        let mut r = tenhou_sanma();
        r.tiles.set = vec![TileSetRow {
            tile: "1m".into(),
            color: TileColor::Plain,
            count: 4,
            effects: vec![],
        }];
        let got: BTreeSet<String> = leaf_keys(&rules_to_table(&r)).into_iter().collect();
        assert_eq!(
            got,
            required_keys().map(String::from).collect::<BTreeSet<_>>()
        );
    }

    #[test]
    fn rejects_unknown_keys() {
        let text = "[meta]\nid='x'\nname='x'\n[table]\nnum_playres=3\n";
        assert_eq!(
            PresetFile::parse(text).unwrap_err(),
            RulesError::Unknown(vec!["table.num_playres".into()])
        );
    }

    #[test]
    fn missing_key_is_reported_and_override_fills_it() {
        let mut preset = PresetFile::parse(TENHOU_SANMA).unwrap();
        preset
            .body
            .get_mut("points")
            .unwrap()
            .as_table_mut()
            .unwrap()
            .remove("honba_ron");
        assert_eq!(
            preset.resolve(&[]).unwrap_err(),
            RulesError::Missing(vec!["points.honba_ron".into()])
        );
        let over: toml::Table = "[points]\nhonba_ron = 300\n".parse().unwrap();
        assert_eq!(preset.resolve(&[&over]).unwrap().points.honba_ron, 300);
    }

    #[test]
    fn validate_rejects_inconsistent_values() {
        let base = tenhou_sanma();
        let bad = |o: &str| {
            let mut t = rules_to_table(&base);
            merge(&mut t, &o.parse().unwrap());
            rules_from_table(t).unwrap_err()
        };
        for o in [
            "[points]\ntsumo_payment = 'standard'",
            "[points]\numa = [10, 0]",
            "[points]\numa = [10, 0, 0]",
            "[points]\nnoten_penalty_total = 1001",
            "[tiles]\nred_fives = { m = 1, p = 1, s = 1 }",
            "[wall]\ndead_wall = 9",
            "[calls]\nmax_ron = 3",
            "[table]\nnum_players = 5",
        ] {
            assert!(matches!(bad(o), RulesError::Invalid(_)), "{o}");
        }
    }

    /// 関係の番号（GAME_RULES_EDIT §11 の 2）：言葉は前と同じ、どの誤りにもカタログのキーの組が付く
    #[test]
    fn violations_carry_catalog_keys_and_keep_the_words() {
        let try_ = |base: &Rules, o: &str| {
            let mut t = rules_to_table(base);
            merge(&mut t, &o.parse().unwrap());
            rules_from_table(t)
        };
        let invalid = |base: &Rules, o: &str| match try_(base, o) {
            Err(RulesError::Invalid(e)) => e,
            r => panic!("{o}: {r:?}"),
        };
        let sanma = tenhou_sanma();
        let yonma = tenhou_yonma();
        // 言葉（表示）は前と 1 文字も同じ
        let e = invalid(&sanma, "[points]\numa = [10, 0]");
        assert_eq!(
            RulesError::Invalid(e.clone()).to_string(),
            "invalid rules: points.uma must have 3 entries; points.uma must sum to 0"
        );
        assert_eq!(
            e.iter().map(Violation::id).collect::<Vec<_>>(),
            ["points.uma+table.num_players", "points.uma"]
        );
        // 3 人の standard と 4 人の standard 以外は、同じ関係の番号
        let s3 = invalid(&sanma, "[points]\ntsumo_payment = 'standard'");
        let s4 = invalid(&yonma, "[points]\ntsumo_payment = 'loss'");
        assert_eq!(
            s3[0].message,
            "points.tsumo_payment = standard is only for 4 players"
        );
        assert_eq!(s3[0].id(), "points.tsumo_payment+table.num_players");
        assert_eq!(s4[0].id(), s3[0].id());
        // 範囲の外は、そのキー 1 つ
        let r = invalid(&sanma, "[calls]\nmax_ron = 0");
        assert!(
            r.iter()
                .any(|v| v.id() == "calls.max_ron" && v.message.contains("out of range")),
            "{r:?}"
        );
        // いろいろな誤りで、どの誤りにもキーがあり、どのキーもカタログにある
        let fixed = "[dora]\nkan_dora_on_kita = false\n[wall]\nlayout = 'fixed_rinshan'\nrinshan_max = 12\n";
        let cases: Vec<(&Rules, String)> = [
            (&sanma, "[points]\ntsumo_payment = 'standard'"),
            (&yonma, "[points]\ntsumo_payment = 'split'"),
            (&yonma, "[tiles]\nmanzu = 'terminals_only'"),
            (&sanma, "[points]\nnoten_penalty_total = 1001"),
            (&sanma, "[tiles]\nred_fives = { m = 1, p = 5, s = 1 }"),
            (&sanma, "[tiles]\nred_sevens = { m = 0, p = 3, s = 0 }\nrainbow_sevens = { m = 0, p = 2, s = 0 }"),
            (&sanma, "[tiles]\npocchi = 5"),
            (&sanma, "[tiles]\ndead = ['Fm']"),
            (&sanma, "[alice]\nenabled = true"),
            (&sanma, "[fever]\ndouble_both = true"),
            (&sanma, "[pocchi]\nauto_tsumo_after_riichi = true"),
            (&sanma, "[kita]\ntiles = ['N', 'N']"),
            (&sanma, "[kita]\ntiles = []"),
            (&sanma, "[wall]\ndead_wall = 9"),
            (&sanma, "[wall]\nrinshan_tiles = 12"),
            (&sanma, "[calls]\nmax_ron = 3"),
            (&sanma, "[time]\nenabled = true"),
            (&sanma, "[time]\nper_action = 3.05"),
        ]
        .into_iter()
        .map(|(b, o)| (b, o.to_string()))
        .chain([(&sanma, format!("{fixed}rinshan_tiles = 8"))])
        .collect();
        for (base, o) in &cases {
            let e = invalid(base, o);
            assert!(!e.is_empty(), "{o}");
            for v in &e {
                assert!(!v.keys.is_empty(), "{o}: {v:?}");
                for k in &v.keys {
                    assert!(catalog::item(k).is_some(), "{o}: {k} はカタログにない");
                }
            }
        }
        // 種類ごとの枚数の上書き（TOML の木では書けないので `Rules` で）
        let mut c = sanma.clone();
        c.tiles.copies.insert("1p".into(), 3);
        c.tiles.copies.insert("xx".into(), 5);
        let Err(RulesError::Invalid(e)) = c.validate() else {
            panic!("copies")
        };
        assert!(e.len() >= 3, "{e:?}");
        assert!(e.iter().all(|v| v.id() == "tiles.copies"), "{e:?}");
        // 人数の関係：R3 は残る（3 人の standard・4 人の standard 以外。上で確かめた番号）。R4・R15 は外した（オーナー 2026-12-28）
        assert!(
            try_(
                &yonma,
                "[tiles]\nmanzu = 'terminals_only'\nred_fives = { m = 0, p = 1, s = 1 }"
            )
            .is_ok()
        );
        assert!(try_(&yonma, "[kita]\nmode = 'nukidora'").is_ok());
        // 4 人の terminals_only でも、5m のない山に赤 5m は書けない（R5 は人数によらない）
        assert!(
            invalid(&yonma, "[tiles]\nmanzu = 'terminals_only'")
                .iter()
                .any(|v| v.id() == "tiles.manzu+tiles.red_fives.m")
        );
    }

    fn with_time(o: &str) -> Result<Rules, RulesError> {
        let over: toml::Table = format!("[time]\n{o}").parse().unwrap();
        PresetFile::parse(TENHOU_SANMA).unwrap().resolve(&[&over])
    }

    /// 持ち時間（D-168）：小数でも整数でも書け、中では 0.1 秒を 1 とする整数
    #[test]
    fn time_keys_parse_decimals_and_integers() {
        let r = with_time("enabled = true\nper_action = 3.0\nreserve = 20").unwrap();
        assert!(r.time.enabled);
        assert_eq!(r.time.per_action, DeciSeconds(30));
        assert_eq!(r.time.reserve, DeciSeconds(200));
        assert_eq!(
            with_time("enabled = true\nper_action = 3\nreserve = 20.0").unwrap(),
            r
        );
        assert_eq!(
            with_time("per_action = 2.5").unwrap().time.per_action,
            DeciSeconds(25)
        );
        // 範囲の 0.1 刻みの値は全部、読んで書いて読み戻しても同じ
        for t in 0..=6000 {
            let text = DeciSeconds(t).to_string();
            let x: f64 = text.parse().unwrap();
            assert_eq!(DeciSeconds::from_secs(x), Some(DeciSeconds(t)), "{text}");
            assert_eq!(DeciSeconds(t).as_secs(), x);
        }
        // TOML の木にして戻しても同じ
        assert_eq!(rules_from_table(rules_to_table(&r)).unwrap(), r);
        // プリセットは持ち時間なし
        for r in [tenhou_sanma(), mjsoul_sanma(), tenhou_yonma(), test_yonma()] {
            assert_eq!(r.time, TimeRules::default());
            assert!(!r.time.enabled);
        }
    }

    #[test]
    fn time_validation_rejects_bad_values() {
        for (o, key) in [
            ("per_action = 3.05", "time.per_action"),
            ("per_action = 0.01", "time.per_action"),
            ("per_action = -1.0", "time.per_action"),
            ("per_action = -1", "time.per_action"),
            ("per_action = nan", "time.per_action"),
            ("per_action = inf", "time.per_action"),
            ("per_action = 600.1", "time.per_action"),
            ("reserve = 20.25", "time.reserve"),
            ("reserve = -0.1", "time.reserve"),
            ("reserve = 3601", "time.reserve"),
            // 持ち時間ありなのに、使える時間がない
            ("enabled = true", "time.per_action"),
        ] {
            match with_time(o).unwrap_err() {
                RulesError::Invalid(e) => {
                    assert!(e.iter().any(|v| v.keys.contains(&key)), "{o}: {e:?}")
                }
                e => panic!("{o}: {e:?}"),
            }
        }
        // どちらか片方だけの持ち時間は書ける
        with_time("enabled = true\nper_action = 5").unwrap();
        with_time("enabled = true\nreserve = 300").unwrap();
    }

    /// 段 F1-1b：`wall.layout` と嶺上牌の別の列のキーの組み合わせ
    #[test]
    fn kita_tiles_validation() {
        // 段 F1-1c（D-171）
        let try_ = |o: &str| {
            let mut t = rules_to_table(&tenhou_sanma());
            merge(&mut t, &o.parse().unwrap());
            rules_from_table(t)
        };
        let fi_ba = "[tiles]\nmanzu = 'ones_sevens_fi_ba'\nred_fives = { m = 0, p = 1, s = 1 }\n";
        let r = try_(&format!("{fi_ba}[kita]\ntiles = ['1m', 'Fm', 'Bm']")).unwrap();
        let on: Vec<String> = TileKind::all()
            .filter(|&k| r.kita.is_nuki_tile(k))
            .map(|k| crate::tile::Tile::nuki(k).to_string())
            .collect();
        assert_eq!(on, ["1m", "Fm", "Bm"]);
        assert!(try_("[kita]\ntiles = ['1m', 'N']").is_ok());
        // 北抜きなしなら使わないので、空でもよい
        assert!(try_("[kita]\nmode = 'none'\ntiles = []").is_ok());
        for o in [
            "[kita]\ntiles = []",
            "[kita]\ntiles = ['N', 'N']",
            // フィ萬・バ萬のない山では、`Fm`・`Bm` は抜きドラにできない
            "[kita]\ntiles = ['Fm']",
            "[tiles]\nmanzu = 'all'\n[kita]\ntiles = ['Bm']",
        ] {
            assert!(
                matches!(try_(o).unwrap_err(), RulesError::Invalid(_)),
                "{o}"
            );
        }
        // 行動の番号を決めていない牌は書けない（D-171 の 1）
        assert!(try_("[kita]\ntiles = ['9m']").is_err());
    }

    #[test]
    fn fixed_rinshan_validation() {
        let base = tenhou_sanma();
        let try_ = |o: &str| {
            let mut t = rules_to_table(&base);
            merge(&mut t, &o.parse().unwrap());
            rules_from_table(t)
        };
        let fixed = "[dora]
kan_dora_on_kita = false
[wall]
layout = 'fixed_rinshan'
rinshan_max = 12
";
        let ok = try_(&format!("{fixed}rinshan_tiles = 12")).unwrap();
        assert_eq!(ok.wall.layout, WallLayout::FixedRinshan);
        assert_eq!(ok.wall.reserve(), 0);
        for o in [
            // 今の形で嶺上牌の別の列を持つ
            "[wall]
rinshan_tiles = 12"
                .to_string(),
            // fixed_rinshan で嶺上牌が 0、回数の上限が枚数より多い
            format!("{fixed}rinshan_tiles = 0"),
            format!("{fixed}rinshan_tiles = 8"),
        ] {
            assert!(
                matches!(try_(&o).unwrap_err(), RulesError::Invalid(_)),
                "{o}"
            );
        }
        // 北抜きのカンドラ（kan_dora_on_kita = true）と組み合わせられる（D-166：列は槓のときに外すので、めくる時機だけが天鳳と同じ）
        let on_kita = try_(
            "[wall]
layout = 'fixed_rinshan'
rinshan_max = 12
rinshan_tiles = 12",
        )
        .unwrap();
        assert!(on_kita.dora.kan_dora_on_kita);
        // 今の形の reserve は変わらない
        assert_eq!(base.wall.reserve(), 4);
    }
}
