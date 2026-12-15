//! D-146：北抜き・暗槓・加槓の「ツモった牌を使ったか」（`tsumogiri`）を、全情報版の牌譜の手牌とツモの並びから決める。
//!
//! - 暗槓：直前にツモった牌の種類が槓の種類なら使った（4 枚目はツモった牌）
//! - 加槓：直前にツモった牌の種類が加えた牌の種類なら使った（その種類の 4 枚目は 1 枚しかない）
//! - 北抜き（フィーバーの 1m・フィ萬・バ萬の抜きも同じ。抜いた牌は `pai`）：ツモった牌が抜いた牌の種類でなければ（ポンの後でツモった牌がない
//!   ときも）手牌の牌。ツモった牌がその種類で手牌にほかに同じ種類がなければツモった牌。手牌にもあるときは、牌譜からは決まらない
//!   （エンジンの選択。D-148）
//!
//! v0.5 以前の牌譜（欄がない）の暗槓・加槓に後から値を入れるのに使う（[`fill_missing`]）。学習の仕組みはこの値を使わない（D-147）

use crate::{LogError, event_key};
use serde_json::Value;

/// 牌譜から決めた値
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Derived {
    Known(bool),
    /// 抜きで、ツモった牌も抜いた牌と同じ種類・手牌にも同じ種類がある（全情報からも決まらない）
    Ambiguous,
    /// 手牌かツモの牌が見えない（席の視点の版・公開版）
    Hidden,
}

fn kind(p: &str) -> Option<usize> {
    if p == "?" {
        return None;
    }
    p.parse::<mj_core::tile::Tile>()
        .ok()
        .map(|t| t.kind().index())
}

fn take(hands: &mut [[i32; 34]], s: usize, p: &Value) {
    if let Some(k) = p.as_str().and_then(kind)
        && let Some(h) = hands.get_mut(s)
    {
        h[k] -= 1;
    }
}

/// `kita`・`ankan`・`kakan` ごとの（牌譜の中の位置, 決めた値）。局は `kyoku_idx` で分け、局の始めの配牌から数える
pub fn derive(events: &[Value]) -> Result<Vec<(usize, Derived)>, LogError> {
    const NORTH: usize = 30;
    let mut out = Vec::new();
    let mut hands: Vec<[i32; 34]> = Vec::new();
    let mut hidden = false;
    // 直前のツモ（席, 牌の種類。見えなければ None）
    let mut drawn: Option<(u64, Option<usize>)> = None;
    let mut cur_kyoku = i64::MIN;
    for (i, e) in events.iter().enumerate() {
        let (_, ki, _) = event_key(e)?;
        let ty = e["type"].as_str().unwrap_or_default();
        if ty == "kyoku_start" {
            cur_kyoku = ki;
            hidden = false;
            drawn = None;
            let th = e["tehais"]
                .as_array()
                .ok_or_else(|| LogError("tehais".into()))?;
            hands = th
                .iter()
                .map(|h| {
                    let mut c = [0i32; 34];
                    for p in h.as_array().into_iter().flatten() {
                        match p.as_str().and_then(kind) {
                            Some(k) => c[k] += 1,
                            None => hidden = true,
                        }
                    }
                    c
                })
                .collect();
            continue;
        }
        if ki != cur_kyoku || ki < 0 {
            continue;
        }
        let actor = e["actor"].as_u64();
        let seat = actor.map(|a| a as usize);
        match ty {
            "tsumo" => {
                let k = e["pai"].as_str().and_then(kind);
                if let (Some(s), Some(k)) = (seat, k) {
                    hands[s][k] += 1;
                }
                drawn = actor.map(|a| (a, k));
            }
            "dahai" => {
                if let Some(s) = seat {
                    take(&mut hands, s, &e["pai"]);
                }
                drawn = None;
            }
            "pon" | "chi" | "daiminkan" => {
                if let Some(s) = seat {
                    for p in e["consumed"].as_array().into_iter().flatten() {
                        take(&mut hands, s, p);
                    }
                }
                drawn = None;
            }
            "ankan" | "kakan" | "kita" => {
                let mine = drawn.filter(|(a, _)| Some(*a) == actor).map(|(_, k)| k);
                let target = match ty {
                    "ankan" => e["consumed"]
                        .as_array()
                        .and_then(|c| c.first())
                        .and_then(Value::as_str)
                        .and_then(kind),
                    "kakan" => e["pai"].as_str().and_then(kind),
                    // 抜いた牌（天鳳三麻・雀魂三麻はいつも北。フィーバーは 1m・フィ萬・バ萬）。`pai` のない行は北とみなす
                    _ => e["pai"].as_str().map_or(Some(NORTH), kind),
                };
                let d = match (mine, target) {
                    _ if hidden => Derived::Hidden,
                    (Some(None), _) | (_, None) => Derived::Hidden,
                    (None, _) => Derived::Known(false),
                    (Some(Some(dk)), Some(t)) => {
                        if dk != t {
                            Derived::Known(false)
                        } else if ty == "kita" && seat.is_some_and(|s| hands[s][t] >= 2) {
                            Derived::Ambiguous
                        } else {
                            Derived::Known(true)
                        }
                    }
                };
                out.push((i, d));
                if let Some(s) = seat {
                    match ty {
                        "ankan" => {
                            for p in e["consumed"].as_array().into_iter().flatten() {
                                take(&mut hands, s, p);
                            }
                        }
                        _ => take(&mut hands, s, &e["pai"]),
                    }
                }
                drawn = None;
            }
            _ => {}
        }
    }
    Ok(out)
}

/// 欄のない `ankan`・`kakan`・`kita` に、牌譜から決まる値を入れる（決まらないもの・見えないものは入れない）。入れた数を返す
pub fn fill_missing(events: &mut [Value]) -> Result<usize, LogError> {
    let d = derive(events)?;
    let mut n = 0;
    for (i, v) in d {
        if let (Derived::Known(b), Some(o)) = (v, events[i].as_object_mut())
            && !o.contains_key("tsumogiri")
        {
            o.insert("tsumogiri".into(), Value::Bool(b));
            n += 1;
        }
    }
    Ok(n)
}
