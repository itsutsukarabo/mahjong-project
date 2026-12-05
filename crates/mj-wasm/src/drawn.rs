//! 北抜き・暗槓・加槓で「ツモった牌を使ったか」（REPLAY_UI §5.4、D-144〜D-146）。
//!
//! 牌譜の欄 `tsumogiri`（LOG_FORMAT v0.6、D-146）があればそれを使い、ない古い牌譜（v0.5 以前）では
//! エンジンの [`mj_log::tsumogiri::derive`] で全情報版の手牌とツモの並びから決める（ルールの判断はエンジンの 1 か所。原則1）。
//! ここで足すのは、画面が色を変える牌を探すための情報（どの牌か・副露や北の何番目か）だけで、
//! それは再生した卓の状態（`mj_log::view`）から取る。画面は結果を受け取って色を変えるだけで、手牌の中身を自分で数えない
use mj_log::tsumogiri::{Derived, derive};
use mj_log::view::{Replay, TableView};
use serde_json::{Value, json};
use std::collections::HashMap;

/// 牌譜の欄の名前（LOG_FORMAT v0.6・D-146。真偽値で、true ＝ 直前のツモ（嶺上ツモを含む）の牌を使った。打牌の `tsumogiri` と同じ意味）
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

type Key = (i32, u32);

/// 1 つの牌譜の、北抜き・暗槓・加槓の欄と、エンジンが決めた値（`(kyoku_idx, event_idx)` ごと）
#[derive(Debug, Default, Clone)]
pub struct Fields {
    logged: HashMap<Key, bool>,
    derived: HashMap<Key, Derived>,
}

impl Fields {
    /// 牌譜（JSONL）から。欄のある行は欄を覚え、全部の北抜き・暗槓・加槓をエンジンの `derive` に通す
    pub fn from_jsonl(jsonl: &str) -> Result<Fields, String> {
        let events: Vec<Value> = jsonl
            .lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| serde_json::from_str(l).map_err(|e| format!("bad JSON line: {e}")))
            .collect::<Result<_, _>>()?;
        let key = |e: &Value| -> Option<Key> {
            Some((
                e["kyoku_idx"].as_i64()? as i32,
                e["event_idx"].as_u64()? as u32,
            ))
        };
        let mut logged = HashMap::new();
        for e in &events {
            if matches!(e["type"].as_str(), Some("kita" | "ankan" | "kakan"))
                && let (Some(k), Some(b)) = (key(e), e[LOG_FIELD].as_bool())
            {
                logged.insert(k, b);
            }
        }
        let derived = derive(&events)
            .map_err(|e| e.0)?
            .into_iter()
            .filter_map(|(i, d)| Some((key(&events[i])?, d)))
            .collect();
        Ok(Fields { logged, derived })
    }

    /// 欄だけを外した値（テスト用：欄のない牌譜と同じ）
    pub fn without_log(&self) -> Fields {
        Fields {
            logged: HashMap::new(),
            derived: self.derived.clone(),
        }
    }

    /// 欄の数
    pub fn logged_len(&self) -> usize {
        self.logged.len()
    }
}

/// 欄とエンジンの値から決める。欄があれば欄（エンジンが決められて食い違えば誤り）、なければエンジンの値
pub fn decide(
    logged: Option<bool>,
    derived: Option<Derived>,
) -> Result<(Used, &'static str), String> {
    let derived = derived.ok_or("the engine gave no value")?;
    let of = |b: bool| if b { Used::Drawn } else { Used::Hand };
    match (logged, derived) {
        (Some(b), Derived::Known(x)) if b != x => Err(format!(
            "the log says {} but the engine says {}",
            of(b).name(),
            of(x).name()
        )),
        (Some(b), _) => Ok((of(b), "log")),
        (None, Derived::Known(x)) => Ok((of(x), "inferred")),
        (None, Derived::Ambiguous | Derived::Hidden) => Ok((Used::Unknown, "inferred")),
    }
}

/// 1 つの北抜き・暗槓・加槓（`states[i]` がそのイベントの直後）
fn one(states: &[TableView], i: usize, fields: &Fields) -> Result<Value, String> {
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
    let k = (st.kyoku_idx, st.event_idx);
    let (used, source) = decide(
        fields.logged.get(&k).copied(),
        fields.derived.get(&k).copied(),
    )
    .map_err(ctx)?;
    // 色を変える牌：北抜きは抜いた北、加槓は加えた牌、暗槓はツモった牌（赤 5 も区別する。見えなければ "?"。
    // 暗槓の表の 1 枚をツモった牌として見せるのに使う：REPLAY_UI §5.4）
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
pub fn drawn_uses(replay: &Replay, fields: &Fields, kyoku_idx: i32) -> Result<Vec<Value>, String> {
    let states = replay.kyoku_states(kyoku_idx)?;
    (1..states.len())
        .filter(|&i| matches!(states[i].event_type.as_str(), "kita" | "ankan" | "kakan"))
        .map(|i| one(&states, i, fields))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// 手で作った 1 局の牌譜（3 人。席 0 の配牌を `hand`、ほかは字牌の埋め草）。`steps` は (種類, 席, 牌, consumed)
    fn kyoku(hand: &[&str], steps: &[(&str, u8, &str, &[&str])]) -> String {
        let fill = vec!["C"; 13];
        let mut lines = vec![json!({
            "game_id": "g", "kyoku_idx": 0, "event_idx": 0, "type": "kyoku_start",
            "tehais": [hand, fill, fill],
        })];
        for (i, (ty, actor, pai, consumed)) in steps.iter().enumerate() {
            let mut e = json!({"game_id": "g", "kyoku_idx": 0, "event_idx": i + 1, "type": ty, "actor": actor});
            if !pai.is_empty() {
                e["pai"] = json!(pai);
            }
            if !consumed.is_empty() {
                e["consumed"] = json!(consumed);
            }
            lines.push(e);
        }
        lines
            .iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// 最後の行動の判定
    fn last(log: &str) -> Used {
        let f = Fields::from_jsonl(log).unwrap();
        let k = *f.derived.keys().max().unwrap();
        decide(f.logged.get(&k).copied(), f.derived.get(&k).copied())
            .unwrap()
            .0
    }

    const H: [&str; 10] = ["1p", "1p", "2p", "3p", "9s", "9s", "E", "E", "P", "C"];
    fn h(extra: &[&str]) -> Vec<&'static str> {
        let mut v: Vec<&'static str> = H.to_vec();
        v.extend(
            extra
                .iter()
                .map(|s| -> &'static str { Box::leak(s.to_string().into_boxed_str()) }),
        );
        v
    }

    #[test]
    fn hand_made_kita() {
        // ツモった北（手牌に北なし）・手牌の北（ツモは北でない）・ツモも手牌も北（分からない）・立直中にツモった北
        let a = kyoku(
            &h(&["F", "F", "1s"]),
            &[("tsumo", 0, "N", &[]), ("kita", 0, "N", &[])],
        );
        assert_eq!(last(&a), Used::Drawn);
        let b = kyoku(
            &h(&["N", "F", "1s"]),
            &[("tsumo", 0, "5p", &[]), ("kita", 0, "N", &[])],
        );
        assert_eq!(last(&b), Used::Hand);
        let c = kyoku(
            &h(&["N", "F", "1s"]),
            &[("tsumo", 0, "N", &[]), ("kita", 0, "N", &[])],
        );
        assert_eq!(last(&c), Used::Unknown);
        let r = kyoku(
            &h(&["F", "F", "1s"]),
            &[
                ("tsumo", 0, "2s", &[]),
                ("reach", 0, "", &[]),
                ("dahai", 0, "2s", &[]),
                ("tsumo", 0, "N", &[]),
                ("kita", 0, "N", &[]),
            ],
        );
        assert_eq!(last(&r), Used::Drawn);
        // 嶺上ツモ（北抜きの後のツモ）の北をもう一度抜く
        let rr = kyoku(
            &h(&["F", "F", "1s"]),
            &[
                ("tsumo", 0, "N", &[]),
                ("kita", 0, "N", &[]),
                ("tsumo", 0, "N", &[]),
                ("kita", 0, "N", &[]),
            ],
        );
        assert_eq!(last(&rr), Used::Drawn);
    }

    #[test]
    fn hand_made_ankan_with_red_fives() {
        let five = [
            "5p", "5p", "5p", "1s", "2s", "3s", "9s", "9s", "9s", "E", "E", "P", "P",
        ];
        let with_red = [
            "5p", "5p", "5pr", "1s", "2s", "3s", "9s", "9s", "9s", "E", "E", "P", "P",
        ];
        // ツモった普通の牌・ツモった赤 5・手に赤 5 があってツモった普通の 5：どれもツモった牌
        let a = kyoku(
            &five,
            &[
                ("tsumo", 0, "5p", &[]),
                ("ankan", 0, "", &["5p", "5p", "5p", "5p"]),
            ],
        );
        assert_eq!(last(&a), Used::Drawn);
        let b = kyoku(
            &five,
            &[
                ("tsumo", 0, "5pr", &[]),
                ("ankan", 0, "", &["5p", "5p", "5p", "5pr"]),
            ],
        );
        assert_eq!(last(&b), Used::Drawn);
        let c = kyoku(
            &with_red,
            &[
                ("tsumo", 0, "5p", &[]),
                ("ankan", 0, "", &["5p", "5p", "5pr", "5p"]),
            ],
        );
        assert_eq!(last(&c), Used::Drawn);
        // 手の 4 枚（赤 5 を含む）
        let four = [
            "5p", "5p", "5pr", "5p", "2s", "3s", "9s", "9s", "9s", "E", "E", "P", "P",
        ];
        let d = kyoku(
            &four,
            &[
                ("tsumo", 0, "F", &[]),
                ("ankan", 0, "", &["5p", "5p", "5pr", "5p"]),
            ],
        );
        assert_eq!(last(&d), Used::Hand);
        // 立直中にツモった牌で
        let e = kyoku(
            &five,
            &[
                ("tsumo", 0, "1p", &[]),
                ("reach", 0, "", &[]),
                ("dahai", 0, "1p", &[]),
                ("tsumo", 0, "5p", &[]),
                ("ankan", 0, "", &["5p", "5p", "5p", "5p"]),
            ],
        );
        assert_eq!(last(&e), Used::Drawn);
    }

    #[test]
    fn hand_made_kakan_with_red_fives() {
        let hand = [
            "5p", "5pr", "1s", "2s", "3s", "9s", "9s", "9s", "E", "E", "P", "P", "C",
        ];
        let pon = ("pon", 0u8, "5p", &["5p", "5pr"][..]);
        // ポンの後に 5p をツモって加槓：ツモった牌
        let a = kyoku(
            &hand,
            &[
                ("dahai", 1, "5p", &[]),
                pon,
                ("dahai", 0, "C", &[]),
                ("tsumo", 0, "5p", &[]),
                ("kakan", 0, "5p", &[]),
            ],
        );
        assert_eq!(last(&a), Used::Drawn);
        // 手に持っていた 5p で加槓（ツモは別の牌）
        let held = [
            "5p", "5pr", "5p", "2s", "3s", "9s", "9s", "9s", "E", "E", "P", "P", "C",
        ];
        let b = kyoku(
            &held,
            &[
                ("dahai", 1, "5p", &[]),
                pon,
                ("dahai", 0, "C", &[]),
                ("tsumo", 0, "F", &[]),
                ("kakan", 0, "5p", &[]),
            ],
        );
        assert_eq!(last(&b), Used::Hand);
    }

    #[test]
    fn hidden_hands_are_unknown() {
        let q = ["?"; 13];
        let a = kyoku(&q, &[("tsumo", 0, "?", &[]), ("kita", 0, "N", &[])]);
        assert_eq!(last(&a), Used::Unknown);
    }

    #[test]
    fn decide_follows_the_log_then_the_engine() {
        use Derived::*;
        assert_eq!(
            decide(Some(true), Some(Known(true))),
            Ok((Used::Drawn, "log"))
        );
        assert_eq!(
            decide(Some(false), Some(Ambiguous)),
            Ok((Used::Hand, "log"))
        );
        assert_eq!(decide(Some(true), Some(Hidden)), Ok((Used::Drawn, "log")));
        assert_eq!(
            decide(None, Some(Known(false))),
            Ok((Used::Hand, "inferred"))
        );
        assert_eq!(
            decide(None, Some(Ambiguous)),
            Ok((Used::Unknown, "inferred"))
        );
        assert_eq!(decide(None, Some(Hidden)), Ok((Used::Unknown, "inferred")));
        assert!(
            decide(Some(true), Some(Known(false)))
                .unwrap_err()
                .contains("the log says")
        );
        assert!(decide(None, None).is_err());
        // 欄のある行（北抜き・暗槓・加槓だけ）を読む
        let log = kyoku(
            &h(&["F", "F", "1s"]),
            &[
                ("tsumo", 0, "N", &[]),
                ("kita", 0, "N", &[]),
                ("tsumo", 0, "2s", &[]),
                ("dahai", 0, "2s", &[]),
            ],
        )
        .replace(r#""type":"kita""#, r#""type":"kita","tsumogiri":true"#)
        .replace(r#""type":"dahai""#, r#""type":"dahai","tsumogiri":true"#);
        let f = Fields::from_jsonl(&log).unwrap();
        assert_eq!(f.logged_len(), 1);
        assert_eq!(f.logged.get(&(0, 2)), Some(&true));
        assert_eq!(f.without_log().logged_len(), 0);
    }

    #[test]
    fn the_log_field_wins_and_must_agree() {
        // 本物の牌譜の北抜きに欄を足す：エンジンと同じなら欄を使い（source = log）、食い違えば誤り
        let text = fixture("rulebot.mjlog.jsonl");
        let r = Replay::from_jsonl(&text).unwrap();
        let f = Fields::from_jsonl(&text).unwrap();
        let k = r.meta().kyokus;
        let (kidx, u) = k
            .iter()
            .find_map(|k| {
                drawn_uses(&r, &f, k.kyoku_idx)
                    .unwrap()
                    .into_iter()
                    .find(|u| u["kind"] == "kita" && u["used"] != "unknown")
                    .map(|u| (k.kyoku_idx, u))
            })
            .expect("a decided kita");
        let key = (kidx, u["event_idx"].as_u64().unwrap() as u32);
        let mut same = f.clone();
        same.logged.insert(key, u["used"] == "drawn");
        let got = drawn_uses(&r, &same, kidx).unwrap();
        let g = got
            .iter()
            .find(|x| x["event_idx"] == u["event_idx"])
            .unwrap();
        assert_eq!(
            (g["used"].clone(), g["source"].as_str()),
            (u["used"].clone(), Some("log"))
        );
        let mut wrong = f.clone();
        wrong.logged.insert(key, u["used"] != "drawn");
        assert!(
            drawn_uses(&r, &wrong, kidx)
                .unwrap_err()
                .contains("the log says")
        );
    }

    fn fixture(name: &str) -> String {
        std::fs::read_to_string(format!(
            "{}/../../web/apps/replay/public/fixtures/{name}",
            env!("CARGO_MANIFEST_DIR")
        ))
        .expect("fixture")
    }

    fn uses_of(text: &str) -> Vec<Value> {
        let r = Replay::from_jsonl(text).unwrap();
        let f = Fields::from_jsonl(text).unwrap();
        r.meta()
            .kyokus
            .iter()
            .flat_map(|k| drawn_uses(&r, &f, k.kyoku_idx).unwrap())
            .collect()
    }

    const FIXTURES: [&str; 18] = [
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
        "rl-ankan-normal5.mjlog.jsonl",
        "rl-ankan-riichi.mjlog.jsonl",
        "rl-kakan-red.mjlog.jsonl",
        "rl-kita-riichi.mjlog.jsonl",
        "v06-selfplay.mjlog.jsonl",
        "v06-selfplay.public.mjlog.jsonl",
        "v05-selfplay.mjlog.jsonl",
    ];

    /// 試験用の牌譜の全部：北抜き・暗槓・加槓の全部で判定がエラーなく出て、全情報版の暗槓・加槓は必ず決まる。
    /// 欄のある牌譜（v0.6）は全部が欄から決まる
    #[test]
    fn every_kita_and_kan_in_the_fixtures() {
        let mut total: HashMap<(String, String), usize> = HashMap::new();
        for name in FIXTURES {
            let text = fixture(name);
            let v06 = text
                .lines()
                .next()
                .unwrap()
                .contains(r#""format_version":"0.6""#);
            for u in uses_of(&text) {
                let kind = u["kind"].as_str().unwrap().to_string();
                let used = u["used"].as_str().unwrap().to_string();
                if kind != "kita" && !name.contains("public") {
                    assert_ne!(used, "unknown", "{name}: {u}");
                }
                if v06 {
                    assert_eq!(u["source"], "log", "{name}: {u}");
                    assert_ne!(used, "unknown", "{name}: {u}");
                }
                *total.entry((kind, used)).or_default() += 1;
            }
        }
        for want in [
            ("kita", "drawn"),
            ("kita", "hand"),
            ("kita", "unknown"),
            ("ankan", "drawn"),
            ("ankan", "hand"),
            ("kakan", "drawn"),
            ("kakan", "hand"),
        ] {
            assert!(
                total.contains_key(&(want.0.into(), want.1.into())),
                "no {want:?}: {total:?}"
            );
        }
    }

    /// 同じ対局の v0.6（欄あり）・v0.5（欄を外したもの）・公開版（欄あり）：欄のない牌譜でもエンジンの値で同じ結果になり、
    /// 違うのは全情報からも決まらない北抜き（v0.5 では「分からない」）だけ。公開版はツモった牌が見えないので、暗槓の牌は "?"
    #[test]
    fn the_same_game_with_and_without_the_field() {
        let new = uses_of(&fixture("v06-selfplay.mjlog.jsonl"));
        let old = uses_of(&fixture("v05-selfplay.mjlog.jsonl"));
        let public = uses_of(&fixture("v06-selfplay.public.mjlog.jsonl"));
        assert_eq!(new.len(), old.len());
        assert_eq!(new.len(), public.len());
        let mut ambiguous = 0;
        for ((n, o), p) in new.iter().zip(&old).zip(&public) {
            assert_eq!(n["source"], "log");
            assert_eq!(o["source"], "inferred");
            if o["used"] == "unknown" {
                assert_eq!(n["kind"], "kita", "{n}");
                ambiguous += 1;
            } else {
                assert_eq!(n["used"], o["used"], "{n} {o}");
            }
            assert_eq!(n["tile"], o["tile"]);
            assert_eq!(p["used"], n["used"], "{p} {n}");
            for f in ["kind", "meld_index", "kita_index", "actor"] {
                assert_eq!(n[f], p[f]);
            }
        }
        assert!(ambiguous > 0, "the fixture has an ambiguous kita");
        assert!(
            public
                .iter()
                .any(|p| p["kind"] == "ankan" && p["used"] == "drawn" && p["tile"] == "?")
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
            // ツモった普通の 5 で暗槓（手に赤 5 があった）
            (
                "rl-ankan-normal5.mjlog.jsonl",
                0,
                42,
                "ankan",
                "drawn",
                "5s",
            ),
            ("rl-kakan-red.mjlog.jsonl", 0, 66, "kakan", "hand", "5pr"),
            // 立直中の暗槓・北抜き（ツモった牌だけ）
            ("rl-ankan-riichi.mjlog.jsonl", 0, 54, "ankan", "drawn", "1p"),
            ("rl-kita-riichi.mjlog.jsonl", 0, 38, "kita", "drawn", "N"),
        ];
        for (name, k, e, kind, used, tile) in cases {
            let u = uses_of(&fixture(name))
                .into_iter()
                .find(|u| u["kyoku_idx"] == k && u["event_idx"] == e)
                .unwrap_or_else(|| panic!("{name} {k} {e}"));
            assert_eq!(
                (u["kind"].as_str(), u["used"].as_str(), u["tile"].as_str()),
                (Some(kind), Some(used), Some(tile)),
                "{name} {k} {e}"
            );
        }
    }

    /// 手元の確かめ用（CI では動かさない）：`MJ_DRAWN_SWEEP` のフォルダの下の全部の `*.mjlog.jsonl` を数える。
    /// `MJ_DRAWN_LIST` を決めると 1 件ずつ出す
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
            let f = Fields::from_jsonl(&text).unwrap_or_else(|e| panic!("{}: {e}", p.display()));
            for k in r.meta().kyokus {
                for u in drawn_uses(&r, &f, k.kyoku_idx)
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

    /// 試験用の牌譜を作る（CI では動かさない。`MJ_WRITE_V06=1` のときだけ）：エンジンの自己対戦（`biased_choice`。北抜きは人の選び方
    /// `KitaFrom` をでたらめに混ぜ、全情報からも決まらない北抜きに false も出るように）で、北抜き 3 通り・暗槓 2 通り・
    /// 加槓 2 通りが全部ある一番小さい対局を選び、v0.6 の全情報版・公開版と、欄を外した v0.5 の形を書く
    #[test]
    #[ignore]
    fn make_v06_fixtures() {
        use mj_core::action::Action;
        use mj_core::game::{Game, WallSource};
        use mj_core::policy::biased_choice;
        use mj_core::rules::presets;
        use mj_log::write::{GameMeta, game_log};
        use rand_chacha::ChaCha8Rng;
        use rand_core::{RngCore, SeedableRng};
        if std::env::var("MJ_WRITE_V06").is_err() {
            return;
        }
        let rules = presets::tenhou_sanma();
        let mut best: Option<(usize, u64, Vec<Value>)> = None;
        for seed in 0..300u64 {
            let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0xd145);
            let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
            while !g.is_over() {
                let k = g.current_kyoku();
                let acts: Vec<(u8, Action)> = g
                    .decisions()
                    .iter()
                    .map(|d| {
                        let mut a = biased_choice(&mut rng, &d.choices);
                        if a == Action::Kita {
                            let hc: Vec<Action> = k
                                .human_choices(d.seat)
                                .into_iter()
                                .filter(|x| matches!(x, Action::KitaFrom { .. }))
                                .collect();
                            a = hc[(rng.next_u32() as usize) % hc.len()];
                        }
                        (d.seat, a)
                    })
                    .collect();
                g.step(&acts).unwrap();
            }
            let meta = GameMeta {
                game_id: format!("v06-selfplay-{seed}"),
                players: (0..3).map(|i| format!("bot{i}")).collect(),
                engine_version: "0.1.0".into(),
                engine_git: "0000000".into(),
            };
            let mut salt = |i: u64| format!("{:032x}", 0xd145 + i);
            let log = game_log(&g, &meta, &mut salt);
            let d = derive(&log).unwrap();
            let has = |ty: &str, f: &dyn Fn(Derived, bool) -> bool| {
                d.iter().any(|&(i, x)| {
                    log[i]["type"] == ty && f(x, log[i][LOG_FIELD].as_bool().unwrap())
                })
            };
            let got = [
                has("kita", &|x, _| x == Derived::Known(true)),
                has("kita", &|x, _| x == Derived::Known(false)),
                has("kita", &|x, b| x == Derived::Ambiguous && b),
                has("kita", &|x, b| x == Derived::Ambiguous && !b),
                has("ankan", &|x, _| x == Derived::Known(true)),
                has("ankan", &|x, _| x == Derived::Known(false)),
                has("kakan", &|x, _| x == Derived::Known(true)),
                has("kakan", &|x, _| x == Derived::Known(false)),
            ];
            if std::env::var("MJ_WRITE_V06_DEBUG").is_ok() {
                println!("{seed} {} {got:?}", log.len());
            }
            // 決まらない北抜きは、true・false のどちらかがあればよい（両方がある対局は、ほかの場合がそろわなかった）
            let ok =
                (got[2] || got[3]) && got.iter().enumerate().all(|(i, &b)| b || i == 2 || i == 3);
            if ok && best.as_ref().is_none_or(|b| log.len() < b.0) {
                best = Some((log.len(), seed, log));
            }
        }
        let (n, seed, log) = best.expect("a game with every case");
        println!("seed {seed}: {n} events");
        let dir = format!(
            "{}/../../web/apps/replay/public/fixtures",
            env!("CARGO_MANIFEST_DIR")
        );
        let write = |name: &str, ev: &[Value]| {
            let text: String = ev
                .iter()
                .map(|e| mj_log::canonical_json(e) + "\n")
                .collect();
            std::fs::write(format!("{dir}/{name}"), text).unwrap();
        };
        write("v06-selfplay.mjlog.jsonl", &log);
        write(
            "v06-selfplay.public.mjlog.jsonl",
            &mj_log::redact(&log, mj_log::Viewer::Public).unwrap(),
        );
        let mut old = log.clone();
        old[0]["format_version"] = json!("0.5");
        for e in old.iter_mut() {
            if matches!(e["type"].as_str(), Some("kita" | "ankan" | "kakan"))
                && let Some(o) = e.as_object_mut()
            {
                o.remove(LOG_FIELD);
            }
        }
        write("v05-selfplay.mjlog.jsonl", &old);
    }
}
