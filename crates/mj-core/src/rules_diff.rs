//! 2 つのルールの比べ（MODEL_CHECK_PLAN §2、D-170）。
//!
//! 「打ち方に効くか」の印はカタログの [`Item::play`] だけを読む。キーの名前の一覧をここに書かない。
//! 観測の `rules`・`rules_ext` も同じ印の項目だけから作るので、[`same_play`] が真なら、モデルに渡るルールの入力は同じ
//! （`crates/mj-features/tests/rules_diff_matches_features.rs`）。

use crate::catalog::{CATALOG, Item, Kind};
use crate::rules::{OMITTED_WHEN_EMPTY, Rules, lookup, rules_to_table};

/// 値の違うキー
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RuleDiff {
    pub key: &'static str,
    /// 打ち方に効くか（[`Item::play`]）
    pub play: bool,
}

/// 値が違うキー（カタログの順）。`Rules` は組み合わせの確かめ（`validate`）を通っていなくてもよい
pub fn diff(a: &Rules, b: &Rules) -> Vec<RuleDiff> {
    let (a, b) = (rules_to_table(a), rules_to_table(b));
    CATALOG
        .iter()
        .filter(|it| lookup(&a, it.key) != lookup(&b, it.key))
        .map(|it| RuleDiff {
            key: it.key,
            play: it.play,
        })
        .collect()
}

/// 打ち方に効く項目が全部同じか
pub fn same_play(a: &Rules, b: &Rules) -> bool {
    diff(a, b).iter().all(|d| !d.play)
}

/// テスト用：その項目の、今の値と違う値（範囲・列挙の中）。作れなければ `None`
#[doc(hidden)]
pub fn other_value(it: &Item, now: &toml::Value) -> Option<toml::Value> {
    use toml::Value as V;
    let step = |x: i64, min: i64, max: i64| {
        if x < max {
            Some(x + 1)
        } else if x > min {
            Some(x - 1)
        } else {
            None
        }
    };
    match (it.kind, now) {
        (Kind::Bool { .. }, V::Boolean(x)) => Some(V::Boolean(!x)),
        (Kind::Int { min, max, .. }, V::Integer(x)) => step(*x, min, max).map(V::Integer),
        (Kind::Seconds { max }, V::Float(x)) => {
            Some(V::Float(if *x == 0.0 && max > 0 { 3.0 } else { 0.0 }))
        }
        (Kind::IntPerRank { min, max, .. }, V::Array(a)) => {
            let mut a = a.clone();
            let x = step(a.first()?.as_integer()?, min, max)?;
            a[0] = V::Integer(x);
            Some(V::Array(a))
        }
        (Kind::Enum(v), V::String(x)) => v
            .iter()
            .find(|(s, _)| s != x)
            .map(|(s, _)| V::String(s.to_string())),
        (Kind::EnumSet(v), V::Array(a)) => {
            let has = |s: &str| a.iter().any(|x| x.as_str() == Some(s));
            match v.iter().find(|(s, _)| !has(s)) {
                Some((s, _)) => {
                    let mut a = a.clone();
                    a.push(V::String(s.to_string()));
                    Some(V::Array(a))
                }
                None => Some(V::Array(a[1..].to_vec())),
            }
        }
        // 牌の行の列：空なら 1 行（ふつうの 1m を 4 枚）、空でなければ空の列
        (Kind::TileRows, V::Array(a)) if a.is_empty() => {
            let mut row = toml::Table::new();
            row.insert("tile".into(), V::String("1m".into()));
            row.insert("color".into(), V::String("plain".into()));
            row.insert("count".into(), V::Integer(4));
            row.insert("effects".into(), V::Array(vec![]));
            Some(V::Array(vec![V::Table(row)]))
        }
        (Kind::TileRows, V::Array(_)) => Some(V::Array(vec![])),
        _ => None,
    }
}

/// テスト用：1 つの項目だけを別の値にした `Rules`（組み合わせの確かめはしない）
#[doc(hidden)]
pub fn with_other_value(base: &Rules, it: &Item) -> Option<Rules> {
    let mut t = rules_to_table(base);
    // 空の時に木に出ない項目（OMITTED_WHEN_EMPTY、空の tiles.set）は、空の列として読む
    let empty = toml::Value::Array(vec![]);
    let now = match lookup(&t, it.key) {
        Some(v) => v,
        None if OMITTED_WHEN_EMPTY.contains(&it.key) => &empty,
        None => return None,
    };
    let v = other_value(it, now)?;
    crate::rules::set_key(&mut t, it.key, v);
    toml::Value::Table(t).try_into().ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rules::presets;

    /// カタログの全部の項目で、1 つだけ値を変える。項目が増えると自動で対象になり、変えられない項目があれば落ちる
    #[test]
    fn every_single_change_is_reported_with_the_catalog_mark() {
        for base in [presets::tenhou_sanma(), presets::mjsoul_sanma()] {
            assert!(diff(&base, &base).is_empty() && same_play(&base, &base));
            for it in CATALOG {
                let r = with_other_value(&base, it)
                    .unwrap_or_else(|| panic!("{} に別の値を作れない", it.key));
                assert_eq!(
                    diff(&base, &r),
                    [RuleDiff {
                        key: it.key,
                        play: it.play
                    }]
                );
                assert_eq!(same_play(&base, &r), !it.play, "{}", it.key);
                assert_eq!(same_play(&r, &base), !it.play, "{}", it.key);
            }
        }
    }

    /// 持ち時間だけの違いは「同じ打ち方」、点数の違いが混ざれば「違う」
    #[test]
    fn time_limits_do_not_change_play() {
        let base = presets::tenhou_sanma();
        let time = "[time]\nenabled = true\nper_action = 3.0\nreserve = 20.0";
        let t = presets::with(&base, time);
        assert!(t != base && same_play(&base, &t));
        assert_eq!(
            diff(&base, &t).iter().map(|d| d.key).collect::<Vec<_>>(),
            ["time.enabled", "time.per_action", "time.reserve"]
        );
        let p = presets::with(&t, "[points]\nmin_han = 2");
        assert!(!same_play(&base, &p));
    }
}
