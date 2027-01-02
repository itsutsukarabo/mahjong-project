//! ルールカタログ：全項目のキー・型・取りうる値・意味・既定値・関連項目（D-025）。
//!
//! `docs/spec/RULES_CATALOG.md` はここから生成する（`cargo run -p rules-catalog -- gen`）。
//! 列挙型の値と意味は [`crate::rules`] の `rule_enum!` の定義をそのまま参照するので、
//! 値を足すと自動でカタログ・テスト対応表の検査（`fixtures/rules/coverage.toml`）に現れる。
//!
//! 既定値はメインのプリセット（天鳳三麻相当、D-011）の値。`defaults_equal_main_preset` で一致を確かめる。

use crate::rules::*;

#[derive(Debug, Clone, Copy)]
pub enum Kind {
    /// 真偽値。`on` / `off` はそれぞれの意味
    Bool { on: &'static str, off: &'static str },
    /// 整数
    Int {
        min: i64,
        max: i64,
        unit: &'static str,
    },
    /// 0.1 秒刻みの秒数（[`DeciSeconds`]）。`max` は 0.1 秒を 1 とする整数
    Seconds { max: u32 },
    /// 整数の配列（長さは人数）
    IntPerRank {
        min: i64,
        max: i64,
        unit: &'static str,
    },
    /// 列挙値（表記, 意味）
    Enum(&'static [(&'static str, &'static str)]),
    /// 列挙値の集合（配列）
    EnumSet(&'static [(&'static str, &'static str)]),
    /// 牌の行の列（`tiles.set` の「牌・色・枚数・効果」の行、CUSTOM_TILES_PLAN §2.3）。範囲（1 種類 8 枚・合計 200 枚・効果の数・
    /// 付けられる色）はカタログに書かず、エンジン（[`crate::rules::Rules::validate`] と効果の番号表 [`crate::effect::EFFECTS`]）だけが持つ
    /// （Q-対戦-8 の答え 1a、オーナー 2026-12-31）
    TileRows,
}

impl Kind {
    pub fn type_name(&self) -> &'static str {
        match self {
            Kind::Bool { .. } => "真偽値",
            Kind::Int { .. } => "整数",
            Kind::Seconds { .. } => "小数（0.1 刻み）",
            Kind::IntPerRank { .. } => "整数の配列（人数分）",
            Kind::Enum(_) => "列挙",
            Kind::EnumSet(_) => "列挙の集合",
            Kind::TileRows => "牌の行の列",
        }
    }

    /// テスト対応表で、それぞれにテストが要る「値」。数値は `*`（少なくとも1つ）。
    pub fn coverage_values(&self) -> Vec<&'static str> {
        match self {
            Kind::Bool { .. } => vec!["true", "false"],
            Kind::Int { .. } | Kind::IntPerRank { .. } | Kind::Seconds { .. } => vec!["*"],
            Kind::Enum(v) | Kind::EnumSet(v) => v.iter().map(|(s, _)| *s).collect(),
            // 空（今の卓）と、空でない表（Q-対戦-8 の 1a）
            Kind::TileRows => vec!["[]", "*"],
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Item {
    pub key: &'static str,
    /// 平易な名前
    pub title: &'static str,
    pub kind: Kind,
    /// 説明（麻雀の用語で）
    pub desc: &'static str,
    /// 既定値（TOML の表記）
    pub default: &'static str,
    pub related: &'static [&'static str],
    /// 打ち方に効くか（観測のルール設定に入れるか。D-042）。全項目に必須
    pub play: bool,
}

pub struct Section {
    pub prefix: &'static str,
    pub title: &'static str,
}

pub const SECTIONS: &[Section] = &[
    Section {
        prefix: "table",
        title: "A. 対局の形（`table`）",
    },
    Section {
        prefix: "points",
        title: "B. 点数（`points`）",
    },
    Section {
        prefix: "tiles",
        title: "C. 牌（`tiles`）",
    },
    Section {
        prefix: "wall",
        title: "C'. 王牌（`wall`）",
    },
    Section {
        prefix: "calls",
        title: "E. 鳴き・和了（`calls`）",
    },
    Section {
        prefix: "riichi",
        title: "E'. 立直（`riichi`）",
    },
    Section {
        prefix: "dora",
        title: "E''. ドラ・一発（`dora`）",
    },
    Section {
        prefix: "kita",
        title: "D. 北（`kita`）",
    },
    Section {
        prefix: "draws",
        title: "F. 流局（`draws`）",
    },
    Section {
        prefix: "yaku",
        title: "G'. 役（`yaku`、段 F1-2）",
    },
    Section {
        prefix: "yakuman",
        title: "G. 役満（`yakuman`）",
    },
    Section {
        prefix: "chips",
        title: "H. 祝儀（`chips`、D-013）",
    },
    Section {
        prefix: "rake",
        title: "H'. レーキ（`rake`、段 F1-2）",
    },
    Section {
        prefix: "alice",
        title: "H''. アリス／チューリップ（`alice`、段 F1-3）",
    },
    Section {
        prefix: "fever",
        title: "H'''. フィーバー（`fever`、段 F1-4）",
    },
    Section {
        prefix: "pocchi",
        title: "H''''. 白ポッチ（`pocchi`、段 F1-4）",
    },
    Section {
        prefix: "log_visibility",
        title: "I. 牌譜の公開範囲（`log_visibility`）",
    },
    Section {
        prefix: "time",
        title: "J. 持ち時間（`time`、D-168）",
    },
    Section {
        prefix: "speed",
        title: "K. スピードアップモード（`speed`、2027-01-02）",
    },
];

const fn b(on: &'static str, off: &'static str) -> Kind {
    Kind::Bool { on, off }
}

const fn int(min: i64, max: i64, unit: &'static str) -> Kind {
    Kind::Int { min, max, unit }
}

/// 全項目（`Rules` を TOML にしたときの葉のキーの集合と同じ。テストで確かめる）。並びは構造体の定義の順。
pub const CATALOG: &[Item] = &[
    // ---- A. table
    Item {
        key: "table.num_players",
        title: "人数",
        kind: int(3, 4, "人"),
        desc: "三麻は3、四麻は4。席0が起家",
        default: "3",
        related: &[
            "tiles.manzu",
            "kita.mode",
            "points.tsumo_payment",
            "points.uma",
        ],
        play: true,
    },
    Item {
        key: "table.length",
        title: "対局の長さ",
        kind: Kind::Enum(GameLength::VALUES),
        desc: "規定の局数。1局戦の飛びは `table.tobi_single_kyoku` で決める（D-012）",
        default: "\"hanchan\"",
        related: &["table.extension", "table.tobi_single_kyoku"],
        play: true,
    },
    Item {
        key: "table.extension",
        title: "延長戦（南入・西入）",
        kind: Kind::Enum(Extension::VALUES),
        desc: "規定の局数が終わったときに終了点数（`table.extension_threshold`）以上の人がいない場合の扱い。1局戦では使わない",
        default: "\"sudden_death\"",
        related: &[
            "table.extension_threshold",
            "table.extension_threshold_counts_kyotaku",
            "table.extension_last_wind",
        ],
        play: true,
    },
    Item {
        key: "table.extension_threshold",
        title: "終了点数（延長戦に入る・抜ける点数）",
        kind: int(0, 1_000_000, "点"),
        desc: "規定の局数が終わったとき、この点数以上の人がいなければ延長戦に入る。延長戦ではこの点数以上の人が出た局の終わりで終了。和了止め・聴牌止めの「終了の条件」にも使う",
        default: "40000",
        related: &[
            "table.extension",
            "table.extension_threshold_counts_kyotaku",
            "table.oorasu_stop",
        ],
        play: true,
    },
    Item {
        key: "table.extension_threshold_counts_kyotaku",
        title: "終了点数の判定に供託を含める",
        kind: b(
            "場に残っている供託をトップが受け取るものとして持ち点に足してから判定する",
            "持ち点だけで判定する（供託は含めない）",
        ),
        desc: "終了点数（`table.extension_threshold`）に届いたかの判定のしかた",
        default: "false",
        related: &["table.extension_threshold", "table.leftover_kyotaku"],
        play: true,
    },
    Item {
        key: "table.extension_last_wind",
        title: "延長戦の最後の場",
        kind: Kind::Enum(Wind::VALUES),
        desc: "延長戦でも、この場の最後の局（三麻は3局、四麻は4局）が終わったら必ず終了する",
        default: "\"west\"",
        related: &["table.extension"],
        play: true,
    },
    Item {
        key: "table.extension_renchan",
        title: "延長戦の局での親の連荘",
        kind: Kind::Enum(ExtensionRenchan::VALUES),
        desc: "延長戦（`table.extension = \"sudden_death\"`）の局で、親が連荘する（和了・聴牌・途中流局）とき。規定の最後の局（南3局など）では、どちらの値でも親の連荘で続ける",
        default: "\"continue\"",
        related: &[
            "table.extension",
            "table.extension_threshold",
            "table.oorasu_stop",
        ],
        play: true,
    },
    Item {
        key: "table.oorasu_stop",
        title: "和了止め・聴牌止め",
        kind: Kind::Enum(OorasuStop::VALUES),
        desc: "最終局（延長戦の局を含む）で親が和了・聴牌したときに終わるかどうか。「終了の条件」は、延長戦ありなら親が終了点数以上であること。途中流局の連荘では止めない",
        default: "\"auto\"",
        related: &["table.extension_threshold", "draws.renchan"],
        play: true,
    },
    Item {
        key: "table.tobi",
        title: "飛び",
        kind: Kind::Enum(Tobi::VALUES),
        desc: "局の終わりに持ち点がこの条件になった人がいたら対局を終える（東風戦・東南戦）",
        default: "\"below_zero\"",
        related: &["table.tobi_single_kyoku"],
        play: true,
    },
    Item {
        key: "table.tobi_single_kyoku",
        title: "1局戦での飛び",
        kind: Kind::Enum(Tobi::VALUES),
        desc: "1局戦（`table.length = \"single\"`）での飛び。本PJでは飛びなし（D-012）。1局戦は1局で終わるので、飛びは終了の判定ではなく「飛んだ」記録だけに使う",
        default: "\"none\"",
        related: &["table.length", "table.tobi"],
        play: false,
    },
    Item {
        key: "table.tie_break",
        title: "同点のときの順位",
        kind: Kind::Enum(TieBreak::VALUES),
        desc: "終了時の持ち点が同じ人の順位とウマ・オカの分け方",
        default: "\"seat_order\"",
        related: &["points.uma", "points.returning"],
        play: true,
    },
    Item {
        key: "table.leftover_kyotaku",
        title: "終了時に残った供託",
        kind: Kind::Enum(LeftoverKyotaku::VALUES),
        desc: "対局の終了時に場に残っている立直棒の行き先",
        default: "\"top\"",
        related: &["points.riichi_deposit"],
        play: true,
    },
    // ---- B. points
    Item {
        key: "points.starting",
        title: "配給原点",
        kind: int(0, 1_000_000, "点"),
        desc: "開始時の持ち点。1局戦も同じ（D-012）",
        default: "35000",
        related: &["points.returning"],
        play: true,
    },
    Item {
        key: "points.returning",
        title: "返し点",
        kind: int(0, 1_000_000, "点"),
        desc: "精算の基準点。（返し点 − 配給原点）× 人数をトップがオカとして受け取る",
        default: "40000",
        related: &["points.starting", "points.uma"],
        play: true,
    },
    Item {
        key: "points.uma",
        title: "順位ウマ",
        kind: Kind::IntPerRank {
            min: -1_000_000,
            max: 1_000_000,
            unit: "点",
        },
        desc: "精算で順位ごとに足す点数（1位から順、合計0）。RL の報酬の順位点とは別物（D-019）",
        default: "[20000, 0, -20000]",
        related: &["table.tie_break", "points.returning"],
        play: true,
    },
    Item {
        key: "points.tsumo_payment",
        title: "ツモ和了の支払い",
        kind: Kind::Enum(TsumoPayment::VALUES),
        desc: "三麻でのツモ和了の払い方。四麻は `standard` だけ",
        default: "\"loss\"",
        related: &["table.num_players", "points.honba_tsumo_each"],
        play: true,
    },
    Item {
        key: "points.honba_ron",
        title: "本場（ロン）",
        kind: int(0, 100_000, "点"),
        desc: "1本場あたり、ロン和了で放銃者が和了者に払う点数",
        default: "200",
        related: &["points.honba_tsumo_each", "calls.multi_ron_deposit"],
        play: true,
    },
    Item {
        key: "points.honba_tsumo_each",
        title: "本場（ツモ）",
        kind: int(0, 100_000, "点"),
        desc: "1本場あたり、ツモ和了で支払う人1人が払う点数",
        default: "100",
        related: &["points.honba_ron"],
        play: true,
    },
    Item {
        key: "points.noten_penalty_total",
        title: "聴牌料（ノーテン罰符）",
        kind: int(0, 100_000, "点"),
        desc: "荒牌流局のとき場に出る合計。ノーテン者が等分して払い、聴牌者が等分して受け取る（全員聴牌・全員ノーテンなら移動なし）",
        default: "2000",
        related: &["draws.keishiki_tenpai", "draws.noten_declaration"],
        play: true,
    },
    Item {
        key: "points.riichi_deposit",
        title: "立直の供託",
        kind: int(0, 100_000, "点"),
        desc: "立直が成立したときに場に出す点数（立直棒）。次の和了者が受け取る",
        default: "1000",
        related: &[
            "riichi.min_points",
            "riichi.no_deposit_on_deal_in",
            "table.leftover_kyotaku",
        ],
        play: true,
    },
    Item {
        key: "points.kiriage_mangan",
        title: "切り上げ満貫",
        kind: b(
            "4翻30符・3翻60符（子 7700・親 11600）を満貫にする",
            "切り上げない（子 7700・親 11600 のまま）",
        ),
        desc: "",
        default: "false",
        related: &[],
        play: true,
    },
    Item {
        key: "points.kazoe_yakuman",
        title: "数え役満",
        kind: b("13翻以上を役満にする", "13翻以上も三倍満"),
        desc: "ドラを含めた翻数で判定する",
        default: "true",
        related: &["chips.values.kazoe_yakuman_counts"],
        play: true,
    },
    Item {
        key: "points.min_han",
        title: "飜縛り",
        kind: int(1, 13, "翻"),
        desc: "和了に必要な翻数（ドラ・抜きドラは数えない）",
        default: "1",
        related: &[],
        play: true,
    },
    Item {
        key: "points.double_wind_pair_fu",
        title: "連風牌の雀頭の符",
        kind: int(2, 4, "符"),
        desc: "場風と自風が同じ牌の雀頭の符",
        default: "4",
        related: &[],
        play: true,
    },
    Item {
        key: "points.rinshan_tsumo_fu",
        title: "嶺上開花のツモ符",
        kind: b(
            "嶺上開花でもツモ符2符を付ける",
            "嶺上開花にはツモ符を付けない",
        ),
        desc: "",
        default: "true",
        related: &[],
        play: true,
    },
    Item {
        key: "points.scoring",
        title: "点数の方式",
        kind: Kind::Enum(Scoring::VALUES),
        desc: "フィーバーは `han_linear`（FS §3：ロン 翻 × 2、ツモ 翻 × 1 を 2 人から。親の差なし、FA）。`han_linear` の牌譜の `hora.fu` は 0、`hora.limit` は `none` か `yakuman`。2026-12-14 に足した（段 F1-2）。足す前の動作は `fu_han`",
        default: "\"fu_han\"",
        related: &[
            "points.ron_per_han",
            "points.tsumo_each_per_han",
            "points.one_han_promote_to",
            "yakuman.han_value",
        ],
        play: true,
    },
    Item {
        key: "points.ron_per_han",
        title: "ロンの 1 翻あたりの点（han_linear）",
        kind: int(0, 1000, "点"),
        desc: "`points.scoring = han_linear` のときだけ使う。フィーバーは 2。2026-12-14 に足した（段 F1-2）",
        default: "2",
        related: &["points.scoring"],
        play: true,
    },
    Item {
        key: "points.tsumo_each_per_han",
        title: "ツモの 1 翻あたりの点（han_linear、1 人分）",
        kind: int(0, 1000, "点"),
        desc: "`points.scoring = han_linear` のときだけ使う。支払う人それぞれが払う（三麻は 2 人、`points.tsumo_payment` は使わない）。フィーバーは 1。2026-12-14 に足した（段 F1-2）",
        default: "1",
        related: &["points.scoring"],
        play: true,
    },
    Item {
        key: "points.ron_per_hit",
        title: "ロンのアリスの 1 ヒットあたりの点",
        kind: int(0, 1000, "点"),
        desc: "`alice.enabled = true` のときだけ使う。ロンの点 ＝ 翻 × `points.ron_per_han` ＋ ヒット × この点（放銃者が払う。FS §3）。フィーバーは 2。2026-12-14 に足した（段 F1-3）",
        default: "2",
        related: &["alice.enabled", "points.ron_per_han"],
        play: true,
    },
    Item {
        key: "points.tsumo_each_per_hit",
        title: "ツモのアリスの 1 ヒットあたりの点（1 人分）",
        kind: int(0, 1000, "点"),
        desc: "`alice.enabled = true` のときだけ使う。ツモの点（支払う人それぞれ）＝ 翻 × `points.tsumo_each_per_han` ＋ ヒット × この点（FS §3）。フィーバーは 2。2026-12-14 に足した（段 F1-3）",
        default: "2",
        related: &["alice.enabled", "points.tsumo_each_per_han"],
        play: true,
    },
    Item {
        key: "points.one_han_promote_to",
        title: "1 翻の昇格（han_linear）",
        kind: int(0, 40, "翻"),
        desc: "`han_linear` で翻の合計（ドラを含む）が 1 の和了を、この翻として数える（0 なら昇格しない）。リーチのみ（役が立直だけ）は昇格しない（FS §3）。フィーバーは 10。2026-12-14 に足した（段 F1-2）。足す前の動作は 0",
        default: "0",
        related: &["points.scoring", "yaku.riichi_only_ron_yakuman"],
        play: true,
    },
    // ---- C. tiles
    Item {
        key: "tiles.manzu",
        title: "萬子",
        kind: Kind::Enum(Manzu::VALUES),
        desc: "三麻でも四麻でも `all`・`terminals_only` を選べる（四麻で `terminals_only` にすると 5m がないので、赤 5m `tiles.red_fives.m` は 0）。`ones_sevens_fi_ba` は三麻だけ（フィーバーの三麻）。四麻は `all` だけという決まり（validate の R4）は 2026-12-30 に外した（f4b47435）",
        default: "\"terminals_only\"",
        related: &["table.num_players", "tiles.red_fives.m"],
        play: true,
    },
    Item {
        key: "tiles.red_fives.m",
        title: "赤5mの枚数",
        kind: int(0, 4, "枚"),
        desc: "萬子が `terminals_only` なら0",
        default: "0",
        related: &["tiles.manzu", "chips.values.aka"],
        play: true,
    },
    Item {
        key: "tiles.red_fives.p",
        title: "赤5pの枚数",
        kind: int(0, 4, "枚"),
        desc: "",
        default: "1",
        related: &["chips.values.aka"],
        play: true,
    },
    Item {
        key: "tiles.red_fives.s",
        title: "赤5sの枚数",
        kind: int(0, 4, "枚"),
        desc: "",
        default: "1",
        related: &["chips.values.aka"],
        play: true,
    },
    Item {
        key: "tiles.red_sevens.m",
        title: "赤7mの枚数",
        kind: int(0, 4, "枚"),
        desc: "2026-12-11 に足した（段 F1-1a）。足す前の動作は 0。萬子の 7 のうち赤 7の枚数（赤 7 ＋ 虹 7 は 4 以下。4 なら、ふつうの 7 は出ない）。赤 7の翻は段 F1-2",
        default: "0",
        related: &["tiles.rainbow_sevens.m", "tiles.manzu"],
        play: true,
    },
    Item {
        key: "tiles.red_sevens.p",
        title: "赤7pの枚数",
        kind: int(0, 4, "枚"),
        desc: "2026-12-11 に足した（段 F1-1a）。足す前の動作は 0。筒子の 7 のうち赤 7の枚数（赤 7 ＋ 虹 7 は 4 以下。4 なら、ふつうの 7 は出ない）。赤 7の翻は段 F1-2",
        default: "0",
        related: &["tiles.rainbow_sevens.p", "tiles.manzu"],
        play: true,
    },
    Item {
        key: "tiles.red_sevens.s",
        title: "赤7sの枚数",
        kind: int(0, 4, "枚"),
        desc: "2026-12-11 に足した（段 F1-1a）。足す前の動作は 0。索子の 7 のうち赤 7の枚数（赤 7 ＋ 虹 7 は 4 以下。4 なら、ふつうの 7 は出ない）。赤 7の翻は段 F1-2",
        default: "0",
        related: &["tiles.rainbow_sevens.s", "tiles.manzu"],
        play: true,
    },
    Item {
        key: "tiles.rainbow_sevens.m",
        title: "虹7mの枚数",
        kind: int(0, 4, "枚"),
        desc: "2026-12-11 に足した（段 F1-1a）。足す前の動作は 0。萬子の 7 のうち虹 7の枚数（赤 7 ＋ 虹 7 は 4 以下。4 なら、ふつうの 7 は出ない）。虹 7の翻は段 F1-2",
        default: "0",
        related: &["tiles.red_sevens.m", "tiles.manzu"],
        play: true,
    },
    Item {
        key: "tiles.rainbow_sevens.p",
        title: "虹7pの枚数",
        kind: int(0, 4, "枚"),
        desc: "2026-12-11 に足した（段 F1-1a）。足す前の動作は 0。筒子の 7 のうち虹 7の枚数（赤 7 ＋ 虹 7 は 4 以下。4 なら、ふつうの 7 は出ない）。虹 7の翻は段 F1-2",
        default: "0",
        related: &["tiles.red_sevens.p", "tiles.manzu"],
        play: true,
    },
    Item {
        key: "tiles.rainbow_sevens.s",
        title: "虹7sの枚数",
        kind: int(0, 4, "枚"),
        desc: "2026-12-11 に足した（段 F1-1a）。足す前の動作は 0。索子の 7 のうち虹 7の枚数（赤 7 ＋ 虹 7 は 4 以下。4 なら、ふつうの 7 は出ない）。虹 7の翻は段 F1-2",
        default: "0",
        related: &["tiles.red_sevens.s", "tiles.manzu"],
        play: true,
    },
    Item {
        key: "tiles.pocchi",
        title: "白ポッチの枚数",
        kind: int(0, 4, "枚"),
        desc: "2026-12-11 に足した（段 F1-1a）。足す前の動作は 0。白のうち白ポッチの枚数。白ポッチの働き（立直後の自動のツモ和了など）は段 F1-4",
        default: "0",
        related: &["tiles.manzu"],
        play: true,
    },
    Item {
        key: "tiles.dead",
        title: "和了の形に使えない牌",
        kind: Kind::EnumSet(DeadTile::VALUES),
        desc: "この牌を手に持っていると、一般形・七対子・国士無双のどれにもならない（聴牌・待ち・和了の判定から除く）。`Fm`・`Bm` は `tiles.manzu = \"ones_sevens_fi_ba\"` のときだけ（フィ萬・バ萬。2026-12-16 に `3m`・`5m` から名前を変えた）。2026-12-14 に足した（段 F1-2）。足す前の動作は空",
        default: "[]",
        related: &["tiles.kokushi_only", "tiles.manzu", "kita.tiles"],
        play: true,
    },
    Item {
        key: "tiles.kokushi_only",
        title: "国士無双にだけ使える牌",
        kind: Kind::EnumSet(KokushiOnlyTile::VALUES),
        desc: "この牌を手に持っていると、国士無双のほかの形（一般形・七対子）にならない。`tiles.dead` と同じ牌は書けない。2026-12-14 に足した（段 F1-2）。足す前の動作は空",
        default: "[]",
        related: &["tiles.dead", "kita.ron_on_kita_hands"],
        play: true,
    },
    Item {
        key: "tiles.seven_as_nine",
        title: "7 を 9 としても読む色",
        kind: Kind::EnumSet(SevenSuit::VALUES),
        desc: "和了の判定で、その色の 7 を 1 枚ごとに 7 か 9 として読み、点数の最も高い読み方を使う（国士無双の 9、流し満貫の么九牌にも）。`m` は `tiles.manzu = \"ones_sevens_fi_ba\"`（8m も 9m もない萬子）のときだけ。2026-12-14 に足した（段 F1-2）。足す前の動作は空",
        default: "[]",
        related: &["tiles.manzu", "draws.nagashi_mangan"],
        play: true,
    },
    Item {
        key: "tiles.set",
        title: "牌の設定（牌の行の列）",
        kind: Kind::TileRows,
        desc: "牌山の牌を「牌・色・枚数・効果」の行で決める（CUSTOM_TILES_PLAN §2.3、段 2 の T4）。行は `{ tile = \"5p\", color = \"red\", count = 1, effects = [[1, 1]] }` の形。空でなければ、牌山の牌と効果はこの表だけから作り、今の牌のキー（赤・白ポッチなど）は何もない値でなければ断る。`tiles.manzu` は読まない（どの値でもよい。Q-フィーバー-27 の答え b）。範囲（1 種類 8 枚まで・合計 200 枚まで・効果の数）はエンジンが確かめる。空でない卓の牌譜は版 1.0（LOG_FORMAT §3.1）。観測には入れず、空でない卓では学んだ AI を外す（mj-features の `NOT_OBSERVED`、Q-対戦-8 の答え）。空の時はルールの木の葉のキーに出さない（[`crate::rules::OMITTED_WHEN_EMPTY`]）。2026-12-31 に足した。足す前の動作は空",
        default: "[]",
        related: &["tiles.manzu", "tiles.red_fives.m", "tiles.pocchi"],
        play: true,
    },
    // ---- wall
    Item {
        key: "wall.dora_indicator_slots",
        title: "ドラ表示牌の枠",
        kind: int(1, 5, "枚"),
        desc: "表ドラ1枚＋カンドラの最大数。裏ドラの枠も同じ枚数",
        default: "5",
        related: &["wall.dead_wall", "dora.kan_dora"],
        play: true,
    },
    Item {
        key: "wall.dead_wall",
        title: "王牌の枚数",
        kind: int(0, 40, "枚"),
        desc: "王牌は常にこの枚数を保つ。牌譜の形では表示牌の枠（`2 × dora_indicator_slots` 枚）＋ `pile` の末尾（残りの枚数。ハイテイの位置）。嶺上ツモ（槓・北抜き）は `pile` の末尾から取るので、そのたびにハイテイが1枚手前にずれる（D-017）",
        default: "14",
        related: &["wall.dora_indicator_slots", "wall.rinshan_max"],
        play: true,
    },
    Item {
        key: "wall.rinshan_max",
        title: "嶺上ツモの最大回数",
        kind: int(0, 16, "回"),
        desc: "槓と北抜きの補充の合計の上限。上限に達したら槓・北抜きはできない",
        default: "8",
        related: &["wall.dead_wall", "draws.suukaikan"],
        play: true,
    },
    Item {
        key: "wall.layout",
        title: "山の形（王牌）",
        kind: Kind::Enum(WallLayout::VALUES),
        desc: "2026-12-12 に足した（段 F1-1b）。足す前の動作は `dead_wall_constant`（天鳳三麻・雀魂三麻。D-017）。`fixed_rinshan` のときは `wall.dead_wall`・`wall.dora_indicator_slots` を山の形に使わない（ドラ表示牌・裏は 1 枚ずつ、カンドラはツモ山の末尾の列）。牌譜の形は LOG_FORMAT §4.2",
        default: "\"dead_wall_constant\"",
        related: &[
            "wall.rinshan_tiles",
            "wall.kan_dora_column_drawn",
            "wall.dead_wall",
            "wall.rinshan_max",
        ],
        play: true,
    },
    Item {
        key: "wall.rinshan_tiles",
        title: "嶺上牌の別の列の枚数",
        kind: int(0, 16, "枚"),
        desc: "2026-12-12 に足した（段 F1-1b）。足す前の動作は 0。`wall.layout = \"fixed_rinshan\"` のときだけ使い、1 以上（`wall.rinshan_max` 以上）。ほかの形では 0",
        default: "0",
        related: &["wall.layout", "wall.rinshan_max"],
        play: true,
    },
    Item {
        key: "wall.kan_dora_column_drawn",
        title: "カンドラの列がもう引かれていたときの槓",
        kind: Kind::Enum(KanDoraColumnDrawn::VALUES),
        desc: "2026-12-12 に足した（段 F1-1b）。`wall.layout = \"fixed_rinshan\"` のときだけ使う（今の形ではカンドラの表示牌は王牌にあり、引かれることはない）。足す前の動作の値は `no_kan`（使わない）。フィーバーの三麻は `no_kan`（オーナー確認 2026-12-11、FEVER_RULES_PLAN §9.2 の (a)）",
        default: "\"no_kan\"",
        related: &["wall.layout", "dora.kan_dora"],
        play: true,
    },
    Item {
        key: "wall.haitei_on_last_rinshan",
        title: "嶺上牌が最後のツモになったときの海底摸月",
        kind: b(
            "槓の嶺上牌を引いた後に通常のツモが残っていなければ、その牌でのツモ和了に嶺上開花と海底摸月の両方が付く",
            "嶺上開花だけ（嶺上牌のツモに海底摸月は付かない）",
        ),
        desc: "2026-12-13 に足した（段 F1-1d、D-171 の 8）。足す前の動作は `false`（天鳳三麻・雀魂三麻）。嶺上牌として扱うツモだけに効く：抜きドラの補充は `kita.replacement_draw` で決まり、`inherit` なら元の引きが槓の嶺上牌のときだけ（元の引きが海底なら海底摸月だけ）。切った牌はどちらの値でも河底",
        default: "false",
        related: &["kita.replacement_draw", "calls.kan_on_haitei"],
        play: true,
    },
    // ---- E. calls
    Item {
        key: "calls.chi",
        title: "チー",
        kind: b("上家の打牌をチーできる", "チーできない"),
        desc: "",
        default: "false",
        related: &["calls.kuikae"],
        play: true,
    },
    Item {
        key: "calls.kuitan",
        title: "喰いタン",
        kind: b("副露していても断么九が付く", "断么九は門前だけ"),
        desc: "",
        default: "true",
        related: &[],
        play: true,
    },
    Item {
        key: "calls.atozuke",
        title: "後付け",
        kind: b(
            "副露した手は、和了の時点で役があればよい",
            "副露した手は、待ちのどの牌で和了っても役が付く形でなければ和了できない（片和了りの禁止）。判定に使う役は手の形・場風・自風・ドラ以外で決まるもの",
        ),
        desc: "",
        default: "true",
        related: &["points.min_han"],
        play: true,
    },
    Item {
        key: "calls.kuikae",
        title: "喰い替え",
        kind: Kind::Enum(Kuikae::VALUES),
        desc: "ポン・チーの直後の打牌の制限",
        default: "\"forbidden\"",
        related: &["calls.chi"],
        play: true,
    },
    Item {
        key: "calls.haitei_call",
        title: "河底牌の鳴き",
        kind: b(
            "最後のツモ牌を切った牌（河底牌）をポン・チー・大明槓できる",
            "河底牌はロン以外できない",
        ),
        desc: "",
        default: "false",
        related: &[],
        play: true,
    },
    Item {
        key: "calls.kan_on_haitei",
        title: "海底での槓",
        kind: b(
            "海底（最後の通常のツモ）の後も、嶺上牌が残っていれば暗槓・加槓できる。嶺上牌を引いて打牌し、ロンがなければ荒牌流局",
            "海底では暗槓・加槓できない",
        ),
        desc: "2026-12-07 に足した（段 F1-0）。足す前の動作は `false`（天鳳三麻・雀魂三麻。DECISION_POINTS #14）。海底の牌への大明槓は `calls.haitei_call`",
        default: "false",
        related: &["kita.on_haitei", "calls.haitei_call", "wall.rinshan_max"],
        play: true,
    },
    Item {
        key: "calls.max_ron",
        title: "同時に和了できる人数",
        kind: int(1, 3, "人"),
        desc: "1つの打牌に対して和了できる最大人数。1 は頭ハネ（放銃者から見て下家から順に優先）。これを超えた人は和了できない",
        default: "2",
        related: &["draws.all_ron", "calls.multi_ron_deposit"],
        play: true,
    },
    Item {
        key: "calls.multi_ron_deposit",
        title: "複数の和了の積み棒・供託",
        kind: Kind::Enum(MultiRonDeposit::VALUES),
        desc: "",
        default: "\"upstream\"",
        related: &["calls.max_ron", "points.honba_ron"],
        play: true,
    },
    Item {
        key: "calls.daiminkan_rinshan_pao",
        title: "大明槓の嶺上開花の責任払い",
        kind: b(
            "大明槓の直後の嶺上牌でツモ和了したら、大明槓させた人（槓材を切った人）がツモの支払いの合計を 1 人で払う",
            "大明槓の後の嶺上開花もふつうのツモの払い",
        ),
        desc: "YONMA_PLAN Q-Y4、オーナー 2026-12-26（あり・なしの両方を作った。天鳳四麻は「なし」）。責任払いになるのは大明槓の補充のツモの和了だけで、その後に暗槓・加槓・抜きをしてから引いた嶺上牌の和了はふつうのツモ。額はふつうのツモの支払いの合計（ロンの額ではない）、積み棒はツモの合計を払う人が全部（額は `yakuman.pao_tsumo_honba`）。役満の包（`yakuman.pao`）があればそちらが先。牌譜の `hora.pao` に払った人が入る。観測には入れていない（`play = false`：今の観測を変えないため。4 人のモデルを学ぶ時に考え直す）。2026-12-26 に足した。足す前の動作は `false`",
        default: "false",
        related: &["yakuman.pao", "yakuman.pao_tsumo_honba"],
        play: false,
    },
    Item {
        key: "calls.furiten_on_yakuless_pass",
        title: "役のない和了牌の見逃し",
        kind: b(
            "和了の形になる牌（打牌・加槓・北抜き）を和了しなかったら、役がなくてロンできなかったときも見逃しとして同巡フリテン（立直中なら以後フリテン）",
            "見逃しになるのは、ロンできた（役があった）のに和了しなかったときだけ",
        ),
        desc: "暗槓（国士無双の槍槓を除き、ルール上ロンできない）では見逃しにしない",
        default: "true",
        related: &["riichi.furiten_riichi"],
        play: true,
    },
    // ---- riichi
    Item {
        key: "riichi.min_points",
        title: "立直に要る持ち点",
        kind: int(0, 100_000, "点"),
        desc: "この点数以上あれば立直できる",
        default: "1000",
        related: &["points.riichi_deposit"],
        play: true,
    },
    Item {
        key: "riichi.requires_draw",
        title: "ツモ番のない立直",
        kind: b(
            "ツモ山の残り（通常のツモで引ける枚数）が人数以上のときだけ立直できる",
            "残りが何枚でも立直できる",
        ),
        desc: "",
        default: "true",
        related: &[],
        play: true,
    },
    Item {
        key: "riichi.furiten_riichi",
        title: "振聴立直",
        kind: b("振聴でも立直できる", "振聴では立直できない"),
        desc: "",
        default: "true",
        related: &[],
        play: true,
    },
    Item {
        key: "riichi.ankan_after_riichi",
        title: "立直後の暗槓",
        kind: Kind::Enum(RiichiAnkan::VALUES),
        desc: "",
        default: "\"wait_unchanged\"",
        related: &[],
        play: true,
    },
    Item {
        key: "riichi.no_deposit_on_deal_in",
        title: "宣言牌での放銃の供託",
        kind: b(
            "立直の宣言牌でロンされたら立直は不成立で、供託を出さない",
            "宣言牌でロンされても供託を出す",
        ),
        desc: "",
        default: "true",
        related: &["points.riichi_deposit"],
        play: true,
    },
    Item {
        key: "riichi.pure_karaten_riichi",
        title: "4枚使いの単騎待ちでの立直",
        kind: b(
            "自分で4枚使っている牌しか待ちがない形（4枚使いの単騎待ち）でも立直できる",
            "立直できない（手の中に4枚ない待ちが1つ以上要る）",
        ),
        desc: "",
        default: "false",
        related: &["draws.keishiki_tenpai"],
        play: true,
    },
    Item {
        key: "riichi.auto_win_after_riichi",
        title: "立直の後の和了の強制",
        kind: b(
            "立直の後は和了を見送れない。ツモ和了できる時はツモ和了だけ、ロンできる時（打牌・抜き・槍槓）はロンだけを選択肢にする（選択肢が 1 つなので自動）",
            "立直の後も和了を見送れる",
        ),
        desc: "オーナー 2026-12-18（フィーバー）。フリテンの立直の禁止（`riichi.furiten_riichi = false`）と揃え、立直の後に和了を見送る場面をなくす。国士無双の 1m（抜きドラの牌）を引いた時も、抜かずにツモ和了する。白ポッチの自動のツモ（`pocchi.auto_tsumo_after_riichi`）は別のキー。フィーバーは `true`。2026-12-18 に足した。足す前の動作は `false`",
        default: "false",
        related: &["riichi.furiten_riichi", "pocchi.auto_tsumo_after_riichi"],
        play: true,
    },
    // ---- dora
    Item {
        key: "dora.ippatsu",
        title: "一発",
        kind: b("一発あり", "一発なし"),
        desc: "",
        default: "true",
        related: &["kita.breaks_ippatsu", "chips.values.ippatsu"],
        play: true,
    },
    Item {
        key: "dora.ura",
        title: "裏ドラ",
        kind: b("立直して和了したら裏ドラを見る", "裏ドラなし"),
        desc: "",
        default: "true",
        related: &["dora.kan_ura", "chips.values.ura"],
        play: true,
    },
    Item {
        key: "dora.kan_dora",
        title: "カンドラ",
        kind: b("槓のたびにドラ表示牌を1枚めくる", "カンドラなし"),
        desc: "",
        default: "true",
        related: &["dora.kan_dora_timing", "wall.dora_indicator_slots"],
        play: true,
    },
    Item {
        key: "dora.kan_ura",
        title: "カン裏",
        kind: b("カンドラの下の裏ドラも見る", "裏ドラは最初の1枚だけ"),
        desc: "",
        default: "true",
        related: &["dora.ura", "dora.kan_dora"],
        play: true,
    },
    Item {
        key: "dora.kan_dora_timing",
        title: "カンドラをめくる時機",
        kind: Kind::Enum(KanDoraTiming::VALUES),
        desc: "",
        default: "\"ankan_immediate\"",
        related: &["dora.kan_dora", "dora.kan_dora_on_kita"],
        play: true,
    },
    Item {
        key: "dora.kan_dora_on_kita",
        title: "北抜きと後めくりのカンドラ",
        kind: b(
            "大明槓・加槓の後、打牌の前に北抜きをしたら、北抜きの補充の嶺上牌をツモる直前に、残っている後めくりのカンドラをめくる",
            "北抜きではめくらない（打牌が通った後か、次の槓の前まで待つ）",
        ),
        desc: "北抜きへのロンの判定の後（ロンされたらめくらない）。嶺上開花（槓の直後の嶺上ツモで和了）では、どちらの値でもその槓のカンドラはめくらない",
        default: "true",
        related: &["dora.kan_dora_timing", "kita.mode"],
        play: true,
    },
    Item {
        key: "dora.ippatsu_on_chankan",
        title: "加槓への槍槓の一発",
        kind: b(
            "立直者が一発の巡目のうちに、他家の加槓を槍槓したら一発が付く（加槓が一発を消すのは、加槓が通った後）",
            "加槓の時点で一発が消えるので、加槓への槍槓に一発は付かない",
        ),
        desc: "暗槓（国士無双の槍槓）と北抜き（`kita.ippatsu_on_kita_ron`）は別の項目",
        default: "true",
        related: &["dora.ippatsu", "kita.ippatsu_on_kita_ron"],
        play: true,
    },
    Item {
        key: "dora.chankan_precedes_pending_kan_dora",
        title: "加槓への槍槓と、前の槓の後めくりのカンドラ",
        kind: b(
            "前の槓（大明槓・加槓）の後めくりのカンドラが残っているときに加槓したら、槍槓の判定を先にする。前のカンドラ（とその加槓の分）は加槓が通った後、嶺上牌をツモる直前にめくるので、槍槓には乗らない",
            "加槓の宣言で、残っている前の槓のカンドラをめくる（槍槓に乗る）",
        ),
        desc: "加槓だけに効く（暗槓・北抜きは別）。前の槓の後めくりのカンドラが残るのは、大明槓・加槓の嶺上ツモの後、打牌の前に続けて加槓したときだけ",
        default: "true",
        related: &[
            "dora.kan_dora_timing",
            "dora.kita_ron_precedes_pending_kan_dora",
        ],
        play: true,
    },
    Item {
        key: "dora.kita_ron_precedes_pending_kan_dora",
        title: "北へのロンと、前の槓の後めくりのカンドラ",
        kind: b(
            "前の槓（大明槓・加槓）の後めくりのカンドラが残っているときに北を抜いたら、北へのロンの判定を先にする。前のカンドラは北抜きが通った後にめくるので、北へのロンには乗らない",
            "北抜きの宣言で、残っている前の槓のカンドラをめくる（北へのロンに乗る）",
        ),
        desc: "`dora.kan_dora_on_kita` が true のときだけ効く（false なら北抜きではめくらない）",
        default: "true",
        related: &[
            "dora.kan_dora_on_kita",
            "dora.chankan_precedes_pending_kan_dora",
            "kita.ron_on_kita",
        ],
        play: true,
    },
    Item {
        key: "dora.red_seven_han",
        title: "赤 7 の翻",
        kind: int(0, 13, "翻"),
        desc: "赤 7（`tiles.red_sevens`）1 枚あたりの翻（ドラ）。表示牌のドラと重なれば足す（Q-B13）。7m を 9m と読んでも同じ（Q-A16）。2026-12-14 に足した（段 F1-2）。足す前の動作は 0",
        default: "0",
        related: &["tiles.red_sevens.m", "dora.rainbow_seven_han"],
        play: true,
    },
    Item {
        key: "dora.rainbow_seven_han",
        title: "虹 7 の翻",
        kind: int(0, 13, "翻"),
        desc: "虹 7（`tiles.rainbow_sevens`）1 枚あたりの翻（ドラ）。表示牌のドラと重なれば足す（Q-B13）。7m を 9m と読んでも同じ（Q-A16）。2026-12-14 に足した（段 F1-2）。足す前の動作は 0",
        default: "0",
        related: &["tiles.rainbow_sevens.m", "dora.red_seven_han"],
        play: true,
    },
    // ---- D. kita
    Item {
        key: "kita.mode",
        title: "北抜き",
        kind: Kind::Enum(KitaMode::VALUES),
        desc: "三麻でも四麻でも選べる。北抜きを入れる時は、嶺上ツモの上限 `wall.rinshan_max` を 4 ＋ 抜ける牌の枚数にする（四麻で北 4 枚なら 8。上げないと、北を 4 枚抜いた後に槓できない）。ルールの詳細設定は、入れた時に上限を上げ、外した時に 4 に戻す（GAME_RULES_EDIT §2 の K1）。四麻は `none` だけという決まり（validate の R15）は 2026-12-30 に外した（f4b47435）",
        default: "\"nukidora\"",
        related: &["table.num_players"],
        play: true,
    },
    Item {
        key: "kita.mandatory",
        title: "北抜きの強制",
        kind: b(
            "北を持っていたら抜かなければならない（手牌に残せない）",
            "抜くかどうかは任意。抜かずに手牌で使える",
        ),
        desc: "",
        default: "false",
        related: &["kita.north_as_meld"],
        play: true,
    },
    Item {
        key: "kita.after_pon",
        title: "ポンの直後の北抜き",
        kind: b("ポンの直後（打牌の前）に北を抜ける", "ポンの直後は抜けない"),
        desc: "",
        default: "false",
        related: &[],
        play: true,
    },
    Item {
        key: "kita.after_riichi",
        title: "立直後の北抜き",
        kind: Kind::Enum(KitaAfterRiichi::VALUES),
        desc: "",
        default: "\"drawn_only\"",
        related: &["kita.mandatory"],
        play: true,
    },
    Item {
        key: "kita.ron_on_kita",
        title: "北抜きへのロン",
        kind: b(
            "誰かが北を抜いたとき、北待ちで役がある人はロンできる",
            "北抜きにはロンできない",
        ),
        desc: "",
        default: "true",
        related: &["kita.ron_on_discard", "kita.ron_counts_as_chankan"],
        play: true,
    },
    Item {
        key: "kita.ron_on_discard",
        title: "切った北へのロン",
        kind: b(
            "捨てられた北に、北待ちで役がある人はロンできる",
            "捨てられた北にはロンできない",
        ),
        desc: "",
        default: "true",
        related: &["kita.ron_on_kita"],
        play: true,
    },
    Item {
        key: "kita.ron_counts_as_chankan",
        title: "北抜きへのロンの槍槓",
        kind: b("北抜きへのロンに槍槓（1翻）が付く", "槍槓は付かない"),
        desc: "",
        default: "false",
        related: &["kita.ron_on_kita"],
        play: true,
    },
    Item {
        key: "kita.breaks_ippatsu",
        title: "北抜きで一発が消える",
        kind: b(
            "誰かが北を抜いたら全員の一発が消える（鳴きと同じ）",
            "北抜きでは一発は消えない",
        ),
        desc: "",
        default: "true",
        related: &["dora.ippatsu"],
        play: true,
    },
    Item {
        key: "kita.ippatsu_on_kita_ron",
        title: "北抜きへのロンの一発",
        kind: b(
            "立直者が一発の巡目のうちに、他家が抜いた北でロンしたら一発が付く（北抜きが一発を消すのは、北抜きが通った後）",
            "北抜きの時点で一発が消えるので、北抜きへのロンに一発は付かない",
        ),
        desc: "`kita.breaks_ippatsu = true` のときだけ違いが出る",
        default: "true",
        related: &["kita.breaks_ippatsu", "kita.ron_on_kita"],
        play: true,
    },
    Item {
        key: "kita.breaks_first_turn",
        title: "北抜きで第1巡が終わる",
        kind: b(
            "誰かが北を抜いたら地和・九種九牌・ダブル立直の条件（第1巡で鳴きがない）が消える",
            "北抜きでは消えない",
        ),
        desc: "`false` でも、補充のツモでの天和・地和・九種九牌が残るのは `kita.replacement_draw = \"inherit\"` のときだけ（ダブル立直は `false` だけで残る）",
        default: "true",
        related: &["draws.kyushu_kyuhai", "kita.replacement_draw"],
        play: true,
    },
    Item {
        key: "kita.north_as_meld",
        title: "北を面子に使ったとき",
        kind: Kind::Enum(NorthAsMeld::VALUES),
        desc: "",
        default: "\"otakaze\"",
        related: &["kita.mandatory"],
        play: true,
    },
    Item {
        key: "kita.dora_per_kita",
        title: "抜いた北1枚のドラ",
        kind: int(0, 4, "翻"),
        desc: "抜いた北1枚あたりのドラの数（北がドラ表示でドラになっていれば、さらにその分を足す）",
        default: "1",
        related: &["kita.mode"],
        play: true,
    },
    Item {
        key: "kita.furiten",
        title: "抜いた北とフリテン",
        kind: b(
            "抜いた北を自分の捨て牌とみなす（北待ちならフリテン）",
            "抜いた北は捨て牌ではない（フリテンに関わらない）",
        ),
        desc: "流し満貫の条件にはどちらの値でも関わらない（北は么九牌なので、捨て牌とみなしても条件は変わらない）",
        default: "false",
        related: &["draws.nagashi_mangan"],
        play: true,
    },
    Item {
        key: "kita.pon_north",
        title: "捨てられた北のポン",
        kind: b("捨てられた北をポンできる", "捨てられた北はポンできない"),
        desc: "北抜きあり（`kita.mode = \"nukidora\"`）のときだけ使う",
        default: "true",
        related: &["kita.mode", "kita.daiminkan_north", "kita.ankan_north"],
        play: true,
    },
    Item {
        key: "kita.daiminkan_north",
        title: "捨てられた北の大明槓",
        kind: b("捨てられた北を大明槓できる", "捨てられた北は大明槓できない"),
        desc: "北抜きあり（`kita.mode = \"nukidora\"`）のときだけ使う",
        default: "true",
        related: &["kita.pon_north"],
        play: true,
    },
    Item {
        key: "kita.ankan_north",
        title: "北の暗槓",
        kind: b("北を4枚持てば暗槓できる", "北は暗槓できない（北抜きだけ）"),
        desc: "北抜きあり（`kita.mode = \"nukidora\"`）のときだけ使う",
        default: "true",
        related: &["kita.pon_north", "kita.mandatory"],
        play: true,
    },
    Item {
        key: "kita.on_haitei",
        title: "海底での北抜き",
        kind: b(
            "海底（最後の通常のツモ）の後も、嶺上牌が残っていれば北を抜ける。嶺上牌を引いて打牌し（嶺上開花もある）、ロンがなければ荒牌流局",
            "海底では北を抜けない",
        ),
        desc: "2026-12-07 に足した（段 F1-0）。足す前の動作は `false`（天鳳三麻・雀魂三麻。DECISION_POINTS #14）。海底での槓は `calls.kan_on_haitei`",
        default: "false",
        related: &[
            "calls.kan_on_haitei",
            "kita.discardable",
            "wall.rinshan_max",
        ],
        play: true,
    },
    Item {
        key: "kita.discardable",
        title: "北（抜きドラの牌）の打牌",
        kind: b(
            "北を打牌できる",
            "北は打牌できない（抜くか手に残す）。ただし、ほかに切れる牌も北抜きもないとき（立直中にツモった北を抜けないときなど）は切れる",
        ),
        desc: "2026-12-07 に足した（段 F1-0）。足す前の動作は `true`。選べる手が 1 つもない場面を作らないため、ほかに手がないときは切れる（テスト `no_decision_without_choices_for_every_haitei_and_discard_combination`）",
        default: "true",
        related: &["kita.on_haitei", "kita.mandatory", "kita.after_riichi"],
        play: true,
    },
    Item {
        key: "kita.tiles",
        title: "抜きドラの牌",
        kind: Kind::EnumSet(KitaTile::VALUES),
        desc: "`kita.*` のキー（名前や説明に「北」とあるものも）は、`kita.north_as_meld` を除いて、どれもこの牌に効く。`Fm`・`Bm` は `tiles.manzu = \"ones_sevens_fi_ba\"` のときだけ（フィ萬・バ萬。2026-12-16 に `3m`・`5m` から名前を変えた）。`kita.mode = \"nukidora\"` なら 1 つ以上。2026-12-13 に足した（段 F1-1c、D-171）。足す前の動作は `[\"N\"]`（天鳳三麻・雀魂三麻）",
        default: "[\"N\"]",
        related: &["kita.mode", "tiles.manzu", "kita.dora_per_kita"],
        play: true,
    },
    Item {
        key: "kita.replacement_draw",
        title: "抜いた後の補充のツモの扱い",
        kind: Kind::Enum(ReplacementDraw::VALUES),
        desc: "嶺上開花・海底摸月・天和・地和・九種九牌の判定に使う。天和・地和・九種九牌が残るには `kita.breaks_first_turn = false` も要る。続けて抜いても、いちばん始めの引きを引き継ぐ。ポンの直後に抜いたときは通常のツモ。牌譜の `tsumo.rinshan` は嶺上牌の列から引いた印なので、どちらの値でも `true`。2026-12-13 に足した（段 F1-1c、D-171）。足す前の動作は `rinshan`",
        default: "\"rinshan\"",
        related: &[
            "kita.breaks_first_turn",
            "kita.on_haitei",
            "draws.kyushu_kyuhai",
        ],
        play: true,
    },
    Item {
        key: "kita.ron_on_kita_hands",
        title: "抜いた牌へのロンができる手",
        kind: Kind::Enum(RonOnKitaHands::VALUES),
        desc: "`kita.ron_on_kita = true` のときだけ使う。`kokushi_only` では、国士無双でない手の待ちの牌が抜かれても同巡フリテンにならない（ロンできない暗槓と同じ）。2026-12-13 に足した（段 F1-1c、D-171）。足す前の動作は `any`",
        default: "\"any\"",
        related: &["kita.ron_on_kita", "yakuman.kokushi_ron_on_ankan"],
        play: true,
    },
    // ---- F. draws
    Item {
        key: "draws.kyushu_kyuhai",
        title: "九種九牌",
        kind: b(
            "第1ツモで么九牌が9種以上あれば流局を宣言できる（鳴き・北抜きの前）",
            "九種九牌の流局なし",
        ),
        desc: "",
        default: "true",
        related: &["draws.abortive_renchan", "kita.breaks_first_turn"],
        play: true,
    },
    Item {
        key: "draws.suukaikan",
        title: "四槓散了",
        kind: b(
            "2人以上で合わせて4回槓したら、4回目の槓の後の打牌が通った時点で流局",
            "四槓散了なし（槓は合わせて4回まで）",
        ),
        desc: "",
        default: "true",
        related: &["wall.rinshan_max", "draws.suukaikan_ron_only"],
        play: true,
    },
    Item {
        key: "draws.suukaikan_ron_only",
        title: "四槓散了になる打牌への鳴き",
        kind: b(
            "4回目の槓の後の打牌では、ロンだけを聞く（ポン・チー・大明槓は出さない）。ロンがなければその打牌で流局",
            "ロンのほかに鳴きも聞く（鳴いても流局の判定が先なので何も起きない）",
        ),
        desc: "`draws.suukaikan` が true のときだけ効く。どちらの値でも局の結果は同じで、出す選択肢だけが違うので、打ち方には効かない（観測のルール設定に入れない）",
        default: "true",
        related: &["draws.suukaikan"],
        play: false,
    },
    Item {
        key: "draws.kita_after_fourth_kan_aborts",
        title: "四槓散了の後の北抜き",
        kind: b(
            "2人以上で合わせて4回槓した後、後めくりのカンドラが残っていない時に宣言した北抜きが通ったら（北へのロンがなければ）、そこで四槓散了",
            "北抜きでは流局しない（4回目の槓の後の打牌が通った時点で流局）",
        ),
        desc: "`draws.suukaikan` が true のときだけ効く。後めくりのカンドラが残っている時（大明槓・加槓の嶺上ツモの直後）の北抜きでは流局しない",
        default: "true",
        related: &["draws.suukaikan", "kita.mode"],
        play: true,
    },
    Item {
        key: "draws.all_riichi",
        title: "全員の立直（四家立直・三家立直）",
        kind: b(
            "全員が立直したら、最後の立直が成立した時点で流局",
            "流局しない",
        ),
        desc: "",
        default: "false",
        related: &["draws.abortive_renchan"],
        play: true,
    },
    Item {
        key: "draws.same_wind_discards",
        title: "第1打が全員同じ風牌（四風連打）",
        kind: b(
            "鳴き・北抜きのない第1巡で全員の第1打が同じ風牌なら流局",
            "流局しない",
        ),
        desc: "",
        default: "false",
        related: &["draws.abortive_renchan"],
        play: true,
    },
    Item {
        key: "draws.all_ron",
        title: "放銃者以外の全員のロン（三家和・三麻のダブロン）",
        kind: b(
            "放銃者以外の全員がロンしたら和了にせず流局",
            "流局にしない（`calls.max_ron` まで和了）",
        ),
        desc: "",
        default: "false",
        related: &["calls.max_ron"],
        play: true,
    },
    Item {
        key: "draws.abortive_renchan",
        title: "途中流局の連荘",
        kind: b(
            "途中流局は親の連荘（本場を1つ積む）",
            "途中流局は親流れ（本場は積む）",
        ),
        desc: "九種九牌・四槓散了・全員立直・四風連打・全員のロンの流局",
        default: "true",
        related: &[],
        play: true,
    },
    Item {
        key: "draws.nagashi_mangan",
        title: "流し満貫",
        kind: b(
            "荒牌流局のとき、河が么九牌だけで鳴かれていない人は満貫（ツモ和了と同じ払い方）を受け取る",
            "流し満貫なし",
        ),
        desc: "本場・供託は動かない。成立したら聴牌料のやりとりはしない（majiang-core と同じ）。連荘の判定はふつうの荒牌流局と同じ",
        default: "true",
        related: &["points.tsumo_payment"],
        play: true,
    },
    Item {
        key: "draws.nagashi_value",
        title: "流しの役の大きさ",
        kind: Kind::Enum(NagashiValue::VALUES),
        desc: "`draws.nagashi_mangan = true` のときだけ効く。払い方（`draws.nagashi_payment`）・本場・供託・自分の鳴きの扱いは流し満貫と同じキー。成立したら聴牌料のやりとりはしない。フィーバーは `yakuman`（FS §3「流し役満」、Q-B6：役満のツモと同じく 40 点ずつ 2 人から、ノーテン罰符はしない）。2026-12-14 に足した（段 F1-2）。足す前の動作は `mangan`",
        default: "\"mangan\"",
        related: &[
            "draws.nagashi_mangan",
            "points.scoring",
            "yakuman.han_value",
        ],
        play: true,
    },
    Item {
        key: "draws.nagashi_payment",
        title: "流し満貫の払い方",
        kind: Kind::Enum(NagashiPayment::VALUES),
        desc: "",
        default: "\"as_tsumo\"",
        related: &["draws.nagashi_mangan", "points.tsumo_payment"],
        play: true,
    },
    Item {
        key: "draws.nagashi_pays_honba",
        title: "流し満貫の本場",
        kind: b(
            "本場をツモ和了と同じく受け取る（流し満貫が2人以上なら親から順で最初の人だけ）",
            "本場は払わない",
        ),
        desc: "",
        default: "false",
        related: &["draws.nagashi_mangan"],
        play: true,
    },
    Item {
        key: "draws.nagashi_takes_kyotaku",
        title: "流し満貫の供託",
        kind: b(
            "場の供託を受け取る（2人以上なら親から順で最初の人だけ）",
            "供託は場に残す（次の和了者が受け取る）",
        ),
        desc: "",
        default: "false",
        related: &["draws.nagashi_mangan"],
        play: true,
    },
    Item {
        key: "draws.nagashi_with_own_calls",
        title: "自分が鳴いた流し満貫",
        kind: b(
            "自分がポン・チー・大明槓・加槓をしていても成立する（成立しないのは捨て牌を鳴かれたときと、么九牌以外を切ったとき）",
            "自分が鳴いたら成立しない（暗槓・北抜きは鳴きに数えない）",
        ),
        desc: "",
        default: "true",
        related: &["draws.nagashi_mangan"],
        play: true,
    },
    Item {
        key: "draws.renchan",
        title: "連荘の条件",
        kind: Kind::Enum(Renchan::VALUES),
        desc: "",
        default: "\"tenpai\"",
        related: &["table.oorasu_stop"],
        play: true,
    },
    Item {
        key: "draws.keishiki_tenpai",
        title: "形式聴牌",
        kind: Kind::Enum(KeishikiTenpai::VALUES),
        desc: "荒牌流局の聴牌の判定（聴牌料・連荘・流局時の手牌の公開に使う）。立直できるかの聴牌の判定には使わない",
        default: "\"no_pure_karaten\"",
        related: &["points.noten_penalty_total"],
        play: true,
    },
    Item {
        key: "draws.noten_declaration",
        title: "ノーテン宣言",
        kind: b(
            "荒牌流局のとき、聴牌の人は「ノーテン」と宣言して手牌を伏せられる（聴牌料・連荘はノーテン扱い）",
            "聴牌なら必ず聴牌扱い",
        ),
        desc: "",
        default: "false",
        related: &["points.noten_penalty_total"],
        play: true,
    },
    // ---- G'. yaku
    Item {
        key: "yaku.chiitoi_quads",
        title: "4 枚使いの七対子",
        kind: int(0, 13, "翻"),
        desc: "同じ種類の 4 枚を七対子の 2 組に数え、その種類 1 つごとにこの翻を七対子の 2 翻に足す。0 なら 4 枚使いは七対子にならない。2026-12-14 に足した（段 F1-2）。足す前の動作は 0",
        default: "0",
        related: &["tiles.seven_as_nine"],
        play: true,
    },
    Item {
        key: "yaku.han.chanta_closed",
        title: "混全帯么九の翻（門前）",
        kind: int(0, 13, "翻"),
        desc: "混全帯么九の門前の翻（Q-B1「必ずカスタマイズできるように」）。2026-12-14 に足した（段 F1-2）。足す前の動作は 2",
        default: "2",
        related: &["yaku.han.chanta_open"],
        play: true,
    },
    Item {
        key: "yaku.han.chanta_open",
        title: "混全帯么九の翻（副露）",
        kind: int(0, 13, "翻"),
        desc: "混全帯么九の副露の翻（Q-B1「必ずカスタマイズできるように」）。2026-12-14 に足した（段 F1-2）。足す前の動作は 1",
        default: "1",
        related: &["yaku.han.chanta_closed"],
        play: true,
    },
    Item {
        key: "yaku.han.junchan_closed",
        title: "純全帯么九の翻（門前）",
        kind: int(0, 13, "翻"),
        desc: "純全帯么九の門前の翻（Q-B1「必ずカスタマイズできるように」）。2026-12-14 に足した（段 F1-2）。足す前の動作は 3",
        default: "3",
        related: &["yaku.han.junchan_open"],
        play: true,
    },
    Item {
        key: "yaku.han.junchan_open",
        title: "純全帯么九の翻（副露）",
        kind: int(0, 13, "翻"),
        desc: "純全帯么九の副露の翻（Q-B1「必ずカスタマイズできるように」）。2026-12-14 に足した（段 F1-2）。足す前の動作は 2",
        default: "2",
        related: &["yaku.han.junchan_closed"],
        play: true,
    },
    Item {
        key: "yaku.han.honroutou_closed",
        title: "混老頭の翻（門前）",
        kind: int(0, 13, "翻"),
        desc: "混老頭の門前の翻（Q-B1「必ずカスタマイズできるように」）。2026-12-14 に足した（段 F1-2）。足す前の動作は 2",
        default: "2",
        related: &["yaku.han.honroutou_open"],
        play: true,
    },
    Item {
        key: "yaku.han.honroutou_open",
        title: "混老頭の翻（副露）",
        kind: int(0, 13, "翻"),
        desc: "混老頭の副露の翻（Q-B1「必ずカスタマイズできるように」）。2026-12-14 に足した（段 F1-2）。足す前の動作は 2",
        default: "2",
        related: &["yaku.han.honroutou_closed"],
        play: true,
    },
    Item {
        key: "yaku.extra_yakuman",
        title: "足した役満",
        kind: Kind::EnumSet(ExtraYakuman::VALUES),
        desc: "FS §3 の特殊役（どれも役満）。`chiitoi_three_quads` は `yaku.chiitoi_quads` が 1 以上のときだけ。2026-12-14 に足した（段 F1-2）。足す前の動作は空",
        default: "[]",
        related: &["yaku.chiitoi_quads", "tiles.seven_as_nine"],
        play: true,
    },
    Item {
        key: "yaku.riichi_only_ron_yakuman",
        title: "リーチのみの出和了は役満",
        kind: b(
            "ロンで、翻の合計（ドラ・裏ドラ・一発を含む）が 1 で役が立直だけの和了を役満（役 `riichi_only`）にする",
            "リーチのみの出和了も 1 翻",
        ),
        desc: "FS §3。アリスで 1 ヒットでもしたら 1 翻に戻す（段 F1-3）。フィーバーは true。2026-12-14 に足した（段 F1-2）。足す前の動作は false",
        default: "false",
        related: &["points.one_han_promote_to"],
        play: true,
    },
    // ---- G. yakuman
    Item {
        key: "yakuman.composite",
        title: "役満の複合",
        kind: b("複数の役満を足す（ダブル役満など）", "役満は1つだけ数える"),
        desc: "",
        default: "true",
        related: &["yakuman.double_special"],
        play: true,
    },
    Item {
        key: "yakuman.double_special",
        title: "ダブル役満の役",
        kind: b(
            "四暗刻単騎・国士無双十三面待ち・純正九蓮宝燈・大四喜を2倍役満にする",
            "すべてシングル役満",
        ),
        desc: "",
        default: "false",
        related: &["yakuman.composite"],
        play: true,
    },
    Item {
        key: "yakuman.pao",
        title: "包（責任払い）の対象",
        kind: Kind::EnumSet(PaoYaku::VALUES),
        desc: "包の人はツモなら対象の額をツモの支払いの合計（ツモ損なら北家の分を除いた額）で全額、ロンなら `yakuman.pao_ron_split` に従って払う。対象の額は `yakuman.pao_scope`",
        default: "[\"daisangen\", \"daisuushii\"]",
        related: &[
            "yakuman.pao_ron_split",
            "yakuman.pao_scope",
            "yakuman.pao_honba",
        ],
        play: true,
    },
    Item {
        key: "yakuman.pao_ron_split",
        title: "包のロンの払い",
        kind: b("放銃者と包の人が半分ずつ払う", "放銃者が全額払う"),
        desc: "責任払いの対象の額（`yakuman.pao_scope`）について。対象外の額は放銃者が払う",
        default: "true",
        related: &["yakuman.pao", "yakuman.pao_scope"],
        play: true,
    },
    Item {
        key: "yakuman.pao_scope",
        title: "複合役満の責任払いの範囲",
        kind: Kind::Enum(PaoScope::VALUES),
        desc: "包の役満にほかの役満が複合したとき（例：大三元＋字一色）",
        default: "\"full\"",
        related: &["yakuman.pao", "yakuman.pao_ron_split"],
        play: true,
    },
    Item {
        key: "yakuman.pao_honba",
        title: "包のときの積み棒",
        kind: Kind::Enum(PaoHonba::VALUES),
        desc: "",
        default: "\"pao\"",
        related: &["yakuman.pao_tsumo_honba", "points.honba_ron"],
        play: true,
    },
    Item {
        key: "yakuman.pao_tsumo_honba",
        title: "包の人が払うツモの積み棒の額",
        kind: Kind::Enum(PaoTsumoHonba::VALUES),
        desc: "包の人がツモの積み棒を払うとき（`yakuman.pao_honba = \"pao\"`、または `normal` でツモの全額が包の対象のとき）の額。本場の額がロン（`points.honba_ron`）とツモの合計で違うルールでだけ差が出る",
        default: "\"tsumo_total\"",
        related: &[
            "yakuman.pao_honba",
            "points.honba_ron",
            "points.honba_tsumo_each",
        ],
        play: true,
    },
    Item {
        key: "yakuman.kokushi_ron_on_ankan",
        title: "暗槓への国士無双のロン",
        kind: b(
            "他家の暗槓に国士無双でロンできる（槍槓）",
            "暗槓にはロンできない",
        ),
        desc: "",
        default: "false",
        related: &[],
        play: true,
    },
    Item {
        key: "yakuman.tenhou_win_tile",
        title: "天和の和了牌",
        kind: Kind::Enum(TenhouWinTile::VALUES),
        desc: "天和の符・役（四暗刻単騎・国士無双十三面待ち・純正九蓮宝燈など）を数えるときの和了牌。同じ点数なら第1ツモの牌、次に牌の順で先の牌",
        default: "\"best\"",
        related: &["yakuman.double_special"],
        play: false,
    },
    Item {
        key: "yakuman.han_value",
        title: "役満の翻（han_linear）",
        kind: int(1, 100, "翻"),
        desc: "`points.scoring = han_linear` での役満の翻（ダブル役満なし。ほかの役満と重なっても、この翻）。ドラは足さない（Q-A17）。フィーバーは 40。2026-12-14 に足した（段 F1-2）",
        default: "40",
        related: &["points.scoring", "yakuman.suuankou_han"],
        play: true,
    },
    Item {
        key: "yakuman.suuankou_han",
        title: "四暗刻の翻（han_linear）",
        kind: int(1, 100, "翻"),
        desc: "`han_linear` で、役満が四暗刻（単騎でない）だけのときの翻（FS §3。単騎は `yakuman.suuankou_han_tanki` で決まる）。フィーバーは 30。2026-12-14 に足した（段 F1-2）",
        default: "30",
        related: &["yakuman.han_value"],
        play: true,
    },
    Item {
        key: "yakuman.suuankou_han_tanki",
        title: "四暗刻単騎の翻（han_linear）",
        kind: b(
            "四暗刻単騎も `yakuman.suuankou_han` 翻（役満が四暗刻・四暗刻単騎だけのとき。ほかの役満と重なれば `yakuman.han_value`）",
            "四暗刻単騎は `yakuman.han_value` 翻",
        ),
        desc: "RULES_SOURCE_FEVER の元の文「4 アンコのみ 30」、オーナー 2026-12-18（D-174。§1 の書き直しの「単騎は 40」は使わない）。`fu_han` では使わない。フィーバーは `true`。2026-12-19 に足した。足す前の動作は `false`",
        default: "false",
        related: &["yakuman.suuankou_han", "yakuman.han_value"],
        play: true,
    },
    // ---- H. chips
    Item {
        key: "chips.enabled",
        title: "祝儀",
        kind: b(
            "祝儀あり。点数とは別の帳簿で枚数を数える（RL の報酬には入れない）",
            "祝儀なし（`chips.values` は使わない）",
        ),
        desc: "",
        default: "false",
        related: &["chips.values.point_value"],
        play: false,
    },
    Item {
        key: "chips.values.ippatsu",
        title: "一発の祝儀",
        kind: int(0, 100, "枚"),
        desc: "一発で和了したとき、支払う人1人あたり",
        default: "1",
        related: &["chips.enabled"],
        play: false,
    },
    Item {
        key: "chips.values.aka",
        title: "赤牌の祝儀",
        kind: int(0, 100, "枚"),
        desc: "和了した手の赤牌1枚あたり、支払う人1人あたり",
        default: "1",
        related: &["chips.values.aka_when_open"],
        play: false,
    },
    Item {
        key: "chips.values.ura",
        title: "裏ドラの祝儀",
        kind: int(0, 100, "枚"),
        desc: "裏ドラ1つあたり、支払う人1人あたり",
        default: "1",
        related: &["chips.enabled"],
        play: false,
    },
    Item {
        key: "chips.values.aka_when_open",
        title: "鳴いた手の祝儀",
        kind: b("副露していても赤牌の祝儀が付く", "門前のときだけ付く"),
        desc: "",
        default: "true",
        related: &["chips.values.aka"],
        play: false,
    },
    Item {
        key: "chips.values.yakuman_ron",
        title: "役満のロンの祝儀",
        kind: int(0, 100, "枚"),
        desc: "役満をロンしたとき、放銃者が払う枚数",
        default: "10",
        related: &["chips.values.kazoe_yakuman_counts"],
        play: false,
    },
    Item {
        key: "chips.values.yakuman_tsumo_each",
        title: "役満のツモの祝儀",
        kind: int(0, 100, "枚"),
        desc: "役満をツモしたとき、支払う人1人あたり",
        default: "5",
        related: &["chips.values.kazoe_yakuman_counts"],
        play: false,
    },
    Item {
        key: "chips.values.kazoe_yakuman_counts",
        title: "数え役満の役満祝儀",
        kind: b(
            "数え役満にも役満の祝儀が付く",
            "数え役満には役満の祝儀が付かない",
        ),
        desc: "",
        default: "false",
        related: &["points.kazoe_yakuman"],
        play: false,
    },
    Item {
        key: "chips.values.point_value",
        title: "祝儀1枚の点数換算",
        kind: int(0, 1_000_000, "点"),
        desc: "表示用。牌譜の `scores` には混ぜない（LOG_FORMAT §4.5）",
        default: "5000",
        related: &["chips.enabled"],
        play: false,
    },
    // ---- H'. rake
    Item {
        key: "rake.mode",
        title: "レーキ",
        kind: Kind::Enum(RakeMode::VALUES),
        desc: "局の終わりに、収入のあった人が場に払う点（FS §5）。払った点は持ち点から引き、誰も受け取らない（点数の合計が減る）。牌譜の `kyoku_end.rake`（レーキのあるルールの牌譜にだけ書く）。フィーバーは `income_tens`。2026-12-14 に足した（段 F1-2）。足す前の動作は `none`",
        default: "\"none\"",
        related: &["rake.min", "rake.unit", "rake.max"],
        play: true,
    },
    Item {
        key: "rake.min",
        title: "レーキの最低",
        kind: int(0, 1000, "点"),
        desc: "収入があれば最低これだけ払う。フィーバーは 1。2026-12-14 に足した（段 F1-2）",
        default: "1",
        related: &["rake.mode"],
        play: true,
    },
    Item {
        key: "rake.unit",
        title: "レーキの単位",
        kind: int(0, 1000, "点"),
        desc: "収入をこの点で割った商（切り捨て）を払う（例：10 なら 20〜29 点で 2 点）。0 なら `rake.min` だけ。フィーバーは 10。2026-12-14 に足した（段 F1-2）",
        default: "10",
        related: &["rake.mode"],
        play: true,
    },
    Item {
        key: "rake.max",
        title: "レーキの上限",
        kind: int(0, 1000, "点"),
        desc: "払う点の上限。フィーバーは 4。2026-12-14 に足した（段 F1-2）",
        default: "4",
        related: &["rake.mode"],
        play: true,
    },
    Item {
        key: "rake.fever_per_win",
        title: "フィーバーのレーキ（和了 1 回あたり）",
        kind: int(0, 1000, "点"),
        desc: "FS §5、Q-B4。フィーバーの人が 1 回以上和了した局では、その人のレーキは min(和了の回数 × この点, `rake.fever_max`)（`rake.min`・`unit`・`max` の代わり）。1 回も和了せずテンパイ賞を受け取ったときは通常のレーキ。`rake.mode = \"none\"` では使わない。フィーバーは 2。2026-12-15 に足した（段 F1-4）",
        default: "2",
        related: &["rake.mode", "rake.fever_max", "fever.trigger_sevens"],
        play: true,
    },
    Item {
        key: "rake.fever_max",
        title: "フィーバーのレーキの上限",
        kind: int(0, 1000, "点"),
        desc: "FS §5。`rake.fever_per_win` の上限。フィーバーは 10。2026-12-15 に足した（段 F1-4）",
        default: "10",
        related: &["rake.fever_per_win"],
        play: true,
    },
    // ---- H''. alice
    Item {
        key: "alice.enabled",
        title: "アリス／チューリップ",
        kind: b(
            "立直した人の和了（ロン・ツモ。ダブロンは 2 人とも同じ位置から）で、裏ドラの後に、カンドラの表示牌の左の列（槓がなければドラ表示牌の隣）の上段から順にツモ山をめくり、和了した手牌（手の中の牌・和了牌・暗槓・抜きドラ）と比べてヒットを数える。めくれるのはまだツモっていない列の上段だけ。めくった牌は動かさない",
            "アリスなし",
        ),
        desc: "FS §4、FA、Q-A3〜A6・A25・B9。判定は `alice.mode_*`、終わり方は `alice.fall_start`。1 枚ごとにヒットを足し、転落の判定で外れたら転落カウントを 1 減らし、−1 になったら（またはめくれる牌が尽きたら）終わり。`wall.layout = \"fixed_rinshan\"` と `points.scoring = \"han_linear\"` のときだけ（`Rules::validate`）。フィーバーは `true`。2026-12-14 に足した（段 F1-3）。足す前の動作は `false`",
        default: "false",
        related: &[
            "alice.mode_pocchi_ippatsu_tsumo",
            "alice.mode_ippatsu_tsumo",
            "alice.mode_other",
            "alice.fall_start",
        ],
        play: true,
    },
    Item {
        key: "alice.mode_pocchi_ippatsu_tsumo",
        title: "白ポッチの一発ツモのアリスの判定",
        kind: Kind::Enum(AliceMode::VALUES),
        desc: "パターン A（FS §4）。アリス：めくった牌と同じ牌の枚数（赤・虹・白ポッチは区別しない。フィ萬かバ萬がめくれたら手のフィ萬とバ萬の両方）。チューリップ：同じ種類で ±1（めくった牌も含む。数牌は 1 と 9 がつながる、東南西北・白發中の輪。`tiles.manzu = \"ones_sevens_fi_ba\"` なら、どの萬子がめくれても手の萬子全部）。フィーバーは `tulip_tulip`。2026-12-14 に足した（段 F1-3）",
        default: "\"tulip_tulip\"",
        related: &["alice.enabled"],
        play: true,
    },
    Item {
        key: "alice.mode_ippatsu_tsumo",
        title: "一発ツモのアリスの判定",
        kind: Kind::Enum(AliceMode::VALUES),
        desc: "パターン B（白ポッチ以外の一発ツモ。FS §4）。値の意味は `alice.mode_pocchi_ippatsu_tsumo`。フィーバーは `tulip_alice`。2026-12-14 に足した（段 F1-3）",
        default: "\"tulip_alice\"",
        related: &["alice.enabled"],
        play: true,
    },
    Item {
        key: "alice.mode_other",
        title: "そのほかの立直の和了のアリスの判定",
        kind: Kind::Enum(AliceMode::VALUES),
        desc: "パターン C（ロン・一発でないツモ。FS §4）。値の意味は `alice.mode_pocchi_ippatsu_tsumo`。フィーバーは `alice_alice`。2026-12-14 に足した（段 F1-3）",
        default: "\"alice_alice\"",
        related: &["alice.enabled"],
        play: true,
    },
    Item {
        key: "alice.fall_start",
        title: "転落カウントの初期値",
        kind: Kind::Enum(AliceFallStart::VALUES),
        desc: "FS §4「アガリ時の手牌（抜きドラ含む）にある虹ドラの枚数からスタート」。暗槓の虹 7 も数える（Q-A25 の A）。フィーバーは `rainbow_count`。2026-12-14 に足した（段 F1-3）",
        default: "\"rainbow_count\"",
        related: &["alice.enabled"],
        play: true,
    },
    Item {
        key: "alice.hits_on_yakuman",
        title: "役満の和了のアリスのヒット",
        kind: b(
            "役満の和了にもヒットの点を足す（例：立直した四暗刻単騎のロン 40 翻 × 2 ＋ 2 ヒット × 2 ＝ 84 点）",
            "役満の和了にはヒットの点を足さない（めくりはする）",
        ),
        desc: "Q-A18。リーチのみの出和了（`yaku.riichi_only_ron_yakuman`）は、ヒットが 1 以上なら役満でなくなり立直 1 翻（昇格なし）になる（FS §3）ので、このキーに関係しない。フィーバーは `true`。2026-12-14 に足した（段 F1-3）。足す前の動作は `false`（アリスがない）",
        default: "false",
        related: &["alice.enabled", "yaku.riichi_only_ron_yakuman"],
        play: true,
    },
    Item {
        key: "alice.on_riichi",
        title: "新しいアリス（立直して門前の和了）",
        kind: Kind::Enum(NewAlice::VALUES),
        desc: "新しいアリス（段 2 の T5、CUSTOM_TILES_PLAN §6.1）。立直して門前（暗槓だけの手も門前）の和了でアリスをめくるか・どの判定か（ヒットも転落も同じ判定）。転落カウントの初期値は手牌（手の中・和了牌・副露・抜いた牌）の効果 3 の数の合計。ヒットは祝儀だけ（`alice.hit_chips`、祝儀の種類 `alice_hit`）で点には足さない。めくる所は山の形ごと（§6.2、天鳳の山の形は §15.3）。`alice.enabled`（今のアリス）とは一緒に使えない（`Rules::validate`）。観測には入れず、`none` でない卓では学んだ AI を外す（mj-features の `NOT_OBSERVED`）。どれかが `none` でない卓の牌譜は版 1.0（LOG_FORMAT §3.1）。段 2 でカタログに入れた（ルールの木を読む所がカタログにないキーを断るため。Q-フィーバー-23、オーナー 2027-01-01）。2027-01-01 に足した。足す前の動作は `none`",
        default: "\"none\"",
        related: &[
            "alice.on_riichi",
            "alice.on_closed",
            "alice.on_open",
            "alice.hit_chips",
        ],
        play: true,
    },
    Item {
        key: "alice.on_closed",
        title: "新しいアリス（立直していない門前の和了）",
        kind: Kind::Enum(NewAlice::VALUES),
        desc: "新しいアリス（段 2 の T5、CUSTOM_TILES_PLAN §6.1）。立直していない門前の和了でアリスをめくるか・どの判定か（ヒットも転落も同じ判定）。転落カウントの初期値は手牌（手の中・和了牌・副露・抜いた牌）の効果 3 の数の合計。ヒットは祝儀だけ（`alice.hit_chips`、祝儀の種類 `alice_hit`）で点には足さない。めくる所は山の形ごと（§6.2、天鳳の山の形は §15.3）。`alice.enabled`（今のアリス）とは一緒に使えない（`Rules::validate`）。観測には入れず、`none` でない卓では学んだ AI を外す（mj-features の `NOT_OBSERVED`）。どれかが `none` でない卓の牌譜は版 1.0（LOG_FORMAT §3.1）。段 2 でカタログに入れた（ルールの木を読む所がカタログにないキーを断るため。Q-フィーバー-23、オーナー 2027-01-01）。2027-01-01 に足した。足す前の動作は `none`",
        default: "\"none\"",
        related: &[
            "alice.on_riichi",
            "alice.on_closed",
            "alice.on_open",
            "alice.hit_chips",
        ],
        play: true,
    },
    Item {
        key: "alice.on_open",
        title: "新しいアリス（副露した手の和了）",
        kind: Kind::Enum(NewAlice::VALUES),
        desc: "新しいアリス（段 2 の T5、CUSTOM_TILES_PLAN §6.1）。副露した手の和了でアリスをめくるか・どの判定か（ヒットも転落も同じ判定）。転落カウントの初期値は手牌（手の中・和了牌・副露・抜いた牌）の効果 3 の数の合計。ヒットは祝儀だけ（`alice.hit_chips`、祝儀の種類 `alice_hit`）で点には足さない。めくる所は山の形ごと（§6.2、天鳳の山の形は §15.3）。`alice.enabled`（今のアリス）とは一緒に使えない（`Rules::validate`）。観測には入れず、`none` でない卓では学んだ AI を外す（mj-features の `NOT_OBSERVED`）。どれかが `none` でない卓の牌譜は版 1.0（LOG_FORMAT §3.1）。段 2 でカタログに入れた（ルールの木を読む所がカタログにないキーを断るため。Q-フィーバー-23、オーナー 2027-01-01）。2027-01-01 に足した。足す前の動作は `none`",
        default: "\"none\"",
        related: &[
            "alice.on_riichi",
            "alice.on_closed",
            "alice.on_open",
            "alice.hit_chips",
        ],
        play: true,
    },
    Item {
        key: "alice.hit_chips",
        title: "新しいアリスの 1 ヒットあたりの祝儀",
        kind: int(0, 100, "枚"),
        desc: "新しいアリス（`alice.on_*`）の 1 ヒットあたりの祝儀の枚数（祝儀の種類 `alice_hit`、足す段。効果 7 の掛ける段は掛かる。役満の和了でも数える。門前祝儀 `chips.values.aka_when_open = false` の卓では鳴いた手のヒットは祝儀にならない）。払う人はほかの祝儀と同じ。`chips.enabled = true` のときだけ効く。CUSTOM_TILES_PLAN §6.1、Q17・Q-フィーバー-21 の答え。2027-01-01 に足した。足す前の動作は 1（新しいアリスのない卓では使わない）",
        default: "1",
        related: &[
            "alice.on_riichi",
            "alice.on_closed",
            "alice.on_open",
            "chips.enabled",
        ],
        play: false,
    },
    // ---- H'''. fever
    Item {
        key: "fever.trigger_sevens",
        title: "フィーバーの発動（同じ種類の 7 の枚数）",
        kind: int(0, 14, "枚"),
        desc: "FS §6 の A、Q-A9。立直が成り立った時（宣言牌が通った時）の手（宣言牌を切った後の 13 枚 ＋ 暗槓の牌）に、同じ種類の 7（7m・7p・7s のどれか 1 種類。赤・虹・ふつうは区別しない）がこの枚数以上あればフィーバー。種類をまたいで合わせた枚数では発動しない（オーナー 2026-12-17。それまでは 3 種類の合計で数えていた）。フィーバーになる立直の宣言牌はポン・大明槓できない（ロンはできる。Q-A27 の B）。フィーバーの後、ほかの席はツモ切りだけ（和了・鳴き・立直・槓・抜きなし。Q-A10）、その局は流しなし（Q-A24）。0 なら 7 では発動しない。フィーバーは 3。2026-12-15 に足した（段 F1-4）。足す前の動作は 0",
        default: "0",
        related: &[
            "fever.trigger_nuki",
            "fever.double_two_sevens",
            "fever.double_both",
        ],
        play: true,
    },
    Item {
        key: "fever.trigger_nuki",
        title: "フィーバーの発動（抜いた牌）",
        kind: Kind::EnumSet(KitaTile::VALUES),
        desc: "FS §6 の B。立直が成り立った時に、その人が抜いた牌がこの牌をすべて含めばフィーバー（同じ牌を 2 つ書けば 2 枚。手の中の牌は数えない）。牌は `kita.tiles` の牌だけ（`Rules::validate`）。発動の後は `fever.trigger_sevens` と同じ。空なら抜いた牌では発動しない。フィーバーは `[\"1m\", \"1m\", \"3m\", \"5m\"]`（1m 2 枚 ＋ フィ萬 ＋ バ萬）。2026-12-15 に足した（段 F1-4）。足す前の動作は `[]`",
        default: "[]",
        related: &[
            "kita.tiles",
            "fever.trigger_sevens",
            "fever.double_all_nuki",
            "fever.double_both",
        ],
        play: true,
    },
    Item {
        key: "fever.double_both",
        title: "ダブルフィーバー（7 と抜いた牌の両方）",
        kind: b(
            "`fever.trigger_sevens` と `fever.trigger_nuki` の条件を両方満たしたらダブルフィーバー",
            "両方満たしてもダブルにしない",
        ),
        desc: "FS §6。発動の条件の両方のキーが要る（`Rules::validate`）。フィーバーは `true`。2026-12-15 に足した（段 F1-4）。足す前の動作は `false`",
        default: "false",
        related: &["fever.trigger_sevens", "fever.trigger_nuki"],
        play: true,
    },
    Item {
        key: "fever.double_two_sevens",
        title: "ダブルフィーバー（2 種類の 7）",
        kind: b(
            "7m・7p・7s のうち 2 種類以上が、それぞれ `fever.trigger_sevens` 枚以上ならダブルフィーバー（赤・虹は区別しない）",
            "2 種類の 7 でもダブルにしない",
        ),
        desc: "FS §6「異なる種類の 7 をそれぞれ 3 枚以上」、Q-B9。`fever.trigger_sevens` が要る（`Rules::validate`）。フィーバーは `true`。2026-12-15 に足した（段 F1-4）。足す前の動作は `false`",
        default: "false",
        related: &["fever.trigger_sevens"],
        play: true,
    },
    Item {
        key: "fever.double_all_nuki",
        title: "ダブルフィーバー（抜きドラを全部抜く）",
        kind: b(
            "`kita.tiles` の牌を山にある枚数ぶん全部抜いていたらダブルフィーバー（フィーバーの牌では 1m 4・フィ萬 2・バ萬 2 の 8 枚）",
            "全部抜いてもダブルにしない",
        ),
        desc: "FS §6「全 8 枚の抜きドラをすべて抜く」。`fever.trigger_nuki` が要る（`Rules::validate`）。フィーバーは `true`。2026-12-15 に足した（段 F1-4）。足す前の動作は `false`",
        default: "false",
        related: &["fever.trigger_nuki", "kita.tiles"],
        play: true,
    },
    Item {
        key: "fever.tenpai_bonus_each",
        title: "フィーバーのテンパイ賞",
        kind: int(0, 1000, "点"),
        desc: "FS §6、Q-A12。フィーバーの局が荒牌で終わり、フィーバーの人が 1 回も和了していなければ、ほかの人それぞれからこの点を受け取る。フィーバーの局はノーテン罰符なし（和了していてもいなくても）。フィーバーの人の和了は自動（ツモ・ロンとも選択肢 1 つ）で、和了しても局は続き（ツモ和了は和了牌をツモ切り、ロンは打った人の下家のツモへ）、フィーバーの人はフリテンにならない。フィーバーは 5。2026-12-15 に足した（段 F1-4）",
        default: "5",
        related: &[
            "fever.trigger_sevens",
            "fever.trigger_nuki",
            "rake.fever_per_win",
        ],
        play: true,
    },
    Item {
        key: "fever.double_sangen_as_pocchi",
        title: "ダブルフィーバーの三元牌",
        kind: b(
            "ダブルフィーバーの人が三元牌（白・發・中）をツモったら、白ポッチをツモったのと同じに自動でツモ和了する（和了牌の選び方は `pocchi.auto_tsumo_after_riichi`）",
            "三元牌はふつうの牌",
        ),
        desc: "FS §6、Q-A11 の A。一発ツモのアリスの判定は、ツモった牌が白ポッチそのものなら `alice.mode_pocchi_ippatsu_tsumo`、ほかの三元牌なら `alice.mode_ippatsu_tsumo`。和了した後、ツモった牌をツモ切りして局が続く。`fever.double_*` のどれかが要る（`Rules::validate`）。フィーバーは `true`。2026-12-15 に足した（段 F1-4）。足す前の動作は `false`",
        default: "false",
        related: &[
            "pocchi.auto_tsumo_after_riichi",
            "fever.double_both",
            "fever.double_two_sevens",
            "fever.double_all_nuki",
        ],
        play: true,
    },
    Item {
        key: "fever.promote_on_kita",
        title: "立直の後の抜きでの昇格",
        kind: b(
            "立直が成り立った後の抜きで発動の条件を満たしたら、抜きが通った時にフィーバーに昇格する（フィーバーの人がダブルの条件を満たしたらダブルに）",
            "フィーバーは立直の宣言の時の手だけで決める",
        ),
        desc: "RULES_SOURCE_FEVER §6「リーチ中に抜きドラを新規に抜いたところでリーチがフィーバーリーチに昇格することもあり得る」、オーナー 2026-12-18。昇格を起こした抜きには牌譜の `kita.fever` の印が付く。抜きがロン（国士無双）されたら昇格しない（宣言牌がロンされた時と同じ）。補充のツモから、フィーバーの和了・ほかの席のツモ切りだけになる。フィーバーは `true`。2026-12-18 に足した。足す前の動作は `false`",
        default: "false",
        related: &[
            "fever.trigger_nuki",
            "fever.double_both",
            "fever.double_all_nuki",
        ],
        play: true,
    },
    Item {
        key: "fever.auto_kan_kita",
        title: "フィーバーの人の暗槓・抜きは自動",
        kind: b(
            "フィーバーの人は、できる暗槓を必ず行い、抜きドラの牌を必ず抜く（選択肢を 1 つにする）",
            "フィーバーの人は暗槓・抜きを選べる",
        ),
        desc: "RULES_SOURCE_FEVER §6「誰も選択の余地がない」、オーナー 2026-12-18。暗槓は立直中の暗槓の決まり（`riichi.ankan_after_riichi`）でできるものだけ。抜きドラの牌は暗槓できない（`kita.ankan_north = false`）ので、2 つが同時に出ることはない。フィーバーは `true`。2026-12-18 に足した。足す前の動作は `false`",
        default: "false",
        related: &["riichi.ankan_after_riichi", "fever.promote_on_kita"],
        play: true,
    },
    // ---- H''''. pocchi
    Item {
        key: "pocchi.auto_tsumo_after_riichi",
        title: "白ポッチの自動のツモ和了",
        kind: b(
            "立直した人が白ポッチをツモったら、選択肢を出さずにツモ和了する。和了牌は、和了の形になる牌のすべて（手の中に 4 枚ある種類の 5 枚目も）のうち、裏ドラ・アリスまで数えた点が一番高い牌（同じなら牌の番号の小さい方）",
            "白ポッチはふつうの白（立直の後も自動で和了しない）",
        ),
        desc: "FS §2、Q-A8 の B・C、Q-A29。選んだ和了牌は、その種類に赤があれば（`tiles.red_fives`・`tiles.red_sevens` が 1 以上）赤、なければふつうの牌（虹にはしない）。アリスも選んだ牌で数える。フィーバー中のほかの席はツモ切りだけなので和了しない（Q-A10）。`tiles.pocchi` が 1 以上要る（`Rules::validate`）。フィーバーは `true`。2026-12-15 に足した（段 F1-4）。足す前の動作は `false`",
        default: "false",
        related: &[
            "tiles.pocchi",
            "fever.double_sangen_as_pocchi",
            "alice.mode_pocchi_ippatsu_tsumo",
        ],
        play: true,
    },
    Item {
        key: "pocchi.win_tile",
        title: "白ポッチの和了牌の決め方",
        kind: Kind::Enum(PocchiWinTile::VALUES),
        desc: "白ポッチ（ダブルフィーバーの人の三元牌も）として和了するときの和了牌。候補（和了の形になる牌のすべて、5 枚目も）と赤の印（Q-A29）は変わらない。RULES_SOURCE_FEVER の元の文「裏ドラまでの打点で決め、決まらない時だけアリスで」、オーナー 2026-12-18（D-174）。フィーバーは `\"points_then_alice\"`。2026-12-19 に足した。足す前の動作は `\"max_with_alice\"`",
        default: "\"max_with_alice\"",
        related: &[
            "pocchi.auto_tsumo_after_riichi",
            "fever.double_sangen_as_pocchi",
        ],
        play: true,
    },
    // ---- I. log_visibility
    Item {
        key: "log_visibility.ankan",
        title: "暗槓の公開",
        kind: Kind::Enum(AnkanVisibility::VALUES),
        desc: "本PJの牌譜の設定で、サービスのルールではない（LOG_FORMAT §5）",
        default: "\"open\"",
        related: &[],
        play: false,
    },
    Item {
        key: "log_visibility.ryukyoku_reveal",
        title: "流局時の手牌の公開",
        kind: Kind::Enum(RyukyokuReveal::VALUES),
        desc: "本PJの牌譜の設定で、サービスのルールではない（LOG_FORMAT §4.4）",
        default: "\"tenpai_only\"",
        related: &[],
        play: false,
    },
    // ---- J. time
    Item {
        key: "time.enabled",
        title: "持ち時間",
        kind: b(
            "持ち時間あり。1手ごとに `time.per_action` を使い、使い切ったら予備 `time.reserve` を減らす。予備は対局の始めに満タンで、局をまたいで持ち越す（局の始めに戻さない）。予備もなくなったら時間切れ：打牌ならツモ切り（ポンの直後でツモ牌がないときは手牌の一番右の切れる牌、切れない抜きドラを引いたときはその牌を抜いて新しい1手を数える）、鳴き・ロン・ツモ和了を聞かれている場面なら見送り（持ち越しと時間切れの動きはキーにしない固定の決まり）",
            "持ち時間なし（`time.per_action`・`time.reserve` は使わない）",
        ),
        desc: "対戦だけで使う。時間を数えるのは対戦の画面の局を進める側で、エンジンと学習は使わない（D-168）",
        default: "false",
        related: &["time.per_action", "time.reserve"],
        play: false,
    },
    Item {
        key: "time.per_action",
        title: "1手ごとの持ち時間",
        kind: Kind::Seconds { max: 6_000 },
        desc: "1回の判断ごとに使える時間。聞かれるたびに戻る（抜き・槓の後も）。余っても予備には足さない。`3.0`・`2.5`・`3` のように書く（中では 0.1 秒を 1 とする整数）。`0.0` なら初めから予備を使う",
        default: "0.0",
        related: &["time.enabled"],
        play: false,
    },
    Item {
        key: "time.reserve",
        title: "予備の時間",
        kind: Kind::Seconds { max: 36_000 },
        desc: "1人ごとに、対局（半荘など）を通して使える予備の合計。`0.0` なら予備なし",
        default: "0.0",
        related: &["time.enabled"],
        play: false,
    },
    // 2026-12-28（CUSTOM_TILES_PLAN §14、オーナー）：カタログの末尾に置く（観測の rules_ext の今の 95 列の並びを変えず、96 列目にする。案 B）
    Item {
        key: "calls.furiten_tsumo",
        title: "フリテンの時のツモ和了",
        kind: b(
            "フリテンでもツモ和了できる",
            "フリテンアガリ禁止：捨て牌のフリテン・立直の後の見逃しのフリテンの間は、ツモ和了もできない（ロンは今までどおりできない）",
        ),
        desc: "要件 3 版 §2.6・CUSTOM_TILES_PLAN §14、オーナー 2026-12-28。同巡のフリテン（ロンできる牌を見送った）は、ツモ和了については自分のツモの時点で解ける（その後の自分のツモで和了できる。ロンについては自分の打牌まで続く今のまま。Q42）。捨て牌のフリテンや立直の後の見逃しが同時にあれば和了できない。フィーバーの人はフリテンにならないので和了できる。流局の聴牌は変えない。2026-12-28 に足した。足す前の動作は `true`",
        default: "true",
        related: &[
            "riichi.furiten_riichi",
            "riichi.auto_win_after_riichi",
            "calls.furiten_on_yakuless_pass",
            "kita.furiten",
        ],
        play: true,
    },
    // ---- スピードアップモード（2027-01-02、オーナーの答え Q-フィーバー-31）。末尾に置く（観測の rules_ext の並びを変えない）
    Item {
        key: "speed.enabled",
        title: "スピードアップモード",
        kind: b(
            "鳴き・ロンの返事を待たずに、打牌から `speed.draw_delay_ms` たつと次の人がツモる。ほかの人の鳴き・ロンは、次の人が打つまで受け付ける（遅れたロンは見逃し）。鳴きが通ると、次の人がもうツモった牌（まだなら山の次の牌）は予告牌になり、その人の次のツモで引く",
            "今のまま（全員の返事がそろってから次の人がツモる）",
        ),
        desc: "並べて進めるのは、通っても何も起きない打牌だけ（立直の宣言牌・後めくりのカンドラが残る打牌・通ると途中流局になる打牌・河底の打牌、加槓・暗槓・北抜きへの応答は今と同じ順）。エンジンは時刻を持たず、局を進める側が受け付けた順に `Kyoku::submit` で渡す。オンの卓の牌譜は行 `yokoku` と `tsumo.yokoku` を持つ（LOG_FORMAT）。観測には入れず、オンの卓では学んだ AI を外す（mj-features の `NOT_OBSERVED`）。2027-01-02 に足した。足す前の動作は `false`",
        default: "false",
        related: &["speed.draw_delay_ms"],
        play: true,
    },
    Item {
        key: "speed.draw_delay_ms",
        title: "打牌から次のツモまで（ミリ秒）",
        kind: int(0, 5000, "ミリ秒"),
        desc: "スピードアップモードで、打牌が画面に見えてから次の人にツモらせるまで。10 きざみ（validate が断る）。数えるのは局を進める側で、エンジンは読まない。`speed.enabled = false` の間は読まない。2027-01-02 に足した。足す前の動作は `200`",
        default: "200",
        related: &["speed.enabled"],
        play: false,
    },
];

pub fn item(key: &str) -> Option<&'static Item> {
    CATALOG.iter().find(|i| i.key == key)
}

/// 数値の項目が範囲内かを確かめる（[`Rules::validate`] から呼ぶ）。
pub fn range_errors(rules: &Rules) -> Vec<String> {
    let t = rules_to_table(rules);
    let mut errs = Vec::new();
    for it in CATALOG {
        let v = lookup(&t, it.key);
        let check = |x: i64, min: i64, max: i64, errs: &mut Vec<String>| {
            if x < min || x > max {
                errs.push(format!("{} = {x} is out of range {min}..={max}", it.key));
            }
        };
        match (it.kind, v) {
            (Kind::Int { min, max, .. }, Some(toml::Value::Integer(x))) => {
                check(*x, min, max, &mut errs)
            }
            (Kind::Seconds { max }, Some(toml::Value::Float(x))) => {
                if *x > DeciSeconds(max).as_secs() {
                    let max = DeciSeconds(max);
                    errs.push(format!("{} = {x} is out of range 0.0..={max}", it.key));
                }
            }
            (Kind::IntPerRank { min, max, .. }, Some(toml::Value::Array(a))) => {
                for x in a.iter().filter_map(|x| x.as_integer()) {
                    check(x, min, max, &mut errs);
                }
            }
            _ => {}
        }
    }
    errs
}

/// 秒の項目が 0.1 の倍数で負でないか（`Rules` にする前の木で確かめる。数でない値はここでは見ず、読み込みのエラーになる）
pub fn seconds_errors(t: &toml::Table) -> Vec<String> {
    CATALOG
        .iter()
        .filter(|it| matches!(it.kind, Kind::Seconds { .. }))
        .filter_map(|it| {
            let x = match lookup(t, it.key)? {
                toml::Value::Float(x) => *x,
                toml::Value::Integer(x) => *x as f64,
                _ => return None,
            };
            DeciSeconds::from_secs(x).is_none().then(|| {
                format!(
                    "{} = {x} must be a non-negative multiple of 0.1 (seconds)",
                    it.key
                )
            })
        })
        .collect()
}

/// 既定値だけで作った `Rules`。
pub fn default_rules() -> Rules {
    let mut t = toml::Table::new();
    for it in CATALOG {
        let doc: toml::Table = format!("v = {}", it.default)
            .parse()
            .unwrap_or_else(|e| panic!("default of {}: {e}", it.key));
        set_key(&mut t, it.key, doc["v"].clone());
    }
    rules_from_table(t).expect("catalog defaults form valid rules")
}

/// `docs/spec/RULES_CATALOG.md` の本文。
pub fn render_markdown() -> String {
    let mut s = String::new();
    s.push_str("# RULES CATALOG — ルールの全項目\n\n");
    s.push_str(
        "<!-- このファイルは生成物。手で編集しない。`cargo run -p rules-catalog -- gen` で作り直す（CI の `rules-catalog -- check` で最新か確かめる） -->\n\n",
    );
    s.push_str("状態：D-025 に基づくルールの体系。**正は Rust の定義**（`crates/mj-core/src/rules.rs` の `Rules` と列挙型、`crates/mj-core/src/catalog.rs`）。\n\n");
    s.push_str("- キーは `rules/*.toml` と牌譜の `game_start.rules` で同じ\n");
    s.push_str("- **既定値**はメインのプリセット（天鳳三麻相当、D-011）の値。プリセットはすべての項目に値を書く（`docs/spec/RULES_PRESETS.md`）\n");
    s.push_str("- テスト対応表：`fixtures/rules/coverage.toml`。下の「値」の行ごとに、その分岐を確かめるテストを対応付ける（数値の項目は1つ以上）\n");
    s.push_str("- 「打ち方」：打ち方に効く項目（RL の観測のルール設定に入れる。D-042）。全項目に必須の印（`Item::play`）で、付け忘れはコンパイルエラーになる\n\n");
    let total_values: usize = CATALOG.iter().map(|i| i.kind.coverage_values().len()).sum();
    s.push_str(&format!(
        "項目数：**{}**、テスト対応表の行数（項目 × 値）：**{}**\n\n",
        CATALOG.len(),
        total_values
    ));
    for sec in SECTIONS {
        s.push_str(&format!("## {}\n\n", sec.title));
        s.push_str("| キー | 名前 | 型 | 取りうる値と意味 | 既定値 | 打ち方 | 関連項目 |\n|---|---|---|---|---|---|---|\n");
        for it in CATALOG
            .iter()
            .filter(|i| i.key.split('.').next() == Some(sec.prefix))
        {
            let values = match it.kind {
                Kind::Bool { on, off } => format!("`true`：{on}<br>`false`：{off}"),
                Kind::Int { min, max, unit } => format!("{min}〜{max}（{unit}）"),
                Kind::Seconds { max } => format!("0.0〜{}（秒、0.1 刻み）", DeciSeconds(max)),
                Kind::IntPerRank { min, max, unit } => {
                    format!("各要素 {min}〜{max}（{unit}）。1位から順に人数分")
                }
                Kind::Enum(v) | Kind::EnumSet(v) => v
                    .iter()
                    .map(|(k, d)| format!("`{k}`：{d}"))
                    .collect::<Vec<_>>()
                    .join("<br>"),
                Kind::TileRows => {
                    "牌の行（牌・色・枚数・効果）の列。空の列（`[]`）なら今の牌のキーで山を作る"
                        .to_string()
                }
            };
            let desc = if it.desc.is_empty() {
                String::new()
            } else {
                format!("<br>{}", it.desc)
            };
            let related = it
                .related
                .iter()
                .map(|r| format!("`{r}`"))
                .collect::<Vec<_>>()
                .join("<br>");
            s.push_str(&format!(
                "| `{}` | {}{} | {} | {} | `{}` | {} | {} |\n",
                it.key,
                it.title,
                desc,
                it.kind.type_name(),
                values.replace('|', "\\|"),
                it.default,
                if it.play { "効く" } else { "—" },
                related
            ));
        }
        s.push('\n');
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_equal_main_preset() {
        assert_eq!(default_rules(), presets::tenhou_sanma());
    }

    #[test]
    fn catalog_keys_are_unique_and_related_keys_exist() {
        let mut seen = std::collections::BTreeSet::new();
        for it in CATALOG {
            assert!(seen.insert(it.key), "duplicate {}", it.key);
            for r in it.related {
                assert!(item(r).is_some(), "{}: unknown related {r}", it.key);
            }
            assert!(
                SECTIONS
                    .iter()
                    .any(|s| it.key.starts_with(&format!("{}.", s.prefix))),
                "{} has no section",
                it.key
            );
        }
    }

    #[test]
    fn enum_values_round_trip_through_serde() {
        // カタログに載せた表記で各列挙値が読めること（rule_enum! の定義と食い違わない）
        fn check<T: serde::de::DeserializeOwned + Copy + PartialEq + std::fmt::Debug>(
            all: &[T],
            values: &[(&str, &str)],
            as_str: fn(T) -> &'static str,
        ) {
            assert_eq!(all.len(), values.len());
            for (v, (s, _)) in all.iter().zip(values) {
                assert_eq!(as_str(*v), *s);
                let t: toml::Table = format!("v = \"{s}\"").parse().unwrap();
                let back: T = t["v"].clone().try_into().unwrap();
                assert_eq!(back, *v);
            }
        }
        check(
            TsumoPayment::ALL,
            TsumoPayment::VALUES,
            TsumoPayment::as_str,
        );
        check(Kuikae::ALL, Kuikae::VALUES, Kuikae::as_str);
        check(WallLayout::ALL, WallLayout::VALUES, WallLayout::as_str);
        check(DeadTile::ALL, DeadTile::VALUES, DeadTile::as_str);
        check(
            KokushiOnlyTile::ALL,
            KokushiOnlyTile::VALUES,
            KokushiOnlyTile::as_str,
        );
        check(SevenSuit::ALL, SevenSuit::VALUES, SevenSuit::as_str);
        check(
            ExtraYakuman::ALL,
            ExtraYakuman::VALUES,
            ExtraYakuman::as_str,
        );
        check(
            KanDoraColumnDrawn::ALL,
            KanDoraColumnDrawn::VALUES,
            KanDoraColumnDrawn::as_str,
        );
        check(PaoYaku::ALL, PaoYaku::VALUES, PaoYaku::as_str);
        check(Scoring::ALL, Scoring::VALUES, Scoring::as_str);
        check(RakeMode::ALL, RakeMode::VALUES, RakeMode::as_str);
        check(AliceMode::ALL, AliceMode::VALUES, AliceMode::as_str);
        check(
            AliceFallStart::ALL,
            AliceFallStart::VALUES,
            AliceFallStart::as_str,
        );
        check(
            NagashiValue::ALL,
            NagashiValue::VALUES,
            NagashiValue::as_str,
        );
        check(Renchan::ALL, Renchan::VALUES, Renchan::as_str);
        check(
            RyukyokuReveal::ALL,
            RyukyokuReveal::VALUES,
            RyukyokuReveal::as_str,
        );
    }

    #[test]
    fn range_check_uses_catalog_bounds() {
        let r = presets::with(&presets::tenhou_sanma(), "[points]\nmin_han = 2");
        assert!(range_errors(&r).is_empty());
        let mut t = rules_to_table(&r);
        set_key(&mut t, "points.min_han", toml::Value::Integer(14));
        let e = rules_from_table(t).unwrap_err();
        assert!(format!("{e}").contains("points.min_han = 14"), "{e}");
    }
}
