//! スピードアップモード（`speed.enabled`、2027-01-02、オーナーの答え Q-フィーバー-31）のエンジンのテスト。
//! 設計は mahjong-plans の plans/SPEEDUP_MODE_DESIGN_FEVER.md（2 版）。予告牌と海底の例の表（§4.2 の例 1〜4 と例 4 の変え方）を、
//! 表の手順の番号のままテストにした。窓の決まり（§2.3・§9 の 6）と、ルールのキー（§1）も。
//!
//! 直す前の形（`Kyoku::submit` のない形）では、このファイルは組み立てが通らない（口がない）。モードを切った同じ卓を今の
//! `step` で進めると違う局になる（予告牌ができない）ことも、並べて見せる（`the_same_table_without_the_mode_makes_no_yokoku`）。

use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::kyoku::{Kyoku, KyokuSetup, Rejected, Submit};
use mj_core::rules::{Rules, RulesError, presets};
use mj_core::scenario::{act, auto, choices, tiles};
use mj_core::tile::Tile;
use mj_core::wall::Wall;
use std::sync::Arc;

const SPEED: &str = "[speed]\nenabled = true\n";

/// 天鳳四麻の卓（`dead_wall_constant`）を、通常のツモを `draws`（親の最初のツモを先頭に）だけにして作る。`pile` の末尾の
/// 4 枚（王牌のうちドラ表示・裏の枠の外）は、嶺上牌 `rinshan`（引く順）と埋め草。牌の数は見ない（エンジンの順の確かめ）
fn ykyoku(speed: bool, hands: [&str; 4], draws: &str, rinshan: &str) -> Kyoku {
    let s = if speed { SPEED } else { "" };
    let rules = presets::with(&presets::tenhou_yonma(), s);
    assert_eq!(rules.wall.reserve(), 4);
    let mut pile = tiles(draws);
    let mut back: Vec<Tile> = tiles(rinshan);
    while back.len() < 4 {
        back.push(t("9p"));
    }
    back.reverse();
    pile.extend(back);
    let wall = Wall::new(
        hands.iter().map(|h| tiles(h)).collect(),
        pile,
        tiles("W W W W W"),
        tiles("S S S S S"),
    );
    let setup = KyokuSetup::new(0, 0, 0, 0, 0, vec![rules.points.starting; 4], wall);
    Kyoku::new(Arc::new(rules), setup)
}

fn t(s: &str) -> Tile {
    s.parse().expect("tile")
}

fn find(k: &Kyoku, seat: u8) -> (u32, Vec<Action>) {
    let d = k
        .speed_decisions()
        .into_iter()
        .find(|d| d.seat == seat)
        .unwrap_or_else(|| {
            panic!(
                "seat {seat} has no speed decision: {:?}",
                k.speed_decisions()
            )
        });
    (d.window, d.choices)
}

/// 席 `seat` の判断ポイントで、表記が `name` の行動を受け付けさせる（`tsumogiri` はツモ切り）
fn sub(k: &mut Kyoku, seat: u8, name: &str) -> Result<(), Rejected> {
    let (window, c) = find(k, seat);
    let action = if name == "tsumogiri" {
        *c.iter()
            .find(|a| {
                matches!(
                    a,
                    Action::Dahai {
                        tsumogiri: true,
                        ..
                    }
                )
            })
            .expect("tsumogiri")
    } else {
        *c.iter()
            .find(|a| a.to_string() == name)
            .unwrap_or_else(|| panic!("seat {seat}: {name} not in {c:?}"))
    };
    k.submit(Submit::Act {
        seat,
        window,
        action,
    })
}

fn go(k: &mut Kyoku, seat: u8, name: &str) {
    sub(k, seat, name).unwrap_or_else(|e| panic!("seat {seat} {name}: {e:?}"));
}

fn draw_open(k: &mut Kyoku) {
    let w = k.draw_open_window().expect("a window waits for DrawOpen");
    k.submit(Submit::DrawOpen { window: w }).expect("DrawOpen");
}

fn has_turn(k: &Kyoku, seat: u8) -> bool {
    k.speed_decisions()
        .iter()
        .any(|d| d.seat == seat && d.choices.iter().any(|a| matches!(a, Action::Dahai { .. })))
}

fn haitei(k: &Kyoku, seat: u8) -> bool {
    k.win_situation(seat).expect("turn").haitei
}

fn ended_exhaustive(k: &Kyoku) -> bool {
    k.is_done() && k.events().iter().any(|e| matches!(e, Event::Ryukyoku(_)))
}

fn last_of(k: &Kyoku, n: usize) -> Vec<String> {
    let ev = k.events();
    ev[ev.len() - n..]
        .iter()
        .map(|e| match e {
            Event::Tsumo {
                actor,
                pai,
                rinshan,
            } => {
                format!(
                    "tsumo {actor} {pai}{}",
                    if *rinshan { " rinshan" } else { "" }
                )
            }
            Event::Dahai { actor, pai, .. } => format!("dahai {actor} {pai}"),
            Event::Pon { actor, .. } => format!("pon {actor}"),
            Event::Daiminkan { actor, .. } => format!("daiminkan {actor}"),
            Event::Yokoku { actor, pai, seen } => format!("yokoku {actor} {pai} {seen}"),
            Event::Dora { .. } => "dora".into(),
            other => format!("{other:?}").chars().take(12).collect(),
        })
        .collect()
}

// 例 1〜3 の手（天鳳四麻）。どの打牌も、決めた鳴き（と河底の後の流局）のほかに何も起きない手
const S0: &str = "2m 5m 8m 2p 5p 8p 2s 5s 8s 3m C W P";
const S1: &str = "2m 5m 8m 2p 5p 8p 2s 5s 8s 3p N F 9m";
const S2_PON: &str = "2m 5m 8m 2p 5p 8p 3s 6s 9s 4m C C E";
const S3: &str = "3m 6m 9m 3p 6p 9p 3s 6s 9s 4p S F 1m";

/// 例 1：王牌の数えのある形（天鳳四麻、`dead_wall_constant`）・1 人が持つ
#[test]
fn example_1_one_holder_on_dead_wall_constant() {
    let sc = ykyoku(true, [S0, S1, S2_PON, S3], "7m 1p 7s 1s", "");
    let mut k = sc;
    // 手順 1：席 0 が打つ（残り 3：次は a・b・c）
    go(&mut k, 0, "dahai:C");
    assert_eq!(k.live_remaining(), 3);
    assert_eq!(k.yokoku(1), None);
    assert!(!has_turn(&k, 1), "席 1 は DrawOpen の前にはツモらない");
    // 手順 2：DrawOpen、席 1 が a をツモる（席 2 のポンの答えを待たない）
    draw_open(&mut k);
    assert_eq!(k.live_remaining(), 2);
    assert!(has_turn(&k, 1));
    // 手順 3：席 2 がポン（通る）→ 席 1 のツモった a は予告牌へ
    go(&mut k, 2, "pon:C,C");
    assert_eq!(k.live_remaining(), 2);
    assert_eq!(k.yokoku(1), Some(t("1p")));
    assert_eq!(
        last_of(&k, 4),
        ["dahai 0 C", "tsumo 1 1p", "pon 2", "yokoku 1 1p true"]
    );
    // 手順 4：席 2 が打つ。席 3 が b をツモって打つ
    go(&mut k, 2, "dahai:E");
    draw_open(&mut k);
    assert_eq!(k.live_remaining(), 1);
    go(&mut k, 3, "dahai:S");
    // 手順 5：席 0 が c をツモる（残り 0、次の席 1 は予告牌を持つので海底ではない）、打つ
    draw_open(&mut k);
    assert_eq!(k.live_remaining(), 0);
    assert!(!haitei(&k, 0), "次の席 1 は予告牌を持つ");
    go(&mut k, 0, "dahai:W");
    assert!(!k.is_done());
    // 手順 6：席 1 が予告牌の a をツモる（残り 0、次の席 2 は予告牌なし：海底）
    draw_open(&mut k);
    assert_eq!(k.live_remaining(), 0);
    assert_eq!(k.yokoku(1), None);
    assert_eq!(last_of(&k, 1), ["tsumo 1 1p"]);
    assert!(haitei(&k, 1));
    // 手順 7：席 1 の打牌が河底。通れば流局（次の席 2 に引く牌がない）
    go(&mut k, 1, "dahai:N");
    assert!(
        !k.is_done(),
        "河底の打牌も、次のツモ（ここでは流局）は DrawOpen の後"
    );
    draw_open(&mut k);
    assert!(ended_exhaustive(&k));
}

/// 例 2：同じ形・槓が入る
#[test]
fn example_2_daiminkan_on_dead_wall_constant() {
    let s2 = "2m 5m 8m 2p 5p 8p 3s 6s 9s C C C E";
    let mut k = ykyoku(true, [S0, S1, s2, S3], "7m 1p 7s 1s", "4s");
    // 手順 1：席 0 が打つ（残り 3）
    go(&mut k, 0, "dahai:C");
    assert_eq!(k.live_remaining(), 3);
    // 手順 2：席 2 が大明槓（いったん受け付け → 通る。席 1 はまだツモっていない）→ 山の次の a が席 1 の予告牌
    // 手順 3：席 2 が嶺上を引く（`pile` の末尾、ハイテイが 1 枚手前へ）
    go(&mut k, 2, "daiminkan");
    assert_eq!(k.yokoku(1), Some(t("1p")));
    assert_eq!(k.live_remaining(), 1);
    let ev = last_of(&k, 3);
    assert_eq!(ev[0], "daiminkan 2");
    assert_eq!(ev[1], "yokoku 1 1p false", "鳴きの行の直後");
    assert_eq!(ev[2], "tsumo 2 4s rinshan");
    // 手順 4：席 2 が打つ。席 3 が b をツモる（残り 0、次の席 0 は予告牌なし：海底）
    go(&mut k, 2, "dahai:E");
    draw_open(&mut k);
    assert_eq!(k.live_remaining(), 0);
    assert!(haitei(&k, 3));
    // 手順 5：席 3 の打牌が河底。通れば流局。席 1 の予告牌 a は使わない
    go(&mut k, 3, "dahai:S");
    draw_open(&mut k);
    assert!(ended_exhaustive(&k));
    assert_eq!(
        k.yokoku(1),
        Some(t("1p")),
        "残った予告牌は捨てる（使わない）"
    );
}

/// 例 3：同じ形・2 人が持つ
#[test]
fn example_3_two_holders_on_dead_wall_constant() {
    let s0 = "2m 5m 8m 2p 5p 8p 2s 5s 8s C W E E";
    let mut k = ykyoku(true, [s0, S1, S2_PON, S3], "7m 1p 7s 1s 4s 6m", "");
    // 手順 1：席 0 が打つ（残り 5：a〜e）
    go(&mut k, 0, "dahai:C");
    assert_eq!(k.live_remaining(), 5);
    // 手順 2：席 1 が a をツモる。席 2 がポン（通る）
    draw_open(&mut k);
    go(&mut k, 2, "pon:C,C");
    assert_eq!(k.live_remaining(), 4);
    assert_eq!(k.yokoku(1), Some(t("1p")));
    // 手順 3：席 2 が打つ。DrawOpen、席 3 が b をツモる。席 0 がポン（通る）
    go(&mut k, 2, "dahai:E");
    draw_open(&mut k);
    assert!(
        has_turn(&k, 3),
        "席 0 のポンの答えを待たずに、席 3 がツモる"
    );
    go(&mut k, 0, "pon:E,E");
    assert_eq!(k.live_remaining(), 3);
    assert_eq!((k.yokoku(1), k.yokoku(3)), (Some(t("1p")), Some(t("7s"))));
    // 手順 4：席 0 が打つ。席 1 は予告牌の a をツモって打つ
    go(&mut k, 0, "dahai:W");
    draw_open(&mut k);
    assert_eq!(last_of(&k, 1), ["tsumo 1 1p"]);
    assert_eq!(k.live_remaining(), 3);
    go(&mut k, 1, "dahai:N");
    assert_eq!((k.yokoku(1), k.yokoku(3)), (None, Some(t("7s"))));
    // 手順 5：席 2 が c をツモって打つ。席 3 は予告牌の b をツモって打つ
    draw_open(&mut k);
    assert_eq!(last_of(&k, 1), ["tsumo 2 1s"]);
    go(&mut k, 2, "tsumogiri");
    draw_open(&mut k);
    assert_eq!(last_of(&k, 1), ["tsumo 3 7s"]);
    go(&mut k, 3, "tsumogiri");
    assert_eq!(k.live_remaining(), 2);
    assert_eq!((k.yokoku(1), k.yokoku(3)), (None, None));
    // 手順 6：席 0 が d、席 1 が e をツモる（残り 0、次の席 2 は予告牌なし：海底）
    draw_open(&mut k);
    assert_eq!(last_of(&k, 1), ["tsumo 0 4s"]);
    go(&mut k, 0, "tsumogiri");
    draw_open(&mut k);
    assert_eq!(last_of(&k, 1), ["tsumo 1 6m"]);
    assert_eq!(k.live_remaining(), 0);
    assert!(haitei(&k, 1));
}

// 例 4 の手（天鳳三麻を `fixed_rinshan` にした卓。設計の例はフィーバー三麻で、山の形の決まりは同じ）
const F0: &str = "1p 4p 7p 2s 5s 8s 1m 9m C W P 3p 6p";
const F1: &str = "2p 5p 8p 3s 6s 9s 1m 9m F S 2p 4s 7s";
const F2: &str = "1p 4p 7p 2s 5s 8s 3p 6p C C C E 9p";

fn fixed_sanma(speed: bool) -> Rules {
    let s = if speed { SPEED } else { "" };
    presets::with(
        &presets::tenhou_sanma(),
        &format!(
            "{s}[wall]\nlayout = 'fixed_rinshan'\nrinshan_tiles = 8\nrinshan_max = 8\nkan_dora_column_drawn = 'no_kan'\n"
        ),
    )
}

/// 通常のツモ（親の最初のツモを先頭に）を `pile` にした `fixed_rinshan` の局（牌の数は見ない：エンジンの順の確かめ）
fn fixed_kyoku(rules: Rules, pile: &str) -> Kyoku {
    let hands: Vec<Vec<Tile>> = [F0, F1, F2].iter().map(|h| tiles(h)).collect();
    let mut wall = Wall::new(hands, tiles(pile), tiles("W W W W W"), tiles("S S S S S"));
    wall.rinshan = tiles("3s 4p 6s 7p 8p 2s 3p 5s");
    let n = usize::from(rules.table.num_players);
    let setup = KyokuSetup::new(0, 0, 0, 0, 0, vec![rules.points.starting; n], wall);
    Kyoku::new(Arc::new(rules), setup)
}

/// 例 4：取り切りの形（`fixed_rinshan`）・槓とカンドラの列
#[test]
fn example_4_daiminkan_and_the_kan_dora_column_on_fixed_rinshan() {
    let mut k = fixed_kyoku(fixed_sanma(true), "9s 5p 7s 1s");
    // 手順 1：席 0 が打つ（残り 3：a・b・c）
    go(&mut k, 0, "dahai:C");
    assert_eq!(k.live_remaining(), 3);
    // 手順 2：席 1 が a をツモる。席 2 が大明槓（通る）→ 席 1 の a は予告牌へ
    draw_open(&mut k);
    assert!(has_turn(&k, 1));
    go(&mut k, 2, "daiminkan");
    assert_eq!(k.yokoku(1), Some(t("5p")));
    // 手順 3：カンドラの列（`pile` の末尾の b・c）が山から外れる
    // 手順 4：席 2 が嶺上を引く（別の列。山の残りは動かない）、打つ
    assert_eq!(k.live_remaining(), 0);
    assert_eq!(last_of(&k, 1)[0], "tsumo 2 3s rinshan");
    go(&mut k, 2, "dahai:E");
    // 手順 5：次の席 0 は予告牌なし → 席 2 の打牌が河底。通れば流局。予告牌 a は使わない
    draw_open(&mut k);
    assert!(ended_exhaustive(&k));
    assert_eq!(k.yokoku(1), Some(t("5p")));
}

/// 例 4 の変え方 1：手順 2 が大明槓でなくポンなら、席 1 の予告牌の後に c が残り、c のツモが海底
#[test]
fn example_4_with_a_pon_instead() {
    let mut k = fixed_kyoku(fixed_sanma(true), "9s 5p 7s 1s");
    go(&mut k, 0, "dahai:C");
    draw_open(&mut k);
    go(&mut k, 2, "pon:C,C");
    assert_eq!((k.live_remaining(), k.yokoku(1)), (2, Some(t("5p"))));
    // 席 2 が打つ → 席 0 が b をツモる → 席 0 が打つ
    go(&mut k, 2, "dahai:E");
    draw_open(&mut k);
    assert_eq!(last_of(&k, 1), ["tsumo 0 7s"]);
    go(&mut k, 0, "tsumogiri");
    // 席 1 が予告牌 a をツモる（残り 1、次の席 2 は予告牌なし、まだ c がある）
    draw_open(&mut k);
    assert_eq!(last_of(&k, 1), ["tsumo 1 5p"]);
    assert_eq!(k.live_remaining(), 1);
    assert!(!haitei(&k, 1));
    go(&mut k, 1, "tsumogiri");
    // 席 2 が c をツモる（海底）
    draw_open(&mut k);
    assert_eq!(last_of(&k, 1), ["tsumo 2 1s"]);
    assert!(haitei(&k, 2));
}

/// 例 4 の変え方 2（Q-速-4 の 2 の答え a）：大明槓の選択肢は、予告牌を取り置いた後の山の残りで見る。残り 2 で席 1 の次の牌を
/// 取り置くと残り 1 になり、カンドラの列（2 枚）が取れない（`no_kan`）ので、大明槓は選択肢にない。モードを切った卓では、同じ山で選べる
#[test]
fn example_4_daiminkan_is_judged_after_the_reservation() {
    let k = fixed_kyoku(fixed_sanma(true), "9s 5p 7s");
    let mut k = k;
    go(&mut k, 0, "dahai:C");
    assert_eq!(k.live_remaining(), 2);
    let (_, c) = find(&k, 2);
    let names: Vec<String> = c.iter().map(|a| a.to_string()).collect();
    assert!(names.contains(&"pon:C,C".to_string()), "{names:?}");
    assert!(!names.contains(&"daiminkan".to_string()), "{names:?}");
    // モードを切った同じ山
    let mut off = fixed_kyoku(fixed_sanma(false), "9s 5p 7s");
    act(&mut off, 0, "dahai:C");
    assert!(choices(&off, 2).contains(&"daiminkan".to_string()));
}

/// 直す前の形（モードなし）で同じ答えを渡すと、予告牌ができず、ツモの順も違う（例 2 と比べる）
#[test]
fn the_same_table_without_the_mode_makes_no_yokoku() {
    let s2 = "2m 5m 8m 2p 5p 8p 3s 6s 9s C C C E";
    let mut k = ykyoku(false, [S0, S1, s2, S3], "7m 1p 7s 1s", "4s");
    act(&mut k, 0, "dahai:C");
    act(&mut k, 2, "daiminkan");
    assert_eq!(k.yokoku(1), None);
    assert_eq!(
        k.live_remaining(),
        2,
        "山の次の牌は取り置かれない（例 2 では 1）"
    );
    act(&mut k, 2, "dahai:E");
    // 席 3 が a をツモる（例 2 では席 1 の予告牌の a、席 3 は b）
    assert_eq!(last_of(&k, 1), ["tsumo 3 1p"]);
    // モードを切った卓では submit を断る
    assert_eq!(
        k.submit(Submit::DrawOpen { window: 0 }),
        Err(Rejected::NotSpeed)
    );
}

// ------------------------------------------------------------ 窓の決まり（設計 §2.3・§9 の 6）

/// 席 3 が C 単騎で待つ（ロンできる）卓：席 0 の C の打牌に、席 3 のロンと席 2 のポン
const R3: &str = "1m 2m 3m 4p 5p 6p 7s 8s 9s E E E C";
const R2: &str = "2m 5m 8m 2p 5p 8p 3s 6s 9s 4m C C S";

fn ron_table() -> Kyoku {
    ykyoku(true, [S0, S1, R2, R3], "7m 1p 7s 1s 4s 6m", "")
}

/// 例 1 の順：Y が打って窓が閉じた後の、Z のロンの申し出は `Late`。Z は見逃しの振聴（立直していないので同巡内）
#[test]
fn a_late_ron_is_rejected_and_is_a_missed_win() {
    let mut k = ron_table();
    go(&mut k, 0, "dahai:C");
    let (w, _) = find(&k, 3);
    draw_open(&mut k);
    assert!(has_turn(&k, 1));
    // 席 2 はポンを見送る。席 3 はまだ決めていない
    go(&mut k, 2, "pass");
    go(&mut k, 1, "tsumogiri");
    assert_eq!(
        k.submit(Submit::Act {
            seat: 3,
            window: w,
            action: Action::Ron,
        }),
        Err(Rejected::Late)
    );
    assert!(k.furiten_flags(3)[1], "同巡内の振聴");
    assert!(!k.furiten_flags(3)[2]);
}

/// ポンをいったん受け付けた後に、ロンできる人のロンが来れば、ポンは取り消し（例 3 の順）。その間、Y の手番は待たせる（Q-速-8 の答え a）
#[test]
fn a_ron_after_a_held_pon_wins_and_the_next_turn_waits() {
    let mut k = ron_table();
    go(&mut k, 0, "dahai:C");
    draw_open(&mut k);
    assert!(has_turn(&k, 1));
    go(&mut k, 2, "pon:C,C");
    // ロンできる席 3 が決めていないので、ポンはいったん受け付け。Y（席 1）の手番は待たせる
    assert!(k.turn_held());
    assert!(!has_turn(&k, 1));
    assert!(k.events().iter().all(|e| !matches!(e, Event::Pon { .. })));
    go(&mut k, 3, "ron");
    assert!(k.is_done());
    assert!(k.events().iter().any(|e| matches!(e, Event::Hora(_))));
    assert!(k.events().iter().all(|e| !matches!(e, Event::Pon { .. })));
}

/// 例 4 の順：ポンをいったん受け付けた間は DrawOpen でも Y はツモらない。ロンできる人が見送ればポンが通り、Y の次の牌は予告牌へ（Y は見ていない）
#[test]
fn a_held_pon_stops_the_draw_and_passes_when_the_ron_is_passed() {
    let mut k = ron_table();
    go(&mut k, 0, "dahai:C");
    go(&mut k, 2, "pon:C,C");
    draw_open(&mut k);
    assert!(
        !has_turn(&k, 1),
        "鳴きがいったん受け付けられている間はツモらない"
    );
    let live = k.live_remaining();
    go(&mut k, 3, "pass");
    assert!(k.events().iter().any(|e| matches!(e, Event::Pon { .. })));
    assert_eq!(k.yokoku(1), Some(t("1p")));
    assert_eq!(k.live_remaining(), live - 1);
    assert!(k.events().iter().any(|e| matches!(
        e,
        Event::Yokoku {
            actor: 1,
            seen: false,
            ..
        }
    )));
    assert!(k.furiten_flags(3)[1], "ロンを見送った席 3 は同巡内の振聴");
}

/// Y の打牌がポンより先に届けば、ポンは `Late`（窓が閉じた）
#[test]
fn a_pon_after_the_next_discard_is_late() {
    let mut k = ron_table();
    go(&mut k, 0, "dahai:C");
    let (w, c) = find(&k, 2);
    let pon = *c
        .iter()
        .find(|a| matches!(a, Action::Pon(..)))
        .expect("pon");
    draw_open(&mut k);
    go(&mut k, 1, "tsumogiri");
    assert_eq!(
        k.submit(Submit::Act {
            seat: 2,
            window: w,
            action: pon,
        }),
        Err(Rejected::Late)
    );
    assert!(
        k.furiten_flags(3)[1],
        "答えなかった席 3（ロンできた）は見逃し"
    );
}

/// 同じ窓への 2 つ目の申し出と、選択肢にない行動は `NotAChoice`
#[test]
fn a_second_answer_and_a_non_choice_are_rejected() {
    let mut k = ron_table();
    go(&mut k, 0, "dahai:C");
    go(&mut k, 2, "pass");
    assert_eq!(sub_raw(&mut k, 2, Action::Pass), Err(Rejected::NotAChoice));
    let (w, _) = find(&k, 3);
    assert_eq!(
        k.submit(Submit::Act {
            seat: 3,
            window: w,
            action: Action::Tsumo,
        }),
        Err(Rejected::NotAChoice)
    );
    // 持ち時間切れは見送り。全員が決めても、窓が閉じるのは DrawOpen の後（見逃しの振聴は閉じた時に当てる）
    k.submit(Submit::Timeout { seat: 3, window: w })
        .expect("timeout");
    assert!(!k.furiten_flags(3)[1]);
    draw_open(&mut k);
    assert!(k.furiten_flags(3)[1]);
    assert!(has_turn(&k, 1));
}

fn sub_raw(k: &mut Kyoku, seat: u8, action: Action) -> Result<(), Rejected> {
    let w = k.draw_open_window().expect("window");
    k.submit(Submit::Act {
        seat,
        window: w,
        action,
    })
}

/// 今と同じ順の打牌（立直の宣言牌）：全員が決めるまで、DrawOpen でも Y はツモらない
#[test]
fn a_riichi_declaration_is_resolved_before_the_next_draw() {
    // 席 0 は 1 向聴でなく聴牌（7m 8m 9m ... で立直できる）
    let s0 = "1m 2m 3m 4p 5p 6p 7s 8s 9s 2p 3p W W";
    let mut k = ykyoku(true, [s0, S1, R2, R3], "C 1p 7s 1s 4s 6m", "");
    // 席 0 は C を切って立直（席 3 はロンできる、席 2 はポンできない：フィーバーでない立直の宣言牌は鳴ける）
    go(&mut k, 0, "reach:C:tsumogiri");
    draw_open(&mut k);
    assert!(!has_turn(&k, 1), "立直の宣言牌は今と同じ順");
    while k.speed_decisions().iter().any(|d| d.seat != 1) {
        let d = k
            .speed_decisions()
            .into_iter()
            .find(|d| d.seat != 1)
            .expect("d");
        k.submit(Submit::Timeout {
            seat: d.seat,
            window: d.window,
        })
        .expect("timeout");
    }
    assert!(has_turn(&k, 1));
    assert!(
        k.events()
            .iter()
            .any(|e| matches!(e, Event::ReachAccepted { .. })),
        "宣言牌が通ってから席 1 がツモる"
    );
}

/// 手番・加槓などの窓でない判断ポイントは、全員の答えがそろってから進む。古い窓の番号は `Late`
#[test]
fn turn_decisions_use_the_window_number() {
    let mut k = ron_table();
    let (w, _) = find(&k, 0);
    go(&mut k, 0, "dahai:C");
    assert_eq!(
        k.submit(Submit::Act {
            seat: 0,
            window: w,
            action: Action::Tsumo,
        }),
        Err(Rejected::Late)
    );
    // 窓が開いている間は step を断る（submit で進める）
    assert!(k.step(&[(2, Action::Pass), (3, Action::Pass)]).is_err());
    let _ = auto;
}

// ------------------------------------------------------------ ルールのキー（設計 §1）

#[test]
fn speed_keys_default_off_and_validate_the_delay() {
    for r in [
        presets::tenhou_sanma(),
        presets::mjsoul_sanma(),
        presets::tenhou_yonma(),
        presets::fever_sanma(),
    ] {
        assert!(!r.speed.enabled);
        assert_eq!(r.speed.draw_delay_ms, 200);
    }
    let r = presets::with(
        &presets::tenhou_sanma(),
        "[speed]\nenabled = true\ndraw_delay_ms = 0\n",
    );
    assert!(r.speed.enabled);
    assert!(r.validate().is_ok());
    for bad in [5010u32, 15, 5001] {
        let mut r = presets::tenhou_sanma();
        r.speed.draw_delay_ms = bad;
        match r.validate() {
            Err(RulesError::Invalid(v)) => assert!(
                v.iter().any(|x| x.keys.contains(&"speed.draw_delay_ms")),
                "{bad}: {v:?}"
            ),
            other => panic!("{bad}: {other:?}"),
        }
    }
    let mut r = presets::tenhou_sanma();
    r.speed.draw_delay_ms = 5000;
    assert!(r.validate().is_ok());
}
