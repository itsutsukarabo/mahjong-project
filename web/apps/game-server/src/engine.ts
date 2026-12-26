// エンジン（mj-wasm）を Node で読む。WASM のファイルは、置いた版（deploy/pack.mjs）では main.js の隣、手元では @mj/engine の pkg から（道は実行のときに求める）
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { GAME_FORMS, type GameRules, isGameForm, type RulesShape } from "@mj/engine/game-protocol";
import type { ServerModel } from "@mj/engine/online";
import { initSync, model_check, rules_shape, rules_time, TableSession } from "@mj/engine/wasm";

const beside = join(dirname(fileURLToPath(import.meta.url)), "mj_wasm_bg.wasm");
let ready = false;
function load(): void {
  if (ready) return;
  initSync({ module: readFileSync(existsSync(beside) ? beside : createRequire(import.meta.url).resolve("@mj/engine/wasm-file")) });
  ready = true;
}

/** その対局の形で打てるか：対戦で出す形（GAME_FORMS。四麻は半荘だけ）で、エンジンが受けるか。なければ断る理由 */
export function noSuchForm(rules: GameRules, length: string): string | null {
  load();
  // エンジンが断る形は、エンジンの言葉で（フィーバー三麻の半荘など）。エンジンが受けても、対戦で出さない形は断る（四麻の 1 局戦）
  try {
    rules_time(length, rules);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  return isGameForm(rules, length) ? null : `rules ${rules} with length ${length} is not a game form`;
}

/** その形の卓（人数・チー・北抜き。エンジンの rules_shape）。部屋の席の数はこの人数 */
export function shapeOf(rules: GameRules, length: string): RulesShape {
  load();
  return JSON.parse(rules_shape(length, rules)) as RulesShape;
}

const FORMS: ServerModel["forms"] = [...GAME_FORMS];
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
