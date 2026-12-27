// 全部の種類の牌（34 種）の、赤・銀・金・虹の絵を前もって作る（オーナー 2026-12-27。今はどのルールでも使わない：tileFace・FEVER_NOTATION・一枚絵にはつながない）。
// 色を替える関数は scripts/tile-colors/recolor.mjs、絵の組ごとの設定は scripts/tile-colors/sets.json（1 つ目は FluffyStuff の CC0 の絵）。
// 使い方・新しい絵の組が来た時の手順：assets/tiles/colors/README.md。塗り方の決めと、ファイルごとの表：assets/tiles/colors/SOURCE.md
//   赤：色の部分 → #d71e1e（今の赤 5・赤 7 と同じ置き換え。defs の中は変えない）
//   虹：今の虹 7 と同じ。色の部分を型（mask）にして、虹の流れ（左上 → 右下）の四角を重ねる
//   銀・金：虹と同じ型に、明るさの流れ（暗い・明るいを 2 回くり返す）の四角を重ねる
//   白（色の部分がない牌。設定の frame）：二重の枠を足し、その枠を色の部分として同じように塗る（オーナー 2026-12-27 に案 C と決めた）
// 設定の skip（FluffyStuff では中の赤）は作らない。reuse（今ある赤 5・赤 7・虹 7）は作らずにそのまま使う（1 バイトも変えない。一覧 index.json はそのファイルを指す）。
// 書くのは書く先のフォルダの SVG と index.json だけ（SOURCE.md・LICENSE.md・README.md は手で書いたもの）。
// 実行（ブラウザで SVG を読み書きするので、牌譜再生のパッケージの @playwright/test の Chromium を使う）：
//   node web/packages/render-2d/scripts/gen-color-tiles.mjs [書く先のフォルダ] [--set=fluffy] [--sets=設定のファイル]
//   書く先を省くと設定の out（FluffyStuff は assets/tiles/colors）。設定にない色などがあると、何も書かずに知らせを出して終わる（終了コード 1）
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { problems } from "./tile-colors/recolor.mjs";
import { DEFAULT_SETS, chromium, loadSet, pageWithRecolor, parseArgs, tileJobs } from "./tile-colors/lib.mjs";

const { opt, rest } = parseArgs(process.argv.slice(2));
const set = loadSet(opt.set ?? "fluffy", opt.sets ?? DEFAULT_SETS);
const out = rest[0] ?? set.outDir;
const all = tileJobs(set);
const jobs = all.filter((j) => !j.skip && !j.reuse);

// 元の絵を読み、色を替える前に全部確かめる（設定にない色を黙って残さない。困る所があれば何も書かずに止まる）
const missing = [...new Set(jobs.map((j) => j.file))].filter((f) => !existsSync(join(set.srcDir, f)));
if (missing.length) {
  console.error(`元の絵がない（${set.srcDir}）：${missing.join("・")}`);
  process.exit(1);
}
for (const p of Object.values(set.reuse)) if (!existsSync(join(set.rootDir, p))) {
  console.error(`作らずに使う今のファイルがない：${p}`);
  process.exit(1);
}
const SRC = Object.fromEntries([...new Set(jobs.map((j) => j.file))].map((f) => [f, readFileSync(join(set.srcDir, f), "utf8")]));
const bad = [];
for (const f of Object.keys(SRC)) {
  const frame = jobs.some((j) => j.file === f && j.frame);
  for (const b of problems(SRC[f], set, { frame })) bad.push(`${f}：${b}`);
}
if (bad.length) {
  console.error(`色を替えずに止めた（絵の組 ${set.name}、${bad.length} 件）。sets.json の body・keep・frame を見直すか、絵を直す（README.md の手順 1〜2）：\n${bad.map((b) => `  - ${b}`).join("\n")}`);
  process.exit(1);
}

const b = await chromium().launch();
let results;
try {
  const p = await pageWithRecolor(b);
  results = await p.evaluate(
    ({ SRC, jobs, set }) => Object.fromEntries(jobs.map((j) => [j.out, window.mj.recolorSvg(SRC[j.file], set, j.color, { frame: j.frame })])),
    { SRC, jobs, set: { body: set.body, keep: set.keep } },
  );
} finally {
  await b.close();
}
mkdirSync(out, { recursive: true });
const HOW = { Red: "色の部分を #d71e1e に置き換えた", Rainbow: "色の部分を型にして虹の流れ（左上 → 右下）で塗った", Silver: "色の部分を型にして銀の明るさの流れで塗った", Gold: "色の部分を型にして金の明るさの流れで塗った" };
for (const j of jobs) {
  const head = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<!-- ${basename(j.out, ".svg")}：${set.credit}の ${j.file} に手を加えたもの（${j.frame ? "白の二重の枠を足し、" : ""}${HOW[j.color]}。scripts/gen-color-tiles.mjs が作る。手で直さない） -->\n`;
  writeFileSync(join(out, j.out), `${head}${results[j.out]}\n`);
}
// 一覧：元の絵 → 色 → 設定の root からの道（作らずに使うものは今のファイルを指す。作らないものは載せない）
const index = {};
for (const j of all) {
  index[j.kind] ??= {};
  if (!j.skip) index[j.kind][j.color.toLowerCase()] = j.reuse ?? `${set.out}/${j.out}`;
}
writeFileSync(join(out, "index.json"), `${JSON.stringify({ set: set.name, tiles: index }, null, 2)}\n`);
console.log(`${out}：${jobs.length} 枚（絵の組 ${set.name}。作らずに使う ${Object.keys(set.reuse).length} 枚、作らない ${set.skip.join("・") || "なし"}）`);
