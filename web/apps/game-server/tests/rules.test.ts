// 友人戦のルール（GAME_PROTOCOL 第29版、S1-f）：画面とサーバーの基本の名前は出し方の表のとおり、持ち時間なしは断る、古い形は {base, edits} に直す
import { GAME_RULES, type RuleItem, type RulesView } from "@mj/engine/game-protocol";
import { NEED_TIME } from "@mj/engine/online";
import { rules_edit_basic, rules_edit_view } from "@mj/engine/wasm";
import { describe, expect, it } from "vitest";
import { detailOf, fullOf, onlineFull, shapeOf } from "../src/engine.ts";
import { EDITS_MAX, MESSAGE_MAX_BYTES, parseClient } from "../src/messages.ts";

/** その項目の JSON で一番長くなる値（組み合わせが合うかは見ない。大きさの上の見積もり） */
function longest(i: RuleItem): unknown {
  const k = i.kind;
  const wide = (a: number, b: number) => (String(a).length >= String(b).length ? a : b);
  switch (k.type) {
    case "bool":
      return false;
    case "int":
      return wide(k.min, k.max);
    case "seconds":
      return k.max - 0.1;
    case "per_rank":
      return (i.value as unknown[]).map(() => wide(k.min, k.max));
    case "enum":
      return k.values.map((v) => v.value).reduce((a, b) => (b.length > a.length ? b : a));
    case "set":
      return k.values.map((v) => v.value);
  }
}

describe("the rules of the online rooms", () => {
  it("set_rules with every item changed (also the fixed ones) fits in one message, for sanma and yonma", () => {
    fullOf({ base: "tenhou-sanma", edits: {} }); // WASM を読む
    for (const base of ["tenhou-sanma", "tenhou-yonma"] as const) {
      const view = JSON.parse(rules_edit_view(base, "{}")) as RulesView;
      const items = view.groups.flatMap((g) => g.items);
      expect(items.length).toBeGreaterThan(100);
      const edits = Object.fromEntries(items.map((i) => [i.key, longest(i)]));
      const text = JSON.stringify({ type: "set_rules", member_key: "k".repeat(43), rules: { base, edits } });
      const bytes = Buffer.byteLength(text);
      // 上限の半分までに収める（項目が増えても余裕があるように）。項目の数とキーの長さも上限の中
      expect(bytes, `${base}: ${items.length} items, ${bytes} bytes`).toBeLessThan(MESSAGE_MAX_BYTES / 2);
      expect(items.length).toBeLessThan(EDITS_MAX);
      expect(Math.max(...items.map((i) => i.key.length))).toBeLessThanOrEqual(64);
      // 受け口の確かめも通る（値が合うかはエンジンが見る）
      expect(parseClient(text)).toMatchObject({ ok: true });
    }
  });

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
