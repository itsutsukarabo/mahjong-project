// 3D の卓の上の枠（GAME_UI §10.3.8 (1)）。座標は牌の幅を 1 とし、卓の中央が原点、卓の面が y = 0。
// 席ごとの向き：u はその席の人から見て右（理牌の左端 → 右端）、v はその席の人の方（卓の中央 → 外）。
// 数字は仮（D1）。サンプルで §10.3.8 (2) が決まったら、この表の数字だけを替える
import type { SeatPos } from "@mj/table-overlay";

export type Vec3 = readonly [x: number, y: number, z: number];

/** 牌の大きさ：幅 w・長さ l（寝かせた時の奥行き、立てた時の高さ）・厚み t */
export const TILE = { w: 1, l: 1.3, t: 0.8 } as const;

/** 卓の上の場所の数字（仮）。どの枠も、牌の数によらず動かない */
export const FRAMES_3D = {
  /** 中央の板の半分の幅 */
  center: 3.25,
  /** 中央の板の高さ（寝かせた牌の厚みと同じ台。字の DOM の層をこの高さの面に重ねるので、手前の河の牌の上の面と字が重ならない：S2） */
  centerTop: 0.8,
  /** 河：u0 から 1 段 6 枚、v0 から外へ 3 段。3 段目は lastRow 枚まで右へ伸ばし、それより多いと 4 段目 */
  river: { u0: -3, v0: 3.35, cols: 6, rows: 3, lastRow: 10 },
  /** 他家の手牌の帯：u0〜u1、内側の端が v0（立てた牌） */
  strip: { u0: -12.5, u1: 12.5, v0: 12.6 },
  /**
   * 抜いた牌の欄：帯の右の端に、1 段 cols 枚で、その卓の欄の枚数（table-model の nukiCells、2D と同じ）の段を初めから取っておく（1 段目は帯の上、
   * 2 段目から内側へ）。rows は枚数を渡さない時の段の数（8 枚の欄）。北抜きのない卓（0 枚）は欄を取らず、副露が帯の右の端から並ぶ（S3）
   */
  nuki: { cols: 4, rows: 2 },
  /** 間：手牌の牌の間・ツモ牌の前・副露の間・副露と抜いた牌の欄の間 */
  gap: { tile: 0.02, drawn: 0.3, meld: 0.15, block: 0.3 },
} as const;

/** 卓の上の長方形（その席から見た u・v） */
export interface Frame {
  u0: number;
  u1: number;
  v0: number;
  v1: number;
}

/** 席の場所ごとの u・v の向き（世界の x・z） */
const AXES: Record<SeatPos, { u: readonly [number, number]; v: readonly [number, number] }> = {
  self: { u: [1, 0], v: [0, 1] },
  right: { u: [0, -1], v: [1, 0] },
  top: { u: [-1, 0], v: [0, -1] },
  left: { u: [0, 1], v: [-1, 0] },
};

/** 席から見た (u, v, 高さ) → 世界の点 */
export function toWorld(pos: SeatPos, u: number, v: number, y = 0): Vec3 {
  const a = AXES[pos];
  return [u * a.u[0] + v * a.v[0], y, u * a.u[1] + v * a.v[1]];
}

/** 世界の向きで、席の u の向きの角度（y の軸の回り、ラジアン。描く側が牌を回すのに使う） */
export function yawOf(pos: SeatPos): number {
  const a = AXES[pos].u;
  return Math.atan2(-a[1], a[0]);
}

const { river: R, strip: S, nuki: N } = FRAMES_3D;

/** 河の枠（6 枚 × 3 段。3 段目の伸びは含めない） */
export const riverFrame = (): Frame => ({ u0: R.u0, u1: R.u0 + R.cols * TILE.w + TILE.l - TILE.w, v0: R.v0, v1: R.v0 + R.rows * TILE.l });
/** 他家の手牌の帯（立てた牌の足もと） */
export const stripFrame = (): Frame => ({ u0: S.u0, u1: S.u1, v0: S.v0, v1: S.v0 + TILE.t });
/**
 * 抜いた牌の欄（晒した牌の始まり：副露はこの左へ並ぶ）。cells は欄の枚数（nukiCells）：1 段 min(cells, cols) 枚 × ceil(cells / cols) 段。
 * 0 枚の卓は幅 0（帯の右の端の 1 点。副露の始まりの点として使う）
 */
export const nukiFrame = (cells: number = N.cols * N.rows): Frame => {
  const rows = Math.max(1, Math.ceil(cells / N.cols));
  return { u0: S.u1 - Math.min(cells, N.cols) * TILE.w, u1: S.u1, v0: S.v0 + TILE.l - rows * TILE.l, v1: S.v0 + TILE.l };
};
/** 中央の板 */
export const centerFrame = (): Frame => ({ u0: -FRAMES_3D.center, u1: FRAMES_3D.center, v0: -FRAMES_3D.center, v1: FRAMES_3D.center });
