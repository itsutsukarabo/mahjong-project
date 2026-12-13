//! 対戦モード（段 G1、docs/spec/GAME_PROTOCOL.md）：ブラウザの Worker の中で 1 局戦を進める受け口。
//!
//! - ルールは天鳳三麻の 1 局戦だけ（`rules/tenhou-sanma.toml` に `table.length = "single"`。学習のモデルが学んだ形）
//! - 局を進めるのは mj-core の `Game`、人の選択肢は `Kyoku::human_choices`、人の行動は `Action::parse_human`（D-148）、
//!   相手は mj-bots の `RuleBot`、観測は mj-features の `Observer`（D-043：観測を作る実装は 1 つだけ）。ルールはここでも書かない
//! - 画面へ渡すのは人の席から見てよいものだけ：席視点版の牌譜（`mj_log::redact`）と、それだけから作った卓の状態
//!   （`mj_log::view`）、人の選択肢、北抜き・暗槓・加槓で「ツモった牌を使ったか」（GAME_UI §3。卓で見える動き）。
//!   牌山・他家の手牌・他家のツモは出さない。全情報版の牌譜は対局が終わってからだけ渡す（保存・再生用）
//! - 同じ種・同じ塩・同じ行動の列からは同じ牌譜になる（決定論。原則：牌譜が全工程の契約）

use mj_bots::RuleBot;
use mj_core::action::Action;
use mj_core::game::{Game, WallSource};
use mj_core::rules::{Rules, presets};
use mj_features::obs::{Observer, RewardInput};

use mj_log::view::Replay;
use mj_log::write::{GameMeta, game_log};
use mj_log::{Viewer, redact};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::drawn;

/// 対戦モードのルール：天鳳三麻の 1 局戦（GAME_PROTOCOL §2）
pub fn game_rules() -> Rules {
    game_rules_for(Length::Single)
}

/// 対局の形（GAME_PROTOCOL §2）：1 局戦か半荘（東南戦）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Length {
    Single,
    Hanchan,
}

impl Length {
    pub fn parse(s: &str) -> Result<Length, String> {
        match s {
            "single" => Ok(Length::Single),
            "hanchan" => Ok(Length::Hanchan),
            _ => Err(format!("length {s:?} is not single or hanchan")),
        }
    }
}

/// 対局の形ごとのルール：天鳳三麻のプリセット（半荘はプリセットのまま `table.length = "hanchan"`、西入あり）。1 局戦は長さだけ替える
pub fn game_rules_for(length: Length) -> Rules {
    match length {
        Length::Single => presets::with(&presets::tenhou_sanma(), SINGLE),
        Length::Hanchan => presets::tenhou_sanma(),
    }
}

const SINGLE: &str = "[table]\nlength = 'single'";

/// 対局を始めるときの設定（GAME_PROTOCOL §3 の `start`）。種と塩は画面の側が `crypto.getRandomValues` で作って渡す
#[derive(Debug, Clone)]
pub struct Config {
    /// 牌山の種（`chacha8-v1`。牌譜の `seed.game_seed` に残る）
    pub seed: u64,
    /// 人の席（絶対席番号）
    pub human_seat: u8,
    /// 牌山のコミットの塩（16 バイトの 16 進 32 文字。LOG_FORMAT §4.6：暗号論的な乱数で、種から作らない）
    pub salt: String,
    pub game_id: String,
    /// 席の名前（絶対席番号の順）
    pub players: Vec<String>,
    /// 牌譜の `engine.git`（WASM を作ったときのコミット。画面の側が build-info から渡す）
    pub engine_git: String,
    /// 相手の観測の報酬の区画に入れるプリセット（mj-features の reward。None なら学習で最も多く使われたもの：model.rs）
    pub reward_preset: Option<String>,
    /// 対局の形（既定は 1 局戦）
    pub length: Length,
}

impl Config {
    pub fn from_json(text: &str) -> Result<Config, String> {
        let v: Value = serde_json::from_str(text).map_err(|e| format!("start: {e}"))?;
        let seed_hex = v["seed"]
            .as_str()
            .ok_or("start.seed (hex string) is missing")?;
        let seed = u64::from_str_radix(seed_hex.trim_start_matches("0x"), 16)
            .map_err(|e| format!("start.seed: {e}"))?;
        let human_seat = v["human_seat"]
            .as_u64()
            .ok_or("start.human_seat is missing")? as u8;
        let salt = v["salt"]
            .as_str()
            .ok_or("start.salt is missing")?
            .to_string();
        let game_id = v["game_id"]
            .as_str()
            .ok_or("start.game_id is missing")?
            .to_string();
        let players = v["players"]
            .as_array()
            .ok_or("start.players is missing")?
            .iter()
            .map(|p| {
                p.as_str()
                    .map(str::to_string)
                    .ok_or("start.players: not a string")
            })
            .collect::<Result<Vec<_>, _>>()?;
        let engine_git = v["engine_git"].as_str().unwrap_or("unknown").to_string();
        let reward_preset = v["reward_preset"].as_str().map(str::to_string);
        let length = Length::parse(v["length"].as_str().unwrap_or("single"))?;
        Ok(Config {
            reward_preset,
            length,
            seed,
            human_seat,
            salt,
            game_id,
            players,
            engine_git,
        })
    }
}

/// 局を進める側（Worker の中）。人の席の判断は `human`、相手の席の判断は `bots` に出る
pub struct Session {
    game: Game,
    /// 対局の種（抽選の相手の乱数を作るため。[`Session::sample_unit`]）
    seed: u64,
    /// 進めた判断ポイントの数（抽選の乱数の「判断の番号」）
    steps: u64,
    human: u8,
    salt: String,
    meta: GameMeta,
    bot: RuleBot,
    observer: Observer,
    reward: RewardInput,
    reward_preset: String,
}

/// 今の判断ポイント（GAME_PROTOCOL §4）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pending {
    /// 人の選択肢（人の表記、DECISION_POINTS §5。人の判断がなければ None）
    pub human: Option<Vec<String>>,
    /// 相手の席と、その選択肢（AI・ボットの表記）
    pub bots: Vec<(u8, Vec<String>)>,
}

/// 送った後に入れる待ちの種類（長さを決めるのは Worker。GAME_PROTOCOL §5.1）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Wait {
    /// 打牌の後（次のツモ・ポン・ロンなどを見せるまで）
    Discard,
    /// 相手の手番（ツモ・ポンの後、行動を見せるまで）
    Turn,
    /// 人の抜き・暗槓・加槓の後（嶺上のツモか、相手のロンを見せるまで）
    Replacement,
}

impl Wait {
    pub fn name(self) -> &'static str {
        match self {
            Wait::Discard => "discard",
            Wait::Turn => "turn",
            Wait::Replacement => "replacement",
        }
    }
}

/// 1 回の `update` で送る所（席視点版の牌譜の `to` 行目の手前まで）と、送った後の待ち
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SendStep {
    pub to: usize,
    pub wait: Option<Wait>,
}

/// 抽選の乱数の用途の名前（牌山の種の使い方と混ざらないように）
const SAMPLE_DOMAIN: &[u8] = b"mj-game/opponent-sample/v1";

impl Session {
    pub fn new(cfg: Config) -> Result<Session, String> {
        let rules = game_rules_for(cfg.length);
        let n = rules.table.num_players;
        if cfg.human_seat >= n {
            return Err(format!(
                "human_seat {} is not a seat (0..{n})",
                cfg.human_seat
            ));
        }
        if cfg.salt.len() != 32 || !cfg.salt.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("salt must be 32 hex characters (16 random bytes)".into());
        }
        if cfg.players.len() != usize::from(n) {
            return Err(format!("players must have {n} names"));
        }
        if cfg.game_id.is_empty() {
            return Err("game_id is empty".into());
        }
        let observer = Observer::new(&rules);
        let bot = RuleBot::new(&rules);
        let reward_preset = cfg
            .reward_preset
            .clone()
            .unwrap_or_else(|| crate::model::default_reward_preset().to_string());
        let reward = crate::model::reward_input(&reward_preset, &rules)?;
        Ok(Session {
            game: Game::new(rules, WallSource::Seed(cfg.seed)),
            seed: cfg.seed,
            steps: 0,
            human: cfg.human_seat,
            salt: cfg.salt.to_lowercase(),
            // mj-log の組み立て（GameMeta::new、80592a8）を使う。欄が増えても直すのは mj-log の 1 か所
            meta: GameMeta::new(
                cfg.game_id,
                cfg.players,
                env!("CARGO_PKG_VERSION").to_string(),
                cfg.engine_git,
            ),
            bot,
            observer,
            reward,
            reward_preset,
        })
    }

    pub fn human_seat(&self) -> u8 {
        self.human
    }

    pub fn is_over(&self) -> bool {
        self.game.is_over()
    }

    /// 全情報版の牌譜（中で使うだけ。画面へは [`Session::finished_log`] で、終わってから）
    fn full_events(&self) -> Vec<Value> {
        let salt = self.salt.clone();
        game_log(&self.game, &self.meta, &mut |_| salt.clone())
    }

    /// 人の席の席視点版の牌譜
    pub fn seat_events(&self) -> Result<Vec<Value>, String> {
        redact(&self.full_events(), Viewer::Seat(self.human)).map_err(|e| e.0)
    }

    pub fn pending(&self) -> Pending {
        let mut human = None;
        let mut bots = Vec::new();
        for d in self.game.decisions() {
            if d.seat == self.human {
                let k = self.game.current_kyoku();
                human = Some(
                    k.human_choices(d.seat)
                        .iter()
                        .map(ToString::to_string)
                        .collect(),
                );
            } else {
                bots.push((d.seat, d.choices.iter().map(ToString::to_string).collect()));
            }
        }
        Pending { human, bots }
    }

    fn decision(&self, seat: u8) -> Result<&mj_core::kyoku::Decision, String> {
        self.game
            .decisions()
            .iter()
            .find(|d| d.seat == seat)
            .ok_or_else(|| format!("seat {seat} has no decision now"))
    }

    /// RuleBot の行動（AI・ボットの表記）。人の席にも使える（Worker の中の自己対戦の確かめ用）
    pub fn rulebot(&self, seat: u8) -> Result<String, String> {
        let d = self.decision(seat)?;
        Ok(self.bot.choose(self.game.current_kyoku(), d).to_string())
    }

    /// 相手の観測の報酬の区画に入れたプリセット
    pub fn reward_preset(&self) -> &str {
        &self.reward_preset
    }

    /// 相手の席のモデルの入力（ONNX_EXPORT §2.1 の全部。観測は mj-features：D-043）。G3 でモデルに渡す
    pub fn model_inputs(&self, seat: u8) -> Result<crate::model::ModelInputs, String> {
        if seat == self.human {
            return Err("observations are for the opponents' seats".into());
        }
        let d = self.decision(seat)?;
        let k = self.game.current_kyoku();
        Ok(crate::model::ModelInputs::observe(
            &self.observer,
            k.events(),
            seat,
            &d.choices,
            &self.reward,
        ))
    }

    /// 相手の席の観測（JSON）：選択肢と、モデルの入力の全部
    pub fn observation(&self, seat: u8) -> Result<Value, String> {
        let d = self.decision(seat)?;
        let mut v = self.model_inputs(seat)?.to_json();
        v["seat"] = json!(seat);
        v["choices"] = json!(
            d.choices
                .iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
        );
        Ok(v)
    }

    /// 判断ポイントの全部の席の行動（`[(席, 表記)]`）を受け取って進める。人の席は人の表記で、人の選択肢にあるものだけ。
    /// 相手の席は AI・ボットの表記で、その席の選択肢にあるものだけ。足りない・余る・選択肢にない行動は拒む（何も変えない）
    pub fn act(&mut self, actions: &[(u8, String)]) -> Result<(), String> {
        if self.game.is_over() {
            return Err("the game is over".into());
        }
        let ds = self.game.decisions().to_vec();
        if actions.len() != ds.len() {
            return Err(format!(
                "{} actions for {} pending seats",
                actions.len(),
                ds.len()
            ));
        }
        let mut out = Vec::with_capacity(actions.len());
        for (seat, s) in actions {
            let d = ds
                .iter()
                .find(|d| d.seat == *seat)
                .ok_or_else(|| format!("seat {seat} has no decision now"))?;
            if out.iter().any(|(x, _)| x == seat) {
                return Err(format!("two actions for seat {seat}"));
            }
            let a = if *seat == self.human {
                let a = Action::parse_human(s).map_err(|e| e.to_string())?;
                if !self.game.current_kyoku().human_choices(*seat).contains(&a) {
                    return Err(format!("{s} is not a choice of seat {seat}"));
                }
                a
            } else {
                let a: Action = s
                    .parse()
                    .map_err(|e: mj_core::action::ParseActionError| e.to_string())?;
                if !d.choices.contains(&a) {
                    return Err(format!("{s} is not a choice of seat {seat}"));
                }
                a
            };
            out.push((*seat, a));
        }
        self.game.step(&out).map_err(|e| e.0)?;
        self.steps += 1;
        Ok(())
    }

    /// 抽選で選ぶ相手のための乱数（0 以上 1 未満）：対局の種・席・判断の番号から作る（牌山とは用途の名前で分ける）。
    /// 同じ種・同じ人の行動なら同じ値。待ちの長さには使わない（待ちは種と無関係：GAME_PROTOCOL §5.1・§6）
    pub fn sample_unit(&self, seat: u8) -> f64 {
        let mut h = Sha256::new();
        h.update(SAMPLE_DOMAIN);
        h.update(self.seed.to_le_bytes());
        h.update([seat]);
        h.update(self.steps.to_le_bytes());
        let d = h.finalize();
        let x = u64::from_le_bytes(d[..8].try_into().expect("8 bytes"));
        (x >> 11) as f64 / (1u64 << 53) as f64
    }

    /// まだ送っていない行（`from` から後ろ）の送り方（GAME_PROTOCOL §5.1）。相手に選択肢があったかが、分かれ方から分からないようにする：
    /// - 打牌で必ず切る（反応できる席がなくて、次のツモまで続けて進んでいても）。相手のツモ・ポンの後も必ず切る
    ///   （立直中のツモ切りのように、選ぶことなく進んでいても）
    /// - 人の抜き・暗槓・加槓の後も必ず切る（ロンできる相手がいてもいなくても。すぐ見せて、いつも同じ間を置く）
    /// - 残りの行があって、今の判断が相手だけのとき（相手の抜き・槓へのロンを別の相手が選んでいる）は送らない。
    ///   相手の返事が決まってから、嶺上のツモ（またはロン）と一緒に送る
    pub fn send_plan(&self, from: usize) -> Result<Vec<SendStep>, String> {
        let lines = self.seat_events()?;
        let mut out = Vec::new();
        for (i, e) in lines.iter().enumerate().skip(from) {
            let wait = match e["type"].as_str() {
                Some("dahai") => Some(Wait::Discard),
                Some("tsumo" | "pon" | "chi") if e["actor"] != self.human => Some(Wait::Turn),
                Some("kita" | "ankan" | "kakan") if e["actor"] == self.human => {
                    Some(Wait::Replacement)
                }
                _ => None,
            };
            if wait.is_some() {
                out.push(SendStep { to: i + 1, wait });
            }
        }
        let done = out.last().map_or(from, |s| s.to);
        let p = self.pending();
        if done < lines.len() && (p.human.is_some() || p.bots.is_empty()) {
            out.push(SendStep {
                to: lines.len(),
                wait: None,
            });
        }
        Ok(out)
    }

    /// 画面へ渡す差分（GAME_PROTOCOL §5 の `update`）：席視点版の牌譜の `from` 行目から `to` 行目の手前まで（None なら全部）、
    /// その行の卓の状態、北抜き・暗槓・加槓の「ツモった牌を使ったか」、人の選択肢、対局が終わったか。
    /// 途中までのときは、後ろの行があることも、その中身も入れない（選択肢は null、`over` は false）
    pub fn update(&self, from: usize, to: Option<usize>) -> Result<Value, String> {
        let mut lines = self.seat_events()?;
        let to = to.unwrap_or(lines.len());
        if to > lines.len() || from > to {
            return Err(format!("update {from}..{to} of {} lines", lines.len()));
        }
        let last = to == lines.len();
        lines.truncate(to);
        let text = mj_log::to_jsonl(&lines);
        let replay = Replay::from_jsonl(&text)?;
        let fields = drawn::Fields::from_jsonl(&text)?;
        let new_lines = lines.get(from..).unwrap_or_default();
        // 新しい行が触れる局ごとに、その局の最初の新しいイベントから後ろの卓の状態（半荘は局をまたぐ。局の順）
        let mut first: std::collections::BTreeMap<i64, u64> = std::collections::BTreeMap::new();
        for e in new_lines {
            if let (Some(k), Some(i)) = (e["kyoku_idx"].as_i64(), e["event_idx"].as_u64())
                && k >= 0
            {
                let x = first.entry(k).or_insert(i);
                *x = (*x).min(i);
            }
        }
        let mut new_states: Vec<mj_log::view::TableView> = Vec::new();
        let mut new_uses: Vec<Value> = Vec::new();
        for (&k, &e0) in &first {
            let states = replay.kyoku_states(k as i32)?;
            new_states.extend(states.into_iter().skip(e0 as usize));
            new_uses.extend(
                drawn::drawn_uses(&replay, &fields, k as i32)?
                    .into_iter()
                    .filter(|u| u["event_idx"].as_u64().is_some_and(|x| x >= e0)),
            );
        }
        Ok(json!({
            "from": from,
            "events": new_lines,
            "states": new_states,
            "uses": new_uses,
            "choices": if last { self.pending().human } else { None },
            "over": last && self.game.is_over(),
        }))
    }

    /// 全情報版の牌譜（JSONL）。対局が終わってからだけ（途中で渡すと牌山・他家の手牌が見えてしまう）
    pub fn finished_log(&self) -> Result<String, String> {
        if !self.game.is_over() {
            return Err("the full log is given only after the game ends".into());
        }
        Ok(mj_log::to_jsonl(&self.full_events()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    fn cfg(seed: u64, human: u8) -> Config {
        Config {
            seed,
            human_seat: human,
            salt: "00112233445566778899aabbccddeeff".into(),
            game_id: format!("test-{seed}-{human}"),
            players: vec!["you".into(), "RuleBot".into(), "RuleBot".into()],
            engine_git: "test".into(),
            reward_preset: None,
            length: Length::Single,
        }
    }

    /// 1 局を最後まで進める。人の席は `pick(人の選択肢)` を選び、相手は RuleBot。人の行動の列を返す
    fn play(s: &mut Session, pick: &mut dyn FnMut(&[String]) -> String) -> Vec<String> {
        let mut log = Vec::new();
        let mut guard = 0;
        while !s.is_over() {
            guard += 1;
            assert!(guard < 2000, "the game did not end");
            let p = s.pending();
            let mut acts = Vec::new();
            if let Some(ch) = &p.human {
                let a = pick(ch);
                log.push(a.clone());
                acts.push((s.human_seat(), a));
            }
            for (seat, _) in &p.bots {
                acts.push((*seat, s.rulebot(*seat).unwrap()));
            }
            s.act(&acts).unwrap();
        }
        log
    }

    /// 人の表記で選択肢を固定の順に選ぶ（でたらめだが決定論。種ごとに違う選び方）
    fn chooser(seed: u64) -> impl FnMut(&[String]) -> String {
        let mut x = seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1;
        move |ch: &[String]| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            ch[(x % ch.len() as u64) as usize].clone()
        }
    }

    #[test]
    fn same_seed_and_same_human_actions_give_the_same_log() {
        for seed in 0..20u64 {
            let mut a = Session::new(cfg(seed, (seed % 3) as u8)).unwrap();
            let acts = play(&mut a, &mut chooser(seed));
            let mut b = Session::new(cfg(seed, (seed % 3) as u8)).unwrap();
            let mut it = acts.iter();
            play(&mut b, &mut |_| it.next().unwrap().clone());
            assert_eq!(
                a.finished_log().unwrap(),
                b.finished_log().unwrap(),
                "seed {seed}"
            );
            // 牌譜の検査（LOG_FORMAT・mj-log）：全情報版の検証と、エンジンでの再生（tsumogiri の欄も比べる）
            let events = mj_log::parse_jsonl(&a.finished_log().unwrap()).unwrap();
            mj_log::validate_full(&events).unwrap();
            mj_log::replay::replay_strict(&events).unwrap();
            assert_eq!(events[0]["seed"]["game_seed"], json!(format!("{seed:#x}")));
            assert_eq!(events.last().unwrap()["type"], "game_end");
        }
    }

    #[test]
    fn human_choices_are_the_engines() {
        for seed in 0..30u64 {
            let mut s = Session::new(cfg(seed, 1)).unwrap();
            let mut pick = chooser(seed + 100);
            while !s.is_over() {
                let p = s.pending();
                let k = s.game.current_kyoku();
                let engine: Option<Vec<String>> = s
                    .game
                    .decisions()
                    .iter()
                    .any(|d| d.seat == 1)
                    .then(|| k.human_choices(1).iter().map(ToString::to_string).collect());
                assert_eq!(p.human, engine);
                if let Some(h) = &p.human {
                    assert!(h.len() >= 2, "a human decision has two or more choices");
                }
                let mut acts: Vec<(u8, String)> = p
                    .bots
                    .iter()
                    .map(|(x, _)| (*x, s.rulebot(*x).unwrap()))
                    .collect();
                if let Some(h) = &p.human {
                    acts.push((1, pick(h)));
                }
                s.act(&acts).unwrap();
            }
        }
    }

    /// 北抜きの選び分け：ツモった北と手牌の北の両方があるとき、`kita:tsumogiri` と `kita` で牌譜の tsumogiri が変わる
    #[test]
    fn human_can_pick_the_drawn_north_or_a_north_in_hand() {
        let mut seen = BTreeSet::new();
        'seeds: for seed in 0..3000u64 {
            for which in ["kita:tsumogiri", "kita"] {
                let mut s = Session::new(cfg(seed, 0)).unwrap();
                // 両方がそろう局面まで（人は手出しの打牌の先頭を選ぶ）進め、そこで選んだ北抜きの直後の牌譜を見る
                loop {
                    if s.is_over() {
                        continue 'seeds;
                    }
                    let p = s.pending();
                    let mut acts: Vec<(u8, String)> = p
                        .bots
                        .iter()
                        .map(|(x, _)| (*x, s.rulebot(*x).unwrap()))
                        .collect();
                    let mut chose = false;
                    if let Some(ch) = &p.human {
                        let both = ch.iter().any(|c| c == "kita")
                            && ch.iter().any(|c| c == "kita:tsumogiri");
                        let a = if both {
                            chose = true;
                            which.to_string()
                        } else {
                            ch.iter()
                                .find(|c| c.starts_with("dahai:"))
                                .unwrap_or(&ch[ch.len() - 1])
                                .clone()
                        };
                        acts.push((0, a));
                    }
                    s.act(&acts).unwrap();
                    if chose {
                        break;
                    }
                }
                let ev = s.seat_events().unwrap();
                let k = ev.iter().rev().find(|e| e["type"] == "kita").unwrap();
                assert_eq!(k["actor"], 0);
                assert_eq!(
                    k["tsumogiri"],
                    json!(which == "kita:tsumogiri"),
                    "seed {seed} {which}"
                );
                seen.insert(which);
            }
            if seen.len() == 2 {
                return;
            }
        }
        panic!("no seed gave both a drawn north and a north in hand");
    }

    #[test]
    fn wrong_actions_are_rejected_and_change_nothing() {
        let mut s = Session::new(cfg(7, 0)).unwrap();
        // 人の判断が来るまで RuleBot で進める
        while s.pending().human.is_none() {
            let p = s.pending();
            let acts: Vec<(u8, String)> = p
                .bots
                .iter()
                .map(|(x, _)| (*x, s.rulebot(*x).unwrap()))
                .collect();
            s.act(&acts).unwrap();
        }
        let before = s.update(0, None).unwrap();
        let p = s.pending();
        let bots: Vec<(u8, String)> = p
            .bots
            .iter()
            .map(|(x, _)| (*x, s.rulebot(*x).unwrap()))
            .collect();
        let with = |a: &str| {
            let mut v = bots.clone();
            v.push((0, a.to_string()));
            v
        };
        assert!(s.act(&with("nonsense")).is_err());
        assert!(s.act(&with("dahai:1z")).is_err());
        assert!(
            s.act(&with("ron")).is_err() || p.human.as_ref().unwrap().contains(&"ron".to_string())
        );
        // 選択肢にない打牌（手にない牌）
        let missing = [
            "1m", "9m", "1p", "9p", "1s", "9s", "E", "S", "W", "N", "P", "F", "C",
        ]
        .iter()
        .map(|t| format!("dahai:{t}"))
        .find(|a| !p.human.as_ref().unwrap().contains(a))
        .unwrap();
        assert!(s.act(&with(&missing)).is_err());
        // 人の判断を抜かす・ほかの席の分を足す・同じ席を 2 回
        assert!(s.act(&bots).is_err());
        let ok = p.human.as_ref().unwrap()[0].clone();
        let mut twice = with(&ok);
        twice.push((0, ok.clone()));
        assert!(s.act(&twice).is_err());
        // AI の表記の kita（Action::Kita）は人の席では「手牌の北」と読む。人の席に AI の表記を送っても選択肢になければ拒む
        assert_eq!(
            s.update(0, None).unwrap(),
            before,
            "a rejected action changes nothing"
        );
        s.act(&with(&ok)).unwrap();
        // 終わった対局には何も送れない
        play(&mut s, &mut chooser(1));
        assert!(s.act(&[(0, "pass".into())]).is_err());
    }

    #[test]
    fn full_log_only_after_the_end() {
        let mut s = Session::new(cfg(3, 2)).unwrap();
        assert!(s.finished_log().is_err());
        play(&mut s, &mut chooser(3));
        assert!(s.finished_log().is_ok());
    }

    #[test]
    fn bad_start_settings_are_rejected() {
        let mut c = cfg(1, 3);
        assert!(Session::new(c.clone()).is_err());
        c.human_seat = 0;
        c.salt = "1234".into();
        assert!(Session::new(c.clone()).is_err());
        c.salt = "zz112233445566778899aabbccddeeff".into();
        assert!(Session::new(c.clone()).is_err());
        assert!(Config::from_json(r#"{"seed":"0x10","human_seat":0,"salt":"00112233445566778899aabbccddeeff","game_id":"g","players":["a","b","c"]}"#).is_ok());
        assert!(Config::from_json(r#"{"seed":16,"human_seat":0}"#).is_err());
    }

    /// 見えてよい情報：画面へ渡す中身（update）に、牌山・他家の手牌・他家のツモが入らないこと（全部の局・全部の差分）
    #[test]
    fn updates_never_carry_the_wall_or_other_hands() {
        for seed in 0..200u64 {
            let human = (seed % 3) as u8;
            let mut s = Session::new(cfg(seed, human)).unwrap();
            let mut pick = chooser(seed + 7);
            let mut from = 0usize;
            loop {
                let u = s.update(from, None).unwrap();
                check_visible(&u, human, seed);
                from += u["events"].as_array().unwrap().len();
                if s.is_over() {
                    break;
                }
                let p = s.pending();
                let mut acts: Vec<(u8, String)> = p
                    .bots
                    .iter()
                    .map(|(x, _)| (*x, s.rulebot(*x).unwrap()))
                    .collect();
                if let Some(h) = &p.human {
                    acts.push((human, pick(h)));
                }
                s.act(&acts).unwrap();
            }
            // 全部をつないだ席視点版の牌譜は、全情報版の牌譜を redact したものと 1 行ずつ同じ
            let full = mj_log::parse_jsonl(&s.finished_log().unwrap()).unwrap();
            assert_eq!(
                redact(&full, Viewer::Seat(human)).unwrap(),
                s.seat_events().unwrap()
            );
        }
    }

    fn check_visible(u: &Value, human: u8, seed: u64) {
        // 牌山（pile）・塩・種は、どこにも入らない（ルールの `rules.wall` は枚数の設定、卓の `dora_indicators` はめくった表示牌なので入ってよい）
        let text = u.to_string();
        for bad in ["\"pile\"", "wall_salt", "game_seed"] {
            assert!(!text.contains(bad), "seed {seed}: update carries {bad}");
        }
        for e in u["events"].as_array().unwrap() {
            match e["type"].as_str().unwrap() {
                "kyoku_start" => {
                    assert!(e.get("wall").is_none(), "seed {seed}: kyoku_start.wall");
                    for (i, h) in e["tehais"].as_array().unwrap().iter().enumerate() {
                        if i as u8 != human {
                            assert!(
                                h.as_array().unwrap().iter().all(|t| t == "?"),
                                "seed {seed}: tehais of seat {i}"
                            );
                        }
                    }
                }
                "tsumo" if e["actor"] != human => {
                    assert_eq!(e["pai"], "?", "seed {seed}: another seat's draw")
                }
                _ => {}
            }
        }
        for st in u["states"].as_array().unwrap() {
            // 局の結果（和了・流局で手牌を公開する）の後は、ルールで公開した手牌が見える
            if !st["result"].is_null() {
                continue;
            }
            for seat in st["seats"].as_array().unwrap() {
                if seat["seat"] == human {
                    continue;
                }
                assert!(
                    seat["hand"].as_array().unwrap().iter().all(|t| t == "?"),
                    "seed {seed}: another seat's hand"
                );
                assert!(
                    seat["drawn"].is_null() || seat["drawn"] == "?",
                    "seed {seed}: another seat's drawn tile"
                );
            }
        }
    }

    /// [`Session::send_plan`] のとおりに全部送ったときの `update` の列（1 局戦 1 つ）。相手は `bot(局, 席, 選択肢)`、人は `pick`。
    /// 各 `update` に、その最後の行が打牌なら「相手に反応の選択肢があったか」をエンジンから付ける（画面には渡らない値）
    struct Sent {
        u: Value,
        wait: Option<Wait>,
        others_could_react: Option<bool>,
    }

    fn send_all(
        s: &mut Session,
        pick: &mut dyn FnMut(&Session, &[String]) -> String,
        bot: &dyn Fn(&Session, u8, &[String]) -> String,
    ) -> Vec<Sent> {
        let human = s.human_seat();
        let mut out: Vec<Sent> = Vec::new();
        let mut from = 0;
        loop {
            for st in s.send_plan(from).unwrap() {
                let u = s.update(from, Some(st.to)).unwrap();
                let total = s.seat_events().unwrap().len();
                // 打牌の直後で止まっていて、相手の判断があれば、相手が反応できた
                let react = (st.wait == Some(Wait::Discard))
                    .then(|| st.to == total && !s.pending().bots.is_empty());
                out.push(Sent {
                    u,
                    wait: st.wait,
                    others_could_react: react,
                });
                from = st.to;
            }
            if s.is_over() {
                assert_eq!(from, s.seat_events().unwrap().len());
                return out;
            }
            let p = s.pending();
            let mut acts: Vec<(u8, String)> =
                p.bots.iter().map(|(x, ch)| (*x, bot(s, *x, ch))).collect();
            if let Some(h) = &p.human {
                acts.push((human, pick(s, h)));
            }
            s.act(&acts).unwrap();
        }
    }

    fn rulebots(s: &Session, seat: u8, _: &[String]) -> String {
        s.rulebot(seat).unwrap()
    }

    /// 抽選の相手の代わり：選択肢の中から `sample_unit` で選ぶ（抜きもポンも和了の見送りも起きる）
    fn samplers(s: &Session, seat: u8, ch: &[String]) -> String {
        ch[(s.sample_unit(seat) * ch.len() as f64) as usize].clone()
    }

    fn types(u: &Value) -> Vec<&str> {
        u["events"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["type"].as_str().unwrap())
            .collect()
    }

    /// 画面が受け取るものから、相手に選択肢があったかが分からないこと（GAME_PROTOCOL §5.1）
    #[test]
    fn every_discard_is_sent_the_same_way_whether_or_not_others_could_react() {
        let (mut with, mut without, mut turns) = (0, 0, 0);
        for seed in 0..60u64 {
            let human = (seed % 3) as u8;
            let mut s = Session::new(cfg(seed, human)).unwrap();
            let bot = if seed % 2 == 0 { rulebots } else { samplers };
            let mut pick = chooser(seed + 7);
            let sent = send_all(&mut s, &mut |_, ch| pick(ch), &bot);
            let mut joined = Vec::new();
            for (i, x) in sent.iter().enumerate() {
                check_visible(&x.u, human, seed);
                // 欄はこれだけ（`waiting` など、相手の判断についての欄がない）
                let keys: Vec<&str> =
                    x.u.as_object()
                        .unwrap()
                        .keys()
                        .map(String::as_str)
                        .collect();
                let mut keys = keys;
                keys.sort_unstable();
                assert_eq!(
                    keys,
                    ["choices", "events", "from", "over", "states", "uses"]
                );
                let ty = types(&x.u);
                assert!(!ty.is_empty(), "seed {seed}: an empty update");
                joined.extend(x.u["events"].as_array().unwrap().clone());
                // 打牌は `update` の最後の行で、1 つだけ
                let d = ty.iter().filter(|t| **t == "dahai").count();
                assert!(d == 0 || (d == 1 && ty.last() == Some(&"dahai")), "{ty:?}");
                assert_eq!(x.wait == Some(Wait::Discard), d == 1);
                if d == 0 {
                    continue;
                }
                assert_eq!(x.u["over"], false);
                // 打牌の `update` は、後ろに行があるかを何も言わない（人の選択肢は、人が反応できるときだけ）
                let could = x.others_could_react.unwrap();
                if could {
                    with += 1;
                } else {
                    without += 1;
                }
                // 次の `update` も、誰も鳴かず和了らなければ、相手に選択肢があってもなくても同じ形：
                // （reach_accepted・dora）＋次のツモで終わる（人のツモなら、選ぶことなく切る立直中の打牌まで）
                let next = &sent[i + 1];
                let ty = types(&next.u);
                let head = ty
                    .iter()
                    .position(|t| !matches!(*t, "reach_accepted" | "dora"))
                    .unwrap();
                match ty[head] {
                    "tsumo" => {
                        let e = &next.u["events"][head];
                        if e["actor"] != human {
                            assert_eq!(ty.len(), head + 1, "seed {seed}: {ty:?}");
                            assert_eq!(next.wait, Some(Wait::Turn));
                        } else {
                            assert!(ty.len() == head + 1 || ty.last() == Some(&"dahai"));
                        }
                    }
                    "pon" | "daiminkan" | "hora" | "ryukyoku" => {}
                    t => panic!("seed {seed}: {t} after a discard"),
                }
            }
            for x in &sent {
                // 相手のツモは必ず `update` の最後で、その後に手番の間がある（立直中のツモ切りだけのときも）
                let ev = x.u["events"].as_array().unwrap();
                for (i, e) in ev.iter().enumerate() {
                    if (e["type"] == "tsumo" || e["type"] == "pon") && e["actor"] != human {
                        assert_eq!(i, ev.len() - 1);
                        assert_eq!(x.wait, Some(Wait::Turn));
                        turns += 1;
                    }
                }
            }
            assert_eq!(joined, s.seat_events().unwrap(), "seed {seed}");
        }
        eprintln!(
            "discards: {with} with and {without} without a reaction by the opponents, {turns} opponents' turns"
        );
        assert!(with > 100 && without > 1500);
    }

    /// 相手の抜き（と槓）は、ほかの席の返事が決まってから、嶺上のツモかロンと同じ `update` で、待ちなしで送る。
    /// 人がロンできるときだけ、先に送って聞く。
    /// 人の抜き・暗槓・加槓は、ロンできる相手がいてもいなくても、そこで切ってすぐ送り、同じ待ち（`replacement`）を置く
    #[test]
    fn a_nuki_is_sent_with_its_replacement_draw_after_the_others_replied() {
        // 人も相手も、抜けるなら抜く。ほかは RuleBot（抜きへのロンはする。`PASS` なら抜きへのロンを見送る）
        fn after_kita(s: &Session) -> bool {
            kita_actor(s).is_some()
        }
        fn kita_actor(s: &Session) -> Option<u8> {
            match s.game.current_kyoku().events().last() {
                Some(mj_core::event::Event::Kita { actor, .. }) => Some(*actor),
                _ => None,
            }
        }
        fn bot<const PASS: bool>(s: &Session, seat: u8, ch: &[String]) -> String {
            if PASS && after_kita(s) {
                return "pass".into();
            }
            let k = ch.iter().find(|c| c.starts_with("kita")).cloned();
            k.unwrap_or_else(|| as_human(s.rulebot(seat).unwrap(), ch))
        }
        /// 人の加槓に相手がロンできる局面を作る打ち方：加槓・暗槓・抜き・ポンができればする。ほかは RuleBot。
        /// web/packages/engine/tests/game-loop.test.ts の eager と同じ
        fn eager(s: &Session, ch: &[String]) -> String {
            ["kakan", "ankan", "kita", "pon"]
                .iter()
                .find_map(|k| ch.iter().find(|c| c.starts_with(k)).cloned())
                .unwrap_or_else(|| as_human(s.rulebot(s.human_seat()).unwrap(), ch))
        }
        // 抜きに反応できるのはまれ（1500 局に 1 回ほど）なので、種を決めておく。エンジンが変わって外れたら、
        // MJ_SCAN_NUKI=1 cargo test --release -p mj-wasm a_nuki -- --nocapture で探し直す
        const ONLY_OPPONENTS: [u64; 2] = [6071, 7510];
        const HUMAN: [u64; 2] = [4002, 6676];
        // 人の抜き・加槓（加槓は人が eager で打つ）に相手がロンできる種（game-loop.test.ts でも使う）
        const OWN_KITA: [u64; 2] = [1124, 10290];
        const OWN_KAKAN: [u64; 3] = [1755, 2117, 5764];
        if std::env::var("MJ_SCAN_NUKI").is_ok() {
            for seed in 0..12_000u64 {
                let mut s = Session::new(cfg(seed, (seed % 3) as u8)).unwrap();
                while !s.is_over() {
                    let p = s.pending();
                    if after_kita(&s) {
                        eprintln!(
                            "seed {seed}: the human is asked: {}, the human's kita: {}",
                            p.human.is_some(),
                            kita_actor(&s) == Some(s.human_seat())
                        );
                    }
                    let mut acts: Vec<(u8, String)> = p
                        .bots
                        .iter()
                        .map(|(x, c)| (*x, bot::<false>(&s, *x, c)))
                        .collect();
                    if let Some(h) = &p.human {
                        acts.push((s.human_seat(), bot::<false>(&s, s.human_seat(), h)));
                    }
                    s.act(&acts).unwrap();
                }
                let mut s = Session::new(cfg(seed, (seed % 3) as u8)).unwrap();
                while !s.is_over() {
                    let p = s.pending();
                    let last = s.seat_events().unwrap().last().unwrap().clone();
                    let t = last["type"].as_str().unwrap();
                    if ["kita", "ankan", "kakan"].contains(&t) && last["actor"] == s.human_seat() {
                        eprintln!("seed {seed}: eager: an opponent may win on the human's {t}");
                    }
                    let mut acts: Vec<(u8, String)> = p
                        .bots
                        .iter()
                        .map(|(x, c)| (*x, bot::<false>(&s, *x, c)))
                        .collect();
                    if let Some(h) = &p.human {
                        acts.push((s.human_seat(), eager(&s, h)));
                    }
                    s.act(&acts).unwrap();
                }
            }
        }
        let (mut together, mut asked, mut won) = (0, 0, 0);
        let (mut own_cuts, mut own_kans, mut own_won) = (0, 0, 0);
        let runs = (0..10)
            .chain(ONLY_OPPONENTS)
            .chain(HUMAN)
            .chain(OWN_KITA)
            .chain(OWN_KAKAN)
            .flat_map(|seed| [(seed, false), (seed, true)]);
        for (seed, pass) in runs {
            let mut s = Session::new(cfg(seed, (seed % 3) as u8)).unwrap();
            let f = if pass { bot::<true> } else { bot::<false> };
            // 相手だけが抜きに反応できた回数（そのたびに、抜きは送らずに返事を待つ）
            let held = std::cell::Cell::new(0);
            // 人の抜きに、相手が反応できた回数
            let own = std::cell::Cell::new(0);
            let opp = |s: &Session, seat: u8, ch: &[String]| {
                let lines = s.seat_events().unwrap();
                let sent = s.send_plan(0).unwrap().last().unwrap().to;
                let last = lines.last().unwrap();
                let t = last["type"].as_str().unwrap();
                if ["kita", "ankan", "kakan"].contains(&t) && last["actor"] == s.human_seat() {
                    assert_eq!(sent, lines.len(), "the human's {t} is shown at once");
                    own.set(own.get() + 1);
                } else if after_kita(s) && s.pending().human.is_none() {
                    assert!(sent < lines.len(), "kita must wait");
                    held.set(held.get() + 1);
                }
                f(s, seat, ch)
            };
            let mut human = |s: &Session, ch: &[String]| {
                if OWN_KAKAN.contains(&seed) {
                    eager(s, ch)
                } else {
                    f(s, s.human_seat(), ch)
                }
            };
            let sent = send_all(&mut s, &mut human, &opp);
            if ONLY_OPPONENTS.contains(&seed) {
                assert!(held.get() > 0, "seed {seed}: rerun with MJ_SCAN_NUKI=1");
            }
            if OWN_KITA.contains(&seed) || OWN_KAKAN.contains(&seed) {
                assert!(own.get() > 0, "seed {seed}: rerun with MJ_SCAN_NUKI=1");
            }
            let asked0 = asked;
            for (j, x) in sent.iter().enumerate() {
                let ty = types(&x.u);
                for (i, t) in ty.iter().enumerate() {
                    let by_human = x.u["events"][i]["actor"] == s.human_seat();
                    if by_human && ["kita", "ankan", "kakan"].contains(t) {
                        // いつもここで切れ、同じ待ち。続き（嶺上のツモ・カンドラ・ロン）は次の `update`
                        assert_eq!((i + 1, x.wait), (ty.len(), Some(Wait::Replacement)));
                        assert!(x.u["choices"].is_null() && x.u["over"] == false);
                        let next = types(&sent[j + 1].u)[0];
                        assert!(["tsumo", "dora", "hora"].contains(&next), "{next}");
                        own_cuts += 1;
                        own_kans += usize::from(*t != "kita");
                        own_won += usize::from(next == "hora");
                        continue;
                    }
                    if *t != "kita" {
                        continue;
                    }
                    // 先にした槓のカンドラ（後めくり）は、次の抜きの後に出る
                    match ty[i + 1..].iter().find(|t| **t != "dora") {
                        // 抜きで終わるのは、人がロンできて聞くときだけ。待ちはない
                        None => {
                            assert_eq!(x.wait, None);
                            let ch = x.u["choices"].as_array().unwrap();
                            assert!(ch.iter().any(|c| c == "ron"));
                            asked += 1;
                        }
                        Some(&"tsumo") => together += 1,
                        Some(&"hora") => won += 1,
                        Some(n) => panic!("seed {seed}: {n} after kita"),
                    }
                }
            }
            if HUMAN.contains(&seed) {
                assert!(asked > asked0, "seed {seed}: rerun with MJ_SCAN_NUKI=1");
            }
        }
        eprintln!("kita: {together} with the draw, {won} with a ron, {asked} asked the human");
        eprintln!("the human's: {own_cuts} cuts ({own_kans} kans), {own_won} with a ron");
        assert!(together > 20 && won >= 1);
        assert!(own_cuts > 20 && own_kans > 0 && own_won > 0);
    }

    /// 抽選の相手：同じ種・同じ人の行動なら同じ牌譜。乱数は席・判断の番号・種で変わり、0 以上 1 未満で偏らない
    #[test]
    fn sampling_opponents_are_decided_by_the_seed() {
        let mut logs = BTreeSet::new();
        let mut units = Vec::new();
        for seed in 0..100u64 {
            let run = |units: &mut Vec<f64>| {
                let mut s = Session::new(cfg(seed, (seed % 3) as u8)).unwrap();
                let mut pick = chooser(seed);
                while !s.is_over() {
                    let p = s.pending();
                    let mut acts = Vec::new();
                    for (x, ch) in &p.bots {
                        units.push(s.sample_unit(*x));
                        acts.push((*x, samplers(&s, *x, ch)));
                    }
                    if let Some(h) = &p.human {
                        acts.push((s.human_seat(), pick(h)));
                    }
                    s.act(&acts).unwrap();
                }
                s.finished_log().unwrap()
            };
            let a = run(&mut units);
            assert_eq!(a, run(&mut Vec::new()), "seed {seed}");
            logs.insert(a);
        }
        assert_eq!(logs.len(), 100);
        assert!(units.iter().all(|u| (0.0..1.0).contains(u)));
        let distinct: BTreeSet<u64> = units.iter().map(|u| u.to_bits()).collect();
        assert_eq!(distinct.len(), units.len());
        let mean = units.iter().sum::<f64>() / units.len() as f64;
        assert!((mean - 0.5).abs() < 0.03, "{mean} over {}", units.len());
        // 拒まれた行動では番号が進まない（同じ値のまま）
        let mut s = Session::new(cfg(7, 0)).unwrap();
        let before = [0, 1, 2].map(|x| s.sample_unit(x));
        assert!(before[0] != before[1] && before[1] != before[2]);
        assert!(s.act(&[]).is_err());
        assert_eq!(before, [0, 1, 2].map(|x| s.sample_unit(x)));
    }

    /// 途中までの `update` は、後ろの行の中身も、後ろに行があることも入れない
    #[test]
    fn a_partial_update_says_nothing_about_the_rest() {
        let mut s = Session::new(cfg(5, 1)).unwrap();
        play(&mut s, &mut chooser(5));
        let n = s.seat_events().unwrap().len();
        let mut from = 0;
        for to in 1..=n {
            let u = s.update(from, Some(to)).unwrap();
            assert_eq!(u["events"].as_array().unwrap().len(), to - from);
            assert_eq!(u["over"], json!(to == n));
            assert!(u["choices"].is_null());
            from = to;
        }
        assert!(s.update(0, Some(n + 1)).is_err());
        assert!(s.update(3, Some(2)).is_err());
    }

    #[test]
    fn observations_are_for_opponents_and_match_the_action_space() {
        let mut s = Session::new(cfg(11, 0)).unwrap();
        let mut n = 0;
        while !s.is_over() && n < 30 {
            let p = s.pending();
            for (seat, ch) in &p.bots {
                let o = s.observation(*seat).unwrap();
                let mask = o["mask"].as_array().unwrap();
                assert_eq!(mask.len(), mj_features::NUM_ACTIONS);
                let ones = mask
                    .iter()
                    .filter(|x| x.as_f64() == Some(1.0) || x.as_bool() == Some(true))
                    .count();
                assert_eq!(ones, ch.len());
                n += 1;
            }
            if p.human.is_some() {
                assert!(s.observation(0).is_err());
            }
            let mut acts: Vec<(u8, String)> = p
                .bots
                .iter()
                .map(|(x, _)| (*x, s.rulebot(*x).unwrap()))
                .collect();
            if let Some(h) = &p.human {
                acts.push((0, h[h.len() - 1].clone()));
            }
            s.act(&acts).unwrap();
        }
        assert!(n > 0);
    }

    /// AI の表記の北抜き（ツモった北、D-148）を人の表記に（人の席を RuleBot が打つとき）
    fn as_human(a: String, choices: &[String]) -> String {
        if a == "kita" {
            if choices.iter().any(|c| c == "kita:tsumogiri") {
                "kita:tsumogiri".into()
            } else {
                "kita".into()
            }
        } else {
            a
        }
    }

    /// 画面のテスト（web/apps/replay/tests/game.spec.ts）の局面：種・人の席・人の行動の列（最後まで）。
    /// 人は RuleBot と同じに打ち、`target` に当たる選択肢が出たら（`max` 回まで）それを選ぶ。`done` を満たす対局だけ使う
    struct Want {
        name: &'static str,
        target: fn(&[String]) -> Option<String>,
        max: usize,
        done: fn(&[Value], u8) -> bool,
    }

    fn by(events: &[Value], human: u8, ty: &str) -> bool {
        events
            .iter()
            .any(|e| e["type"] == ty && e["actor"] == human)
    }

    /// 人が、相手の ty（抜き・加槓）の牌でロンした
    fn ron_on(events: &[Value], human: u8, ty: &str) -> bool {
        events.windows(2).any(|w| {
            w[0]["type"] == ty
                && w[0]["actor"] != human
                && w[1]["type"] == "hora"
                && w[1]["actor"] == human
        })
    }

    fn find(w: &Want, length: Length) -> Value {
        // 珍しい局面は、1 から探すと debug の検査で数分かかるので、見つかった種の近くから探す
        let first = match w.name {
            "pon_choice" => 350,
            "kan_choice" => 150,
            "ron_on_kita" => 4000,
            _ => 1,
        };
        for seed in first..20_000u64 {
            let human = (seed % 3) as u8;
            let mut s = Session::new(Config {
                length,
                ..cfg(seed, human)
            })
            .unwrap();
            let mut acts = Vec::new();
            let mut forced = 0;
            while !s.is_over() {
                let p = s.pending();
                let mut v: Vec<(u8, String)> = p
                    .bots
                    .iter()
                    .map(|(x, _)| (*x, s.rulebot(*x).unwrap()))
                    .collect();
                if let Some(ch) = &p.human {
                    let t = if forced < w.max { (w.target)(ch) } else { None };
                    let a = match t {
                        Some(a) => {
                            forced += 1;
                            a
                        }
                        None => as_human(s.rulebot(human).unwrap(), ch),
                    };
                    acts.push(a.clone());
                    v.push((human, a));
                }
                s.act(&v).unwrap();
            }
            let ev = mj_log::parse_jsonl(&s.finished_log().unwrap()).unwrap();
            if forced > 0 && (w.done)(&ev, human) || w.max == 0 && (w.done)(&ev, human) {
                let mut v = json!({"name": w.name, "seed": format!("{seed:#x}"), "seat": human, "actions": acts});
                if length == Length::Hanchan {
                    v["length"] = json!("hanchan");
                }
                return v;
            }
        }
        panic!("no seed for {}", w.name);
    }

    fn pick(ch: &[String], f: impl Fn(&str) -> bool) -> Option<String> {
        ch.iter().find(|c| f(c)).cloned()
    }

    fn scenarios() -> Value {
        let wants = [
            Want {
                name: "reach_and_win",
                target: |c| pick(c, |a| a.starts_with("reach:")),
                max: 1,
                done: |e, h| {
                    by(e, h, "reach") && e.iter().any(|x| x["type"] == "hora" && x["actor"] == h)
                },
            },
            Want {
                name: "tsumo",
                target: |_| None,
                max: 0,
                done: |e, h| {
                    e.iter()
                        .any(|x| x["type"] == "hora" && x["actor"] == h && x["target"] == h)
                },
            },
            Want {
                name: "ron",
                target: |_| None,
                max: 0,
                done: |e, h| {
                    e.iter()
                        .any(|x| x["type"] == "hora" && x["actor"] == h && x["target"] != h)
                },
            },
            Want {
                name: "pon",
                target: |c| pick(c, |a| a.starts_with("pon:")),
                max: 1,
                done: |e, h| by(e, h, "pon"),
            },
            Want {
                name: "pass_on_pon",
                target: |c| {
                    if c.iter().any(|a| a.starts_with("pon:")) && !c.iter().any(|a| a == "ron") {
                        pick(c, |a| a == "pass")
                    } else {
                        None
                    }
                },
                max: 1,
                done: |_, _| true,
            },
            Want {
                name: "ankan",
                target: |c| pick(c, |a| a.starts_with("ankan:")),
                max: 1,
                done: |e, h| by(e, h, "ankan"),
            },
            Want {
                name: "kakan",
                target: |c| pick(c, |a| a.starts_with("kakan:") || a.starts_with("pon:")),
                max: 4,
                done: |e, h| by(e, h, "kakan"),
            },
            Want {
                name: "kita_drawn",
                target: |c| {
                    if c.iter().any(|a| a == "kita") && c.iter().any(|a| a == "kita:tsumogiri") {
                        Some("kita:tsumogiri".into())
                    } else {
                        None
                    }
                },
                max: 1,
                done: |e, h| {
                    e.iter()
                        .any(|x| x["type"] == "kita" && x["actor"] == h && x["tsumogiri"] == true)
                },
            },
            Want {
                name: "kita_hand",
                target: |c| {
                    if c.iter().any(|a| a == "kita") && c.iter().any(|a| a == "kita:tsumogiri") {
                        Some("kita".into())
                    } else {
                        None
                    }
                },
                max: 1,
                done: |e, h| {
                    e.iter()
                        .any(|x| x["type"] == "kita" && x["actor"] == h && x["tsumogiri"] == false)
                },
            },
            // 鳴き方が 2 通り以上あるポン（赤の有無。GAME_UI §9.1 E）
            Want {
                name: "pon_choice",
                target: |c| {
                    if c.iter().filter(|a| a.starts_with("pon:")).count() > 1 {
                        pick(c, |a| a.starts_with("pon:"))
                    } else {
                        None
                    }
                },
                max: 1,
                done: |e, h| by(e, h, "pon"),
            },
            // 槓の種類が 2 つ以上ある手番（暗槓・加槓。GAME_UI §9.4）。2 つになるまでは、ポンして溜める
            Want {
                name: "kan_choice",
                target: |c| {
                    let kan = |a: &str| a.starts_with("ankan:") || a.starts_with("kakan:");
                    match c.iter().filter(|a| kan(a)).count() {
                        0 => pick(c, |a| a.starts_with("pon:")),
                        // 1 つのうちは槓しない（RuleBot の打牌に任せると槓することがあるので、打牌を選ぶ）
                        1 => pick(c, |a| a.starts_with("dahai:") && a.ends_with(":tsumogiri")),
                        _ => c.iter().rfind(|a| kan(a)).cloned(),
                    }
                },
                max: 30,
                done: |e, h| by(e, h, "ankan") || by(e, h, "kakan"),
            },
            // 相手が抜いた北へのロンを聞かれる（鳴かれる牌の印。GAME_UI §9.3）。加槓へのロンは 2 万局に 1 回もなかった
            Want {
                name: "ron_on_kita",
                target: |_| None,
                max: 0,
                done: |e, h| ron_on(e, h, "kita"),
            },
            Want {
                name: "kyushu",
                target: |c| pick(c, |a| a == "kyushu"),
                max: 1,
                done: |e, _| {
                    e.iter()
                        .any(|x| x["type"] == "ryukyoku" && x["reason"] == "kyushu_kyuhai")
                },
            },
            Want {
                name: "exhaustive_draw",
                target: |_| None,
                max: 0,
                done: |e, _| {
                    e.iter()
                        .any(|x| x["type"] == "ryukyoku" && x["reason"] == "exhaustive")
                },
            },
        ];
        let mut out: Vec<Value> = wants.iter().map(|w| find(w, Length::Single)).collect();
        // 半荘（東南戦）：人は RuleBot と同じに打つ。西入（延長戦）・連荘（本場が 1 以上の局）・荒牌流局がそろう対局
        let hanchan = [Want {
            name: "hanchan_west",
            target: |_| None,
            max: 0,
            done: |e, _| {
                e.iter()
                    .any(|x| x["type"] == "kyoku_start" && x["bakaze"] == "W")
                    && e.iter().any(|x| {
                        x["type"] == "kyoku_start" && x["honba"].as_u64().unwrap_or(0) >= 1
                    })
                    && e.iter()
                        .any(|x| x["type"] == "ryukyoku" && x["reason"] == "exhaustive")
            },
        }];
        out.extend(hanchan.iter().map(|w| find(w, Length::Hanchan)));
        Value::Array(out)
    }

    /// 画面のテストの局面の一覧（web/apps/replay/tests/game-scenarios.json）が、今のエンジンで作ったものと同じこと。
    /// エンジン（mj-core・mj-bots）が変わって局面が変わったら、MJ_WRITE_GAME_SCENARIOS=1 で作り直す
    #[test]
    fn game_scenarios_fixture_is_current() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../web/apps/replay/tests/game-scenarios.json"
        );
        let now = serde_json::to_string_pretty(&scenarios()).unwrap() + "\n";
        if std::env::var("MJ_WRITE_GAME_SCENARIOS").is_ok() {
            std::fs::write(path, &now).unwrap();
        }
        let saved = std::fs::read_to_string(path)
            .unwrap_or_default()
            .replace("\r\n", "\n");
        assert_eq!(
            saved, now,
            "game-scenarios.json is stale: rerun with MJ_WRITE_GAME_SCENARIOS=1"
        );
    }

    /// 半荘：同じ種と同じ人の行動の列から同じ牌譜、牌譜の検査、局をまたいだ卓の状態が欠けずに続く、見えてよい情報だけ、終局まで
    #[test]
    fn hanchan_games_are_whole_and_checked() {
        let mut wests = 0;
        for seed in 0..20u64 {
            let human = (seed % 3) as u8;
            let c = Config {
                length: Length::Hanchan,
                ..cfg(seed, human)
            };
            let mut a = Session::new(c.clone()).unwrap();
            let mut pick = chooser(seed);
            let mut from = 0usize;
            let mut last: Option<(i64, i64)> = None;
            let mut acts_log = Vec::new();
            loop {
                let u = a.update(from, None).unwrap();
                check_visible(&u, human, seed);
                // 卓の状態は (局, イベント) が 1 つずつ続く。局が替わったら次の局の 0 から
                for st in u["states"].as_array().unwrap() {
                    let k = st["kyoku_idx"].as_i64().unwrap();
                    let e = st["event_idx"].as_i64().unwrap();
                    match last {
                        None => assert_eq!((k, e), (0, 0)),
                        Some((lk, le)) => assert!(
                            (k == lk && e == le + 1) || (k == lk + 1 && e == 0),
                            "seed {seed}: {lk}:{le} -> {k}:{e}"
                        ),
                    }
                    last = Some((k, e));
                }
                from += u["events"].as_array().unwrap().len();
                if a.is_over() {
                    break;
                }
                let p = a.pending();
                let mut v: Vec<(u8, String)> = p
                    .bots
                    .iter()
                    .map(|(x, _)| (*x, a.rulebot(*x).unwrap()))
                    .collect();
                if let Some(h) = &p.human {
                    let x = pick(h);
                    acts_log.push(x.clone());
                    v.push((human, x));
                }
                a.act(&v).unwrap();
            }
            let log = a.finished_log().unwrap();
            let events = mj_log::parse_jsonl(&log).unwrap();
            mj_log::validate_full(&events).unwrap();
            mj_log::replay::replay_strict(&events).unwrap();
            assert_eq!(events[0]["rules"]["table"]["length"], "hanchan");
            assert_eq!(events.last().unwrap()["type"], "game_end");
            let kyokus = events.iter().filter(|e| e["type"] == "kyoku_start").count();
            // 1 局で終わるのは飛び（点数が 0 未満）のときだけ
            let tobi = events.last().unwrap()["tobi"]
                .as_array()
                .unwrap()
                .iter()
                .any(|t| t == true);
            assert!(
                kyokus >= 2 || tobi,
                "seed {seed}: a hanchan ended after one kyoku without tobi"
            );
            wests += usize::from(
                events
                    .iter()
                    .any(|e| e["type"] == "kyoku_start" && e["bakaze"] == "W"),
            );
            // 同じ種・同じ人の行動 → 同じ牌譜
            let mut b = Session::new(c).unwrap();
            let mut it = acts_log.iter();
            play(&mut b, &mut |_| it.next().unwrap().clone());
            assert_eq!(b.finished_log().unwrap(), log);
            // 全部をつないだ席視点版は、全情報版を redact したもの
            assert_eq!(
                redact(&events, Viewer::Seat(human)).unwrap(),
                a.seat_events().unwrap()
            );
        }
        eprintln!("hanchan: {wests} of 20 went into the west round");
    }

    /// 半荘の対局では、1 局戦で学んだモデル（manifest のルールが 1 局戦）は使えない
    #[test]
    fn single_kyoku_models_do_not_fit_hanchan() {
        let m = json!({
            "format": "mj-onnx-policy/1",
            "rules": {"preset": "tenhou-sanma", "overrides": format!("[table]{}length = 'single'", char::from(10)), "length": "single"},
            "actions": {"count": 325, "names_sha256": crate::model::actions_sha256()},
            "observation": {"policy_dim": 441, "rule_feature_keys_sha256": crate::model::rule_feature_keys_sha256(), "max_events": 192},
            "inputs": [{"name": "policy"}],
            "reward": {"spec": "tenhou-sanma-7dan+"},
            "fixture": {"rows": 500, "seed": 1, "rows_file": "rows.json"},
        })
        .to_string();
        assert_eq!(
            crate::model::check_manifest_for(&m, Length::Single)["ok"],
            true
        );
        let h = crate::model::check_manifest_for(&m, Length::Hanchan);
        assert_eq!(h["ok"], false);
        assert!(h["problems"][0].as_str().unwrap().contains("table.length"));
        assert!(Length::parse("tonpuu").is_err());
    }

    /// 配信画面のテスト用の半荘の牌譜と注釈（web/apps/replay/public/fixtures/game-hanchan.{mjlog,annot}.jsonl）：
    /// 局面 hanchan_west と同じ種（0x1f）で、3 席とも RuleBot が打つ。注釈は判断ポイントごとの選んだ行動と選択肢（AI の表記）。
    /// 席 0 の名前は学習している席に見えるように「s3@u100」。MJ_WRITE_GAME_HANCHAN=1 で書き、ふだんは書いたものと同じかを確かめる
    #[test]
    fn hanchan_stream_fixture_is_current() {
        let mut c = cfg(0x1f, 1);
        c.length = Length::Hanchan;
        c.players = vec!["s3@u100".into(), "rulebot".into(), "rulebot".into()];
        c.game_id = "game-hanchan-0x1f".into();
        let mut s = Session::new(c).unwrap();
        let mut annot = Vec::new();
        while !s.is_over() {
            let k = s.game.kyokus().count() as i64 - 1;
            let e = s.game.current_kyoku().events().len() as i64 - 1;
            let mut acts = Vec::new();
            for d in s.game.decisions().to_vec() {
                let a = s.rulebot(d.seat).unwrap();
                annot.push(json!({"game_id": "game-hanchan-0x1f", "kyoku_idx": k, "event_idx": e, "seat": d.seat,
                    "decision": a, "choices": d.choices.iter().map(ToString::to_string).collect::<Vec<_>>(), "model": "rulebot"}));
                let a = if d.seat == s.human_seat() {
                    as_human(a, &s.pending().human.unwrap())
                } else {
                    a
                };
                acts.push((d.seat, a));
            }
            s.act(&acts).unwrap();
        }
        let log = s.finished_log().unwrap();
        let events = mj_log::parse_jsonl(&log).unwrap();
        mj_log::validate_full(&events).unwrap();
        mj_log::validate_annotations(&annot, &events).unwrap();
        assert!(
            events
                .iter()
                .any(|x| x["type"] == "kyoku_start" && x["bakaze"] == "W")
        );
        let annot_text = mj_log::to_jsonl(&annot);
        let dir = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../web/apps/replay/public/fixtures/"
        );
        if std::env::var("MJ_WRITE_GAME_HANCHAN").is_ok() {
            std::fs::write(format!("{dir}game-hanchan.mjlog.jsonl"), &log).unwrap();
            std::fs::write(format!("{dir}game-hanchan.annot.jsonl"), &annot_text).unwrap();
        }
        let read = |n: &str| {
            std::fs::read_to_string(format!("{dir}{n}"))
                .unwrap_or_default()
                .replace(char::from(13), "")
        };
        assert_eq!(
            read("game-hanchan.mjlog.jsonl"),
            log,
            "rerun with MJ_WRITE_GAME_HANCHAN=1"
        );
        assert_eq!(
            read("game-hanchan.annot.jsonl"),
            annot_text,
            "rerun with MJ_WRITE_GAME_HANCHAN=1"
        );
    }

    /// ③ の半荘のモデル（manifest のルールが天鳳三麻の半荘：上書きなし、または length = 'hanchan'）は半荘で選べ、1 局戦では選べない
    #[test]
    fn hanchan_models_fit_hanchan_only() {
        for overrides in [
            String::new(),
            format!("[table]{}length = 'hanchan'", char::from(10)),
        ] {
            let m = json!({
                "format": "mj-onnx-policy/1",
                "rules": {"preset": "tenhou-sanma", "overrides": overrides, "length": "hanchan"},
                "actions": {"count": 325, "names_sha256": crate::model::actions_sha256()},
                "observation": {"policy_dim": 441, "rule_feature_keys_sha256": crate::model::rule_feature_keys_sha256(), "max_events": 192},
                "inputs": [{"name": "policy"}, {"name": "opp_facts_ext"}],
                "reward": {"spec": "tenhou-sanma-7dan+"},
                "fixture": {"rows": 500, "seed": 1, "rows_file": "rows.json"},
            })
            .to_string();
            assert_eq!(
                crate::model::check_manifest_for(&m, Length::Hanchan)["ok"],
                true,
                "{overrides:?}"
            );
            assert_eq!(
                crate::model::check_manifest_for(&m, Length::Single)["ok"],
                false,
                "{overrides:?}"
            );
        }
    }
}
