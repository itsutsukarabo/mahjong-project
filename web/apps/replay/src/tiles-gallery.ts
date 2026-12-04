// 牌の絵の一覧（テスト用のページ。docs/spec/REPLAY_UI.md §7）：大・小・横向き・裏と、一枚絵（テクスチャアトラス）。
// 一枚絵は png と json で保存できる（将来の 3D のテクスチャにも使える）
import { ALL_TILES, atlasJson, buildTileAtlas, css, ensureTileSprite, svgTiles } from "@mj/render-2d";

const style = document.createElement("style");
style.textContent = css;
document.head.append(style);
ensureTileSprite();

const sized = (id: string, w: number) => {
  const el = document.getElementById(id)!;
  el.style.setProperty("--tw", `${w}px`);
  el.style.setProperty("--th", `${Math.round(w * 1.36)}px`);
  return el;
};
const big = sized("big", 56);
const small = sized("small", 20);
const side = sized("side", 30);
for (const t of ALL_TILES) {
  big.append(svgTiles.render(t));
  small.append(svgTiles.render(t));
  side.append(svgTiles.render(t, { sideways: true }));
}

void (async () => {
  const a = await buildTileAtlas(32, 2);
  a.canvas.style.width = `${a.canvas.width / 2}px`;
  document.getElementById("atlas")!.append(a.canvas);
  const links = document.getElementById("links")!;
  const png = document.createElement("a");
  png.textContent = "png を保存";
  png.download = "tiles-atlas.png";
  png.href = a.canvas.toDataURL("image/png");
  const json = document.createElement("a");
  json.textContent = "json を保存";
  json.download = "tiles-atlas.json";
  json.href = `data:application/json;charset=utf-8,${encodeURIComponent(atlasJson(a))}`;
  links.append(" ", png, json);
  (window as unknown as { __atlas: unknown }).__atlas = { width: a.canvas.width, height: a.canvas.height, tiles: Object.keys(a.map).length, tileW: a.tileW, tileH: a.tileH };
  document.body.dataset.ready = "1";
})();
