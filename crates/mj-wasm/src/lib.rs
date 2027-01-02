//! 牌譜の再生を WASM から呼ぶ（`web/packages/engine` が Worker で読み込む）。
//!
//! ```js
//! const r = new Replay(jsonlText);          // 型で読み、局ごとに分ける（読めなければ例外）
//! const meta = JSON.parse(r.meta());         // ReplayMeta（局の一覧・席・対局の結果）
//! const states = JSON.parse(r.kyoku_states(kyokuIdx)); // TableView[]（各イベントを当てた直後の卓）
//! ```
//! 返す JSON の型は `web/packages/log-types`（mj-log から生成）。卓の状態を作るのは `mj_log::view` だけで、
//! 画面は描くだけにする（原則1）。

use wasm_bindgen::prelude::*;

pub mod drawn;
pub mod game;
pub mod model;
pub mod rules_edit;
pub mod tiles_edit;
pub mod truth;

#[wasm_bindgen]
pub struct Replay {
    inner: mj_log::view::Replay,
    /// 北抜き・暗槓・加槓の「ツモった牌を使ったか」：牌譜の欄とエンジンの値（`drawn.rs`）
    fields: drawn::Fields,
}

#[wasm_bindgen]
impl Replay {
    #[wasm_bindgen(constructor)]
    pub fn new(jsonl: &str) -> Result<Replay, JsError> {
        let inner = mj_log::view::Replay::from_jsonl(jsonl).map_err(|e| JsError::new(&e))?;
        let fields = drawn::Fields::from_jsonl(jsonl).map_err(|e| JsError::new(&e))?;
        Ok(Replay { inner, fields })
    }

    /// `ReplayMeta` の JSON
    pub fn meta(&self) -> String {
        serde_json::to_string(&self.inner.meta()).expect("serialize")
    }

    /// `TableView[]` の JSON
    pub fn kyoku_states(&self, kyoku_idx: i32) -> Result<String, JsError> {
        let v = self
            .inner
            .kyoku_states(kyoku_idx)
            .map_err(|e| JsError::new(&e))?;
        Ok(serde_json::to_string(&v).expect("serialize"))
    }

    /// 1局の北抜き・暗槓・加槓で、ツモった牌を使ったか（`drawn.rs`）の JSON 配列
    pub fn drawn_uses(&self, kyoku_idx: i32) -> Result<String, JsError> {
        let v = drawn::drawn_uses(&self.inner, &self.fields, kyoku_idx)
            .map_err(|e| JsError::new(&e))?;
        Ok(serde_json::to_string(&v).expect("serialize"))
    }
}

/// 注釈（`*.annot.jsonl`）を型で読み、`Annotation[]` の JSON を返す（読めなければ例外）
#[wasm_bindgen]
pub fn parse_annotations(jsonl: &str) -> Result<String, JsError> {
    let a = mj_log::schema::parse_annotations(jsonl).map_err(|e| JsError::new(&e))?;
    Ok(serde_json::to_string(&a).expect("serialize"))
}

/// 予測の確認（REPLAY_UI §12）：全情報版の牌譜と判断ポイントのキー `[[kyoku_idx, event_idx, seat], ...]` から、
/// 本当の値（他家のシャンテン数・待ち・手牌、山の残り、打牌の候補の当たり牌、局の結果）の JSON を返す（`truth.rs`）
#[wasm_bindgen]
pub fn predict_truth(jsonl: &str, keys_json: &str) -> Result<String, JsError> {
    truth::predict_truth(jsonl, keys_json).map_err(|e| JsError::new(&e))
}

/// 対戦モード（段 G1、docs/spec/GAME_PROTOCOL.md）：Worker の中で 1 局戦を進める（`game.rs`）。
/// 画面へ渡すのは `update` の中身（人の席から見てよいものだけ）と、終わった後の `finished_log` だけ
#[wasm_bindgen]
pub struct GameSession {
    inner: game::Session,
}

/// [`GameSession::submit`]・[`TableSession::submit`] の中身（申し出の JSON を読み、返りの JSON を作る）
fn submit_of(
    inner: &mut game::Session,
    kyoku_idx: f64,
    submit_json: &str,
) -> Result<String, JsError> {
    let s: game::SpeedSubmit =
        serde_json::from_str(submit_json).map_err(|e| JsError::new(&format!("submit: {e}")))?;
    if !(kyoku_idx >= 0.0 && kyoku_idx.fract() == 0.0 && kyoku_idx < 9.0e15) {
        return Err(JsError::new(&format!(
            "submit: kyoku_idx {kyoku_idx} is not an index"
        )));
    }
    let r = inner
        .submit(kyoku_idx as u64, &s)
        .map_err(|e| JsError::new(&e))?;
    Ok(match r {
        None => serde_json::json!({"ok": true}),
        Some(why) => serde_json::json!({"rejected": why}),
    }
    .to_string())
}

#[wasm_bindgen]
impl GameSession {
    /// `start` の設定（JSON：seed・human_seat・salt・game_id・players・engine_git）
    #[wasm_bindgen(constructor)]
    pub fn new(config_json: &str) -> Result<GameSession, JsError> {
        let cfg = game::Config::from_json(config_json).map_err(|e| JsError::new(&e))?;
        let inner = game::Session::new(cfg).map_err(|e| JsError::new(&e))?;
        Ok(GameSession { inner })
    }

    /// 席視点版の牌譜の `from` 行目から `to` 行目の手前まで（省略すると全部）の差分（GAME_PROTOCOL §5 の update）の JSON
    pub fn update(&self, from: usize, to: Option<usize>) -> Result<String, JsError> {
        self.inner
            .update_json_of(self.inner.human_seat(), from, to)
            .map_err(|e| JsError::new(&e))
    }

    /// まだ送っていない行の送り方（GAME_PROTOCOL §5.1）：`[{to, wait: "discard" | "turn" | null}, …]` の JSON。
    /// Worker が使うだけで、画面には送らない
    pub fn send_plan(&self, from: usize) -> Result<String, JsError> {
        let v: Vec<serde_json::Value> = self
            .inner
            .send_plan(from)
            .map_err(|e| JsError::new(&e))?
            .iter()
            .map(|s| serde_json::json!({"to": s.to, "wait": s.wait.map(game::Wait::name)}))
            .collect();
        Ok(serde_json::Value::Array(v).to_string())
    }

    /// 抽選で選ぶ相手のための乱数（0 以上 1 未満。対局の種・席・判断の番号から。GAME_PROTOCOL §6）
    pub fn sample_unit(&self, seat: u8) -> f64 {
        self.inner.sample_unit(seat)
    }

    /// 相手の席の選択肢 `[[席, [表記…]], …]` の JSON（人の席は入らない）
    pub fn opponents(&self) -> String {
        serde_json::to_string(&self.inner.pending().bots).expect("serialize")
    }

    /// RuleBot の行動（表記）
    pub fn rulebot(&self, seat: u8) -> Result<String, JsError> {
        self.inner.rulebot(seat).map_err(|e| JsError::new(&e))
    }

    /// 相手の観測の報酬の区画に入れたプリセット
    pub fn reward_preset(&self) -> String {
        self.inner.reward_preset().to_string()
    }

    /// 相手の席の観測（選択肢と、モデルの入力の全部：policy・events・events_len・mask・cand_x・cand_waits・opp_facts・table_facts）の JSON。
    /// G3 でモデルに渡す
    pub fn observation(&self, seat: u8) -> Result<String, JsError> {
        let v = self.inner.observation(seat).map_err(|e| JsError::new(&e))?;
        Ok(v.to_string())
    }

    /// 判断ポイントの全部の席の行動 `[[席, 表記], …]` を受け取って進める（拒んだら例外で、何も変わらない）
    pub fn act(&mut self, actions_json: &str) -> Result<(), JsError> {
        let a: Vec<(u8, String)> =
            serde_json::from_str(actions_json).map_err(|e| JsError::new(&format!("act: {e}")))?;
        self.inner.act(&a).map_err(|e| JsError::new(&e))
    }

    /// スピードアップモードの今の判断ポイント `{kyoku_idx, window, draw_open, turn_held, decisions: [{seat, window, human, choices}]}` の JSON
    /// （モードを切った卓は decisions が空。サーバーの中だけで使い、どの画面にも送らない）
    pub fn speed_pending(&self) -> String {
        serde_json::to_string(&self.inner.speed_pending()).expect("serialize")
    }

    /// スピードアップモードの申し出 1 つ（`{kind: "act", seat, window, action}`・`{kind: "draw_open", window}`・`{kind: "timeout", seat, window}`）。
    /// 返りは `{"ok":true}` か `{"rejected":"late"|"not_a_choice"|"held"|"not_speed"}`。読めない申し出は例外
    pub fn submit(&mut self, kyoku_idx: f64, submit_json: &str) -> Result<String, JsError> {
        submit_of(&mut self.inner, kyoku_idx, submit_json)
    }

    /// スピードアップモードの判断ポイント（席・窓）への RuleBot の行動（AI の表記。考える時間は入れない）
    pub fn rulebot_speed(&self, seat: u8, window: u32) -> Result<String, JsError> {
        self.inner
            .rulebot_speed(seat, window)
            .map_err(|e| JsError::new(&e))
    }

    /// 人の「全抜き」（GAME_PROTOCOL §3 の nuki）：予定を立て、最初に送る行動を返す（抜ける牌が 2 枚以上ないときは例外）
    pub fn nuki_all(&mut self) -> Result<String, JsError> {
        self.inner.nuki(None).map_err(|e| JsError::new(&e))
    }

    /// 選んだ牌（人の表記の並びの JSON）をまとめて抜く（GAME_UI §9.1 B）。全抜きと同じ進め方・止まり方
    pub fn nuki_tiles(&mut self, tiles_json: &str) -> Result<String, JsError> {
        let t: Vec<String> =
            serde_json::from_str(tiles_json).map_err(|e| JsError::new(&format!("nuki: {e}")))?;
        self.inner.nuki(Some(&t)).map_err(|e| JsError::new(&e))
    }

    /// 全抜きの途中で、次に送る人の行動（途中でなければ undefined）
    pub fn nuki_next(&mut self) -> Option<String> {
        self.inner.nuki_next()
    }

    /// 判断の番号（受け付けた判断ポイントの数。相手だけの判断も数える。考えた時間の記録だけに使い、対局の途中で画面に渡さない）
    pub fn decision_number(&self) -> f64 {
        self.inner.decision_number() as f64
    }

    /// 人の判断の番号（人が答えた判断の数。`update` の `decision`）
    pub fn human_decision(&self) -> f64 {
        self.inner.human_decision() as f64
    }

    /// 持ち時間 `{enabled, per_action, reserve}`（秒）の JSON。無効なら undefined
    pub fn time(&self) -> Option<String> {
        self.inner
            .time()
            .map(|t| serde_json::to_string(&t).expect("serialize"))
    }

    /// 人の判断で `elapsed_ms` 考えたときの残り `{decision, move, reserve, timed_out}`（0.1 秒の整数）の JSON。何も変えない
    pub fn clock(&self, elapsed_ms: f64) -> Option<String> {
        self.inner.clock(elapsed_ms).map(clock_json)
    }

    /// 人の判断が終わった：使った時間を予備から引く（行動を送る前に呼ぶ）。戻り値は `clock` と同じ形
    pub fn spend(&mut self, elapsed_ms: f64) -> Option<String> {
        self.inner.spend(elapsed_ms).map(clock_json)
    }

    /// 時間切れの行動（人の表記）。人の判断がなければ undefined
    pub fn timeout_action(&self) -> Option<String> {
        self.inner.timeout_action()
    }

    /// 最後のイベントの `[kyoku_idx, event_idx]`（局の前なら undefined）の JSON
    pub fn position(&self) -> Result<String, JsError> {
        let p = self.inner.position().map_err(|e| JsError::new(&e))?;
        Ok(serde_json::to_string(&p).expect("serialize"))
    }

    pub fn is_over(&self) -> bool {
        self.inner.is_over()
    }

    /// 全情報版の牌譜（JSONL）。終わってからだけ
    pub fn finished_log(&self) -> Result<String, JsError> {
        self.inner.finished_log().map_err(|e| JsError::new(&e))
    }

    /// 作り直した牌譜で、途中から代わりの打ち手が打ったもの：`game_start` に `standins`（一覧の JSON）を足す（GAME_PROTOCOL §5.5）
    pub fn finished_log_with_standins(&self, standins: &str) -> Result<String, JsError> {
        self.inner
            .finished_log_with_standins(standins)
            .map_err(|e| JsError::new(&e))
    }
}

/// オンライン対戦（GAME_PROTOCOL §5.6）：人の席が複数ある対局。サーバー（`web/apps/game-server`）だけが使う。
/// 中身は `GameSession` と同じ `game::Session` で、席を引数に取る。`update(席, …)` はその席の席視点版だけを返し、
/// ほかの人の席に判断があるかは入れない
#[wasm_bindgen]
pub struct TableSession {
    inner: game::Session,
}

#[wasm_bindgen]
impl TableSession {
    /// 設定は `GameSession` と同じ JSON（`human_seat` は使わない）、`human_seats` は人の席（絶対席番号）
    #[wasm_bindgen(constructor)]
    pub fn new(config_json: &str, human_seats: &[u8]) -> Result<TableSession, JsError> {
        let mut v: serde_json::Value =
            serde_json::from_str(config_json).map_err(|e| JsError::new(&format!("start: {e}")))?;
        v["human_seat"] = serde_json::json!(human_seats.first().copied().unwrap_or(0));
        let cfg = game::Config::from_json(&v.to_string()).map_err(|e| JsError::new(&e))?;
        let inner = game::Session::with_humans(cfg, human_seats).map_err(|e| JsError::new(&e))?;
        Ok(TableSession { inner })
    }

    /// 席 `seat` の `update`（GAME_PROTOCOL §5）の JSON
    pub fn update(&self, seat: u8, from: usize, to: Option<usize>) -> Result<String, JsError> {
        self.inner
            .update_json_of(seat, from, to)
            .map_err(|e| JsError::new(&e))
    }

    /// まだ送っていない行の送り方（§5.6。どの席にも同じ）：`[{to, wait}, …]` の JSON
    pub fn send_plan(&self, from: usize) -> String {
        let v: Vec<serde_json::Value> = self
            .inner
            .send_plan_table(from)
            .iter()
            .map(|s| serde_json::json!({"to": s.to, "wait": s.wait.map(game::Wait::name)}))
            .collect();
        serde_json::Value::Array(v).to_string()
    }

    /// 今の判断を待っている人の席 `[[席, [表記…]], …]` の JSON。サーバーの中だけで使い、どの画面にも送らない
    pub fn humans(&self) -> String {
        serde_json::to_string(&self.inner.pending_all().humans).expect("serialize")
    }

    /// AI の席の選択肢 `[[席, [表記…]], …]` の JSON
    pub fn opponents(&self) -> String {
        serde_json::to_string(&self.inner.pending_all().bots).expect("serialize")
    }

    /// AI の席の観測の JSON（人の席は例外）
    pub fn observation(&self, seat: u8) -> Result<String, JsError> {
        let v = self.inner.observation(seat).map_err(|e| JsError::new(&e))?;
        Ok(v.to_string())
    }

    pub fn sample_unit(&self, seat: u8) -> f64 {
        self.inner.sample_unit(seat)
    }

    /// RuleBot の行動（AI の表記）。切れた人の代わりにも使う
    pub fn rulebot(&self, seat: u8) -> Result<String, JsError> {
        self.inner.rulebot(seat).map_err(|e| JsError::new(&e))
    }

    /// 全部の席の行動 `[[席, 表記], …]`（拒んだら例外で、何も変わらない）
    pub fn act(&mut self, actions_json: &str) -> Result<(), JsError> {
        let a: Vec<(u8, String)> =
            serde_json::from_str(actions_json).map_err(|e| JsError::new(&format!("act: {e}")))?;
        self.inner.act(&a).map_err(|e| JsError::new(&e))
    }

    /// スピードアップモードの今の判断ポイント `{kyoku_idx, window, draw_open, turn_held, decisions: [{seat, window, human, choices}]}` の JSON
    /// （モードを切った卓は decisions が空。サーバーの中だけで使い、どの画面にも送らない）
    pub fn speed_pending(&self) -> String {
        serde_json::to_string(&self.inner.speed_pending()).expect("serialize")
    }

    /// スピードアップモードの申し出 1 つ（`{kind: "act", seat, window, action}`・`{kind: "draw_open", window}`・`{kind: "timeout", seat, window}`）。
    /// 返りは `{"ok":true}` か `{"rejected":"late"|"not_a_choice"|"held"|"not_speed"}`。読めない申し出は例外
    pub fn submit(&mut self, kyoku_idx: f64, submit_json: &str) -> Result<String, JsError> {
        submit_of(&mut self.inner, kyoku_idx, submit_json)
    }

    /// スピードアップモードの判断ポイント（席・窓）への RuleBot の行動（AI の表記。考える時間は入れない）
    pub fn rulebot_speed(&self, seat: u8, window: u32) -> Result<String, JsError> {
        self.inner
            .rulebot_speed(seat, window)
            .map_err(|e| JsError::new(&e))
    }

    /// 全抜き（`tiles_json` がなければ全部、あれば人の表記の並び）。最初に送る行動を返す
    pub fn nuki(&mut self, seat: u8, tiles_json: Option<String>) -> Result<String, JsError> {
        let t: Option<Vec<String>> = tiles_json
            .map(|x| serde_json::from_str(&x))
            .transpose()
            .map_err(|e| JsError::new(&format!("nuki: {e}")))?;
        self.inner
            .nuki_of(seat, t.as_deref())
            .map_err(|e| JsError::new(&e))
    }

    pub fn nuki_next(&mut self, seat: u8) -> Option<String> {
        self.inner.nuki_next_of(seat)
    }

    pub fn decision_number(&self) -> f64 {
        self.inner.decision_number() as f64
    }

    pub fn time(&self) -> Option<String> {
        self.inner
            .time()
            .map(|t| serde_json::to_string(&t).expect("serialize"))
    }

    pub fn clock(&self, seat: u8, elapsed_ms: f64) -> Option<String> {
        self.inner.clock_of(seat, elapsed_ms).map(clock_json)
    }

    pub fn spend(&mut self, seat: u8, elapsed_ms: f64) -> Option<String> {
        self.inner.spend_of(seat, elapsed_ms).map(clock_json)
    }

    pub fn timeout_action(&self, seat: u8) -> Option<String> {
        self.inner.timeout_action_of(seat)
    }

    pub fn position(&self) -> Result<String, JsError> {
        let p = self.inner.position().map_err(|e| JsError::new(&e))?;
        Ok(serde_json::to_string(&p).expect("serialize"))
    }

    pub fn is_over(&self) -> bool {
        self.inner.is_over()
    }

    /// 全情報版の牌譜（終わってからだけ）
    pub fn finished_log(&self) -> Result<String, JsError> {
        self.inner.finished_log().map_err(|e| JsError::new(&e))
    }

    pub fn finished_log_with_standins(&self, standins: &str) -> Result<String, JsError> {
        self.inner
            .finished_log_with_standins(standins)
            .map_err(|e| JsError::new(&e))
    }

    /// 今の時点までの全情報版の牌譜。途中で止まった対局をサーバーが自分のファイルに残すためだけのもので、だれにも送らない（GAME_UI §10.2.20）。
    /// 1 人の対局の `GameSession` にはない
    pub fn server_log(&self, standins: Option<String>) -> Result<String, JsError> {
        self.inner
            .log_so_far(standins.as_deref())
            .map_err(|e| JsError::new(&e))
    }
}

fn clock_json(c: game::ClockView) -> String {
    serde_json::json!({"decision": c.decision, "move": c.mv, "reserve": c.reserve, "timed_out": c.timed_out}).to_string()
}

/// 全情報版の牌譜の検査（`mj_log::validate_full` と `replay::replay_strict`）。落ちたときの記録から作り直した牌譜を確かめる
/// （GAME_UI §9.23・GAME_PROTOCOL §5 の rebuild）。`{events, kyoku, decisions}` の JSON。通らなければ例外（どの検査で落ちたかを先に書く）
#[wasm_bindgen]
pub fn check_full_log(jsonl: &str) -> Result<String, JsError> {
    let events = mj_log::parse_jsonl(jsonl).map_err(|e| JsError::new(&format!("parse: {e}")))?;
    let r =
        mj_log::validate_full(&events).map_err(|e| JsError::new(&format!("validate_full: {e}")))?;
    let d = mj_log::replay::replay_strict(&events)
        .map_err(|e| JsError::new(&format!("replay_strict: {e}")))?;
    Ok(serde_json::json!({"events": r.events, "kyoku": r.kyoku, "decisions": d.len()}).to_string())
}

/// 学習したモデル（ONNX）の manifest.json がこの対局で使えるか（`model.rs`）。`{ok, problems, inputs, engine}` の JSON
#[wasm_bindgen]
pub fn model_check(
    manifest_json: &str,
    length: &str,
    rules: Option<String>,
) -> Result<String, JsError> {
    let r = rules_of(length, rules)?;
    Ok(model::check_manifest_rules(manifest_json, &r).to_string())
}

/// 詳細設定（GAME_RULES_EDIT §2.3、D-175）：基本 `base` に変えた項目 `edits`（JSON の `{キー: 値}`）を重ねたルールの全部の値（JSON）。
/// 変えられない項目・validate を通らない形は例外
#[wasm_bindgen]
pub fn rules_full(base: &str, edits: &str) -> Result<String, JsError> {
    let e = |e: String| JsError::new(&e);
    let t = rules_edit::Table::repo();
    let r = t
        .rules_full(base, &rules_edit::edits_from_json(edits).map_err(e)?)
        .map_err(e)?;
    Ok(serde_json::to_string(&rules_edit::json_of(
        &toml::Value::Table(mj_core::rules::rules_to_table(&r)),
    ))?)
}

/// 移る間の古い形（プリセットの名前・長さ・持ち時間。友人戦の部屋のファイルと古い `set_rules`）を `{base, edits}` の JSON に直す
/// （GAME_PROTOCOL 第29版）。`edits` はプリセットと違う値だけ。直した形が `rules_full` を通らなければ例外（フィーバー三麻の持ち時間を変えた形など）
#[wasm_bindgen]
pub fn rules_detail_of(rules: &str, length: &str, time: Option<String>) -> Result<String, JsError> {
    let e = |e: String| JsError::new(&e);
    let (base, edits) = game::detail_of(rules, length, time.as_deref()).map_err(e)?;
    Ok(serde_json::json!({"base": base, "edits": rules_edit::edits_json(&edits)}).to_string())
}

/// ルールの文字列の中身（`rules_edit::Table::string_json`。圧縮と頭の字は画面の側）
#[wasm_bindgen]
pub fn rules_string_json(base: &str, edits: &str) -> Result<String, JsError> {
    let e = |e: String| JsError::new(&e);
    let t = rules_edit::Table::repo();
    Ok(
        t.string_json(base, &rules_edit::edits_from_json(edits).map_err(e)?)
            .map_err(e)?
            .to_string(),
    )
}

/// ルールの文字列の中身を読む：`{ok: true, base, edits}` か `{ok: false, reason}`（何も変えない。理由は画面に出す言葉）
#[wasm_bindgen]
pub fn rules_string_read(json: &str) -> String {
    use serde_json::json;
    match rules_edit::Table::repo().read_string_json(json) {
        Ok((base, edits)) => {
            json!({"ok": true, "base": base, "edits": rules_edit::edits_json(&edits)})
        }
        Err(reason) => json!({"ok": false, "reason": reason}),
    }
    .to_string()
}

/// 詳細設定の窓の中身（`rules_edit::Table::view`）。
/// 牌の設定のまとまりを出す基本（出し方の表の `tiles = true`）では、`tiles` に `tiles_view` と同じ中身を入れる（GAME_TILES_UI §1）
#[wasm_bindgen]
pub fn rules_edit_view(base: &str, edits: &str) -> Result<String, JsError> {
    let e = |e: String| JsError::new(&e);
    let t = rules_edit::Table::repo();
    let mut v = t
        .view(base, &rules_edit::edits_from_json(edits).map_err(e)?)
        .map_err(e)?;
    if t.base_of(base).map_err(e)?.tiles {
        v["tiles"] = serde_json::from_str(&tiles_view(base, edits)?)?;
    }
    Ok(v.to_string())
}

/// 詳細設定の 1 つの項目を変える（`rules_edit::Table::edit`）。
/// `{ok: true, edits, fixed: [{key, from, to, because, text}]}` か `{ok: false, refused}`（何も変えない。理由は validate などの言葉）
#[wasm_bindgen]
pub fn rules_edit(base: &str, edits: &str, key: &str, value: &str) -> Result<String, JsError> {
    let e = |e: String| JsError::new(&e);
    let t = rules_edit::Table::repo();
    let edits = rules_edit::edits_from_json(edits).map_err(e)?;
    let v: serde_json::Value = serde_json::from_str(value)?;
    let v = toml::Value::try_from(v).map_err(|x| JsError::new(&x.to_string()))?;
    Ok(edited_json(t.edit(base, &edits, key, v)).to_string())
}

/// `Table::edit` の答えを `{ok: true, edits, fixed}` か `{ok: false, refused}` に
fn edited_json(x: Result<rules_edit::Edited, String>) -> serde_json::Value {
    use serde_json::json;
    match x {
        Ok(x) => json!({
            "ok": true,
            "edits": rules_edit::edits_json(&x.edits),
            "fixed": x.fixed.iter().map(|f| json!({
                "key": f.key, "from": rules_edit::json_of(&f.from), "to": rules_edit::json_of(&f.to),
                "because": f.because, "text": f.text,
            })).collect::<Vec<_>>(),
        }),
        Err(r) => json!({"ok": false, "refused": r}),
    }
}

/// 効果の番号表（GAME_TILES_UI §6 の `effects()`）：mj-core の `EFFECTS` の `{ id, name, title, max, made }` を同じ順に
#[wasm_bindgen]
pub fn tiles_effects() -> String {
    tiles_edit::effects_json().to_string()
}

/// 牌の設定の行（`tiles.set` の値の JSON の列）を CSV に（GAME_TILES_UI §2。CRLF、BOM なし：ファイルにする時に画面が付ける）
#[wasm_bindgen]
pub fn tiles_csv_write(rows: &str) -> Result<String, JsError> {
    let rows: Vec<mj_core::rules::TileSetRow> = serde_json::from_str(rows)?;
    Ok(tiles_edit::csv_write(&rows))
}

/// CSV を読む（GAME_TILES_UI §2.3）：`{ok: true, rows}`（並べた行）か `{ok: false, errors: [{line, message}]}`（何も変えない）。
/// 全体の決まり（合計・対局になるか）は、この行を `tiles.set` にした時の validate が見る
#[wasm_bindgen]
pub fn tiles_csv_read(text: &str) -> String {
    use serde_json::json;
    match tiles_edit::csv_read(text) {
        Ok(rows) => json!({"ok": true, "rows": tiles_edit::rows_json(&rows)}),
        Err(es) => json!({"ok": false, "errors": es.iter().map(|e| json!({"line": e.line, "message": e.message})).collect::<Vec<_>>()}),
    }
    .to_string()
}

/// 牌の表の合計（GAME_TILES_UI §1.2）：基本 `base` に `edits` を重ねたルールの牌山の合計と種類ごとの合計（mj-core の `TileTable`）。
/// 牌の設定を使っているか（`using`）と、その行（`rows`、使っていなければ null）、この対局の牌の行（`table_rows`：使っていない卓は
/// 今の牌のキーを mj-core の `tile_set_rows_of` で直したもの。G3）も
#[wasm_bindgen]
pub fn tiles_view(base: &str, edits: &str) -> Result<String, JsError> {
    use serde_json::json;
    let e = |e: String| JsError::new(&e);
    let t = rules_edit::Table::repo();
    let r = t
        .rules_full(base, &rules_edit::edits_from_json(edits).map_err(e)?)
        .map_err(e)?;
    let table = mj_core::tile_table::TileTable::of(&r.tiles);
    let using = !r.tiles.set.is_empty();
    Ok(json!({
        "using": using,
        "rows": if using { tiles_edit::rows_json(&r.tiles.set) } else { serde_json::Value::Null },
        // この対局の牌（対局中のパネルの「この対局の牌」、G3）：牌の設定の行か、今の牌のキーを mj-core の tile_set_rows_of で直した行
        "table_rows": tiles_edit::rows_json(&mj_core::rules::tile_set_rows_of(&r).rows),
        "totals": tiles_edit::totals_json(&table),
    })
    .to_string())
}

/// 牌の設定のまとまりの 1 つの変更（GAME_TILES_UI §1.3・§6、`tiles_edit::Op` の JSON：`{"op": "count", "tile": "5p", "color": "red", "count": 2}` など）。
/// 答えは `rules_edit` と同じ形：`{ok: true, edits, fixed}` か `{ok: false, refused}`（何も変えない。理由は validate などの言葉のまま）。
/// 描き直す行と合計は、新しい `edits` で `tiles_view` を呼んで取る
#[wasm_bindgen]
pub fn tiles_edit(base: &str, edits: &str, op: &str) -> Result<String, JsError> {
    let e = |e: String| JsError::new(&e);
    let t = rules_edit::Table::repo();
    let edits = rules_edit::edits_from_json(edits).map_err(e)?;
    let op: tiles_edit::Op = serde_json::from_str(op)?;
    Ok(edited_json(tiles_edit::edit(&t, base, &edits, &op)).to_string())
}

/// 学習したモデルが詳細設定のルールで使えるか（`model::check_manifest_rules` をそのまま。GAME_RULES_EDIT §3）
#[wasm_bindgen]
pub fn model_check_rules(manifest_json: &str, base: &str, edits: &str) -> Result<String, JsError> {
    let e = |e: String| JsError::new(&e);
    let t = rules_edit::Table::repo();
    let r = t
        .rules_full(base, &rules_edit::edits_from_json(edits).map_err(e)?)
        .map_err(e)?;
    Ok(model::check_manifest_rules(manifest_json, &r).to_string())
}

/// そのルールの卓の形（GAME_PROTOCOL §2）：`{num_players, chi, kita}`（人数・チーがあるか・北抜きがあるか）。
/// 画面と対戦のサーバーは、席の数・チーのキー・北抜きのボタンをこの値で決める（人数をコードに書かない）
#[wasm_bindgen]
pub fn rules_shape(length: &str, rules: Option<String>) -> Result<String, JsError> {
    Ok(game::rules_shape(&rules_of(length, rules)?).to_string())
}

/// そのルールの持ち時間（`rules.time` の JSON。相手を選ぶ窓の「ルールのまま」の値を画面に書かないため）
#[wasm_bindgen]
pub fn rules_time(length: &str, rules: Option<String>) -> Result<String, JsError> {
    let t = rules_of(length, rules)?.time;
    Ok(serde_json::to_string(&t)?)
}

/// 対局のルール（GAME_PROTOCOL §2、第29版）。`rules` はプリセットの名前（省くと天鳳三麻）か、`{base, edits}` の JSON の文字。
/// `length` は名前の形の長さ（空なら 1 局戦）。`{base, edits}` の形では移る間だけ読み、空でなくてルールの `table.length` と違えば例外
fn rules_of(length: &str, rules: Option<String>) -> Result<mj_core::rules::Rules, JsError> {
    let e = |e: String| JsError::new(&e);
    let spec = match rules.as_deref().map(str::trim) {
        None => None,
        Some(r) if r.starts_with('{') => Some(serde_json::from_str::<serde_json::Value>(r)?),
        Some(r) => Some(serde_json::Value::String(r.to_string())),
    };
    let (preset, edits) = game::parse_rules_spec(spec.as_ref()).map_err(e)?;
    let l = if length.is_empty() {
        game::Length::Single
    } else {
        game::Length::parse(length).map_err(e)?
    };
    let detail = edits.map(|edits| game::Detail {
        edits,
        length_given: !length.is_empty(),
    });
    game::rules_for(preset, detail.as_ref(), l, None).map_err(e)
}

/// 基本設定の窓の中身（GAME_PROTOCOL §2 第29版、出し方の表の `order`・`basic`。`GAME_FORMS` の代わり）：
/// `[{base, title, edit, basic: [{key, title, values: [{value, text}]}]}]`（基本の並びは画面の選択肢の順）
#[wasm_bindgen]
pub fn rules_edit_basic() -> String {
    rules_edit::Table::repo().basic_json().to_string()
}

/// 行動の番号（ACTION_SPACE）→ 表記（AI・ボットの表記）。`count` はモデルの manifest の `actions.count`（325 か 370。省くと 325）
#[wasm_bindgen]
pub fn action_name(id: usize, count: Option<usize>) -> Result<String, JsError> {
    model::action_name_for(id, count.unwrap_or(mj_features::NUM_ACTIONS))
        .map_err(|e| JsError::new(&e))
}

/// 相手の観測の報酬の区画に既定で入れるプリセット（学習で最も多く使われたもの）
#[wasm_bindgen]
pub fn default_reward_preset() -> String {
    model::default_reward_preset().to_string()
}

/// テスト用：書き出しの fixture の局面を WASM の中で作り直し、作った入力と fixture の入力を比べる（`model::match_fixture`）
#[wasm_bindgen]
pub struct FixtureCheck {
    inner: model::Fixture,
}

#[wasm_bindgen]
impl FixtureCheck {
    #[wasm_bindgen(constructor)]
    pub fn new(index_json: &str, rows: usize, seed: f64) -> Result<FixtureCheck, JsError> {
        let inner =
            model::Fixture::new(index_json, rows, seed as u64).map_err(|e| JsError::new(&e))?;
        Ok(FixtureCheck { inner })
    }

    /// index.json の名前（logits_torch を含む）
    pub fn names(&self) -> Vec<String> {
        self.inner.names()
    }

    pub fn add(&mut self, name: &str, bytes: Vec<u8>) -> Result<(), JsError> {
        self.inner.add(name, bytes).map_err(|e| JsError::new(&e))
    }

    /// rows.json（行ごとの対局の種・席・局・イベント）。あれば種・席で局面を作る
    pub fn set_rows(&mut self, rows_json: &str) -> Result<(), JsError> {
        self.inner.set_rows(rows_json).map_err(|e| JsError::new(&e))
    }

    /// 突き合わせの結果の JSON
    /// length：その fixture の対局の形（manifest の rules.length：single・hanchan）
    pub fn run(&self, reward_offset: usize, length: &str) -> Result<String, JsError> {
        let l = game::Length::parse(length).map_err(|e| JsError::new(&e))?;
        model::match_fixture_for(&self.inner, reward_offset, l)
            .map(|v| v.to_string())
            .map_err(|e| JsError::new(&e))
    }

    /// manifest のルールと報酬で突き合わせる（フィーバー三麻のモデルも。`model::match_fixture_manifest`）
    pub fn run_manifest(&self, manifest_json: &str) -> Result<String, JsError> {
        model::match_fixture_manifest(&self.inner, manifest_json)
            .map(|v| v.to_string())
            .map_err(|e| JsError::new(&e))
    }
}
