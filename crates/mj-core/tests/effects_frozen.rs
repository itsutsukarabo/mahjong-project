//! 効果の番号の守り（CUSTOM_TILES_PLAN §5.1）：`fixtures/effects/effects.txt` の写しが、番号表 `EFFECTS` の頭と 1 行ずつ同じ。
//! 番号を消す・変える・並べ替えると落ちる。表の後ろに足すのは通るが、写しにも同じ行を足すまで落ちる（足し忘れの知らせ）
use mj_core::effect::EFFECTS;

#[test]
fn the_effect_numbers_are_only_appended() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../fixtures/effects/effects.txt"
    );
    let text = std::fs::read_to_string(path).expect("fixtures/effects/effects.txt");
    let frozen: Vec<(u16, String)> = text
        .lines()
        .filter(|l| !l.starts_with('#') && !l.trim().is_empty())
        .map(|l| {
            let (id, name) = l.split_once('\t').expect("番号<TAB>名前");
            (id.parse().expect("番号"), name.to_string())
        })
        .collect();
    assert!(!frozen.is_empty());
    let now: Vec<(u16, String)> = EFFECTS.iter().map(|r| (r.id, r.name.to_string())).collect();
    assert!(
        now.len() >= frozen.len() && now[..frozen.len()] == frozen[..],
        "効果の番号が消えた・変わった・並べ替わった（後ろに足すだけにする）：写し {frozen:?}、表 {now:?}"
    );
    assert_eq!(
        now.len(),
        frozen.len(),
        "番号表に足した効果を fixtures/effects/effects.txt の後ろにも足す：{:?}",
        &now[frozen.len()..]
    );
}
