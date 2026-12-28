//! 人数の関係（GAME_RULES_EDIT §2.1 の R3・R4・R15、オーナー 2026-12-28）。
//!
//! - R3（3 人の standard 払い・4 人の standard 以外）は残す：同じ動きになる書き方を 1 つにそろえる決まり（validate が断る）
//! - R4（4 人なら萬子は全部）は外した：4 人の terminals_only の卓が validate を通り、自己対戦で打てる
//! - R15（4 人なら北抜きなし）は外した：4 人の北抜きの卓が validate を通り、自己対戦で打てる。北の役はオーナーの決まりのとおり
//!   （手牌の北の刻子は自風・場風なら役牌〔四麻の北家の自風・北場の場風〕、ほかの席は役なし。抜いた北には何枚でも役がない。
//!   抜きが強制でなければ、北を抜かずに手牌で使ってよい）

use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::kyoku::Kyoku;
use mj_core::policy::greedy_choice;
use mj_core::rules::{
    KitaMode, Manzu, Rules, RulesError, TsumoPayment, presets, rules_from_table, rules_to_table,
};
use mj_core::scenario::{Scenario, act, choices};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{Tile, TileKind, kind_counts};
use mj_core::yaku::{self, RiichiKind, WinInput, Yaku};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;

/// `Rules` を TOML の木に戻して検査し直す（validate を通るか）
fn revalidate(r: &Rules) -> Result<Rules, RulesError> {
    rules_from_table(rules_to_table(r))
}

fn play(rules: &Rules, seed: u64) -> Game {
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let mut g = Game::new(rules.clone(), WallSource::Seed(seed));
    let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0xabcdef);
    let mut steps = 0;
    while !g.is_over() {
        let acts: Vec<_> = g
            .decisions()
            .iter()
            .map(|d| {
                let k = g.current_kyoku();
                let hand = k.concealed_counts(d.seat);
                let melds = k.melds(d.seat).len() as u8;
                (
                    d.seat,
                    greedy_choice(&mut rng, &d.choices, &hand, melds, &calc, 30),
                )
            })
            .collect();
        g.step(&acts).expect("legal step");
        steps += 1;
        assert!(steps < 100_000, "no progress");
    }
    g
}

/// `games` 半荘を打ち、局の終わり・半荘の終わりで点の合計（供託を含む）が開始の点 × 人数と合うこと。(局, 和了, 北抜き) を返す
fn self_play(rules: &Rules, games: u64) -> (usize, usize, usize) {
    let n = i32::from(rules.table.num_players);
    let total = rules.points.starting * n;
    let (mut kyokus, mut hora, mut kita) = (0, 0, 0);
    for seed in 0..games {
        let g = play(rules, seed);
        for ev in g.kyokus() {
            kyokus += 1;
            for e in ev {
                match e {
                    Event::KyokuEnd(k) => {
                        let s = k.scores.iter().sum::<i32>()
                            + k.kyotaku as i32 * rules.points.riichi_deposit;
                        assert_eq!(s, total, "seed {seed}");
                    }
                    Event::Hora(_) => hora += 1,
                    Event::Kita { .. } => kita += 1,
                    _ => {}
                }
            }
        }
        assert_eq!(g.end().unwrap().scores.iter().sum::<i32>(), total);
    }
    (kyokus, hora, kita)
}

fn yonma_terminals_only() -> Rules {
    presets::with(
        &presets::tenhou_yonma(),
        "[tiles]\nmanzu = 'terminals_only'\nred_fives = { m = 0, p = 1, s = 1 }",
    )
}

fn yonma_nukidora() -> Rules {
    presets::with(&presets::tenhou_yonma(), "[kita]\nmode = 'nukidora'")
}

#[test]
fn r3_is_kept() {
    let mut s = presets::tenhou_sanma();
    s.points.tsumo_payment = TsumoPayment::Standard;
    assert!(matches!(revalidate(&s), Err(RulesError::Invalid(_))));
    for p in [TsumoPayment::Loss, TsumoPayment::Split] {
        let mut y = presets::tenhou_yonma();
        y.points.tsumo_payment = p;
        assert!(
            matches!(revalidate(&y), Err(RulesError::Invalid(_))),
            "{p:?}"
        );
    }
}

#[test]
fn r4_four_players_with_terminals_only_manzu_play() {
    let r = yonma_terminals_only();
    assert_eq!(r.tiles.manzu, Manzu::TerminalsOnly);
    assert_eq!(revalidate(&r).unwrap(), r);
    let (kyokus, hora, _) = self_play(&r, 8);
    assert!(kyokus >= 8 && hora > 0, "{kyokus} {hora}");
    // 山に 2m〜8m はない（1m・9m は 4 枚ずつ）
    let copies = mj_core::wall::kind_copies(&r.tiles);
    assert_eq!((copies[0], copies[8]), (4, 4));
    assert!(copies[1..8].iter().all(|&c| c == 0), "{copies:?}");
}

#[test]
fn r15_four_players_with_nukidora_play() {
    let r = yonma_nukidora();
    assert_eq!(r.kita.mode, KitaMode::Nukidora);
    assert_eq!(revalidate(&r).unwrap(), r);
    let (kyokus, hora, kita) = self_play(&r, 8);
    assert!(
        kyokus >= 8 && hora > 0 && kita > 0,
        "{kyokus} {hora} {kita}"
    );
}

fn k(s: &str) -> TileKind {
    s.parse::<Tile>().unwrap().kind()
}

/// 門前のロンの和了（14 枚、和了牌は手の最後の牌）の役。`jikaze`・`bakaze` は風の牌、`kita` は抜いた北の枚数
fn win_yaku(r: &Rules, hand: &str, bakaze: &str, jikaze: &str, kita: u8) -> Option<Vec<Yaku>> {
    let tiles: Vec<Tile> = hand
        .split_whitespace()
        .map(|t| t.parse().unwrap())
        .collect();
    assert_eq!(tiles.len(), 14, "{hand}");
    let w = WinInput {
        rules: r,
        hand: kind_counts(&tiles),
        win_tile: tiles[13].kind(),
        sets: &[],
        tsumo: false,
        riichi: RiichiKind::None,
        ippatsu: false,
        haitei: false,
        houtei: false,
        rinshan: false,
        chankan: false,
        first_draw: false,
        oya: jikaze == "E",
        bakaze: k(bakaze),
        jikaze: k(jikaze),
        dora_indicators: &[k("C")],
        ura_indicators: &[],
        aka: 0,
        kita,
    };
    yaku::evaluate(&w).map(|x| x.yaku.iter().map(|y| y.yaku).collect())
}

/// 北の刻子 ＋ 役のない形（ロン）。北が役牌でなければ和了の役がない
const NORTH_SET: &str = "N N N 1p 2p 3p 4s 5s 6s 7m 8m 9m 9s 9s";
/// 北のない、断么九だけの形（抜いた北の枚数だけを変えて見る。北ドラだけでは役にならないので、役を 1 つ持たせる）
const NO_NORTH: &str = "2p 3p 4p 5p 6p 7p 3s 4s 5s 6m 7m 8m 5s 5s";

#[test]
fn north_in_the_hand_is_yakuhai_only_as_seat_or_round_wind() {
    let r = yonma_nukidora();
    // 四麻の北家（自風が北）の北の刻子は役牌（自風）
    let y = win_yaku(&r, NORTH_SET, "E", "N", 0).expect("北家は自風の役");
    assert!(y.contains(&Yaku::YakuhaiJikaze), "{y:?}");
    assert!(!y.contains(&Yaku::YakuhaiBakaze));
    // 北場（場風が北）の北の刻子は役牌（場風）
    let y = win_yaku(&r, NORTH_SET, "N", "S", 0).expect("北場は場風の役");
    assert!(y.contains(&Yaku::YakuhaiBakaze), "{y:?}");
    // 北場の北家はどちらも
    let y = win_yaku(&r, NORTH_SET, "N", "N", 0).unwrap();
    assert!(
        y.contains(&Yaku::YakuhaiBakaze) && y.contains(&Yaku::YakuhaiJikaze),
        "{y:?}"
    );
    // 東場の東家・南家・西家の北の刻子には役がない（オタ風）。ほかに役がないので和了にならない
    for jikaze in ["E", "S", "W"] {
        assert_eq!(win_yaku(&r, NORTH_SET, "E", jikaze, 0), None, "{jikaze}");
    }
}

#[test]
fn pulled_norths_never_make_yakuhai() {
    // 抜いた北は何枚でも役がない（北ドラが付くだけ）。抜きが強制のルールでも同じ
    for mandatory in [false, true] {
        let r = presets::with(
            &yonma_nukidora(),
            &format!("[kita]\nmandatory = {mandatory}"),
        );
        for kita in 0..=4u8 {
            for (bakaze, jikaze) in [("E", "N"), ("N", "S"), ("E", "E")] {
                let y = win_yaku(&r, NO_NORTH, bakaze, jikaze, kita).expect("断么九");
                assert!(
                    !y.iter().any(|x| matches!(
                        x,
                        Yaku::YakuhaiJikaze | Yaku::YakuhaiBakaze | Yaku::YakuhaiNorth
                    )),
                    "{mandatory} {kita} {bakaze}{jikaze}: {y:?}"
                );
                assert_eq!(y.contains(&Yaku::Kita), kita > 0, "{y:?}");
            }
        }
    }
}

#[test]
fn north_can_be_kept_in_the_hand_when_kita_is_not_mandatory() {
    // 四麻の北抜き・抜きは強制でない（天鳳四麻の値のまま、`kita.mandatory = false`）：北を引いた北家は、抜くことも、抜かずに
    // ほかの牌を切ることもできる
    let r = yonma_nukidora();
    assert!(!r.kita.mandatory);
    let oya = "1m 4m 7m 1p 4p 7p 1s 4s 7s E S W P";
    let s1 = "2m 5m 8m 2p 5p 8p 2s 5s 8s E S W F";
    let s2 = "3m 6m 9m 3p 6p 9p 3s 6s 9s E S W C";
    let north = "1m 2m 3m 4m 5m 6m 7m 8m 9m 2p 2p N N";
    let mut k = Scenario::new(r, &[oya, s1, s2, north])
        .draws("P F C N")
        .kyoku();
    for (s, t) in ["P", "F", "C"].iter().enumerate() {
        act(&mut k, s as u8, &format!("dahai:{t}:tsumogiri"));
    }
    let c = choices(&k, 3);
    assert!(c.iter().any(|x| x.starts_with("kita")), "{c:?}");
    assert!(
        c.iter().any(|x| x == "dahai:2p"),
        "抜かずに、ほかの牌を切れる：{c:?}"
    );
}

/// 四麻の北抜きの嶺上牌（オーナー 2026-12-28 の案 B：嶺上ツモの上限 ＝ 4 ＋ 抜ける牌の枚数。王牌 14 枚・dead_wall_constant のまま上限 8）
fn yonma_nukidora_8() -> Rules {
    presets::with(&yonma_nukidora(), "[wall]\nrinshan_max = 8")
}

/// 親が北 4 枚を抜き、続けて 1p・2p・3p・4p を暗槓する（嶺上牌 3p 3p 3p 4p 4p 4p 4p 6s）。引いた嶺上牌の数を返す
fn four_kita_then_four_ankan(r: Rules) -> (Kyoku, usize) {
    let oya = "N N N N 1p 1p 1p 1p 2p 2p 2p 2p 5s";
    let s1 = "1m 4m 7m 5p 8p 1s 4s 7s E S W P F";
    let s2 = "2m 5m 8m 6p 9p 2s 5s 8s E S W P F";
    let s3 = "3m 6m 9m 7p 9p 3s 6s 9s E S W C C";
    let mut k = Scenario::new(r, &[oya, s1, s2, s3])
        .draws("3p")
        .rinshan("3p 3p 3p 4p 4p 4p 4p 6s")
        .kyoku();
    for _ in 0..4 {
        act(&mut k, 0, "kita");
    }
    for t in ["1p", "2p", "3p", "4p"] {
        if !choices(&k, 0).iter().any(|c| *c == format!("ankan:{t}")) {
            break;
        }
        act(&mut k, 0, &format!("ankan:{t}"));
    }
    let n = k
        .events()
        .iter()
        .filter(|e| matches!(e, Event::Tsumo { rinshan: true, .. }))
        .count();
    (k, n)
}

#[test]
fn yonma_nukidora_with_14_dead_wall_tiles_draws_8_rinshan() {
    let r = yonma_nukidora_8();
    assert_eq!((r.wall.dead_wall, r.wall.rinshan_max), (14, 8));
    assert_eq!(revalidate(&r).unwrap(), r);
    let (k, n) = four_kita_then_four_ankan(r);
    assert_eq!(n, 8, "北 4 枚 ＋ 暗槓 4 回で嶺上を 8 回引く");
    assert!(!k.is_done(), "1 人の四槓は流れない。局は続く");
    let c = choices(&k, 0);
    assert!(c.iter().any(|x| x.starts_with("dahai")), "{c:?}");
    // 自己対戦でも打てる（点の合計が合う）
    let (kyokus, hora, kita) = self_play(&yonma_nukidora_8(), 8);
    assert!(
        kyokus >= 8 && hora > 0 && kita > 0,
        "{kyokus} {hora} {kita}"
    );
}

#[test]
fn yonma_nukidora_with_the_preset_limit_stops_at_4_rinshan() {
    // 天鳳四麻の値のまま（上限 4）なら、北 4 枚の後は暗槓できない
    let (_, n) = four_kita_then_four_ankan(yonma_nukidora());
    assert_eq!(n, 4);
}
