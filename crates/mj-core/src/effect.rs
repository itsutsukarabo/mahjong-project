//! 牌の効果の番号表（段 2 の T4 の前の作り。CUSTOM_TILES_PLAN §5.1、要件 §4.3）。
//!
//! 番号は一度決めたら変えない。足す時は後ろに足すだけ（D-038 と同じ）。番号の守りは `fixtures/effects.txt` と比べるテスト
//! （`tests/effects_frozen.rs`）：番号を消す・変える・並べ替えると落ち、後ろに足すのだけが通る。
//! まだどこからも読まない（効き所の問い合わせ〔Q-フィーバー-2 の答え〕と `tiles.set` は T4）。今のプリセットの動きは変えない。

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

/// 番号表の 1 行
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EffectInfo {
    pub effect: Effect,
    /// 番号（牌譜・CSV に書く数）
    pub id: u16,
    /// 名前（CSV の書き出し・牌譜の案で使う英字。要件 §5）
    pub name: &'static str,
    /// 画面の言葉
    pub title: &'static str,
    /// 数の上限（下限はどれも 0。Q10・Q35 の答え）
    pub max: u32,
}

const fn row(effect: Effect, name: &'static str, title: &'static str, max: u32) -> EffectInfo {
    EffectInfo {
        effect,
        id: effect as u16,
        name,
        title,
        max,
    }
}

/// 番号表（番号の順）。足す時は後ろに足し、`fixtures/effects.txt` にも 1 行足す
pub const EFFECTS: &[EffectInfo] = &[
    row(Effect::Dora, "dora", "ドラ", 13),
    row(Effect::Chips, "chips", "祝儀", 100),
    row(Effect::AliceFall, "alice_fall", "転落カウント", 13),
    row(Effect::NukiUsable, "nuki_usable", "和了に使える抜き牌", 13),
    row(Effect::NukiDead, "nuki_dead", "和了に使えない抜き牌", 13),
    row(Effect::AutoTsumo, "auto_tsumo", "自動ツモ", 0),
    row(Effect::ChipsMul, "chips_mul", "祝儀を掛ける", 0),
    row(Effect::ScoreDigit, "score_digit", "持ち点の数字を足す", 0),
];

impl Effect {
    /// 番号
    pub fn id(self) -> u16 {
        self as u16
    }

    /// 番号から引く。知らない番号は None（読む側は黙って捨てずに断る。§5.1）
    pub fn from_id(id: u16) -> Option<Effect> {
        EFFECTS.iter().find(|r| r.id == id).map(|r| r.effect)
    }

    /// 名前から引く
    pub fn from_name(name: &str) -> Option<Effect> {
        EFFECTS.iter().find(|r| r.name == name).map(|r| r.effect)
    }

    /// 表の行
    pub fn info(self) -> &'static EffectInfo {
        EFFECTS
            .iter()
            .find(|r| r.effect == self)
            .expect("every effect has a row")
    }

    /// 数が範囲（0〜上限）にあるか。外なら断る理由の文
    pub fn check_value(self, value: u32) -> Result<(), String> {
        let i = self.info();
        if value > i.max {
            Err(format!(
                "effect {} ({}) must be 0..={} (got {value})",
                i.id, i.name, i.max
            ))
        } else {
            Ok(())
        }
    }
}

/// 1 つの牌に付ける効果の並び（番号, 数）を確かめる：知らない番号・範囲の外・同じ番号の 2 回（Q11）・効果 4 と 5 を一緒に（§5.4）を断る
pub fn check_tile_effects(effects: &[(u16, u32)]) -> Result<(), String> {
    let mut seen: Vec<Effect> = Vec::new();
    for &(id, value) in effects {
        let e = Effect::from_id(id).ok_or_else(|| format!("effect {id} is not known"))?;
        if seen.contains(&e) {
            return Err(format!("effect {id} ({}) is given twice", e.info().name));
        }
        e.check_value(value)?;
        seen.push(e);
    }
    if seen.contains(&Effect::NukiUsable) && seen.contains(&Effect::NukiDead) {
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
            assert_eq!(r.effect.id(), r.id);
            assert_eq!(Effect::from_id(r.id), Some(r.effect));
            assert_eq!(Effect::from_name(r.name), Some(r.effect));
            assert_eq!(EFFECTS.iter().filter(|x| x.name == r.name).count(), 1);
        }
        assert_eq!(Effect::from_id(0), None);
        assert_eq!(Effect::from_id(EFFECTS.len() as u16 + 1), None);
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
}
