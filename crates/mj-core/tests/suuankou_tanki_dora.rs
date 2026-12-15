//! 四暗刻単騎にドラ・裏ドラが乗って、通常の取り方（清一色・一盃口・断么九・立直・ドラ）でも数え役満になる手
//! （nightly の RiichiEnv との差分テストの食い違い、run 49234668262、2026-12-14）。こちらは点の高い方の四暗刻単騎を取る。
//! 天鳳三麻の値では四暗刻単騎もシングル役満（`yakuman.double_special = false`、rules/tenhou-sanma.toml）で、子のロン 32000。
//! 差分テストの比べ方のルール（RiichiEnv の HandEvaluator3P に合わせて `double_special = true`）ではダブル役満で 64000。
//! 暗槓のない同じ形（8s の暗刻）でも同じ。RiichiEnv との違いは DEV_SETUP の「RiichiEnv との既知の違い」

use mj_core::rules::{Rules, presets};
use mj_core::score::{PayCtx, hora_deltas};
use mj_core::tile::{TileKind, kind_counts};
use mj_core::yaku::{self, OpenKind, OpenSet, RiichiKind, WinInput, Yaku};

fn k(s: &str) -> TileKind {
    s.parse::<mj_core::tile::Tile>().unwrap().kind()
}

/// 席 1（子）が席 2 から 4s をロン。（役, 席 2 の払い）
fn ron(rules: &Rules, hand: &str, ankan_8s: bool, dora: &str, ura: &str) -> (Vec<Yaku>, i32) {
    let tiles: Vec<mj_core::tile::Tile> = hand
        .split_whitespace()
        .map(|t| t.parse().unwrap())
        .collect();
    let sets: Vec<OpenSet> = if ankan_8s {
        vec![OpenSet {
            kind: OpenKind::Ankan,
            tile: k("8s"),
        }]
    } else {
        vec![]
    };
    let ks = |s: &str| s.split_whitespace().map(k).collect::<Vec<_>>();
    let (d, u) = (ks(dora), ks(ura));
    let w = WinInput {
        rules,
        hand: kind_counts(&tiles),
        win_tile: k("4s"),
        sets: &sets,
        tsumo: false,
        riichi: RiichiKind::Single,
        ippatsu: false,
        haitei: false,
        houtei: false,
        rinshan: false,
        chankan: false,
        first_draw: false,
        oya: false,
        bakaze: k("E"),
        jikaze: k("S"),
        dora_indicators: &d,
        ura_indicators: &u,
        aka: 0,
        kita: 0,
    };
    let r = yaku::evaluate(&w).expect("win");
    let (deltas, _) = hora_deltas(
        rules,
        PayCtx {
            n: 3,
            oya: 0,
            honba: 0,
        },
        1,
        Some(2),
        r.base,
        None,
        true,
    );
    (r.yaku.iter().map(|y| y.yaku).collect(), -deltas[2])
}

const WITH_ANKAN: &str = "4s 4s 5s 5s 5s 6s 6s 6s 7s 7s 7s";
const NO_ANKAN: &str = "4s 4s 5s 5s 5s 6s 6s 6s 7s 7s 7s 8s 8s 8s";

#[test]
fn suuankou_tanki_beats_the_kazoe_reading_with_dora() {
    let tenhou = presets::tenhou_sanma();
    let compare = presets::with(&tenhou, "[yakuman]\ndouble_special = true");
    for (hand, ankan) in [(WITH_ANKAN, true), (NO_ANKAN, false)] {
        for (dora, ura) in [("5s 7s 5s", "6s 9s 7s"), ("1p", "")] {
            assert_eq!(
                ron(&tenhou, hand, ankan, dora, ura),
                (vec![Yaku::SuuankouTanki], 32000),
                "{hand} {dora} / {ura}"
            );
            assert_eq!(
                ron(&compare, hand, ankan, dora, ura),
                (vec![Yaku::SuuankouTanki], 64000),
                "{hand} {dora} / {ura}"
            );
        }
    }
}
