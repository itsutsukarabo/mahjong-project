import { describe, expect, it } from "vitest";
import { firstContent, minContent } from "../src/window-size.mjs";

describe("the window size counts real pixels (GAME_UI §9.22, owner 2026-12-14)", () => {
  it("the minimum content is 1280x720 real pixels at each display scale", () => {
    expect(minContent(1)).toEqual({ width: 1280, height: 720 });
    expect(minContent(1.25)).toEqual({ width: 1024, height: 576 });
    expect(minContent(1.5)).toEqual({ width: 854, height: 480 });
    expect(minContent(1.75)).toEqual({ width: 732, height: 412 });
    expect(minContent(2)).toEqual({ width: 640, height: 360 });
    for (const f of [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 3]) {
      const m = minContent(f);
      expect(m.width * f).toBeGreaterThanOrEqual(1280 - 1e-6);
      expect(m.width * f).toBeLessThan(1280 + f);
      expect(m.height * f).toBeGreaterThanOrEqual(720 - 1e-6);
      expect(m.height * f).toBeLessThan(720 + f);
    }
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(minContent(bad)).toEqual({ width: 1280, height: 720 });
  });

  it("the first window is 1280x720 DIP when it fits the work area, and shrinks (not below the minimum) when it does not", () => {
    const frame = { width: 16, height: 39 };
    expect(firstContent(1, { width: 2560, height: 1392 }, frame)).toEqual({ width: 1280, height: 720 });
    // 1920×1080・150%：使える場所は 1280×約 688 DIP（タスクバー 48 実画素の見込み。［推測］）
    expect(firstContent(1.5, { width: 1280, height: 688 }, frame)).toEqual({ width: 1264, height: 649 });
    expect(firstContent(1.5, { width: 800, height: 400 }, frame)).toEqual({ width: 854, height: 480 });
  });
});
