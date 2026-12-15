// フィーバーの牌の絵（GAME_UI §10.1.7、オーナーの決定 2026-12-15：全部 案 A）を、FluffyStuff の riichi-mahjong-tiles（CC0）の SVG に
// 手を加えて作り、assets/tiles/fever/ に書く。何をどう変えたかは assets/tiles/fever/SOURCE.md・docs/spec/ASSETS.md の tiles-fever。
//   赤 7（7mr・7pr・7sr）：FluffyStuff の赤 5 と同じ色の置き換え（色の部分 #000000・#000037・#004900・#b93c3c → #d71e1e。defs の中は変えない）
//   虹 7（7mR・7pR・7sR）：色の部分を型（mask）にして、牌全体を虹の流れ（左上 → 右下）で塗る
//   白ポッチ（Pp）：白（Haku）の真ん中に金の小さな丸
//   フィ萬・バ萬：7 萬（Man7）の数字（黒い形）を「フィ」「バ」の字の形に替える（Noto Serif JP Bold、SIL OFL 1.1。字の形はパスにして SVG に入れる）
// 実行（ブラウザで形の外枠を測るので Playwright の Chromium を使う。牌譜再生のパッケージの @playwright/test）：
//   node web/packages/render-2d/scripts/gen-fever-tiles.mjs <NotoSerifJP-Bold.otf のパス>
//   フォントの入手：https://github.com/notofonts/noto-cjk/raw/main/Serif/SubsetOTF/JP/NotoSerifJP-Bold.otf（gen-glyphs.mjs と同じ）
// 書くのは SVG の 9 枚だけ（SOURCE.md・LICENSE.md は手で書いたもの）。ファイルの名前は src/tiles-fever.ts の FEVER_URLS と同じ
// （牌の表記 → ファイルの名前の表は src/tile-faces.ts の tileFace の 1 か所）。第 2 引数で書く先を変えられる（試すとき）
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import opentype from "opentype.js";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, "..");
const fluffy = join(pkg, "assets", "tiles", "fluffy");
const out = process.argv[3] ?? join(pkg, "assets", "tiles", "fever");
mkdirSync(out, { recursive: true });
const font = opentype.loadSync(process.argv[2]);
const glyph = (s) => {
  const p = font.getPath(s, 0, 100, 100);
  const b = p.getBoundingBox();
  return { d: p.toPathData(1), box: [b.x1, b.y1, b.x2, b.y2] };
};
const G = { フィ: glyph("フィ"), バ: glyph("バ") };
const read = (n) => readFileSync(join(fluffy, `${n}.svg`), "utf8");
const SRC = { Man7: read("Man7"), Pin7: read("Pin7"), Sou7: read("Sou7"), Haku: read("Haku") };

/** 作る絵：ファイルの名前 → [元の絵, 手の加え方] */
const JOBS = {
  "Man7-Red": ["Man7", "red"],
  "Pin7-Red": ["Pin7", "red"],
  "Sou7-Red": ["Sou7", "red"],
  "Man7-Rainbow": ["Man7", "rainbow"],
  "Pin7-Rainbow": ["Pin7", "rainbow"],
  "Sou7-Rainbow": ["Sou7", "rainbow"],
  "Haku-Pocchi": ["Haku", "pocchi"],
  "Man-Fi": ["Man7", "fi"],
  "Man-Ba": ["Man7", "ba"],
};

const require = createRequire(join(pkg, "..", "..", "apps", "replay", "package.json"));
const { chromium } = require("@playwright/test");
const b = await chromium.launch();
const p = await b.newPage();
await p.setContent("<!doctype html><body></body>");
const results = await p.evaluate(
  ({ SRC, JOBS, G }) => {
    const NS = "http://www.w3.org/2000/svg";
    const RED = "#d71e1e";
    const BODY = ["#000000", "#000037", "#004900", "#b93c3c"];
    const RAINBOW = ["#e0262b", "#f28a17", "#e6c11c", "#2f9e44", "#1c7ed6", "#7048e8"];
    const POCCHI = "#c9a227";
    const parse = (t) => {
      // SVG として読む（名前空間〔inkscape など〕を落とさない。画像として読める XML のまま書き戻す）
      const s = document.importNode(new DOMParser().parseFromString(t, "image/svg+xml").documentElement, true);
      document.body.append(s);
      return s;
    };
    const body = (s) => [...s.querySelectorAll("*")].filter((e) => !e.closest("defs") && e.getAttribute("style"));
    const recolor = (els, map) => {
      for (const e of els) e.setAttribute("style", e.getAttribute("style").replace(/(fill|stroke):(#[0-9a-f]{6})/gi, (m, k, c) => (map(c.toLowerCase()) ? `${k}:${map(c.toLowerCase())}` : m)));
    };
    const defsOf = (s) => s.querySelector("defs") ?? s.insertBefore(document.createElementNS(NS, "defs"), s.firstChild);
    const vbOf = (s) => s.viewBox.baseVal;
    const ops = {
      red(s) {
        recolor(body(s), (c) => (BODY.includes(c) ? RED : null));
      },
      rainbow(s) {
        const vb = vbOf(s);
        const g = document.createElementNS(NS, "linearGradient");
        g.id = "mj-rainbow";
        g.setAttribute("gradientUnits", "userSpaceOnUse");
        for (const [k, v] of Object.entries({ x1: vb.x + vb.width * 0.1, y1: vb.y + vb.height * 0.08, x2: vb.x + vb.width * 0.9, y2: vb.y + vb.height * 0.92 })) g.setAttribute(k, String(Math.round(v * 100) / 100));
        RAINBOW.forEach((c, i) => {
          const st = document.createElementNS(NS, "stop");
          st.setAttribute("offset", String(Math.round((0.12 + (i * 0.76) / (RAINBOW.length - 1)) * 1000) / 1000));
          st.setAttribute("stop-color", c);
          g.append(st);
        });
        const mask = document.createElementNS(NS, "mask");
        mask.id = "mj-rainbow-mask";
        mask.setAttribute("maskUnits", "userSpaceOnUse");
        for (const [k, v] of Object.entries({ x: vb.x, y: vb.y, width: vb.width, height: vb.height })) mask.setAttribute(k, String(v));
        const copy = document.createElementNS(NS, "g");
        for (const c of [...s.children].filter((c) => c.tagName !== "defs")) copy.append(c.cloneNode(true));
        // 型：色の部分は白（見せる）、白い部分は黒（見せない）
        for (const e of copy.querySelectorAll("*")) {
          const st = e.getAttribute("style");
          if (st) e.setAttribute("style", st.replace(/(fill|stroke):(#[0-9a-f]{6})/gi, (m, k, c) => `${k}:${BODY.includes(c.toLowerCase()) ? "#ffffff" : c.toLowerCase() === "#ffffff" ? "#000000" : c}`));
          if (e.id) e.removeAttribute("id");
        }
        mask.append(copy);
        defsOf(s).append(g, mask);
        recolor(body(s), (c) => (BODY.includes(c) ? "none" : null));
        const r = document.createElementNS(NS, "rect");
        for (const [k, v] of Object.entries({ x: vb.x, y: vb.y, width: vb.width, height: vb.height })) r.setAttribute(k, String(v));
        r.setAttribute("fill", "url(#mj-rainbow)");
        r.setAttribute("mask", "url(#mj-rainbow-mask)");
        s.append(r);
      },
      pocchi(s) {
        const vb = vbOf(s);
        const c = document.createElementNS(NS, "circle");
        c.setAttribute("cx", String(vb.x + vb.width / 2));
        c.setAttribute("cy", String(vb.y + vb.height / 2));
        c.setAttribute("r", String(Math.round(vb.width * 0.085 * 100) / 100));
        c.setAttribute("fill", POCCHI);
        s.append(c);
      },
      text(s, t) {
        const nums = body(s).filter((e) => e.tagName === "path" && /fill:#000000/.test(e.getAttribute("style")));
        const inv = s.getScreenCTM().inverse();
        let x1 = 1e9, y1 = 1e9, x2 = -1e9, y2 = -1e9;
        for (const n of nums) {
          const r = n.getBoundingClientRect();
          for (const [x, y] of [[r.left, r.top], [r.right, r.bottom]]) {
            const q = new DOMPoint(x, y).matrixTransform(inv);
            x1 = Math.min(x1, q.x); y1 = Math.min(y1, q.y); x2 = Math.max(x2, q.x); y2 = Math.max(y2, q.y);
          }
        }
        for (const n of nums) n.remove();
        const g = G[t];
        const [bx1, by1, bx2, by2] = g.box;
        const w = bx2 - bx1, h = by2 - by1;
        const k = Math.min(((x2 - x1) * 0.95) / w, ((y2 - y1) * 0.95) / h);
        const path = document.createElementNS(NS, "path");
        path.setAttribute("d", g.d);
        path.setAttribute("style", "fill:#000000");
        const r2 = (v) => Math.round(v * 1000) / 1000;
        path.setAttribute("transform", `translate(${r2((x1 + x2) / 2 - (bx1 + w / 2) * k)} ${r2((y1 + y2) / 2 - (by1 + h / 2) * k)}) scale(${r2(k)})`);
        s.append(path);
      },
    };
    const res = {};
    for (const [name, [src, op]] of Object.entries(JOBS)) {
      // 大きさは元の絵と同じ（width・height は元のまま）
      const s = parse(SRC[src]);
      if (op === "fi") ops.text(s, "フィ");
      else if (op === "ba") ops.text(s, "バ");
      else ops[op](s);
      res[name] = new XMLSerializer().serializeToString(s);
      s.remove();
    }
    return res;
  },
  { SRC, JOBS, G },
);
await b.close();
for (const [name, svg] of Object.entries(results)) {
  const head = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<!-- ${name}：FluffyStuff の riichi-mahjong-tiles（CC0 1.0）の ${JOBS[name][0]}.svg に手を加えたもの（scripts/gen-fever-tiles.mjs が作る。手で直さない）${JOBS[name][1] === "fi" || JOBS[name][1] === "ba" ? "。字の形は Noto Serif JP Bold（© 2017-2024 Adobe、SIL Open Font License 1.1。全文は ../../fonts/OFL-NotoSerifJP.txt）" : ""} -->\n`;
  writeFileSync(join(out, `${name}.svg`), `${head}${svg}\n`);
}
console.log(`assets/tiles/fever：${Object.keys(results).join("・")}`);
