//! 「広い卓」（フィーバーなど、赤 7・虹 7・白ポッチか、北以外の抜きドラがあるルール）の番号（段 F1-5b の区切り 1、FEVER_RULES_PLAN §20.2・§21）。
//!
//! - 牌の番号は今の 37 の後ろに 7（37〜43）、行動の番号は今の 325 の後ろに 45（325〜369）。表は ACTION_SPACE §7
//! - 今の番号と関数（[`crate::tile_index`]・[`crate::action_to_id`]・[`crate::legal_mask`]・[`NUM_ACTIONS`]）は変えない：
//!   今の観測・モデル・書き出しが使う（OBS_V2_PLAN §13 の 1・2）。広い卓の番号は、このファイルの別の関数で読む
//! - 325〜369 の対応は `fixtures/features/action_ids_wide.txt` に固定し、テストで確かめる（D-038）

use crate::{
    ActionId, NUM_ACTIONS, NUM_TILES, action_to_id, id_to_action, tile_index, tile_of_index,
};
use mj_core::action::Action;
use mj_core::rules::{KitaMode, Rules};
use mj_core::tile::{Tile, TileKind, Variant};
use mj_core::wall::tile_multiset;
use std::collections::HashMap;
use std::sync::OnceLock;

/// 足した牌の数
pub const NUM_NEW_TILES: usize = 7;
/// 広い卓の牌の番号の数
pub const NUM_TILES_WIDE: usize = NUM_TILES + NUM_NEW_TILES;
/// 広い卓の行動の数（方策の出力・合法手マスクの幅）
pub const NUM_ACTIONS_WIDE: usize = NUM_ACTIONS + 45;

const NORTH: usize = 30;

/// 足した牌（番号 37〜43 の順）：`7mr`・`7mn`・`7pr`・`7pn`・`7sr`・`7sn`・`Pp`
pub fn new_tiles() -> [Tile; NUM_NEW_TILES] {
    [
        (6, Variant::Red),
        (6, Variant::Rainbow),
        (15, Variant::Red),
        (15, Variant::Rainbow),
        (24, Variant::Red),
        (24, Variant::Rainbow),
        (31, Variant::Pocchi),
    ]
    .map(|(k, v)| Tile::with_variant(kind(k), v).expect("variant of the kind"))
}

fn kind(k: u8) -> TileKind {
    TileKind::new(k).expect("kind")
}

/// 足した 45 個の行動（番号 325〜369 の順）。種類の順は今の表と同じ、牌は [`new_tiles`] の順
fn build() -> Vec<Action> {
    let tiles = new_tiles();
    let mut v: Vec<Action> = tiles.iter().map(|&t| Action::Kakan(t)).collect();
    // ポン（手から出す 2 枚）：赤 7 が 2 枚・赤 7 と虹 7 を色ごとに、最後に白ポッチと白
    for s in tiles[..6].chunks(2) {
        v.push(Action::Pon(s[0], s[0]));
        v.push(Action::Pon(s[0], s[1]));
    }
    v.push(Action::Pon(tiles[6], Tile::plain(kind(31))));
    for tile in tiles {
        v.extend([false, true].map(|tsumogiri| Action::Reach { tile, tsumogiri }));
    }
    for tile in tiles {
        v.extend([false, true].map(|tsumogiri| Action::Dahai { tile, tsumogiri }));
    }
    // 北以外の抜きドラ：1m・フィ萬・バ萬
    v.extend([0, 2, 4].map(|k| Action::KitaTile(kind(k))));
    assert_eq!(v.len(), NUM_ACTIONS_WIDE - NUM_ACTIONS);
    v
}

struct Table {
    by_id: Vec<Action>,
    by_action: HashMap<Action, u16>,
}

fn table() -> &'static Table {
    static T: OnceLock<Table> = OnceLock::new();
    T.get_or_init(|| {
        let by_id = build();
        let by_action: HashMap<_, _> = (NUM_ACTIONS as u16..)
            .zip(&by_id)
            .map(|(i, a)| (*a, i))
            .collect();
        assert_eq!(by_action.len(), by_id.len(), "actions are distinct");
        Table { by_id, by_action }
    })
}

/// 広い卓か。幅も値も、この 1 つの関数で分ける（プリセットの名前では分けない）
pub fn is_wide(rules: &Rules) -> bool {
    let nuki = rules.kita.mode == KitaMode::Nukidora
        && rules.kita.tiles.iter().any(|t| t.kind().index() != NORTH);
    nuki || tile_multiset(&rules.tiles)
        .iter()
        .any(|t| new_tiles().contains(t))
}

/// この卓の行動の数（325 か 370）
pub fn num_actions(rules: &Rules) -> usize {
    if is_wide(rules) {
        NUM_ACTIONS_WIDE
    } else {
        NUM_ACTIONS
    }
}

/// この卓の牌の番号の数（37 か 44）
pub fn num_tiles(rules: &Rules) -> usize {
    if is_wide(rules) {
        NUM_TILES_WIDE
    } else {
        NUM_TILES
    }
}

/// 牌 → 広い卓の牌の番号。足した牌は 37〜43、ほかは [`tile_index`] と同じ（フィ萬・バ萬は 3m・ふつうの 5m の番号）
pub fn wide_tile_index(t: Tile) -> usize {
    new_tile_slot(t).map_or_else(|| tile_index(t), |i| NUM_TILES + i)
}

/// 足した牌なら [`new_tiles`] の何番目か（0〜6）。観測が牌ごとに何度も呼ぶので、一覧を作らずに決める
pub fn new_tile_slot(t: Tile) -> Option<usize> {
    let rainbow = match t.variant() {
        Variant::Pocchi => return Some(6),
        Variant::Red => 0,
        Variant::Rainbow => 1,
        _ => return None,
    };
    match t.kind().index() {
        6 => Some(rainbow),
        15 => Some(2 + rainbow),
        24 => Some(4 + rainbow),
        _ => None,
    }
}

/// 広い卓の牌の番号 → 牌（2・5 は 3m・ふつうの 5m）
pub fn wide_tile_of_index(i: usize) -> Tile {
    if i < NUM_TILES {
        tile_of_index(i)
    } else {
        new_tiles()[i - NUM_TILES]
    }
}

/// 行動 → 広い卓の番号（0〜369）。表にない行動なら `None`
pub fn wide_action_to_id(a: &Action) -> Option<ActionId> {
    action_to_id(a).or_else(|| table().by_action.get(a).map(|&i| ActionId(i)))
}

/// 広い卓の番号 → 行動
pub fn wide_id_to_action(id: ActionId) -> Action {
    match usize::from(id.0).checked_sub(NUM_ACTIONS) {
        Some(i) => table().by_id[i],
        None => id_to_action(id),
    }
}

/// 選択肢 → 広い卓の合法手マスク（370 次元）。今の幅 325 は [`crate::legal_mask`]
pub fn wide_legal_mask(choices: &[Action]) -> Vec<bool> {
    let mut m = vec![false; NUM_ACTIONS_WIDE];
    for a in choices {
        let id = wide_action_to_id(a).unwrap_or_else(|| panic!("{a} is not in the action table"));
        m[usize::from(id.0)] = true;
    }
    m
}

/// このルールで選択肢に出うるのに、番号のない行動（空なら学習の環境で使える）。
/// 例：赤 7 がふつうの 7 と混ざる（`pon:7pr,7p`）、虹 7 が 2 枚以上、赤 7 のあるチー、フィ萬を切れる。
/// 断るのは mj-py だけ：画面の対局は番号を使わず、全部のルールで遊べる（FEVER_RULES_PLAN §21.1）
/// 数えない例外（2026-12-25）：`kita.discardable = false` でも、鳴いた後に抜けず、ほかに切れる牌がなければエンジンは抜きドラの牌の手出しを許す
/// （mj-core の `nuki_discard_filter`）。フィーバーではフィ萬・バ萬の手出しがそれで、番号がない（runs/fever1 の 2026-12-24 22:40 の panic）。
/// 学習の環境（mj-py の `env::drop_idless`）が判断の選択肢から外して数える。ここでは数えない（このルールを断らないため）
pub fn actions_without_id(rules: &Rules) -> Vec<Action> {
    let all = tile_multiset(&rules.tiles);
    let nukidora = rules.kita.mode == KitaMode::Nukidora;
    let mut out: Vec<Action> = Vec::new();
    let mut held: Vec<Tile> = Vec::new();
    for &t in &all {
        // 抜きドラの牌は、切れないルールなら抜くだけ（打牌・立直・鳴きに出ない）
        if nukidora && rules.kita.is_nuki_tile(t.kind()) && !rules.kita.discardable {
            continue;
        }
        out.push(Action::Kakan(t));
        for tsumogiri in [false, true] {
            out.push(Action::Reach { tile: t, tsumogiri });
            out.push(Action::Dahai { tile: t, tsumogiri });
        }
        held.push(t);
    }
    held.sort();
    for (i, &a) in held.iter().enumerate() {
        for &b in &held[i + 1..] {
            let d = b.kind().index() - a.kind().index();
            // ポン：鳴く 3 枚目があること
            if d == 0 && all.iter().filter(|t| t.kind() == a.kind()).count() >= 3 {
                out.push(Action::Pon(a, b));
            }
            // チー：同じ色の、並びか 1 つ飛び（鳴く牌は 1 色の中なら必ずある）
            if rules.calls.chi
                && (1..=2).contains(&d)
                && a.kind().suit().is_some()
                && a.kind().suit() == b.kind().suit()
            {
                out.push(Action::Chi(a, b));
            }
        }
    }
    if nukidora {
        out.extend(rules.kita.tiles.iter().map(|t| Action::nuki(t.kind())));
    }
    let mut seen = std::collections::HashSet::new();
    out.retain(|a| wide_action_to_id(a).is_none() && seen.insert(*a));
    out
}
