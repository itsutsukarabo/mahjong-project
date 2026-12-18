//! 全員の逆転条件の表（FEVER_RULES_PLAN §25 の 1、OBS_V3_DESIGN A.2）。手で数えた卓と比べる

use mj_core::game::TableState;
use mj_core::kyoku::{STEP_BASES, STEP_NONE, TableView, reversal_table};
use mj_core::rules::{Rules, presets};

fn table(rules: &Rules, scores: [i32; 3], seat: u8) -> TableView {
    TableView {
        start: TableState {
            scores: scores.to_vec(),
            ..TableState::start(rules)
        },
        scores: scores.to_vec(),
        kyotaku: 0,
        seat,
    }
}

#[test]
fn need_is_the_first_step_that_passes() {
    // 東 1 局・親は席 0（自分）。30000・40000・35000
    let r = presets::tenhou_sanma();
    let x = reversal_table(&r, &table(&r, [30000, 40000, 35000], 0), [None; 3]).unwrap();
    // 自分が和了して席 1 を抜く：直撃は 30000＋X ≧ 40000−X（同点は席 0 が上）→ X ≧ 5000。親のロンは 基本点 ×6 を切り上げ：
    // 1500・2000・2400・2900・3900・4800・5800 → 7 段目（3 翻 30 符）
    assert_eq!(x.need[0][0][0], 7);
    // 席 2 からのロン：30000＋X ≧ 40000 → X ≧ 10000：…7700・9600・11600 → 10 段目（4 翻 30 符）
    assert_eq!(x.need[0][0][1], 10);
    // ツモ（子 2 人が 基本点 ×2 ずつ）：30000＋2P ≧ 40000−P → P ≧ 3334：1920×2＝3840 → 3900 で 10 段目
    assert_eq!(x.need[0][0][2], 10);
    // 席 2（35000）を直撃で抜く：30000＋X ≧ 35000−X → X ≧ 2500：2400・2900 → 4 段目
    assert_eq!(x.need[0][1][0], 4, "{x:?}");
    // 席 1（相対 1）はもう 1 位：席 2（和了する席の次）・席 0（その次）を抜く必要はない
    assert_eq!(x.need[1][0], [0; 3]);
    assert_eq!(x.need[1][1], [0; 3]);
    // 東 1 局：終わるのは払う人が飛ぶときだけ。自分（親）のツモは役満でも 16000 ずつで飛ばない。席 1（40000）からのロンは
    // 役満（48000）、席 2（35000）からは三倍満（36000）で飛ぶ
    assert_eq!(x.ends[0], [STEP_NONE, 15, 14], "{x:?}");
}

#[test]
fn ends_is_the_first_step_that_busts() {
    // 席 1 が 1000 点。自分（席 0、親）が席 1 からロンすると 1 段目（1500）で飛ぶ
    let r = presets::tenhou_sanma();
    let x = reversal_table(&r, &table(&r, [35000, 1000, 69000], 0), [None; 3]).unwrap();
    assert_eq!(x.ends[0][1], 1);
    // ツモ：席 1 は 基本点 ×2 を払う。480×2＝960 → 1000 で 0 点（飛ばない）、640×2＝1280 → 1300 で飛ぶ → 5 段目
    assert_eq!(x.ends[0][0], 5);
    // 席 2 からのロンでは誰も飛ばない（69000 から役満 48000 を払っても 21000）
    assert_eq!(x.ends[0][2], STEP_NONE);
}

#[test]
fn pao_counts_only_on_the_yakuman_step() {
    // 10000・60000・35000、自分（席 0、親）が席 2 からロン。役満（48000）でも 58000 で席 1 に届かない。
    // 包が席 1 なら、天鳳（pao_ron_split）は半分ずつ：席 1 が 24000 払って 36000 → 抜ける（15 段目）
    let r = presets::tenhou_sanma();
    let t = table(&r, [10000, 60000, 35000], 0);
    let plain = reversal_table(&r, &t, [None; 3]).unwrap();
    assert_eq!(plain.need[0][0][1], STEP_NONE);
    let pao = reversal_table(&r, &t, [Some(1), None, None]).unwrap();
    assert_eq!(pao.need[0][0][1], STEP_BASES.len() as u8);
    // 役満でない段は包で変わらない（直撃・ツモの道も含め、15 段目より前の段は同じ）
    for k in 0..3 {
        if plain.need[0][0][k] < 15 {
            assert_eq!(plain.need[0][0][k], pao.need[0][0][k]);
        }
    }
}

#[test]
fn only_sanma_with_fu_han_scoring() {
    let y = presets::test_yonma();
    let t = TableView {
        start: TableState::start(&y),
        scores: TableState::start(&y).scores,
        kyotaku: 0,
        seat: 0,
    };
    assert!(reversal_table(&y, &t, [None; 3]).is_none());
    let f = presets::fever_sanma();
    assert!(reversal_table(&f, &table(&f, [35000; 3], 0), [None; 3]).is_none());
    for r in [
        presets::mjsoul_sanma(),
        presets::tenhou_sanma_v1(),
        presets::mjsoul_sanma_v1(),
    ] {
        assert!(reversal_table(&r, &table(&r, [35000; 3], 1), [None; 3]).is_some());
    }
}
