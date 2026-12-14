// 字の下限の式（GAME_UI §9.22）
import { describe, expect, it } from "vitest";
import { MIN_TEXT_PX, minFontPx } from "./layout";

describe("minFontPx (GAME_UI 9.22)", () => {
  it("is the floor in real pixels divided by scale and devicePixelRatio", () => {
    expect(MIN_TEXT_PX).toBe(12);
    expect(minFontPx(1, 1)).toBe(12);
    expect(minFontPx(720 / 1080, 1)).toBeCloseTo(18, 9);
    expect(minFontPx(720 / 1080, 1.25)).toBeCloseTo(14.4, 9);
    expect(minFontPx(1, 1.5)).toBeCloseTo(8, 9);
    // 描かれる大きさ = 下限 × 倍率 × dpr がちょうど MIN_TEXT_PX
    for (const [s, d] of [[0.5, 1], [0.8, 1.25], [2 / 3, 1.5], [4 / 3, 1]]) expect(minFontPx(s!, d!) * s! * d!).toBeCloseTo(MIN_TEXT_PX, 9);
  });
  it("treats a missing devicePixelRatio as 1", () => {
    expect(minFontPx(1, 0)).toBe(12);
  });
});
