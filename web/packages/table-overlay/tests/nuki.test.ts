// 抜いた牌の欄のための置き場所の表の動かし方（src/nuki.ts。Q-配信-12〜14 の答え、オーナー 2027-01-02）
import { describe, expect, it } from "vitest";
import { GAME_ROWS_2D, type PlaceRow, SHARED_ROWS_2D, STREAM_ROWS_2D, nukiRows, nukiTwoRows } from "../src/index";

const ROWS: readonly PlaceRow[] = [...SHARED_ROWS_2D, ...GAME_ROWS_2D, ...STREAM_ROWS_2D];
const changed = (cells: number) => {
  const got = nukiRows(ROWS, cells);
  return ROWS.filter((r, i) => JSON.stringify(r) !== JSON.stringify(got[i])).map((r) => r.id).sort();
};

describe("nukiRows", () => {
  it("a table of 8 places (fever sanma) moves the left plate, the clock, the corner, the status row and the learning panel", () => {
    expect(nukiTwoRows(8)).toBe(true);
    expect(changed(8)).toEqual(["clock", "corner", "learn", "plate-left", "status"]);
  });
  it("a table of up to 4 places (tenhou sanma) moves only the left plate, the same way, and keeps the learning panel (Q-stream-15 i)", () => {
    expect(nukiTwoRows(4)).toBe(false);
    expect(changed(4)).toEqual(["plate-left"]);
    const four = nukiRows(ROWS, 4);
    const eight = nukiRows(ROWS, 8);
    expect(four.find((r) => r.id === "plate-left")).toEqual(eight.find((r) => r.id === "plate-left"));
    expect(four.find((r) => r.id === "learn")).toEqual(ROWS.find((r) => r.id === "learn"));
  });
});
