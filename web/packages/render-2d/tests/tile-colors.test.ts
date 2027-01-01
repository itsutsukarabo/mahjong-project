// 前もって用意した赤・銀・金・虹の牌の絵（オーナー 2026-12-27、assets/tiles/colors/SOURCE.md）：ブラウザの要らない確かめ。
// 絵を描いて画素で比べる確かめと、スクリプトを 2 回回して同じになる確かめは、牌譜再生の Playwright（apps/replay/tests/tile-colors.spec.ts）
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { atlasTiles } from "../src/tile-faces";
import { FEVER_URLS } from "../src/tiles-fever";
import { FLUFFY_URLS } from "../src/tiles-fluffy";

const here = dirname(fileURLToPath(import.meta.url));
const tiles = join(here, "..", "assets", "tiles");
const colors = join(tiles, "colors");
const index = JSON.parse(readFileSync(join(colors, "index.json"), "utf8")) as { set: string; tiles: Record<string, Record<string, string>> };
const KINDS = [...["Man", "Pin", "Sou"].flatMap((s) => [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${s}${n}`)), "Ton", "Nan", "Shaa", "Pei", "Haku", "Hatsu", "Chun"];
const COLORS = ["red", "silver", "gold", "rainbow"];
const sha = (p: string) => createHash("sha256").update(readFileSync(join(tiles, p))).digest("hex");
// 今のファイル（作らずに使うもの・フィーバーの絵）の中身。1 バイトでも変わると赤（2026-12-27 に取った値）
const KEEP: Record<string, string> = {
  "fluffy/Man5-Dora.svg": "8fbe07ba977dbaf7644b13514d89084a41fab9ad828a9b9d7be73066fb84a5be",
  "fluffy/Pin5-Dora.svg": "39808d4a76fd303b55bf77bdffca8b57049dc4dbea67ca374a1399397544da21",
  "fluffy/Sou5-Dora.svg": "b39b163d23b4bbf14ecad232bee7fd09947913a136989b004e44203dfd39b023",
  "fever/Haku-Pocchi.svg": "72da2e60046819f315436f762329004e3de483cb1f299382b261c13de8e3b73b",
  "fever/Man-Ba.svg": "ef203277dd63098fbdd530a6ec78bf61023a1922f5cd710064cd537184cc2b70",
  "fever/Man-Fi.svg": "cb1754344f08ef782a56b96d570a0aba8890376a4016b287f5dc41161b83454b",
  "fever/Man7-Rainbow.svg": "0a44195b6a0affdf6614e7dfda3f7223bce6d0bbe72d519e82aa41eb6207a323",
  "fever/Man7-Red.svg": "6e7f4da792b3eca160163ca113c0c26b0a45093489dd576a3506343d91f5e181",
  "fever/Pin7-Rainbow.svg": "d2742fe52b4d6630c5f88f0a7237f0ce681adb5a98c39a99582076b9fe38a8e4",
  "fever/Pin7-Red.svg": "1d21e920fb36722a399032133d3de98b04c4527d3fb49135a50062703ada31ac",
  "fever/Sou7-Rainbow.svg": "d7016b7bc0716492c1f61dc885dec02a0480f20c94cd0d674587a7446abb1368",
  "fever/Sou7-Red.svg": "f3f95008d689c7b1950c2dc8b3a4767842635f8f0b22675a58b2ed529a71bf63",
};
const BODY = ["#000000", "#000037", "#004900", "#b93c3c", "#19328c", "#142896"];
const bodyColors = (svg: string) => [...svg.replace(/<defs[\s\S]*?<\/defs>/g, "").matchAll(/(?:fill|stroke):(#[0-9a-f]{6})/gi)].map((m) => m[1]!.toLowerCase());

describe("coloured tiles prepared ahead (red, silver, gold, rainbow)", () => {
  it("has 135 tiles: 34 kinds × 4 colours, without a red 中", () => {
    expect(Object.keys(index.tiles)).toEqual(KINDS);
    const names = KINDS.flatMap((k) => COLORS.filter((c) => index.tiles[k]![c]).map((c) => `${k}-${c}`));
    expect(names).toHaveLength(135);
    expect(names).not.toContain("Chun-red");
    for (const k of KINDS) expect(Object.keys(index.tiles[k]!), k).toEqual(k === "Chun" ? ["silver", "gold", "rainbow"] : COLORS);
    expect(index.set).toBe("fluffy");
  });

  it("uses the present red 5, red 7 and rainbow 7 as they are, and does not change a byte of them or of the fever tiles", () => {
    const reused = KINDS.flatMap((k) => Object.values(index.tiles[k]!)).filter((p) => !p.startsWith("colors/"));
    expect(reused.sort()).toEqual(["fever/Man7-Rainbow.svg", "fever/Man7-Red.svg", "fever/Pin7-Rainbow.svg", "fever/Pin7-Red.svg", "fever/Sou7-Rainbow.svg", "fever/Sou7-Red.svg", "fluffy/Man5-Dora.svg", "fluffy/Pin5-Dora.svg", "fluffy/Sou5-Dora.svg"]);
    for (const [p, h] of Object.entries(KEEP)) expect(sha(p), p).toBe(h);
    // このフォルダに、今のファイルと同じ名前の絵は置かない
    for (const f of readdirSync(colors).filter((x) => x.endsWith(".svg"))) expect(existsSync(join(tiles, "fever", f)) || existsSync(join(tiles, "fluffy", f.replace("-Red", "-Dora"))), f).toBe(false);
  });

  // 上限の 120 秒は、止まった時の打ち切りだけ。速さは確かめない（オーナー 2026-12-30。GAME_UI の「経過時間で良し悪しを決めない。長さの上限は、止まったときの打ち切りだけに使う」と同じ）。
  // このテストは 126 枚と元の絵（34 枚）を読む。ふつうの時は 65〜188 ms（手元）だが、学習の測りで CPU が 100% の時の push の検査
  // （12/28 10:16 JST、学習の 5084a940 の web.log）では 7,018 ms かかり、既定の 5 秒で落ちた（中身の違いではない）。元の絵は種類ごとに 1 回だけ読む（読む回数 252 → 160）
  it("keeps in the folder exactly the 126 made tiles, each listed in SOURCE.md and made by the script from its FluffyStuff picture", { timeout: 120_000 }, () => {
    const made = KINDS.flatMap((k) => Object.values(index.tiles[k]!)).filter((p) => p.startsWith("colors/")).map((p) => p.slice(7));
    const origWhite = new Map<string, number>();
    const whiteOf = (kind: string) => {
      if (!origWhite.has(kind)) origWhite.set(kind, bodyColors(readFileSync(join(tiles, "fluffy", `${kind}.svg`), "utf8")).filter((c) => c === "#ffffff").length);
      return origWhite.get(kind)!;
    };
    expect(made).toHaveLength(126);
    expect(readdirSync(colors).sort()).toEqual([...made, "LICENSE.md", "README.md", "SOURCE.md", "index.json"].sort());
    const source = readFileSync(join(colors, "SOURCE.md"), "utf8");
    for (const f of made) {
      expect(source, f).toContain(`| \`${f}\` |`);
      const svg = readFileSync(join(colors, f), "utf8");
      const kind = f.split("-")[0]!;
      expect(svg, f).toContain(`の ${kind}.svg に手を加えたもの`);
      expect(svg, f).toContain("scripts/gen-color-tiles.mjs が作る。手で直さない");
      // 白は二重の枠（オーナー 2026-12-27 に案 C と決めた）だけ。ほかの案のファイルは置かない
      if (kind === "Haku") expect(svg, f).toContain("白の二重の枠を足し、");
      expect(svg, f).not.toMatch(/白の案 [ABC]/);
      // 絵の本体に、色の部分の元の色は残らない（赤は #d71e1e に、ほかは消して型の上に塗る）。地の白は残る
      const left = bodyColors(svg);
      expect(left.filter((c) => BODY.includes(c)), f).toEqual([]);
      if (f.includes("-Red")) expect(new Set(left.filter((c) => c !== "#ffffff")), f).toEqual(new Set(["#d71e1e"]));
      else expect(svg, f).toMatch(/<rect[^>]*fill="url\(#mj-(silver|gold|rainbow)\)"[^>]*mask="url\(#mj-(silver|gold|rainbow)-mask\)"/);
      expect(left.filter((c) => c === "#ffffff").length, f).toBe(whiteOf(kind));
    }
    expect(origWhite.size).toBe(34);
  });

  it("is loaded only for a tile set table (tiles.set): the fixed sets never read the folder, and only atlas.ts asks for the new colors", () => {
    for (const u of [...Object.values(FLUFFY_URLS), ...Object.values(FEVER_URLS)]) expect(u).not.toContain("/colors/");
    for (const f of ["atlas.ts", "tiles-fever.ts", "tiles-fluffy.ts", "index.ts"]) expect(readFileSync(join(here, "..", "src", f), "utf8"), f).not.toContain("tiles/colors");
    // tileFace は表（index.json）を読み、絵のファイルは colorUrl だけが指す（R-5）。絵を読むのは atlas.ts の loadTileSet で、
    // 牌の設定の卓（useTableRules が tileSetOf の行から渡す色の牌）の分だけ。名前（tileLabelOf の colors: true）は絵を読まないので、どこで使ってもよい
    const faces = readFileSync(join(here, "..", "src", "tile-faces.ts"), "utf8");
    expect(faces.match(/tiles\/colors\/[^"'\s)]*/g)).toEqual(["tiles/colors/index.json", "tiles/colors/index.json", "tiles/colors/${file}.svg`,"]);
    for (const f of readdirSync(join(here, "..", "src")).filter((n) => n !== "atlas.ts")) expect(readFileSync(join(here, "..", "src", f), "utf8"), f).not.toMatch(/tileFace\([^)]*colors:\s*true/);
    // 色の牌を渡さなければ、一枚絵の並びは今までと同じ（今の牌譜・今のプリセット）
    expect(atlasTiles(false, [])).toEqual(atlasTiles(false));
    expect(atlasTiles(true, [])).toEqual(atlasTiles(true));
  });
});
