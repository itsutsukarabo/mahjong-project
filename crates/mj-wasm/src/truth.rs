//! 予測の確認（D-134、REPLAY_UI §12）：注釈の判断ポイントごとの「本当の値」を、全情報版の牌譜をエンジンで再生して出す。
//!
//! 画面はここで出した値を予測と並べるだけで、シャンテン数・待ち・当たり牌・役を自分で計算しない（原則1）。
//! 値の定義は学習の側の答え合わせ（`mjrl.predict_card`）と観測の補助ラベル（`mj_features::obs`）にそろえる：
//! - 他家の手：門前の手牌の種類ごとの枚数（副露は含まない）
//! - シャンテン数：`ShantenCalc::shanten(手, 副露の数)`（一般形・七対子・国士の小さい方）
//! - 待ち：3n+1 枚のときの形の待ち（`agari::waits`。役・フリテンは見ない）。聴牌＝待ちがある
//! - 当たり牌（打牌の候補）：判断した席が今その種類を切ったら他家のだれかがロンできるか（`Kyoku::deal_in_kinds`：役・フリテン・北の規則込み）
//! - 山の残り：判断した席から見えない牌のうち他家の手にないもの（ツモ山＋王牌。`Kyoku::wall_counts`）
//! - 局の点数の移動：局の終わりの持ち点 − 局の始めの持ち点（立直棒・聴牌料を含む。mj-bots の score_delta と同じ）
//!
//! 判断ポイントで選んだ行動は `mj_log::replay::replay` が読む（立直の宣言牌への鳴き：dahai → reach_accepted → pon と、
//! ほかの席のロンが優先された鳴きの扱いを含む。2026-12-05 の直し）。ここでは読み直さない。
use mj_core::action::Action;
use mj_core::agari;
use mj_core::kyoku::{Kyoku, KyokuSetup, MeldKind};
use mj_core::rules::Rules;
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{KindCounts, NUM_KINDS, TileKind};
use mj_log::replay::{ReplayedDecision, kyoku_setup, replay};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

fn kind_name(k: usize) -> String {
    TileKind::new(k as u8).expect("kind").to_string()
}

fn kinds_of_mask(mask: u64) -> Vec<String> {
    (0..NUM_KINDS)
        .filter(|k| mask >> k & 1 == 1)
        .map(kind_name)
        .collect()
}

/// 枚数が 0 でない種類だけを `[[牌, 枚数], ...]` に
fn counts(c: &KindCounts) -> Vec<(String, u8)> {
    (0..NUM_KINDS)
        .filter(|&k| c[k] > 0)
        .map(|k| (kind_name(k), c[k]))
        .collect()
}

/// 局を始める状態は mj-log の組み立て（`replay::kyoku_setup`）をそのまま使う（2026-12-11：mj-core の `Wall`・`KyokuSetup` に欄が増えても、
/// 直すのは mj-log の 1 か所。牌山のない牌譜はそこでエラー）
fn setup_of(ks: &Value) -> Result<KyokuSetup, String> {
    kyoku_setup(ks).map_err(|e| e.to_string())
}

/// 判断した席 `seat` の、今の局面での本当の値。`by_table` は牌の設定 `tiles.set` の卓（待ちを表にある牌で数える）
fn point_truth(
    k: &Kyoku,
    calc: &ShantenCalc,
    by_table: bool,
    in_use: &[bool; NUM_KINDS],
    d: &ReplayedDecision,
) -> Value {
    let n = k.scores().len() as u8;
    let seat = d.seat;
    let mut opponents = Vec::new();
    let mut in_hands = [0u8; NUM_KINDS];
    for r in 1..n {
        let p = (seat + r) % n;
        let hand = k.concealed_counts(p);
        for (x, c) in in_hands.iter_mut().zip(hand.iter()) {
            *x += c;
        }
        let melds = k.melds(p);
        let open = melds.iter().any(|m| m.kind != MeldKind::Ankan);
        let total: u32 = hand.iter().map(|&x| u32::from(x)).sum();
        // 牌の設定の卓は、表にない種類・手に全部ある種類を待ちにしない（`agari::waits` は表を見ない。Q-フィーバー-27 の答え b、
        // オーナー 2027-01-02）。表が空の卓は今のまま
        let waits = if total % 3 == 1 && by_table {
            calc.waits(&hand, !open)
        } else if total % 3 == 1 {
            agari::waits(&hand, !open)
        } else {
            0
        };
        let yaku = k
            .tenpai_yaku(p)
            .map(|v| v.into_iter().map(|y| y.id()).collect::<Vec<_>>());
        opponents.push(json!({
            "seat_rel": r,
            "seat": p,
            "shanten": calc.shanten(&hand, melds.len() as u8),
            "tenpai": waits != 0,
            "waits": kinds_of_mask(waits),
            "tenpai_yaku": yaku,
            "hand": counts(&hand),
            "tiles": total,
        }));
    }
    // ルールで使わない種類（三麻の 2m〜8m）は見えない牌に数えない
    let mut unseen = k.unseen_counts(seat);
    for (u, used) in unseen.iter_mut().zip(in_use) {
        if !used {
            *u = 0;
        }
    }
    let (live, dead) = k.wall_counts();
    let mut wall = [0u8; NUM_KINDS];
    for i in 0..NUM_KINDS {
        wall[i] = live[i] + dead[i];
    }
    // 打牌の判断（手番）だけ当たり牌を出す。応答（鳴き・見送り）の候補には打牌がない
    let is_turn = d
        .choices
        .iter()
        .any(|a| matches!(a, Action::Dahai { .. } | Action::Reach { .. }));
    let deal_in = is_turn.then(|| kinds_of_mask(k.deal_in_kinds(seat)));
    json!({
        "kyoku_idx": d.kyoku_idx,
        "event_idx": d.event_idx,
        "seat": seat,
        "chosen": d.chosen.to_string(),
        "hidden": d.hidden,
        "opponents": opponents,
        "unseen": counts(&unseen),
        "unseen_total": unseen.iter().map(|&x| u32::from(x)).sum::<u32>(),
        "wall": counts(&wall),
        "wall_total": wall.iter().map(|&x| u32::from(x)).sum::<u32>(),
        "wall_live_total": live.iter().map(|&x| u32::from(x)).sum::<u32>(),
        "in_hands_total": in_hands.iter().map(|&x| u32::from(x)).sum::<u32>(),
        "deal_in": deal_in,
    })
}

/// 局の結果（和了した人・役・局の点数の移動）。和了の役は牌譜の `hora` をそのまま読む（点数の計算はしない）
fn kyoku_result(ki: i64, log: &[&Value], start: &[i32], end: Option<&[i32]>) -> Value {
    let horas: Vec<Value> = log
        .iter()
        .filter(|e| e["type"] == "hora")
        .map(|e| {
            json!({
                "actor": e["actor"],
                "target": e["target"],
                "yaku": e["yaku"].as_array().map(|ys| ys.iter().map(|y| y["id"].clone()).collect::<Vec<_>>()),
            })
        })
        .collect();
    let ryukyoku = log
        .iter()
        .find(|e| e["type"] == "ryukyoku")
        .map(|e| e["reason"].clone());
    json!({
        "kyoku_idx": ki,
        "horas": horas,
        "ryukyoku": ryukyoku,
        "delta": end.map(|e| e.iter().zip(start).map(|(a, b)| a - b).collect::<Vec<_>>()),
    })
}

/// 牌譜（全情報版の JSONL）と、本当の値が欲しい判断ポイントのキー `[[kyoku_idx, event_idx, seat], ...]`（JSON）から、
/// `{ points: [...], kyokus: [...] }` の JSON を返す。全情報版でない・エンジンの再生と食い違うときはエラー
pub fn predict_truth(jsonl: &str, keys_json: &str) -> Result<String, String> {
    let events = mj_log::parse_jsonl(jsonl).map_err(|e| e.0)?;
    let keys: Vec<(i64, u64, u8)> =
        serde_json::from_str(keys_json).map_err(|e| format!("keys: {e}"))?;
    let wanted: HashSet<(i64, u64, u8)> = keys.into_iter().collect();
    let decisions = replay(&events).map_err(|e| e.0)?;
    let gs = events.first().ok_or("empty log")?;
    let rules: Rules =
        serde_json::from_value(gs["rules"].clone()).map_err(|e| format!("rules: {e}"))?;
    // 牌の設定 `tiles.set` の卓は萬子の値を読まず、表の枚数から数える（RuleBot と同じ分け方。Q-フィーバー-27 の答え b、
    // オーナー 2027-01-02）。表が空の卓（今の 8 つのプリセット）は今のまま
    let by_table = !rules.tiles.set.is_empty();
    let calc = if by_table {
        ShantenCalc::for_rules(&rules)
    } else {
        ShantenCalc::new(rules.tiles.manzu)
    };
    let rules = Arc::new(rules);
    let mut by_kyoku: BTreeMap<i64, Vec<&Value>> = BTreeMap::new();
    for e in &events {
        let (_, k, _) = mj_log::event_key(e).map_err(|e| e.0)?;
        if k >= 0 {
            by_kyoku.entry(k).or_default().push(e);
        }
    }
    // (局, イベント, 席) → 選んだ行動（replay が読んだもの）
    let mut chosen: HashMap<(i64, u64, u8), &ReplayedDecision> = HashMap::new();
    for d in &decisions {
        chosen.insert((d.kyoku_idx, d.event_idx, d.seat), d);
    }
    let mut points = Vec::new();
    let mut kyokus = Vec::new();
    for (&ki, log) in &by_kyoku {
        let setup = setup_of(log[0])?;
        // この局で使う牌の種類（配牌と牌山に出てくる種類）
        let mut in_use = [false; NUM_KINDS];
        // 牌山の欄を並べず mj-core の all_tiles を使う（牌山に欄が増えても〔F1-1b の嶺上牌など〕そのまま数える）
        for t in setup.wall.all_tiles() {
            in_use[t.kind().index()] = true;
        }
        let start = setup.scores.clone();
        let mut k = Kyoku::new(rules.clone(), setup);
        while !k.is_done() {
            let last = (k.events().len() - 1) as u64;
            let mut acts = Vec::new();
            for d in k.decisions().to_vec() {
                let rd = chosen.get(&(ki, last, d.seat)).ok_or_else(|| {
                    format!(
                        "kyoku {ki} event {last}: no replayed decision for seat {}",
                        d.seat
                    )
                })?;
                if wanted.contains(&(ki, last, d.seat)) {
                    points.push(point_truth(&k, &calc, by_table, &in_use, rd));
                }
                acts.push((d.seat, rd.chosen));
            }
            k.step(&acts)
                .map_err(|e| format!("kyoku {ki} event {last}: {e}"))?;
        }
        kyokus.push(kyoku_result(
            ki,
            log,
            &start,
            k.outcome().map(|o| o.scores.as_slice()),
        ));
    }
    Ok(json!({ "points": points, "kyokus": kyokus }).to_string())
}

#[cfg(test)]
mod tests {
    use super::predict_truth;
    use serde_json::Value;

    fn sample() -> String {
        std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../docs/spec/samples/sample_full.jsonl"
        ))
        .expect("sample")
    }

    #[test]
    fn every_decision_point_has_consistent_counts() {
        let log = sample();
        let all =
            mj_log::replay::replay(&mj_log::parse_jsonl(&log).expect("parse")).expect("replay");
        let keys: Vec<(i64, u64, u8)> = all
            .iter()
            .map(|d| (d.kyoku_idx, d.event_idx, d.seat))
            .collect();
        let v: Value = serde_json::from_str(
            &predict_truth(&log, &serde_json::to_string(&keys).unwrap()).expect("truth"),
        )
        .unwrap();
        let points = v["points"].as_array().unwrap();
        assert_eq!(points.len(), keys.len());
        for p in points {
            // 見えない牌 = 他家の手 + 山（ツモ山・王牌）
            assert_eq!(
                p["unseen_total"],
                p["in_hands_total"].as_u64().unwrap() + p["wall_total"].as_u64().unwrap()
            );
            for o in p["opponents"].as_array().unwrap() {
                let sh = o["shanten"].as_i64().unwrap();
                assert_eq!(o["tenpai"].as_bool().unwrap(), sh == 0, "{o}");
                assert_eq!(
                    o["tenpai"].as_bool().unwrap(),
                    !o["waits"].as_array().unwrap().is_empty()
                );
            }
        }
        assert_eq!(v["kyokus"].as_array().unwrap().len(), 1);
        let delta = v["kyokus"][0]["delta"].as_array().unwrap();
        assert!(delta.iter().map(|x| x.as_i64().unwrap()).sum::<i64>() <= 0);
    }

    fn fixture(name: &str) -> String {
        std::fs::read_to_string(format!(
            "{}/../../web/apps/replay/public/fixtures/{name}",
            env!("CARGO_MANIFEST_DIR")
        ))
        .expect("fixture")
    }

    /// 注釈の全部のキーに本当の値が出る（立直の宣言牌への鳴きと、ほかの席のロンが優先された鳴きを含む学習の牌譜）
    fn all_annotations(log: &str, annot: &str) -> (Vec<Value>, Value) {
        let keys: Vec<(i64, u64, u8)> = annot
            .lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| {
                let a: Value = serde_json::from_str(l).unwrap();
                (
                    a["kyoku_idx"].as_i64().unwrap(),
                    a["event_idx"].as_u64().unwrap(),
                    a["seat"].as_u64().unwrap() as u8,
                )
            })
            .collect();
        let v: Value = serde_json::from_str(
            &predict_truth(log, &serde_json::to_string(&keys).unwrap()).expect("truth"),
        )
        .unwrap();
        assert_eq!(v["points"].as_array().unwrap().len(), keys.len());
        let rows = annot
            .lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        (rows, v)
    }

    #[test]
    fn call_that_lost_to_ron_is_hidden() {
        // 席 0 がポンを選んだが、ほかの席のロンが優先された（event 92）
        let (rows, v) = all_annotations(
            &fixture("rl-s2b-predict.mjlog.jsonl"),
            &fixture("rl-s2b-predict.annot.jsonl"),
        );
        let a = rows
            .iter()
            .find(|a| a["event_idx"] == 92 && a["seat"] == 2)
            .expect("annotation");
        assert_eq!(a["decision"], "pon:8s,8s");
        let p = v["points"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["event_idx"] == 92 && p["seat"] == 2)
            .unwrap();
        assert_eq!(p["hidden"], true);
        assert_eq!(p["chosen"], "pass");
        assert!(
            p["deal_in"].is_null(),
            "a response has no discard candidates"
        );
        assert!(!v["kyokus"][0]["horas"].as_array().unwrap().is_empty());
    }

    #[test]
    fn call_on_riichi_declaration_tile() {
        // dahai → reach_accepted → pon（event 55 の打牌への応答）
        let log = fixture("rl-s2b-reachpon.mjlog.jsonl");
        let (rows, v) = all_annotations(&log, &fixture("rl-s2b-reachpon.annot.jsonl"));
        let ev: Vec<Value> = log
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        let pon = ev.iter().find(|e| e["type"] == "pon").expect("pon");
        let after_reach = ev
            .iter()
            .position(|e| e["type"] == "reach_accepted")
            .unwrap();
        assert_eq!(ev[after_reach + 1]["type"], "pon");
        let at = ev[after_reach - 1]["event_idx"].clone();
        let seat = pon["actor"].clone();
        let p = v["points"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["event_idx"] == at && p["seat"] == seat)
            .expect("point");
        assert!(p["chosen"].as_str().unwrap().starts_with("pon:"), "{p}");
        assert_eq!(p["hidden"], false);
        if let Some(a) = rows
            .iter()
            .find(|a| a["event_idx"] == at && a["seat"] == seat)
        {
            assert_eq!(a["decision"], p["chosen"]);
        }
    }

    /// 手元の牌譜の山で確かめる：`MJ_TRUTH_DIR=<dir> cargo test -p mj-wasm -- --ignored`（*.mjlog.jsonl と *.annot.jsonl の組を再帰で探す）
    #[test]
    #[ignore]
    fn every_log_in_a_directory() {
        fn walk(d: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for e in std::fs::read_dir(d).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() {
                    walk(&p, out);
                } else if p.to_string_lossy().ends_with(".mjlog.jsonl") {
                    out.push(p);
                }
            }
        }
        let dir = std::env::var("MJ_TRUTH_DIR").expect("MJ_TRUTH_DIR");
        let mut logs = Vec::new();
        walk(std::path::Path::new(&dir), &mut logs);
        let (mut n, mut pts, mut hidden) = (0, 0, 0);
        for l in &logs {
            let a = l.to_string_lossy().replace(".mjlog.jsonl", ".annot.jsonl");
            let Ok(annot) = std::fs::read_to_string(&a) else {
                continue;
            };
            let (_, v) = all_annotations(&std::fs::read_to_string(l).unwrap(), &annot);
            n += 1;
            for p in v["points"].as_array().unwrap() {
                pts += 1;
                hidden += usize::from(p["hidden"] == true);
                assert_eq!(
                    p["unseen_total"],
                    p["in_hands_total"].as_u64().unwrap() + p["wall_total"].as_u64().unwrap(),
                    "{}",
                    l.display()
                );
            }
        }
        println!("logs {n}, points {pts}, hidden {hidden}");
        assert!(n > 0);
    }

    #[test]
    fn public_log_is_rejected() {
        let log = std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../docs/spec/samples/sample_public.jsonl"
        ))
        .expect("sample");
        assert!(predict_truth(&log, "[]").is_err());
    }

    /// 牌の設定 `tiles.set` の卓を RuleBot に打たせた牌譜（全情報版の JSONL）
    fn set_table_log(rules: &mj_core::rules::Rules, seed: u64) -> String {
        use mj_bots::{Player, RuleBot};
        use mj_core::game::{Game, WallSource};
        use mj_log::write::{GameMeta, game_log};
        let mut bot = RuleBot::new(rules);
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        while !g.is_over() {
            let ds = g.decisions().to_vec();
            let acts = bot.act(g.current_kyoku(), &ds);
            g.step(&acts).expect("legal");
        }
        let meta = GameMeta::new(
            format!("set-{seed}"),
            (0..3).map(|i| format!("rulebot-{i}")).collect(),
            "0.1.0".into(),
            "fixture".into(),
        );
        game_log(&g, &meta, &mut |k| format!("{:032x}", 0x5e70 + k))
            .iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// Q-フィーバー-27 の答え b（オーナー 2027-01-02 10:50・11:10）：牌の設定の卓では、本当の値の向聴・待ちを表にある牌で数える
    /// （萬子の値を読まない）。天鳳三麻を元にした卓（萬子は 1m・9m だけ、萬子の値は terminals_only のまま）と、それに 2m〜8m の行を
    /// 足した卓（三麻で萬子が全部ある卓）の、全部の判断ポイントの他家で確かめる
    #[test]
    fn a_tile_set_table_counts_shanten_and_waits_by_the_table() {
        use mj_core::rules::{TileColor, TileSetRow, presets, tile_set_rows_of};
        use mj_core::shanten::ShantenCalc;
        use mj_core::tile::Tile;
        let sanma = tile_set_rows_of(&presets::tenhou_sanma()).rules;
        let mut all = sanma.clone();
        for n in 2..=8 {
            all.tiles.set.push(TileSetRow {
                tile: format!("{n}m"),
                color: TileColor::Plain,
                count: 4,
                effects: vec![],
            });
        }
        for (rules, manzu_waits) in [(sanma, false), (all, true)] {
            rules.validate().expect("valid");
            let copies = mj_core::wall::kind_copies(&rules.tiles);
            let calc = ShantenCalc::for_rules(&rules);
            let log = set_table_log(&rules, 7);
            let all_points =
                mj_log::replay::replay(&mj_log::parse_jsonl(&log).expect("parse")).expect("replay");
            let keys: Vec<(i64, u64, u8)> = all_points
                .iter()
                .map(|d| (d.kyoku_idx, d.event_idx, d.seat))
                .collect();
            let v: Value = serde_json::from_str(
                &predict_truth(&log, &serde_json::to_string(&keys).unwrap()).expect("truth"),
            )
            .unwrap();
            let mut seen_manzu_wait = false;
            let mut opponents = 0;
            for p in v["points"].as_array().unwrap() {
                for o in p["opponents"].as_array().unwrap() {
                    opponents += 1;
                    let mut hand = [0u8; 34];
                    for x in o["hand"].as_array().unwrap() {
                        let t: Tile = x[0].as_str().unwrap().parse().unwrap();
                        hand[t.kind().index()] = x[1].as_u64().unwrap() as u8;
                    }
                    let total = o["tiles"].as_u64().unwrap() as u8;
                    let melds = (14 - total) / 3;
                    assert_eq!(
                        o["shanten"].as_i64().unwrap(),
                        i64::from(calc.shanten(&hand, melds)),
                        "{o}"
                    );
                    for w in o["waits"].as_array().unwrap() {
                        let k: Tile = w.as_str().unwrap().parse().unwrap();
                        let i = k.kind().index();
                        // ない牌（表にない種類・手に全部ある種類）を待ちにしない
                        assert!(copies[i] > 0 && hand[i] < copies[i], "{w} {o}");
                        seen_manzu_wait |= (1..8).contains(&i);
                    }
                }
            }
            assert!(opponents > 100, "{opponents}");
            // 萬子を全部入れた卓では、2m〜8m の待ちも出る（ある牌を「ない」と見ない）。1m・9m だけの卓では出ない
            assert_eq!(seen_manzu_wait, manzu_waits);
        }
    }
}
