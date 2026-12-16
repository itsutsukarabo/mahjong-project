//! 見張りの項目「オーラス 3 位で、着順の変わらない和了」の数え方（STAGE3_PLAN §11.2、オーナー 2026-12-17）
#[path = "../examples/oorasu_third.rs"]
mod third;

use mj_core::rules::Rules;
use serde_json::{Value, json};
use third::{Win, scenes, summary, ura_dist};

fn rules() -> Value {
    serde_json::to_value(mj_core::rules::presets::tenhou_sanma()).expect("json")
}

/// オーラスの 1 局だけの牌譜。席 0 が親、3 位は席 `third`（10,000 点）。席 1 は 2 位
#[allow(clippy::too_many_arguments)]
fn log(
    second: i32,
    third: usize,
    tehai: &str,
    pai: &str,
    (han, fu, ura_han): (u64, u64, u64),
    riichi: bool,
    ura: &str,
    tail: bool,
) -> Vec<Value> {
    let mut start = [0i32; 3];
    let others: Vec<usize> = (0..3).filter(|s| *s != third).collect();
    start[third] = 10_000;
    start[others[0]] = 105_000 - 10_000 - second;
    start[others[1]] = second;
    let loser = others[0];
    let t = |s: &str| -> Vec<String> { s.split(' ').map(String::from).collect() };
    let rules: Rules = serde_json::from_value(rules()).expect("rules");
    let (base, _) = mj_core::yaku::base_and_limit(&rules, han as u8, fu as u8, 0);
    let ctx = mj_core::score::PayCtx {
        n: 3,
        oya: 0,
        honba: 0,
    };
    let d = mj_core::score::hora_deltas(
        &rules,
        ctx,
        third as u8,
        Some(loser as u8),
        base,
        None,
        true,
    )
    .0;
    let after: Vec<i32> = (0..3).map(|i| start[i] + d[i]).collect();
    let mut yaku = vec![json!({"id": "riichi", "han": han - ura_han})];
    if ura_han > 0 {
        yaku.push(json!({"id": "ura", "han": ura_han}));
    }
    let mut v = vec![
        json!({"type": "game_start", "kyoku_idx": -1, "rules": serde_json::to_value(&rules).expect("json")}),
        json!({"type": "kyoku_start", "kyoku_idx": 5, "bakaze": "S", "kyoku": 3, "honba": 0, "kyotaku": 0, "oya": 0, "scores": start, "dora_indicator": "E"}),
    ];
    if riichi {
        v.push(json!({"type": "reach_accepted", "kyoku_idx": 5, "actor": third}));
    }
    v.push(json!({"type": "dahai", "kyoku_idx": 5, "actor": loser, "pai": pai}));
    let ura: Vec<String> = if riichi { t(ura) } else { vec![] };
    v.push(json!({"type": "hora", "kyoku_idx": 5, "actor": third, "target": loser, "pai": pai, "hand": {"tehai": t(tehai), "melds": []},
                  "yaku": yaku, "han": han, "fu": fu, "yakuman": 0, "ura_indicators": ura}));
    v.push(json!({"type": "kyoku_end", "kyoku_idx": 5, "scores": after}));
    if tail {
        v.push(json!({"type": "kyoku_start", "kyoku_idx": 6, "bakaze": "E", "kyoku": 1, "scores": [0, 0, 0]}));
    }
    v
}

const HAND: &str = "2p 3p 4p 5p 6p 7p 2s 3s 4s 6s 7s 9s 9s";

fn win(v: &[Value]) -> Win {
    let s = scenes(0, v);
    assert_eq!(s.len(), 1);
    s[0].win.clone().expect("win")
}

#[test]
fn a_cheap_win_out_of_reach_is_a_mistake() {
    // 2 位は 60,000 点：1 翻の立直では、裏ドラが何枚乗っても届かない（1 枚の表示牌で増えるのは多くて 2 翻）
    let w = win(&log(60_000, 1, HAND, "8s", (1, 30, 0), true, "1m", false));
    assert!(w.same && w.ends && w.riichi && w.mistake());
    // ダマは、裏ドラで届く点差でも数える
    let w = win(&log(12_500, 1, HAND, "8s", (1, 30, 0), false, "", false));
    assert!(w.same && w.mistake());
}

#[test]
fn a_riichi_that_ura_could_have_raised_is_not_a_mistake() {
    // 1 翻 30 符（子のロン 1,000 点）では 2,500 点差に届かないが、裏ドラ 2 翻（9s の表示牌 8s）で 3 翻 3,900 点なら届く
    let w = win(&log(12_500, 1, HAND, "8s", (1, 30, 0), true, "1m", false));
    assert!(w.same && !w.mistake());
    assert!(w.ura_raise > 0.0 && w.ura_raise < 1.0, "{}", w.ura_raise);
    // 実際に 1 枚乗っていて届かなかった場合も、別の表示牌なら届いた
    let w = win(&log(13_500, 1, HAND, "8s", (2, 30, 1), true, "1p", false));
    assert!(w.same && !w.mistake());
}

#[test]
fn a_win_that_raises_the_rank_is_not_a_mistake_and_the_dealer_is_left_out() {
    let w = win(&log(12_500, 1, HAND, "8s", (4, 40, 0), true, "1m", false));
    assert!(!w.same && !w.mistake());
    let v = log(60_000, 0, HAND, "8s", (1, 30, 0), false, "", false);
    let s = scenes(0, &v);
    assert!(s[0].oya);
    let o = summary(1, &s);
    assert_eq!(o["oorasu"]["scenes"], 0);
    assert_eq!(o["oya_wins_not_counted"], 1);
}

#[test]
fn a_win_that_does_not_end_the_game_is_counted_apart() {
    let s = scenes(0, &log(60_000, 1, HAND, "8s", (1, 30, 0), false, "", true));
    let o = summary(1, &s);
    assert_eq!(o["oorasu"]["wins_that_end"], 0);
    assert_eq!(o["oorasu"]["continue_same_rank"], 1);
    assert_eq!(o["oorasu"]["per_scene"]["k"], 0.0);
}

#[test]
fn ura_only_uses_tiles_the_winner_cannot_see() {
    let rules: Rules = serde_json::from_value(rules()).expect("rules");
    let (mut held, mut unseen) = ([0u32; 34], [0u32; 34]);
    held[9] = 3; // 1p を 3 枚
    unseen[17] = 1; // 9p（1p が裏ドラ）が残り 1 枚
    unseen[27] = 3; // 東が 3 枚（南は持っていない）
    let d = ura_dist(&rules, &held, &unseen, 1);
    assert_eq!(d, vec![0.75, 0.0, 0.0, 0.25]);
    // 2 枚めくるとき、1 枚しか残っていない 9p は 1 回だけ
    let d = ura_dist(&rules, &held, &unseen, 2);
    assert_eq!((d.len(), d[3]), (4, 0.5));
    unseen[17] = 0;
    assert_eq!(ura_dist(&rules, &held, &unseen, 1), vec![1.0]);
}
