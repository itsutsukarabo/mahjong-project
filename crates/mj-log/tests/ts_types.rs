//! 牌譜の TS の型（`web/packages/log-types/src/generated`）が `mj_log::schema`・`mj_log::view` から生成したものと一致するか。
//! 作り直し：`MJ_UPDATE_TS=1 cargo test -p mj-log --features ts --test ts_types`（手書きしない。REPO_LAYOUT §2）
//! 同じ生成で、牌の効果の名前の表 `effects.ts` も `mj_core::effect::EFFECTS` から書く（型ではなく値の表。オーナー 2027-01-01、Q-配信-4 の答え a）
#![cfg(feature = "ts")]

use mj_core::effect::{EFFECTS, EffectInfo};
use mj_log::schema::{Annotation, LogEvent, TimeRules};
use mj_log::view::{ReplayMeta, TableView};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use ts_rs::{Config, TS};

fn read_dir(d: &Path) -> BTreeMap<String, String> {
    std::fs::read_dir(d)
        .map(|it| {
            it.filter_map(|e| e.ok())
                .filter(|e| e.path().extension().is_some_and(|x| x == "ts"))
                .map(|e| {
                    (
                        e.file_name().to_string_lossy().into_owned(),
                        std::fs::read_to_string(e.path())
                            .unwrap()
                            .replace("\r\n", "\n"),
                    )
                })
                .collect()
        })
        .unwrap_or_default()
}

/// 牌の効果の名前の表（`effects.ts`）の中身。番号の順に { id, name, title, max, made }（EFFECTS に効果を足したら、作り直すだけで web に出る）
fn effects_ts(rows: &[EffectInfo]) -> String {
    let q = |s: &str| serde_json::to_string(s).unwrap();
    let mut out = String::from(
        "// 生成：cargo test -p mj-log --features ts --test ts_types（MJ_UPDATE_TS=1）。crates/mj-core/src/effect.rs の EFFECTS から。手で書き換えない\n\n\
         /** 牌の効果の名前の表の 1 行（番号・英字の名前・画面の言葉・数の上限・今のエンジンが読むか） */\n\
         export interface EffectRow {\n  id: number;\n  name: string;\n  title: string;\n  max: number;\n  made: boolean;\n}\n\n\
         /** 牌の効果の名前の表（番号の順） */\n\
         export const EFFECTS: readonly EffectRow[] = [\n",
    );
    for e in rows {
        out.push_str(&format!(
            "  {{ id: {}, name: {}, title: {}, max: {}, made: {} }},\n",
            e.id,
            q(e.name),
            q(e.title),
            e.max,
            e.made
        ));
    }
    out.push_str("];\n");
    out
}

/// 効果の表は番号の順に、EFFECTS の 1 行ごとに 1 行。1 行足すと中身が変わる（作り直していない effects.ts は下のテストで落ちる）
#[test]
fn effects_ts_has_one_row_per_effect_in_order() {
    let s = effects_ts(EFFECTS);
    assert_eq!(s.matches("  { id: ").count(), EFFECTS.len());
    let mut last = 0;
    for e in EFFECTS {
        let at = s
            .find(&format!("  {{ id: {}, name: \"{}\"", e.id, e.name))
            .unwrap_or_else(|| panic!("{} がない", e.name));
        assert!(at > last, "{} が番号の順でない", e.name);
        last = at;
    }
    let mut more = EFFECTS.to_vec();
    more.push(EffectInfo {
        id: 99,
        name: "test_new",
        ..EFFECTS[0]
    });
    assert_ne!(effects_ts(&more), s);
}

#[test]
fn ts_types_are_up_to_date() {
    let tmp = std::env::temp_dir().join(format!("mj-log-ts-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    let cfg = Config::new().with_out_dir(&tmp);
    LogEvent::export_all(&cfg).unwrap();
    Annotation::export_all(&cfg).unwrap();
    // `GameStart.rules` は細かい型を持たないので、対戦の画面が読む区画だけ型を別に出す（D-168）
    TimeRules::export_all(&cfg).unwrap();
    TableView::export_all(&cfg).unwrap();
    ReplayMeta::export_all(&cfg).unwrap();
    let mut generated = read_dir(&tmp);
    let _ = std::fs::remove_dir_all(&tmp);
    // 値の表（型の索引 index.ts には入れない。@mj/log-types の src/index.ts から出す）
    let effects = effects_ts(EFFECTS);
    let dest = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../web/packages/log-types/src/generated");
    if std::env::var("MJ_UPDATE_TS").is_ok() {
        let _ = std::fs::remove_dir_all(&dest);
        std::fs::create_dir_all(&dest).unwrap();
        let mut index = String::from(
            "// 生成：cargo test -p mj-log --features ts --test ts_types（MJ_UPDATE_TS=1）。手で書き換えない\n",
        );
        for (name, body) in &generated {
            std::fs::write(dest.join(name), body).unwrap();
            let stem = name.trim_end_matches(".ts");
            index.push_str(&format!("export type {{ {stem} }} from \"./{stem}\";\n"));
        }
        std::fs::write(dest.join("index.ts"), index).unwrap();
        std::fs::write(dest.join("effects.ts"), &effects).unwrap();
        return;
    }
    let mut committed = read_dir(&dest);
    committed.remove("index.ts");
    generated.insert("effects.ts".to_string(), effects);
    assert_eq!(
        committed.keys().collect::<Vec<_>>(),
        generated.keys().collect::<Vec<_>>(),
        "generated TS files differ: run MJ_UPDATE_TS=1 cargo test -p mj-log --features ts --test ts_types"
    );
    for (k, v) in &generated {
        assert_eq!(
            &committed[k], v,
            "{k} is out of date: run MJ_UPDATE_TS=1 cargo test -p mj-log --features ts --test ts_types"
        );
    }
}
