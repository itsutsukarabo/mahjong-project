// 点差の言い方（2026-12-11 オーナーの決定。STREAM_UI §3.2.1）：gap の符号と今の持ち点の差（自分 − 相手）で決める
import { describe, expect, it } from "vitest";
import { gapPhrase, gapText } from "../src/cards";

describe("gapPhrase", () => {
  it("uses the four phrases from the sign of gap and whether we are above or below now", () => {
    expect(gapPhrase("東", 1200, -5000)).toBe("東に 1,200 点詰める");
    expect(gapPhrase("南", 800, 3000)).toBe("南を 800 点引き離す");
    expect(gapPhrase("東", -1200, -5000)).toBe("東に 1,200 点離される");
    expect(gapPhrase("南", -800, 3000)).toBe("南に 800 点詰められる");
  });
  it("same points now: 抜け出す / 抜け出される", () => {
    expect(gapPhrase("西", 500, 0)).toBe("西から 500 点抜け出す");
    expect(gapPhrase("西", -500, 0)).toBe("西に 500 点抜け出される");
  });
  it("a zero gap: 差は変わらない (whatever the standing)", () => {
    expect(gapPhrase("西", 0.4, 3000)).toBe("西との差は変わらない");
    expect(gapPhrase("西", 0, 0)).toBe("西との差は変わらない");
    expect(gapPhrase("西", -0.4, -3000)).toBe("西との差は変わらない");
  });
  it("overtaking: a gap larger than the current deficit is 逆転; exactly equal is still 詰める (level, not ahead)", () => {
    expect(gapPhrase("東", 6000, -5000)).toBe("東を逆転（6,000 点詰める）");
    expect(gapPhrase("東", 5000, -5000)).toBe("東に 5,000 点詰める");
  });
  it("being overtaken: a negative gap larger than the current lead is 逆転される", () => {
    expect(gapPhrase("南", -4000, 3000)).toBe("南に逆転される（4,000 点詰められる）");
    expect(gapPhrase("南", -3000, 3000)).toBe("南に 3,000 点詰められる");
  });
});

// 2026-12-18 オーナー：印は自分にとっての得・損（持ち点の上下では変わらない）。▲▼ と符号は使わない
describe("gapText", () => {
  it("得 for a positive gap, 損 for a negative one, ±0 when it rounds to zero", () => {
    expect(gapText(754)).toBe("得754");
    expect(gapText(-975)).toBe("損975");
    expect(gapText(12345.6)).toBe("得12,346");
    expect(gapText(0)).toBe("±0");
    expect(gapText(0.4)).toBe("±0");
    expect(gapText(-0.4)).toBe("±0");
    expect(gapText(-0.6)).toBe("損1");
  });
});
