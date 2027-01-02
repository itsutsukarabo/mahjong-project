// 抜いた牌の欄（北抜きのある卓の全部。REPLAY_UI §3.1.1、オーナー 2026-12-16 の案 1、Q-配信-12 の答え 2027-01-02）の置き場所は、このファイルだけで決める。
// 画面の形と席の場所 → 何枚ずつ・どこに。描く側（render-2d の table.ts・fixed.ts）は、この表を読んで並べるだけ。
// スマホ・3D で「副露の欄の 2 列分に出す」形などに替えるときは、ここに行を足す・替える（オーナー 2026-12-16 の考え）
import type { PlaceRow } from "./place";

/** フィーバー三麻の欄の枚数（1 萬 4・フィ萬 2・バ萬 2）。描く側は卓ごとの枚数（table-model の nukiCells）を使う。nukiRows の既定 */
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

/** 自分の欄（fixed-self）が 2 段になる卓か：欄の枚数 cells が 1 段の枚数より多い（フィーバー三麻の 8。天鳳三麻の 4 は 1 段） */
export const nukiTwoRows = (cells: number = NUKI_CELLS): boolean => cells > PLACES["fixed-self"].cols;

/**
 * 抜いた牌の欄を出す卓（北抜きのある卓。Q-配信-12 の答え、オーナー 2027-01-02 07:50）の、置き場所の表（SHARED_ROWS_2D・GAME_ROWS_2D・
 * STREAM_ROWS_2D に掛ける）。cells はその卓の欄の枚数（table-model の nukiCells）。欄が 4 枚までの卓は、固定の画面の自分の欄を今の北の
 * 置き場に 2 × 2 で積み（render-2d の fixed.ts、Q-配信-13 の答え B、オーナー 2027-01-02 10:50）、ONE_ROW_MOVED の行だけを動かす。北抜きのない卓では掛けない
 */
export const nukiRows = (rows: readonly PlaceRow[], cells: number = NUKI_CELLS): PlaceRow[] =>
  rows.map((r) => ((nukiTwoRows(cells) || ONE_ROW_MOVED.has(r.id)) && MOVED[r.id] ? MOVED[r.id]!(r) : r));

/**
 * 欄が 4 枚までの卓でも動かす行（Q-配信-14 の答え ア、オーナー 2027-01-02 11:10）：上の席の欄（帯の続きに 4 マス）が左の席の札に当たるので、
 * これだけフィーバー三麻と同じに動かす。自分の欄（今の北の置き場に 2 × 2）の上の段は配信の学習の欄に当たるが、学習の欄は動かさず、配信の固定
 * レイアウトの時だけ自分の欄の牌を学習の欄の下に入る大きさにする（render-2d の FixedOptions.selfNukiTop、Q-配信-15 の答え い、オーナー 2027-01-02
 * 14:15：天鳳三麻の配信で学習の出来事と言葉の説明を減らさない）。持ち時間・隅の表示・状況の行も動かさない
 */
const ONE_ROW_MOVED: ReadonlySet<string> = new Set(["plate-left"]);
