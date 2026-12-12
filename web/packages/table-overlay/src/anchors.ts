// 手がかりの点（GAME_UI §9.19-2）：卓を描く側（2D：@mj/render-2d、3D：まだない）が、1920×1080 の座標で返す。
// 重ねる表示の側は、卓を描く側の中身（DOM の class・3D の物体）を見ずに、この点だけから置き場所を決める。

/** 固定レイアウトの画面の大きさ（GAME_UI §9.10） */
export const SCREEN = { w: 1920, h: 1080 } as const;

/** 画面の上の場所（下・右・上・左）。三麻でも 4 つの場所を使う（空席の所も同じ矩形を返す） */
export type SeatPos = "self" | "right" | "top" | "left";
export const SEAT_POSITIONS: readonly SeatPos[] = ["self", "right", "top", "left"];

export type Point = readonly [x: number, y: number];
/** 席の人から見た角：始まり（理牌の左端）s ・終わり e × 外（その人の側）o ・内（卓の中央の側）i */
export type Corner = "so" | "si" | "eo" | "ei";
/** 枠の 4 つの角。2D は長方形、3D は斜めの四角形 */
export type Quad = Readonly<Record<Corner, Point>>;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * tile のほかは「取っておく枠」の角で、今ある牌の角ではない（ツモ・打牌・鳴きで動かない。空席でも返す）。
 * tile は今描いている牌（キーは @mj/table-model の placeKey）
 */
export interface Anchors {
  /** 手牌の帯。self は手牌 13 枚の枠 */
  hand: Record<SeatPos, Quad>;
  river: Record<SeatPos, Quad>;
  /** 晒した牌の始まり（副露が 1 つもないときの、抜いた北の置き場の枠） */
  melds: Record<SeatPos, Quad>;
  /** 自分のツモ牌の枠（手牌が 14 枚のとき） */
  drawn: Quad;
  center: Quad;
  tile(key: string): Quad | null;
}

/** 長方形の角を、その場所の人から見た名前にする */
export function quadOf(r: Rect, pos: SeatPos): Quad {
  const tl: Point = [r.x, r.y];
  const tr: Point = [r.x + r.w, r.y];
  const bl: Point = [r.x, r.y + r.h];
  const br: Point = [r.x + r.w, r.y + r.h];
  switch (pos) {
    case "self":
      return { so: bl, si: tl, eo: br, ei: tr };
    case "right":
      return { so: br, si: bl, eo: tr, ei: tl };
    case "top":
      return { so: tr, si: br, eo: tl, ei: bl };
    case "left":
      return { so: tl, si: tr, eo: bl, ei: br };
  }
}

/** 4 つの角の真ん中 */
export function centerOf(q: Quad): Point {
  const ps = [q.so, q.si, q.eo, q.ei];
  return [ps.reduce((a, p) => a + p[0], 0) / 4, ps.reduce((a, p) => a + p[1], 0) / 4];
}
