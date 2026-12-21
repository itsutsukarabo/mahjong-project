//! 手順 ⓪ (1)：観測の材料（`SeatView`）の、今ある欠けを固定するテスト（docs/spec/LEARNING_SYSTEM.md §1）。
//! 今の観測は変えない（D-147）ので「今はこう見える」を書く。観測の版を分けて直すときは、ここが変わる。

use mj_core::kyoku::{SeatExt, SeatView};
use mj_core::rules::presets;
use mj_core::shanten::ShantenCalc;
use mj_core::tile::{Tile, TileKind};

fn k(s: &str) -> TileKind {
    s.parse::<Tile>().unwrap().kind()
}

/// 手だけの見え方（見えている牌 ＝ 自分の手とドラ表示牌）
fn view(hand: &str, dora_indicator: &str) -> SeatView {
    let tiles: Vec<Tile> = hand.split(' ').map(|t| t.parse().unwrap()).collect();
    let mut h = [0u8; 34];
    for t in &tiles {
        h[t.kind().index()] += 1;
    }
    let mut seen = h;
    seen[k(dora_indicator).index()] += 1;
    SeatView {
        hand: h,
        sets: vec![],
        closed: true,
        seen,
        copies: mj_core::wall::kind_copies(&mj_core::rules::presets::tenhou_sanma().tiles),
        shape_frozen: mj_core::wall::shape_counts_frozen(&mj_core::rules::presets::tenhou_sanma()),
        dora_indicators: vec![k(dora_indicator)],
        bakaze: k("E"),
        jikaze: k("S"),
        oya: false,
        aka: tiles
            .iter()
            .filter(|t| t.to_string().ends_with('r'))
            .count() as u8,
        kita: 0,
        riichi_genbutsu: vec![],
        ext: SeatExt::default(),
    }
}

/// 欠け 1：見送りの「役が確定」（`open_yakuhai`）は副露だけを見る。手の中の役牌の暗刻は見えない
#[test]
fn gap_pass_side_yaku_flag_ignores_a_concealed_yakuhai_triplet() {
    let v = view("C C C 2p 3p 4p 6s 7s 8s 5p 5p 3s 4s", "8p");
    assert!(!v.open_yakuhai());
}

/// 欠け 2：ポンの「役が確定」も手の中の役牌の暗刻を見ない。この手は 5p をポンしても中が付く（待ちは全部役あり）のに印は false
#[test]
fn gap_pon_side_yaku_flag_ignores_a_concealed_yakuhai_triplet() {
    let rules = presets::tenhou_sanma();
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let v = view("C C C 2p 3p 4p 5p 5p 3s 4s 9s 9s W", "8p");
    let d = v.pon_lookahead_detail(&rules, &calc, k("5p")).unwrap();
    assert_eq!(d.look.shanten, 0);
    assert!(d.best_dama_remaining > 0 && d.best_dama_remaining == d.look.wait_remaining);
    assert!(!d.look.yaku_fixed);
}

/// 欠け 3：ポンの後の「待ちの枚数」は、役が 1 つもない待ちも同じに数える
#[test]
fn gap_pon_wait_count_includes_waits_without_yaku() {
    let rules = presets::tenhou_sanma();
    let calc = ShantenCalc::new(rules.tiles.manzu);
    let v = view("1p 2p 3p 5p 5p 3s 4s 7s 8s 9s 9p 9p W", "8p");
    let d = v.pon_lookahead_detail(&rules, &calc, k("5p")).unwrap();
    assert_eq!(d.look.shanten, 0);
    assert!(d.look.wait_remaining > 0);
    assert_eq!(d.any_dama_remaining, 0);
}

/// 欠け 4：赤 5 を切る候補の打点に、切った赤が残る。赤でない 5 を切る候補と同じ打点になる（本当は 1 翻安い）
#[test]
fn gap_points_after_discarding_a_red_five_still_count_the_red() {
    let rules = presets::tenhou_sanma();
    // 5p を切ると 2s-5s の両面待ち（平和の形）。赤 5p と 5p のどちらを切っても、観測の打点は 1 つ（牌の種類ごと）
    let before = view("5p 5pr 6p 7p 1p 2p 3p 3s 4s 7s 8s 9s 9p 9p", "8s");
    assert_eq!(before.aka, 1);
    let shown = before.discard_wait_info(&rules, k("5p")).unwrap();
    // 赤を切った後の本当の手
    let after_red = view("5p 6p 7p 1p 2p 3p 3s 4s 7s 8s 9s 9p 9p", "8s");
    let real = after_red.wait_info(&rules).unwrap();
    assert_eq!((shown.kinds, shown.remaining), (real.kinds, real.remaining));
    assert!(
        shown.riichi_points > real.riichi_points,
        "{} {}",
        shown.riichi_points,
        real.riichi_points
    );
}
