//! 観測の網羅の確かめ A（オーナー 2026-12-13、OBSERVATION §6.1）：**どの判断でも、観測だけ**（`policy`・`events`）**から、
//! 席の視点の牌譜（mj-log の `redact(Viewer::Seat)`）の局の始まりからその判断までを組み直し、1 つずつ突き合わせる**。
//! 組み直す側（[`rebuild`]）は、観測の配列とルールの設定しか受け取らない。
//!
//! - 組み直せない欄（情報が観測に届いていない所）は [`KNOWN_GAPS`] に書く。**書いていない欄が食い違えば落ちる。書いてある欄が
//!   1 度も出なければ、それも落ちる**（直したら表から消す）。新しい観測の版は、この表が空で通ること
//! - わざと外しているもの：北抜き・暗槓・加槓の `tsumogiri`（D-146・D-147。[`D147`]）。`wall_commit`（牌山のハッシュ）と打ち手の名前は
//!   打ち方の材料でないので比べない。前の局の牌譜は観測に入れない決まり（OBSERVATION §3）

use mj_bots::RuleBot;
use mj_core::game::{Game, WallSource};
use mj_core::policy::uniform_choice;
use mj_core::rules::{Rules, presets};
use mj_core::tile::{Tile, TileKind};
use mj_features::obs::{MAX_EVENTS, Observation, Observer, RewardInput, ev};
use mj_features::tile_of_index;
use mj_log::{Viewer, redact, write};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;
use serde_json::{Value, json};
use std::collections::BTreeMap;

/// 今の観測の版で組み直せない欄：(欄, 中身)
const KNOWN_GAPS: &[(&str, &str)] = &[
    (
        "pon.consumed",
        "赤のある 5 のポンで、手から出した 2 枚に赤があったか（トークンは鳴いた牌だけ）",
    ),
    (
        "kyoku_start.tehais",
        "自分の配牌の赤（上と同じ。自分のポンに赤を使ったか）",
    ),
    (
        "chi.consumed",
        "チーで手から出した 2 枚（四麻だけ。トークンは鳴いた牌だけ）",
    ),
];
/// わざと観測に入れない欄（D-147）
const D147: [&str; 3] = ["ankan", "kakan", "kita"];
const UNKNOWN: usize = 37;
const LOST: &str = "lost";

fn plain(k: usize) -> Tile {
    Tile::plain(TileKind::new(k as u8).expect("kind"))
}

fn strs(v: &[Tile]) -> Value {
    let mut v = v.to_vec();
    v.sort();
    json!(v.iter().map(ToString::to_string).collect::<Vec<_>>())
}

/// 観測だけから、局の始まりからのイベント（席の視点の牌譜と同じ欄）を組み直す。分からない欄は `"lost"`
fn rebuild(rules: &Rules, sections: &[(&'static str, usize)], o: &Observation) -> Vec<Value> {
    let sec = |name: &str| {
        let mut at = 0;
        for (n, d) in sections {
            if *n == name {
                return &o.policy[at..at + d];
            }
            at += d;
        }
        panic!("{name}")
    };
    let hot = |v: &[f32]| v.iter().position(|&x| x == 1.0).expect("one-hot");
    let round = |x: f32| x.round() as i64;
    let n = usize::from(rules.table.num_players);
    let (hand, table, seats) = (sec("hand"), sec("table"), sec("seats"));
    let (bakaze, kyoku) = (27 + hot(&table[..4]), hot(&table[4..8]) + 1);
    // 東 1 局の親は席 0、局が進むごとに次の席（起家 ＝ 席 0）
    let oya = (kyoku - 1) % n;
    let seat = (oya + n - hot(&table[8..12])) % n;
    let abs = |rel: i16| (seat + rel as usize) % n;
    let tokens = &o.events;
    let reds_of = |k: usize| match k {
        4 => usize::from(rules.tiles.red_fives.m),
        13 => usize::from(rules.tiles.red_fives.p),
        22 => usize::from(rules.tiles.red_fives.s),
        _ => 0,
    };
    let red = |k: usize| Tile::new(TileKind::new(k as u8).expect("kind"), true).expect("red");
    // 赤の行方：見えている赤（河・鳴いた牌・表示牌・加槓・自分の手・自分のツモ）の数。ツモって切った牌を 2 度数えないよう、
    // 自分の手に今ある赤と、外に出た赤だけを数える
    let red_out = |k: usize| {
        let own =
            round(hand[34 + [4, 13, 22].iter().position(|&x| x == k).expect("five")]) as usize;
        let mut out = 0;
        for t in tokens {
            let is_red = (0..UNKNOWN as i16).contains(&t[2]) && {
                let x = tile_of_index(t[2] as usize);
                x.is_red() && x.kind().index() == k
            };
            match t[0] {
                // 鳴いた牌は河で数えてある
                ev::DISCARD | ev::DORA | ev::KAKAN if is_red => out += 1,
                _ => {}
            }
        }
        own + out
    };
    // 同じ種類の `total` 枚のうち、`shown`（鳴いた牌・加えた牌）を除いた手の中の牌
    let rest_of_four = |k: usize, shown: &[Tile]| {
        let r = reds_of(k) - shown.iter().filter(|t| t.is_red()).count();
        (0..4 - shown.len())
            .map(|i| if i < r { red(k) } else { plain(k) })
            .collect::<Vec<_>>()
    };
    let pon_consumed = |called: Tile| -> Option<Vec<Tile>> {
        let k = called.kind().index();
        // 後で加槓していれば 4 枚とも見えている
        if let Some(t) = tokens
            .iter()
            .find(|t| t[0] == ev::KAKAN && tile_of_index(t[2] as usize).kind() == called.kind())
        {
            return Some(rest_of_four(k, &[called, tile_of_index(t[2] as usize)]));
        }
        (reds_of(k) == 0 || red_out(k) == reds_of(k)).then(|| vec![plain(k); 2])
    };
    // 持ち点・供託は、今の値から立直の供託を戻す
    let deposit = i64::from(rules.points.riichi_deposit);
    let accepted: Vec<usize> = tokens
        .iter()
        .filter(|t| t[0] == ev::REACH_ACCEPTED)
        .map(|t| abs(t[1]))
        .collect();
    let mut scores: Vec<i64> = (0..n)
        .map(|s| {
            let rel = (s + n - seat) % n;
            round(seats[rel * 7] * 10000.0)
                + deposit * accepted.iter().filter(|&&a| a == s).count() as i64
        })
        .collect();
    let mut kyotaku = round(table[13] * 10.0) - accepted.len() as i64;
    let tile = |x: i16| tile_of_index(x as usize);
    // 自分の配牌：今の手に、出した牌を戻し、ツモった牌を除く
    let mut own = [0i32; 37];
    let mut own_known = true;
    let idx = |t: Tile| mj_features::tile_index(t);
    for k in 0..34 {
        let c = round(hand[k] * 4.0) as i32;
        let r = [4, 13, 22]
            .iter()
            .position(|&x| x == k)
            .map_or(0, |i| round(hand[34 + i]) as i32);
        if r > 0 {
            own[idx(red(k))] += r;
        }
        own[idx(plain(k))] += c - r;
    }
    let mut body = Vec::new();
    for (i, t) in tokens.iter().enumerate() {
        assert_eq!(t[5] as usize, i, "position");
        let actor = abs(t[1]);
        let mine = t[1] == 0;
        let mut put = |v: &[Tile], s: i32| {
            if mine {
                for x in v {
                    own[idx(*x)] += s;
                }
            }
        };
        body.push(match t[0] {
            ev::DORA if i == 0 => json!(null),
            ev::DORA => json!({"type": "dora", "dora_indicator": tile(t[2]).to_string()}),
            ev::DRAW => {
                let mut v = json!({"type": "tsumo", "actor": actor, "pai": "?"});
                if t[2] != UNKNOWN as i16 {
                    put(&[tile(t[2])], -1);
                    v["pai"] = json!(tile(t[2]).to_string());
                }
                if t[3] == 1 {
                    v["rinshan"] = json!(true);
                }
                v
            }
            ev::DISCARD => {
                put(&[tile(t[2])], 1);
                json!({"type": "dahai", "actor": actor, "pai": tile(t[2]).to_string(), "tsumogiri": t[3] == 1})
            }
            ev::REACH => json!({"type": "reach", "actor": actor}),
            ev::REACH_ACCEPTED => json!({"type": "reach_accepted", "actor": actor}),
            ev::CHI => json!({"type": "chi", "actor": actor, "target": abs(t[3]), "pai": tile(t[2]).to_string(), "consumed": LOST}),
            ev::PON => {
                let c = pon_consumed(tile(t[2]));
                if let Some(c) = &c {
                    put(c, 1);
                } else if mine {
                    own_known = false;
                }
                json!({"type": "pon", "actor": actor, "target": abs(t[3]), "pai": tile(t[2]).to_string(),
                       "consumed": c.map_or(json!(LOST), |c| strs(&c))})
            }
            ev::DAIMINKAN => {
                let c = rest_of_four(tile(t[2]).kind().index(), &[tile(t[2])]);
                put(&c, 1);
                json!({"type": "daiminkan", "actor": actor, "target": abs(t[3]), "pai": tile(t[2]).to_string(), "consumed": strs(&c)})
            }
            ev::ANKAN if t[2] == UNKNOWN as i16 => {
                json!({"type": "ankan", "actor": actor, "consumed": ["?", "?", "?", "?"]})
            }
            ev::ANKAN => {
                let c = rest_of_four(tile(t[2]).kind().index(), &[]);
                put(&c, 1);
                json!({"type": "ankan", "actor": actor, "consumed": strs(&c)})
            }
            ev::KAKAN => {
                put(&[tile(t[2])], 1);
                let c = rest_of_four(tile(t[2]).kind().index(), &[tile(t[2])]);
                json!({"type": "kakan", "actor": actor, "pai": tile(t[2]).to_string(), "consumed": strs(&c)})
            }
            ev::KITA => {
                put(&[tile(t[2])], 1);
                json!({"type": "kita", "actor": actor, "pai": tile(t[2]).to_string()})
            }
            x => panic!("event {x}"),
        });
        if mine && t[0] == ev::CHI {
            own_known = false;
        }
    }
    let first: Vec<Tile> = (0..37)
        .flat_map(|i| std::iter::repeat_n(tile_of_index(i), own[i].max(0) as usize))
        .collect();
    let tehais: Vec<Value> = (0..n)
        .map(|s| match (s == seat, own_known) {
            (true, true) => strs(&first),
            (true, false) => json!(LOST),
            _ => json!(vec!["?"; 13]),
        })
        .collect();
    body[0] = json!({"type": "kyoku_start", "bakaze": plain(bakaze).to_string(), "kyoku": kyoku, "honba": round(table[12] * 10.0),
                     "kyotaku": kyotaku, "oya": oya, "scores": scores, "dora_indicator": tile(tokens[0][2]).to_string(), "tehais": tehais});
    for b in &mut body[1..] {
        if b["type"] == "reach_accepted" {
            scores[b["actor"].as_u64().expect("actor") as usize] -= deposit;
            kyotaku += 1;
            b["scores"] = json!(scores);
            b["kyotaku"] = json!(kyotaku);
        }
    }
    body
}

/// 牌譜の側：比べる形にそろえる（牌の並びを整え、比べない欄を消す）
fn normalize(mut v: Value, dropped: &mut u64) -> Value {
    let ty = v["type"].as_str().expect("type").to_string();
    let sort = |x: &mut Value| {
        if x.as_array().is_some_and(|a| a.iter().all(|s| s != "?")) {
            let mut t: Vec<Tile> = x
                .as_array()
                .expect("array")
                .iter()
                .map(|s| s.as_str().expect("str").parse().expect("tile"))
                .collect();
            t.sort();
            *x = strs(&t);
        }
    };
    if let Some(c) = v.get_mut("consumed") {
        sort(c);
    }
    if let Some(Value::Array(h)) = v.get_mut("tehais") {
        h.iter_mut().for_each(sort);
    }
    if D147.contains(&ty.as_str())
        && v.as_object_mut()
            .expect("object")
            .remove("tsumogiri")
            .is_some()
    {
        *dropped += 1;
    }
    v
}

#[derive(Default)]
struct Count {
    decisions: u64,
    events: u64,
    d147: u64,
    max_len: usize,
    /// 組み直せなかった欄 → (イベントの数, その欄のある判断の数)
    gaps: BTreeMap<String, (u64, u64)>,
}

fn compare(want: &[Value], got: &[Value], c: &mut Count, what: &str) {
    assert_eq!(want.len(), got.len(), "{what}: number of events");
    let mut here: BTreeMap<String, u64> = BTreeMap::new();
    for (i, (w, g)) in want.iter().zip(got).enumerate() {
        c.events += 1;
        let (wo, go) = (
            w.as_object().expect("object"),
            g.as_object().expect("object"),
        );
        let keys = |o: &serde_json::Map<String, Value>| {
            let mut k: Vec<String> = o.keys().cloned().collect();
            k.sort();
            k
        };
        assert_eq!(keys(wo), keys(go), "{what}: event {i} fields {w} / {g}");
        for (k, x) in wo {
            if *x == go[k] {
                continue;
            }
            let name = format!("{}.{k}", w["type"].as_str().expect("type"));
            assert!(
                KNOWN_GAPS.iter().any(|(n, _)| *n == name),
                "{what}: event {i} {name}: log {x}, rebuilt {}",
                go[k]
            );
            // 「分からない」と分かっていること（間違った値を組み立てていないこと）
            assert!(
                go[k].to_string().contains(LOST),
                "{what}: event {i} {name}: log {x}, rebuilt {}",
                go[k]
            );
            *here.entry(name).or_default() += 1;
        }
    }
    for (k, v) in here {
        let e = c.gaps.entry(k).or_default();
        e.0 += v;
        e.1 += 1;
    }
}

fn run(rules: &Rules, games: u64, random: bool, c: &mut Count) {
    let bot = RuleBot::new(rules);
    let obs = Observer::new(rules);
    let sections = obs.layout().sections;
    let mut rng = ChaCha8Rng::seed_from_u64(5);
    let start = json!({"type": "game_start", "rules": write::rules_json(rules)});
    let reward = RewardInput::default();
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(900 + seed));
        // 席ごとの、今の局の席の視点の牌譜（伸ばしていく）
        let mut logs: Vec<Vec<Value>> = Vec::new();
        let mut kyoku = usize::MAX;
        while !g.is_over() {
            let k = g.current_kyoku();
            let events = k.events();
            let now = g.kyokus().count();
            if now != kyoku {
                (kyoku, logs) = (now, vec![Vec::new(); usize::from(rules.table.num_players)]);
            }
            let mut acts = Vec::new();
            for d in g.decisions() {
                let log = &mut logs[usize::from(d.seat)];
                let fresh: Vec<Value> = std::iter::once(start.clone())
                    .chain(events[log.len()..].iter().map(write::event_body))
                    .collect();
                for v in redact(&fresh, Viewer::Seat(d.seat))
                    .expect("redact")
                    .into_iter()
                    .skip(1)
                {
                    log.push(normalize(v, &mut c.d147));
                }
                let o = obs.observe(events, d.seat, &d.choices, &reward);
                c.decisions += 1;
                c.max_len = c.max_len.max(o.events.len());
                let got = rebuild(rules, &sections, &o);
                compare(
                    log,
                    &got,
                    c,
                    &format!("game {seed} kyoku {now} seat {}", d.seat),
                );
                acts.push((
                    d.seat,
                    if random {
                        uniform_choice(&mut rng, &d.choices)
                    } else {
                        bot.choose(k, d)
                    },
                ));
            }
            g.step(&acts).expect("legal");
        }
    }
}

#[test]
fn every_decision_rebuilds_the_seat_log_from_the_observation_alone() {
    let mut seen: BTreeMap<String, (u64, u64)> = BTreeMap::new();
    for (name, rules, games) in [
        ("tenhou-sanma", presets::tenhou_sanma(), 6),
        ("mjsoul-sanma", presets::mjsoul_sanma(), 6),
        ("test-yonma", presets::test_yonma(), 3),
    ] {
        for random in [false, true] {
            let mut c = Count::default();
            run(&rules, games, random, &mut c);
            eprintln!(
                "{name} random={random}: {} decisions, {} events compared, longest {} tokens, D-147 fields left out {}, gaps {:?}",
                c.decisions, c.events, c.max_len, c.d147, c.gaps
            );
            assert!(c.decisions > 1000 && c.max_len <= MAX_EVENTS);
            assert!(c.d147 > 0 || rules.kita.mode == mj_core::rules::KitaMode::None);
            for (k, v) in c.gaps {
                let e = seen.entry(k).or_default();
                *e = (e.0 + v.0, e.1 + v.1);
            }
        }
    }
    for (k, what) in KNOWN_GAPS {
        assert!(
            seen.contains_key(*k),
            "{k} は組み直せるようになった（{what}）。KNOWN_GAPS から消す"
        );
    }
}
