//! フィーバー三麻の対局（GAME_PROTOCOL §5.7、GAME_UI §10.1.9、段 A2）：`Session` で最後まで進み、牌譜の検査を通り、
//! 画面へ渡す卓の状態の欄（フィーバーの席・和了の積み・レーキ・残りの枚数）が牌譜の行と合い、早すぎる時に出ないこと

use mj_core::rules::presets;
use mj_wasm::game::{Config, Length, Preset, Session};
use serde_json::{Value, json};
use std::collections::BTreeMap;

fn cfg(seed: u64, human: u8, length: Length) -> Config {
    Config {
        seed,
        human_seat: human,
        salt: "00112233445566778899aabbccddeeff".into(),
        game_id: format!("fever-{seed}"),
        players: vec!["a".into(), "b".into(), "c".into()],
        engine_git: "test".into(),
        reward_preset: None,
        length,
        rules: Preset::Fever,
        time: None,
    }
}

/// 人の席の選び方：和了 → 抜き（ツモった牌から）→ 立直 → RuleBot。
/// 抜き（人の表記ではツモった牌かを書き分ける）・フィーバーの場面を多く通すために、テストの中で選ぶ
fn pick(s: &Session, seat: u8, ch: &[String], human: bool) -> String {
    let find = |p: &dyn Fn(&String) -> bool| ch.iter().find(|c| p(c)).cloned();
    let x = find(&|c| c == "tsumo" || c.starts_with("ron"))
        .or_else(|| find(&|c| c.starts_with("kita") && c.ends_with(":tsumogiri")))
        .or_else(|| find(&|c| c.starts_with("kita")))
        .or_else(|| find(&|c| c.starts_with("reach")));
    let bot = || s.rulebot(seat).unwrap();
    let a = x.unwrap_or_else(bot);
    assert!(ch.contains(&a), "{a} is not in {ch:?} (human: {human})");
    a
}

#[test]
fn fever_games_run_to_the_end_and_the_fields_follow_the_log() {
    let mut seen: BTreeMap<&str, usize> = BTreeMap::new();
    for seed in 0..40u64 {
        let human = (seed % 3) as u8;
        let mut s = Session::new(cfg(seed, human, Length::Single)).unwrap();
        let (mut states, mut lines): (Vec<Value>, Vec<Value>) = (vec![], vec![]);
        loop {
            // 途中で切って送る（send_plan のとおり）：欄は、その時までに送った行だけから決まる
            for step in s.send_plan(lines.len()).unwrap() {
                let u = s.update(lines.len(), Some(step.to)).unwrap();
                lines.extend(u["events"].as_array().unwrap().iter().cloned());
                states.extend(u["states"].as_array().unwrap().iter().cloned());
                if let Some(ch) = u["choices"].as_array() {
                    // 選べる手が 1 つだけの番は聞かれない（DECISION_POINTS §1。切れない抜きドラの手番は除く）
                    if ch.len() == 1 {
                        *seen.entry("one choice").or_default() += 1;
                        assert!(
                            ch[0].as_str().unwrap().starts_with("kita"),
                            "asked with one choice: {ch:?}"
                        );
                    }
                }
            }
            if s.is_over() {
                break;
            }
            let p = s.pending();
            let mut acts = vec![];
            if let Some(ch) = &p.human {
                let last = states.last().unwrap();
                assert!(
                    last["seats"][human as usize]["tsumogiri_only"] != true,
                    "a person was asked while another seat is in fever"
                );
                acts.push((human, pick(&s, human, ch, true)));
            }
            for (seat, ch) in &p.bots {
                acts.push((*seat, pick(&s, *seat, ch, false)));
            }
            s.act(&acts).unwrap();
        }
        let log = mj_log::parse_jsonl(&s.finished_log().unwrap()).unwrap();
        mj_log::validate_full(&log).unwrap();
        mj_log::replay::replay_strict(&log).unwrap_or_else(|e| panic!("seed {seed}: {e:?}"));
        assert_eq!(log[0]["format_version"], "0.9");
        assert_eq!(lines.len(), log.len());

        // 1 つずつ数え直して比べる。フィーバーの印は reach_accepted の行から
        let body: Vec<&Value> = log.iter().filter(|e| e["kyoku_idx"] == 0).collect();
        assert_eq!(states.len(), body.len());
        let seat = states.last().unwrap()["seats"]
            .as_array()
            .unwrap()
            .iter()
            .position(|x| x["fever"].is_object());
        let from = seat.map(|f| {
            body.iter()
                .position(|e| e["type"] == "reach_accepted" && e["actor"] == f)
                .unwrap()
        });
        let mut horas = 0;
        for (i, (e, v)) in body.iter().zip(&states).enumerate() {
            horas += usize::from(e["type"] == "hora");
            assert_eq!(v["horas_in_kyoku"].as_array().unwrap().len(), horas);
            let on = from.is_some_and(|f| i >= f);
            for x in v["seats"].as_array().unwrap() {
                let own = Some(x["seat"].as_u64().unwrap() as usize) == seat;
                assert_eq!(x["fever"].is_object(), on && own, "seed {seed} event {i}");
                assert_eq!(x["tsumogiri_only"] == true, on && !own);
                if on && own {
                    assert_eq!(x["fever"]["wins"], json!(horas));
                }
            }
            match e["type"].as_str().unwrap() {
                "hora" => {
                    let now = v["result"]["horas"].as_array().unwrap();
                    assert_eq!(now.last().unwrap()["points"], e["points"]);
                    // 続いた和了は次の動きで結果から消える：残るのは、並んだ hora の行（ダブロン）の分だけ
                    let row = body[..=i]
                        .iter()
                        .rev()
                        .take_while(|x| x["type"] == "hora")
                        .count();
                    assert_eq!(now.len(), row, "seed {seed} event {i}");
                    // アリスをめくった和了には、ヒットの合計・1 枚ごとの結果・判定の種類が必ずある（画面が「ヒット —」にならない）
                    if let Some(f) = e["alice_flipped"].as_array() {
                        let steps = e["alice_steps"].as_array().unwrap();
                        assert_eq!(steps.len(), f.len());
                        let sum: u64 = steps.iter().map(|x| x["hits"].as_u64().unwrap()).sum();
                        assert_eq!(e["alice_hits"], json!(sum));
                        assert!(e["alice_mode"].is_string());
                        *seen.entry("alice").or_default() += 1;
                    }
                }
                "kyoku_end" => assert_eq!(v["rake"], e["rake"]),
                "ryukyoku" => {
                    assert_eq!(v["live_remaining"], 0, "seed {seed}: {e}");
                    *seen.entry("draw").or_default() += 1;
                }
                _ => assert!(v["result"].is_null(), "seed {seed} event {i}: {v}"),
            }
        }
        if let Some(x) = seat {
            *seen.entry("fever").or_default() += 1;
            *seen.entry("fever wins").or_default() += horas;
            if states.last().unwrap()["seats"][x]["fever"]["double"] == true {
                *seen.entry("double").or_default() += 1;
            }
        }
        if horas > 0 {
            *seen.entry("won").or_default() += 1;
        }
        let nuki = body.iter().filter(|e| e["type"] == "kita").count();
        *seen.entry("nuki").or_default() += nuki;
    }
    println!("{seen:?}");
    for k in ["fever", "fever wins", "draw", "won", "nuki", "alice"] {
        assert!(seen.get(k).copied().unwrap_or(0) > 0, "no {k}: {seen:?}");
    }
}

/// 席視点版に、隠す欄が漏れない（段 A3、LOG_FORMAT §5）：画面に届いた行を全情報版と 1 行ずつ比べ、違うのは表にある欄だけで、
/// 違う所は伏せてある（`?`・null・欄なし）こと。卓の状態では、ほかの席の手牌は和了か流局で見せるまで伏せたままで、
/// 和了の後も局が続く間（フィーバー）のツモは隠れたまま。立直の行には、フィーバーの発動を知らせる欄がないこと
#[test]
fn a_seat_gets_only_what_it_may_see_in_fever_games() {
    let mut seen: BTreeMap<&str, usize> = BTreeMap::new();
    for n in 0..90u64 {
        let (seed, human) = (n / 3, (n % 3) as u8);
        let me = usize::from(human);
        let mut s = Session::new(cfg(seed, human, Length::Single)).unwrap();
        let (mut states, mut lines): (Vec<Value>, Vec<Value>) = (vec![], vec![]);
        loop {
            for step in s.send_plan(lines.len()).unwrap() {
                let u = s.update(lines.len(), Some(step.to)).unwrap();
                lines.extend(u["events"].as_array().unwrap().iter().cloned());
                states.extend(u["states"].as_array().unwrap().iter().cloned());
            }
            if s.is_over() {
                break;
            }
            let p = s.pending();
            let mut acts: Vec<(u8, String)> = vec![];
            if let Some(ch) = &p.human {
                acts.push((human, pick(&s, human, ch, true)));
            }
            for (seat, ch) in &p.bots {
                acts.push((*seat, pick(&s, *seat, ch, false)));
            }
            s.act(&acts).unwrap();
        }
        let full = mj_log::parse_jsonl(&s.finished_log().unwrap()).unwrap();
        assert_eq!(lines.len(), full.len());
        for (got, all) in lines.iter().zip(&full) {
            let ty = all["type"].as_str().unwrap();
            let (g, f) = (got.as_object().unwrap(), all.as_object().unwrap());
            assert!(
                g.keys().all(|k| f.contains_key(k)),
                "a field only the seat view has: {got}"
            );
            // 隠すはずの所は、必ず隠れている（そのまま届けば、下の比べでは「同じ」になってしまう）
            match ty {
                "game_start" => {
                    assert_eq!(g["visibility"], format!("seat:{me}"));
                    assert!(g["seed"].get("game_seed").is_none());
                }
                "kyoku_start" => {
                    assert!(!g.contains_key("wall") && !g.contains_key("wall_salt"));
                    for (x, h) in g["tehais"].as_array().unwrap().iter().enumerate() {
                        assert!(x == me || h.as_array().unwrap().iter().all(|t| t == "?"));
                    }
                }
                "tsumo" => assert_eq!(g["pai"] == "?", all["actor"] != me),
                _ => {}
            }
            for (k, v) in f {
                if g.get(k) == Some(v) {
                    continue;
                }
                let at = format!("seed {seed} seat {me}: {ty}.{k}");
                match (ty, k.as_str()) {
                    ("game_start", "visibility") => assert_eq!(g[k], format!("seat:{me}"), "{at}"),
                    ("game_start", "seed") => {
                        assert!(g[k].get("game_seed").is_none(), "{at}");
                    }
                    ("kyoku_start", "wall" | "wall_salt") => assert!(!g.contains_key(k), "{at}"),
                    ("kyoku_start", "tehais") => {
                        for (x, h) in g[k].as_array().unwrap().iter().enumerate() {
                            let h = h.as_array().unwrap();
                            assert!(
                                if x == me {
                                    *h == *v[x].as_array().unwrap()
                                } else {
                                    h.iter().all(|t| t == "?")
                                },
                                "{at}"
                            );
                        }
                    }
                    ("tsumo", "pai") => {
                        assert!(all["actor"] != me && g[k] == "?", "{at}");
                        *seen.entry("hidden draw").or_default() += 1;
                    }
                    ("ankan", "consumed") => {
                        assert!(
                            all["actor"] != me && g[k].as_array().unwrap().iter().all(|t| t == "?"),
                            "{at}"
                        );
                    }
                    ("ryukyoku", "hands") => {
                        for (x, h) in g[k].as_array().unwrap().iter().enumerate() {
                            assert!(*h == v[x] || (x != me && h.is_null()), "{at}");
                        }
                    }
                    _ => panic!("{at} is not the same in the seat view: {got}"),
                }
            }
            // 立直の行に隠した欄があれば、上の比べで落ちる：フィーバーになる宣言かの印は公開の情報で、どの席にも同じに届く（オーナー 2026-12-16）
            if ty == "reach" {
                assert_eq!(got, all);
                *seen.entry("reach").or_default() += 1;
            }
        }
        // 卓の状態：見せた手（和了の hora.hand・流局の hands）より多くは見えない
        let mut shown: Vec<Option<Value>> = vec![None; 3];
        for (i, (e, v)) in lines
            .iter()
            .filter(|e| e["kyoku_idx"] == 0)
            .zip(&states)
            .enumerate()
        {
            match e["type"].as_str().unwrap() {
                "hora" => {
                    shown[e["actor"].as_u64().unwrap() as usize] = Some(e["hand"]["tehai"].clone())
                }
                "ryukyoku" => {
                    for (x, h) in e["hands"].as_array().unwrap().iter().enumerate() {
                        if !h.is_null() {
                            shown[x] = Some(h.clone());
                        }
                    }
                }
                _ => {}
            }
            for (x, seat) in v["seats"]
                .as_array()
                .unwrap()
                .iter()
                .enumerate()
                .filter(|(x, _)| *x != me)
            {
                let mut left: Vec<Value> = shown[x]
                    .as_ref()
                    .map_or(vec![], |h| h.as_array().unwrap().clone());
                for t in seat["hand"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|t| *t != "?")
                {
                    let at = left.iter().position(|y| y == t);
                    assert!(
                        at.is_some(),
                        "seed {seed} seat {me} event {i}: {t} of seat {x} is open"
                    );
                    left.remove(at.unwrap());
                }
                assert!(
                    seat["drawn"].is_null() || seat["drawn"] == "?",
                    "seed {seed} seat {me} event {i}: the draw of seat {x}"
                );
                if shown[x].is_some() && e["type"] == "tsumo" && e["actor"] == x {
                    assert_eq!(seat["drawn"], "?");
                    *seen.entry("hidden draw after a win").or_default() += 1;
                }
            }
        }
    }
    println!("{seen:?}");
    for k in ["hidden draw", "hidden draw after a win", "reach"] {
        assert!(seen.get(k).copied().unwrap_or(0) > 0, "no {k}: {seen:?}");
    }
}

/// 「フィーバーリーチ」の候補の印 `fever_reaches`（GAME_PROTOCOL §5.7）：フィーバーのルールで、その席に選択肢がある `update` にだけ付く。
/// 中身は自分の候補だけで、ほかの席には、印も、だれかに印のある候補があることも届かない。宣言すると、同じ印が `reach` の行で全部の席に届く
#[test]
fn the_marks_of_the_candidates_go_only_to_the_seat_that_chooses() {
    let mut seen: BTreeMap<&str, usize> = BTreeMap::new();
    for seed in (0..12u64).chain([175]) {
        let seats = [0u8, 1, 2];
        let mut s = Session::with_humans(cfg(seed, 0, Length::Single), &seats).unwrap();
        let mut from = 0;
        // 選んだ立直の（席、候補の印）。次の `reach` の行と比べる
        let mut declared: Option<(u8, Option<Value>)> = None;
        loop {
            let p = s.pending_all();
            let plan = s.send_plan_table(from);
            let end = plan.last().map_or(from, |x| x.to);
            let mut asked: BTreeMap<u8, Value> = BTreeMap::new();
            for seat in seats {
                let mut at = from;
                for step in &plan {
                    let u = s.update_of(seat, at, Some(step.to)).unwrap();
                    at = step.to;
                    let marks = u.get("fever_reaches");
                    assert_eq!(marks.is_some(), u["choices"].is_array(), "seed {seed}");
                    for e in u["events"].as_array().unwrap() {
                        if e["type"] == "reach" {
                            let (who, mark) = declared.as_ref().unwrap();
                            assert_eq!(e["actor"], json!(who), "seed {seed}");
                            assert_eq!(e.get("fever"), mark.as_ref(), "seed {seed} seat {seat}");
                            *seen.entry("lines").or_default() += 1;
                        }
                    }
                    let Some(m) = marks else {
                        // 印のことは、選択肢のない席の update のどこにも出ない
                        assert!(!u.to_string().contains("fever_reaches"));
                        continue;
                    };
                    let own = &p.humans.iter().find(|x| x.0 == seat).unwrap().1;
                    for (k, v) in m.as_object().unwrap() {
                        assert!(k.starts_with("reach:") && own.contains(k), "{k} of {own:?}");
                        assert!(v["double"].is_boolean() && v.as_object().unwrap().len() == 1);
                        *seen.entry("marks").or_default() += 1;
                    }
                    if own.iter().any(|c| c.starts_with("reach:"))
                        && m.as_object().unwrap().is_empty()
                    {
                        *seen.entry("only plain").or_default() += 1;
                    }
                    asked.insert(seat, m.clone());
                }
            }
            from = end;
            if s.is_over() {
                break;
            }
            let acts: Vec<(u8, String)> = p
                .humans
                .iter()
                .map(|(seat, ch)| (*seat, pick(&s, *seat, ch, true)))
                .collect();
            declared = acts
                .iter()
                .find(|a| a.1.starts_with("reach:"))
                .map(|(seat, a)| (*seat, asked[seat].get(a).cloned()));
            if declared.as_ref().is_some_and(|d| d.1.is_some()) {
                *seen.entry("declared").or_default() += 1;
            }
            s.act(&acts).unwrap();
        }
    }
    println!("{seen:?}");
    for k in ["marks", "only plain", "declared", "lines"] {
        assert!(seen.get(k).copied().unwrap_or(0) > 0, "no {k}: {seen:?}");
    }
}

/// 残りの枚数は、どの判断の時もエンジンの値と同じ
#[test]
fn the_tiles_left_are_the_engines() {
    use mj_core::game::{Game, WallSource};
    let bot = mj_bots::RuleBot::new(&presets::fever_sanma());
    let mut kans = 0;
    for seed in 0..15u64 {
        let mut s = Session::new(cfg(seed, 0, Length::Single)).unwrap();
        let mut g = Game::new(presets::fever_sanma(), WallSource::Seed(seed));
        while !g.is_over() {
            let u = s.update(0, None).unwrap();
            let left = u["states"].as_array().unwrap().last().unwrap()["live_remaining"].clone();
            assert_eq!(
                left,
                json!(g.current_kyoku().live_remaining()),
                "seed {seed}"
            );
            // 槓を選べるなら槓、抜けるなら抜く。ほかは RuleBot
            let acts: Vec<_> = g
                .decisions()
                .iter()
                .map(|d| {
                    let want = |p: &str| {
                        d.choices
                            .iter()
                            .find(|c| c.to_string().starts_with(p))
                            .copied()
                    };
                    let a = want("ankan")
                        .or_else(|| want("kakan"))
                        .or_else(|| want("daiminkan"))
                        .or_else(|| want("kita"))
                        .unwrap_or_else(|| bot.choose(g.current_kyoku(), d));
                    (d.seat, a)
                })
                .collect();
            kans += acts
                .iter()
                .filter(|a| a.1.to_string().contains("kan"))
                .count();
            let human: Option<Vec<String>> = s.pending().human;
            let named: Vec<(u8, String)> = acts
                .iter()
                .map(|(x, a)| {
                    let t = a.to_string();
                    let drawn = format!("{t}:tsumogiri");
                    let h = *x == 0
                        && t.starts_with("kita")
                        && human.as_ref().unwrap().contains(&drawn);
                    (*x, if h { drawn } else { t })
                })
                .collect();
            g.step(&acts).unwrap();
            s.act(&named).unwrap();
        }
    }
    assert!(kans > 2, "{kans} kans");
}

#[test]
fn fever_is_one_kyoku_only_and_tenhou_tables_get_no_fever_fields() {
    assert!(Session::new(cfg(1, 0, Length::Hanchan)).is_err());
    let mut c = cfg(1, 0, Length::Single);
    c.rules = Preset::Tenhou;
    let u = Session::new(c).unwrap().update(0, None).unwrap();
    let v = &u["states"][0];
    assert!(v.get("horas_in_kyoku").is_none() && v["seats"][0].get("fever").is_none());
    assert!(v["seats"][0].get("fever_reach").is_none() && u.get("fever_reaches").is_none());
    // 設定の JSON：省けば天鳳三麻、知らない名前は断る
    let base = json!({"seed": "0x1", "human_seat": 0, "salt": "00112233445566778899aabbccddeeff", "game_id": "g", "players": ["a", "b", "c"]});
    assert_eq!(
        Config::from_json(&base.to_string()).unwrap().rules,
        Preset::Tenhou
    );
    let mut f = base.clone();
    f["rules"] = json!("fever-sanma");
    let s = Session::new(Config::from_json(&f.to_string()).unwrap()).unwrap();
    // 持ち時間はルールのまま（1 手 3.0 ＋ 予備 20.0、D-168）
    let t = s.time().unwrap();
    assert_eq!((t.per_action.0, t.reserve.0), (30, 200));
    f["rules"] = json!("mahjong");
    assert!(Config::from_json(&f.to_string()).is_err());
}

/// 立直の宣言牌へのロン：和了した席（ダブロンなら初めの 1 人）と、その立直がフィーバーリーチだったか（宣言の行の印）
fn declared_ron(full: &[Value]) -> Option<(u8, bool)> {
    let at = full.windows(3).position(|w| {
        w[0]["type"] == "reach" && w[1]["type"] == "dahai" && w[2]["type"] == "hora"
    })?;
    Some((
        full[at + 2]["actor"].as_u64().unwrap() as u8,
        full[at]["fever"].is_object(),
    ))
}

/// 画面のテスト（web/apps/replay/tests/game-fever-play.spec.ts）の対局：種・人の席・人の行動。相手は RuleBot。
/// 作り直すとき：`MJ_WRITE_SCENARIOS=1 cargo test -p mj-wasm --test fever_session scenarios`。ふだんは、今のエンジンで同じ局になるかだけを見る
#[test]
fn the_scenarios_of_the_screen_test_still_play_out() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../web/apps/replay/tests/game-fever-scenarios.json"
    );
    let play = |seed: u64, human: u8, given: Option<&[String]>| {
        let mut s = Session::new(cfg(seed, human, Length::Single)).unwrap();
        let mut actions: Vec<String> = vec![];
        let mut asked: Vec<Vec<String>> = vec![];
        while !s.is_over() {
            let p = s.pending();
            let mut acts = vec![];
            if let Some(ch) = &p.human {
                asked.push(ch.clone());
                let a = match given {
                    Some(g) => g[actions.len()].clone(),
                    None => pick(&s, human, ch, true),
                };
                actions.push(a.clone());
                acts.push((human, a));
            }
            for (seat, _) in &p.bots {
                acts.push((*seat, s.rulebot(*seat).unwrap()));
            }
            s.act(&acts).unwrap();
        }
        let u = s.update(0, None).unwrap();
        let last = u["states"].as_array().unwrap().last().unwrap().clone();
        let fever = last["seats"]
            .as_array()
            .unwrap()
            .iter()
            .find(|x| x["fever"].is_object())
            .map(|x| {
                (
                    x["seat"].as_u64().unwrap() as u8,
                    x["fever"]["wins"].as_u64().unwrap(),
                )
            });
        let horas = last["horas_in_kyoku"].as_array().unwrap().clone();
        let nuki = actions.iter().filter(|a| a.starts_with("kita")).count();
        let log = s.finished_log().unwrap();
        let full = mj_log::parse_jsonl(&log).unwrap();
        // 並んだ hora の行：2 人の同時のロン
        let kinds: Vec<Value> = log
            .lines()
            .map(|l| serde_json::from_str::<Value>(l).unwrap()["type"].clone())
            .collect();
        let double = kinds.windows(2).any(|w| w[0] == "hora" && w[1] == "hora");
        let d = declared_ron(&full);
        (actions, fever, horas, nuki, d, double, full, asked)
    };
    type Got = (
        Vec<String>,
        Option<(u8, u64)>,
        Vec<Value>,
        usize,
        Option<(u8, bool)>,
        bool,
        Vec<Value>,
        Vec<Vec<String>>,
    );
    type Want = fn(u8, &Got) -> bool;
    let wants: [(&str, Want); 10] = [
        // 人がフィーバーで 2 回以上和了し、抜きもある
        ("own_fever", |h, g| {
            g.1.is_some_and(|f| f.0 == h && f.1 >= 2) && g.3 >= 2
        }),
        // ほかの席がフィーバー：人はツモ切りだけ
        ("other_fever", |h, g| {
            g.1.is_some_and(|f| f.0 != h && f.1 >= 1)
        }),
        // フィーバーでない立直の和了（アリスを 2 枚以上めくり、ヒットもある：1 枚ずつ見せる所とヒットの字を確かめるため）。
        // 人の立直の後の自動の和了（ロン・ツモを選ばない。立直の後の和了は強制：riichi.auto_win_after_riichi、オーナー 2026-12-18）。
        // アリスは立直の和了だけなので、人がロンのボタンを押す確かめは declared_ron に移した
        ("plain_win", |h, g| {
            g.1.is_none()
                && g.4.is_none_or(|(_, fever)| !fever)
                && g.2.len() == 1
                && g.2[0]["actor"] == h
                && !g.0.iter().any(|a| a == "ron" || a == "tsumo")
                && g.2[0]["alice_flipped"]
                    .as_array()
                    .is_some_and(|a| a.len() >= 2)
                && g.2[0]["alice_hits"].as_u64().is_some_and(|n| n >= 1)
        }),
        // フィーバーになる立直の宣言牌に、人がロンした（Q-A27 の B：立直もフィーバーも成り立たず、局はそこで終わる）。
        // 人は立直していない（最後の行動が、人が選んだロン）：フィーバーの卓でロンのボタンを押す所はこの局
        ("declared_ron", |h, g| {
            g.4.is_some_and(|(who, fever)| who == h && fever)
                && g.0.last().is_some_and(|a| a == "ron")
        }),
        // 人が、2 人に同時にロンされる（窓が 1 人ずつ 2 回出る）
        ("double_ron", |h, g| {
            g.5 && g.2.len() == 2 && g.2.iter().all(|x| x["target"] == h)
        }),
        // 人がフィーバーでない立直をして、その後に引いた抜ける牌をエンジンが聞かずに抜く（抜きドラの牌を切れない卓。
        // 人の行動に、立直の後の抜きはない）。その抜きは昇格の印 kita.fever のない抜き
        ("riichi_kita", |h, g| {
            let r = g.6.iter().position(|e| {
                e["type"] == "reach_accepted" && e["actor"] == h && !e["fever"].is_object()
            });
            let after =
                g.0.iter()
                    .position(|a| a.starts_with("reach"))
                    .unwrap_or(g.0.len());
            r.is_some_and(|r| {
                g.6[r..]
                    .iter()
                    .any(|e| e["type"] == "kita" && e["actor"] == h && !e["fever"].is_object())
            }) && !g.0[after..].iter().any(|a| a.starts_with("kita"))
        }),
        // 人がフィーバーでない立直をして、その後に暗槓できる牌を引く（選択肢は暗槓とツモ切りだけ）。
        // 台本の行動は RuleBot の暗槓。画面のテストはその判断でツモ牌を押して、ツモ切りが送られるのを見る（そこで止める）
        ("riichi_ankan", |h, g| {
            let after = g.0.iter().position(|a| a.starts_with("reach"));
            g.1.is_none_or(|f| f.0 != h)
                && after.is_some_and(|r| {
                    (r + 1..g.7.len()).any(|k| g.7[k].iter().any(|c| c.starts_with("ankan")))
                })
        }),
        // 立直の後の抜きでフィーバーに入る（kita.fever、次の行がロンでない）：掛け声「抜き」→「フィーバーリーチ」の順（牌譜 0.9）
        ("kita_fever", |_, g| {
            g.6.windows(2).any(|w| {
                w[0]["type"] == "kita" && w[0]["fever"].is_object() && w[1]["type"] != "hora"
            })
        }),
        // ほかの席（手を伏せている席）の局が続くツモ和了の後に、その席がツモ切りする：手が表になり、その牌に赤い枠（牌譜 0.9）
        ("open_hand", |h, g| {
            g.6.iter().enumerate().any(|(i, e)| {
                e["type"] == "hora"
                    && e["continues"] == true
                    && e["actor"] == e["target"]
                    && e["actor"] != h
                    && g.6[i + 1..]
                        .iter()
                        .find(|x| x["actor"] == e["actor"] && x["type"] != "dora")
                        .is_some_and(|x| x["type"] == "dahai")
            })
        }),
        // 昇格の印の付いた抜きがロンされる（フィーバーに入らない。掛け声の印 fever_reach は残る：LOG_FORMAT §4.7）。
        // 抜きの直後のロンは稀なので、この場面だけ種を多く探す
        ("kita_ron", |_, g| {
            g.6.windows(2).any(|w| {
                w[0]["type"] == "kita"
                    && w[0]["fever"].is_object()
                    && w[1]["type"] == "hora"
                    && w[1]["target"] == w[0]["actor"]
            })
        }),
    ];
    if std::env::var("MJ_WRITE_SCENARIOS").is_ok() {
        let out: Vec<Value> = wants
            .iter()
            .map(|(name, want)| {
                let seeds = if *name == "kita_ron" { 30000u64 } else { 3000 };
                let (seed, human, g) = (0..seeds)
                    .flat_map(|x| [0u8, 1, 2].map(|h| (x, h)))
                    .map(|(x, h)| (x, h, play(x, h, None)))
                    .find(|(_, h, g)| want(*h, g))
                    .unwrap_or_else(|| panic!("no seed for {name}"));
                json!({"name": name, "seed": format!("0x{seed:x}"), "seat": human, "actions": g.0})
            })
            .collect();
        std::fs::write(path, serde_json::to_string_pretty(&out).unwrap() + "\n").unwrap();
    }
    let list: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(list.len(), wants.len());
    for (x, (name, want)) in list.iter().zip(&wants) {
        assert_eq!(x["name"], *name);
        let seed = u64::from_str_radix(&x["seed"].as_str().unwrap()[2..], 16).unwrap();
        let seat = x["seat"].as_u64().unwrap() as u8;
        let actions: Vec<String> = serde_json::from_value(x["actions"].clone()).unwrap();
        let g = play(seed, seat, Some(&actions));
        assert_eq!(g.0, actions);
        assert!(want(seat, &g), "{name}");
    }
}

/// 和了の後は必ず切る（和了のたびの結果の窓。GAME_PROTOCOL §5.8）：同時のロンも 1 人ずつ。1 人の対局と人が複数の対局で同じ。
/// 1 人の対局の天鳳三麻では切らない（送り方は今までのまま）。人の席が複数の卓は、天鳳三麻でも和了と流局の後で切る（友人戦の F2、GAME_PROTOCOL §5.9）
#[test]
fn every_win_of_a_fever_game_ends_its_update() {
    use mj_wasm::game::Wait;
    let (mut going_on, mut at_the_end, mut together) = (0, 0, 0);
    // 218・315（RuleBot どうし）：最後が 2 人の同時のロン
    let fever = (0..24).chain([218, 315]).map(|x| (Preset::Fever, x));
    for (preset, seed) in fever.chain((0..6).map(|x| (Preset::Tenhou, x))) {
        for seats in [&[0][..], &[0, 1, 2]] {
            let mut c = cfg(seed, 0, Length::Single);
            c.rules = preset;
            let mut s = Session::with_humans(c, seats).unwrap();
            let mut from = 0;
            loop {
                let lines = s.seat_events_of(0).unwrap();
                let kind = |i: usize| lines.get(i).and_then(|e| e["type"].as_str());
                let steps = if seats.len() == 1 {
                    s.send_plan(from).unwrap()
                } else {
                    s.send_plan_table(from)
                };
                let table = seats.len() > 1;
                // 窓を出す行：卓はどのルールでも和了と流局、1 人の対局はフィーバーのルールの和了だけ
                let cut = |k: Option<&str>| {
                    if table {
                        matches!(k, Some("hora" | "ryukyoku"))
                    } else {
                        preset == Preset::Fever && k == Some("hora")
                    }
                };
                for st in steps {
                    // 途中に、窓を出す行が入っていない
                    for i in from..st.to - 1 {
                        assert!(!cut(kind(i)), "seed {seed} line {i}");
                    }
                    assert_eq!(
                        st.wait == Some(Wait::Win),
                        cut(kind(st.to - 1)),
                        "seed {seed}"
                    );
                    let win = preset == Preset::Fever && kind(st.to - 1) == Some("hora");
                    if win {
                        let more = lines[st.to - 1]["continues"] == true;
                        *(if more { &mut going_on } else { &mut at_the_end }) += 1;
                        // 窓の間に見える中身に、後ろの行があることも、選択肢も出ない
                        let u = s.update_of(0, from, Some(st.to)).unwrap();
                        assert!(u["choices"].is_null() && u["over"] == false);
                        let horas = |u: &Value| {
                            let last = u["states"].as_array().unwrap().last().unwrap();
                            last["result"]["horas"].as_array().unwrap().len()
                        };
                        if kind(st.to) == Some("hora") {
                            // 同時のロンの 1 人目：2 人目のことは、行にも卓の状態にもない
                            together += 1;
                            assert_eq!(horas(&u), 1, "seed {seed}");
                            let next = s.update_of(0, st.to, Some(st.to + 1)).unwrap();
                            assert_eq!(horas(&next), 2, "seed {seed}");
                        }
                    }
                    from = st.to;
                }
                if s.is_over() {
                    break;
                }
                let p = s.pending_all();
                let acts: Vec<(u8, String)> = p
                    .humans
                    .iter()
                    .map(|(x, ch)| {
                        let bot = s.rulebot(*x).unwrap();
                        let drawn = format!("{bot}:tsumogiri");
                        let a = if seed < 200 {
                            pick(&s, *x, ch, true)
                        } else if bot.starts_with("kita") && ch.contains(&drawn) {
                            drawn
                        } else {
                            bot
                        };
                        (*x, a)
                    })
                    .chain(p.bots.iter().map(|(x, _)| (*x, s.rulebot(*x).unwrap())))
                    .collect();
                s.act(&acts).unwrap();
            }
        }
    }
    assert!(
        going_on > 10 && at_the_end > 30 && together == 4,
        "{going_on} {at_the_end} {together}"
    );
}
