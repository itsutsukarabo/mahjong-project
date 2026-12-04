// 牌の一枚絵（テクスチャアトラス）：全部の牌（34 種・赤5・裏）と横向きの牌を、使う大きさの画像に前もって描いて1枚に並べる。
// 描く速さのため（canvas・将来の 3D のテクスチャ）。絵は tileArt と同じ（TILE_STYLE で見た目が変わる）。
// 返す map は「牌の表記（横向きは先頭に ~）→ 一枚絵の中の位置（px）」。json は保存用（docs/spec/REPLAY_UI.md §7）。
import { ALL_TILES, ART_H, ART_W, TILE_STYLE, type TileStyle, tileArt } from "./tile-art";

export interface AtlasCell {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TileAtlas {
  canvas: HTMLCanvasElement;
  /** 牌の表記（横向きは "~5pr" のように ~ を付ける）→ 位置（px） */
  map: Record<string, AtlasCell>;
  /** 牌1枚の幅・高さ（px、縦向き） */
  tileW: number;
  tileH: number;
}

/** 牌1枚の SVG（単独の文書） */
export function tileSvg(tile: string, st: TileStyle = TILE_STYLE): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${ART_W}" height="${ART_H}" viewBox="0 0 ${ART_W} ${ART_H}">${tileArt(tile, st)}</svg>`;
}

function loadImage(svg: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("tile image failed"));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
}

/**
 * 一枚絵を作る。tileW は牌1枚の幅（CSS px）、scale は画素の倍率（高 DPI なら 2 など）。
 * 縦向きの牌を 1 行 10 枚で並べ、その下に横向きの牌（幅と高さを入れ替えたもの）を並べる。牌の間は 2px あける（にじみ止め）
 */
export async function buildTileAtlas(tileW: number, scale = 1, st: TileStyle = TILE_STYLE, tiles: string[] = ALL_TILES): Promise<TileAtlas> {
  const w = Math.round(tileW * scale);
  const h = Math.round((tileW * ART_H) / ART_W * scale);
  const pad = 2;
  const cols = 10;
  const rowsUp = Math.ceil(tiles.length / cols);
  const sideCols = Math.max(1, Math.floor((cols * (w + pad)) / (h + pad)));
  const rowsSide = Math.ceil(tiles.length / sideCols);
  const canvas = document.createElement("canvas");
  canvas.width = cols * (w + pad) + pad;
  canvas.height = rowsUp * (h + pad) + rowsSide * (w + pad) + 2 * pad;
  const ctx = canvas.getContext("2d")!;
  const map: Record<string, AtlasCell> = {};
  const imgs = await Promise.all(tiles.map((t) => loadImage(tileSvg(t, st))));
  imgs.forEach((img, i) => {
    const x = pad + (i % cols) * (w + pad);
    const y = pad + Math.floor(i / cols) * (h + pad);
    ctx.drawImage(img, x, y, w, h);
    map[tiles[i]!] = { x, y, w, h };
  });
  // 横向き：左に 90° 倒す（卓の横向きの牌と同じ向き）
  const top = pad + rowsUp * (h + pad) + pad;
  imgs.forEach((img, i) => {
    const x = pad + (i % sideCols) * (h + pad);
    const y = top + Math.floor(i / sideCols) * (w + pad);
    ctx.save();
    ctx.translate(x, y + w);
    ctx.rotate(-Math.PI / 2);
    ctx.drawImage(img, 0, 0, w, h);
    ctx.restore();
    map[`~${tiles[i]!}`] = { x, y, w: h, h: w };
  });
  return { canvas, map, tileW: w, tileH: h };
}

/** 保存用の json（一枚絵の大きさと位置） */
export function atlasJson(a: TileAtlas): string {
  return JSON.stringify({ width: a.canvas.width, height: a.canvas.height, tileW: a.tileW, tileH: a.tileH, tiles: a.map });
}
