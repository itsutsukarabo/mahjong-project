//! フィーバーに入る場合の見込み（CURRICULUM_V2 §16 の 4 の続き、案 3。オーナー 2026-12-20）：フィーバー立直を宣言したら、山がなくなる
//! までに何回和了し、合計で何点動くかを、見えている情報（自分の手・見えた牌・山の残りの枚数）だけから出す。
//!
//! 版 3 の打点の見込みの欄（翻 ÷ 10）は「次の 1 回の和了だけを見た下限」。フィーバーの人は山がなくなるまで何度でも和了し（局は続く、
//! 待ちも変わらない、フリテンにならない。FS §6）、1 局戦では点がそのまま結果なので、フィーバー立直の判断ではこの合計が効く。
//!
//! 数え方（どれも［近似］の所は関数の説明に書く）
//! - 引く順：宣言牌の後、ほかの 2 人 → 自分 → … の順に通常のツモが `live_remaining` 枚。ほかの人はツモ切りしかしない（FS §6）ので、
//!   ほかの人が待ちの牌を引けば必ず打たれて自分のロン（自動）、自分が引けばツモ（自動）
//! - 1 枚ごとの和了の確率：待ちの牌の見えない枚数 ÷ 見えない枚数（使う牌の種類だけ、フィ萬・バ萬は 2 枚）。
//!   **ツモ切りで見えた牌が戻る分は入れない**：引いた牌が後で見えても、和了の回数の期待値は「引く枚数 × 待ちの牌の割合」の和で、
//!   偏らない（ほかの 2 人の手の牌も、山と同じ割合で待ちの牌を含むとみる）
//!   この前提（見えない牌を一様と見る）は、見込みの高い区分で多めに出る（12,000 対局で [3,5) が 3.86 対 3.56。FEVER_RULES_PLAN §26）。
//!   一様の前提のままにする（D-169、オーナー 2026-12-21）。式そのものは本当のツモ山の数で確かめる（[`SeatView::fever_outlook_with_counts`]）
//! - 少なく出ないように足すもの：自分が抜きドラの牌・暗槓できる牌を引いたときの補充の嶺上牌（自動の抜き・暗槓。嶺上牌の残りで上限）、
//!   白ポッチ（`pocchi.auto_tsumo_after_riichi`）とダブルフィーバーの三元牌（`fever.double_sangen_as_pocchi`）のツモの和了
//! - 1 回の点：待ちの牌ごとにエンジンの和了の評価（赤 7・虹 7・抜きドラを含む）。一発（宣言から自分のツモまでの 3 枚）・海底／河底（最後の
//!   1 枚）・嶺上開花（補充の嶺上牌）を付ける。裏ドラは [`SeatView::ura_outlook`] と同じ期待翻（表示牌 1 枚ごとに 4 翻で切る）
//! - アリス（FS §4）：めくる牌は見えない牌の割合で出るとする［近似］。1 枚あたりのヒットの期待値 h、転落の判定で外れる確率 m、
//!   転落カウントの初めの値 r（手の虹 7）、めくれる数 L（⌊和了の時の通常のツモの残り ÷ 2⌋）で、E[ヒット] ＝ h × Σ_{i<L} P(Bin(i, m) ≤ r)。
//!   i 枚目の次をめくるかは、それまでの外れの数だけで決まるので、パターン A・B・C のどれも同じ式（止まる 1 枚のヒットも数える）。
//!   一発ツモのパターン B（白ポッチそのものなら A）は最初の自分のツモだけ
//! - 聴牌賞：和了が 0 回の確率 × `tenpai_bonus_each` × 2 人。レーキ：和了の回数の分布で E[`of_fever_wins`]（0 回なら聴牌賞へのレーキ）

use super::*;
use crate::alice::{Judge, matches};
use crate::rules::{AliceMode, Scoring};
use crate::wall_layout::WallTracker;

/// フィーバーに入る場合の見込み（[`SeatView::fever_outlook`]）
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct FeverOutlook {
    /// 山がなくなるまでの和了の回数の期待値
    pub wins: f32,
    /// フィーバーの人の点の動きの期待値（和了の点・アリス・聴牌賞 − レーキ）
    pub points: f32,
}

/// 1 回の試し（1 枚のツモ）
struct Trial {
    /// 和了する確率
    p: f64,
    /// 和了したときの点の期待値
    points: f64,
}

/// Σ_{i<l} P(Bin(i, m) ≤ r)：アリスで i ＋ 1 枚目をめくる確率の和
fn flips_expected(l: usize, m: f64, r: u32) -> f64 {
    // dist[c] ＝ これまでの外れが c 回の確率（c ≤ r。r ＋ 1 回目で止まる）
    let r = r as usize;
    let mut dist = vec![0f64; r + 1];
    dist[0] = 1.0;
    let mut total = 0.0;
    for _ in 0..l {
        let go: f64 = dist.iter().sum();
        if go <= 0.0 {
            break;
        }
        total += go;
        for c in (0..=r).rev() {
            let stay = dist[c] * (1.0 - m);
            let from = if c > 0 { dist[c - 1] * m } else { 0.0 };
            dist[c] = stay + from;
        }
    }
    total
}

impl SeatView {
    /// フィーバーに入る場合の見込み。`self` は立直の宣言牌を切った後の手（13 枚形。[`Self::after_discard`]）、`riichi` はその立直の種類、
    /// `double` はダブルフィーバーか（[`Self::fever_if_riichi`]）、`wall` は今の山の進み（宣言牌を切る前でも後でも同じ）。
    /// `han_linear` の三麻で、フィーバーのあるルールだけ（ほかは None）。立直できる形か・フィーバーになるかは見ない（呼ぶ側）。
    ///
    /// ［近似］の所：めくる牌・引く牌の種類は見えない牌の割合で出る（戻さずに引く分を入れない。期待値は偏らない）／補充の嶺上牌は
    /// 自分のツモごとに期待枚数を足す（嶺上牌の残りで上限）／暗槓できるかは「3 枚持っていて待ちでない種類」／白ポッチの和了牌は点の高い
    /// 待ち（裏ドラ・アリスの比べはしない）／白ポッチがもう見えたかは見ない（白の見えない枚数 × 白ポッチの割合）／本場は数えない／
    /// 0 回のときのレーキは聴牌賞だけを収入とする
    pub fn fever_outlook(
        &self,
        rules: &Rules,
        riichi: RiichiKind,
        double: bool,
        wall: &WallTracker,
    ) -> Option<FeverOutlook> {
        // 見えない枚数（種類ごとの牌の枚数はルールから：[`Self::unseen`]。使わない種類は 0、フィ萬・バ萬は 2 枚）。
        // 見えない牌は、ほかの人の手にも山と同じ割合で入っているとみる（見えない牌を一様と見る欄の全部と同じ前提。D-169、オーナー 2026-12-21）
        self.fever_outlook_with_counts(rules, riichi, double, wall, &self.unseen().map(u32::from))
    }

    /// [`Self::fever_outlook`] の式を、引く牌の種類ごとの枚数 `counts` で数える（見えない枚数の代わり）。
    /// 式そのものを確かめるテストが、本当の山（宣言の時のツモ山の残り）の牌の数を入れるためのもの。観測には使わない
    /// （見えている情報だけの値は [`Self::fever_outlook`]。テストを「式」と「見えている情報だけの偏り」に分けた、オーナー 2026-12-21）。
    /// 裏ドラの期待翻だけは、どちらも見えない枚数で数える
    pub fn fever_outlook_with_counts(
        &self,
        rules: &Rules,
        riichi: RiichiKind,
        double: bool,
        wall: &WallTracker,
        counts: &[u32; NUM_KINDS],
    ) -> Option<FeverOutlook> {
        if !rules.fever.enabled()
            || rules.points.scoring != Scoring::HanLinear
            || rules.table.num_players != 3
        {
            return None;
        }
        let hand = self.hand;
        let waits = agari::Forms::of(rules).waits(&hand, self.closed);
        let unseen = *counts;
        let total: u32 = unseen.iter().sum();
        if total == 0 {
            return Some(FeverOutlook::default());
        }
        let q = |k: usize| f64::from(unseen[k]) / f64::from(total);
        let in_waits = |k: usize| waits >> k & 1 == 1;
        let wait_units: u32 = (0..NUM_KINDS)
            .filter(|&k| in_waits(k))
            .map(|k| unseen[k])
            .sum();
        // 自分のツモだけで和了になる、待ちでない牌：白ポッチ・ダブルの三元牌（(種類, 見えない枚数のうち和了になる割合)）
        let mut extra: Vec<(usize, f64)> = Vec::new();
        for k in 31..34 {
            if in_waits(k) {
                continue;
            }
            if double && rules.fever.double_sangen_as_pocchi {
                extra.push((k, 1.0));
            } else if k == 31 && rules.pocchi.auto_tsumo_after_riichi && rules.tiles.pocchi > 0 {
                let copies = self.copies[31];
                extra.push((k, f64::from(rules.tiles.pocchi) / f64::from(copies.max(1))));
            }
        }
        let extra_p: f64 = extra.iter().map(|&(k, f)| q(k) * f).sum();
        let p_ron = f64::from(wait_units) / f64::from(total);
        let p_tsumo = p_ron + extra_p;
        // 補充の嶺上牌：自分が抜きドラの牌か暗槓できる牌を引く確率
        let nuki = super::nuki_kinds(rules);
        let pull_p: f64 = (0..NUM_KINDS)
            .filter(|&k| nuki >> k & 1 == 1 || (hand[k] == 3 && !in_waits(k)))
            .map(q)
            .sum();
        let live = wall.live_remaining();
        let own_draws = live / 3;
        // 自分のツモ 1 回あたりの補充の嶺上牌の期待枚数（続けて引く分も。嶺上牌の残りで上限）
        let per_draw = if pull_p < 1.0 {
            pull_p / (1.0 - pull_p)
        } else {
            0.0
        };
        let cap = wall.rinshan_left() as f64;
        let per_draw = if own_draws > 0 {
            per_draw.min(cap / own_draws as f64)
        } else {
            0.0
        };

        // 点：翻 → 和了した人の受け取り（ロンは 1 人から、ツモは 2 人から）
        let payers = 2.0;
        let han_points = |tsumo: bool| -> f64 {
            if tsumo {
                f64::from(rules.points.tsumo_each_per_han) * payers
            } else {
                f64::from(rules.points.ron_per_han)
            }
        };
        let hit_points = |tsumo: bool| -> f64 {
            if tsumo {
                f64::from(rules.points.tsumo_each_per_hit) * payers
            } else {
                f64::from(rules.points.ron_per_hit)
            }
        };
        let sit = |tsumo: bool, ippatsu: bool, last: bool, rinshan: bool| WinSituation {
            haitei: tsumo && last,
            houtei: !tsumo && last,
            rinshan,
            chankan: false,
            first_draw: false,
            ippatsu,
            riichi,
            pao: Vec::new(),
        };
        // 待ちの牌 w・ツモか・状況での翻（役がなければ None）
        let han_of =
            |w: usize, tsumo: bool, ippatsu: bool, last: bool, rinshan: bool| -> Option<f64> {
                let wk = TileKind::new(w as u8).expect("kind");
                let s = sit(tsumo, ippatsu, last, rinshan);
                self.win_eval_in(rules, &hand, wk, tsumo, riichi, 0, Some(&s), &[])
                    .map(|r| r.base as f64)
            };
        // 裏ドラの期待翻（待ち・ツモかごと）
        let ura_of = |w: usize, tsumo: bool| -> f64 {
            if !rules.dora.ura {
                return 0.0;
            }
            self.ura_han_expected(
                rules,
                &hand,
                TileKind::new(w as u8).expect("kind"),
                tsumo,
                riichi,
            )
        };
        // アリスの手牌（手・和了牌・暗槓・抜きドラ）の種類ごとの枚数
        let fi_ba = rules.tiles.manzu == crate::rules::Manzu::OnesSevensFiBa;
        let mut base_hand = hand;
        for s in &self.sets {
            if s.kind == OpenKind::Ankan {
                base_hand[s.tile.index()] += 4;
            }
        }
        for (k, n) in self.nuki().iter().enumerate() {
            base_hand[k] += n;
        }
        let rainbow: u32 = self.ext.rainbow_sevens.iter().map(|&x| u32::from(x)).sum();
        let alice_on = rules.alice.enabled;
        // 和了牌 w・判定の種類・めくれる数 l でのヒットの期待値
        let alice = |w: usize, mode: AliceMode, l: usize| -> f64 {
            if !alice_on || l == 0 {
                return 0.0;
            }
            let mut h = base_hand;
            h[w] += 1;
            let count = |judge: Judge, f: usize| -> u32 {
                let fk = TileKind::new(f as u8).expect("kind");
                (0..NUM_KINDS)
                    .filter(|&t| {
                        h[t] > 0 && matches(judge, fk, TileKind::new(t as u8).expect("kind"), fi_ba)
                    })
                    .map(|t| u32::from(h[t]))
                    .sum()
            };
            let (mut hit, mut miss) = (0.0, 0.0);
            for f in (0..NUM_KINDS).filter(|&f| unseen[f] > 0) {
                hit += q(f) * f64::from(count(mode.hit(), f));
                if count(mode.fall(), f) == 0 {
                    miss += q(f);
                }
            }
            hit * flips_expected(l, miss, rainbow)
        };
        // 1 回の和了の点の期待値（ツモか、一発か、最後の 1 枚か、補充の嶺上牌か、めくれる数）
        let ippatsu_ok = rules.dora.ippatsu;
        let win_points = |tsumo: bool, ippatsu: bool, last: bool, rinshan: bool, l: usize| -> f64 {
            let ippatsu = ippatsu && ippatsu_ok;
            let mode_of =
                |pocchi: bool| crate::alice::mode_for(&rules.alice, tsumo, ippatsu, pocchi);
            let (mut acc, mut wsum) = (0.0, 0.0);
            let mut best: Option<(f64, usize)> = None;
            for w in (0..NUM_KINDS).filter(|&w| in_waits(w)) {
                let Some(han) = han_of(w, tsumo, ippatsu, last, rinshan) else {
                    continue;
                };
                let pts = (han + ura_of(w, tsumo)) * han_points(tsumo);
                if best.is_none_or(|(b, _)| pts > b) {
                    best = Some((pts, w));
                }
                if unseen[w] == 0 {
                    continue;
                }
                let c = f64::from(unseen[w]);
                acc += c * (pts + alice(w, mode_of(false), l) * hit_points(tsumo));
                wsum += c;
            }
            // 白ポッチ・ダブルの三元牌（ツモだけ）：和了牌は点の高い待ち
            if tsumo && let Some((pts, w)) = best {
                for &(k, f) in &extra {
                    let c = f64::from(unseen[k]) * f;
                    if c == 0.0 {
                        continue;
                    }
                    // 白ポッチそのものの一発ツモはパターン A、ダブルの三元牌はふつうの牌（FS §6 の最後の注）
                    let real_pocchi = !double || !rules.fever.double_sangen_as_pocchi;
                    acc += c * (pts + alice(w, mode_of(real_pocchi), l) * hit_points(true));
                    wsum += c;
                }
            }
            if wsum > 0.0 { acc / wsum } else { 0.0 }
        };

        let mut trials: Vec<Trial> = Vec::new();
        for j in 1..=live {
            let tsumo = j % 3 == 0;
            let last = j == live;
            // 一発：宣言牌の後、自分のツモまで（ほかの人の 2 枚と自分の 1 枚）
            let ippatsu = j <= 3;
            let l = (live - j) / 2;
            let p = if tsumo { p_tsumo } else { p_ron };
            trials.push(Trial {
                p,
                points: win_points(tsumo, ippatsu, last, false, l),
            });
            if tsumo && per_draw > 0.0 {
                // 補充の嶺上牌（嶺上開花。通常のツモの残りは変わらない）
                trials.push(Trial {
                    p: (per_draw * p_tsumo).min(1.0),
                    points: win_points(true, false, false, true, l),
                });
            }
        }
        // 和了の回数の分布（試しごとに独立とする［近似］）
        let mut dist = vec![1.0f64];
        for t in &trials {
            let mut next = vec![0.0; dist.len() + 1];
            for (c, &pr) in dist.iter().enumerate() {
                next[c] += pr * (1.0 - t.p);
                next[c + 1] += pr * t.p;
            }
            dist = next;
        }
        let wins: f64 = trials.iter().map(|t| t.p).sum();
        let mut points: f64 = trials.iter().map(|t| t.p * t.points).sum();
        let bonus = f64::from(rules.fever.tenpai_bonus_each) * payers;
        let p0 = dist[0];
        points += p0 * bonus;
        let rake: f64 = dist
            .iter()
            .enumerate()
            .map(|(c, &pr)| {
                let r = if c == 0 {
                    rules.rake.of_income(bonus as i32)
                } else {
                    rules.rake.of_fever_wins(c.min(255) as u8)
                };
                pr * f64::from(r)
            })
            .sum();
        points -= rake;
        Some(FeverOutlook {
            wins: wins as f32,
            points: points as f32,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::flips_expected;

    #[test]
    fn flips_follow_the_fall_count() {
        // 外れない（m = 0）なら L 枚全部めくる。必ず外れる（m = 1）なら r ＋ 1 枚
        assert_eq!(flips_expected(5, 0.0, 0), 5.0);
        assert_eq!(flips_expected(5, 1.0, 0), 1.0);
        assert_eq!(flips_expected(5, 1.0, 2), 3.0);
        // r = 0、m = 0.5：1 ＋ 0.5 ＋ 0.25
        assert!((flips_expected(3, 0.5, 0) - 1.75).abs() < 1e-12);
        assert_eq!(flips_expected(0, 0.5, 1), 0.0);
    }
}
