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
        self.game.step(&out).map_err(|e| e.0)
    }

    /// 画面へ渡す差分（GAME_PROTOCOL §5 の `update`）：席視点版の牌譜の `from` 行目から後ろ、その行の卓の状態、
    /// 北抜き・暗槓・加槓の「ツモった牌を使ったか」、今の人の選択肢、対局が終わったか
    pub fn update(&self, from: usize) -> Result<Value, String> {
        let lines = self.seat_events()?;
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
        let p = self.pending();
        Ok(json!({
            "from": from,
            "events": new_lines,
            "states": new_states,
            "uses": new_uses,
            "choices": p.human,
            "waiting": p.bots.iter().map(|(s, _)| *s).collect::<Vec<_>>(),
            "over": self.game.is_over(),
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
        let before = s.update(0).unwrap();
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
            s.update(0).unwrap(),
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
                let u = s.update(from).unwrap();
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

    fn find(w: &Want, length: Length) -> Value {
        for seed in 1..20_000u64 {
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
                let u = a.update(from).unwrap();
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
        assert!(h["problems"][0].as_str().unwrap().contains("hanchan"));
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
