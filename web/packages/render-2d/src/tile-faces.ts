// 牌の表記 → 面の絵（2D の一枚絵と 3D の面の張り物が同じ表から引く。GAME_UI §10.1.7、オーナー 2026-12-15）。
// 表記は mj-core の tile.rs（9 行）：数字＋色（1m〜9s）、赤 `r`（5 は赤ドラ、7 はフィーバーの赤 7）、虹 `n`（7 だけ）、
// 字牌 E S W N P F C、白ポッチ `Pp`。フィ萬・バ萬・白ポッチ・虹の表記は table-model の tile-notation.ts の FEVER_NOTATION から引く
// （牌の名前 tileLabel と同じ表。変わったらそこだけを直す）。
import { COLOR_OF_SUFFIX, FEVER_NOTATION, type TileColor, type TileOpts } from "@mj/table-model";
import { ALL_TILES } from "./tile-art";
import COLOR_INDEX from "../assets/tiles/colors/index.json";

// 絵は FluffyStuff の riichi-mahjong-tiles（CC0）と、それに手を加えたフィーバーの絵（assets/tiles/fever。scripts/gen-fever-tiles.mjs が作る）

/** 牌の印：なし・赤・銀・金・虹・白ポッチ・フィ・バ（銀・金は新しい色の絵を使う卓だけ） */
export type TileMark = "" | TileColor | "pocchi" | "fi" | "ba";

export interface TileFace {
  /** 印を除いた種類の表記（`7mn` → `7m`、`Pp` → `P`。フィ萬は 3m、バ萬は 5m の枠：tile.rs 9 行） */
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

/** 色の絵の表（assets/tiles/colors/index.json を読むだけ。手で写さない）：種類の絵の名前（Man5・Pei）→ 色 → ファイル（tiles/ からの道） */
const COLORS = COLOR_INDEX.tiles as Record<string, Partial<Record<TileColor, string>>>;
/** 色の絵の表の種類の順（一枚絵のマスの並び：REPLAY_TILES_UI §2.1） */
export const COLOR_KINDS: string[] = Object.keys(COLORS);
const COLOR_ORDER: TileColor[] = ["red", "silver", "gold", "rainbow"];

/** 種類の表記（`5p`・`N`）→ 絵の名前（`Pin5`・`Pei`） */
function artName(kind: string): string | null {
  if (HONOR[kind]) return HONOR[kind]!;
  const m = /^([1-9])([mps])$/.exec(kind);
  return m ? `${SUIT[m[2]!]}${m[1]}` : null;
}

/** 色の付いた牌（新しい色の絵を使う卓）：`5pg`・`Nv`・`Pn` → colors/ の絵。中の赤など表にない組は null */
function colorFace(tile: string): TileFace | null {
  const m = /^([1-9][mps]|[ESWNPFC])(.)$/.exec(tile);
  const color = m ? COLOR_OF_SUFFIX[m[2]!] : undefined;
  const name = m ? artName(m[1]!) : null;
  const path = name && color ? COLORS[name]?.[color] : undefined;
  if (!m || !color || !path) return null;
  return { kind: m[1]!, mark: color, file: path.replace(/^.*\//, "").replace(/\.svg$/, "") };
}

/**
 * 牌の表記 → 面の絵。裏（`?`）・知らない表記は null（自前の裏の絵で描く）。
 * colors（新しい色の絵を使う卓か。新しい版の牌譜の時だけ真：REPLAY_TILES_UI §2.1）が真の時だけ、どの種類の赤・銀・金・虹にも
 * colors/index.json の絵を出す。偽の時（今の牌譜）の答えは前と 1 文字も同じ
 */
export function tileFace(tile: string, opts: TileOpts = {}): TileFace | null {
  if (opts.colors && tile !== FEVER_NOTATION.pocchi) {
    const c = colorFace(tile);
    if (c) return c;
  }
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
export function atlasTiles(fever: boolean, colorTiles?: readonly string[]): string[] {
  const base = fever ? [...ALL_TILES, ...FEVER_TILES] : ALL_TILES;
  if (!colorTiles) return base;
  // 新しい版の牌譜：その牌譜の tiles.set の色の牌だけを、今のマスの後ろに足す（種類の順 × 赤・銀・金・虹、白ポッチは最後）。
  // 今のマスにある牌（赤 5 など）・絵のない表記は足さない（REPLAY_TILES_UI §2.1）
  const want = new Set(colorTiles.filter((t) => !base.includes(t) && (t === FEVER_NOTATION.pocchi || colorFace(t))));
  const order: string[] = [];
  for (const name of COLOR_KINDS) {
    const kind = Object.keys(HONOR).find((h) => HONOR[h] === name) ?? `${name.slice(-1)}${{ Man: "m", Pin: "p", Sou: "s" }[name.slice(0, 3)]}`;
    for (const c of COLOR_ORDER) order.push(`${kind}${COLOR_SUFFIX_OF[c]}`);
  }
  order.push(FEVER_NOTATION.pocchi);
  return [...base, ...order.filter((t) => want.has(t))];
}

const COLOR_SUFFIX_OF: Record<TileColor, string> = Object.fromEntries(Object.entries(COLOR_OF_SUFFIX).map(([x, c]) => [c, x])) as Record<TileColor, string>;

/**
 * 色の牌の絵（colors/ の SVG、tileFace の colors の file）の URL。読むのは牌の設定の卓（tiles.set）で、その卓に出る色の牌の分だけ
 * （atlas.ts の loadTileSet。REPLAY_TILES_UI §2.1、R-5）。ファイルの名前は index.json の表から来たものだけを渡す
 */
export function colorUrl(file: string): string {
  return new URL(`../assets/tiles/colors/${file}.svg`, import.meta.url).href;
}
