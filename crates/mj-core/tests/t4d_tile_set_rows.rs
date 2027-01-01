//! 段 2 の T4d：今の牌のキーを牌の設定 `tiles.set` の行に直す `tile_set_rows_of`（CUSTOM_TILES_PLAN §2.3、Q-フィーバー-19 の答え a）。
//! 直す前（関数がない形）では、このファイルが組み立たずに落ちる。

use mj_core::effect::Effect;
use mj_core::rules::{KitaMode, Rules, TileColor, TileSetRow, presets, tile_set_rows_of};
use mj_core::tile::{TileKind, Variant};
use mj_core::tile_table::TileTable;

const NAMES: [&str; 8] = [
    "tenhou-sanma",
    "mjsoul-sanma",
    "tenhou-sanma-v1",
    "mjsoul-sanma-v1",
    "fever-sanma",
    "tenhou-yonma",
    "tenhou-yonma-v1",
    "test-yonma",
];

fn all() -> Vec<(&'static str, Rules)> {
    NAMES
        .iter()
        .map(|n| (*n, presets::by_name(n).expect(n)))
        .collect()
}

fn row<'a>(rows: &'a [TileSetRow], tile: &str, color: TileColor) -> Option<&'a TileSetRow> {
    rows.iter().find(|r| r.tile == tile && r.color == color)
}

/// 行の枚数と色は、今のキーから作った牌の表と同じ。行で書いた卓の牌の表（山の牌の並び）も同じ
#[test]
fn rows_have_the_same_tiles_as_the_table_of_the_keys_for_every_preset() {
    for (name, r) in all() {
        let out = tile_set_rows_of(&r);
        let keys = TileTable::of(&r.tiles);
        let set = TileTable::of(&out.rules.tiles);
        assert!(set.is_set(), "{name}");
        for k in TileKind::all() {
            for v in Variant::ALL {
                assert_eq!(keys.count(k, v), set.count(k, v), "{name} {k} {v:?}");
            }
        }
        assert_eq!(keys.tiles(), set.tiles(), "{name}");
        let sum: u32 = out.rows.iter().map(|x| u32::from(x.count)).sum();
        assert_eq!(sum as usize, keys.tiles().len(), "{name}");
        assert!(
            out.rows.iter().all(|x| x.count > 0),
            "{name}：0 枚の行は書かない"
        );
        // 行は validate の書き方で読める（種類はふつうの表記）
        assert!(out.rows.iter().all(|x| x.kind().is_some()), "{name}");
        // 元のルールは変えない
        assert!(r.tiles.set.is_empty(), "{name}");
    }
}

/// 効果は §2.3 の表のとおり
#[test]
fn effects_follow_the_table_of_plan_2_3() {
    let dora = Effect::Dora as u16;
    let chips = Effect::Chips as u16;
    // 天鳳三麻：赤 5p・5s は効果 1 の 1、北は効果 4 の dora_per_kita、ふつうの 5p に効果はない
    let r = presets::tenhou_sanma();
    let out = tile_set_rows_of(&r);
    let red5 = row(&out.rows, "5p", TileColor::Red).expect("red 5p");
    let mut want = vec![(dora, 1)];
    if r.chips.enabled && r.chips.values.aka > 0 {
        want.push((chips, u32::from(r.chips.values.aka)));
    }
    assert_eq!(red5.effects, want);
    assert!(
        row(&out.rows, "5p", TileColor::Plain)
            .unwrap()
            .effects
            .is_empty()
    );
    assert_eq!(r.kita.mode, KitaMode::Nukidora);
    let north = row(&out.rows, "N", TileColor::Plain).expect("N");
    assert_eq!(
        north.effects,
        vec![(Effect::NukiUsable as u16, u32::from(r.kita.dora_per_kita))]
    );
    // 雀魂三麻（祝儀あり）：赤 5 に効果 2 の chips.values.aka
    let r = presets::mjsoul_sanma();
    let out = tile_set_rows_of(&r);
    if r.chips.enabled && r.chips.values.aka > 0 {
        let red5 = row(&out.rows, "5s", TileColor::Red).expect("red 5s");
        assert!(
            red5.effects
                .contains(&(chips, u32::from(r.chips.values.aka)))
        );
    }
    // フィーバー三麻（今の値：虹 7 のドラ・赤 7 のドラが 1 以上、アリスは rainbow_count、抜く 1m・フィ萬・バ萬、フィ・バは tiles.dead、
    // 1m は tiles.kokushi_only、白ポッチの自動ツモ）
    let r = presets::fever_sanma();
    assert!(r.dora.rainbow_seven_han > 0 && r.dora.red_seven_han > 0 && r.alice.enabled);
    assert!(r.pocchi.auto_tsumo_after_riichi && !r.tiles.kokushi_only.is_empty());
    let out = tile_set_rows_of(&r);
    for s in ["7m", "7p", "7s"] {
        assert_eq!(
            row(&out.rows, s, TileColor::Rainbow)
                .expect("rainbow 7")
                .effects,
            vec![
                (dora, u32::from(r.dora.rainbow_seven_han)),
                (Effect::AliceFall as u16, 1)
            ],
            "{s}"
        );
        assert_eq!(
            row(&out.rows, s, TileColor::Red).expect("red 7").effects,
            vec![(dora, u32::from(r.dora.red_seven_han))],
            "{s}"
        );
    }
    let per = u32::from(r.kita.dora_per_kita);
    assert_eq!(
        row(&out.rows, "3m", TileColor::Fi).unwrap().effects,
        vec![(Effect::NukiDead as u16, per)]
    );
    assert_eq!(
        row(&out.rows, "5m", TileColor::Ba).unwrap().effects,
        vec![(Effect::NukiDead as u16, per)]
    );
    // 1m は抜けるが、国士無双だけの牌（§2.3：効果 4・5 のどちらにも当たらない）
    assert!(
        row(&out.rows, "1m", TileColor::Plain)
            .unwrap()
            .effects
            .is_empty()
    );
    assert_eq!(
        row(&out.rows, "P", TileColor::Pocchi).unwrap().effects,
        vec![(Effect::AutoTsumo as u16, 0)]
    );
    // 天鳳四麻（抜きなし）：効果 4・5 はどの行にもない
    let out = tile_set_rows_of(&presets::tenhou_yonma());
    assert!(
        out.rows
            .iter()
            .all(|x| x.effects.iter().all(|e| e.0 != 4 && e.0 != 5))
    );
}

/// validate を通らない時は理由が出る。抜き・アリス・フィーバー・自動ツモのない卓は通る
#[test]
fn problems_are_the_reasons_validate_gives() {
    for (name, r) in all() {
        let out = tile_set_rows_of(&r);
        let ok = out.rules.validate().is_ok();
        assert_eq!(ok, out.problems.is_empty(), "{name}: {:?}", out.problems);
        if r.kita.mode != KitaMode::None {
            assert!(
                out.problems.iter().any(
                    |p| p.message == "tiles.set: kita.mode is not supported with tiles.set yet"
                ),
                "{name}: {:?}",
                out.problems
            );
        }
    }
    let out = tile_set_rows_of(&presets::tenhou_yonma());
    assert!(out.problems.is_empty(), "{:?}", out.problems);
    // もう tiles.set がある卓は、その行をそのまま返す
    let again = tile_set_rows_of(&out.rules);
    assert_eq!(again.rows, out.rows);
    assert!(again.problems.is_empty());
}
