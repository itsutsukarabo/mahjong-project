//! 北抜き・暗槓・加槓で「ツモった牌を使ったか」（REPLAY_UI §5.4、D-144・D-145）。
//!
//! 牌譜に欄があれば（D-144 で学習のセッションが足す予定。名前は [`LOG_FIELD`]）それを使い、ない古い牌譜では
//! 全情報版の牌譜をエンジンで再生した卓の状態（`mj_log::view`）から決める。画面は結果を受け取って色を変えるだけで、
//! 手牌の中身を自分で数えない（原則1）。決め方：
//! - 暗槓：直前のツモの牌が槓の牌と同じ種類なら、ツモった牌を使った（同じ牌は 4 枚なので必ず決まる）。違えば手の 4 枚
//! - 加槓：直前のツモの牌が加えた牌と同じ（赤 5 も区別する）なら、ツモった牌。違えば手に持っていた牌（4 枚目は 1 枚だけ）
//! - 北抜き：直前のツモの牌が北で、そのツモの前の手牌に北がなければツモった北。ツモの牌が北でなければ手牌の北。
//!   ツモの牌が北で手牌にも北があれば「分からない」
//! - ツモの牌・手牌が見えない（公開情報版の他家）なら「分からない」
use mj_log::view::{Replay, SeatView, TableView};
use serde_json::{Value, json};
use std::collections::HashMap;

/// 牌譜の欄の名前（D-144 の案 A：docs/research/KITA_TSUMO_PLAN.md §3.1。真偽値で、true ＝ ツモった牌を使った。打牌の `tsumogiri` と同じ意味）
pub const LOG_FIELD: &str = "tsumogiri";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Used {
    Drawn,
    Hand,
    Unknown,
}

impl Used {
    fn name(self) -> &'static str {
        match self {
            Used::Drawn => "drawn",
            Used::Hand => "hand",
            Used::Unknown => "unknown",
        }
    }
}

/// 赤 5 の印を除いた種類（`5pr` → `5p`）
fn base(t: &str) -> &str {
    t.strip_suffix('r').unwrap_or(t)
}

/// 卓の状態から決める。`prev` は行動の直前のその席、`pai` は北抜き・加槓の牌、`consumed` は暗槓の 4 枚
pub fn infer(kind: &str, prev: &SeatView, pai: &str, consumed: &[String]) -> Result<Used, String> {
    let drawn = prev
        .drawn
        .as_deref()
        .ok_or_else(|| format!("{kind}: no drawn tile just before it"))?;
    if drawn == "?" {
        return Ok(Used::Unknown);
    }
    let hidden_hand = prev.hand.iter().any(|t| t == "?");
    match kind {
        "ankan" => {
            if consumed.len() != 4 || consumed.iter().any(|t| t == "?") {
                return Ok(Used::Unknown);
            }
            let k = base(&consumed[0]);
            if consumed.iter().any(|t| base(t) != k) {
                return Err(format!("ankan of different tiles {consumed:?}"));
            }
            Ok(if base(drawn) == k {
                Used::Drawn
            } else {
                Used::Hand
            })
        }
        "kakan" => {
            if pai == "?" {
                return Ok(Used::Unknown);
            }
            if drawn == pai {
                return Ok(Used::Drawn);
            }
            if !hidden_hand && !prev.hand.iter().any(|t| t == pai) {
                return Err(format!(
                    "kakan {pai}: neither drawn ({drawn}) nor in the hand"
                ));
            }
            Ok(Used::Hand)
        }
        "kita" => {
            if drawn != pai {
                if !hidden_hand && !prev.hand.iter().any(|t| t == pai) {
                    return Err(format!(
                        "kita {pai}: neither drawn ({drawn}) nor in the hand"
                    ));
                }
                return Ok(Used::Hand);
            }
            Ok(if hidden_hand || prev.hand.iter().any(|t| t == pai) {
                Used::Unknown
            } else {
                Used::Drawn
            })
        }
        _ => Err(format!("not a kita/ankan/kakan: {kind}")),
    }
}

/// 牌譜の欄（[`LOG_FIELD`]）：`(kyoku_idx, event_idx)` → 真偽値。北抜き・暗槓・加槓の行で、欄のあるものだけ
pub fn logged_fields(jsonl: &str) -> HashMap<(i32, u32), bool> {
    let mut out = HashMap::new();
    for line in jsonl.lines() {
        if !line.contains(LOG_FIELD) {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if !matches!(v["type"].as_str(), Some("kita" | "ankan" | "kakan")) {
            continue;
        }
        if let (Some(k), Some(e), Some(b)) = (
            v["kyoku_idx"].as_i64(),
            v["event_idx"].as_u64(),
            v[LOG_FIELD].as_bool(),
        ) {
            out.insert((k as i32, e as u32), b);
        }
    }
    out
}

/// 1 つの北抜き・暗槓・加槓（`states[i]` がそのイベントの直後）
fn one(
    states: &[TableView],
    i: usize,
    logged: &HashMap<(i32, u32), bool>,
) -> Result<Value, String> {
    let st = &states[i];
    let ctx = |e: String| format!("kyoku {} event {}: {e}", st.kyoku_idx, st.event_idx);
    let a = usize::from(st.actor.ok_or_else(|| ctx("no actor".into()))?);
    let prev = &states[i - 1].seats[a];
    let next = &st.seats[a];
    let kind = st.event_type.as_str();
    let (pai, consumed, meld_index, kita_index) = match kind {
        "kita" => (
            next.kita
                .last()
                .cloned()
                .ok_or_else(|| ctx("no kita".into()))?,
            Vec::new(),
            None,
            Some(next.kita.len() - 1),
        ),
        "ankan" => {
            let m = next.melds.last().ok_or_else(|| ctx("no meld".into()))?;
            (
                String::new(),
                m.consumed.clone(),
                Some(next.melds.len() - 1),
                None,
            )
        }
        _ => {
            let j = next
                .melds
                .iter()
                .enumerate()
                .position(|(j, m)| {
                    m.kind == "kakan" && prev.melds.get(j).is_some_and(|p| p.kind == "pon")
                })
                .ok_or_else(|| ctx("the kakan meld is not found".into()))?;
            let pai = next.melds[j].consumed.last().cloned().unwrap_or_default();
            (pai, Vec::new(), Some(j), None)
        }
    };
    let inferred = infer(kind, prev, &pai, &consumed).map_err(ctx)?;
    let (used, source) = match logged.get(&(st.kyoku_idx, st.event_idx)) {
        Some(&b) => {
            let u = if b { Used::Drawn } else { Used::Hand };
            if inferred != Used::Unknown && inferred != u {
                return Err(ctx(format!(
                    "the log says {} but the table says {}",
                    u.name(),
                    inferred.name()
                )));
            }
            (u, "log")
        }
        None => (inferred, "inferred"),
    };
    // 色を変える牌：北抜きは抜いた北、加槓は加えた牌、暗槓はツモった牌（赤 5 も区別する）
    let tile = match kind {
        "ankan" if used == Used::Drawn => prev.drawn.clone().unwrap_or_default(),
        "ankan" => consumed.first().cloned().unwrap_or_default(),
        _ => pai,
    };
    Ok(json!({
        "kyoku_idx": st.kyoku_idx,
        "event_idx": st.event_idx,
        "actor": a,
        "kind": kind,
        "used": used.name(),
        "source": source,
        "tile": tile,
        "meld_index": meld_index,
        "kita_index": kita_index,
    }))
}

/// 1 局の北抜き・暗槓・加槓の全部（`event_idx` の順）
pub fn drawn_uses(
    replay: &Replay,
    logged: &HashMap<(i32, u32), bool>,
    kyoku_idx: i32,
) -> Result<Vec<Value>, String> {
    let states = replay.kyoku_states(kyoku_idx)?;
    (1..states.len())
        .filter(|&i| matches!(states[i].event_type.as_str(), "kita" | "ankan" | "kakan"))
        .map(|i| one(&states, i, logged))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seat(hand: &[&str], drawn: Option<&str>) -> SeatView {
        SeatView {
            seat: 0,
            name: String::new(),
            wind: "E".into(),
            score: 35000,
            hand: hand.iter().map(|s| s.to_string()).collect(),
            drawn: drawn.map(str::to_string),
            river: Vec::new(),
            melds: Vec::new(),
            kita: Vec::new(),
            riichi: false,
        }
    }
    fn v(t: &[&str]) -> Vec<String> {
        t.iter().map(|s| s.to_string()).collect()
    }
    const H: [&str; 10] = ["1p", "1p", "2p", "3p", "9s", "9s", "E", "E", "P", "C"];

    #[test]
    fn kita_drawn_hand_and_unknown() {
        // ツモった北（手牌に北なし）
        let mut h = H.to_vec();
        h.extend(["F", "F", "1s"]);
        assert_eq!(
            infer("kita", &seat(&h, Some("N")), "N", &[]),
            Ok(Used::Drawn)
        );
        // 手牌の北（ツモは北でない）
        let mut h2 = H.to_vec();
        h2.extend(["N", "F", "1s"]);
        assert_eq!(
            infer("kita", &seat(&h2, Some("5p")), "N", &[]),
            Ok(Used::Hand)
        );
        // ツモが北で、手牌にも北：分からない
        assert_eq!(
            infer("kita", &seat(&h2, Some("N")), "N", &[]),
            Ok(Used::Unknown)
        );
        // 立直中の北抜き（手牌に北なし・ツモが北）
        let mut r = seat(&h, Some("N"));
        r.riichi = true;
        assert_eq!(infer("kita", &r, "N", &[]), Ok(Used::Drawn));
        // ツモも手牌も北でない：牌譜と卓が食い違う
        assert!(infer("kita", &seat(&h, Some("5p")), "N", &[]).is_err());
    }

    #[test]
    fn ankan_drawn_or_four_in_hand() {
        let h = [
            "1p", "1p", "1p", "2p", "3p", "4p", "9s", "9s", "9s", "E", "E", "E", "P",
        ];
        // ツモった 1p で暗槓
        assert_eq!(
            infer("ankan", &seat(&h, Some("1p")), "", &v(&["1p"; 4])),
            Ok(Used::Drawn)
        );
        // 手の 4 枚（9s を 4 枚持っていて、ツモは別の牌）
        let h4 = [
            "1p", "2p", "3p", "9s", "9s", "9s", "9s", "E", "E", "E", "P", "C", "C",
        ];
        assert_eq!(
            infer("ankan", &seat(&h4, Some("F")), "", &v(&["9s"; 4])),
            Ok(Used::Hand)
        );
        // 赤 5：ツモった赤 5 で槓
        let h5 = [
            "5p", "5p", "5p", "1s", "2s", "3s", "9s", "9s", "9s", "E", "E", "P", "P",
        ];
        assert_eq!(
            infer(
                "ankan",
                &seat(&h5, Some("5pr")),
                "",
                &v(&["5p", "5p", "5p", "5pr"])
            ),
            Ok(Used::Drawn)
        );
        // 赤 5 を手に持ち、ツモった黒の 5 で槓
        let h6 = [
            "5p", "5p", "5pr", "1s", "2s", "3s", "9s", "9s", "9s", "E", "E", "P", "P",
        ];
        assert_eq!(
            infer(
                "ankan",
                &seat(&h6, Some("5p")),
                "",
                &v(&["5p", "5p", "5p", "5pr"])
            ),
            Ok(Used::Drawn)
        );
        // 立直中の暗槓（ツモった牌で）
        let mut r = seat(&h, Some("1p"));
        r.riichi = true;
        assert_eq!(infer("ankan", &r, "", &v(&["1p"; 4])), Ok(Used::Drawn));
        // 違う牌の 4 枚は誤り
        assert!(
            infer(
                "ankan",
                &seat(&h, Some("1p")),
                "",
                &v(&["1p", "1p", "1p", "2p"])
            )
            .is_err()
        );
    }

    #[test]
    fn kakan_drawn_or_held_with_red_fives() {
        let h = ["1p", "2p", "3p", "9s", "9s", "E", "E", "P", "C", "C"];
        // ツモった牌で加槓
        assert_eq!(
            infer("kakan", &seat(&h, Some("F")), "F", &[]),
            Ok(Used::Drawn)
        );
        // 手に持っていた牌で加槓
        let mut held = h.to_vec();
        held[0] = "F";
        assert_eq!(
            infer("kakan", &seat(&held, Some("1s")), "F", &[]),
            Ok(Used::Hand)
        );
        // 赤 5：手に赤 5 を持ち、黒の 5 をツモ。加えたのは赤 5 → 手に持っていた牌
        let mut red = h.to_vec();
        red[0] = "5pr";
        assert_eq!(
            infer("kakan", &seat(&red, Some("5p")), "5pr", &[]),
            Ok(Used::Hand)
        );
        // 赤 5 をツモって加えた
        assert_eq!(
            infer("kakan", &seat(&h, Some("5pr")), "5pr", &[]),
            Ok(Used::Drawn)
        );
        // 手にも持たずツモでもない牌は誤り
        assert!(infer("kakan", &seat(&h, Some("5p")), "5pr", &[]).is_err());
    }

    #[test]
    fn hidden_tiles_are_unknown_and_no_draw_is_an_error() {
        let q = ["?"; 13];
        assert_eq!(
            infer("kita", &seat(&q, Some("?")), "N", &[]),
            Ok(Used::Unknown)
        );
        assert_eq!(
            infer("kita", &seat(&q, Some("N")), "N", &[]),
            Ok(Used::Unknown)
        );
        assert_eq!(
            infer("kakan", &seat(&q, Some("5p")), "F", &[]),
            Ok(Used::Hand)
        );
        assert!(infer("ankan", &seat(&H, None), "", &v(&["1p"; 4])).is_err());
    }

    #[test]
    fn the_log_field_wins_and_must_agree() {
        let log = [
            r#"{"game_id":"g","kyoku_idx":0,"event_idx":5,"type":"kita","actor":0,"pai":"N","tsumogiri":true}"#,
            r#"{"game_id":"g","kyoku_idx":0,"event_idx":6,"type":"dahai","actor":0,"pai":"N","tsumogiri":false}"#,
        ]
        .join("\n");
        let f = logged_fields(&log);
        assert_eq!(f.len(), 1);
        assert_eq!(f.get(&(0, 5)), Some(&true));
        // 本物の牌譜の北抜きに欄を足す：卓と同じなら欄を使い（source = log）、食い違えば誤り
        let text = fixture("rulebot.mjlog.jsonl");
        let r = Replay::from_jsonl(&text).unwrap();
        let k = r.meta().kyokus;
        let (kidx, u) = k
            .iter()
            .find_map(|k| {
                let none = HashMap::new();
                drawn_uses(&r, &none, k.kyoku_idx)
                    .unwrap()
                    .into_iter()
                    .find(|u| u["kind"] == "kita" && u["used"] != "unknown")
                    .map(|u| (k.kyoku_idx, u))
            })
            .expect("a decided kita");
        let key = (kidx, u["event_idx"].as_u64().unwrap() as u32);
        let same = HashMap::from([(key, u["used"] == "drawn")]);
        let got = drawn_uses(&r, &same, kidx).unwrap();
        let g = got
            .iter()
            .find(|x| x["event_idx"] == u["event_idx"])
            .unwrap();
        assert_eq!(
            (g["used"].clone(), g["source"].as_str()),
            (u["used"].clone(), Some("log"))
        );
        let wrong = HashMap::from([(key, u["used"] != "drawn")]);
        assert!(
            drawn_uses(&r, &wrong, kidx)
                .unwrap_err()
                .contains("the log says")
        );
    }

    /// 手元の確かめ用（CI では動かさない）：`MJ_DRAWN_SWEEP` のフォルダの下の全部の `*.mjlog.jsonl` を数える
    #[test]
    #[ignore]
    fn sweep_logs_in_a_folder() {
        let Ok(dir) = std::env::var("MJ_DRAWN_SWEEP") else {
            return;
        };
        let mut files = Vec::new();
        let mut stack = vec![std::path::PathBuf::from(dir)];
        while let Some(d) = stack.pop() {
            for e in std::fs::read_dir(&d).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() {
                    stack.push(p);
                } else if p.to_string_lossy().ends_with(".mjlog.jsonl") {
                    files.push(p);
                }
            }
        }
        let mut total: std::collections::BTreeMap<(String, String), usize> = Default::default();
        let mut skipped = 0;
        for p in &files {
            let text = std::fs::read_to_string(p).unwrap();
            let Ok(r) = Replay::from_jsonl(&text) else {
                skipped += 1;
                continue;
            };
            let logged = logged_fields(&text);
            for k in r.meta().kyokus {
                for u in drawn_uses(&r, &logged, k.kyoku_idx)
                    .unwrap_or_else(|e| panic!("{}: {e}", p.display()))
                {
                    let kind = u["kind"].as_str().unwrap().to_string();
                    let used = u["used"].as_str().unwrap().to_string();
                    if kind != "kita" {
                        assert_ne!(used, "unknown", "{}: {u}", p.display());
                    }
                    if std::env::var("MJ_DRAWN_LIST").is_ok() {
                        println!("{} {u}", p.display());
                    }
                    *total.entry((kind, used)).or_default() += 1;
                }
            }
        }
        println!("files {} (not readable {skipped}): {total:?}", files.len());
    }

    fn fixture(name: &str) -> String {
        std::fs::read_to_string(format!(
            "{}/../../web/apps/replay/public/fixtures/{name}",
            env!("CARGO_MANIFEST_DIR")
        ))
        .expect("fixture")
    }

    /// 自己対戦の牌譜（リポジトリの試験用の全部）：北抜き・暗槓・加槓の全部で判定がエラーなく出て、暗槓・加槓は必ず決まる
    #[test]
    fn every_kita_and_kan_in_the_self_play_logs() {
        let mut total: HashMap<(String, String), usize> = HashMap::new();
        for name in [
            "rulebot.mjlog.jsonl",
            "rulebot-v04.mjlog.jsonl",
            "mjpy-selfplay.mjlog.jsonl",
            "rl-u157.mjlog.jsonl",
            "rl-s2b-predict.mjlog.jsonl",
            "rl-s2b-reachpon.mjlog.jsonl",
            "yonma.mjlog.jsonl",
            "sample.mjlog.jsonl",
            "kiriage-mangan.mjlog.jsonl",
            "rl-ankan-hand.mjlog.jsonl",
            "rl-ankan-red.mjlog.jsonl",
            "rl-ankan-riichi.mjlog.jsonl",
            "rl-kakan-red.mjlog.jsonl",
            "rl-kita-riichi.mjlog.jsonl",
        ] {
            let text = fixture(name);
            let r = Replay::from_jsonl(&text).expect(name);
            let logged = logged_fields(&text);
            for k in r.meta().kyokus {
                for u in
                    drawn_uses(&r, &logged, k.kyoku_idx).unwrap_or_else(|e| panic!("{name}: {e}"))
                {
                    let kind = u["kind"].as_str().unwrap().to_string();
                    let used = u["used"].as_str().unwrap().to_string();
                    if kind != "kita" {
                        assert_ne!(used, "unknown", "{name}: {u}");
                    }
                    *total.entry((kind, used)).or_default() += 1;
                }
            }
        }
        // 試験用の牌譜には、どの種類も少なくとも 1 つある
        for kind in ["kita", "ankan", "kakan"] {
            assert!(
                total.keys().any(|(k, _)| k == kind),
                "no {kind} in the fixtures: {total:?}"
            );
        }
        assert!(
            total.contains_key(&("kita".into(), "drawn".into())),
            "{total:?}"
        );
        assert!(
            total.contains_key(&("kita".into(), "hand".into())),
            "{total:?}"
        );
    }

    /// 試験用の牌譜の決まった場面（REPLAY_UI §5.4 の表）：(牌譜, 局, event_idx, 種類, 使った牌, 色を変える牌)
    #[test]
    fn known_scenes_in_the_fixtures() {
        let cases = [
            ("rulebot.mjlog.jsonl", 0, 6, "kita", "drawn", "N"),
            ("rulebot.mjlog.jsonl", 0, 4, "kita", "hand", "N"),
            ("mjpy-selfplay.mjlog.jsonl", 7, 58, "kita", "unknown", "N"),
            ("mjpy-selfplay.mjlog.jsonl", 3, 90, "kakan", "drawn", "P"),
            ("yonma.mjlog.jsonl", 0, 108, "kakan", "hand", "4p"),
            ("yonma.mjlog.jsonl", 5, 86, "ankan", "drawn", "5p"),
            // 手の 4 枚で暗槓（赤 5 を含む）・ツモった赤 5 で暗槓・手に持っていた赤 5 で加槓
            ("rl-ankan-hand.mjlog.jsonl", 0, 54, "ankan", "hand", "5sr"),
            ("rl-ankan-red.mjlog.jsonl", 0, 32, "ankan", "drawn", "5sr"),
            ("rl-kakan-red.mjlog.jsonl", 0, 66, "kakan", "hand", "5pr"),
            // 立直中の暗槓・北抜き（ツモった牌だけ）
            ("rl-ankan-riichi.mjlog.jsonl", 0, 54, "ankan", "drawn", "1p"),
            ("rl-kita-riichi.mjlog.jsonl", 0, 38, "kita", "drawn", "N"),
        ];
        for (name, k, e, kind, used, tile) in cases {
            let r = Replay::from_jsonl(&fixture(name)).unwrap();
            let all = drawn_uses(&r, &HashMap::new(), k).unwrap();
            let u = all
                .iter()
                .find(|u| u["event_idx"] == e)
                .unwrap_or_else(|| panic!("{name} {k} {e}"));
            assert_eq!(
                (u["kind"].as_str(), u["used"].as_str(), u["tile"].as_str()),
                (Some(kind), Some(used), Some(tile)),
                "{name} {k} {e}"
            );
        }
    }
}
