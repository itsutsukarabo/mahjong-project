// 牌の絵の一覧（テスト用のページ。docs/spec/REPLAY_UI.md §7）：大・小・横向き・裏と、一枚絵（テクスチャアトラス）。
// ?tiles=fluffy（既定、FluffyStuff の CC0 の素材）・own（自前の SVG）。牌は卓と同じく一枚絵から描く。
// 一枚絵は png と json で保存できる（将来の 3D のテクスチャにも使える）
import { ALL_TILES, type AtlasRenderer, FEVER_TILES, atlasJson, css, prepareTiles, tileFace } from "@mj/render-2d";

const style = document.createElement("style");
style.textContent = css;
document.head.append(style);
const kind = new URLSearchParams(location.search).get("tiles") ?? "fluffy";
// ?fever=1：フィーバーの牌（赤 7・虹 7・白ポッチ・フィ萬・バ萬。GAME_UI §10.1.7）も一枚絵に入れて、下に並べる。既定のページは今までと同じ
const fever = new URLSearchParams(location.search).get("fever") === "1";
const t0 = performance.now();
const tiles = (await prepareTiles(kind === "own" ? "own" : "fluffy", undefined, fever ? { fever: true } : {})) as AtlasRenderer;
/** 一枚絵を作った時間（ms：素材を読む・3 段 × 2 向きを描く・png にする） */
const buildMs = Math.round(performance.now() - t0);
document.getElementById("setName")!.textContent = tiles.set === "own" ? "自前の SVG（?tiles=own）" : "FluffyStuff の riichi-mahjong-tiles（CC0。?tiles=own で自前の SVG）";

const sized = (id: string, w: number) => {
  const el = document.getElementById(id)!;
  el.style.setProperty("--tw", `${w}px`);
  el.style.setProperty("--th", `${Math.round((w * 4) / 3)}px`);
  for (const [k, v] of Object.entries(tiles.vars?.(w) ?? {})) el.style.setProperty(k, v);
  return el;
};
// 大きさは URL で変えられる（?big=39&small=26&side=24：配信画面の 1280×720 の手牌・河・他家の手牌の大きさ）
const q = new URLSearchParams(location.search);
const px = (k: string, d: number) => Math.max(8, Number(q.get(k)) || d);
const big = sized("big", px("big", 56));
const small = sized("small", px("small", 20));
const side = sized("side", px("side", 30));
for (const t of ALL_TILES) {
  big.append(tiles.render(t));
  small.append(tiles.render(t));
  side.append(tiles.render(t, { sideways: true }));
}

if (fever) {
  // 大・横向きと、牌の表記（LOG_FORMAT §3）を並べる
  const main = document.querySelector("main")!;
  const at = document.getElementById("atlas")!.previousElementSibling!;
  const h = document.createElement("h2");
  h.textContent = "フィーバーの牌（大・横向き。下は牌の表記と印）";
  const row = document.createElement("div");
  row.className = "row";
  row.id = "fever";
  for (const t of FEVER_TILES) {
    const cell = document.createElement("div");
    cell.style.cssText = "display:flex;flex-direction:column;align-items:center;gap:2px;margin-right:6px";
    const pair = document.createElement("div");
    pair.style.cssText = "display:flex;gap:3px;align-items:flex-end";
    pair.append(tiles.render(t), tiles.render(t, { sideways: true }));
    const label = document.createElement("span");
    label.className = "note";
    label.textContent = `${t}（${tileFace(t)!.mark}）`;
    cell.append(pair, label);
    row.append(cell);
  }
  main.insertBefore(h, at);
  main.insertBefore(row, at);
  for (const [k, v] of Object.entries({ "--tw": "56px", "--th": "75px", ...(tiles.vars?.(56) ?? {}) })) row.style.setProperty(k, v);
}

const lv = tiles.levels.find((l) => l.cellW === 64) ?? tiles.levels[0]!;
const a = lv.atlas;
const box = document.getElementById("atlas")!;
for (const c of [a.up, a.side]) {
  c.style.width = `${c.width / 2}px`;
  box.append(c);
}
const links = document.getElementById("links")!;
const png = document.createElement("a");
png.textContent = "縦の png を保存";
png.download = `tiles-${tiles.set}-${a.cellW}.png`;
png.href = lv.upUrl;
const png2 = document.createElement("a");
png2.textContent = "横の png を保存";
png2.download = `tiles-${tiles.set}-${a.cellW}-side.png`;
png2.href = lv.sideUrl;
const json = document.createElement("a");
json.textContent = "json を保存";
json.download = `tiles-${tiles.set}-${a.cellW}.json`;
json.href = `data:application/json;charset=utf-8,${encodeURIComponent(atlasJson(a))}`;
links.append(" ", png, png2, json);
(window as unknown as { __atlas: unknown }).__atlas = { buildMs, set: tiles.set, levels: tiles.levels.map((l) => l.cellW), tiles: a.index.size, cellW: a.cellW, cellH: a.cellH, up: [a.up.width, a.up.height], side: [a.side.width, a.side.height] };
document.body.dataset.ready = "1";
