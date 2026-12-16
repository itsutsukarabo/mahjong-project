// エンジン（mj-wasm）を Node で読む。WASM のファイルは、置いた版（deploy/pack.mjs）では main.js の隣、手元では @mj/engine の pkg から（道は実行のときに求める）
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { GameRules } from "@mj/engine/game-protocol";
import type { ServerModel } from "@mj/engine/online";
import { initSync, model_check, rules_time, TableSession } from "@mj/engine/wasm";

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

const FORMS: ServerModel["forms"] = [
  { rules: "tenhou-sanma", length: "single" },
  { rules: "tenhou-sanma", length: "hanchan" },
  { rules: "fever-sanma", length: "single" },
];
/** 学習したモデルが使える対局の形（manifest とエンジンを比べる）。1 つもなければ、最初の形で使えない理由 */
export function modelForms(manifest: string): { forms: ServerModel["forms"]; problem: string } {
  load();
  const r = FORMS.map((f) => ({ f, c: JSON.parse(model_check(manifest, f.length, f.rules)) as { ok: boolean; problems: string[] } }));
  return { forms: r.filter((x) => x.c.ok).map((x) => x.f), problem: r[0]!.c.problems.join("; ") };
}

export function tableSession(config: object, seats: number[]): TableSession {
  load();
  return new TableSession(JSON.stringify(config), new Uint8Array(seats));
}
