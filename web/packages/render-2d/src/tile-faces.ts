// 牌の表記 → 面の絵（2D の一枚絵と 3D の面の張り物が同じ表から引く。GAME_UI §10.1.7、オーナー 2026-12-15）。
// 表記は mj-core の tile.rs（9 行）：数字＋色（1m〜9s）、赤 `r`（5 は赤ドラ、7 はフィーバーの赤 7）、虹 `R`（7 だけ）、
// 字牌 E S W N P F C、白ポッチ `Pp`。フィ萬・バ萬・白ポッチ・虹の表記は table-model の tile-notation.ts の FEVER_NOTATION から引く
// （牌の名前 tileLabel と同じ表。牌譜 v0.7 で変わったらそこだけを直す）。
import { FEVER_NOTATION } from "@mj/table-model";
import { ALL_TILES } from "./tile-art";

// 絵は FluffyStuff の riichi-mahjong-tiles（CC0）と、それに手を加えたフィーバーの絵（assets/tiles/fever。scripts/gen-fever-tiles.mjs が作る）

/** 牌の印：なし・赤・虹・白ポッチ・フィ・バ */
export type TileMark = "" | "red" | "rainbow" | "pocchi" | "fi" | "ba";

export interface TileFace {
  /** 印を除いた種類の表記（`7mR` → `7m`、`Pp` → `P`。フィ萬は 3m、バ萬は 5m の枠：tile.rs 9 行） */
  kind: string;
  mark: TileMark;
  /** 面の絵のファイルの名前（FACE_URLS の鍵） */
  file: string;
}

/** フィーバーで足す牌（GAME_UI §10.1.7 の 9 枚。並びは一枚絵のマスの並び） */
export const FEVER_TILES: string[] = [
  ...["7m", "7p", "7s"].map((t) => `${t}r`),
  ...["7m", "7p", "7s"].map((t) => `${t}${FEVER_NOTATION.rainbow}`),
  FEVER_NOTATION.pocchi,
  FEVER_NOTATION.fi,
  FEVER_NOTATION.ba,
];

const HONOR: Record<string, string> = { E: "Ton", S: "Nan", W: "Shaa", N: "Pei", P: "Haku", F: "Hatsu", C: "Chun" };
const SUIT: Record<string, string> = { m: "Man", p: "Pin", s: "Sou" };

/** 牌の表記 → 面の絵。裏（`?`）・知らない表記は null（自前の裏の絵で描く） */
export function tileFace(tile: string): TileFace | null {
  if (tile === FEVER_NOTATION.fi) return { kind: "3m", mark: "fi", file: "Man-Fi" };
  if (tile === FEVER_NOTATION.ba) return { kind: "5m", mark: "ba", file: "Man-Ba" };
  if (tile === FEVER_NOTATION.pocchi) return { kind: "P", mark: "pocchi", file: "Haku-Pocchi" };
  if (HONOR[tile]) return { kind: tile, mark: "", file: HONOR[tile]! };
  const m = /^([1-9])([mps])(.?)$/.exec(tile);
  if (!m) return null;
  const [, n, s, v] = m as unknown as [string, string, string, string];
  const base = `${SUIT[s]}${n}`;
  if (v === "") return { kind: `${n}${s}`, mark: "", file: base };
  if (v === "r" && n === "5") return { kind: `${n}${s}`, mark: "red", file: `${base}-Dora` };
  if (v === "r" && n === "7") return { kind: `${n}${s}`, mark: "red", file: `${base}-Red` };
  if (v === FEVER_NOTATION.rainbow && n === "7") return { kind: `${n}${s}`, mark: "rainbow", file: `${base}-Rainbow` };
  return null;
}

/**
 * 一枚絵に入れる牌の並び。fever でないとき（天鳳三麻・雀魂三麻）は今までと同じ ALL_TILES（38 マス、4 段）のまま：
 * 卓の CSS（style.ts の .tile-a の background-size: 1000% 400%）と、写しの基準を 1 枚も変えないため。fever のときは後ろに 9 枚足す
 */
export function atlasTiles(fever: boolean): string[] {
  return fever ? [...ALL_TILES, ...FEVER_TILES] : ALL_TILES;
}
