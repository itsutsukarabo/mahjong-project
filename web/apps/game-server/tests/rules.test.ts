// 友人戦のルール（GAME_PROTOCOL 第29版、S1-f）：画面とサーバーの基本の名前は出し方の表のとおり、持ち時間なしは断る、古い形は {base, edits} に直す
import { GAME_RULES } from "@mj/engine/game-protocol";
import { NEED_TIME } from "@mj/engine/online";
import { rules_edit_basic } from "@mj/engine/wasm";
import { describe, expect, it } from "vitest";
import { detailOf, fullOf, onlineFull, shapeOf } from "../src/engine.ts";

describe("the rules of the online rooms", () => {
  it("GAME_RULES is the order of the table (rules/edit/table.toml)", () => {
    fullOf({ base: "tenhou-sanma", edits: {} }); // WASM を読む
    expect((JSON.parse(rules_edit_basic()) as { base: string }[]).map((f) => f.base)).toEqual([...GAME_RULES]);
  });

  it("rules without time are refused for the online rooms, but are rules (the game alone may have none)", () => {
    for (const base of ["tenhou-sanma", "tenhou-yonma"] as const) {
      expect(onlineFull({ base, edits: {} })).toBe(NEED_TIME);
      expect(fullOf({ base, edits: {} })).toMatchObject({ time: { enabled: false } });
    }
    // フィーバー三麻のプリセットには持ち時間がある（3.0 ＋ 20.0）
    expect(onlineFull({ base: "fever-sanma", edits: {} })).toMatchObject({ time: { enabled: true, per_action: 3, reserve: 20 } });
    expect(onlineFull({ base: "tenhou-sanma", edits: { "time.enabled": true, "time.per_action": 0.5 } })).toMatchObject({ time: { enabled: true, per_action: 0.5, reserve: 0 } });
  });

  it("the old form becomes {base, edits}, and the seats follow the rules", () => {
    expect(detailOf("tenhou-yonma", "hanchan", { enabled: true, per_action: 3, reserve: 20 })).toEqual({ base: "tenhou-yonma", edits: { "time.enabled": true, "time.per_action": 3, "time.reserve": 20 } });
    expect(detailOf("fever-sanma", "hanchan")).toMatch(/single/);
    expect(shapeOf({ base: "tenhou-yonma", edits: {} }).num_players).toBe(4);
    expect(shapeOf({ base: "tenhou-sanma", edits: { "table.length": "single" } }).num_players).toBe(3);
  });
});
