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
use mj_features::obs::{EVENT_FIELDS, MAX_EVENTS, Observer, RewardInput, rule_feature_keys};
use mj_features::reward::{distribution, preset};
use mj_features::{ActionId, NUM_ACTIONS, id_to_action};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::game::game_rules;

/// 学習で使った報酬の抽選（manifest の `reward.spec`）
pub const TRAINED_REWARD_SPEC: &str = "tenhou-sanma-7dan+";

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
        let o = obs.observe(events, seat, choices, reward);
        let kept = &o.events[..o.events.len().min(MAX_EVENTS)];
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
        }
    }

    pub fn to_json(&self) -> Value {
        json!({
            "policy": self.policy,
            "events": self.events,
            "events_len": self.events_len,
            "mask": self.mask,
            "cand_x": self.cand_x,
            "cand_waits": self.cand_waits,
            "opp_facts": self.opp_facts,
            "table_facts": self.table_facts,
        })
    }
}

/// 行動の番号表の版（manifest の `actions.names_sha256` と同じ作り：325 個の表記を改行でつないだものの sha256）
pub fn actions_sha256() -> String {
    let names: Vec<String> = (0..NUM_ACTIONS)
        .map(|i| id_to_action(ActionId(i as u16)).to_string())
        .collect();
    hex(&Sha256::digest(names.join("\n").as_bytes()))
}

/// ルールの特徴の項目の版（manifest の `observation.rule_feature_keys_sha256`）
pub fn rule_feature_keys_sha256() -> String {
    hex(&Sha256::digest(rule_feature_keys().join("\n").as_bytes()))
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// 番号 → 行動の表記（AI・ボットの表記）
pub fn action_name(id: usize) -> Result<String, String> {
    if id >= NUM_ACTIONS {
        return Err(format!("action id {id} is out of 0..{NUM_ACTIONS}"));
    }
    Ok(id_to_action(ActionId(id as u16)).to_string())
}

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
];

/// manifest.json がこの対局で使えるか。使えない理由の一覧（空なら使える）と、エンジンの側の値
pub fn check_manifest(text: &str) -> Value {
    let mut problems: Vec<String> = Vec::new();
    let m: Value = match serde_json::from_str(text) {
        Ok(v) => v,
        Err(e) => return json!({"ok": false, "problems": [format!("manifest.json: {e}")]}),
    };
    if m["format"] != "mj-onnx-policy/1" {
        problems.push(format!("format {} is not mj-onnx-policy/1", m["format"]));
    }
    // ルール：manifest のプリセットと上書きから作ったルールが、対局のルール（天鳳三麻の 1 局戦）と同じ
    let game = game_rules();
    match (
        m["rules"]["preset"].as_str(),
        m["rules"]["overrides"].as_str(),
    ) {
        (Some("tenhou-sanma"), Some(o)) => {
            match std::panic::catch_unwind(|| presets::with(&presets::tenhou_sanma(), o)) {
                Ok(r) if r == game => {}
                Ok(_) => problems.push(format!(
                    "rules differ from the game (tenhou-sanma, single kyoku): overrides {o:?}"
                )),
                Err(_) => problems.push(format!("rules overrides cannot be read: {o:?}")),
            }
        }
        (p, _) => problems.push(format!(
            "rules preset {p:?} is not tenhou-sanma (the only rules of the game)"
        )),
    }
    let engine_actions = actions_sha256();
    if m["actions"]["names_sha256"].as_str() != Some(engine_actions.as_str())
        || m["actions"]["count"].as_u64() != Some(NUM_ACTIONS as u64)
    {
        problems.push(format!(
            "action table {} differs from the engine's {engine_actions}",
            m["actions"]["names_sha256"]
        ));
    }
    let obs = Observer::new(&game);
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
    if m["reward"]["spec"].as_str() != Some(TRAINED_REWARD_SPEC) {
        problems.push(format!(
            "reward spec {} is not {TRAINED_REWARD_SPEC}",
            m["reward"]["spec"]
        ));
    }
    json!({
        "ok": problems.is_empty(),
        "problems": problems,
        "inputs": inputs,
        "engine": {"actions_sha256": engine_actions, "rule_feature_keys_sha256": rk, "policy_dim": dim, "max_events": MAX_EVENTS},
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
        Ok(Fixture { rows, seed, arrays })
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
            "int16" => 2,
            "int64" => 8,
            "bool" => 1,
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
            "int16" => 2,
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
    fn bools(&self, name: &str, r: usize) -> Option<Vec<bool>> {
        self.row(name, r)
            .map(|(_, b)| b.iter().map(|&x| x != 0).collect())
    }
}

/// 書き出しの道具の対局の種（mjrl.export_onnx の collect：`mj_py.game_seed(seed, i)`、mj-py の env.rs の game_seed と同じ式）。
/// fixture の局面を作り直すためだけに使う
pub fn fixture_game_seed(seed: u64, game_index: u64) -> u64 {
    fn splitmix64(x: u64) -> u64 {
        let mut z = x.wrapping_add(0x9E37_79B9_7F4A_7C15);
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    splitmix64(seed ^ splitmix64(game_index)) >> 1
}

/// fixture の局面を作り直して、作った入力と fixture の入力を比べる。
/// 書き出しの道具と同じ種の対局（`rows / 20` 局、最低 8 局）を、各判断で fixture の行の logits の最大の行動で進める。
/// どの行がどの局面かは中身（events・mask・報酬の区画を除いた policy）で突き合わせる（行の並び順には頼らない）。
/// 報酬の区画は、mj-features の学習の抽選（`tenhou-sanma-7dan+`）のプリセットのうち、その行と同じ値になるものを使う
pub fn match_fixture(fx: &Fixture, reward_offset: usize) -> Value {
    let rules = game_rules();
    let obs = Observer::new(&rules);
    let presets: Vec<(&str, RewardInput)> = distribution(TRAINED_REWARD_SPEC)
        .expect("spec")
        .into_iter()
        .map(|(p, _)| (p.id, p.input(rules.table.num_players)))
        .collect();
    let names = fx.names();
    let has = |n: &str| names.iter().any(|x| x == n);
    let games = (fx.rows / 20).max(8);
    let mut used = vec![false; fx.rows];
    let mut matched = 0usize;
    let mut float_diff = std::collections::BTreeMap::<&str, f32>::new();
    let mut int_mismatch = std::collections::BTreeMap::<&str, usize>::new();
    let mut presets_used = std::collections::BTreeMap::<&str, usize>::new();
    let mut argmax_from_rows = 0usize;
    // 行の events を前もって読む（突き合わせの鍵）
    let row_events: Vec<Vec<i16>> = (0..fx.rows)
        .map(|r| fx.i16s("events", r).unwrap_or_default())
        .collect();
    let row_mask: Vec<Vec<bool>> = (0..fx.rows)
        .map(|r| fx.bools("mask", r).unwrap_or_default())
        .collect();
    for g in 0..games {
        let mut game = Game::new(
            rules.clone(),
            WallSource::Seed(fixture_game_seed(fx.seed, g as u64)),
        );
        'steps: while !game.is_over() {
            let k = game.current_kyoku();
            let mut acts: Vec<(u8, Action)> = Vec::new();
            for d in game.decisions() {
                let base = ModelInputs::observe(
                    &obs,
                    k.events(),
                    d.seat,
                    &d.choices,
                    &RewardInput::default(),
                );
                let found = (0..fx.rows).find(|&r| {
                    !used[r] && row_events[r] == base.events && row_mask[r] == base.mask && {
                        let p = fx.f32s("policy", r).unwrap_or_default();
                        p.len() == base.policy.len()
                            && p.iter().zip(&base.policy).enumerate().all(|(i, (a, b))| {
                                (reward_offset..reward_offset + 6).contains(&i)
                                    || (a - b).abs() <= 1e-6
                            })
                    }
                });
                let Some(r) = found else {
                    // この局はここから先が fixture にない（先頭から rows 件で切った）
                    break 'steps;
                };
                used[r] = true;
                matched += 1;
                // 報酬の区画がその行と同じになるプリセットで作り直し、全部の入力を比べる
                let row_policy = fx.f32s("policy", r).unwrap_or_default();
                let section = reward_section(&row_policy, reward_offset);
                let pick = presets.iter().find(|(_, ri)| {
                    let x = ModelInputs::observe(&obs, k.events(), d.seat, &d.choices, ri);
                    reward_section(&x.policy, reward_offset) == section
                });
                let (pid, ri) = match pick {
                    Some((id, ri)) => (*id, *ri),
                    None => ("(none)", RewardInput::default()),
                };
                *presets_used.entry(pid).or_default() += 1;
                let mine = ModelInputs::observe(&obs, k.events(), d.seat, &d.choices, &ri);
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
                if has("cand_x") {
                    put(
                        "cand_x",
                        fdiff(&mine.cand_x, &fx.f32s("cand_x", r).unwrap_or_default()),
                    );
                }
                if has("opp_facts") {
                    put(
                        "opp_facts",
                        fdiff(
                            &mine.opp_facts,
                            &fx.f32s("opp_facts", r).unwrap_or_default(),
                        ),
                    );
                }
                if has("table_facts") {
                    put(
                        "table_facts",
                        fdiff(
                            &mine.table_facts,
                            &fx.f32s("table_facts", r).unwrap_or_default(),
                        ),
                    );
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
                // 行動：その行の PyTorch の logits の最大（使える行動の中）
                let lg = fx.f32s("logits_torch", r).unwrap_or_default();
                let best = (0..NUM_ACTIONS)
                    .filter(|&i| mine.mask[i])
                    .max_by(|&a, &b| lg[a].total_cmp(&lg[b]))
                    .expect("a legal action");
                argmax_from_rows += 1;
                acts.push((d.seat, id_to_action(ActionId(best as u16))));
            }
            if game.step(&acts).is_err() {
                break;
            }
        }
    }
    json!({
        "rows": fx.rows,
        "matched": matched,
        "games": games,
        "float_max_abs_diff": float_diff,
        "int_mismatches": int_mismatch,
        "reward_presets": presets_used,
        "actions_from_rows": argmax_from_rows,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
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
        (fx, manifest)
    }

    /// JSON の小数（manifest は f64 で書く）と f32 の並びが 1e-6 以内で同じ
    fn close(v: &Value, xs: &[f32]) -> bool {
        let a = v.as_array().unwrap();
        a.len() == xs.len()
            && a.iter()
                .zip(xs)
                .all(|(x, y)| (x.as_f64().unwrap() - f64::from(*y)).abs() <= 1e-6)
    }

    /// 観測が同じこと（ONNX_EXPORT の fixture）：3 つのモデルの fixture の 500 判断を全部作り直し、整数はぴったり、小数は 1e-6 以下
    #[test]
    fn fixture_observations_are_rebuilt_exactly() {
        let Some(root) = exports() else {
            eprintln!("skip: no exports directory");
            return;
        };
        for m in ["s2c/u1150", "s2b-B/u300", "s2d/u410"] {
            let dir = root.join(m);
            if !dir.is_dir() {
                eprintln!("skip {m}");
                continue;
            }
            let (fx, manifest) = load(&dir);
            assert_eq!(
                check_manifest(&manifest.to_string())["ok"],
                true,
                "{m}: {}",
                check_manifest(&manifest.to_string())
            );
            let off = manifest["reward"]["section"]["offset"].as_u64().unwrap() as usize;
            let r = match_fixture(&fx, off);
            eprintln!("{m}: {r}");
            assert_eq!(
                r["matched"],
                json!(fx.rows),
                "{m}: every fixture row is rebuilt"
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
    }
}
