//! 牌の型。
//!
//! 牌の種類（kind）は 0..34 の連番：
//! `0..9` = 1m..9m、`9..18` = 1p..9p、`18..27` = 1s..9s、`27..34` = 東南西北白發中。
//! 表記は MJAI と同じ（`1m`, `5pr`, `E`, `P` など。`docs/spec/LOG_FORMAT.md` §3）。
//!
//! 2026-12-11（段 F1-1a、FEVER_RULES_PLAN §3.1 の案 T1）：種類の中の別の牌の印 [`Variant`]（赤・虹・白ポッチ）。
//! 赤は 5（赤ドラ）と 7（フィーバーの赤 7）、虹は 7、白ポッチは白だけ。今のルール（天鳳三麻・雀魂三麻）では赤 5 しか出ない。
//! 表記：赤 7 `7mr`、虹 7 `7mR`、白ポッチ `Pp`。フィ萬・バ萬は萬子の 3m・5m の枠（種類 2・4）に置き、牌譜での表記は段 F1-5 で決める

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

/// 種類の中の別の牌の印（段 F1-1a）。並び順は 赤 → 虹 → 白ポッチ → ふつう（同じ種類の中）
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Variant {
    /// 赤（5 は赤ドラ、7 はフィーバーの赤 7）
    Red,
    /// 虹 7
    Rainbow,
    /// 白ポッチ
    Pocchi,
    Plain,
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

    /// 別の牌の印を付けた牌。赤は 5・7、虹は 7、白ポッチは白だけ
    pub fn with_variant(kind: TileKind, variant: Variant) -> Option<Self> {
        let ok = match variant {
            Variant::Plain => true,
            Variant::Red => matches!(kind.num(), Some(5 | 7)),
            Variant::Rainbow => kind.num() == Some(7),
            Variant::Pocchi => kind.index() == 31,
        };
        ok.then_some(Self { kind, variant })
    }

    pub fn plain(kind: TileKind) -> Self {
        Self {
            kind,
            variant: Variant::Plain,
        }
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

    /// 正規化した並び順のキー：種類の昇順、同じ種類では 赤 → 虹 → 白ポッチ → ふつう（赤 5 とふつうの 5 の順は今までと同じ）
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
        write!(f, "{}", self.kind)?;
        match self.variant {
            Variant::Plain => {}
            Variant::Red => f.write_str("r")?,
            Variant::Rainbow => f.write_str("R")?,
            Variant::Pocchi => f.write_str("p")?,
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
        let b = s.as_bytes();
        let (n, suit, variant) = match b {
            [n, su] => (*n, *su, Variant::Plain),
            [n, su, b'r'] => (*n, *su, Variant::Red),
            [n, su, b'R'] => (*n, *su, Variant::Rainbow),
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
        Tile::with_variant(TileKind::number(suit, n - b'0'), variant).ok_or_else(err)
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
        for s in ["7mr", "7mR", "7pr", "7pR", "7sr", "7sR", "Pp", "5pr"] {
            assert_eq!(s.parse::<Tile>().unwrap().to_string(), s);
        }
        let red7: Tile = "7mr".parse().unwrap();
        assert!(!red7.is_red(), "赤 7 は赤ドラ（赤 5）ではない");
        assert_eq!(red7.variant(), Variant::Red);
        assert!("5pr".parse::<Tile>().unwrap().is_red());
    }

    #[test]
    fn variants_only_on_allowed_kinds() {
        assert!(
            "6pr".parse::<Tile>().is_err()
                && "5pR".parse::<Tile>().is_err()
                && "Ep".parse::<Tile>().is_err()
        );
        assert!(Tile::with_variant(TileKind::new(31).unwrap(), Variant::Pocchi).is_some());
        assert!(Tile::with_variant(TileKind::new(32).unwrap(), Variant::Pocchi).is_none());
        // 並び：赤 → 虹 → ふつう（同じ種類の中）
        let r: Tile = "7sr".parse().unwrap();
        let rb: Tile = "7sR".parse().unwrap();
        let p: Tile = "7s".parse().unwrap();
        assert!(r < rb && rb < p);
    }

    #[test]
    fn rejects_invalid_notation() {
        for s in [
            "0m", "5zr", "6pr", "Er", "x", "", "10m", "5m ", "5pR", "6sR", "Fp", "Pr",
        ] {
            assert!(s.parse::<Tile>().is_err(), "{s}");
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
