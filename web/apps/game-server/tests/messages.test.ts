// 画面 → サーバーの中身（src/messages.ts）：大きさ・形・知らない種類と欄を拒む、行動は番・判断の番号・選択肢で見る、数の上限
import { describe, expect, it } from "vitest";
import { Budget, checkAct, MESSAGE_MAX_BYTES, parseClient, type Pending } from "../src/messages.ts";

const ok = (m: unknown) => parseClient(JSON.stringify(m));
const KEY = "k".repeat(43);

describe("parseClient", () => {
  it("accepts the six kinds in their shapes", () => {
    for (const m of [
      { type: "hello", protocol: 12, screen: "abc1234" },
      { type: "create", length: "hanchan", seats: [{ kind: "human" }, { kind: "human" }, { kind: "ai", model: "s3c@u150" }], name: "主" },
      { type: "create", length: "single", seats: [{ kind: "human" }, { kind: "ai" }, { kind: "ai", model: null }], name: "主", password: "p" },
      { type: "join", room: "ABCD", name: "友人" },
      { type: "resume", room: "ABCD", seat_key: KEY },
      { type: "act", seat_key: KEY, action: "5p", decision: 3 },
      { type: "next_kyoku", seat_key: KEY },
    ])
      expect(ok(m)).toEqual({ ok: true, msg: m });
  });
  it("refuses the kinds that only the local Worker takes (selfplay, rebuild, verify_model) and unknown kinds", () => {
    for (const type of ["selfplay", "rebuild", "verify_model", "log", "start", "__proto__", "constructor", "toString"]) expect(ok({ type }).ok, type).toBe(false);
    expect(ok({}).ok).toBe(false);
    expect(ok([]).ok).toBe(false);
    expect(ok(null).ok).toBe(false);
  });
  it("refuses fields that are not in the shape — a seat number from the screen above all", () => {
    expect(ok({ type: "act", seat_key: KEY, action: "5p", decision: 3, seat: 1 })).toEqual({ ok: false, error: "unknown field seat" });
    expect(ok({ type: "join", room: "A", name: "a", seat: 0 }).ok).toBe(false);
    expect(ok({ type: "create", length: "single", seats: [{ kind: "human", seat_key: KEY }, { kind: "human" }, { kind: "ai" }], name: "a" }).ok).toBe(false);
  });
  it("refuses wrong types, missing fields, broken JSON and messages over the size limit", () => {
    expect(ok({ type: "act", seat_key: KEY, action: "5p" })).toEqual({ ok: false, error: "missing decision" });
    expect(ok({ type: "act", seat_key: KEY, action: "5p", decision: -1 }).ok).toBe(false);
    expect(ok({ type: "act", seat_key: KEY, action: "5p", decision: 1.5 }).ok).toBe(false);
    expect(ok({ type: "act", seat_key: KEY, action: "", decision: 1 }).ok).toBe(false);
    expect(ok({ type: "act", seat_key: 5, action: "5p", decision: 1 }).ok).toBe(false);
    expect(ok({ type: "hello", protocol: "12", screen: "x" }).ok).toBe(false);
    expect(ok({ type: "create", length: "tonpu", seats: [], name: "a" }).ok).toBe(false);
    expect(parseClient("{").ok).toBe(false);
    const big = JSON.stringify({ type: "join", room: "A", name: "x".repeat(MESSAGE_MAX_BYTES) });
    expect(parseClient(big)).toEqual({ ok: false, error: `too large (${Buffer.byteLength(big)} > ${MESSAGE_MAX_BYTES} bytes)` });
    expect(parseClient(Buffer.from(big)).ok).toBe(false);
  });
});

describe("checkAct", () => {
  const pending = new Map<number, Pending>([[1, { decision: 7, choices: ["5p", "riichi:5p", "tsumo"] }]]);
  it("takes an action from the seat whose turn it is, for the current decision, among the choices", () => {
    expect(checkAct(pending, 1, { action: "5p", decision: 7 })).toBeNull();
  });
  it("refuses another seat (not its turn), an old or future decision number, and an action not among the choices", () => {
    expect(checkAct(pending, 0, { action: "5p", decision: 7 })).toBe("no decision for this seat now");
    expect(checkAct(pending, 1, { action: "5p", decision: 6 })).toMatch(/not the current one/);
    expect(checkAct(pending, 1, { action: "5p", decision: 8 })).toMatch(/not the current one/);
    expect(checkAct(pending, 1, { action: "ron", decision: 7 })).toMatch(/not a choice/);
  });
});

describe("Budget", () => {
  it("allows a burst, then the rate per second", () => {
    let now = 0;
    const b = new Budget(2, 3, () => now);
    expect([b.take(), b.take(), b.take(), b.take()]).toEqual([true, true, true, false]);
    now = 500;
    expect([b.take(), b.take()]).toEqual([true, false]);
  });
});
