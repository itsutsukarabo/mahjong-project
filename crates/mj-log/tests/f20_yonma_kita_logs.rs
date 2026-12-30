//! 四麻の北抜きの見本の牌譜（オーナー 2026-12-30。R15〔4 人なら北抜きなし〕を外した f4b4743 の後、CUSTOM_RULES_PLAN §2.7）。
//!
//! 配信・牌譜の再生の画面で、四麻の北抜き（北の置き場を北を抜く前から取る、抜いても手牌・副露が動かない。REPLAY_UI §3.1・§7.5）を
//! 確かめるための牌譜を、エンジンの自己対戦で作る（手で書かない）。置き場は `web/apps/stream/tests/logs/yonma-kita/`。
//!
//! 確かめること：
//! (1) ルールは天鳳四麻のプリセットに `kita.mode = "nukidora"` と `wall.rinshan_max = 8`（嶺上ツモの上限 ＝ 4 ＋ 抜ける北の 4 枚、
//!     天鳳三麻と同じ。オーナーの決め）を足したもので、validate を通り、フィーバーのテスト
//!     （`crates/mj-core/tests/people_relations.rs` の `yonma_nukidora_8`）と同じルールになる。
//! (2) 席を全部 RuleBot にして打った半荘で、`validate_full` を通る。
//! (3) 画面の確かめに要る局面がある：1 人が 1 局に北を 2 枚以上抜く・上の席（席 0 から見た向かいの席 2）が北を抜く・
//!     同じ局の同じ席で副露と北抜きが起きる・1 局の嶺上ツモが 5 回以上（上限 8 の確かめ。天鳳四麻のプリセットの上限は 4）。
//! (4) コミットしたファイルとバイトまで同じ。
//!
//! 作り直し：`MJ_UPDATE_YONMA_KITA_LOGS=1 cargo test -p mj-log --test f20_yonma_kita_logs`。
//! 種を探す：`MJ_FIND_YONMA_KITA_LOGS=<種の数> cargo test -p mj-log --test f20_yonma_kita_logs -- --nocapture`。
//! `wall_salt` はテスト用の固定値（本番は OS の乱数、LOG_FORMAT §4.6）。

use mj_bots::{Player, RuleBot};
use mj_core::game::{Game, WallSource};
use mj_core::rules::{KitaMode, Rules, presets, rules_to_table};
use mj_log::write::{GameMeta, game_log};
use mj_log::{to_jsonl, validate_full};
use serde_json::Value;
use std::path::PathBuf;

/// (名前, 牌山の種)
const CASES: &[(&str, u64)] = &[
    // 種は MJ_FIND_YONMA_KITA_LOGS=30 の一覧から選んだ（2026-12-30）：1 人が 1 局に北を 4 枚抜き、1 局の嶺上ツモが 6 回
    // （天鳳四麻のプリセットの上限 4 を超える）。30 の種で 4 枚抜くのはこれだけ
    ("tenhou-yonma-kita-9", 9),
];

fn dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../web/apps/stream/tests/logs/yonma-kita")
}

fn kita_rules() -> Rules {
    let mut r = presets::tenhou_yonma();
    r.kita.mode = KitaMode::Nukidora;
    r.wall.rinshan_max = 8;
    r.validate()
        .expect("the yonma nukidora rules pass validate");
    r
}

fn play(name: &str, seed: u64) -> Vec<Value> {
    let rules = kita_rules();
    let mut bot = RuleBot::new(&rules);
    let mut g = Game::new(rules, WallSource::Seed(seed));
    let mut steps = 0;
    while !g.is_over() {
        let ds = g.decisions().to_vec();
        let acts = bot.act(g.current_kyoku(), &ds);
        g.step(&acts).expect("legal");
        steps += 1;
        assert!(steps < 100_000, "no progress");
    }
    let meta = GameMeta::new(
        name.into(),
        (0..4).map(|i| format!("rulebot-{i}")).collect(),
        "0.1.0".into(),
        "fixture".into(),
    );
    game_log(&g, &meta, &mut |k| format!("{:032x}", 0x4b_17a0 + k))
}

/// 牌譜の局面の数え
#[derive(Debug, Default)]
struct Found {
    kyokus: usize,
    kita: usize,
    /// 1 局に 1 人が抜いた北の一番多い枚数
    most_by_one: usize,
    /// 席 2 が北を抜いた数
    kita_by_seat2: usize,
    /// 同じ局の同じ席で副露と北抜きが起きた（局, 席）の数
    meld_and_kita: usize,
    /// 1 局の嶺上ツモ（北抜き・槓の後のツモ）の一番多い回数
    most_rinshan: usize,
}

fn found(log: &[Value]) -> Found {
    let mut f = Found::default();
    let mut kita = [0usize; 4];
    let mut meld = [false; 4];
    let mut rinshan = 0;
    for e in log {
        let a = e["actor"].as_u64().unwrap_or(0) as usize;
        match e["type"].as_str().unwrap() {
            "kyoku_start" => {
                f.kyokus += 1;
                kita = [0; 4];
                meld = [false; 4];
                rinshan = 0;
            }
            "kita" => {
                f.kita += 1;
                kita[a] += 1;
                rinshan += 1;
                if a == 2 {
                    f.kita_by_seat2 += 1;
                }
            }
            t @ ("pon" | "chi" | "daiminkan" | "ankan" | "kakan") => {
                meld[a] = true;
                if t != "pon" && t != "chi" {
                    rinshan += 1;
                }
            }
            "kyoku_end" => {
                f.most_by_one = f.most_by_one.max(*kita.iter().max().unwrap());
                f.meld_and_kita += (0..4).filter(|&s| meld[s] && kita[s] > 0).count();
                f.most_rinshan = f.most_rinshan.max(rinshan);
            }
            _ => {}
        }
    }
    f
}

#[test]
fn the_rules_are_the_fever_test_yonma_nukidora_8() {
    let r = kita_rules();
    let fever = presets::with(
        &presets::with(&presets::tenhou_yonma(), "[kita]\nmode = 'nukidora'"),
        "[wall]\nrinshan_max = 8",
    );
    assert_eq!(rules_to_table(&r), rules_to_table(&fever));
    // 嶺上ツモの上限は天鳳三麻と同じ 8（4 ＋ 抜ける北の 4 枚）。天鳳四麻のプリセットは 4
    assert_eq!(presets::tenhou_sanma().wall.rinshan_max, 8);
    assert_eq!(presets::tenhou_yonma().wall.rinshan_max, 4);
    assert_eq!(r.table.num_players, 4);
}

#[test]
fn yonma_kita_logs_pass_validate_have_the_scenes_and_match_the_files() {
    if let Ok(n) = std::env::var("MJ_FIND_YONMA_KITA_LOGS") {
        for seed in 1..=n.parse::<u64>().unwrap() {
            println!("seed {seed}: {:?}", found(&play("find", seed)));
        }
        return;
    }
    let update = std::env::var("MJ_UPDATE_YONMA_KITA_LOGS").as_deref() == Ok("1");
    for &(name, seed) in CASES {
        let log = play(name, seed);
        validate_full(&log).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(log[0]["rules"]["kita"]["mode"], "nukidora", "{name}");
        assert_eq!(log[0]["rules"]["wall"]["rinshan_max"], 8, "{name}");
        let f = found(&log);
        assert!(f.most_by_one >= 2, "{name}: {f:?}");
        assert!(f.kita_by_seat2 > 0, "{name}: {f:?}");
        assert!(f.meld_and_kita > 0, "{name}: {f:?}");
        assert!(f.most_rinshan >= 5, "{name}: {f:?}");
        let text = to_jsonl(&log);
        let path = dir().join(format!("{name}.mjlog.jsonl"));
        if update {
            std::fs::create_dir_all(dir()).unwrap();
            std::fs::write(&path, &text).unwrap();
        } else {
            let file = std::fs::read_to_string(&path)
                .unwrap_or_else(|e| panic!("{}: {e}", path.display()));
            assert!(
                file == text,
                "{name}: the log differs from {} (MJ_UPDATE_YONMA_KITA_LOGS=1 で作り直す)",
                path.display()
            );
        }
    }
}
