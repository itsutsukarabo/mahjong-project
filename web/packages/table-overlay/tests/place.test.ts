// 置き場所の表と、表から矩形を出す関数（GAME_UI §9.19 のテストの案 (2)・(4)）。2D の手がかりの点から §9.10 の矩形が出ること（案 (1)）は、
// 点を返す側の render-2d の fixed.test.ts で確かめる
import { describe, expect, it } from "vitest";
import { type Anchors, GAME_ROWS_2D, type PlaceRow, type Quad, type Rect, SCREEN, SEAT_POSITIONS, SHARED_ROWS_2D, type SeatPos, actionRows2D, centerOf, overTileRow2D, placeOverlays, quadOf, screenFit } from "../src/index";

const overlap = (a: Rect, b: Rect) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.01 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.01;
const all = <T>(f: (p: SeatPos) => T) => Object.fromEntries(SEAT_POSITIONS.map((p) => [p, f(p)])) as Record<SeatPos, T>;

/**
 * 偽の描き手：卓を奥へ傾けた 3D のように、卓の上の枠の角を奥ほど縮めて写した点だけを返す（長方形でない四角形）。
 * 自分の手牌は手前の層（傾けない：GAME_UI §9.19-4）
 */
function tilted(): Anchors {
  const project = ([x, y]: readonly [number, number]): [number, number] => {
    const depth = 1 - y / 1080; // 手前 0・奥 1
    const k = 1 - 0.25 * depth;
    return [960 + (x - 960) * k, 150 + y * 0.72];
  };
  const q = (r: Rect, p: SeatPos): Quad => {
    const a = quadOf(r, p);
    return { so: project(a.so), si: project(a.si), eo: project(a.eo), ei: project(a.ei) };
  };
  const hands: Record<SeatPos, Rect> = { self: { x: 202, y: 933, w: 1260, h: 131 }, right: { x: 1500, y: 60, w: 66, h: 640 }, top: { x: 599, y: 20, w: 722, h: 66 }, left: { x: 354, y: 60, w: 66, h: 640 } };
  return {
    hand: { ...all((p) => q(hands[p], p)), self: quadOf(hands.self, "self") },
    river: all((p) => q({ x: 800, y: 300, w: 300, h: 200 }, p)),
    melds: all((p) => q(hands[p], p)),
    drawn: quadOf({ x: 1500, y: 933, w: 96, h: 131 }, "self"),
    center: q({ x: 801, y: 297, w: 318, h: 318 }, "self"),
    tile: () => null,
  };
}
/** 3D の表の例：2D と同じ形（id・部品）で、ずらしだけが違う */
const ROWS_3D: PlaceRow[] = SHARED_ROWS_2D.map((r) =>
  r.id === "dora" ? { ...r, dx: -30, dy: -180 } : r.id === "sticks" ? { ...r, dx: -30, dy: -78 } : r.id === "plate-right" ? { ...r, dx: 200 } : r.id === "plate-left" ? { ...r, dx: -220, dy: 40 } : r,
);

describe("placement rows", () => {
  it("gives a seat's corners as that seat sees them (start = its left end, outer = its own side)", () => {
    const r = { x: 10, y: 20, w: 30, h: 100 };
    expect(quadOf(r, "left").so).toEqual([10, 20]); // 左の人：理牌の左端は画面の上、自分の側は画面の左
    expect(quadOf(r, "right").so).toEqual([40, 120]);
    expect(quadOf(r, "top").so).toEqual([40, 20]);
    expect(quadOf(r, "self").so).toEqual([10, 120]);
    for (const p of SEAT_POSITIONS) expect(centerOf(quadOf(r, p))).toEqual([25, 70]);
  });

  it("works with a painter that returns slanted quads: the shared boxes stay on the screen and do not overlap", () => {
    const a = tilted();
    const { rects, pushed } = placeOverlays(a, ROWS_3D);
    expect(pushed).toEqual([]);
    const boxes = Object.entries(rects).filter(([, r]) => r.w > 0);
    expect(boxes.map(([id]) => id).sort()).toEqual(["dora", "plate-left", "plate-right", "plate-self", "plate-top", "sticks"]);
    for (const [id, r] of boxes) {
      expect(r.x >= 0 && r.y >= 0 && r.x + r.w <= SCREEN.w && r.y + r.h <= SCREEN.h, id).toBe(true);
      for (const [id2, r2] of boxes) if (id < id2) expect(overlap(r, r2), `${id} × ${id2}`).toBe(false);
    }
  });

  it("keeps every other rectangle when the rows for the human's controls are removed (the stream's table)", () => {
    const a = tilted();
    const game = placeOverlays(a, [...SHARED_ROWS_2D, ...GAME_ROWS_2D, ...actionRows2D(6)]).rects;
    const shared = placeOverlays(a, SHARED_ROWS_2D).rects;
    expect(Object.keys(shared).length).toBe(SHARED_ROWS_2D.length);
    for (const [id, r] of Object.entries(shared)) expect(game[id], id).toEqual(r);
    // 両方で使う行は、対戦だけの行に結び付いていない
    const own = new Set(GAME_ROWS_2D.map((r) => r.id));
    for (const r of SHARED_ROWS_2D) expect(r.ref.of === "box" && own.has(r.ref.id), r.id).toBe(false);
  });

  it("puts a box above the chosen tile, and stops it at the plate and at the box on its right", () => {
    const at = (x: number): Anchors => ({ ...tilted(), tile: (k) => (k === "h:0:1" ? quadOf({ x, y: 933, w: 96, h: 131 }, "self") : null) });
    const rows = [...SHARED_ROWS_2D, ...GAME_ROWS_2D, ...actionRows2D(2), overTileRow2D("nuki", "h:0:1", "action-1")];
    const place = (x: number) => placeOverlays(at(x), rows).rects;
    const mid = place(800);
    expect(mid.nuki).toEqual({ x: 800 + 48 - 66, y: mid.clock!.y, w: 132, h: 52 });
    const left = place(202); // 手牌の左端：自分の札の右で止まる
    expect(left.nuki!.x).toBe(left["plate-self"]!.x + left["plate-self"]!.w + 8);
    const right = place(1500); // ツモ牌：右のボタンの左で止まる
    expect(right.nuki!.x + 132).toBe(right["action-1"]!.x - 8);
    // 描いていない牌なら出さない
    expect(placeOverlays(tilted(), rows).rects.nuki).toBeUndefined();
  });

  it("pushes a box back into the screen and reports it; a row that refers to a later or repeated row is an error", () => {
    const row: PlaceRow = { id: "x", ref: { of: "drawn", at: "ei" }, corner: "tl", dx: 400, dy: 0, w: 100, h: 50 };
    const r = placeOverlays(tilted(), [row]);
    expect(r.pushed).toEqual(["x"]);
    expect(r.rects.x!.x).toBe(SCREEN.w - 100);
    expect(() => placeOverlays(tilted(), actionRows2D(1))).toThrow(/clock/);
    expect(() => placeOverlays(tilted(), [row, row])).toThrow(/twice/);
  });

  it("scales the whole screen by the smaller ratio and splits the rest evenly", () => {
    expect(screenFit(1920, 1080)).toEqual({ scale: 1, left: 0, top: 0 });
    expect(screenFit(1920, 1200)).toEqual({ scale: 1, left: 0, top: 60 });
    const s = screenFit(1280, 800);
    expect(s.scale).toBeCloseTo(2 / 3, 9);
    expect(s.top).toBeCloseTo(40, 9);
    expect(screenFit(2560, 1440).scale).toBeCloseTo(4 / 3, 9);
  });
});
