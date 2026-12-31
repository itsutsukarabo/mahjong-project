// 通算成績のタブの鍵（stats-key.ts、GAME_PROTOCOL 第29版・第30版、S1-h）：サーバーと画面が同じ関数を使う
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { flatRules, sha256Hex, tabKey, tabKeyText } from "../src/stats-key";

const full = { table: { length: "single", num_players: 3 }, time: { enabled: true, per_action: 3 }, log_visibility: { ankan: "closed" }, tiles: { red_fives: { m: 0, p: 1 } }, points: { uma: [20, -20] } };

describe("the key of a stats tab", () => {
  it("opens the nesting into dotted keys (arrays stay values)", () => {
    expect(flatRules(full)).toEqual({ "table.length": "single", "table.num_players": 3, "time.enabled": true, "time.per_action": 3, "log_visibility.ankan": "closed", "tiles.red_fives.m": 0, "tiles.red_fives.p": 1, "points.uma": [20, -20] });
  });

  it("is the sorted JSON of every key but time.* and log_visibility.*, hashed: base ':' and the first 12 hex of sha256", async () => {
    const text = tabKeyText(full);
    expect(text).toBe('{"points.uma":[20,-20],"table.length":"single","table.num_players":3,"tiles.red_fives.m":0,"tiles.red_fives.p":1}');
    expect(await tabKey("tenhou-sanma", full)).toBe(`tenhou-sanma:${createHash("sha256").update(text).digest("hex").slice(0, 12)}`);
  });

  it("does not change with the time or the log visibility, nor with the order of the keys; changes with any other value", async () => {
    const a = await tabKey("tenhou-sanma", full);
    expect(await tabKey("tenhou-sanma", { ...full, time: { enabled: false }, log_visibility: {} })).toBe(a);
    expect(await tabKey("tenhou-sanma", { points: full.points, tiles: full.tiles, table: { num_players: 3, length: "single" } })).toBe(a);
    expect(await tabKey("tenhou-sanma", { ...full, tiles: { red_fives: { m: 0, p: 2 } } })).not.toBe(a);
    expect(await tabKey("tenhou-yonma", full)).not.toBe(a);
  });

  it("sha256 is computed here and matches node's for empty, short, block-edge and long texts", () => {
    for (const t of ["", "abc", "a".repeat(55), "a".repeat(56), "a".repeat(64), "通算成績".repeat(300), tabKeyText(full)]) {
      expect(sha256Hex(new TextEncoder().encode(t))).toBe(createHash("sha256").update(t).digest("hex"));
    }
  });

  it("gives the same key where crypto.subtle is missing (a page opened on the LAN over http, as lan.mjs serves it: 2026-12-31 owner)", async () => {
    const want = `fever-sanma:${createHash("sha256").update(tabKeyText(full)).digest("hex").slice(0, 12)}`;
    const subtle = Object.getOwnPropertyDescriptor(globalThis.crypto, "subtle");
    Object.defineProperty(globalThis.crypto, "subtle", { value: undefined, configurable: true });
    try {
      expect(globalThis.crypto.subtle).toBeUndefined();
      expect(await tabKey("fever-sanma", full)).toBe(want);
    } finally {
      if (subtle) Object.defineProperty(globalThis.crypto, "subtle", subtle);
      else delete (globalThis.crypto as { subtle?: unknown }).subtle;
    }
  });
});
