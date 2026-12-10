// 点差の言い方（2026-12-11 オーナー。STREAM_UI §3.2.1）：gap の符号と今の持ち点の上下で決める
import { describe, expect, it } from "vitest";
import { gapPhrase } from "../src/cards";

describe("gapPhrase", () => {
  it("uses the four phrases from the sign of gap and whether we are above or below now", () => {
    expect(gapPhrase("東", 1200, "below")).toBe("東に 1,200 点詰める");
    expect(gapPhrase("南", 800, "above")).toBe("南を 800 点引き離す");
    expect(gapPhrase("東", -1200, "below")).toBe("東に 1,200 点離される");
    expect(gapPhrase("南", -800, "above")).toBe("南に 800 点詰められる");
  });
  it("same points now: 抜け出す / 抜け出される; a zero gap: 差は変わらない", () => {
    expect(gapPhrase("西", 500, "even")).toBe("西から 500 点抜け出す");
    expect(gapPhrase("西", -500, "even")).toBe("西に 500 点抜け出される");
    expect(gapPhrase("西", 0.4, "above")).toBe("西との差は変わらない");
  });
});
