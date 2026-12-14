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

/**
 * 配信だけの行（GAME_UI §9.20、2026-12-14。配信の ?layout=fixed）。対戦だけの行（ボタン・自動の設定・設定と退出・持ち時間）は使わず、
 * 消した場所を判断カード・学習の欄・状況の行・隅の表示に使う。カードの順番（どの席のカードをどの枠に置くか）は配信の側が決める
 */
export const STREAM_ROWS_2D: readonly PlaceRow[] = [
  /** 左の上の判断カード（左の人。左が空席なら上の人）：消した自動の設定と、その下の空き */
  { id: "card-a", ref: handStart("left"), corner: "tr", dx: -8, dy: 77, w: 309, h: 336 },
  /** 左の下の判断カード（自分） */
  { id: "card-b", ref: handStart("left"), corner: "tr", dx: -8, dy: 421, w: 309, h: 336 },
  /** 右の判断カード（右の人。右が空席なら上の人）：消した設定・退出と、その下の空き */
  { id: "card-c", ref: { of: "hand", pos: "right", at: "eo" }, corner: "tl", dx: 8, dy: 0, w: 309, h: 336 },
  /** 学習の欄（ページ送り）：右の空き */
  { id: "learn", ref: { of: "hand", pos: "right", at: "eo" }, corner: "tl", dx: 8, dy: 344, w: 309, h: 534 },
  /** 状況の行（選び方・価値・牌に結び付かない候補・今打った局か保存した牌譜か）：消したボタンの段 */
  { id: "status", ref: { of: "hand", pos: "self", at: "si" }, corner: "bl", dx: 198, dy: -41, w: 1018, h: 52 },
  /** 隅の表示（一時停止中・巻き戻し中）：消した持ち時間 */
  { id: "corner", ref: { of: "drawn", at: "ei" }, corner: "br", dx: 0, dy: -41, w: 170, h: 52 },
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
