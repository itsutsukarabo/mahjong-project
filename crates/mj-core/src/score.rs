//! 点数・祝儀の移動（和了・荒牌流局）。局の状態に依らない純粋な計算なので、局進行から切り出してある。
//!
//! ルールの項目：`points.tsumo_payment`・`honba_ron`・`honba_tsumo_each`・`noten_penalty_total`、
//! `yakuman.pao_ron_split`・`pao_honba`・`pao_tsumo_honba`、`chips.*`。

use crate::effect::{Position, Site, info_of};
use crate::event::ChipItem;
use crate::rules::{PaoHonba, PaoTsumoHonba, Rules, Scoring, TsumoPayment};
use crate::tile::Tile;
use crate::tile_table::TileTable;
use crate::yaku::{WinResult, Yaku, round_up_100};

/// 支払いの場面
#[derive(Debug, Clone, Copy)]
pub struct PayCtx {
    pub n: u8,
    pub oya: u8,
    pub honba: u32,
}

/// ロンの額（本場・レーキを除く）。`base` は `WinResult::base`（`fu_han` は基本点、`han_linear` は翻）、`oya` は和了者が親か。
/// `fu_han` は 基本点 ×（親 6・子 4）を 100 点単位に切り上げ、`han_linear` は 翻 × `ron_per_han`（親の差・切り上げなし）
pub fn ron_points(rules: &Rules, oya: bool, base: i64) -> i64 {
    if rules.points.scoring == Scoring::HanLinear {
        base * i64::from(rules.points.ron_per_han)
    } else {
        round_up_100(base * if oya { 6 } else { 4 })
    }
}

/// 局がここで終わるときに 1 人が払うレーキ（`rake.mode`、FS §5）。`income` は局の始めからの持ち点の増え、
/// `fever_wins` はフィーバーの人ならその局の和了の回数（ほかの人は None）。
/// フィーバーの人が 1 回以上和了した局は、収入でなく回数で決まる（Q-B4）。レーキなしのルールではいつも 0
pub fn rake_owed(rules: &Rules, income: i32, fever_wins: Option<u8>) -> i32 {
    match fever_wins {
        Some(w) if w > 0 => rules.rake.of_fever_wins(w),
        _ => rules.rake.of_income(income),
    }
}

/// 局がここで終わるときの全員のレーキ。`fever` は（フィーバーの人の席, 和了の回数）
pub fn rakes(rules: &Rules, start: &[i32], end: &[i32], fever: Option<(u8, u8)>) -> Vec<i32> {
    end.iter()
        .zip(start)
        .enumerate()
        .map(|(i, (&e, &s))| {
            let wins = fever.filter(|f| usize::from(f.0) == i).map(|f| f.1);
            rake_owed(rules, e - s, wins)
        })
        .collect()
}

/// 1 回の和了の点 `points` から、その和了で増えるレーキを引いたもの。`fever_wins` は、フィーバーの人（この和了がフィーバーの
/// 1 回目になる人も）なら、この和了の前の和了の回数。ほかの人は、この和了がその局のただ 1 つの収入として数える
pub fn points_after_rake(rules: &Rules, points: i64, fever_wins: Option<u8>) -> i64 {
    let after = rake_owed(
        rules,
        points as i32,
        fever_wins.map(|w| w.saturating_add(1)),
    );
    let before = rake_owed(rules, 0, fever_wins);
    points - i64::from(after - before)
}

/// 和了の点数の移動（供託を除く）と、和了者が受け取る手の値（本場を除く）。
///
/// - ロン：放銃者が 基本点 ×（親 6・子 4）を100点単位に切り上げて払う。本場は `honba_ron` × 本場
/// - ツモ：親は子が 基本点 ×2 ずつ、子のツモは親が ×2・子が ×1 を払う（各100点単位に切り上げ）。
///   本場は支払う人1人あたり `honba_tsumo_each` × 本場。三麻（いない北家1人分）は `tsumo_payment` に従う：
///   `loss` は払わない、`split` はその分を支払う人で等分して上乗せ（100点単位に切り上げ）
/// - 包（`pao = Some((包の人, 責任払いの対象の基本点))`。対象の額は `yakuman.pao_scope` で呼び出し側が決める）：
///   ツモは対象の額を、ふつうのツモの支払いの合計（ツモ損なら北家の分を除いた額）で包の人が全額払い、
///   残りの額はふつうのツモとして包の人も含めて分担する。ロンは `pao_ron_split` なら対象の額の半分を包の人が払い、
///   残りは放銃者が払う。積み棒は `yakuman.pao_honba`・`pao_tsumo_honba`
/// - `honba_on = false`：本場を払わない（ダブロンの2人目の上家取り、流し満貫）
pub fn hora_deltas(
    rules: &Rules,
    ctx: PayCtx,
    w: u8,
    loser: Option<u8>,
    base: i64,
    pao: Option<(u8, i64)>,
    honba_on: bool,
) -> (Vec<i32>, i64) {
    let n = usize::from(ctx.n);
    let mut d = vec![0i64; n];
    let wi = usize::from(w);
    let honba = if honba_on { i64::from(ctx.honba) } else { 0 };
    let ron_amount = |b: i64| ron_points(rules, w == ctx.oya, b);
    let mut points = 0i64;
    let pay = |d: &mut Vec<i64>, from: usize, amt: i64| {
        d[from] -= amt;
        d[wi] += amt;
    };
    let payers = n - 1;
    match loser {
        Some(l) => {
            let total = ron_amount(base);
            let pao_amt = match pao {
                Some((ps, pb)) if rules.yakuman.pao_ron_split => {
                    let a = ron_amount(pb) / 2;
                    pay(&mut d, usize::from(ps), a);
                    a
                }
                _ => 0,
            };
            pay(&mut d, usize::from(l), total - pao_amt);
            points += total;
            let h = i64::from(rules.points.honba_ron) * honba;
            let honba_payer = match pao {
                Some((ps, _)) if rules.yakuman.pao_honba == PaoHonba::Pao => ps,
                _ => l,
            };
            pay(&mut d, usize::from(honba_payer), h);
        }
        None => {
            let mut rest = base;
            if let Some((ps, pb)) = pao {
                let a: i64 = tsumo_shares(rules, ctx, w, pb)
                    .iter()
                    .map(|&(_, x)| x)
                    .sum();
                pay(&mut d, usize::from(ps), a);
                points += a;
                rest -= pb;
            }
            if rest > 0 {
                for (s, x) in tsumo_shares(rules, ctx, w, rest) {
                    pay(&mut d, s, x);
                    points += x;
                }
            }
            match pao {
                Some((ps, _)) if rules.yakuman.pao_honba == PaoHonba::Pao || rest == 0 => {
                    let h = match rules.yakuman.pao_tsumo_honba {
                        PaoTsumoHonba::TsumoTotal => {
                            i64::from(rules.points.honba_tsumo_each) * honba * payers as i64
                        }
                        PaoTsumoHonba::RonAmount => i64::from(rules.points.honba_ron) * honba,
                    };
                    pay(&mut d, usize::from(ps), h);
                }
                _ => {
                    let he = i64::from(rules.points.honba_tsumo_each) * honba;
                    for s in (0..n).filter(|&s| s != wi) {
                        pay(&mut d, s, he);
                    }
                }
            }
        }
    }
    (d.into_iter().map(|x| x as i32).collect(), points)
}

/// ふつうのツモの支払い（本場を除く）：支払う人ごとの額。
fn tsumo_shares(rules: &Rules, ctx: PayCtx, w: u8, base: i64) -> Vec<(usize, i64)> {
    let n = usize::from(ctx.n);
    let wi = usize::from(w);
    if rules.points.scoring == Scoring::HanLinear {
        // 支払う人それぞれが 翻 × tsumo_each_per_han（親の差なし。いない席の分はない：FS §3「他家 2 名からそれぞれ」）
        let each = base * i64::from(rules.points.tsumo_each_per_han);
        return (0..n).filter(|&s| s != wi).map(|s| (s, each)).collect();
    }
    let oya_w = w == ctx.oya;
    let payers: Vec<usize> = (0..n).filter(|&s| s != wi).collect();
    let missing = 4 - n; // 三麻でいない北家の人数
    let missing_share = round_up_100(base * if oya_w { 2 } else { 1 }) * missing as i64;
    let extra = match rules.points.tsumo_payment {
        TsumoPayment::Split if missing > 0 => {
            round_up_100((missing_share + payers.len() as i64 - 1) / payers.len() as i64)
        }
        _ => 0,
    };
    payers
        .into_iter()
        .map(|ps| {
            let m = if oya_w || ps == usize::from(ctx.oya) {
                2
            } else {
                1
            };
            (ps, round_up_100(base * m) + extra)
        })
        .collect()
}

/// 荒牌流局の聴牌料：ノーテン者が等分して払い、聴牌者が等分して受け取る（全員聴牌・全員ノーテンなら移動なし）。
pub fn noten_deltas(rules: &Rules, tenpai: &[bool]) -> Vec<i32> {
    let n = tenpai.len() as i32;
    let t = tenpai.iter().filter(|&&b| b).count() as i32;
    let total = rules.points.noten_penalty_total;
    tenpai
        .iter()
        .map(|&tp| {
            if t == 0 || t == n {
                0
            } else if tp {
                total / t
            } else {
                -total / (n - t)
            }
        })
        .collect()
}

/// 祝儀の移動と内訳（`chips.enabled = true` のとき）。`closed` は和了者が門前か（暗槓だけの手は門前）。今のキーの卓の道
/// （[`hora_chips_with`] の牌の効果なし）
pub fn hora_chips(
    rules: &Rules,
    n: u8,
    w: u8,
    loser: Option<u8>,
    r: &WinResult,
    closed: bool,
) -> (Vec<i32>, Vec<ChipItem>) {
    hora_chips_with(rules, n, w, loser, r, closed, None)
}

/// 祝儀の計算に使う、和了者の牌と局面（牌の設定の卓だけ。段 2 の T4）
pub struct ChipTiles<'a> {
    pub table: &'a TileTable,
    /// 和了者の牌の全部（手の中・ロンの和了牌・鳴いた面子・抜いた所。§5.6・§5.7「どこにあっても数える」）
    pub tiles: &'a [Tile],
    /// 局面の値（効果 8 の持ち点：立直棒を出した後、この和了の点の受け取りより前）
    pub pos: Position,
}

/// 祝儀の移動と内訳。**足す段 → 掛ける段**の順（CUSTOM_TILES_PLAN §5.8、オーナー 2026-12-31 の E）。
/// 門前祝儀（`aka_when_open = false`）の鳴いた手は、足す段で役満のほかを付けず、掛ける段を飛ばす（§5.3、オーナー 2026-12-31 の D）
pub fn hora_chips_with(
    rules: &Rules,
    n: u8,
    w: u8,
    loser: Option<u8>,
    r: &WinResult,
    closed: bool,
    tiles: Option<&ChipTiles>,
) -> (Vec<i32>, Vec<ChipItem>) {
    hora_chips_alice(rules, n, w, loser, r, closed, tiles, 0)
}

/// [`hora_chips_with`] に、新しいアリスのヒット `alice_hits`（段 2 の T5、CUSTOM_TILES_PLAN §6.1）を足したもの。
/// ヒット × `alice.hit_chips` を祝儀の種類 `alice_hit` で足す段に入れる（門前祝儀の鳴いた手では付かない。役満でも数える。効果 7 は掛かる）
#[allow(clippy::too_many_arguments)]
pub fn hora_chips_alice(
    rules: &Rules,
    n: u8,
    w: u8,
    loser: Option<u8>,
    r: &WinResult,
    closed: bool,
    tiles: Option<&ChipTiles>,
    alice_hits: u32,
) -> (Vec<i32>, Vec<ChipItem>) {
    // 鳴き祝儀（true）は鳴いた手にも全部、門前祝儀（false）は鳴いたら役満の祝儀だけ
    let all = closed || rules.chips.values.aka_when_open;
    let mut per = chips_add(rules, loser, r, all, tiles);
    if all && alice_hits > 0 {
        // 足す段の、牌の効き所の前（一発・赤・裏・役満の後）
        let at = per
            .iter()
            .position(|p| !matches!(p.kind, "ippatsu" | "aka" | "ura" | "yakuman"))
            .unwrap_or(per.len());
        per.insert(
            at,
            Per::new(
                "alice_hit",
                alice_hits * u32::from(rules.alice.hit_chips),
                None,
            ),
        );
    }
    if all {
        chips_mul(&mut per, tiles);
    }
    settle(n, w, loser, per)
}

/// 祝儀の 1 つの内訳（払う人 1 人あたりの枚数）
struct Per {
    kind: &'static str,
    count: u32,
    pai: Option<Tile>,
    mul: Option<u32>,
    score: Option<i32>,
    digit: Option<u32>,
}

impl Per {
    fn new(kind: &'static str, count: u32, pai: Option<Tile>) -> Per {
        Per {
            kind,
            count,
            pai,
            mul: None,
            score: None,
            digit: None,
        }
    }
}

/// 足す段：一発・赤・裏・役満と、牌の効き所「祝儀を足す」（効果 2・8 など。番号表の行で決まる）を、払う人 1 人あたりで並べる。
/// `all` が偽（門前祝儀の鳴いた手）なら役満だけ
fn chips_add(
    rules: &Rules,
    loser: Option<u8>,
    r: &WinResult,
    all: bool,
    tiles: Option<&ChipTiles>,
) -> Vec<Per> {
    let v = &rules.chips.values;
    let mut per = Vec::new();
    let mut push = |kind, count, pai| per.push(Per::new(kind, count, pai));
    if all && r.count(Yaku::Ippatsu) > 0 {
        push("ippatsu", u32::from(v.ippatsu), None);
    }
    let aka = u32::from(r.count(Yaku::Aka));
    if all && aka > 0 {
        push("aka", aka * u32::from(v.aka), None);
    }
    let ura = u32::from(r.count(Yaku::Ura));
    if all && ura > 0 {
        push("ura", ura * u32::from(v.ura), None);
    }
    if r.yakuman > 0 && (!r.kazoe || v.kazoe_yakuman_counts) {
        let c = if loser.is_some() {
            v.yakuman_ron
        } else {
            v.yakuman_tsumo_each
        };
        push("yakuman", u32::from(c), None);
    }
    if all && let Some(ct) = tiles {
        for h in ct.table.site_hits(Site::ChipsAdd, ct.tiles, &ct.pos) {
            let kind = info_of(h.id).map_or("tile", |i| i.chip_kind);
            let pai = (kind == "tile").then_some(h.tile);
            // 同じ牌・同じ種類の当たりは 1 つの内訳にまとめる（牌の並びの順。牌を添えない種類は種類ごとに 1 つ）
            match per.iter_mut().find(|p| p.kind == kind && p.pai == pai) {
                Some(p) => p.count += h.amount,
                None => {
                    let mut p = Per::new(kind, h.amount, pai);
                    if kind == "score_digit" {
                        p.score = Some(ct.pos.score);
                        p.digit = Some(h.amount);
                    }
                    per.push(p);
                }
            }
        }
    }
    per
}

/// 掛ける段：払う人 1 人あたりの枚数（足す段の全部の和）に、1 ＋ 牌の効き所「祝儀を掛ける」の量の和（効果 7 なら枚数）を掛ける。
/// 掛けて増えた分を内訳 `tile_mul` に足す
fn chips_mul(per: &mut Vec<Per>, tiles: Option<&ChipTiles>) {
    let Some(ct) = tiles else { return };
    let hits = ct.table.site_hits(Site::ChipsMul, ct.tiles, &ct.pos);
    let mul: u32 = hits.iter().map(|h| h.amount).sum();
    if mul == 0 {
        return;
    }
    let total: u32 = per.iter().map(|p| p.count).sum();
    let kind = hits
        .first()
        .and_then(|h| info_of(h.id))
        .map_or("tile_mul", |i| i.chip_kind);
    let mut p = Per::new(kind, total * mul, None);
    p.mul = Some(1 + mul);
    per.push(p);
}

/// 払う人ごとに動かす（ロンは放銃者、ツモは和了者のほかの全員が、内訳ごとに `count` を払う）
fn settle(n: u8, w: u8, loser: Option<u8>, per: Vec<Per>) -> (Vec<i32>, Vec<ChipItem>) {
    let payers: Vec<u8> = match loser {
        Some(l) => vec![l],
        None => (0..n).filter(|&s| s != w).collect(),
    };
    let mut deltas = vec![0i32; usize::from(n)];
    let mut items = Vec::new();
    for p in per {
        if p.count == 0 {
            continue;
        }
        for &ps in &payers {
            deltas[usize::from(ps)] -= p.count as i32;
            deltas[usize::from(w)] += p.count as i32;
        }
        items.push(ChipItem {
            seat: w,
            kind: p.kind,
            count: p.count,
            pai: p.pai,
            mul: p.mul,
            score: p.score,
            digit: p.digit,
        });
    }
    (deltas, items)
}

/// 祝儀の枚数の点数換算（表示用。牌譜の `scores` には混ぜない、LOG_FORMAT §4.5）。
pub fn chips_to_points(rules: &Rules, chips: i32) -> i32 {
    chips * rules.chips.values.point_value
}
