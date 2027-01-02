// 対戦の画面の固定レイアウト（GAME_UI §9.3・§9.8・§9.10・§9.19）：全体の倍率と、対戦だけの部品（アクションのボタン・自動の設定・設定・退出）を、
// 置き場所の表（@mj/table-overlay）から出た矩形に置く。矩形の数字はここに書かない。卓の DOM の class も読まない。
import { nukiCellsNow, nukiTable } from "@mj/render-2d";
import { rows3d } from "@mj/render-3d";
import { modelLabel } from "@mj/table-model";
import { GAME_LOCAL_ROWS_2D, NARROW_WHEN_FULL, WIDE_BUTTON } from "./rows";
import { type Anchors, BUTTON, GAME_ROWS_2D, type PlaceRow, type Quad, type Rect, SCREEN, SHARED_ROWS_2D, actionRows2D, nukiRows, overTileRow2D, placeOverlays, plateId, quadOf, screenFit } from "@mj/table-overlay";

/** 対戦の表（ボタンの行を除く）：両方の画面で使う行 ＋ 対戦だけの行 ＋ 対戦の側に置いた行（rows.ts） */
const ROWS: readonly PlaceRow[] = [...SHARED_ROWS_2D, ...GAME_ROWS_2D, ...GAME_LOCAL_ROWS_2D];
const ROWS_3D = rows3d(ROWS);
/**
 * 北抜きのある卓（抜いた牌の欄、REPLAY_UI §3.1.1。Q-配信-12〜14 の答え、オーナー 2027-01-02）の表を、欄の枚数ごとに：左の札（と 8 枚の卓では
 * 持ち時間）が、欄に当たらない所へ動く。[2D, 3D]
 */
const NUKI_ROWS = new Map<number, readonly [readonly PlaceRow[], readonly PlaceRow[]]>();
const nukiRowsFor = (cells: number) => {
  let r = NUKI_ROWS.get(cells);
  if (!r) {
    const rows = nukiRows(ROWS, cells);
    r = [rows, rows3d(rows)];
    NUKI_ROWS.set(cells, r);
  }
  return r;
};
/** 3D の卓を描いているか（GAME_UI §10.3.7 の D1b。game.html?view=3d で WebGL が使えた時だけ。置き場所の表が 3D の行になる） */
let view3d = false;
export const useView3d = (on: boolean): void => void (view3d = on);
/** 今の卓（useTableRules に渡したルール）の表 */
export const gameRows = (): readonly PlaceRow[] => (nukiTable() ? nukiRowsFor(nukiCellsNow())[view3d ? 1 : 0] : view3d ? ROWS_3D : ROWS);
/** ボタンを出せる数の上限（自分の札に当たらない数） */
export const MAX_ACTIONS = 7;

/**
 * 字の下限（実際の画素。GAME_UI §9.22、オーナーの決定 2026-12-14）。描かれる字の大きさ＝ CSS の px × 全体の倍率 × devicePixelRatio が
 * これより小さくならないようにする。オーナーが写しを見て変えることがあるので、この 1 か所だけに書く
 */
export const MIN_TEXT_PX = 12;

/**
 * 画面の座標（1920×1080 の CSS px）で、字の下限に当たる大きさ。`font-size: max(元の値, var(--mj-min-font, 0px))` に使う。
 * 倍率 0.667・拡大なしで 18px、倍率 0.667・125% で 14.4px、1920×1080・拡大なしで 12px
 */
export function minFontPx(scale: number, dpr: number): number {
  return MIN_TEXT_PX / (scale * (dpr > 0 ? dpr : 1));
}

/**
 * 窓の大きさ。window.innerWidth は使わない：スマホでは、はみ出した中身まで入れた広さになり（見えている幅 863 に対して 1456）、画面が切れる。
 * 根の要素の clientWidth・clientHeight は、はみ出しに関わらず見えている広さ（PC では innerWidth と同じ。巻き物の棒は出さない作り）
 */
export function windowSize(): [w: number, h: number] {
  const e = document.documentElement;
  return [e.clientWidth, e.clientHeight];
}

/** 1920×1080 の画面（screen）を、窓の真ん中に同じ倍率で置く。字の下限を CSS の変数 `--mj-fit-px` に置く。倍率を返す */
export function fitScreen(screen: HTMLElement): number {
  const { scale, left, top } = screenFit(...windowSize());
  screen.style.setProperty("zoom", String(scale));
  screen.style.setProperty("--mj-fit-px", `${minFontPx(scale, window.devicePixelRatio).toFixed(3)}px`);
  screen.style.left = `${left / scale}px`;
  screen.style.top = `${top / scale}px`;
  return scale;
}

export function placeAtRect(e: HTMLElement, r: Rect): void {
  e.style.left = `${r.x}px`;
  e.style.top = `${r.y}px`;
  e.style.width = `${r.w}px`;
  e.style.height = `${r.h}px`;
}

/**
 * 右上の 3 つのボタンの字と、字に合わせた一番小さい大きさ（Q-対戦-6 の答え a、オーナー 2026-12-31）。字は `max(font, 字の下限)`、
 * 幅はそれぞれの字の数（ルール 3・設定 2・退出 2。em）＋枠と少しの余り（6px：枠 2px の左右と、字の幅の丸めの分）、高さは 1 行（em）＋同じ 6px。
 * game.html の `#rulesBtn`・`#settings`・`#exit` の min-width・min-height と同じ値
 */
export const TOP_BUTTON = { font: 20, wEm: [3, 2, 2], hEm: 1.5, edge: 6 } as const;

/**
 * 右上の並び（GAME_UI §9.27、オーナー 2026-12-30）：置き場所の表の「設定」「退出」の 2 つの枠（左の端から右の端まで）に、
 * 「ルール」「設定」「退出」の 3 つを同じ幅・同じ間で並べる。間は表の 2 つの枠の間のまま。
 * minFont（画面の座標の字の下限、minFontPx）で字が大きくなり枠に入らない時は、それぞれを字に合わせて伸ばし（幅は字の数で違う）、
 * 右の端はそのままで左へ伸ばす（Q-対戦-6 の答え a。PC の 3 つの大きさでは伸びない。3 つを同じ幅にすると、3D の三麻の 667×375 で上の席の札に届く）
 */
export function topButtons(settings: Rect, exit: Rect, minFont = 0): { rules: Rect; settings: Rect; exit: Rect } {
  const gap = exit.x - (settings.x + settings.w);
  const right = exit.x + exit.w;
  const even = (right - settings.x - 2 * gap) / 3;
  const f = Math.max(TOP_BUTTON.font, minFont);
  const ws = TOP_BUTTON.wEm.map((em) => Math.max(even, em * f + TOP_BUTTON.edge));
  const h = Math.max(settings.h, TOP_BUTTON.hEm * f + TOP_BUTTON.edge);
  const [rules, set, ex] = ws as [number, number, number];
  const exitX = right - ex;
  const setX = exitX - gap - set;
  return { rules: { x: setX - gap - rules, y: settings.y, w: rules, h }, settings: { x: setX, y: settings.y, w: set, h }, exit: { x: exitX, y: settings.y, w: ex, h } };
}

/** ボタンの幅（左から右へ。kinds はボタンの種類） */
export function buttonWidths(kinds: readonly string[]): number[] {
  const full = kinds.length >= MAX_ACTIONS && kinds.some((k) => k in WIDE_BUTTON);
  return kinds.map((k) => WIDE_BUTTON[k] ?? (full ? NARROW_WHEN_FULL[k] : undefined) ?? BUTTON.w);
}

/** ボタンの矩形（左から右へ。持ち時間の左に右づめ。kinds はボタンの種類）と、段の空いた所（自分の札とボタンの間。案内の文の場所） */
export function actionRects(anchors: Anchors, kinds: readonly string[]): { buttons: Rect[]; rest: Rect; pushed: string[] } {
  const count = kinds.length;
  const widths = buttonWidths(kinds);
  // 表の行は右から（action-0 が持ち時間の隣）
  const { rects, pushed } = placeOverlays(anchors, [...gameRows(), ...actionRows2D(count).map((r, i) => ({ ...r, w: widths[count - 1 - i]! }))]);
  const buttons = Array.from({ length: count }, (_, i) => rects[`action-${count - 1 - i}`]!);
  const plate = rects[plateId("self")]!;
  const gap = 8;
  const x = plate.x + plate.w + gap;
  return { buttons, rest: { x, y: plate.y, w: (buttons[0] ?? rects.clock!).x - gap - x, h: plate.h }, pushed };
}

/**
 * 選ぶモードの「抜き」の矩形：選んだ牌たちの中心の真上、高さはアクションの段。左は自分の札、右は count 個のボタンの左で止まる（§9.1 B）。
 * 選んだ牌が描かれていなければ null
 */
export function overPickedRect(anchors: Anchors, keys: readonly string[], count: number): Rect | null {
  const quads = keys.map((k) => anchors.tile(k)).filter((q): q is Quad => q !== null);
  if (quads.length === 0) return null;
  const ps = quads.flatMap((q) => [q.so, q.si, q.eo, q.ei]);
  const xs = ps.map((p) => p[0]);
  const ys = ps.map((p) => p[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const all = quadOf({ x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }, "self");
  // 表の行は牌 1 枚に結び付く形なので、選んだ牌全部を囲む四角を 1 枚の牌として渡す
  const rows = [...gameRows(), ...actionRows2D(count), overTileRow2D("over", "picked", `action-${count - 1}`)];
  return placeOverlays({ ...anchors, tile: (k) => (k === "picked" ? all : anchors.tile(k)) }, rows).rects.over ?? null;
}

/**
 * 席の名前の見せ方（§8.6-5）：学習したモデルは「AI（s3c u150）」、抽選なら「AI（s3c u150・抽選）」。ほか（あなた・RuleBot）はそのまま。
 * 牌譜には今までどおりの名前（s3c@u150・「（抽選）」）を残す。形は共通の modelLabel（@mj/table-model、配信のセッションの 1d2ad9b）。
 * 対戦では実験の名前をいつも出す（modelLabel の hideRun は使わない）
 */
export function screenName(name: string): string {
  return modelLabel(name) ?? name;
}

export { SCREEN };
