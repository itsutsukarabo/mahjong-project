// 3D の中央の板の字（第三段階の S2、Q-第三段階-3 の答え a：DOM の層）：2D と同じ中央の部品（@mj/render-2d の paintCenter）を
// 2D と同じ大きさ（FIXED_2D.center）で作り、CSS の matrix3d で 3D の板を写した四角（anchors3d の center）に重ねる。
// 字は DOM のままなので、テストは 2D と同じく読める。ここは計算だけ（DOM も WebGL も使わない）
import type { Point, Quad } from "@mj/table-overlay";

/**
 * w × h の長方形（左上が 0,0）を、画面の上の四角（左上 tl・右上 tr・右下 br・左下 bl）へ写す射影の行列（3×3、行の順）。
 * 長方形の点 (x, y) は [a·x + b·y + c, d·x + e·y + f] ÷ (g·x + h·y + 1) へ行く
 */
export function rectToQuad(w: number, h: number, tl: Point, tr: Point, br: Point, bl: Point): number[] {
  // 単位の正方形 → 四角（Heckbert の式）
  const [x0, y0] = tl;
  const [x1, y1] = tr;
  const [x2, y2] = br;
  const [x3, y3] = bl;
  const sx = x0 - x1 + x2 - x3;
  const sy = y0 - y1 + y2 - y3;
  let a: number, b: number, d: number, e: number, g: number, hh: number;
  if (Math.abs(sx) < 1e-12 && Math.abs(sy) < 1e-12) {
    [a, b, d, e, g, hh] = [x1 - x0, x3 - x0, y1 - y0, y3 - y0, 0, 0];
  } else {
    const dx1 = x1 - x2;
    const dx2 = x3 - x2;
    const dy1 = y1 - y2;
    const dy2 = y3 - y2;
    const den = dx1 * dy2 - dx2 * dy1;
    g = (sx * dy2 - dx2 * sy) / den;
    hh = (dx1 * sy - sx * dy1) / den;
    a = x1 - x0 + g * x1;
    b = x3 - x0 + hh * x3;
    d = y1 - y0 + g * y1;
    e = y3 - y0 + hh * y3;
  }
  // 長方形の大きさで割る（x/w, y/h を単位の正方形に）
  return [a / w, b / h, x0, d / w, e / h, y0, g / w, hh / h, 1];
}

/** rectToQuad の行列で点を写す（テスト用） */
export function applyHomography(m: readonly number[], x: number, y: number): Point {
  const z = m[6]! * x + m[7]! * y + m[8]!;
  return [(m[0]! * x + m[1]! * y + m[2]!) / z, (m[3]! * x + m[4]! * y + m[5]!) / z];
}

/** 射影の行列を CSS の matrix3d に（transform-origin は 0 0） */
export function homographyCss(m: readonly number[]): string {
  const [a, b, c, d, e, f, g, h, i] = m as [number, number, number, number, number, number, number, number, number];
  // CSS の matrix3d は列の順：x' = a x + b y + c、y' = d x + e y + f、w = g x + h y + i（z はそのまま）
  const v = [a, d, 0, g, b, e, 0, h, 0, 0, 1, 0, c, f, 0, i];
  return `matrix3d(${v.map((x) => +x.toFixed(9)).join(",")})`;
}

/** 自分の席から見た中央の板の四角（anchors3d の center：so 手前左・si 奥左・eo 手前右・ei 奥右）を、画面の左上・右上・右下・左下の順に */
export const centerCorners = (q: Quad): [Point, Point, Point, Point] => [q.si, q.ei, q.eo, q.so];
