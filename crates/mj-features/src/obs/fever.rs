//! 広い卓（フィーバー）だけの足した配列 `fever_x`（F1-5b の区切り 4、FEVER_RULES_PLAN §20.3・§21.11、OBSERVATION §5.7）。
//! 今の配列に入らない見えている情報だけ。席は自分から見た相対の席、足した牌は番号 37〜43 の順
//! （`7mr`・`7mn`・`7pr`・`7pn`・`7sr`・`7sn`・`Pp`）

use super::*;
use mj_core::rules::KitaTile;

/// `fever_x` の区画と長さ（並びの順）
pub const FEVER_X_SECTIONS: [(&str, usize); 9] = [
    // 席ごと 11：フィーバーリーチを宣言した・その宣言がダブル・フィーバーに入った・そのダブル・和了の回数 / 5・
    // 抜いた 1m / 4・フィ萬 / 2・バ萬 / 2・副露（暗槓も）の赤 7 / 9・虹 7 / 3・白ポッチ。三麻の 4 つ目は 0
    ("seats", 4 * PER_SEAT),
    // 手の中の足した牌の枚数 / ルールの枚数
    ("own_tiles", NEW_CANDS),
    // ツモった牌が足した牌なら one-hot（`policy` の `hand` では、ふつうの 7・白の所にも入る）
    ("drawn", NEW_CANDS),
    // 足した牌の打牌の候補：候補か 7・切った後の（シャンテン数 + 1）/ 8 7・受け入れ / 60 7（`policy` の `discard_candidates` と同じ値）
    ("discard_candidates", 3 * NEW_CANDS),
    // 発動の条件 A：手の中と暗槓の 7m・7p・7s の枚数 / 4
    ("sevens", 3),
    // 抜きドラの条件まで足りない枚数 / 4、今の手の枚数のまま立直すれば発動するか、ダブルか（切る牌を決める前。立直の後は 0）
    ("trigger", 3),
    // 足した牌の見えていない枚数 / ルールの枚数
    ("unseen", NEW_CANDS),
    // アリスでめくって見えた、まだツモ山にある牌のうち、自分が引く枚数（種類ごと / 4）
    ("flipped_mine", NUM_KINDS),
    // そのうち自分の待ち牌の枚数 / 12：自分が引く分、ほかの席が引く分（ほかの席はツモ切りだけなので、ロンできる牌）。
    // 12 は待ちの残り枚数のほかの欄と同じで、上限では切らない（国士無双の 13 面待ちなどで 1 を超えることがある）
    ("flipped_waits", 2),
];

const PER_SEAT: usize = 11;

/// 抜きでの昇格の条件を数える牌（`rules.fever.trigger_nuki` に入りうる牌。並びはこの順）
const NUKI_KINDS: [KitaTile; 4] = [KitaTile::N, KitaTile::M1, KitaTile::Fi, KitaTile::Ba];

/// フィーバーの観測の版 2 の足した配列 `fever_opp` の区画と長さ（Q-学習-5 の答え、オーナー 2026-12-31）。相手の席（自分から見た相対の席 1〜3。
/// 三麻の 3 つ目は 0）ごとに、[`NUKI_KINDS`] の牌ごと：
/// - `nuki_short`：抜きでの昇格の条件（`fever.trigger_nuki`、立直の後の抜きで入る `fever.promote_on_kita`）まで、その牌をあと何枚抜けばよいか / 4
/// - `nuki_short_unseen`：その牌が足りない時（上が 0 でない時）だけ、その牌のまだ見えていない枚数 / 4（自分の手・河・鳴き・抜き・ドラ表示牌の外。足りなければ 0）
///
/// 条件の牌と枚数はルールのキーから読む（フィーバーのルールで決め打ちにしない）。7 での昇格（`trigger_sevens`）は相手の手の中が見えないので入れない
pub const FEVER_OPP_SECTIONS: [(&str, usize); 2] =
    [("nuki_short", 3 * 4), ("nuki_short_unseen", 3 * 4)];

/// `fever_opp` の長さ
pub const FEVER_OPP: usize = 24;

/// `fever_x` の長さ
pub const FEVER_X: usize = 128;

impl Observer {
    /// `policy` は同じ判断の方策の入力（打牌の候補のシャンテン数・受け入れを、もう一度数えずに写す）
    pub(super) fn fever_x(
        &self,
        st: &State,
        seat: u8,
        choices: &[Action],
        policy: &[f32],
    ) -> Vec<f32> {
        let rules = &self.rules;
        let (n, s) = (st.riichi.len(), usize::from(seat));
        let flag = |b: bool| f32::from(u8::from(b));
        let mut f = Vec::with_capacity(FEVER_X);
        for r in 0..4 {
            if r >= n {
                f.extend([0.0; PER_SEAT]);
                continue;
            }
            let p = (s + r) % n;
            let fever = st.fever.filter(|x| usize::from(x.seat) == p);
            let nuki = |t: KitaTile| f32::from(st.nuki[p][t.kind().index()]);
            let [red, rainbow] = st.meld_sevens[p];
            f.extend([
                flag(st.declared[p].is_some()),
                flag(st.declared[p] == Some(true)),
                flag(fever.is_some()),
                flag(fever.is_some_and(|x| x.double)),
                fever.map_or(0.0, |x| f32::from(x.wins) / 5.0),
                nuki(KitaTile::M1) / 4.0,
                nuki(KitaTile::Fi) / 2.0,
                nuki(KitaTile::Ba) / 2.0,
                f32::from(red) / 9.0,
                f32::from(rainbow) / 3.0,
                f32::from(st.meld_pocchi[p]),
            ]);
        }
        let share = |x: u8, i: usize| f32::from(x) / f32::from(self.new_copies[i].max(1));
        f.extend((0..NEW_CANDS).map(|i| share(st.own_new[i], i)));
        let drawn = st.drawn.and_then(new_tile_slot);
        f.extend((0..NEW_CANDS).map(|i| flag(drawn == Some(i))));
        let mut cand = [0f32; 3 * NEW_CANDS];
        for a in choices {
            if let Action::Dahai { tile, .. } = a
                && let Some(i) = new_tile_slot(*tile)
            {
                for j in 0..3 {
                    cand[j * NEW_CANDS + i] =
                        policy[N_HAND + N_SELF + j * NUM_TILES + tile_index(*tile)];
                }
            }
        }
        f.extend(cand);
        for k in [6, 15, 24] {
            let ankan = st
                .own_sets
                .iter()
                .any(|x| x.kind == OpenKind::Ankan && x.tile.index() == k);
            f.push(f32::from(st.own[k] + if ankan { 4 } else { 0 }) / 4.0);
        }
        let want = &rules.fever.trigger_nuki;
        let short: usize = [KitaTile::N, KitaTile::M1, KitaTile::Fi, KitaTile::Ba]
            .iter()
            .map(|t| {
                let need = want.iter().filter(|x| *x == t).count();
                need.saturating_sub(usize::from(st.nuki[s][t.kind().index()]))
            })
            .sum();
        f.push(short as f32 / 4.0);
        let trigger = if st.riichi[s] {
            None
        } else {
            let v = self.view_of(st, seat);
            v.fever_if_riichi(rules, &v.hand, &v.sets)
        };
        f.extend([flag(trigger.is_some()), flag(trigger == Some(true))]);
        f.extend((0..NEW_CANDS).map(|i| {
            let seen = st.visible_new[i] + st.own_new[i];
            share(self.new_copies[i].saturating_sub(seen), i)
        }));
        let mut mine = [0u8; NUM_KINDS];
        let mut waits = [0u8; 2];
        let next = (st.last_turn + 1) % n as u8;
        for (p, t) in st.flipped.left(&st.wall, next, n as u8) {
            let k = t.kind().index();
            mine[k] += u8::from(p == seat);
            waits[usize::from(p != seat)] += (st.own_waits >> k & 1) as u8;
        }
        f.extend(mine.map(|x| f32::from(x) / 4.0));
        f.extend(waits.map(|x| f32::from(x) / 12.0));
        debug_assert_eq!(f.len(), FEVER_X);
        f
    }
}

impl Observer {
    /// `fever_opp`（[`FEVER_OPP_SECTIONS`]）
    pub(super) fn fever_opp(&self, st: &State, seat: u8) -> Vec<f32> {
        let n = st.riichi.len();
        let want = &self.rules.fever.trigger_nuki;
        let need = |t: &KitaTile| want.iter().filter(|x| *x == t).count() as u8;
        let mut seen = st.visible;
        for (k, x) in seen.iter_mut().enumerate() {
            *x += st.own[k];
        }
        let mut short = [0f32; 3 * 4];
        let mut unseen = [0f32; 3 * 4];
        for r in 1..4 {
            if r >= n {
                continue;
            }
            let p = (usize::from(seat) + r) % n;
            for (j, t) in NUKI_KINDS.iter().enumerate() {
                let k = t.kind().index();
                let miss = need(t).saturating_sub(st.nuki[p][k]);
                let i = (r - 1) * 4 + j;
                short[i] = f32::from(miss) / 4.0;
                if miss > 0 {
                    unseen[i] = f32::from(self.kind_copies[k].saturating_sub(seen[k])) / 4.0;
                }
            }
        }
        let mut f = Vec::with_capacity(FEVER_OPP);
        f.extend(short);
        f.extend(unseen);
        debug_assert_eq!(f.len(), FEVER_OPP);
        f
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sections_fill_fever_opp() {
        let n: usize = FEVER_OPP_SECTIONS.iter().map(|s| s.1).sum();
        assert_eq!(n, FEVER_OPP);
    }

    #[test]
    fn sections_fill_fever_x() {
        let n: usize = FEVER_X_SECTIONS.iter().map(|s| s.1).sum();
        assert_eq!(n, FEVER_X);
    }
}
