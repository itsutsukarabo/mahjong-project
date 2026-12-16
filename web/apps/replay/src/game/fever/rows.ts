// フィーバーの部品の置き場所の表（GAME_UI §10.1.8、段 A1）。数字はこの表にだけ置き、部品のコード（paint.ts）には書かない（§9.19-3）。
// 対戦の画面だけで使うので、今は対戦の側に置く。配信でもフィーバーを見せるときは @mj/table-overlay の表へ移すのを配信のセッションに頼む（§10.1.8）。
// 札の行（plateId）を参照するので、対戦の表（ROWS）の後ろに足して使う
import { type PlaceRow, type SeatPos, SEAT_POSITIONS, plateId } from "@mj/table-overlay";

export const feverMarkId = (pos: SeatPos): string => `fever-mark-${pos}`;

/**
 * 札の印：札の外の、ほかの部品に当たらない所に付ける（写しで確かめた：GAME_UI §10.1.8）。上の人は札の下の右寄せで、右の人の抜いた牌の欄（REPLAY_UI §3.1.1）の手前まで
 * （左寄せだと右の河の 3 段目の伸びる所にかかる）、左の人は札の下（8 枚の欄の卓では、札は左の手牌の右にある）、右の人は札の下（上は右の手牌にかかる。下は持ち時間の箱まで 44px）、自分は札の上
 */
const MARK = { w: 132, h: 30, gap: 4 } as const;
const MARK_AT: Record<SeatPos, Pick<PlaceRow, "ref" | "corner" | "dx" | "dy">> = {
  self: { ref: { of: "box", id: plateId("self"), at: "tl" }, corner: "bl", dx: 0, dy: -MARK.gap },
  right: { ref: { of: "box", id: plateId("right"), at: "bl" }, corner: "tl", dx: 0, dy: MARK.gap },
  top: { ref: { of: "box", id: plateId("top"), at: "br" }, corner: "tr", dx: -45, dy: MARK.gap },
  left: { ref: { of: "box", id: plateId("left"), at: "bl" }, corner: "tl", dx: 0, dy: MARK.gap },
};
const markRow = (pos: SeatPos): PlaceRow => ({ id: feverMarkId(pos), ...MARK_AT[pos], w: MARK.w, h: MARK.h });

export const FEVER_ROWS_2D: readonly PlaceRow[] = [
  ...SEAT_POSITIONS.map(markRow),
  /** 帯：卓の中央の板の中、残りの枚数と手前の人の点の間（板の 4 辺の点の字に当たらない）。中身の幅で決まるので 0 × 0、点に帯の真ん中を合わせる */
  { id: "fever-band", ref: { of: "center", at: "center" }, corner: "center", dx: 0, dy: 76, w: 0, h: 0 },
  /** 小さな知らせ：右の河の右の縦の空き（右の手牌の左、右の人の抜いた牌の欄の下から、右の札の印の上まで。新しいものを上に積む） */
  { id: "fever-notices", ref: { of: "river", pos: "right", at: "eo" }, corner: "tl", dx: 8, dy: 46, w: 186, h: 354 },
  /** アリスの並び・まとめの結果の窓：卓の真ん中（今の結果の窓と同じ点）。中身の大きさで決まる */
  { id: "fever-alice", ref: { of: "center", at: "center" }, corner: "center", dx: 0, dy: 0, w: 0, h: 0 },
  { id: "fever-summary", ref: { of: "center", at: "center" }, corner: "center", dx: 0, dy: 0, w: 0, h: 0 },
];
