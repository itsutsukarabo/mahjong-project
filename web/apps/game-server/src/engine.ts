// エンジン（mj-wasm）を Node で読む。WASM のファイルは、置いた版（deploy/pack.mjs）では main.js の隣、手元では @mj/engine の pkg から（道は実行のときに求める）
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { initSync, TableSession } from "@mj/engine/wasm";

const beside = join(dirname(fileURLToPath(import.meta.url)), "mj_wasm_bg.wasm");
let ready = false;
export function tableSession(config: object, seats: number[]): TableSession {
  if (!ready) {
    initSync({ module: readFileSync(existsSync(beside) ? beside : createRequire(import.meta.url).resolve("@mj/engine/wasm-file")) });
    ready = true;
  }
  return new TableSession(JSON.stringify(config), new Uint8Array(seats));
}
