// mj-wasm を WASM にビルドし、wasm-bindgen で web/packages/engine/pkg に JS の包みを書き出す。
// 必要なもの：rustup target add wasm32-unknown-unknown、cargo install wasm-bindgen-cli --version 0.2.130
// （crates/mj-wasm/Cargo.toml の wasm-bindgen と同じ版。docs/research/DEV_SETUP.md）
// 作ったときの、WASM の中身を決めるソース（mj-wasm が使うクレートを全部たどったもの）のコミットを pkg/build-info.json に書く（配信のサーバーが起動のときに、今のコミットと比べて
// 「WASM が古い可能性があります」と出すため。docs/spec/STREAM_UI.md §1）
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { wasmSourcesCommit, wasmSourcesPrint } from "./wasm-sources.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: "inherit" });
run("cargo", ["build", "--locked", "--release", "--target", "wasm32-unknown-unknown", "-p", "mj-wasm"]);
const out = join("web", "packages", "engine", "pkg");
run("wasm-bindgen", ["--target", "web", "--out-dir", out, join("target", "wasm32-unknown-unknown", "release", "mj_wasm.wasm")]);

const git = (args) => {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
};
// WASM の中身を決めるソース：mj-wasm が使うクレートを全部たどる（wasm-sources.mjs。mj-bots・mj-features と、取り込む rules/*.toml も。
// 2026-12-15 に指紋と同じたどり方にそろえた：前は mj-core・mj-log・mj-wasm・Cargo.lock だけで、mj-bots・mj-features・rules の変更では進まなかった）
const sources = wasmSourcesCommit(root);
const info = {
  // そのソースを最後に変えたコミット（ソースが同じなら、ほかの場所のコミットが進んでも同じ）
  sources_commit: sources.commit,
  head: git(["rev-parse", "HEAD"]),
  // 作ったときにソースに未コミットの変更があったか
  dirty: sources.dirty,
  built_at: new Date().toISOString(),
  // 中身の指紋（同じたどり方。コミットしていない変更も見分ける）。
  // replay の Playwright の前に今のソースと比べる（GAME_UI §8.5 S1-0c）
  sources_print: wasmSourcesPrint(root),
};
writeFileSync(join(root, out, "build-info.json"), `${JSON.stringify(info, null, 2)}\n`);
console.log(`build-info: sources ${info.sources_commit?.slice(0, 7) ?? "?"}${info.dirty ? " (dirty)" : ""}`);
