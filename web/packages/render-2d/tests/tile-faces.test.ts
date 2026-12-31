// 牌の表記 → 面の絵の表（src/tile-faces.ts。GAME_UI §10.1.7）：今の牌は前と同じ絵のまま、フィーバーの 9 枚はそれぞれの絵、
// フィーバーの表記（FEVER_NOTATION、LOG_FORMAT §3 の v0.7）は表の 1 か所から引く、天鳳三麻・雀魂三麻の一枚絵の牌の並びは変わらない
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ALL_TILES } from "../src/tile-art";
import { tileLabel, tileLabelOf } from "@mj/table-model";
import { COLOR_KINDS, FEVER_TILES, atlasTiles, tileFace } from "../src/tile-faces";
import COLOR_INDEX from "../assets/tiles/colors/index.json";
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
    expect(FEVER_TILES).toEqual(["7mr", "7pr", "7sr", "7mn", "7pn", "7sn", "Pp", "Fm", "Bm"]);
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
    for (const t of ["3mr", "5pn", "Fp", "7zr", "Xm", "?", "7mnr", "7mR", "fm"]) expect(tileFace(t), t).toBeNull();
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

  // REPLAY_TILES_UI §6.1 の 1〜4（区切り R-1）：新しい色の絵は colors が真の時だけ。偽の時（今の牌譜）は前と同じ
  const odd = ["3mr", "5pn", "5pg", "Nv", "Pn", "Cr", "Cg", "Er", "Fp", "7zr", "Xm", "?", "7mnr", "7mR", "fm", "5mv", "9sg"];
  const today = [...ALL_TILES, ...FEVER_TILES, ...odd];

  it("1: with colors off (today's logs) every notation keeps the answer it had, and the new colors get no art", () => {
    for (const t of today) {
      expect(tileFace(t, { colors: false }), t).toEqual(tileFace(t));
      expect(tileFace(t, {}), t).toEqual(tileFace(t));
    }
    for (const t of ["5pg", "Nv", "Pn", "3mr", "Er", "Cg", "9sg"]) expect(tileFace(t), t).toBeNull();
  });

  it("2: with colors on, every picture of colors/index.json (135) is the face of its notation; pocchi stays, red chun has none", () => {
    const suffix: Record<string, string> = { red: "r", silver: "v", gold: "g", rainbow: "n" };
    const honor: Record<string, string> = { Ton: "E", Nan: "S", Shaa: "W", Pei: "N", Haku: "P", Hatsu: "F", Chun: "C" };
    let n = 0;
    for (const [name, byColor] of Object.entries(COLOR_INDEX.tiles as Record<string, Record<string, string>>)) {
      const kind = honor[name] ?? `${name.slice(3)}${{ Man: "m", Pin: "p", Sou: "s" }[name.slice(0, 3)]}`;
      for (const [color, path] of Object.entries(byColor)) {
        const t = `${kind}${suffix[color]}`;
        const f = tileFace(t, { colors: true });
        expect(f, t).toEqual({ kind, mark: color, file: path.replace(/^.*\//, "").replace(/\.svg$/, "") });
        expect(existsSync(join(assets, path)), path).toBe(true);
        n++;
      }
    }
    expect(n).toBe(135);
    expect(COLOR_KINDS).toHaveLength(34);
    // 今ある赤 5・赤 7・虹 7 は、今と同じ絵（index.json も同じファイルを指す）
    for (const t of ["5mr", "5pr", "5sr", "7mr", "7pn", "7sn"]) expect(tileFace(t, { colors: true }), t).toEqual(tileFace(t));
    expect(tileFace("Pp", { colors: true })).toEqual(tileFace("Pp"));
    for (const t of ["Cr", "Fp", "?", "Xv", "5mx"]) expect(tileFace(t, { colors: true }), t).toBeNull();
    for (const t of [...ALL_TILES, "Fm", "Bm"]) expect(tileFace(t, { colors: true }), t).toEqual(tileFace(t));
  });

  it("3: the atlas of today's logs is unchanged; a new log adds only the colored tiles of its tiles.set, in the order of index.json", () => {
    expect(atlasTiles(false, undefined)).toEqual(ALL_TILES);
    expect(atlasTiles(false, [])).toEqual(ALL_TILES);
    expect(atlasTiles(true, [])).toEqual([...ALL_TILES, ...FEVER_TILES]);
    // 重ね・今のマスにある赤 5・絵のない中の赤・ふつうの牌は足さない。種類の順 × 赤・銀・金・虹、白ポッチは最後
    expect(atlasTiles(false, ["Nv", "5pg", "5pr", "Pp", "Cr", "5pg", "1mr", "Ng", "3s"])).toEqual([...ALL_TILES, "1mr", "5pg", "Nv", "Ng", "Pp"]);
    expect(atlasTiles(true, ["7mr", "7mv"])).toEqual([...ALL_TILES, ...FEVER_TILES, "7mv"]);
  });

  it("4: names keep today's answers with colors off; with colors on every colored tile is named by its color", () => {
    for (const t of today) expect(tileLabelOf(t, { colors: false }), t).toBe(tileLabel(t));
    const on = (t: string) => tileLabelOf(t, { colors: true });
    expect(["5pg", "Nv", "Pn", "3mr", "5sr", "7mn", "9sv", "Cg", "Er"].map(on)).toEqual(["金5筒", "銀北", "虹白", "赤3萬", "赤5索", "虹7萬", "銀9索", "金中", "赤東"]);
    expect(["Pp", "Fm", "Bm", "1m", "N"].map(on)).toEqual(["白ポッチ", "フィ萬", "バ萬", "1萬", "北"]);
    // 知らない表記（中の赤はエンジンが断る）はそのまま
    expect(["Cr", "Xv", "5mx", "?"].map(on)).toEqual(["Cr", "Xv", "5mx", "?"]);
    // 今の牌譜の画面には新しい名前が出ない
    expect(["5pg", "Nv", "3mr"].map(tileLabel)).toEqual(["5pg", "Nv", "3mr"]);
  });
});
