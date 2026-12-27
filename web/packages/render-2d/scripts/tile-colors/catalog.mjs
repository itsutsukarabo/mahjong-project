// 色の絵の一覧の画像を 2 枚作る（オーナー 2026-12-27。手順は assets/tiles/colors/README.md）。
//   node web/packages/render-2d/scripts/tile-colors/catalog.mjs <書く先のフォルダ> [--set=fluffy] [--sets=設定のファイル] [--colors=色の絵のフォルダ]
//   tile-colors-full.png：原寸（絵の大きさ。表の地に画面と同じ形で重ねた）
//   tile-colors-small.png：配信の画面で一番小さく出る大きさ（draw.mjs の SMALL。一枚絵の 32 の段から縮める。卓の色の上）
// 行は牌の種類、列は 元の絵・赤・銀・金・虹。作らずに今のファイルを使う欄に「今のファイル」、作らない欄（中の赤）に「なし（例外）」。
// 書く先は repo の外（作業用のフォルダなど）にする。画像は repo に入れない。
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { COLORS, COLOR_JA, KIND_JA } from "./recolor.mjs";
import { DEFAULT_SETS, chromium, loadSet, pageWithRecolor, parseArgs, readIndexTiles } from "./lib.mjs";

const { opt, rest } = parseArgs(process.argv.slice(2));
if (!rest[0]) {
  console.error("使い方：node catalog.mjs <書く先のフォルダ> [--set=名前] [--sets=設定のファイル] [--colors=色の絵のフォルダ]");
  process.exit(2);
}
const set = loadSet(opt.set ?? "fluffy", opt.sets ?? DEFAULT_SETS);
const rows = readIndexTiles(set, opt.colors ?? set.outDir).map((r) => ({
  name: `${KIND_JA[r.kind]}${set.frame.includes(r.kind) ? "（二重の枠）" : ""}`,
  cells: [{ svg: r.orig, note: "元の絵" }, ...COLORS.map((c) => (r.cells[c].none ? { none: r.cells[c].skip ? "なし（例外）" : "なし" } : { svg: r.cells[c].svg, note: r.cells[c].reused ? "今のファイル" : "" }))],
}));
const front = readFileSync(join(set.rootDir, set.face), "utf8");
const out = rest[0];
mkdirSync(out, { recursive: true });
const TITLE = {
  full: `原寸（絵の組 ${set.name}。表の地に、画面と同じ形〔面の内側 6%・5%〕で重ねた）`,
  small: "配信の画面で一番小さく出る大きさ：河 28×38・他家の手牌 23×31（横向きを立てたもの）・判断カードの牌 13×17（どれも 1280×720）。一枚絵の 32 の段から縮めた（画面と同じ）",
};
const b = await chromium().launch({ args: ["--disable-gpu"] });
try {
  for (const mode of ["full", "small"]) {
    const p = await pageWithRecolor(b, { viewport: { width: 1200, height: 800 }, deviceScaleFactor: 1 });
    await p.evaluate(
      async ({ rows, front, mode, title, heads }) => {
        const full = mode === "full";
        const css = document.createElement("style");
        css.textContent = `body{margin:0;background:${full ? "#fff" : "#1d2b3a"};font:16px "Noto Sans JP","Yu Gothic",sans-serif;color:${full ? "#222" : "#e8eef5"}}
.wrap{display:flex;gap:24px;padding:16px;align-items:flex-start} table{border-collapse:collapse}
td,th{padding:${full ? "6px" : "3px 6px"};text-align:center;vertical-align:middle;border-bottom:1px solid ${full ? "#ddd" : "#34475c"}}
td.n{text-align:left;white-space:nowrap;font-weight:700} .note{font-size:${full ? 14 : 11}px;color:${full ? "#a05a00" : "#ffd27a"}}
.none{font-size:${full ? 18 : 12}px;color:#c33;font-weight:700} .sz{display:flex;gap:6px;align-items:flex-end;justify-content:center} h1{font-size:22px;margin:16px 16px 0}`;
        document.head.append(css);
        const h = document.createElement("h1");
        h.textContent = title;
        const w = document.createElement("div");
        w.className = "wrap";
        document.body.append(h, w);
        const fr = await window.draw.svgImage(front);
        const half = Math.ceil(rows.length / 2);
        for (const part of [rows.slice(0, half), rows.slice(half)]) {
          const t = document.createElement("table");
          t.innerHTML = `<tr><th></th>${heads.map((x) => `<th>${x}</th>`).join("")}</tr>`;
          for (const row of part) {
            const tr = document.createElement("tr");
            const n = document.createElement("td");
            n.className = "n";
            n.textContent = row.name;
            tr.append(n);
            for (const c of row.cells) {
              const td = document.createElement("td");
              if (c.none) td.innerHTML = `<div class="none">${c.none}</div>`;
              else {
                const sym = await window.draw.svgImage(c.svg);
                if (full) td.append(window.draw.tileCanvas(fr, sym, 300, 400));
                else {
                  const d = document.createElement("div");
                  d.className = "sz";
                  for (const [sw, sh] of window.draw.SMALL) d.append(window.draw.tileCanvas(fr, sym, sw, sh, window.draw.LEVEL));
                  td.append(d);
                }
                if (c.note) {
                  const s = document.createElement("div");
                  s.className = "note";
                  s.textContent = c.note;
                  td.append(s);
                }
              }
              tr.append(td);
            }
            t.append(tr);
          }
          w.append(t);
        }
      },
      { rows, front, mode, title: TITLE[mode], heads: ["元の絵", ...COLORS.map((c) => COLOR_JA[c])] },
    );
    const f = join(out, `tile-colors-${mode}.png`);
    await p.screenshot({ path: f, fullPage: true });
    const [sw, sh] = await p.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight]);
    console.log(`${f}（${sw}×${sh}）`);
    await p.close();
  }
} finally {
  await b.close();
}
