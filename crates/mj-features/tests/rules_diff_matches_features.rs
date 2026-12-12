//! `mj_core::rules_diff::same_play` と観測のルールの入力が合っていること（MODEL_CHECK_PLAN §4 の 2、D-170）：
//! カタログの項目を 1 つずつ変えて、`rules`・`rules_ext` の値が変わる ⇔ `same_play` が偽。

use mj_core::catalog::CATALOG;
use mj_core::rules::presets;
use mj_core::rules_diff::{same_play, with_other_value};
use mj_features::obs::{rule_ext_features, rule_features};

#[test]
fn same_play_is_the_same_as_unchanged_rule_inputs() {
    for base in [presets::tenhou_sanma(), presets::mjsoul_sanma()] {
        for it in CATALOG {
            let r = with_other_value(&base, it).unwrap_or_else(|| panic!("{}", it.key));
            let same = rule_features(&base) == rule_features(&r)
                && rule_ext_features(&base) == rule_ext_features(&r);
            assert_eq!(same, same_play(&base, &r), "{}", it.key);
        }
    }
}
