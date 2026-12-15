// エンジン（mj-wasm）を Node で読む。WASM のファイルは @mj/engine の pkg から（道は実行のときに求める：まとめた dist/main.js からも同じ）
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { initSync, TableSession } from "@mj/engine/wasm";

let ready = false;
export function tableSession(config: object, seats: number[]): TableSession {
  if (!ready) {
    initSync({ module: readFileSync(createRequire(import.meta.url).resolve("@mj/engine/wasm-file")) });
    ready = true;
  }
  return new TableSession(JSON.stringify(config), new Uint8Array(seats));
}
