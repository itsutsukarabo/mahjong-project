//! 牌の効果の番号表と効き所（段 2 の T4。CUSTOM_TILES_PLAN §5.1・§5.8、要件 §4.3、Q-フィーバー-2 の答え）。
//!
//! 番号は一度決めたら変えない。足す時は後ろに足すだけ（D-038 と同じ）。番号の守りは `fixtures/effects/effects.txt` と比べるテスト
//! （`tests/effects_frozen.rs`）：番号を消す・変える・並べ替えると落ち、後ろに足すのだけが通る。
//!
//! エンジンが効果を読むのは「効き所」（[`Site`]）ごとの問い合わせ 1 つ（[`crate::tile_table::TileTable::site_hits`]）だけ。
//! 効き所の中の分かれ道（1 枚あたりの量の決め方）は、番号表の行の [`EffectInfo::sites`] から決め、効果の名前では決め打ちにしない。
//! 新しい効き所の要る効果は、その都度、問いの箱で設計を出す（オーナー 2026-12-31）。今のプリセット（`tiles.set` が空）は効果を読まない。

/// 牌の効果の番号
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[repr(u16)]
pub enum Effect {
    /// ドラ（1 枚ごとに翻を足す。§5.2）
    Dora = 1,
    /// 祝儀（1 枚ごとの祝儀の枚数。§5.3）
    Chips = 2,
    /// 転落カウント（新しいアリスの初期値。§6）
    AliceFall = 3,
    /// 和了に使える抜き牌（抜いた時のドラ。§5.5）
    NukiUsable = 4,
    /// 和了に使えない抜き牌（抜いた時のドラ。§5.5）
    NukiDead = 5,
    /// 自動ツモ（立直の後にツモったら和了。§7）
    AutoTsumo = 6,
    /// 祝儀を掛ける（1 ＋ 枚数 の倍率。§5.6、オーナー 2026-12-31）
    ChipsMul = 7,
    /// 持ち点の数字を足す（§5.7、オーナー 2026-12-31）
    ScoreDigit = 8,
}

/// 効き所：エンジンの中で効果が効く所（Q-フィーバー-2 の答え）。新しい効き所は、問いの箱で設計を出してから足す
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Site {
    /// 和了の翻を足す（役の名前は `TileDora`。§5.2）
    Han,
    /// 祝儀を足す（足す段。§5.8）
    ChipsAdd,
    /// 祝儀を掛ける（掛ける段。倍率 ＝ 1 ＋ 量の和。§5.8）
    ChipsMul,
    /// 新しいアリスの転落カウントの初期値（T5）
    AliceFall,
    /// 抜いた時のドラ（T4 の後の区切り）
    Nuki,
    /// 和了の形に使えない（T4 の後の区切り）
    Unusable,
    /// 立直の後のツモで和了（T6）
    AutoTsumo,
}

/// 1 枚あたりの量の決め方
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Amount {
    /// 行に書いた数
    Value,
    /// 1
    One,
    /// 局面の持ち点（[`Position::score`]）を 10 進法で書いた時の各桁の数字の最大。マイナスは 0（§5.7）
    MaxDigitOfScore,
}

/// 効果が読む局面の値（効果 8 の持ち点など）。効き所の問い合わせに渡す
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Position {
    /// 和了を成り立たせた時点の自分の持ち点（立直棒を出した後、この和了の点の受け取りより前。§5.7）
    pub score: i32,
}

/// 番号表の 1 行
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EffectInfo {
    /// 番号（牌譜・CSV に書く数）
    pub id: u16,
    /// 名前（CSV の書き出し・牌譜の案で使う英字。要件 §5）
    pub name: &'static str,
    /// 画面の言葉
    pub title: &'static str,
    /// 数の上限（下限はどれも 0。Q10・Q35 の答え）
    pub max: u32,
    /// 効く所と、1 枚あたりの量の決め方
    pub sites: &'static [(Site, Amount)],
    /// 祝儀の内訳の種類（`chips.items` の `kind`。祝儀の効き所の行だけ。LOG_FORMAT の案は Q-フィーバー-8）
    pub chip_kind: &'static str,
    /// 今の区切りのエンジンが読むか（読まない効果を `tiles.set` に書いたら、validate が断る。黙って効かせないことはしない）
    pub made: bool,
}

const fn row(
    effect: Effect,
    name: &'static str,
    title: &'static str,
    max: u32,
    sites: &'static [(Site, Amount)],
    chip_kind: &'static str,
    made: bool,
) -> EffectInfo {
    EffectInfo {
        id: effect as u16,
        name,
        title,
        max,
        sites,
        chip_kind,
        made,
    }
}

/// 番号表（番号の順）。足す時は後ろに足し、`fixtures/effects/effects.txt` にも 1 行足す
pub const EFFECTS: &[EffectInfo] = &[
    row(
        Effect::Dora,
        "dora",
        "ドラ",
        13,
        &[(Site::Han, Amount::Value)],
        "",
        true,
    ),
    row(
        Effect::Chips,
        "chips",
        "祝儀",
        100,
        &[(Site::ChipsAdd, Amount::Value)],
        "tile",
        true,
    ),
    row(
        Effect::AliceFall,
        "alice_fall",
        "転落カウント",
        13,
        &[(Site::AliceFall, Amount::Value)],
        "",
        // 段 2 の T5 で作った（新しいアリスの転落カウントの初期値）
        true,
    ),
    row(
        Effect::NukiUsable,
        "nuki_usable",
        "和了に使える抜き牌",
        13,
        &[(Site::Nuki, Amount::Value)],
        "",
        // 段 2 の T4e-ii で作った（抜ける牌と抜きの翻。T4e-i のエンジンの抜きを validate が通す）
        true,
    ),
    row(
        Effect::NukiDead,
        "nuki_dead",
        "和了に使えない抜き牌",
        13,
        &[(Site::Nuki, Amount::Value), (Site::Unusable, Amount::One)],
        "",
        // 段 2 の T4e-ii で作った（抜ける牌と抜きの翻。T4e-i のエンジンの抜きを validate が通す）
        true,
    ),
    row(
        Effect::AutoTsumo,
        "auto_tsumo",
        "自動ツモ",
        0,
        &[(Site::AutoTsumo, Amount::One)],
        "",
        // 段 2 の T6 で作った（立直の後のツモで、黒の牌を和了牌にして和了。§7）
        true,
    ),
    row(
        Effect::ChipsMul,
        "chips_mul",
        "祝儀を掛ける",
        0,
        &[(Site::ChipsMul, Amount::One)],
        "tile_mul",
        true,
    ),
    row(
        Effect::ScoreDigit,
        "score_digit",
        "持ち点の数字を足す",
        0,
        &[(Site::ChipsAdd, Amount::MaxDigitOfScore)],
        "score_digit",
        true,
    ),
];

/// テストの中だけの仮の効果（Q-フィーバー-2 の答え：すでにある効き所に付けたら、表の 1 行だけで効くことを確かめる）。
/// 番号は番号表の後ろに足す番号と重ならないよう、大きな数にした
#[cfg(test)]
pub(crate) const TEST_EFFECTS: &[EffectInfo] = &[
    EffectInfo {
        id: 900,
        name: "test_chips_add",
        title: "（テスト）祝儀を 1 枚あたり数だけ足す",
        max: 100,
        sites: &[(Site::ChipsAdd, Amount::Value)],
        chip_kind: "test_tile",
        made: true,
    },
    EffectInfo {
        id: 901,
        name: "test_han",
        title: "（テスト）翻を 1 枚あたり 1 足す",
        max: 0,
        sites: &[(Site::Han, Amount::One)],
        chip_kind: "",
        made: true,
    },
];

/// 番号から表の行を引く（テストの中では仮の効果も）。知らない番号は None（読む側は黙って捨てずに断る。§5.1）
pub fn info_of(id: u16) -> Option<&'static EffectInfo> {
    let found = EFFECTS.iter().find(|r| r.id == id);
    #[cfg(test)]
    let found = found.or_else(|| TEST_EFFECTS.iter().find(|r| r.id == id));
    found
}

impl Effect {
    /// 全部の効果（番号の順）
    pub const ALL: [Effect; 8] = [
        Effect::Dora,
        Effect::Chips,
        Effect::AliceFall,
        Effect::NukiUsable,
        Effect::NukiDead,
        Effect::AutoTsumo,
        Effect::ChipsMul,
        Effect::ScoreDigit,
    ];

    /// 番号
    pub fn id(self) -> u16 {
        self as u16
    }

    /// 番号から引く。知らない番号は None（読む側は黙って捨てずに断る。§5.1）
    pub fn from_id(id: u16) -> Option<Effect> {
        Self::ALL.into_iter().find(|e| e.id() == id)
    }

    /// 名前から引く
    pub fn from_name(name: &str) -> Option<Effect> {
        EFFECTS
            .iter()
            .find(|r| r.name == name)
            .and_then(|r| Effect::from_id(r.id))
    }

    /// 表の行
    pub fn info(self) -> &'static EffectInfo {
        EFFECTS
            .iter()
            .find(|r| r.id == self.id())
            .expect("every effect has a row")
    }

    /// 数が範囲（0〜上限）にあるか。外なら断る理由の文
    pub fn check_value(self, value: u32) -> Result<(), String> {
        check_value(self.info(), value)
    }
}

fn check_value(i: &EffectInfo, value: u32) -> Result<(), String> {
    if value > i.max {
        Err(format!(
            "effect {} ({}) must be 0..={} (got {value})",
            i.id, i.name, i.max
        ))
    } else {
        Ok(())
    }
}

/// 量の決め方 `a` で、行の数 `value` と局面 `pos` から 1 枚あたりの量
pub fn amount(a: Amount, value: u32, pos: &Position) -> u32 {
    match a {
        Amount::Value => value,
        Amount::One => 1,
        Amount::MaxDigitOfScore => max_digit(pos.score),
    }
}

/// 10 進法で書いた時の各桁の数字の最大。マイナスは 0（§5.7 の例：29,000 → 9、30,000 → 3、105,000 → 5）
pub fn max_digit(score: i32) -> u32 {
    if score <= 0 {
        return 0;
    }
    let mut n = score as u32;
    let mut best = 0;
    while n > 0 {
        best = best.max(n % 10);
        n /= 10;
    }
    best
}

/// 1 つの牌に付ける効果の並び（番号, 数）を確かめる：知らない番号・範囲の外・同じ番号の 2 回（Q11）・効果 4 と 5 を一緒に（§5.4）を断る
pub fn check_tile_effects(effects: &[(u16, u32)]) -> Result<(), String> {
    let mut seen: Vec<u16> = Vec::new();
    for &(id, value) in effects {
        let i = info_of(id).ok_or_else(|| format!("effect {id} is not known"))?;
        if seen.contains(&id) {
            return Err(format!("effect {id} ({}) is given twice", i.name));
        }
        check_value(i, value)?;
        seen.push(id);
    }
    if seen.contains(&Effect::NukiUsable.id()) && seen.contains(&Effect::NukiDead.id()) {
        return Err(
            "4（和了に使える抜き牌）と 5（和了に使えない抜き牌）は同じ牌に付けられません".into(),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_the_discriminants_in_order_and_names_are_unique() {
        for (i, r) in EFFECTS.iter().enumerate() {
            assert_eq!(usize::from(r.id), i + 1, "{r:?}");
            let e = Effect::from_id(r.id).unwrap();
            assert_eq!(e.id(), r.id);
            assert_eq!(Effect::from_name(r.name), Some(e));
            assert_eq!(EFFECTS.iter().filter(|x| x.name == r.name).count(), 1);
            assert!(!r.sites.is_empty());
        }
        assert_eq!(Effect::ALL.len(), EFFECTS.len());
        assert_eq!(Effect::from_id(0), None);
        assert_eq!(Effect::from_id(EFFECTS.len() as u16 + 1), None);
        // 仮の効果は番号表の外（テストの中だけ）
        for t in TEST_EFFECTS {
            assert!(Effect::from_id(t.id).is_none());
            assert!(EFFECTS.iter().all(|r| r.id != t.id && r.name != t.name));
        }
    }

    #[test]
    fn ranges_follow_the_answers() {
        // Q10・Q35：1・3・4・5 は 0〜13、2 は 0〜100、6・7・8 は 0 だけ
        let max = |e: Effect| e.info().max;
        assert_eq!(
            [1u16, 2, 3, 4, 5, 6, 7, 8].map(|i| max(Effect::from_id(i).unwrap())),
            [13, 100, 13, 13, 13, 0, 0, 0]
        );
        assert!(Effect::Dora.check_value(13).is_ok());
        assert!(Effect::Dora.check_value(14).is_err());
        assert!(Effect::ChipsMul.check_value(0).is_ok());
        assert!(Effect::ChipsMul.check_value(1).is_err());
    }

    #[test]
    fn a_tile_refuses_unknown_twice_out_of_range_and_both_nuki() {
        assert!(check_tile_effects(&[]).is_ok());
        assert!(check_tile_effects(&[(1, 1), (4, 1), (7, 0)]).is_ok());
        assert!(
            check_tile_effects(&[(9, 0)])
                .unwrap_err()
                .contains("not known")
        );
        assert!(
            check_tile_effects(&[(1, 1), (1, 2)])
                .unwrap_err()
                .contains("twice")
        );
        assert!(
            check_tile_effects(&[(2, 101)])
                .unwrap_err()
                .contains("0..=100")
        );
        assert!(
            check_tile_effects(&[(4, 1), (5, 1)])
                .unwrap_err()
                .contains("同じ牌")
        );
    }

    /// 効果 8 の例の表（オーナー 2026-12-31 の C。そのままテストにする）
    #[test]
    fn max_digit_follows_the_owner_table() {
        for (score, digit) in [
            (29_000, 9),
            (30_000, 3),
            (105_000, 5),
            (29_500, 9),
            (900, 9),
            (0, 0),
            (-1, 0),
            (-29_000, 0),
        ] {
            assert_eq!(max_digit(score), digit, "{score}");
            assert_eq!(
                amount(Amount::MaxDigitOfScore, 0, &Position { score }),
                digit
            );
        }
    }

    /// 効き所の分かれ道は番号表の行から決まる（効果の名前で決め打ちにしない）
    #[test]
    fn sites_come_from_the_table() {
        let sites = |e: Effect| e.info().sites;
        assert_eq!(sites(Effect::Dora), &[(Site::Han, Amount::Value)]);
        assert_eq!(sites(Effect::Chips), &[(Site::ChipsAdd, Amount::Value)]);
        assert_eq!(sites(Effect::ChipsMul), &[(Site::ChipsMul, Amount::One)]);
        assert_eq!(
            sites(Effect::ScoreDigit),
            &[(Site::ChipsAdd, Amount::MaxDigitOfScore)]
        );
        // 全部の効果を作った（3 は T5、4・5 は T4e-ii、6 は T6）
        let made: Vec<u16> = EFFECTS.iter().filter(|r| r.made).map(|r| r.id).collect();
        assert_eq!(made, [1, 2, 3, 4, 5, 6, 7, 8]);
    }
}
