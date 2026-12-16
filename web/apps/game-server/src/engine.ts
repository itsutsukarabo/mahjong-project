// エンジン（mj-wasm）を Node で読む。WASM のファイルは、置いた版（deploy/pack.mjs）では main.js の隣、手元では @mj/engine の pkg から（道は実行のときに求める）
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { GameRules } from "@mj/engine/game-protocol";
import { initSync, rules_time, TableSession } from "@mj/engine/wasm";

const beside = join(dirname(fileURLToPath(import.meta.url)), "mj_wasm_bg.wasm");
let ready = false;
function load(): void {
  if (ready) return;
  initSync({ module: readFileSync(existsSync(beside) ? beside : createRequire(import.meta.url).resolve("@mj/engine/wasm-file")) });
  ready = true;
}

/** そのルールにその対局の形があるか（フィーバー三麻は 1 局戦だけ）。決めるのはエンジンで、なければ断る理由 */
export function noSuchForm(rules: GameRules, length: string): string | null {
  load();
  try {
    rules_time(length, rules);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

export function tableSession(config: object, seats: number[]): TableSession {
  load();
  return new TableSession(JSON.stringify(config), new Uint8Array(seats));
}
