// 前もって用意した赤・銀・金・虹の牌の絵（オーナー 2026-12-27、web/packages/render-2d/assets/tiles/colors/SOURCE.md）の、ブラウザが要る確かめ。
// ・作り方が決まっている：スクリプトを 2 回、別のフォルダに回すと、どちらも repo の 126 枚と index.json にバイトまで同じ。回しても fluffy・fever の絵は 1 バイトも変わらない
// ・色の部分だけが置き換わる：元の絵と色の絵を同じ大きさに描いて画素で比べる。形（透明さ）と地の白は元と同じ、色の部分は全部その色になる
// ・色を替える関数（render-2d/scripts/tile-colors/recolor.mjs）を、小さな作った絵（色が何色も入る牌・use の写しがある牌・色の部分がない牌）にかけて、同じ比べ方で確かめる。設定にない色では止まる
// 画面のサーバーは使わない（setContent で絵だけを描く）。pc の project だけで回す。名前の一覧などブラウザの要らない確かめは render-2d/tests/tile-colors.test.ts・tile-recolor.test.ts
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));
const r2d = join(here, "..", "..", "..", "packages", "render-2d");
const tiles = join(r2d, "assets", "tiles");
const colors = join(tiles, "colors");
const script = join(r2d, "scripts", "gen-color-tiles.mjs");
type Job = { name: string; color: string; frame: boolean; orig: string; made: string };
type Measured = { name: string; frame: boolean; px: number; shape: number; white: number; whiteBad: number; solid: number; solidOk: number; added: number; addedOk: number; hues: number };
/**
 * 元の絵と色の絵を同じ大きさ（150 × 200）に描いて画素で比べる（ページの中で動く）。
 * 枠を足す牌（frame）は、元が透明で、足した形の所だけが塗られ、塗った所はその色か。ほかは、ふちでない画素で形（透明さ）と地の白が元と同じで、色の部分が全部その色か
 */
async function measureTiles(jobs: Job[]): Promise<Measured[]> {
  const W = 150;
  const H = 200;
  const draw = async (svg: string) => {
    const img = new Image();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0, W, H);
    return g.getImageData(0, 0, W, H).data;
  };
  const hsv = (r: number, g: number, b: number) => {
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const d = mx - mn;
    let h = 0;
    if (d > 0) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: (h * 60 + 360) % 360, s: mx === 0 ? 0 : d / mx, v: mx };
  };
  // 色ごとの「その色になった」の見方（塗った色の値は SOURCE.md）
  const isColor: Record<string, (r: number, g: number, b: number) => boolean> = {
    red: (r, g, b) => Math.hypot(r - 215, g - 30, b - 30) < 45,
    // 銀：青みのある灰（オーナー 2027-01-02、Q-配信-10 の案 1。#2c4160〜#6a86ad：彩度 0.39〜0.54・色相 214〜216）。前の灰（彩度 0.16〜0.25）はここで外れる
    silver: (r, g, b) => hsv(r, g, b).s >= 0.3 && hsv(r, g, b).s <= 0.6 && hsv(r, g, b).h >= 200 && hsv(r, g, b).h <= 230 && Math.max(r, g, b) <= 180,
    gold: (r, g, b) => hsv(r, g, b).h >= 32 && hsv(r, g, b).h <= 48 && hsv(r, g, b).s > 0.7,
    rainbow: (r, g, b) => hsv(r, g, b).s > 0.5,
  };
  const out = [];
  for (const j of jobs) {
    const a = await draw(j.orig);
    const b = await draw(j.made);
    // 画素の種類（元の絵）：0 透明・1 地の白・2 色の部分（色の部分の元の色にほぼ同じ）・3 そのほか（ふちのにじみなど）
    const BODY = [[0, 0, 0], [0, 0, 55], [0, 73, 0], [185, 60, 60], [25, 50, 140], [20, 40, 150]];
    const kindOf = (i: number) => {
      const [r, g, bb, al] = [a[i]!, a[i + 1]!, a[i + 2]!, a[i + 3]!];
      if (al === 0) return 0;
      if (al < 255) return 3;
      // 地の白は真っ白の画素だけ（250〜254 のほぼ白は、ごく細い色の線のにじみのことがある：1 索）
      if (r === 255 && g === 255 && bb === 255) return 1;
      return BODY.some(([x, y, z]) => Math.hypot(r - x!, g - y!, bb - z!) < 12) ? 2 : 3;
    };
    const kinds = new Uint8Array(W * H);
    for (let p = 0; p < W * H; p++) kinds[p] = kindOf(p * 4);
    // ふちでない：上下左右の 4 つも同じ種類
    const inner = (p: number) => {
      const k = kinds[p]!;
      const x = p % W;
      const y = (p - x) / W;
      return x > 0 && y > 0 && x < W - 1 && y < H - 1 && kinds[p - 1] === k && kinds[p + 1] === k && kinds[p - W] === k && kinds[p + W] === k;
    };
    let shape = 0;
    let white = 0;
    let whiteBad = 0;
    let solid = 0;
    let solidOk = 0;
    let added = 0;
    let addedOk = 0;
    const hues = new Set<number>();
    for (let p = 0; p < W * H; p++) {
      const i = p * 4;
      const [r1, g1, b1, a1] = [b[i]!, b[i + 1]!, b[i + 2]!, b[i + 3]!];
      if (j.frame) {
        // 元の白は何もない。足した形の所だけが塗られ、塗った所はその色
        if (a[i + 3] !== 0) shape++;
        if (a1 >= 250) {
          added++;
          if (isColor[j.color]!(r1, g1, b1)) addedOk++;
          if (j.color === "rainbow") hues.add(Math.floor(hsv(r1, g1, b1).h / 60));
        }
        continue;
      }
      const k = kinds[p]!;
      if (k === 3 || !inner(p)) continue;
      // 形：透明な所は透明のまま、塗られた所は塗られたまま
      if (Math.abs(a[i + 3]! - a1) > 2) shape++;
      if (k === 1) {
        white++;
        if (Math.max(Math.abs(a[i]! - r1), Math.abs(a[i + 1]! - g1), Math.abs(a[i + 2]! - b1)) > 2) whiteBad++;
      } else if (k === 2) {
        solid++;
        if (isColor[j.color]!(r1, g1, b1)) solidOk++;
        if (j.color === "rainbow") hues.add(Math.floor(hsv(r1, g1, b1).h / 60));
      }
    }
    out.push({ name: j.name, frame: j.frame, px: W * H, shape, white, whiteBad, solid, solidOk, added, addedOk, hues: hues.size });
  }
  return out;
}

/** 1 つの比べの結果が決まりを外れていたら、その中身（外れていなければ null） */
const judge = (x: Measured): string | null => {
  if (x.frame) return x.shape !== 0 || x.added < x.px * 0.05 || x.addedOk < x.added * 0.97 || (x.name.includes("Rainbow") && x.hues < 4) ? JSON.stringify(x) : null;
  return x.shape !== 0 || x.whiteBad !== 0 || x.solid < 300 || x.solidOk !== x.solid || (x.name.includes("Rainbow") && x.hues < 4) ? JSON.stringify(x) : null;
};
const hashes = (dir: string) => Object.fromEntries(readdirSync(dir).sort().map((f) => [f, createHash("sha256").update(readFileSync(join(dir, f))).digest("hex")]));

test.describe("coloured tiles prepared ahead", () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== "pc", "絵だけを描くので、大きさの違う project では回さない");
  });

  test("the script makes the same bytes twice, equal to the committed files, and leaves the fluffy and fever tiles alone", () => {
    test.setTimeout(240_000);
    const before = { fluffy: hashes(join(tiles, "fluffy")), fever: hashes(join(tiles, "fever")) };
    const runs = [0, 1].map(() => {
      const d = mkdtempSync(join(tmpdir(), "mj-tile-colors-"));
      execFileSync(process.execPath, [script, d], { stdio: ["ignore", "pipe", "pipe"] });
      return d;
    });
    try {
      const committed = Object.fromEntries(Object.entries(hashes(colors)).filter(([f]) => !f.endsWith(".md"))); // SOURCE.md・LICENSE.md・README.md は手で書いたもの
      for (const d of runs) expect(hashes(d)).toEqual(committed);
      expect(Object.keys(committed)).toHaveLength(127); // 126 枚と index.json
      expect({ fluffy: hashes(join(tiles, "fluffy")), fever: hashes(join(tiles, "fever")) }).toEqual(before);
    } finally {
      for (const d of runs) rmSync(d, { recursive: true, force: true });
    }
  });

  test("only the coloured parts change: the shape and the white ground stay as in the FluffyStuff picture", async ({ page }) => {
    test.setTimeout(240_000);
    const index = JSON.parse(readFileSync(join(colors, "index.json"), "utf8")) as { tiles: Record<string, Record<string, string>> };
    const jobs = Object.entries(index.tiles).flatMap(([kind, cs]) =>
      Object.entries(cs)
        .filter(([, p]) => p.startsWith("colors/"))
        .map(([color, p]) => ({ name: p.slice(7), kind, color, orig: readFileSync(join(tiles, "fluffy", `${kind}.svg`), "utf8"), made: readFileSync(join(tiles, p), "utf8") })),
    );
    expect(jobs).toHaveLength(126);
    await page.setContent("<!doctype html><body></body>");
    const got = await page.evaluate(measureTiles, jobs.map((j) => ({ ...j, frame: j.kind === "Haku" })));
    // 白（枠を足す牌）：元は透明、足した形の所だけ塗る（形の画素が絵の 5% 以上）。ほか：ふちでない画素で、形と地の白は元と同じ（1 画素も違わない）、色の部分は全部その色。ふち（にじみ）は比べない
    expect(got.map(judge).filter((x) => x)).toEqual([]);
  });

  test("the recolour function on small made pictures: only the colour parts change, use copies are painted, the white gets the frame, and an unknown colour stops it", async ({ page }) => {
    const sets = JSON.parse(readFileSync(join(r2d, "scripts", "tile-colors", "sets.json"), "utf8")) as Record<string, { body: string[]; keep: string[] }>;
    const set = { body: sets.fluffy!.body, keep: sets.fluffy!.keep };
    // render-2d/tests/tile-recolor.test.ts と同じ作った絵
    const svg = (inner: string, defs = "") => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 300 400"><defs>${defs}</defs>${inner}</svg>`;
    const pics = {
      // 色が何色も入る牌（紺の丸・赤の四角・緑の線、紺の丸の上に地の白の小さな丸）
      multi: svg(`<circle id="a" cx="150" cy="120" r="70" style="fill:#000037;stroke:none"/><rect x="60" y="230" width="80" height="120" style="fill:#b93c3c"/><path d="M180,240 L250,350" style="fill:none;stroke:#004900;stroke-width:16"/><circle cx="150" cy="120" r="20" style="fill:#ffffff"/>`, `<linearGradient id="t"><stop offset="0" style="stop-color:#822600"/></linearGradient>`),
      // use の写しがある牌（丸 1 つと、その写し 2 つ）
      use: svg(`<circle id="dot" cx="80" cy="100" r="40" style="fill:#000037"/><use xlink:href="#dot" x="140" y="0"/><use xlink:href="#dot" x="70" y="200"/>`),
      // 色の部分がない牌（白）
      none: svg(""),
    };
    await page.setContent("<!doctype html><body></body>");
    const src = readFileSync(join(r2d, "scripts", "tile-colors", "recolor.mjs"), "utf8");
    const made = await page.evaluate(
      async ({ src, pics, set }) => {
        const mj = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
        const out: Record<string, string> = {};
        const stops: Record<string, string> = {};
        for (const [k, t] of Object.entries(pics))
          for (const c of mj.COLORS as string[]) out[`${k}-${c}`] = mj.recolorSvg(t, set, c, { frame: k === "none" });
        // 設定にない色・扱えない書き方は、黙って残さずに止まる（どの色でも）
        for (const c of mj.COLORS as string[])
          for (const [k, t] of Object.entries({ extra: pics.multi.replace("fill:#b93c3c", "fill:#123456"), attr: pics.multi.replace('style="fill:#b93c3c"', 'fill="red"') })) {
            try {
              mj.recolorSvg(t, set, c);
              stops[`${k}-${c}`] = "止まらなかった";
            } catch (e) {
              stops[`${k}-${c}`] = String((e as Error).message);
            }
          }
        return { out, stops };
      },
      { src, pics, set },
    );
    for (const [k, m] of Object.entries(made.stops)) expect(m, k).toContain(k.startsWith("extra") ? "#123456" : "扱えない書き方");
    const jobs = Object.entries(made.out).map(([name, m]) => {
      const [k, c] = name.split("-") as [keyof typeof pics, string];
      return { name, color: c.toLowerCase(), frame: k === "none", orig: pics[k], made: m };
    });
    const got = await page.evaluate(measureTiles, jobs);
    expect(got).toHaveLength(12);
    expect(got.map(judge).filter((x) => x)).toEqual([]);
    // 写しの所も塗られる（型の中の use が、色を消した本体を指していない）：写しの丸の真ん中と、元の丸の真ん中が同じ色の部分の数え
    const px = await page.evaluate(
      async ({ out }) => {
        const at = async (svg: string, pts: [number, number][]) => {
          const img = new Image();
          img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
          await img.decode();
          const c = document.createElement("canvas");
          c.width = 300;
          c.height = 400;
          const g = c.getContext("2d")!;
          g.drawImage(img, 0, 0, 300, 400);
          return pts.map(([x, y]) => [...g.getImageData(x, y, 1, 1).data]);
        };
        const r: Record<string, number[][]> = {};
        for (const [n, svg] of Object.entries(out)) {
          // use：元の丸 (80,100)・写し (220,100)・(150,300)。白：外の輪 (45,200)・間 (59,200)・内の輪 (70,200)・真ん中 (150,200)
          r[n] = await at(svg, n.startsWith("use") ? [[80, 100], [220, 100], [150, 300]] : n.startsWith("none") ? [[45, 200], [59, 200], [70, 200], [150, 200]] : []);
        }
        return r;
      },
      { out: made.out },
    );
    for (const [n, ps] of Object.entries(px)) {
      if (n.startsWith("use")) {
        for (const p of ps) expect(p[3], `${n} ${p}`).toBe(255);
        if (n === "use-Red") for (const p of ps) expect(p.slice(0, 3), n).toEqual([215, 30, 30]);
      } else if (n.startsWith("none")) expect(ps.map((p) => p[3]), n).toEqual([255, 0, 255, 0]);
    }
  });
});
