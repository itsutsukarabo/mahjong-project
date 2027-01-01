// 牌の設定の卓で一枚絵に足す色の牌（src/atlas.ts の colorTilesOf。REPLAY_TILES_UI §2.1・§8 の R-5、useTableRules が使う）
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { logRules } from "@mj/table-model";
import { describe, expect, it } from "vitest";
import { colorTilesOf } from "../src/atlas";
import { atlasTiles } from "../src/tile-faces";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

describe("colorTilesOf", () => {
  it("tiles.set の色の牌だけを、牌譜の並びで重ねずに返す（黒の牌・読めない行・中の赤は入らない、白ポッチは入る）", () => {
    const set = [
      { tile: "5p", color: "plain", count: 2 },
      { tile: "5p", color: "gold", count: 2, effects: [[1, 1]] },
      { tile: "N", color: "silver", count: 1 },
      { tile: "5m", color: "red", count: 1 },
      { tile: "C", color: "red", count: 1 },
      { tile: "5p", color: "purple", count: 1 },
      { tile: "P", color: "pocchi", count: 1 },
      { tile: "5p", color: "gold", count: 1 },
    ];
    const got = colorTilesOf({ tiles: { set } });
    expect(got).toEqual(["5pg", "Nv", "5mr", "Pp"]);
    // 一枚絵には、今の並びにない牌だけが後ろに足される（atlasTiles の決まり）。赤 5 は今のマスのまま、描く絵が colors/ の赤になる（loadTileSet）
    expect(atlasTiles(false, got).slice(atlasTiles(false).length)).toEqual(["5pg", "Nv", "Pp"]);
  });
  it("今の見本の牌譜（tiles.set なし）では空：一枚絵は今と同じ", () => {
    const dir = join(root, "web", "apps", "replay", "public", "fixtures");
    const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(colorTilesOf(logRules(readFileSync(join(dir, f), "utf8"))), f).toEqual([]);
  });
});

describe("colorFileUrl", () => {
  it("引く先：赤 5 は fluffy/ の今の赤ドラの絵、白ポッチは fever/ の絵、ほかの色の牌は colors/ の絵（index.json の表のとおり）", async () => {
    const { colorFileUrl } = await import("../src/atlas");
    const { tileFace } = await import("../src/tile-faces");
    const index = JSON.parse(readFileSync(join(root, "web", "packages", "render-2d", "assets", "tiles", "colors", "index.json"), "utf8")) as { tiles: Record<string, Record<string, string>> };
    const paths = Object.values(index.tiles).flatMap((c) => Object.values(c));
    for (const t of ["5mr", "5pr", "5sr", "5pg", "Nv", "7sn", "Er", "Pp"]) {
      const f = tileFace(t, { colors: true })!.file;
      const url = colorFileUrl(f);
      const want = paths.find((p) => p.replace(/^.*\//, "").replace(/\.svg$/, "") === f) ?? `fever/${f}.svg`;
      expect(url, t).toContain(`/${want.replace(/^.*\//, "")}`);
      expect(url, t).toContain(`/${want.split("/")[0]}/`);
    }
  });
});
