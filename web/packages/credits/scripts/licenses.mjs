// 配る画面に入るプログラムの使用許諾の全文を licenses/ に写す（docs/spec/ASSETS.md「プログラム」、オーナー 2026-12-15）。
//   node web/packages/credits/scripts/licenses.mjs        （リポジトリのどこからでも。ONNX Runtime の 2 つの文はネットから取る）
// 依存の版を変えたら回し直す。tests/software.test.ts が、写した版と今の依存（package.json・Cargo.lock）の食い違いで落ちる。
// - JS：画面に束ねられるパッケージ（vite が束ねたモジュールを数えて確かめた。ASSETS.md）の LICENSE をそのまま写す
// - ONNX Runtime（onnxruntime-web）：npm のパッケージに LICENSE・ThirdPartyNotices が入っていないので、同じ版のタグから取る
// - three.js：同じ版のタグ（r187 など）の LICENSE（対戦が依存に足す前から写せるように。npm のパッケージの LICENSE と同じ文［推測］）
// - Electron：配布の zip に入る LICENSE（Chromium の LICENSES.chromium.html は包んだアプリの横に Electron が置くものを使う）
// - Rust（mj-wasm の WASM に入る crate）：cargo metadata で wasm32 の通常の依存だけをたどり、各 crate の使用許諾のファイルを 1 つにまとめる。
//   作るときだけ動く crate（proc-macro・build-dependencies とその先）・ほかの OS の crate・試験用の crate は入らないので、名前と理由だけを JSON に
// - Rust の標準ライブラリ：今のツールチェーンの COPYRIGHT-library.html
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { lockClosure } from "./lock.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, "..");
const web = join(pkg, "..", "..");
const repo = join(web, "..");
const out = join(pkg, "licenses");
mkdirSync(out, { recursive: true });

/** パッケージのフォルダ（from のパッケージから見えるもの。pnpm の入れ子もたどる） */
function pkgDir(name, from) {
  const req = createRequire(join(from, "package.json"));
  try {
    return dirname(req.resolve(`${name}/package.json`));
  } catch {
    // exports で package.json を出していないパッケージ：入口から上へ
    let d = dirname(req.resolve(name));
    while (!existsSync(join(d, "package.json")) || JSON.parse(readFileSync(join(d, "package.json"), "utf8")).name !== name) d = dirname(d);
    return d;
  }
}

const written = {};
// ---- JS（束ねられるもの）
const audio = join(web, "packages", "audio");
const tone = pkgDir("tone", audio);
const js = [
  ["tone", tone, ["LICENSE.md"]],
  ["standardized-audio-context", pkgDir("standardized-audio-context", tone), ["LICENSE"]],
  ["automation-events", pkgDir("automation-events", pkgDir("standardized-audio-context", tone)), ["LICENSE"]],
  ["tslib", pkgDir("tslib", pkgDir("standardized-audio-context", tone)), ["LICENSE.txt", "CopyrightNotice.txt"]],
];
for (const [name, dir, files] of js) {
  const v = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version;
  const text = files.map((f) => readFileSync(join(dir, f), "utf8").replace(/\r\n/g, "\n").trimEnd()).join("\n\n");
  writeFileSync(join(out, `LICENSE-${name}.txt`), `${name} ${v}\n\n${text}\n`);
  written[name] = v;
}

// ---- ONNX Runtime（onnxruntime-web の版のタグから）
const engine = join(web, "packages", "engine");
const ortV = JSON.parse(readFileSync(join(engine, "package.json"), "utf8")).dependencies["onnxruntime-web"];
for (const [f, as] of [["LICENSE", "LICENSE-onnxruntime.txt"], ["ThirdPartyNotices.txt", "ThirdPartyNotices-onnxruntime.txt"]]) {
  const res = await fetch(`https://raw.githubusercontent.com/microsoft/onnxruntime/v${ortV}/${f}`);
  if (!res.ok) throw new Error(`onnxruntime ${f}: HTTP ${res.status}`);
  writeFileSync(join(out, as), `onnxruntime v${ortV}（https://github.com/microsoft/onnxruntime/blob/v${ortV}/${f}）\n\n${(await res.text()).replace(/\r\n/g, "\n").trimEnd()}\n`);
}
written["onnxruntime-web"] = ortV;

// ---- three.js（対戦の 3D の卓。@mj/render-3d の依存。版を上げたら THREE_V と software.ts を直して回し直す。
//      入れた版との食い違いは tests/software.test.ts が落とす）。npm の版 0.N.x は GitHub のタグ rN
const THREE_V = "0.187.0";
{
  const tag = `r${THREE_V.split(".")[1]}`;
  const res = await fetch(`https://raw.githubusercontent.com/mrdoob/three.js/${tag}/LICENSE`);
  if (!res.ok) throw new Error(`three.js LICENSE: HTTP ${res.status}`);
  writeFileSync(join(out, "LICENSE-three.txt"), `three ${THREE_V}（https://github.com/mrdoob/three.js/blob/${tag}/LICENSE）\n\n${(await res.text()).replace(/\r\n/g, "\n").trimEnd()}\n`);
}
written.three = THREE_V;

// ---- Electron
const electron = pkgDir("electron", join(web, "apps", "desktop"));
const ev = JSON.parse(readFileSync(join(electron, "package.json"), "utf8")).version;
writeFileSync(join(out, "LICENSE-electron.txt"), `electron ${ev}\n\n${readFileSync(join(electron, "LICENSE"), "utf8").replace(/\r\n/g, "\n").trimEnd()}\n`);
written.electron = ev;

// ---- Rust の crate（mj-wasm の WASM に入るもの）
const meta = JSON.parse(execFileSync("cargo", ["metadata", "--format-version", "1", "--filter-platform", "wasm32-unknown-unknown"], { cwd: repo, encoding: "utf8", maxBuffer: 1 << 28 }));
const byId = new Map(meta.packages.map((p) => [p.id, p]));
const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
const root = meta.packages.find((p) => p.name === "mj-wasm").id;
const ship = new Set();
const buildOnly = new Set();
const isMacro = (id) => byId.get(id).targets.some((t) => t.kind.includes("proc-macro"));
(function walk(id, build) {
  for (const d of nodes.get(id).deps) {
    const kinds = d.dep_kinds.map((k) => k.kind);
    if (kinds.every((k) => k === "dev")) continue;
    const b = build || kinds.every((k) => k === "build") || isMacro(d.pkg);
    if (ship.has(d.pkg) || (b && buildOnly.has(d.pkg))) continue;
    if (b) buildOnly.add(d.pkg);
    else (buildOnly.delete(d.pkg), ship.add(d.pkg));
    walk(d.pkg, b);
  }
})(root, false);
const local = (id) => byId.get(id).source === null; // このリポジトリの crate（mj-*）
const crates = [...ship].filter((id) => !local(id)).map((id) => byId.get(id)).sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
const parts = [];
for (const c of crates) {
  const dir = dirname(c.manifest_path);
  const files = readdirSync(dir).filter((f) => /^(licen[cs]e|copying|unlicense|copyright)/i.test(f)).sort();
  if (files.length === 0) throw new Error(`${c.name} ${c.version}: 使用許諾のファイルがない（${dir}）`);
  parts.push(`==== ${c.name} ${c.version}（${c.license}）${c.repository ?? ""}\n\n${files.map((f) => `---- ${f}\n${readFileSync(join(dir, f), "utf8").replace(/\r\n/g, "\n").trimEnd()}`).join("\n\n")}`);
}
writeFileSync(join(out, "LICENSES-rust-crates.txt"), `mj-wasm（対戦・牌譜再生・配信の画面の WASM）に入る Rust の crate ${crates.length} 個の使用許諾（各 crate の配布物のファイルの写し）\n\n${parts.join("\n\n")}\n`);
// 入らない crate（Cargo.lock だけで mj-wasm から依存をたどると出てくるもの）と理由。テスト（tests/software.test.ts）が同じたどり方で突き合わせる
const shippedKeys = new Set(crates.map((c) => `${c.name} ${c.version}`));
const buildKeys = new Set([...buildOnly].map((id) => `${byId.get(id).name} ${byId.get(id).version}`));
const notShipped = lockClosure(readFileSync(join(repo, "Cargo.lock"), "utf8"), "mj-wasm")
  .filter((k) => !shippedKeys.has(k) && !k.startsWith("mj-"))
  .map((crate) => ({ crate, why: buildKeys.has(crate) ? "作るときだけ（proc-macro・build-dependencies）" : "wasm32 の作りでは入らない（ほかの OS・切っている機能・試験用）" }));
writeFileSync(
  join(out, "rust-crates.json"),
  `${JSON.stringify({ note: "scripts/licenses.mjs が作る。ship は WASM に入る crate（LICENSES-rust-crates.txt に全文）、notShipped は Cargo.lock でたどると出てくるが入らない crate", ship: crates.map((c) => ({ crate: `${c.name} ${c.version}`, license: c.license })), notShipped }, null, 1)}\n`,
);

// ---- Rust の標準ライブラリ
const sysroot = execFileSync("rustc", ["--print", "sysroot"], { encoding: "utf8" }).trim();
const rustc = execFileSync("rustc", ["--version"], { encoding: "utf8" }).trim();
copyFileSync(join(sysroot, "share", "doc", "rust", "COPYRIGHT-library.html"), join(out, "COPYRIGHT-rust-library.html"));
written["rust-std"] = rustc;

writeFileSync(join(out, "versions.json"), `${JSON.stringify(written, null, 1)}\n`);
console.log(`licenses/：JS ${js.length}・onnxruntime ${ortV}・three ${THREE_V}・electron ${ev}・Rust の crate ${crates.length}（入らない ${notShipped.length}）・${rustc}`);
