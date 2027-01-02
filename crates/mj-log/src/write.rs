//! エンジンの対局（[`mj_core::game::Game`]）から全情報版の牌譜（JSONL の行）を作る。
//!
//! フィールドは `docs/spec/LOG_FORMAT.md` §4 のとおり。整形はここだけで行い、コアには置かない（CLAUDE.md 原則5）。

use crate::{format_version_for, wall_commit};
use mj_core::event::{Event, Hora, MeldView};
use mj_core::game::{Game, WallSource};
use mj_core::tile::Tile;
use mj_core::wall::RNG_NAME;
use serde_json::{Value, json};

/// 牌譜の対局全体の情報。
/// 外のクレートは [`GameMeta::new`] で作る（欄が増えても外が壊れないように、`#[non_exhaustive]`。2026-12-12、mj-wasm の切り替え f1cf750 の後）
#[derive(Debug, Clone)]
#[non_exhaustive]
pub struct GameMeta {
    pub game_id: String,
    pub players: Vec<String>,
    pub engine_version: String,
    pub engine_git: String,
}

impl GameMeta {
    pub fn new(
        game_id: String,
        players: Vec<String>,
        engine_version: String,
        engine_git: String,
    ) -> Self {
        GameMeta {
            game_id,
            players,
            engine_version,
            engine_git,
        }
    }
}

fn tiles(t: &[Tile]) -> Value {
    Value::Array(t.iter().map(|t| Value::String(t.to_string())).collect())
}

fn melds(m: &[MeldView]) -> Value {
    Value::Array(
        m.iter()
            .map(|m| {
                let mut o = json!({"type": m.kind});
                if let Some(p) = m.pai {
                    o["pai"] = json!(p.to_string());
                }
                o["consumed"] = tiles(&m.consumed);
                if let Some(t) = m.target {
                    o["target"] = json!(t);
                }
                o
            })
            .collect(),
    )
}

fn hora_json(h: &Hora) -> Value {
    let yaku: Vec<Value> = h
        .yaku
        .iter()
        .map(|y| {
            if y.yakuman > 0 {
                json!({"id": y.yaku.id(), "yakuman": y.yakuman})
            } else {
                json!({"id": y.yaku.id(), "han": y.han})
            }
        })
        .collect();
    let mut o = json!({
        "actor": h.actor, "target": h.target, "pai": h.pai.to_string(),
        "hand": {"tehai": tiles(&h.tehai), "melds": melds(&h.melds)},
        "yaku": yaku, "han": h.han, "fu": h.fu, "yakuman": h.yakuman, "limit": h.limit.as_str(), "points": h.points,
        "ura_indicators": tiles(&h.ura_indicators),
    });
    // 段 F1-3：アリスのある和了だけ（アリスのないルールの牌譜は 1 バイトも変わらない）
    if let Some(f) = &h.alice_flipped {
        o["alice_flipped"] = tiles(f);
    }
    // F1-5a：フィーバーの欄（LOG_FORMAT §4.7）。どれもフィーバーのルールの牌譜にだけ出る
    if let Some(m) = h.alice_mode {
        o["alice_mode"] = json!(m.as_str());
    }
    if let Some(n) = h.alice_hits {
        o["alice_hits"] = json!(n);
    }
    if let Some(s) = &h.alice_steps {
        o["alice_steps"] = s
            .iter()
            .map(|s| json!({"hits": s.hits, "fall": s.fall}))
            .collect();
    }
    if let Some(p) = h.pao {
        o["pao"] = json!(p);
    }
    if let Some(t) = h.drawn {
        o["drawn"] = json!(t.to_string());
    }
    if let Some(c) = h.continues {
        o["continues"] = json!(c);
    }
    o["deltas"] = json!(h.deltas);
    o["scores"] = json!(h.scores);
    o
}

/// `kyoku_start.wall`（段 F1-1b：嶺上牌の別の列 `rinshan` は fixed_rinshan のときだけ書く。LOG_FORMAT §4.2.1）
fn wall_body(k: &mj_core::event::KyokuStart) -> Value {
    let mut w = json!({"pile": tiles(&k.pile), "dora_indicators": tiles(&k.dora_indicators),
                       "ura_indicators": tiles(&k.ura_indicators)});
    if !k.rinshan.is_empty() {
        w["rinshan"] = tiles(&k.rinshan);
    }
    w
}

/// 局のイベント1つを、共通フィールドなしの JSON にする（`kyoku_start` の牌山のコミットは呼び出し側で足す）。
pub fn event_body(e: &Event) -> Value {
    match e {
        Event::KyokuStart(k) => json!({
            "type": "kyoku_start", "bakaze": k.bakaze.to_string(), "kyoku": k.kyoku,
            "honba": k.honba, "kyotaku": k.kyotaku, "oya": k.oya, "scores": k.scores,
            "dora_indicator": k.dora_indicator.to_string(),
            "tehais": Value::Array(k.tehais.iter().map(|h| tiles(h)).collect()),
            "wall": wall_body(k),
        }),
        Event::Tsumo {
            actor,
            pai,
            rinshan,
        } => {
            let mut o = json!({"type": "tsumo", "actor": actor, "pai": pai.to_string()});
            if *rinshan {
                o["rinshan"] = json!(true);
            }
            o
        }
        Event::Yokoku { actor, pai, seen } => {
            json!({"type": "yokoku", "actor": actor, "pai": pai.to_string(), "seen": seen})
        }
        Event::Dahai {
            actor,
            pai,
            tsumogiri,
        } => {
            json!({"type": "dahai", "actor": actor, "pai": pai.to_string(), "tsumogiri": tsumogiri})
        }
        Event::Reach { actor, fever } => {
            let mut o = json!({"type": "reach", "actor": actor});
            if let Some(double) = fever {
                o["fever"] = json!({"double": double});
            }
            o
        }
        Event::ReachAccepted {
            actor,
            scores,
            kyotaku,
            fever,
        } => {
            let mut o = json!({"type": "reach_accepted", "actor": actor, "scores": scores, "kyotaku": kyotaku});
            if let Some(double) = fever {
                o["fever"] = json!({"double": double});
            }
            o
        }
        Event::Chi {
            actor,
            target,
            pai,
            consumed,
        } => {
            json!({"type": "chi", "actor": actor, "target": target, "pai": pai.to_string(), "consumed": tiles(consumed)})
        }
        Event::Pon {
            actor,
            target,
            pai,
            consumed,
        } => {
            json!({"type": "pon", "actor": actor, "target": target, "pai": pai.to_string(), "consumed": tiles(consumed)})
        }
        Event::Daiminkan {
            actor,
            target,
            pai,
            consumed,
        } => {
            json!({"type": "daiminkan", "actor": actor, "target": target, "pai": pai.to_string(), "consumed": tiles(consumed)})
        }
        // D-146：tsumogiri（ツモった牌を使ったか）。卓で見える動きなので全部の版に載せる（redact はそのまま通す）
        Event::Ankan {
            actor,
            consumed,
            tsumogiri,
        } => {
            json!({"type": "ankan", "actor": actor, "consumed": tiles(consumed), "tsumogiri": tsumogiri})
        }
        Event::Kakan {
            actor,
            pai,
            consumed,
            tsumogiri,
        } => {
            json!({"type": "kakan", "actor": actor, "pai": pai.to_string(), "consumed": tiles(consumed), "tsumogiri": tsumogiri})
        }
        Event::Kita {
            actor,
            pai,
            tsumogiri,
            fever,
        } => {
            let mut o = json!({"type": "kita", "actor": actor, "pai": pai.to_string(), "tsumogiri": tsumogiri});
            // v0.9：立直の後のこの抜きでフィーバーに入る・ダブルに上がる（`fever.promote_on_kita`、LOG_FORMAT §4.7）
            if let Some(double) = fever {
                o["fever"] = json!({"double": double});
            }
            o
        }
        Event::Dora { dora_indicator } => {
            json!({"type": "dora", "dora_indicator": dora_indicator.to_string()})
        }
        Event::Hora(h) => {
            let mut o = json!({"type": "hora"});
            for (k, v) in hora_json(h).as_object().expect("object") {
                o[k] = v.clone();
            }
            o
        }
        Event::Ryukyoku(r) => {
            let mut o = json!({"type": "ryukyoku", "reason": r.reason.as_str()});
            if let Some(a) = r.actor {
                o["actor"] = json!(a);
            }
            o["tenpai"] = json!(r.tenpai);
            o["hands"] = Value::Array(r.hands.iter().map(|h| tiles(h)).collect());
            o["deltas"] = json!(r.deltas);
            if let Some(b) = &r.tenpai_bonus {
                o["tenpai_bonus"] = json!(b);
            }
            o["scores"] = json!(r.scores);
            o
        }
        Event::KyokuEnd(k) => {
            let mut o = json!({
                "type": "kyoku_end", "reason": k.reason, "scores": k.scores, "kyotaku": k.kyotaku,
                "honba_next": k.honba_next, "renchan": k.renchan,
                "chips": {"deltas": k.chip_deltas,
                          "items": k.chip_items.iter().map(chip_item_json).collect::<Vec<_>>()},
            });
            // レーキはレーキのあるルール（フィーバー）の牌譜にだけ書く（天鳳三麻・雀魂三麻の牌譜は変わらない）
            if let Some(r) = &k.rake {
                o["rake"] = json!(r);
            }
            o
        }
    }
}

/// 1 局のイベントの本体（[`event_body`] の列）。スピードアップモードの卓では、予告牌を引いた `tsumo` に `yokoku: true` を付ける
/// （`Event::Tsumo` には欄がないので、前の `yokoku` の行から決める。今の卓には `yokoku` の行がないので、[`event_body`] の列と同じ）
pub fn kyoku_bodies(events: &[Event]) -> Vec<Value> {
    let mut held: Vec<u8> = Vec::new();
    events
        .iter()
        .map(|e| {
            let mut body = event_body(e);
            match e {
                Event::Yokoku { actor, .. } => held.push(*actor),
                Event::Tsumo {
                    actor,
                    rinshan: false,
                    ..
                } if held.contains(actor) => {
                    held.retain(|a| a != actor);
                    body["yokoku"] = json!(true);
                }
                _ => {}
            }
            body
        })
        .collect()
}

fn with_key(game_id: &str, kyoku_idx: i64, event_idx: usize, body: Value) -> Value {
    let mut o = json!({"game_id": game_id, "kyoku_idx": kyoku_idx, "event_idx": event_idx});
    for (k, v) in body.as_object().expect("object") {
        o[k] = v.clone();
    }
    o
}

/// 全情報版の牌譜。`salt_for(kyoku_idx)` は各局の `wall_salt`（本番は [`crate::generate_salt`]、テストは固定値）。
pub fn game_log(
    game: &Game,
    meta: &GameMeta,
    salt_for: &mut dyn FnMut(u64) -> String,
) -> Vec<Value> {
    let mut out = Vec::new();
    let seed = match game.wall_source() {
        WallSource::Seed(s) => json!({"game_seed": format!("{s:#x}"), "rng": RNG_NAME}),
        WallSource::Manual(_) => json!({"game_seed": null, "rng": "manual"}),
    };
    let players: Vec<Value> = meta
        .players
        .iter()
        .enumerate()
        .map(|(i, n)| json!({"seat": i, "name": n}))
        .collect();
    out.push(with_key(
        &meta.game_id,
        -1,
        0,
        json!({
            "type": "game_start", "format_version": format_version_for(game.rules()), "visibility": "full",
            "engine": {"name": "mj-core", "version": meta.engine_version, "git": meta.engine_git},
            "rules": rules_json(game.rules()),
            "seed": seed, "players": players,
        }),
    ));
    for (ki, events) in game.kyokus().enumerate() {
        for (ei, (e, mut body)) in events.iter().zip(kyoku_bodies(events)).enumerate() {
            if matches!(e, Event::KyokuStart(_)) {
                let salt = salt_for(ki as u64);
                let commit = wall_commit(&salt, &body["tehais"], &body["wall"]);
                body["wall_salt"] = json!(salt);
                body["wall_commit"] = json!(commit);
            }
            out.push(with_key(&meta.game_id, ki as i64, ei, body));
        }
    }
    if let Some(end) = game.end() {
        out.push(with_key(
            &meta.game_id,
            -1,
            1,
            json!({"type": "game_end", "scores": end.scores, "ranks": end.ranks,
                   "settlement": end.settlement, "tobi": end.tobi, "chips_total": end.chips_total}),
        ));
    }
    out
}

/// `game_start.rules`：[`mj_core::rules::ADDED_KEYS`]（牌譜の形式 0.6 の後に足したキー）は、足す前の動作の値と同じなら書かない
/// （足す前の牌譜と 1 バイトも同じ。読むときは serde の既定値で同じ値になる。LOG_FORMAT §4.3）
pub fn rules_json(rules: &mj_core::rules::Rules) -> serde_json::Value {
    let mut v = serde_json::to_value(rules).expect("rules serialize");
    for (key, legacy) in mj_core::rules::ADDED_KEYS {
        let (sec, name) = key.split_once('.').expect("section.key");
        // 足す前の動作の値は JSON としても同じ表記（真偽値・数・文字列）
        let want: serde_json::Value = serde_json::from_str(legacy).expect("legacy value is JSON");
        if let Some(obj) = v.get_mut(sec).and_then(|x| x.as_object_mut())
            && obj.get(name) == Some(&want)
        {
            // 順番を保って消す（`remove` は末尾と入れ替えるので、足す前の牌譜とキーの順番が変わる）
            obj.shift_remove(name);
            // 区画ごと足したもの（`time`）は、中身がなくなったら区画も書かない（足す前からある区画は空にならない）
            if obj.is_empty() {
                v.as_object_mut().expect("rules object").shift_remove(sec);
            }
        }
    }
    v
}

/// 祝儀の内訳の 1 行。牌・倍率・持ち点・数字の欄は、ある時だけ書く（牌の設定の新しい形の牌譜、版 1.0。今の牌譜は今のまま：LOG_FORMAT §4.5）
fn chip_item_json(c: &mj_core::event::ChipItem) -> Value {
    let mut o = json!({"seat": c.seat, "kind": c.kind, "count": c.count});
    if let Some(t) = c.pai {
        o["pai"] = json!(t.to_string());
    }
    if let Some(m) = c.mul {
        o["mul"] = json!(m);
    }
    if let Some(x) = c.score {
        o["score"] = json!(x);
    }
    if let Some(d) = c.digit {
        o["digit"] = json!(d);
    }
    o
}
