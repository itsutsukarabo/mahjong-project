// 字の下限の式（GAME_UI §9.22）
import { describe, expect, it } from "vitest";
import { MAX_ACTIONS, MIN_TEXT_PX, buttonWidths, minFontPx, screenName } from "./layout";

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

describe("buttonWidths (GAME_UI 10.2.18)", () => {
  it("only the double fever reach is wide; kan and nuki are narrow only when all the slots are used with it", () => {
    const all = ["tsumo", "reach", "feverReach", "doubleReach", "kan", "nuki", "nukiAll"];
    expect(all).toHaveLength(MAX_ACTIONS);
    expect(buttonWidths(all)).toEqual([132, 132, 132, 204, 104, 104, 132]);
    expect(buttonWidths(all.slice(1))).toEqual([132, 132, 204, 132, 132, 132]);
    expect(buttonWidths(["reach", "kan", "nuki"])).toEqual([132, 132, 132]);
  });
});

// 席の名前（§8.6-5）：共通の modelLabel に替えても、出る名前は前の形（自分で組んでいた「AI（実験 u更新・抽選）」）と同じ
describe("screenName (GAME_UI 8.6-5)", () => {
  it("shows the same names as before the switch to modelLabel", () => {
    const table: [string, string][] = [
      ["s3c@u150", "AI（s3c u150）"],
      ["s3c@u150（抽選）", "AI（s3c u150・抽選）"],
      ["s3@u560", "AI（s3 u560）"],
      ["pool@u00100", "AI（pool u100）"],
      ["s3d2b@u0", "AI（s3d2b u0）"],
      ["RuleBot", "RuleBot"],
      ["あなた", "あなた"],
      ["RuleBot（抽選）", "RuleBot（抽選）"],
      ["s3c@150", "s3c@150"],
      ["", ""],
    ];
    for (const [raw, want] of table) expect(screenName(raw), raw).toBe(want);
  });
});
