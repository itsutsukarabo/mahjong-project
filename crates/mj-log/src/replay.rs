//! 牌譜をエンジンで再生する：牌譜のイベントから各判断ポイントの行動を読み取り、
//! エンジンが同じイベント列を出すことと、注釈が判断ポイントを指していることを確かめる（LOG_FORMAT §6）。
//!
//! 読み取りの規則（判断ポイントの直前のイベントの、次のイベントで決まる）：
//! - 手番：`dahai` → 打牌、`reach`→`dahai` → 立直、`ankan`/`kakan`/`kita` → それぞれ、
//!   `hora`（ツモ）→ ツモ和了、`ryukyoku`（九種九牌）→ 九種九牌
//! - 応答：その席の `hora` → ロン、その席の `pon`/`chi`/`daiminkan` → 鳴き、それ以外は見送り
//!   （ノーテン宣言ありで、流局の `tenpai` がその席で false なのに聴牌なら「見送ってノーテン」）

use crate::{LogError, event_key};
use mj_core::action::Action;
use mj_core::kyoku::{Decision, Kyoku, KyokuSetup, SpeedDecision, Submit};
use mj_core::tile::Tile;
use mj_core::wall::Wall;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;

fn err<T>(m: impl Into<String>) -> Result<T, LogError> {
    Err(LogError(m.into()))
}

fn tile(v: &Value) -> Result<Tile, LogError> {
    v.as_str()
        .ok_or_else(|| LogError(format!("not a tile: {v}")))?
        .parse()
        .map_err(|e| LogError(format!("{e}")))
}

fn tiles(v: &Value) -> Result<Vec<Tile>, LogError> {
    v.as_array()
        .ok_or_else(|| LogError(format!("not a tile list: {v}")))?
        .iter()
        .map(tile)
        .collect()
}

/// 全情報版の牌譜の `kyoku_start` のイベント（JSON）から、局を始める状態（[`KyokuSetup`]：場・持ち点・配牌・牌山）を作る。
/// [`replay`] とフロント（mj-wasm）が同じ組み立てを使う（2026-12-11。mj-core の `Wall`・`KyokuSetup` に欄が増えても、直すのはここ 1 か所）。
/// 牌山（`wall`）のない牌譜（席視点版・公開情報版）はエラー
pub fn kyoku_setup(ks: &Value) -> Result<KyokuSetup, LogError> {
    if ks["wall"].is_null() {
        return err("the log has no wall (not the full-information version)");
    }
    let wind = tile(&ks["bakaze"])?.kind().index() - 27;
    let wall = Wall::new(
        ks["tehais"]
            .as_array()
            .ok_or_else(|| LogError("tehais".into()))?
            .iter()
            .map(tiles)
            .collect::<Result<_, _>>()?,
        tiles(&ks["wall"]["pile"])?,
        tiles(&ks["wall"]["dora_indicators"])?,
        tiles(&ks["wall"]["ura_indicators"])?,
    )
    // 段 F1-1b：嶺上牌の別の列（fixed_rinshan の牌譜だけ。ないときは空。LOG_FORMAT §4.2.1）
    .with_rinshan(if ks["wall"]["rinshan"].is_null() {
        Vec::new()
    } else {
        tiles(&ks["wall"]["rinshan"])?
    });
    Ok(KyokuSetup::new(
        wind as u8,
        ks["kyoku"].as_u64().unwrap_or(1) as u8 - 1,
        ks["honba"].as_u64().unwrap_or(0) as u32,
        ks["kyotaku"].as_u64().unwrap_or(0) as u32,
        ks["oya"].as_u64().unwrap_or(0) as u8,
        serde_json::from_value(ks["scores"].clone())
            .map_err(|e| LogError(format!("scores: {e}")))?,
        wall,
    ))
}

/// 判断ポイント1つ（局、直前のイベント、席、選択肢、選んだ行動）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReplayedDecision {
    pub kyoku_idx: i64,
    pub event_idx: u64,
    pub seat: u8,
    pub choices: Vec<Action>,
    pub chosen: Action,
    /// 応答の判断で、ほかの席のロン・鳴きが先に決まったため、この席の選んだ行動が牌譜から分からない（ロン以外のどれでもあり得る）。
    /// 例：ポンを選んだが、ほかの席のロンが優先された。`chosen` は見送りとして再生する
    pub hidden: bool,
    /// 「フィーバーリーチ」になる立直の候補（注釈の `fever_reaches`）。フィーバーのないルールでは None
    pub fever_reaches: Option<Value>,
}

/// 選択肢のうち「フィーバーリーチ」になるもの：`{"reach:9s": {"double": false}}`（LOG_FORMAT §6、GAME_PROTOCOL §5.7）。
/// 1 つもなければ空、フィーバーの発動の条件がないルールでは None。なるかは宣言の印・発動と同じ `Kyoku::fever_reach`
pub fn fever_reaches(k: &Kyoku, seat: u8, choices: &[Action]) -> Option<Value> {
    k.rules().fever.enabled().then(|| {
        let marks = choices.iter().filter_map(|a| {
            let double = k.fever_reach(seat, *a)?;
            Some((a.to_string(), json!({"double": double})))
        });
        Value::Object(marks.collect())
    })
}

/// D-146 の欄（`kita`・`ankan`・`kakan` の `tsumogiri`）。学習の道具の再生では比べない（D-147）
const EXT_FIELD: &str = "tsumogiri";

fn has_ext_field(e: &Value) -> bool {
    matches!(e["type"].as_str(), Some("kita" | "ankan" | "kakan"))
}

/// 全情報版の牌譜を局ごとに再生する（各局は `kyoku_start` の状態と牌山から始める。途中で打ち切った牌譜も扱える）。
/// エンジンのイベントが牌譜と食い違えばエラー。
///
/// D-146・D-147：`kita`・`ankan`・`kakan` の `tsumogiri` は比べない（欄のない v0.5 以前の牌譜も、欄の値が何でも、同じ判断ポイントと
/// 選択肢になる）。北抜きは、牌譜の欄が人の選べる北抜き（D-148）なら、その北で再生する（局の状態はどちらでも同じ）。
/// 欄の値まで確かめるときは [`replay_strict`]
pub fn replay(events: &[Value]) -> Result<Vec<ReplayedDecision>, LogError> {
    replay_inner(events, false)
}

/// [`replay`] に加えて、牌譜に `tsumogiri` の欄があれば、エンジンが出す値と同じかも確かめる（D-146 のテスト・牌譜の検査用）
pub fn replay_strict(events: &[Value]) -> Result<Vec<ReplayedDecision>, LogError> {
    replay_inner(events, true)
}

fn replay_inner(events: &[Value], strict: bool) -> Result<Vec<ReplayedDecision>, LogError> {
    let gs = events.first().ok_or_else(|| LogError("empty log".into()))?;
    let rules = crate::start_rules(gs["format_version"].as_str(), &gs["rules"])?;
    let rules = Arc::new(rules);
    let old_fever = gs["format_version"] == crate::FORMAT_VERSION_FEVER_OLD;
    // 局ごとに分ける（kyoku_idx で突き合わせる）
    let mut kyokus: BTreeMap<i64, Vec<&Value>> = BTreeMap::new();
    for e in events {
        let (_, k, _) = event_key(e)?;
        if k >= 0 {
            kyokus.entry(k).or_default().push(e);
        }
    }
    let mut out = Vec::new();
    for (&ki, log) in &kyokus {
        let ks = log[0];
        if ks["type"] != "kyoku_start" {
            return err(format!("kyoku {ki} does not start with kyoku_start"));
        }
        let setup = kyoku_setup(ks)?;
        let mut k = Kyoku::new(rules.clone(), setup);
        while !k.is_done() {
            // スピードアップモードの打牌の窓（今の卓にはない）
            if let Some(w) = k.speed_window() {
                speed_window(&mut k, w, log, ki, &mut out)?;
                continue;
            }
            let ds: Vec<Decision> = k.decisions().to_vec();
            let produced = k.events().len();
            // 判断ポイントの直前のイベント＝エンジンが出した最後のイベント
            let last = produced - 1;
            let mut acts = Vec::new();
            // 応答（鳴き・ロン・見送り）を決めるイベントは、立直の成立（`reach_accepted`）や後めくりのドラ（`dora`）の後にあることがある
            // （立直の宣言牌をポン：dahai → reach_accepted → pon）。手番の判断は次のイベントそのもの
            let mut resp = produced;
            while log
                .get(resp)
                .is_some_and(|e| e["type"] == "reach_accepted" || e["type"] == "dora")
            {
                resp += 1;
            }
            for d in &ds {
                let is_turn = d
                    .choices
                    .iter()
                    .any(|a| matches!(a, Action::Dahai { .. } | Action::Reach { .. }));
                let at = if is_turn { produced } else { resp };
                let a = read_action(d, log.get(at), log.get(at + 1))?;
                // ほかの席のロン・鳴きで決まった応答（この席の行動は牌譜に残らない）
                let hidden = !is_turn
                    && a == Action::Pass
                    && log.get(at).is_some_and(|e| {
                        matches!(
                            e["type"].as_str(),
                            Some("hora" | "pon" | "chi" | "daiminkan")
                        ) && e["actor"].as_u64() != Some(u64::from(d.seat))
                    });
                if !d.choices.contains(&a) {
                    return err(format!(
                        "kyoku {ki} event {last}: seat {} chose {a}, not among engine choices",
                        d.seat
                    ));
                }
                out.push(ReplayedDecision {
                    kyoku_idx: ki,
                    event_idx: last as u64,
                    seat: d.seat,
                    choices: d.choices.clone(),
                    chosen: a,
                    hidden,
                    fever_reaches: fever_reaches(&k, d.seat, &d.choices),
                });
                // D-148：牌譜の北抜きの欄が、人の選べる北（ツモった北・手牌の北）なら、その北で再生する。判断ポイントの記録は `Kita` のまま
                let play = match (a, log.get(at).and_then(|e| e[EXT_FIELD].as_bool())) {
                    (Action::Kita, Some(t)) if k.kita_choice_ok(d.seat, t) => {
                        Action::KitaFrom { tsumogiri: t }
                    }
                    // 牌ごとの抜きドラも同じ（フィーバー）
                    (Action::KitaTile(kind), Some(t)) if k.nuki_choice_ok(d.seat, kind, t) => {
                        Action::nuki_from(kind, t)
                    }
                    // 牌の設定の卓の牌を持つ抜きも同じ（段 2 の T4e）
                    (Action::KitaPai(pai), Some(t)) if k.nuki_pai_choice_ok(d.seat, pai, t) => {
                        Action::KitaPaiFrom {
                            tile: pai,
                            tsumogiri: t,
                        }
                    }
                    _ => a,
                };
                acts.push((d.seat, play));
            }
            k.step(&acts).map_err(|e| LogError(format!("{e}")))?;
        }
        // エンジンのイベントと牌譜のイベントを比べる（牌山の塩・コミットと共通フィールドを除く）
        let eng = k.events();
        let bodies = crate::write::kyoku_bodies(eng);
        if eng.len() != log.len() {
            return err(format!(
                "kyoku {ki}: engine has {} events, log has {}",
                eng.len(),
                log.len()
            ));
        }
        for (ei, (mine, l)) in bodies.into_iter().zip(log).enumerate() {
            let mut mine = mine;
            let mut theirs = (*l).clone();
            // D-146：欄を比べるのは strict で、牌譜に欄があるときだけ
            if has_ext_field(&theirs) && !(strict && theirs.get(EXT_FIELD).is_some()) {
                for o in [mine.as_object_mut(), theirs.as_object_mut()]
                    .into_iter()
                    .flatten()
                {
                    o.remove(EXT_FIELD);
                }
            }
            // 0.7 の牌譜の `reach` には宣言の印がない
            if old_fever
                && theirs["type"] == "reach"
                && theirs.get("fever").is_none()
                && let Some(o) = mine.as_object_mut()
            {
                o.shift_remove("fever");
            }
            if let Some(o) = theirs.as_object_mut() {
                for key in [
                    "game_id",
                    "kyoku_idx",
                    "event_idx",
                    "wall_salt",
                    "wall_commit",
                ] {
                    o.remove(key);
                }
            }
            if mine != theirs {
                return err(format!(
                    "kyoku {ki} event {ei}: engine {mine} != log {theirs}"
                ));
            }
        }
    }
    Ok(out)
}

/// スピードアップモードの打牌の窓 `w` を、牌譜の並びから作り直した受け付けの列で進める（設計 §7.3）。
/// 次の行が Y の通常のツモなら：Y の見送り → DrawOpen（並べて進める窓なら Y がツモる）→ まだなら、ほかの人の見送り。
/// そうでなければ、窓の判断ポイントの答えを次の行（立直の成立・後めくりのドラを飛ばす）から読み、見送りを先に、ロン・鳴きを後に渡す。
/// 全員が決めても閉じなければ DrawOpen
fn speed_window(
    k: &mut Kyoku,
    w: u32,
    log: &[&Value],
    ki: i64,
    out: &mut Vec<ReplayedDecision>,
) -> Result<(), LogError> {
    let produced = k.events().len();
    let n = u64::from(k.rules().table.num_players);
    // 窓の番号は、打牌の後のエンジンの最後のイベント（打牌か、その後の後めくりのドラ）
    let discarder = log[..=(w as usize).min(log.len() - 1)]
        .iter()
        .rev()
        .find(|e| e["type"] == "dahai")
        .and_then(|e| e["actor"].as_u64())
        .ok_or_else(|| LogError(format!("kyoku {ki} event {w}: no discard")))?;
    let y = ((discarder + 1) % n) as u8;
    let ds = k.speed_decisions();
    let next = log.get(produced);
    let y_tsumo = k.draw_open_window() == Some(w)
        && next.is_some_and(|e| {
            e["type"] == "tsumo"
                && e["actor"].as_u64() == Some(u64::from(y))
                && e["rinshan"].as_bool() != Some(true)
        });
    let sub = |k: &mut Kyoku, s: Submit| {
        k.submit(s)
            .map_err(|e| LogError(format!("kyoku {ki} event {w}: {s:?} {e:?}")))
    };
    let mut record = |k: &Kyoku, d: &SpeedDecision, a: Action, hidden: bool| {
        out.push(ReplayedDecision {
            kyoku_idx: ki,
            event_idx: u64::from(d.window),
            seat: d.seat,
            choices: d.choices.clone(),
            chosen: a,
            hidden,
            fever_reaches: fever_reaches(k, d.seat, &d.choices),
        });
    };
    if y_tsumo {
        if let Some(d) = ds.iter().find(|d| d.seat == y && d.window == w) {
            record(k, d, Action::Pass, false);
            sub(
                k,
                Submit::Act {
                    seat: y,
                    window: w,
                    action: Action::Pass,
                },
            )?;
        }
        sub(k, Submit::DrawOpen { window: w })?;
        if k.events().len() == produced {
            // 今と同じ順の窓：ほかの人も見送った
            for d in k.speed_decisions() {
                record(k, &d, Action::Pass, false);
                sub(
                    k,
                    Submit::Act {
                        seat: d.seat,
                        window: d.window,
                        action: Action::Pass,
                    },
                )?;
            }
        }
        if k.events().len() == produced {
            return err(format!("kyoku {ki} event {w}: the next draw did not come"));
        }
        return Ok(());
    }
    let mut r = produced;
    while log
        .get(r)
        .is_some_and(|e| e["type"] == "reach_accepted" || e["type"] == "dora")
    {
        r += 1;
    }
    let mut acts: Vec<(SpeedDecision, Action)> = Vec::new();
    for d in ds.into_iter().filter(|d| d.window == w) {
        let dec = Decision {
            seat: d.seat,
            choices: d.choices.clone(),
        };
        let a = read_action(&dec, log.get(r), log.get(r + 1))?;
        if !d.choices.contains(&a) {
            return err(format!(
                "kyoku {ki} event {w}: seat {} chose {a}, not among engine choices",
                d.seat
            ));
        }
        acts.push((d, a));
    }
    // 見送りを先に（ロン・鳴きは後）
    acts.sort_by_key(|(_, a)| !matches!(a, Action::Pass | Action::PassNoten));
    for (d, a) in acts {
        let hidden = a == Action::Pass
            && log.get(r).is_some_and(|e| {
                matches!(
                    e["type"].as_str(),
                    Some("hora" | "pon" | "chi" | "daiminkan")
                ) && e["actor"].as_u64() != Some(u64::from(d.seat))
            });
        record(k, &d, a, hidden);
        sub(
            k,
            Submit::Act {
                seat: d.seat,
                window: w,
                action: a,
            },
        )?;
    }
    if k.speed_window() == Some(w) && k.draw_open_window() == Some(w) {
        sub(k, Submit::DrawOpen { window: w })?;
    }
    if k.speed_window() == Some(w) && k.events().len() == produced {
        return err(format!(
            "kyoku {ki} event {w}: the discard window does not close from the log"
        ));
    }
    Ok(())
}

fn read_action(
    d: &Decision,
    next: Option<&&Value>,
    next2: Option<&&Value>,
) -> Result<Action, LogError> {
    let seat = u64::from(d.seat);
    let Some(e) = next else {
        return err("log ended before the engine");
    };
    let actor = e["actor"].as_u64();
    let typ = e["type"].as_str().unwrap_or("");
    let is_turn = d
        .choices
        .iter()
        .any(|a| matches!(a, Action::Dahai { .. } | Action::Reach { .. }));
    if is_turn {
        if actor != Some(seat) && typ != "ryukyoku" {
            return err(format!("turn of seat {seat} but next event is {e}"));
        }
        return Ok(match typ {
            "dahai" => Action::Dahai {
                tile: tile(&e["pai"])?,
                tsumogiri: e["tsumogiri"].as_bool().unwrap_or(false),
            },
            "reach" => {
                let n = next2.ok_or_else(|| LogError("reach without dahai".into()))?;
                Action::Reach {
                    tile: tile(&n["pai"])?,
                    tsumogiri: n["tsumogiri"].as_bool().unwrap_or(false),
                }
            }
            "ankan" => Action::Ankan(tiles(&e["consumed"])?[0].kind()),
            "kakan" => Action::Kakan(tile(&e["pai"])?),
            "kita" => {
                let t = tile(&e["pai"])?;
                // 牌の設定 `tiles.set` の卓（版 1.0 の牌譜だけ。段 2 の T4e、CUSTOM_TILES_PLAN §5.5）：エンジンが牌を持つ抜き `KitaPai` を
                // 出している時だけ、その牌で読む（色の付いた牌 `Ng` なども）。今の形の卓の選択肢には `KitaPai` が出ないので、今の牌譜の読み方は変わらない
                if d.choices.contains(&Action::KitaPai(t)) {
                    return Ok(Action::KitaPai(t));
                }
                let a = Action::nuki(t.kind());
                if t != Tile::nuki(t.kind()) {
                    return err(format!("cannot read a nuki tile from {e}"));
                }
                a
            }
            "hora" => Action::Tsumo,
            "ryukyoku" if e["reason"] == "kyushu_kyuhai" => Action::Kyushu,
            _ => return err(format!("cannot read a turn action from {e}")),
        });
    }
    // 応答
    let call = |t: &str| -> Result<Option<Action>, LogError> {
        if typ == t && actor == Some(seat) {
            let c = tiles(&e["consumed"])?;
            return Ok(Some(match t {
                "pon" => Action::Pon(c[0], c[1]),
                "chi" => Action::Chi(c[0], c[1]),
                _ => Action::Daiminkan,
            }));
        }
        Ok(None)
    };
    if typ == "hora" && actor == Some(seat) {
        return Ok(Action::Ron);
    }
    // 全員のロンの途中流局（draws.all_ron）：放銃者のほかの全員がロンを選んだ。牌譜には hora が残らない。
    // 河底の宣言（下）より先に読む（前は見送りとして読み、牌が尽きた流局か次のツモになって食い違った）
    if typ == "ryukyoku" && e["reason"] == "all_ron" && d.choices.contains(&Action::Ron) {
        return Ok(Action::Ron);
    }
    // 同時のロン：2人目以降の hora は次の次以降にある
    if typ == "hora"
        && next2.is_some_and(|n| n["type"] == "hora" && n["actor"].as_u64() == Some(seat))
    {
        return Ok(Action::Ron);
    }
    for t in ["pon", "chi", "daiminkan"] {
        if let Some(a) = call(t)? {
            return Ok(a);
        }
    }
    if d.choices.contains(&Action::PassNoten) || d.choices.contains(&Action::DeclareNoten) {
        // 河底：流局の tenpai で宣言を読む
        let tenpai = e["tenpai"][d.seat as usize].as_bool().unwrap_or(true);
        if d.choices.contains(&Action::DeclareNoten) {
            return Ok(if tenpai {
                Action::DeclareTenpai
            } else {
                Action::DeclareNoten
            });
        }
        return Ok(if tenpai {
            Action::Pass
        } else {
            Action::PassNoten
        });
    }
    Ok(Action::Pass)
}

/// エンジンで再生した判断ポイントと注釈を突き合わせる：注釈のキーが判断ポイントで、
/// `decision` がそこで選ばれた行動、`choices` があればエンジンの選択肢と同じであること。
pub fn check_annotations(
    annotations: &[Value],
    decisions: &[ReplayedDecision],
) -> Result<usize, LogError> {
    for a in annotations {
        let (_, k, e) = event_key(a)?;
        let seat = a["seat"].as_u64().unwrap_or(u64::MAX);
        let d = decisions
            .iter()
            .find(|d| d.kyoku_idx == k && d.event_idx == e && u64::from(d.seat) == seat)
            .ok_or_else(|| {
                LogError(format!(
                    "annotation {k}/{e}/seat {seat} is not a decision point"
                ))
            })?;
        // ほかの席が先に決めた応答は、ロン以外の選択肢のどれでもよい（ロンなら牌譜に hora が残る）
        let ok_hidden = d.hidden
            && d.choices.iter().any(|c| {
                *c != Action::Ron && a["decision"].as_str() == Some(c.to_string().as_str())
            });
        if !ok_hidden && a["decision"].as_str() != Some(d.chosen.to_string().as_str()) {
            return err(format!(
                "annotation {k}/{e}/seat {seat}: decision {} != replay {}",
                a["decision"], d.chosen
            ));
        }
        if let Some(c) = a.get("choices") {
            let want: Vec<String> = d.choices.iter().map(|x| x.to_string()).collect();
            let got: Vec<String> =
                serde_json::from_value(c.clone()).map_err(|e| LogError(format!("{e}")))?;
            if got != want {
                return err(format!(
                    "annotation {k}/{e}/seat {seat}: choices {got:?} != engine {want:?}"
                ));
            }
        }
        if let Some(f) = a.get("fever_reaches")
            && Some(f) != d.fever_reaches.as_ref()
        {
            return err(format!(
                "annotation {k}/{e}/seat {seat}: fever_reaches {f} != engine {:?}",
                d.fever_reaches
            ));
        }
    }
    Ok(annotations.len())
}
