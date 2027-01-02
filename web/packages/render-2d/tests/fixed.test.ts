// 固定レイアウト（GAME_UI §9.10）：2D の手がかりの点と対戦の表から、§9.10 の矩形がそのまま出る（§9.19 のテストの案 (1)。1px も違わない）。
// 期待の数字は §9.10 の表から写したもの（コードの定数から作らない）。描いた DOM との比べは apps/replay の tests/fixed.spec.ts
import { describe, expect, it } from "vitest";
import { GAME_ROWS_2D, type Rect, SHARED_ROWS_2D, STREAM_ROWS_2D, actionRows2D, placeOverlays } from "@mj/table-overlay";
import { FIXED_2D, fixedAnchors, seatPosOf, selfNukiTileW } from "../src/fixed";
import { relPos, tileH } from "../src/layout";

const DOC: Record<string, [number, number, number, number]> = {
  dora: [55, 10, 264, 93],
  sticks: [55, 109, 264, 34],
  "auto-0": [55, 151, 264, 52],
  "auto-1": [55, 209, 264, 52],
  "auto-2": [55, 267, 264, 52],
  "auto-3": [55, 325, 264, 52],
  "plate-left": [327, 10, 190, 56],
  "plate-top": [1329, 10, 190, 56],
  "plate-right": [1403, 740, 190, 56],
  settings: [1601, 10, 130, 48],
  exit: [1739, 10, 130, 48],
  "plate-self": [202, 840, 190, 52],
  clock: [1426, 840, 170, 52],
};
const tuple = (r: Rect) => [r.x, r.y, r.w, r.h];

describe("fixed layout (1920×1080)", () => {
  it("places every overlay exactly where GAME_UI §9.10 says, with nothing pushed back into the screen", () => {
    const { rects, pushed } = placeOverlays(fixedAnchors(), [...SHARED_ROWS_2D, ...GAME_ROWS_2D, ...actionRows2D(6)]);
    for (const [id, want] of Object.entries(DOC)) expect(tuple(rects[id]!), id).toEqual(want);
    expect(pushed).toEqual([]);
    // ボタン 6 個でも左端は x 586（§9.3）
    expect(tuple(rects["action-5"]!)).toEqual([586, 840, 132, 52]);
    expect(tuple(rects["action-0"]!)).toEqual([1286, 840, 132, 52]);
    // 大きな文字は河の真ん中、結果の窓は中央の板の真ん中
    expect([rects["shout-self"]!.x, rects["shout-self"]!.y]).toEqual([960, 725.5]);
    expect([rects.result!.x, rects.result!.y]).toEqual([960, 456]);
  });

  it("no overlay overlaps another overlay, a hand strip, a river (with its 10-tile third row) or the centre", () => {
    const { rects } = placeOverlays(fixedAnchors(), [...SHARED_ROWS_2D, ...GAME_ROWS_2D, ...actionRows2D(6)]);
    const boxes: [string, Rect][] = Object.entries(rects).filter(([, r]) => r.w > 0);
    for (const g of ["hand", "river", "riverExt"] as const) for (const [p, r] of Object.entries(FIXED_2D[g])) boxes.push([`${g}-${p}`, r]);
    boxes.push(["drawn", FIXED_2D.drawn], ["center", FIXED_2D.center]);
    const bad: string[] = [];
    boxes.forEach(([a, r], i) => {
      if (r.x < 0 || r.y < 0 || r.x + r.w > 1920 || r.y + r.h > 1080) bad.push(`${a} outside`);
      for (const [b, q] of boxes.slice(i + 1)) if (Math.min(r.x + r.w, q.x + q.w) > Math.max(r.x, q.x) && Math.min(r.y + r.h, q.y + q.h) > Math.max(r.y, q.y)) bad.push(`${a} × ${b}`);
    });
    expect(bad).toEqual([]);
  });

  it("places the stream's own boxes where GAME_UI §9.20 says (cards, learning panel, status row, corner), overlapping nothing", () => {
    const { rects, pushed } = placeOverlays(fixedAnchors(), [...SHARED_ROWS_2D, ...STREAM_ROWS_2D]);
    const want: Record<string, [number, number, number, number]> = {
      "card-a": [10, 151, 309, 336], "card-b": [10, 495, 309, 336], "card-c": [1601, 10, 309, 336], learn: [1601, 354, 309, 534],
      status: [400, 840, 1018, 52], corner: [1426, 840, 170, 52],
    };
    for (const [id, w] of Object.entries(want)) expect(tuple(rects[id]!), id).toEqual(w);
    expect(pushed).toEqual([]);
    const boxes: [string, Rect][] = Object.entries(rects).filter(([, r]) => r.w > 0);
    for (const g of ["hand", "river", "riverExt"] as const) for (const [p, r] of Object.entries(FIXED_2D[g])) boxes.push([`${g}-${p}`, r]);
    boxes.push(["drawn", FIXED_2D.drawn], ["center", FIXED_2D.center]);
    const bad: string[] = [];
    boxes.forEach(([a, r], i) => {
      if (r.x < 0 || r.y < 0 || r.x + r.w > 1920 || r.y + r.h > 1080) bad.push(`${a} outside`);
      for (const [b, q] of boxes.slice(i + 1)) if (Math.min(r.x + r.w, q.x + q.w) > Math.max(r.x, q.x) && Math.min(r.y + r.h, q.y + q.h) > Math.max(r.y, q.y)) bad.push(`${a} × ${b}`);
    });
    expect(bad).toEqual([]);
  });

  it("uses the decided tile sizes (hand 96, melds 84, river 49, opponents 38 and 33)", () => {
    expect(FIXED_2D.sizes).toEqual({ hand: 96, meld: 84, river: 49, opponent: 38, opponentMeld: 33, dora: 52 });
    expect([96, 84, 49, 38, 33].map(tileH)).toEqual([131, 114, 67, 52, 45]);
  });

  it("seats three players at the four places of a 4-player table; the empty place is north's (left, top, right)", () => {
    const places = (view: number) => [0, 1, 2].map((s) => seatPosOf(s, view, 3));
    expect(places(0)).toEqual(["self", "right", "top"]);
    expect(places(1)).toEqual(["left", "self", "right"]);
    expect(places(2)).toEqual(["top", "left", "self"]);
    // 今までの画面（既定）は、三麻ではいつも上を空ける
    for (const v of [0, 1, 2]) expect([0, 1, 2].map((s) => relPos(s, v, 3))).not.toContain(2);
    for (const v of [0, 1, 2, 3]) for (const s of [0, 1, 2, 3]) expect(relPos(s, v, 4, "four")).toBe(relPos(s, v, 4));
  });

  it("returns the same anchors whatever is on the table (only tile() depends on what is drawn)", () => {
    const { tile: _a, ...a } = fixedAnchors();
    const { tile: _b, ...b } = fixedAnchors(() => null);
    expect(a).toEqual(b);
    // 晒した牌の始まりの枠：自分はツモ牌の 9px 右から x 1718 まで（§9.10）
    expect(a.melds.self.so).toEqual([1605, 1064]);
    expect(a.melds.self.ei).toEqual([1718, 950]);
  });
});

// 配信の固定レイアウトの、欄が 4 枚までの卓の自分の欄（Q-配信-15 の答え い、オーナー 2027-01-02 14:15）：学習の欄（§9.20、下の端 888）は動かさず、
// 今の北の置き場に 2 段で積む欄の牌を、欄の下の端（手牌の枠の下の端 1064）から学習の欄の下の端までに入る大きさにする。寸法は空いている所から決まる
describe("selfNukiTileW", () => {
  const learnBottom = (() => {
    const r = placeOverlays(fixedAnchors(), [...SHARED_ROWS_2D, ...STREAM_ROWS_2D]).rects.learn!;
    return r.y + r.h;
  })();
  it("fits two rows of the self pull panel between the stream's learning panel (bottom 888) and the hand's bottom (1064)", () => {
    expect(learnBottom).toBe(888);
    for (const cells of [3, 4]) {
      const w = selfNukiTileW(cells, learnBottom);
      expect(2 * tileH(w)).toBeLessThanOrEqual(1064 - 888);
      expect(2 * tileH(w + 1)).toBeGreaterThan(1064 - 888);
      expect([w, tileH(w)]).toEqual([65, 88]);
    }
  });
  it("keeps the meld size when nothing is above (the game screen) or one row fits (one place)", () => {
    expect(selfNukiTileW(4, undefined)).toBe(FIXED_2D.sizes.meld);
    expect(selfNukiTileW(1, learnBottom)).toBe(FIXED_2D.sizes.meld);
    expect(selfNukiTileW(4, 0)).toBe(FIXED_2D.sizes.meld);
  });
  it("follows the room it is given, not a fixed size", () => {
    expect(tileH(selfNukiTileW(4, 900)) * 2).toBeLessThanOrEqual(164);
    expect(selfNukiTileW(4, 900)).toBeLessThan(selfNukiTileW(4, 888));
  });
});
