// 牌の絵：「牌の種類 → 絵」の対応はこのファイルの tileArt だけ（docs/spec/REPLAY_UI.md §7）。
// 絵はすべてコード（SVG のパス）で描く独自のもの。他のゲームの牌の画像・見た目は使わない（docs/03_FRONTEND.md「素材の権利」）。
// 字（萬子の漢数字・萬・字牌・下の数字）は Noto Serif JP Bold（SIL OFL 1.1）の形をパスにしたもの（tile-glyphs.ts。
// 実行時にフォントを読まないので、どの PC・OBS でも同じ形で、どの大きさでもくっきり描ける）。
// 見た目（色・線の太さ・字の大きさ）は TILE_STYLE の一か所で変える（変えたら rebuildTileSprite・buildTileAtlas で作り直す）。
// 座標系：幅 60 × 高さ 80（面は y 1〜74、下の 6 は厚み）。

import { GLYPHS } from "./tile-glyphs";

/** 牌の絵の座標系 */
export const ART_W = 60;
export const ART_H = 80;

/** 牌の見た目の設定（色・線の太さ・字の大きさ）。ここを変えると全部の牌が変わる */
export const TILE_STYLE = {
  /** 面・厚み・ふち */
  face: "#fbf8ef",
  faceRed: "#fff1ec",
  side: "#c9c1ad",
  edge: "#8f8774",
  edgeWidth: 1.5,
  /**
   * 種類の色。筒と索は色だけでなく形（○と｜）と明るさでも分かれる（OKLab の L：萬 0.43・筒 0.56・索 0.37。
   * 地とのコントラスト：萬 8.4・筒 4.6・索 9.4）
   */
  man: "#7b2d5b",
  manSuit: "#a0242c",
  pin: "#2a6fd6",
  sou: "#0b4d2a",
  red: "#d3192b",
  wind: "#23304a",
  green: "#0b4d2a",
  dragonRed: "#c22a33",
  white: "#5b7fa8",
  /** 筒の輪の太さ、索の棒の幅 */
  pinRing: 2.4,
  souWidth: 6,
  /** 字の大きさ（面の中の箱の高さ、座標系の単位）：萬子の漢数字・萬・字牌・下の数字 */
  manNumeral: 30,
  manSuitSize: 21,
  honor: 40,
  index: 15,
  /**
   * 裏（2026-12-13 オーナー：光沢のある無地の黒）：地・光沢（上の端で白を重ねる強さ 0〜1。下へ行くほど弱く、下の端で 0）・厚み・ふち。
   * ふちは、暗い卓・透過の配信の背景の上でも牌の形が分かる明るさ
   */
  back: "#131417",
  backGloss: 0.3,
  backSide: "#34373d",
  backEdge: "#6b7079",
  /**
   * ツモ切りの牌の暗さ（CSS の brightness）。河のツモ切りと、北抜き・暗槓・加槓でツモった牌を使ったときの一時的な色の両方
   * （style.ts の .river-tsumogiri・anim.ts の FLASH_DIM）。牌の絵は変わらないので、変えても作り直しは要らない
   */
  tsumogiriDim: 0.86,
};

export type TileStyle = typeof TILE_STYLE;

const r1 = (v: number) => Math.round(v * 10) / 10;

/** 字の形を、箱（x, y, w, h）の中に縦横の比を保って収め、真ん中に置く */
function glyph(ch: string, x: number, y: number, w: number, h: number, fill: string): string {
  const g = GLYPHS[ch];
  if (!g) return "";
  const [x1, y1, x2, y2] = g.box;
  const s = Math.min(w / (x2 - x1), h / (y2 - y1));
  const tx = x + (w - (x2 - x1) * s) / 2 - x1 * s;
  const ty = y + (h - (y2 - y1) * s) / 2 - y1 * s;
  return `<path d="${g.d}" fill="${fill}" transform="translate(${r1(tx)} ${r1(ty)}) scale(${Math.round(s * 1000) / 1000})"/>`;
}

/** 面（表の地と下の厚み） */
const face = (st: TileStyle, red = false) =>
  `<rect x="1" y="1" width="58" height="78" rx="8" fill="${st.side}"/>` +
  `<rect x="1" y="1" width="58" height="73" rx="8" fill="${red ? st.faceRed : st.face}" stroke="${st.edge}" stroke-width="${st.edgeWidth}"/>`;

/** 筒の玉の位置（中心と半径）。面の上の部分（y 5〜57）に置き、下に数字を置く */
const PIPS: Record<number, [number, number, number][]> = {
  1: [[30, 31, 15]],
  2: [[30, 16, 9], [30, 45, 9]],
  3: [[16, 13, 7.5], [30, 31, 7.5], [44, 49, 7.5]],
  4: [[19, 18, 8.5], [41, 18, 8.5], [19, 44, 8.5], [41, 44, 8.5]],
  5: [[17, 14, 7], [43, 14, 7], [30, 31, 7], [17, 48, 7], [43, 48, 7]],
  6: [[20, 12, 7], [40, 12, 7], [20, 31, 7], [40, 31, 7], [20, 50, 7], [40, 50, 7]],
  7: [[16, 10, 5.8], [30, 18, 5.8], [44, 26, 5.8], [20, 38, 5.8], [40, 38, 5.8], [20, 51, 5.8], [40, 51, 5.8]],
  8: [[20, 10, 5.6], [40, 10, 5.6], [20, 24, 5.6], [40, 24, 5.6], [20, 38, 5.6], [40, 38, 5.6], [20, 52, 5.6], [40, 52, 5.6]],
  9: [[15, 12, 5.6], [30, 12, 5.6], [45, 12, 5.6], [15, 31, 5.6], [30, 31, 5.6], [45, 31, 5.6], [15, 50, 5.6], [30, 50, 5.6], [45, 50, 5.6]],
};

/** 索の棒の位置（中心）。棒は縦長の角の丸い長方形に節の線 */
const STICKS: Record<number, [number, number][]> = {
  2: [[30, 17], [30, 45]],
  3: [[30, 17], [19, 45], [41, 45]],
  4: [[19, 17], [41, 17], [19, 45], [41, 45]],
  5: [[16, 17], [44, 17], [30, 31], [16, 45], [44, 45]],
  6: [[15, 17], [30, 17], [45, 17], [15, 45], [30, 45], [45, 45]],
  7: [[30, 10], [15, 31], [30, 31], [45, 31], [15, 50], [30, 50], [45, 50]],
  8: [[13, 17], [24, 17], [36, 17], [47, 17], [13, 45], [24, 45], [36, 45], [47, 45]],
  9: [[15, 11], [30, 11], [45, 11], [15, 31], [30, 31], [45, 31], [15, 51], [30, 51], [45, 51]],
};

/** 筒子：輪と真ん中の点の玉 */
function pinArt(st: TileStyle, n: number, red: boolean): string {
  const c = red ? st.red : st.pin;
  return (PIPS[n] ?? [])
    .map(([cx, cy, r]) => `<circle cx="${cx}" cy="${cy}" r="${r1(r - st.pinRing / 2)}" fill="none" stroke="${c}" stroke-width="${st.pinRing}"/><circle cx="${cx}" cy="${cy}" r="${r1(r * 0.32)}" fill="${c}"/>`)
    .join("");
}

/** 索子：節のある棒。1 索は太い1本の棒に節を3つ（独自の意匠） */
function souArt(st: TileStyle, n: number, red: boolean): string {
  const c = red ? st.red : st.sou;
  if (n === 1) {
    const w = st.souWidth * 1.8;
    const x = 30 - w / 2;
    return (
      `<rect x="${r1(x)}" y="7" width="${r1(w)}" height="48" rx="${r1(w / 2)}" fill="${c}"/>` +
      [19, 31, 43].map((y) => `<rect x="${r1(x - 1.5)}" y="${y}" width="${r1(w + 3)}" height="2.2" rx="1" fill="${c}"/><rect x="${r1(x + 1.5)}" y="${y + 0.6}" width="${r1(w - 3)}" height="1" fill="${st.face}"/>`).join("")
    );
  }
  const h = n >= 7 ? 15 : 22;
  const w = st.souWidth;
  return (STICKS[n] ?? [])
    .map(([cx, cy]) => `<rect x="${r1(cx - w / 2)}" y="${r1(cy - h / 2)}" width="${w}" height="${h}" rx="${r1(w / 2)}" fill="${c}"/><rect x="${r1(cx - w / 2 + 1.2)}" y="${r1(cy - 0.6)}" width="${r1(w - 2.4)}" height="1.2" fill="${st.face}"/>`)
    .join("");
}

/** 牌の表記（`5pr`・`E`・`?`）→ SVG の中身（幅 60 × 高さ 80） */
export function tileArt(tile: string, st: TileStyle = TILE_STYLE): string {
  if (tile === "?") {
    // 裏：無地の黒に、上から下へ弱くなる光沢と、ふち・厚みだけ（模様・文字は入れない）
    const g = st.backGloss;
    const stop = (at: number, k: number) => `<stop offset="${at}" stop-color="#fff" stop-opacity="${Math.round(g * k * 1000) / 1000}"/>`;
    return (
      `<defs><linearGradient id="mjt-back-gloss" x1="0" y1="0" x2="0" y2="1">${stop(0, 1)}${stop(0.4, 0.35)}${stop(1, 0)}</linearGradient></defs>` +
      `<rect x="1" y="1" width="58" height="78" rx="8" fill="${st.backSide}"/>` +
      `<rect x="1" y="1" width="58" height="73" rx="8" fill="${st.back}"/>` +
      `<rect x="1" y="1" width="58" height="73" rx="8" fill="url(#mjt-back-gloss)" stroke="${st.backEdge}" stroke-width="${st.edgeWidth}"/>`
    );
  }
  if (tile === "P") {
    // 白：二重の枠だけ
    return face(st) + `<rect x="12" y="12" width="36" height="51" rx="4" fill="none" stroke="${st.white}" stroke-width="3"/><rect x="17" y="17" width="26" height="41" rx="2" fill="none" stroke="${st.white}" stroke-width="1.2"/>`;
  }
  const HONOR: Record<string, [string, string]> = { E: ["東", st.wind], S: ["南", st.wind], W: ["西", st.wind], N: ["北", st.wind], F: ["發", st.green], C: ["中", st.dragonRed] };
  const h = HONOR[tile];
  if (h) return face(st) + glyph(h[0], 9, 37 - st.honor / 2, 42, st.honor, h[1]);
  const n = Number(tile[0]);
  const s = tile[1] ?? "";
  const red = tile.endsWith("r");
  // 赤5：模様と字を赤に、地をうすい赤に、右上に赤い点
  const mark = red ? `<circle cx="51" cy="9" r="3.6" fill="${st.red}"/>` : "";
  if (s === "m") {
    // 萬子：漢数字（上）と萬（下）
    const numeral = "一二三四五六七八九"[n - 1] ?? "";
    return (
      face(st, red) +
      glyph(numeral, 8, 5, 44, st.manNumeral, red ? st.red : st.man) +
      glyph("萬", 12, 72 - 4 - st.manSuitSize, 36, st.manSuitSize, red ? st.red : st.manSuit) +
      mark
    );
  }
  // 筒子・索子：模様（上）と、小さな牌でも読める数字（下）
  const art = s === "p" ? pinArt(st, n, red) : souArt(st, n, red);
  const color = red ? st.red : s === "p" ? st.pin : st.sou;
  return face(st, red) + art + glyph(String(n), 22, 71 - st.index, 16, st.index, color) + mark;
}

/** 牌の表記の一覧（スプライト・一枚絵に入れるもの）。`?` は裏。34 種と赤5 */
export const ALL_TILES: string[] = [
  ..."123456789".split("").flatMap((n) => ["m", "p", "s"].map((s) => `${n}${s}`)),
  "5mr", "5pr", "5sr",
  "E", "S", "W", "N", "P", "F", "C",
  "?",
];

/** <symbol> の id */
export const symbolId = (tile: string): string => `mjt-${tile === "?" ? "back" : tile}`;
