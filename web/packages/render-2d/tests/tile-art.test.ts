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

describe("the back of a tile (2026-12-13: plain glossy black)", () => {
  it("is drawn by code: no line, path, text or image on it, only the face, its gloss, its edge and its thickness", () => {
    const back = tileArt("?");
    expect(back).not.toMatch(/<(line|path|text|image|circle|use)\b/);
    expect(back.match(/<rect/g)?.length).toBe(3);
  });

  it("takes its colors and the strength of the gloss from TILE_STYLE, the gloss fading from top to bottom", () => {
    const st = { ...TILE_STYLE, back: "#010203", backGloss: 0.5, backSide: "#040506", backEdge: "#070809" };
    for (const c of ["#010203", "#040506", "#070809"]) expect(tileArt("?", st)).toContain(c);
    const gloss = [...tileArt("?", st).matchAll(/stop-opacity="([\d.]+)"/g)].map((m) => Number(m[1]));
    expect(gloss).toEqual([0.5, 0.175, 0]);
    expect([...tileArt("?", { ...st, backGloss: 0 }).matchAll(/stop-opacity="([\d.]+)"/g)].map((m) => Number(m[1]))).toEqual([0, 0, 0]);
  });
});

describe("tsumogiri dim (TILE_STYLE.tsumogiriDim)", () => {
  it("is set in one place and used by the river and the flash", () => {
    expect(TILE_STYLE.tsumogiriDim).toBe(0.86);
    expect(FLASH_DIM).toBe(TILE_STYLE.tsumogiriDim);
    expect(rendererCss).toContain(`brightness(${TILE_STYLE.tsumogiriDim})`);
  });
});
