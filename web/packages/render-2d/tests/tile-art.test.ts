import { FLASH_DIM } from "../src/anim";
import { css as rendererCss } from "../src/style";
import { describe, expect, it } from "vitest";
import { ALL_TILES, TILE_STYLE, tileArt } from "../src/tile-art";
import { GLYPHS } from "../src/tile-glyphs";

describe("tile art (REPLAY_UI 7)", () => {
  it("draws all 34 kinds, the red fives and the back", () => {
    expect(ALL_TILES.length).toBe(34 + 3 + 1);
    for (const t of ALL_TILES) expect(tileArt(t).length, t).toBeGreaterThan(100);
  });

  it("uses no text elements (characters are paths from Noto Serif JP, so every PC draws the same shapes)", () => {
    for (const t of ALL_TILES) expect(tileArt(t), t).not.toContain("<text");
    for (const ch of "一二三四五六七八九萬東南西北發中123456789") expect(GLYPHS[ch]?.d.length, ch).toBeGreaterThan(10);
  });

  it("paints the red fives red and the others in their suit colors", () => {
    expect(tileArt("5mr")).toContain(TILE_STYLE.red);
    expect(tileArt("5pr")).toContain(TILE_STYLE.red);
    expect(tileArt("5sr")).toContain(TILE_STYLE.red);
    expect(tileArt("5p")).not.toContain(TILE_STYLE.red);
    expect(tileArt("3p")).toContain(TILE_STYLE.pin);
    expect(tileArt("3s")).toContain(TILE_STYLE.sou);
    // 筒は輪（circle）、索は棒（rect）：色だけでなく形でも分かれる
    expect(tileArt("4p")).toContain("<circle");
    expect(tileArt("4s")).not.toContain("<circle");
  });

  it("changes every tile from one style setting", () => {
    const st = { ...TILE_STYLE, face: "#123456", faceRed: "#654321", pin: "#abcdef" };
    // 表の地（赤5は赤5の地）
    for (const t of ALL_TILES.filter((x) => x !== "?")) expect(tileArt(t, st), t).toContain(t.endsWith("r") ? "#654321" : "#123456");
    expect(tileArt("7p", st)).toContain("#abcdef");
  });
});

describe("tsumogiri dim (TILE_STYLE.tsumogiriDim)", () => {
  it("is set in one place and used by the river and the flash", () => {
    expect(TILE_STYLE.tsumogiriDim).toBe(0.86);
    expect(FLASH_DIM).toBe(TILE_STYLE.tsumogiriDim);
    expect(rendererCss).toContain(`brightness(${TILE_STYLE.tsumogiriDim})`);
  });
});
