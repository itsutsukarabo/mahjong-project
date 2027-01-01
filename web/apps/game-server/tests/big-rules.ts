// 16 KB を越え、64 KB に収まる部屋のルール（GAME_PROTOCOL §5.6 第37版、オーナー 2027-01-01 23:15）：天鳳四麻の牌の設定に全部の行
// （34 種類 × 5 色から中の赤を除いた 169 行）と、今使える全部の効果を一番大きい値で付け、ほかの項目はエンジンが 1 つずつ受ける
// ものだけを今の値のまま書く（手で作らない。項目が増えれば大きくなる）。エンジンの validate を通る
import type { RulesView } from "@mj/engine/game-protocol";
import type { RoomRules } from "@mj/engine/online";
import { rules_edit_view, tiles_effects } from "@mj/engine/wasm";
import { fullOf } from "../src/engine.ts";

const KINDS = [..."mps"].flatMap((x) => [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${n}${x}`)).concat(["E", "S", "W", "N", "P", "F", "C"]);
const TIME = { "table.length": "single", "time.enabled": true, "time.per_action": 10, "time.reserve": 20 };

export function bigRules(): RoomRules {
  const base = "tenhou-yonma";
  fullOf({ base, edits: {} }); // WASM を読む
  const view = JSON.parse(rules_edit_view(base, "{}")) as RulesView;
  const same: Record<string, unknown> = {};
  for (const i of view.groups.flatMap((g) => g.items)) if (!i.key.startsWith("tiles.") && !(i.key in TIME) && typeof fullOf({ base, edits: { ...TIME, [i.key]: i.value } }) !== "string") same[i.key] = i.value;
  // 抜き牌の効果（4・5）は北抜きの卓だけ（T4e-ii、10f73225：天鳳四麻には北抜きがない）
  const effects = (JSON.parse(tiles_effects()) as { id: number; max: number; made: boolean }[]).filter((e) => e.made && e.id !== 4 && e.id !== 5).map((e) => [e.id, e.max]);
  const set = KINDS.flatMap((tile) => ["plain", "red", "silver", "gold", "rainbow"].filter((c) => !(c === "red" && tile === "C")).map((color) => ({ tile, color, count: 1, effects })));
  return { base, edits: { ...same, ...TIME, "tiles.red_fives.m": 0, "tiles.red_fives.p": 0, "tiles.red_fives.s": 0, "tiles.set": set } };
}
