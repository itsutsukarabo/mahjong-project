//! 広い卓の番号（ACTION_SPACE §7、FEVER_RULES_PLAN §21 の区切り 1）。
//! 1. 325〜369 と牌 37〜43 の対応の固定・表記の往復・0〜324 は今の表と同じ
//! 2. 45 個の番号のそれぞれに、その行動が選択肢に出る場面を手で組み、番号・合法手の印・行動への戻しを確かめる。
//!    どの番号にも場面があることも確かめる（番号が増えたら落ちる）
//! 3. フィーバーの自己対戦の全部の判断で、どの選択肢にも番号があり、重ならず、マスクの数が合う。45 個のどれが出たかは表示するだけ
//!    （出るかどうかは 2 万局でも 1 回前後の運で決まる行動があり、合否に使うと落ち方がぶれる。2026-12-20 の nightly。オーナー 2026-12-21）
//! 4. 広い卓かの判定と、番号のないルールを見つけること

#[path = "../../mj-core/tests/common/fever.rs"]
mod fever;

use mj_bots::RuleBot;
use mj_core::action::Action;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::{Kyoku, KyokuSetup};
use mj_core::policy::uniform_choice;
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{act, auto, tiles};
use mj_core::tile::Tile;
use mj_core::wall::Wall;
use mj_core::wall::tile_multiset;
use mj_features::wide::*;
use mj_features::{ActionId, NUM_ACTIONS, NUM_TILES, action_to_id, id_to_action, tile_index};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;
use std::collections::{BTreeSet, HashSet};
use std::sync::Arc;

/// 固定した対応（番号・表記）。牌の番号も同じファイルの後ろに書く（`tile 37\t7mr`）
const FIXTURE: &str = include_str!("../../../fixtures/features/action_ids_wide.txt");

#[test]
fn new_ids_are_frozen_and_roundtrip() {
    let mut text = String::new();
    for i in NUM_ACTIONS..NUM_ACTIONS_WIDE {
        let id = ActionId(i as u16);
        let a = wide_id_to_action(id);
        assert_eq!(wide_action_to_id(&a), Some(id));
        assert_eq!(action_to_id(&a), None, "{a} は今の表にはない");
        let s = a.to_string();
        assert_eq!(s.parse::<Action>().unwrap(), a, "{s}");
        text += &format!("{i}\t{s}\n");
    }
    for i in NUM_TILES..NUM_TILES_WIDE {
        text += &format!("tile {i}\t{}\n", wide_tile_of_index(i));
    }
    // 背番号（D-038）：この対応は変えない。足すときは 370 から後ろ
    assert_eq!(text, FIXTURE.replace("\r\n", "\n"));
}

/// ACTION_SPACE §7 の式（牌の番号 i から）
#[test]
fn ids_follow_the_formulas_of_the_spec() {
    for i in NUM_TILES..NUM_TILES_WIDE {
        let tile = wide_tile_of_index(i);
        assert_eq!(wide_tile_index(tile), i);
        let id = |a: Action| usize::from(wide_action_to_id(&a).unwrap().0);
        assert_eq!(id(Action::Kakan(tile)), 325 + (i - 37));
        for (g, tsumogiri) in [false, true].into_iter().enumerate() {
            assert_eq!(
                id(Action::Reach { tile, tsumogiri }),
                339 + 2 * (i - 37) + g
            );
            assert_eq!(
                id(Action::Dahai { tile, tsumogiri }),
                353 + 2 * (i - 37) + g
            );
        }
    }
}

#[test]
fn the_current_ids_do_not_move() {
    assert_eq!((NUM_ACTIONS, NUM_TILES), (325, 37));
    for i in 0..NUM_ACTIONS as u16 {
        let a = id_to_action(ActionId(i));
        assert_eq!(wide_id_to_action(ActionId(i)), a);
        assert_eq!(wide_action_to_id(&a), Some(ActionId(i)));
    }
    for i in 0..NUM_TILES {
        assert_eq!(wide_tile_index(wide_tile_of_index(i)), i);
    }
    // 今の `tile_index` は、足した牌でも今の幅 37 の中の番号を返すまま（観測が使っている。OBS_V2_PLAN §13 の 1）
    for (t, want) in [
        ("7mr", "7m"),
        ("7pn", "7p"),
        ("7sr", "7s"),
        ("Pp", "P"),
        ("Fm", "3m"),
        ("Bm", "5m"),
    ] {
        assert_eq!(
            tile_index(t.parse().unwrap()),
            tile_index(want.parse().unwrap()),
            "{t}"
        );
    }
    for (t, i) in [("Fm", 2), ("Bm", 5), ("P", 34)] {
        assert_eq!(wide_tile_index(t.parse().unwrap()), i, "{t}");
    }
}

/// `games` 局を回し、出た番号を返す
fn play(rules: &Rules, games: u64, random: bool) -> BTreeSet<u16> {
    let bot = RuleBot::new(rules);
    let mut rng = ChaCha8Rng::seed_from_u64(0xf15b);
    let mut seen = BTreeSet::new();
    for seed in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
        while !g.is_over() {
            let k = g.current_kyoku();
            let mut acts = Vec::new();
            for d in g.decisions() {
                let ids: Vec<u16> = d
                    .choices
                    .iter()
                    .map(|a| {
                        wide_action_to_id(a)
                            .unwrap_or_else(|| panic!("{a} has no id"))
                            .0
                    })
                    .collect();
                let set: HashSet<u16> = ids.iter().copied().collect();
                assert_eq!(set.len(), ids.len(), "duplicate ids in {:?}", d.choices);
                let m = wide_legal_mask(&d.choices);
                assert_eq!(m.len(), NUM_ACTIONS_WIDE);
                assert!(ids.iter().all(|&i| m[usize::from(i)]));
                assert_eq!(m.iter().filter(|&&x| x).count(), ids.len());
                seen.extend(ids);
                let a = if random {
                    uniform_choice(&mut rng, &d.choices)
                } else {
                    bot.choose(k, d)
                };
                acts.push((d.seat, a));
            }
            g.step(&acts).expect("legal");
        }
    }
    seen
}

#[test]
fn every_fever_choice_has_an_id() {
    let full = std::env::var("MJ_FULL").as_deref() == Ok("1");
    let n = if full { 20_000 } else { 120 };
    let rules = presets::fever_sanma();
    assert!(actions_without_id(&rules).is_empty());
    let mut seen = play(&rules, n, true);
    seen.extend(play(&rules, n / 3, false));
    let missing: Vec<String> = (NUM_ACTIONS as u16..NUM_ACTIONS_WIDE as u16)
        .filter(|i| !seen.contains(i))
        .map(|i| wide_id_to_action(ActionId(i)).to_string())
        .collect();
    // 出なかった行動は表示するだけ（合否は `every_wide_id_has_a_scene` の場面で見る）。`reach:Pp:tsumogiri` のような、
    // 1 枚しかない牌を聴牌でツモって切る立直は、2 万局で 0〜3 回しか選択肢に出ない（2026-12-20 に乱数の種 3 つで数えた）
    eprintln!("not seen among 325..370 ({n} games): {missing:?}");
}

// ---------------------------------------------------------------- 番号ごとの場面（オーナー 2026-12-21）

/// 場面の手の残り（席 0・席 1 は 12 枚、席 2 は 13 枚）。足した牌・抜きドラの牌（1m・フィ萬・バ萬）・7 を持たない。
/// 席 0 が切る牌は、ほかの席が対子で持たない（場面の外のポン・ロンが出ない）
const S0: &str = "1p 2p 3p 2s 3s 4s 8p 8s E S W C";
const S1: &str = "4p 6p 9p 9p 4s 6s 9s 9s N N F F";
const S2: &str = "1p 6p 9p 1s 6s 9s E S W N F C 4p";
/// 立直の場面の席 0 の 12 枚（ここに 1 枚足すと、S の単騎で聴牌）
const TENPAI12: &str = "1p 2p 3p 2p 3p 4p 2s 3s 4s E E E";

/// 番号 1 つの場面：手（席 0・1・2）とツモの順、選択肢に出るまでに席 1 がする行動（ポン）
struct Scene {
    hands: [String; 3],
    draws: String,
    /// 席 1 が先にする行動（加槓の前のポン）
    before: Option<&'static str>,
    seat: u8,
}

fn scene(h0: String, h1: String, draws: &str) -> Scene {
    Scene {
        hands: [h0, h1, S2.to_string()],
        draws: draws.to_string(),
        before: None,
        seat: 0,
    }
}

/// 番号 → その行動が選択肢に出る場面
fn scene_of(id: u16) -> Option<Scene> {
    let a = wide_id_to_action(ActionId(id));
    let with = |base: &str, t: &str| format!("{base} {t}");
    // 席 1 の 11 枚（S1 から F を 1 枚除く）＋ 2 枚
    let s1_with = |pair: &str| format!("4p 6p 9p 9p 4s 6s 9s 9s N N F {pair}");
    Some(match a {
        // 手から切る・ツモ切り
        Action::Dahai {
            tile,
            tsumogiri: false,
        } => scene(with(S0, &tile.to_string()), with(S1, "C"), "S"),
        Action::Dahai {
            tile,
            tsumogiri: true,
        } => scene(with(S0, "S"), with(S1, "C"), &tile.to_string()),
        // 立直：切った後の 13 枚が S の単騎
        Action::Reach {
            tile,
            tsumogiri: false,
        } => scene(with(TENPAI12, &tile.to_string()), with(S1, "C"), "S"),
        Action::Reach {
            tile,
            tsumogiri: true,
        } => scene(with(TENPAI12, "S"), with(S1, "C"), &tile.to_string()),
        // ポン：席 0 がツモ切りする牌を、席 1 が手の 2 枚で鳴く（赤 7 が 2 枚なら虹 7 を、赤と虹なら赤を、白ポッチと白なら白を鳴く）
        Action::Pon(x, y) => {
            let called = if x == y {
                format!("{}n", &x.to_string()[..2])
            } else if x.to_string() == "Pp" {
                "P".to_string()
            } else {
                x.to_string()
            };
            Scene {
                seat: 1,
                ..scene(with(S0, "S"), s1_with(&format!("{x} {y}")), &called)
            }
        }
        // 加槓：席 1 がポンしてから、3 巡目のツモで 4 枚目を引く（席 2・席 0 のツモは W）
        Action::Kakan(t) => {
            let ts = t.to_string();
            let (pair, called) = match ts.as_str() {
                "Pp" => ("P P".to_string(), "P".to_string()),
                _ if ts.ends_with('n') => {
                    let r = format!("{}r", &ts[..2]);
                    (format!("{r} {r}"), r)
                }
                _ => (format!("{ts} {}n", &ts[..2]), ts.clone()),
            };
            Scene {
                before: Some("pon"),
                seat: 1,
                ..scene(with(S0, "S"), s1_with(&pair), &format!("{called} W W {ts}"))
            }
        }
        // 抜きドラ：手にある 1m・フィ萬・バ萬
        Action::KitaTile(k) => {
            // 種類の 3m・5m の枠の牌は、フィ萬・バ萬
            let t = ["1m", "", "Fm", "", "Bm"][k.index()];
            scene(with(S0, t), with(S1, "C"), "S")
        }
        _ => return None,
    })
}

/// 場面を進め、席 `sc.seat` の選択肢に `want` が出たところの選択肢を返す
fn run_scene(rules: &Rules, sc: &Scene, want: Action) -> (Kyoku, Vec<Action>) {
    // フィーバー三麻の山（`fixed_rinshan`）を組む：手とツモの先頭を決め、残りは牌の順の後ろから詰める（`f15_obs_missed.rs` と同じ形）
    let mut pool = tile_multiset(&rules.tiles);
    let mut take = |t: Tile| -> Tile {
        let i = pool
            .iter()
            .position(|x| *x == t)
            .unwrap_or_else(|| panic!("{want}: no {t} left"));
        pool.remove(i)
    };
    let hands: Vec<Vec<Tile>> = sc
        .hands
        .iter()
        .map(|h| tiles(h).into_iter().map(&mut take).collect())
        .collect();
    let draws: Vec<Tile> = tiles(&sc.draws).into_iter().map(&mut take).collect();
    let mut rest = pool.into_iter().rev();
    let mut more = |v: Vec<Tile>, n: usize| -> Vec<Tile> {
        let short = n - v.len();
        v.into_iter().chain(rest.by_ref().take(short)).collect()
    };
    let (dora, ura) = (more(vec![], 1), more(vec![], 1));
    let rinshan = more(vec![], usize::from(rules.wall.rinshan_tiles));
    let pile = more(draws, 59);
    assert!(rest.next().is_none(), "every tile is in the wall");
    let wall = Wall::new(hands, pile, dora, ura).with_rinshan(rinshan);
    let mut k = Kyoku::new(
        Arc::new(rules.clone()),
        KyokuSetup::new(0, 0, 0, 0, 0, vec![rules.points.starting; 3], wall),
    );
    let mut called = sc.before.is_none();
    for _ in 0..12 {
        let ds = k.decisions().to_vec();
        if let Some(d) = ds
            .iter()
            .find(|d| d.seat == sc.seat && d.choices.contains(&want))
        {
            return (k, d.choices.clone());
        }
        if !called
            && let Some(p) = ds.iter().find(|d| d.seat == 1).and_then(|d| {
                d.choices
                    .iter()
                    .find(|a| matches!(a, Action::Pon(..)))
                    .copied()
            })
        {
            act(&mut k, 1, &p.to_string());
            called = true;
            continue;
        }
        assert!(!k.is_done(), "{want}: the kyoku ended");
        auto(&mut k);
    }
    panic!("{want}: not among the choices of seat {}", sc.seat);
}

#[test]
fn every_wide_id_has_a_scene() {
    let rules = presets::fever_sanma();
    let ids: Vec<u16> = (NUM_ACTIONS as u16..NUM_ACTIONS_WIDE as u16).collect();
    // どの番号にも場面がある（番号を足したら、ここで場面を足すまで落ちる）
    let without: Vec<String> = ids
        .iter()
        .filter(|&&i| scene_of(i).is_none())
        .map(|&i| format!("{i} {}", wide_id_to_action(ActionId(i))))
        .collect();
    assert!(without.is_empty(), "ids without a scene: {without:?}");
    assert_eq!(ids.len(), 45);
    for &i in &ids {
        let id = ActionId(i);
        let want = wide_id_to_action(id);
        let sc = scene_of(i).expect("scene");
        let (mut k, choices) = run_scene(&rules, &sc, want);
        // 番号：選択肢の行動 → 番号、番号 → 行動（戻し）
        assert_eq!(wide_action_to_id(&want), Some(id), "{want}");
        assert_eq!(
            action_to_id(&want),
            None,
            "{want} is outside the current 325"
        );
        // 合法手の印：選択肢の全部に番号があり、重ならず、印の数が選択肢の数と同じ
        let m = wide_legal_mask(&choices);
        assert!(m[usize::from(i)], "{want}: mask");
        let got: HashSet<u16> = choices
            .iter()
            .map(|a| {
                wide_action_to_id(a)
                    .unwrap_or_else(|| panic!("{a} has no id"))
                    .0
            })
            .collect();
        assert_eq!(got.len(), choices.len(), "{want}: {choices:?}");
        assert_eq!(m.iter().filter(|&&x| x).count(), choices.len(), "{want}");
        for (j, &on) in m.iter().enumerate() {
            if on {
                assert!(
                    choices.contains(&wide_id_to_action(ActionId(j as u16))),
                    "{want}: {j}"
                );
            }
        }
        // 番号から戻した行動で、局が進む
        act(&mut k, sc.seat, &wide_id_to_action(id).to_string());
    }
}

#[test]
fn wide_tables_and_widths() {
    for (r, wide) in [
        (presets::tenhou_sanma(), false),
        (presets::mjsoul_sanma(), false),
        (presets::test_yonma(), false),
        (presets::fever_sanma(), true),
    ] {
        assert_eq!(is_wide(&r), wide);
        let want = if wide { (370, 44) } else { (325, 37) };
        assert_eq!((num_actions(&r), num_tiles(&r)), want);
        assert!(actions_without_id(&r).is_empty());
        // 広くない卓の牌は、全部今の 37 に入る
        assert_eq!(
            tile_multiset(&r.tiles)
                .iter()
                .any(|&t| wide_tile_index(t) >= NUM_TILES),
            wide
        );
    }
    // 北以外を抜くだけの卓も広い卓
    let r = presets::with(&presets::tenhou_sanma(), "[kita]\ntiles = ['1m']");
    assert!(is_wide(&r));
    let none = presets::with(
        &presets::tenhou_sanma(),
        "[kita]\nmode = 'none'\ntiles = ['1m']",
    );
    assert!(!is_wide(&none));
}

#[test]
fn rules_with_actions_outside_the_table_are_found() {
    let names = |base: &Rules, o: &str| -> Vec<String> {
        actions_without_id(&presets::with(base, o))
            .iter()
            .map(|a| a.to_string())
            .collect()
    };
    let f = presets::fever_sanma();
    // 赤 7 が 2 枚でふつうの 7 が混ざる
    let v = names(&f, "[tiles.red_sevens]\nm = 3\np = 2\ns = 3");
    assert_eq!(v, ["pon:7pr,7p", "pon:7pn,7p"]);
    // 抜きドラの牌を切れるルール：フィ萬・バ萬の打牌・立直・加槓には番号がない（1m は今の番号）
    let v = names(&f, "[kita]\ndiscardable = true");
    assert!(v.contains(&"dahai:Fm".to_string()) && v.contains(&"reach:Bm:tsumogiri".to_string()));
    assert!(!v.iter().any(|x| x.contains("1m")), "{v:?}");
    // 四麻でチーがあり、赤 7 がある
    let v = names(
        &presets::test_yonma(),
        "[tiles.red_sevens]\nm = 0\np = 1\ns = 0",
    );
    assert!(v.contains(&"chi:6p,7pr".to_string()) && v.contains(&"pon:7pr,7p".to_string()));
}

/// フィーバーの卓で、4 回ポンした後の手が抜きドラの牌だけになる局（オーナー 2026-12-25 の panic の再現）。
/// 席 1 は 2p・4p・6s・東をポンし、残りが `last`（2 枚）。フィーバーは `kita.after_pon = false` なので抜けず、ほかに切れる牌がないので、
/// エンジン（kyoku.rs の `nuki_discard_filter`）は切れない抜きドラの牌の手出しを許す
fn four_pons_then_only_nuki(last: &str) -> Kyoku {
    // 本物のプリセットの決まり（抜きドラの牌は切れない・ポンの後に抜けない）が、手で組む山（mj-core の tests/common/fever.rs）でも同じこと
    let real = presets::fever_sanma();
    assert!(!real.kita.discardable && !real.kita.after_pon);
    let rules = fever::fever_preset();
    assert!(!rules.kita.discardable && !rules.kita.after_pon);
    let hand1 = format!("2p 2p 4p 4p 6s 6s E E {last} 9s 9s 9s");
    let mut k = fever::Setup::new(
        rules,
        [
            "2p 3p 3p 6p 8p 1s 2s 3s 4s S S W W",
            hand1.as_str(),
            "4p 6s E 1p 1p 9p 2s 3s 4s 8s 8s F F",
        ],
    )
    .draws("9p 1s 1s 8p")
    .kyoku();
    act(&mut k, 0, "dahai:2p");
    act(&mut k, 1, "pon:2p,2p");
    act(&mut k, 1, "dahai:9s");
    for t in ["4p", "6s", "E"] {
        act(&mut k, 2, &format!("dahai:{t}"));
        act(&mut k, 1, &format!("pon:{t},{t}"));
        if t != "E" {
            act(&mut k, 1, "dahai:9s");
        }
    }
    k
}

fn seat1_choices(k: &Kyoku) -> Vec<Action> {
    k.decisions()
        .iter()
        .find(|d| d.seat == 1)
        .expect("seat 1 decides")
        .choices
        .clone()
}

/// panic の再現（2026-12-24 22:40 の runs/fever1 の `dahai:Fm is not in the action table`）：鳴いた後のフィ萬の手出しには番号がなく、
/// 選択肢をそのまま合法手マスクにすると落ちる。学習の環境（mj-py の `drop_idless`）は、番号のない手をマスクの前に外す
#[test]
fn after_four_pons_fi_discard_has_no_id_and_the_raw_mask_panics() {
    let k = four_pons_then_only_nuki("Fm 1m");
    let ch = seat1_choices(&k);
    let names: Vec<String> = ch.iter().map(|a| a.to_string()).collect();
    assert_eq!(names, ["dahai:1m", "dahai:Fm"], "{names:?}");
    assert!(wide_action_to_id(&ch[0]).is_some());
    assert!(wide_action_to_id(&ch[1]).is_none());
    let raw = std::panic::catch_unwind(|| wide_legal_mask(&ch));
    assert!(raw.is_err(), "the raw mask should panic on dahai:Fm");
    // 番号のある手だけなら落ちない
    let keep: Vec<Action> = ch
        .iter()
        .copied()
        .filter(|a| wide_action_to_id(a).is_some())
        .collect();
    let m = wide_legal_mask(&keep);
    assert_eq!(m.iter().filter(|&&x| x).count(), 1);
    // 全部が番号のない手の局（フィ萬・バ萬）
    let k2 = four_pons_then_only_nuki("Fm Bm");
    let ch2 = seat1_choices(&k2);
    let names2: Vec<String> = ch2.iter().map(|a| a.to_string()).collect();
    assert_eq!(names2.len(), 2, "{names2:?}");
    assert!(
        names2.contains(&"dahai:Fm".to_string()) && names2.contains(&"dahai:Bm".to_string()),
        "{names2:?}"
    );
    assert!(
        ch2.iter().all(|a| wide_action_to_id(a).is_none()),
        "{names2:?}"
    );
}
