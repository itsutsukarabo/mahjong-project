//! フリテンアガリ禁止（`calls.furiten_tsumo`、CUSTOM_TILES_PLAN §14、オーナーの案 B、2026-12-28）を足しても、
//! 今のプリセットの観測の `rules_ext` の前の 95 列と、`rules_x3` の前の 224 列（今のモデルが読む所。`checkpoint.py` の
//! `check_rules_x3`・`model.py` の `rules_x3_vec[:k]`）は、足す前とバイトまで同じ。足した列は末尾の 1 列だけ。
//!
//! 足す前の指紋は、足す前のコード（52fd4d37）で作った mj-py の `VecEnv(...).rules_ext`・`rules_x3(name, "")` の f32 を
//! リトルエンディアンで並べたバイトの FNV-1a 64（2026-12-28 18:20 JST に測った）。policy・events・mask は D-147 の A テストで守る

use mj_core::rules::presets;
use mj_features::obs::{rule_ext_features, rule_ext_keys, rules_x3, rules_x3_keys};

fn fnv(xs: &[f32]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for x in xs {
        for b in x.to_le_bytes() {
            h ^= u64::from(b);
            h = h.wrapping_mul(0x0000_0100_0000_01b3);
        }
    }
    h
}

/// (名前, 足す前の rules_ext〔95 列〕, 足す前の rules_x3〔224 列〕)
const BEFORE: [(&str, u64, u64); 7] = [
    ("tenhou-sanma", 0x86c7_68fd_a5e4_74c8, 0xd5bb_1503_1ae0_8fa2),
    (
        "tenhou-sanma-v1",
        0x85a3_82de_b302_89e8,
        0x0e59_64e7_774b_4ec3,
    ),
    ("mjsoul-sanma", 0xd6df_9f95_592e_e4cd, 0xb1b8_4ee4_6cec_b1af),
    (
        "mjsoul-sanma-v1",
        0x85a3_82de_b302_89e8,
        0xb6db_1f92_0aaa_82cb,
    ),
    ("fever-sanma", 0x6f53_a4f4_1560_c595, 0x15b3_c548_6fb1_63d1),
    ("tenhou-yonma", 0x86c7_68fd_a5e4_74c8, 0x952a_249d_2836_2573),
    ("test-yonma", 0x85a3_82de_b302_89e8, 0x872c_ca15_088f_d723),
];

#[test]
fn the_first_95_rules_ext_columns_are_byte_identical() {
    let keys = rule_ext_keys();
    assert_eq!(keys.len(), 96);
    assert_eq!(keys[95], "calls.furiten_tsumo");
    for (name, ext, _) in BEFORE {
        let r = presets::by_name(name).unwrap();
        let e = rule_ext_features(&r);
        assert_eq!(e.len(), 96, "{name}");
        assert_eq!(
            fnv(&e[..95]),
            ext,
            "{name}：rules_ext の前の 95 列が足す前と違う"
        );
        assert_eq!(
            e[95], 1.0,
            "{name}：足す前の動作（フリテンでもツモ和了できる）"
        );
    }
}

#[test]
fn what_the_current_models_read_from_rules_x3_is_unchanged() {
    let keys = rules_x3_keys();
    assert_eq!(keys.len(), 225);
    assert_eq!(keys[224], "calls.furiten_tsumo");
    for (name, _, x3) in BEFORE {
        let r = presets::by_name(name).unwrap();
        let x = rules_x3(&r);
        assert_eq!(x.len(), 225, "{name}");
        // 今のモデルは保存した列の数（224）だけを読む
        assert_eq!(
            fnv(&x[..224]),
            x3,
            "{name}：rules_x3 の前の 224 列が足す前と違う"
        );
        assert_eq!(x[224], 1.0, "{name}");
    }
}

#[test]
fn the_new_column_is_zero_when_tsumo_on_furiten_is_banned() {
    let r = presets::with(&presets::tenhou_yonma(), "[calls]\nfuriten_tsumo = false");
    let base = presets::tenhou_yonma();
    let (e, e0) = (rule_ext_features(&r), rule_ext_features(&base));
    assert_eq!(e[95], 0.0);
    assert_eq!(e[..95], e0[..95], "ほかの列は変わらない");
    let (x, x0) = (rules_x3(&r), rules_x3(&base));
    assert_eq!(x[224], 0.0);
    assert_eq!(x[..224], x0[..224]);
}
