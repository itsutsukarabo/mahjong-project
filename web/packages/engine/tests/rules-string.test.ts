import { describe, expect, it } from "vitest";
import { packRules, RULES_STRING_HEAD, unpackRules } from "../src/rules-string";

describe("the wrapping of the rules string (GAME_RULES_EDIT §5)", () => {
  it("round trips the JSON, starts with mjr1. and uses only base64url letters", async () => {
    const json = JSON.stringify({ v: 1, base: "tenhou-sanma-v1", edits: { "table.length": "tonpuu", "points.starting": 40000, "yaku.extra_yakuman": ["manzu_honitsu"] } });
    const s = await packRules(json);
    expect(s.startsWith(RULES_STRING_HEAD)).toBe(true);
    expect(s.slice(RULES_STRING_HEAD.length)).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(await unpackRules(`  ${s}\n`)).toEqual({ ok: true, json });
  });

  it("a string with nothing changed is short", async () => {
    const s = await packRules(JSON.stringify({ v: 1, base: "tenhou-sanma-v1", edits: {} }));
    expect(s.length).toBeLessThan(80);
  });

  it("a wrong head, a cut string and foreign letters give one reason", async () => {
    const s = await packRules(JSON.stringify({ v: 1, base: "tenhou-sanma-v1", edits: { "points.starting": 40000 } }));
    expect(await unpackRules("mjr2.abc")).toEqual({ ok: false, reason: expect.stringContaining("文字列の頭が違います") });
    expect(await unpackRules(s.slice(0, s.length - 6))).toEqual({ ok: false, reason: "読めません（途中で切れているかもしれません）" });
    expect(await unpackRules(`${RULES_STRING_HEAD}あいう`)).toEqual({ ok: false, reason: "読めません（途中で切れているかもしれません）" });
    expect(await unpackRules(RULES_STRING_HEAD)).toEqual({ ok: false, reason: "読めません（途中で切れているかもしれません）" });
  });
});
