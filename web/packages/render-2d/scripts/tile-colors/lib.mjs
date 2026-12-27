// tile-colors のスクリプト（gen-color-tiles.mjs・survey.mjs・catalog.mjs・check.mjs）が共に使う、Node の側の手伝い。
// 絵の組の設定（sets.json）を読む・ファイルの名前を作る・Chromium を起こして recolor.mjs を読み込む。
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { COLORS, KINDS } from "./recolor.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const PKG = resolve(here, "..", "..");
export const DEFAULT_SETS = join(here, "sets.json");

/** --名前=値 の引数と、それ以外の引数 */
export function parseArgs(argv) {
  const opt = {};
  const rest = [];
  for (const a of argv) {
    if (a.startsWith("--")) {
      const [k, ...v] = a.slice(2).split("=");
      opt[k] = v.length ? v.join("=") : true;
    } else rest.push(a);
  }
  return { opt, rest };
}

/**
 * 絵の組の設定を読む。道（root・src・out・reuse・face）は設定のファイルのフォルダから。
 * 返すもの：設定の中身に、rootDir・srcDir・outDir（書く先の既定）・fileOf(kind)・nameOf(kind, color) を足したもの
 */
export function loadSet(name = "fluffy", setsPath = DEFAULT_SETS) {
  const sets = JSON.parse(readFileSync(setsPath, "utf8"));
  const set = sets[name];
  if (!set) throw new Error(`${setsPath} に絵の組 ${name} がない（あるのは ${Object.keys(sets).join("・")}）`);
  for (const k of ["credit", "root", "src", "out", "file", "name", "body", "keep"]) if (set[k] == null) throw new Error(`絵の組 ${name} の設定に ${k} がない`);
  const rootDir = resolve(dirname(setsPath), set.root);
  const fileOf = (kind) => (typeof set.file === "string" ? set.file.replaceAll("{kind}", kind) : set.file[kind]);
  const nameOf = (kind, color) => set.name.replaceAll("{kind}", kind).replaceAll("{Color}", color).replaceAll("{color}", color.toLowerCase());
  return { frame: [], skip: [], reuse: {}, ...set, name, nameTemplate: set.name, rootDir, srcDir: join(rootDir, set.src), outDir: join(rootDir, set.out), fileOf, nameOf };
}

/**
 * 作る牌の一覧（34 種 × 4 色。作らない〔skip〕・作らずに今のファイルを使う〔reuse〕の印つき）。
 * { kind, color, id: "<kind>-<Color>", skip, reuse（root からの道 か null）, file（元の絵のファイルの名前）, out（作るファイルの名前）, frame }
 */
export function tileJobs(set) {
  return KINDS.flatMap((kind) =>
    COLORS.map((color) => {
      const id = `${kind}-${color}`;
      return { kind, color, id, skip: set.skip.includes(id), reuse: set.reuse[id] ?? null, file: set.fileOf(kind), out: set.nameOf(kind, color), frame: set.frame.includes(kind) };
    }),
  );
}

/** 牌譜再生のパッケージの @playwright/test の Chromium（gen-fever-tiles.mjs と同じ） */
export function chromium() {
  return createRequire(join(PKG, "..", "..", "apps", "replay", "package.json"))("@playwright/test").chromium;
}

/** 空のページに recolor.mjs（window.mj）と draw.mjs（window.draw）を読み込む（ページの中では mj.recolorSvg・draw.tileCanvas などで呼ぶ） */
export async function pageWithRecolor(browser, opts = {}) {
  const page = await browser.newPage(opts);
  await page.setContent("<!doctype html><meta charset=\"utf-8\"><body></body>");
  const read = (f) => readFileSync(join(here, f), "utf8");
  await page.evaluate(async ([a, b]) => {
    const load = (src) => import(`data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`);
    window.mj = await load(a);
    window.draw = await load(b);
  }, [read("recolor.mjs"), read("draw.mjs")]);
  return page;
}

/** 一覧 index.json を読み、牌ごと・色ごとの SVG の中身を集める（元の絵は set の src、色の絵は index の道。色の絵のフォルダを colorsDir で替えられる） */
export function readIndexTiles(set, colorsDir = set.outDir) {
  const index = JSON.parse(readFileSync(join(colorsDir, "index.json"), "utf8"));
  return KINDS.map((kind) => {
    const cells = {};
    for (const c of COLORS) {
      const id = `${kind}-${c}`;
      const p = index.tiles[kind]?.[c.toLowerCase()];
      if (!p) cells[c] = { none: true, skip: set.skip.includes(id) };
      else {
        const reused = !p.startsWith(`${set.out}/`);
        cells[c] = { reused, svg: readFileSync(reused ? join(set.rootDir, p) : join(colorsDir, p.slice(set.out.length + 1)), "utf8") };
      }
    }
    return { kind, orig: readFileSync(join(set.srcDir, set.fileOf(kind)), "utf8"), cells };
  });
}
