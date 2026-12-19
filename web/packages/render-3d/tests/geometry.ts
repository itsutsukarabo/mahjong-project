// テストの道具：凸な四角形どうし・四角形と長方形の重なり（分離軸）
import type { Point, Quad, Rect } from "@mj/table-overlay";

/** 四角の角を周りの順に（so → eo → ei → si） */
export const ring = (q: Quad): Point[] => [q.so, q.eo, q.ei, q.si];
export const rectRing = (r: Rect): Point[] => [
  [r.x, r.y],
  [r.x + r.w, r.y],
  [r.x + r.w, r.y + r.h],
  [r.x, r.y + r.h],
];

/** 2 つの凸な多角形が、面積を持って（eps より深く）重なるか */
export function polysOverlap(a: Point[], b: Point[], eps = 0.01): boolean {
  for (const poly of [a, b])
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!;
      const q = poly[(i + 1) % poly.length]!;
      const n: Point = [q[1] - p[1], p[0] - q[0]];
      const len = Math.hypot(n[0], n[1]);
      if (len === 0) continue;
      const proj = (ps: Point[]) => ps.map((x) => (x[0] * n[0] + x[1] * n[1]) / len);
      const pa = proj(a);
      const pb = proj(b);
      if (Math.min(Math.max(...pa), Math.max(...pb)) - Math.max(Math.min(...pa), Math.min(...pb)) <= eps) return false;
    }
  return true;
}

export const onScreen = (ps: Point[], w = 1920, h = 1080) => ps.every(([x, y]) => x >= 0 && y >= 0 && x <= w && y <= h);
