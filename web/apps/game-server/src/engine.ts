// エンジン（mj-wasm）を Node で読む。WASM のファイルは、置いた版（deploy/pack.mjs）では main.js の隣、手元では @mj/engine の pkg から（道は実行のときに求める）
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { GameRules, RulesShape, TimeSetting } from "@mj/engine/game-protocol";
import { NEED_TIME, type RoomRules } from "@mj/engine/online";
import { initSync, model_check_rules, rules_detail_of, rules_full, rules_shape, TableSession } from "@mj/engine/wasm";

const beside = join(dirname(fileURLToPath(import.meta.url)), "mj_wasm_bg.wasm");
let ready = false;
function load(): void {
  if (ready) return;
  initSync({ module: readFileSync(existsSync(beside) ? beside : createRequire(import.meta.url).resolve("@mj/engine/wasm-file")) });
  ready = true;
}

/** ルールの全部の値（mj-wasm の rules_full：ルールの TOML と同じ入れ子。table.length・time.* など。Worker の rules_view の full と同じ形） */
export type RulesFull = Record<string, Record<string, unknown>>;
/** 友人戦では持ち時間が要る（オーナーの決め 2026-12-29、案 A：1 人が考え続けて、ほかの人を待たせない。時間切れ 3 回で代わりの打ち手：§5.9）。言葉は画面と同じ */
export { NEED_TIME };

/** 友人戦のルールの全部の値。通らなければ理由（エンジンの言葉。サーバーは直さない：GAME_PROTOCOL 第29版）。持ち時間なしも断る */
export function onlineFull(rules: RoomRules): RulesFull | string {
  const full = fullOf(rules);
  return typeof full === "string" || full.time?.enabled === true ? full : NEED_TIME;
}

/** ルールの全部の値（持ち時間は問わない：成績の行など、終わった対局のルール）。通らなければ理由 */
export function fullOf(rules: RoomRules): RulesFull | string {
  load();
  try {
    return JSON.parse(rules_full(rules.base, JSON.stringify(rules.edits))) as RulesFull;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** 移る間の古い形（名前・長さ・持ち時間）を {base, edits} に（mj-wasm の rules_detail_of）。直せなければ理由 */
export function detailOf(rules: GameRules, length: string, time?: TimeSetting): RoomRules | string {
  load();
  try {
    return JSON.parse(rules_detail_of(rules, length, time === undefined ? undefined : JSON.stringify(time))) as RoomRules;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** その形の卓（人数・チー・北抜き。エンジンの rules_shape）。部屋の席の数はこの人数 */
export function shapeOf(rules: RoomRules): RulesShape {
  load();
  return JSON.parse(rules_shape("", JSON.stringify(rules))) as RulesShape;
}

/** 学習したモデルがそのルールで使えるか（mj-wasm の model_check_rules：打ち方に効く項目を値で比べる。GAME_RULES_EDIT §3）。使えなければ problems（キーの名前など） */
export function modelProblems(manifest: string, rules: RoomRules): string[] {
  load();
  const c = JSON.parse(model_check_rules(manifest, rules.base, JSON.stringify(rules.edits))) as { ok: boolean; problems: string[] };
  return c.ok ? [] : c.problems.length ? c.problems : ["this model does not play this game"];
}

export function tableSession(config: object, seats: number[]): TableSession {
  load();
  return new TableSession(JSON.stringify(config), new Uint8Array(seats));
}
