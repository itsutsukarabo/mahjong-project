// 対戦の画面だけの、対戦の側に置く置き場所の行（GAME_UI §9.10・§8.5「S1 の残り」3、2026-12-15）。数字はこの表にだけ置く（§9.19-3）。
// 共通の表（@mj/table-overlay の GAME_ROWS_2D、配信のセッションの持ち物）の後ろに足す。共通の表へ移すなら配信のセッションに頼む
import type { PlaceRow } from "@mj/table-overlay";

/**
 * アクションのボタンの幅（ふつうは共通の表の BUTTON.w。GAME_UI §10.2.18、オーナーの決定 2026-12-16）：「ダブルフィーバーリーチ」は 2 行でも上の行が
 * 8 字なので広げる。それも入れて全部の枠（7 つ）が出たときだけ、字の短い「カン」「抜き」を縮めて自分の札に当たらないようにする
 */
export const WIDE_BUTTON = { doubleReach: 204 } as Readonly<Record<string, number>>;
export const NARROW_WHEN_FULL = { kan: 104, nuki: 104 } as Readonly<Record<string, number>>;

export const GAME_LOCAL_ROWS_2D: readonly PlaceRow[] = [
  /** 対局の形（「天鳳三麻・半荘」）：自動の設定のボタンの 4 つ目の下（左の列の空き。左の手牌・左の河に当たらない） */
  { id: "form-tag", ref: { of: "box", id: "auto-3", at: "bl" }, corner: "tl", dx: 0, dy: 8, w: 264, h: 36 },
];
