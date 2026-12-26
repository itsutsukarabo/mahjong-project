// WASM（web/packages/engine/pkg）の中身を決めるソースの指紋（GAME_UI §8.5 S1-0c）。build-wasm.mjs が作るときに pkg/build-info.json の
// sources_print に書き、replay の Playwright の前（tests/global-setup.ts）に今のソースの指紋と比べる（crates を直して build:wasm をしていない
// 古い WASM で、画面のテストが誤って落ちる・通るのを防ぐ）。
// 入れるもの：mj-wasm から Cargo.toml の依存（mj-* のパスの依存）を全部たどったクレートの src・Cargo.toml・build.rs、ワークスペースの
// Cargo.toml・Cargo.lock、クレートが include_str!・include_bytes! で取り込むファイル（rules/*.toml など。ソースから読んで見つける）。
// テスト（tests/・benches/）は入れない。指紋は中身の sha256（CRLF は LF にそろえる。更新時刻は使わない）
// 対戦の build-wasm.mjs（sources_print・sources_commit・dirty）と、配信の web/apps/stream/server/wasm-check.ts も使う（wasmSourcePaths）。
// 返すものの決まりは replay の src/game/wasm-sources.test.ts で固定している。変えるときは両方のセッションに知らせる（オーナー 2026-12-15）
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

/** crates/<name>/Cargo.toml の [dependencies] の mj-* の名前（dev-dependencies は入れない） */
export function crateDeps(root, name) {
  const toml = readFileSync(join(root, "crates", name, "Cargo.toml"), "utf8");
  const deps = toml.match(/^\[dependencies\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m)?.[1] ?? "";
  return [...deps.matchAll(/^(mj-[a-z0-9-]+)\s*[.=]/gm)].map((m) => m[1]);
}

/** mj-wasm と、それが使うクレート（たどった全部、名前の順） */
export function wasmCrates(root) {
  const seen = new Set();
  const walk = (n) => {
    if (seen.has(n)) return;
    seen.add(n);
    for (const d of crateDeps(root, n)) walk(d);
  };
  walk("mj-wasm");
  return [...seen].sort();
}

function walkFiles(p, acc) {
  if (!existsSync(p)) return acc;
  if (statSync(p).isFile()) {
    acc.push(p);
    return acc;
  }
  for (const d of readdirSync(p, { withFileTypes: true })) walkFiles(join(p, d.name), acc);
  return acc;
}

/** include_str!・include_bytes! で取り込むファイル（クレートの src からの相対の道を解く） */
export function includedFiles(root, crateFiles) {
  const out = new Set();
  for (const f of crateFiles) {
    if (!f.endsWith(".rs")) continue;
    for (const m of readFileSync(f, "utf8").matchAll(/include_(?:str|bytes)!\(\s*"([^"]+)"\s*\)/g)) out.add(resolve(dirname(f), m[1]));
  }
  return [...out];
}

/** 指紋に入れるファイル（絶対の道、順に並べた） */
export function wasmSourceFiles(root) {
  const files = [];
  for (const c of wasmCrates(root)) {
    const dir = join(root, "crates", c);
    walkFiles(join(dir, "src"), files);
    for (const f of ["Cargo.toml", "build.rs"]) if (existsSync(join(dir, f))) files.push(join(dir, f));
  }
  const inc = includedFiles(root, files);
  return [...new Set([...files, ...inc, join(root, "Cargo.toml"), join(root, "Cargo.lock")])].sort();
}

/** 指紋（16 桁）と、入れたクレート・ファイルの数 */
export function wasmSourcesPrint(root) {
  const h = createHash("sha256");
  const files = wasmSourceFiles(root);
  for (const f of files) {
    const buf = readFileSync(f);
    h.update(relative(root, f).replaceAll("\\", "/"));
    h.update("\0");
    h.update(buf.includes(0) ? buf : Buffer.from(buf.toString("latin1").replaceAll("\r\n", "\n"), "latin1"));
    h.update("\0");
  }
  return { print: h.digest("hex").slice(0, 16), crates: wasmCrates(root), files: files.length };
}

/**
 * git に渡す道（リポジトリの根からの相対、/ 区切り）：たどったクレートの src（フォルダごと：消したファイルのコミットも拾う）・Cargo.toml・build.rs、
 * 取り込むファイル、ワークスペースの Cargo.toml・Cargo.lock。sources_commit・dirty はこの道で決める（指紋と同じたどり方）
 */
export function wasmSourcePaths(root) {
  const rel = (f) => relative(root, f).replaceAll("\\", "/");
  const out = [];
  const files = [];
  for (const c of wasmCrates(root)) {
    const dir = join(root, "crates", c);
    out.push(rel(join(dir, "src")));
    walkFiles(join(dir, "src"), files);
    for (const f of ["Cargo.toml", "build.rs"]) if (existsSync(join(dir, f))) out.push(rel(join(dir, f)));
  }
  for (const f of includedFiles(root, files)) out.push(rel(f));
  out.push("Cargo.toml", "Cargo.lock");
  return [...new Set(out)].sort();
}

const git = (root, args) => {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
};

/**
 * そのソースを最後に変えたコミット（ほかの場所のコミットが進んでも同じ）と、未コミットの変更があるか。git が使えなければ null・false。
 * run：git を呼ぶ関数 (root, args) → 出力（前後の空白を除く）か、失敗なら null。渡さなければ本物の git（テストが偽の git を渡すため。2026-12-26 オーナー）
 */
export function wasmSourcesCommit(root, run = git) {
  const paths = wasmSourcePaths(root);
  return { commit: run(root, ["log", "-1", "--format=%H", "--", ...paths]) || null, dirty: (run(root, ["status", "--porcelain", "--", ...paths]) ?? "") !== "" };
}
