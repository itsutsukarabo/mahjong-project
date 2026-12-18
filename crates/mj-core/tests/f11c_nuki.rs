//! 段 F1-1c（2026-12-13、D-171）：牌ごとの抜きドラ（`kita.tiles`）、抜き牌＝空牌の決まり（`kita.replacement_draw`・`kita.ron_on_kita_hands` と
//! 今あるキーの値）、手牌が別の牌の印（赤 7・虹 7・白ポッチ）を保つこと。カンドラ・途中流局は `f11c_kan_draws.rs`。
//! 山は手で組む（`common/fever.rs`）。フィーバーの牌には 9m がないので国士無双はまだ作れない（7m を 9m とみなすのは段 F1-2）。
//! 国士無双・九種九牌の場面は、天鳳三麻の牌で `kita.tiles = ["1m"]` にして確かめる。

#[path = "common/fever.rs"]
mod fever;

use fever::*;
use mj_core::event::Event;
use mj_core::kyoku::Kyoku;
use mj_core::rules::{Rules, presets};
use mj_core::scenario::{act, act_human, auto, auto_until_seat, choices, human_choices, tiles};
use mj_core::yaku::Yaku;

// ------------------------------------------------------------------ 手牌の別の牌の印

#[test]
fn hand_keeps_red_sevens_rainbow_and_pocchi() {
    let h = "7mr 7mn 7pr 7pr 7pn 7sr Pp P E E 2p 3p 4p";
    let mut k = Setup::new(fever(), [h, J1, J2]).draws("7sn").kyoku();
    let mut want = tiles(h);
    want.push(tiles("7sn")[0]);
    want.sort();
    assert_eq!(k.concealed(0), want);
    // 印の違う牌は別の打牌
    for a in [
        "dahai:7mr",
        "dahai:7mn",
        "dahai:7pr",
        "dahai:7pn",
        "dahai:Pp",
        "dahai:P",
        "dahai:7sr",
        "dahai:7sn:tsumogiri",
    ] {
        assert!(has(&k, 0, a), "{a}");
    }
    assert!(!has(&k, 0, "dahai:7m") && !has(&k, 0, "dahai:7p"));
    act(&mut k, 0, "dahai:7pn");
    want.retain(|t| *t != tiles("7pn")[0]);
    assert_eq!(k.concealed(0), want, "切った牌だけが減る");
    assert!(
        k.events()
            .iter()
            .any(|e| matches!(e, Event::Dahai { actor: 0, pai, .. } if pai.to_string() == "7pn"))
    );
}

#[test]
fn pon_sets_and_kakan_keep_the_variants() {
    // 席 0 が赤 7p を切る。席 1 は 赤・赤・虹 の 7p：ポンの組は 2 通り。残した赤 7p で加槓
    let mut k = Setup::new(fever(), [SEVEN_0, SEVEN_1, J2])
        .draws("9p")
        .kyoku();
    act(&mut k, 0, "dahai:7pr");
    let pons: Vec<String> = choices(&k, 1)
        .into_iter()
        .filter(|c| c.starts_with("pon"))
        .collect();
    assert_eq!(pons, ["pon:7pr,7pr", "pon:7pr,7pn"]);
    act(&mut k, 1, "pon:7pr,7pn");
    assert_eq!(k.melds(1)[0].tiles, tiles("7pr 7pr 7pn"));
    act(&mut k, 1, "dahai:1p");
    while !has(&k, 1, "kakan:7pr") {
        auto(&mut k);
    }
    act(&mut k, 1, "kakan:7pr");
    let ev = k.events().iter().find_map(|e| match e {
        Event::Kakan { pai, consumed, .. } => Some((*pai, consumed.clone())),
        _ => None,
    });
    assert_eq!(ev, Some((tiles("7pr")[0], tiles("7pr 7pr 7pn"))));
}

#[test]
fn ankan_and_daiminkan_keep_the_variants() {
    // 暗槓：白 3 枚と白ポッチ、7s は 赤 3 と虹
    for (held, drawn, a, want) in [
        ("P P P", "Pp", "ankan:P", "Pp P P P"),
        ("7sr 7sr 7sn", "7sr", "ankan:7s", "7sr 7sr 7sr 7sn"),
    ] {
        let s0 = format!("{held} E E S 2p 3p 6s 8s 9s W F");
        let j1 = "1p 4p 8p 2s 6s 9s S W 4s F C 3p 1s";
        let j2 = "1p 4p 9p 2s 5s 8s S W 4s F C 6p 3s";
        let mut k = Setup::new(fever(), [&s0, j1, j2]).draws(drawn).kyoku();
        act(&mut k, 0, a);
        assert!(
            k.events()
                .iter()
                .any(|e| matches!(e, Event::Ankan { consumed, .. } if *consumed == tiles(want)))
        );
        assert_eq!(k.melds(0)[0].tiles, tiles(want));
    }
    // 大明槓：手の 3 枚（赤・赤・虹）
    let mut k = Setup::new(fever(), [SEVEN_0, SEVEN_1, J2])
        .draws("9p")
        .kyoku();
    act(&mut k, 0, "dahai:7pr");
    act(&mut k, 1, "daiminkan");
    let want = tiles("7pr 7pr 7pn");
    assert!(
        k.events()
            .iter()
            .any(|e| matches!(e, Event::Daiminkan { consumed, .. } if *consumed == want))
    );
    assert!(k.concealed(1).iter().all(|t| t.kind().to_string() != "7p"));
}

// ------------------------------------------------------------------ 牌ごとの抜きドラ

fn kita_choices(c: Vec<String>) -> Vec<String> {
    c.into_iter().filter(|c| c.starts_with("kita")).collect()
}

#[test]
fn every_nuki_tile_can_be_pulled_and_counts_one_han() {
    // 1m・フィ萬（Fm）・バ萬（Bm）を続けて抜き、補充でツモ和了。抜いた牌は 1 枚 1 翻
    // （第 1 巡だと天和になりドラが役の一覧に出ないので、2 巡目に抜く）
    let s0 = "1m Fm Bm 2p 3p 4p 2s 3s 4s 6s 6s 5p 6p";
    let mut k = Setup::new(fever(), [s0, J1, J2])
        .draws("E 9p 9p 8s")
        .rinshan("8s 8s 7pr")
        .kyoku();
    act(&mut k, 0, "dahai:E:tsumogiri");
    assert!(auto_until_seat(&mut k, 0));
    assert_eq!(
        kita_choices(choices(&k, 0)),
        ["kita:1m", "kita:Fm", "kita:Bm"],
        "種類の順。北（kita）は出ない"
    );
    for t in ["1m", "Fm", "Bm"] {
        assert!(!has(&k, 0, &format!("dahai:{t}")), "{t} は切れない");
    }
    for a in ["kita:1m", "kita:Fm", "kita:Bm", "tsumo"] {
        act(&mut k, 0, a);
    }
    let pulled: Vec<String> = k
        .events()
        .iter()
        .filter_map(|e| match e {
            Event::Kita { pai, .. } => Some(pai.to_string()),
            _ => None,
        })
        .collect();
    assert_eq!(pulled, ["1m", "Fm", "Bm"]);
    assert_eq!(
        rinshan_draws(&k),
        3,
        "牌譜の tsumo.rinshan は嶺上牌の列から引いた印のまま"
    );
    assert_eq!(han_of(&k, Yaku::Kita), 3);
}

#[test]
fn pulled_tile_shown_by_an_indicator_counts_again_by_its_own_kind() {
    // ドラ表示 7m → 1m がドラ。抜いた 1m は抜きドラ 1 ＋ ドラ 1。フィ萬の表示（Fm）→ フィ萬・バ萬がドラで、抜いた 1m は抜きドラだけ。
    // 西の表示（北がドラ）では、抜いた 1m を北のドラとして数えない
    let s0 = "1m 2p 3p 4p 2s 3s 4s 6s 6s 5p 6p 8s 8s";
    for (ind, dora) in [("7mr", 1), ("Fm", 0), ("W", 0)] {
        let mut k = Setup::new(fever(), [s0, J1, J2])
            .draws("E 9p 9p 8s")
            .rinshan("7pr")
            .dora(ind)
            .kyoku();
        act(&mut k, 0, "dahai:E:tsumogiri");
        assert!(auto_until_seat(&mut k, 0));
        act(&mut k, 0, "kita:1m");
        act(&mut k, 0, "tsumo");
        assert_eq!(han_of(&k, Yaku::Kita), 1, "{ind}");
        assert_eq!(han_of(&k, Yaku::Dora), dora, "{ind}");
    }
}

#[test]
fn human_chooses_the_drawn_tile_or_the_one_in_hand() {
    // 手に 1m、ツモも 1m：人は 2 通り、AI は 1 つ（ツモった牌を抜いたことになる）。D-148 と同じ形
    let s0 = "1m Bm 3p 4p 2s 3s 4s 6s 6s 5p 6p 8s 8s";
    let start = || Setup::new(fever(), [s0, J1, J2]).draws("1m").kyoku();
    let k = start();
    assert_eq!(
        kita_choices(human_choices(&k, 0)),
        ["kita:1m", "kita:1m:tsumogiri", "kita:Bm"]
    );
    assert_eq!(kita_choices(choices(&k, 0)), ["kita:1m", "kita:Bm"]);
    let tsumogiri = |k: &Kyoku| {
        k.events().iter().find_map(|e| match e {
            Event::Kita { pai, tsumogiri, .. } => Some((pai.to_string(), *tsumogiri)),
            _ => None,
        })
    };
    for (a, pai, want) in [
        ("kita:1m", "1m", false),
        ("kita:1m:tsumogiri", "1m", true),
        ("kita:Bm", "Bm", false),
    ] {
        let mut k = start();
        act_human(&mut k, 0, a);
        assert_eq!(tsumogiri(&k), Some((pai.to_string(), want)), "{a}");
    }
    let mut k = start();
    act(&mut k, 0, "kita:1m");
    assert_eq!(tsumogiri(&k), Some(("1m".into(), true)));
}

#[test]
fn four_1m_cannot_be_ankan_but_can_be_pulled() {
    let s0 = "1m 1m 1m 2p 3p 4p 2s 3s 4s 6s 6s 5p 6p";
    let k = Setup::new(fever(), [s0, J1, J2]).draws("1m").kyoku();
    assert!(!has(&k, 0, "ankan:1m"));
    assert!(has(&k, 0, "kita:1m"));
    let k = Setup::new(fever_with("[kita]\nankan_north = true"), [s0, J1, J2])
        .draws("1m")
        .kyoku();
    assert!(has(&k, 0, "ankan:1m"), "キーの値で決まる");
    // 抜きドラでない北の 4 枚は暗槓でき、切れる（`kita.*` は抜きドラの牌だけに効く）
    let s0 = "N N N 2p 3p 4p 2s 3s 4s 6s 6s 5p 6p";
    let k = Setup::new(fever(), [s0, J1, J2]).draws("N").kyoku();
    assert!(has(&k, 0, "ankan:N") && has(&k, 0, "dahai:N"));
}

#[test]
fn a_nuki_tile_drawn_after_riichi_is_pulled() {
    // 立直後にバ萬をツモ：切れない（discardable = false）ので、選べる手は抜くだけ＝エンジンが自動で抜く
    let mut k = Setup::new(fever(), [TENPAI, J1, J2])
        .draws("E 9p 9p Bm")
        .kyoku();
    act(&mut k, 0, "reach:E:tsumogiri");
    auto_until_seat(&mut k, 1);
    while !k
        .events()
        .iter()
        .any(|e| matches!(e, Event::Tsumo { actor: 0, pai, .. } if pai.to_string() == "Bm"))
    {
        auto(&mut k);
    }
    assert!(k.events().iter().any(|e| matches!(
        e,
        Event::Kita { actor: 0, pai, tsumogiri: true, .. } if pai.to_string() == "Bm"
    )));
    // 切れるルールなら選ぶ
    let mut k = Setup::new(fever_with("[kita]\ndiscardable = true"), [TENPAI, J1, J2])
        .draws("E 9p 9p Bm")
        .kyoku();
    act(&mut k, 0, "reach:E:tsumogiri");
    assert!(auto_until_seat(&mut k, 0));
    assert_eq!(choices(&k, 0), ["kita:Bm", "dahai:Bm:tsumogiri"]);
}

// ------------------------------------------------------------------ 抜き牌＝空牌

#[test]
fn pulling_does_not_break_ippatsu() {
    // 席 0 が立直 → だれかが抜く → 席 0 の次のツモで和了：一発が付く（席 1 が抜く、席 0 が自分で抜く、3 人とも抜く）
    for (draws, rinshan, pulls) in [
        ("E 1m 9p 7pr", "9s", 1),
        ("E 9p 9p 1m", "7pr", 1),
        ("E 1m Fm Bm", "9s 9s 7pr", 3),
    ] {
        for (breaks, ippatsu) in [(false, true), (true, false)] {
            let r = fever_with(&format!("[kita]\nbreaks_ippatsu = {breaks}"));
            let mut k = Setup::new(r, [TENPAI, J1, J2])
                .draws(draws)
                .rinshan(rinshan)
                .kyoku();
            act(&mut k, 0, "reach:E:tsumogiri");
            while !has(&k, 0, "tsumo") {
                let kita = k.decisions().iter().find_map(|d| {
                    let a = d.choices.iter().find(|a| a.to_string().starts_with("kita"));
                    a.map(|a| (d.seat, a.to_string()))
                });
                match kita {
                    Some((s, a)) => act(&mut k, s, &a),
                    None => auto(&mut k),
                }
            }
            act(&mut k, 0, "tsumo");
            let n = k
                .events()
                .iter()
                .filter(|e| matches!(e, Event::Kita { .. }))
                .count();
            assert_eq!(n, pulls);
            assert_eq!(
                yaku_of(&k).contains(&Yaku::Ippatsu),
                ippatsu,
                "{draws} breaks={breaks}"
            );
        }
    }
}

/// 席 0 が第 1 打に E を切り、次のツモから行動の列を打ってツモ和了したときの役
fn win_after(rules: Rules, draws: &str, rinshan: &str, acts: &[&str]) -> Vec<Yaku> {
    let mut k = Setup::new(rules, [TENPAI, J1, J2])
        .draws(draws)
        .rinshan(rinshan)
        .kyoku();
    act(&mut k, 0, "dahai:E:tsumogiri");
    assert!(auto_until_seat(&mut k, 0));
    for a in acts {
        act(&mut k, 0, a);
    }
    act(&mut k, 0, "tsumo");
    yaku_of(&k)
}

#[test]
fn replacement_draw_inherits_the_original_draw() {
    let rin = |y: &[Yaku]| y.contains(&Yaku::Rinshan);
    // (ツモ, 嶺上牌, 行動, inherit の嶺上開花)
    let cases: [(&str, &str, &[&str], bool); 5] = [
        // 例 1：通常のツモで抜き牌 → 抜く → 補充で和了：嶺上開花は付かない
        ("E 9p 9p 1m", "7pr", &["kita:1m"], false),
        // 続けて 2 回抜いても、元の引き（通常のツモ）のまま
        ("E 9p 9p 1m", "Fm 7pr", &["kita:1m", "kita:Fm"], false),
        // 例 2：槓 → 嶺上牌で抜き牌 → 抜く → 補充で和了：付く
        ("E 9p 9p 8s", "1m 7pr", &["ankan:8s", "kita:1m"], true),
        // 槓の嶺上牌から続けて 2 回抜いても付く
        (
            "E 9p 9p 8s",
            "1m Bm 7pr",
            &["ankan:8s", "kita:1m", "kita:Bm"],
            true,
        ),
        // 通常のツモで抜く → 補充の牌で槓 → 嶺上牌で和了：槓の嶺上牌なので付く
        ("E 9p 9p 1m", "8s 7pr", &["kita:1m", "ankan:8s"], true),
    ];
    for (draws, rinshan, acts, want) in cases {
        let y = win_after(fever(), draws, rinshan, acts);
        assert_eq!(rin(&y), want, "{acts:?}");
        assert!(y.contains(&Yaku::MenzenTsumo));
        // 足す前の動作（`rinshan`）では、補充のツモはいつも嶺上開花
        let y = win_after(
            fever_with("[kita]\nreplacement_draw = 'rinshan'"),
            draws,
            rinshan,
            acts,
        );
        assert!(rin(&y), "{acts:?}");
    }
}

#[test]
fn pulling_at_haitei_then_winning_on_the_replacement_is_haitei() {
    // ツモ山 59 枚の最後（58）は席 1（58 を 3 で割った余り 1）
    // (補充の扱い, `wall.haitei_on_last_rinshan`, 海底摸月, 嶺上開花)。キーは嶺上牌として扱うツモだけに効く（D-171 の 8）
    for (value, key, haitei, rinshan) in [
        ("inherit", true, true, false),
        ("inherit", false, true, false),
        ("rinshan", false, false, true),
        ("rinshan", true, true, true),
    ] {
        let r = fever_with(&format!(
            "[kita]\nreplacement_draw = '{value}'\n[wall]\nhaitei_on_last_rinshan = {key}"
        ));
        let last = pile_len(&r) - 1;
        assert_eq!((pile_len(&r), last % 3), (59, 1));
        let mut k = Setup::new(r, [J1, TENPAI, J2])
            .at(last, "Bm")
            .rinshan("7pr")
            .kyoku();
        while !has(&k, 1, "kita:Bm") {
            auto(&mut k);
            assert!(!k.is_done());
        }
        assert_eq!(k.live_remaining(), 0);
        act(&mut k, 1, "kita:Bm");
        act(&mut k, 1, "tsumo");
        let y = yaku_of(&k);
        assert_eq!(y.contains(&Yaku::Haitei), haitei, "{value} {key}");
        assert_eq!(y.contains(&Yaku::Rinshan), rinshan, "{value} {key}");
    }
}

#[test]
fn first_turn_survives_pulling_for_tenhou_and_chiihou() {
    let win = |r: Rules, seat: u8| {
        let (hands, draws) = if seat == 0 {
            ([TENPAI, J1, J2], "1m")
        } else {
            ([J1, TENPAI, J2], "9p 1m")
        };
        let mut k = Setup::new(r, hands).draws(draws).rinshan("7pr").kyoku();
        while !has(&k, seat, "kita:1m") {
            auto(&mut k);
        }
        act(&mut k, seat, "kita:1m");
        act(&mut k, seat, "tsumo");
        yaku_of(&k)
    };
    assert_eq!(win(fever(), 0), [Yaku::Tenhou]);
    assert_eq!(win(fever(), 1), [Yaku::Chiihou]);
    // 2 つのキーのどちらが欠けても残らない
    for o in [
        "[kita]\nbreaks_first_turn = true",
        "[kita]\nreplacement_draw = 'rinshan'",
    ] {
        for seat in [0, 1] {
            let y = win(fever_with(o), seat);
            assert!(
                !y.contains(&Yaku::Tenhou) && !y.contains(&Yaku::Chiihou),
                "{o}"
            );
        }
    }
}

#[test]
fn first_turn_survives_pulling_for_double_riichi() {
    for (breaks, want) in [(false, Yaku::DoubleRiichi), (true, Yaku::Riichi)] {
        let r = fever_with(&format!("[kita]\nbreaks_first_turn = {breaks}"));
        // 席 0 が抜いてから切り、席 1 も抜いてから立直
        let mut k = Setup::new(r, [J1, TENPAI, J2])
            .draws("1m Fm 9p 9p 7pr")
            .rinshan("9p E")
            .kyoku();
        act(&mut k, 0, "kita:1m");
        while !has(&k, 1, "kita:Fm") {
            auto(&mut k);
        }
        act(&mut k, 1, "kita:Fm");
        act(&mut k, 1, "reach:E:tsumogiri");
        while !has(&k, 1, "tsumo") {
            auto(&mut k);
        }
        act(&mut k, 1, "tsumo");
        assert!(yaku_of(&k).contains(&want), "breaks={breaks}");
    }
}

#[test]
fn first_turn_survives_pulling_for_kyushu_kyuhai() {
    // 九種九牌のあるルールで（フィーバーには途中流局がない）：1m を抜いた後の補充のツモでも宣言できる
    let s0 = "1m 9m 1p 9p 1s 9s E S W N 2p 3p 5s";
    for (o, want) in [
        ("", true),
        ("breaks_first_turn = true", false),
        ("replacement_draw = 'rinshan'", false),
    ] {
        let r = tenhou_tiles(&format!("[draws]\nkyushu_kyuhai = true\n[kita]\n{o}"));
        let mut k = Setup::new(r, [s0, J1, J2]).draws("P").rinshan("C").kyoku();
        assert!(has(&k, 0, "kyushu"), "{o}");
        act(&mut k, 0, "kita:1m");
        assert_eq!(has(&k, 0, "kyushu"), want, "{o}");
    }
}

// ------------------------------------------------------------------ 抜いた牌へのロン

/// 席 1：1m 待ちの国士無双、席 2：1m 単騎（一気通貫）
const KOKUSHI_1M: &str = "9m 1p 9p 1s 9s E S W N P F C C";
const TANKI_1M: &str = "1m 1p 2p 3p 4p 5p 6p 7p 8p 9p 2s 3s 4s";
const PULLER: &str = "1m 1m 2p 6p 9p 3s 7s 8s S W E F P";

#[test]
fn only_kokushi_can_ron_a_pulled_tile() {
    let seats = |o: &str| {
        let mut k = Setup::new(tenhou_tiles(o), [PULLER, KOKUSHI_1M, TANKI_1M])
            .draws("5s")
            .kyoku();
        act(&mut k, 0, "kita:1m");
        (has(&k, 1, "ron"), has(&k, 2, "ron"))
    };
    assert_eq!(seats(""), (true, false), "kokushi_only");
    assert_eq!(seats("[kita]\nron_on_kita_hands = 'any'"), (true, true));
    assert_eq!(seats("[kita]\nron_on_kita = false"), (false, false));
}

#[test]
fn kokushi_ron_on_a_pulled_tile_pays_the_same_with_or_without_chankan() {
    // 役満なので、槍槓を付けても付けなくても役の一覧と点数は同じ（D-171。FEVER_RULES_PLAN §11.5 の 1）
    let run = |chankan: bool| {
        let o = format!("[kita]\nron_counts_as_chankan = {chankan}");
        let mut k = Setup::new(tenhou_tiles(&o), [PULLER, KOKUSHI_1M, TANKI_1M])
            .draws("5s")
            .kyoku();
        act(&mut k, 0, "kita:1m");
        act(&mut k, 1, "ron");
        let h = hora(&k);
        assert_eq!((h.actor, h.target), (1, 0));
        (yaku_of(&k), h.deltas.clone())
    };
    assert_eq!(run(false), run(true));
    assert_eq!(run(false).0, [Yaku::Kokushi]);
}

#[test]
fn a_hand_that_cannot_ron_the_pulled_tile_does_not_become_furiten() {
    // 席 2 は 1m 単騎。席 0 が 1m を抜き、続けて手の 1m を切る（切れるキーにして確かめる）
    let junk = "9m 1p 4p 8p 2s 6s 9s S W P F C 3p";
    for (hands, want) in [("kokushi_only", true), ("any", false)] {
        let r = tenhou_tiles(&format!(
            "[kita]\ndiscardable = true\nron_on_kita_hands = '{hands}'"
        ));
        let mut k = Setup::new(r, [PULLER, junk, TANKI_1M]).draws("5s").kyoku();
        act(&mut k, 0, "kita:1m");
        // any ならロンを見送る
        while !has(&k, 0, "dahai:1m") {
            auto(&mut k);
        }
        act(&mut k, 0, "dahai:1m");
        assert_eq!(has(&k, 2, "ron"), want, "{hands}");
    }
}

// ------------------------------------------------------------------ 天鳳三麻・雀魂三麻は今の値のまま

#[test]
fn tenhou_and_mjsoul_keep_their_behaviour_in_the_same_scenes() {
    use mj_core::scenario::Scenario;
    for r in [presets::tenhou_sanma(), presets::mjsoul_sanma()] {
        assert!(r.draws.kyushu_kyuhai && r.draws.suukaikan);
        // 通常のツモの北を抜いて補充で和了：嶺上開花が付き、一発は消える
        let mut k = Scenario::new(r.clone(), &[TENPAI, J1, J2])
            .draws("E 9p 9p N")
            .rinshan("7p")
            .kyoku();
        act(&mut k, 0, "reach:E:tsumogiri");
        while !has(&k, 0, "kita") {
            auto(&mut k);
        }
        act(&mut k, 0, "kita");
        act(&mut k, 0, "tsumo");
        let y = yaku_of(&k);
        assert!(y.contains(&Yaku::Rinshan) && !y.contains(&Yaku::Ippatsu));
        // 第 1 ツモの北を抜いて和了：天和ではなく嶺上開花
        let mut k = Scenario::new(r.clone(), &[TENPAI, J1, J2])
            .draws("N")
            .rinshan("7p")
            .kyoku();
        act(&mut k, 0, "kita");
        act(&mut k, 0, "tsumo");
        let y = yaku_of(&k);
        assert!(y.contains(&Yaku::Rinshan) && !y.contains(&Yaku::Tenhou));
        // 九種九牌は最初のツモで出て、北を抜いた後は出ない
        let s0 = "1m 9m 1p 9p 1s 9s E S W N 2p 3p 5s";
        let mut k = Scenario::new(r.clone(), &[s0, J1, J2])
            .draws("P")
            .rinshan("C")
            .kyoku();
        assert!(has(&k, 0, "kyushu"));
        act(&mut k, 0, "kita");
        assert!(!has(&k, 0, "kyushu"));
        // 1m はふつうの牌：切れて、抜けず、4 枚で暗槓できる。北も暗槓できる
        let s0 = "1m 1m 1m N N N N 2p 3p 4p 5p 6p 8p";
        let k = Scenario::new(r.clone(), &[s0, J1, J2]).draws("1m").kyoku();
        assert!(has(&k, 0, "ankan:1m") && has(&k, 0, "ankan:N"));
        assert!(has(&k, 0, "dahai:1m"));
        assert_eq!(kita_choices(choices(&k, 0)), ["kita"]);
        // 北抜きへのロンは国士無双でなくてもできる
        let tanki = "N 1p 2p 3p 4p 5p 6p 7p 8p 9p 2s 3s 4s";
        let mut k = Scenario::new(r, &["N 1m 9m 2p 6p 9p 3s 7s S W F F C", tanki, J2])
            .draws("E")
            .kyoku();
        act(&mut k, 0, "kita");
        assert!(has(&k, 1, "ron"));
    }
}
