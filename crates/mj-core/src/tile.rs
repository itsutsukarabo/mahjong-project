//! 牌の型。
//!
//! 牌の種類（kind）は 0..34 の連番：
//! `0..9` = 1m..9m、`9..18` = 1p..9p、`18..27` = 1s..9s、`27..34` = 東南西北白發中。
//! 表記は MJAI と同じ（`1m`, `5pr`, `E`, `P` など。`docs/spec/LOG_FORMAT.md` §3）。
//!
//! 2026-12-11（段 F1-1a、FEVER_RULES_PLAN §3.1 の案 T1）：種類の中の別の牌の印 [`Variant`]（赤・虹・白ポッチ）。
//! 赤は 5（赤ドラ）と 7（フィーバーの赤 7）、虹は 7、白ポッチは白だけ。今のルール（天鳳三麻・雀魂三麻）では赤 5 しか出ない。
//! 表記：赤 7 `7mr`、虹 7 `7mn`、白ポッチ `Pp`。フィ萬 `Fm`・バ萬 `Bm` は萬子の 3m・5m の枠（種類 2・4）に印を付けて置く
//! （オーナー 2026-12-16、FEVER_RULES_PLAN §16。形の判定は枠の種類のまま、表記だけが 3m・5m と別になる）

use std::fmt;
use std::str::FromStr;

/// 牌の種類の数。
pub const NUM_KINDS: usize = 34;

/// 字牌の表記（東南西北白發中）。
const HONOR_NAMES: [&str; 7] = ["E", "S", "W", "N", "P", "F", "C"];

/// 数牌の色。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Suit {
    Man,
    Pin,
    Sou,
}

impl Suit {
    pub const ALL: [Suit; 3] = [Suit::Man, Suit::Pin, Suit::Sou];

    fn letter(self) -> char {
        match self {
            Suit::Man => 'm',
            Suit::Pin => 'p',
            Suit::Sou => 's',
        }
    }
}

/// 牌の種類（赤の区別なし）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct TileKind(u8);

impl TileKind {
    pub fn new(index: u8) -> Option<Self> {
        (usize::from(index) < NUM_KINDS).then_some(Self(index))
    }

    pub fn number(suit: Suit, n: u8) -> Self {
        assert!((1..=9).contains(&n), "number tile out of range: {n}");
        Self(suit as u8 * 9 + n - 1)
    }

    pub fn index(self) -> usize {
        usize::from(self.0)
    }

    pub fn all() -> impl Iterator<Item = TileKind> {
        (0..NUM_KINDS as u8).map(TileKind)
    }

    pub fn suit(self) -> Option<Suit> {
        match self.0 {
            0..=8 => Some(Suit::Man),
            9..=17 => Some(Suit::Pin),
            18..=26 => Some(Suit::Sou),
            _ => None,
        }
    }

    /// 数牌なら 1..=9。
    pub fn num(self) -> Option<u8> {
        self.suit().map(|_| self.0 % 9 + 1)
    }

    pub fn is_honor(self) -> bool {
        self.0 >= 27
    }

    pub fn is_terminal_or_honor(self) -> bool {
        self.is_honor() || matches!(self.num(), Some(1 | 9))
    }
}

impl fmt::Display for TileKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match (self.suit(), self.num()) {
            (Some(s), Some(n)) => write!(f, "{n}{}", s.letter()),
            _ => f.write_str(HONOR_NAMES[usize::from(self.0 - 27)]),
        }
    }
}

/// 種類の中の別の牌の印（段 F1-1a）。並び順は 赤 → 銀 → 金 → 虹 → 白ポッチ → フィ → バ → ふつう（同じ種類の中）。
/// 銀・金は牌の設定（CUSTOM_TILES_PLAN §2.1 の V1、段 2 の T1）で足した色。牌になるのは牌の設定 `tiles.set` の卓だけ（段 2 の T4）。
/// 今の 6 つの互いの順は変えていない（配牌の並び・牌山の正規順が今と同じ）
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Variant {
    /// 赤（5 は赤ドラ、7 はフィーバーの赤 7）
    Red,
    /// 銀（牌の設定 `tiles.set` の色。表記は末尾 `v`。Q23 の答え）
    Silver,
    /// 金（牌の設定 `tiles.set` の色。表記は末尾 `g`。Q23 の答え）
    Gold,
    /// 虹 7
    Rainbow,
    /// 白ポッチ
    Pocchi,
    /// フィ萬（3m の枠）
    Fi,
    /// バ萬（5m の枠）
    Ba,
    Plain,
}

/// 印の数（[`Variant::ALL`] の長さ）
pub const NUM_VARIANTS: usize = 8;

impl Variant {
    /// 全部の印（並び順）
    pub const ALL: [Variant; NUM_VARIANTS] = [
        Variant::Red,
        Variant::Silver,
        Variant::Gold,
        Variant::Rainbow,
        Variant::Pocchi,
        Variant::Fi,
        Variant::Ba,
        Variant::Plain,
    ];

    /// [`Variant::ALL`] の中の番号（並び順と同じ）
    pub fn index(self) -> usize {
        self as usize
    }
}

/// 1枚の牌（種類＋別の牌の印）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Tile {
    kind: TileKind,
    variant: Variant,
}

impl Tile {
    /// 赤 5 かふつうの牌（今までの作り方。赤は 5 だけ）
    pub fn new(kind: TileKind, red: bool) -> Option<Self> {
        if red && kind.num() != Some(5) {
            return None;
        }
        Some(Self {
            kind,
            variant: if red { Variant::Red } else { Variant::Plain },
        })
    }

    /// 今のルールの牌のキーで作れる印を付けた牌。赤は 5・7、虹は 7、白ポッチは白、フィは 3m・バは 5m の枠だけ
    /// （銀・金と、ほかの種類の赤・虹は、牌の設定の色 [`Tile::colored`]）
    pub fn with_variant(kind: TileKind, variant: Variant) -> Option<Self> {
        let ok = match variant {
            Variant::Plain => true,
            Variant::Red => matches!(kind.num(), Some(5 | 7)),
            Variant::Rainbow => kind.num() == Some(7),
            Variant::Pocchi => kind.index() == 31,
            Variant::Fi => kind.index() == 2,
            Variant::Ba => kind.index() == 4,
            Variant::Silver | Variant::Gold => false,
        };
        ok.then_some(Self { kind, variant })
    }

    /// 牌の設定（`tiles.set`、段 2 の T4、CUSTOM_TILES_PLAN §2.1）で作れる色の牌：赤・銀・金・虹はどの種類にも（中の赤は断る：
    /// 絵がない、要件 §4.1）、白ポッチは白だけ、フィ・バは今のまま 3m・5m の枠だけ（フィーバー三麻だけの印）。
    /// [`Tile::with_variant`] で作れる牌は、全部これでも作れる
    pub fn colored(kind: TileKind, variant: Variant) -> Option<Self> {
        let ok = match variant {
            Variant::Red => kind.index() != 33,
            Variant::Silver | Variant::Gold | Variant::Rainbow => true,
            v => return Self::with_variant(kind, v),
        };
        ok.then_some(Self { kind, variant })
    }

    pub fn plain(kind: TileKind) -> Self {
        Self {
            kind,
            variant: Variant::Plain,
        }
    }

    /// 抜きドラの牌（`kita.tiles` の種類から）。3m・5m の枠はフィ萬・バ萬だけが抜きドラになれる（`Rules::validate`）
    pub fn nuki(kind: TileKind) -> Self {
        let variant = match kind.index() {
            2 => Variant::Fi,
            4 => Variant::Ba,
            _ => Variant::Plain,
        };
        Self { kind, variant }
    }

    pub fn kind(self) -> TileKind {
        self.kind
    }

    pub fn variant(self) -> Variant {
        self.variant
    }

    /// 赤 5（赤ドラ）か。赤 7 は含めない（赤 7 の翻は段 F1-2 の `dora.red_seven_han`）
    pub fn is_red(self) -> bool {
        self.variant == Variant::Red && self.kind.num() == Some(5)
    }

    /// 正規化した並び順のキー：種類の昇順、同じ種類では 赤 → 虹 → 白ポッチ → フィ → バ → ふつう（赤 5 とふつうの 5 の順は今までと同じ）
    pub fn sort_key(self) -> (TileKind, Variant) {
        (self.kind, self.variant)
    }
}

impl PartialOrd for Tile {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Tile {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.sort_key().cmp(&other.sort_key())
    }
}

impl fmt::Display for Tile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.variant {
            Variant::Fi => return f.write_str("Fm"),
            Variant::Ba => return f.write_str("Bm"),
            _ => write!(f, "{}", self.kind)?,
        }
        match self.variant {
            Variant::Plain | Variant::Fi | Variant::Ba => {}
            Variant::Red => f.write_str("r")?,
            Variant::Rainbow => f.write_str("n")?,
            Variant::Pocchi => f.write_str("p")?,
            // 銀・金（Q23 の答え。牌の設定の卓だけ）
            Variant::Silver => f.write_str("v")?,
            Variant::Gold => f.write_str("g")?,
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParseTileError(pub String);

impl fmt::Display for ParseTileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "invalid tile notation: {:?}", self.0)
    }
}

impl std::error::Error for ParseTileError {}

impl FromStr for Tile {
    type Err = ParseTileError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        let err = || ParseTileError(s.to_string());
        if let Some(i) = HONOR_NAMES.iter().position(|&h| h == s) {
            return Ok(Tile::plain(TileKind(27 + i as u8)));
        }
        if s == "Pp" {
            return Ok(Tile::with_variant(TileKind(31), Variant::Pocchi).expect("pocchi"));
        }
        match s {
            "Fm" => return Ok(Tile::nuki(TileKind(2))),
            "Bm" => return Ok(Tile::nuki(TileKind(4))),
            _ => {}
        }
        // 色の文字（末尾）。`p` は白ポッチ（上）だけ
        let color = |c: u8| match c {
            b'r' => Some(Variant::Red),
            b'n' => Some(Variant::Rainbow),
            b'v' => Some(Variant::Silver),
            b'g' => Some(Variant::Gold),
            _ => None,
        };
        let b = s.as_bytes();
        // 字牌の色（牌の設定の卓だけ。`Er`・`Nv`・`Pg` など）
        if let [h, c] = b
            && let Some(i) = HONOR_NAMES.iter().position(|&n| n.as_bytes() == [*h])
            && let Some(v) = color(*c)
        {
            return Tile::colored(TileKind(27 + i as u8), v).ok_or_else(err);
        }
        let (n, suit, variant) = match b {
            [n, su] => (*n, *su, Variant::Plain),
            [n, su, c] => (*n, *su, color(*c).ok_or_else(err)?),
            _ => return Err(err()),
        };
        let suit = match suit {
            b'm' => Suit::Man,
            b'p' => Suit::Pin,
            b's' => Suit::Sou,
            _ => return Err(err()),
        };
        if !(b'1'..=b'9').contains(&n) {
            return Err(err());
        }
        Tile::colored(TileKind::number(suit, n - b'0'), variant).ok_or_else(err)
    }
}

impl serde::Serialize for Tile {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_str(self)
    }
}

impl<'de> serde::Deserialize<'de> for Tile {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let s = String::deserialize(d)?;
        s.parse().map_err(serde::de::Error::custom)
    }
}

/// 牌の種類ごとの枚数（手牌など）。
pub type KindCounts = [u8; NUM_KINDS];

pub fn kind_counts<'a>(tiles: impl IntoIterator<Item = &'a Tile>) -> KindCounts {
    let mut c = [0u8; NUM_KINDS];
    for t in tiles {
        c[t.kind().index()] += 1;
    }
    c
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notation_round_trip_for_every_kind() {
        for k in TileKind::all() {
            let t = Tile::plain(k);
            assert_eq!(t.to_string().parse::<Tile>().unwrap(), t);
        }
        for s in ["5mr", "5pr", "5sr"] {
            assert_eq!(s.parse::<Tile>().unwrap().to_string(), s);
        }
    }

    #[test]
    fn variant_notation_round_trip() {
        for s in [
            "7mr", "7mn", "7pr", "7pn", "7sr", "7sn", "Pp", "5pr", "Fm", "Bm",
        ] {
            assert_eq!(s.parse::<Tile>().unwrap().to_string(), s);
        }
        let red7: Tile = "7mr".parse().unwrap();
        assert!(!red7.is_red(), "赤 7 は赤ドラ（赤 5）ではない");
        assert_eq!(red7.variant(), Variant::Red);
        assert!("5pr".parse::<Tile>().unwrap().is_red());
    }

    #[test]
    fn variants_only_on_allowed_kinds() {
        // 今のルールの牌のキーで作れる印（with_variant）は今のまま。表記は牌の設定の色（colored、段 2 の T4）も読む
        let k = |s: &str| s.parse::<Tile>().unwrap().kind();
        assert!(Tile::with_variant(k("6p"), Variant::Red).is_none());
        assert!(Tile::with_variant(k("5p"), Variant::Rainbow).is_none());
        assert!(Tile::with_variant(k("5p"), Variant::Silver).is_none());
        assert!(Tile::with_variant(k("E"), Variant::Red).is_none());
        assert!("Ep".parse::<Tile>().is_err() && "Cr".parse::<Tile>().is_err());
        assert!(Tile::with_variant(TileKind::new(31).unwrap(), Variant::Pocchi).is_some());
        assert!(Tile::with_variant(TileKind::new(32).unwrap(), Variant::Pocchi).is_none());
        // 並び：赤 → 虹 → ふつう（同じ種類の中）
        let r: Tile = "7sr".parse().unwrap();
        let rb: Tile = "7sn".parse().unwrap();
        let p: Tile = "7s".parse().unwrap();
        assert!(r < rb && rb < p);
    }

    /// フィ萬・バ萬は 3m・5m の枠（種類は同じ）で、牌としては 3m・5m と別（オーナー 2026-12-16）
    #[test]
    fn fi_and_ba_are_marks_on_the_slots_of_3m_and_5m() {
        for (s, slot) in [("Fm", "3m"), ("Bm", "5m")] {
            let t: Tile = s.parse().unwrap();
            let plain: Tile = slot.parse().unwrap();
            assert_eq!(t.kind(), plain.kind());
            assert_ne!(t, plain);
            assert_eq!(Tile::nuki(plain.kind()), t);
            assert!(!t.is_red());
        }
    }

    /// 表記は、大文字・小文字を無視しても全部違う（Windows のファイル名・大文字と小文字を区別しない検索。オーナー 2026-12-16）
    #[test]
    fn notations_differ_even_when_case_is_ignored() {
        use std::collections::HashSet;
        let all: Vec<String> = TileKind::all()
            .flat_map(|k| {
                [
                    Variant::Red,
                    Variant::Rainbow,
                    Variant::Pocchi,
                    Variant::Fi,
                    Variant::Ba,
                    Variant::Plain,
                ]
                .into_iter()
                .filter_map(move |v| Tile::with_variant(k, v))
            })
            .map(|t| t.to_string())
            .collect();
        assert_eq!(all.len(), 34 + 3 + 6 + 1 + 2);
        let lower: HashSet<String> = all.iter().map(|s| s.to_lowercase()).collect();
        assert_eq!(lower.len(), all.len());
    }

    #[test]
    fn rejects_invalid_notation() {
        for s in [
            "0m", "5zr", "x", "", "10m", "5m ", "Fp", "7mR", "fm", "FM", "Fs", "Bp", "Fmr", "Cr",
            "Ep", "5mp", "Ex", "5pV", "Eg ", "Fmv", "Ppv",
        ] {
            assert!(s.parse::<Tile>().is_err(), "{s}");
        }
    }

    /// 牌の設定の色の表記（段 2 の T4。Q23 の答え：銀 `v`・金 `g`。字牌は名前 ＋ 色の文字）
    #[test]
    fn colored_notation_round_trip() {
        for s in [
            "6pr", "Er", "5pn", "6sn", "Pr", "5pv", "5pg", "Ev", "Ng", "Pg", "Cg", "Cv", "Cn",
            "1mv", "9sg",
        ] {
            let t: Tile = s.parse().unwrap();
            assert_eq!(t.to_string(), s);
            assert_eq!(Tile::colored(t.kind(), t.variant()), Some(t));
        }
        assert_eq!("5pg".parse::<Tile>().unwrap().variant(), Variant::Gold);
        assert_eq!("Nv".parse::<Tile>().unwrap().variant(), Variant::Silver);
        // 並び：赤 → 銀 → 金 → 虹 → ふつう
        let order: Vec<Tile> = ["7sr", "7sv", "7sg", "7sn", "7s"]
            .iter()
            .map(|s| s.parse().unwrap())
            .collect();
        assert!(order.windows(2).all(|w| w[0] < w[1]));
    }

    /// 牌の設定の色の牌も含めて、表記は大文字・小文字を無視しても全部違う（段 2 の T4）
    #[test]
    fn colored_notations_differ_even_when_case_is_ignored() {
        use std::collections::HashSet;
        let all: Vec<String> = TileKind::all()
            .flat_map(|k| {
                Variant::ALL
                    .into_iter()
                    .filter_map(move |v| Tile::colored(k, v))
            })
            .map(|t| t.to_string())
            .collect();
        // ふつう 34、赤 33（中なし）、銀 34、金 34、虹 34、白ポッチ 1、フィ・バ 2
        assert_eq!(all.len(), 34 + 33 + 34 + 34 + 34 + 1 + 2);
        let lower: HashSet<String> = all.iter().map(|s| s.to_lowercase()).collect();
        assert_eq!(lower.len(), all.len());
        for s in &all {
            assert_eq!(s.parse::<Tile>().unwrap().to_string(), *s);
        }
    }

    #[test]
    fn red_sorts_before_plain_of_same_kind() {
        let red: Tile = "5pr".parse().unwrap();
        let plain: Tile = "5p".parse().unwrap();
        let six: Tile = "6p".parse().unwrap();
        assert!(red < plain && plain < six);
    }
}
