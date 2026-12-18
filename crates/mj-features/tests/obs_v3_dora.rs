//! OBS_V3 の B（打点の見込み、OBS_V3_DESIGN §B.1）が使う、観測の側のドラ・赤の数え（`state_x` の自分のドラ・赤の 4 欄）が、
//! エンジンの和了の評価（`yaku.rs` の `dora_items`）と同じことの確かめ（原則 1：ドラの数え方を観測の側で別に持たないための守り）。
//!
//! 自己対戦のツモ和了の全部で、和了の直前の判断（ツモ和了の選択肢を選んだ判断）の `state_x` の
//! 「手のドラ ＋ 副露と抜いた牌のドラ」（× 8）が牌譜の `hora` の ドラ ＋ 抜きドラ（`Dora`・`Kita`）の翻と、
//! 「手の赤 ＋ 副露の赤」（× 3）が 赤 5・赤 7・虹 7（`Aka`・`RedSeven`・`RainbowSeven`）の翻と同じ。
//! 裏ドラは比べない。役満（ドラを数えない）は除く。ロンは和了の牌が手にないので除く（ツモで足りる）。

use mj_bots::RuleBot;
use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::game::{Game, WallSource};
use mj_core::rules::{Rules, presets};
use mj_core::yaku::Yaku;
use mj_features::obs::{Observer, RewardInput};

/// (`Dora` ＋ `Kita` の翻, 赤の翻)
fn engine_dora(h: &mj_core::event::Hora) -> (u32, u32) {
    let sum = |ys: &[Yaku]| -> u32 {
        h.yaku
            .iter()
            .filter(|y| ys.contains(&y.yaku))
            .map(|y| u32::from(y.han))
            .sum()
    };
    (
        sum(&[Yaku::Dora, Yaku::Kita]),
        sum(&[Yaku::Aka, Yaku::RedSeven, Yaku::RainbowSeven]),
    )
}

/// 和了の直前の判断の観測のドラ・赤と、その和了のエンジンの値を、和了ごとに集める。返すのは比べた和了の数
fn check(rules: &Rules, games: u64) -> usize {
    let bot = RuleBot::new(rules);
    let obs = Observer::new(rules);
    let reward = RewardInput::default();
    let mut checked = 0;
    for gi in 0..games {
        let mut g = Game::new(rules.clone(), WallSource::Seed(0x0b3d_0000 + gi));
        while !g.is_over() {
            let k = g.current_kyoku();
            let start = k.events().first().cloned();
            let n0 = k.events().len();
            let mut acts = Vec::new();
            // ツモ和了を選んだ席と、その判断の観測のドラ・赤（× 8・× 3 で枚数・翻に戻す）
            let mut want: Option<(u8, u32, u32)> = None;
            for d in g.decisions() {
                let a = bot.choose(k, d);
                if a == Action::Tsumo {
                    let (_, x) = obs.observe_with_x(k.events(), d.seat, &d.choices, &reward);
                    let dora = ((x.state_x[3] + x.state_x[4]) * 8.0).round() as u32;
                    let red = ((x.state_x[5] + x.state_x[6]) * 3.0).round() as u32;
                    want = Some((d.seat, dora, red));
                }
                acts.push((d.seat, a));
            }
            g.step(&acts).expect("legal");
            let Some((seat, dora, red)) = want else {
                continue;
            };
            // 和了の行：同じ局が続いていれば今の局、終わっていれば終わった局の、判断の後の行（並びでなく、局の始まりの行で同じ局か確かめる）
            let cur = g.current_kyoku();
            let events: &[Event] = if cur.events().first().cloned() == start {
                cur.events()
            } else {
                let done = g.recently_finished().last().expect("finished kyoku");
                assert_eq!(done.events().first().cloned(), start, "same kyoku");
                done.events()
            };
            let hora = events[n0..]
                .iter()
                .find_map(|e| match e {
                    Event::Hora(h) if h.actor == seat && h.target == seat => Some(h),
                    _ => None,
                })
                .expect("tsumo hora after the decision");
            if hora.yakuman > 0 {
                continue;
            }
            assert_eq!(
                engine_dora(hora),
                (dora, red),
                "game {gi} seat {seat}: engine (dora+kita, red) vs observation"
            );
            checked += 1;
        }
    }
    checked
}

/// フィーバー三麻の、2026-12-18 の 3 つのキー（立直の後の和了の強制・抜きでの昇格・フィーバーの人の自動の暗槓と抜き）を入れる前のルール。
/// 立直の後のツモ和了は新しいキーでは自動で判断ポイントにならず、数えられるツモ和了が足りなくなるため（数えているのはドラ・赤で、
/// 3 つのキーとは関係がない。オーナー 2026-12-19）
fn fever_before_0_9() -> Rules {
    let mut r = presets::fever_sanma();
    r.riichi.auto_win_after_riichi = false;
    r.fever.promote_on_kita = false;
    r.fever.auto_kan_kita = false;
    r
}

#[test]
fn own_dora_and_red_match_the_engine_at_tsumo_wins() {
    let games = if std::env::var_os("MJ_FULL").is_some() {
        200
    } else {
        8
    };
    // フィーバー三麻は 1 局戦なので、対局の数を 10 倍に
    for (name, rules, mult) in [
        ("tenhou-sanma", presets::tenhou_sanma(), 1),
        ("mjsoul-sanma", presets::mjsoul_sanma(), 1),
        ("fever-sanma", fever_before_0_9(), 10),
    ] {
        let n = check(&rules, games * mult);
        eprintln!("{name}: {n} tsumo wins checked");
        assert!(n >= 20, "{name}: too few tsumo wins ({n})");
    }
}
