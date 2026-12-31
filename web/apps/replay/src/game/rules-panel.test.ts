// 対局中のルールのパネルの場所（GAME_UI §9.27、オーナー 2026-12-30：下限 200px・上限 360px、狭ければ重ねる）と、右上の 3 つのボタン
import { screenFit } from "@mj/table-overlay";
import { describe, expect, it } from "vitest";
import { minFontPx, TOP_BUTTON, topButtons } from "./layout";
import { PANEL, panelBox } from "./rules-panel";

// 2D の表の形（1920×1080 の座標。手元の測り 2026-12-29 の 2D：右の空きの左の端 1593 ＝ 右の席の札の右の端）
const RECTS_2D = {
  settings: { x: 1601, y: 10, w: 130, h: 48 },
  exit: { x: 1739, y: 10, w: 130, h: 48 },
  clock: { x: 1426, y: 840, w: 170, h: 52 },
  "plate-right": { x: 1403, y: 740, w: 190, h: 56 },
  // 右上の並びの高さまでの札（帯の上）は、空きを狭めない
  "plate-top": { x: 1329, y: 10, w: 190, h: 56 },
  "auto-0": { x: 56, y: 150, w: 264, h: 52 },
};
// 3D：右の席の札が右に出る（手元の測り 2026-12-29 の 3D 三麻：空きの左の端 1642）
const RECTS_3D = { ...RECTS_2D, settings: { x: 1629, y: 10, w: 130, h: 48 }, exit: { x: 1767, y: 10, w: 130, h: 48 }, "plate-right": { x: 1452, y: 691, w: 190, h: 56 } };

const at = (rects: typeof RECTS_2D, w: number, h: number) => panelBox(rects, screenFit(w, h), [w, h]);

describe("panelBox (GAME_UI 9.27)", () => {
  it("sits right of the table between the top buttons and the clock, as wide as the room up to 360 px", () => {
    expect(at(RECTS_2D, 1920, 1080)).toEqual({ over: false, x: 1601, y: 66, w: 311, h: 766, by: "settings" });
    const b = at(RECTS_2D, 2560, 1440);
    expect([b.over, b.w]).toEqual([false, PANEL.max]);
    // 3D：右の席の札の右から
    expect(at(RECTS_3D, 1920, 1080)).toEqual({ over: false, x: 1650, y: 66, w: 262, h: 766, by: "plate-right" });
  });

  it("goes over the table when the room is under 200 px", () => {
    const small = at(RECTS_2D, 1024, 768);
    expect(small.over).toBe(true);
    expect(small.x + small.w).toBe(1024 - PANEL.gap);
    expect(small.w).toBe(PANEL.max);
    // 1280×720 の 2D は 204.7 px で横、3D は 166.7 px で重ねる
    const a = at(RECTS_2D, 1280, 720);
    expect([a.over, Math.round(a.w * 10) / 10]).toEqual([false, 204.7]);
    expect(at(RECTS_3D, 1280, 720).over).toBe(true);
    // 窓が上限より狭い時は、窓の中に収める
    const tiny = at(RECTS_2D, 300, 200);
    expect([tiny.over, tiny.x, tiny.w]).toEqual([true, PANEL.gap, 300 - 2 * PANEL.gap]);
  });

  it("uses the bar beside the table on a wide window", () => {
    const b = at(RECTS_3D, 2560, 1080);
    expect(b).toEqual({ over: false, x: 320 + 1650, y: 66, w: PANEL.max, h: 766, by: "plate-right" });
  });

  it("a part of the table that reaches into the band pushes it right; one above the band does not", () => {
    const wide = { ...RECTS_2D, nuki: { x: 1610, y: 300, w: 40, h: 100 } };
    expect(at(wide, 1920, 1080)).toMatchObject({ over: false, x: 1658, w: 254, by: "nuki" });
    // 押されて空きが下限より狭くなれば、重ねる形
    const wider = { ...RECTS_2D, nuki: { x: 1700, y: 300, w: 60, h: 100 } };
    expect(at(wider, 1920, 1080).over).toBe(true);
    const above = { ...RECTS_2D, nuki: { x: 1700, y: 0, w: 60, h: 66 } };
    expect(at(above, 1920, 1080).x).toBe(1601);
  });
});

describe("topButtons (GAME_UI 9.27)", () => {
  it("puts ルール・設定・退出 in the two slots of the table, the same width and gap", () => {
    const t = topButtons(RECTS_2D.settings, RECTS_2D.exit);
    expect(t.rules.x).toBe(1601);
    expect(t.exit.x + t.exit.w).toBe(1739 + 130);
    for (const r of [t.rules, t.settings, t.exit]) expect([r.y, r.h, Math.round(r.w * 100) / 100]).toEqual([10, 48, 84]);
    expect(t.settings.x - (t.rules.x + t.rules.w)).toBeCloseTo(8, 9);
    expect(t.exit.x - (t.settings.x + t.settings.w)).toBeCloseTo(8, 9);
  });
  it("does not grow at the PC sizes (the text floor is at most 21.6 px there)", () => {
    for (const s of [1, 2 / 3, 600 / 1080]) expect(topButtons(RECTS_2D.settings, RECTS_2D.exit, minFontPx(s, 1))).toEqual(topButtons(RECTS_2D.settings, RECTS_2D.exit));
  });
  it("grows each to its own words at the text floor at phone sizes, keeping the right end and the gap (Q-対戦-6)", () => {
    const f = minFontPx(375 / 1080, 1);
    const t = topButtons(RECTS_2D.settings, RECTS_2D.exit, f);
    [t.rules, t.settings, t.exit].forEach((r, i) => {
      // 枠に入る方（設定・退出の 2 字）は今の幅 84 のまま
      expect(r.w).toBeCloseTo(Math.max(84, TOP_BUTTON.wEm[i]! * f + TOP_BUTTON.edge), 9);
      expect(r.h).toBeCloseTo(TOP_BUTTON.hEm * f + TOP_BUTTON.edge, 9);
      expect(r.y).toBe(10);
    });
    expect(t.exit.x + t.exit.w).toBeCloseTo(1739 + 130, 9);
    expect(t.settings.x - (t.rules.x + t.rules.w)).toBeCloseTo(8, 9);
    expect(t.rules.w).toBeGreaterThan(84);
    expect(t.rules.x).toBeLessThan(1601);
    // 四麻の上の席の札（1329〜1519）の右に収まる
    expect(t.rules.x).toBeGreaterThan(1329 + 190);
  });
});
