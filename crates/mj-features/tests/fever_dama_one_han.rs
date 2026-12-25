//! ダマのロンでちょうど 1 翻の待ち（`WaitInfo::dama_remaining_one_han`、2026-12-25、オーナー：配信の打ち方の指標のフィーバーの立直の分け方）が、
//! エンジンの和了（牌譜の `hora.han`、ドラ込み・`points.one_han_promote_to` の昇格の前）と合うこと。
//! 手で組んだ局（mj-core の tests/common/fever.rs、プリセットと同じルール）で、席 0 が打牌の前に分析を読み、ダマのまま打牌し、席 1 が待ちの牌を切り、
//! 席 0 がロンする。タンヤオだけ（1 翻）・赤 7・虹 7・ドラ・抜き（2 翻以上）・7m の読み替え（7m か 9m の高い方、FEVER_RULES_PLAN の 18）を含む。
//! フィーバーの 7 は 4 枚とも赤か虹で 1 枚 1 翻なので、7m の読み替えで「ちょうど 1 翻」になる手は作れない（7m を持てば 1 翻が付く）

#[path = "../../mj-core/tests/common/fever.rs"]
mod fever;

use mj_core::event::Event;
use mj_core::kyoku::Kyoku;
use mj_core::scenario::act;
use mj_core::tile::Tile;

struct Case {
    what: &'static str,
    hand0: &'static str,
    /// 席 0 の 1 枚目のツモ
    draw0: &'static str,
    /// 抜くなら抜く牌（その後の嶺上牌は `rinshan`）
    kita: Option<&'static str>,
    rinshan: &'static str,
    /// 打牌（分析はこの牌を切った時の待ち）
    discard: &'static str,
    /// 席 1 が切る待ちの牌
    wait: &'static str,
    dora: &'static str,
    /// 期待：ダマでロンできる・ちょうど 1 翻
    ron: bool,
    one_han: bool,
}

const CASES: &[Case] = &[
    Case {
        what: "タンヤオだけ（1 翻、10 翻に昇格する手）",
        hand0: "2p 2p 2p 3p 3p 3p 2s 3s 4s 6s 6s 8s 8s",
        draw0: "9p",
        kita: None,
        rinshan: "",
        discard: "9p",
        wait: "6s",
        dora: "S",
        ron: true,
        one_han: true,
    },
    Case {
        what: "タンヤオ ＋ 赤 7（2 翻）",
        hand0: "2p 2p 2p 6p 7pr 8p 2s 3s 4s 6s 6s 8s 8s",
        draw0: "9p",
        kita: None,
        rinshan: "",
        discard: "9p",
        wait: "8s",
        dora: "S",
        ron: true,
        one_han: false,
    },
    Case {
        what: "タンヤオ ＋ 虹 7（2 翻）",
        hand0: "2p 2p 2p 6p 7pn 8p 2s 3s 4s 6s 6s 8s 8s",
        draw0: "9p",
        kita: None,
        rinshan: "",
        discard: "9p",
        wait: "6s",
        dora: "S",
        ron: true,
        one_han: false,
    },
    Case {
        what: "タンヤオ ＋ ドラ（表示牌 5s → 6s の対子）",
        hand0: "2p 2p 2p 3p 3p 3p 2s 3s 4s 6s 6s 8s 8s",
        draw0: "9p",
        kita: None,
        rinshan: "",
        discard: "9p",
        wait: "6s",
        dora: "5s",
        ron: true,
        one_han: false,
    },
    Case {
        what: "タンヤオ ＋ 抜き 1m（2 翻）",
        hand0: "1m 2p 2p 2p 3p 3p 3p 2s 3s 4s 6s 6s 8s",
        draw0: "8s",
        kita: Some("1m"),
        rinshan: "9p",
        discard: "9p",
        wait: "6s",
        dora: "S",
        ron: true,
        one_han: false,
    },
    // フィーバーの 7 は 4 枚とも赤か虹（赤 3・虹 1）なので、7m の手はいつも 1 枚 1 翻が付く
    Case {
        what: "7m の暗刻と中（9m と読んでも 7m でもタンヤオなし：役牌 1 ＋ 赤 7 が 3）",
        hand0: "7mr 7mr 7mr C C C 2s 3s 4s 6s 6s 8s 8s",
        draw0: "9p",
        kita: None,
        rinshan: "",
        discard: "9p",
        wait: "6s",
        dora: "S",
        ron: true,
        one_han: false,
    },
    Case {
        what: "7m の暗刻（7m か 9m の高い方に読める：7m のままタンヤオ 1 ＋ 赤 7 が 3）",
        hand0: "7mr 7mr 7mr 2p 3p 4p 2s 3s 4s 6s 6s 8s 8s",
        draw0: "9p",
        kita: None,
        rinshan: "",
        discard: "9p",
        wait: "6s",
        dora: "S",
        ron: true,
        one_han: false,
    },
    Case {
        what: "役のない単騎（ダマではロンできない）",
        hand0: "1p 2p 3p 1s 2s 3s 2s 3s 4s 8p 8p 8p 6s",
        draw0: "9p",
        kita: None,
        rinshan: "",
        discard: "9p",
        wait: "6s",
        dora: "S",
        ron: false,
        one_han: false,
    },
];

/// 席 1 の手：待ちの牌を 1 枚持つ、鳴かず和了らない手（fever::J1 の 1s を待ちの牌に替えたもの）
fn hand1(wait: &str) -> String {
    format!("1p 4p 8p 2s 9s S W P F 3p 9p {wait} 4s")
}

/// その牌の打牌（手出しかツモ切りかは選択肢にある方）
fn act_dahai(k: &mut Kyoku, seat: u8, t: &str) {
    let a = k
        .decisions()
        .iter()
        .find(|d| d.seat == seat)
        .and_then(|d| {
            d.choices
                .iter()
                .map(|a| a.to_string())
                .find(|s| s == &format!("dahai:{t}") || s == &format!("dahai:{t}:tsumogiri"))
        })
        .unwrap_or_else(|| panic!("seat {seat}: no dahai:{t}"));
    act(k, seat, &a);
}

fn run(c: &Case) -> (u8, u8, Option<(u8, u8)>) {
    let rules = fever::fever_preset();
    assert_eq!(rules.points.one_han_promote_to, 10);
    let h1 = hand1(c.wait);
    let draws = format!("{} 1p", c.draw0);
    let mut s = fever::Setup::new(rules, [c.hand0, h1.as_str(), fever::J2])
        .draws(&draws)
        .dora(c.dora);
    if !c.rinshan.is_empty() {
        s = s.rinshan(c.rinshan);
    }
    let mut k: Kyoku = s.kyoku();
    if let Some(t) = c.kita {
        act(&mut k, 0, &format!("kita:{t}"));
    }
    let kind = c.discard.parse::<Tile>().unwrap().kind();
    let w = k
        .discard_wait_info(0, kind)
        .unwrap_or_else(|| panic!("{}: not tenpai after {}", c.what, c.discard));
    act_dahai(&mut k, 0, c.discard);
    act_dahai(&mut k, 1, c.wait);
    let can_ron = k
        .decisions()
        .iter()
        .any(|d| d.seat == 0 && d.choices.iter().any(|a| a.to_string() == "ron"));
    let hora = if can_ron {
        act(&mut k, 0, "ron");
        k.events().iter().find_map(|e| match e {
            Event::Hora(h) => Some((h.han, h.yakuman)),
            _ => None,
        })
    } else {
        None
    };
    (w.dama_remaining, w.dama_remaining_one_han, hora)
}

#[test]
fn one_han_waits_match_the_engine_hora_han() {
    for c in CASES {
        let (dama, one, hora) = run(c);
        assert_eq!(dama > 0, c.ron, "{}: dama_remaining {dama}", c.what);
        assert_eq!(hora.is_some(), c.ron, "{}: ron {hora:?}", c.what);
        assert_eq!(one > 0, c.one_han, "{}: one_han {one} of {dama}", c.what);
        if let Some((han, yakuman)) = hora {
            // 分析の 1 翻の判定 ＝ エンジンの和了の翻（昇格の前）がちょうど 1
            assert_eq!(
                one > 0,
                yakuman == 0 && han == 1,
                "{}: hora han {han} yakuman {yakuman}",
                c.what
            );
            // この形は待ちのどれでも翻が同じ：1 翻なら全部が 1 翻
            assert!(one == 0 || one == dama, "{}: {one} of {dama}", c.what);
        }
    }
}
