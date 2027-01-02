// S1（第三段階）：3D の牌の面に張る一枚絵の UV。マスの 1 画素内側で、下が 0。一枚絵にない牌・裏（?）は null
import { describe, expect, it } from "vitest";
import { type TileAtlas, atlasFaceUv, tileFaceSource } from "../src/index";
import { svgTiles } from "../src/tiles";

const atlas = (): TileAtlas => {
  const map: TileAtlas["map"] = { "1m": { x: 0, y: 0, w: 32, h: 43 }, N: { x: 64, y: 43, w: 32, h: 43 } };
  return { up: { width: 320, height: 172 } as HTMLCanvasElement, side: {} as HTMLCanvasElement, cellW: 32, cellH: 43, cols: 10, rows: 4, index: new Map([["1m", 0], ["N", 12]]), map };
};

describe("atlasFaceUv", () => {
  it("gives the cell one pixel inside, with v from the bottom", () => {
    expect(atlasFaceUv(atlas(), "1m")).toEqual([1 / 320, 1 - 42 / 172, 31 / 320, 1 - 1 / 172]);
    expect(atlasFaceUv(atlas(), "N")).toEqual([65 / 320, 1 - 85 / 172, 95 / 320, 1 - 44 / 172]);
  });
  it("is null for the back and for a tile not in the atlas", () => {
    expect(atlasFaceUv(atlas(), "?")).toBe(null);
    expect(atlasFaceUv(atlas(), "7z")).toBe(null);
  });
  it("tileFaceSource uses the largest level of an atlas renderer, and is null for the svg renderer", () => {
    const small = atlas();
    const big = { ...atlas(), up: { width: 640, height: 344 } as HTMLCanvasElement };
    const r = { ...svgTiles, levels: [{ cellW: 32, atlas: small, upUrl: "", sideUrl: "" }, { cellW: 64, atlas: big, upUrl: "", sideUrl: "" }] };
    const src = tileFaceSource(r as never)!;
    expect(src.canvas).toBe(big.up);
    expect(src.uv("1m")![0]).toBe(1 / 640);
    expect(tileFaceSource(svgTiles)).toBe(null);
  });
});
