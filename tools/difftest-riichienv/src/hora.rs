//! 和了・点数の層：三麻の和了形を組み、状況役・ドラ・抜きドラ・本場を付けて、
//! mj-core（`yaku::evaluate`・`score::hora_deltas`）と RiichiEnv（`HandEvaluator3P.calc`）の
//! 役・翻・符・役満・支払いを比べる。

use crate::hand::{Gen, tile_str};
use mj_core::rules::Rules;
use mj_core::score::{PayCtx, hora_deltas};
use mj_core::tile::{KindCounts, NUM_KINDS, TileKind};
use mj_core::yaku::{self, OpenKind, OpenSet, RiichiKind, WinInput, Yaku};
use serde::Serialize;
use serde_json::{Value, json};

const NORTH: usize = 30;

/// こちらの役の id → RiichiEnv の `Yaku.name_en`
pub fn yaku_name(y: Yaku) -> &'static str {
    use Yaku::*;
    match y {
        Riichi => "Riichi",
        DoubleRiichi => "Double Riichi",
        Ippatsu => "Ippatsu",
        MenzenTsumo => "Menzen Tsumo",
        Pinfu => "Pinfu",
        Tanyao => "Tanyao",
        Iipeikou => "Iipeiko",
        YakuhaiHaku => "Yakuhai (haku)",
        YakuhaiHatsu => "Yakuhai (hatsu)",
        YakuhaiChun => "Yakuhai (chun)",
        YakuhaiBakaze => "Yakuhai (round wind)",
        YakuhaiJikaze => "Yakuhai (seat wind)",
        YakuhaiNorth => "Yakuhai (north)",
        Haitei => "Haitei Raoyue",
        Houtei => "Houtei Raoyui",
        Rinshan => "Rinshan Kaihou",
        Chankan => "Chankan",
        Chiitoitsu => "Chiitoitsu",
        Chanta => "Chantai",
        Ittsu => "Ittsu",
        Sanshoku => "Sanshoku Doujun",
        SanshokuDoukou => "Sanshoku Doukou",
        Toitoi => "Toitoi",
        Sanankou => "San Ankou",
        Sankantsu => "San Kantsu",
        Shousangen => "Shou Sangen",
        Honroutou => "Honroutou",
        Honitsu => "Honitsu",
        Junchan => "Junchan",
        Ryanpeikou => "Ryanpeikou",
        Chinitsu => "Chinitsu",
        Tenhou => "Tenhou",
        Chiihou => "Chiihou",
        Kokushi => "Kokushi Musou",
        Kokushi13 => "Kokushi Musou 13-men",
        Suuankou => "Su Ankou",
        SuuankouTanki => "Su Ankou Tanki",
        Daisangen => "Dai Sangen",
        Shousuushii => "Sho Suusi",
        Daisuushii => "Dai Suusi",
        Tsuuiisou => "Tsuu iisou",
        Ryuuiisou => "Ryuu iisou",
        Chinroutou => "Chinroutou",
        Chuuren => "Chuuren Poutou",
        JunseiChuuren => "Junsei Chuuren Poutou",
        Suukantsu => "Su Kantsu",
        Dora => "Dora",
        Aka => "Aka Dora",
        Ura => "Ura Dora",
        Kita => "Nuki Dora",
        // フィーバーのルールだけの役（段 F1-2）。差分テストは天鳳三麻・雀魂三麻だけなので出ない
        ChiitoiQuads | RedSeven | RainbowSeven | ChiitoiThreeQuads | SevensDoukou | Daisharin
        | ManzuHonitsu | RiichiOnly => "(fever only)",
        // 牌の設定の卓（段 2 の T4）だけの役。RiichiEnv との比べには出ない
        TileDora => "(tile set only)",
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct HoraCase {
    pub form: &'static str,
    /// 手の中の牌（和了牌を含む）
    #[serde(skip)]
    pub hand: KindCounts,
    #[serde(skip)]
    pub red: [bool; NUM_KINDS],
    #[serde(skip)]
    pub sets: Vec<OpenSet>,
    /// 副露の中の赤（5p・5s を4枚使っていて、手の中にないとき）
    #[serde(skip)]
    pub meld_red: [bool; NUM_KINDS],
    pub win: usize,
    pub tsumo: bool,
    pub riichi: u8,
    pub ippatsu: bool,
    pub haitei: bool,
    pub houtei: bool,
    pub rinshan: bool,
    pub chankan: bool,
    pub first: bool,
    pub seat_wind: u8,
    pub round_wind: u8,
    pub honba: u32,
    pub kita: u8,
    pub dora: Vec<usize>,
    pub ura: Vec<usize>,
}

/// 比べる値
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Score {
    pub yaku: Vec<String>,
    pub han: u32,
    pub fu: u32,
    pub yakuman: bool,
    /// ロン：放銃者の支払い。ツモ：（親の支払い, 子の支払い）。親のツモは子の支払いだけ（1人あたり）
    pub pay: (i64, i64),
}

impl Gen {
    pub fn hora_case(&mut self) -> HoraCase {
        let kinds = crate::hand::kinds();
        let np = crate::players();
        let mut c = [0u8; NUM_KINDS];
        let mut sets: Vec<OpenSet> = Vec::new();
        let form = match self.below(20) {
            0 => "chiitoi",
            1 => "kokushi",
            _ => "standard",
        };
        match form {
            "chiitoi" => {
                while c.iter().filter(|&&x| x == 2).count() < 7 {
                    let k = kinds[self.below(kinds.len())];
                    if c[k] == 0 {
                        c[k] = 2;
                    }
                }
            }
            "kokushi" => {
                for k in [0usize, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33] {
                    c[k] = 1;
                }
                let k = [0usize, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33][self.below(13)];
                c[k] = 2;
            }
            _ => {
                // 字牌・么九牌に偏らせて役満・役牌も出す
                let palette: Vec<usize> = if self.below(4) == 0 {
                    kinds
                        .iter()
                        .copied()
                        .filter(|&k| k >= 27 || k == 0 || k == 8)
                        .collect()
                } else {
                    kinds.clone()
                };
                let mut n = 0;
                while n < 4 {
                    if self.add_set(&mut c, &palette) || self.add_set(&mut c, &kinds) {
                        n += 1;
                    }
                }
                loop {
                    let k = kinds[self.below(kinds.len())];
                    if c[k] + 2 <= 4 {
                        c[k] += 2;
                        break;
                    }
                }
                // 刻子の一部を副露・槓にする
                let trip: Vec<usize> = (0..NUM_KINDS).filter(|&k| c[k] >= 3).collect();
                for &k in &trip {
                    if self.below(3) != 0 {
                        continue;
                    }
                    let kind = match self.below(4) {
                        0 => OpenKind::Ankan,
                        1 => OpenKind::Minkan,
                        _ => OpenKind::Pon,
                    };
                    if kind != OpenKind::Pon && c[k] != 3 {
                        continue;
                    }
                    c[k] -= 3;
                    sets.push(OpenSet {
                        kind,
                        tile: TileKind::new(k as u8).expect("kind"),
                    });
                }
                // 4 人：手の順子の一部をチーにする（2 回まで、それぞれ 3 分の 1）
                if crate::yonma() {
                    for _ in 0..2 {
                        if self.below(3) != 0 {
                            continue;
                        }
                        let starts: Vec<usize> = (0..27)
                            .filter(|&k| k % 9 <= 6 && (0..3).all(|d| c[k + d] > 0))
                            .collect();
                        if starts.is_empty() {
                            break;
                        }
                        let k = starts[self.below(starts.len())];
                        for d in 0..3 {
                            c[k + d] -= 1;
                        }
                        sets.push(OpenSet {
                            kind: OpenKind::Chi,
                            tile: TileKind::new(k as u8).expect("kind"),
                        });
                    }
                }
            }
        }
        let held: Vec<usize> = (0..NUM_KINDS).filter(|&k| c[k] > 0).collect();
        let win = held[self.below(held.len())];
        let closed = sets.iter().all(|s| s.kind == OpenKind::Ankan);
        let has_kan = sets
            .iter()
            .any(|s| matches!(s.kind, OpenKind::Ankan | OpenKind::Minkan));
        let tsumo = self.below(2) == 0;
        let riichi = if closed {
            [0, 0, 1, 1, 2][self.below(5)]
        } else {
            0
        };
        let ippatsu = riichi > 0 && self.below(3) == 0;
        let last = self.below(8) == 0;
        let rinshan = tsumo && has_kan && self.below(3) == 0;
        let chankan = !tsumo && self.below(10) == 0;
        let first = tsumo && closed && sets.is_empty() && riichi == 0 && self.below(15) == 0;
        let n_in = usize::from(c[NORTH])
            + sets
                .iter()
                .filter(|s| s.tile.index() == NORTH)
                .map(|s| if s.kind == OpenKind::Pon { 3 } else { 4 })
                .sum::<usize>();
        // 4 人は北抜きがない
        let kita = if crate::yonma() {
            0
        } else {
            self.below(5usize.saturating_sub(n_in).max(1)) as u8
        };
        let nd = 1 + self.below(3);
        let dora: Vec<usize> = (0..nd).map(|_| kinds[self.below(kinds.len())]).collect();
        let ura: Vec<usize> = if riichi > 0 {
            (0..nd).map(|_| kinds[self.below(kinds.len())]).collect()
        } else {
            Vec::new()
        };
        let mut red = self.reds(&c);
        // 5p・5s（4 人は 5m も）を手と副露で4枚使うなら1枚は赤（赤は各1枚）
        let mut meld_red = [false; NUM_KINDS];
        let fives: &[usize] = if crate::yonma() {
            &[4, 13, 22]
        } else {
            &[13, 22]
        };
        for &k in fives {
            let in_sets: u8 = sets.iter().map(|s| set_count(s, k)).sum();
            if c[k] + in_sets == 4 {
                if c[k] > 0 {
                    red[k] = true;
                } else {
                    meld_red[k] = true;
                }
            }
        }
        HoraCase {
            meld_red,
            form,
            hand: c,
            red,
            sets,
            win,
            tsumo,
            riichi,
            ippatsu,
            haitei: tsumo && last && !rinshan,
            houtei: !tsumo && last && !chankan,
            rinshan,
            chankan,
            first,
            seat_wind: self.below(np) as u8,
            round_wind: self.below(2) as u8,
            honba: self.below(3) as u32,
            kita,
            dora,
            ura,
        }
    }
}

/// 副露 `s` に入っている種類 `k` の枚数
fn set_count(s: &OpenSet, k: usize) -> u8 {
    let t = s.tile.index();
    match s.kind {
        OpenKind::Chi => u8::from(k >= t && k < t + 3),
        OpenKind::Pon => 3 * u8::from(t == k),
        _ => 4 * u8::from(t == k),
    }
}

impl HoraCase {
    pub fn aka(&self) -> u8 {
        self.red
            .iter()
            .chain(&self.meld_red)
            .filter(|&&r| r)
            .count() as u8
    }

    pub fn request(&self) -> Value {
        let mut tiles = crate::hand::tiles_of(&self.hand, &self.red);
        // 和了牌を1枚抜いて別に渡す（赤でない方を抜く）
        let w = tile_str(self.win, false);
        let i = tiles.iter().position(|t| *t == w).unwrap_or_else(|| {
            tiles
                .iter()
                .position(|t| t.starts_with(&w[..2]))
                .expect("win tile in hand")
        });
        let win = tiles.remove(i);
        let mut red_used = [false; NUM_KINDS];
        let melds: Vec<Value> = self
            .sets
            .iter()
            .map(|s| {
                let k = s.tile.index();
                let ty = match s.kind {
                    OpenKind::Pon => "pon",
                    OpenKind::Minkan => "daiminkan",
                    OpenKind::Ankan => "ankan",
                    OpenKind::Chi => "chi",
                };
                let kinds: Vec<usize> = match s.kind {
                    OpenKind::Chi => vec![k, k + 1, k + 2],
                    OpenKind::Pon => vec![k; 3],
                    _ => vec![k; 4],
                };
                // 副露に入った赤は、その種類を含む最初の副露の 1 枚
                let tiles: Vec<String> = kinds
                    .iter()
                    .map(|&t| {
                        let r = self.meld_red[t] && !red_used[t];
                        red_used[t] |= r;
                        tile_str(t, r)
                    })
                    .collect();
                // チーは上家から、ほかは下家から
                let np = crate::players();
                let seat = usize::from(self.seat_wind);
                let from = if s.kind == OpenKind::Chi {
                    (seat + np - 1) % np
                } else {
                    (seat + 1) % np
                };
                json!({"type": ty, "tiles": tiles, "from": from})
            })
            .collect();
        json!({
            "op": "hora",
            "players": crate::players(),
            "tiles": tiles,
            "melds": melds,
            "win": win,
            "dora": self.dora.iter().map(|&k| tile_str(k, false)).collect::<Vec<_>>(),
            "ura": self.ura.iter().map(|&k| tile_str(k, false)).collect::<Vec<_>>(),
            "cond": {
                "tsumo": self.tsumo,
                "riichi": self.riichi > 0,
                "double_riichi": self.riichi == 2,
                "ippatsu": self.ippatsu,
                "haitei": self.haitei,
                "houtei": self.houtei,
                "rinshan": self.rinshan,
                "chankan": self.chankan,
                "tsumo_first_turn": self.first,
                "player_wind": self.seat_wind,
                "round_wind": self.round_wind,
                "honba": self.honba,
                "kita_count": self.kita,
            },
        })
    }

    pub fn ours(&self, rules: &Rules) -> Option<Score> {
        // 天和で `yakuman.tenhou_win_tile = "best"`：手牌の牌のうち点数が最も高くなる牌を和了牌とみなす
        // （局進行では mj-core の `Kyoku` が選ぶ。ここでは同じ選び方をまねる）
        if self.first
            && self.seat_wind == 0
            && rules.yakuman.tenhou_win_tile == mj_core::rules::TenhouWinTile::Best
        {
            let mut best: Option<(i64, Score)> = None;
            for k in (0..NUM_KINDS).filter(|&k| self.hand[k] > 0) {
                let mut c = self.clone();
                c.win = k;
                c.first = false;
                let mut c2 = c.clone();
                c2.first = true;
                if let Some((base, s)) = c2.ours_fixed(rules)
                    && best.as_ref().is_none_or(|(b, _)| base > *b)
                {
                    best = Some((base, s));
                }
            }
            return best.map(|(_, s)| s);
        }
        self.ours_fixed(rules).map(|(_, s)| s)
    }

    /// 和了牌を `self.win` に決めたときの（基本点, 比べる値）
    fn ours_fixed(&self, rules: &Rules) -> Option<(i64, Score)> {
        let wind = |i: u8| TileKind::new(27 + i).expect("wind");
        let dora: Vec<TileKind> = self
            .dora
            .iter()
            .map(|&k| TileKind::new(k as u8).expect("k"))
            .collect();
        let ura: Vec<TileKind> = self
            .ura
            .iter()
            .map(|&k| TileKind::new(k as u8).expect("k"))
            .collect();
        let w = WinInput {
            rules,
            hand: self.hand,
            win_tile: TileKind::new(self.win as u8).expect("win"),
            sets: &self.sets,
            tsumo: self.tsumo,
            riichi: match self.riichi {
                0 => RiichiKind::None,
                1 => RiichiKind::Single,
                _ => RiichiKind::Double,
            },
            ippatsu: self.ippatsu,
            haitei: self.haitei,
            houtei: self.houtei,
            rinshan: self.rinshan,
            chankan: self.chankan,
            first_draw: self.first,
            oya: self.seat_wind == 0,
            bakaze: wind(self.round_wind),
            jikaze: wind(self.seat_wind),
            dora_indicators: &dora,
            ura_indicators: &ura,
            aka: self.aka(),
            kita: self.kita,
        };
        let r = yaku::evaluate(&w)?;
        let base = r.base;
        // 席：親 = 席0。和了者の席は自風から。ロンは下家から
        let n = crate::players() as u8;
        let seat = self.seat_wind;
        let loser = (!self.tsumo).then_some((seat + 1) % n);
        let ctx = PayCtx {
            n,
            oya: 0,
            honba: self.honba,
        };
        let (d, _) = hora_deltas(rules, ctx, seat, loser, r.base, None, true);
        let pay = match loser {
            Some(l) => (i64::from(-d[usize::from(l)]), 0),
            None if seat == 0 => (0, i64::from(-d[1])),
            None => {
                // 親でも和了者でもない子（1 人あたりの支払いはどの子も同じ）
                let other = if seat == 1 { 2 } else { 1 };
                (i64::from(-d[0]), i64::from(-d[other]))
            }
        };
        let mut yaku: Vec<String> = r
            .yaku
            .iter()
            .map(|i| yaku_name(i.yaku).to_string())
            .collect();
        yaku.sort();
        // 数え役満は RiichiEnv では役満でなく翻数で表す（`WinResult.yakuman = false`、han ≥ 13）。同じ形にそろえる
        let yakuman = r.yakuman > 0 && !r.kazoe;
        Some((
            base,
            Score {
                yaku,
                han: if yakuman { 0 } else { u32::from(r.han) },
                fu: if yakuman { 0 } else { u32::from(r.fu) },
                yakuman,
                pay,
            },
        ))
    }
}

/// 点数が同じで、片方が役満、もう片方が数え役満（13翻以上）のとき：同じ手の別の取り方（例：四暗刻か、
/// 一盃口・混一色などの数え役満か）を選んだだけで、支払いは同じ
pub fn same_points_other_reading(a: &Score, b: &Score) -> bool {
    a.pay == b.pay && a.yakuman != b.yakuman && (if a.yakuman { b.han } else { a.han }) >= 13
}

/// RiichiEnv の答えを同じ形に
pub fn theirs(c: &HoraCase, a: &Value) -> Result<Option<Score>, String> {
    if let Some(e) = a.get("error") {
        return Err(format!("harness error: {e}"));
    }
    if a["is_win"] != json!(true) {
        return Ok(None);
    }
    let yakuman = a["yakuman"].as_bool().unwrap_or(false);
    let mut yaku: Vec<String> = a["yaku"]
        .as_array()
        .ok_or("yaku")?
        .iter()
        .map(|v| v.as_str().unwrap_or("").to_string())
        .collect();
    yaku.sort();
    let g = |k: &str| a[k].as_i64().unwrap_or(0);
    let pay = if !c.tsumo {
        (g("ron"), 0)
    } else if c.seat_wind == 0 {
        (0, g("tsumo_ko"))
    } else {
        (g("tsumo_oya"), g("tsumo_ko"))
    };
    Ok(Some(Score {
        yaku,
        han: if yakuman {
            0
        } else {
            a["han"].as_u64().unwrap_or(0) as u32
        },
        fu: if yakuman {
            0
        } else {
            a["fu"].as_u64().unwrap_or(0) as u32
        },
        yakuman,
        pay,
    }))
}

/// RiichiEnv との既知の違い `kazoe_over_suuankou_tanki`（RiichiEnv 0.4.11。DEV_SETUP「RiichiEnv との既知の違い」、オーナー 2026-12-15 の (c)）：
/// RiichiEnv は点ではなく翻の数で読み方を選ぶ（役満 1 つを 13 翻、ダブルを 26 翻と数える）ので、通常の読み方の翻が役満の翻と
/// 並ぶか超えると、四暗刻単騎ではなく数え役満を選ぶ（点は低い）。こちらは点の高い方（四暗刻単騎）を取る。暗槓は関係ない。
/// 例：4s 555s 666s 777s ＋ 8s の暗槓に 4s のロン、立直・ドラ 6 枚・裏 3 枚（nightly run 49234668262）。
/// 候補は狭く：こちらの役が四暗刻単騎だけ（役満）、RiichiEnv が役満でない、RiichiEnv の翻が 13 以上（数え役満）、こちらの支払いの方が多い。
/// 当てはめるのは、ドラを減らした同じ手（[`fewer_dora`]）で RiichiEnv の答えがこちらと同じになるとき（main.rs）。
/// 純正九蓮・国士十三面などの同じ形は当てはめない（nightly で食い違いとして見え、そのとき足す）
pub fn kazoe_over_suuankou_tanki_candidate(theirs: &Score, ours: &Score) -> bool {
    ours.yakuman
        && ours.yaku == ["Su Ankou Tanki"]
        && !theirs.yakuman
        && theirs.han >= 13
        && ours.pay.0 + ours.pay.1 > theirs.pay.0 + theirs.pay.1
}

/// 同じ手から、ドラ表示牌を 1 枚だけ残し、裏ドラ・抜きドラ・赤（外せるもの）を外したもの
pub fn fewer_dora(c: &HoraCase) -> HoraCase {
    let mut x = c.clone();
    x.dora.truncate(1);
    x.ura.clear();
    x.kita = 0;
    clear_red(&mut x);
    x
}

/// 赤を外す（4 枚使っている種類の赤は外せない）
fn clear_red(x: &mut HoraCase) {
    // 5m は 4 人だけ（三麻の手には萬子の 5 がない）
    for k in [4usize, 13, 22] {
        let in_sets: u8 = x.sets.iter().map(|s| set_count(s, k)).sum();
        if x.hand[k] + in_sets < 4 {
            x.red[k] = false;
        }
    }
}

/// 最小化の候補：状況役・ドラ・抜きドラ・本場・赤を1つずつ外したもの
pub fn simpler(c: &HoraCase) -> Vec<HoraCase> {
    let mut out = Vec::new();
    let mut push = |f: &dyn Fn(&mut HoraCase)| {
        let mut x = c.clone();
        f(&mut x);
        out.push(x);
    };
    if c.ippatsu {
        push(&|x| x.ippatsu = false);
    }
    if c.riichi > 0 {
        push(&|x| {
            x.riichi = 0;
            x.ippatsu = false;
            x.ura.clear();
        });
    }
    if c.haitei || c.houtei {
        push(&|x| {
            x.haitei = false;
            x.houtei = false;
        });
    }
    if c.rinshan || c.chankan || c.first {
        push(&|x| {
            x.rinshan = false;
            x.chankan = false;
            x.first = false;
        });
    }
    if c.kita > 0 {
        push(&|x| x.kita = 0);
    }
    if c.honba > 0 {
        push(&|x| x.honba = 0);
    }
    if c.dora.len() > 1 || !c.ura.is_empty() {
        push(&|x| {
            x.dora.truncate(1);
            x.ura.clear();
        });
    }
    if c.red.iter().any(|&r| r) {
        push(&clear_red);
    }
    if c.round_wind != 0 || c.seat_wind != 0 {
        push(&|x| {
            x.round_wind = 0;
            x.seat_wind = 1;
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn score(yaku: &[&str], han: u32, yakuman: bool, ron: i64) -> Score {
        Score {
            yaku: yaku.iter().map(|s| s.to_string()).collect(),
            han,
            fu: if yakuman { 0 } else { 50 },
            yakuman,
            pay: (ron, 0),
        }
    }

    /// 既知の違い `kazoe_over_suuankou_tanki` の候補は、記録した形（nightly run 49234668262）だけを拾い、似た別の食い違いは拾わない
    #[test]
    fn kazoe_over_suuankou_tanki_is_narrow() {
        let ours = score(&["Su Ankou Tanki"], 0, true, 64000);
        let theirs = score(
            &[
                "Chinitsu", "Dora", "Iipeiko", "Riichi", "Tanyao", "Ura Dora",
            ],
            26,
            false,
            32000,
        );
        assert!(kazoe_over_suuankou_tanki_candidate(&theirs, &ours));
        // RiichiEnv も役満／数え役満に届かない／支払いが同じか多い／こちらが役満でない、は拾わない
        assert!(!kazoe_over_suuankou_tanki_candidate(
            &score(&["Su Ankou"], 0, true, 32000),
            &ours
        ));
        assert!(!kazoe_over_suuankou_tanki_candidate(
            &score(&["Chinitsu"], 12, false, 24000),
            &ours
        ));
        assert!(!kazoe_over_suuankou_tanki_candidate(
            &score(&["Chinitsu"], 26, false, 64000),
            &ours
        ));
        assert!(!kazoe_over_suuankou_tanki_candidate(
            &theirs,
            &score(&["Chinitsu"], 13, false, 64000)
        ));
        // 四暗刻単騎のほかの役満（純正九蓮・国士十三面）、四暗刻単騎に別の役満が付いたものは拾わない
        for other in [
            &["Junsei Chuuren Poutou"][..],
            &["Kokushi Musou 13-men"],
            &["Su Ankou Tanki", "Tsuu iisou"],
        ] {
            assert!(
                !kazoe_over_suuankou_tanki_candidate(&theirs, &score(other, 0, true, 64000)),
                "{other:?}"
            );
        }
    }
}
