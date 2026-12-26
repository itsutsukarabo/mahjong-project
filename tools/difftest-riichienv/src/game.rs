//! 局進行の層（北抜きを含む）：RiichiEnv の局と mj-core の局を**同じ牌山で並べて**進める。
//!
//! 1. RiichiEnv（`3p-red-single`）を `seed` で始め、牌山（`env.wall`）と配牌を受け取る
//! 2. 同じ牌山を mj-core の `Wall`（手で組んだ牌山）に写して局を始める（写し方は [`our_wall`]）
//! 3. 判断ポイントごとに、判断する席の集合と、各席の選択肢（正規形）を比べる。RiichiEnv で選択肢が1つの席は
//!    自動で進める（mj-core は選択肢が1つの場面を判断ポイントにしない。D-027）
//! 4. mj-core のボット（`mj-bots`）が選んだ行動を両方に与える。立直は RiichiEnv では「立直」→「打牌」の2手なので、
//!    立直の後に RiichiEnv が出す打牌の選択肢と、mj-core の `reach:<牌>` の牌の集合も比べる
//! 5. 局の終わりに、イベントの流れ（ツモ・打牌・鳴き・北抜き・ドラ・立直）と、和了・流局の点数の移動、最終の持ち点を比べる
//!
//! 牌山の写し方（[`our_wall`]）は、局の中の嶺上ツモの回数 R とめくったカンドラの枚数 K で決まる。
//! 最初は R = K = 0 として回し、RiichiEnv で実際に起きた R・K が違えば、その R・K で牌山を組み直して
//! 同じ seed でやり直す（[`run_until_stable`]）。除外はしない。

use crate::harness::Harness;
use mj_bots::Player;
use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::kyoku::{Kyoku, KyokuSetup};
use mj_core::rules::Rules;
use mj_core::tile::{Tile, TileKind};
use mj_core::wall::Wall;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

pub(crate) fn tile_of_id(id: u64) -> Tile {
    let red = matches!(id, 16 | 52 | 88);
    Tile::new(TileKind::new((id / 4) as u8).expect("kind"), red).expect("tile")
}

/// 人数ごとの RiichiEnv の牌山の形：（配牌後の枚数 L、嶺上牌の枠 S）。ドラ表示牌の山は `T[S..S+10]`、通常のツモは末尾から
/// L − 14 回。三麻は (69, 8)（`state_3p/wall.rs`）、4 人は (84, 4)（2026-12-26 の実測：`4p-red-single` の `env.wall` は 83 枚 ＋ 親の
/// 第1ツモ、`start_kyoku` の `dora_marker` が `T[4]`）
pub fn layout(n: usize) -> (usize, usize) {
    match n {
        3 => (69, 8),
        4 => (84, 4),
        _ => panic!("{n} players"),
    }
}

/// RiichiEnv の牌山（`env.wall` ＋ 親の第1ツモ ＝ 配牌後の 69 枚 `T[0..69]`）→ mj-core の正規化した牌山（LOG_FORMAT §4.2）
/// （4 人は 84 枚、嶺上牌の枠 4。[`layout`]。下の式の 69・8・55・59 は L・S・L − 14・L − 10 に読み替える）
///
/// RiichiEnv の 69 枚の並び（`state_3p/wall.rs`）：`T[0..8]` 嶺上牌（先頭から取る）、`T[8..18]` ドラ表示牌の山
/// （D_i の表 `T[8+2i]`・裏 `T[9+2i]`）、通常のツモは末尾 `T[68]` から取る。通常のツモの回数は 55 − R
/// （嶺上ツモのたびに1つ減る。mj-core の「王牌は常に 14 枚」と同じ）。
///
/// - 通常のツモ：`pile[i] = T[68 − i]`（i < 55 − R。`T[68]..T[14+R]`）
/// - 嶺上ツモ：`pile[58 − j] = T[j]`（j < R）
/// - めくるドラ表示牌：`dora[i] = T[8+2i]`、`ura[i] = T[9+2i]`（i ≤ K）
/// - 残りの位置（引かれない `pile` の 4 枚と、めくらない表示牌の枠）には、使われない残りの牌を順に入れる
///
/// R ≥ K なので、使う牌（`T[14+R..69]`・`T[0..R]`・`T[8..10+2K]`）は重ならない。
pub fn our_wall(t: &[Tile], hands: Vec<Vec<Tile>>, r: usize, k: usize) -> Wall {
    let (l, s) = layout(hands.len());
    assert_eq!(t.len(), l, "wall after the deal");
    assert!(r <= s && k <= 4, "rinshan {r} / kan dora {k}");
    let mut used = vec![false; l];
    let mut pile: Vec<Option<Tile>> = vec![None; l - 10];
    for i in 0..l - 14 - r {
        pile[i] = Some(t[l - 1 - i]);
        used[l - 1 - i] = true;
    }
    for j in 0..r {
        pile[l - 11 - j] = Some(t[j]);
        used[j] = true;
    }
    let mut dora: Vec<Option<Tile>> = vec![None; 5];
    let mut ura: Vec<Option<Tile>> = vec![None; 5];
    for i in 0..=k {
        assert!(
            !used[s + 2 * i] && !used[s + 1 + 2 * i],
            "indicator overlaps a draw"
        );
        dora[i] = Some(t[s + 2 * i]);
        ura[i] = Some(t[s + 1 + 2 * i]);
        used[s + 2 * i] = true;
        used[s + 1 + 2 * i] = true;
    }
    let mut rest = (0..l).filter(|&i| !used[i]).map(|i| t[i]);
    let mut fill = |v: &mut Vec<Option<Tile>>| {
        for x in v.iter_mut() {
            if x.is_none() {
                *x = Some(rest.next().expect("enough tiles"));
            }
        }
    };
    fill(&mut pile);
    fill(&mut dora);
    fill(&mut ura);
    assert!(rest.next().is_none(), "all tiles placed");
    let un = |v: Vec<Option<Tile>>| v.into_iter().map(|x| x.expect("placed")).collect();
    Wall::new(hands, un(pile), un(dora), un(ura))
}

/// RiichiEnv の流れから、嶺上ツモの回数（槓・北抜きの直後のツモ）とめくったカンドラの枚数
pub(crate) fn rinshan_and_kan_dora(flow: &[Value]) -> (usize, usize) {
    let mut r = 0;
    let mut after_kan = false;
    for v in flow {
        match v[0].as_str().unwrap_or("") {
            "ankan" | "daiminkan" | "kakan" | "kita" => after_kan = true,
            "tsumo" => {
                if after_kan {
                    r += 1;
                }
                after_kan = false;
            }
            "dora" => {}
            _ => after_kan = false,
        }
    }
    (r, flow.iter().filter(|v| v[0] == "dora").count())
}

/// 手で組んだ牌山（D-047。`mj-scenarios` の局面）を RiichiEnv に渡す形
pub struct ManualWall {
    /// RiichiEnv の `reset(wall=...)` に渡す 108 枚（牌の id）
    pub ids: Vec<u64>,
    pub oya: u8,
    /// こちらで回したときの嶺上ツモの回数とカンドラの枚数（牌山の写し方の R・K）
    pub rk: (usize, usize),
}

/// 牌の種類 → RiichiEnv の牌の id（赤の5は各種類の 0 番。ほかは 1 番から）
fn ids_for(tiles: &[Tile]) -> Vec<u64> {
    let mut next = [0u64; 34];
    tiles
        .iter()
        .map(|t| {
            let k = t.kind().index();
            let base = (k * 4) as u64;
            if t.is_red() {
                return base;
            }
            let five = matches!(k, 4 | 13 | 22);
            let c = next[k] + u64::from(five);
            next[k] += 1;
            assert!(c < 4, "too many {t}");
            base + c
        })
        .collect()
}

/// こちらの牌山（手で組んだもの）と、こちらで回したときの R・K から、RiichiEnv の 108 枚の並びを作る（[`our_wall`] の逆）。
/// RiichiEnv は `reset(wall)` で並びを逆にしてから末尾から配る：親から 4 枚ずつ 3 周、1 枚ずつ 1 周、親の第1ツモ
/// （4 人は 136 枚。人数は配牌の数から。[`layout`]）
pub fn riichienv_wall(w: &Wall, oya: u8, r: usize, k: usize) -> Vec<u64> {
    let n = w.haipai.len();
    let (l, s) = layout(n);
    assert!(r <= s && k <= 4 && r >= k);
    assert_eq!(w.pile.len(), l - 10);
    let mut t: Vec<Option<Tile>> = vec![None; l];
    let mut used_pile = vec![false; l - 10];
    for i in 0..l - 14 - r {
        t[l - 1 - i] = Some(w.pile[i]);
        used_pile[i] = true;
    }
    for j in 0..r {
        t[j] = Some(w.pile[l - 11 - j]);
        used_pile[l - 11 - j] = true;
    }
    for i in 0..=k {
        t[s + 2 * i] = Some(w.dora_indicators[i]);
        t[s + 1 + 2 * i] = Some(w.ura_indicators[i]);
    }
    let mut rest = (0..l - 10)
        .filter(|&i| !used_pile[i])
        .map(|i| w.pile[i])
        .chain(w.dora_indicators[k + 1..].iter().copied())
        .chain(w.ura_indicators[k + 1..].iter().copied());
    for x in t.iter_mut() {
        if x.is_none() {
            *x = Some(rest.next().expect("enough"));
        }
    }
    assert!(rest.next().is_none());
    // 内部の並び（末尾から配る）：internal[107 - n] が n 番目に配られる牌
    let all = l + 13 * n;
    let mut internal: Vec<Option<Tile>> = t;
    internal.resize(all, None);
    let mut dealt = 0usize;
    let mut taken = vec![0usize; n];
    let mut put = |seat: usize, cnt: usize, internal: &mut Vec<Option<Tile>>| {
        for _ in 0..cnt {
            internal[all - 1 - dealt] = Some(w.haipai[seat][taken[seat]]);
            taken[seat] += 1;
            dealt += 1;
        }
    };
    for _ in 0..3 {
        for idx in 0..n {
            put((idx + usize::from(oya)) % n, 4, &mut internal);
        }
    }
    for idx in 0..n {
        put((idx + usize::from(oya)) % n, 1, &mut internal);
    }
    let tiles: Vec<Tile> = internal.into_iter().map(|x| x.expect("placed")).collect();
    let mut ids = ids_for(&tiles);
    ids.reverse();
    ids
}

/// こちらの局のイベント列の、嶺上ツモの回数とカンドラの枚数
pub fn our_rk(events: &[Event]) -> (usize, usize) {
    let r = events
        .iter()
        .filter(|e| matches!(e, Event::Tsumo { rinshan: true, .. }))
        .count();
    let k = events
        .iter()
        .filter(|e| matches!(e, Event::Dora { .. }))
        .count();
    (r, k)
}

/// 打ち手を作る（牌山を組み直してやり直すたびに新しく作る）
pub type MakePlayer<'a> = &'a dyn Fn() -> Box<dyn Player>;

/// R・K を合わせながら回す。写し方が違うと (R+1) 回目の嶺上ツモで食い違って止まるので、R・K は1回に1つずつ
/// 増えていく。R は嶺上ツモの上限（`wall.rinshan_max`、三麻は 8）、K はカンドラの枚数（表示牌の枠 − 1）までなので、
/// 最大 R + K + 1 回で合う（以前は 10 回で打ち切っていて、北抜きと槓の多い局（R = 8・K = 4）で wall_unstable になった）。
/// 合わなければ食い違いとして返す
pub fn run_until_stable(
    h: &mut Harness,
    rules: &Rules,
    seed: u64,
    gid: &str,
    make: MakePlayer,
    manual: Option<&ManualWall>,
) -> GameOutcome {
    let mut guess = manual.map(|m| m.rk).unwrap_or((0, 0));
    let mut tried = Vec::new();
    let tries =
        usize::from(rules.wall.rinshan_max) + usize::from(rules.wall.dora_indicator_slots) + 2;
    for _ in 0..tries {
        let (o, actual) = run(h, rules, seed, gid, guess, make, manual);
        if actual == guess {
            let mut o = o;
            o.wall_tries = tried.len() as u32 + 1;
            return o;
        }
        tried.push(json!([guess.0, guess.1]));
        guess = actual;
    }
    GameOutcome {
        mismatch: Some(json!({"item": "wall_unstable", "tried_rk": tried})),
        ..Default::default()
    }
}

/// mj-core の選択肢の正規形（ハーネスの正規形と同じ。手出し・ツモ切りと、立直の牌は区別しない）
fn canon(a: &Action) -> String {
    match a {
        Action::Dahai { tile, .. } => format!("dahai:{tile}"),
        Action::Reach { .. } => "reach".into(),
        Action::Pon(x, y) | Action::Chi(x, y) => {
            let mut v = [x.to_string(), y.to_string()];
            v.sort();
            let ty = if matches!(a, Action::Pon(..)) {
                "pon"
            } else {
                "chi"
            };
            format!("{ty}:{},{}", v[0], v[1])
        }
        Action::Daiminkan => "daiminkan".into(),
        Action::Ankan(k) => format!("ankan:{}", Tile::plain(*k)),
        Action::Kakan(t) => format!("kakan:{t}"),
        // D-146：北抜きは、どちらの北でも RiichiEnv には kita として送る
        Action::Kita | Action::KitaFrom { .. } => "kita".into(),
        Action::Tsumo => "tsumo".into(),
        Action::Ron => "ron".into(),
        Action::Kyushu => "kyushu".into(),
        Action::Pass => "pass".into(),
        other => format!("other:{other}"),
    }
}

/// mj-core の行動 → ハーネスへの行動（MJAI に近い形）
fn request(a: &Action) -> Value {
    match a {
        Action::Dahai { tile, tsumogiri } | Action::Reach { tile, tsumogiri } => {
            json!({"type": "dahai", "pai": tile.to_string(), "tsumogiri": tsumogiri})
        }
        Action::Pon(x, y) => json!({"type": "pon", "consumed": [x.to_string(), y.to_string()]}),
        Action::Chi(x, y) => json!({"type": "chi", "consumed": [x.to_string(), y.to_string()]}),
        Action::Daiminkan => json!({"type": "daiminkan"}),
        Action::Ankan(k) => json!({"type": "ankan", "kind": Tile::plain(*k).to_string()}),
        Action::Kakan(t) => json!({"type": "kakan", "pai": t.to_string()}),
        Action::Kita | Action::KitaFrom { .. } => json!({"type": "kita"}),
        Action::Tsumo => json!({"type": "tsumo"}),
        Action::Ron => json!({"type": "ron"}),
        Action::Kyushu => json!({"type": "kyushu"}),
        _ => json!({"type": "pass"}),
    }
}

/// ハーネスの正規形1つ → ハーネスへの行動（RiichiEnv で選択肢が1つの席を自動で進めるとき）
fn request_of_canon(c: &str, drawn: Option<&str>) -> Value {
    let (ty, arg) = c.split_once(':').unwrap_or((c, ""));
    match ty {
        "dahai" => json!({"type": "dahai", "pai": arg, "tsumogiri": drawn == Some(arg)}),
        "ankan" => json!({"type": "ankan", "kind": arg}),
        "kakan" => json!({"type": "kakan", "pai": arg}),
        "pon" | "chi" => json!({"type": ty, "consumed": arg.split(',').collect::<Vec<_>>()}),
        _ => json!({"type": ty}),
    }
}

/// 局の流れの比較用：（種類, 席, 牌）
pub(crate) fn our_flow(events: &[Event]) -> Vec<Value> {
    let mut out = Vec::new();
    for e in events {
        let v = match e {
            Event::Tsumo { actor, pai, .. } => json!(["tsumo", actor, pai.to_string()]),
            Event::Dahai { actor, pai, .. } => json!(["dahai", actor, pai.to_string()]),
            Event::Reach { actor, .. } => json!(["reach", actor]),
            Event::ReachAccepted { actor, .. } => json!(["reach_accepted", actor]),
            Event::Pon { actor, pai, .. } => json!(["pon", actor, pai.to_string()]),
            Event::Chi { actor, pai, .. } => json!(["chi", actor, pai.to_string()]),
            Event::Daiminkan { actor, pai, .. } => json!(["daiminkan", actor, pai.to_string()]),
            Event::Ankan {
                actor, consumed, ..
            } => {
                json!(["ankan", actor, Tile::plain(consumed[0].kind()).to_string()])
            }
            Event::Kakan { actor, pai, .. } => json!(["kakan", actor, pai.to_string()]),
            Event::Kita { actor, .. } => json!(["kita", actor]),
            Event::Dora { dora_indicator } => json!(["dora", dora_indicator.to_string()]),
            Event::Hora(h) => json!(["hora", h.actor, h.target, h.deltas]),
            Event::Ryukyoku(r) => json!(["ryukyoku", r.deltas]),
            _ => continue,
        };
        out.push(v);
    }
    out
}

pub(crate) fn their_flow(events: &[Value]) -> Vec<Value> {
    let mut out = Vec::new();
    for e in events {
        let ty = e["type"].as_str().unwrap_or("");
        let v = match ty {
            "tsumo" | "dahai" | "pon" | "chi" | "kakan" => json!([ty, e["actor"], e["pai"]]),
            "daiminkan" | "kan" => json!(["daiminkan", e["actor"], e["pai"]]),
            "ankan" => {
                let c = e["consumed"][0].as_str().unwrap_or("");
                json!(["ankan", e["actor"], c.trim_end_matches('r')])
            }
            "reach" | "reach_accepted" => json!([ty, e["actor"]]),
            "kita" | "nukidora" => json!(["kita", e["actor"]]),
            "dora" => json!(["dora", e["dora_marker"]]),
            "hora" => json!([
                "hora",
                e["actor"],
                e["target"],
                e.get("deltas").or(e.get("delta"))
            ]),
            "ryukyoku" => json!(["ryukyoku", e.get("deltas").or(e.get("delta"))]),
            _ => continue,
        };
        out.push(v);
    }
    out
}

/// ドラ（めくる位置が両者で違う）を除いた流れ
pub(crate) fn flow_no_dora(f: &[Value]) -> Vec<Value> {
    f.iter().filter(|v| v[0] != "dora").cloned().collect()
}

pub(crate) fn doras(f: &[Value]) -> Vec<Value> {
    f.iter().filter(|v| v[0] == "dora").cloned().collect()
}

fn tail_of(f: &[Value]) -> Vec<Value> {
    f.iter().rev().take(8).rev().cloned().collect()
}

#[derive(Debug, Default, Clone, serde::Serialize)]
pub struct GameOutcome {
    pub excluded: Option<String>,
    pub mismatch: Option<Value>,
    /// 比べた判断ポイント（席ごと）
    pub decisions: u64,
    pub ended_by: Option<String>,
    /// 牌山を組み直して回した回数（1 なら最初の写し方で合った）
    pub wall_tries: u32,
    /// 比べた局に出た珍しい局面（`mj_bots::stats::rare_events`）
    pub rare: Vec<&'static str>,
}

fn run(
    h: &mut Harness,
    rules: &Rules,
    seed: u64,
    gid: &str,
    rk: (usize, usize),
    make: MakePlayer,
    manual: Option<&ManualWall>,
) -> (GameOutcome, (usize, usize)) {
    let mut player = make();
    let mut out = GameOutcome::default();
    let mut req = json!({"op": "game_new", "game": gid, "seed": seed, "mode": crate::single_mode(), "rule": crate::rule_name()});
    if let Some(m) = manual {
        req["wall"] = json!(m.ids);
        req["oya"] = json!(m.oya);
    }
    let st = h.ask(req);
    if let Some(e) = st.get("error") {
        panic!("harness error: {e}");
    }
    let (wall, hands, oya) = start_info(&st);
    let setup = KyokuSetup::new(
        0,
        oya,
        0,
        0,
        oya,
        vec![rules.points.starting; usize::from(rules.table.num_players)],
        our_wall(&wall, hands, rk.0, rk.1),
    );
    let mut k = Kyoku::new(Arc::new(rules.clone()), setup);
    let mut their_events: Vec<Value> = st["events"].as_array().cloned().unwrap_or_default();
    let mut state = st;
    lockstep(
        h,
        rules,
        gid,
        rk,
        &mut k,
        &mut state,
        &mut their_events,
        player.as_mut(),
        &mut out,
    );
    h.ask(json!({"op": "game_end", "game": gid}));
    let actual = rinshan_and_kan_dora(&their_flow(&their_events));
    if actual != rk {
        // 牌山の写し方が違った：組み直してやり直す（呼び出し側）
        return (out, actual);
    }
    if out.mismatch.is_none() {
        let mut a = flow_no_dora(&our_flow(k.events()));
        // 検出の確認用（--inject-fault）：こちらの最初の点数の移動（和了か流局）を 100 点ずらす。
        // 和了のない局（流局・九種九牌）も確かめられるように、流局の点数の移動もずらす
        if crate::INJECT_FAULT.load(std::sync::atomic::Ordering::Relaxed)
            && let Some(v) = a.iter_mut().find(|v| v[0] == "hora" || v[0] == "ryukyoku")
        {
            let i = if v[0] == "hora" { 3 } else { 1 };
            v[i][0] = json!(v[i][0].as_i64().unwrap_or(0) + 100);
        }
        let b = flow_no_dora(&their_flow(&their_events));
        if doras(&our_flow(k.events())) != doras(&their_flow(&their_events)) {
            out.mismatch = Some(
                json!({"item": "kan_dora", "ours": doras(&our_flow(k.events())),
                                       "riichienv": doras(&their_flow(&their_events)),
                                       "ours_flow": our_flow(k.events()), "riichienv_flow": their_flow(&their_events)}),
            );
        } else if a != b {
            let i = a
                .iter()
                .zip(&b)
                .position(|(x, y)| x != y)
                .unwrap_or(a.len().min(b.len()));
            out.mismatch = Some(
                json!({"item": "flow", "at": i, "ours": a.get(i), "riichienv": b.get(i),
                                       "ours_tail": a.get(i.saturating_sub(3)..(i + 3).min(a.len())),
                                       "riichienv_tail": b.get(i.saturating_sub(3)..(i + 3).min(b.len()))}),
            );
        } else if k.scores()
            != state["scores"]
                .as_array()
                .map(|v| {
                    v.iter()
                        .map(|x| x.as_i64().unwrap() as i32)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default()
                .as_slice()
        {
            out.mismatch =
                Some(json!({"item": "scores", "ours": k.scores(), "riichienv": state["scores"]}));
        }
    }
    out.rare = mj_bots::stats::rare_events(k.events());
    out.ended_by = k.events().iter().rev().find_map(|e| match e {
        Event::Hora(_) => Some("hora".to_string()),
        Event::Ryukyoku(r) => Some(r.reason.to_string()),
        _ => None,
    });
    (out, actual)
}

/// 1局を RiichiEnv と並べて進める（判断ポイントの席・選択肢を比べ、ボットの行動を両方に与える）。
/// `state` は RiichiEnv のその局の今の状態（局の終わりの状態で返る）、`their_events` はその局の RiichiEnv のイベント
#[allow(clippy::too_many_arguments)]
pub(crate) fn lockstep(
    h: &mut Harness,
    rules: &Rules,
    gid: &str,
    rk: (usize, usize),
    k: &mut Kyoku,
    state: &mut Value,
    their_events: &mut Vec<Value>,
    player: &mut dyn Player,
    out: &mut GameOutcome,
) {
    let fail = |out: &mut GameOutcome, v: Value| {
        if out.mismatch.is_none() {
            out.mismatch = Some(v);
        }
    };
    let mut guard = 0;
    while out.mismatch.is_none() {
        guard += 1;
        assert!(guard < 2000, "too many steps");
        let seats: BTreeMap<u8, Vec<String>> = state["seats"]
            .as_object()
            .map(|o| {
                o.iter()
                    .map(|(s, v)| {
                        let l: Vec<String> = v
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|x| x.as_str().unwrap().to_string())
                            .collect();
                        (s.parse::<u8>().unwrap(), l)
                    })
                    .collect()
            })
            .unwrap_or_default();
        // 局が終わったか（1局戦なら対局の終わり。半荘なら次の局が始まった）
        let their_done = state["kyoku_over"].as_bool().unwrap_or(false);
        if k.is_done() && their_done {
            break;
        }
        if their_done && !k.is_done() {
            fail(
                out,
                json!({"item": "kyoku_end", "ours_done": false, "riichienv_done": true,
                                  "ours_tail": tail_of(&our_flow(k.events())), "riichienv_tail": tail_of(&their_flow(their_events)),
                                  "ours_flow": our_flow(k.events()), "riichienv_flow": their_flow(their_events),
                                  "ours_live": k.live_remaining(), "rk": [rk.0, rk.1],
                                  "ours_decisions": k.decisions().iter().map(|d| json!([d.seat, d.choices.iter().map(|c| c.to_string()).collect::<Vec<_>>()])).collect::<Vec<_>>(),
                                  "hands": (0..rules.table.num_players).map(|s| k.concealed(s).iter().map(|t| t.to_string()).collect::<Vec<_>>()).collect::<Vec<_>>()}),
            );
            break;
        }
        let ours = k.decisions().to_vec();
        if ours.is_empty() && k.is_done() && !seats.values().all(|l| l.len() == 1) {
            fail(
                out,
                json!({"item": "kyoku_end", "ours_done": true, "riichienv_done": false, "riichienv_seats": seats,
                                  "ours_tail": tail_of(&our_flow(k.events())), "riichienv_tail": tail_of(&their_flow(their_events))}),
            );
            break;
        }
        let drawn = state["drawn"].as_str().map(String::from);
        // mj-core は選択肢が1つの場面（立直後のツモ切りなど）を自動で進めるので、RiichiEnv が選択肢1つの席だけを
        // 待っていて、RiichiEnv の流れが mj-core より遅れていれば、RiichiEnv だけを先に進める
        let behind = flow_no_dora(&their_flow(their_events)).len()
            < flow_no_dora(&our_flow(k.events())).len();
        if !seats.is_empty() && seats.values().all(|l| l.len() == 1) && behind {
            let mut m = serde_json::Map::new();
            for (s, l) in &seats {
                m.insert(s.to_string(), request_of_canon(&l[0], drawn.as_deref()));
            }
            *state = h.ask(json!({"op": "game_step", "game": gid, "actions": m}));
            if let Some(e) = state.get("error") {
                fail(
                    out,
                    json!({"item": "riichienv_rejected", "error": e, "actions": m}),
                );
                break;
            }
            their_events.extend(state["events"].as_array().cloned().unwrap_or_default());
            continue;
        }
        let mut acts_theirs = serde_json::Map::new();
        // RiichiEnv で選択肢が1つで、mj-core に判断ポイントがない席は自動で進める
        for (s, l) in &seats {
            if l.len() == 1 && !ours.iter().any(|d| d.seat == *s) {
                acts_theirs.insert(s.to_string(), request_of_canon(&l[0], drawn.as_deref()));
            }
        }
        let their_multi: BTreeSet<u8> = seats
            .iter()
            .filter(|(_, l)| l.len() > 1)
            .map(|(s, _)| *s)
            .collect();
        let our_seats: BTreeSet<u8> = ours.iter().map(|d| d.seat).collect();
        if their_multi.difference(&our_seats).next().is_some() {
            fail(
                out,
                json!({"item": "decision_seats", "ours": our_seats, "riichienv": seats, "flow": our_flow(k.events())}),
            );
            break;
        }
        let mut acts_ours = Vec::new();
        let picks = player.act(k, &ours);
        let mut reach_seat: Option<(u8, Action, BTreeSet<String>)> = None;
        for d in &ours {
            out.decisions += 1;
            let mine: BTreeSet<String> = d.choices.iter().map(canon).collect();
            let theirs: BTreeSet<String> = seats
                .get(&d.seat)
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .collect();
            // RiichiEnv で選択肢が1つ（自動）でも、mj-core が2つ以上なら食い違い
            if mine != theirs && !(theirs.is_empty() && mine.len() == 1) {
                let tail: Vec<Value> = their_events.iter().rev().take(8).rev().cloned().collect();
                fail(
                    out,
                    json!({"item": "choices", "seat": d.seat, "ours": mine, "riichienv": theirs,
                                      "riichienv_seats": seats, "riichienv_events_tail": tail,
                                      "flow": our_flow(k.events())}),
                );
                break;
            }
            let a = picks
                .iter()
                .find(|(s, _)| *s == d.seat)
                .map(|(_, a)| *a)
                .expect("player answers every decision");
            if let Action::Reach { .. } = a {
                let tiles: BTreeSet<String> = d
                    .choices
                    .iter()
                    .filter_map(|c| match c {
                        Action::Reach { tile, .. } => Some(format!("dahai:{tile}")),
                        _ => None,
                    })
                    .collect();
                reach_seat = Some((d.seat, a, tiles));
                acts_theirs.insert(d.seat.to_string(), json!({"type": "reach"}));
            } else {
                acts_theirs.insert(d.seat.to_string(), request(&a));
            }
            acts_ours.push((d.seat, a));
        }
        if out.mismatch.is_some() {
            break;
        }
        *state = h.ask(json!({"op": "game_step", "game": gid, "actions": acts_theirs}));
        if let Some(e) = state.get("error") {
            fail(
                out,
                json!({"item": "riichienv_rejected", "error": e, "actions": acts_theirs,
                                  "flow": our_flow(k.events())}),
            );
            break;
        }
        their_events.extend(state["events"].as_array().cloned().unwrap_or_default());
        if let Some((s, a, tiles)) = reach_seat {
            // 立直の後の打牌の選択肢（立直できる牌）を比べてから、打牌を送る
            let theirs: BTreeSet<String> = state["seats"][s.to_string()]
                .as_array()
                .map(|v| v.iter().map(|x| x.as_str().unwrap().to_string()).collect())
                .unwrap_or_default();
            if theirs != tiles {
                fail(
                    out,
                    json!({"item": "riichi_discards", "seat": s, "ours": tiles, "riichienv": theirs}),
                );
                break;
            }
            let mut m = serde_json::Map::new();
            m.insert(s.to_string(), request(&a));
            *state = h.ask(json!({"op": "game_step", "game": gid, "actions": m}));
            if let Some(e) = state.get("error") {
                fail(out, json!({"item": "riichienv_rejected", "error": e}));
                break;
            }
            their_events.extend(state["events"].as_array().cloned().unwrap_or_default());
        }
        if let Err(e) = k.step(&acts_ours) {
            panic!("our engine rejected the bot's action: {e}");
        }
    }
}

/// RiichiEnv の局の始まりの状態から、配牌後の 69 枚（4 人は 84 枚。親の第1ツモを末尾に足したもの）・各席の配牌（親の第1ツモを除く）・親
pub(crate) fn start_info(st: &Value) -> (Vec<Tile>, Vec<Vec<Tile>>, u8) {
    let mut wall: Vec<Tile> = st["wall"]
        .as_array()
        .expect("wall")
        .iter()
        .map(|v| tile_of_id(v.as_u64().expect("id")))
        .collect();
    let drawn_id = st["drawn_id"].as_u64().expect("oya drew");
    wall.push(tile_of_id(drawn_id));
    let oya = st["oya"].as_u64().expect("oya") as u8;
    let hands: Vec<Vec<Tile>> = st["hands"]
        .as_array()
        .expect("hands")
        .iter()
        .enumerate()
        .map(|(s, hv)| {
            let mut ids: Vec<u64> = hv
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_u64().unwrap())
                .collect();
            if s == usize::from(oya)
                && let Some(i) = ids.iter().position(|&x| x == drawn_id)
            {
                ids.remove(i);
            }
            let mut t: Vec<Tile> = ids.into_iter().map(tile_of_id).collect();
            t.sort();
            t
        })
        .collect();
    (wall, hands, oya)
}

#[cfg(test)]
mod tests {
    use super::*;
    use mj_core::rules::presets;
    use mj_core::wall::{tile_multiset, uniform_below};
    use rand_chacha::ChaCha8Rng;
    use rand_core::SeedableRng;

    /// [`our_wall`] と [`riichienv_wall`] が逆どうし：RiichiEnv の並び `T`（配牌後）から作った牌山を RiichiEnv の 108 枚・136 枚に
    /// 戻すと、引かれる位置（通常のツモ・嶺上ツモ・めくる表示牌）の牌と配牌が元と同じ（三麻と 4 人、YONMA_PLAN の Y2）
    #[test]
    fn the_wall_round_trips_for_three_and_four_players() {
        for (rules, n) in [
            (presets::tenhou_sanma(), 3usize),
            (presets::tenhou_yonma(), 4),
        ] {
            let (l, s) = layout(n);
            for seed in 0..20u64 {
                let mut tiles = tile_multiset(&rules.tiles);
                assert_eq!(tiles.len(), l + 13 * n);
                let mut rng = ChaCha8Rng::seed_from_u64(seed);
                for i in (1..tiles.len()).rev() {
                    let j = uniform_below(&mut rng, (i + 1) as u32) as usize;
                    tiles.swap(i, j);
                }
                let hands: Vec<Vec<Tile>> =
                    tiles[..13 * n].chunks(13).map(|c| c.to_vec()).collect();
                let t = &tiles[13 * n..];
                let oya = (seed % n as u64) as u8;
                for (r, k) in [(0, 0), (1, 0), (1, 1), (s, 4.min(s))] {
                    let w = our_wall(t, hands.clone(), r, k);
                    let mut ids = riichienv_wall(&w, oya, r, k);
                    assert_eq!(ids.len(), l + 13 * n);
                    ids.reverse();
                    let internal: Vec<Tile> = ids.into_iter().map(tile_of_id).collect();
                    for i in 0..l - 14 - r {
                        assert_eq!(internal[l - 1 - i], t[l - 1 - i], "n {n} draw {i}");
                    }
                    for j in 0..r {
                        assert_eq!(internal[j], t[j], "n {n} rinshan {j}");
                    }
                    for i in 0..=k {
                        assert_eq!(internal[s + 2 * i], t[s + 2 * i], "n {n} dora {i}");
                        assert_eq!(internal[s + 1 + 2 * i], t[s + 1 + 2 * i], "n {n} ura {i}");
                    }
                    // 配る順（親から 4 枚ずつ 3 周、1 枚ずつ 1 周）
                    let mut got = vec![Vec::new(); n];
                    let mut d = 0usize;
                    for cnt in [4, 4, 4, 1] {
                        for idx in 0..n {
                            for _ in 0..cnt {
                                got[(idx + usize::from(oya)) % n]
                                    .push(internal[l + 13 * n - 1 - d]);
                                d += 1;
                            }
                        }
                    }
                    assert_eq!(got, hands, "n {n} hands");
                }
            }
        }
    }
}
