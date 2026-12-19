// 結果の窓の演出の長さの式（GAME_FRIEND_FLOW §7.2、オーナー 2026-12-19）。期待の数は §7.2 の文から写したもの（コードの定数から作らない）。
// 式は対戦のサーバー（Node）からも呼ぶので、DOM のない所で読めることも守る
// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as tm from "../src/index";
import {
  ALICE_ALL_MAX, ALICE_ENDS, ALICE_MIN_HOLD_MS, ALICE_STEP_MS, ALICE_TOTAL_MS, FEVER_WIN_WAIT, RESULT_WAIT, aliceFullStepMs, aliceStepMs,
  resultWaitMs, showInputOf, showMs, showSteps, stageAt,
} from "../src/result-show";

describe("the numbers moved from render-2d keep their values (the stream's flip does not change)", () => {
  it("7 cells, 3 at each end, 350 ms a cell, 1.2 s in all, 2 s of window before flipping", () => {
    expect([ALICE_ALL_MAX, ALICE_ENDS, ALICE_STEP_MS, ALICE_TOTAL_MS, ALICE_MIN_HOLD_MS]).toEqual([7, 3, 350, 1200, 2000]);
    expect([0, 1, 3, 4, 7].map(aliceStepMs)).toEqual([0, 350, 350, 300, 1200 / 7]);
  });
});

describe("showMs: open 300 + ura 400 each + alice min(160, 2400 / n) each + points 300", () => {
  it("follows §7.2", () => {
    expect(showMs({ ura: 0, alice: 0 })).toBe(600);
    expect(showMs({ ura: 1, alice: 0 })).toBe(1000);
    expect(showMs({ ura: 1, alice: 15 })).toBe(3400); // §7.2 の「約 3.4 秒」
    expect(showMs({ ura: 0, alice: 4 })).toBe(600 + 4 * 160);
    expect(showMs({ ura: 2, alice: 20 })).toBe(600 + 800 + 2400);
    expect([1, 15, 16, 30].map(aliceFullStepMs)).toEqual([160, 160, 150, 80]);
  });
  it("is 0 for a draw and with animation off", () => {
    expect(showMs(null)).toBe(0);
    expect(showMs({ ura: 1, alice: 15 }, { anim: false })).toBe(0);
  });
});

describe("showSteps: the timetable the picture plays", () => {
  it("opens, turns the ura one by one, flips the alice one by one, then shows the points; it ends where showMs says", () => {
    const x = { ura: 2, alice: 3 };
    const s = showSteps(x);
    expect(s).toEqual([
      { at: 0, stage: { ura: 0, alice: 0, done: false } },
      { at: 300, stage: { ura: 1, alice: 0, done: false } },
      { at: 700, stage: { ura: 2, alice: 0, done: false } },
      { at: 1100, stage: { ura: 2, alice: 1, done: false } },
      { at: 1260, stage: { ura: 2, alice: 2, done: false } },
      { at: 1420, stage: { ura: 2, alice: 3, done: false } },
      { at: 1580, stage: { ura: 2, alice: 3, done: true } },
    ]);
    expect(s.at(-1)!.at + 300).toBe(showMs(x));
    expect(stageAt(s, 699)).toEqual({ ura: 1, alice: 0, done: false });
    expect(stageAt(s, 99999)).toEqual({ ura: 2, alice: 3, done: true });
  });
  it("is only the last form for a draw and with animation off", () => {
    expect(showSteps(null)).toEqual([{ at: 0, stage: { ura: 0, alice: 0, done: true } }]);
    expect(showSteps({ ura: 1, alice: 2 }, { anim: false })).toEqual([{ at: 0, stage: { ura: 1, alice: 2, done: true } }]);
  });
});

describe("showInputOf: from the log rows only", () => {
  it("counts the ura indicators and the flipped tiles of a hora; a draw has no show", () => {
    expect(showInputOf({ type: "hora", ura_indicators: ["3s"], alice_flipped: ["1p", "7p", "Pp"] })).toEqual({ ura: 1, alice: 3 });
    expect(showInputOf({ type: "hora", ura_indicators: [] })).toEqual({ ura: 0, alice: 0 });
    expect(showInputOf({ type: "ryukyoku", reason: "exhaustive", tenpai: [true, false, false] })).toBeNull();
    // 卓の状態の result の中の行（type がない）
    expect(showInputOf({ ura_indicators: ["3s", "E"], pai: "5p" })).toEqual({ ura: 2, alice: 0 });
    expect(showInputOf({ reason: "exhaustive", tenpai: [true, false, false] })).toBeNull();
    // めくった牌の欄の名前が変わったとき
    expect(showInputOf({ type: "hora", ura_indicators: [], x_flipped: ["1p"] }, "x_flipped")).toEqual({ ura: 0, alice: 1 });
  });
});

describe("resultWaitMs: show + 2 s for a window that is not the last, show + 5 s + 7 s for the last (③-3)", () => {
  it("adds the windows of a double ron as in §7.2", () => {
    // §7.2 の形（前の窓は 演出 ＋ 2 秒、最後の窓は 演出 ＋ 5 秒 ＋ 7 秒）を、演出 1.0 秒と 2.6 秒の 2 人で
    const two = { ura: 1, alice: 0 }; // 300 + 400 + 300 = 1000
    const three = { ura: 1, alice: 10 }; // 600 + 400 + 1600 = 2600
    expect(resultWaitMs([two, three], RESULT_WAIT)).toEqual({ windows: [1000 + 2000, 2600 + 5000 + 7000], total: 3000 + 14600 });
  });
  it("is 12 s for a draw or a window without show", () => {
    expect(resultWaitMs([null], RESULT_WAIT)).toEqual({ windows: [12000], total: 12000 });
    expect(resultWaitMs([{ ura: 1, alice: 15 }], { ...RESULT_WAIT, anim: false }).total).toBe(12000);
  });
  it("③-4 (a win during fever, no OK) is show + 2 s", () => {
    expect(FEVER_WIN_WAIT).toEqual({ okMs: 2000, gapMs: 2000, spareMs: 0 });
    expect(resultWaitMs([{ ura: 1, alice: 15 }], FEVER_WIN_WAIT).total).toBe(3400 + 2000);
    expect(resultWaitMs([], RESULT_WAIT)).toEqual({ windows: [], total: 0 });
  });
});

describe("Node can read it (game-server calls it): no DOM", () => {
  it("loads the whole package without document or window", () => {
    expect(typeof (globalThis as { document?: unknown }).document).toBe("undefined");
    expect(typeof (globalThis as { window?: unknown }).window).toBe("undefined");
    expect(typeof tm.resultWaitMs).toBe("function");
    expect(tm.resultWaitMs([null], tm.RESULT_WAIT).total).toBe(12000);
  });
  it("no source file of the package names a DOM global", () => {
    const dir = new URL("../src/", import.meta.url);
    const hits = readdirSync(dir)
      .filter((f) => f.endsWith(".ts"))
      .flatMap((f) => (readFileSync(new URL(f, dir), "utf8").match(/\b(document|window|HTMLElement|requestAnimationFrame|getComputedStyle|localStorage)\b/g) ?? []).map((w) => `${f}:${w}`));
    expect(hits).toEqual([]);
  });
});
