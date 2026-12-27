// 全部の種類の牌（34 種）の、赤・銀・金・虹の絵を前もって作る（オーナー 2026-12-27。今はどのルールでも使わない：tileFace・FEVER_NOTATION・一枚絵にはつながない）。
// 元は FluffyStuff の riichi-mahjong-tiles（CC0）の SVG（assets/tiles/fluffy/）だけ。手の加え方は assets/tiles/colors/SOURCE.md・docs/spec/ASSETS.md の tiles-colors。
//   赤：今の赤 5・赤 7 と同じ色の置き換え（色の部分 → #d71e1e。defs の中は変えない）
//   虹：今の虹 7 と同じ。色の部分を型（mask）にして、虹の流れ（左上 → 右下）の四角を重ねる
//   銀・金：虹と同じ型に、明るさの流れ（暗い・明るいを左上 → 右下にくり返す）の四角を重ねる（色の値は下の METAL）
//   白：色の部分がないので、枠などの形（HAKU_MARKS）を足し、その形を色の部分として同じように塗る
// 例外：中の赤は作らない（中はもともと赤。オーナーの決め）。今ある赤 5（fluffy の *5-Dora）・赤 7・虹 7（fever の *7-Red・*7-Rainbow）は作らずにそのまま使う
// （1 バイトも変えない。一覧 index.json はそのファイルを指す）。書くのは assets/tiles/colors/ の SVG と index.json だけ（SOURCE.md・LICENSE.md は手で書いたもの）
// 実行（ブラウザで SVG を読み書きするので、牌譜再生のパッケージの @playwright/test の Chromium を使う。gen-fever-tiles.mjs と同じ）：
//   node web/packages/render-2d/scripts/gen-color-tiles.mjs [書く先のフォルダ] [--haku=A|B|C|all]
//   書く先を省くと assets/tiles/colors。--haku=all は白の 3 つの案を全部 Haku-<色>-<案>.svg に書く（一覧で見比べるため。index.json は書かない）
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, "..");
const tiles = join(pkg, "assets", "tiles");
const fluffy = join(tiles, "fluffy");
const args = process.argv.slice(2);
const opt = Object.fromEntries(args.filter((a) => a.startsWith("--")).map((a) => a.slice(2).split("=")));
const out = args.find((a) => !a.startsWith("--")) ?? join(tiles, "colors");
/** 白の色づけの案（オーナーが決めるまでの仮は A） */
export const HAKU_DEFAULT = "A";
const hakuSet = opt.haku === "all" ? ["A", "B", "C"] : [opt.haku ?? HAKU_DEFAULT];
mkdirSync(out, { recursive: true });

/** 34 種の元の絵（萬・筒・索 1〜9、東南西北白發中）。並びは一覧の行の順 */
export const KINDS = [
  ...["Man", "Pin", "Sou"].flatMap((s) => [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${s}${n}`)),
  "Ton", "Nan", "Shaa", "Pei", "Haku", "Hatsu", "Chun",
];
export const COLORS = ["Red", "Silver", "Gold", "Rainbow"];
/** 作らずに今のファイルを使うもの（assets/tiles からの道） */
const REUSE = {
  "Man5-Red": "fluffy/Man5-Dora.svg", "Pin5-Red": "fluffy/Pin5-Dora.svg", "Sou5-Red": "fluffy/Sou5-Dora.svg",
  "Man7-Red": "fever/Man7-Red.svg", "Pin7-Red": "fever/Pin7-Red.svg", "Sou7-Red": "fever/Sou7-Red.svg",
  "Man7-Rainbow": "fever/Man7-Rainbow.svg", "Pin7-Rainbow": "fever/Pin7-Rainbow.svg", "Sou7-Rainbow": "fever/Sou7-Rainbow.svg",
};
const SKIP = new Set(["Chun-Red"]);

const jobs = [];
for (const k of KINDS)
  for (const c of COLORS) {
    const name = `${k}-${c}`;
    if (SKIP.has(name) || REUSE[name]) continue;
    if (k === "Haku") for (const v of hakuSet) jobs.push([hakuSet.length > 1 ? `${name}-${v}` : name, k, c, v]);
    else jobs.push([name, k, c, null]);
  }
const SRC = Object.fromEntries(KINDS.map((k) => [k, readFileSync(join(fluffy, `${k}.svg`), "utf8")]));

const require = createRequire(join(pkg, "..", "..", "apps", "replay", "package.json"));
const { chromium } = require("@playwright/test");
const b = await chromium.launch();
const p = await b.newPage();
await p.setContent("<!doctype html><body></body>");
const results = await p.evaluate(
  ({ SRC, jobs }) => {
    const NS = "http://www.w3.org/2000/svg";
    const XL = "http://www.w3.org/1999/xlink";
    const RED = "#d71e1e";
    // 色の部分：赤 7・虹 7 の 4 色に、風牌の字の紺 2 色を足したもの（ほかに絵の本体にあるのは地の白 #ffffff だけ）
    const BODY = ["#000000", "#000037", "#004900", "#b93c3c", "#19328c", "#142896"];
    const RAINBOW = ["#e0262b", "#f28a17", "#e6c11c", "#2f9e44", "#1c7ed6", "#7048e8"].map((c, i, a) => [Math.round((0.12 + (i * 0.76) / (a.length - 1)) * 1000) / 1000, c]);
    // 金属の明るさの流れ（左上 → 右下に 暗 → 明 → 暗 → 明 → 暗）。一番明るい所でも表の地（#f5f0eb）との明るさの比が 3 以上（銀 3.54・金 3.01。小さい牌で細い線が地に溶けないように）
    const METAL = {
      Silver: [[0, "#363d48"], [0.24, "#5e6875"], [0.42, "#76808d"], [0.58, "#444c58"], [0.78, "#6a7481"], [1, "#363d48"]],
      Gold: [[0, "#5a3e05"], [0.24, "#946b08"], [0.42, "#b0841a"], [0.58, "#704f06"], [0.78, "#a37810"], [1, "#5a3e05"]],
    };
    // 白の案：絵の座標（幅 300 × 高さ 400）の中に足す形（偶奇の塗りで穴をあけたパス）
    const rr = (x, y, w, h, r) => `M${x + r},${y}H${x + w - r}A${r},${r} 0 0 1 ${x + w},${y + r}V${y + h - r}A${r},${r} 0 0 1 ${x + w - r},${y + h}H${x + r}A${r},${r} 0 0 1 ${x},${y + h - r}V${y + r}A${r},${r} 0 0 1 ${x + r},${y}Z`;
    const corner = (x, y, sx, sy, L, t) => `M${x},${y}h${sx * L}v${sy * t}h${-sx * (L - t)}v${sy * (L - t)}h${-sx * t}Z`;
    const HAKU_MARKS = {
      // A：太い枠（角の丸い四角の輪）
      A: rr(42, 52, 216, 296, 26) + rr(60, 70, 180, 260, 12),
      // B：四隅のかぎ
      B: [corner(42, 52, 1, 1, 78, 18), corner(258, 52, -1, 1, 78, 18), corner(42, 348, 1, -1, 78, 18), corner(258, 348, -1, -1, 78, 18)].join(""),
      // C：二重の枠（外は太く、内は細く）
      C: rr(38, 48, 224, 304, 28) + rr(52, 62, 196, 276, 18) + rr(66, 76, 168, 248, 12) + rr(74, 84, 152, 232, 8),
    };
    const parse = (t) => {
      const s = document.importNode(new DOMParser().parseFromString(t, "image/svg+xml").documentElement, true);
      document.body.append(s);
      return s;
    };
    const body = (s) => [...s.querySelectorAll("*")].filter((e) => !e.closest("defs") && e.getAttribute("style"));
    const recolor = (els, map) => {
      for (const e of els) e.setAttribute("style", e.getAttribute("style").replace(/(fill|stroke):(#[0-9a-f]{6})/gi, (m, k, c) => (map(c.toLowerCase()) ? `${k}:${map(c.toLowerCase())}` : m)));
    };
    const defsOf = (s) => s.querySelector("defs") ?? s.insertBefore(document.createElementNS(NS, "defs"), s.firstChild);
    const r2 = (v) => String(Math.round(v * 100) / 100);
    const paint = (s, key, stops) => {
      const vb = s.viewBox.baseVal;
      const g = document.createElementNS(NS, "linearGradient");
      g.id = `mj-${key}`;
      g.setAttribute("gradientUnits", "userSpaceOnUse");
      for (const [k, v] of Object.entries({ x1: vb.x + vb.width * 0.1, y1: vb.y + vb.height * 0.08, x2: vb.x + vb.width * 0.9, y2: vb.y + vb.height * 0.92 })) g.setAttribute(k, r2(v));
      for (const [o, c] of stops) {
        const st = document.createElementNS(NS, "stop");
        st.setAttribute("offset", String(o));
        st.setAttribute("stop-color", c);
        g.append(st);
      }
      const mask = document.createElementNS(NS, "mask");
      mask.id = `mj-${key}-mask`;
      mask.setAttribute("maskUnits", "userSpaceOnUse");
      for (const [k, v] of Object.entries({ x: vb.x, y: vb.y, width: vb.width, height: vb.height })) mask.setAttribute(k, String(v));
      const copy = document.createElementNS(NS, "g");
      for (const c of [...s.children].filter((c) => c.tagName !== "defs")) copy.append(c.cloneNode(true));
      // 型：色の部分は白（見せる）、白い部分は黒（見せない）。写しの中の id は付け替え、写しの中の use は写しの中を指す
      // （元の id のままだと、use が色を消した本体のほうを指して型が欠ける：1 筒・2 筒・1 索）
      const ids = new Set();
      for (const e of copy.querySelectorAll("[id]")) {
        ids.add(e.id);
        e.id = `mjm-${e.id}`;
      }
      for (const e of copy.querySelectorAll("use")) {
        const h = e.getAttributeNS(XL, "href") ?? e.getAttribute("href");
        if (h?.startsWith("#") && ids.has(h.slice(1))) {
          if (e.hasAttributeNS(XL, "href")) e.setAttributeNS(XL, "xlink:href", `#mjm-${h.slice(1)}`);
          else e.setAttribute("href", `#mjm-${h.slice(1)}`);
        }
      }
      for (const e of copy.querySelectorAll("*")) {
        const st = e.getAttribute("style");
        if (st) e.setAttribute("style", st.replace(/(fill|stroke):(#[0-9a-f]{6})/gi, (m, k, c) => `${k}:${BODY.includes(c.toLowerCase()) ? "#ffffff" : c.toLowerCase() === "#ffffff" ? "#000000" : c}`));
      }
      mask.append(copy);
      defsOf(s).append(g, mask);
      recolor(body(s), (c) => (BODY.includes(c) ? "none" : null));
      const r = document.createElementNS(NS, "rect");
      for (const [k, v] of Object.entries({ x: vb.x, y: vb.y, width: vb.width, height: vb.height })) r.setAttribute(k, String(v));
      r.setAttribute("fill", `url(#mj-${key})`);
      r.setAttribute("mask", `url(#mj-${key}-mask)`);
      s.append(r);
    };
    const res = {};
    for (const [name, kind, color, v] of jobs) {
      const s = parse(SRC[kind]);
      if (v) {
        // 白：足した形を色の部分（#000000）として、ほかの牌と同じ塗り方にかける
        const m = document.createElementNS(NS, "path");
        m.setAttribute("d", HAKU_MARKS[v]);
        m.setAttribute("style", "fill:#000000;fill-rule:evenodd;stroke:none");
        m.id = "mj-haku-mark";
        s.append(m);
      }
      if (color === "Red") recolor(body(s), (c) => (BODY.includes(c) ? RED : null));
      else paint(s, color.toLowerCase(), color === "Rainbow" ? RAINBOW : METAL[color]);
      res[name] = new XMLSerializer().serializeToString(s);
      s.remove();
    }
    return res;
  },
  { SRC, jobs },
);
await b.close();
const HOW = { Red: "色の部分を #d71e1e に置き換えた", Rainbow: "色の部分を型にして虹の流れ（左上 → 右下）で塗った", Silver: "色の部分を型にして銀の明るさの流れで塗った", Gold: "色の部分を型にして金の明るさの流れで塗った" };
for (const [name, kind, color, v] of jobs) {
  const head = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<!-- ${name}：FluffyStuff の riichi-mahjong-tiles（CC0 1.0）の ${kind}.svg に手を加えたもの（${v ? `白の案 ${v} の形を足し、` : ""}${HOW[color]}。scripts/gen-color-tiles.mjs が作る。手で直さない） -->\n`;
  writeFileSync(join(out, `${name}.svg`), `${head}${results[name]}\n`);
}
if (hakuSet.length === 1) {
  // 一覧：元の絵 → 色 → assets/tiles からの道（135 枚。作らずに使う 9 枚は今のファイルを指す）
  const index = {};
  for (const k of KINDS) {
    index[k] = {};
    for (const c of COLORS) {
      const name = `${k}-${c}`;
      if (SKIP.has(name)) continue;
      index[k][c.toLowerCase()] = REUSE[name] ?? `colors/${name}.svg`;
    }
  }
  writeFileSync(join(out, "index.json"), `${JSON.stringify({ haku: hakuSet[0], tiles: index }, null, 2)}\n`);
}
console.log(`${out}：${jobs.length} 枚（作らずに使う ${Object.keys(REUSE).length} 枚、作らない ${[...SKIP].join("・")}）`);
