// 5180 の写しを新しくする台本（scripts/update-screen.ps1、STREAM_UI §1.1）が呼ぶ口：起動のときの確かめ（wasm-check.ts）と同じ決まりで、
// WASM と配信画面を作り直す要があるかを 2 行で出す（決まりを台本に別に書かない。オーナー 2026-12-31）。
//   node web/apps/stream/server/wasm-stale.ts <リポジトリの直下>
//   → 「WASM: stale|fresh|unknown」と「DIST: same|differs|unknown」。終了コードはいつも 0（読めない所は unknown）
import { join } from "node:path";
import { needsWasmBuild, wasmFacts } from "./wasm-check.ts";

const root = process.argv[2] ?? process.cwd();
const f = wasmFacts(root, join(root, "web", "packages", "engine", "pkg"), join(root, "web", "apps", "stream", "dist"));
const stale = needsWasmBuild(f.info, f.head);
console.log(`WASM: ${stale === null ? "unknown" : stale ? "stale" : "fresh"}`);
console.log(`DIST: ${f.sameDist === null ? "unknown" : f.sameDist ? "same" : "differs"}`);
