//! 行動（判断ポイントで選ぶもの）。表記と並び順は `docs/spec/DECISION_POINTS.md` §5。

use crate::tile::{Tile, TileKind};
use std::cmp::Ordering;
use std::fmt;
use std::str::FromStr;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Action {
    /// ツモ和了（嶺上開花を含む）
    Tsumo,
    /// ロン和了（槍槓・北抜きへのロンを含む）
    Ron,
    /// 九種九牌
    Kyushu,
    Ankan(TileKind),
    /// 加槓（加える牌）
    Kakan(Tile),
    /// 北抜き。AI・ボットの行動（D-147・D-148）：ツモった牌が北ならツモった北を抜いたことにする
    Kita,
    /// D-148：人が打つときだけの北抜き（`tsumogiri` = ツモった北か手牌の北か）。判断ポイントの選択肢には出ない。
    /// 人の選択肢は [`crate::kyoku::Kyoku::human_choices`]、表記は `kita`（手牌の北）・`kita:tsumogiri`（ツモった北）
    KitaFrom {
        tsumogiri: bool,
    },
    /// 段 F1-1c（D-171）：北以外の抜きドラ（`kita.tiles`）を抜く。表記 `kita:<牌>`。AI・ボットの行動（ツモった牌がその牌ならツモった牌）。
    /// 北は今までどおり [`Action::Kita`]（[`Action::nuki`] が作り分ける）
    KitaTile(TileKind),
    /// 人が打つときだけの、北以外の抜きドラ（D-148 と同じ。`kita:<牌>` は手牌の牌、`kita:<牌>:tsumogiri` はツモった牌）
    KitaTileFrom {
        kind: TileKind,
        tsumogiri: bool,
    },
    /// 段 2 の T4e（CUSTOM_TILES_PLAN §5.5 の 2、Q26 の答え）：牌の設定 `tiles.set` の卓で、効果 4・5 の付いた牌（種類 × 色）を抜く。
    /// AI・ボットの行動（ツモった牌がその牌ならツモった牌）。表記 `kita:<牌>`（例 `kita:Ng`）。番号はない。今の形の卓には出ない（D-147）
    KitaPai(Tile),
    /// 人が打つときだけの [`Action::KitaPai`]（D-148 と同じ。`kita:<牌>` は手牌の牌、`kita:<牌>:tsumogiri` はツモった牌）
    KitaPaiFrom {
        tile: Tile,
        tsumogiri: bool,
    },
    Daiminkan,
    /// 手から出す2枚（並びは牌の順）
    Pon(Tile, Tile),
    Chi(Tile, Tile),
    /// 立直して切る
    Reach {
        tile: Tile,
        tsumogiri: bool,
    },
    Dahai {
        tile: Tile,
        tsumogiri: bool,
    },
    DeclareTenpai,
    DeclareNoten,
    Pass,
    /// 見送ってノーテンと宣言する
    PassNoten,
}

/// 北の種類の番号
const NORTH: usize = 30;

impl Action {
    /// 抜きドラ（`kind` は抜く牌）：北は [`Action::Kita`]、ほかは [`Action::KitaTile`]
    pub fn nuki(kind: TileKind) -> Action {
        if kind.index() == NORTH {
            Action::Kita
        } else {
            Action::KitaTile(kind)
        }
    }

    /// 人が打つときの抜きドラ（ツモった牌か手牌の牌か）
    pub fn nuki_from(kind: TileKind, tsumogiri: bool) -> Action {
        if kind.index() == NORTH {
            Action::KitaFrom { tsumogiri }
        } else {
            Action::KitaTileFrom { kind, tsumogiri }
        }
    }

    fn rank(&self) -> u8 {
        match self {
            Action::Tsumo => 0,
            Action::Ron => 1,
            Action::Kyushu => 2,
            Action::Ankan(_) => 3,
            Action::Kakan(_) => 4,
            Action::Kita
            | Action::KitaFrom { .. }
            | Action::KitaTile(_)
            | Action::KitaTileFrom { .. }
            | Action::KitaPai(_)
            | Action::KitaPaiFrom { .. } => 5,
            Action::Daiminkan => 6,
            Action::Pon(..) => 7,
            Action::Chi(..) => 8,
            Action::Reach { .. } => 9,
            Action::Dahai { .. } => 10,
            Action::DeclareTenpai => 11,
            Action::DeclareNoten => 12,
            Action::Pass => 13,
            Action::PassNoten => 14,
        }
    }

    /// 並び順の鍵：種類 → 牌（2枚なら2枚の並び）→ 手出しが先
    fn key(&self) -> (u8, Option<Tile>, Option<Tile>, bool) {
        let r = self.rank();
        match *self {
            Action::Ankan(k) => (r, Some(Tile::plain(k)), None, false),
            Action::Kakan(t) => (r, Some(t), None, false),
            // 北抜き（AI の Kita とは鍵を分ける。Ord と Eq を揃える）
            Action::KitaFrom { tsumogiri } => (
                r,
                Some(Tile::plain(TileKind::new(30).expect("north"))),
                None,
                tsumogiri,
            ),
            // 北以外の抜きドラ（AI の行動と人の行動は、2 つ目の牌の有無で鍵を分ける）
            Action::KitaTile(k) => (r, Some(Tile::nuki(k)), Some(Tile::nuki(k)), false),
            Action::KitaTileFrom { kind, tsumogiri } => {
                (r, Some(Tile::nuki(kind)), None, tsumogiri)
            }
            // 牌の設定の卓の抜き（T4e）：今の抜きの行動と鳴きの鍵に重ならない形（AI は 2 つの牌と true、人は 1 つ目が None）
            Action::KitaPai(t) => (r, Some(t), Some(t), true),
            Action::KitaPaiFrom { tile, tsumogiri } => (r, None, Some(tile), tsumogiri),
            Action::Pon(a, b) | Action::Chi(a, b) => (r, Some(a), Some(b), false),
            Action::Reach { tile, tsumogiri } | Action::Dahai { tile, tsumogiri } => {
                (r, Some(tile), None, tsumogiri)
            }
            _ => (r, None, None, false),
        }
    }
}

impl PartialOrd for Action {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Action {
    fn cmp(&self, other: &Self) -> Ordering {
        self.key().cmp(&other.key())
    }
}

impl fmt::Display for Action {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Action::Tsumo => write!(f, "tsumo"),
            Action::Ron => write!(f, "ron"),
            Action::Kyushu => write!(f, "kyushu"),
            Action::Ankan(k) => write!(f, "ankan:{k}"),
            Action::Kakan(t) => write!(f, "kakan:{t}"),
            Action::Kita | Action::KitaFrom { tsumogiri: false } => write!(f, "kita"),
            Action::KitaFrom { tsumogiri: true } => write!(f, "kita:tsumogiri"),
            Action::KitaTile(kind)
            | Action::KitaTileFrom {
                kind,
                tsumogiri: false,
            } => write!(f, "kita:{}", Tile::nuki(*kind)),
            Action::KitaTileFrom {
                kind,
                tsumogiri: true,
            } => write!(f, "kita:{}:tsumogiri", Tile::nuki(*kind)),
            Action::KitaPai(tile)
            | Action::KitaPaiFrom {
                tile,
                tsumogiri: false,
            } => write!(f, "kita:{tile}"),
            Action::KitaPaiFrom {
                tile,
                tsumogiri: true,
            } => write!(f, "kita:{tile}:tsumogiri"),
            Action::Daiminkan => write!(f, "daiminkan"),
            Action::Pon(a, b) => write!(f, "pon:{a},{b}"),
            Action::Chi(a, b) => write!(f, "chi:{a},{b}"),
            Action::Reach { tile, tsumogiri } => {
                write!(
                    f,
                    "reach:{tile}{}",
                    if *tsumogiri { ":tsumogiri" } else { "" }
                )
            }
            Action::Dahai { tile, tsumogiri } => {
                write!(
                    f,
                    "dahai:{tile}{}",
                    if *tsumogiri { ":tsumogiri" } else { "" }
                )
            }
            Action::DeclareTenpai => write!(f, "declare:tenpai"),
            Action::DeclareNoten => write!(f, "declare:noten"),
            Action::Pass => write!(f, "pass"),
            Action::PassNoten => write!(f, "pass:noten"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParseActionError(pub String);

impl fmt::Display for ParseActionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "invalid action: {}", self.0)
    }
}

impl std::error::Error for ParseActionError {}

impl Action {
    /// D-148：人が打つときの表記を読む。`kita` は手牌の北、`kita:tsumogiri` はツモった北（[`Action::KitaFrom`]）。
    /// 北以外の抜きドラも同じ（`kita:1m` は手牌の 1m、`kita:1m:tsumogiri` はツモった 1m。[`Action::KitaTileFrom`]）。
    /// ほかは [`FromStr`] と同じ（AI・ボットの表記では `kita` は [`Action::Kita`]）
    pub fn parse_human(s: &str) -> Result<Action, ParseActionError> {
        Ok(match s.parse()? {
            Action::Kita => Action::KitaFrom { tsumogiri: false },
            Action::KitaTile(kind) => Action::KitaTileFrom {
                kind,
                tsumogiri: false,
            },
            a => a,
        })
    }
}

impl FromStr for Action {
    type Err = ParseActionError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        let bad = || ParseActionError(s.to_string());
        let tile = |t: &str| t.parse::<Tile>().map_err(|_| bad());
        // 北以外の抜きドラの牌（北の表記は `kita` だけ。印の付いた牌はフィ萬 `Fm`・バ萬 `Bm` だけ）
        let nuki_kind = |t: &str| -> Result<TileKind, ParseActionError> {
            let x = tile(t)?;
            if x != Tile::nuki(x.kind()) || x.kind().index() == NORTH {
                return Err(bad());
            }
            Ok(x.kind())
        };
        let parts: Vec<&str> = s.split(':').collect();
        let two = |p: &str| -> Result<(Tile, Tile), ParseActionError> {
            let (a, b) = p.split_once(',').ok_or_else(bad)?;
            Ok((tile(a)?, tile(b)?))
        };
        Ok(match parts.as_slice() {
            ["tsumo"] => Action::Tsumo,
            ["ron"] => Action::Ron,
            ["kyushu"] => Action::Kyushu,
            ["kita"] => Action::Kita,
            ["kita", "tsumogiri"] => Action::KitaFrom { tsumogiri: true },
            ["kita", t] => Action::KitaTile(nuki_kind(t)?),
            ["kita", t, "tsumogiri"] => Action::KitaTileFrom {
                kind: nuki_kind(t)?,
                tsumogiri: true,
            },
            ["daiminkan"] => Action::Daiminkan,
            ["pass"] => Action::Pass,
            ["pass", "noten"] => Action::PassNoten,
            ["declare", "tenpai"] => Action::DeclareTenpai,
            ["declare", "noten"] => Action::DeclareNoten,
            ["ankan", t] => Action::Ankan(tile(t)?.kind()),
            ["kakan", t] => Action::Kakan(tile(t)?),
            ["pon", p] => {
                let (a, b) = two(p)?;
                Action::Pon(a, b)
            }
            ["chi", p] => {
                let (a, b) = two(p)?;
                Action::Chi(a, b)
            }
            ["reach", t] => Action::Reach {
                tile: tile(t)?,
                tsumogiri: false,
            },
            ["reach", t, "tsumogiri"] => Action::Reach {
                tile: tile(t)?,
                tsumogiri: true,
            },
            ["dahai", t] => Action::Dahai {
                tile: tile(t)?,
                tsumogiri: false,
            },
            ["dahai", t, "tsumogiri"] => Action::Dahai {
                tile: tile(t)?,
                tsumogiri: true,
            },
            _ => return Err(bad()),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notation_round_trips_and_orders_like_the_spec() {
        let strs = [
            "tsumo",
            "ron",
            "kyushu",
            "ankan:E",
            "kakan:5pr",
            "kita",
            "kita:1m",
            "kita:Fm",
            "daiminkan",
            "pon:5pr,5p",
            "pon:5p,5p",
            "chi:3s,4s",
            "reach:2p",
            "reach:8p",
            "dahai:2p",
            "dahai:E",
            "dahai:E:tsumogiri",
            "declare:tenpai",
            "declare:noten",
            "pass",
            "pass:noten",
        ];
        let acts: Vec<Action> = strs.iter().map(|s| s.parse().unwrap()).collect();
        for (a, s) in acts.iter().zip(strs) {
            assert_eq!(a.to_string(), s);
        }
        let mut sorted = acts.clone();
        sorted.sort();
        assert_eq!(sorted, acts, "spec order (DECISION_POINTS §5)");
    }

    #[test]
    fn nuki_notation_for_ai_and_human() {
        // D-171 の 1：人は手牌の牌かツモった牌かを選ぶ（D-148 と同じ形）。AI の行動は 1 つ
        let m1 = TileKind::new(0).unwrap();
        assert_eq!("kita:1m".parse(), Ok(Action::KitaTile(m1)));
        for (s, tsumogiri) in [("kita:1m", false), ("kita:1m:tsumogiri", true)] {
            let a = Action::parse_human(s).unwrap();
            assert_eq!(
                a,
                Action::KitaTileFrom {
                    kind: m1,
                    tsumogiri
                }
            );
            assert_eq!(a, Action::nuki_from(m1, tsumogiri));
            assert_eq!(a.to_string(), s);
        }
        // 北の表記は前のまま 1 通り
        let n = TileKind::new(30).unwrap();
        assert_eq!(Action::nuki(n), Action::Kita);
        assert_eq!(
            Action::parse_human("kita"),
            Ok(Action::KitaFrom { tsumogiri: false })
        );
        for s in ["kita:N", "kita:N:tsumogiri", "kita:7mr", "kita:", "kita:x"] {
            assert!(s.parse::<Action>().is_err(), "{s}");
        }
        // 並びと等しさが合う（AI の行動と人の行動は別）
        assert_ne!(
            Action::KitaTile(m1).cmp(&Action::nuki_from(m1, false)),
            Ordering::Equal
        );
    }
}
