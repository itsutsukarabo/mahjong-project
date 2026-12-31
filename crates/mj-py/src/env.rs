//! 多数の卓をまとめて進める RL 環境（Python に依らない本体。PyO3 の包みは `py.rs`）。
//!
//! - 卓ごとに対局（`Game`）を持ち、判断ポイント（D-022）ごとに観測（`mj_features::obs`、D-043）・合法手マスク（325）を返す
//! - 行動は判断ポイントの ID（`decision_id`）と行動の番号（ACTION_SPACE）で受け取る。ID で突き合わせ、並びに頼らない（CLAUDE.md）
//! - 卓の進行と観測づくりは rayon のスレッドプールで並列にする
//! - 乱数：牌山は `game_seed`（`chacha8-v1`）、報酬の抽選は `game_seed` と席から決まる（REWARD_CONFIG §5）。
//!   `game_seed` は環境のシードと「何局目か」（`game_index`。環境全体の通し番号）から決まるので、同じシード・同じ行動列なら同じ結果になる。
//!   新しい対局は卓の番号の順に通し番号を振る（並列の進み方に依らない）
//! - 再開（RL_TRAINING §3.2）：`first_game_index` から番号を振り直す。進行中の対局は保存しない
//! - 評価（RL_TRAINING §6）：`schedule` に対局（`game_id`・`game_seed`・ボットの席）の一覧を渡すと、その順に対局を始め、
//!   一覧が尽きた卓は休む（`is_done`）
//! - ボットの席（RuleBot、D-052 の評価の最低ライン）の判断は Rust の中で決め、Python には返さない
//! - 対局が終わると報酬（抽選したプリセットで計算）・席ごとの打ち方の統計・イベント列の上限超えの数を返し、その卓で次の対局を始める

use mj_bots::RuleBot;
use mj_bots::stats::{SeatStats, game_seat_stats};
use mj_core::action::Action;
use mj_core::game::{Game, TableState, WallSource};
use mj_core::rules::Rules;
use mj_features::obs::{EVENT_FIELDS, Observer};
use mj_features::reward::{Preset, RewardSpec};
use mj_features::wide::{is_wide, wide_action_to_id, wide_id_to_action};
use mj_features::{ActionId, action_to_id, id_to_action};
use rayon::prelude::*;
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};

/// 時間の内訳（秒の累計、壁時計）：局の進行（行動の検査・`Game::step`・ボット・新しい対局）、観測づくり、行列への詰め直し
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Timing {
    pub advance: f64,
    pub observe: f64,
    pub pack: f64,
}

/// 評価などで決めた対局（`schedule`）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GameSpec {
    pub game_id: i64,
    pub game_seed: u64,
    /// 席ごとに RuleBot が打つか（全員がボットの対局は作れない）
    pub bots: Vec<bool>,
    /// 牌譜の `players[].name`（席ごとの打ち手。`None` なら `seat{n}`／`rulebot`）
    pub names: Option<Vec<String>>,
    /// まだ誰も見ていない山の牌を混ぜ直す（D-093）：(ツモ山の先頭から引いた枚数, 末尾から引いた嶺上の枚数, めくれた表示牌の枚数, 混ぜる種)。
    /// `game_seed` の1局目の牌山から、配牌・引いた牌・めくれた表示牌の位置はそのままにして、残り（ツモ山の残り・めくれていない表示牌・
    /// 裏ドラ表示牌）だけを並べ替えた牌山で打つ（1局戦だけ）
    pub reshuffle: Option<(u64, u64, u64, u64)>,
    /// 席ごとの観測の足した配列の版（0 = なし、2 = OBS_V2、3 = 版 3。OBS_V3_DESIGN §J.2）。`None` なら `EnvConfig` の `obs_x`・`obs_x3`。
    /// 物差しの対局で、古いモデルの席だけ版 2 を作る（評価は対局ごとに席の並びを回すので、対局ごとに渡す）
    pub obs_x: Option<Vec<u8>>,
    /// 局の始まりの状態（CURRICULUM_V2 §14 の `starts`・`start_bag`。`Game::from_state`、FEVER_RULES_PLAN §22.7）。`None` なら東 1 局から（今まで）。
    /// `reshuffle` と一緒には使わない（東 1 局の山が前提）
    pub start: Option<TableState>,
}

/// 牌山のうち、まだ誰も見ていない牌（ツモ山の `front` から末尾の `back_used` 枚の手前まで・`revealed` 枚目より後のドラ表示牌・
/// 裏ドラ表示牌）を、種 `seed` で並べ替える（D-093）。配牌・引いた牌・めくれた表示牌の位置は変えない
pub fn reshuffle_wall(
    wall: &mut mj_core::wall::Wall,
    front: usize,
    back_used: usize,
    revealed: usize,
    seed: u64,
) {
    use rand_core::SeedableRng;
    let end = wall.pile.len() - back_used;
    let mut slots: Vec<&mut mj_core::tile::Tile> = Vec::new();
    for t in &mut wall.pile[front..end] {
        slots.push(t);
    }
    for t in wall.dora_indicators.iter_mut().skip(revealed) {
        slots.push(t);
    }
    for t in &mut wall.ura_indicators {
        slots.push(t);
    }
    let mut tiles: Vec<mj_core::tile::Tile> = slots.iter().map(|t| **t).collect();
    let mut rng = rand_chacha::ChaCha8Rng::seed_from_u64(seed);
    for i in (1..tiles.len()).rev() {
        let j = mj_core::wall::uniform_below(&mut rng, (i + 1) as u32) as usize;
        tiles.swap(i, j);
    }
    for (s, t) in slots.into_iter().zip(tiles) {
        *s = t;
    }
}

/// RuleBot の席の判断（`record_logs` のときだけ記録する。注釈のキーと選んだ行動、LOG_FORMAT §6）
#[derive(Debug, Clone)]
pub struct BotDecision {
    pub kyoku_idx: i32,
    pub event_idx: i32,
    pub seat: u8,
    pub decision: String,
    pub choices: Vec<String>,
}

/// 環境の設定
#[derive(Debug, Clone)]
pub struct EnvConfig {
    pub rules: Rules,
    pub num_tables: usize,
    pub seed: u64,
    /// 0 なら論理コア数
    pub threads: usize,
    pub reward: RewardSpec,
    /// 対局ごとに全情報版の牌譜（JSONL）を返す
    pub record_logs: bool,
    /// イベント列の長さの上限（D-045：1局 192）。超えた行は先頭から上限までを入れ、`events_overflow` に印を付けて
    /// 件数を数え、警告を出す（古いイベントを黙って捨てることはしない）
    pub max_events: usize,
    /// 最初の対局の通し番号（再開のとき、保存した `next_game_index` を渡す）
    pub first_game_index: u64,
    /// 決めた対局の一覧（`None` なら通し番号から牌山を作り続ける）
    pub schedule: Option<Vec<GameSpec>>,
    /// 観測の確かめ用に、行ごとにエンジンの値を返す（`debug_hand`・`debug_melds`・`debug_cand_shanten`）。学習では使わない
    pub debug_obs: bool,
    /// OBS_V2：観測の新しい版の足した配列（`state_x`・`events_x`・`tile_x`・`act_x`）も作る（`Observer::observe_with_x`）。
    /// false なら今までと同じ（足した配列は空）
    pub obs_x: bool,
    /// 観測の版 3 の足した配列（`state_x3`・`tile_ids3`・`tile_x3`・`act_x3`、`Observer::observe_with_x3`。OBS_V3_DESIGN §J）を全部の席で作る。
    /// `obs_x` と両方は立てない（席ごとに分けるときは `GameSpec::obs_x`）
    pub obs_x3: bool,
    /// 放銃の打点の翻の段の答え（CURRICULUM_V2 §9.2、D-100 の答えのデータ。入力には入れない）を作る（`Batch::han_step`）。false なら作らない（今まで）
    pub label_han_step: bool,
    /// CURRICULUM_V2 §5：3 着確定の和了の印（`Batch::skip_win`、`Kyoku::ai_skip_win`）を作り、RuleBot の席はその和了をしない。
    /// 呼ぶ側が「天鳳の報酬で学んでいる」（§5 の条件 1）ときだけ立てる。`mask`・牌譜は変えない。false なら今まで
    pub skip_win: bool,
    /// CURRICULUM_V2 §14 の 2：始まりの状態の袋（`schedule` がないとき）。対局の通し番号 g ごとに `splitmix64(seed ^ g)` で 1 つ引く
    /// （同じ番号ならいつも同じ状態。再開しても変わらない）。`None` なら東 1 局から（今まで）
    pub start_bag: Option<Vec<TableState>>,
    /// CURRICULUM_V2 §14 の 3：(場風, その場の何局目か〔0 始まり〕)。始めてから局が替わってその局の始まりになった時点で卓を閉じる
    /// （連荘の間は続く。その前に対局が終われば普通の終局）。閉じた卓は `Finished::stopped` にその時の状態を付ける
    pub stop_at: Option<(u8, u8)>,
    /// フィーバーの観測の版 2 の足した配列 `fever_opp`（`Batch::fever_opp`、広い卓だけ。Q-学習-5 の答え、オーナー 2026-12-31）を返す。
    /// `fever_x` とほかの欄は変えない。false なら今まで
    pub fever_opp: bool,
}

impl EnvConfig {
    pub fn new(rules: Rules, num_tables: usize, seed: u64, reward: RewardSpec) -> Self {
        Self {
            rules,
            num_tables,
            seed,
            threads: 0,
            reward,
            record_logs: false,
            max_events: mj_features::obs::MAX_EVENTS,
            first_game_index: 0,
            schedule: None,
            debug_obs: false,
            obs_x: false,
            obs_x3: false,
            label_han_step: false,
            skip_win: false,
            start_bag: None,
            stop_at: None,
            fever_opp: false,
        }
    }
}

/// 判断ポイントのまとまり（行は卓の番号・席の順）
#[derive(Debug, Clone, Default)]
pub struct Batch {
    pub decision_id: Vec<i64>,
    pub table: Vec<i64>,
    pub seat: Vec<i8>,
    pub game_id: Vec<i64>,
    /// 注釈のキー（LOG_FORMAT §6）：対局の中の局の番号と、判断ポイントの直前のイベントの番号
    pub kyoku_idx: Vec<i32>,
    pub event_idx: Vec<i32>,
    /// 自分のシャンテン数（`Observation::shanten`）
    pub shanten: Vec<i8>,
    /// 行：判断のときの供託（局の始まりの供託 ＋ この局で出た立直棒。③ の注釈の着順の予測で流局の次の局の供託に使う、2026-12-10）
    pub kyotaku_now: Vec<i32>,
    /// 行 × policy の次元
    pub policy: Vec<f32>,
    /// 行 × max_events × EVENT_FIELDS（足りない分は -1）
    pub events: Vec<i16>,
    pub events_len: Vec<i32>,
    /// イベント列が上限を超えた行（D-045）
    pub events_overflow: Vec<bool>,
    /// 行 × 行動の数（[`VecEnv::num_actions`]：ふつうのルールは 325、広い卓〔フィーバー〕は 370）
    pub mask: Vec<bool>,
    /// 行 × critic の次元
    pub critic: Vec<f32>,
    /// 行 × aux の次元（補助タスクのラベル）
    pub aux: Vec<f32>,
    /// 行 × `CAND_X`（打牌・ポン・見送りの候補ごとの特徴、D-083・D-084・D-087）
    pub cand_x: Vec<f32>,
    /// 枝分かれの卓の行なら、枝分かれのもとの判断ポイントの ID（D-099。学習の行に入れない）。ふつうの卓は -1
    pub branch_of: Vec<i64>,
    /// 枝分かれの卓の行の繰り返しの番号（共通乱数に使う。D-093）。ふつうの卓は -1
    pub branch_rep: Vec<i32>,
    /// 枝分かれの卓の行の候補の番号（`branch` に渡した候補の並び。検品の分岐で「ポン＋打牌」を分けるのに使う、2026-12-11）。ふつうの卓は -1
    pub branch_cand: Vec<i32>,
    /// D-105：行 × `CAND_WAIT_SLOTS`、候補ごとの後の形の待ち（牌の種類のビット。見えている情報だけ）
    pub cand_waits: Vec<i64>,
    /// D-100 の答えのデータ（隠れた情報。学習の損失だけに使う）：行 × 34、その種類の牌を今切ったら他家がロンできるか
    /// （`Kyoku::deal_in_kinds`。打牌の判断でない行も同じ計算）
    pub deal_in: Vec<f32>,
    /// D-151：行 × `OPP_FACTS`（相手ごとの見えている事実。予測の頭だけが読む）
    pub opp_facts: Vec<f32>,
    pub opp_facts_ext: Vec<f32>,
    /// D-151：行 × `TABLE_FACTS`（卓の見えている事実）
    pub table_facts: Vec<f32>,
    /// F1-5b：行 × `FEVER_X`（広い卓だけ。ほかは空）
    pub fever_x: Vec<f32>,
    /// 行 × `FEVER_OPP`（広い卓で `EnvConfig::fever_opp` のときだけ。ほかは空）
    pub fever_opp: Vec<f32>,
    /// OBS_V2（`obs_x` のときだけ）：行 × `STATE_X`・行 × max_events（`events` と同じ位置、足りない分は 0）・行 × `TILE_X`・行 × `ACT_X`
    pub state_x: Vec<f32>,
    pub events_x: Vec<i16>,
    pub tile_x: Vec<f32>,
    pub act_x: Vec<f32>,
    /// 版 3（OBS_V3_DESIGN §J、版 3 の席があるときだけ。ほかの版の行は 0）：行 × `STATE_X3`・行 × `TILE_X3_ROWS` の候補の牌の番号（足りない分は −1）・
    /// 行 × `TILE_X3_ROWS` × 行の欄（足りない分は 0）・行 × 枠 × `ACT_X3_PER`。`events_x` は版 2 と同じ配列を使う
    pub state_x3: Vec<f32>,
    pub tile_ids3: Vec<i8>,
    pub tile_x3: Vec<f32>,
    pub act_x3: Vec<f32>,
    /// 行ごとの足した配列の版（0・2・3）
    pub obs_ver: Vec<i8>,
    /// D-151 の答えのデータ（隠れた情報）：行 × 3（相対の席 1〜3）× 34、その種類の牌を今切ったらその相手がロンできるか（`Kyoku::ron_kinds_by`）
    pub ron_by: Vec<f32>,
    /// D-152 の答えのデータ（隠れた情報）：行 × 3（相対の席 1〜3）、ルールの聴牌か（`Kyoku::tenpai_by_rule`。いない席は 0）
    pub tenpai_rule: Vec<f32>,
    /// CURRICULUM_V2 §9.2 の答えのデータ（隠れた情報。`label_han_step` のときだけ、ほかは空）：行 × 3（相対の席 1〜3）× 37（牌の番号、赤を区別）。
    /// その牌（打牌・立直の宣言牌の選択肢にある牌）を今切ったら、その相手がロンしたときの翻の段（`Kyoku::deal_in_by` の `han_step`、1〜9）。
    /// 当たらないなら 0、答えのない所（選択肢にない牌・いない席・打牌の判断でない行）は −1
    pub han_step: Vec<i8>,
    /// CURRICULUM_V2 §5（`skip_win` のときだけ、ほかは空）：行ごとに、この判断の和了（ツモ・ロン）を AI の手から外すか。
    /// 0 外さない（和了の選択肢がない行も）、1 ツモ、2 ロン、3 北へのロン、4 槍槓（`SkipKind`）
    pub skip_win: Vec<i8>,
    /// `debug_obs` と `label_han_step` のときだけ：`han_step` と同じものを、`ron_kinds_by` で前に絞らずに全部の所で `deal_in_by` を呼んで作ったもの（絞りの確かめ用）
    pub debug_han_step_full: Vec<i8>,
    /// `debug_obs` のときだけ：行 × 34 のエンジンの手の中の牌（`Kyoku::concealed_counts`）
    pub debug_hand: Vec<u8>,
    /// `debug_obs` のときだけ：副露・暗槓の数（`Kyoku::melds` の長さ）
    pub debug_melds: Vec<u8>,
    /// `debug_obs` のときだけ：行 × 34、打牌の選択肢にある牌の種類ごとに、切った後のシャンテン数を
    /// エンジンの手（`debug_hand`）と mj-core の `ShantenCalc` で直接計算したもの（観測を作る処理を通さない）。候補でない種類は -2
    pub debug_cand_shanten: Vec<i8>,
    /// `debug_obs` のときだけ：同じく、普通の手（4面子1雀頭）だけのシャンテン数（七対子・国士無双を除く）
    pub debug_cand_shanten_std: Vec<i8>,
    /// `debug_obs` のときだけ：行 × `DEBUG_ANALYSIS` の局面の分析（mj-core の `kyoku::analysis`。並びは `debug_row` の説明）
    pub debug_analysis: Vec<f32>,
    /// この呼び出しの間に終わった対局
    pub finished: Vec<Finished>,
    /// 行 × 4（いない席は 0）：その局の始まりの持ち点（③、2026-12-10）
    pub kyoku_start_scores: Vec<i32>,
    /// 行 × 4（いない席は 0）：判断の時点の持ち点（2026-12-25、配信の注釈の「これからの見込み」：見込み − この局で今までに動いた点）
    pub scores_now: Vec<i32>,
    /// 行 × 5：その局の始まりの [場風（0 = 東）, 何局目（1 始まり）, 本場, 供託, 親]
    pub kyoku_start_info: Vec<i32>,
    /// この呼び出しの間に終わった局（ふつうの卓。枝分かれの卓は `Finished::kyoku_end`）
    pub kyoku_ends: Vec<KyokuEndRec>,
    /// 行 × 4：その席の報酬の正規化した順位点（1 位から）、行：持ち点の係数（正規化）、行：基準点（③ の V）
    pub reward_rank_points: Vec<f32>,
    pub reward_coef: Vec<f32>,
    pub reward_base: Vec<i32>,
    /// 行 × 4：卓の各席（席の番号の順、いない席は −1）の報酬のプリセットの番号（`mj_py.reward_presets` の並びの添え字。
    /// 注釈の全員の想定ポイント用、2026-12-11。学習の入力には使わない）
    pub reward_preset_ids: Vec<i32>,
}

/// 局の始まりの状態（③ の局ごとの報酬の V と、着順の予測の仕組みの入力。2026-12-10）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KyokuState {
    pub scores: Vec<i32>,
    /// 場風（0 = 東）
    pub bakaze: u8,
    /// その場の何局目か（1 始まり）
    pub kyoku: u8,
    pub honba: u32,
    pub kyotaku: u32,
    pub oya: u8,
}

fn kyoku_state_of(events: &[mj_core::event::Event]) -> KyokuState {
    match events.first() {
        Some(mj_core::event::Event::KyokuStart(k)) => KyokuState {
            scores: k.scores.clone(),
            bakaze: (k.bakaze.kind().index() - 27) as u8,
            kyoku: k.kyoku,
            honba: k.honba,
            kyotaku: k.kyotaku,
            oya: k.oya,
        },
        _ => panic!("kyoku starts with kyoku_start"),
    }
}

/// 終わった局の記録（2026-12-10、③）：始まりと終わりの状態、次の局の始まりの状態（終局なら None）、局の答え（和了した席・点数の移動・
/// 席ごとの役・荒牌流局の聴牌）。半荘の局の区切りの報酬 r_k ＝ V(次の局の始まり) − V(この局の始まり) と、予測の頭の局ごとの答えに使う
#[derive(Debug, Clone)]
pub struct KyokuEndRec {
    pub table: i64,
    pub game_id: i64,
    pub kyoku_idx: i32,
    pub start: KyokuState,
    pub scores_after: Vec<i32>,
    pub next: Option<KyokuState>,
    pub game_over: bool,
    pub winners: Vec<u8>,
    pub deltas: Vec<i32>,
    pub yaku_label: Vec<Option<Vec<u8>>>,
    pub exhaustive: bool,
    pub tenpai: Vec<bool>,
    /// 席ごと：この局でロンされた（放銃した）か（2026-12-11、検品の分岐の放銃率）
    pub dealt_in: Vec<bool>,
    /// 席ごと：和了したときのドラ・赤・裏・抜きドラの翻の合計（和了していなければ 0）
    pub dora_han: Vec<i32>,
    /// OBS_V2（B6 の 2、打点の区分の頭の答え）：席ごとの和了の区分（`hora.limit` から。0 満貫未満・1 満貫・2 跳満・3 倍満・4 三倍満・5 役満）。
    /// 和了していなければ −1。ダブロンは席ごとに別々に入る
    pub win_class: Vec<i8>,
}

fn kyoku_end_rec(
    t: &Table,
    k: &mj_core::kyoku::Kyoku,
    kyoku_idx: i32,
    next: Option<KyokuState>,
    n: u8,
) -> KyokuEndRec {
    use mj_core::event::Event;
    let ev = k.events();
    let start = kyoku_state_of(ev);
    let scores_after = ev
        .iter()
        .rev()
        .find_map(|e| match e {
            Event::KyokuEnd(x) => Some(x.scores.clone()),
            _ => None,
        })
        .expect("kyoku_end");
    let mut winners = Vec::new();
    let mut exhaustive = false;
    let mut tenpai = vec![false; usize::from(n)];
    let mut dealt_in = vec![false; usize::from(n)];
    let mut dora_han = vec![0i32; usize::from(n)];
    let mut win_class = vec![-1i8; usize::from(n)];
    for e in ev {
        match e {
            Event::Hora(h) => {
                winners.push(h.actor);
                win_class[usize::from(h.actor)] = mj_core::kyoku::limit_class(h.limit) as i8;
                if h.target != h.actor {
                    dealt_in[usize::from(h.target)] = true;
                }
                use mj_core::yaku::Yaku;
                dora_han[usize::from(h.actor)] += h
                    .yaku
                    .iter()
                    .filter(|y| matches!(y.yaku, Yaku::Dora | Yaku::Aka | Yaku::Ura | Yaku::Kita))
                    .map(|y| i32::from(y.han))
                    .sum::<i32>();
            }
            Event::Ryukyoku(r) if r.reason.is_exhaustive() => {
                exhaustive = true;
                tenpai = r.tenpai.clone();
            }
            _ => {}
        }
    }
    KyokuEndRec {
        table: t.idx as i64,
        game_id: t.game_id,
        kyoku_idx,
        deltas: scores_after
            .iter()
            .zip(&start.scores)
            .map(|(a, b)| a - b)
            .collect(),
        start,
        scores_after,
        game_over: next.is_none(),
        next,
        winners,
        yaku_label: yaku_labels(k, n),
        exhaustive,
        tenpai,
        dealt_in,
        dora_han,
        win_class,
    }
}

/// `game.step` の後：この step で終わった局の記録を卓に足す（`was_over`：step の前に終局していたか）
fn record_kyoku_ends(t: &mut Table, was_over: bool, n: u8) {
    let over_now = t.game.is_over() && !was_over;
    let mut list: Vec<&mj_core::kyoku::Kyoku> = t.game.recently_finished().iter().collect();
    if over_now {
        list.push(t.game.current_kyoku());
    }
    if list.is_empty() {
        return;
    }
    let c = t.game.kyokus().count();
    let last_ex = if t.game.is_over() { c } else { c - 1 };
    let first = last_ex - list.len();
    let mut recs = Vec::with_capacity(list.len());
    for (i, k) in list.iter().enumerate() {
        let next = if i + 1 < list.len() {
            Some(kyoku_state_of(list[i + 1].events()))
        } else if !t.game.is_over() {
            Some(kyoku_state_of(t.game.current_kyoku().events()))
        } else {
            None
        };
        recs.push(kyoku_end_rec(t, k, (first + i) as i32, next, n));
    }
    t.kyoku_ends.extend(recs);
}

/// 終わった対局の結果と報酬
#[derive(Debug, Clone)]
pub struct Finished {
    pub game_id: i64,
    pub game_seed: u64,
    pub table: i64,
    pub scores: Vec<i32>,
    pub ranks: Vec<u8>,
    /// 報酬なし（`reward = "none"`）は None（Python の dict にも鍵を置かない。読むと KeyError）
    pub rewards: Option<Vec<f32>>,
    pub rewards_normalized: Option<Vec<f32>>,
    /// 報酬の抽選の記録（席ごとのプリセット id。牌譜には書かない。REWARD_CONFIG §5）
    pub presets: Vec<&'static str>,
    pub kyokus: u32,
    /// 席ごとの打ち方の統計（`mj_bots::stats::SeatStats`）
    pub stats: Vec<SeatStats>,
    /// RuleBot が打った席
    pub bots: Vec<bool>,
    /// RuleBot の席の判断（`record_logs` のときだけ）
    pub bot_decisions: Vec<BotDecision>,
    /// 席ごとの、最後の局の終わりの鳴いた手の形（鳴いていなければ None。1局戦の統計用）
    pub open_end: Vec<Option<mj_core::kyoku::OpenHandEnd>>,
    /// この対局でイベント列が上限を超えた行の数（D-045）
    pub overflow: u32,
    pub log_jsonl: Option<String>,
    /// 半荘の枝分かれの卓（③）なら、その局の終わりの記録（局の終わりで終わる。対局は続いているので順位・報酬は 0）
    pub kyoku_end: Option<KyokuEndRec>,
    /// 枝分かれの卓なら、その情報（D-099）。局の終わりで終わる
    pub branch: Option<BranchInfo>,
    /// D-100 の答えのデータ：席ごとの、最後の局のあがり役（和了した席は和了の役、和了しなかった席は聴牌ならその形でつく役。
    /// 役の番号は `mj_core::yaku::Yaku` の並び（ドラ・赤・裏・北を除く 0〜45）の multi-hot。答えがない席（聴牌していない）は None
    pub yaku_label: Vec<Option<Vec<u8>>>,
    /// CURRICULUM_V2 §14 の 3：`stop_at` で閉じた卓なら、閉じた時の状態（閉じた局の始まり。`KyokuEndRec::next` と同じ形）。
    /// 対局は終わっていないので順位・報酬は 0、打ち方の統計は終わった局だけ
    pub stopped: Option<KyokuState>,
}

/// D-100 のあがり役の答えの次元（`Yaku` のドラより前の役の数）
pub const YAKU_LABELS: usize = mj_core::yaku::Yaku::Dora as usize;

fn yaku_labels(k: &mj_core::kyoku::Kyoku, n: u8) -> Vec<Option<Vec<u8>>> {
    use mj_core::event::Event;
    (0..n)
        .map(|s| {
            let won: Vec<mj_core::yaku::Yaku> = k
                .events()
                .iter()
                .filter_map(|e| match e {
                    Event::Hora(h) if h.actor == s => {
                        Some(h.yaku.iter().map(|y| y.yaku).collect::<Vec<_>>())
                    }
                    _ => None,
                })
                .next()
                .unwrap_or_default();
            let ys = if !won.is_empty() {
                Some(won)
            } else {
                k.tenpai_yaku(s)
            };
            ys.map(|ys| {
                let mut v = vec![0u8; YAKU_LABELS];
                for y in ys {
                    if (y as usize) < YAKU_LABELS {
                        v[y as usize] = 1;
                    }
                }
                v
            })
        })
        .collect()
}

/// D-107 の分析の1行：(行動の番号, 後の形の待ち（種類のビット）, 見えている牌から数えた待ちの残り, 引ける山の残り, 王牌の残り)
pub type WaitDetail = (i64, u64, u8, u8, u8);

/// 枝分かれの卓（D-099）：もとの判断ポイントの ID・判断した席・候補の番号・繰り返しの番号
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BranchInfo {
    pub parent: i64,
    pub seat: u8,
    pub cand: u32,
    pub rep: u32,
    /// 枝分かれした局（半荘ではこの局の終わりで終わる）
    pub kyoku_idx: i32,
}

struct Pending {
    decision_id: i64,
    seat: u8,
    choices: Vec<Action>,
}

struct Table {
    idx: usize,
    game_id: i64,
    game_seed: u64,
    game: Game,
    presets: Vec<&'static Preset>,
    bots: Vec<bool>,
    names: Option<Vec<String>>,
    /// 席ごとの足した配列の版（`GameSpec::obs_x`）
    obs_x: Option<Vec<u8>>,
    bot_decisions: Vec<BotDecision>,
    /// Python に返す判断ポイント（ボットでない席）
    pending: Vec<Pending>,
    /// 同じ場のボットの席の行動（Python の答えと合わせて進める）
    bot_actions: Vec<(u8, Action)>,
    next_decision: i64,
    /// 今の対局でイベント列が上限を超えた行の数
    overflow: u32,
    /// 新しい対局を待っている
    needs_game: bool,
    /// 決めた対局の一覧が尽きて休んでいる
    idle: bool,
    /// 対局を割り当てたばかり（まだ進めていない）
    fresh: bool,
    /// 枝分かれの卓（D-099）。局が終わったら消す（新しい対局は割り当てない）
    branch: Option<BranchInfo>,
    /// 観測を返す前に作った枝分かれの卓：次の `step` では進めず、答えも求めない（その次の観測から返す）
    hold: bool,
    /// CURRICULUM_V2 §7（オーナー 2026-12-18）：「ポン＋切る牌」の組の枝分かれの卓で、ポンした席が次に切る牌（席, 行動）。
    /// ポンが通った直後のその席の判断で、その行動を取る（Python には返さない）。ポンが通らなかったら捨てる
    then: Option<(u8, Action)>,
    /// まだ返していない、終わった局の記録（③、2026-12-10）
    kyoku_ends: Vec<KyokuEndRec>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EnvError {
    UnknownDecision(i64),
    Unanswered(i64),
    Duplicate(i64),
    BadAction {
        decision_id: i64,
        action: i64,
    },
    IllegalAction {
        decision_id: i64,
        action: String,
    },
    /// 枝分かれは1局戦だけ（局の終わりで終える。D-099）
    BranchNeedsSingleKyoku,
}

impl std::fmt::Display for EnvError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            EnvError::UnknownDecision(d) => write!(f, "unknown decision_id {d}"),
            EnvError::Unanswered(d) => write!(f, "decision_id {d} has no action"),
            EnvError::Duplicate(d) => write!(f, "decision_id {d} answered twice"),
            EnvError::BadAction {
                decision_id,
                action,
            } => {
                write!(
                    f,
                    "action id {action} out of range (decision {decision_id})"
                )
            }
            EnvError::IllegalAction {
                decision_id,
                action,
            } => {
                write!(f, "{action} is not legal at decision {decision_id}")
            }
            EnvError::BranchNeedsSingleKyoku => write!(f, "branch needs single-kyoku games"),
        }
    }
}

fn splitmix64(x: u64) -> u64 {
    let mut z = x.wrapping_add(0x9E37_79B9_7F4A_7C15);
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

/// 環境のシードと対局の通し番号から牌山のシードを作る
pub fn game_seed(seed: u64, game_index: u64) -> u64 {
    splitmix64(seed ^ splitmix64(game_index)) >> 1
}

thread_local! {
    /// スレッドごとの観測器とボット（シャンテン数の計算器の覚えを持つので卓ごとには作らない）。鍵はルールの指紋
    static WORKERS: RefCell<Vec<(String, Observer, RuleBot)>> = const { RefCell::new(Vec::new()) };
}

fn with_worker<R>(rules: &Rules, key: &str, f: impl FnOnce(&Observer, &RuleBot) -> R) -> R {
    WORKERS.with(|o| {
        let mut v = o.borrow_mut();
        if !v.iter().any(|(k, _, _)| k == key) {
            v.push((key.to_string(), Observer::new(rules), RuleBot::new(rules)));
        }
        let (_, obs, bot) = v.iter().find(|(k, _, _)| k == key).expect("worker");
        f(obs, bot)
    })
}

/// 1行分の観測
struct Row {
    decision_id: i64,
    table: i64,
    seat: i8,
    game_id: i64,
    kyoku_idx: i32,
    event_idx: i32,
    shanten: i8,
    kyotaku_now: u32,
    scores_now: [i32; 4],
    policy: Vec<f32>,
    events: Vec<[i16; EVENT_FIELDS]>,
    mask: Vec<bool>,
    critic: Vec<f32>,
    aux: Vec<f32>,
    cand_x: Vec<f32>,
    cand_waits: Vec<u64>,
    debug: Option<DebugRow>,
    branch_of: i64,
    branch_rep: i32,
    branch_cand: i32,
    deal_in: u64,
    opp_facts: Vec<f32>,
    opp_facts_ext: Vec<f32>,
    table_facts: Vec<f32>,
    /// F1-5b：広い卓だけ（ほかは空）
    fever_x: Vec<f32>,
    /// 広い卓だけ（ほかは空）
    fever_opp: Vec<f32>,
    /// OBS_V2（`obs_x` のときだけ。ほかは None）
    x: Option<mj_features::obs::ObservationX>,
    /// 版 3（その席が版 3 のときだけ）
    x3: Option<mj_features::obs::ObservationX3>,
    ron_by: [u64; 3],
    tenpai_rule: [bool; 3],
    /// `label_han_step` のときだけ（3 × 37）。ほかは空
    han_step: Vec<i8>,
    /// `debug_obs` と `label_han_step` のときだけ
    han_step_full: Vec<i8>,
    /// `skip_win` の値（`skip_win` のときだけ意味がある）
    skip_win: i8,
    /// その局の始まりの状態（③、2026-12-10）
    kyoku_start: KyokuState,
    /// その席の報酬のプリセット（正規化した順位点 4・持ち点の係数・基準点。REWARD_CONFIG §5。③ の V に使う）
    reward_in: mj_features::obs::RewardInput,
    /// 卓の各席の報酬のプリセットの番号（`mj_features::reward::PRESETS` の添え字、いない席は −1）
    preset_ids: [i32; 4],
    /// 集めたときの卓の位置（`tables` の添え字。枝分かれの卓は消えるので `table` とは別）
    pos: usize,
}

thread_local! {
    /// 観測の確かめ用のシャンテン数の計算器（`debug_obs` のときだけ作る）
    static DEBUG_CALC: RefCell<Option<mj_core::shanten::ShantenCalc>> = const { RefCell::new(None) };
}

/// エンジンの手から、打牌の選択肢の牌の種類ごとに切った後のシャンテン数を直接計算する（観測を作る処理を通さない）
fn debug_row(rules: &Rules, k: &mj_core::kyoku::Kyoku, seat: u8, choices: &[Action]) -> DebugRow {
    let hand = k.concealed_counts(seat);
    let melds = k.melds(seat).len() as u8;
    let mut cand = [-2i8; 34];
    let mut cand_std = [-2i8; 34];
    let mut ana = vec![0f32; DEBUG_ANALYSIS];
    // 2026-12-28：後ろに足した [286, 320)（RECHECK_CORRECT_PLAN §8.13）。立直の候補にない牌・フィーバーのないルールは -1
    for x in &mut ana[286..320] {
        *x = -1.0;
    }
    let fever_view = rules.fever.enabled().then(|| k.seat_view(seat));
    let fever_cache = mj_features::fever_dist::FeverCache::new();
    DEBUG_CALC.with(|c| {
        let mut c = c.borrow_mut();
        let calc = c.get_or_insert_with(|| mj_core::shanten::ShantenCalc::new(rules.tiles.manzu));
        for a in choices {
            if let Action::Dahai { tile, .. } = a {
                let kind = tile.kind().index();
                if cand[kind] == -2 {
                    let mut h = hand;
                    h[kind] -= 1;
                    cand[kind] = calc.shanten(&h, melds);
                    cand_std[kind] = calc.shanten_standard(&h, melds);
                    // 切ったときの待ちの情報（聴牌でなければ残り -1）
                    let o = kind * 5;
                    match k.discard_wait_info(seat, tile.kind()) {
                        Some(w) => {
                            ana[o] = f32::from(w.remaining);
                            ana[o + 1] = f32::from(w.kinds);
                            ana[o + 2] = f32::from(w.dama_remaining);
                            ana[o + 3] = w.dama_points;
                            ana[o + 4] = w.riichi_points;
                            // 2026-12-25：後ろに足した [218, 252)：ダマのロンでちょうど 1 翻の待ちの残り
                            ana[218 + kind] = f32::from(w.dama_remaining_one_han);
                        }
                        None => ana[o] = -1.0,
                    }
                }
            }
            // 2026-12-26：後ろに足した [252, 286)：その牌で立直するとフィーバーが発動するか（0 なし・1 フィーバー・2 ダブル。エンジンの `fever_reach`）
            if let Action::Reach { tile, .. } = a {
                ana[252 + tile.kind().index()] = match k.fever_reach(seat, *a) {
                    None => 0.0,
                    Some(false) => 1.0,
                    Some(true) => 2.0,
                };
                // 2026-12-28：後ろに足した [286, 320)：その牌を切って立直した後の 13 枚の手で、フィーバーの道のり（mj_features::fever_dist）を
                // もう立直している手（riichi = true）として数えた抜きの欄 b_nuki（9 ＝ 届かない）。入力は観測の版 3 の fever_input と同じ作り方
                // （見えている枚数は席から見える枚数 − 手、副露・自分の抜いた牌・局のフィーバーが始まったか）
                if let Some(v) = fever_view.as_ref() {
                    ana[286 + tile.kind().index()] = f32::from(debug_b_nuki_after_reach(
                        rules,
                        v,
                        tile.kind(),
                        &fever_cache,
                    ));
                }
            }
            if let Action::Pon(t0, _) = a
                && ana[170] == 0.0
                && let Some(d) = k.pon_lookahead_detail(calc, seat, t0.kind())
            {
                let p = d.look;
                ana[170] = 1.0;
                ana[171] = f32::from(p.shanten);
                ana[172] = f32::from(p.ukeire);
                ana[173] = f32::from(p.wait_remaining);
                ana[174] = f32::from(u8::from(p.yaku_fixed));
                ana[175] = t0.kind().index() as f32;
                ana[214] = f32::from(d.best_dama_remaining);
                ana[215] = f32::from(d.any_dama_remaining);
                ana[216] = f32::from(d.tenpai_discards);
                ana[217] = f32::from(u8::from(d.tanyao_shape));
            }
        }
        let s = k.current_shape(calc, seat);
        ana[176] = f32::from(s.shanten);
        ana[177] = f32::from(s.ukeire);
    });
    let (rn, safe) = k.riichi_safe_mask(seat);
    ana[178] = f32::from(rn);
    for kk in 0..34 {
        ana[179 + kk] = f32::from(u8::from(safe & (1 << kk) != 0));
    }
    ana[213] = k.discards_of(seat) as f32;
    let mut out = [0u8; 34];
    out.copy_from_slice(&hand[..34]);
    (out, melds, cand, cand_std, ana)
}

/// 牌の種類 `kind` を切って立直した後の手の、フィーバーの道のりの抜きの欄（`b_nuki`、9 は届かない）。
/// 観測の版 3（`mj_features::obs::x3` の `fever_input`）と同じ入力で、`riichi` だけを true にする（RECHECK_CORRECT_PLAN §8.13）
pub(crate) fn debug_b_nuki_after_reach(
    rules: &Rules,
    v: &mj_core::kyoku::SeatView,
    kind: mj_core::tile::TileKind,
    cache: &mj_features::fever_dist::FeverCache,
) -> i8 {
    use mj_features::fever_dist::{FEVER_FIELD_NAMES, FeverDist, FeverInput};
    let mut hand = v.hand;
    hand[kind.index()] = hand[kind.index()].saturating_sub(1);
    // 自分の抜いた牌（`SeatView::nuki` と同じ：北以外は ext.pulled、北は kita − その合計）
    let mut nuki = v.ext.pulled;
    nuki[30] = v.kita.saturating_sub(nuki.iter().sum());
    let inp = FeverInput {
        rules,
        hand,
        sets: &v.sets,
        seen: std::array::from_fn(|i| v.seen[i].saturating_sub(hand[i])),
        nuki,
        riichi: true,
        fever_started: v.ext.fever.is_some(),
    };
    let b = FEVER_FIELD_NAMES
        .iter()
        .position(|n| *n == "b_nuki")
        .expect("b_nuki");
    FeverDist::with_cache(&inp, cache).all()[b]
}

/// 局面の分析の次元。並び：[0, 170) 牌の種類 k ごとに 5 つ（k を切ったときの待ちの残り枚数（聴牌でなければ -1）・待ちの種類の数・
/// ダマで和了できる残り枚数・ダマの点数・立直の点数）、[170, 176) ポンの先読み（ポンできるか・シャンテン数・受け入れ・待ちの残り・
/// 役が確定・ポンの牌の種類）、[176, 178) 今の形（シャンテン数・受け入れ）、178 立直している他家の数、[179, 213) その全員の現物、
/// 213 自分が切った牌の数、[214, 218) ポンの先読みの詳しい版（2026-12-12、無意味なポンの調べ：一番良い打牌の後の役の付く待ちの残り・
/// 聴牌になる打牌のうち役の付く待ちの残りの最大・聴牌になる打牌の数・タンヤオの形か）、[218, 252) 牌の種類 k ごとに、k を切ったときの
/// ダマで和了できる残りのうち、翻の合計（ドラ込み・昇格の前）がちょうど 1 の残り枚数（2026-12-25、フィーバーの立直の分け方。前の並びは変えない）、
/// [252, 286) 牌の種類 k ごとに、k を切って立直するとフィーバーが発動するか（0 なし・1 フィーバー・2 ダブル。立直の候補にない牌は 0。2026-12-26）、
/// [286, 320) 牌の種類 k ごとに、k を切って立直した後の手のフィーバーの道のりの抜きの欄（`b_nuki`、riichi = true。9 は昇格が届かない。
/// 立直の候補にない牌・フィーバーのないルールは -1。2026-12-28、RECHECK_CORRECT_PLAN §8.13）
pub const DEBUG_ANALYSIS: usize = 320;

/// 観測の確かめ用の行（手・副露の数・候補ごとの切った後のシャンテン数（最小・普通の手だけ）・局面の分析）
type DebugRow = ([u8; 34], u8, [i8; 34], [i8; 34], Vec<f32>);

pub struct VecEnv {
    cfg: EnvConfig,
    rules_key: String,
    pool: rayon::ThreadPool,
    tables: Vec<Table>,
    policy_dim: usize,
    /// 方策の入力の区画（名前・次元。OBSERVATION §2）
    policy_sections: Vec<(&'static str, usize)>,
    critic_dim: usize,
    aux_dim: usize,
    /// 次に始める対局の通し番号（`schedule` がないとき。再開に使う）
    next_game_index: u64,
    /// `schedule` の次に始める位置
    schedule_pos: usize,
    /// これまでにイベント列が上限を超えた行の数（D-045：学習の統計に残す）
    overflow_total: u64,
    /// 広い卓の番号のない合法手の数え（[`IdlessCounts`]）
    idless: IdlessCounts,
    /// 時間の内訳（秒の累計）
    timing: Timing,
    /// 作った時点でボットだけで終わった対局（最初の `observe` で返す）
    startup_finished: Vec<Finished>,
    /// 枝分かれの卓の数（判断ポイントの ID の区画に使う。D-099）
    branches_made: i64,
    /// 枝分かれを作った時点で終わった枝（次の `observe`／`step` で返す）
    branch_finished: Vec<Finished>,
    /// 観測の `rules_ext`（ルールが決まれば一定。`policy` には入れない。OBSERVATION §5.5）
    rules_ext: Vec<f32>,
    /// 版 2・版 3 の足した配列を返す席があるか（[`has_ver`]）
    vers: [bool; 2],
    /// 版 3 の `tile_x3` の行の欄の数・`act_x3` の枠の数
    x3_shape: (usize, usize),
    /// 版 3 の `state_x3` の長さ（広い卓はフィーバーの道のりの 11 欄が多い）
    x3_state: usize,
    /// 広い卓（フィーバーなど、`mj_features::wide`）か：行動の番号は 370（325〜369 は ACTION_SPACE §7）、`cand_x`・`cand_waits` は広い幅、
    /// `fever_x` を返す。CURRICULUM_V2 §17.2、オーナー 2026-12-21（ふつうのルールは今までと 1 ビットも変えない）
    wide: bool,
}

/// 席ごとの版がないときの足した配列の版
fn default_ver(cfg: &EnvConfig) -> u8 {
    if cfg.obs_x3 {
        3
    } else if cfg.obs_x {
        2
    } else {
        0
    }
}

/// 版 `v` の足した配列を返す席があるか（設定の既定の版か、決めた対局の一覧の席ごとの版）
fn has_ver(cfg: &EnvConfig, v: u8) -> bool {
    let spec = |g: &GameSpec| match &g.obs_x {
        Some(x) => x.contains(&v),
        None => default_ver(cfg) == v,
    };
    match &cfg.schedule {
        Some(s) => s.iter().any(spec),
        None => default_ver(cfg) == v,
    }
}

impl VecEnv {
    pub fn new(cfg: EnvConfig) -> Self {
        let pool = rayon::ThreadPoolBuilder::new()
            .num_threads(cfg.threads)
            .build()
            .expect("thread pool");
        assert!(!(cfg.obs_x && cfg.obs_x3), "obs_x and obs_x3 are exclusive");
        let rules_key = serde_json::to_string(&cfg.rules).expect("rules json");
        let obs = Observer::new(&cfg.rules);
        let layout = obs.layout();
        if let Some(s) = &cfg.schedule {
            let n = usize::from(cfg.rules.table.num_players);
            for g in s {
                assert_eq!(g.bots.len(), n, "bots per seat (game {})", g.game_id);
                assert!(!g.bots.iter().all(|&b| b), "all-bot game {}", g.game_id);
                if let Some(v) = &g.obs_x {
                    assert_eq!(v.len(), n, "obs_x per seat (game {})", g.game_id);
                    assert!(
                        v.iter().all(|x| matches!(x, 0 | 2 | 3)),
                        "obs_x is 0, 2 or 3 (game {})",
                        g.game_id
                    );
                }
                assert!(
                    g.start.is_none() || g.reshuffle.is_none(),
                    "start and reshuffle cannot be used together (game {})",
                    g.game_id
                );
                if let Some(st) = &g.start
                    && let Err(e) = st.check(&cfg.rules)
                {
                    panic!("start of game {}: {e}", g.game_id);
                }
                // 段 F1-1b：1 局戦の牌山の混ぜ直し（`reshuffle_wall`）は今の山の形だけ（fixed_rinshan の嶺上牌の別の列は混ぜない）
                assert!(
                    g.reshuffle.is_none()
                        || cfg.rules.wall.layout == mj_core::rules::WallLayout::DeadWallConstant,
                    "reshuffle needs wall.layout = dead_wall_constant (game {})",
                    g.game_id
                );
            }
        }
        if let Some(b) = &cfg.start_bag {
            assert!(!b.is_empty(), "start_bag is empty");
            assert!(
                cfg.schedule.is_none(),
                "start_bag is for games without a schedule"
            );
            for (i, st) in b.iter().enumerate() {
                if let Err(e) = st.check(&cfg.rules) {
                    panic!("start_bag[{i}]: {e}");
                }
            }
        }
        let has_start = cfg.start_bag.is_some()
            || cfg
                .schedule
                .as_ref()
                .is_some_and(|s| s.iter().any(|g| g.start.is_some()));
        // §22.7 の 2：始めの状態を渡した対局の牌譜は書かない
        assert!(
            !(has_start && cfg.record_logs),
            "starts/start_bag cannot be used with record_logs"
        );
        let tables = (0..cfg.num_tables)
            .map(|idx| Table {
                idx,
                game_id: 0,
                game_seed: 0,
                game: Game::new(cfg.rules.clone(), WallSource::Seed(0)),
                presets: Vec::new(),
                bots: Vec::new(),
                names: None,
                obs_x: None,
                bot_decisions: Vec::new(),
                pending: Vec::new(),
                bot_actions: Vec::new(),
                next_decision: (idx as i64) << 40,
                overflow: 0,
                needs_game: true,
                idle: false,
                fresh: false,
                branch: None,
                hold: false,
                then: None,
                kyoku_ends: Vec::new(),
            })
            .collect();
        let mut env = Self {
            rules_key,
            pool,
            tables,
            policy_dim: layout.policy(),
            policy_sections: layout.sections.clone(),
            critic_dim: layout.critic,
            aux_dim: layout.aux,
            next_game_index: cfg.first_game_index,
            schedule_pos: 0,
            overflow_total: 0,
            idless: IdlessCounts::default(),
            startup_finished: Vec::new(),
            branches_made: 0,
            branch_finished: Vec::new(),
            rules_ext: obs.rule_ext(),
            timing: Timing::default(),
            vers: [has_ver(&cfg, 2), has_ver(&cfg, 3)],
            x3_shape: (obs.tile_x3_per(), obs.act_x3_slots()),
            x3_state: obs.state_x3_len(),
            wide: is_wide(&cfg.rules),
            cfg,
        };
        let mut fin = Vec::new();
        env.start_games(&mut fin);
        env.startup_finished = fin;
        env
    }

    pub fn policy_dim(&self) -> usize {
        self.policy_dim
    }

    /// 広い卓か（[`is_wide`]）
    pub fn wide(&self) -> bool {
        self.wide
    }

    /// `fever_opp` を返すか（`EnvConfig::fever_opp`）
    pub fn fever_opp(&self) -> bool {
        self.cfg.fever_opp
    }

    /// 行動の数（合法手マスクの幅・方策の出力の幅）：ふつうのルールは 325、広い卓は 370（`mj_features::wide::num_actions`）
    pub fn num_actions(&self) -> usize {
        mj_features::wide::num_actions(&self.cfg.rules)
    }

    /// `cand_x` の幅（広い卓は `CAND_X_WIDE`）
    pub fn cand_x_dim(&self) -> usize {
        if self.wide {
            mj_features::obs::CAND_X_WIDE
        } else {
            mj_features::obs::CAND_X
        }
    }

    /// `cand_waits` の幅（広い卓は `CAND_WAIT_SLOTS_WIDE`）
    pub fn cand_wait_slots(&self) -> usize {
        if self.wide {
            mj_features::obs::CAND_WAIT_SLOTS_WIDE
        } else {
            mj_features::obs::CAND_WAIT_SLOTS
        }
    }

    /// 行動の番号 → 行動（この卓の番号の表。範囲の外は None）
    pub fn decode_action(&self, a: i64) -> Option<Action> {
        if !(0..self.num_actions() as i64).contains(&a) {
            return None;
        }
        let id = ActionId(a as u16);
        Some(if self.wide {
            wide_id_to_action(id)
        } else {
            id_to_action(id)
        })
    }

    /// 行動 → 行動の番号（この卓の番号の表）
    pub fn encode_action(&self, a: &Action) -> Option<ActionId> {
        if self.wide {
            wide_action_to_id(a)
        } else {
            action_to_id(a)
        }
    }

    /// 行動の名前（番号の順。この卓の番号の表）
    pub fn action_names(&self) -> Vec<String> {
        (0..self.num_actions() as i64)
            .map(|i| self.decode_action(i).expect("in range").to_string())
            .collect()
    }

    pub fn rules_ext(&self) -> &[f32] {
        &self.rules_ext
    }

    pub fn policy_sections(&self) -> &[(&'static str, usize)] {
        &self.policy_sections
    }

    pub fn critic_dim(&self) -> usize {
        self.critic_dim
    }

    pub fn aux_dim(&self) -> usize {
        self.aux_dim
    }

    pub fn max_events(&self) -> usize {
        self.cfg.max_events
    }

    /// OBS_V2 の足した配列を作るか（版 2 の席があるか）
    pub fn obs_x(&self) -> bool {
        self.vers[0]
    }

    /// 版 3 の足した配列を作るか（版 3 の席があるか）
    pub fn obs_x3(&self) -> bool {
        self.vers[1]
    }

    /// 3 着確定の和了の印を作るか（`EnvConfig::skip_win`）
    pub fn skip_win(&self) -> bool {
        self.cfg.skip_win
    }

    /// 放銃の打点の翻の段の答えを作るか（`EnvConfig::label_han_step`）
    pub fn label_han_step(&self) -> bool {
        self.cfg.label_han_step
    }

    /// 観測の確かめ用の値を返すか（`EnvConfig::debug_obs`）
    pub fn debug_obs(&self) -> bool {
        self.cfg.debug_obs
    }

    /// 版 3 の `tile_x3` の行の欄の数・`act_x3` の枠の数
    pub fn x3_dims(&self) -> (usize, usize) {
        self.x3_shape
    }

    /// 版 3 の `state_x3` の長さ
    pub fn x3_state_len(&self) -> usize {
        self.x3_state
    }

    /// これまでの時間の内訳（秒の累計。壁時計）
    pub fn timing(&self) -> Timing {
        self.timing
    }

    pub fn overflow_total(&self) -> u64 {
        self.overflow_total
    }

    /// 広い卓の番号のない合法手の累計（[`IdlessCounts`]）：(外した判断の数, 外した手の数, 方策に渡さずに先頭を打った判断の数)
    pub fn idless_totals(&self) -> (u64, u64, u64) {
        let c = &self.idless;
        (
            c.dropped_decisions.load(Ordering::Relaxed),
            c.dropped_actions.load(Ordering::Relaxed),
            c.auto_played.load(Ordering::Relaxed),
        )
    }

    /// 次に始める対局の通し番号（チェックポイントに保存し、再開のとき `first_game_index` に渡す）
    pub fn next_game_index(&self) -> u64 {
        self.next_game_index
    }

    /// `schedule` の対局がすべて終わった（`schedule` がなければ常に false）
    pub fn is_done(&self) -> bool {
        self.tables.iter().all(|t| t.idle)
    }

    /// 今の判断ポイントの観測（行動を受け取る前）
    pub fn observe(&mut self) -> Batch {
        let rows = self.collect_rows();
        // ここで返した枝分かれの卓の判断ポイントは、次の step で答えを求める
        for t in &mut self.tables {
            t.hold = false;
        }
        let mut fin = std::mem::take(&mut self.startup_finished);
        fin.append(&mut self.branch_finished);
        self.pack(rows, fin)
    }

    /// 待っている判断ポイント `decision_id` の局面を複製し、候補 `actions` ごと・繰り返し `reps` 回の枝分かれの卓を作る（D-099）。
    /// 繰り返し r では、まだ誰も見ていない牌を種 `mix(seed, r)` で混ぜ直す（同じ r なら全部の候補で同じ混ぜ方。D-093）。
    /// 判断した席は候補の行動を取り、同じ場のほかの席の判断ポイントは枝分かれの卓の判断ポイントとして返す（`branch_of` に印）。
    /// 枝分かれの卓は局の終わりで終わり、`finished` に `branch` 付きで出る。もとの卓は変えない。作った卓の数を返す
    pub fn branch(
        &mut self,
        decision_id: i64,
        actions: &[i64],
        reps: u32,
        seed: u64,
    ) -> Result<usize, EnvError> {
        self.branch_with(decision_id, actions, None, reps, seed)
    }

    /// CURRICULUM_V2 §7：`branch` に、候補ごとの「次に切る牌」（`thens`、−1 はなし）を足したもの。ポンの候補に切る牌を付けると、
    /// その卓はポンが通った直後に、その牌を切る（「ポン＋切る牌」の組）。切る牌は `follow_observe` の合法手から選ぶ
    pub fn branch_then(
        &mut self,
        decision_id: i64,
        actions: &[i64],
        thens: &[i64],
        reps: u32,
        seed: u64,
    ) -> Result<usize, EnvError> {
        if thens.len() != actions.len() {
            return Err(EnvError::BadAction {
                decision_id,
                action: thens.len() as i64,
            });
        }
        self.branch_with(decision_id, actions, Some(thens), reps, seed)
    }

    fn branch_with(
        &mut self,
        decision_id: i64,
        actions: &[i64],
        thens: Option<&[i64]>,
        reps: u32,
        seed: u64,
    ) -> Result<usize, EnvError> {
        let (ti, pi) = self
            .tables
            .iter()
            .enumerate()
            .find_map(|(ti, t)| {
                t.pending
                    .iter()
                    .position(|p| p.decision_id == decision_id)
                    .map(|pi| (ti, pi))
            })
            .ok_or(EnvError::UnknownDecision(decision_id))?;
        let mut forced = Vec::with_capacity(actions.len());
        for &a in actions {
            let Some(act) = self.decode_action(a) else {
                return Err(EnvError::BadAction {
                    decision_id,
                    action: a,
                });
            };
            if !self.tables[ti].pending[pi].choices.contains(&act) {
                return Err(EnvError::IllegalAction {
                    decision_id,
                    action: act.to_string(),
                });
            }
            forced.push(act);
        }
        let mut follow: Vec<Option<Action>> = vec![None; forced.len()];
        if let Some(th) = thens {
            for (ci, &a) in th.iter().enumerate() {
                if a < 0 {
                    continue;
                }
                let then = self.decode_action(a);
                if then.is_none() || !matches!(forced[ci], Action::Pon(..)) {
                    return Err(EnvError::BadAction {
                        decision_id,
                        action: a,
                    });
                }
                follow[ci] = then;
            }
        }
        let seat = self.tables[ti].pending[pi].seat;
        let mut made = 0;
        for (ci, act) in forced.iter().enumerate() {
            for r in 0..reps {
                let parent = &self.tables[ti];
                let mut game = parent.game.clone();
                game.reshuffle_unseen(splitmix64(seed ^ splitmix64(u64::from(r))));
                // 判断ポイントの ID の区画：ふつうの卓は (卓の番号 << 40)、枝分かれの卓は (1 << 55) から 2^24 ずつ
                let base = (1i64 << 55) + (self.branches_made << 24);
                self.branches_made += 1;
                let mut next = base;
                let mut pending = Vec::new();
                for (k, p) in parent.pending.iter().enumerate() {
                    if k == pi {
                        continue;
                    }
                    pending.push(Pending {
                        decision_id: next,
                        seat: p.seat,
                        choices: p.choices.clone(),
                    });
                    next += 1;
                }
                let mut bot_actions = parent.bot_actions.clone();
                bot_actions.push((seat, *act));
                let mut t = Table {
                    idx: self.tables.len(),
                    game_id: parent.game_id,
                    game_seed: parent.game_seed,
                    game,
                    presets: parent.presets.clone(),
                    bots: parent.bots.clone(),
                    names: parent.names.clone(),
                    obs_x: parent.obs_x.clone(),
                    bot_decisions: Vec::new(),
                    pending,
                    bot_actions,
                    next_decision: next,
                    overflow: 0,
                    needs_game: false,
                    idle: false,
                    fresh: false,
                    hold: true,
                    kyoku_ends: Vec::new(),
                    branch: Some(BranchInfo {
                        parent: decision_id,
                        seat,
                        cand: ci as u32,
                        rep: r,
                        kyoku_idx: parent.game.kyokus().count() as i32 - 1,
                    }),
                    then: follow[ci].map(|a| (seat, a)),
                };
                if t.pending.is_empty() {
                    // 判断した席だけの場：その場で進める
                    let mut acts = std::mem::take(&mut t.bot_actions);
                    acts.sort_by_key(|a| a.0);
                    t.game.step(&acts).expect("checked legal");
                    record_kyoku_ends(&mut t, false, self.cfg.rules.table.num_players);
                    if let Some(f) = settle(
                        &self.cfg,
                        &self.rules_key,
                        self.wide.then_some(&self.idless),
                        &mut t,
                    ) {
                        self.branch_finished.push(f);
                        made += 1;
                        continue;
                    }
                }
                self.tables.push(t);
                made += 1;
            }
        }
        Ok(made)
    }

    /// CURRICULUM_V2 §7（「ポン＋切る牌」の組）：待っている判断ポイント `decision_id` で行動 `action`（ポン）を取り、
    /// 同じ場のほかの席が見送った（見送れなければ最初の選択肢）ときの、その席の次の判断の観測（1 行。判断の番号は −1）。
    /// 局の状態は変えない。その席の判断がなければ 0 行
    pub fn follow_observe(&mut self, decision_id: i64, action: i64) -> Result<Batch, EnvError> {
        let (ti, pi) = self
            .tables
            .iter()
            .enumerate()
            .find_map(|(ti, t)| {
                t.pending
                    .iter()
                    .position(|p| p.decision_id == decision_id)
                    .map(|pi| (ti, pi))
            })
            .ok_or(EnvError::UnknownDecision(decision_id))?;
        let Some(act) = self.decode_action(action) else {
            return Err(EnvError::BadAction {
                decision_id,
                action,
            });
        };
        let parent = &self.tables[ti];
        let seat = parent.pending[pi].seat;
        if !parent.pending[pi].choices.contains(&act) {
            return Err(EnvError::IllegalAction {
                decision_id,
                action: act.to_string(),
            });
        }
        let mut game = parent.game.clone();
        let mut acts: Vec<(u8, Action)> = game
            .decisions()
            .iter()
            .map(|d| {
                if d.seat == seat {
                    (seat, act)
                } else if d.choices.contains(&Action::Pass) {
                    (d.seat, Action::Pass)
                } else {
                    (d.seat, d.choices[0])
                }
            })
            .collect();
        acts.sort_by_key(|a| a.0);
        game.step(&acts).expect("legal");
        let Some(d) = game.decisions().iter().find(|d| d.seat == seat).cloned() else {
            return Ok(self.pack_rows(Vec::new(), Vec::new()));
        };
        let t = Table {
            idx: ti,
            game_id: parent.game_id,
            game_seed: parent.game_seed,
            game,
            presets: parent.presets.clone(),
            bots: parent.bots.clone(),
            names: None,
            obs_x: parent.obs_x.clone(),
            bot_decisions: Vec::new(),
            pending: vec![Pending {
                decision_id: -1,
                seat,
                choices: d.choices.clone(),
            }],
            bot_actions: Vec::new(),
            next_decision: -1,
            overflow: 0,
            needs_game: false,
            idle: false,
            fresh: false,
            hold: false,
            kyoku_ends: Vec::new(),
            branch: None,
            then: None,
        };
        let rows = rows_of(&self.cfg, &self.rules_key, &t, ti);
        Ok(self.pack_rows(rows, Vec::new()))
    }

    /// 行動を与えて進め、次の判断ポイントの観測を返す。`decision_ids` と `actions` は同じ長さ
    /// 待っている判断ポイントの卓の牌山の進み（`Kyoku::wall_progress`。D-093 の混ぜ直しに使う）
    pub fn wall_progress(&self, decision_id: i64) -> Result<(u64, u64, u64), EnvError> {
        let t = self
            .tables
            .iter()
            .find(|t| t.pending.iter().any(|p| p.decision_id == decision_id))
            .ok_or(EnvError::UnknownDecision(decision_id))?;
        let (a, b, c) = t.game.current_kyoku().wall_progress();
        Ok((a as u64, b as u64, c as u64))
    }

    /// D-107 の分析：待っている判断ポイントの、打牌・北抜き・槓の候補ごとの（行動の番号, 後の形の待ち（種類のビット）, 見えている牌から
    /// 数えた待ちの残り, ツモで引ける山に残っている待ちの枚数, 王牌に残っている待ちの枚数）。隠れた情報を含むので分析だけに使う
    pub fn wait_detail(&self, decision_id: i64) -> Result<Vec<WaitDetail>, EnvError> {
        use mj_core::kyoku::KanAct;
        let (t, p) = self
            .tables
            .iter()
            .find_map(|t| {
                t.pending
                    .iter()
                    .find(|p| p.decision_id == decision_id)
                    .map(|p| (t, p))
            })
            .ok_or(EnvError::UnknownDecision(decision_id))?;
        let k = t.game.current_kyoku();
        let v = k.seat_view(p.seat);
        let rules = &self.cfg.rules;
        let calc = mj_core::shanten::ShantenCalc::new(rules.tiles.manzu);
        let (live, dead) = k.wall_counts();
        let unseen = v.unseen();
        let count = |m: u64, c: &[u8; 34]| -> u8 {
            (0..34).filter(|x| m & (1 << x) != 0).map(|x| c[x]).sum()
        };
        let last = k.events().iter().rev().find_map(|e| match e {
            mj_core::event::Event::Dahai { pai, .. } => Some(pai.kind()),
            _ => None,
        });
        let mut out = Vec::new();
        for a in &p.choices {
            let waits = match a {
                Action::Dahai { tile, .. } | Action::Reach { tile, .. } => {
                    v.discard_waits(rules, &calc, tile.kind())
                }
                Action::Kita => v
                    .kan_lookahead(
                        rules,
                        &calc,
                        KanAct::Kita,
                        mj_core::tile::TileKind::new(30).expect("north"),
                    )
                    .map_or(0, |l| l.waits),
                Action::Ankan(kd) => v
                    .kan_lookahead(rules, &calc, KanAct::Ankan, *kd)
                    .map_or(0, |l| l.waits),
                Action::Kakan(tl) => v
                    .kan_lookahead(rules, &calc, KanAct::Kakan, tl.kind())
                    .map_or(0, |l| l.waits),
                Action::Daiminkan => last
                    .and_then(|kd| v.kan_lookahead(rules, &calc, KanAct::Daiminkan, kd))
                    .map_or(0, |l| l.waits),
                _ => continue,
            };
            let id = i64::from(self.encode_action(a).expect("id").0);
            out.push((
                id,
                waits,
                count(waits, &unseen),
                count(waits, &live),
                count(waits, &dead),
            ));
        }
        Ok(out)
    }

    /// 待っている判断ポイントで RuleBot が選ぶ行動（番号）。`no_riichi` なら立直の行動を選択肢から外して選ぶ
    /// （作業 7b の D2-bot：ダマを貫く。局の状態は変えない）
    pub fn bot_actions(&self, decision_ids: &[i64], no_riichi: bool) -> Result<Vec<i64>, EnvError> {
        let mut out = Vec::with_capacity(decision_ids.len());
        for &d in decision_ids {
            let (t, p) = self
                .tables
                .iter()
                .find_map(|t| {
                    t.pending
                        .iter()
                        .find(|p| p.decision_id == d)
                        .map(|p| (t, p))
                })
                .ok_or(EnvError::UnknownDecision(d))?;
            let choices: Vec<Action> = p
                .choices
                .iter()
                .filter(|a| !(no_riichi && matches!(a, Action::Reach { .. })))
                .copied()
                .collect();
            let dec = mj_core::kyoku::Decision {
                seat: p.seat,
                choices,
            };
            let k = t.game.current_kyoku();
            let a = with_worker(&self.cfg.rules, &self.rules_key, |_, bot| {
                bot.choose(k, &dec)
            });
            out.push(i64::from(
                self.encode_action(&a).expect("bot action has an id").0,
            ));
        }
        Ok(out)
    }

    pub fn step(&mut self, decision_ids: &[i64], actions: &[i64]) -> Result<Batch, EnvError> {
        let t0 = std::time::Instant::now();
        // ID で突き合わせる：どの卓のどの判断ポイントか
        let mut by_id: HashMap<i64, (usize, usize)> = HashMap::new();
        for (ti, t) in self.tables.iter().enumerate() {
            for (pi, p) in t.pending.iter().enumerate() {
                by_id.insert(p.decision_id, (ti, pi));
            }
        }
        let mut chosen: Vec<Vec<Option<Action>>> = self
            .tables
            .iter()
            .map(|t| vec![None; t.pending.len()])
            .collect();
        for (&d, &a) in decision_ids.iter().zip(actions) {
            let &(ti, pi) = by_id.get(&d).ok_or(EnvError::UnknownDecision(d))?;
            let Some(act) = self.decode_action(a) else {
                return Err(EnvError::BadAction {
                    decision_id: d,
                    action: a,
                });
            };
            if !self.tables[ti].pending[pi].choices.contains(&act) {
                return Err(EnvError::IllegalAction {
                    decision_id: d,
                    action: act.to_string(),
                });
            }
            if chosen[ti][pi].replace(act).is_some() {
                return Err(EnvError::Duplicate(d));
            }
        }
        for (ti, t) in self.tables.iter().enumerate() {
            if t.hold {
                continue;
            }
            for (pi, p) in t.pending.iter().enumerate() {
                if chosen[ti][pi].is_none() {
                    return Err(EnvError::Unanswered(p.decision_id));
                }
            }
        }
        let cfg = &self.cfg;
        let key = &self.rules_key;
        let idless = self.wide.then_some(&self.idless);
        let mut finished: Vec<Finished> = self.pool.install(|| {
            self.tables
                .par_iter_mut()
                .zip(chosen.into_par_iter())
                .filter_map(|(t, ch)| {
                    if t.idle || t.pending.is_empty() || t.hold {
                        return None;
                    }
                    let mut acts: Vec<(u8, Action)> = t
                        .pending
                        .iter()
                        .zip(ch)
                        .map(|(p, a)| (p.seat, a.expect("checked")))
                        .collect();
                    acts.append(&mut t.bot_actions);
                    acts.sort_by_key(|a| a.0);
                    t.game.step(&acts).expect("checked legal");
                    record_kyoku_ends(t, false, cfg.rules.table.num_players);
                    settle(cfg, key, idless, t)
                })
                .collect()
        });
        self.start_games(&mut finished);
        finished.append(&mut self.branch_finished);
        for t in &mut self.tables {
            t.hold = false;
        }
        // 終わった枝分かれの卓を消す（ふつうの卓は先頭に並んだまま。D-099）
        self.tables.retain(|t| !(t.branch.is_some() && t.idle));
        let t1 = std::time::Instant::now();
        let rows = self.collect_rows();
        let t2 = std::time::Instant::now();
        let b = self.pack(rows, finished);
        let t3 = std::time::Instant::now();
        self.timing.advance += (t1 - t0).as_secs_f64();
        self.timing.observe += (t2 - t1).as_secs_f64();
        self.timing.pack += (t3 - t2).as_secs_f64();
        Ok(b)
    }

    /// 新しい対局を待っている卓に、卓の番号の順に対局を割り当てて始める（ボットだけで終わった対局があれば繰り返す）
    fn start_games(&mut self, finished: &mut Vec<Finished>) {
        loop {
            let mut any = false;
            for i in 0..self.tables.len() {
                if !self.tables[i].needs_game {
                    continue;
                }
                let spec = self.next_spec();
                let t = &mut self.tables[i];
                t.needs_game = false;
                match spec {
                    None => {
                        t.idle = true;
                        t.pending.clear();
                        t.bot_actions.clear();
                    }
                    Some(s) => {
                        any = true;
                        t.game_id = s.game_id;
                        t.game_seed = s.game_seed;
                        t.bots = s.bots;
                        t.names = s.names;
                        t.obs_x = s.obs_x;
                        t.bot_decisions.clear();
                        t.overflow = 0;
                        t.game = match (s.reshuffle, s.start) {
                            (None, None) => {
                                Game::new(self.cfg.rules.clone(), WallSource::Seed(s.game_seed))
                            }
                            (None, Some(st)) => Game::from_state(
                                self.cfg.rules.clone(),
                                WallSource::Seed(s.game_seed),
                                st,
                            )
                            .expect("start checked in VecEnv::new"),
                            (Some(_), Some(_)) => unreachable!("checked in VecEnv::new"),
                            (Some((front, back_used, revealed, seed)), None) => {
                                let rules = &self.cfg.rules;
                                let spec = mj_core::wall::WallSpec::of(rules);
                                let mut w = mj_core::wall::generate_wall(&spec, s.game_seed, 0);
                                reshuffle_wall(
                                    &mut w,
                                    front as usize,
                                    back_used as usize,
                                    revealed as usize,
                                    seed,
                                );
                                Game::new(rules.clone(), WallSource::Manual(vec![w]))
                            }
                        };
                        let n = self.cfg.rules.table.num_players;
                        t.presets = (0..n)
                            .map(|p| self.cfg.reward.pick(s.game_seed, p))
                            .collect();
                        t.pending.clear();
                        t.bot_actions.clear();
                        t.fresh = true;
                    }
                }
            }
            if !any {
                return;
            }
            let cfg = &self.cfg;
            let key = &self.rules_key;
            let idless = self.wide.then_some(&self.idless);
            let fin: Vec<Finished> = self.pool.install(|| {
                self.tables
                    .par_iter_mut()
                    .filter(|t| t.fresh)
                    .filter_map(|t| {
                        t.fresh = false;
                        settle(cfg, key, idless, t)
                    })
                    .collect()
            });
            let again = !fin.is_empty();
            finished.extend(fin);
            if !again {
                return;
            }
        }
    }

    fn next_spec(&mut self) -> Option<GameSpec> {
        let n = usize::from(self.cfg.rules.table.num_players);
        match &self.cfg.schedule {
            Some(s) => {
                let g = s.get(self.schedule_pos).cloned();
                if g.is_some() {
                    self.schedule_pos += 1;
                }
                g
            }
            None => {
                let i = self.next_game_index;
                self.next_game_index += 1;
                Some(GameSpec {
                    game_id: i as i64,
                    game_seed: game_seed(self.cfg.seed, i),
                    bots: vec![false; n],
                    names: None,
                    reshuffle: None,
                    obs_x: None,
                    start: self.cfg.start_bag.as_ref().map(|b| {
                        b[(splitmix64(self.cfg.seed ^ i) % b.len() as u64) as usize].clone()
                    }),
                })
            }
        }
    }

    fn collect_rows(&mut self) -> Vec<Row> {
        let cfg = &self.cfg;
        let key = &self.rules_key;
        let rows: Vec<Vec<Row>> = self.pool.install(|| {
            self.tables
                .par_iter()
                .enumerate()
                .map(|(pos, t)| rows_of(cfg, key, t, pos))
                .collect()
        });
        rows.into_iter().flatten().collect()
    }

    fn pack(&mut self, rows: Vec<Row>, finished: Vec<Finished>) -> Batch {
        // 終わった局の記録（ふつうの卓。枝分かれの卓の記録は Finished::kyoku_end で返す）
        let mut ends = Vec::new();
        for t in &mut self.tables {
            if t.branch.is_none() {
                ends.append(&mut t.kyoku_ends);
            }
        }
        let mut b = self.pack_rows(rows, finished);
        b.kyoku_ends = ends;
        b
    }

    /// 行を詰める（局の終わりの記録は取らない。`follow_observe` の行は卓の上限の数に入れない）
    fn pack_rows(&mut self, rows: Vec<Row>, finished: Vec<Finished>) -> Batch {
        let l = self.cfg.max_events;
        let mut b = Batch {
            finished,
            ..Default::default()
        };
        for r in rows {
            b.decision_id.push(r.decision_id);
            b.table.push(r.table);
            b.seat.push(r.seat);
            b.game_id.push(r.game_id);
            b.kyoku_idx.push(r.kyoku_idx);
            b.event_idx.push(r.event_idx);
            for i in 0..4 {
                b.kyoku_start_scores
                    .push(r.kyoku_start.scores.get(i).copied().unwrap_or(0));
            }
            b.scores_now.extend(r.scores_now);
            b.reward_rank_points.extend(r.reward_in.rank_points);
            b.reward_coef.push(r.reward_in.score_coef);
            b.reward_base.push(r.reward_in.score_base);
            b.reward_preset_ids.extend(r.preset_ids);
            let ks = &r.kyoku_start;
            b.kyoku_start_info.extend([
                i32::from(ks.bakaze),
                i32::from(ks.kyoku),
                ks.honba as i32,
                ks.kyotaku as i32,
                i32::from(ks.oya),
            ]);
            b.shanten.push(r.shanten);
            b.kyotaku_now.push(r.kyotaku_now as i32);
            b.policy.extend(&r.policy);
            b.critic.extend(&r.critic);
            b.aux.extend(&r.aux);
            b.cand_x.extend(&r.cand_x);
            b.cand_waits.extend(r.cand_waits.iter().map(|&x| x as i64));
            b.branch_of.push(r.branch_of);
            b.branch_rep.push(r.branch_rep);
            b.branch_cand.push(r.branch_cand);
            b.deal_in
                .extend((0..34).map(|x| f32::from(u8::from(r.deal_in & (1 << x) != 0))));
            b.opp_facts.extend(&r.opp_facts);
            b.opp_facts_ext.extend(&r.opp_facts_ext);
            b.table_facts.extend(&r.table_facts);
            b.fever_x.extend(&r.fever_x);
            if self.cfg.fever_opp {
                b.fever_opp.extend(&r.fever_opp);
            }
            let [v2, v3] = self.vers;
            if v2 {
                match &r.x {
                    Some(x) => {
                        b.state_x.extend(&x.state_x);
                        b.tile_x.extend(&x.tile_x);
                        b.act_x.extend(&x.act_x);
                    }
                    None => {
                        b.state_x.extend([0.0; mj_features::obs::STATE_X]);
                        b.tile_x.extend([0.0; mj_features::obs::TILE_X]);
                        b.act_x.extend([0.0; mj_features::obs::ACT_X]);
                    }
                }
            }
            if v3 {
                let (per, slots) = self.x3_shape;
                let rows = mj_features::obs::TILE_X3_ROWS;
                match &r.x3 {
                    Some(x) => {
                        let k = x.tile_ids.len();
                        b.state_x3.extend(&x.state_x);
                        b.tile_ids3.extend(x.tile_ids.iter().map(|&i| i as i8));
                        b.tile_ids3.extend(std::iter::repeat_n(-1i8, rows - k));
                        b.tile_x3.extend(&x.tile_x);
                        b.tile_x3
                            .extend(std::iter::repeat_n(0f32, (rows - k) * per));
                        b.act_x3.extend(&x.act_x);
                    }
                    None => {
                        b.state_x3.extend(std::iter::repeat_n(0f32, self.x3_state));
                        b.tile_ids3.extend(std::iter::repeat_n(-1i8, rows));
                        b.tile_x3.extend(std::iter::repeat_n(0f32, rows * per));
                        b.act_x3.extend(std::iter::repeat_n(
                            0f32,
                            slots * mj_features::obs::ACT_X3_PER,
                        ));
                    }
                }
                b.obs_ver.push(if r.x3.is_some() {
                    3
                } else if r.x.is_some() {
                    2
                } else {
                    0
                });
            }
            if v2 || v3 {
                // events と同じ位置・同じ長さで切る（上限を超えた行は先頭から max_events 個、D-045）
                let ex: &[i16] = match (&r.x, &r.x3) {
                    (Some(x), _) => &x.events_x,
                    (_, Some(x)) => &x.events_x,
                    _ => &[],
                };
                let m = l;
                b.events_x.extend(ex.iter().take(m));
                b.events_x
                    .extend(std::iter::repeat_n(0i16, m.saturating_sub(ex.len())));
            }
            for m in r.ron_by {
                b.ron_by
                    .extend((0..34).map(|x| f32::from(u8::from(m & (1 << x) != 0))));
            }
            b.tenpai_rule
                .extend(r.tenpai_rule.iter().map(|&t| f32::from(u8::from(t))));
            b.han_step.extend(&r.han_step);
            if self.cfg.skip_win {
                b.skip_win.push(r.skip_win);
            }
            b.debug_han_step_full.extend(&r.han_step_full);
            if let Some((h, m, c, cs, an)) = &r.debug {
                b.debug_hand.extend(h);
                b.debug_melds.push(*m);
                b.debug_cand_shanten.extend(c);
                b.debug_cand_shanten_std.extend(cs);
                b.debug_analysis.extend(an);
            }
            b.mask.extend(&r.mask);
            // 上限を超えたら先頭から l 個を入れ、印を付けて数える（D-045）
            let over = r.events.len() > l;
            if over {
                if r.decision_id >= 0 {
                    self.overflow_total += 1;
                    self.tables[r.pos].overflow += 1;
                }
                eprintln!(
                    "warning: event sequence {} > max_events {l} (table {}, decision {})",
                    r.events.len(),
                    r.table,
                    r.decision_id
                );
            }
            b.events_overflow.push(over);
            let kept = &r.events[..r.events.len().min(l)];
            b.events_len.push(kept.len() as i32);
            for tok in kept {
                b.events.extend(tok);
            }
            b.events
                .extend(std::iter::repeat_n(-1i16, (l - kept.len()) * EVENT_FIELDS));
        }
        b
    }
}

/// 対局を Python の判断が要るところまで進める：ボットの席だけの場はその場で進め、ボットとそれ以外が混じる場は
/// ボットの行動を取っておく。対局が終わったら結果を返し、新しい対局を待つ印を付ける
/// 広い卓（フィーバー）の、行動の番号の表にない合法手の数え（オーナー 2026-12-25、案 2）。エンジンの `nuki_discard_filter`
/// （kyoku.rs）は、鳴いた後に抜けず、ほかに切れる牌がないとき、切れない抜きドラの牌（フィ萬・バ萬）の手出しを許す。その手には番号がない
/// （`mj_features::wide` の表）。番号のない手は判断の選択肢から外し、番号のある手がなければ方策に渡さずに一番小さい手（`Action` の順）を打つ。
/// 天鳳三麻・雀魂三麻（広くない卓）は数えない・外さない（`None` を渡す）
#[derive(Debug, Default)]
pub struct IdlessCounts {
    /// 番号のない手を外した判断の数（外した後も番号のある手が残り、方策に渡した）
    pub dropped_decisions: AtomicU64,
    /// 外した手の数（上の判断の中の、番号のない手の数）
    pub dropped_actions: AtomicU64,
    /// 選択肢が全部番号のない手で、方策に渡さずに一番小さい手を打った判断の数
    pub auto_played: AtomicU64,
}

/// 判断の選択肢から番号のない手を外す（[`IdlessCounts`]）。`None` なら外さない。全部が番号のない手なら `Err(打つ手)`
fn drop_idless(idless: Option<&IdlessCounts>, choices: &[Action]) -> Result<Vec<Action>, Action> {
    let Some(c) = idless else {
        return Ok(choices.to_vec());
    };
    let keep: Vec<Action> = choices
        .iter()
        .filter(|a| wide_action_to_id(a).is_some())
        .copied()
        .collect();
    if keep.is_empty() {
        c.auto_played.fetch_add(1, Ordering::Relaxed);
        return Err(*choices.iter().min().expect("a decision has choices"));
    }
    if keep.len() < choices.len() {
        c.dropped_decisions.fetch_add(1, Ordering::Relaxed);
        c.dropped_actions
            .fetch_add((choices.len() - keep.len()) as u64, Ordering::Relaxed);
    }
    Ok(keep)
}

fn settle(
    cfg: &EnvConfig,
    key: &str,
    idless: Option<&IdlessCounts>,
    t: &mut Table,
) -> Option<Finished> {
    loop {
        // 半荘の枝分かれの卓（③）：枝分かれした局が終わったら、対局が続いていてもそこで終える（1 局戦は終局と同じ）
        if let Some(br) = t.branch
            && !t.game.is_over()
            && t.game.kyokus().count() as i32 - 1 > br.kyoku_idx
        {
            let fin = finish_branch_kyoku(cfg, t, br.kyoku_idx);
            t.pending.clear();
            t.bot_actions.clear();
            t.idle = true;
            return Some(fin);
        }
        // CURRICULUM_V2 §14 の 3：局が替わって `stop_at` の局の始まりになったら閉じる（前の局が別の局の時だけ。連荘の間は続く。
        // 始めの状態がその局なら、その連荘でも閉じない）。枝分かれの卓は局の終わりで終わるので見ない
        if let Some((bw, kn)) = cfg.stop_at
            && t.branch.is_none()
            && !t.game.is_over()
            && t.game.state().bakaze == bw
            && t.game.state().kyoku_num == kn
            && entered_from_other(&t.game)
        {
            let fin = finish_stopped(cfg, t);
            t.pending.clear();
            t.bot_actions.clear();
            t.needs_game = true;
            return Some(fin);
        }
        if t.game.is_over() {
            let fin = finish(cfg, t);
            t.pending.clear();
            t.bot_actions.clear();
            if t.branch.is_some() {
                // 枝分かれの卓は消す（D-099）
                t.idle = true;
            } else {
                t.needs_game = true;
            }
            return Some(fin);
        }
        let k = t.game.current_kyoku();
        let mut bot_actions = Vec::new();
        let mut pending = Vec::new();
        // 「ポン＋切る牌」の組（CURRICULUM_V2 §7）：ポンが通った直後のその席の判断なら、決めた牌を切る。
        // その席の判断が来たのにポンが通っていなければ（ほかの席のロンなど）、決めた牌は捨てる
        let mut forced: Option<(u8, Action)> = None;
        if let Some((fs, fa)) = t.then
            && t.game.decisions().iter().any(|d| d.seat == fs)
        {
            t.then = None;
            let ponned = matches!(k.events().last(), Some(mj_core::event::Event::Pon { actor, .. }) if *actor == fs);
            let legal = t
                .game
                .decisions()
                .iter()
                .any(|d| d.seat == fs && d.choices.contains(&fa));
            if ponned && legal {
                forced = Some((fs, fa));
            }
        }
        for d in t.game.decisions() {
            if forced.is_some_and(|(fs, _)| fs == d.seat) {
                bot_actions.push(forced.expect("checked"));
                continue;
            }
            if t.bots[usize::from(d.seat)] {
                let a = bot_choose(cfg, key, &t.game, k, d);
                if cfg.record_logs {
                    t.bot_decisions.push(BotDecision {
                        kyoku_idx: t.game.kyokus().count() as i32 - 1,
                        event_idx: k.events().len() as i32 - 1,
                        seat: d.seat,
                        decision: a.to_string(),
                        choices: d.choices.iter().map(|c| c.to_string()).collect(),
                    });
                }
                bot_actions.push((d.seat, a));
            } else {
                match drop_idless(idless, &d.choices) {
                    Ok(choices) => pending.push(Pending {
                        decision_id: 0,
                        seat: d.seat,
                        choices,
                    }),
                    Err(a) => bot_actions.push((d.seat, a)),
                }
            }
        }
        if pending.is_empty() {
            t.game.step(&bot_actions).expect("bot plays legal");
            record_kyoku_ends(t, false, cfg.rules.table.num_players);
            continue;
        }
        for p in &mut pending {
            p.decision_id = t.next_decision;
            t.next_decision += 1;
        }
        t.pending = pending;
        t.bot_actions = bot_actions;
        return None;
    }
}

/// 今の局が、別の局（場風か何局目かが違う）の次の局か（始めの局なら false）
fn entered_from_other(g: &Game) -> bool {
    let c = g.kyokus().count();
    if c < 2 {
        return false;
    }
    let prev = g.kyokus().nth(c - 2).map(kyoku_state_of);
    let now = kyoku_state_of(g.current_kyoku().events());
    prev.is_some_and(|p| (p.bakaze, p.kyoku) != (now.bakaze, now.kyoku))
}

/// `stop_at` で閉じた卓の結果（CURRICULUM_V2 §14 の 3。対局は続いているので順位・報酬は 0。打ち方の統計は終わった局だけ。牌譜は書かない）
fn finish_stopped(cfg: &EnvConfig, t: &Table) -> Finished {
    let n = cfg.rules.table.num_players;
    let done = t.game.kyokus().count() - 1;
    let st = kyoku_state_of(t.game.current_kyoku().events());
    Finished {
        game_id: t.game_id,
        game_seed: t.game_seed,
        table: t.idx as i64,
        scores: st.scores.clone(),
        ranks: vec![0; usize::from(n)],
        rewards: cfg.reward.has_values().then(|| vec![0.0; usize::from(n)]),
        rewards_normalized: cfg.reward.has_values().then(|| vec![0.0; usize::from(n)]),
        presets: t.presets.iter().map(|p| p.id).collect(),
        kyokus: done as u32,
        stats: game_seat_stats(t.game.kyokus().take(done), n),
        bots: t.bots.clone(),
        bot_decisions: t.bot_decisions.clone(),
        open_end: vec![None; usize::from(n)],
        overflow: t.overflow,
        log_jsonl: None,
        branch: None,
        yaku_label: vec![None; usize::from(n)],
        kyoku_end: None,
        stopped: Some(st),
    }
}

/// 半荘の枝分かれの卓の、枝分かれした局の終わりの結果（対局は続いているので順位・報酬は 0。打ち方の統計はその局だけ）
fn finish_branch_kyoku(cfg: &EnvConfig, t: &Table, kyoku_idx: i32) -> Finished {
    let n = cfg.rules.table.num_players;
    let rec = t
        .kyoku_ends
        .iter()
        .find(|r| r.kyoku_idx == kyoku_idx)
        .cloned()
        .expect("branch kyoku end recorded");
    let ev = t
        .game
        .kyokus()
        .nth(kyoku_idx as usize)
        .expect("kyoku events");
    Finished {
        game_id: t.game_id,
        game_seed: t.game_seed,
        table: t.idx as i64,
        scores: rec.scores_after.clone(),
        ranks: vec![0; usize::from(n)],
        rewards: cfg.reward.has_values().then(|| vec![0.0; usize::from(n)]),
        rewards_normalized: cfg.reward.has_values().then(|| vec![0.0; usize::from(n)]),
        presets: t.presets.iter().map(|p| p.id).collect(),
        kyokus: 1,
        stats: game_seat_stats(std::iter::once(ev), n),
        bots: t.bots.clone(),
        bot_decisions: t.bot_decisions.clone(),
        open_end: vec![None; usize::from(n)],
        overflow: t.overflow,
        log_jsonl: None,
        branch: t.branch,
        yaku_label: rec.yaku_label.clone(),
        kyoku_end: Some(rec),
        stopped: None,
    }
}

fn finish(cfg: &EnvConfig, t: &Table) -> Finished {
    let end = t.game.end().expect("game end").clone();
    let n = cfg.rules.table.num_players;
    let (rewards, norm) = if cfg.reward.has_values() {
        let rewards: Vec<f32> = (0..usize::from(n))
            .map(|s| t.presets[s].reward(end.ranks[s], end.scores[s]))
            .collect();
        let norm: Vec<f32> = (0..usize::from(n))
            .map(|s| rewards[s] / t.presets[s].scale(n))
            .collect();
        (Some(rewards), Some(norm))
    } else {
        (None, None)
    };
    // 枝分かれの卓（D-099）は牌譜を書かない：全情報版の牌譜の牌山は対局の始めの牌山で、混ぜ直した牌山と合わないため
    let log_jsonl = (cfg.record_logs && t.branch.is_none()).then(|| {
        let meta = mj_log::write::GameMeta::new(
            log_game_id(cfg.seed, t.game_id),
            (0..n)
                .map(|s| match &t.names {
                    Some(v) => v[usize::from(s)].clone(),
                    None if t.bots[usize::from(s)] => format!("rulebot-{s}"),
                    None => format!("seat{s}"),
                })
                .collect(),
            env!("CARGO_PKG_VERSION").to_string(),
            "0000000".to_string(),
        );
        let mut salt = |_k: u64| mj_log::generate_salt().expect("salt");
        mj_log::to_jsonl(&mj_log::write::game_log(&t.game, &meta, &mut salt))
    });
    Finished {
        game_id: t.game_id,
        game_seed: t.game_seed,
        table: t.idx as i64,
        scores: end.scores.clone(),
        ranks: end.ranks.clone(),
        rewards,
        rewards_normalized: norm,
        presets: t.presets.iter().map(|p| p.id).collect(),
        kyokus: t.game.kyokus().count() as u32,
        stats: game_seat_stats(t.game.kyokus(), n),
        bots: t.bots.clone(),
        bot_decisions: t.bot_decisions.clone(),
        open_end: (0..n)
            .map(|s| t.game.current_kyoku().open_hand_end(s))
            .collect(),
        overflow: t.overflow,
        log_jsonl,
        branch: t.branch,
        yaku_label: yaku_labels(t.game.current_kyoku(), n),
        // 半荘の枝分かれの卓が終局で終わったとき（オーラスなど）も、その局の記録を付ける
        kyoku_end: t.branch.and_then(|br| {
            t.kyoku_ends
                .iter()
                .find(|r| r.kyoku_idx == br.kyoku_idx)
                .cloned()
        }),
        stopped: None,
    }
}

/// CURRICULUM_V2 §9.2 の放銃の打点の答え（3 × 37、`Batch::han_step`）。`seat` の選択肢の打牌・立直の宣言牌の牌ごとに、相手（相対の席 1〜n−1）が
/// ロンしたときの翻の段（`Kyoku::deal_in_by`：本物の応答の選択肢と同じロンの判定、本物の和了と同じ点の数え方〔裏ドラ・槓裏・一発・河底・包・切る牌の赤〕）。
/// `ron_by`（`Kyoku::ron_kinds_by`）を渡したら、その相手がその種類でロンできない所は呼ばずに 0（重さを抑える前の絞り。全部呼んだものと同じことはテストで確かめる）
fn han_step_label(
    k: &mj_core::kyoku::Kyoku,
    seat: u8,
    choices: &[Action],
    n: u8,
    ron_by: Option<&[u64; 3]>,
) -> Vec<i8> {
    let nt = mj_features::NUM_TILES;
    let mut out = vec![-1i8; 3 * nt];
    for a in choices {
        let t = match a {
            Action::Dahai { tile, .. } | Action::Reach { tile, .. } => *tile,
            _ => continue,
        };
        let ti = mj_features::tile_index(t);
        for i in 0..usize::from(n - 1) {
            let o = (seat + i as u8 + 1) % n;
            let skip = ron_by.is_some_and(|r| r[i] & (1u64 << t.kind().index()) == 0);
            out[i * nt + ti] = if skip {
                0
            } else {
                k.deal_in_by(seat, o, t).map_or(0, |d| d.han_step as i8)
            };
        }
    }
    out
}

/// CURRICULUM_V2 §5：この判断の和了（ツモ・ロン）を AI の手から外すか（`Kyoku::ai_skip_win`）。0 外さない、1 ツモ、2 ロン、3 北へのロン、4 槍槓
fn skip_win_code(
    g: &mj_core::game::Game,
    k: &mj_core::kyoku::Kyoku,
    seat: u8,
    choices: &[Action],
) -> i8 {
    let t = mj_core::kyoku::TableView {
        start: g.state().clone(),
        scores: k.scores().to_vec(),
        kyotaku: k.kyotaku(),
        seat,
    };
    choices
        .iter()
        .filter(|a| matches!(a, Action::Tsumo | Action::Ron))
        .find_map(|a| k.ai_skip_win(&t, seat, a))
        .map_or(0, |s| match s {
            mj_core::kyoku::SkipKind::Tsumo => 1,
            mj_core::kyoku::SkipKind::Ron => 2,
            mj_core::kyoku::SkipKind::KitaRon => 3,
            mj_core::kyoku::SkipKind::Chankan => 4,
        })
}

/// CURRICULUM_V2 §5：RuleBot の席も 3 着確定の和了をしない（評価の比べが偏らないように）。外す和了を選択肢から除いて選ぶ
fn bot_choose(
    cfg: &EnvConfig,
    key: &str,
    g: &mj_core::game::Game,
    k: &mj_core::kyoku::Kyoku,
    d: &mj_core::kyoku::Decision,
) -> Action {
    let a = with_worker(&cfg.rules, key, |_, bot| bot.choose(k, d));
    if !cfg.skip_win
        || !matches!(a, Action::Tsumo | Action::Ron)
        || skip_win_code(g, k, d.seat, std::slice::from_ref(&a)) == 0
    {
        return a;
    }
    let rest = mj_core::kyoku::Decision {
        seat: d.seat,
        choices: d.choices.iter().filter(|c| **c != a).copied().collect(),
    };
    with_worker(&cfg.rules, key, |_, bot| bot.choose(k, &rest))
}

/// 牌譜の `game_id`（注釈のキーにも使う）
pub fn log_game_id(seed: u64, game_id: i64) -> String {
    format!("mjpy-{seed}-{game_id}")
}

fn rows_of(cfg: &EnvConfig, key: &str, t: &Table, pos: usize) -> Vec<Row> {
    if t.idle || t.pending.is_empty() {
        return Vec::new();
    }
    let k = t.game.current_kyoku();
    let n = cfg.rules.table.num_players;
    let kyoku_idx = t.game.kyokus().count() as i32 - 1;
    let event_idx = k.events().len() as i32 - 1;
    with_worker(&cfg.rules, key, |obs, _| {
        t.pending
            .iter()
            .map(|p| {
                let reward = t.presets[usize::from(p.seat)].input(n);
                let ver = t
                    .obs_x
                    .as_ref()
                    .map_or_else(|| default_ver(cfg), |v| v[usize::from(p.seat)]);
                let (o, x, x3) = match ver {
                    2 => {
                        let (o, x) = obs.observe_with_x(k.events(), p.seat, &p.choices, &reward);
                        (o, Some(x), None)
                    }
                    3 => {
                        let (o, x) = obs.observe_with_x3(k.events(), p.seat, &p.choices, &reward);
                        (o, None, Some(x))
                    }
                    _ => (
                        obs.observe(k.events(), p.seat, &p.choices, &reward),
                        None,
                        None,
                    ),
                };
                let debug = cfg
                    .debug_obs
                    .then(|| debug_row(&cfg.rules, k, p.seat, &p.choices));
                debug_assert!(p.choices.iter().all(|a| if is_wide(&cfg.rules) {
                    wide_action_to_id(a).is_some()
                } else {
                    action_to_id(a).is_some()
                }));
                let ron_by: [u64; 3] = std::array::from_fn(|i| {
                    let o = i as u8 + 1;
                    if o < n {
                        k.ron_kinds_by(p.seat, (p.seat + o) % n)
                    } else {
                        0
                    }
                });
                Row {
                    decision_id: p.decision_id,
                    table: t.idx as i64,
                    seat: p.seat as i8,
                    game_id: t.game_id,
                    kyoku_idx,
                    event_idx,
                    shanten: o.shanten,
                    kyotaku_now: k.kyotaku(),
                    scores_now: std::array::from_fn(|i| k.scores().get(i).copied().unwrap_or(0)),
                    policy: o.policy,
                    events: o.events,
                    mask: o.mask,
                    critic: o.critic,
                    aux: o.aux,
                    cand_x: o.cand_x,
                    cand_waits: o.cand_waits,
                    debug,
                    branch_of: t.branch.map_or(-1, |b| b.parent),
                    branch_rep: t.branch.map_or(-1, |b| b.rep as i32),
                    branch_cand: t.branch.map_or(-1, |b| b.cand as i32),
                    deal_in: k.deal_in_kinds(p.seat),
                    opp_facts: o.opp_facts,
                    opp_facts_ext: o.opp_facts_ext,
                    table_facts: o.table_facts,
                    fever_x: o.fever_x,
                    fever_opp: o.fever_opp,
                    x,
                    x3,
                    ron_by,
                    han_step: if cfg.label_han_step {
                        han_step_label(k, p.seat, &p.choices, n, Some(&ron_by))
                    } else {
                        Vec::new()
                    },
                    skip_win: if cfg.skip_win {
                        skip_win_code(&t.game, k, p.seat, &p.choices)
                    } else {
                        0
                    },
                    han_step_full: if cfg.label_han_step && cfg.debug_obs {
                        han_step_label(k, p.seat, &p.choices, n, None)
                    } else {
                        Vec::new()
                    },
                    tenpai_rule: std::array::from_fn(|i| {
                        let o = i as u8 + 1;
                        o < n && k.tenpai_by_rule((p.seat + o) % n)
                    }),
                    kyoku_start: kyoku_state_of(k.events()),
                    reward_in: reward,
                    preset_ids: std::array::from_fn(|s| {
                        t.presets.get(s).map_or(-1, |q| {
                            mj_features::reward::PRESETS
                                .iter()
                                .position(|x| x.id == q.id)
                                .map_or(-1, |i| i as i32)
                        })
                    }),
                    pos,
                }
            })
            .collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use mj_core::rules::presets;
    use mj_features::NUM_ACTIONS;

    fn cfg(seed: u64, threads: usize) -> EnvConfig {
        EnvConfig {
            threads,
            record_logs: true,
            ..EnvConfig::new(
                presets::with(&presets::tenhou_sanma(), "[table]\nlength = 'single'"),
                8,
                seed,
                RewardSpec::parse("tenhou-sanma-7dan+").unwrap(),
            )
        }
    }

    /// 作った席の見え方：手 14 枚（2p3p4p 5p6p7p 2s3s4s 6s7s8s 9p 東）、東を切って 9p の単騎で立直した後の b_nuki（RECHECK_CORRECT_PLAN §8.13）。
    /// `others`：他家が抜いた・河に出た牌（種類, 枚数）、`own_nuki`：自分の抜いた牌
    fn b_nuki_case(others: &[(usize, u8)], own_nuki: &[(usize, u8)]) -> i8 {
        use mj_core::kyoku::{SeatExt, SeatView};
        use mj_core::tile::TileKind;
        let rules = presets::fever_sanma();
        let mut hand = [0u8; 34];
        for k in [10, 11, 12, 13, 14, 15, 19, 20, 21, 23, 24, 25, 17, 27] {
            hand[k] += 1;
        }
        let mut seen = hand;
        let mut ext = SeatExt::default();
        let mut kita = 0u8;
        for &(k, n) in others {
            seen[k] += n;
        }
        for &(k, n) in own_nuki {
            seen[k] += n;
            kita += n;
            ext.pulled[k] += n;
        }
        let v = SeatView {
            hand,
            sets: vec![],
            closed: true,
            seen,
            copies: mj_core::wall::kind_copies(&rules.tiles),
            shape_frozen: false,
            dora_indicators: vec![],
            bakaze: TileKind::new(27).unwrap(),
            jikaze: TileKind::new(28).unwrap(),
            oya: false,
            aka: 0,
            kita,
            riichi_genbutsu: vec![],
            ext,
        };
        let cache = mj_features::fever_dist::FeverCache::new();
        debug_b_nuki_after_reach(&rules, &v, TileKind::new(27).unwrap(), &cache)
    }

    #[test]
    fn debug_b_nuki_is_unreachable_when_the_nuki_tiles_are_gone() {
        // 牌の枚数（フィーバー三麻：1m 4 枚・フィ萬 2 枚・バ萬 2 枚）
        let copies = mj_core::wall::kind_copies(&presets::fever_sanma().tiles);
        assert_eq!((copies[0], copies[2], copies[4]), (4, 2, 2));
        // 何も見えていない：1m 2 枚・フィ萬・バ萬を引いて抜けば届く
        let open = b_nuki_case(&[], &[]);
        assert!((0..9).contains(&open), "{open}");
        // 見えている 1m が 3 枚以上 → 残り 1 枚で 2 枚にならない
        assert_eq!(b_nuki_case(&[(0, 3)], &[]), 9);
        assert_eq!(b_nuki_case(&[(0, 4)], &[]), 9);
        // フィ萬・バ萬が 2 枚とも見えている
        assert_eq!(b_nuki_case(&[(2, 2)], &[]), 9);
        assert_eq!(b_nuki_case(&[(4, 2)], &[]), 9);
        // 届く手：他家の 1m 2 枚（残り 2 枚）・フィ萬 1 枚・バ萬 1 枚は 9 にならない
        let a = b_nuki_case(&[(0, 2), (2, 1), (4, 1)], &[]);
        assert!((0..9).contains(&a), "{a}");
        // 自分が 1m を 2 枚抜いていれば、他家の 1m 2 枚（全部見えた）でも届く。抜いた分だけ道のりは短い
        let b = b_nuki_case(&[(0, 2)], &[(0, 2)]);
        assert!((0..9).contains(&b) && b < open, "{b} {open}");
        // 自分がフィ萬を抜いていれば、もう 1 枚のフィ萬が見えていても届く
        let c = b_nuki_case(&[(2, 1)], &[(2, 1)]);
        assert!((0..9).contains(&c), "{c}");
    }

    #[test]
    fn reshuffle_keeps_seen_tiles_and_the_multiset() {
        use mj_core::wall::{WallSpec, generate_wall};
        let r = presets::tenhou_sanma();
        let spec = WallSpec::of(&r);
        let w0 = generate_wall(&spec, 12345, 0);
        let (front, back_used, revealed) = (17usize, 2usize, 2usize);
        let mut w = w0.clone();
        reshuffle_wall(&mut w, front, back_used, revealed, 99);
        // 配牌・引いた牌（先頭・末尾）・めくれた表示牌はそのまま
        assert_eq!(w.haipai, w0.haipai);
        assert_eq!(w.pile[..front], w0.pile[..front]);
        let end = w0.pile.len() - back_used;
        assert_eq!(w.pile[end..], w0.pile[end..]);
        assert_eq!(
            w.dora_indicators[..revealed],
            w0.dora_indicators[..revealed]
        );
        assert_eq!(w.pile.len(), w0.pile.len());
        // 見ていない牌の集合は同じで、並びは変わる
        let unseen = |w: &mj_core::wall::Wall| {
            let mut v: Vec<_> = w.pile[front..end]
                .iter()
                .chain(&w.dora_indicators[revealed..])
                .chain(&w.ura_indicators)
                .copied()
                .collect();
            v.sort();
            v
        };
        assert_eq!(unseen(&w), unseen(&w0));
        assert_ne!(w.pile, w0.pile);
        // 同じ種なら同じ混ぜ方
        let mut w2 = w0.clone();
        reshuffle_wall(&mut w2, front, back_used, revealed, 99);
        assert_eq!(w, w2);
    }

    /// 合法手のうち番号が最小のものを選ぶ（決定論の確認用）
    fn first_legal(b: &Batch) -> Vec<i64> {
        (0..b.decision_id.len())
            .map(|i| {
                b.mask[i * NUM_ACTIONS..(i + 1) * NUM_ACTIONS]
                    .iter()
                    .position(|&x| x)
                    .unwrap() as i64
            })
            .collect()
    }

    /// （観測の一部, 終わった対局の（game_id, 報酬, プリセット））
    type RunResult = (Vec<f32>, Vec<(i64, Vec<f32>, Vec<&'static str>)>);

    fn run(seed: u64, threads: usize, steps: usize) -> RunResult {
        let mut env = VecEnv::new(cfg(seed, threads));
        let mut b = env.observe();
        let mut fin = Vec::new();
        let mut sig = Vec::new();
        for _ in 0..steps {
            let a = first_legal(&b);
            sig.extend(b.policy.iter().take(16));
            b = env.step(&b.decision_id.clone(), &a).unwrap();
            for f in &b.finished {
                assert!(f.log_jsonl.as_ref().unwrap().contains("game_end"));
                fin.push((
                    f.game_id,
                    f.rewards.clone().expect("rewards"),
                    f.presets.clone(),
                ));
            }
        }
        (sig, fin)
    }

    #[test]
    fn deterministic_across_threads() {
        let a = run(5, 1, 300);
        let b = run(5, 4, 300);
        assert_eq!(a, b);
        assert!(!a.1.is_empty(), "some games finished");
        let mut env = VecEnv::new(cfg(5, 2));
        let mut b = env.observe();
        for _ in 0..300 {
            let a = first_legal(&b);
            b = env.step(&b.decision_id.clone(), &a).unwrap();
            for f in &b.finished {
                assert_eq!(f.overflow, 0);
            }
        }
        assert_eq!(
            env.overflow_total(),
            0,
            "event sequence exceeded max_events (D-045)"
        );
    }

    #[test]
    fn rejects_bad_answers() {
        let mut env = VecEnv::new(cfg(1, 2));
        let b = env.observe();
        let ids = b.decision_id.clone();
        let a = first_legal(&b);
        assert_eq!(
            env.step(&ids[1..], &a[1..]).unwrap_err(),
            EnvError::Unanswered(ids[0])
        );
        assert!(matches!(
            env.step(&[12345], &[0]).unwrap_err(),
            EnvError::UnknownDecision(12345)
        ));
        // 合法でない行動（マスクが false の番号）
        let bad = (0..NUM_ACTIONS).find(|&i| !b.mask[i]).unwrap() as i64;
        let mut a2 = a.clone();
        a2[0] = bad;
        assert!(matches!(
            env.step(&ids, &a2).unwrap_err(),
            EnvError::IllegalAction { .. }
        ));
    }

    /// 対局の通し番号は卓の番号の順に振られ、`first_game_index` から始めれば同じ牌山の列になる（再開）
    #[test]
    fn game_index_resume() {
        let mut env = VecEnv::new(cfg(9, 3));
        let mut b = env.observe();
        let mut seen: Vec<(i64, u64)> = Vec::new();
        for _ in 0..200 {
            let a = first_legal(&b);
            b = env.step(&b.decision_id.clone(), &a).unwrap();
            seen.extend(b.finished.iter().map(|f| (f.game_id, f.game_seed)));
        }
        let next = env.next_game_index();
        assert!(next >= 8 + seen.len() as u64);
        for &(id, s) in &seen {
            assert_eq!(s, game_seed(9, id as u64));
        }
        // 再開：次の番号から始めると、卓 i の最初の対局は next + i
        let env2 = VecEnv::new(EnvConfig {
            first_game_index: next,
            ..cfg(9, 2)
        });
        let ids: Vec<i64> = env2.tables.iter().map(|t| t.game_id).collect();
        assert_eq!(ids, (0..8).map(|i| next as i64 + i).collect::<Vec<_>>());
    }

    /// D-099：枝分かれの卓は、もとの局面の複製（牌譜は枝分かれの点まで同じで、次は決めた候補の行動）。候補ごと・繰り返しごとに
    /// 1つずつ局の終わりで終わり、`branch` の印が付く。枝分かれの卓の行は `branch_of` に印が付き、もとの卓は変わらず進む
    fn hanchan_cfg(seed: u64) -> EnvConfig {
        EnvConfig {
            threads: 2,
            record_logs: true,
            ..EnvConfig::new(
                presets::tenhou_sanma(),
                4,
                seed,
                RewardSpec::parse("tenhou-sanma-7dan+").unwrap(),
            )
        }
    }

    /// ③（2026-12-10）：半荘で、終わった局の記録が全部の局について 1 回ずつ出て、次の局の始まりの状態がその次の局の行の
    /// 「局の始まり」と同じ、点数の移動 ＝ 終わり − 始まり、終局の局だけ next が None。行の局の始まりの状態は牌譜の kyoku_start と同じ
    #[test]
    fn hanchan_kyoku_ends_chain_into_the_next_kyoku_start() {
        let mut env = VecEnv::new(EnvConfig {
            schedule: Some(
                (0..4)
                    .map(|g| GameSpec {
                        game_id: g,
                        game_seed: 100 + g as u64,
                        bots: vec![false; 3],
                        names: None,
                        reshuffle: None,
                        obs_x: None,
                        start: None,
                    })
                    .collect(),
            ),
            ..hanchan_cfg(5)
        });
        let mut b = env.observe();
        let mut ends: Vec<KyokuEndRec> = Vec::new();
        let mut starts: std::collections::BTreeMap<(i64, i32), (Vec<i32>, Vec<i32>)> =
            Default::default();
        let mut fins = Vec::new();
        let mut steps = 0;
        loop {
            for i in 0..b.decision_id.len() {
                let key = (b.game_id[i], b.kyoku_idx[i]);
                let sc = b.kyoku_start_scores[i * 4..i * 4 + 3].to_vec();
                let info = b.kyoku_start_info[i * 5..i * 5 + 5].to_vec();
                let prev = starts.insert(key, (sc.clone(), info.clone()));
                assert!(
                    prev.is_none_or(|p| p == (sc, info)),
                    "same kyoku, same start state"
                );
            }
            ends.extend(b.kyoku_ends.iter().cloned());
            fins.extend(b.finished.iter().cloned());
            if env.is_done() {
                break;
            }
            let a = first_legal(&b);
            b = env.step(&b.decision_id, &a).unwrap();
            steps += 1;
            assert!(steps < 20_000);
        }
        assert_eq!(fins.len(), 4);
        for f in &fins {
            let mut ks: Vec<&KyokuEndRec> =
                ends.iter().filter(|r| r.game_id == f.game_id).collect();
            ks.sort_by_key(|r| r.kyoku_idx);
            assert_eq!(ks.len() as u32, f.kyokus, "every kyoku once");
            for (i, r) in ks.iter().enumerate() {
                assert_eq!(r.kyoku_idx, i as i32);
                assert_eq!(
                    r.deltas,
                    r.scores_after
                        .iter()
                        .zip(&r.start.scores)
                        .map(|(a, b)| a - b)
                        .collect::<Vec<_>>()
                );
                if i + 1 < ks.len() {
                    assert!(!r.game_over);
                    assert_eq!(
                        r.next.as_ref(),
                        Some(&ks[i + 1].start),
                        "next = start of the next kyoku"
                    );
                } else {
                    assert!(r.game_over && r.next.is_none());
                }
                if let Some((sc, info)) = starts.get(&(f.game_id, r.kyoku_idx)) {
                    assert_eq!(sc, &r.start.scores[..3].to_vec());
                    assert_eq!(
                        info,
                        &vec![
                            i32::from(r.start.bakaze),
                            i32::from(r.start.kyoku),
                            r.start.honba as i32,
                            r.start.kyotaku as i32,
                            i32::from(r.start.oya)
                        ]
                    );
                }
            }
        }
    }

    /// ③：半荘の枝分かれの卓は、枝分かれした局の終わりで終わり、その局の記録（次の局の始まり）が付く。もとの卓は続く
    #[test]
    fn hanchan_branch_tables_end_at_the_kyoku_end() {
        let mut env = VecEnv::new(hanchan_cfg(9));
        let mut b = env.observe();
        let (did, kyoku) = loop {
            let i = (0..b.decision_id.len()).find(|&i| {
                b.mask[i * NUM_ACTIONS..(i + 1) * NUM_ACTIONS]
                    .iter()
                    .filter(|&&x| x)
                    .count()
                    >= 2
            });
            if let Some(i) = i {
                break (b.decision_id[i], b.kyoku_idx[i]);
            }
            let a = first_legal(&b);
            b = env.step(&b.decision_id, &a).unwrap();
        };
        let i = b.decision_id.iter().position(|&d| d == did).unwrap();
        let legal: Vec<i64> = (0..NUM_ACTIONS as i64)
            .filter(|&a| b.mask[i * NUM_ACTIONS + a as usize])
            .collect();
        env.branch(did, &legal[..2], 2, 3).unwrap();
        let mut got = Vec::new();
        for _ in 0..5000 {
            got.extend(b.finished.iter().filter(|f| f.branch.is_some()).cloned());
            if got.len() >= 4 {
                break;
            }
            let a = first_legal(&b);
            b = env.step(&b.decision_id, &a).unwrap();
        }
        assert_eq!(got.len(), 4, "2 candidates x 2 reps");
        for f in &got {
            let r = f.kyoku_end.as_ref().expect("kyoku end record");
            assert_eq!(r.kyoku_idx, kyoku);
            assert_eq!(f.scores, r.scores_after);
            assert!(r.game_over || r.next.is_some());
        }
        assert!(
            !env.tables.iter().any(|t| t.branch.is_some()),
            "finished branch tables are removed"
        );
    }

    #[test]
    fn pon_pairs_discard_the_chosen_tile_right_after_the_pon() {
        // CURRICULUM_V2 §7：「ポン＋切る牌」の組。follow_observe はポンの後の判断の観測（局の状態は変えない）、
        // branch_then の卓はポンが通った直後に決めた牌を切る（その席には聞かない）
        use mj_core::event::Event;
        let mut env = VecEnv::new(cfg(5, 2));
        let mut b = env.observe();
        let (did, seat, pon) = 'found: loop {
            for t in &env.tables {
                for p in &t.pending {
                    if let Some(a) = p.choices.iter().find(|a| matches!(a, Action::Pon(..))) {
                        break 'found (
                            p.decision_id,
                            p.seat,
                            i64::from(action_to_id(a).unwrap().0),
                        );
                    }
                }
            }
            let a = first_legal(&b);
            b = env.step(&b.decision_id, &a).unwrap();
        };
        let pass = i64::from(action_to_id(&Action::Pass).unwrap().0);
        let n_tables = env.tables.len();
        let before: Vec<usize> = env
            .tables
            .iter()
            .map(|t| t.game.current_kyoku().events().len())
            .collect();
        let fo = env.follow_observe(did, pon).unwrap();
        assert_eq!(fo.decision_id, vec![-1]);
        assert_eq!(fo.seat, vec![seat as i8]);
        assert!(fo.kyoku_ends.is_empty());
        let after: Vec<usize> = env
            .tables
            .iter()
            .map(|t| t.game.current_kyoku().events().len())
            .collect();
        assert_eq!(
            (env.tables.len(), &before),
            (n_tables, &after),
            "follow_observe does not move the tables"
        );
        let legal: Vec<i64> = (0..NUM_ACTIONS as i64)
            .filter(|&a| fo.mask[a as usize])
            .collect();
        assert!(!legal.is_empty());
        // 最初の合法手でない牌を選ぶ（first_legal で進めると違う牌になる）
        let d = *legal.last().unwrap();
        let Action::Dahai { tile, .. } = id_to_action(ActionId(d as u16)) else {
            panic!("discard after pon")
        };
        assert!(
            env.branch_then(did, &[pass, pon], &[-1, d, 0], 1, 3)
                .is_err(),
            "lengths differ"
        );
        assert!(
            env.branch_then(did, &[pass, pon], &[d, -1], 1, 3).is_err(),
            "a discard only after a pon"
        );
        assert_eq!(
            env.branch_then(did, &[pass, pon], &[-1, d], 2, 3).unwrap(),
            4
        );
        let k0 = env
            .tables
            .iter()
            .find(|t| t.pending.iter().any(|p| p.decision_id == did))
            .unwrap()
            .game
            .current_kyoku()
            .events()
            .len();
        let mut checked = 0;
        for _ in 0..2000 {
            for t in env
                .tables
                .iter()
                .filter(|t| t.branch.is_some_and(|br| br.cand == 1))
            {
                let ev = t.game.current_kyoku().events();
                if let Some(j) = (k0..ev.len())
                    .find(|&j| matches!(ev[j], Event::Pon { actor, .. } if actor == seat))
                    && j + 1 < ev.len()
                {
                    match &ev[j + 1] {
                        Event::Dahai { actor, pai, .. } => {
                            assert!(*actor == seat && pai.kind() == tile.kind())
                        }
                        e => panic!("after the pon: {e:?}"),
                    }
                    checked += 1;
                }
            }
            if !env.tables.iter().any(|t| t.branch.is_some()) {
                break;
            }
            let a = first_legal(&b);
            b = env.step(&b.decision_id, &a).unwrap();
        }
        assert!(checked > 0, "the pon went through in some branch table");
    }

    #[test]
    fn branch_tables_copy_the_state() {
        let mut env = VecEnv::new(cfg(31, 2));
        let mut b = env.observe();
        // 合法手が3つ以上ある判断まで進める
        let did = loop {
            let i = (0..b.decision_id.len()).find(|&i| {
                b.mask[i * NUM_ACTIONS..(i + 1) * NUM_ACTIONS]
                    .iter()
                    .filter(|&&x| x)
                    .count()
                    >= 3
            });
            if let Some(i) = i {
                break b.decision_id[i];
            }
            let a = first_legal(&b);
            b = env.step(&b.decision_id, &a).unwrap();
        };
        let i = b.decision_id.iter().position(|&d| d == did).unwrap();
        let legal: Vec<i64> = (0..NUM_ACTIONS as i64)
            .filter(|&a| b.mask[i * NUM_ACTIONS + a as usize])
            .collect();
        let cands = [legal[0], legal[legal.len() - 1]];
        let parent = env
            .tables
            .iter()
            .find(|t| t.pending.iter().any(|p| p.decision_id == did))
            .unwrap();
        let k0 = parent.game.current_kyoku().clone();
        let seat = parent
            .pending
            .iter()
            .find(|p| p.decision_id == did)
            .unwrap()
            .seat;
        let n_tables = env.tables.len();
        assert_eq!(env.branch(did, &cands, 3, 7).unwrap(), 6);
        assert!(env.branch(did, &[-1], 1, 7).is_err());
        // 複製：もとの局のイベント列がそのまま先頭にある
        for t in &env.tables[n_tables..] {
            let k = t.game.current_kyoku();
            assert_eq!(
                &k.events()[..k0.events().len()],
                k0.events(),
                "same history up to the branch point"
            );
            // 判断した席以外の手は同じか、その後のツモの1枚だけ増えている（判断した席だけの場はその場で進めるため）
            for s in 0..3u8 {
                if s != seat {
                    let (now, before) = (k.concealed_counts(s), k0.concealed_counts(s));
                    let added: i32 = (0..34)
                        .map(|x| i32::from(now[x]) - i32::from(before[x]))
                        .inspect(|d| assert!(*d >= 0))
                        .sum();
                    assert!(added <= 1);
                }
            }
        }
        // 判断ポイントの ID は重ならない
        let b = env.observe();
        let mut ids = b.decision_id.clone();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), b.decision_id.len());
        assert!(b.branch_of.iter().all(|&x| x == -1 || x == did));
        // 全部を局の終わりまで進める：枝ごとに1回だけ終わり、印が付く。終わった枝分かれの卓は消える
        let mut fins: Vec<Finished> = b.finished.clone();
        let mut b = b;
        for _ in 0..2000 {
            if !env.tables.iter().any(|t| t.branch.is_some()) {
                break;
            }
            let a = first_legal(&b);
            b = env.step(&b.decision_id, &a).unwrap();
            fins.extend(b.finished.iter().filter(|f| f.branch.is_some()).cloned());
        }
        assert_eq!(
            env.tables.len(),
            n_tables,
            "finished branch tables are removed"
        );
        let mut seen = std::collections::BTreeSet::new();
        for f in fins.iter().filter(|f| f.branch.is_some()) {
            let br = f.branch.unwrap();
            assert_eq!((br.parent, br.seat), (did, seat));
            assert!(f.log_jsonl.is_none());
            seen.insert((br.cand, br.rep));
        }
        assert_eq!(seen.len(), 6, "each branch ends once");
    }

    /// 決めた対局の一覧とボットの席：ボットの席の判断は返さず、一覧が尽きたら終わる
    #[test]
    fn schedule_with_bot_seats() {
        let n = 3;
        let mut specs = Vec::new();
        for g in 0..12i64 {
            let mut bots = vec![false; n];
            bots[(g as usize) % n] = true;
            specs.push(GameSpec {
                game_id: 1000 + g,
                game_seed: 77 + (g as u64) / 3,
                bots,
                names: None,
                reshuffle: None,
                obs_x: None,
                start: None,
            });
        }
        let mut env = VecEnv::new(EnvConfig {
            schedule: Some(specs.clone()),
            num_tables: 5,
            ..cfg(3, 2)
        });
        let mut b = env.observe();
        let mut done: Vec<Finished> = b.finished.clone();
        let mut steps = 0;
        while !env.is_done() {
            for i in 0..b.decision_id.len() {
                let g = b.game_id[i];
                let spec = specs.iter().find(|s| s.game_id == g).unwrap();
                assert!(
                    !spec.bots[b.seat[i] as usize],
                    "bot seat returned to Python"
                );
            }
            let a = first_legal(&b);
            b = env.step(&b.decision_id.clone(), &a).unwrap();
            done.extend(b.finished.iter().cloned());
            steps += 1;
            assert!(steps < 100_000);
        }
        assert!(b.decision_id.is_empty());
        let mut ids: Vec<i64> = done.iter().map(|f| f.game_id).collect();
        ids.sort();
        assert_eq!(ids, (1000..1012).collect::<Vec<_>>());
        for f in &done {
            let spec = specs.iter().find(|s| s.game_id == f.game_id).unwrap();
            assert_eq!(f.game_seed, spec.game_seed);
            assert_eq!(f.bots, spec.bots);
            assert_eq!(f.stats.iter().map(|s| s.kyokus).sum::<u32>(), 3);
        }
    }

    /// CURRICULUM_V2 §17.2（オーナー 2026-12-21）：広い卓（フィーバー三麻、1 局戦）の環境。行動の数は 370、合法手マスクの幅・
    /// 番号の行き来（番号 → 行動 → 番号）・`fever_x`・`cand_x`・`cand_waits` の幅、足した番号（325〜）の行動を実際に打てること、
    /// フィーバーの① の報酬のもと（`hora` ＋ `exhaustive_tenpai`）が牌譜のイベントから数えた値と同じこと
    #[test]
    fn fever_tables_use_the_wide_action_ids() {
        let mut env = VecEnv::new(EnvConfig {
            threads: 2,
            record_logs: true,
            obs_x3: true,
            ..EnvConfig::new(
                presets::fever_sanma(),
                6,
                41,
                RewardSpec::parse("tenhou-sanma-7dan+").unwrap(),
            )
        });
        assert!(env.wide());
        let na = env.num_actions();
        assert_eq!(na, mj_features::wide::NUM_ACTIONS_WIDE);
        assert_eq!(na, 370);
        let names = env.action_names();
        assert_eq!(names.len(), 370);
        for i in 0..na as i64 {
            let a = env.decode_action(i).unwrap();
            assert_eq!(i64::from(env.encode_action(&a).unwrap().0), i, "{a}");
        }
        assert!(env.decode_action(na as i64).is_none());
        let mut b = env.observe();
        let (mut wide_chosen, mut finished, mut rng) = (0usize, Vec::new(), 12345u64);
        for _ in 0..4000 {
            let n = b.decision_id.len();
            assert_eq!(b.mask.len(), n * na);
            assert_eq!(b.fever_x.len(), n * mj_features::obs::FEVER_X);
            assert_eq!(b.cand_x.len(), n * mj_features::obs::CAND_X_WIDE);
            assert_eq!(
                b.cand_waits.len(),
                n * mj_features::obs::CAND_WAIT_SLOTS_WIDE
            );
            let acts: Vec<i64> = (0..n)
                .map(|i| {
                    let legal: Vec<usize> = (0..na).filter(|&a| b.mask[i * na + a]).collect();
                    rng = rng
                        .wrapping_mul(6364136223846793005)
                        .wrapping_add(1442695040888963407);
                    legal[(rng >> 33) as usize % legal.len()] as i64
                })
                .collect();
            wide_chosen += acts.iter().filter(|&&a| a >= NUM_ACTIONS as i64).count();
            b = env.step(&b.decision_id.clone(), &acts).unwrap();
            finished.extend(b.finished.iter().cloned());
        }
        assert!(wide_chosen > 0, "no action with a wide id was played");
        assert!(finished.len() >= 20, "{} games", finished.len());
        let mut saw_fever_win = false;
        for f in &finished {
            let (mut hora, mut tenpai) = (vec![0u32; 3], vec![0u32; 3]);
            for line in f.log_jsonl.as_deref().unwrap().lines() {
                let e: serde_json::Value = serde_json::from_str(line).unwrap();
                match e["type"].as_str() {
                    Some("hora") => hora[e["actor"].as_u64().unwrap() as usize] += 1,
                    Some("ryukyoku")
                        if matches!(
                            e["reason"].as_str(),
                            Some("exhaustive" | "nagashi_mangan" | "nagashi_yakuman")
                        ) =>
                    {
                        for (s, t) in e["tenpai"].as_array().unwrap().iter().enumerate() {
                            tenpai[s] += u32::from(t.as_bool().unwrap());
                        }
                    }
                    _ => {}
                }
            }
            saw_fever_win |= hora.iter().any(|&h| h >= 2);
            for s in 0..3 {
                assert_eq!(f.stats[s].hora, hora[s], "game {} seat {s}", f.game_id);
                assert_eq!(
                    f.stats[s].exhaustive_tenpai, tenpai[s],
                    "game {} seat {s}",
                    f.game_id
                );
            }
        }
        eprintln!(
            "fever tables: {} games, wide ids chosen {wide_chosen}, fever multi-win seen {saw_fever_win}",
            finished.len()
        );
    }

    /// 番号のない手の外し（オーナー 2026-12-25、案 2）：4 回ポンした後の手が抜きドラの牌だけになる局の選択肢（mj-features の
    /// tests/action_space_wide.rs の `four_pons_then_only_nuki` が手で組んだ局で確かめた選択肢と同じ）。1m とフィ萬なら 1m だけを残し、
    /// フィ萬とバ萬なら方策に渡さずに一番小さい手を打つ。広くない卓（`None`）は何も変えない
    #[test]
    fn idless_choices_are_dropped_or_auto_played_and_counted() {
        use mj_features::wide::wide_legal_mask;
        let scene =
            |names: &[&str]| -> Vec<Action> { names.iter().map(|s| s.parse().unwrap()).collect() };
        let a: Action = "dahai:1m".parse().unwrap();
        let fi: Action = "dahai:Fm".parse().unwrap();
        let ba: Action = "dahai:Bm".parse().unwrap();
        let c = IdlessCounts::default();
        let mixed = scene(&["dahai:1m", "dahai:Fm"]);
        assert_eq!(mixed, vec![a, fi]);
        // 広くない卓の形（None）：そのまま
        assert_eq!(drop_idless(None, &mixed), Ok(mixed.clone()));
        let kept = drop_idless(Some(&c), &mixed).expect("1m has an id");
        assert_eq!(kept, vec![a]);
        let m = wide_legal_mask(&kept);
        assert_eq!(m.iter().filter(|&&x| x).count(), 1);
        let only = scene(&["dahai:Fm", "dahai:Bm"]);
        assert_eq!(only.len(), 2);
        assert!(only.contains(&fi) && only.contains(&ba));
        let first = *only.iter().min().unwrap();
        assert_eq!(drop_idless(Some(&c), &only), Err(first));
        let got = |x: &AtomicU64| x.load(Ordering::Relaxed);
        assert_eq!(
            (
                got(&c.dropped_decisions),
                got(&c.dropped_actions),
                got(&c.auto_played)
            ),
            (1, 1, 1)
        );
        // 番号のある手だけの判断は数えない
        assert_eq!(drop_idless(Some(&c), &kept), Ok(kept.clone()));
        assert_eq!(got(&c.dropped_decisions), 1);
    }
}
