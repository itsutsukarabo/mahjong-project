//! 半荘の層（D-142）：RiichiEnv の三麻の半荘（`3p-red-half`）と mj-core を同じ牌山で並べて、局をまたいで進める。
//!
//! 1. 局ごとに RiichiEnv の牌山・配牌を受け取り、mj-core の局を**こちらの卓の状態**（場・局・本場・供託・親・持ち点、
//!    `mj_core::game::progress` で進めたもの）で始める。局の始まりの状態を RiichiEnv の `start_kyoku` と比べる
//! 2. 局の中は1局戦と同じ比べ方（[`crate::game::lockstep`]：判断ポイントの席・選択肢、流れ、カンドラ、局の終わりの持ち点）
//! 3. 局の終わりに、終局かどうか（西入・40,000 点・飛び・和了止め・聴牌止め）が両方で同じかを比べる
//! 4. 終局なら、供託の精算後の持ち点と順位を比べる
//!
//! 牌山の写し方の R・K（嶺上ツモの回数とカンドラの枚数）は局ごとに違う。RiichiEnv の半荘は途中からやり直せないので、
//! 合わない局があればその局の R・K を直して半荘を最初からやり直す（ボットは同じ手を選ぶので同じ局に戻る）

use crate::game::{
    GameOutcome, doras, flow_no_dora, lockstep, our_flow, our_wall, rinshan_and_kan_dora,
    start_info, their_flow,
};
use crate::harness::Harness;
use mj_core::game::{TableState, progress, settle};
use mj_core::kyoku::{Kyoku, KyokuSetup};
use mj_core::rules::Rules;
use serde_json::{Value, json};
use std::sync::Arc;

/// RiichiEnv の半荘の形（三麻 `3p-red-half`、`--rule tenhou-yonma` は `4p-red-half`）
pub fn mode() -> &'static str {
    if crate::yonma() {
        "4p-red-half"
    } else {
        "3p-red-half"
    }
}

/// 半荘の結果（比べた局の数と、終わり方の記録）
#[derive(Debug, Default, Clone, serde::Serialize)]
pub struct HanchanOutcome {
    pub game: GameOutcome,
    pub kyokus: u32,
    /// 西場に入った
    pub west: bool,
    /// 誰かの持ち点が 0 点未満で終わった
    pub tobi: bool,
    /// 規定の最後の局（南3局）か延長戦の局で、親が連荘して終わった（和了止め・聴牌止め）
    pub oorasu_stop: bool,
    /// 終わった局（"E1" など）と本場
    pub last_kyoku: String,
    /// やり直した回数（R・K を直すたび）
    pub tries: u32,
}

fn wind_index(w: &str) -> Option<u8> {
    match w {
        "E" => Some(0),
        "S" => Some(1),
        "W" => Some(2),
        "N" => Some(3),
        _ => None,
    }
}

fn scores_of(v: &Value) -> Vec<i32> {
    v.as_array()
        .map(|a| a.iter().map(|x| x.as_i64().unwrap_or(0) as i32).collect())
        .unwrap_or_default()
}

/// 牌山の写し方を直す局：（局の番号, 本当の R・K）
type Retry = Option<(usize, (usize, usize))>;

/// 1回の半荘。R・K の合わない局があれば、その局の番号と本当の R・K を返す
fn run(
    h: &mut Harness,
    rules: &Rules,
    seed: u64,
    gid: &str,
    rk: &[(usize, usize)],
    make: crate::game::MakePlayer,
) -> (HanchanOutcome, Retry) {
    let mut player = make();
    let mut res = HanchanOutcome::default();
    let mut st = h.ask(json!({"op": "game_new", "game": gid, "seed": seed, "mode": mode(), "rule": crate::rule_name()}));
    if let Some(e) = st.get("error") {
        panic!("harness error: {e}");
    }
    let mut table = TableState::start(rules);
    let mut chips = vec![0; usize::from(rules.table.num_players)];
    let mut events: Vec<Value> = st["events"].as_array().cloned().unwrap_or_default();
    let mut retry = None;
    let out = &mut res.game;
    for i in 0usize.. {
        assert!(i < 64, "too many kyoku");
        res.kyokus = i as u32 + 1;
        res.west |= table.bakaze == 2;
        res.last_kyoku = format!(
            "{}{}-{}",
            ["E", "S", "W", "N"][usize::from(table.bakaze)],
            table.kyoku_num + 1,
            table.honba
        );
        // 局の始まりの状態
        let start = events
            .iter()
            .find(|e| e["type"] == "start_kyoku")
            .cloned()
            .unwrap_or(Value::Null);
        let theirs = json!({
            "bakaze": start["bakaze"].as_str().and_then(wind_index),
            "kyoku": start["kyoku"].as_u64().map(|x| x.saturating_sub(1)),
            "honba": start["honba"], "kyotaku": start["kyotaku"], "oya": start["oya"],
            "scores": start["scores"],
        });
        let ours = json!({
            "bakaze": table.bakaze, "kyoku": table.kyoku_num, "honba": table.honba,
            "kyotaku": table.kyotaku, "oya": table.oya, "scores": table.scores,
        });
        if theirs != ours {
            out.mismatch =
                Some(json!({"item": "kyoku_start", "kyoku": i, "ours": ours, "riichienv": theirs}));
            break;
        }
        let guess = rk.get(i).copied().unwrap_or((0, 0));
        let (wall, hands, oya) = start_info(&st);
        let setup = KyokuSetup::new(
            table.bakaze,
            table.kyoku_num,
            table.honba,
            table.kyotaku,
            oya,
            table.scores.clone(),
            our_wall(&wall, hands, guess.0, guess.1),
        );
        let mut k = Kyoku::new(Arc::new(rules.clone()), setup);
        let mut state = st;
        lockstep(
            h,
            rules,
            gid,
            guess,
            &mut k,
            &mut state,
            &mut events,
            player.as_mut(),
            out,
        );
        // 牌山の写し方が違うと嶺上ツモで食い違って止まるので、食い違いより先に R・K を見る（1局戦と同じ）
        let actual = rinshan_and_kan_dora(&their_flow(&events));
        if actual != guess {
            out.mismatch = None;
            retry = Some((i, actual));
            break;
        }
        if out.mismatch.is_some() {
            break;
        }
        // 局の中の流れ・カンドラ・局の終わりの持ち点
        let (a, b) = (
            flow_no_dora(&our_flow(k.events())),
            flow_no_dora(&their_flow(&events)),
        );
        if doras(&our_flow(k.events())) != doras(&their_flow(&events)) {
            out.mismatch = Some(json!({"item": "kan_dora", "kyoku": i,
                "ours": doras(&our_flow(k.events())), "riichienv": doras(&their_flow(&events))}));
            break;
        }
        if a != b {
            let j = a
                .iter()
                .zip(&b)
                .position(|(x, y)| x != y)
                .unwrap_or(a.len().min(b.len()));
            out.mismatch = Some(
                json!({"item": "flow", "kyoku": i, "at": j, "ours": a.get(j), "riichienv": b.get(j)}),
            );
            break;
        }
        let o = k.outcome().expect("kyoku done").clone();
        for (c, d) in chips.iter_mut().zip(&o.chip_deltas) {
            *c += d;
        }
        let their_done = state["done"].as_bool().unwrap_or(false);
        // 終局の局は、RiichiEnv の持ち点が供託の精算後になりうるので、局の終わりの持ち点は終局の比べで見る
        if !their_done && k.scores() != scores_of(&state["kyoku_end_scores"]).as_slice() {
            out.mismatch = Some(
                json!({"item": "scores", "kyoku": i, "ours": k.scores(), "riichienv": state["kyoku_end_scores"]}),
            );
            break;
        }
        let before = table.clone();
        let over = progress(rules, &mut table, &o);
        if over != their_done {
            out.mismatch = Some(
                json!({"item": "game_end", "kyoku": i, "ours_over": over, "riichienv_done": their_done,
                "before": {"bakaze": before.bakaze, "kyoku": before.kyoku_num, "honba": before.honba, "oya": before.oya},
                "scores": k.scores(), "renchan": o.renchan, "hora": o.hora, "oya_tenpai": o.oya_tenpai,
                "riichienv_next": state.get("next_events").and_then(|v| v.as_array()).and_then(|v| v.first()).cloned()}),
            );
            break;
        }
        if over {
            res.tobi = table.scores.iter().any(|&x| x < 0);
            res.oorasu_stop = o.renchan;
            let end = settle(rules, &table.scores, table.kyotaku, chips.clone());
            let their_scores = scores_of(&state["scores"]);
            let their_ranks: Vec<u8> = state["ranks"]
                .as_array()
                .map(|a| a.iter().map(|x| x.as_u64().unwrap_or(0) as u8).collect())
                .unwrap_or_default();
            if end.scores != their_scores || end.ranks != their_ranks {
                out.mismatch = Some(
                    json!({"item": "final", "ours_scores": end.scores, "riichienv_scores": their_scores,
                    "ours_ranks": end.ranks, "riichienv_ranks": their_ranks, "kyotaku": table.kyotaku}),
                );
            }
            break;
        }
        // 次の局
        events = state["next_events"].as_array().cloned().unwrap_or_default();
        // 同じ step で始まった次の局の状態（kyoku_over は終わった局のもの）
        state["kyoku_over"] = json!(false);
        st = state;
    }
    h.ask(json!({"op": "game_end", "game": gid}));
    (res, retry)
}

/// R・K を局ごとに合わせながら半荘を回す
pub fn run_until_stable(
    h: &mut Harness,
    rules: &Rules,
    seed: u64,
    gid: &str,
    make: crate::game::MakePlayer,
) -> HanchanOutcome {
    let mut rk: Vec<(usize, usize)> = Vec::new();
    for t in 1..=400 {
        let (mut o, retry) = run(h, rules, seed, gid, &rk, make);
        match retry {
            None => {
                o.tries = t;
                return o;
            }
            Some((i, actual)) => {
                if rk.len() <= i {
                    rk.resize(i + 1, (0, 0));
                }
                rk[i] = actual;
            }
        }
    }
    HanchanOutcome {
        game: GameOutcome {
            mismatch: Some(json!({"item": "wall_unstable"})),
            ..Default::default()
        },
        ..Default::default()
    }
}
