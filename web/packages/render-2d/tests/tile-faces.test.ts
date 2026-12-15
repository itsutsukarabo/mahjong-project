// 牌の表記 → 面の絵の表（src/tile-faces.ts。GAME_UI §10.1.7）：今の牌は前と同じ絵のまま、フィーバーの 9 枚はそれぞれの絵、
// 仮の名前（FEVER_NOTATION）は表の 1 か所から引く、天鳳三麻・雀魂三麻の一枚絵の牌の並びは変わらない
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ALL_TILES } from "../src/tile-art";
import { FEVER_NOTATION, tileLabel } from "@mj/table-model";
import { FEVER_TILES, atlasTiles, tileFace } from "../src/tile-faces";
import { FLUFFY_URLS, fluffyName } from "../src/tiles-fluffy";
import { FEVER_URLS } from "../src/tiles-fever";


const here = dirname(fileURLToPath(import.meta.url));
const assets = join(here, "..", "assets", "tiles");

describe("tile faces", () => {
  it("the tiles of today keep exactly the art they had (the old rule: suit + number, -Dora for red 5)", () => {
    const old = (t: string): string | null => {
      const honor: Record<string, string> = { E: "Ton", S: "Nan", W: "Shaa", N: "Pei", P: "Haku", F: "Hatsu", C: "Chun" };
      if (honor[t]) return honor[t]!;
      const m = /^([1-9])([mps])(r?)$/.exec(t);
      if (!m) return null;
      return `${{ m: "Man", p: "Pin", s: "Sou" }[m[2] as "m"]}${m[1]}${m[3] ? "-Dora" : ""}`;
    };
    for (const t of ALL_TILES) expect(fluffyName(t), t).toBe(old(t));
    expect(ALL_TILES).toHaveLength(38);
  });

  it("the nine fever tiles each have their own art, with kind and mark", () => {
    expect(FEVER_TILES).toEqual(["7mr", "7pr", "7sr", "7mR", "7pR", "7sR", "Pp", FEVER_NOTATION.fi, FEVER_NOTATION.ba]);
    const faces = FEVER_TILES.map((t) => tileFace(t));
    expect(faces.map((f) => f && `${f.kind}/${f.mark}/${f.file}`)).toEqual([
      "7m/red/Man7-Red", "7p/red/Pin7-Red", "7s/red/Sou7-Red",
      "7m/rainbow/Man7-Rainbow", "7p/rainbow/Pin7-Rainbow", "7s/rainbow/Sou7-Rainbow",
      "P/pocchi/Haku-Pocchi", "3m/fi/Man-Fi", "5m/ba/Man-Ba",
    ]);
    for (const f of faces) {
      expect(Object.keys(FEVER_URLS), f!.file).toContain(f!.file);
      expect(existsSync(join(assets, "fever", `${f!.file}.svg`)), f!.file).toBe(true);
      expect(Object.keys(FLUFFY_URLS), f!.file).not.toContain(f!.file);
    }
    // 今の牌の絵は fluffy から、フィーバーの絵は fever から（ファイルの数も合う）
    for (const t of ALL_TILES.filter((x) => x !== "?")) expect(Object.keys(FLUFFY_URLS), t).toContain(tileFace(t)!.file);
    expect(Object.keys(FEVER_URLS)).toHaveLength(9);
  });

  it("the art and the name come from the same notation: every fever tile has its own name", () => {
    expect(FEVER_TILES.map(tileLabel)).toEqual(["赤7萬", "赤7筒", "赤7索", "虹7萬", "虹7筒", "虹7索", "白ポッチ", "フィ萬", "バ萬"]);
    const all = [...ALL_TILES.filter((t) => t !== "?"), ...FEVER_TILES].map(tileLabel);
    expect(new Set(all).size).toBe(all.length);
  });

  it("marks that do not exist are not given art (red 3, rainbow 5, pocchi on green, an unknown word)", () => {
    for (const t of ["3mr", "5pR", "Fp", "7zr", "Xm", "?", "7mRr"]) expect(tileFace(t), t).toBeNull();
  });

  it("the atlas of today's games is the same list as before; fever tiles are only added when asked", () => {
    expect(atlasTiles(false)).toEqual(ALL_TILES);
    expect(atlasTiles(true)).toEqual([...ALL_TILES, ...FEVER_TILES]);
  });

  it("each fever picture says where it came from (FluffyStuff, and the Noto Serif JP glyphs for フィ・バ)", () => {
    for (const t of FEVER_TILES) {
      const f = tileFace(t)!;
      const svg = readFileSync(join(assets, "fever", `${f.file}.svg`), "utf8");
      expect(svg, f.file).toContain("FluffyStuff");
      expect(svg.includes("Noto Serif JP"), f.file).toBe(f.mark === "fi" || f.mark === "ba");
    }
    const src = readFileSync(join(assets, "fever", "SOURCE.md"), "utf8");
    for (const f of Object.keys(FEVER_URLS)) expect(src, f).toContain(`${f}.svg`);
  });
});
