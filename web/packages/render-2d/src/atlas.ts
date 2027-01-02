// 牌の一枚絵（テクスチャアトラス）と、それで牌を描く TileRenderer（docs/spec/REPLAY_UI.md §7）。
// 牌の絵（既定は FluffyStuff の CC0 の素材、設定で自前の SVG）を、使う大きさの画像に前もって描いて1枚に並べ、
// 各牌は <span> の背景としてその一部を見せる。牌ごとに SVG の図形を描かないので、描画が軽い。
// 一枚絵は大きさの段（既定は牌の幅 32・64・128 画素）ごとに、縦向きと横向き（左に 90° 倒したもの）の 2 枚。
// 一枚絵は同じ大きさのマス（10 列）に並べるので、背景の位置を % で書けば、牌をどの大きさで見せても同じ書き方で済む。
import { ALL_TILES, ART_H, ART_W, TILE_STYLE, type TileStyle, tileArt } from "./tile-art";
import { atlasTiles, colorUrl, tileFace } from "./tile-faces";
import { FEVER_URLS } from "./tiles-fever";
import { FLUFFY_URLS, fluffyName } from "./tiles-fluffy";
import { type LogRules, nukiCells, tableKind, tileSetOf } from "@mj/table-model";
import { setNukiCells, setScoring, setTableKind, tableKindNow } from "./table-kind";
import { type TileOptions, type TileRenderer, ensureTileSprite, svgTiles, tileKind, tilesNow, useTiles } from "./tiles";

/** 牌の絵の一式。fluffy：FluffyStuff の riichi-mahjong-tiles（CC0。裏だけは自前の絵）、own：自前の SVG（tile-art.ts） */
export type TileSetId = "fluffy" | "own";

/** 牌の絵を、canvas のマスに描けるもの（画像を読み終えた後は同期で描ける） */
export interface TileImages {
  id: TileSetId;
  /** (x, y) から幅 w・高さ h のマスに牌を1枚描く（縦向き） */
  draw(ctx: CanvasRenderingContext2D, tile: string, x: number, y: number, w: number, h: number): void;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`tile image failed: ${src.slice(0, 80)}`));
    img.src = src;
  });
}

/** 牌1枚の SVG（自前の絵、単独の文書） */
export function tileSvg(tile: string, st: TileStyle = TILE_STYLE): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${ART_W}" height="${ART_H}" viewBox="0 0 ${ART_W} ${ART_H}">${tileArt(tile, st)}</svg>`;
}

const svgUrl = (tile: string, st: TileStyle): string => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(tileSvg(tile, st))}`;

/** FluffyStuff の形の牌を 1 枚描く：表の地（Front）の上に模様（sym、透明の地）を重ねる。sym がなければ白い面だけ */
function drawFluffyFace(ctx: CanvasRenderingContext2D, front: HTMLImageElement, sym: HTMLImageElement | undefined, x: number, y: number, w: number, h: number): void {
  // 自前の絵と同じ座標系（幅 60 × 高さ 80）：下に厚み（y 74〜79）、面は (1, 1)〜(59, 74)
  const sx = w / ART_W;
  const sy = h / ART_H;
  const r = 7 * sx;
  ctx.fillStyle = TILE_STYLE.side;
  ctx.beginPath();
  ctx.roundRect(x + sx, y + sy, 58 * sx, 78 * sy, r);
  ctx.fill();
  const fx = x + sx;
  const fy = y + sy;
  const fw = 58 * sx;
  const fh = 73 * sy;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(fx, fy, fw, fh, r);
  ctx.clip();
  ctx.drawImage(front, fx, fy, fw, fh);
  // 模様は面いっぱいに描かれているので、少し内側に（ふちと重ならないように）
  const ix = fw * 0.06;
  const iy = fh * 0.05;
  if (sym) ctx.drawImage(sym, fx + ix, fy + iy, fw - 2 * ix, fh - 2 * iy);
  ctx.restore();
  ctx.strokeStyle = TILE_STYLE.edge;
  ctx.lineWidth = Math.max(1, 1.2 * sx);
  ctx.beginPath();
  ctx.roundRect(fx, fy, fw, fh, r);
  ctx.stroke();
}

/**
 * 牌の絵の一式を読む。fever のときだけ、フィーバーの牌の絵（tiles-fever.ts）も読む（天鳳三麻・雀魂三麻では読まない）。
 * フィーバーの牌は自前の絵（own）にないので、own でも FluffyStuff の形（表の地＋手を加えた模様）で描く
 */
export async function loadTileSet(id: TileSetId, st: TileStyle = TILE_STYLE, fever = false, colorTiles: readonly string[] = []): Promise<TileImages> {
  const feverImgs = new Map<string, HTMLImageElement>();
  if (fever) await Promise.all(Object.entries(FEVER_URLS).map(async ([k, u]) => feverImgs.set(k, await loadImage(u))));
  // 牌の設定の卓（tiles.set）の色の牌：colors/ の絵（白ポッチは fever/ の絵）を、その卓に出る牌の分だけ読む（REPLAY_TILES_UI §2.1、R-5）
  const colorFiles = new Map<string, string>();
  for (const t of colorTiles) {
    const f = tileFace(t, { colors: true });
    if (f) colorFiles.set(t, f.file);
  }
  await Promise.all(
    [...new Set(colorFiles.values())].filter((f) => !feverImgs.has(f)).map(async (f) => feverImgs.set(f, await loadImage(colorFileUrl(f)))),
  );
  if (id === "own") {
    const imgs = new Map<string, HTMLImageElement>();
    await Promise.all(ALL_TILES.map(async (t) => imgs.set(t, await loadImage(svgUrl(t, st)))));
    const front = fever || colorFiles.size > 0 ? await loadImage(FLUFFY_URLS.Front!) : null;
    return {
      id,
      draw(ctx, tile, x, y, w, h) {
        const file = colorFiles.get(tile) ?? (front && !imgs.has(tile) ? tileFace(tile)?.file : undefined);
        if (file && feverImgs.has(file) && front) drawFluffyFace(ctx, front, feverImgs.get(file), x, y, w, h);
        else ctx.drawImage(imgs.get(tile) ?? imgs.get("?")!, x, y, w, h);
      },
    };
  }
  const imgs = new Map<string, HTMLImageElement>();
  await Promise.all(Object.entries(FLUFFY_URLS).map(async ([k, u]) => imgs.set(k, await loadImage(u))));
  for (const [k, v] of feverImgs) imgs.set(k, v);
  // 裏は自前の絵（2026-12-13 オーナー：光沢のある無地の黒。tile-art.ts）
  const back = await loadImage(svgUrl("?", st));
  return {
    id,
    draw(ctx, tile, x, y, w, h) {
      const name = colorFiles.get(tile) ?? fluffyName(tile);
      if (name === null || !imgs.has(name)) {
        ctx.drawImage(back, x, y, w, h);
        return;
      }
      drawFluffyFace(ctx, imgs.get("Front")!, imgs.get(name), x, y, w, h);
    },
  };
}

export const ATLAS_COLS = 10;
/** 天鳳三麻・雀魂三麻の一枚絵の段の数（ALL_TILES の 38 マス。style.ts の .tile-a の background-size: 1000% 400% と同じ） */
export const ATLAS_ROWS = 4;

export interface TileAtlas {
  /** 縦向きの一枚絵・横向きの一枚絵 */
  up: HTMLCanvasElement;
  side: HTMLCanvasElement;
  /** 縦向きのマスの幅・高さ（画素）。横向きのマスは幅と高さが入れ替わる */
  cellW: number;
  cellH: number;
  cols: number;
  rows: number;
  /** 牌の表記 → マスの番号（左上から右へ） */
  index: Map<string, number>;
  /** 牌の表記（横向きは先頭に ~）→ 一枚絵の中の位置（画素） */
  map: Record<string, { x: number; y: number; w: number; h: number }>;
}

/** 一枚絵を作る（cellW：牌の幅の画素）。牌はマスの 1 画素内側に描く（隣のマスがにじまないように） */
export function buildTileAtlas(set: TileImages, cellW: number, tiles: string[] = ALL_TILES): TileAtlas {
  const cellH = Math.round((cellW * ART_H) / ART_W);
  const cols = ATLAS_COLS;
  const rows = Math.ceil(tiles.length / cols);
  const up = document.createElement("canvas");
  up.width = cols * cellW;
  up.height = rows * cellH;
  const side = document.createElement("canvas");
  side.width = cols * cellH;
  side.height = rows * cellW;
  const cu = up.getContext("2d")!;
  const cs = side.getContext("2d")!;
  const index = new Map<string, number>();
  const map: TileAtlas["map"] = {};
  tiles.forEach((t, i) => {
    const c = i % cols;
    const r = Math.floor(i / cols);
    index.set(t, i);
    set.draw(cu, t, c * cellW + 1, r * cellH + 1, cellW - 2, cellH - 2);
    map[t] = { x: c * cellW, y: r * cellH, w: cellW, h: cellH };
    // 横向き：左に 90° 倒す（卓の横向きの牌と同じ向き）
    const x = c * cellH;
    const y = r * cellW;
    cs.save();
    cs.translate(x, y + cellW);
    cs.rotate(-Math.PI / 2);
    set.draw(cs, t, 1, 1, cellW - 2, cellH - 2);
    cs.restore();
    map[`~${t}`] = { x, y, w: cellH, h: cellW };
  });
  return { up, side, cellW, cellH, cols, rows, index, map };
}

/**
 * 牌の描き方を決めて、以後の描画（render・判断カードなど）で使う。kind は URL の tiles の値：
 * fluffy（既定。FluffyStuff の CC0 の素材の一枚絵）・own（自前の SVG の一枚絵）・svg（自前の SVG を <use> で。前の描き方）。
 * levels は一枚絵の牌の幅（画素）の段（既定は createAtlasTiles の 32・64・128。牌をもっと大きく見せる画面で足す）。
 * opts.fever：フィーバーの牌（赤 7・虹 7・白ポッチ・フィ萬・バ萬。tile-faces.ts の FEVER_TILES）も一枚絵に入れる（GAME_UI §10.1.7）。
 * 入れないとき（既定）の一枚絵・読むファイルは今までと同じ。svg（<use>）にはフィーバーの絵がなく、裏の絵になる
 */
export async function prepareTiles(kind: string | null = null, levels?: number[], opts: { fever?: boolean; colorTiles?: readonly string[] } = {}): Promise<TileRenderer> {
  ensureTileSprite();
  const fever = opts.fever ?? tableKindNow().feverTiles;
  const colorTiles = [...(opts.colorTiles ?? [])];
  const mine = { kind, levels, fever, colorTiles };
  prepared = mine;
  if (kind === "svg") {
    useTiles(svgTiles);
    return svgTiles;
  }
  const r = await createAtlasTiles({ set: kind === "own" ? "own" : "fluffy", ...(levels ? { levels } : {}), ...(fever ? { fever: true } : {}), ...(colorTiles.length ? { colorTiles } : {}) });
  // 作っている間に別の一枚絵を頼まれていたら、後から頼まれた方を残す
  if (prepared === mine) useTiles(r);
  return r;
}

/** 最後に頼まれた一枚絵（useTableRules が、フィーバーの牌を足して作り直すのに使う） */
let prepared: { kind: string | null; levels: number[] | undefined; fever: boolean; colorTiles: string[] } | null = null;

/**
 * これから描く卓のルール（牌譜の 1 行目。table-model の logRules）を渡す。table-model の tableKind が決め、抜きの言葉（nukiMany）と牌の絵
 * （feverTiles）がそれに従う。フィーバーの牌が山に入る卓で、一枚絵にその牌がなければ、足して作り直すのを待つ（天鳳三麻・雀魂三麻では何も
 * 読まない）。一度足した一枚絵は、その牌のない卓に戻ってもそのまま使う（今の牌のマスは同じ）
 */
export async function useTableRules(rules: LogRules | null | undefined): Promise<void> {
  const kind = tableKind(rules);
  setTableKind(kind);
  setNukiCells(nukiCells(rules));
  setScoring(rules);
  // 牌の設定の卓（tiles.set）の色の牌（5pg・Nv など）も、一枚絵になければ足して作り直す（R-5。足した牌は残す）
  const more = colorTilesOf(rules).filter((t) => !prepared?.colorTiles.includes(t));
  if (prepared && ((kind.feverTiles && !prepared.fever) || more.length > 0))
    await prepareTiles(prepared.kind, prepared.levels, { fever: prepared.fever || kind.feverTiles, colorTiles: [...prepared.colorTiles, ...more] });
}

/**
 * 牌の設定の卓（tiles.set）の、色の絵を使う牌（牌譜の並び、重なりなし）。今の牌譜（tiles.set が空）・絵のない表記（`5p?purple`・中の赤）は入らない。
 * 白ポッチ（Pp）は入る（今の卓ではフィーバーの絵の一式で出るが、tiles.set の卓ではこの形で足す）
 */
export function colorTilesOf(rules: LogRules | null | undefined): string[] {
  const set = tileSetOf(rules);
  if (!set.colors) return [];
  return [...new Set(set.rows.map((r) => r.tile))].filter((t) => (tileFace(t, { colors: true })?.mark ?? "") !== "");
}

/**
 * 色の牌の絵のファイルの名前（tileFace の colors の file）→ URL。colors/index.json の表は、赤 5 を fluffy/ の今の赤ドラの絵（Pin5-Dora など）、
 * 白ポッチを fever/ の絵で指すので、fluffy・fever の一式にある名前はそちらを先に引き、ほかは colors/ の絵（対戦の 13:01 の知らせ：
 * 赤 5 の行があると colorUrl("Pin5-Dora") を引いて一枚絵の作り直しが落ちていた）
 */
export function colorFileUrl(file: string): string {
  return FLUFFY_URLS[file] ?? FEVER_URLS[file] ?? colorUrl(file);
}

/** 保存用の json（一枚絵の大きさと位置） */
export function atlasJson(a: TileAtlas): string {
  return JSON.stringify({ up: { width: a.up.width, height: a.up.height }, side: { width: a.side.width, height: a.side.height }, cellW: a.cellW, cellH: a.cellH, tiles: a.map });
}

const toUrl = (c: HTMLCanvasElement): Promise<string> =>
  new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(URL.createObjectURL(b)) : reject(new Error("atlas blob failed"))), "image/png"));

export interface AtlasRenderer extends TileRenderer {
  set: TileSetId;
  /** 大きさの段ごとの一枚絵（cellW の小さい順） */
  levels: { cellW: number; atlas: TileAtlas; upUrl: string; sideUrl: string }[];
}

/**
 * 一枚絵で牌を描く TileRenderer を作る。levels は一枚絵の牌の幅（画素）の段。
 * 牌を見せる幅 × devicePixelRatio 以上の一番小さい段を使う（縮める割合を小さくして、小さな牌でもぼやけにくく）
 */
export async function createAtlasTiles(opts: { set?: TileSetId; levels?: number[]; dpr?: number; style?: TileStyle; fever?: boolean; colorTiles?: readonly string[] } = {}): Promise<AtlasRenderer> {
  const id = opts.set ?? "fluffy";
  const tiles = atlasTiles(opts.fever ?? false, [...(opts.colorTiles ?? [])]);
  const colored = new Set(tiles.filter((t) => (opts.colorTiles ?? []).includes(t)));
  const images = await loadTileSet(id, opts.style, opts.fever ?? false, [...colored]);
  const dpr = opts.dpr ?? (typeof window === "undefined" ? 1 : window.devicePixelRatio || 1);
  const levels = await Promise.all(
    [...(opts.levels ?? [32, 64, 128])].sort((a, b) => a - b).map(async (cellW) => {
      const atlas = buildTileAtlas(images, cellW, tiles);
      return { cellW, atlas, upUrl: await toUrl(atlas.up), sideUrl: await toUrl(atlas.side) };
    }),
  );
  const top = levels[levels.length - 1]!;
  const { cols, rows, index } = top.atlas;
  const varsOf = (l: (typeof levels)[number]) => ({ "--tiles-up": `url("${l.upUrl}")`, "--tiles-side": `url("${l.sideUrl}")` });
  // 大きさの決まっていない所（結果の窓など）は一番大きな段
  const root = document.documentElement;
  for (const [k, v] of Object.entries(varsOf(top))) root.style.setProperty(k, v);
  const pos = (i: number) => `${((i % cols) / (cols - 1)) * 100}% ${(Math.floor(i / cols) / Math.max(1, rows - 1)) * 100}%`;
  // マスごとの絵のファイルの名前（loadTileSet が読むのと同じ引き方：色の牌は colors の表、ほかは今の表）。牌の要素の data-face に書き、
  // テストが牌譜の表記から index.json で引いたものと突き合わせる（REPLAY_TILES_UI §6.2、R-5）。裏（?）には付けない
  const faces = new Map(tiles.map((t) => [t, tileFace(t, { colors: colored.has(t) })?.file]));
  return {
    set: id,
    levels,
    vars(w: number, scale = 1) {
      const need = w * dpr * scale;
      return varsOf(levels.find((l) => l.cellW >= need) ?? top);
    },
    render(tile: string, o: TileOptions = {}) {
      const known = index.has(tile) ? tile : "?";
      const e = document.createElement("span");
      e.className = ["tile", "tile-a", `tile-${tileKind(known)}`, ...(o.classes ?? [])].join(" ");
      const mark = tileFace(known, { colors: colored.has(known) })?.mark;
      if (mark === "red" || mark === "rainbow") e.classList.add(`tile-${mark}`);
      if (o.sideways) e.classList.add("tile-sideways");
      if (o.dim) e.classList.add("tile-dim");
      e.dataset.tile = tile;
      const face = faces.get(known);
      if (face) e.dataset.face = face;
      if (o.key) e.dataset.key = o.key;
      e.style.backgroundPosition = pos(index.get(known)!);
      // 段の数が CSS の決め打ち（style.ts の .tile-a：4 段）と違うとき（フィーバーの牌を足した一枚絵）だけ、大きさを牌ごとに書く
      if (rows !== ATLAS_ROWS) e.style.backgroundSize = `${cols * 100}% ${rows * 100}%`;
      return e;
    },
  };
}

/** 3D の卓（@mj/render-3d）に渡す牌の面の絵：一枚絵（縦向き）と、牌の表記 → その面の UV（0〜1、下が 0。マスの 1 画素内側） */
export interface TileFaceSource {
  canvas: HTMLCanvasElement;
  /** 見える牌の面の UV [u0, v0, u1, v1]（一枚絵にない牌・裏・伏せた牌は null） */
  uv(tile: string): readonly [number, number, number, number] | null;
}

/** 一枚絵の牌の面の UV（canvas の上の画素を、下が 0 の UV に。隣のマスがにじまないようマスの 1 画素内側） */
export function atlasFaceUv(a: TileAtlas, tile: string): readonly [number, number, number, number] | null {
  if (tile === "?" || !a.index.has(tile)) return null;
  const r = a.map[tile]!;
  const W = a.up.width;
  const H = a.up.height;
  return [(r.x + 1) / W, 1 - (r.y + r.h - 1) / H, (r.x + r.w - 1) / W, 1 - (r.y + 1) / H];
}

/** 今使っている一枚絵の描き方（prepareTiles で決めたもの）から、3D の牌の面の絵の口。一枚絵でない描き方（svg）では null */
export function tileFaceSource(r: TileRenderer | AtlasRenderer = tilesNow()): TileFaceSource | null {
  const levels = (r as Partial<AtlasRenderer>).levels;
  const top = levels?.[levels.length - 1];
  if (!top) return null;
  const a = top.atlas;
  return { canvas: a.up, uv: (t) => atlasFaceUv(a, t) };
}
