//! 学習したモデル（ONNX、docs/spec/ONNX_EXPORT.md）を相手にするための受け口（段 G3、GAME_PROTOCOL §6）。
//!
//! - モデルの入力は全部 mj-features の `Observer::observe` が作る観測そのもの（D-043：観測を作る実装は 1 つだけ）。
//!   ここで行うのは、学習の側（mj-py の `pack`）と同じ並べ方にすることだけ：`events` を `MAX_EVENTS` 行にして足りない行を −1 で埋め、
//!   `events_len` を入れた行の数にする。`cand_waits` は i64 に
//! - 観測の報酬の区画（policy の 435〜440）は、mj-features の報酬のプリセット（`reward::preset(..).input(人数)`）から作る。
//!   既定は学習（`tenhou-sanma-7dan+`）で最も多く抽選されたプリセット `tenhou-sanma-7dan-tonnan`（重み 1098 / 1458）
//! - モデルの manifest.json が、この対局（ルール・行動の番号表・観測の形）に合うかを確かめる
//! - fixture（書き出しのときの判断 500 件）の局面を作り直し、作った観測が fixture の入力と同じかを確かめる（テスト用）

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::rules::{Rules, presets};
use mj_core::rules_diff::{RuleDiff, diff};
use mj_features::obs::{EVENT_FIELDS, MAX_EVENTS, Observer, RewardInput, rule_feature_keys};
use mj_features::reward::{distribution, preset};
use mj_features::wide::{NUM_ACTIONS_WIDE, num_actions, wide_action_to_id, wide_id_to_action};
use mj_features::{ActionId, NUM_ACTIONS, action_to_id, id_to_action};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

/// 学習で使った報酬の抽選（manifest の `reward.spec`）
pub const TRAINED_REWARD_SPEC: &str = "tenhou-sanma-7dan+";

/// 報酬なし（manifest の `reward.spec` と報酬のプリセットの名前。フィーバー三麻の学習）
pub const NO_REWARD: &str = "none";

/// そのルールの対局で相手のモデルに入れる既定の報酬のプリセット：広い卓（フィーバー三麻）は報酬なし、ほかは `default_reward_preset`
pub fn default_reward_preset_for(rules: &Rules) -> &'static str {
    if num_actions(rules) == NUM_ACTIONS_WIDE {
        NO_REWARD
    } else {
        default_reward_preset()
    }
}

/// 既定の報酬のプリセット：`TRAINED_REWARD_SPEC` の抽選で重みの一番大きいもの（mj-features の `distribution` から選ぶ）
pub fn default_reward_preset() -> &'static str {
    distribution(TRAINED_REWARD_SPEC)
        .expect("trained reward spec")
        .into_iter()
        .max_by_key(|(_, w)| *w)
        .expect("non-empty")
        .0
        .id
}

/// プリセットの名前 → 観測の報酬の入力（人数は対局のルールから）
pub fn reward_input(preset_id: &str, rules: &Rules) -> Result<RewardInput, String> {
    // 報酬なし（観測の reward 区画は 0）：フィーバー三麻の学習の形（manifest の reward.spec = "none"、2026-12-31）
    if preset_id == NO_REWARD {
        return Ok(mj_features::reward::NONE.input(rules.table.num_players));
    }
    let p = preset(preset_id).ok_or_else(|| format!("unknown reward preset {preset_id}"))?;
    Ok(p.input(rules.table.num_players))
}

/// モデルに渡す入力の全部（ONNX_EXPORT §2.1 の名前・型・形。行は 1 つ）
#[derive(Debug, Clone, PartialEq)]
pub struct ModelInputs {
    pub policy: Vec<f32>,
    /// MAX_EVENTS × EVENT_FIELDS（足りない行は −1）
    pub events: Vec<i16>,
    pub events_len: i32,
    pub mask: Vec<bool>,
    pub cand_x: Vec<f32>,
    pub cand_waits: Vec<i64>,
    pub opp_facts: Vec<f32>,
    pub table_facts: Vec<f32>,
    /// 相手ごとの足した事実（3 × 40、2026-12-10 の ③ の準備〔D-161〕。読むモデルの manifest の inputs にあるときだけ渡す）
    pub opp_facts_ext: Vec<f32>,
    /// 観測の版 3 の足した配列とフィーバーの事実（広い卓〔フィーバー三麻、行動 370〕だけ。学習の mj-py の `pack` と同じ並べ方。
    /// フィーバー ② のモデル fever2b の入力、2026-12-31）
    pub x3: Option<X3Inputs>,
}

/// 観測の版 3（OBS_V3_DESIGN §J）の足した配列とフィーバーの事実。並べ方は mj-py の `pack`（crates/mj-py/src/env.rs）と同じ
#[derive(Debug, Clone, PartialEq)]
pub struct X3Inputs {
    pub state_x3: Vec<f32>,
    /// MAX_EVENTS（events と同じ位置で、入れた行の後は 0）
    pub events_x: Vec<i16>,
    /// TILE_X3_ROWS（足りない分は −1）
    pub tile_ids3: Vec<i8>,
    /// TILE_X3_ROWS × 行の欄（足りない分は 0）。ONNX の型は float16（画面の側で直す）
    pub tile_x3: Vec<f32>,
    /// 枠 × ACT_X3_PER。ONNX の型は float16
    pub act_x3: Vec<f32>,
    pub fever_x: Vec<f32>,
}

impl ModelInputs {
    /// 局の全情報のイベント列（判断ポイントまで）・席・選択肢・報酬の入力から（観測は mj-features）
    pub fn observe(
        obs: &Observer,
        events: &[Event],
        seat: u8,
        choices: &[Action],
        reward: &RewardInput,
    ) -> ModelInputs {
        Self::observe_for(obs, events, seat, choices, reward, false)
    }

    /// x3 なら、観測の版 3 の足した配列とフィーバーの事実も作る（広い卓のモデル。今の観測の値は `observe` と同じ）
    pub fn observe_for(
        obs: &Observer,
        events: &[Event],
        seat: u8,
        choices: &[Action],
        reward: &RewardInput,
        x3: bool,
    ) -> ModelInputs {
        let (o, x) = if x3 {
            let (o, x) = obs.observe_with_x3(events, seat, choices, reward);
            (o, Some(x))
        } else {
            (obs.observe(events, seat, choices, reward), None)
        };
        let kept = &o.events[..o.events.len().min(MAX_EVENTS)];
        let x3 = x.map(|x| {
            use mj_features::obs::TILE_X3_ROWS;
            let per = obs.tile_x3_per();
            let k = x.tile_ids.len().min(TILE_X3_ROWS);
            let mut tile_ids3: Vec<i8> = x.tile_ids[..k].iter().map(|&i| i as i8).collect();
            tile_ids3.resize(TILE_X3_ROWS, -1);
            let mut tile_x3 = x.tile_x[..k * per].to_vec();
            tile_x3.resize(TILE_X3_ROWS * per, 0.0);
            let mut events_x: Vec<i16> = x.events_x.iter().take(kept.len()).copied().collect();
            events_x.resize(MAX_EVENTS, 0);
            X3Inputs {
                state_x3: x.state_x,
                events_x,
                tile_ids3,
                tile_x3,
                act_x3: x.act_x,
                fever_x: o.fever_x.clone(),
            }
        });
        let mut ev = Vec::with_capacity(MAX_EVENTS * EVENT_FIELDS);
        for t in kept {
            ev.extend_from_slice(t);
        }
        ev.resize(MAX_EVENTS * EVENT_FIELDS, -1);
        ModelInputs {
            policy: o.policy,
            events: ev,
            events_len: kept.len() as i32,
            mask: o.mask,
            cand_x: o.cand_x,
            cand_waits: o.cand_waits.iter().map(|&x| x as i64).collect(),
            opp_facts: o.opp_facts,
            table_facts: o.table_facts,
            opp_facts_ext: o.opp_facts_ext,
            x3,
        }
    }

    pub fn to_json(&self) -> Value {
        let mut v = json!({
            "policy": self.policy,
            "events": self.events,
            "events_len": self.events_len,
            "mask": self.mask,
            "cand_x": self.cand_x,
            "cand_waits": self.cand_waits,
            "opp_facts": self.opp_facts,
            "table_facts": self.table_facts,
            "opp_facts_ext": self.opp_facts_ext,
        });
        if let Some(x) = &self.x3 {
            v["state_x3"] = json!(x.state_x3);
            v["events_x"] = json!(x.events_x);
            v["tile_ids3"] = json!(x.tile_ids3);
            v["tile_x3"] = json!(x.tile_x3);
            v["act_x3"] = json!(x.act_x3);
            v["fever_x"] = json!(x.fever_x);
        }
        v
    }
}

/// 今の卓（325 個）の行動の番号表の版（manifest の `actions.names_sha256` と同じ作り：表記を改行でつないだものの sha256）
pub fn actions_sha256() -> String {
    actions_sha256_for(NUM_ACTIONS).expect("the table of 325")
}

/// 行動の数（325：今の卓、370：広い卓。mj-features の `wide::num_actions`）の番号表の版。ほかの数は断る
pub fn actions_sha256_for(count: usize) -> Result<String, String> {
    let names = (0..count)
        .map(|i| action_name_for(i, count))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(hex(&Sha256::digest(names.join("\n").as_bytes())))
}

/// そのルールの卓の行動の数（観測の mask の長さと同じ。ルールのキーから決まる：`wide::is_wide`）
pub fn action_count(rules: &Rules) -> usize {
    num_actions(rules)
}

/// ルールの特徴の項目の版（manifest の `observation.rule_feature_keys_sha256`）
pub fn rule_feature_keys_sha256() -> String {
    hex(&Sha256::digest(rule_feature_keys().join("\n").as_bytes()))
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// 番号 → 行動の表記（AI・ボットの表記）。今の卓の表（325 個）
pub fn action_name(id: usize) -> Result<String, String> {
    action_name_for(id, NUM_ACTIONS)
}

/// 番号 → 行動の表記。表は行動の数（manifest の `actions.count`）で選ぶ：325 は今の表、370 は広い表（前の 325 個は同じ番号・同じ行動）
pub fn action_name_for(id: usize, count: usize) -> Result<String, String> {
    if count != NUM_ACTIONS && count != NUM_ACTIONS_WIDE {
        return Err(format!(
            "action count {count} is not {NUM_ACTIONS} or {NUM_ACTIONS_WIDE}"
        ));
    }
    if id >= count {
        return Err(format!("action id {id} is out of 0..{count}"));
    }
    let id = ActionId(id as u16);
    Ok(if count == NUM_ACTIONS {
        id_to_action(id)
    } else {
        wide_id_to_action(id)
    }
    .to_string())
}

/// 番号のある選択肢だけ（そのルールの表で。学習の環境の mj-py `env::drop_idless` と同じ外し方）。
/// 広い卓では、鳴いた後に抜けず、ほかに切れる牌がない時のフィ萬・バ萬の手出しなどに番号がない（mj-features の `wide::actions_without_id`）。
/// 全部に番号がなければ `Err(一番小さい手)`：方策に渡さずにその手を打つ（学習と同じ）。今の卓（325 個）では全部の手に番号があり、何も外さない
pub fn drop_idless(rules: &Rules, choices: &[Action]) -> Result<Vec<Action>, Action> {
    let wide = num_actions(rules) == NUM_ACTIONS_WIDE;
    let has_id = |a: &Action| {
        if wide {
            wide_action_to_id(a).is_some()
        } else {
            action_to_id(a).is_some()
        }
    };
    let keep: Vec<Action> = choices.iter().filter(|a| has_id(a)).copied().collect();
    if keep.is_empty() {
        return Err(*choices.iter().min().expect("a decision has choices"));
    }
    Ok(keep)
}

/// manifest のルールの対局の形（rules.length：single か hanchan。ほかは None）
pub fn manifest_length(m: &Value) -> Option<crate::game::Length> {
    crate::game::Length::parse(m["rules"]["length"].as_str()?).ok()
}

/// manifest のプリセットの名前と、学んだ時のルールを作る関数と、学んだ時の報酬（manifest の `reward.spec`）
type ManifestPreset = (&'static str, fn() -> Rules, &'static str);

/// manifest の `rules.preset` の名前 → 学んだ時のルール（上書きの前）。名前はここだけで読む（コードの中でプリセットを決め打ちにしない）。
const MANIFEST_PRESETS: &[ManifestPreset] = &[
    // manifest の "tenhou-sanma" は、学んだ時（2026-12-18 の直しの前）の値 ＝ 凍結した `tenhou-sanma-v1`
    (
        "tenhou-sanma",
        presets::tenhou_sanma_v1,
        TRAINED_REWARD_SPEC,
    ),
    // フィーバー三麻（行動 370 の広い卓）。フィーバー ② のモデル fever2b（2026-12-31 の書き出し。オーナーの頼み 2026-12-31）。
    // 報酬なしで学んだ（観測の reward 区画は 0。CURRICULUM_V2 §17.2）
    ("fever-sanma", presets::fever_sanma, NO_REWARD),
];

/// この画面で扱える入力の名前（ONNX_EXPORT §2.1）
pub const KNOWN_INPUTS: &[&str] = &[
    "policy",
    "events",
    "events_len",
    "mask",
    "cand_x",
    "cand_waits",
    "opp_facts",
    "table_facts",
    "opp_facts_ext",
    // 観測の版 3 とフィーバーの事実（広い卓のモデル。2026-12-31、fever2b）
    "state_x3",
    "events_x",
    "tile_ids3",
    "tile_x3",
    "act_x3",
    "fever_x",
];

/// manifest.json がこの対局で使えるか。使えない理由の一覧（空なら使える）と、エンジンの側の値
pub fn check_manifest(text: &str) -> Value {
    check_manifest_for(text, crate::game::Length::Single)
}

/// manifest.json が、その形（1 局戦・半荘）の対局で使えるか（ルールを対局の形のルールと比べる）
pub fn check_manifest_for(text: &str, length: crate::game::Length) -> Value {
    check_manifest_rules(text, &crate::game::game_rules_for(length))
}

/// manifest.json が、そのルールの対局で使えるか。ルールは**打ち方に効く項目**だけを比べる（MODEL_CHECK_PLAN §2、D-170。
/// 効かない項目〔持ち時間など〕の違いは使えるままにし、`notes` にだけ出す）
pub fn check_manifest_rules(text: &str, game: &Rules) -> Value {
    let mut problems: Vec<String> = Vec::new();
    let mut notes: Vec<String> = Vec::new();
    let m: Value = match serde_json::from_str(text) {
        Ok(v) => v,
        Err(e) => return json!({"ok": false, "problems": [format!("manifest.json: {e}")]}),
    };
    if m["format"] != "mj-onnx-policy/1" {
        problems.push(format!("format {} is not mj-onnx-policy/1", m["format"]));
    }
    // ルール：manifest のプリセットと上書きから作ったルールと、対局のルールで、打ち方に効く項目が全部同じ
    let known = |p: Option<&str>| MANIFEST_PRESETS.iter().find(|(n, _, _)| Some(*n) == p);
    let want_reward = known(m["rules"]["preset"].as_str()).map_or(TRAINED_REWARD_SPEC, |p| p.2);
    match (
        known(m["rules"]["preset"].as_str()),
        m["rules"]["overrides"].as_str(),
    ) {
        (Some((_, base, _)), Some(o)) => {
            match std::panic::catch_unwind(|| presets::with(&base(), o)) {
                Ok(r) => {
                    let (play, other): (Vec<_>, Vec<_>) =
                        diff(&r, game).into_iter().partition(|d| d.play);
                    let keys =
                        |v: &[RuleDiff]| v.iter().map(|d| d.key).collect::<Vec<_>>().join(", ");
                    if !play.is_empty() {
                        problems.push(format!("rules differ from the game: {}", keys(&play)));
                    }
                    if !other.is_empty() {
                        notes.push(format!(
                            "rules that do not affect play differ: {}",
                            keys(&other)
                        ));
                    }
                }
                Err(_) => problems.push(format!("rules overrides cannot be read: {o:?}")),
            }
        }
        (_, _) => problems.push(format!(
            "rules preset {:?} is not {} (the only rules of the game)",
            m["rules"]["preset"].as_str(),
            MANIFEST_PRESETS
                .iter()
                .map(|(n, _, _)| *n)
                .collect::<Vec<_>>()
                .join(" or ")
        )),
    }
    // 行動の番号表：対局のルールの卓の数（325 か 370）の表と、manifest の数・版が同じ
    let count = action_count(game);
    let engine_actions = actions_sha256_for(count).expect("325 or 370");
    if m["actions"]["names_sha256"].as_str() != Some(engine_actions.as_str())
        || m["actions"]["count"].as_u64() != Some(count as u64)
    {
        problems.push(format!(
            "action table {} differs from the engine's {engine_actions}",
            m["actions"]["names_sha256"]
        ));
    }
    let obs = Observer::new(game);
    let dim = obs.layout().policy();
    if m["observation"]["policy_dim"].as_u64() != Some(dim as u64) {
        problems.push(format!(
            "policy_dim {} differs from the engine's {dim}",
            m["observation"]["policy_dim"]
        ));
    }
    let rk = rule_feature_keys_sha256();
    if m["observation"]["rule_feature_keys_sha256"].as_str() != Some(rk.as_str()) {
        problems.push("rule feature keys differ from the engine's".into());
    }
    if m["observation"]["max_events"].as_u64() != Some(MAX_EVENTS as u64) {
        problems.push(format!(
            "max_events {} is not {MAX_EVENTS}",
            m["observation"]["max_events"]
        ));
    }
    let inputs: Vec<String> = m["inputs"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|i| i["name"].as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    if inputs.is_empty() {
        problems.push("no inputs".into());
    }
    for i in &inputs {
        if !KNOWN_INPUTS.contains(&i.as_str()) {
            problems.push(format!("unknown input {i}"));
        }
    }
    // 確かめの資料の行ごとの局面の場所（rows.json）がない古い書き出しは使わない（局面を作り直して確かめられないため）
    if m["fixture"]["rows_file"].as_str().is_none() {
        problems.push("the export has no rows.json (fixture rows); export it again".into());
    }
    if m["reward"]["spec"].as_str() != Some(want_reward) {
        problems.push(format!(
            "reward spec {} is not {want_reward}",
            m["reward"]["spec"]
        ));
    }
    json!({
        "ok": problems.is_empty(),
        "problems": problems,
        "notes": notes,
        "inputs": inputs,
        "engine": {"actions_sha256": engine_actions, "actions_count": count, "rule_feature_keys_sha256": rk, "policy_dim": dim, "max_events": MAX_EVENTS},
    })
}

/// 観測の報酬の区画（policy の offset から 6 個）
pub fn reward_section(policy: &[f32], offset: usize) -> Vec<f32> {
    policy[offset..offset + 6].to_vec()
}

// ------------------------------------------------------------------ fixture の局面の作り直し（テスト用）

/// fixture の入力の配列（index.json の名前ごとの生のバイト列。リトルエンディアン）
pub struct Fixture {
    pub rows: usize,
    pub seed: u64,
    arrays: std::collections::HashMap<String, (String, Vec<usize>, Vec<u8>)>,
    /// 行ごとの局面の場所（fixture/rows.json、2026-12-07 の書き出しから。ONNX_EXPORT §2）。古い書き出しにはない
    places: Option<Vec<Place>>,
}

/// rows.json の 1 行：その行の局面がどの対局（番号と牌山の種）の、どの席・局・イベントか
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Place {
    pub row: usize,
    pub game_id: i64,
    pub game_seed: u64,
    pub seat: u8,
    pub kyoku_idx: i32,
    pub event_idx: i32,
}

impl Fixture {
    pub fn new(index_json: &str, rows: usize, seed: u64) -> Result<Fixture, String> {
        let idx: Value =
            serde_json::from_str(index_json).map_err(|e| format!("index.json: {e}"))?;
        let mut arrays = std::collections::HashMap::new();
        for (k, v) in idx.as_object().ok_or("index.json is not an object")? {
            let dtype = v["dtype"].as_str().ok_or("dtype")?.to_string();
            let shape: Vec<usize> = v["shape"]
                .as_array()
                .ok_or("shape")?
                .iter()
                .map(|x| x.as_u64().unwrap_or(0) as usize)
                .collect();
            arrays.insert(k.clone(), (dtype, shape, Vec::new()));
        }
        Ok(Fixture {
            rows,
            seed,
            arrays,
            places: None,
        })
    }

    /// rows.json を読む。行の番号が 0〜rows−1 を 1 回ずつ、同じ対局の番号には同じ種であること
    pub fn set_rows(&mut self, rows_json: &str) -> Result<(), String> {
        let v: Value = serde_json::from_str(rows_json).map_err(|e| format!("rows.json: {e}"))?;
        let list = v.as_array().ok_or("rows.json is not an array")?;
        let mut places = Vec::with_capacity(list.len());
        for x in list {
            let num = |k: &str| {
                x[k].as_i64()
                    .ok_or_else(|| format!("rows.json: {k} in {x}"))
            };
            let seed_hex = x["game_seed"]
                .as_str()
                .ok_or_else(|| format!("rows.json: game_seed in {x}"))?;
            places.push(Place {
                row: num("row")? as usize,
                game_id: num("game_id")?,
                game_seed: u64::from_str_radix(seed_hex.trim_start_matches("0x"), 16)
                    .map_err(|e| format!("rows.json: game_seed {seed_hex}: {e}"))?,
                seat: num("seat")? as u8,
                kyoku_idx: num("kyoku_idx")? as i32,
                event_idx: num("event_idx")? as i32,
            });
        }
        if places.len() != self.rows {
            return Err(format!(
                "rows.json has {} rows, the fixture {}",
                places.len(),
                self.rows
            ));
        }
        let mut seen = vec![false; self.rows];
        let mut seeds = std::collections::HashMap::new();
        for p in &places {
            if p.row >= self.rows || std::mem::replace(&mut seen[p.row], true) {
                return Err(format!(
                    "rows.json: row {} is out of range or repeated",
                    p.row
                ));
            }
            if *seeds.entry(p.game_id).or_insert(p.game_seed) != p.game_seed {
                return Err(format!("rows.json: game {} has two seeds", p.game_id));
            }
        }
        self.places = Some(places);
        Ok(())
    }

    pub fn has_rows(&self) -> bool {
        self.places.is_some()
    }

    pub fn names(&self) -> Vec<String> {
        let mut v: Vec<String> = self.arrays.keys().cloned().collect();
        v.sort();
        v
    }

    pub fn add(&mut self, name: &str, bytes: Vec<u8>) -> Result<(), String> {
        let (dtype, shape, data) = self
            .arrays
            .get_mut(name)
            .ok_or_else(|| format!("{name} is not in index.json"))?;
        let width = match dtype.as_str() {
            "float32" | "int32" => 4,
            "int16" | "float16" => 2,
            "int64" => 8,
            "bool" | "int8" => 1,
            d => return Err(format!("{name}: dtype {d}")),
        };
        let want: usize = shape.iter().product::<usize>() * width;
        if bytes.len() != want {
            return Err(format!("{name}: {} bytes, expected {want}", bytes.len()));
        }
        *data = bytes;
        Ok(())
    }

    /// 行 r の配列（行の長さ = 形の 2 番目から後ろの積）
    fn row(&self, name: &str, r: usize) -> Option<(&str, &[u8])> {
        let (dtype, shape, data) = self.arrays.get(name)?;
        if data.is_empty() {
            return None;
        }
        let width = match dtype.as_str() {
            "float32" | "int32" => 4,
            "int16" | "float16" => 2,
            "int64" => 8,
            _ => 1,
        };
        let n: usize = shape[1..].iter().product::<usize>() * width;
        Some((dtype.as_str(), &data[r * n..(r + 1) * n]))
    }

    fn f32s(&self, name: &str, r: usize) -> Option<Vec<f32>> {
        self.row(name, r).map(|(_, b)| {
            b.as_chunks::<4>()
                .0
                .iter()
                .map(|c| f32::from_le_bytes(*c))
                .collect()
        })
    }
    fn i16s(&self, name: &str, r: usize) -> Option<Vec<i16>> {
        self.row(name, r).map(|(_, b)| {
            b.as_chunks::<2>()
                .0
                .iter()
                .map(|c| i16::from_le_bytes(*c))
                .collect()
        })
    }
    fn i32s(&self, name: &str, r: usize) -> Option<Vec<i32>> {
        self.row(name, r).map(|(_, b)| {
            b.as_chunks::<4>()
                .0
                .iter()
                .map(|c| i32::from_le_bytes(*c))
                .collect()
        })
    }
    fn i64s(&self, name: &str, r: usize) -> Option<Vec<i64>> {
        self.row(name, r).map(|(_, b)| {
            b.as_chunks::<8>()
                .0
                .iter()
                .map(|c| i64::from_le_bytes(*c))
                .collect()
        })
    }
    fn i8s(&self, name: &str, r: usize) -> Option<Vec<i8>> {
        self.row(name, r)
            .map(|(_, b)| b.iter().map(|&x| x as i8).collect())
    }
    /// float16 の行を f32 で
    fn f16s(&self, name: &str, r: usize) -> Option<Vec<f32>> {
        self.row(name, r).map(|(_, b)| {
            b.as_chunks::<2>()
                .0
                .iter()
                .map(|c| f16_to_f32(u16::from_le_bytes(*c)))
                .collect()
        })
    }
    fn bools(&self, name: &str, r: usize) -> Option<Vec<bool>> {
        self.row(name, r)
            .map(|(_, b)| b.iter().map(|&x| x != 0).collect())
    }
}

/// IEEE 754 の半精度（float16 のビット）→ f32
pub fn f16_to_f32(h: u16) -> f32 {
    let sign = u32::from(h >> 15) << 31;
    let exp = u32::from((h >> 10) & 0x1f);
    let frac = u32::from(h & 0x3ff);
    let bits = match (exp, frac) {
        (0, 0) => sign,
        (0, f) => {
            // 非正規数
            let mut e = 127 - 15 + 1;
            let mut f = f;
            while f & 0x400 == 0 {
                f <<= 1;
                e -= 1;
            }
            sign | (e << 23) | ((f & 0x3ff) << 13)
        }
        (0x1f, f) => sign | 0x7f80_0000 | (f << 13),
        (e, f) => sign | ((e + 127 - 15) << 23) | (f << 13),
    };
    f32::from_bits(bits)
}

/// f32 → 半精度に丸めて戻した値（最も近い偶数への丸め。fixture の float16 の列と比べるため）
pub fn round_f16(x: f32) -> f32 {
    let b = x.to_bits();
    let sign = ((b >> 16) & 0x8000) as u16;
    let e = ((b >> 23) & 0xff) as i32 - 127 + 15;
    let m = b & 0x7f_ffff;
    let h: u16 = if x.is_nan() {
        0x7e00
    } else if e >= 0x1f {
        sign | 0x7c00
    } else if e <= 0 {
        if e < -10 {
            sign
        } else {
            let m = m | 0x80_0000;
            let shift = (14 - e) as u32;
            let half = 1u32 << (shift - 1);
            let mut v = m >> shift;
            let rest = m & ((1 << shift) - 1);
            if rest > half || (rest == half && v & 1 == 1) {
                v += 1;
            }
            sign | v as u16
        }
    } else {
        let mut v = ((e as u32) << 10) | (m >> 13);
        let rest = m & 0x1fff;
        if rest > 0x1000 || (rest == 0x1000 && v & 1 == 1) {
            v += 1;
        }
        sign | v as u16
    };
    f16_to_f32(h)
}

/// fixture の局面を作り直して、作った入力と fixture の入力を比べる。rows.json（`Fixture::set_rows`、行ごとの対局の番号と牌山の種・
/// 席・局・イベント）の種で対局を作り、各判断の行を (対局・席・局・イベント) で引き、その行の PyTorch の logits の最大の行動で進める。
/// 引いた行と、作った局面の中身（events・mask・報酬の区画を除いた policy）が同じことも確かめる（`content_mismatches`）。
/// rows.json のない書き出し（2026-12-07 より前）は作り直さない（エラー。対戦でも選べない：`check_manifest_for`）
///
/// 報酬の区画は、mj-features の学習の抽選（`tenhou-sanma-7dan+`）のプリセットのうち、その行と同じ値になるものを使う
pub fn match_fixture(fx: &Fixture, reward_offset: usize) -> Result<Value, String> {
    match_fixture_for(fx, reward_offset, crate::game::Length::Single)
}

/// その形（1 局戦・半荘）のルールで fixture の局面を作り直す（③ の半荘のモデルの fixture は半荘の対局）
pub fn match_fixture_for(
    fx: &Fixture,
    reward_offset: usize,
    length: crate::game::Length,
) -> Result<Value, String> {
    let rules = crate::game::game_rules_for(length);
    let presets: Vec<(&str, RewardInput)> = distribution(TRAINED_REWARD_SPEC)
        .expect("spec")
        .into_iter()
        .map(|(p, _)| (p.id, p.input(rules.table.num_players)))
        .collect();
    match_fixture_rules(fx, reward_offset, &rules, &presets)
}

/// manifest のルール（プリセットと上書き）と報酬（`reward.spec`）で fixture の局面を作り直す（フィーバー三麻のモデルも。画面の確かめ）
pub fn match_fixture_manifest(fx: &Fixture, manifest_json: &str) -> Result<Value, String> {
    let m: Value =
        serde_json::from_str(manifest_json).map_err(|e| format!("manifest.json: {e}"))?;
    let name = m["rules"]["preset"].as_str();
    let (_, base, spec) = MANIFEST_PRESETS
        .iter()
        .find(|(n, _, _)| Some(*n) == name)
        .ok_or_else(|| format!("rules preset {name:?} is not known"))?;
    let o = m["rules"]["overrides"].as_str().ok_or("rules.overrides")?;
    let rules = std::panic::catch_unwind(|| presets::with(&base(), o))
        .map_err(|_| format!("rules overrides cannot be read: {o:?}"))?;
    let n = rules.table.num_players;
    let list: Vec<(&'static str, RewardInput)> = if *spec == NO_REWARD {
        vec![(NO_REWARD, reward_input(NO_REWARD, &rules)?)]
    } else {
        distribution(spec)
            .ok_or_else(|| format!("reward spec {spec} is not known"))?
            .into_iter()
            .map(|(p, _)| (p.id, p.input(n)))
            .collect()
    };
    let off = m["reward"]["section"]["offset"]
        .as_u64()
        .ok_or("reward.section.offset")? as usize;
    match_fixture_rules(fx, off, &rules, &list)
}

/// そのルールで fixture の局面を作り直す。報酬の区画は presets のうち行と同じ値になるもの。広い卓（行動 370）なら
/// 観測の版 3 の足した配列とフィーバーの事実も作って比べ（float16 の列は作った値を半精度に丸めて比べる）、行動は 370 の表で戻す
pub fn match_fixture_rules(
    fx: &Fixture,
    reward_offset: usize,
    rules: &Rules,
    presets: &[(&'static str, RewardInput)],
) -> Result<Value, String> {
    let places = fx
        .places
        .as_ref()
        .ok_or("the fixture has no rows.json (export it again)")?;
    let rules = rules.clone();
    let count = action_count(&rules);
    let wide = count == NUM_ACTIONS_WIDE;
    let obs = Observer::new(&rules);
    let names = fx.names();
    let has = |n: &str| names.iter().any(|x| x == n);
    // 対局の一覧（番号と牌山の種）と、行の引き方
    let by_place: std::collections::HashMap<(i64, u8, i32, i32), usize> = places
        .iter()
        .map(|p| ((p.game_id, p.seat, p.kyoku_idx, p.event_idx), p.row))
        .collect();
    let mut games: Vec<(i64, u64)> = places.iter().map(|p| (p.game_id, p.game_seed)).collect();
    games.sort_unstable();
    games.dedup();
    let mut used = vec![false; fx.rows];
    let mut matched = 0usize;
    let mut content_mismatches = 0usize;
    let mut float_diff = std::collections::BTreeMap::<&str, f32>::new();
    let mut int_mismatch = std::collections::BTreeMap::<&str, usize>::new();
    let mut presets_used = std::collections::BTreeMap::<&str, usize>::new();
    let mut argmax_from_rows = 0usize;
    let row_events: Vec<Vec<i16>> = (0..fx.rows)
        .map(|r| fx.i16s("events", r).unwrap_or_default())
        .collect();
    let row_mask: Vec<Vec<bool>> = (0..fx.rows)
        .map(|r| fx.bools("mask", r).unwrap_or_default())
        .collect();
    // 中身が同じか（報酬の区画を除く。報酬の区画は行ごとに抽選したプリセットで違う）
    let same_content = |r: usize, base: &ModelInputs| {
        row_events[r] == base.events && row_mask[r] == base.mask && {
            let p = fx.f32s("policy", r).unwrap_or_default();
            p.len() == base.policy.len()
                && p.iter().zip(&base.policy).enumerate().all(|(i, (a, b))| {
                    (reward_offset..reward_offset + 6).contains(&i) || (a - b).abs() <= 1e-6
                })
        }
    };
    // プリセットごとの報酬の区画。局面によらないので、初めの判断で 1 度だけ作る（判断ごとに全部の観測を作り直さない。
    // 選んだプリセットで作った policy の全部を行と比べるので、もし局面で変われば float_max_abs_diff に出る）
    let mut sections: Vec<Vec<f32>> = Vec::new();
    for (gid, seed) in &games {
        let mut game = Game::new(rules.clone(), WallSource::Seed(*seed));
        'steps: while !game.is_over() {
            let k = game.current_kyoku();
            let kyoku_idx = game.kyokus().count() as i32 - 1;
            let event_idx = k.events().len() as i32 - 1;
            let mut acts: Vec<(u8, Action)> = Vec::new();
            for d in game.decisions() {
                // 番号のない手は外す（学習の drop_idless と同じ）。全部に番号がない判断は学習でも行にしない
                let Ok(choices) = drop_idless(&rules, &d.choices) else {
                    let a = *d.choices.iter().min().expect("a choice");
                    acts.push((d.seat, a));
                    continue;
                };
                let base = ModelInputs::observe(
                    &obs,
                    k.events(),
                    d.seat,
                    &choices,
                    &RewardInput::default(),
                );
                let found = by_place
                    .get(&(*gid, d.seat, kyoku_idx, event_idx))
                    .copied()
                    .filter(|&r| !used[r]);
                let Some(r) = found else {
                    // この局はここから先が fixture にない（先頭から rows 件で切った）
                    break 'steps;
                };
                used[r] = true;
                matched += 1;
                if !same_content(r, &base) {
                    content_mismatches += 1;
                }
                // 報酬の区画がその行と同じになるプリセットで作り直し、全部の入力を比べる
                let row_policy = fx.f32s("policy", r).unwrap_or_default();
                let section = reward_section(&row_policy, reward_offset);
                if sections.is_empty() {
                    sections = presets
                        .iter()
                        .map(|(_, ri)| {
                            let x = ModelInputs::observe(&obs, k.events(), d.seat, &choices, ri);
                            reward_section(&x.policy, reward_offset)
                        })
                        .collect();
                }
                let (pid, ri) = match sections.iter().position(|x| *x == section) {
                    Some(i) => presets[i],
                    None => ("(none)", RewardInput::default()),
                };
                *presets_used.entry(pid).or_default() += 1;
                let mine = ModelInputs::observe_for(&obs, k.events(), d.seat, &choices, &ri, wide);
                let fdiff = |a: &[f32], b: &[f32]| {
                    a.iter().zip(b).map(|(x, y)| (x - y).abs()).fold(
                        if a.len() == b.len() {
                            0.0
                        } else {
                            f32::INFINITY
                        },
                        f32::max,
                    )
                };
                let mut put = |n: &'static str, v: f32| {
                    let e = float_diff.entry(n).or_default();
                    *e = e.max(v);
                };
                put("policy", fdiff(&mine.policy, &row_policy));
                for (name, mine_v) in [
                    ("cand_x", &mine.cand_x),
                    ("opp_facts", &mine.opp_facts),
                    ("table_facts", &mine.table_facts),
                    ("opp_facts_ext", &mine.opp_facts_ext),
                ] {
                    if has(name) {
                        put(name, fdiff(mine_v, &fx.f32s(name, r).unwrap_or_default()));
                    }
                }
                let mut bad = |n: &'static str, same: bool| {
                    *int_mismatch.entry(n).or_default() += usize::from(!same);
                };
                bad("events", mine.events == row_events[r]);
                bad(
                    "events_len",
                    fx.i32s("events_len", r)
                        .is_some_and(|v| v == [mine.events_len]),
                );
                bad("mask", mine.mask == row_mask[r]);
                if has("cand_waits") {
                    bad(
                        "cand_waits",
                        fx.i64s("cand_waits", r)
                            .is_some_and(|v| v == mine.cand_waits),
                    );
                }
                if let Some(x) = &mine.x3 {
                    for (name, v) in [("state_x3", &x.state_x3), ("fever_x", &x.fever_x)] {
                        if has(name) {
                            put(name, fdiff(v, &fx.f32s(name, r).unwrap_or_default()));
                        }
                    }
                    for (name, v) in [("tile_x3", &x.tile_x3), ("act_x3", &x.act_x3)] {
                        if has(name) {
                            let half: Vec<f32> = v.iter().map(|&a| round_f16(a)).collect();
                            put(name, fdiff(&half, &fx.f16s(name, r).unwrap_or_default()));
                        }
                    }
                    if has("events_x") {
                        bad(
                            "events_x",
                            fx.i16s("events_x", r).is_some_and(|v| v == x.events_x),
                        );
                    }
                    if has("tile_ids3") {
                        bad(
                            "tile_ids3",
                            fx.i8s("tile_ids3", r).is_some_and(|v| v == x.tile_ids3),
                        );
                    }
                } else if [
                    "state_x3",
                    "fever_x",
                    "tile_x3",
                    "act_x3",
                    "events_x",
                    "tile_ids3",
                ]
                .iter()
                .any(|n| has(n))
                {
                    return Err(
                        "the fixture has inputs of version 3 but the rules are not the wide table"
                            .into(),
                    );
                }
                // 行動：その行の PyTorch の logits の最大（使える行動の中）
                let lg = fx.f32s("logits_torch", r).unwrap_or_default();
                let best = (0..count)
                    .filter(|&i| mine.mask[i])
                    .max_by(|&a, &b| lg[a].total_cmp(&lg[b]))
                    .expect("a legal action");
                argmax_from_rows += 1;
                let id = ActionId(best as u16);
                acts.push((
                    d.seat,
                    if wide {
                        wide_id_to_action(id)
                    } else {
                        id_to_action(id)
                    },
                ));
            }
            if game.step(&acts).is_err() {
                break;
            }
        }
    }
    Ok(json!({
        "rows": fx.rows,
        "matched": matched,
        "content_mismatches": content_mismatches,
        "games": games.len(),
        "float_max_abs_diff": float_diff,
        "int_mismatches": int_mismatch,
        "reward_presets": presets_used,
        "actions_from_rows": argmax_from_rows,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game::game_rules;
    use std::path::{Path, PathBuf};

    #[test]
    fn default_reward_is_the_most_drawn_trained_preset() {
        assert_eq!(default_reward_preset(), "tenhou-sanma-7dan-tonnan");
        let r = reward_input(default_reward_preset(), &game_rules()).unwrap();
        // 7 段：順位点 135 / 0 / −135 を幅 135 で割った値（REWARD_CONFIG §5）
        assert_eq!(r.rank_points, [1.0, 0.0, -1.0, 0.0]);
        assert!(reward_input("nope", &game_rules()).is_err());
    }

    #[test]
    fn inputs_have_the_export_shapes() {
        let rules = game_rules();
        let obs = Observer::new(&rules);
        let mut g = Game::new(rules.clone(), WallSource::Seed(5));
        let d = g.decisions()[0].clone();
        let x = ModelInputs::observe(
            &obs,
            g.current_kyoku().events(),
            d.seat,
            &d.choices,
            &reward_input(default_reward_preset(), &rules).unwrap(),
        );
        assert_eq!(x.policy.len(), 441);
        assert_eq!(x.events.len(), MAX_EVENTS * EVENT_FIELDS);
        assert!(x.events_len > 0 && (x.events_len as usize) < MAX_EVENTS);
        assert!(
            x.events[x.events_len as usize * EVENT_FIELDS..]
                .iter()
                .all(|&v| v == -1)
        );
        assert_eq!(x.mask.len(), NUM_ACTIONS);
        assert_eq!(x.cand_waits.len(), mj_features::obs::CAND_WAIT_SLOTS);
        assert_eq!(x.opp_facts.len(), 3 * mj_features::obs::OPP_FACT_WIDTH);
        assert_eq!(x.table_facts.len(), mj_features::obs::TABLE_FACTS);
        assert_eq!(
            x.opp_facts_ext.len(),
            3 * mj_features::obs::OPP_FACT_EXT_WIDTH
        );
        assert_eq!(
            reward_section(&x.policy, 435),
            vec![1.0, 0.0, -1.0, 0.0, 0.0, 0.0]
        );
        g.step(&[(d.seat, d.choices[0])]).unwrap();
    }

    fn sample_manifest() -> Value {
        json!({
            "format": "mj-onnx-policy/1",
            "rules": {"preset": "tenhou-sanma", "overrides": "[table]\nlength = 'single'", "length": "single"},
            "actions": {"count": 325, "names_sha256": actions_sha256()},
            "observation": {"policy_dim": 441, "rule_feature_keys_sha256": rule_feature_keys_sha256(), "max_events": 192},
            "inputs": [{"name": "policy"}, {"name": "events"}, {"name": "events_len"}, {"name": "mask"}],
            "reward": {"spec": "tenhou-sanma-7dan+"},
            "fixture": {"rows": 500, "seed": 1, "rows_file": "rows.json"},
        })
    }

    #[test]
    fn manifests_that_do_not_fit_the_game_are_refused() {
        assert_eq!(check_manifest(&sample_manifest().to_string())["ok"], true);
        let mut m = sample_manifest();
        m["rules"]["overrides"] = json!("[table]\nlength = 'hanchan'");
        assert_eq!(check_manifest(&m.to_string())["ok"], false);
        let mut m = sample_manifest();
        m["rules"]["preset"] = json!("mjsoul-sanma");
        assert_eq!(check_manifest(&m.to_string())["ok"], false);
        let mut m = sample_manifest();
        m["actions"]["names_sha256"] = json!("0000");
        let c = check_manifest(&m.to_string());
        assert_eq!(c["ok"], false);
        assert!(c["problems"][0].as_str().unwrap().contains("action table"));
        let mut m = sample_manifest();
        m["inputs"] = json!([{"name": "policy"}, {"name": "secret"}]);
        assert_eq!(check_manifest(&m.to_string())["ok"], false);
        assert_eq!(check_manifest("{")["ok"], false);
    }

    /// 学習したモデルはどれも三麻なので、天鳳四麻（4 人）の対局には使えない（相手は RuleBot だけ：YONMA_PLAN §2.4）
    #[test]
    fn a_sanma_model_does_not_fit_a_yonma_game() {
        let m = sample_manifest().to_string();
        for length in [crate::game::Length::Hanchan, crate::game::Length::Single] {
            let yonma = crate::game::Preset::Yonma.rules(length).unwrap();
            let c = check_manifest_rules(&m, &yonma);
            assert_eq!(c["ok"], false, "{c}");
            assert!(
                c["problems"][0]
                    .as_str()
                    .unwrap()
                    .contains("table.num_players"),
                "{c}"
            );
        }
    }

    /// 打ち方に効く項目だけを比べる（MODEL_CHECK_PLAN §4 の 4）：持ち時間を変えても選べ、効く項目が違えばキーの名前が理由に出る
    #[test]
    fn only_rules_that_affect_play_decide_whether_a_model_fits() {
        let m = sample_manifest().to_string();
        let timed = presets::with(
            &game_rules(),
            "[time]\nenabled = true\nper_action = 3.0\nreserve = 20.0",
        );
        assert_ne!(timed, game_rules());
        let c = check_manifest_rules(&m, &timed);
        assert_eq!(c["ok"], true, "{c}");
        assert_eq!(c["problems"], json!([]));
        assert_eq!(
            c["notes"],
            json!([
                "rules that do not affect play differ: time.enabled, time.per_action, time.reserve"
            ])
        );
        assert_eq!(check_manifest(&m)["notes"], json!([]));

        // 半荘の対局と 1 局戦のモデル。持ち時間の違いは理由に混ぜない
        let c = check_manifest_rules(&m, &presets::with(&timed, "[table]\nlength = 'hanchan'"));
        assert_eq!(c["ok"], false);
        assert_eq!(
            c["problems"],
            json!(["rules differ from the game: table.length"])
        );

        // カタログの全部の項目を 1 つずつ変える：可否は「打ち方に効くか」の印と同じで、違うキーの名前が出る
        for it in mj_core::catalog::CATALOG {
            let r = mj_core::rules_diff::with_other_value(&game_rules(), it).unwrap();
            let c = check_manifest_rules(&m, &r);
            let rule_problem = c["problems"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p.as_str().unwrap().starts_with("rules differ"));
            if it.play {
                assert_eq!(c["ok"], false, "{}", it.key);
                assert_eq!(
                    rule_problem.unwrap(),
                    &json!(format!("rules differ from the game: {}", it.key))
                );
            } else {
                assert_eq!(c["ok"], true, "{}: {c}", it.key);
                assert!(
                    c["notes"][0].as_str().unwrap().ends_with(it.key),
                    "{}",
                    it.key
                );
            }
        }
    }

    /// 書き出したもの（C:\Users\tetsu\mahjong-dev\exports、環境変数 MJ_EXPORTS で替えられる）。なければ飛ばす（CI にはない）
    fn exports() -> Option<PathBuf> {
        let p = std::env::var("MJ_EXPORTS")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from(r"C:\Users\tetsu\mahjong-dev\exports"));
        p.is_dir().then_some(p)
    }

    fn load(dir: &Path) -> (Fixture, Value) {
        let manifest: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("manifest.json")).unwrap())
                .unwrap();
        let fxd = dir.join("fixture");
        let rows = manifest["fixture"]["rows"].as_u64().unwrap() as usize;
        let seed = manifest["fixture"]["seed"].as_u64().unwrap();
        let mut fx = Fixture::new(
            &std::fs::read_to_string(fxd.join("index.json")).unwrap(),
            rows,
            seed,
        )
        .unwrap();
        for n in fx.names() {
            fx.add(&n, std::fs::read(fxd.join(format!("{n}.bin"))).unwrap())
                .unwrap();
        }
        // rows.json（2026-12-07 からの書き出し）があれば、種・席で局面を作る
        if let Some(f) = manifest["fixture"]["rows_file"].as_str() {
            fx.set_rows(&std::fs::read_to_string(fxd.join(f)).unwrap())
                .unwrap();
        }
        (fx, manifest)
    }

    /// 試験用の fixture：`games` 局を（種は試験用の決まった値）作り、各判断で選択肢の先頭を選ぶ。
    /// 入力は mj-features の観測（報酬の区画は 7 段）、logits は選んだ行動だけ 1・ほかの合法手 0・使えない行動 −1e9。
    /// 行は対局ごとに続けて並べる（書き出しの道具の並びとは違う：どちらの作り直し方も並びには頼らない）
    fn synthetic(seed: u64, games: usize) -> (Fixture, String) {
        let rules = game_rules();
        let obs = Observer::new(&rules);
        let ri = reward_input(default_reward_preset(), &rules).unwrap();
        let mut cols: std::collections::BTreeMap<&str, Vec<u8>> = std::collections::BTreeMap::new();
        let mut places = Vec::new();
        let mut n = 0usize;
        for g in 0..games {
            let gs = seed.wrapping_mul(1_000_003).wrapping_add(g as u64 * 7919);
            let mut game = Game::new(rules.clone(), WallSource::Seed(gs));
            while !game.is_over() {
                let k = game.current_kyoku();
                let mut acts = Vec::new();
                for d in game.decisions() {
                    let x = ModelInputs::observe(&obs, k.events(), d.seat, &d.choices, &ri);
                    let mut put =
                        |name: &'static str, b: Vec<u8>| cols.entry(name).or_default().extend(b);
                    put(
                        "policy",
                        x.policy.iter().flat_map(|v| v.to_le_bytes()).collect(),
                    );
                    put(
                        "events",
                        x.events.iter().flat_map(|v| v.to_le_bytes()).collect(),
                    );
                    put("events_len", x.events_len.to_le_bytes().to_vec());
                    put("mask", x.mask.iter().map(|&b| u8::from(b)).collect());
                    put(
                        "cand_x",
                        x.cand_x.iter().flat_map(|v| v.to_le_bytes()).collect(),
                    );
                    put(
                        "cand_waits",
                        x.cand_waits.iter().flat_map(|v| v.to_le_bytes()).collect(),
                    );
                    put(
                        "opp_facts",
                        x.opp_facts.iter().flat_map(|v| v.to_le_bytes()).collect(),
                    );
                    put(
                        "table_facts",
                        x.table_facts.iter().flat_map(|v| v.to_le_bytes()).collect(),
                    );
                    put(
                        "opp_facts_ext",
                        x.opp_facts_ext
                            .iter()
                            .flat_map(|v| v.to_le_bytes())
                            .collect(),
                    );
                    let pick = mj_features::action_to_id(&d.choices[0]).unwrap().0 as usize;
                    let lg: Vec<f32> = (0..NUM_ACTIONS)
                        .map(|i| {
                            if i == pick {
                                1.0
                            } else if x.mask[i] {
                                0.0
                            } else {
                                -1e9
                            }
                        })
                        .collect();
                    put(
                        "logits_torch",
                        lg.iter().flat_map(|v| v.to_le_bytes()).collect(),
                    );
                    places.push(json!({"row": n, "game_id": g, "game_seed": format!("0x{gs:016x}"), "seat": d.seat,
                        "kyoku_idx": game.kyokus().count() as i32 - 1, "event_idx": k.events().len() as i32 - 1}));
                    n += 1;
                    acts.push((d.seat, d.choices[0]));
                }
                game.step(&acts).unwrap();
            }
        }
        let shapes: [(&str, &str, Vec<usize>); 10] = [
            ("policy", "float32", vec![n, 441]),
            ("events", "int16", vec![n, MAX_EVENTS, EVENT_FIELDS]),
            ("events_len", "int32", vec![n]),
            ("mask", "bool", vec![n, NUM_ACTIONS]),
            ("cand_x", "float32", vec![n, mj_features::obs::CAND_X]),
            (
                "cand_waits",
                "int64",
                vec![n, mj_features::obs::CAND_WAIT_SLOTS],
            ),
            (
                "opp_facts",
                "float32",
                vec![n, 3, mj_features::obs::OPP_FACT_WIDTH],
            ),
            (
                "table_facts",
                "float32",
                vec![n, mj_features::obs::TABLE_FACTS],
            ),
            (
                "opp_facts_ext",
                "float32",
                vec![n, 3, mj_features::obs::OPP_FACT_EXT_WIDTH],
            ),
            ("logits_torch", "float32", vec![n, NUM_ACTIONS]),
        ];
        let index: serde_json::Map<String, Value> = shapes
            .iter()
            .map(|(k, t, sh)| {
                (
                    k.to_string(),
                    json!({"file": format!("{k}.bin"), "dtype": t, "shape": sh}),
                )
            })
            .collect();
        let mut fx = Fixture::new(&Value::Object(index).to_string(), n, seed).unwrap();
        for (k, b) in cols {
            fx.add(k, b).unwrap();
        }
        (fx, Value::Array(places).to_string())
    }

    /// rows.json の種・席で全部の行を作り直して全部同じ。rows.json がなければ作り直さない。CI でも回る
    #[test]
    fn synthetic_fixture_is_rebuilt_by_seed_and_seat() {
        let (mut fx, rows) = synthetic(20261207, 8);
        assert!(fx.rows > 50);
        // rows.json がなければ作り直さない（古い書き出しは使わない）
        assert!(match_fixture(&fx, 435).is_err());
        fx.set_rows(&rows).unwrap();
        let r = match_fixture(&fx, 435).unwrap();
        assert_eq!(r["matched"], json!(fx.rows), "{r}");
        assert_eq!(r["content_mismatches"], 0);
        for v in r["int_mismatches"].as_object().unwrap().values() {
            assert_eq!(v, &json!(0), "{r}");
        }
        for v in r["float_max_abs_diff"].as_object().unwrap().values() {
            assert_eq!(v.as_f64().unwrap(), 0.0, "{r}");
        }
        assert_eq!(
            r["reward_presets"],
            json!({"tenhou-sanma-7dan-tonnan": fx.rows})
        );
    }

    /// rows.json が局面と合わない（席を入れ替えた）なら、作り直せない・中身が違うことが結果に出る
    #[test]
    fn wrong_rows_json_shows_up() {
        let (mut fx, rows) = synthetic(7, 8);
        let mut v: Vec<Value> = serde_json::from_str(&rows).unwrap();
        // 最初の対局の、最初の 2 つの判断の席を入れ替える（同じ局面に別の席の行を当てる）
        let s0 = v[0]["seat"].clone();
        v[0]["seat"] = v[1]["seat"].clone();
        v[1]["seat"] = s0;
        if v[0]["seat"] == v[1]["seat"] {
            v[0]["seat"] = json!((v[0]["seat"].as_u64().unwrap() + 1) % 3);
        }
        fx.set_rows(&Value::Array(v).to_string()).unwrap();
        let r = match_fixture(&fx, 435).unwrap();
        assert!(
            r["matched"].as_u64().unwrap() < fx.rows as u64
                || r["content_mismatches"].as_u64().unwrap() > 0,
            "{r}"
        );
    }

    #[test]
    fn rows_json_is_checked() {
        let (mut fx, rows) = synthetic(3, 8);
        let mut v: Vec<Value> = serde_json::from_str(&rows).unwrap();
        assert!(fx.set_rows("{}").is_err());
        let short = Value::Array(v[1..].to_vec()).to_string();
        assert!(
            fx.set_rows(&short).is_err(),
            "the count must be the fixture's"
        );
        let mut dup = v.clone();
        dup[1]["row"] = json!(0);
        assert!(
            fx.set_rows(&Value::Array(dup).to_string()).is_err(),
            "rows are 0..n once each"
        );
        v[1]["game_seed"] = json!("0x1");
        assert!(
            fx.set_rows(&Value::Array(v).to_string()).is_err(),
            "one game has one seed"
        );
        assert!(!fx.has_rows());
    }

    /// JSON の小数（manifest は f64 で書く）と f32 の並びが 1e-6 以内で同じ
    fn close(v: &Value, xs: &[f32]) -> bool {
        let a = v.as_array().unwrap();
        a.len() == xs.len()
            && a.iter()
                .zip(xs)
                .all(|(x, y)| (x.as_f64().unwrap() - f64::from(*y)).abs() <= 1e-6)
    }

    /// 観測にかかわる manifest の欄を全部つないだもの。`ModelInputs::observe` に入るのはルール・局の行・席・選択肢・報酬の値だけで、
    /// モデルの名前・重みは入らない。モデルで変わりうるのは、ルール、観測の形、使う入力の一覧、行動の番号表、報酬の抽選と区画の場所、fixture の作り方。
    /// 知らない欄が `observation` などに増えたときも、違う組になって確かめられる（欄を選ばずにまるごと入れる）
    fn observation_key(m: &Value) -> String {
        json!([
            m["format"],
            m["rules"],
            m["observation"],
            m["inputs"],
            m["actions"],
            m["reward"]["spec"],
            m["reward"]["section"]["offset"],
            m["fixture"],
        ])
        .to_string()
    }

    /// 組ごとに、いちばん新しい書き出し（exported_at、同じなら道の順で後）を 1 つ
    fn newest_of_each_key(models: &[(PathBuf, Value)]) -> Vec<PathBuf> {
        let mut newest = std::collections::BTreeMap::<String, (String, PathBuf)>::new();
        for (dir, m) in models {
            let at = (
                m["exported_at"].as_str().unwrap_or("").to_string(),
                dir.clone(),
            );
            let e = newest
                .entry(observation_key(m))
                .or_insert_with(|| at.clone());
            if at > *e {
                *e = at;
            }
        }
        newest.into_values().map(|(_, d)| d).collect()
    }

    /// 代表の選び方：観測にかかわる欄が 1 つでも違えば別の組、モデルの名前・報酬の引かれ方だけの違いなら同じ組の新しい方。CI でも回る
    #[test]
    fn a_representative_is_taken_for_every_observation_setting() {
        let base = json!({
            "format": "mj-onnx-policy/1", "experiment": "a", "update": 1, "exported_at": "2026-12-10 10:00:00",
            "rules": {"preset": "tenhou-sanma", "overrides": "", "length": "hanchan"},
            "observation": {"policy_dim": 441}, "inputs": [{"name": "policy"}], "actions": {"count": 325},
            "reward": {"spec": "x", "section": {"offset": 435, "observed": [1]}}, "fixture": {"rows": 500},
        });
        let with = |path: &str, v: Value| {
            let mut m = base.clone();
            *m.pointer_mut(path).unwrap() = v;
            m
        };
        let mut newer = with("/experiment", json!("b"));
        newer["exported_at"] = json!("2026-12-11 10:00:00");
        newer["reward"]["section"]["observed"] = json!([2]);
        let mut models = vec![
            (PathBuf::from("new"), newer),
            (PathBuf::from("old"), base.clone()),
        ];
        assert_eq!(newest_of_each_key(&models), [PathBuf::from("new")]);
        for (i, (path, v)) in [
            ("/rules/length", json!("single")),
            ("/observation/policy_dim", json!(442)),
            (
                "/observation",
                json!({"policy_dim": 441, "a_new_field": true}),
            ),
            ("/inputs", json!([{"name": "policy"}, {"name": "cand_x"}])),
            ("/actions/count", json!(326)),
            ("/reward/spec", json!("y")),
            ("/reward/section/offset", json!(436)),
            ("/fixture/rows", json!(400)),
        ]
        .into_iter()
        .enumerate()
        {
            models.push((PathBuf::from(format!("m{i}")), with(path, v)));
            assert_eq!(newest_of_each_key(&models).len(), i + 2, "{path}");
        }
    }

    /// フィーバー ② のモデル（fever2b u800、2026-12-31 の書き出し。学習の知らせのとおり exports の外の
    /// C:\Users\tetsu\mj-exports-next\fever2b\u800、環境変数 MJ_FEVER_EXPORT で替えられる）。なければ飛ばす（CI にはない）。
    /// ①フィーバー三麻の 1 局戦のルールで使え、天鳳三麻では使えない、②fixture の 500 判断を種・席で作り直し、版 3 の配列と
    /// フィーバーの事実まで、整数はぴったり・小数は 1e-6 以下（float16 の列は作った値を半精度に丸めて）、③既定の報酬（なし）が observed と同じ
    #[test]
    fn fever_model_observations_are_rebuilt_exactly() {
        let dir = std::env::var("MJ_FEVER_EXPORT")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from(r"C:\Users\tetsu\mj-exports-next\fever2b\u800"));
        if !dir.join("manifest.json").is_file() {
            eprintln!("skip: no fever export at {}", dir.display());
            return;
        }
        let (fx, manifest) = load(&dir);
        let text = manifest.to_string();
        let rules = presets::with(
            &presets::fever_sanma(),
            manifest["rules"]["overrides"].as_str().unwrap(),
        );
        assert_eq!(action_count(&rules), NUM_ACTIONS_WIDE);
        let c = check_manifest_rules(&text, &rules);
        assert_eq!(c["ok"], true, "{c}");
        assert_eq!(
            check_manifest_for(&text, crate::game::Length::Single)["ok"],
            false
        );
        let off = manifest["reward"]["section"]["offset"].as_u64().unwrap() as usize;
        let ri = reward_input(default_reward_preset_for(&rules), &rules).unwrap();
        let r = match_fixture_rules(&fx, off, &rules, &[(NO_REWARD, ri)]).unwrap();
        eprintln!("fever2b u800: {r}");
        assert_eq!(r["matched"], json!(fx.rows));
        assert_eq!(r["content_mismatches"], 0);
        let ints = r["int_mismatches"].as_object().unwrap();
        for k in [
            "events",
            "events_len",
            "mask",
            "cand_waits",
            "events_x",
            "tile_ids3",
        ] {
            assert_eq!(ints.get(k), Some(&json!(0)), "{k}: {r}");
        }
        let floats = r["float_max_abs_diff"].as_object().unwrap();
        for k in [
            "policy",
            "cand_x",
            "opp_facts",
            "table_facts",
            "opp_facts_ext",
            "state_x3",
            "fever_x",
            "tile_x3",
            "act_x3",
        ] {
            let v = floats
                .get(k)
                .and_then(Value::as_f64)
                .unwrap_or(f64::INFINITY);
            assert!(v <= 1e-6, "{k} differs by {v}");
        }
        assert!(r["reward_presets"].get("(none)").is_none(), "{r}");
        // 既定の報酬（なし）の区画は manifest の observed と同じ
        let g = Game::new(rules.clone(), WallSource::Seed(1));
        let d = &g.decisions()[0];
        let obs = Observer::new(&rules);
        let x = ModelInputs::observe_for(
            &obs,
            g.current_kyoku().events(),
            d.seat,
            &d.choices,
            &ri,
            true,
        );
        let observed: Vec<f32> = manifest["reward"]["section"]["observed"][0]["values"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_f64().unwrap() as f32)
            .collect();
        assert_eq!(reward_section(&x.policy, off), observed);
        let x3 = x.x3.expect("x3 on the wide table");
        assert_eq!(
            x3.fever_x.len(),
            manifest["observation"]["fever_x_dim"].as_u64().unwrap() as usize
        );
        assert_eq!(x3.tile_ids3.len(), 14);
        assert_eq!(x3.events_x.len(), MAX_EVENTS);
    }

    #[test]
    fn half_floats_round_to_nearest_even() {
        for (x, h) in [
            (1.0f32, 0x3c00u16),
            (-2.0, 0xc000),
            (0.0, 0),
            (65504.0, 0x7bff),
            (6.1035156e-5, 0x0400),
        ] {
            assert_eq!(f16_to_f32(h), x);
            assert_eq!(round_f16(x), x);
        }
        // 1 + 2^-11 は 1 と 1 + 2^-10 のちょうど中：偶数の 1 へ。少し上なら上へ
        assert_eq!(round_f16(1.0 + 2f32.powi(-11)), 1.0);
        assert_eq!(
            round_f16(1.0 + 2f32.powi(-11) + 2f32.powi(-20)),
            1.0 + 2f32.powi(-10)
        );
        assert_eq!(round_f16(5.9604645e-8), 5.9604645e-8);
        assert_eq!(round_f16(1e-9), 0.0);
    }

    /// 観測が同じこと（ONNX_EXPORT の fixture）：fixture の 500 判断を種・席で作り直し、整数はぴったり、小数は 1e-6 以下。
    /// 作り直すのは、観測にかかわる設定（`observation_key`）の組ごとに代表 1 つ（モデルが増えても時間が延びない）。
    /// manifest・報酬の値の確かめは全部のモデル。`MJ_EXPORTS_ALL=1` なら作り直しも全部のモデル
    #[test]
    fn fixture_observations_are_rebuilt_exactly() {
        let Some(root) = exports() else {
            eprintln!("skip: no exports directory");
            return;
        };
        // exports の全部のモデル（実験/u<更新>）。rows.json のあるものを種・席で作る。ないもの（古い書き出し）は使えないことを確かめる
        let mut models = Vec::new();
        for e in std::fs::read_dir(&root)
            .unwrap()
            .flatten()
            .filter(|e| e.path().is_dir())
        {
            for u in std::fs::read_dir(e.path()).unwrap().flatten() {
                if u.path().join("manifest.json").is_file() && u.path().join("fixture").is_dir() {
                    models.push(u.path());
                }
            }
        }
        models.sort();
        assert!(!models.is_empty());
        let mut usable: Vec<String> = Vec::new();
        let mut skipped: Vec<String> = Vec::new();
        let models: Vec<(PathBuf, Value)> = models
            .into_iter()
            .map(|d| {
                let m = std::fs::read_to_string(d.join("manifest.json")).unwrap();
                (d, serde_json::from_str(&m).unwrap())
            })
            .collect();
        // 使えるモデルの中から代表を選ぶ（使えないものが代表になって、組ごと確かめから漏れないように）
        let fits: Vec<(PathBuf, Value)> = models
            .iter()
            .filter(|(_, m)| {
                manifest_length(m)
                    .is_some_and(|l| check_manifest_for(&m.to_string(), l)["ok"] == true)
            })
            .cloned()
            .collect();
        let all = std::env::var("MJ_EXPORTS_ALL").is_ok_and(|v| v == "1");
        let rebuild = newest_of_each_key(&fits);
        let mut rebuilt: Vec<String> = Vec::new();
        for (dir, _) in &models {
            let m = dir.strip_prefix(&root).unwrap().display().to_string();
            let (fx, manifest) = load(dir);
            // 使えるか、理由つきで選べないかのどちらか。対局の形は manifest のルールの length（1 局戦・半荘）
            let length = manifest_length(&manifest);
            let c = check_manifest_for(
                &manifest.to_string(),
                length.unwrap_or(crate::game::Length::Single),
            );
            if c["ok"] != true || length.is_none() {
                let reasons = c["problems"].as_array().map(|a| a.len()).unwrap_or(0);
                assert!(
                    reasons > 0 || length.is_none(),
                    "{m}: not usable without a reason: {c}"
                );
                eprintln!("{m}: not usable: {}", c["problems"]);
                if !fx.has_rows() {
                    assert!(c["problems"].to_string().contains("rows.json"), "{m}: {c}");
                    assert!(match_fixture(&fx, 435).is_err());
                }
                skipped.push(m.clone());
                continue;
            }
            let length = length.unwrap();
            // 使えるモデルは、もう一方の形の対局では選べない（1 局戦のモデルは半荘で、半荘のモデルは 1 局戦で）
            let other = if length == crate::game::Length::Single {
                crate::game::Length::Hanchan
            } else {
                crate::game::Length::Single
            };
            assert_eq!(
                check_manifest_for(&manifest.to_string(), other)["ok"],
                false,
                "{m}: fits only its own length"
            );
            let off = manifest["reward"]["section"]["offset"].as_u64().unwrap() as usize;
            usable.push(m.clone());
            if all || rebuild.contains(dir) {
                let r = match_fixture_for(&fx, off, length).unwrap();
                eprintln!("{m} ({length:?}): {r}");
                rebuilt.push(m.clone());
                assert_eq!(
                    r["matched"],
                    json!(fx.rows),
                    "{m}: every fixture row is rebuilt"
                );
                assert_eq!(
                    r["content_mismatches"], 0,
                    "{m}: the rows found by game, seat, kyoku and event have the same content"
                );
                for (k, v) in r["int_mismatches"].as_object().unwrap() {
                    assert_eq!(v, &json!(0), "{m}: {k}");
                }
                for (k, v) in r["float_max_abs_diff"].as_object().unwrap() {
                    assert!(v.as_f64().unwrap() <= 1e-6, "{m}: {k} differs by {v}");
                }
                assert!(
                    r["reward_presets"].get("(none)").is_none(),
                    "{m}: every reward section is a trained preset"
                );
            }
            // 対戦で入れる既定の値（7 段）は、manifest の observed のどれかと同じ
            let mine = {
                let rules = game_rules();
                let obs = Observer::new(&rules);
                let g = Game::new(rules.clone(), WallSource::Seed(1));
                let d = &g.decisions()[0];
                reward_section(
                    &ModelInputs::observe(
                        &obs,
                        g.current_kyoku().events(),
                        d.seat,
                        &d.choices,
                        &reward_input(default_reward_preset(), &rules).unwrap(),
                    )
                    .policy,
                    off,
                )
            };
            assert!(
                manifest["reward"]["section"]["observed"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|o| close(&o["values"], &mine)),
                "{m}: the default reward section {mine:?} is one of the observed"
            );
            // manifest の observed の値は、どれも mj-features のプリセットのどれか
            for o in manifest["reward"]["section"]["observed"]
                .as_array()
                .unwrap()
            {
                assert!(
                    distribution(TRAINED_REWARD_SPEC)
                        .unwrap()
                        .iter()
                        .any(|(p, _)| {
                            let ri = p.input(3);
                            let mut v = ri.rank_points.to_vec();
                            v.push(ri.score_coef);
                            let vals: Vec<f32> = o["values"].as_array().unwrap()[..5]
                                .iter()
                                .map(|x| x.as_f64().unwrap() as f32)
                                .collect();
                            vals.iter().zip(&v).all(|(a, b)| (a - b).abs() <= 1e-6)
                        }),
                    "{m}: observed {}",
                    o["values"]
                );
            }
        }
        eprintln!("usable {usable:?}; not usable {skipped:?}");
        eprintln!(
            "rebuilt {} of {} usable: {rebuilt:?}",
            rebuilt.len(),
            usable.len()
        );
        assert!(!usable.is_empty(), "at least one export is usable");
        assert!(!rebuilt.is_empty());
    }
}
