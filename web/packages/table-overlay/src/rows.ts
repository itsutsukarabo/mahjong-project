// 2D の置き場所の表（GAME_UI §9.19-3・§9.10）。数字はここと、2D の卓の寸法の表（@mj/render-2d の fixed.ts）にだけ置く。
// 両方の画面（対戦・配信）で使う行（SHARED_ROWS_2D）と、対戦だけの行（GAME_ROWS_2D。人が操作するもの）を分けて持つ：
// 対戦の表 ＝ 両方 ＋ 対戦だけ、配信の表 ＝ 両方 ＋ 配信だけの行（§9.13・§9.20。移-2 で足す）。3D では同じ形の別の表を足す
import { SEAT_POSITIONS, type SeatPos } from "./anchors";
import type { PlaceRow, PointRef } from "./place";

const handStart = (pos: SeatPos): PointRef => ({ of: "hand", pos, at: "so" });

export const plateId = (pos: SeatPos): string => `plate-${pos}`;
export const shoutId = (pos: SeatPos): string => `shout-${pos}`;

/** 対戦と配信の両方で使う行。id は render-2d の重ねる表示の部品（paintOverlay）が読む名前 */
export const SHARED_ROWS_2D: readonly PlaceRow[] = [
  { id: "dora", ref: handStart("left"), corner: "tr", dx: -8, dy: -64, w: 264, h: 93 },
  { id: "sticks", ref: handStart("left"), corner: "tr", dx: -8, dy: 35, w: 264, h: 34 },
  { id: plateId("left"), ref: handStart("left"), corner: "bl", dx: 0, dy: -8, w: 190, h: 56 },
  { id: plateId("top"), ref: handStart("top"), corner: "tl", dx: 8, dy: 0, w: 190, h: 56 },
  { id: plateId("right"), ref: handStart("right"), corner: "tr", dx: 0, dy: 8, w: 190, h: 56 },
  { id: plateId("self"), ref: { of: "hand", pos: "self", at: "si" }, corner: "bl", dx: 0, dy: -41, w: 190, h: 52 },
  ...SEAT_POSITIONS.map((pos): PlaceRow => ({ id: shoutId(pos), ref: { of: "river", pos, at: "center" }, corner: "center", dx: 0, dy: 0, w: 0, h: 0 })),
  { id: "result", ref: { of: "center", at: "center" }, corner: "center", dx: 0, dy: 0, w: 0, h: 0 },
];

/** 対戦だけの行（配信の表では消す） */
export const GAME_ROWS_2D: readonly PlaceRow[] = [
  ...[0, 1, 2, 3].map((i): PlaceRow => ({ id: `auto-${i}`, ref: handStart("left"), corner: "tr", dx: -8, dy: 77 + 58 * i, w: 264, h: 52 })),
  { id: "settings", ref: { of: "hand", pos: "right", at: "eo" }, corner: "tl", dx: 8, dy: 0, w: 130, h: 48 },
  { id: "exit", ref: { of: "hand", pos: "right", at: "eo" }, corner: "tl", dx: 146, dy: 0, w: 130, h: 48 },
  { id: "clock", ref: { of: "drawn", at: "ei" }, corner: "br", dx: 0, dy: -41, w: 170, h: 52 },
];

export const BUTTON = { w: 132, h: 52, gap: 8 } as const;

/** アクションのボタンの行：持ち時間の左から左へ count 個。action-0 が一番右（スキップ・キャンセル。GAME_UI §9.3） */
export const actionRows2D = (count: number): PlaceRow[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `action-${i}`,
    ref: { of: "box", id: i === 0 ? "clock" : `action-${i - 1}`, at: "tl" },
    corner: "tr",
    dx: -BUTTON.gap,
    dy: 0,
    w: BUTTON.w,
    h: BUTTON.h,
  }));

/**
 * 選ぶモードの「抜き」の行：選んだ牌（placeKey のキー）の真上、高さはボタンの段。左は自分の札の右、右は rightOf の箱（「全抜き」など）の左で止める。
 * rightOf の行より後に置く
 */
export const overTileRow2D = (id: string, key: string, rightOf: string): PlaceRow => ({
  id,
  ref: { of: "tile", key, at: "center" },
  refY: { of: "box", id: "clock", at: "bottom" },
  corner: "bottom",
  dx: 0,
  dy: 0,
  w: BUTTON.w,
  h: BUTTON.h,
  stop: { left: { of: "box", id: plateId("self"), at: "tr" }, right: { of: "box", id: rightOf, at: "tl" }, gap: BUTTON.gap },
});
