// 固定レイアウトの名前の札の字の大きさ（plate-fit.ts、GAME_UI §8.4）：短い名前は 15px、長い名前は小さく、12px より小さくしない。
// 見積もりが実測より小さくならないこと（実測の値は 2026-12-14、1920×1080 の fixed.html。DOM での確かめは apps/replay の tests/fixed.spec.ts）
import { describe, expect, it } from "vitest";
import { PLATE_FONT_MAX, PLATE_FONT_MIN, plateNameSize, textEm } from "../src/plate-fit";

describe("plateNameSize", () => {
  it("keeps short names at 15px, with and without the dealer mark", () => {
    for (const name of ["あなた", "AI（s3c u150）", "席2"]) {
      expect(plateNameSize(name, false), name).toBe(PLATE_FONT_MAX);
      expect(plateNameSize(name, true), name).toBe(PLATE_FONT_MAX);
    }
  });

  it("makes long names smaller, the dealer's more, never below 12px", () => {
    const a = plateNameSize("AI（s3c u1234・抽選）", false);
    const b = plateNameSize("AI（s3c u1234・抽選）", true);
    expect(a).toBeLessThan(PLATE_FONT_MAX);
    expect(b).toBeLessThan(a);
    expect(plateNameSize("とても長い名前の打ち手とても長い名前の打ち手", true)).toBe(PLATE_FONT_MIN);
  });

  it("takes a floor for the font-floor hook (GAME_UI 8.4-13): max(12, floor); no floor keeps 12px", () => {
    const long = "とても長い名前の打ち手とても長い名前の打ち手";
    expect(plateNameSize(long, true, 0)).toBe(PLATE_FONT_MIN);
    expect(plateNameSize(long, true, 10)).toBe(PLATE_FONT_MIN);
    expect(plateNameSize(long, true, 18)).toBe(18);
    // 長さで決まる大きさが下限より大きければそのまま、小さければ下限（＝ CSS の max(--plate-fs, --mj-min-font) と同じ）
    for (const name of ["あなた", "AI（s3c u150）", "AI（s3c u1234・抽選）", long])
      for (const oya of [false, true])
        for (const floor of [0, 12, 13.5, 16, 20]) expect(plateNameSize(name, oya, floor), `${name} ${oya} ${floor}`).toBe(Math.max(plateNameSize(name, oya), floor));
    // 短い名前で下限が 15px を超えたら下限まで上がる
    expect(plateNameSize("あなた", false, 18)).toBe(18);
  });

  it("estimates the width no smaller than measured (16px, weight 600)", () => {
    const measured: [string, number][] = [
      ["あなた", 48.0],
      ["AI（s3 u560・抽選）", 155.0],
      ["AI（s3c u150）", 115.5],
      ["AI（s3c u1234・抽選）", 172.9],
      ["AI（s3d2 u12345・抽選）", 193.7],
    ];
    for (const [name, px] of measured) expect(textEm(name) * 16, name).toBeGreaterThanOrEqual(px);
  });
});
