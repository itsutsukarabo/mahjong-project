// 抜いた牌の 8 枚の欄（フィーバーなど、北以外も抜く卓。REPLAY_UI §3.1.1、オーナー 2026-12-16 の案 1）の置き場所は、このファイルだけで決める。
// 画面の形と席の場所 → 何枚ずつ・どこに。描く側（render-2d の table.ts・fixed.ts）は、この表を読んで並べるだけ。
// スマホ・3D で「副露の欄の 2 列分に出す」形などに替えるときは、ここに行を足す・替える（オーナー 2026-12-16 の考え）
import type { PlaceRow } from "./place";

/** 欄を取っておく枚数（1 萬 4・フィ萬 2・バ萬 2）。これより多く抜けるルールでは段が増える */
export const NUKI_CELLS = 8;

/** 抜いた牌の欄を置く所：固定レイアウトの 4 つの席の場所と、今の形（横画面）の他家・自分（スマホの縦画面は、まだ今の三麻と同じ 1 枚と枚数） */
export type NukiSpot = "fixed-self" | "fixed-left" | "fixed-right" | "fixed-top" | "today-opponent" | "today-opponent-top" | "today-self" | "today-self-above";

export interface NukiPlace {
  /** 1 段に並べる枚数 */
  cols: number;
  /**
   * - row：副露の隣（北の置き場）から、その席の右の方へ伸ばす。北の置き場の幅は今の三麻のまま（手牌と副露を動かさない）
   * - block：副露の隣に cols 枚分の幅を取り、up は下の段をそろえて上へ、down は上の段をそろえて下へ積む
   * - beside：手牌の帯の隣の列。inner は卓の真ん中の側、outer は外の側
   */
  at: "row" | "block-up" | "block-down" | "beside-inner" | "beside-outer";
  /** beside の、帯の端（その席の右）からの距離（px）。null は、副露のない帯の中身の端にそろえる */
  end?: number | null;
  /** beside の、帯との間（px） */
  gap?: number;
}

const PLACES: Record<NukiSpot, NukiPlace> = {
  "fixed-self": { cols: 4, at: "block-up" },
  // 右の席は、上の席の名前の札（下の端が 66）に当たらないように、左の席より 20px 手前から
  "fixed-left": { cols: 8, at: "beside-inner", end: 45, gap: 4 },
  "fixed-right": { cols: 8, at: "beside-inner", end: 65, gap: 4 },
  // 上の席は、帯と河の間が 8px しかないので、帯の続きに
  "fixed-top": { cols: 8, at: "row" },
  "today-opponent": { cols: 8, at: "beside-outer", end: null, gap: 8 },
  // 四麻の上の席（三麻にはない。オーナー 2026-12-28）：帯の外の側は盤の上の端なので、固定レイアウトの上の席と同じく帯の続きに
  "today-opponent-top": { cols: 8, at: "row" },
  "today-self": { cols: 4, at: "block-down" },
  // 副露を手牌の上の段に置く形（?selfmelds=above）：段の高さが決まっているので 1 段
  "today-self-above": { cols: 8, at: "block-up" },
};

export const nukiPlace = (spot: NukiSpot): NukiPlace => PLACES[spot];

/** 固定レイアウトで、欄のために一緒に動かす箱（案 1）。ほかの行はそのまま */
const MOVED: Record<string, (r: PlaceRow) => PlaceRow> = {
  // 左の席の名前の札：上の席の欄が通るので、左の席の手牌の帯の内側へ
  "plate-left": (r) => ({ ...r, corner: "tl", dx: 70, dy: 10 }),
  // 持ち時間（ボタンの行はその左に続くので一緒に動く）・隅の表示：自分の欄の上の段の左へ
  clock: (r) => ({ ...r, dx: r.dx - 26 }),
  corner: (r) => ({ ...r, dx: r.dx - 26 }),
  // 配信の状況の行：隅の表示が左へ動いた分だけ右の端を詰める（重なると牌譜の名前が隠れる。間は北だけの卓と同じ 8px）
  status: (r) => ({ ...r, w: r.w - 26 }),
  // 配信の学習の欄：自分の欄の上の段（上の端が 836）の上まで
  learn: (r) => ({ ...r, h: r.h - 60 }),
};

/** 8 枚の欄を出す卓の、置き場所の表（SHARED_ROWS_2D・GAME_ROWS_2D・STREAM_ROWS_2D に掛ける）。北だけを抜く卓では掛けない */
export const nukiRows = (rows: readonly PlaceRow[]): PlaceRow[] => rows.map((r) => MOVED[r.id]?.(r) ?? r);
