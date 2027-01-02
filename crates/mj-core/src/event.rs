//! 局のイベント（牌譜の1行に当たる、整形前のデータ）。
//!
//! JSON への整形は `mj-log` が行う（CLAUDE.md：ログの整形はコアの外）。
//! フィールドの意味は `docs/spec/LOG_FORMAT.md` §4。

use crate::tile::Tile;
use crate::yaku::YakuItem;

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    KyokuStart(Box<KyokuStart>),
    Tsumo {
        actor: u8,
        pai: Tile,
        rinshan: bool,
    },
    Dahai {
        actor: u8,
        pai: Tile,
        tsumogiri: bool,
    },
    /// スピードアップモードの予告牌の取り置き（`speed.enabled` の卓だけ。牌譜の行 `yokoku`）：鳴きが通って飛ばされた `actor` の次のツモの牌。
    /// `seen` ならその人がもうツモって見ていた牌（その前の `Tsumo` の牌が手から外れる）、そうでなければ山の次の牌
    Yokoku {
        actor: u8,
        pai: Tile,
        seen: bool,
    },
    Reach {
        actor: u8,
        /// この宣言がフィーバーになる立直のとき `Some(ダブルか)`（牌譜の `reach.fever`、LOG_FORMAT §4.7）。宣言牌がロンされたら、フィーバーには入らない
        fever: Option<bool>,
    },
    ReachAccepted {
        actor: u8,
        scores: Vec<i32>,
        kyotaku: u32,
        /// この立直でフィーバーに入ったとき `Some(ダブルか)`（F1-5a。牌譜の `reach_accepted.fever`、LOG_FORMAT §4.7）
        fever: Option<bool>,
    },
    Chi {
        actor: u8,
        target: u8,
        pai: Tile,
        consumed: Vec<Tile>,
    },
    Pon {
        actor: u8,
        target: u8,
        pai: Tile,
        consumed: Vec<Tile>,
    },
    Daiminkan {
        actor: u8,
        target: u8,
        pai: Tile,
        consumed: Vec<Tile>,
    },
    /// `tsumogiri`：D-146。直前にツモった牌（嶺上牌を含む）を槓に使った。卓で見える動きで、学習の入力には入れない（D-147）
    Ankan {
        actor: u8,
        consumed: Vec<Tile>,
        tsumogiri: bool,
    },
    /// `tsumogiri`：D-146。加えた牌が直前にツモった牌（嶺上牌を含む）
    Kakan {
        actor: u8,
        pai: Tile,
        consumed: Vec<Tile>,
        tsumogiri: bool,
    },
    /// `tsumogiri`：D-146。抜いた北が直前にツモった北（D-148：AI の `kita` はツモった牌が北ならツモった北）
    Kita {
        actor: u8,
        pai: Tile,
        tsumogiri: bool,
        /// この抜きが通ったらフィーバーに昇格する（`Some(ダブルか)`。立直の後の抜き、フィーバー中のダブルへの抜き。
        /// 牌譜の `kita.fever`、RULES_SOURCE_FEVER §6、オーナー 2026-12-18）。フィーバーのないルールではいつも None
        fever: Option<bool>,
    },
    Dora {
        dora_indicator: Tile,
    },
    Hora(Box<Hora>),
    Ryukyoku(Box<Ryukyoku>),
    KyokuEnd(Box<KyokuEnd>),
}

#[derive(Debug, Clone, PartialEq)]
pub struct KyokuStart {
    /// 場風（`E`/`S`/`W`/`N`）
    pub bakaze: Tile,
    /// その場の何局目か（1始まり）
    pub kyoku: u8,
    pub honba: u32,
    pub kyotaku: u32,
    pub oya: u8,
    pub scores: Vec<i32>,
    pub dora_indicator: Tile,
    pub tehais: Vec<Vec<Tile>>,
    pub pile: Vec<Tile>,
    pub dora_indicators: Vec<Tile>,
    pub ura_indicators: Vec<Tile>,
    /// 段 F1-1b：`wall.layout = "fixed_rinshan"` の嶺上牌の別の列（引く順）。今の形では空（牌譜には書かない。LOG_FORMAT §4.2）
    pub rinshan: Vec<Tile>,
}

/// 副露の表示（`hora.hand.melds`）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MeldView {
    /// `chi` / `pon` / `daiminkan` / `kakan` / `ankan`
    pub kind: &'static str,
    pub pai: Option<Tile>,
    pub consumed: Vec<Tile>,
    pub target: Option<u8>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Hora {
    pub actor: u8,
    pub target: u8,
    pub pai: Tile,
    /// 和了牌を含まない門前の牌（整列済み）
    pub tehai: Vec<Tile>,
    pub melds: Vec<MeldView>,
    pub yaku: Vec<YakuItem>,
    pub han: u8,
    pub fu: u8,
    pub yakuman: u8,
    /// 点数の区分（`crate::yaku::Limit`。牌譜の `hora.limit`）
    pub limit: crate::yaku::Limit,
    /// 和了の点数（本場・供託を除いた、和了者が受け取る手の値）
    pub points: i64,
    pub ura_indicators: Vec<Tile>,
    /// 段 F1-3：アリスでめくった牌（めくった順）。アリスのあるルール（`alice.enabled`）の立直の和了だけ `Some`（めくれる牌がなければ空）。
    /// 牌譜の `hora.alice_flipped`
    pub alice_flipped: Option<Vec<Tile>>,
    /// アリスの判定の種類・ヒットの合計・1 枚ごとの結果（`alice_flipped` と同じときに `Some`。F1-5a、LOG_FORMAT §4.7）
    pub alice_mode: Option<crate::rules::AliceMode>,
    pub alice_hits: Option<u32>,
    pub alice_steps: Option<Vec<crate::alice::AliceStep>>,
    /// 実際に引いた牌。白ポッチ・三元牌を `pai` の牌として和了したときだけ（F1-5a）
    pub drawn: Option<Tile>,
    /// この和了の後も局が続くか。フィーバーの発動の条件があるルールだけ `Some`（F1-5a）
    pub continues: Option<bool>,
    /// 包（責任払い）の人
    pub pao: Option<u8>,
    pub deltas: Vec<i32>,
    pub scores: Vec<i32>,
}

/// 流局の理由（牌譜の `ryukyoku.reason`、LOG_FORMAT §4.4）。見分ける所は文字列で比べず、この型を `match` で全部書く
/// （`_` で受けない）：理由を足したとき、数え方を決めていない所が組み立てで落ちる（オーナー 2026-12-16）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum RyukyokuReason {
    Exhaustive,
    KyushuKyuhai,
    Suukaikan,
    AllRiichi,
    SameWindDiscards,
    AllRon,
    NagashiMangan,
    NagashiYakuman,
}

impl RyukyokuReason {
    /// 牌譜の値
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Exhaustive => "exhaustive",
            Self::KyushuKyuhai => "kyushu_kyuhai",
            Self::Suukaikan => "suukaikan",
            Self::AllRiichi => "all_riichi",
            Self::SameWindDiscards => "same_wind_discards",
            Self::AllRon => "all_ron",
            Self::NagashiMangan => "nagashi_mangan",
            Self::NagashiYakuman => "nagashi_yakuman",
        }
    }

    /// 荒牌流局（山を使い切った局の終わり。流しを含む）か。途中流局は `false`。統計・学習の「荒牌流局」はどれもこれで数える
    pub fn is_exhaustive(self) -> bool {
        match self {
            Self::Exhaustive | Self::NagashiMangan | Self::NagashiYakuman => true,
            Self::KyushuKyuhai
            | Self::Suukaikan
            | Self::AllRiichi
            | Self::SameWindDiscards
            | Self::AllRon => false,
        }
    }
}

impl std::fmt::Display for RyukyokuReason {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Ryukyoku {
    pub reason: RyukyokuReason,
    /// 九種九牌の宣言者（九種九牌のときだけ）
    pub actor: Option<u8>,
    pub tenpai: Vec<bool>,
    /// 全員の門前の手牌（公開範囲は mj-log の redact が決める）
    pub hands: Vec<Vec<Tile>>,
    pub deltas: Vec<i32>,
    /// テンパイ賞の点の動き（`deltas` に含む）。フィーバーに入った局だけ `Some`（動きがなければ全員 0。F1-5a、LOG_FORMAT §4.7）
    pub tenpai_bonus: Option<Vec<i32>>,
    pub scores: Vec<i32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChipItem {
    pub seat: u8,
    /// `ippatsu` / `aka` / `ura` / `yakuman`。牌の設定の卓（段 2 の T4）は、効果の番号表の `chip_kind`（`tile`・`score_digit`・`tile_mul`）も
    pub kind: &'static str,
    pub count: u32,
    /// 効いた牌（牌の設定の卓の `tile` だけ。今の種類は None）
    pub pai: Option<crate::tile::Tile>,
    /// 掛けた倍率（`tile_mul` だけ：1 ＋ 効果 7 などの量の和。`count` は掛けて増えた分）
    pub mul: Option<u32>,
    /// 数えた和了者の持ち点（`score_digit` だけ。和了の前の点）
    pub score: Option<i32>,
    /// 持ち点の数字の一番大きいもの（`score_digit` だけ。`count` ＝ `digit` × 効いた牌の数）
    pub digit: Option<u32>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct KyokuEnd {
    /// `hora` / `ryukyoku`
    pub reason: &'static str,
    /// レーキ（席ごとの払った点。`rake.mode` が `none` なら None。段 F1-2）。`scores` はレーキを引いた後
    pub rake: Option<Vec<i32>>,
    pub scores: Vec<i32>,
    pub kyotaku: u32,
    pub honba_next: u32,
    pub renchan: bool,
    pub chip_deltas: Vec<i32>,
    pub chip_items: Vec<ChipItem>,
}
