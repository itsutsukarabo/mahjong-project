// 置き場所の表から重ねる表示の矩形を出す（GAME_UI §9.19-3）。表はデータだけ：描き方（2D・3D）・画面（対戦・配信）ごとに 1 枚。
import { type Anchors, type Corner, type Point, type Rect, SCREEN, type SeatPos, centerOf } from "./anchors";

/** 箱の角（画面の向き）と真ん中・辺の中央 */
export type BoxPoint = "tl" | "tr" | "bl" | "br" | "center" | "bottom";

/** 結び付ける点 */
export type PointRef =
  | { of: "hand" | "river" | "melds"; pos: SeatPos; at: Corner | "center" }
  | { of: "drawn" | "center"; at: Corner | "center" }
  /** 今描いている牌（placeKey のキー）。描いていなければ、その行の矩形は出さない */
  | { of: "tile"; key: string; at: Corner | "center" }
  /** 表の前の行で決まった箱 */
  | { of: "box"; id: string; at: BoxPoint };

/** 置き場所の表の 1 行：結び付ける点に箱の corner を合わせ、(dx, dy) だけずらす（画面の px。右と下が正） */
export interface PlaceRow {
  id: string;
  ref: PointRef;
  corner: BoxPoint;
  dx: number;
  dy: number;
  /** 箱の大きさ。中身の大きさで決まるもの（大きな文字・結果の窓）は 0 × 0 にして、出てきた点に中身の側で合わせる */
  w: number;
  h: number;
  /** 縦の位置だけ別の点に合わせる（例：選んだ牌の真上で、高さはボタンの段） */
  refY?: PointRef;
  /** 左右の止まる所：箱の左端は left の点 ＋ gap より左へ、右端は right の点 − gap より右へ出ない */
  stop?: { left?: PointRef; right?: PointRef; gap: number };
}

export interface Placed {
  /** id → 矩形（1920×1080 の座標） */
  rects: Record<string, Rect>;
  /** 画面の外に出たので中へ押し戻した行の id。2D の表では起きない（テストで空を確かめる） */
  pushed: string[];
}

const boxPoint = (r: Rect, p: BoxPoint): Point => {
  switch (p) {
    case "tl":
      return [r.x, r.y];
    case "tr":
      return [r.x + r.w, r.y];
    case "bl":
      return [r.x, r.y + r.h];
    case "br":
      return [r.x + r.w, r.y + r.h];
    case "center":
      return [r.x + r.w / 2, r.y + r.h / 2];
    case "bottom":
      return [r.x + r.w / 2, r.y + r.h];
  }
};

function resolve(ref: PointRef, anchors: Anchors, rects: Record<string, Rect>, row: string): Point | null {
  if (ref.of === "box") {
    const b = rects[ref.id];
    if (!b) throw new Error(`placement row "${row}" refers to "${ref.id}", which is not placed before it`);
    return boxPoint(b, ref.at);
  }
  const q = ref.of === "tile" ? anchors.tile(ref.key) : "pos" in ref ? anchors[ref.of][ref.pos] : anchors[ref.of];
  if (!q) return null;
  return ref.at === "center" ? centerOf(q) : q[ref.at];
}

/** 置き場所の表の行を上から順に矩形にする */
export function placeOverlays(anchors: Anchors, rows: readonly PlaceRow[], screen: { w: number; h: number } = SCREEN): Placed {
  const rects: Record<string, Rect> = {};
  const pushed: string[] = [];
  for (const row of rows) {
    if (rects[row.id]) throw new Error(`placement row "${row.id}" appears twice`);
    const p = resolve(row.ref, anchors, rects, row.id);
    const py = row.refY ? resolve(row.refY, anchors, rects, row.id) : p;
    if (!p || !py) continue;
    const [ox, oy] = boxPoint({ x: 0, y: 0, w: row.w, h: row.h }, row.corner);
    let x = p[0] + row.dx - ox;
    let y = py[1] + row.dy - oy;
    if (row.stop) {
      const l = row.stop.left && resolve(row.stop.left, anchors, rects, row.id);
      const r = row.stop.right && resolve(row.stop.right, anchors, rects, row.id);
      if (r) x = Math.min(x, r[0] - row.stop.gap - row.w);
      if (l) x = Math.max(x, l[0] + row.stop.gap);
    }
    const cx = Math.max(0, Math.min(screen.w - row.w, x));
    const cy = Math.max(0, Math.min(screen.h - row.h, y));
    if (cx !== x || cy !== y) pushed.push(row.id);
    x = cx;
    y = cy;
    rects[row.id] = { x, y, w: row.w, h: row.h };
  }
  return { rects, pushed };
}

/** 窓の大きさ（CSS px）に合わせた全体の倍率と、余りの帯の幅（GAME_UI §9.10「倍率」）。left・top は画面の px */
export function screenFit(width: number, height: number, screen: { w: number; h: number } = SCREEN): { scale: number; left: number; top: number } {
  const scale = Math.min(width / screen.w, height / screen.h);
  return { scale, left: (width - screen.w * scale) / 2, top: (height - screen.h * scale) / 2 };
}
