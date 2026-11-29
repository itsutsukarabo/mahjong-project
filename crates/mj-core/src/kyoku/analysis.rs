//! 局面の分析（学習の観測と計測に使う、席から見た情報だけの計算。D-083〜D-085）。
//!
//! 局の状態を変えない問い合わせだけを置く。和了の判定・役・点数は `yaku::evaluate`（エンジンと同じ）で求める。
//! 「見えない牌」は、その席から見て所在の分からない牌（4 − 自分の手牌・全員の河・副露（鳴いた牌は河で数える）・
//! 北抜き・めくれたドラ表示牌）。他家の手牌と山の区別はしない。

use super::*;
use crate::shanten::ShantenCalc;

/// 聴牌の形の待ちの情報（席から見た見えない牌で数える）
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct WaitInfo {
    /// 待ちの牌の種類の数
    pub kinds: u8,
    /// 待ちの牌の見えない枚数の合計（0 は空聴）
    pub remaining: u8,
    /// そのうち、立直しなくてもロンで役が付く待ちの見えない枚数（ダマで和了できる枚数）
    pub dama_remaining: u8,
    /// ダマでロンしたときの点数（待ちの牌の見えない枚数で重み付けした平均。役のない待ちは 0 として数える）
    pub dama_points: f32,
    /// 立直してロンしたときの点数（一発・裏ドラを除く、同じ平均。門前でなければ 0）
    pub riichi_points: f32,
}

/// ポンの先読み（ポンした後、切れる牌の中で一番良いもの（シャンテン数が小さく、同じなら受け入れが多い）を切ったとき）
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct PonLook {
    pub shanten: i8,
    /// 次にシャンテン数が下がる牌の見えない枚数
    pub ukeire: u8,
    /// 聴牌なら待ちの見えない枚数（聴牌でなければ 0）
    pub wait_remaining: u8,
    /// 役が確定している（このポンか、すでにある副露が役牌）
    pub yaku_fixed: bool,
}

/// 手の今の形（13枚形ならその形、14枚形なら一番良い打牌の後）
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Shape {
    pub shanten: i8,
    pub ukeire: u8,
}

impl Kyoku {
    /// 席 `seat` から見えない牌の枚数（種類ごと）
    pub fn unseen_counts(&self, seat: u8) -> KindCounts {
        let mut seen = self.players[usize::from(seat)].c;
        for p in &self.players {
            for t in &p.discards {
                seen[t.kind().index()] += 1;
            }
            for m in &p.melds {
                // 鳴いた牌は河で数えているので、手から出した牌だけ（暗槓は4枚とも）
                let mut skip = m.called;
                for t in &m.tiles {
                    if skip == Some(*t) {
                        skip = None;
                        continue;
                    }
                    seen[t.kind().index()] += 1;
                }
            }
            seen[NORTH] += p.kita;
        }
        for t in &self.dora_indicators[..self.revealed] {
            seen[t.kind().index()] += 1;
        }
        let mut out = [0u8; NUM_KINDS];
        for k in 0..NUM_KINDS {
            out[k] = 4u8.saturating_sub(seen[k]);
        }
        out
    }

    fn yakuhai_kind(&self, seat: u8, k: TileKind) -> bool {
        k.index() >= 31 || k == self.bakaze_kind() || k == self.jikaze(seat)
    }

    /// 13枚形の手 `hand`（副露は `sets`、門前か `closed`）が聴牌なら待ちの情報
    fn wait_info_with(
        &self,
        seat: u8,
        hand: &KindCounts,
        sets: &[OpenSet],
        closed: bool,
        unseen: &KindCounts,
    ) -> Option<WaitInfo> {
        let waits = agari::waits(hand, closed);
        if waits == 0 {
            return None;
        }
        let p = &self.players[usize::from(seat)];
        let dora = self.dora_kinds();
        let oya = seat == self.oya;
        let points = |w: TileKind, riichi: RiichiKind| -> i64 {
            let mut h = *hand;
            h[w.index()] += 1;
            let input = WinInput {
                rules: &self.rules,
                hand: h,
                win_tile: w,
                sets,
                tsumo: false,
                riichi,
                ippatsu: false,
                haitei: false,
                houtei: false,
                rinshan: false,
                chankan: false,
                first_draw: false,
                oya,
                bakaze: self.bakaze_kind(),
                jikaze: self.jikaze(seat),
                dora_indicators: &dora,
                ura_indicators: &[],
                aka: p.aka_total(),
                kita: p.kita,
            };
            match yaku::evaluate(&input) {
                Some(r) if r.yakuman > 0 || r.yaku_han() > 0 => {
                    yaku::round_up_100(r.base * if oya { 6 } else { 4 })
                }
                _ => 0,
            }
        };
        let mut info = WaitInfo::default();
        let (mut dama_sum, mut riichi_sum) = (0i64, 0i64);
        for w in agari::mask_kinds(waits) {
            let n = unseen[w.index()];
            info.kinds += 1;
            info.remaining += n;
            let d = points(w, RiichiKind::None);
            if d > 0 {
                info.dama_remaining += n;
            }
            dama_sum += d * i64::from(n);
            if closed {
                riichi_sum += points(w, RiichiKind::Single) * i64::from(n);
            }
        }
        if info.remaining > 0 {
            info.dama_points = dama_sum as f32 / f32::from(info.remaining);
            info.riichi_points = riichi_sum as f32 / f32::from(info.remaining);
        }
        Some(info)
    }

    /// 席 `seat` の手（13枚形）が聴牌なら待ちの情報
    pub fn wait_info(&self, seat: u8) -> Option<WaitInfo> {
        let p = &self.players[usize::from(seat)];
        let unseen = self.unseen_counts(seat);
        self.wait_info_with(seat, &p.c, &p.sets(), p.closed(), &unseen)
    }

    /// 席 `seat` の手（ツモの後・鳴いた後の 3n+2 枚形）から `kind` を1枚切ったときの待ちの情報（聴牌でなければ None）
    pub fn discard_wait_info(&self, seat: u8, kind: TileKind) -> Option<WaitInfo> {
        let p = &self.players[usize::from(seat)];
        if p.c[kind.index()] == 0 {
            return None;
        }
        let mut h = p.c;
        h[kind.index()] -= 1;
        let unseen = self.unseen_counts(seat);
        self.wait_info_with(seat, &h, &p.sets(), p.closed(), &unseen)
    }

    fn shape_of(calc: &ShantenCalc, hand: &KindCounts, melds: u8, unseen: &KindCounts) -> Shape {
        let sh = calc.shanten(hand, melds);
        let mut uk = 0u8;
        for k in 0..NUM_KINDS {
            if unseen[k] == 0 || hand[k] >= 4 {
                continue;
            }
            let mut h = *hand;
            h[k] += 1;
            if calc.shanten(&h, melds) < sh {
                uk += unseen[k];
            }
        }
        Shape {
            shanten: sh,
            ukeire: uk,
        }
    }

    /// 席 `seat` の手の今の形（13枚形ならそのまま、3n+2 枚形なら一番良い打牌の後）
    pub fn current_shape(&self, calc: &ShantenCalc, seat: u8) -> Shape {
        let p = &self.players[usize::from(seat)];
        let melds = p.melds.len() as u8;
        let unseen = self.unseen_counts(seat);
        let total: u32 = p.c.iter().map(|&x| u32::from(x)).sum();
        if total % 3 == 1 {
            return Self::shape_of(calc, &p.c, melds, &unseen);
        }
        let mut best: Option<Shape> = None;
        for k in 0..NUM_KINDS {
            if p.c[k] == 0 {
                continue;
            }
            let mut h = p.c;
            h[k] -= 1;
            let s = Self::shape_of(calc, &h, melds, &unseen);
            if best.is_none_or(|b| {
                (s.shanten, std::cmp::Reverse(s.ukeire)) < (b.shanten, std::cmp::Reverse(b.ukeire))
            }) {
                best = Some(s);
            }
        }
        best.unwrap_or_default()
    }

    /// 席 `seat` が `kind` をポンした後の先読み（喰い替えになる同じ種類の打牌は除く）
    pub fn pon_lookahead(&self, calc: &ShantenCalc, seat: u8, kind: TileKind) -> Option<PonLook> {
        let p = &self.players[usize::from(seat)];
        if p.c[kind.index()] < 2 {
            return None;
        }
        let mut h = p.c;
        h[kind.index()] -= 2;
        let melds = p.melds.len() as u8 + 1;
        let unseen = self.unseen_counts(seat);
        let mut sets = p.sets();
        sets.push(OpenSet {
            kind: OpenKind::Pon,
            tile: kind,
        });
        let yaku_fixed = self.yakuhai_kind(seat, kind)
            || p.melds.iter().any(|m| {
                m.is_open() && m.kind != MeldKind::Chi && self.yakuhai_kind(seat, m.tiles[0].kind())
            });
        let mut best: Option<PonLook> = None;
        for k in 0..NUM_KINDS {
            if h[k] == 0 || k == kind.index() {
                continue;
            }
            let mut h2 = h;
            h2[k] -= 1;
            let s = Self::shape_of(calc, &h2, melds, &unseen);
            let wait_remaining = if s.shanten == 0 {
                self.wait_info_with(seat, &h2, &sets, false, &unseen)
                    .map_or(0, |w| w.remaining)
            } else {
                0
            };
            let cand = PonLook {
                shanten: s.shanten,
                ukeire: s.ukeire,
                wait_remaining,
                yaku_fixed,
            };
            let key = |x: &PonLook| {
                (
                    x.shanten,
                    std::cmp::Reverse(x.ukeire),
                    std::cmp::Reverse(x.wait_remaining),
                )
            };
            if best.as_ref().is_none_or(|b| key(&cand) < key(b)) {
                best = Some(cand);
            }
        }
        best
    }

    /// 立直している他家（`seat` 以外）の数と、その全員の現物（河にある牌の種類）のマスク
    pub fn riichi_safe_mask(&self, seat: u8) -> (u8, u64) {
        let mut n = 0u8;
        let mut mask = u64::MAX;
        for (i, p) in self.players.iter().enumerate() {
            if i as u8 == seat || p.riichi.is_none() {
                continue;
            }
            n += 1;
            mask &= p.discard_mask;
        }
        (n, if n == 0 { 0 } else { mask })
    }

    /// 席 `seat` が切った牌の数（巡目の目安）
    pub fn discards_of(&self, seat: u8) -> usize {
        self.players[usize::from(seat)].discards.len()
    }
}

#[cfg(test)]
mod tests {
    use crate::rules::presets;
    use crate::scenario::Scenario;
    use crate::shanten::ShantenCalc;
    use crate::tile::TileKind;

    fn k(s: &str) -> TileKind {
        s.parse::<crate::tile::Tile>().unwrap().kind()
    }

    /// 席1（子、13枚）の手を決めた局
    fn kyoku(seat1: &str, dora: &str) -> super::Kyoku {
        Scenario::new(
            presets::tenhou_sanma(),
            &[
                "1m 1m 1m 9m 9m 9m E E E S S S W",
                seat1,
                "1p 1p 9p 9p 1s 9s 9s C C C F F F",
            ],
        )
        .dora(dora)
        .kyoku()
    }

    #[test]
    fn good_wait_with_pinfu() {
        // 6s・9s の両面、平和：ダマでも和了できる。立直すると 1翻上がる
        let k1 = kyoku("2p 3p 4p 6p 7p 8p 3s 4s 5s 7s 8s 9p 9p", "E");
        let w = k1.wait_info(1).unwrap();
        assert_eq!((w.kinds, w.remaining, w.dama_remaining), (2, 8, 8));
        assert_eq!((w.dama_points, w.riichi_points), (1000.0, 2000.0));
        // 表示牌の 6s が見えているので 6s の残りは 3 枚。ドラ 7s が1枚乗る
        let k2 = kyoku("2p 3p 4p 6p 7p 8p 3s 4s 5s 7s 8s 9p 9p", "6s");
        let w = k2.wait_info(1).unwrap();
        assert_eq!((w.remaining, w.dama_remaining), (7, 7));
        assert_eq!((w.dama_points, w.riichi_points), (2000.0, 3900.0));
    }

    #[test]
    fn shanpon_without_yaku_needs_riichi() {
        // 9p・1s のシャンポン（役なし）：ダマでは和了できない（ダマの残り 0、点数 0）、立直すれば和了できる
        let k1 = kyoku("1p 2p 3p 4p 5p 6p 7s 8s 9s 9p 9p 1s 1s", "E");
        let w = k1.wait_info(1).unwrap();
        assert_eq!((w.kinds, w.remaining, w.dama_remaining), (2, 4, 0));
        assert_eq!(w.dama_points, 0.0);
        assert!(w.riichi_points > 0.0);
        // 1シャンテンでは聴牌の情報はない
        let k2 = kyoku("1p 2p 3p 4p 5p 6p 7s 8s 9s 9p 2s 1s 1s", "E");
        assert!(k2.wait_info(1).is_none());
    }

    #[test]
    fn pon_lookahead_yaku() {
        let k1 = kyoku("P P 5p 5p 2s 3s 6s 7s 1p 2p 4p E W", "8s");
        let calc = ShantenCalc::new(presets::tenhou_sanma().tiles.manzu);
        let now = k1.current_shape(&calc, 1);
        let p = k1.pon_lookahead(&calc, 1, k("P")).unwrap();
        assert!(p.yaku_fixed);
        assert!(p.shanten <= now.shanten);
        let q = k1.pon_lookahead(&calc, 1, k("5p")).unwrap();
        assert!(!q.yaku_fixed);
        // 対子がなければポンの先読みはない
        assert!(k1.pon_lookahead(&calc, 1, k("6s")).is_none());
        // 立直者はいない
        assert_eq!(k1.riichi_safe_mask(1), (0, 0));
    }
}
