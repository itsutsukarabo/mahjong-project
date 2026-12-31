// 演出フェーズの表（src/shout-phase.ts、オーナー 2026-12-31）
import { describe, expect, it } from "vitest";
import { ShoutPhase, SHOUT_PHASE_MS, rowPhaseMs, shoutOfRow, shoutPhaseMs } from "../src/shout-phase";

describe("the shout phase table", () => {
  it("is 500 ms for ron and tsumo, and 0 for the other shouts and no shout", () => {
    expect(SHOUT_PHASE_MS).toEqual({ ron: 500, tsumo: 500 });
    expect(shoutPhaseMs("ron")).toBe(500);
    expect(shoutPhaseMs("tsumo")).toBe(500);
    for (const k of ["chi", "pon", "kan", "kita", "reach"] as const) expect(shoutPhaseMs(k)).toBe(0);
    expect(shoutPhaseMs(null)).toBe(0);
  });
  it("reads the length from the table it is given (a new row or a new length changes the wait)", () => {
    expect(shoutPhaseMs("ron", { ron: 1200 })).toBe(1200);
    expect(shoutPhaseMs("pon", { ...SHOUT_PHASE_MS, pon: 300 })).toBe(300);
    expect(rowPhaseMs({ type: "hora", actor: 1, target: 1 }, { tsumo: 800 })).toBe(800);
  });
  it("finds the shout of a log row: hora by actor and target, the calls by their type", () => {
    expect(shoutOfRow({ type: "hora", actor: 0, target: 2 })).toBe("ron");
    expect(shoutOfRow({ type: "hora", actor: 1, target: 1 })).toBe("tsumo");
    expect(shoutOfRow({ type: "pon" })).toBe("pon");
    expect(shoutOfRow({ type: "daiminkan" })).toBe("kan");
    expect(shoutOfRow({ type: "kakan" })).toBe("kan");
    expect(shoutOfRow({ type: "kita" })).toBe("kita");
    expect(shoutOfRow({ type: "reach" })).toBe("reach");
    expect(shoutOfRow({ type: "dahai" })).toBeNull();
    expect(shoutOfRow({ type: "ryukyoku" })).toBeNull();
    expect(rowPhaseMs({ type: "hora", actor: 0, target: 2 })).toBe(500);
    expect(rowPhaseMs({ type: "dahai" })).toBe(0);
  });
});

describe("ShoutPhase", () => {
  it("holds a result for the length of its phase, only for its key", () => {
    const p = new ShoutPhase();
    p.start("k1", 500, 1000);
    expect(p.active("k1", 1000)).toBe(true);
    expect(p.active("k1", 1499)).toBe(true);
    expect(p.left(1200)).toBe(300);
    expect(p.active("k1", 1500)).toBe(false);
    expect(p.active("k2", 1200)).toBe(false);
    expect(p.active(null, 1200)).toBe(false);
  });
  it("does not start for 0 ms, and clear ends it", () => {
    const p = new ShoutPhase();
    p.start("k", 0, 0);
    expect(p.active("k", 0)).toBe(false);
    p.start("k", 500, 0);
    p.clear();
    expect(p.active("k", 10)).toBe(false);
    expect(p.left(10)).toBe(0);
  });
});
