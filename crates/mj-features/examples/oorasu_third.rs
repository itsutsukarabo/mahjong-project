//! 見張りの項目「オーラス 3 位で、着順の変わらない和了」（オーナー 2026-12-17。数え方は STAGE3_PLAN §11.2、値を見る前に決めたもの）。
//! 三麻の半荘の全情報の牌譜を読むだけ。ドラの決め方・点の移動・順位は mj-core のものを使う。
//!
//! cargo run --release -p mj-features --example oorasu_third -- [--games 1500] 牌譜.jsonl [...]
//!
//! 場面 ＝ オーラス（南 3 局）の始まりに 3 位の子。誤り ＝ 和了して、局の後も 3 位のまま。ただし立直の和了で、裏ドラの表示牌が
//! 和了した人から見えていない別の牌だったら 2 位以上になりえたもの（裏ドラしだい）は数えない。延長戦・半荘が終わらない和了は分ける。
use mj_core::game::ranks;
use mj_core::rules::Rules;
use mj_core::score::{PayCtx, hora_deltas};
use mj_core::tile::Tile;
use mj_core::wall::{dora_kinds_from_indicator, tile_multiset};
use mj_core::yaku::base_and_limit;
use serde_json::{Value, json};
use std::collections::BTreeMap;

const KINDS: usize = 34;

#[derive(Debug, Clone, PartialEq)]
pub struct Scene {
    pub game: usize,
    /// 延長戦（西場）か
    pub west: bool,
    pub oya: bool,
    pub win: Option<Win>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Win {
    /// この局で半荘が終わったか
    pub ends: bool,
    /// 局の後も 3 位のままか
    pub same: bool,
    pub riichi: bool,
    /// 裏ドラの表示牌を見えていない牌からでたらめに引いたとき、2 位以上になる確率（`same` の立直の和了だけ。ほかは 0）
    pub ura_raise: f64,
}

impl Win {
    /// 誤り：着順が変わらず、裏ドラしだいでもなかった
    pub fn mistake(&self) -> bool {
        self.same && self.ura_raise == 0.0
    }
}

fn tile(v: &Value) -> Tile {
    v.as_str().expect("tile").parse().expect("tile")
}

fn add(c: &mut [u32; KINDS], v: &Value) {
    match v.as_array() {
        Some(a) => a.iter().for_each(|x| c[tile(x).kind().index()] += 1),
        None => c[tile(v).kind().index()] += 1,
    }
}

/// 表示牌 1 枚がその種類のときに増える翻（`held`：和了した人の牌〔手・和了牌・副露・抜いた北〕の種類ごとの枚数）
fn han_of(rules: &Rules, held: &[u32; KINDS], k: usize) -> usize {
    let kind = mj_core::tile::TileKind::new(k as u8).expect("kind");
    dora_kinds_from_indicator(rules.tiles.manzu, kind)
        .iter()
        .map(|d| held[d.index()] as usize)
        .sum()
}

/// 見えていない牌 `unseen` から表示牌を `m` 枚引くときの、増える翻 → 確率
pub fn ura_dist(rules: &Rules, held: &[u32; KINDS], unseen: &[u32; KINDS], m: usize) -> Vec<f64> {
    // 引いた枚数 → 翻 → 組み合わせの数
    let mut ways: Vec<Vec<f64>> = vec![vec![0.0]; m + 1];
    ways[0][0] = 1.0;
    for (k, &left) in unseen.iter().enumerate() {
        let (n, h) = (left as usize, han_of(rules, held, k));
        let mut next = ways.clone();
        let mut comb = 1.0;
        for j in 1..=n.min(m) {
            comb = comb * (n + 1 - j) as f64 / j as f64;
            for used in 0..=m - j {
                for (u, w) in ways[used].iter().enumerate() {
                    if *w > 0.0 {
                        let to = &mut next[used + j];
                        if to.len() <= u + h * j {
                            to.resize(u + h * j + 1, 0.0);
                        }
                        to[u + h * j] += w * comb;
                    }
                }
            }
        }
        ways = next;
    }
    let total: f64 = ways[m].iter().sum();
    ways[m].iter().map(|w| w / total.max(1.0)).collect()
}

pub fn scenes(game: usize, ev: &[Value]) -> Vec<Scene> {
    let rules: Rules = serde_json::from_value(ev[0]["rules"].clone()).expect("rules");
    let n = rules.table.num_players;
    assert_eq!(n, 3, "三麻の半荘の牌譜だけ");
    let last = ev
        .iter()
        .filter(|e| e["type"] == "kyoku_start")
        .map(|e| e["kyoku_idx"].as_i64().expect("kyoku_idx"))
        .max()
        .expect("kyoku");
    let mut out = Vec::new();
    for ks in ev.iter().filter(|e| e["type"] == "kyoku_start") {
        let wind = ks["bakaze"].as_str().expect("bakaze");
        if !(wind == "W" || wind == "N" || (wind == "S" && ks["kyoku"] == 3)) {
            continue;
        }
        let idx = ks["kyoku_idx"].as_i64().expect("kyoku_idx");
        let k: Vec<&Value> = ev.iter().filter(|e| e["kyoku_idx"] == idx).collect();
        let start: Vec<i32> = serde_json::from_value(ks["scores"].clone()).expect("scores");
        let seat = ranks(&start).iter().position(|&r| r == 3).expect("third");
        let oya = ks["oya"].as_u64().expect("oya") as usize;
        let end = k.iter().find(|e| e["type"] == "kyoku_end").expect("end");
        let after: Vec<i32> = serde_json::from_value(end["scores"].clone()).expect("scores");
        let hora = k
            .iter()
            .find(|e| e["type"] == "hora" && e["actor"] == seat as u64);
        let win = hora.map(|h| {
            let riichi = k
                .iter()
                .any(|e| e["type"] == "reach_accepted" && e["actor"] == seat as u64);
            let same = ranks(&after)[seat] == 3;
            let mut w = Win {
                ends: idx == last,
                same,
                riichi,
                ura_raise: 0.0,
            };
            if same && riichi && h["yakuman"] == 0 {
                w.ura_raise = ura_raise(&rules, &k, h, &after, seat, oya);
            }
            w
        });
        out.push(Scene {
            game,
            west: wind != "S",
            oya: seat == oya,
            win,
        });
    }
    out
}

/// 裏ドラの表示牌が別の牌だったら 2 位以上になった確率（見えていない牌から、実際と同じ枚数を引く）
fn ura_raise(
    rules: &Rules,
    k: &[&Value],
    h: &Value,
    after: &[i32],
    seat: usize,
    oya: usize,
) -> f64 {
    let tsumo = h["target"] == seat as u64;
    let (mut seen, mut held) = ([0u32; KINDS], [0u32; KINDS]);
    add(&mut held, &h["hand"]["tehai"]);
    add(&mut seen, &h["hand"]["tehai"]);
    add(&mut held, &h["pai"]);
    if tsumo {
        add(&mut seen, &h["pai"]);
    }
    for e in k {
        let mine = e["actor"] == seat as u64;
        match e["type"].as_str().expect("type") {
            "kyoku_start" | "dora" => add(&mut seen, &e["dora_indicator"]),
            "dahai" => add(&mut seen, &e["pai"]),
            "pon" | "chi" | "daiminkan" => {
                add(&mut seen, &e["consumed"]);
                if mine {
                    add(&mut held, &e["consumed"]);
                    add(&mut held, &e["pai"]);
                }
            }
            "ankan" => {
                add(&mut seen, &e["consumed"]);
                if mine {
                    add(&mut held, &e["consumed"]);
                }
            }
            "kakan" | "kita" => {
                add(&mut seen, &e["pai"]);
                if mine {
                    add(&mut held, &e["pai"]);
                }
            }
            _ => {}
        }
    }
    let mut unseen = [0u32; KINDS];
    for t in tile_multiset(&rules.tiles) {
        unseen[t.kind().index()] += 1;
    }
    for (u, s) in unseen.iter_mut().zip(seen) {
        *u = u.checked_sub(s).expect("見えている牌が多すぎる");
    }
    let ura = h["ura_indicators"].as_array().expect("ura");
    let real: usize = ura
        .iter()
        .map(|t| han_of(rules, &held, tile(t).kind().index()))
        .sum();
    let logged: u64 = h["yaku"]
        .as_array()
        .expect("yaku")
        .iter()
        .filter(|y| y["id"] == "ura")
        .map(|y| y["han"].as_u64().expect("han"))
        .sum();
    assert_eq!(real as u64, logged, "裏ドラの翻がエンジンの記録と違う");
    let honba = k[0]["honba"].as_u64().expect("honba") as u32;
    let ctx = PayCtx {
        n: rules.table.num_players,
        oya: oya as u8,
        honba,
    };
    let loser = (!tsumo).then(|| h["target"].as_u64().expect("target") as u8);
    let (han, fu) = (
        h["han"].as_u64().expect("han") as usize,
        h["fu"].as_u64().expect("fu") as u8,
    );
    let pay = |han: usize| {
        let (base, _) = base_and_limit(rules, han.min(255) as u8, fu, 0);
        hora_deltas(rules, ctx, seat as u8, loser, base, None, true).0
    };
    let now = pay(han);
    ura_dist(rules, &held, &unseen, ura.len())
        .iter()
        .enumerate()
        .filter(|(u, p)| {
            **p > 0.0 && {
                let d = pay(han - real + u);
                let s: Vec<i32> = (0..after.len()).map(|i| after[i] + d[i] - now[i]).collect();
                ranks(&s)[seat] < 3
            }
        })
        .map(|(_, p)| p)
        .sum()
}

/// 割合と、半荘ごとに束ねた 95% の幅：Σx / Σy
fn ratio(games: usize, rows: &[(usize, f64, f64)]) -> Value {
    let mut g: BTreeMap<usize, (f64, f64)> = BTreeMap::new();
    for (i, x, y) in rows {
        let e = g.entry(*i).or_default();
        e.0 += x;
        e.1 += y;
    }
    let (x, y) = g.values().fold((0.0, 0.0), |a, b| (a.0 + b.0, a.1 + b.1));
    if y == 0.0 {
        return json!({"k": 0, "n": 0});
    }
    let r = x / y;
    let ss: f64 = g.values().map(|(a, b)| (a - r * b).powi(2)).sum();
    let m = games as f64;
    let se = (ss * m / (m - 1.0).max(1.0)).sqrt() / y;
    let f = |v: f64| (v * 1e4).round() / 1e4;
    json!({"k": x, "n": y, "share": f(r), "pm95": f(1.96 * se)})
}

pub fn summary(games: usize, all: &[Scene]) -> Value {
    let part = |west: bool| {
        let s: Vec<&Scene> = all.iter().filter(|s| s.west == west && !s.oya).collect();
        let wins: Vec<(usize, &Win)> = s
            .iter()
            .filter_map(|x| x.win.as_ref().map(|w| (x.game, w)))
            .collect();
        let ends: Vec<&(usize, &Win)> = wins.iter().filter(|(_, w)| w.ends).collect();
        let go: Vec<&(usize, &Win)> = wins.iter().filter(|(_, w)| !w.ends).collect();
        let b = |x: bool| f64::from(u8::from(x));
        let same: Vec<&Win> = ends.iter().map(|(_, w)| *w).filter(|w| w.same).collect();
        json!({
            "scenes": s.len(),
            "per_win": ratio(games, &ends.iter().map(|(g, w)| (*g, b(w.mistake()), 1.0)).collect::<Vec<_>>()),
            "per_scene": ratio(games, &s.iter().map(|x| (x.game, b(x.win.as_ref().is_some_and(|w| w.ends && w.mistake())), 1.0)).collect::<Vec<_>>()),
            "wins_that_end": ends.len(),
            "raised": ends.iter().filter(|(_, w)| !w.same).count(),
            "mistake_riichi": same.iter().filter(|w| w.mistake() && w.riichi).count(),
            "mistake_other": same.iter().filter(|w| w.mistake() && !w.riichi).count(),
            "ura_gamble": same.iter().filter(|w| !w.mistake()).count(),
            "ura_gamble_under_5pct": same.iter().filter(|w| !w.mistake() && w.ura_raise < 0.05).count(),
            "wins_that_continue": go.len(),
            "continue_same_rank": go.iter().filter(|(_, w)| w.same).count(),
        })
    };
    json!({
        "games": games,
        "oorasu": part(false),
        "west": part(true),
        "oya_scenes_not_counted": all.iter().filter(|s| s.oya).count(),
        "oya_wins_not_counted": all.iter().filter(|s| s.oya && s.win.is_some()).count(),
    })
}

#[allow(dead_code)]
fn main() {
    let mut limit = 1500usize;
    let mut logs = Vec::new();
    let mut a = std::env::args().skip(1);
    while let Some(x) = a.next() {
        if x == "--games" {
            limit = a.next().expect("value").parse().expect("number");
        } else {
            logs.push(x);
        }
    }
    let (mut games, mut all) = (0, Vec::new());
    'read: for p in &logs {
        for text in std::fs::read_to_string(p).expect("log").split("\n\n") {
            if text.trim().is_empty() {
                continue;
            }
            if games == limit {
                break 'read;
            }
            all.extend(scenes(games, &mj_log::parse_jsonl(text).expect("jsonl")));
            games += 1;
        }
    }
    assert_eq!(games, limit, "半荘が足りない");
    println!("{}", summary(games, &all));
}
