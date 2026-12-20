//! 観測の実測：イベント列の長さの分布（1局・1半荘）と、観測1つを作る時間。
//!
//! ```text
//! cargo run --release -p mj-features --example obs_bench -- [--rules tenhou-sanma|test-yonma] [--games 1000] [--seed 1]
//! ```
//! - 打ち手は mj-bots の RuleBot（同じ引数なら同じ結果）
//! - 長さは席視点のイベント列のトークン数（局の終わりの時点。判断ポイントの観測はその途中までの長さ）
//! - 時間は判断ポイントごとの `Observer::observe` だけを測る（1スレッド）
//! - `--x`：観測の新しい版の足した配列（`Observer::observe_x`、OBS_V2_PLAN）の時間も別に測る（上の時間と指紋は変えない。
//!   比べは同じ実行の中の比で見る：OBS_V2_PLAN §7 の 7）
//! - `--x3`：観測の版 3（`Observer::observe_with_x3`、OBS_V3_DESIGN §J）の時間と指紋も別に出す（上の時間と指紋は変えない。2026-12-20）

use mj_bots::RuleBot;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::rules::presets;
use mj_features::obs::{Observer, RewardInput, seat_view};
use std::time::{Duration, Instant};

fn pct(v: &mut [usize], p: f64) -> usize {
    v.sort_unstable();
    let i = ((v.len() as f64 - 1.0) * p).round() as usize;
    v[i]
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
    let games: u64 = get("--games", "1000").parse().unwrap();
    let seed: u64 = get("--seed", "1").parse().unwrap();
    let with_x = args.iter().any(|a| a == "--x");
    // 版 3（`observe_with_x3`、OBS_V3_DESIGN §J）の時間と指紋（2026-12-20。付けた時だけ。上の値は変えない）
    let with_x3 = args.iter().any(|a| a == "--x3");
    let mut x_time = Duration::ZERO;
    let mut x3_time = Duration::ZERO;
    let mut digest_x = 0xcbf2_9ce4_8422_2325u64;
    let mut digest_x3 = 0xcbf2_9ce4_8422_2325u64;
    // 名前は `presets::by_name`（凍結した tenhou-sanma-v1・mjsoul-sanma-v1 も。2026-12-18、SANMA_RULES_FIX_PLAN §3）
    let rules = presets::by_name(&rules_name).unwrap_or_else(presets::test_yonma);
    let bot = RuleBot::new(&rules);
    let obs = Observer::new(&rules);
    let reward = RewardInput::default();
    let mut per_kyoku: Vec<usize> = Vec::new();
    let mut per_game: Vec<usize> = Vec::new();
    let mut obs_time = Duration::ZERO;
    let mut n_obs = 0u64;
    let mut digest = 0xcbf2_9ce4_8422_2325u64;
    // 候補ごとの特徴（cand_x、D-083・D-084・D-087）の指紋は別に出す（上の指紋は今までの観測と比べられるように変えない）
    let mut digest_cand = 0xcbf2_9ce4_8422_2325u64;
    let fnv = |h: u64, x: u64| (h ^ x).wrapping_mul(0x0100_0000_01b3);
    for g_i in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed((seed << 32) + g_i));
        while !g.is_over() {
            let k = g.current_kyoku();
            let mut acts = Vec::new();
            for d in g.decisions() {
                let t0 = Instant::now();
                let o = obs.observe(k.events(), d.seat, &d.choices, &reward);
                obs_time += t0.elapsed();
                n_obs += 1;
                // 観測すべての指紋（実装を変えても結果が同じかを、前後の実行で比べる）
                for x in o.policy.iter().chain(&o.critic) {
                    digest = fnv(digest, u64::from(x.to_bits()));
                }
                for t in &o.events {
                    for v in t {
                        digest = fnv(digest, *v as u64);
                    }
                }
                for m in &o.mask {
                    digest = fnv(digest, u64::from(*m));
                }
                for x in &o.cand_x {
                    digest_cand = fnv(digest_cand, u64::from(x.to_bits()));
                }
                if with_x {
                    // 1 回なぞって両方作る形（mj-py が使う形）の時間 − `observe` だけの時間 ＝ 足した配列の分
                    let t1 = Instant::now();
                    let (o2, ox) = obs.observe_with_x(k.events(), d.seat, &d.choices, &reward);
                    x_time += t1.elapsed();
                    assert_eq!(o2, o);
                    for x in ox.state_x.iter().chain(&ox.tile_x).chain(&ox.act_x) {
                        digest_x = fnv(digest_x, u64::from(x.to_bits()));
                    }
                }
                if with_x3 {
                    let t2 = Instant::now();
                    let (o3, x3) = obs.observe_with_x3(k.events(), d.seat, &d.choices, &reward);
                    x3_time += t2.elapsed();
                    assert_eq!(o3, o);
                    for x in x3.state_x.iter().chain(&x3.tile_x).chain(&x3.act_x) {
                        digest_x3 = fnv(digest_x3, u64::from(x.to_bits()));
                    }
                    for i in &x3.tile_ids {
                        digest_x3 = fnv(digest_x3, u64::from(*i));
                    }
                    // 版 3 のモデルも候補の項（cand_x）を読むので、版 3 の指紋にも入れる（版 3 だけ違う道になった時の見張り。オーナー 2026-12-21）
                    for x in &o3.cand_x {
                        digest_x3 = fnv(digest_x3, u64::from(x.to_bits()));
                    }
                }
                acts.push((d.seat, bot.choose(k, d)));
            }
            g.step(&acts).expect("legal");
        }
        let mut game_len = 0;
        for events in g.kyokus() {
            // 席0 の視点（トークンの数は席によらない：見える・見えないは欄の中身だけ）
            let view: Vec<Event> = events.to_vec();
            let n = obs
                .observe(&view[..view.len()], 0, &[], &reward)
                .events
                .len();
            let _ = seat_view(&rules, &view, 0);
            per_kyoku.push(n);
            game_len += n;
        }
        per_game.push(game_len);
    }
    let avg = |v: &[usize]| v.iter().sum::<usize>() as f64 / v.len() as f64;
    let (ak, ag) = (avg(&per_kyoku), avg(&per_game));
    let (mk, mg) = (
        *per_kyoku.iter().max().unwrap(),
        *per_game.iter().max().unwrap(),
    );
    let (pk, pg) = (pct(&mut per_kyoku, 0.99), pct(&mut per_game, 0.99));
    let (pk999, pg999) = (pct(&mut per_kyoku, 0.999), pct(&mut per_game, 0.999));
    println!(
        "rules={rules_name} games={games} kyokus={} seed={seed}",
        per_kyoku.len()
    );
    println!("tokens per kyoku: avg={ak:.1} p99={pk} p99.9={pk999} max={mk}");
    println!("tokens per game:  avg={ag:.1} p99={pg} p99.9={pg999} max={mg}");
    println!(
        "observe(): {n_obs} observations, {:.2} us each (1 thread), digest {digest:016x} cand_x digest {digest_cand:016x}",
        obs_time.as_secs_f64() * 1e6 / n_obs as f64
    );
    if with_x {
        println!(
            "observe_with_x(): {:.2} us each (1 thread), added by the new arrays {:+.1}%, digest {digest_x:016x}",
            x_time.as_secs_f64() * 1e6 / n_obs as f64,
            (x_time.as_secs_f64() / obs_time.as_secs_f64() - 1.0) * 100.0
        );
    }
    if with_x3 {
        println!(
            "observe_with_x3(): {:.2} us each (1 thread), {:+.1}% over observe(), digest {digest_x3:016x}",
            x3_time.as_secs_f64() * 1e6 / n_obs as f64,
            (x3_time.as_secs_f64() / obs_time.as_secs_f64() - 1.0) * 100.0
        );
    }
    let l = obs.layout();
    println!(
        "layout: {:?} policy={} critic={}",
        l.sections,
        l.policy(),
        l.critic
    );
}
