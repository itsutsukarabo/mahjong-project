// S2：中央の板の字（DOM の層）を 3D の板へ重ねる射影。長方形の四隅が板を写した四角の四隅へ行き、中の点も板の上の点と同じ所へ行く
import { describe, expect, it } from "vitest";
import { CAMERA_3D, FRAMES_3D, anchors3d, applyHomography, centerCorners, centerFrame, homographyCss, makeCamera, rectToQuad, toWorld } from "../src/index";

describe("the homography of the center plate", () => {
  for (const screen of [
    { w: 1920, h: 1080 },
    { w: 1280, h: 720 },
  ])
    it(`sends the corners and the middle of the 2D plate to the 3D plate (${screen.w}×${screen.h})`, () => {
      const cam = makeCamera(CAMERA_3D, screen);
      const q = anchors3d(null, cam).center;
      const [tl, tr, br, bl] = centerCorners(q);
      const m = rectToQuad(318, 318, tl, tr, br, bl);
      const near = (a: readonly number[], b: readonly number[]) => {
        expect(a[0]!).toBeCloseTo(b[0]!, 6);
        expect(a[1]!).toBeCloseTo(b[1]!, 6);
      };
      near(applyHomography(m, 0, 0), tl);
      near(applyHomography(m, 318, 0), tr);
      near(applyHomography(m, 318, 318), br);
      near(applyHomography(m, 0, 318), bl);
      // 板の真ん中・4 分の 1 の点：射影は遠近で、ただの平行な変形ではない（真ん中は四隅の平均と違う）
      const f = centerFrame();
      for (const [x, y] of [[159, 159], [79.5, 238.5]] as const) {
        const u = f.u0 + (x / 318) * (f.u1 - f.u0);
        const v = f.v0 + (y / 318) * (f.v1 - f.v0);
        near(applyHomography(m, x, y), cam.project(toWorld("self", u, v, FRAMES_3D.centerTop))!);
      }
      // 画面の中にある（カメラの角度で板が外へ出ない）
      for (const p of [tl, tr, br, bl]) {
        expect(p[0]).toBeGreaterThan(0);
        expect(p[0]).toBeLessThan(screen.w);
        expect(p[1]).toBeGreaterThan(0);
        expect(p[1]).toBeLessThan(screen.h);
      }
    });
  it("writes a CSS matrix3d with 16 numbers, and keeps a plain rectangle as a scale and a move", () => {
    const m = rectToQuad(100, 50, [10, 20], [210, 20], [210, 120], [10, 120]);
    expect(m.map((x) => +x.toFixed(9))).toEqual([2, 0, 10, 0, 2, 20, 0, 0, 1]);
    expect(homographyCss(m)).toBe("matrix3d(2,0,0,0,0,2,0,0,0,0,1,0,10,20,0,1)");
  });
});
