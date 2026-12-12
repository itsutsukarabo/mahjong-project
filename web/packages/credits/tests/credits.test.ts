// 素材の出どころ（STREAM_UI §3.12。2026-12-11 オーナー）：画面の表記（src/index.ts）と docs の素材の一覧（docs/spec/ASSETS.md）が
// そろっていること、録音のフォルダに使用許諾と出典の文書があること
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CREDITS, activeCredits, creditText } from "../src/index";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..", "..", "..");
const doc = readFileSync(join(repo, "docs", "spec", "ASSETS.md"), "utf8");

describe("credits", () => {
  it("every credit on the screen is in the asset list in docs, with the same name, author, licence, URL and credit line", () => {
    for (const c of CREDITS) {
      const at = doc.indexOf(`### ${c.id}`);
      expect(at, c.id).toBeGreaterThan(0);
      const sec = doc.slice(at, doc.indexOf("\n### ", at + 1) === -1 ? undefined : doc.indexOf("\n### ", at + 1));
      for (const x of [c.use, c.name, c.author, c.license, c.url, creditText(c)]) expect(sec, `${c.id}: ${x}`).toContain(x);
      expect(sec, c.id).toMatch(/取得日：\d{4}-\d{2}-\d{2}/);
    }
    // docs の一覧の素材は全部画面にも出す
    const ids = [...doc.matchAll(/^### (\S+)/gm)].map((m) => m[1]);
    expect(ids.sort()).toEqual(CREDITS.map((c) => c.id).sort());
  });

  it("each folder of recordings holds its licence and source list", () => {
    const pub = join(here, "..", "..", "audio", "sounds");
    for (const d of ["bgm/vcsl", "se/vcsl"]) {
      const files = readdirSync(join(pub, d));
      expect(files, d).toContain("LICENSE.txt");
      expect(files, d).toContain("SOURCES.md");
      expect(readFileSync(join(pub, d, "LICENSE.txt"), "utf8"), d).toContain("CC0 1.0 Universal");
      // SOURCES.md に全部の録音が書いてある
      const src = readFileSync(join(pub, d, "SOURCES.md"), "utf8");
      for (const f of files.filter((x) => x.endsWith(".ogg"))) {
        const stem = f.replace(/\.ogg$/, "");
        const named = src.includes(f) || src.includes(`\`${stem.split("_")[0]}_<音>.ogg\``);
        expect(named, `${d}/${f}`).toBe(true);
      }
    }
    expect(existsSync(join(repo, "web", "packages", "render-2d", "assets", "tiles", "fluffy", "LICENSE.md"))).toBe(true);
  });

  it("only the materials in use are credited (the BGM and SE recordings only when they are played)", () => {
    const ids = (o: Parameters<typeof activeCredits>[0]) => activeCredits(o).map((c) => c.id);
    expect(ids({ bgm: "sampled", se: "sampled" })).toEqual(["tiles-fluffy", "bgm-vcsl", "se-vcsl", "font-noto-sans-jp"]);
    expect(ids({ bgm: "synth", se: "synth" })).toEqual(["tiles-fluffy", "font-noto-sans-jp"]);
    expect(ids({ bgm: "off", se: "sampled" })).toEqual(["tiles-fluffy", "se-vcsl", "font-noto-sans-jp"]);
  });
});
