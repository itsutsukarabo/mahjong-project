// 牌の要素を作る。絵は tile-art.ts（種類 → 絵の対応はそこだけ）。画像に差し替えるときは tileArt を変えるか、
// TileRenderer を別に作って render() に渡す。
import { ALL_TILES, ART_H, ART_W, symbolId, tileArt } from "./tile-art";

export interface TileOptions {
  /** 横向き（立直の宣言牌・鳴いた牌） */
  sideways?: boolean;
  /** 薄く（鳴かれた牌など） */
  dim?: boolean;
  /** 追加の CSS クラス */
  classes?: string[];
  /** アニメーションの突き合わせのキー（table-model の placeKey） */
  key?: string;
}

export interface TileRenderer {
  render(tile: string, opts?: TileOptions): HTMLElement;
  /** 牌を幅 w（CSS px）で見せる所に付ける CSS の変数（一枚絵の大きさの段。atlas.ts）。なければ何も付けない。scale は画面全体にかけた倍率（既定 1） */
  vars?(w: number, scale?: number): Record<string, string>;
}

const SVG = "http://www.w3.org/2000/svg";
const SPRITE_ID = "mj-tile-sprite";

/** 牌の絵を <symbol> として文書に1回だけ入れる */
/** 牌の見た目（TILE_STYLE）を変えた後に、文書の中の牌の絵を作り直す */
export function rebuildTileSprite(doc: Document = document): void {
  doc.getElementById(SPRITE_ID)?.remove();
  ensureTileSprite(doc);
}

export function ensureTileSprite(doc: Document = document): void {
  if (doc.getElementById(SPRITE_ID)) return;
  const svg = doc.createElementNS(SVG, "svg");
  svg.id = SPRITE_ID;
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("style", "position:absolute;width:0;height:0;overflow:hidden");
  svg.innerHTML =
    "<defs>" +
    ALL_TILES.map((t) => `<symbol id="${symbolId(t)}" viewBox="0 0 ${ART_W} ${ART_H}">${tileArt(t)}</symbol>`).join("") +
    "</defs>";
  doc.body.prepend(svg);
}

/** 牌の表記 → 分類（CSS のクラス・テスト用） */
export function tileKind(tile: string): string {
  if (tile === "?") return "back";
  if (/^[ESWNPFC]$/.test(tile)) return `z-${tile}`;
  // 白ポッチ（Pp）は白の仲間（tile-faces.ts の tileFace の kind）
  if (tile === "Pp") return "z-P";
  return tile[1] ?? "x";
}

/** 今使う牌の描き方（prepareTiles で決める。決める前は SVG の <use>） */
let current: TileRenderer | null = null;
export function useTiles(r: TileRenderer): void {
  current = r;
}
export function tilesNow(): TileRenderer {
  return current ?? svgTiles;
}

export const svgTiles: TileRenderer = {
  render(tile, opts = {}) {
    const known = ALL_TILES.includes(tile) ? tile : "?";
    const el = document.createElement("span");
    el.className = ["tile", `tile-${tileKind(known)}`, ...(opts.classes ?? [])].join(" ");
    if (known.endsWith("r")) el.classList.add("tile-red");
    if (opts.sideways) el.classList.add("tile-sideways");
    if (opts.dim) el.classList.add("tile-dim");
    el.dataset.tile = tile;
    if (opts.key) el.dataset.key = opts.key;
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", opts.sideways ? `0 0 ${ART_H} ${ART_W}` : `0 0 ${ART_W} ${ART_H}`);
    svg.setAttribute("preserveAspectRatio", "none");
    const use = document.createElementNS(SVG, "use");
    use.setAttribute("href", `#${symbolId(known)}`);
    use.setAttribute("width", String(ART_W));
    use.setAttribute("height", String(ART_H));
    // 横向き：左に 90° 倒す（(x, y) → (y, 60 − x)）
    if (opts.sideways) use.setAttribute("transform", `translate(0 ${ART_W}) rotate(-90)`);
    svg.append(use);
    el.append(svg);
    return el;
  },
};
