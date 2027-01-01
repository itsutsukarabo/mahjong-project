//! 段 2 の T4e-i（CUSTOM_TILES_PLAN §5.5、Q-フィーバー-19・20 の答え、オーナー 2027-01-01）：牌の設定 `tiles.set` の卓の抜き。
//!
//! (1) 今の形で書いた P（北抜きのある天鳳三麻・雀魂三麻）と、`tile_set_rows_of` で新しい形に書いた P′ を、同じ種の牌山と
//!     同じ種の乱数の選び方で打つと、牌譜の行は始めの行（版・ルール）のほかはバイトで同じ（§5.5 の 6）。P′ の牌譜は厳しい再生を通る。
//! (2) 金の北だけ抜ける卓（黒の北は効果なしのふつうの字牌）：抜く行の `pai` は全部 `Ng`、黒の北は切られる。牌譜は厳しい再生を通る。
//!     直す前の replay.rs（`kita` の行を `Action::nuki(種類)` だけで読む形）では、この牌譜の再生が落ちる（`cannot read a nuki tile`）。
//!
//! T4e-i の間は、validate が `tiles.set` と `kita.mode` の組を断る（対戦の game.rs が追いつくまで。オーナー 2027-01-01 11:50）。
//! ここの卓は validate を通さずに Game を直に作る（Game・Kyoku の new は validate を呼ばない）。今ある牌譜の固定の写しが同じに
//! 再生されることは `golden_games.rs`・`f20_yonma_kita_logs.rs`・`f18_kita_fever_log.rs` が見る。

use mj_bots::{Player, RuleBot};
use mj_core::action::Action;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::Decision;
use mj_core::rules::{Rules, TileColor, TileSetRow, presets, tile_set_rows_of};
use mj_log::canonical_json;
use mj_log::replay::replay_strict;
use mj_log::write::{GameMeta, game_log};
use rand_chacha::ChaCha8Rng;
use rand_core::{RngCore, SeedableRng};
use serde_json::Value;

fn play(rules: &Rules, seed: u64) -> Vec<Value> {
    let mut bot = RuleBot::new(rules);
    play_with(rules, seed, &mut |g, ds| bot.act(g.current_kyoku(), ds))
}

/// 選択肢から種 `seed` の乱数で選ぶ（エンジンだけを比べる。RuleBot は牌の設定の卓で `tiles.manzu` を読むので、P と P′ で打ち方が違う）。
/// 選択肢の並びは P と P′ で同じ（`Kita` と `KitaPai(N)` は同じ位置）
fn play_random(rules: &Rules, seed: u64) -> Vec<Value> {
    let mut rng = ChaCha8Rng::seed_from_u64(seed);
    play_with(rules, seed, &mut |_, ds| {
        ds.iter()
            .map(|d| (d.seat, d.choices[rng.next_u32() as usize % d.choices.len()]))
            .collect()
    })
}

/// 判断ポイントの席ごとの行動を選ぶもの
type Chooser<'a> = dyn FnMut(&Game, &[Decision]) -> Vec<(u8, Action)> + 'a;

fn play_with(rules: &Rules, seed: u64, choose: &mut Chooser) -> Vec<Value> {
    let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
    let mut steps = 0;
    while !g.is_over() {
        let ds = g.decisions().to_vec();
        let acts = choose(&g, &ds);
        g.step(&acts).expect("legal");
        steps += 1;
        assert!(steps < 100_000, "no progress");
    }
    let n = usize::from(rules.table.num_players);
    let meta = GameMeta::new(
        format!("t4e-{seed}"),
        (0..n).map(|i| format!("rulebot-{i}")).collect(),
        "0.1.0".into(),
        "fixture".into(),
    );
    game_log(&g, &meta, &mut |k| format!("{:032x}", 0x74e0 + k))
}

/// P′：今の形の P を牌の設定の行に直した卓。validate を通らない理由は、T4e-i で残す断り（北抜き・効果 4）だけ
fn p_prime(p: &Rules) -> Rules {
    let out = tile_set_rows_of(p);
    for v in &out.problems {
        assert!(
            v.message
                .contains("kita.mode is not supported with tiles.set yet")
                || v.message.contains("effect 4 is not supported yet"),
            "{}",
            v.message
        );
    }
    assert!(
        !out.problems.is_empty(),
        "北抜きの卓は T4e-i の間は断られる"
    );
    out.rules
}

fn kita_lines(log: &[Value]) -> Vec<&Value> {
    log.iter().filter(|e| e["type"] == "kita").collect()
}

#[test]
fn the_old_and_new_forms_of_a_kita_table_write_the_same_log_lines() {
    for (name, p) in [
        ("tenhou-sanma", presets::tenhou_sanma()),
        ("mjsoul-sanma", presets::mjsoul_sanma()),
    ] {
        let q = p_prime(&p);
        let mut kita = 0;
        for seed in 1..=6 {
            let a = play_random(&p, seed);
            let b = play_random(&q, seed);
            assert_eq!(a.len(), b.len(), "{name} {seed}");
            assert_eq!(a[0]["type"], "game_start");
            for (i, (x, y)) in a.iter().zip(&b).enumerate().skip(1) {
                assert_eq!(
                    canonical_json(x),
                    canonical_json(y),
                    "{name} {seed} line {i}"
                );
            }
            kita += kita_lines(&a).len();
            replay_strict(&b).unwrap_or_else(|e| panic!("{name} {seed}: {e}"));
        }
        assert!(kita > 0, "{name}：北抜きの行がある");
    }
}

/// 天鳳三麻の P′ の北の行を、黒の北 2 枚（効果なし）と金の北 2 枚（効果 4 を 2）に替えた卓
pub fn gold_north() -> Rules {
    let mut r = p_prime(&presets::tenhou_sanma());
    r.tiles.set.retain(|x| x.tile != "N");
    r.tiles.set.push(TileSetRow {
        tile: "N".into(),
        color: TileColor::Plain,
        count: 2,
        effects: vec![],
    });
    r.tiles.set.push(TileSetRow {
        tile: "N".into(),
        color: TileColor::Gold,
        count: 2,
        effects: vec![(4, 2)],
    });
    r
}

#[test]
fn only_the_gold_north_is_pulled_and_the_log_replays() {
    let r = gold_north();
    let (mut pulled, mut black_cut) = (0, 0);
    for seed in 1..=4 {
        let log = play(&r, seed);
        for e in kita_lines(&log) {
            assert_eq!(e["pai"], "Ng", "{seed}: {e}");
            pulled += 1;
        }
        black_cut += log
            .iter()
            .filter(|e| e["type"] == "dahai" && e["pai"] == "N")
            .count();
        replay_strict(&log).unwrap_or_else(|e| panic!("{seed}: {e}"));
    }
    assert!(pulled > 0, "金の北を抜いた");
    assert!(black_cut > 0, "黒の北は切られる");
}
