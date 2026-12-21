//! 役の距離（OBS_V3 の C、`mj_features::yaku_dist`）の時間を、本物の対局の判断ごとに測る（OBS_V3_DESIGN §C.4）。
//!
//! cargo run --release -p mj-features --example yaku_dist_bench -- [--rules tenhou-sanma] [--games 200] [--seed 1]
//!
//! 判断ごとに、今の観測（OBS_V2）と同じ数だけ呼ぶ：今の手で 1 回 ＋ 打牌の候補の種類ごとに 1 回（切った後の手）。
//! 同じ実行の中で、観測 1 回（`observe_with_x`）と今の 13 種の役の距離（`SeatView::yaku_distance`）も測って比べる。1 スレッド。
//! 「観測 1 回あたり」は全部の判断（ポン・見送りなど打牌のない判断も）で割った値、「打牌のある判断 1 回あたり」も別に出す。

use mj_bots::RuleBot;
use mj_core::action::Action;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::SeatView;
use mj_core::rules::{Rules, presets};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{KindCounts, NUM_KINDS, TileKind};
use mj_core::wall::kind_in_use;
use mj_features::obs::{Observer, RewardInput};
use mj_features::yaku_dist::{DistInput, Shared, YakuDist};
use std::time::{Duration, Instant};

fn inputs<'a>(rules: &Rules, v: &'a SeatView, hand: KindCounts) -> DistInput<'a> {
    let mut seen = [0u8; NUM_KINDS];
    for k in 0..NUM_KINDS {
        // SeatView::seen は自分の手を含む。切った牌は河に出て見えている枚数に入る
        seen[k] = v.seen[k].saturating_sub(hand[k]);
    }
    let exists =
        std::array::from_fn(|k| kind_in_use(rules.tiles.manzu, TileKind::new(k as u8).unwrap()));
    let mut yakuhai = [false; NUM_KINDS];
    for k in [31, 32, 33, v.bakaze.index(), v.jikaze.index()] {
        yakuhai[k] = true;
    }
    yakuhai[30] |= v.ext.north_yakuhai;
    DistInput {
        hand,
        sets: &v.sets,
        seen,
        exists,
        yakuhai,
        kuitan: rules.calls.kuitan,
        forms: mj_core::agari::Forms::of(rules),
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let get = |name: &str, d: &str| {
        args.iter()
            .position(|a| a == name)
            .and_then(|i| args.get(i + 1))
            .cloned()
            .unwrap_or_else(|| d.to_string())
    };
    let rules_name = get("--rules", "tenhou-sanma");
    let games: u64 = get("--games", "200").parse().unwrap();
    let seed: u64 = get("--seed", "1").parse().unwrap();
    let rules = presets::by_name(&rules_name).expect("rules");
    let bot = RuleBot::new(&rules);
    let obs = Observer::new(&rules);
    let calc = ShantenCalc::for_rules(&rules);
    let reward = RewardInput::default();
    let (mut t_obs, mut t_new, mut t_old) = (Duration::ZERO, Duration::ZERO, Duration::ZERO);
    let (mut n_obs, mut n_discard_obs, mut n_calls) = (0u64, 0u64, 0u64);
    let mut t_new_discard = Duration::ZERO;
    let mut checksum = 0i64;
    let per_family = args.iter().any(|a| a == "--per-family");
    // 1 つの部分だけを回す（obs・new・old・none）。プロセスの CPU 時間の差で比べる用
    let only = get("--only", "all");
    let run = |part: &str| only == "all" || only == part;
    let mut fam = [Duration::ZERO; 19];
    for g_i in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed((seed << 32) + g_i));
        while !g.is_over() {
            let k = g.current_kyoku();
            let mut acts = Vec::new();
            for d in g.decisions() {
                let t0 = Instant::now();
                if run("obs") {
                    let _ = obs.observe_with_x(k.events(), d.seat, &d.choices, &reward);
                }
                t_obs += t0.elapsed();
                n_obs += 1;
                let v = k.seat_view(d.seat);
                // 打牌の候補の種類（立直の宣言の牌も）
                let mut cands: Vec<usize> = d
                    .choices
                    .iter()
                    .filter_map(|a| match a {
                        Action::Dahai { tile, .. } | Action::Reach { tile, .. } => {
                            Some(tile.kind().index())
                        }
                        _ => None,
                    })
                    .collect();
                cands.sort_unstable();
                cands.dedup();
                let mut hands = vec![v.hand];
                for &c in &cands {
                    let mut h = v.hand;
                    h[c] -= 1;
                    hands.push(h);
                }
                let t1 = Instant::now();
                let shared = Shared::default();
                let mut before = None;
                for h in hands.iter().filter(|_| run("new")) {
                    let inp = inputs(&rules, &v, *h);
                    let y = YakuDist::with_shared(&inp, &shared);
                    // 手番（打牌の候補がある）では、最初の手は切る前の手、後は候補ごとの手
                    let r = match (&before, cands.is_empty()) {
                        (Some(b), false) => y.all_after_discard(b),
                        _ => y.all(),
                    };
                    if before.is_none() {
                        before = Some(r);
                    }
                    checksum += r.iter().map(|&x| i64::from(x)).sum::<i64>();
                }
                let dt = t1.elapsed();
                if per_family {
                    // 表を作った後（覚えから取り出すだけ）の、役ごとの時間
                    for h in &hands {
                        let inp = inputs(&rules, &v, *h);
                        let y = YakuDist::with_shared(&inp, &shared);
                        let fs: [&dyn Fn() -> i32; 19] = [
                            &|| y.standard(),
                            &|| y.chiitoi(),
                            &|| y.tanyao(),
                            &|| y.yakuhai(),
                            &|| y.pinfu(),
                            &|| y.iipeikou(),
                            &|| y.ryanpeikou(),
                            &|| y.chanta(false),
                            &|| y.chanta(true),
                            &|| y.ittsu(),
                            &|| y.sanshoku_doukou(),
                            &|| y.toitoi(),
                            &|| y.sanankou(),
                            &|| y.shousangen(),
                            &|| y.honroutou(),
                            &|| y.honitsu(false),
                            &|| y.honitsu(true),
                            &|| y.kokushi(),
                            &|| y.yakuman(),
                        ];
                        for (i, f) in fs.iter().enumerate() {
                            let t = Instant::now();
                            checksum += i64::from(f());
                            fam[i] += t.elapsed();
                        }
                    }
                }
                t_new += dt;
                n_calls += hands.len() as u64;
                if !cands.is_empty() {
                    n_discard_obs += 1;
                    t_new_discard += dt;
                }
                let t2 = Instant::now();
                for h in hands.iter().filter(|_| run("old")) {
                    let r = v.yaku_distance(&rules, &calc, h);
                    checksum += r.iter().map(|&x| i64::from(x)).sum::<i64>();
                }
                t_old += t2.elapsed();
                acts.push((d.seat, bot.choose(k, d)));
            }
            g.step(&acts).expect("legal");
        }
    }
    let us = |d: Duration, n: u64| d.as_secs_f64() * 1e6 / n.max(1) as f64;
    println!(
        "rules={rules_name} games={games} 判断 {n_obs}（打牌のある判断 {n_discard_obs}）、役の距離の呼び出し {n_calls}（判断 1 回あたり {:.2}）",
        n_calls as f64 / n_obs as f64
    );
    println!("observe_with_x：観測 1 回 {:.1} µs", us(t_obs, n_obs));
    println!(
        "新しい役の距離（19 欄）：観測 1 回あたり {:.1} µs（観測の {:.1}%）、打牌のある判断 1 回あたり {:.1} µs、19 欄を 1 回 {:.2} µs",
        us(t_new, n_obs),
        100.0 * t_new.as_secs_f64() / t_obs.as_secs_f64(),
        us(t_new_discard, n_discard_obs),
        us(t_new, n_calls)
    );
    println!(
        "今の役の距離（13 種、OBS_V2）：観測 1 回あたり {:.1} µs、1 回 {:.2} µs",
        us(t_old, n_obs),
        us(t_old, n_calls)
    );
    let st = mj_features::yaku_dist::fast_stats();
    println!(
        "組み合わせ {}（19 欄 1 回あたり {:.1}）、組の表：覚えから {}、作った {}（19 欄 1 回あたり {:.2}）",
        st[0],
        st[0] as f64 / n_calls as f64,
        st[1],
        st[2],
        st[2] as f64 / n_calls as f64
    );
    println!(
        "役の条件ごとの表（Prepared）{} 回（19 欄 1 回あたり {:.2}）",
        st[3],
        st[3] as f64 / n_calls as f64
    );
    if per_family {
        for (i, d) in fam.iter().enumerate() {
            println!(
                "  {:>16}：{:.2} µs/回（表は覚えから）",
                mj_features::yaku_dist::FAMILY_NAMES[i],
                us(*d, n_calls)
            );
        }
    }
    println!("checksum {checksum}");
}
