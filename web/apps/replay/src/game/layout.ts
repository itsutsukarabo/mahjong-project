// 対戦の画面の固定レイアウト（GAME_UI §9.3・§9.8・§9.10・§9.19）：全体の倍率と、対戦だけの部品（アクションのボタン・自動の設定・設定・退出）を、
// 置き場所の表（@mj/table-overlay）から出た矩形に置く。矩形の数字はここに書かない。卓の DOM の class も読まない。
import { type Anchors, GAME_ROWS_2D, type PlaceRow, type Rect, SCREEN, SHARED_ROWS_2D, actionRows2D, placeOverlays, plateId, screenFit } from "@mj/table-overlay";
import type { BandMode, GameButton } from "@mj/table-model";

/** 対戦の表（ボタンの行を除く）：両方の画面で使う行 ＋ 対戦だけの行 */
export const ROWS: readonly PlaceRow[] = [...SHARED_ROWS_2D, ...GAME_ROWS_2D];
/** ボタンを出せる数の上限（自分の札に当たらない数） */
export const MAX_ACTIONS = 7;

/** 1920×1080 の画面（screen）を、窓の真ん中に同じ倍率で置く。倍率を返す */
export function fitScreen(screen: HTMLElement): number {
  const { scale, left, top } = screenFit(window.innerWidth, window.innerHeight);
  screen.style.setProperty("zoom", String(scale));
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

/** ボタンの並び（左 → 右）：和了 → 立直 → 九種九牌 → カン → ポン → チー → 抜き → スキップは一番右（§9.3） */
const ORDER = ["tsumo", "ron", "reach", "kyushu", "ankan", "kakan", "daiminkan", "pon", "chi", "kita", "pass"];
const kindOf = (b: GameButton) => b.mode ?? b.action!.split(":")[0]!;

/** @mj/table-model のボタンを、§9.3 の並びと言葉（抜き・スキップ）に直す */
export function arrange(buttons: GameButton[]): GameButton[] {
  return buttons
    .map((b) => ({ ...b, label: kindOf(b) === "kita" ? "抜き" : kindOf(b) === "pass" ? "スキップ" : b.label }))
    .sort((a, b) => ORDER.indexOf(kindOf(a)) - ORDER.indexOf(kindOf(b)));
}

export const HINT: Record<Exclude<BandMode, "dahai">, string> = {
  reach: "立直して切る牌を選んでください",
  kita: "抜く北を選んでください（ツモった北か、手牌の北か）",
};

/**
 * 席の名前の見せ方（§8.6-5）：学習したモデルは「AI（s3c u150）」、抽選なら「AI（s3c u150・抽選）」。ほか（あなた・RuleBot）はそのまま。
 * 牌譜には今までどおりの名前（s3c@u150・「（抽選）」）を残す。共通の場所に displayName が出たら（§9.14-10、配信のセッション）、分ける所はそれに替える
 */
export function screenName(name: string): string {
  const m = /^(.+)@u(\d+)(（抽選）)?$/.exec(name);
  return m ? `AI（${m[1]} u${m[2]}${m[3] ? "・抽選" : ""}）` : name;
}

export { SCREEN };
