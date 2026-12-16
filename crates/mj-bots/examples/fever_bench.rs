//! フィーバーの打ち方の強さ：同じ牌山で、1 人だけ新しい打ち方、ほかは前の打ち方の RuleBot（席を 3 つとも回す）。
//!
//! ```text
//! cargo run --release -p mj-bots --example fever_bench -- [--games 3000] [--seed 1] [--threads 4]
//!     [--fever 3] [--s1 1.1] [--s2 1.3] [--s3 2] [--closed 2] [--pushs 3] [--push 1] [--rule-shanten 1]
//! ```
//! `--rule-shanten 1`：新しい人をルールの和了の形で数える RuleBot（`with_rule_shanten`）に、前の人を今の RuleBot に替える（§18）
//! 出す値は新しい打ち方の人の 1 局の点の動き（レーキの後）の平均と、同じ牌山の 3 席の平均を 1 つの標本とした標準誤差

use mj_bots::RuleBot;
use mj_bots::fever::Params;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::rules::presets;

#[derive(Default, Clone, Copy)]
struct Sum {
    walls: f64,
    x: f64,
    xx: f64,
    old: f64,
    /// 同じ牌山での（新しい人 − 前の人）の差とその 2 乗
    d: f64,
    dd: f64,
    /// 新しい人・前の人の順
    fever: [u32; 2],
    double: [u32; 2],
    reach: [u32; 2],
    hora: [u32; 2],
    fever_points: [f64; 2],
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let get = |name: &str, d: f64| -> f64 {
        args.iter()
            .position(|a| a == name)
            .and_then(|i| args.get(i + 1))
            .map_or(d, |v| v.parse().expect("number"))
    };
    let d = Params::default();
    let params = Params {
        fever: get("--fever", d.fever),
        sevens: [
            1.0,
            get("--s1", d.sevens[1]),
            get("--s2", d.sevens[2]),
            get("--s3", d.sevens[3]),
        ],
        closed_sevens: get("--closed", f64::from(d.closed_sevens)) as u8,
        push_sevens: get("--pushs", f64::from(d.push_sevens)) as u8,
        push: get("--push", f64::from(d.push)) as i8,
    };
    let (games, seed, threads) = (
        get("--games", 3000.0) as u64,
        get("--seed", 1.0) as u64,
        get("--threads", 4.0) as u64,
    );
    let rule_shanten = get("--rule-shanten", 0.0) != 0.0;
    let parts: Vec<Sum> = std::thread::scope(|sc| {
        let hs: Vec<_> = (0..threads)
            .map(|t| {
                sc.spawn(move || {
                    let rules = presets::fever_sanma();
                    let (new, old) = if rule_shanten {
                        (RuleBot::with_rule_shanten(&rules), RuleBot::new(&rules))
                    } else {
                        (
                            RuleBot::with_fever_params(&rules, params),
                            RuleBot::without_fever_play(&rules),
                        )
                    };
                    let mut s = Sum::default();
                    for g in (t..games).step_by(threads as usize) {
                        let (mut mean, old0) = (0.0, s.old);
                        for me in 0..3u8 {
                            let mut game =
                                Game::new(rules.clone(), WallSource::Seed((seed << 32) + g));
                            while !game.is_over() {
                                let k = game.current_kyoku();
                                let acts: Vec<_> = game
                                    .decisions()
                                    .iter()
                                    .map(|d| {
                                        let b = if d.seat == me { &new } else { &old };
                                        (d.seat, b.choose(k, d))
                                    })
                                    .collect();
                                game.step(&acts).expect("legal");
                            }
                            let mut fever = None;
                            for e in game.kyokus().flatten() {
                                let who = |a: u8| usize::from(a != me);
                                match e {
                                    Event::ReachAccepted {
                                        actor, fever: f, ..
                                    } => {
                                        s.reach[who(*actor)] += 1;
                                        if let Some(double) = f {
                                            fever = Some(*actor);
                                            s.fever[who(*actor)] += 1;
                                            s.double[who(*actor)] += u32::from(*double);
                                        }
                                    }
                                    Event::Hora(h) => s.hora[who(h.actor)] += 1,
                                    Event::KyokuEnd(k) => {
                                        for (p, &x) in k.scores.iter().enumerate() {
                                            let x = f64::from(x);
                                            if p == usize::from(me) {
                                                mean += x / 3.0;
                                            } else {
                                                s.old += x / 6.0;
                                            }
                                            if fever == Some(p as u8) {
                                                s.fever_points[who(p as u8)] += x;
                                            }
                                        }
                                    }
                                    _ => {}
                                }
                            }
                        }
                        s.walls += 1.0;
                        s.x += mean;
                        s.xx += mean * mean;
                        let d = mean - (s.old - old0);
                        s.d += d;
                        s.dd += d * d;
                    }
                    s
                })
            })
            .collect();
        hs.into_iter().map(|h| h.join().expect("thread")).collect()
    });
    let mut s = Sum::default();
    for p in parts {
        s.walls += p.walls;
        s.x += p.x;
        s.xx += p.xx;
        s.old += p.old;
        s.d += p.d;
        s.dd += p.dd;
        for i in 0..2 {
            s.fever[i] += p.fever[i];
            s.double[i] += p.double[i];
            s.reach[i] += p.reach[i];
            s.hora[i] += p.hora[i];
            s.fever_points[i] += p.fever_points[i];
        }
    }
    let m = s.x / s.walls;
    let se = ((s.xx / s.walls - m * m) / s.walls).sqrt();
    println!("{params:?}");
    println!(
        "walls {} x 3 seats: new {m:+.2} ± {se:.2} / kyoku, old {:+.2}",
        s.walls,
        s.old / s.walls
    );
    let d = s.d / s.walls;
    println!(
        "  new - old on the same walls: {d:+.3} ± {:.3}",
        ((s.dd / s.walls - d * d) / s.walls).sqrt()
    );
    for (i, name) in ["new", "old"].iter().enumerate() {
        let n = s.walls * [3.0, 6.0][i];
        println!(
            "  {name}: riichi {:.1}% fever {:.2}% (double {:.2}%, {:+.1} points each) wins/kyoku {:.3}",
            100.0 * f64::from(s.reach[i]) / n,
            100.0 * f64::from(s.fever[i]) / n,
            100.0 * f64::from(s.double[i]) / n,
            s.fever_points[i] / f64::from(s.fever[i].max(1)),
            f64::from(s.hora[i]) / n
        );
    }
}
