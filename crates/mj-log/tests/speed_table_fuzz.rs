//! スピードアップモードの卓の打ち比べ（オーナー 2027-01-02 21:25 の 2。set_table_fuzz.rs〔67dcb25〕と同じ形）。
//!
//! 種から乱数で `speed.enabled` の卓（天鳳三麻・天鳳四麻・フィーバー三麻・牌の設定の卓〔set_table_fuzz の作り方〕）を作り、RuleBot 同士で打つ。
//! 申し出と打牌を届ける順も種から乱数で決める（開いている判断ポイント・`DrawOpen`・持ち時間切れ・遅れた申し出を混ぜる）。
//! 鳴きの窓では、ときどき RuleBot でなく選択肢から乱数で選び、ロンもときどき見逃す（ポンのいったんの受け付けの後のロン、
//! 次の人の打牌が先でポンが遅れる、などの形を出すため）。確かめること：
//! - 止まらない（申し出の数の上限）・panic しない
//! - 牌譜が `validate_full` と `replay_strict` を通る。同じ種でもう一度打つと、同じ牌譜になる
//! - 局ごとに持ち点 ＋ 供託 ＋ 払ったレーキ ＝ 始めの合計、祝儀の差の合計が 0
//! - 予告牌の決まり（設計 §3・§4、例の表 1〜4 の決まり）を牌譜から数え直す：1 人 1 枚まで、予告牌を持つ人の次の通常のツモは
//!   その牌、海底のツモは「山の残り 0 で次の人が予告牌を持たない」ツモだけ、河底はその後の打牌だけ、荒牌流局も同じ時だけ。
//!   山の残りは見る形（`Replay`、エンジンと別に数える）から
//! - 見逃しの振聴（設計 §5）：ロンの選択肢があってロンしなかった人（見送り・持ち時間切れ・遅れた申し出）は、ロンの選択肢が出た後の自分の
//!   打牌まで（立直していれば局の終わりまで）ロンの選択肢が出ない（エンジンは自分の打牌で解く。その間に自分がロンできる時はない）
//! - 出た形の数：遅れた鳴き、遅れたロン、いったん受け付けた鳴きの後のロン、見逃し、予告牌（seen の両方）、海底・河底（珍しい形は多く回す時だけ）
//!
//! 落ちた時は、卓の種・牌山の種・卓の中身（TOML）を出す。`MJ_SPEED_FUZZ_TABLE=<卓の種>` でその卓だけを回せる。
//! ふだんは卓 16 個、`MJ_FULL=1`（nightly の mj-full）で卓 600 個。

use mj_bots::RuleBot;
use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::{Decision, Rejected, SpeedDecision, Submit};
use mj_core::rules::{GameLength, RakeMode, Rules, presets};
use mj_log::replay::replay_strict;
use mj_log::to_jsonl;
use mj_log::validate_full;
use mj_log::view::Replay;
use mj_log::write::{GameMeta, game_log};
use rand_chacha::ChaCha8Rng;
use rand_core::{RngCore, SeedableRng};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::panic::{AssertUnwindSafe, catch_unwind};

#[path = "common/set_tables.rs"]
mod set_tables;
use set_tables::{below, chance, random_table, to_toml};

fn tables() -> u64 {
    if std::env::var("MJ_FULL").is_ok_and(|v| v == "1") {
        600
    } else {
        16
    }
}

/// 乱数の卓（種の 4 で割った余りで基の卓を決める）。validate を通るかは見ない
fn speed_table(seed: u64) -> Rules {
    let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0x5eed_7ab1);
    let mut r = match seed % 4 {
        0 => presets::tenhou_sanma(),
        1 => presets::tenhou_yonma(),
        2 => presets::fever_sanma(),
        _ => random_table(seed),
    };
    if seed % 4 != 3 {
        r.table.length = match below(&mut rng, 10) {
            0 => GameLength::Tonpuu,
            _ => GameLength::Single,
        };
    }
    r.speed.enabled = true;
    r.speed.draw_delay_ms = 10 * below(&mut rng, 501);
    r
}

#[derive(Default, Debug)]
struct Counts {
    kyoku: usize,
    hora: usize,
    late_call: usize,
    late_ron: usize,
    held_then_ron: usize,
    missed_ron: usize,
    held: usize,
    yokoku: usize,
    yokoku_seen: usize,
    yokoku_tsumo: usize,
    haitei: usize,
    houtei: usize,
    exhaustive: usize,
}

fn is_call(a: &Action) -> bool {
    matches!(a, Action::Pon(..) | Action::Chi(..) | Action::Daiminkan)
}

/// 見逃しの振聴の数え直し（エンジンと別に）
#[derive(Default)]
struct Furiten {
    /// (局, 窓) → ロンの選択肢が出た席と、その時のその席の打牌の数
    offered: BTreeMap<(u64, u32), BTreeMap<u8, usize>>,
    /// (局, 窓) → ロンを受け付けた席
    ronned: BTreeMap<(u64, u32), BTreeSet<u8>>,
    /// 席 → ロンの選択肢が出た時のその席の打牌の数（その局の中。これより多く打ったら解ける）。立直の席は解けない
    on: BTreeMap<u8, usize>,
    riichi: BTreeSet<u8>,
    ki: u64,
}

fn dahai_count(events: &[Event], seat: u8) -> usize {
    events
        .iter()
        .filter(|e| matches!(e, Event::Dahai { actor, .. } if *actor == seat))
        .count()
}

impl Furiten {
    /// 申し出の前に：閉じた窓の見逃しを振聴にし、解けた振聴を外し、開いているロンの選択肢が振聴の席に出ていないかを見る
    fn check(
        &mut self,
        ki: u64,
        k: &mj_core::kyoku::Kyoku,
        ds: &[SpeedDecision],
    ) -> Result<(), String> {
        if ki != self.ki {
            *self = Furiten {
                ki,
                ..Furiten::default()
            };
        }
        let events = k.events();
        for e in events {
            if let Event::ReachAccepted { actor, .. } = e {
                self.riichi.insert(*actor);
            }
        }
        let open: BTreeSet<u32> = ds
            .iter()
            .map(|d| d.window)
            .chain(k.speed_window())
            .collect();
        let closed: Vec<(u64, u32)> = self
            .offered
            .keys()
            .filter(|(i, w)| *i == ki && !open.contains(w))
            .copied()
            .collect();
        for key in closed {
            let seats = self.offered.remove(&key).unwrap_or_default();
            let ronned = self.ronned.remove(&key).unwrap_or_default();
            for (s, n) in seats {
                if !ronned.contains(&s) {
                    self.on.insert(s, n);
                }
            }
        }
        let riichi = self.riichi.clone();
        self.on
            .retain(|s, n| riichi.contains(s) || dahai_count(events, *s) <= *n);
        for d in ds {
            if d.choices.contains(&Action::Ron) {
                if self.on.contains_key(&d.seat) {
                    return Err(format!(
                        "seat {} is offered ron in window {} while furiten (missed a ron before its next tsumo); last events: {:?}",
                        d.seat,
                        d.window,
                        &events[events.len().saturating_sub(12)..]
                    ));
                }
                let n = dahai_count(events, d.seat);
                self.offered
                    .entry((ki, d.window))
                    .or_default()
                    .entry(d.seat)
                    .or_insert(n);
            }
        }
        Ok(())
    }
}

/// 1 対局。受け付けの順は種から。全情報版の牌譜を返す
fn play(rules: &Rules, wall_seed: u64, c: &mut Counts) -> Result<Vec<Value>, String> {
    let bot = RuleBot::new(rules);
    let mut g = Game::new(rules.clone(), WallSource::Seed(wall_seed));
    let mut rng = ChaCha8Rng::seed_from_u64(wall_seed ^ 0x0fa5_7e57);
    let mut stale: Vec<(u64, SpeedDecision, Action)> = Vec::new();
    let mut fur = Furiten::default();
    // (局, 窓) → いったん受け付けた鳴き
    let mut held_calls: BTreeSet<(u64, u32)> = BTreeSet::new();
    let mut steps = 0u32;
    while !g.is_over() {
        steps += 1;
        if steps > 300_000 {
            return Err("no progress (300,000 submissions)".into());
        }
        let ki = g.kyoku_idx();
        let k = g.current_kyoku();
        let ds = k.speed_decisions();
        let draw = k.draw_open_window();
        fur.check(ki, k, &ds)?;
        // 遅れた申し出（前に開いていた判断ポイントへ。同じ窓が今も開いていれば送らない）
        if !stale.is_empty() && chance(&mut rng, 6) {
            // ロンの写しがあれば半分の回はそれを（遅れたロンの形）
            let rons: Vec<usize> = (0..stale.len())
                .filter(|&j| stale[j].2 == Action::Ron)
                .collect();
            let j = if !rons.is_empty() && chance(&mut rng, 50) {
                rons[(rng.next_u32() as usize) % rons.len()]
            } else {
                (rng.next_u32() as usize) % stale.len()
            };
            let (sk, d, a) = stale[j].clone();
            let still = sk == ki && ds.iter().any(|x| x.seat == d.seat && x.window == d.window);
            if !still {
                let before = k.events().len();
                let r = g.submit(
                    sk,
                    Submit::Act {
                        seat: d.seat,
                        window: d.window,
                        action: a,
                    },
                );
                match r {
                    Err(Rejected::Late) => {
                        c.late_ron += usize::from(a == Action::Ron);
                        c.late_call += usize::from(is_call(&a));
                    }
                    Err(Rejected::NotAChoice) => {}
                    other => {
                        return Err(format!(
                            "a stale {a:?} of seat {} window {} gave {other:?}",
                            d.seat, d.window
                        ));
                    }
                }
                if g.kyoku_idx() == ki && g.current_kyoku().events().len() != before {
                    return Err("a refused submission changed the kyoku".into());
                }
                continue;
            }
        }
        let n = ds.len() + usize::from(draw.is_some());
        if n == 0 {
            return Err(format!(
                "nothing to submit and the game is not over (kyoku {ki})"
            ));
        }
        // ロンと鳴きが同じ窓に開いている時は、半分の回で鳴きを先に受け付ける（いったん受け付けた鳴きの後のロンの形）
        let both = ds.iter().position(|d| {
            d.choices.iter().any(is_call)
                && ds.iter().any(|x| {
                    x.window == d.window && x.seat != d.seat && x.choices.contains(&Action::Ron)
                })
        });
        let force_call = both.filter(|_| chance(&mut rng, 50));
        let i = force_call.unwrap_or_else(|| (rng.next_u32() as usize) % n);
        if i == ds.len() {
            let w = draw.expect("draw");
            g.submit(ki, Submit::DrawOpen { window: w })
                .map_err(|e| format!("DrawOpen {w}: {e:?}"))?;
            continue;
        }
        let d = &ds[i];
        let ch = &d.choices;
        let miss = ch.contains(&Action::Ron) && chance(&mut rng, 30);
        let s = if force_call.is_none()
            && (chance(&mut rng, 7) || (miss && !ch.contains(&Action::Pass)))
        {
            Submit::Timeout {
                seat: d.seat,
                window: d.window,
            }
        } else {
            // 見逃し（見送りがあれば見送り、なければ上で持ち時間切れ）
            let a = if force_call.is_some() {
                *ch.iter().find(|x| is_call(x)).expect("a call")
            } else if miss {
                Action::Pass
            } else if ch.iter().any(is_call) && chance(&mut rng, 35) {
                ch[(rng.next_u32() as usize) % ch.len()]
            } else {
                bot.choose(
                    k,
                    &Decision {
                        seat: d.seat,
                        choices: ch.clone(),
                    },
                )
            };
            if !ch.contains(&a) {
                return Err(format!("chose {a:?} not in {ch:?}"));
            }
            // 遅れて送る写しを、ときどきロン・鳴きで作る（その時の選択肢の中から）
            let late = ch
                .iter()
                .copied()
                .find(|x| *x == Action::Ron || is_call(x))
                .unwrap_or(a);
            stale.push((ki, d.clone(), late));
            if stale.len() > 40 {
                stale.remove(0);
            }
            Submit::Act {
                seat: d.seat,
                window: d.window,
                action: a,
            }
        };
        if let Submit::Act { action, .. } = s
            && ch.contains(&Action::Ron)
            && action != Action::Ron
        {
            c.missed_ron += 1;
        }
        if let Submit::Timeout { .. } = s
            && ch.contains(&Action::Ron)
        {
            c.missed_ron += 1;
        }
        match g.submit(ki, s) {
            Ok(()) => {
                if let Submit::Act {
                    action,
                    window,
                    seat,
                } = s
                {
                    if action == Action::Ron {
                        fur.ronned.entry((ki, window)).or_default().insert(seat);
                        if held_calls.contains(&(ki, window)) {
                            c.held_then_ron += 1;
                        }
                    }
                    if is_call(&action)
                        && g.kyoku_idx() == ki
                        && g.current_kyoku().speed_window() == Some(window)
                    {
                        held_calls.insert((ki, window));
                    }
                }
            }
            Err(Rejected::Held) => c.held += 1,
            Err(e) => return Err(format!("{s:?}: {e:?}")),
        }
    }
    // 点と祝儀
    let np = i32::from(rules.table.num_players);
    let total = rules.points.starting * np;
    let mut rake_paid = 0;
    for ev in g.kyokus() {
        c.kyoku += 1;
        for e in ev {
            match e {
                Event::Hora(_) => c.hora += 1,
                Event::KyokuEnd(end) => {
                    if end.rake.is_some() != (rules.rake.mode != RakeMode::None) {
                        return Err("rake is written iff the rule has rake".into());
                    }
                    rake_paid += end.rake.iter().flatten().sum::<i32>();
                    let now = end.scores.iter().sum::<i32>()
                        + end.kyotaku as i32 * rules.points.riichi_deposit;
                    if now + rake_paid != total {
                        return Err(format!(
                            "points: {now} + rake {rake_paid} != {total} ({:?})",
                            end.scores
                        ));
                    }
                    let chips: i32 = end.chip_deltas.iter().sum();
                    if chips != 0 {
                        return Err(format!("chip deltas sum to {chips}"));
                    }
                }
                _ => {}
            }
        }
    }
    let meta = GameMeta::new(
        format!("speed-fuzz-{wall_seed}"),
        (0..rules.table.num_players)
            .map(|i| format!("rulebot-{i}"))
            .collect(),
        "0.1.0".into(),
        "test".into(),
    );
    Ok(game_log(&g, &meta, &mut |k| format!("{k:032x}")))
}

/// 予告牌と海底・河底・荒牌流局の決まりを、牌譜と見る形の山の残りから数え直す
fn check_yokoku_rules(rules: &Rules, log: &[Value], c: &mut Counts) -> Result<(), String> {
    let n = usize::from(rules.table.num_players);
    let rep = Replay::from_jsonl(&to_jsonl(log)).map_err(|e| format!("Replay: {e}"))?;
    for kyoku in rep.meta().kyokus {
        let ki = kyoku.kyoku_idx;
        let states = rep
            .kyoku_states(ki)
            .map_err(|e| format!("kyoku {ki}: {e}"))?;
        let live: BTreeMap<u64, u32> = states
            .iter()
            .map(|s| (u64::from(s.event_idx), s.live_remaining))
            .collect();
        let mut yokoku: Vec<Option<String>> = vec![None; n];
        // 席 → その席の最後のツモの後が海底の条件だったか
        let mut last_haitei = vec![false; n];
        let mut last_dahai: Option<usize> = None;
        for e in log.iter().filter(|e| e["kyoku_idx"] == ki) {
            let idx = e["event_idx"].as_u64().ok_or("event_idx")?;
            let at = |what: &str| format!("kyoku {ki} event {idx} ({what}): {e}");
            let actor = e["actor"].as_u64().map(|a| a as usize);
            match e["type"].as_str().unwrap_or("") {
                "yokoku" => {
                    let a = actor.ok_or_else(|| at("actor"))?;
                    if yokoku[a].is_some() {
                        return Err(at("a second yokoku for one seat"));
                    }
                    yokoku[a] = Some(e["pai"].as_str().ok_or_else(|| at("pai"))?.to_string());
                    c.yokoku += 1;
                    c.yokoku_seen += usize::from(e["seen"] == true);
                }
                "tsumo" => {
                    let a = actor.ok_or_else(|| at("actor"))?;
                    let rinshan = e["rinshan"] == true;
                    let pai = e["pai"].as_str().ok_or_else(|| at("pai"))?;
                    if e["yokoku"] == true {
                        match yokoku[a].take() {
                            Some(y) if y == pai => c.yokoku_tsumo += 1,
                            other => {
                                return Err(at(&format!(
                                    "a yokoku tsumo but the seat holds {other:?}"
                                )));
                            }
                        }
                    } else if !rinshan && yokoku[a].is_some() {
                        return Err(at("a seat with a yokoku drew from the wall"));
                    }
                    let left = *live.get(&idx).ok_or_else(|| at("no view state"))?;
                    last_haitei[a] = left == 0
                        && (!rinshan || rules.wall.haitei_on_last_rinshan)
                        && yokoku[(a + 1) % n].is_none();
                }
                "dahai" => last_dahai = actor,
                "hora" => {
                    let a = actor.ok_or_else(|| at("actor"))?;
                    let t = e["target"].as_u64().ok_or_else(|| at("target"))? as usize;
                    let ids: Vec<&str> = e["yaku"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|y| y["id"].as_str())
                        .collect();
                    let limited = e["yakuman"].as_u64().unwrap_or(0) > 0;
                    if a == t {
                        let has = ids.contains(&"haitei");
                        c.haitei += usize::from(has);
                        if has && !last_haitei[a] {
                            return Err(at("haitei without the haitei condition"));
                        }
                        if !has && last_haitei[a] && !limited {
                            return Err(at("the haitei condition without haitei"));
                        }
                    } else {
                        let has = ids.contains(&"houtei");
                        c.houtei += usize::from(has);
                        let chankan = ids.contains(&"chankan");
                        if has && !last_haitei[t] {
                            return Err(at("houtei without a haitei tsumo before the discard"));
                        }
                        if !has && last_haitei[t] && !limited && !chankan && last_dahai == Some(t) {
                            return Err(at(
                                "a ron on the discard after the haitei tsumo without houtei",
                            ));
                        }
                    }
                }
                "ryukyoku" if e["reason"] == "exhaustive" => {
                    c.exhaustive += 1;
                    let left = live.get(&idx).copied().unwrap_or(u32::MAX);
                    let d = last_dahai.ok_or_else(|| at("no discard"))?;
                    if left != 0 || yokoku[(d + 1) % n].is_some() {
                        return Err(at(&format!(
                            "exhaustive with live {left} or the next seat holding a yokoku {:?}",
                            yokoku
                        )));
                    }
                }
                _ => {}
            }
        }
    }
    Ok(())
}

fn play_and_check(rules: &Rules, wall_seed: u64, c: &mut Counts) -> Result<(), String> {
    let log = play(rules, wall_seed, c)?;
    if log[0]["format_version"] != "1.1" {
        return Err(format!("format_version {}", log[0]["format_version"]));
    }
    validate_full(&log).map_err(|e| format!("validate_full: {e:?}"))?;
    replay_strict(&log).map_err(|e| format!("replay_strict: {e:?}"))?;
    check_yokoku_rules(rules, &log, c)?;
    // 同じ種でもう一度打つと同じ牌譜
    if wall_seed == 0 {
        let again = play(rules, wall_seed, &mut Counts::default())?;
        if again != log {
            return Err("the same seeds gave a different log".into());
        }
    }
    Ok(())
}

#[test]
fn random_speed_tables_play_through_and_replay() {
    let only: Option<u64> = std::env::var("MJ_SPEED_FUZZ_TABLE")
        .ok()
        .map(|v| v.parse().expect("MJ_SPEED_FUZZ_TABLE is a number"));
    let seeds: Vec<u64> = match only {
        Some(s) => vec![s],
        None => (0..tables()).collect(),
    };
    let mut c = Counts::default();
    let (mut played, mut set_tables) = (0usize, 0usize);
    let mut failures = Vec::new();
    for seed in seeds.iter().copied() {
        // validate を通る卓が出るまで作り直す（牌の設定の卓は通らない物がある。種 × 1000 ＋ 回、余りは同じに保つ）
        let Some((table_seed, rules)) = (0..50u64)
            .map(|j| seed + 4 * (1000 * seed + j))
            .map(|s| (s, speed_table(s)))
            .find(|(_, r)| r.validate().is_ok())
        else {
            continue;
        };
        played += 1;
        set_tables += usize::from(table_seed % 4 == 3);
        for wall_seed in 0..2u64 {
            let out = catch_unwind(AssertUnwindSafe(|| {
                play_and_check(&rules, wall_seed, &mut c)
            }));
            let why = match out {
                Ok(Ok(())) => continue,
                Ok(Err(e)) => e,
                Err(p) => format!(
                    "panic: {}",
                    p.downcast_ref::<String>()
                        .cloned()
                        .or_else(|| p.downcast_ref::<&str>().map(|s| s.to_string()))
                        .unwrap_or_default()
                ),
            };
            failures.push(format!(
                "table seed {table_seed} (MJ_SPEED_FUZZ_TABLE={seed}), wall seed {wall_seed}: {why}\n{}",
                to_toml(&rules)
            ));
        }
    }
    eprintln!("speed fuzz: tables {played} (set tables {set_tables}), {c:?}");
    assert!(
        failures.is_empty(),
        "{} failures:\n{}",
        failures.len(),
        failures.join("\n\n")
    );
    if only.is_none() {
        assert!(played * 4 >= seeds.len() * 3, "played {played}");
        assert!(set_tables > 0, "no set tables");
        // 出てほしい形が出たこと（乱数の作りが壊れて確かめが空にならないように）。珍しい形（いったん受け付けた鳴きの後のロン・
        // 海底・河底。卓 600 個で 30・18・3 回、2027-01-02）は多く回す時だけ見る（ふだんの形は speed_mode.rs の例の表が決めた山で見る）
        let full = tables() > 100;
        for (name, v) in [
            ("hora", c.hora),
            ("late call", c.late_call),
            ("late ron", c.late_ron),
            ("missed ron", c.missed_ron),
            ("yokoku", c.yokoku),
            ("yokoku seen", c.yokoku_seen),
            ("yokoku unseen", c.yokoku - c.yokoku_seen),
            ("yokoku tsumo", c.yokoku_tsumo),
            ("exhaustive", c.exhaustive),
        ] {
            assert!(v > 0, "no {name}: {c:?}");
        }
        if full {
            for (name, v) in [
                ("held then ron", c.held_then_ron),
                ("haitei", c.haitei),
                ("houtei", c.houtei),
            ] {
                assert!(v > 0, "no {name}: {c:?}");
            }
        }
    }
}
