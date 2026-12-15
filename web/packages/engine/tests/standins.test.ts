import { describe, expect, it } from "vitest";
import { standinsOf } from "../src/standins";

describe("standinsOf (LOG_FORMAT 4.1)", () => {
  it("reads the list as it is, and a log without it as empty", () => {
    const rows = [{ seat: 1, from_decision: 4, after: [0, 9], until: [0, 20], by: "RuleBot", reason: "timeouts" }];
    expect(standinsOf({ standins: rows })).toEqual(rows);
    expect(standinsOf({})).toEqual([]);
  });
  it("reads the one mark of a log of 2026-12-15 as one row", () => {
    expect(standinsOf({ standin: { seat: 0, from_decision: 12, after: [0, 31], by: "RuleBot" } })).toEqual([
      { seat: 0, from_decision: 12, after: [0, 31], until: null, by: "RuleBot", reason: "record_end" },
    ]);
  });
});
