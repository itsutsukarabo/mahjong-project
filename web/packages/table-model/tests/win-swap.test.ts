// 和了牌の入れ替え（オーナー 2026-12-31 の割り込みの 4）：引いた牌（hora.drawn、LOG_FORMAT の hora の欄）が和了牌（pai）と違う時だけ、2 つを入れ替える。
// 間はルールによらず 1 つの定数（0.5 秒。オーナーの文から写した値）
// @vitest-environment node
import { describe, expect, it } from "vitest";
import { WIN_SWAP_MS, winTiles } from "../src/index";

describe("the win tile swaps with the drawn tile only when they differ", () => {
  it("the interval is 0.5 s", () => {
    expect(WIN_SWAP_MS).toBe(500);
  });
  it("drawn differs from pai: the win tile first, then the drawn one (fever_full kyoku 0, event 85: pai 7sr, drawn Pp)", () => {
    expect(winTiles({ pai: "7sr", drawn: "Pp" })).toEqual(["7sr", "Pp"]);
  });
  it("drawn missing, null or the same as pai: only the win tile", () => {
    expect(winTiles({ pai: "5m" })).toEqual(["5m"]);
    expect(winTiles({ pai: "5m", drawn: null })).toEqual(["5m"]);
    expect(winTiles({ pai: "P", drawn: "P" })).toEqual(["P"]);
  });
});
