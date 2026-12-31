//! 段 F1-0（2026-12-07）：観測の `rules` 区画は固定の表 `RULES_V1` だけから作り、足したルールの項目は `rules_ext` に入る（OBSERVATION §5.5）。
//! 天鳳三麻・雀魂三麻の観測（今までのモデルの入力）が 1 ビットも変わらないことを、作りで守る

use mj_core::catalog::CATALOG;
use mj_core::game::{Game, WallSource};
use mj_core::policy::biased_choice;
use mj_core::rules::{ADDED_KEYS, presets};
use mj_features::obs::{
    NOT_OBSERVED, Observer, RULES_V1, RewardInput, rule_ext_keys, rule_feature_keys, rule_features,
};
use rand_chacha::ChaCha8Rng;
use rand_core::SeedableRng;
use sha2::{Digest, Sha256};

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

#[test]
fn rules_v1_table_is_frozen() {
    // rule_feature_keys の指紋は、表を作る前（2026-12-06 の mj-py、G2 の manifest の observation.rule_feature_keys_sha256）と同じ。
    // フロント（mj-wasm の model.rs）もこの値で照らし合わせる。表を書き換えるとここで失敗する
    let keys = rule_feature_keys();
    assert_eq!(keys.len(), 129);
    assert_eq!(
        hex(&Sha256::digest(keys.join("\n").as_bytes())),
        "093a26ccdc03e4861e7cecba14ce8ee703f5ca01a27dfd55c129ed0bbb0cc95f"
    );
    assert_eq!(RULES_V1.len(), 90);
    // 表の列挙の値の並びも固定（値の追加は rules_ext へ）
    let spec: Vec<String> = RULES_V1.iter().map(|(k, v)| format!("{k}:{v:?}")).collect();
    assert_eq!(
        hex(&Sha256::digest(spec.join("\n").as_bytes())),
        RULES_V1_SPEC_SHA256
    );
}

/// `RULES_V1` の中身（キーと形と列挙の値）の指紋。表を作ったとき（2026-12-07）の値
const RULES_V1_SPEC_SHA256: &str =
    "3c4ba1a90d501832e271a5d5e1f399199d75f0a6f58e959d5e146e08e88b2222";

/// 観測に入れない項目（Q-対戦-8 の 2a）：表 `RULES_V1` になく、カタログにあれば打ち方に効く項目（AI を外す側に出る）。
/// 一覧は重ならない
#[test]
fn not_observed_items_are_play_items_outside_the_table() {
    let mut seen = std::collections::HashSet::new();
    for k in NOT_OBSERVED {
        assert!(seen.insert(*k), "{k} が 2 回ある");
        assert!(
            !RULES_V1.iter().any(|(v, _)| v == k),
            "{k} は RULES_V1 にある"
        );
        if let Some(it) = CATALOG.iter().find(|i| i.key == *k) {
            assert!(it.play, "{k} は打ち方に効く項目（play: true）");
        }
    }
}

#[test]
fn every_play_item_is_in_rules_or_rules_ext_but_not_both() {
    let v1: Vec<&str> = RULES_V1.iter().map(|(k, _)| *k).collect();
    for (k, _) in RULES_V1 {
        let it = CATALOG
            .iter()
            .find(|i| i.key == *k)
            .unwrap_or_else(|| panic!("{k} not in catalog"));
        assert!(it.play, "{k} is a play item");
    }
    let ext = rule_ext_keys();
    for it in CATALOG.iter().filter(|i| i.play) {
        let in_v1 = v1.contains(&it.key);
        let in_ext = ext.iter().any(|e| e == it.key);
        if NOT_OBSERVED.contains(&it.key) {
            // 観測に入れない項目は、どちらの区画にもない（値ごとの列も）
            let any_ext = ext
                .iter()
                .any(|e| e == it.key || e.starts_with(&format!("{}=", it.key)));
            assert!(!in_v1 && !any_ext, "{} は観測に入れない", it.key);
            continue;
        }
        assert!(
            in_v1 ^ in_ext || (in_v1 && ext.iter().any(|e| e.starts_with(&format!("{}=", it.key)))),
            "{}",
            it.key
        );
    }
    // 2026-12-07 に足した 3 つと、2026-12-11（段 F1-1a）に足した 7 つ・萬子の新しい値、2026-12-12（段 F1-1b）に足した 3 つ
    // （列挙の 2 つは値ごとの one-hot で 2 次元ずつ）は全部 rules_ext に（表 RULES_V1 は変わらない）
    let mut want: Vec<String> = [
        "calls.kan_on_haitei",
        "kita.on_haitei",
        "kita.discardable",
        "tiles.red_sevens.m",
        "tiles.red_sevens.p",
        "tiles.red_sevens.s",
        "tiles.rainbow_sevens.m",
        "tiles.rainbow_sevens.p",
        "tiles.rainbow_sevens.s",
        "tiles.pocchi",
        "tiles.manzu=ones_sevens_fi_ba",
        "wall.layout",
        "wall.layout",
        "wall.rinshan_tiles",
        "wall.kan_dora_column_drawn",
        "wall.kan_dora_column_drawn",
        // 2026-12-13（段 F1-1c、D-171）：集合は牌ごと（N・1m・3m・5m）、列挙は値ごと
        "kita.tiles",
        "kita.tiles",
        "kita.tiles",
        "kita.tiles",
        "kita.replacement_draw",
        "kita.replacement_draw",
        "kita.ron_on_kita_hands",
        "kita.ron_on_kita_hands",
        // 2026-12-13（段 F1-1d、D-171 の 8）
        "wall.haitei_on_last_rinshan",
        // 2026-12-14（段 F1-2）：形に使えない牌（1m・3m・5m）、国士無双だけの牌（1m）、7 を 9 と読む色（m）、4 枚使いの七対子
        "tiles.dead",
        "tiles.dead",
        "tiles.dead",
        "tiles.kokushi_only",
        "tiles.seven_as_nine",
        "yaku.chiitoi_quads",
        // 2026-12-14（段 F1-2 の 2 つ目）：赤 7・虹 7 の翻、混全帯么九・純全帯么九・混老頭の翻（門前・副露）、足した役満（4 つ）
        "dora.red_seven_han",
        "dora.rainbow_seven_han",
        "yaku.han.chanta_closed",
        "yaku.han.chanta_open",
        "yaku.han.junchan_closed",
        "yaku.han.junchan_open",
        "yaku.han.honroutou_closed",
        "yaku.han.honroutou_open",
        "yaku.extra_yakuman",
        "yaku.extra_yakuman",
        "yaku.extra_yakuman",
        "yaku.extra_yakuman",
        // 2026-12-14（段 F1-2 の 3 つ目）：点数の方式（2 値）・1 翻あたりの点・1 翻の昇格、リーチのみの出和了、役満の翻、レーキ（2 値と 3 つの数）
        "points.scoring",
        "points.scoring",
        "points.ron_per_han",
        "points.tsumo_each_per_han",
        "points.one_han_promote_to",
        "yaku.riichi_only_ron_yakuman",
        "yakuman.han_value",
        "yakuman.suuankou_han",
        "rake.mode",
        "rake.mode",
        "rake.min",
        "rake.unit",
        "rake.max",
        // 2026-12-14（段 F1-2 の 4 つ目）：流しの役の大きさ（2 値）
        "draws.nagashi_value",
        "draws.nagashi_value",
        // 2026-12-14（段 F1-3 の 1 つ目）：アリス（真偽）、判定の種類 3 つ（各 3 値）、転落カウントの初期値（2 値）
        "alice.enabled",
        "alice.mode_pocchi_ippatsu_tsumo",
        "alice.mode_pocchi_ippatsu_tsumo",
        "alice.mode_pocchi_ippatsu_tsumo",
        "alice.mode_ippatsu_tsumo",
        "alice.mode_ippatsu_tsumo",
        "alice.mode_ippatsu_tsumo",
        "alice.mode_other",
        "alice.mode_other",
        "alice.mode_other",
        "alice.fall_start",
        "alice.fall_start",
        // 2026-12-14（段 F1-3 の 2 つ目）：役満のヒット（真偽）、1 ヒットあたりの点（ロン・ツモの 1 人分）
        "alice.hits_on_yakuman",
        "points.ron_per_hit",
        "points.tsumo_each_per_hit",
        // 2026-12-15（段 F1-4 の 1 つ目）：フィーバーの発動（7 の枚数、抜いた牌 N・1m・3m・5m）とダブルの 3 つ
        "fever.trigger_sevens",
        "fever.trigger_nuki",
        "fever.trigger_nuki",
        "fever.trigger_nuki",
        "fever.trigger_nuki",
        "fever.double_both",
        "fever.double_two_sevens",
        "fever.double_all_nuki",
        // 2026-12-15（段 F1-4 の 2 つ目）：フィーバーのレーキ（rake の位置）とテンパイ賞（末尾）
        "rake.fever_per_win",
        "rake.fever_max",
        "fever.tenpai_bonus_each",
        // 2026-12-15（段 F1-4 の 3 つ目）：ダブルフィーバーの三元牌、白ポッチの自動のツモ和了（末尾）
        "fever.double_sangen_as_pocchi",
        "pocchi.auto_tsumo_after_riichi",
        // 2026-12-18（D-173）：後めくりのカンドラと槍槓・北へのロンの順、四槓の後の北抜きで流れるか（真偽）
        "dora.chankan_precedes_pending_kan_dora",
        "dora.kita_ron_precedes_pending_kan_dora",
        "draws.kita_after_fourth_kan_aborts",
        // 2026-12-18（フィーバー、オーナーの決定）：立直の後の和了の強制（riichi の位置）、抜きでの昇格・フィーバーの人の暗槓と抜きは自動
        "riichi.auto_win_after_riichi",
        "fever.promote_on_kita",
        "fever.auto_kan_kita",
        // 2026-12-19（フィーバー、オーナーの決定）：四暗刻単騎の翻（真偽、yakuman の位置）、白ポッチの和了牌の決め方（2 値、末尾）
        "yakuman.suuankou_han_tanki",
        "pocchi.win_tile",
        "pocchi.win_tile",
        // 2026-12-29（フィーバー、オーナーの決定）：フリテンのツモ和了を認めるか（真偽、末尾）
        "calls.furiten_tsumo",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    let mut got = ext.clone();
    want.sort();
    got.sort();
    assert_eq!(got, want);
    let added: Vec<&str> = ADDED_KEYS.iter().map(|(k, _)| *k).collect();
    for e in &ext {
        // 足したキー（tiles.red_sevens は m・p・s をまとめて 1 つ）か、前からのキーの新しい値
        assert!(
            added
                .iter()
                .any(|a| e.as_str() == *a || e.starts_with(&format!("{a}.")))
                || e.contains('='),
            "{e}"
        );
    }
}

#[test]
fn presets_rules_section_is_unchanged_and_rules_ext_holds_the_added_keys() {
    // 2026-12-18（D-173）：凍結の名前（直す前の値）で確かめる。直した名前は新しいキー 3 つの値だけが違う
    for r in [presets::tenhou_sanma_v1(), presets::mjsoul_sanma_v1()] {
        let o = Observer::new(&r);
        let f = rule_features(&r);
        assert_eq!(f.len(), 129);
        let rules_dim = o
            .layout()
            .sections
            .iter()
            .find(|(n, _)| *n == "rules")
            .unwrap()
            .1;
        assert_eq!(rules_dim, 129, "rules 区画は伸びない");
        // 今の動作の値（カタログの順）：牌の項目 0、山の形 dead_wall_constant（one-hot の 1 つ目）・嶺上牌の別の列 0・
        // カンドラの列 no_kan（one-hot の 1 つ目）、海底の槓 false・海底の北抜き false・北の打牌 true
        let ext = rule_ext_keys();
        let mut seen = std::collections::HashMap::<String, usize>::new();
        let want: Vec<f32> = ext
            .iter()
            .map(|k| {
                let n = seen.entry(k.clone()).or_insert(0);
                let (first, nth) = (*n == 0, *n);
                *n += 1;
                match k.as_str() {
                    "kita.discardable" => 1.0,
                    // 2026-12-29：フリテンのツモ和了は今までどおり認める（true）
                    "calls.furiten_tsumo" => 1.0,
                    // 2026-12-18（D-173）：足す前の値は北へのロンが後めくりのカンドラより先（true）、ほかの 2 つは false
                    "dora.kita_ron_precedes_pending_kan_dora" => 1.0,
                    "wall.layout" | "wall.kan_dora_column_drawn" if first => 1.0,
                    // 抜きドラの牌は北だけ・補充は rinshan・ロンは any（どれも 1 つ目）
                    "kita.tiles" | "kita.replacement_draw" | "kita.ron_on_kita_hands" if first => {
                        1.0
                    }
                    // 段 F1-2：混全帯么九・純全帯么九・混老頭の今の翻（整数は 10 で割る）
                    "yaku.han.chanta_open" => 0.1,
                    "yaku.han.chanta_closed"
                    | "yaku.han.junchan_open"
                    | "yaku.han.honroutou_closed"
                    | "yaku.han.honroutou_open" => 0.2,
                    "yaku.han.junchan_closed" => 0.3,
                    // 段 F1-2 の 3 つ目：点数の方式 fu_han・レーキ none（one-hot の 1 つ目）、点の数は 10000 で割る、翻は 10 で割る
                    "points.scoring" | "rake.mode" if first => 1.0,
                    // 段 F1-2 の 4 つ目：流しは mangan（one-hot の 1 つ目）
                    "draws.nagashi_value" if first => 1.0,
                    // 段 F1-3 の 1 つ目：アリスなし、判定の種類の既定（tulip_tulip は 3 つ目、tulip_alice は 2 つ目、alice_alice は 1 つ目）、rainbow_count（1 つ目）
                    "alice.mode_pocchi_ippatsu_tsumo" if nth == 2 => 1.0,
                    "alice.mode_ippatsu_tsumo" if nth == 1 => 1.0,
                    "alice.mode_other" | "alice.fall_start" if first => 1.0,
                    // 2026-12-19：白ポッチの和了牌は max_with_alice（one-hot の 1 つ目）
                    "pocchi.win_tile" if first => 1.0,
                    "points.ron_per_han" => 0.0002,
                    "points.tsumo_each_per_han" | "rake.min" => 0.0001,
                    // 段 F1-3 の 2 つ目：1 ヒットあたりの点の既定 2（10000 で割る）
                    "points.ron_per_hit" | "points.tsumo_each_per_hit" => 0.0002,
                    "rake.unit" => 0.001,
                    "rake.max" => 0.0004,
                    // 段 F1-4 の 2 つ目：フィーバーのレーキ（2・10）とテンパイ賞（5）の既定（点なので 10000 で割る）
                    "rake.fever_per_win" => 0.0002,
                    "rake.fever_max" => 0.001,
                    "fever.tenpai_bonus_each" => 0.0005,
                    "yakuman.han_value" => 4.0,
                    "yakuman.suuankou_han" => 3.0,
                    _ => 0.0,
                }
            })
            .collect();
        assert_eq!(o.rule_ext(), want);
    }
}

/// 持ち時間（D-168）は観測・`rules_ext`・局の進行のどれにも入らない：持ち時間ありとなしで同じ種の対局を打ち、
/// イベント列と、全部の判断の観測（方策の入力・イベント列・合法手の印・価値関数の入力・補助ラベル・候補の特徴）が同じ
#[test]
fn time_rules_change_neither_play_nor_observation() {
    for base in [presets::tenhou_sanma(), presets::mjsoul_sanma()] {
        let timed = presets::with(
            &base,
            "[time]\nenabled = true\nper_action = 3.0\nreserve = 20.0",
        );
        assert_ne!(base, timed);
        let (oa, ob) = (Observer::new(&base), Observer::new(&timed));
        assert_eq!(oa.rule_ext(), ob.rule_ext());
        assert!(rule_ext_keys().iter().all(|k| !k.starts_with("time.")));
        let reward = RewardInput::default();
        let mut rng = ChaCha8Rng::seed_from_u64(0xd168);
        let mut a = Game::new(base.clone(), WallSource::Seed(168));
        let mut b = Game::new(timed, WallSource::Seed(168));
        let mut n = 0;
        while !a.is_over() {
            assert_eq!(a.current_kyoku().events(), b.current_kyoku().events());
            let (da, db) = (a.decisions(), b.decisions());
            assert_eq!(da.len(), db.len());
            let mut acts = Vec::new();
            for (x, y) in da.iter().zip(db) {
                assert_eq!((x.seat, &x.choices), (y.seat, &y.choices));
                assert_eq!(
                    oa.observe(a.current_kyoku().events(), x.seat, &x.choices, &reward),
                    ob.observe(b.current_kyoku().events(), y.seat, &y.choices, &reward)
                );
                acts.push((x.seat, biased_choice(&mut rng, &x.choices)));
                n += 1;
            }
            a.step(&acts).unwrap();
            b.step(&acts).unwrap();
        }
        assert!(b.is_over());
        assert!(n > 100, "{n}");
    }
}
