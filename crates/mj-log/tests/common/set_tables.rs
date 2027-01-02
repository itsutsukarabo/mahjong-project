//! 乱数の牌の設定の卓の作り方（set_table_fuzz.rs と speed_table_fuzz.rs で使う。`#[path]` で読み込む）

use mj_core::rules::{
    GameLength, KitaMode, NewAlice, Rules, TileColor, TileSetRow, presets, tile_set_rows_of,
};
use mj_core::tile::{Tile, TileKind};
use rand_chacha::ChaCha8Rng;
use rand_core::{RngCore, SeedableRng};

pub fn below(rng: &mut ChaCha8Rng, n: u32) -> u32 {
    rng.next_u32() % n
}

pub fn chance(rng: &mut ChaCha8Rng, percent: u32) -> bool {
    below(rng, 100) < percent
}

fn kind_name(i: usize) -> String {
    TileKind::new(i as u8).expect("kind").to_string()
}

/// 乱数の卓（validate を通るかは見ない）
pub fn random_table(seed: u64) -> Rules {
    let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0x5e7_f022);
    let base = match below(&mut rng, 4) {
        0 => presets::tenhou_sanma(),
        1 => presets::mjsoul_sanma(),
        2 => presets::tenhou_yonma(),
        _ => presets::test_yonma(),
    };
    let mut r = tile_set_rows_of(&base).rules;
    let sanma = r.table.num_players == 3;
    r.table.length = match below(&mut rng, 20) {
        0 => GameLength::Hanchan,
        1 | 2 => GameLength::Tonpuu,
        _ => GameLength::Single,
    };
    // 種類ごとの黒の枚数（今の行から）
    let mut plain = [0u8; 34];
    for row in &r.tiles.set {
        if row.color == TileColor::Plain {
            plain[row.kind().expect("kind").index()] = row.count;
        }
    }
    let mut colored: Vec<TileSetRow> = r
        .tiles
        .set
        .iter()
        .filter(|x| x.color != TileColor::Plain)
        .cloned()
        .collect();
    // 三麻：萬子の 2m〜8m を入れる（Q-フィーバー-27 の答え b）
    if sanma && chance(&mut rng, 40) {
        for c in plain.iter_mut().take(8).skip(1) {
            *c = 1 + below(&mut rng, 4) as u8;
        }
    }
    // 黒の枚数を少し動かす（0 枚の種類・5〜8 枚の種類も）
    for c in plain.iter_mut() {
        if *c > 0 && chance(&mut rng, 15) {
            *c = below(&mut rng, 9) as u8;
        }
    }
    // 色の牌
    let colors = [
        TileColor::Red,
        TileColor::Silver,
        TileColor::Gold,
        TileColor::Rainbow,
        TileColor::Pocchi,
        TileColor::Fi,
        TileColor::Ba,
    ];
    for _ in 0..below(&mut rng, 13) {
        let k = below(&mut rng, 34) as usize;
        let color = colors[below(&mut rng, colors.len() as u32) as usize];
        let kind = TileKind::new(k as u8).expect("kind");
        if Tile::colored(kind, color.variant()).is_none()
            || colored
                .iter()
                .any(|x| x.tile == kind_name(k) && x.color == color)
        {
            continue;
        }
        let count = 1 + below(&mut rng, 3) as u8;
        // 黒から回す（なければ足す）
        plain[k] = plain[k].saturating_sub(count);
        let mut effects = Vec::new();
        for (id, max) in [(1u16, 3u32), (2, 3), (3, 3), (6, 0), (7, 0), (8, 0)] {
            if chance(&mut rng, 25) {
                effects.push((
                    id,
                    if max == 0 {
                        0
                    } else {
                        1 + below(&mut rng, max)
                    },
                ));
            }
        }
        if chance(&mut rng, 25) {
            let id = if chance(&mut rng, 50) { 4 } else { 5 };
            effects.push((id, below(&mut rng, 3)));
        }
        effects.sort();
        colored.push(TileSetRow {
            tile: kind_name(k),
            color,
            count,
            effects,
        });
    }
    let mut set: Vec<TileSetRow> = (0..34)
        .filter(|&k| plain[k] > 0)
        .map(|k| TileSetRow {
            tile: kind_name(k),
            color: TileColor::Plain,
            count: plain[k],
            effects: Vec::new(),
        })
        .collect();
    set.extend(colored);
    // 黒の北に抜きの効果を付ける（北抜きの卓）
    if chance(&mut rng, 20)
        && let Some(n) = set
            .iter_mut()
            .find(|x| x.tile == "N" && x.color == TileColor::Plain)
        && !n.effects.iter().any(|e| e.0 == 4 || e.0 == 5)
    {
        n.effects.push((4, 1));
    }
    let nuki = set
        .iter()
        .any(|x| x.effects.iter().any(|e| e.0 == 4 || e.0 == 5));
    r.kita.mode = if nuki {
        KitaMode::Nukidora
    } else {
        KitaMode::None
    };
    r.tiles.set = set;
    // 新しいアリス
    if chance(&mut rng, 40) {
        let pick = |rng: &mut ChaCha8Rng| match below(rng, 3) {
            0 => NewAlice::None,
            1 => NewAlice::Tulip,
            _ => NewAlice::Alice,
        };
        r.alice.on_riichi = pick(&mut rng);
        r.alice.on_closed = pick(&mut rng);
        r.alice.on_open = pick(&mut rng);
        r.alice.hit_chips = 1 + below(&mut rng, 3) as u8;
    }
    r.chips.enabled = chance(&mut rng, 70);
    r
}

pub fn to_toml(r: &Rules) -> String {
    toml::to_string(r).unwrap_or_else(|e| format!("(toml: {e}) {r:?}"))
}
