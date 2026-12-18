//! 見えている事実（OBS_V3_DESIGN §J.10、オーナー 2026-12-18）：流し満貫・第 1 巡・一発・立直の種類・包を、牌譜のイベント列だけから
//! 作る（観測・配信・WASM は `Kyoku` を持たない）。エンジンの局の進め方（`Kyoku` の `discard`・`interrupt`・`kakan`・`kita`・
//! `resolve_respond`・`apply_call`・`note_pao`・`exhaustive`）と同じ時に同じ値を変える。テスト `seen_facts.rs` が、自己対戦の
//! 全部の判断で [`Kyoku::seen_facts_engine`]（エンジンの本物の値）と同じことを確かめる。
//!
//! 関わるルールのキー
//! - 一発：`dora.ippatsu`（false なら `ippatsu_draws` はいつも 0）、`dora.ippatsu_on_chankan`、`kita.breaks_ippatsu`、
//!   `kita.ippatsu_on_kita_ron`
//! - 第 1 巡・ダブル立直：`kita.breaks_first_turn`（鳴き・槓はいつも途切れる）
//! - 流し満貫：`draws.nagashi_mangan`、`draws.nagashi_with_own_calls`、`tiles.seven_as_nine`（7 を 9 とみなす么九牌、D-171）。
//!   フィーバーが始まった局は流しなし（Q-A24 (2) の B）
//! - 包：`yakuman.pao`（大三元・大四喜・四槓子のどれを包にするか。決まるのは鳴いた時）。点の分け方の
//!   `yakuman.pao_ron_split`・`pao_scope`・`pao_honba`・`pao_tsumo_honba` は和了の時のもので、ここでは見ない

use super::*;

/// 席 `seat` から見えている事実（相対の席 0〜3。0 が自分。いない席は false・None・`RiichiKind::None`）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SeenFacts {
    /// 流し満貫（流し役満）がまだ可能か：河が么九牌だけで、鳴かれていない（`nagashi_with_own_calls` が false なら自分も鳴いていない）。
    /// `draws.nagashi_mangan` が false のルールと、フィーバーが始まった局では false
    pub nagashi: [bool; 4],
    /// 第 1 巡か：局の始めから鳴き・槓（`kita.breaks_first_turn` なら北抜きも）がなく、自分がまだ 1 枚も切っていない。
    /// ダブル立直はこれだけで決まる（[`Self::riichi_if_declared`]）。天和・地和・九種九牌は、さらにそのツモが嶺上の扱いでないこと：
    /// 槓の嶺上牌と、`kita.replacement_draw = "rinshan"` の北抜きの補充（`"inherit"` なら元の引きを引き継ぐ。フィーバー三麻は
    /// `inherit` と `breaks_first_turn = false` なので、北抜きの後も残る。FEVER_RULES_PLAN `kita.replacement_draw`）。牌譜の
    /// `tsumo.rinshan` は「嶺上牌の列から引いた」の意味で、この扱いとは別
    pub first_turn: bool,
    /// 一発の巡のうちに自分が引く回数（0 か 1）：立直していて一発の権利が残り、宣言牌を切った後でまだ引いていなければ 1
    pub ippatsu_draws: u8,
    /// 相対の席ごとの立直の種類（宣言した時に決まる。宣言牌がロンされても宣言した種類のまま）
    pub riichi: [RiichiKind; 4],
    /// 自分が今立直を宣言したときの種類（[`Kyoku::riichi_kind_if_declared`] と同じ）。立直できるかは見ない
    pub riichi_if_declared: RiichiKind,
    /// 相対の席ごとの包の人（相対の席。記録の 1 つ目）
    pub pao: [Option<u8>; 4],
}

#[derive(Debug, Clone, Default)]
struct SeatFacts {
    nagashi: bool,
    riichi: Option<RiichiKind>,
    ippatsu: bool,
    drew: bool,
    first_discard_done: bool,
    /// 刻子・槓子の種類（チーでない副露と暗槓）
    triplets: Vec<usize>,
    kans: u8,
    pao: Vec<u8>,
}

/// イベント列（局の始めから。前の局を含んでいてもよい：`KyokuStart` で始め直す）をなぞって、席 `seat` から見えている事実を作る。
/// 隠れた牌（他家の手・山・めくっていない表示牌）は見ない
pub fn seen_facts(rules: &Rules, events: &[Event], seat: u8) -> SeenFacts {
    let forms = agari::Forms::of(rules);
    let mut n = 0u8;
    let mut ps: Vec<SeatFacts> = Vec::new();
    let mut uninterrupted = true;
    let mut fever = false;
    let mut reach: Option<u8> = None;
    // 通ったら一発を消す（加槓・北抜きの後。`ippatsu_on_chankan`・`ippatsu_on_kita_ron`）
    let mut break_on_pass = false;
    // 通ったらフィーバーに入る北抜き
    let mut kita_fever = false;
    let break_all = |ps: &mut Vec<SeatFacts>| ps.iter_mut().for_each(|p| p.ippatsu = false);
    for e in events {
        // 加槓・北抜きが通った（ロンされなかった）
        if !matches!(e, Event::Hora(_)) {
            if std::mem::take(&mut break_on_pass) {
                break_all(&mut ps);
            }
            if std::mem::take(&mut kita_fever) {
                fever = true;
            }
        }
        match e {
            Event::KyokuStart(k) => {
                n = k.scores.len() as u8;
                ps = vec![
                    SeatFacts {
                        nagashi: true,
                        ..Default::default()
                    };
                    usize::from(n)
                ];
                uninterrupted = true;
                fever = false;
                reach = None;
            }
            Event::Tsumo { actor, .. } => ps[usize::from(*actor)].drew = true,
            Event::Reach { actor, .. } => {
                let p = &mut ps[usize::from(*actor)];
                p.riichi = Some(if uninterrupted && !p.first_discard_done {
                    RiichiKind::Double
                } else {
                    RiichiKind::Single
                });
                reach = Some(*actor);
            }
            Event::Dahai { actor, pai, .. } => {
                let p = &mut ps[usize::from(*actor)];
                p.ippatsu = reach.take() == Some(*actor);
                if !forms.is_yaochu_tile(pai.kind()) {
                    p.nagashi = false;
                }
                p.first_discard_done = true;
                p.drew = false;
            }
            Event::ReachAccepted { fever: f, .. } => fever |= f.is_some(),
            Event::Chi {
                actor, target, pai, ..
            }
            | Event::Pon {
                actor, target, pai, ..
            }
            | Event::Daiminkan {
                actor, target, pai, ..
            } => {
                uninterrupted = false;
                break_all(&mut ps);
                ps[usize::from(*target)].nagashi = false;
                if !rules.draws.nagashi_with_own_calls {
                    ps[usize::from(*actor)].nagashi = false;
                }
                let k = pai.kind().index();
                let kan = matches!(e, Event::Daiminkan { .. });
                let p = &mut ps[usize::from(*actor)];
                if !matches!(e, Event::Chi { .. }) {
                    p.triplets.push(k);
                }
                p.kans += u8::from(kan);
                let pao = &rules.yakuman.pao;
                if (31..34).contains(&k)
                    && pao.contains(&PaoYaku::Daisangen)
                    && (31..34).all(|d| p.triplets.contains(&d))
                {
                    p.pao.push(*target);
                }
                if (27..31).contains(&k)
                    && pao.contains(&PaoYaku::Daisuushii)
                    && (27..31).all(|d| p.triplets.contains(&d))
                {
                    p.pao.push(*target);
                }
                if kan && pao.contains(&PaoYaku::Suukantsu) && p.kans == 4 {
                    p.pao.push(*target);
                }
            }
            Event::Ankan {
                actor, consumed, ..
            } => {
                let p = &mut ps[usize::from(*actor)];
                p.triplets.push(consumed[0].kind().index());
                p.kans += 1;
                uninterrupted = false;
                break_all(&mut ps);
            }
            Event::Kakan { actor, .. } => {
                // 補充の嶺上牌をこれから引く（一発の権利が残っていれば、それも一発の巡のツモ）
                ps[usize::from(*actor)].drew = false;
                ps[usize::from(*actor)].kans += 1;
                uninterrupted = false;
                if rules.dora.ippatsu_on_chankan {
                    break_on_pass = true;
                } else {
                    break_all(&mut ps);
                }
            }
            Event::Kita {
                actor, fever: f, ..
            } => {
                ps[usize::from(*actor)].drew = false;
                if rules.kita.breaks_first_turn {
                    uninterrupted = false;
                }
                if rules.kita.breaks_ippatsu {
                    if rules.kita.ippatsu_on_kita_ron {
                        break_on_pass = true;
                    } else {
                        break_all(&mut ps);
                    }
                }
                kita_fever = f.is_some();
            }
            // 加槓・北抜きへのロン：通った時の一発の消し・フィーバーへの昇格はない（フィーバーの人の和了で局が続いても）
            Event::Hora(_) => {
                break_on_pass = false;
                kita_fever = false;
            }
            Event::Dora { .. } | Event::Ryukyoku(_) | Event::KyokuEnd(_) => {}
        }
    }
    let mut out = SeenFacts {
        nagashi: [false; 4],
        first_turn: false,
        ippatsu_draws: 0,
        riichi: [RiichiKind::None; 4],
        riichi_if_declared: RiichiKind::Single,
        pao: [None; 4],
    };
    if ps.is_empty() {
        return out;
    }
    let abs = |r: u8| usize::from((seat + r) % n);
    for r in 0..n {
        let p = &ps[abs(r)];
        out.nagashi[usize::from(r)] = rules.draws.nagashi_mangan && !fever && p.nagashi;
        out.riichi[usize::from(r)] = p.riichi.unwrap_or(RiichiKind::None);
        out.pao[usize::from(r)] = p.pao.first().map(|&s| (s + n - seat) % n);
    }
    let me = &ps[usize::from(seat)];
    out.first_turn = uninterrupted && !me.first_discard_done;
    out.ippatsu_draws = u8::from(rules.dora.ippatsu && me.ippatsu && !me.drew);
    out.riichi_if_declared = if out.first_turn {
        RiichiKind::Double
    } else {
        RiichiKind::Single
    };
    out
}

impl Kyoku {
    /// テストだけに使う：[`seen_facts`] と同じ形の、エンジンの本物の値（`Player` の `nagashi`・`ippatsu`・`first_discard_done`・
    /// `riichi`・`pao`、局の `uninterrupted`・`fever`）。一発の回数は、`seat` の手番（ツモの後）でなく一発の権利があれば 1
    #[doc(hidden)]
    pub fn seen_facts_engine(&self, seat: u8) -> SeenFacts {
        let n = self.n;
        let mut out = SeenFacts {
            nagashi: [false; 4],
            first_turn: false,
            ippatsu_draws: 0,
            riichi: [RiichiKind::None; 4],
            riichi_if_declared: self.riichi_kind_if_declared(seat),
            pao: [None; 4],
        };
        for r in 0..n {
            let p = &self.players[usize::from((seat + r) % n)];
            out.nagashi[usize::from(r)] =
                self.rules.draws.nagashi_mangan && self.fever.is_none() && p.nagashi;
            out.riichi[usize::from(r)] = p.riichi.unwrap_or(RiichiKind::None);
            out.pao[usize::from(r)] = p.pao.first().map(|&(_, s)| (s + n - seat) % n);
        }
        let me = &self.players[usize::from(seat)];
        out.first_turn = self.uninterrupted && !me.first_discard_done;
        let my_turn = matches!(self.phase, Phase::Turn { actor, .. } if actor == seat);
        out.ippatsu_draws = u8::from(self.rules.dora.ippatsu && me.ippatsu && !my_turn);
        out
    }
}
