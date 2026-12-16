//! フィーバーの打ち方（段 F1-5a の区切り 4）。発動の条件（`fever.*`）のあるルールだけで、[`crate::RuleBot`] が使う。
//!
//! - 聴牌：立直できる打牌のうち、「見えていない待ちの枚数 × 発動の重み」が一番大きいもの
//! - 打牌：シャンテン数が最小のもののうち、「受け入れの枚数 × 手の中の、一番多い種類の 7 の枚数の重み」が一番大きいもの
//!   （発動は同じ種類の 7 が 3 枚以上なので、7m・7p・7s を合わせた枚数では数えない。オーナー 2026-12-17）
//! - 鳴き：7 がある・抜きの条件がそろった門前の手は、ポンしない（鳴くと立直できない）
//! - 押し引き：ほかの人の立直に、同じ種類の 7 が 2 枚以上・抜きの条件がそろった門前の手は、2 シャンテンまで降りない
//!
//! 発動の条件はエンジンの `Kyoku::fever_trigger` と同じ数え方を、自分の手と自分の抜きだけで見積もる。発動したかはエンジンが決める。
//! フィーバー中は、ほかの席はツモ切りだけ・本人の和了は自動なので、選ぶことがない。

use mj_core::action::Action;
use mj_core::agari::{self, Forms};
use mj_core::kyoku::{Meld, MeldKind};
use mj_core::rules::{FeverRules, Rules};
use mj_core::shanten::ShantenCalc;
use mj_core::tile::KindCounts;

use crate::{PublicView, isolation};

/// 7m・7p・7s
const SEVENS: [usize; 3] = [6, 15, 24];

/// 打ち方の値（対局で測って決めた。FEVER_RULES_PLAN §17）
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Params {
    /// 発動する立直の重み（発動しない立直は 1）
    pub fever: f64,
    /// 一番多い種類の 7 が 0〜3 枚以上のときの受け入れの重み（抜きの条件がまだのとき）
    pub sevens: [f64; 4],
    /// 一番多い種類の 7 がこの枚数以上の門前の手はポンしない
    pub closed_sevens: u8,
    /// 一番多い種類の 7 がこの枚数以上（か抜きの条件がそろった）門前の手は、シャンテン数が `push` 以下なら立直に降りない
    pub push_sevens: u8,
    pub push: i8,
}

impl Default for Params {
    fn default() -> Self {
        Self {
            fever: 8.0,
            sevens: [1.0, 1.3, 1.8, 3.0],
            closed_sevens: 1,
            push_sevens: 2,
            push: 2,
        }
    }
}

pub struct FeverPlay {
    pub params: Params,
    rule: FeverRules,
    forms: Forms,
}

impl FeverPlay {
    pub fn of(rules: &Rules) -> Option<Self> {
        rules.fever.enabled().then(|| Self {
            params: Params::default(),
            rule: rules.fever.clone(),
            forms: Forms::of(rules),
        })
    }

    /// 抜いた牌の条件（FS §6 の B）
    fn nuki_ready(&self, view: &PublicView) -> bool {
        let t = &self.rule.trigger_nuki;
        !t.is_empty()
            && t.iter().all(|x| {
                let want = t.iter().filter(|y| *y == x).count();
                usize::from(view.my_nuki[x.kind().index()]) >= want
            })
    }

    /// 手の中（と暗槓）の 7m・7p・7s のうち、一番多い種類の枚数（発動は同じ種類の 7 で数える）
    fn sevens(hand: &KindCounts, melds: &[Meld]) -> u8 {
        let ankan = |i: usize| {
            melds
                .iter()
                .filter(|m| m.kind == MeldKind::Ankan && m.tiles[0].kind().index() == i)
                .map(|m| m.tiles.len() as u8)
                .sum::<u8>()
        };
        SEVENS
            .map(|i| hand[i] + ankan(i))
            .into_iter()
            .max()
            .unwrap_or(0)
    }

    /// 門前の手を鳴かずに残すか
    pub fn stays_closed(&self, view: &PublicView, hand: &KindCounts) -> bool {
        self.nuki_ready(view) || Self::sevens(hand, &[]) >= self.params.closed_sevens
    }

    /// ほかの人の立直に降りずに進むか。`cur` は今のシャンテン数
    pub fn pushes(&self, view: &PublicView, hand: &KindCounts, melds: &[Meld], cur: i8) -> bool {
        cur <= self.params.push
            && melds.iter().all(|m| m.kind == MeldKind::Ankan)
            && (self.nuki_ready(view) || Self::sevens(hand, melds) >= self.params.push_sevens)
    }

    fn left(view: &PublicView, waits: u64) -> f64 {
        agari::mask_kinds(waits)
            .map(|w| f64::from(view.remaining(w.index())))
            .sum()
    }

    /// 門前の打牌・立直。鳴いた手は `None`（フィーバーを考えない打ち方に任せる）
    pub fn discard(
        &self,
        calc: &ShantenCalc,
        view: &PublicView,
        hand: &KindCounts,
        melds: &[Meld],
        ch: &[Action],
    ) -> Option<Action> {
        if melds.iter().any(|m| m.kind != MeldKind::Ankan) {
            return None;
        }
        let p = &self.params;
        let n = melds.len() as u8;
        let nuki = self.nuki_ready(view);
        let after = |k: usize| {
            let mut c = *hand;
            c[k] -= 1;
            c
        };
        let fires = |c: &KindCounts| {
            nuki || (self.rule.trigger_sevens > 0
                && Self::sevens(c, melds) >= self.rule.trigger_sevens)
        };
        // 立直できるなら、待ちの枚数と発動で選ぶ
        let mut best: Option<(Action, f64, u8)> = None;
        for a in ch {
            let Action::Reach { tile, .. } = a else {
                continue;
            };
            let k = tile.kind().index();
            let c = after(k);
            let left = Self::left(view, self.forms.waits(&c, true));
            let score = left * if fires(&c) { p.fever } else { 1.0 };
            let iso = isolation(hand, k);
            if left > 0.0 && best.is_none_or(|(_, b, i)| (score, iso) > (b, i)) {
                best = Some((*a, score, iso));
            }
        }
        if let Some((a, ..)) = best {
            return Some(a);
        }
        // 打牌：受け入れと、一番多い種類の 7 の枚数
        let cands: Vec<(Action, usize, i8)> = ch
            .iter()
            .filter_map(|a| match a {
                Action::Dahai { tile, .. } => {
                    let k = tile.kind().index();
                    Some((*a, k, calc.shanten(&after(k), n)))
                }
                _ => None,
            })
            .collect();
        let best_s = cands.iter().map(|c| c.2).min()?;
        let mut best: Option<(Action, f64, u8)> = None;
        for (a, k, s) in cands {
            if s != best_s {
                continue;
            }
            let c = after(k);
            let ukeire: f64 = calc
                .improving_kinds(&c, n)
                .iter()
                .map(|t| f64::from(view.remaining(t.index())))
                .sum();
            let w = if nuki {
                1.0
            } else {
                p.sevens[usize::from(Self::sevens(&c, melds).min(3))]
            };
            let (score, iso) = (ukeire * w, isolation(hand, k));
            if best.is_none_or(|(_, b, i)| (score, iso) > (b, i)) {
                best = Some((a, score, iso));
            }
        }
        best.map(|(a, ..)| a)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use mj_core::rules::presets;
    use mj_core::tile::{Tile, kind_counts};

    fn hand(s: &str) -> KindCounts {
        let v: Vec<Tile> = s.split(' ').map(|t| t.parse().expect("tile")).collect();
        kind_counts(&v)
    }

    fn view(hand: &KindCounts) -> PublicView {
        PublicView {
            seat: 0,
            n: 3,
            oya: 0,
            bakaze: 27,
            discards: vec![Vec::new(); 3],
            riichi_at: vec![None; 3],
            passed_after_riichi: vec![[false; 34]; 3],
            visible: *hand,
            my_nuki: [0; 34],
        }
    }

    fn play() -> FeverPlay {
        FeverPlay::of(&presets::fever_sanma()).expect("fever rules")
    }

    #[test]
    fn only_rules_with_fever_use_it() {
        for r in [
            presets::tenhou_sanma(),
            presets::mjsoul_sanma(),
            presets::test_yonma(),
        ] {
            assert!(FeverPlay::of(&r).is_none());
        }
        assert!(FeverPlay::of(&presets::fever_sanma()).is_some());
    }

    /// 7 を切れば両面（3s・6s、8 枚）、4s を切れば嵌張（6s、4 枚）で 7s が 3 枚残る：発動する方を選ぶ。抜きで発動するなら広い方。
    /// 7 が種類をまたいで 3 枚（7p 7p 7s）なら、どちらも発動しないので広い方
    #[test]
    fn riichi_prefers_the_fever_over_a_wider_wait() {
        let h = hand("1p 2p 3p E E E S S 7s 7s 7s 4s 5s S");
        let calc = ShantenCalc::new(presets::fever_sanma().tiles.manzu);
        let reach = |t: &str| Action::Reach {
            tile: t.parse().expect("tile"),
            tsumogiri: false,
        };
        let ch = [reach("4s"), reach("7s")];
        let mut v = view(&h);
        let f = play();
        assert_eq!(f.discard(&calc, &v, &h, &[], &ch), Some(reach("4s")));
        let across = hand("1p 2p 3p E E E S S S 7p 7p 4s 5s 7s");
        let w = view(&across);
        assert_eq!(f.discard(&calc, &w, &across, &[], &ch), Some(reach("7s")));
        for (i, n) in [(0, 2), (2, 1), (4, 1)] {
            v.my_nuki[i] = n; // 1m 2 枚・フィ萬・バ萬
        }
        assert_eq!(f.discard(&calc, &v, &h, &[], &ch), Some(reach("7s")));
    }

    #[test]
    fn calls_and_folding_depend_on_the_trigger() {
        let f = play();
        let none = hand("1p 2p 3p E E S S 4p 5p 4s 5s 9s 9s");
        let one = hand("1p 2p 3p E E S S 4p 5p 4s 5s 7s 9s");
        let two = hand("1p 2p 3p E E S S 5p 4s 5s 7s 7s 9s");
        let mut v = view(&none);
        assert!(!f.stays_closed(&v, &none) && f.stays_closed(&v, &one));
        assert!(!f.pushes(&v, &one, &[], 1) && f.pushes(&v, &two, &[], 2));
        assert!(!f.pushes(&v, &two, &[], 3));
        // 7p と 7s が 1 枚ずつ：合わせて 2 枚でも、同じ種類は 1 枚
        let across = hand("1p 2p 3p E E S S 7p 5p 4s 5s 7s 9s");
        assert!(!f.pushes(&v, &across, &[], 2));
        for (i, n) in [(0, 2), (2, 1), (4, 1)] {
            v.my_nuki[i] = n;
        }
        assert!(f.stays_closed(&v, &none) && f.pushes(&v, &none, &[], 1));
        v.my_nuki[0] = 1; // 1m が 1 枚では足りない
        assert!(!f.stays_closed(&v, &none) && !f.pushes(&v, &none, &[], 1));
    }
}
