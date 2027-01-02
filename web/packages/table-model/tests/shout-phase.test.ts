// 演出フェーズの表（src/shout-phase.ts、オーナー 2026-12-31。アクションごとの既定の値はオーナー 2027-01-02 15:35）
import { describe, expect, it } from "vitest";
import { ShoutPhase, SHOUT_PHASE_MS, rowPhaseMs, shoutOfRow, shoutPhaseMs } from "../src/shout-phase";

describe("the shout phase table", () => {
  it("holds the owner's lengths (2027-01-02 15:35): reach 500, a win 1000, every other shout 300, and 0 for no shout", () => {
    expect(SHOUT_PHASE_MS).toEqual({ reach: 500, ron: 1000, tsumo: 1000, chi: 300, pon: 300, kan: 300, kita: 300 });
    expect(shoutPhaseMs("reach")).toBe(500);
    expect(shoutPhaseMs("ron")).toBe(1000);
    expect(shoutPhaseMs("tsumo")).toBe(1000);
    for (const k of ["chi", "pon", "kan", "kita"] as const) expect(shoutPhaseMs(k)).toBe(300);
    expect(shoutPhaseMs(null)).toBe(0);
    expect(shoutPhaseMs(undefined)).toBe(0);
  });
  it("a shout followed by another (a kita that starts or doubles the fever: 抜き → フィーバーリーチ) takes the longest of the two", () => {
    expect(shoutPhaseMs({ kind: "kita", then: { kind: "reach" } })).toBe(500);
    expect(shoutPhaseMs({ kind: "kita" })).toBe(300);
    expect(shoutPhaseMs({ kind: "reach" })).toBe(500);
    expect(shoutPhaseMs({ kind: "kita", then: { kind: "reach" } }, { kita: 300, reach: 800 })).toBe(800);
  });
  it("finds the same lengths from log rows: a kita with fever (log 0.9 kita.fever) is a fever start, a reach (with or without fever) is a reach", () => {
    expect(rowPhaseMs({ type: "kita", actor: 0 })).toBe(300);
    expect(rowPhaseMs({ type: "kita", actor: 0, fever: { double: false } })).toBe(500);
    expect(rowPhaseMs({ type: "reach", actor: 0 })).toBe(500);
    expect(rowPhaseMs({ type: "reach", actor: 0, fever: { double: true } })).toBe(500);
    expect(rowPhaseMs({ type: "hora", actor: 0, target: 2 })).toBe(1000);
    expect(rowPhaseMs({ type: "hora", actor: 1, target: 1 })).toBe(1000);
    for (const type of ["pon", "chi", "daiminkan", "ankan", "kakan"]) expect(rowPhaseMs({ type, actor: 0 })).toBe(300);
    expect(rowPhaseMs({ type: "dahai", actor: 0 })).toBe(0);
    expect(rowPhaseMs({ type: "ryukyoku" })).toBe(0);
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
    expect(rowPhaseMs({ type: "hora", actor: 0, target: 2 })).toBe(1000);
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
