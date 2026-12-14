// 対戦の画面の固定レイアウト（GAME_UI §9.3・§9.8・§9.10・§9.19）：全体の倍率と、対戦だけの部品（アクションのボタン・自動の設定・設定・退出）を、
// 置き場所の表（@mj/table-overlay）から出た矩形に置く。矩形の数字はここに書かない。卓の DOM の class も読まない。
import { parseModelName } from "@mj/table-model";
import { type Anchors, GAME_ROWS_2D, type PlaceRow, type Quad, type Rect, SCREEN, SHARED_ROWS_2D, actionRows2D, overTileRow2D, placeOverlays, plateId, quadOf, screenFit } from "@mj/table-overlay";

/** 対戦の表（ボタンの行を除く）：両方の画面で使う行 ＋ 対戦だけの行 */
export const ROWS: readonly PlaceRow[] = [...SHARED_ROWS_2D, ...GAME_ROWS_2D];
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

/** 1920×1080 の画面（screen）を、窓の真ん中に同じ倍率で置く。字の下限を CSS の変数 `--mj-fit-px` に置く。倍率を返す */
export function fitScreen(screen: HTMLElement): number {
  const { scale, left, top } = screenFit(window.innerWidth, window.innerHeight);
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

/** ボタンの矩形（左から右へ。持ち時間の左に右づめ）と、段の空いた所（自分の札とボタンの間。案内の文の場所） */
export function actionRects(anchors: Anchors, count: number): { buttons: Rect[]; rest: Rect; pushed: string[] } {
  const { rects, pushed } = placeOverlays(anchors, [...ROWS, ...actionRows2D(count)]);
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
  const rows = [...ROWS, ...actionRows2D(count), overTileRow2D("over", "picked", `action-${count - 1}`)];
  return placeOverlays({ ...anchors, tile: (k) => (k === "picked" ? all : anchors.tile(k)) }, rows).rects.over ?? null;
}

/**
 * 席の名前の見せ方（§8.6-5）：学習したモデルは「AI（s3c u150）」、抽選なら「AI（s3c u150・抽選）」。ほか（あなた・RuleBot）はそのまま。
 * 牌譜には今までどおりの名前（s3c@u150・「（抽選）」）を残す。共通の場所に displayName が出たら（§9.14-10、配信のセッション）、分ける所はそれに替える
 */
export function screenName(name: string): string {
  // 実験・更新・抽選に分けるのは共通の場所（@mj/table-model の parseModelName、配信のセッションの af89cdf）
  const m = parseModelName(name);
  return m ? `AI（${m.run} u${m.update}${m.sample ? "・抽選" : ""}）` : name;
}

export { SCREEN };
