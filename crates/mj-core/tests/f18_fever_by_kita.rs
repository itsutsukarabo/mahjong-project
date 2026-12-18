//! 立直の後の抜きでフィーバーに昇格する（RULES_SOURCE_FEVER §6「リーチ中に抜きドラを新規に抜いたところでリーチがフィーバーリーチに
//! 昇格することもあり得る」、オーナー 2026-12-18 の決定 1〜5）と、フィーバーの人の抜き・暗槓は自動（決定の 2）

#[path = "common/fever.rs"]
mod fever;

use fever::*;
use mj_core::action::Action;
use mj_core::event::Event;
use mj_core::kyoku::{Fever, Kyoku};
use mj_core::rules::Rules;
use mj_core::scenario::act;

/// 席 1：6s を持たない、鳴かず和了らない手（席 0 の 6s の暗槓のため）
const J1_NO_6S: &str = "1p 4p 8p 2s 5s 9s S W P F C 3p 1s";
/// 1m 2 枚・フィ萬を先に抜いて、8s・E のシャンポン待ちで立直する手（バ萬はまだ抜いていない）
const PULL_3: &str = "1m 1m Fm 2s 3s 4s 6s 6s 6s 8s 8s E E";

/// プリセットと同じ値（2026-12-18 の 3 つのキーが true）
fn fever() -> Rules {
    fever_preset()
}

fn fv(f: Option<Fever>) -> Option<(u8, bool)> {
    f.map(|f| (f.seat, f.double))
}

fn kitas(k: &Kyoku) -> Vec<(u8, String, Option<bool>)> {
    k.events()
        .iter()
        .filter_map(|e| match e {
            Event::Kita {
                actor, pai, fever, ..
            } => Some((*actor, pai.to_string(), *fever)),
            _ => None,
        })
        .collect()
}

fn horas(k: &Kyoku) -> Vec<(u8, u8, String)> {
    k.events()
        .iter()
        .filter_map(|e| match e {
            Event::Hora(h) => Some((h.actor, h.target, h.pai.to_string())),
            _ => None,
        })
        .collect()
}

/// 席 0 が 1m・1m・フィ萬を抜いて立直（7 はなく、条件 B にバ萬が足りない）。席 1・席 2 はツモ切り
fn riichi_without_fever(draws: &str, rinshan: &str) -> Kyoku {
    let mut k = Setup::new(fever(), [PULL_3, J1_NO_6S, J2])
        .draws(draws)
        .rinshan(rinshan)
        .kyoku();
    for a in ["kita:1m", "kita:1m", "kita:Fm", "reach:9p"] {
        act(&mut k, 0, a);
    }
    assert_eq!(fv(k.fever()), None, "バ萬を抜く前はフィーバーでない");
    k
}

#[test]
fn a_pull_after_riichi_starts_fever_and_the_replacement_tsumo_is_a_fever_win() {
    // オーナーのテストプレイの場面：立直の後、バ萬を抜いて条件 B を満たし、その補充の牌（E）でツモ和了。フィーバーの和了なので局は続く
    let mut k = riichi_without_fever("9p 9s N Bm 1p 2p 6s", "2p 3p 4p E 1s");
    act(&mut k, 1, "dahai:9s:tsumogiri");
    // 席 2 の打牌の後、席 0 はバ萬を引く。立直の後の抜きは強制（選択肢が 1 つなので判断ポイントにならず、エンジンが抜く。
    // オーナー 2026-12-18）。抜きが通ってフィーバーに昇格し、補充の E のツモは自動のフィーバーの和了
    act(&mut k, 2, "dahai:N:tsumogiri");
    // フィーバーに入った後は、だれにも判断ポイントがない（ほかの席はツモ切りだけ、フィーバーの人の和了・抜き・暗槓は自動）ので、
    // 局の終わりまで進む
    assert!(k.is_done(), "{:?}", k.decisions());
    assert_eq!(kitas(&k).last(), Some(&(0, "Bm".to_string(), Some(false))));
    assert_eq!(fv(k.fever()), Some((0, false)));
    let h = horas(&k);
    assert_eq!(
        h[0],
        (0, 0, "E".to_string()),
        "補充の牌でのツモはフィーバーの和了（自動）"
    );
    assert!(
        h.len() >= 2 && h.iter().all(|x| x.0 == 0),
        "フィーバーの和了なので局は続く：{h:?}"
    );
    assert_eq!(k.fever().unwrap().wins as usize, h.len());
    // 昇格した後：ほかの席の打牌はツモ切りだけ、席 0 は 6s を引いて自動で暗槓
    let ev = k.events();
    let at = ev
        .iter()
        .position(|e| matches!(e, Event::Kita { fever: Some(_), .. }))
        .unwrap();
    assert!(ev[at..].iter().all(|e| match e {
        Event::Dahai {
            actor, tsumogiri, ..
        } => *actor == 0 || *tsumogiri,
        _ => true,
    }));
    assert!(
        ev[at..]
            .iter()
            .any(|e| matches!(e, Event::Ankan { actor: 0, .. })),
        "フィーバーの人の暗槓は自動"
    );
}

#[test]
fn a_pull_in_fever_upgrades_to_double() {
    // 7s 3 枚で立直してフィーバー（条件 A だけ）。フィーバー中にバ萬を自動で抜き、A と B の両方でダブルに上がる
    let h = "1m 1m Fm 7sr 7sr 7sr 2s 3s 4s 6s 6s E E";
    let mut k = Setup::new(fever(), [h, J1_NO_6S, J2])
        .draws("9p 9s N Bm")
        .rinshan("2p 3p 4p 1p")
        .kyoku();
    for a in ["kita:1m", "kita:1m", "kita:Fm", "reach:9p"] {
        act(&mut k, 0, a);
    }
    // 立直でフィーバー（ダブルでない）。その後はだれも選ばないので局の終わりまで進み、バ萬は自動で抜かれてダブルに上がる
    assert!(k.is_done(), "{:?}", k.decisions());
    assert!(k.events().iter().any(|e| matches!(
        e,
        Event::Reach {
            actor: 0,
            fever: Some(false)
        }
    )));
    assert_eq!(
        kitas(&k).last(),
        Some(&(0, "Bm".to_string(), Some(true))),
        "抜きは自動"
    );
    assert_eq!(fv(k.fever()), Some((0, true)));
}

#[test]
fn kokushi_may_ron_the_promoting_pull_and_then_there_is_no_fever() {
    // 1m・フィ萬・バ萬を抜いて立直。2 枚目の 1m を抜くと条件 B（印は付く）。席 1 の国士無双（1m 待ち）がその 1m にロンできる。
    // ロンしたらフィーバーには入らない（宣言牌がロンされた時と同じ）
    let h = "1m Fm Bm 2s 3s 4s 6s 6s 6s 8s 8s E E";
    let kokushi = "7mr 1p 9p 1s 9s E S W N P F C C";
    let mut k = Setup::new(fever(), [h, kokushi, J2])
        .draws("9p 2p N 1m")
        .rinshan("2p 3p 4p 1s")
        .kyoku();
    // 1 枚目の 1m の抜きにも席 1 はロンできる（見送る）
    act(&mut k, 0, "kita:1m");
    act(&mut k, 1, "pass");
    for a in ["kita:Fm", "kita:Bm", "reach:9p"] {
        act(&mut k, 0, a);
    }
    act(&mut k, 1, "dahai:2p:tsumogiri");
    act(&mut k, 2, "dahai:N:tsumogiri");
    // 席 0 は 1m を引いて自動で抜く（立直の後の抜きは強制）。席 1 にロンの判断ポイント
    assert_eq!(kitas(&k).last(), Some(&(0, "1m".to_string(), Some(false))));
    assert!(
        k.decisions()
            .iter()
            .any(|d| d.seat == 1 && d.choices.contains(&Action::Ron)),
        "{:?}",
        k.decisions()
    );
    act(&mut k, 1, "ron");
    assert!(k.is_done());
    assert_eq!(horas(&k), vec![(1, 0, "1m".to_string())]);
    assert_eq!(fv(k.fever()), None, "ロンされた抜きでは昇格しない");
}

#[test]
fn no_promotion_without_riichi_or_outside_fever_rules() {
    // 立直していない人の抜きは昇格しない（印もない）
    let h = "1m 1m Fm Bm 2s 3s 4s 6s 6s 6s 8s 8s E";
    let mut k = Setup::new(fever(), [h, J1_NO_6S, J2])
        .draws("9p")
        .rinshan("2p 3p 4p 1p")
        .kyoku();
    for a in ["kita:1m", "kita:1m", "kita:Fm", "kita:Bm"] {
        act(&mut k, 0, a);
    }
    assert!(kitas(&k).iter().all(|x| x.2.is_none()), "{:?}", kitas(&k));
    assert_eq!(fv(k.fever()), None);
}

#[test]
fn a_riichi_kokushi_waiting_on_1m_wins_without_a_choice() {
    // 国士無双（1m 待ち）で立直。1m を引くと、抜かずにツモ和了する。立直の後の和了は見送れない（`riichi.auto_win_after_riichi`、
    // オーナー 2026-12-18）ので選択肢は 1 つで、判断ポイントにならない
    let kokushi = "7mr 1p 9p 1s 9s E S W N P F C C";
    let mut k = Setup::new(fever(), [kokushi, J1_NO_6S, J2])
        .draws("2p 9s N 1m")
        .rinshan("3p")
        .kyoku();
    act(&mut k, 0, "reach:2p:tsumogiri");
    act(&mut k, 1, "dahai:9s:tsumogiri");
    act(&mut k, 2, "dahai:N:tsumogiri");
    assert!(k.is_done(), "{:?}", k.decisions());
    assert_eq!(horas(&k), vec![(0, 0, "1m".to_string())]);
    assert!(kitas(&k).is_empty());
}

#[test]
fn the_keys_off_keep_the_old_behavior() {
    // 3 つのキーが false（足す前の動作）なら、立直の後の抜きで昇格せず、国士無双の 1m はツモ和了と抜きを選べる
    let old = fever_with("");
    let mut k = Setup::new(old.clone(), [PULL_3, J1_NO_6S, J2])
        .draws("9p 9s N Bm 1p 2p 6s")
        .rinshan("2p 3p 4p E 1s")
        .kyoku();
    for a in ["kita:1m", "kita:1m", "kita:Fm", "reach:9p"] {
        act(&mut k, 0, a);
    }
    act(&mut k, 1, "dahai:9s:tsumogiri");
    act(&mut k, 2, "dahai:N:tsumogiri");
    assert_eq!(kitas(&k).last(), Some(&(0, "Bm".to_string(), None)));
    assert_eq!(fv(k.fever()), None);
    // 補充の E は和了できるが、見送れる（選択肢が 2 つ）
    let d = k.decisions().to_vec();
    assert!(
        d.iter()
            .any(|d| d.seat == 0 && d.choices.contains(&Action::Tsumo) && d.choices.len() >= 2),
        "{d:?}"
    );
    let kokushi = "7mr 1p 9p 1s 9s E S W N P F C C";
    let mut k = Setup::new(old, [kokushi, J1_NO_6S, J2])
        .draws("2p 9s N 1m")
        .rinshan("3p")
        .kyoku();
    act(&mut k, 0, "reach:2p:tsumogiri");
    act(&mut k, 1, "dahai:9s:tsumogiri");
    act(&mut k, 2, "dahai:N:tsumogiri");
    let d = k.decisions().to_vec();
    let mut c: Vec<String> = d[0].choices.iter().map(|a| a.to_string()).collect();
    c.sort();
    assert_eq!(
        (d[0].seat, c),
        (0, vec!["kita:1m".to_string(), "tsumo".to_string()])
    );
}

#[test]
fn a_plain_riichi_still_chooses_its_ankan() {
    // 普通の立直（フィーバーでない）の人の暗槓は、今のまま選べる（オーナー 2026-12-18）。自動にするのはフィーバーの人の暗槓だけ
    // （`fever.auto_kan_kita`）。6s の暗槓は 8s・E のシャンポン待ちを変えないので、立直の後でもできる
    let mut k = riichi_without_fever("9p 9s N 6s 1p", "2p 3p 4p 5p");
    act(&mut k, 1, "dahai:9s:tsumogiri");
    act(&mut k, 2, "dahai:N:tsumogiri");
    let d = k.decisions().to_vec();
    assert_eq!(d.len(), 1, "{d:?}");
    let mut c: Vec<String> = d[0].choices.iter().map(|a| a.to_string()).collect();
    c.sort();
    assert_eq!(
        (d[0].seat, c),
        (
            0,
            vec!["ankan:6s".to_string(), "dahai:6s:tsumogiri".to_string()]
        )
    );
    // ツモ切りを選べる（暗槓は強制でない）。暗槓を選ぶ道は、上のフィーバーのテストと同じエンジンの道
    act(&mut k, 0, "dahai:6s:tsumogiri");
    assert!(k.events().iter().all(|e| !matches!(e, Event::Ankan { .. })));
    assert_eq!(fv(k.fever()), None);
}
