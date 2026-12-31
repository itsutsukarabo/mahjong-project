//! 詳細設定の全部の値で RuleBot が打てる（GAME_RULES_EDIT §7・S1-c、PLAN §3.3、オーナー 2026-12-28）。
//!
//! 天鳳三麻・天鳳四麻の基本ごとに、窓に出す「変えられる」項目の 1 つずつについて値を入れ（真偽値・組の項目は
//! 反対、列挙は出す値の全部、集合は 1 つずつと空と全部、数は最小・最大、秒は 0・最大、順位ごとの数は和を変えない
//! 2 つの形）、`Table::edit`（§2 の直しと validate）を通ったルールで、RuleBot だけの 1 局戦を牌山の種 1 つで回す。
//! 関係のある組（持ち時間：1 手の時間か持ち時間を入れてから入れる。山の形：fixed_rinshan にしてからその形の項目）も回す。
//! 確かめ：落ちない・`validate_full` と `replay_strict` を通る・同じ種で同じ牌譜。
//! 断られた値は数えて、基本ごとに回した数の下限で見張る（表やカタログが変わって黙って減らないように）。
//! push の検査の時間を見て 8 本に分けた（nextest が並べて回す）。牌山の種を増やす・東風戦・半荘戦は nightly（依頼）で、
//! 環境の変数 `MJ_RULES_EDIT_SEEDS`・`MJ_RULES_EDIT_LENGTHS` で増やす（[`seeds`]・[`lengths`]）

use mj_bots::RuleBot;
use mj_core::catalog::{self, Kind};
use mj_core::game::{Game, WallSource};
use mj_core::rules::{Rules, lookup, rules_to_table};
use mj_log::replay::replay_strict;
use mj_log::validate_full;
use mj_log::write::{GameMeta, game_log};
use mj_wasm::rules_edit::{COMBO_PREFIX, Edits, Shown, Table};
use serde_json::Value;

const SHARDS: usize = 8;
const SEED: u64 = 0x5eed_0001;

/// 1 つの値を入れた形。`pre` は先に入れる値（関係のある組、§7）
struct Variant {
    base: &'static str,
    pre: Vec<(&'static str, toml::Value)>,
    key: String,
    value: toml::Value,
}

/// 関係のある組（GAME_RULES_EDIT §7）。
/// - 持ち時間（R21）：1 手の時間か持ち時間を入れてから入れる。0 のままの `time.enabled=true` は断る（R21 の決め）ので、
///   組にしないと持ち時間ありの対局が回らない
/// - 山の形（R19、PLAN 4 版 §2.5）：`fixed_rinshan` にしてから、その形でだけ使う項目（嶺上牌の列・カンドラの列・
///   最後の嶺上の後の海底）の値を入れる。王牌を残す形では薄く出す項目なので、1 つずつの値では回らない
fn pairs(base: &'static str) -> Vec<Variant> {
    use toml::Value as V;
    let time = |pre: &'static str, x: f64| Variant {
        base,
        pre: vec![(pre, V::Float(x))],
        key: "time.enabled".into(),
        value: V::Boolean(true),
    };
    let fr = |key: &str, value: V| Variant {
        base,
        pre: vec![("wall.layout", V::String("fixed_rinshan".into()))],
        key: key.into(),
        value,
    };
    let mut out = vec![time("time.per_action", 5.0), time("time.reserve", 20.0)];
    out.extend([1, 16].map(|n| fr("wall.rinshan_tiles", V::Integer(n))));
    out.push(fr("wall.haitei_on_last_rinshan", V::Boolean(true)));
    if let Some(Kind::Enum(vs)) = catalog::item("wall.kan_dora_column_drawn").map(|i| i.kind) {
        out.extend(
            vs.iter()
                .map(|(v, _)| fr("wall.kan_dora_column_drawn", V::String(v.to_string()))),
        );
    }
    out
}

fn single() -> Edits {
    with_length("single")
}

fn with_length(length: &str) -> Edits {
    let mut e = Edits::new();
    e.insert("table.length".into(), toml::Value::String(length.into()));
    e
}

/// nightly で増やす（オーナー 2026-12-28 の 1 の d。nightly はフィーバーの持ち物で、組は依頼）：
/// `MJ_RULES_EDIT_SEEDS`（牌山の種の数、既定 1）と `MJ_RULES_EDIT_LENGTHS`（`single,tonpuu,hanchan` のように、既定 `single`）。
/// 変数がない時は push の検査の形（種 1 つ・1 局戦）
fn seeds() -> u64 {
    std::env::var("MJ_RULES_EDIT_SEEDS")
        .ok()
        .map(|v| {
            v.trim()
                .parse::<u64>()
                .expect("MJ_RULES_EDIT_SEEDS is a number")
        })
        .unwrap_or(1)
        .max(1)
}

fn lengths() -> Vec<String> {
    let v = std::env::var("MJ_RULES_EDIT_LENGTHS").unwrap_or_else(|_| "single".into());
    let out: Vec<String> = v
        .split(',')
        .map(|x| x.trim().to_string())
        .filter(|x| !x.is_empty())
        .collect();
    for l in &out {
        assert!(
            ["single", "tonpuu", "hanchan"].contains(&l.as_str()),
            "MJ_RULES_EDIT_LENGTHS: {l} is not a length"
        );
    }
    assert!(!out.is_empty(), "MJ_RULES_EDIT_LENGTHS is empty");
    out
}

/// 項目 `key` に入れる値（今の値と同じものは除く）
fn values_of(t: &Table, base: &str, key: &str, now: &toml::Value) -> Vec<toml::Value> {
    use toml::Value as V;
    if let Some(name) = key.strip_prefix(COMBO_PREFIX) {
        let rules = t.rules_full(base, &single()).unwrap();
        let on = t.combo_state(name, &rules) == Some(mj_wasm::rules_edit::ComboState::On);
        return vec![V::Boolean(!on)];
    }
    let item = catalog::item(key).unwrap();
    let allowed = |vs: &[(&'static str, &'static str)]| -> Vec<String> {
        let b = &t.base[base];
        vs.iter()
            .map(|(v, _)| v.to_string())
            .filter(|v| b.values.get(key).is_none_or(|w| w.contains(v)))
            .collect()
    };
    let out: Vec<V> = match item.kind {
        Kind::Bool { .. } => vec![V::Boolean(!now.as_bool().unwrap())],
        Kind::Enum(vs) => allowed(vs).into_iter().map(V::String).collect(),
        Kind::EnumSet(vs) => {
            let all = allowed(vs);
            let mut out: Vec<V> = all
                .iter()
                .map(|v| V::Array(vec![V::String(v.clone())]))
                .collect();
            out.push(V::Array(vec![]));
            out.push(V::Array(all.into_iter().map(V::String).collect()));
            out
        }
        Kind::TileRows => unreachable!("tiles.set は段 3 まで出し方の表に出さない"),
        Kind::Int { min, max, .. } => vec![V::Integer(min), V::Integer(max)],
        Kind::Seconds { max } => vec![V::Float(0.0), V::Float(f64::from(max) / 10.0)],
        Kind::IntPerRank { min, max, .. } => {
            // 和を変えない 2 つの形：逆の順と、1 位と最下位を 1000 点ずつ広げる
            let a: Vec<i64> = now
                .as_array()
                .unwrap()
                .iter()
                .map(|x| x.as_integer().unwrap())
                .collect();
            let mut wide = a.clone();
            let n = wide.len();
            wide[0] = (wide[0] + 1000).min(max);
            wide[n - 1] = (wide[n - 1] - 1000).max(min);
            let mut rev = a.clone();
            rev.reverse();
            [rev, wide]
                .into_iter()
                .map(|v| V::Array(v.into_iter().map(V::Integer).collect()))
                .collect()
        }
    };
    let mut seen: Vec<V> = Vec::new();
    for v in out {
        if &v != now && !seen.contains(&v) {
            seen.push(v);
        }
    }
    seen
}

/// 天鳳の 2 つの基本の、変えられる項目 × 値（決まった順）
fn variants(t: &Table) -> Vec<Variant> {
    let mut out = Vec::new();
    for base in ["tenhou-sanma", "tenhou-yonma"] {
        let rules = t.rules_full(base, &single()).unwrap();
        let table = rules_to_table(&rules);
        for key in t.items() {
            if t.shown(base, key) != Some(Shown::Editable) {
                continue;
            }
            let now = if key.starts_with(COMBO_PREFIX) {
                toml::Value::Boolean(false) // values_of が組の今の形を読む
            } else {
                lookup(&table, key).unwrap().clone()
            };
            for value in values_of(t, base, key, &now) {
                out.push(Variant {
                    base,
                    pre: vec![],
                    key: key.to_string(),
                    value,
                });
            }
        }
        out.extend(pairs(base));
        if base == "tenhou-yonma" {
            out.extend(yonma_pairs(t));
        }
    }
    out
}

/// 四麻で段 1 の後に出した萬子・北抜き（オーナー 2026-12-30）の組。北抜きなしの四麻では `kita.*` は薄く出す項目なので、
/// 北抜きを入れてから 1 つずつの値を入れる（王牌を残す形の `fixed_rinshan` の組と同じ考え）。1m・9m の萬子は、赤 5m を 0 にしてから
fn yonma_pairs(t: &Table) -> Vec<Variant> {
    use toml::Value as V;
    let base = "tenhou-yonma";
    let nuki = V::String("nukidora".into());
    let on = t.edit(base, &single(), "kita.mode", nuki.clone()).unwrap();
    let table = rules_to_table(&on.rules);
    let mut out = Vec::new();
    for key in t
        .items()
        .filter(|k| k.starts_with("kita.") && *k != "kita.mode")
    {
        if t.shown(base, key) != Some(Shown::Editable) {
            continue;
        }
        for value in values_of(t, base, key, lookup(&table, key).unwrap()) {
            out.push(Variant {
                base,
                pre: vec![("kita.mode", nuki.clone())],
                key: key.to_string(),
                value,
            });
        }
    }
    out.push(Variant {
        base,
        // 赤 5m は R5 で 0 に直る（オーナー 2026-12-30）
        pre: vec![],
        key: "tiles.manzu".into(),
        value: V::String("terminals_only".into()),
    });
    out
}

/// 先の値を入れてから `v` を入れる（§2 の直しと validate を通す）
fn edit(t: &Table, v: &Variant) -> Result<mj_wasm::rules_edit::Edited, String> {
    edit_in(t, v, "single")
}

fn edit_in(t: &Table, v: &Variant, length: &str) -> Result<mj_wasm::rules_edit::Edited, String> {
    let mut e = with_length(length);
    for (k, x) in &v.pre {
        e = t.edit(v.base, &e, k, x.clone())?.edits;
    }
    t.edit(v.base, &e, &v.key, v.value.clone())
}

fn play(rules: &Rules, seed: u64, id: &str) -> Vec<Value> {
    let bot = RuleBot::new(rules);
    let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
    let mut steps = 0u32;
    while !g.is_over() {
        let k = g.current_kyoku();
        let acts: Vec<_> = g
            .decisions()
            .iter()
            .map(|d| (d.seat, bot.choose(k, d)))
            .collect();
        g.step(&acts)
            .unwrap_or_else(|e| panic!("{id}: step {steps}: {e:?}"));
        steps += 1;
        assert!(steps < 200_000, "{id}: the game does not end");
    }
    let n = rules.table.num_players as usize;
    let meta = GameMeta::new(
        id.into(),
        (0..n).map(|i| format!("RuleBot{i}")).collect(),
        "0.1.0".into(),
        "test".into(),
    );
    game_log(&g, &meta, &mut |k| format!("{k:032x}"))
}

/// 断られた数・回した数
fn run_shard(shard: usize) -> (usize, usize) {
    let t = Table::repo();
    let all = variants(&t);
    let (mut refused, mut played) = (0, 0);
    let (lengths, seeds) = (lengths(), seeds());
    for (_, v) in all.iter().enumerate().filter(|(i, _)| i % SHARDS == shard) {
        for length in &lengths {
            let pre: String = v.pre.iter().map(|(k, x)| format!("{k}={x},")).collect();
            let id = format!("{}:{length}:{pre}{}={}", v.base, v.key, v.value);
            let edited = match edit_in(&t, v, length) {
                Ok(e) => e,
                Err(why) => {
                    eprintln!("refused {id}: {why}");
                    refused += 1;
                    continue;
                }
            };
            let got = rules_to_table(&edited.rules);
            for (k, x) in &v.pre {
                assert_eq!(lookup(&got, k), Some(x), "{id}: the pair is kept");
            }
            for n in 0..seeds {
                let id = format!("{id}#{n}");
                let log = play(&edited.rules, SEED + n, &id);
                validate_full(&log).unwrap_or_else(|e| panic!("{id}: validate_full: {e}"));
                replay_strict(&log).unwrap_or_else(|e| panic!("{id}: replay_strict: {e}"));
                if n == 0 {
                    assert_eq!(
                        play(&edited.rules, SEED, &id),
                        log,
                        "{id}: not deterministic"
                    );
                }
                played += 1;
            }
        }
    }
    (refused, played)
}

macro_rules! shards {
    ($($name:ident = $n:expr),*) => {$(
        #[test]
        fn $name() {
            let (refused, played) = run_shard($n);
            eprintln!("shard {}: played {played}, refused {refused}", $n);
            assert!(played > 0);
        }
    )*};
}
shards!(
    shard_0 = 0,
    shard_1 = 1,
    shard_2 = 2,
    shard_3 = 3,
    shard_4 = 4,
    shard_5 = 5,
    shard_6 = 6,
    shard_7 = 7
);

/// 値の数と、断られる値の数の見張り（回さずに数えるだけ）
#[test]
fn the_variants_cover_every_editable_item() {
    let t = Table::repo();
    let all = variants(&t);
    for base in ["tenhou-sanma", "tenhou-yonma"] {
        let keys: std::collections::BTreeSet<&str> = all
            .iter()
            .filter(|v| v.base == base)
            .map(|v| v.key.as_str())
            .collect();
        let editable = t
            .items()
            .filter(|k| t.shown(base, k) == Some(Shown::Editable))
            .count();
        assert_eq!(
            keys.len(),
            editable,
            "{base}: every editable item has a value to try"
        );
        let n = all.iter().filter(|v| v.base == base).count();
        let ok = all
            .iter()
            .filter(|v| v.base == base)
            .filter(|v| edit(&t, v).is_ok())
            .count();
        eprintln!("{base}: {n} values, {ok} accepted");
        assert!(
            ok * 10 >= n * 8,
            "{base}: only {ok} of {n} values are accepted"
        );
    }
}
