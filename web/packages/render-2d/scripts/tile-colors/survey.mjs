// 新しい牌の絵の組の SVG を読み、中で使われている色の一覧と、それぞれの色が何枚の牌のどこに出るかを出す（オーナー 2026-12-27）。
// 「色の部分の色の一覧」（sets.json の body）と「残す地の色の一覧」（keep）を決める手がかり。DOM は要らない（recolor.mjs の svgPaints）。
//   node web/packages/render-2d/scripts/tile-colors/survey.mjs <SVG のフォルダ> [--set=fluffy] [--sets=設定のファイル] [--json]
// 出すもの（色ごと）：本体（defs の外）に出る牌の数と名前、塗り（fill）・線（stroke）など書き方ごとの数、defs の中だけに出るか。
// --set を付けると、その絵の組の設定で、色ごとに「色の部分」「残す地」「設定にない」を書き、牌ごとの確かめ（problems）の結果も出す。
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { KINDS, normColor, problems, svgPaints } from "./recolor.mjs";
import { DEFAULT_SETS, loadSet, parseArgs } from "./lib.mjs";

/** フォルダの SVG の色を数える。{ files, colors: [{ color, tiles: [名前], body: {書き方: 数}, defsOnly, defsTiles }] , odd: [扱えない書き方] } */
export function survey(dir) {
  const files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".svg")).sort();
  const by = new Map();
  const odd = [];
  for (const f of files) {
    for (const p of svgPaints(readFileSync(join(dir, f), "utf8"))) {
      if (p.where === "use") continue;
      if (p.color === null) {
        odd.push({ file: f, tag: p.tag, id: p.id, inDefs: p.inDefs, prop: p.prop, value: p.value });
        continue;
      }
      if (p.color === "none") continue;
      const e = by.get(p.color) ?? { color: p.color, tiles: new Set(), body: {}, defsTiles: new Set() };
      if (p.inDefs) e.defsTiles.add(f);
      else {
        e.tiles.add(f);
        const k = `${p.where === "attr" ? "属性" : "style"} ${p.prop}`;
        e.body[k] = (e.body[k] ?? 0) + 1;
      }
      by.set(p.color, e);
    }
  }
  const colors = [...by.values()]
    .map((e) => ({ color: e.color, tiles: [...e.tiles], body: e.body, defsOnly: e.tiles.size === 0, defsTiles: [...e.defsTiles] }))
    .sort((a, b) => b.tiles.length - a.tiles.length || a.color.localeCompare(b.color));
  return { files, colors, odd };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { opt, rest } = parseArgs(process.argv.slice(2));
  if (!rest[0]) {
    console.error("使い方：node survey.mjs <SVG のフォルダ> [--set=名前] [--sets=設定のファイル] [--json]");
    process.exit(2);
  }
  const r = survey(rest[0]);
  const set = opt.set ? loadSet(opt.set, opt.sets ?? DEFAULT_SETS) : null;
  const role = (c) => (!set ? "" : set.body.map(normColor).includes(c) ? "色の部分" : set.keep.map(normColor).includes(c) ? "残す地" : "設定にない");
  if (opt.json) {
    console.log(JSON.stringify({ ...r, colors: r.colors.map((c) => ({ ...c, role: role(c.color) })) }, null, 2));
    process.exit(0);
  }
  const short = (ts) => (ts.length <= 8 ? ts.join("・") : `${ts.slice(0, 8).join("・")} ほか ${ts.length - 8} 枚`);
  console.log(`${rest[0]}：SVG ${r.files.length} 枚、色 ${r.colors.length} 色${set ? `（絵の組 ${set.name} の設定で見た）` : ""}\n`);
  console.log(`| 色 |${set ? " 設定 |" : ""} 本体に出る牌の数 | 本体での書き方（数） | 牌 | defs の中だけ |`);
  console.log(`|---|${set ? "---|" : ""}---|---|---|---|`);
  for (const c of r.colors) {
    const how = Object.entries(c.body).map(([k, v]) => `${k} ${v}`).join("・") || "—";
    console.log(`| \`${c.color}\` |${set ? ` ${role(c.color)} |` : ""} ${c.tiles.length} | ${how} | ${short(c.tiles.map((t) => t.replace(/\.svg$/i, ""))) || "—"} | ${c.defsOnly ? `はい（${c.defsTiles.length} 枚）` : ""} |`);
  }
  if (r.odd.length) {
    console.log(`\n扱えない書き方（色の名前・rgb()・url()・currentColor など。#rrggbb か none に直す。defs の中のものは替えないので、本体から使われていなければ構わない）：`);
    for (const o of r.odd) console.log(`  - ${o.file} <${o.tag}${o.id ? ` id="${o.id}"` : ""}>${o.inDefs ? "（defs の中）" : ""} ${o.prop}: ${o.value}`);
  }
  if (set) {
    // 確かめるのは 34 種の元の絵だけ（表の地・裏・今の赤 5 など、ほかのファイルは色を替えない）
    const srcs = new Map(KINDS.map((k) => [set.fileOf(k), k]));
    const others = r.files.filter((f) => !srcs.has(f));
    const lost = [...srcs.keys()].filter((f) => !r.files.includes(f));
    if (others.length) console.log(`\n34 種の元の絵でないファイル（色の一覧には数えたが、下の確かめでは見ない）：${others.join("・")}`);
    if (lost.length) console.log(`\n設定の file の名前の付け方で、ないファイル：${lost.join("・")}`);
    const bad = r.files.filter((f) => srcs.has(f)).flatMap((f) => problems(readFileSync(join(rest[0], f), "utf8"), set, { frame: set.frame.includes(srcs.get(f)) }).map((b) => `${f}：${b}`));
    console.log(bad.length ? `\n設定のままでは止まる所（${bad.length} 件）：\n${bad.map((b) => `  - ${b}`).join("\n")}` : "\n設定のままで、全部の牌を替えられる（止まる所なし）");
  }
}
