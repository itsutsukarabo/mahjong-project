// WASM が今の crates から作られているか（replay の tests/global-setup.ts の S1-0c と同じ指紋）
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { wasmSourcesPrint } from "../../../scripts/wasm-sources.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

/** @returns {string | null} 古ければ、その文 */
export function staleWasmMessage(root = repo) {
  const built = JSON.parse(readFileSync(join(root, "web", "packages", "engine", "pkg", "build-info.json"), "utf8")).sources_print;
  return built?.print === wasmSourcesPrint(root).print ? null : "WASM が今の crates から作られていない：cd web && pnpm build:wasm";
}
