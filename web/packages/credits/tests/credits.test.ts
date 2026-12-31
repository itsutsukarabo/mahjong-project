// 素材の出どころ（STREAM_UI §3.12。2026-12-11 オーナー）：画面の表記（src/index.ts）と docs の素材の一覧（docs/spec/ASSETS.md）が
// そろっていること、録音のフォルダに使用許諾と出典の文書があること
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ALL_CREDITS, CREDITS, PIECE_CREDITS, activeCredits, creditText } from "../src/index";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..", "..", "..");
const doc = readFileSync(join(repo, "docs", "spec", "ASSETS.md"), "utf8");

describe("credits", () => {
  it("every credit on the screen is in the asset list in docs, with the same name, author, licence, URL and credit line", () => {
    for (const c of ALL_CREDITS) {
      const at = doc.indexOf(`### ${c.id}`);
      expect(at, c.id).toBeGreaterThan(0);
      const sec = doc.slice(at, doc.indexOf("\n### ", at + 1) === -1 ? undefined : doc.indexOf("\n### ", at + 1));
      for (const x of [c.use, c.name, c.author, c.license, c.url, creditText(c)]) expect(sec, `${c.id}: ${x}`).toContain(x);
      expect(sec, c.id).toMatch(/取得日：\d{4}-\d{2}-\d{2}/);
    }
    // docs の一覧の素材は全部画面にも出す
    const ids = [...doc.matchAll(/^### (\S+)/gm)].map((m) => m[1]);
    expect(ids.sort()).toEqual(ALL_CREDITS.map((c) => c.id).sort());
  });

  it("a credit shown in parts keeps every name, author and licence, and its lines are in docs", () => {
    const split = ALL_CREDITS.filter((c) => c.parts);
    expect(split.map((c) => c.id)).toEqual(["tiles-fever"]);
    for (const c of split) {
      const all = c.parts!.map(creditText).join("\n");
      for (const x of [...c.author.split("・"), ...c.license.split("・"), "riichi-mahjong-tiles に手を加えたもの", "Noto Serif JP"]) expect(all).toContain(x);
      for (const p of c.parts!) expect(doc).toContain(creditText(p));
    }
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
    // フィーバーの牌の絵：両方の使用許諾（FluffyStuff の CC0・Noto Serif JP の OFL）の全文と、手の加え方の表
    const fever = join(repo, "web", "packages", "render-2d", "assets", "tiles", "fever");
    const lic = readFileSync(join(fever, "LICENSE.md"), "utf8");
    expect(lic).toContain("This work is in the public domain");
    expect(lic).toContain("SIL OPEN FONT LICENSE Version 1.1");
    expect(existsSync(join(fever, "SOURCE.md"))).toBe(true);
    // BGM の曲：版と IMSLP の頁の表があり、曲ごとに IMSLP の番号と頁が書いてある。音のファイルは置かない
    const pieces = join(pub, "bgm", "pieces");
    expect(readdirSync(pieces)).toEqual(["SOURCES.md"]);
    const ps = readFileSync(join(pieces, "SOURCES.md"), "utf8");
    for (const [k, c] of Object.entries(PIECE_CREDITS)) {
      expect(ps, k).toContain(`\`${k}\``);
      expect(ps, k).toContain(c.url);
      expect(ps, k).toMatch(/#\d+/);
    }
  });

  it("only the materials in use are credited (the BGM and SE recordings only when they are played)", () => {
    const ids = (o: Parameters<typeof activeCredits>[0]) => activeCredits(o).map((c) => c.id);
    expect(ids({ bgm: "sampled", se: "sampled" })).toEqual(["tiles-fluffy", "bgm-vcsl", "se-vcsl", "font-noto-sans-jp"]);
    expect(ids({ bgm: "synth", se: "synth" })).toEqual(["tiles-fluffy", "font-noto-sans-jp"]);
    expect(ids({ bgm: "off", se: "sampled" })).toEqual(["tiles-fluffy", "se-vcsl", "font-noto-sans-jp"]);
    // フィーバーの牌の絵は、フィーバーの牌を描く画面だけ（天鳳三麻・雀魂三麻の画面の表記は変わらない）
    expect(ids({ bgm: "synth", se: "synth", fever: false })).toEqual(["tiles-fluffy", "font-noto-sans-jp"]);
    expect(ids({ bgm: "synth", se: "synth", fever: true })).toEqual(["tiles-fluffy", "tiles-fever", "font-noto-sans-jp"]);
    expect(CREDITS.map((c) => c.id)).not.toContain("tiles-fever");
    // BGM の曲（オーナー 2027-01-01）：曲を鳴らしているときだけ（auto・BGM を消しているときは出さない）。文は決まった形
    expect(ids({ bgm: "sampled", se: "sampled", piece: "auto" })).toEqual(["tiles-fluffy", "bgm-vcsl", "se-vcsl", "font-noto-sans-jp"]);
    expect(ids({ bgm: "sampled", se: "sampled", piece: null })).toEqual(["tiles-fluffy", "bgm-vcsl", "se-vcsl", "font-noto-sans-jp"]);
    expect(ids({ bgm: "sampled", se: "sampled", piece: "bach-846" })).toEqual(["tiles-fluffy", "bgm-piece-bach-846", "bgm-vcsl", "se-vcsl", "font-noto-sans-jp"]);
    expect(ids({ bgm: "synth", se: "synth", piece: "bach-846" })).toEqual(["tiles-fluffy", "bgm-piece-bach-846", "font-noto-sans-jp"]);
    expect(ids({ bgm: "off", se: "sampled", piece: "bach-846" })).toEqual(["tiles-fluffy", "se-vcsl", "font-noto-sans-jp"]);
    for (const c of Object.values(PIECE_CREDITS)) expect(creditText(c)).toMatch(/^BGM の曲：\S.* \S.*（作曲はパブリックドメイン、打ち込みは自前）$/);
    expect(Object.keys(PIECE_CREDITS).sort()).toEqual(["bach-846", "chopin-28-4", "schumann-traumerei"]);
    expect(ids({ bgm: "sampled", se: "sampled", piece: "schumann-traumerei" })).toEqual(["tiles-fluffy", "bgm-piece-schumann-traumerei", "bgm-vcsl", "se-vcsl", "font-noto-sans-jp"]);
    expect(ids({ bgm: "sampled", se: "off", piece: "chopin-28-4" })).toEqual(["tiles-fluffy", "bgm-piece-chopin-28-4", "bgm-vcsl", "font-noto-sans-jp"]);
    expect(creditText(PIECE_CREDITS["bach-846"]!)).toBe("BGM の曲：J. S. Bach 平均律クラヴィーア曲集 第1巻 前奏曲 第1番 ハ長調 BWV 846（作曲はパブリックドメイン、打ち込みは自前）");
  });
});
