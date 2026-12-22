//! フィーバー（段 F1-1c〜）のテストの共通部品：予定の値のルールと、手で組む牌山（`fixed_rinshan`）。
//! プリセット `rules/fever-sanma.toml`（段 F1-4 の終わりに置いた、D-162）と同じ値を、天鳳三麻への上書きで別に書いたもの。
//! 2 つが同じであることは `f14_settle.rs` の `the_preset_has_the_planned_values` が確かめる。
#![allow(dead_code)]

use std::sync::Arc;

use mj_core::event::{Event, Hora};
use mj_core::kyoku::{Kyoku, KyokuSetup};
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{choices, tiles};
use mj_core::tile::{Tile, Variant};
use mj_core::wall::{Wall, tile_multiset};
use mj_core::yaku::Yaku;

/// フィーバーの抜き牌・カンドラ・途中流局・山の予定の値（FEVER_RULES_PLAN §11.3）
const FEVER_VALUES: &str = "
[wall]
layout = 'fixed_rinshan'
rinshan_tiles = 12
rinshan_max = 12
haitei_on_last_rinshan = true
[dora]
kan_dora_timing = 'all_immediate'
[kita]
breaks_ippatsu = false
breaks_first_turn = false
replacement_draw = 'inherit'
ron_on_kita_hands = 'kokushi_only'
ankan_north = false
pon_north = false
daiminkan_north = false
on_haitei = true
discardable = false
[draws]
kyushu_kyuhai = false
suukaikan = false
all_riichi = false
same_wind_discards = false
all_ron = false
";

/// フィーバーの牌（112 枚）と予定の値
/// 元は凍結した天鳳三麻（直す前の値。2026-12-18 に足した 3 つのキーも、フィーバーの値と同じ足す前の動作）
pub fn fever() -> Rules {
    let r = presets::with(&presets::tenhou_sanma_v1(), FEVER_VALUES_TILES);
    presets::with(&presets::with(&r, FEVER_VALUES), FEVER_ALICE)
}

/// アリス（段 F1-3。`fixed_rinshan` と `han_linear` の後に入れる：`Rules::validate`）
const FEVER_ALICE: &str = "
[alice]
enabled = true
mode_pocchi_ippatsu_tsumo = 'tulip_tulip'
mode_ippatsu_tsumo = 'tulip_alice'
mode_other = 'alice_alice'
fall_start = 'rainbow_count'
hits_on_yakuman = true
";

/// 牌（抜きドラの牌は、萬子の値と一緒に決める）
const FEVER_VALUES_TILES: &str = "
[tiles]
manzu = 'ones_sevens_fi_ba'
red_fives = { m = 0, p = 4, s = 4 }
red_sevens = { m = 3, p = 3, s = 3 }
rainbow_sevens = { m = 1, p = 1, s = 1 }
pocchi = 1
dead = ['Fm', 'Bm']
kokushi_only = ['1m']
seven_as_nine = ['m']
[yaku]
chiitoi_quads = 4
han = { chanta_closed = 4, chanta_open = 2, junchan_closed = 6, junchan_open = 4, honroutou_closed = 4, honroutou_open = 4 }
extra_yakuman = ['chiitoi_three_quads', 'sevens_doukou', 'daisharin', 'manzu_honitsu']
riichi_only_ron_yakuman = true
[draws]
nagashi_value = 'yakuman'
[points]
riichi_deposit = 0
honba_ron = 0
honba_tsumo_each = 0
noten_penalty_total = 10
scoring = 'han_linear'
starting = 0
returning = 0
uma = [0, 0, 0]
kazoe_yakuman = false
ron_per_han = 2
tsumo_each_per_han = 1
one_han_promote_to = 10
[yakuman]
han_value = 40
suuankou_han = 30
composite = false
kokushi_ron_on_ankan = true
pao = ['daisangen', 'daisuushii', 'suukantsu']
[table]
length = 'single'
[riichi]
min_points = 0
furiten_riichi = false
requires_draw = false
[time]
enabled = true
per_action = 3.0
reserve = 20.0
[rake]
mode = 'income_tens'
min = 1
unit = 10
max = 4
fever_per_win = 2
fever_max = 10
[dora]
red_seven_han = 1
rainbow_seven_han = 1
[kita]
tiles = ['1m', 'Fm', 'Bm']
north_as_meld = 'yakuhai'
[fever]
trigger_sevens = 3
trigger_nuki = ['1m', '1m', 'Fm', 'Bm']
double_both = true
double_two_sevens = true
double_all_nuki = true
tenpai_bonus_each = 5
double_sangen_as_pocchi = true
[pocchi]
auto_tsumo_after_riichi = true
";

/// 2026-12-18 に足した 3 つのキー（立直の後の和了の強制、抜きでの昇格、フィーバーの人の暗槓・抜きは自動）のプリセットの値。
/// [`fever`] には入れていない（今までのテストの場面を、足す前の動作のまま保つ）。プリセットと同じルールは [`fever_preset`]
pub const FEVER_AFTER_RIICHI: &str = "
[riichi]
auto_win_after_riichi = true
[fever]
promote_on_kita = true
auto_kan_kita = true
";

/// 2026-12-19 に足したキー（オーナーの決定、RULES_SOURCE_FEVER の元の文）：白ポッチの和了牌・四暗刻単騎の翻。[`fever`] は足す前の動作のまま
pub const FEVER_2026_12_19: &str = "
[pocchi]
win_tile = 'points_then_alice'
[yakuman]
suuankou_han_tanki = true
";

/// フィーバー三麻のプリセットと全部のキーで同じルール（[`fever`] に [`FEVER_AFTER_RIICHI`]・[`FEVER_2026_12_19`] を入れたもの）
#[allow(dead_code)]
pub fn fever_preset() -> Rules {
    presets::with(
        &presets::with(&fever(), FEVER_AFTER_RIICHI),
        FEVER_2026_12_19,
    )
}

pub fn fever_with(o: &str) -> Rules {
    presets::with(&fever(), o)
}

/// 天鳳三麻の牌（9m がある）で、抜きドラは 1m、ほかはフィーバーの予定の値
pub fn tenhou_tiles(o: &str) -> Rules {
    let r = presets::with(&presets::tenhou_sanma_v1(), FEVER_VALUES);
    presets::with(&presets::with(&r, "[kita]\ntiles = ['1m']"), o)
}

/// ツモ山の枚数（`fixed_rinshan`、嶺上牌 12 枚）
pub fn pile_len(r: &Rules) -> usize {
    tile_multiset(&r.tiles).len() - 39 - 2 - 12
}

/// ほかの席の、鳴かず和了らない手
pub const J1: &str = "1p 4p 8p 2s 6s 9s S W P F C 3p 1s";
pub const J2: &str = "1p 4p 9p 2s 5s 9s S W P F C 6p 3s";
/// 5p6p の両面待ち（4p・7p）
pub const TENPAI: &str = "2p 3p 4p 2s 3s 4s 6s 6s 5p 6p 8s 8s 8s";
/// 赤 7p を切る席と、赤・赤・虹の 7p を持つ席
pub const SEVEN_0: &str = "7pr E E S 2p 3p 6s 8s 9s W F C P";
pub const SEVEN_1: &str = "7pr 7pr 7pn 1p 4p 8p 2s 6s 9s S W F C";

/// 牌山を組む。決めていない所は、抜きドラの牌以外を先に、牌の順で詰める（抜きドラの牌は嶺上牌の列の後ろに回る）
pub struct Setup<'a> {
    rules: Rules,
    hands: [&'a str; 3],
    draws: &'a str,
    rinshan: &'a str,
    pile_at: Vec<(usize, &'a str)>,
    dora: &'a str,
    ura: Option<&'a str>,
    honba: u32,
}

impl<'a> Setup<'a> {
    pub fn new(rules: Rules, hands: [&'a str; 3]) -> Self {
        Setup {
            rules,
            hands,
            draws: "",
            rinshan: "",
            pile_at: Vec::new(),
            dora: "F",
            ura: None,
            honba: 0,
        }
    }
    /// 通常のツモの先頭から
    pub fn draws(mut self, s: &'a str) -> Self {
        self.draws = s;
        self
    }
    /// 嶺上牌の先頭から
    pub fn rinshan(mut self, s: &'a str) -> Self {
        self.rinshan = s;
        self
    }
    /// ツモ山の決めた位置
    pub fn at(mut self, i: usize, t: &'a str) -> Self {
        self.pile_at.push((i, t));
        self
    }
    /// 最初のドラ表示牌
    pub fn dora(mut self, t: &'a str) -> Self {
        self.dora = t;
        self
    }
    /// 局の始めの本場（`KyokuSetup::new` の `honba`。既定は 0）
    pub fn honba(mut self, n: u32) -> Self {
        self.honba = n;
        self
    }
    /// 最初の裏ドラ表示牌
    pub fn ura(mut self, t: &'a str) -> Self {
        self.ura = Some(t);
        self
    }
    /// 持ち点はルールの `points.starting`（フィーバーは 0。立直は `riichi.min_points = 0` でできる、§14.8 の 2）
    pub fn kyoku(&self) -> Kyoku {
        let r = &self.rules;
        let mut pool = tile_multiset(&r.tiles);
        // ふつうの牌が山に 1 枚もない種類（フィーバーの 5p・5s は 4 枚とも赤 5、オーナー 2026-12-15）は、
        // 手の文字の「5p」を赤 5 として取る（ふつうの牌が少しでもある種類は、書いたとおりの牌だけ）
        let no_plain: Vec<_> = {
            let all = tile_multiset(&r.tiles);
            all.iter()
                .map(|t| t.kind())
                .filter(|k| !all.contains(&Tile::with_variant(*k, Variant::Plain).unwrap()))
                .collect()
        };
        let mut take = |t: Tile| {
            let t = if t.variant() == Variant::Plain
                && t.kind().num() == Some(5)
                && no_plain.contains(&t.kind())
            {
                Tile::with_variant(t.kind(), Variant::Red).unwrap()
            } else {
                t
            };
            let i = pool
                .iter()
                .position(|x| *x == t)
                .unwrap_or_else(|| panic!("no {t} left"));
            pool.remove(i)
        };
        let haipai: Vec<Vec<Tile>> = self
            .hands
            .iter()
            .map(|h| {
                let mut v: Vec<Tile> = tiles(h).into_iter().map(&mut take).collect();
                assert_eq!(v.len(), 13, "{h}");
                v.sort();
                v
            })
            .collect();
        let mut pile: Vec<Option<Tile>> = vec![None; pile_len(r)];
        let mut rinshan: Vec<Option<Tile>> = vec![None; 12];
        for (i, t) in tiles(self.draws).into_iter().enumerate() {
            pile[i] = Some(take(t));
        }
        for (i, t) in &self.pile_at {
            assert!(pile[*i].is_none(), "pile[{i}] is set twice");
            pile[*i] = Some(take(tiles(t)[0]));
        }
        for (i, t) in tiles(self.rinshan).into_iter().enumerate() {
            rinshan[i] = Some(take(t));
        }
        let dora = vec![take(tiles(self.dora)[0])];
        let ura = self.ura.map(|t| take(tiles(t)[0]));
        pool.sort_by_key(|t| (r.kita.is_nuki_tile(t.kind()), *t));
        let mut rest = pool.into_iter();
        let mut fill = |v: Vec<Option<Tile>>| -> Vec<Tile> {
            v.into_iter()
                .map(|x| x.unwrap_or_else(|| rest.next().expect("enough tiles")))
                .collect()
        };
        let ura = fill(vec![ura]);
        let pile = fill(pile);
        let rinshan = fill(rinshan);
        assert!(rest.next().is_none());
        let w = Wall::new(haipai, pile, dora, ura).with_rinshan(rinshan);
        Kyoku::new(
            Arc::new(r.clone()),
            KyokuSetup::new(0, 0, self.honba, 0, 0, vec![r.points.starting; 3], w),
        )
    }
}

pub fn has(k: &Kyoku, seat: u8, a: &str) -> bool {
    choices(k, seat).iter().any(|c| c == a)
}

pub fn hora(k: &Kyoku) -> &Hora {
    k.events()
        .iter()
        .find_map(|e| match e {
            Event::Hora(h) => Some(&**h),
            _ => None,
        })
        .expect("hora")
}

pub fn yaku_of(k: &Kyoku) -> Vec<Yaku> {
    hora(k).yaku.iter().map(|y| y.yaku).collect()
}

pub fn han_of(k: &Kyoku, y: Yaku) -> u8 {
    hora(k)
        .yaku
        .iter()
        .find(|i| i.yaku == y)
        .map_or(0, |i| i.han)
}

pub fn reason(k: &Kyoku) -> Option<String> {
    k.events().iter().find_map(|e| match e {
        Event::Ryukyoku(r) => Some(r.reason.to_string()),
        _ => None,
    })
}

/// 嶺上牌の列から引いた回数（牌譜の `tsumo.rinshan`）
pub fn rinshan_draws(k: &Kyoku) -> usize {
    k.events()
        .iter()
        .filter(|e| matches!(e, Event::Tsumo { rinshan: true, .. }))
        .count()
}
