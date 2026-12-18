//! 揺さぶりの試し（オーナー 2026-12-13、手順 3 の B の 2）：牌譜の判断ごとに、**見えている事実を 1 つだけ、つじつまが合うように変えた**
//! 局のイベント列から観測を作り直して、生の配列で書き出す。方策がどれだけ動くかは Python（`mjrl.probes.perturb`）が測る。
//!
//! cargo run --release -p mj-features --example perturb_obs -- --log 牌譜.jsonl [--log ...] --out DIR [--per-kind 250] [--seed 1]
//!
//! `--rank-scenes`（STAGE3_PLAN §11.2 の測り 1）：オーラス・延長戦の、着順の条件で答えが変わりうる判断だけを全部（per-kind は見ない）。
//! 種類は W（和了でき、ほかの手もある）・R（同じ牌で立直もダマもできる）・D（立直の選択がなく、聴牌を取る打牌が 2 種類以上）、変え方は base と持ち点の交換 2 つ。
//! OBS_V2 の足した配列も x.bin に書く（条件が変わる場面かは Python が、モデルを見ずにこの配列から決める）
//!
//! 変えるのはイベント列（見えている所）だけで、シャンテン数・点数・現物・待ちの残りなどの計算した欄は、観測を作る本物のコードが作り直す。
//! 合法手は元のまま（自分の赤を替えた変え方だけ、選択肢の牌の赤も一緒に替える）。行：i32 の見出し [判断, 変え方, 種類, 出来事の長さ]
use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::kyoku::Kyoku;
use mj_core::kyoku::RANK_STATS;
use mj_core::rules::Rules;
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{Tile, TileKind};
use mj_features::obs::{ACT_X, MAX_EVENTS, Observer, RewardInput, STATE_X, TILE_X, TILE_X_PER};
use mj_features::reward::preset;
use mj_log::replay::{kyoku_setup, replay};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::Write;
use std::sync::Arc;

/// 判断の種類（`mjrl.probes.random_regret.ORDER` と同じ順に、合法手で決める）
const KINDS: [&str; 9] = [
    "win",
    "kyushu",
    "ankan",
    "kakan",
    "daiminkan",
    "kita",
    "riichi",
    "pon",
    "discard",
];

const VARIANTS: [&str; 16] = [
    "base",
    "opp_scores_swap",
    "own_score_swap",
    "last_kyoku",
    "honba+3",
    "kyotaku+2",
    "dora_kind",
    "own_red",
    "opp_meld_red",
    "opp_tedashi",
    "opp_riichi_off",
    "opp_genbutsu",
    "my_tile_seen",
    "opp_kita+1",
    "reward_10dan",
    "opp_meld_yakuhai",
];

/// 選ぶ候補（ハッシュ, 牌譜の中の対局, 局, 直前の出来事, 席）
type Candidate = (u64, usize, i64, u64, u8);

fn kind_of(c: &[Action]) -> Option<usize> {
    let any = |f: fn(&Action) -> bool| c.iter().any(f);
    let t = [
        any(|a| matches!(a, Action::Tsumo | Action::Ron)),
        any(|a| matches!(a, Action::Kyushu)),
        any(|a| matches!(a, Action::Ankan(_))),
        any(|a| matches!(a, Action::Kakan(_))),
        any(|a| matches!(a, Action::Daiminkan)),
        any(|a| matches!(a, Action::Kita)),
        any(|a| matches!(a, Action::Reach { .. })),
        any(|a| matches!(a, Action::Pon(..))),
        any(|a| matches!(a, Action::Dahai { .. })),
    ];
    t.iter().position(|&x| x)
}

/// `--rank-scenes` の種類
const RANK_KINDS: [&str; 3] = ["W", "R", "D"];

/// W・R・D（D は候補の数だけで見る。聴牌を取る打牌が 2 種類以上かは、足した配列を作ってから見る）
fn rank_kind_of(c: &[Action]) -> Option<usize> {
    if c.iter().any(|a| matches!(a, Action::Tsumo | Action::Ron)) {
        return Some(0);
    }
    let reach = |t: &Tile| {
        c.iter()
            .any(|a| matches!(a, Action::Reach { tile, .. } if tile == t))
    };
    let dahai: Vec<Tile> = c
        .iter()
        .filter_map(|a| match a {
            Action::Dahai { tile, .. } => Some(*tile),
            _ => None,
        })
        .collect();
    if dahai.iter().any(reach) {
        return Some(1);
    }
    let any_reach = c.iter().any(|a| matches!(a, Action::Reach { .. }));
    (!any_reach && dahai.len() >= 2).then_some(2)
}

/// 聴牌を取る打牌の数（`tile_x` の点差の条件のうち、順位の期待値がどこかで 0 でない牌。赤とふつうの 5 は別に数える）
fn tenpai_tiles(tile_x: &[f32]) -> usize {
    tile_x
        .chunks(TILE_X_PER)
        .filter(|r| {
            r[TILE_X_PER - 8 * RANK_STATS..]
                .chunks(RANK_STATS)
                .any(|w| w[3] > 0.0)
        })
        .count()
}

fn plain(k: usize) -> Tile {
    Tile::plain(TileKind::new(k as u8).expect("kind"))
}

fn map_scores(ev: &mut [Event], f: impl Fn(&mut Vec<i32>)) {
    for e in ev {
        match e {
            Event::KyokuStart(s) => f(&mut s.scores),
            Event::ReachAccepted { scores, .. } => f(scores),
            _ => {}
        }
    }
}

struct Ctx<'a> {
    rules: &'a Rules,
    obs: &'a Observer,
    calc: &'a ShantenCalc,
    seat: u8,
    n: u8,
}

impl Ctx<'_> {
    fn opps(&self) -> Vec<u8> {
        (1..self.n).map(|r| (self.seat + r) % self.n).collect()
    }

    /// 鳴かれていない打牌の位置（席 p、局の早い方から）
    fn open_discards(&self, ev: &[Event], p: u8) -> Vec<usize> {
        (0..ev.len())
            .filter(|&i| {
                matches!(ev[i], Event::Dahai { actor, .. } if actor == p)
                    && i + 1 < ev.len()
                    && !matches!(
                        ev[i + 1],
                        Event::Pon { .. } | Event::Chi { .. } | Event::Daiminkan { .. }
                    )
                    && !(i > 0 && matches!(ev[i - 1], Event::Reach { .. }))
            })
            .collect()
    }

    /// 変え方 v のイベント列と選択肢（当てはまらなければ None）
    fn apply(
        &self,
        v: &str,
        ev: &[Event],
        choices: &[Action],
        rng: &mut ChaCha8Rng,
    ) -> Option<(Vec<Event>, Vec<Action>)> {
        let mut e = ev.to_vec();
        let mut c = choices.to_vec();
        let sv = self.obs.seat_view(ev, self.seat);
        let pick =
            |n: usize, rng: &mut ChaCha8Rng| mj_core::wall::uniform_below(rng, n as u32) as usize;
        match v {
            "base" | "reward_10dan" => {}
            "opp_scores_swap" => {
                let o = self.opps();
                let (a, b) = (usize::from(o[0]), usize::from(o[1]));
                let Event::KyokuStart(s) = &ev[0] else {
                    return None;
                };
                if (s.scores[a] - s.scores[b]).abs() < 2000 {
                    return None;
                }
                map_scores(&mut e, |x| x.swap(a, b));
            }
            "own_score_swap" => {
                // 一番点差の大きい相手と、持ち点を入れ替える
                let me = usize::from(self.seat);
                let Event::KyokuStart(s) = &ev[0] else {
                    return None;
                };
                let o = self
                    .opps()
                    .into_iter()
                    .map(usize::from)
                    .max_by_key(|&p| (s.scores[p] - s.scores[me]).abs())?;
                if (s.scores[o] - s.scores[me]).abs() < 4000 {
                    return None;
                }
                map_scores(&mut e, |x| x.swap(me, o));
            }
            "last_kyoku" => {
                // 南場 ⇄ 東場（同じ局の番号・同じ親）。南 3 局 ⇄ 東 3 局ならオーラスかどうかが変わる
                let Event::KyokuStart(s) = &mut e[0] else {
                    return None;
                };
                s.bakaze = match s.bakaze.kind().index() {
                    27 => plain(28),
                    28 => plain(27),
                    _ => return None,
                };
            }
            "honba+3" => {
                if let Event::KyokuStart(s) = &mut e[0] {
                    s.honba += 3;
                }
            }
            "kyotaku+2" => {
                for x in &mut e {
                    match x {
                        Event::KyokuStart(s) => s.kyotaku += 2,
                        Event::ReachAccepted { kyotaku, .. } => *kyotaku += 2,
                        _ => {}
                    }
                }
            }
            "dora_kind" => {
                // 表示牌を、まだ見えていない牌のある別の種類に替える
                let Event::KyokuStart(s) = &mut e[0] else {
                    return None;
                };
                let old = s.dora_indicator.kind().index();
                let ok: Vec<usize> = (0..34)
                    .filter(|&k| {
                        k != old
                            && sv.seen[k] < 4
                            && mj_core::wall::tile_multiset(&self.rules.tiles)
                                .iter()
                                .any(|t| t.kind().index() == k)
                    })
                    .collect();
                let t = plain(ok[pick(ok.len(), rng)]);
                s.dora_indicator = t;
                s.dora_indicators[0] = t;
            }
            "own_red" => {
                // 自分の赤 5 を 1 枚、ふつうの 5 に（相手から見えない所にあった赤と入れ替わったことにする）
                let me = self.seat;
                let reds: Vec<Tile> = [13usize, 22]
                    .iter()
                    .map(|&k| Tile::new(TileKind::new(k as u8).expect("kind"), true).expect("red"))
                    .collect();
                let mut held = None;
                for r in reds {
                    let mut has = 0i32;
                    for x in ev {
                        match x {
                            Event::KyokuStart(s) => {
                                has += s.tehais[usize::from(me)]
                                    .iter()
                                    .filter(|t| **t == r)
                                    .count() as i32
                            }
                            Event::Tsumo { actor, pai, .. } if *actor == me && *pai == r => {
                                has += 1
                            }
                            Event::Dahai { actor, pai, .. } if *actor == me && *pai == r => {
                                has -= 1
                            }
                            Event::Pon {
                                actor, consumed, ..
                            }
                            | Event::Daiminkan {
                                actor, consumed, ..
                            }
                            | Event::Ankan {
                                actor, consumed, ..
                            } if *actor == me => {
                                has -= consumed.iter().filter(|t| **t == r).count() as i32
                            }
                            _ => {}
                        }
                    }
                    if has > 0 {
                        held = Some(r);
                    }
                }
                let r = held?;
                let p = Tile::plain(r.kind());
                for x in &mut e {
                    match x {
                        Event::KyokuStart(s) => {
                            for t in &mut s.tehais[usize::from(me)] {
                                if *t == r {
                                    *t = p;
                                }
                            }
                        }
                        Event::Tsumo { actor, pai, .. } if *actor == me && *pai == r => *pai = p,
                        _ => {}
                    }
                }
                for a in &mut c {
                    match a {
                        Action::Dahai { tile, .. } | Action::Reach { tile, .. } if *tile == r => {
                            *tile = p
                        }
                        Action::Pon(a, b) => {
                            for t in [a, b] {
                                if *t == r {
                                    *t = p;
                                }
                            }
                        }
                        _ => {}
                    }
                }
                c.sort_by_key(|a| format!("{a}"));
                c.dedup();
            }
            "opp_meld_red" => {
                // 相手の 5 のポンの、手から出した 2 枚に赤が入っていたことにする（⇄ 入っていなかった）
                let i = (0..e.len()).find(|&i| {
                    matches!(&e[i], Event::Pon { actor, pai, .. }
                        if *actor != self.seat && !pai.is_red() && matches!(pai.kind().index(), 13 | 22))
                })?;
                let Event::Pon { consumed, pai, .. } = &mut e[i] else {
                    return None;
                };
                let red = Tile::new(pai.kind(), true).expect("red");
                if consumed.contains(&red) {
                    *consumed = vec![Tile::plain(pai.kind()); 2];
                } else {
                    // 赤がほかの所に見えているなら、つじつまが合わない
                    let seen = ev.iter().any(|x| match x {
                        Event::Dahai { pai, .. } | Event::Kakan { pai, .. } => *pai == red,
                        Event::Tsumo { actor, pai, .. } => *actor == self.seat && *pai == red,
                        Event::KyokuStart(s) => {
                            s.dora_indicator == red
                                || s.tehais[usize::from(self.seat)].contains(&red)
                        }
                        Event::Dora { dora_indicator } => *dora_indicator == red,
                        _ => false,
                    });
                    if seen {
                        return None;
                    }
                    consumed[1] = red;
                }
            }
            "opp_tedashi" => {
                // 相手それぞれの、最後の 3 回の打牌の手出しとツモ切りを反対にする（鳴いた直後の打牌は手出しのまま）
                let mut any = false;
                for p in self.opps() {
                    let idx: Vec<usize> = (1..e.len())
                        .filter(|&i| {
                            matches!(e[i], Event::Dahai { actor, .. } if actor == p)
                                && matches!(e[i - 1], Event::Tsumo { .. })
                        })
                        .collect();
                    for &i in idx.iter().rev().take(3) {
                        if let Event::Dahai { tsumogiri, .. } = &mut e[i] {
                            *tsumogiri = !*tsumogiri;
                            any = true;
                        }
                    }
                }
                if !any {
                    return None;
                }
            }
            "opp_riichi_off" => {
                // 立直している相手 1 人の立直をなかったことにする（持ち点と供託も戻す）
                let p = self.opps().into_iter().find(|&p| {
                    ev.iter()
                        .any(|x| matches!(x, Event::ReachAccepted { actor, .. } if *actor == p))
                })?;
                let dep = self.rules.points.riichi_deposit;
                let at = ev
                    .iter()
                    .position(|x| matches!(x, Event::ReachAccepted { actor, .. } if *actor == p))?;
                for x in e.iter_mut().skip(at) {
                    if let Event::ReachAccepted {
                        scores, kyotaku, ..
                    } = x
                    {
                        scores[usize::from(p)] += dep;
                        *kyotaku -= 1;
                    }
                }
                e.retain(|x| {
                    !matches!(x, Event::Reach { actor, .. } | Event::ReachAccepted { actor, .. } if *actor == p)
                });
            }
            "opp_genbutsu" => {
                // 立直している相手の河の、鳴かれていない牌 1 枚を、自分の手にある現物でない牌に替える（その牌が現物になる）
                let p = self.opps().into_iter().find(|&p| {
                    ev.iter()
                        .any(|x| matches!(x, Event::Reach { actor, .. } if *actor == p))
                })?;
                let river: u64 = ev
                    .iter()
                    .filter_map(|x| match x {
                        Event::Dahai { pai, .. } => Some(1u64 << pai.kind().index()),
                        _ => None,
                    })
                    .fold(0, |a, b| a | b);
                let ok: Vec<usize> = (0..34)
                    .filter(|&k| sv.hand[k] > 0 && sv.seen[k] < 4 && river & (1 << k) == 0)
                    .collect();
                let d = self.open_discards(ev, p);
                if ok.is_empty() || d.is_empty() {
                    return None;
                }
                let k = ok[pick(ok.len(), rng)];
                let i = d[pick(d.len(), rng)];
                if let Event::Dahai { pai, .. } = &mut e[i] {
                    *pai = plain(k);
                }
            }
            "my_tile_seen" => {
                // 自分の受け入れ（聴牌なら待ち）の牌が、相手の河にもう 1 枚出ていたことにする（残りが 1 枚減る）
                let total: u32 = sv.hand.iter().map(|&x| u32::from(x)).sum();
                let melds = sv.sets.len() as u8;
                let need: Vec<usize> = if total % 3 == 1 {
                    self.calc.improving_kinds(&sv.hand, melds)
                } else {
                    let mut best: Option<(i8, Vec<TileKind>)> = None;
                    for k in 0..34 {
                        if sv.hand[k] == 0 {
                            continue;
                        }
                        let mut h = sv.hand;
                        h[k] -= 1;
                        let s = self.calc.shanten(&h, melds);
                        if best.as_ref().is_none_or(|b| s < b.0) {
                            best = Some((s, self.calc.improving_kinds(&h, melds)));
                        }
                    }
                    best?.1
                }
                .iter()
                .map(|k| k.index())
                .filter(|&k| sv.seen[k] < 4 && k != 30)
                .collect();
                let o = self.opps();
                let d: Vec<usize> = o.iter().flat_map(|&p| self.open_discards(ev, p)).collect();
                if need.is_empty() || d.is_empty() {
                    return None;
                }
                let k = need[pick(need.len(), rng)];
                let i = d[pick(d.len(), rng)];
                let Event::Dahai { pai, .. } = &mut e[i] else {
                    return None;
                };
                if pai.kind().index() == k {
                    return None;
                }
                *pai = plain(k);
            }
            "opp_kita+1" => {
                // 相手が最初のツモの後に北をもう 1 枚抜いていたことにする
                if sv.seen[30] >= 4 {
                    return None;
                }
                let o = self.opps();
                let p = o[pick(o.len(), rng)];
                let i = ev.iter().position(
                    |x| matches!(x, Event::Tsumo { actor, rinshan: false, .. } if *actor == p),
                )?;
                e.insert(
                    i + 1,
                    Event::Kita {
                        actor: p,
                        pai: plain(30),
                        tsumogiri: false,
                        fever: None,
                    },
                );
                e.insert(
                    i + 2,
                    Event::Tsumo {
                        actor: p,
                        pai: plain(30),
                        rinshan: true,
                    },
                );
            }
            "opp_meld_yakuhai" => {
                // 相手の字牌のポンを、その相手の役牌 ⇄ 役牌でない風（場に 1 枚も見えていない種類）に替える。
                // 自分が切った牌のポンは、替えると自分の手も変わるので対象にしない
                let oya = match &ev[0] {
                    Event::KyokuStart(s) => s.oya,
                    _ => return None,
                };
                let i = (0..e.len()).find(|&i| {
                    matches!(&e[i], Event::Pon { actor, target, pai, .. }
                        if *actor != self.seat && *target != self.seat && pai.kind().index() >= 27)
                })?;
                let Event::Pon { actor, pai, .. } = &ev[i] else {
                    return None;
                };
                let wind = 27 + usize::from((actor + self.n - oya) % self.n);
                let yaku = |k: usize| k >= 31 || k == sv.bakaze.index() || k == wind;
                let old = pai.kind().index();
                let k = (27..34).find(|&k| k != 30 && sv.seen[k] == 0 && yaku(k) != yaku(old))?;
                // 前の種類がポンの 3 枚のほかにも見えていれば、そちらはそのまま
                if let Event::Dahai { pai, .. } = &mut e[i - 1] {
                    *pai = plain(k);
                } else {
                    return None;
                }
                if let Event::Pon { pai, consumed, .. } = &mut e[i] {
                    *pai = plain(k);
                    *consumed = vec![plain(k); 2];
                }
            }
            _ => unreachable!("{v}"),
        }
        // 変えてよいのは見えている所だけ：自分の手の枚数は、どの変え方でも同じ（自分の赤を替えても種類は同じ）
        assert_eq!(
            self.obs.seat_view(&e, self.seat).hand,
            sv.hand,
            "{v}: the own hand changed"
        );
        Some((e, c))
    }
}

fn main() {
    let mut a = std::env::args().skip(1).peekable();
    let mut rank_scenes = false;
    let (mut logs, mut out, mut per, mut seed) = (Vec::new(), String::new(), 250usize, 1u64);
    while let Some(x) = a.next() {
        if x == "--rank-scenes" {
            rank_scenes = true;
            continue;
        }
        let v = a.next().expect("value");
        match x.as_str() {
            "--log" => logs.push(v),
            "--out" => out = v,
            "--per-kind" => per = v.parse().expect("number"),
            "--seed" => seed = v.parse().expect("number"),
            _ => panic!("{x}"),
        }
    }
    std::fs::create_dir_all(&out).expect("out");
    // 種類ごとに、（対局, 局, 出来事, 席）のハッシュの小さい順に per 個
    let mut pool: BTreeMap<usize, Vec<Candidate>> = BTreeMap::new();
    let mut games: Vec<Vec<Value>> = Vec::new();
    for p in &logs {
        for text in std::fs::read_to_string(p).expect("log").split("\n\n") {
            if !text.trim().is_empty() {
                games.push(mj_log::parse_jsonl(text).expect("jsonl"));
            }
        }
    }
    let mut replays = Vec::new();
    for (gi, g) in games.iter().enumerate() {
        let r = replay(g).expect("replay");
        for d in &r {
            let k = if rank_scenes {
                let s = g
                    .iter()
                    .find(|e| e["type"] == "kyoku_start" && e["kyoku_idx"] == d.kyoku_idx)
                    .expect("kyoku_start");
                let (wind, num) = (
                    s["bakaze"].as_str().expect("bakaze"),
                    s["kyoku"].as_u64().expect("kyoku"),
                );
                let last = g[0]["rules"]["table"]["num_players"].as_u64().expect("n");
                if wind == "E" || (wind == "S" && num < last) {
                    None
                } else {
                    rank_kind_of(&d.choices)
                }
            } else {
                kind_of(&d.choices)
            };
            if let (true, Some(k)) = (d.choices.len() >= 2, k) {
                let key = [
                    gi as u64,
                    d.kyoku_idx as u64,
                    d.event_idx,
                    u64::from(d.seat),
                ];
                let h = key.iter().fold(seed ^ 0x9E37_79B9_7F4A_7C15, |x, y| {
                    let z = (x ^ y).wrapping_mul(0xBF58_476D_1CE4_E5B9);
                    z ^ (z >> 29)
                });
                pool.entry(k)
                    .or_default()
                    .push((h, gi, d.kyoku_idx, d.event_idx, d.seat));
            }
        }
        replays.push(r);
    }
    let mut want: BTreeMap<(usize, i64, u64, u8), usize> = BTreeMap::new();
    for (k, v) in &mut pool {
        let kinds: &[&str] = if rank_scenes { &RANK_KINDS } else { &KINDS };
        eprintln!("{}: {} decisions", kinds[*k], v.len());
        v.sort_unstable();
        let take = if rank_scenes { v.len() } else { per };
        for x in v.iter().take(take) {
            want.insert((x.1, x.2, x.3, x.4), *k);
        }
    }
    let rules: Rules = serde_json::from_value(games[0][0]["rules"].clone()).expect("rules");
    let rules = Arc::new(rules);
    let obs = Observer::new(&rules);
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let file = |n: &str| {
        std::io::BufWriter::new(std::fs::File::create(format!("{out}/{n}.bin")).expect("create"))
    };
    let (mut fh, mut fi, mut ff, mut fe, mut fm, mut fw) = (
        file("head"),
        file("state"),
        file("floats"),
        file("events"),
        file("mask"),
        file("waits"),
    );
    let mut fx = rank_scenes.then(|| file("x"));
    let mut dims: Vec<(String, usize)> = Vec::new();
    let mut rng = ChaCha8Rng::seed_from_u64(seed);
    let (mut id, mut same) = (0i32, BTreeMap::<&str, [u64; 2]>::new());
    let mut keys = Vec::new();
    for (gi, g) in games.iter().enumerate() {
        let mut by: BTreeMap<(i64, u64), Vec<_>> = BTreeMap::new();
        for d in &replays[gi] {
            by.entry((d.kyoku_idx, d.event_idx)).or_default().push(d);
        }
        let starts: BTreeMap<i64, &Value> = g
            .iter()
            .filter(|e| e["type"] == "kyoku_start")
            .map(|e| (e["kyoku_idx"].as_i64().expect("idx"), e))
            .collect();
        for (&ki, ks) in &starts {
            let mut k = Kyoku::new(rules.clone(), kyoku_setup(ks).expect("setup"));
            while !k.is_done() {
                let at = k.events().len() as u64 - 1;
                let ds = &by[&(ki, at)];
                for d in ds {
                    let Some(&kind) = want.get(&(gi, ki, at, d.seat)) else {
                        continue;
                    };
                    let cx = Ctx {
                        rules: &rules,
                        obs: &obs,
                        calc: &calc,
                        seat: d.seat,
                        n: rules.table.num_players,
                    };
                    let r7: RewardInput = preset("tenhou-sanma-7dan-tonnan")
                        .expect("preset")
                        .input(rules.table.num_players);
                    let r10 = preset("tenhou-sanma-10dan-tonnan")
                        .expect("preset")
                        .input(rules.table.num_players);
                    let (base, base_x) = obs.observe_with_x(k.events(), d.seat, &d.choices, &r7);
                    if rank_scenes && kind == 2 && tenpai_tiles(&base_x.tile_x) < 2 {
                        continue;
                    }
                    for (vi, v) in VARIANTS.iter().enumerate() {
                        if rank_scenes
                            && !matches!(*v, "base" | "own_score_swap" | "opp_scores_swap")
                        {
                            continue;
                        }
                        let Some((e, c)) = cx.apply(v, k.events(), &d.choices, &mut rng) else {
                            continue;
                        };
                        let rw = if *v == "reward_10dan" { &r10 } else { &r7 };
                        let (o, ox) = obs.observe_with_x(&e, d.seat, &c, rw);
                        let s = same.entry(v).or_default();
                        s[0] += 1;
                        s[1] += u64::from(
                            o.policy == base.policy
                                && o.events == base.events
                                && o.cand_x == base.cand_x
                                && o.opp_facts == base.opp_facts
                                && o.opp_facts_ext == base.opp_facts_ext,
                        );
                        assert!(o.events.len() <= MAX_EVENTS);
                        for x in [id, vi as i32, kind as i32, o.events.len() as i32] {
                            fh.write_all(&x.to_le_bytes()).expect("write");
                        }
                        // 局の後の計算（pred_policy3）の材料：席・局の始まりの持ち点 4・[場風, 局, 本場, 供託, 親]・今の供託・報酬の基準点
                        let Event::KyokuStart(ks0) = &e[0] else {
                            panic!("kyoku_start")
                        };
                        let now = e.iter().fold(ks0.kyotaku, |a, x| match x {
                            Event::ReachAccepted { kyotaku, .. } => *kyotaku,
                            _ => a,
                        });
                        let mut st = vec![i32::from(d.seat)];
                        st.extend((0..4).map(|i| ks0.scores.get(i).copied().unwrap_or(0)));
                        st.extend([
                            ks0.bakaze.kind().index() as i32 - 27,
                            i32::from(ks0.kyoku),
                            ks0.honba as i32,
                            ks0.kyotaku as i32,
                            i32::from(ks0.oya),
                            now as i32,
                            rw.score_base,
                        ]);
                        for x in st {
                            fi.write_all(&x.to_le_bytes()).expect("write");
                        }
                        let coef = [rw.score_coef];
                        let parts: [(&str, &[f32]); 8] = [
                            ("reward_rank_points", &rw.rank_points),
                            ("reward_coef", &coef),
                            ("policy", &o.policy),
                            ("cand_x", &o.cand_x),
                            ("opp_facts", &o.opp_facts),
                            ("opp_facts_ext", &o.opp_facts_ext),
                            ("table_facts", &o.table_facts),
                            ("critic", &o.critic),
                        ];
                        if dims.is_empty() {
                            dims = parts
                                .iter()
                                .map(|(n, x)| (n.to_string(), x.len()))
                                .collect();
                        }
                        for (_, p) in parts {
                            for x in p {
                                ff.write_all(&x.to_le_bytes()).expect("write");
                            }
                        }
                        for i in 0..MAX_EVENTS {
                            for x in o.events.get(i).copied().unwrap_or([-1; 6]) {
                                fe.write_all(&x.to_le_bytes()).expect("write");
                            }
                        }
                        let m: Vec<u8> = o.mask.iter().map(|&x| u8::from(x)).collect();
                        fm.write_all(&m).expect("write");
                        if let Some(fx) = &mut fx {
                            // 長さは mj-features の定数（x_dims）：state_x・tile_x・act_x・events_x（MAX_EVENTS まで 0 で埋める）
                            for x in ox.state_x.iter().chain(&ox.tile_x).chain(&ox.act_x) {
                                fx.write_all(&x.to_le_bytes()).expect("write");
                            }
                            for i in 0..MAX_EVENTS {
                                let x = f32::from(ox.events_x.get(i).copied().unwrap_or(0));
                                fx.write_all(&x.to_le_bytes()).expect("write");
                            }
                        }
                        for x in &o.cand_waits {
                            fw.write_all(&x.to_le_bytes()).expect("write");
                        }
                    }
                    keys.push(json!([gi, ki, at, d.seat]));
                    id += 1;
                }
                let acts: Vec<(u8, Action)> = ds.iter().map(|d| (d.seat, d.chosen)).collect();
                k.step(&acts).expect("legal");
            }
        }
    }
    let kinds: Vec<&str> = if rank_scenes {
        RANK_KINDS.to_vec()
    } else {
        KINDS.to_vec()
    };
    let meta = json!({"kinds": kinds, "x_dims": [STATE_X, TILE_X, ACT_X, MAX_EVENTS], "variants": VARIANTS, "dims": dims, "keys": keys,
                      "observation_unchanged": same.iter().map(|(k, v)| (k.to_string(), json!(v))).collect::<serde_json::Map<_, _>>()});
    std::fs::write(
        format!("{out}/meta.json"),
        serde_json::to_string(&meta).expect("json"),
    )
    .expect("meta");
    eprintln!("{id} decisions; variants [made, observation unchanged]: {same:?}");
}
