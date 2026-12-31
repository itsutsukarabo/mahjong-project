// 演出フェーズ（オーナー 2026-12-31）：発声（「ロン」「ツモ」など）の演出を見せるための、決まった長さの間。その間は次の画面（点数の窓など）を出さない。
// 長さは発声の種類ごとに、この表だけに置く。配信・牌譜の再生（render-2d を使う画面）と、対戦の局を進める側（web/packages/engine の Pacer・game-server）が
// 同じ表を読む。種類の名前で分かれ道を書かず、表を引く（表にない種類は 0 ＝ 待たない）。ほかの発声（ポン・カン・立直・抜き）を足す時は表に 1 行足す。
// 画面だけの決まり：牌譜・観測・エンジンの動きは変えない。DOM は使わない（Node で読める）
import type { ShoutKind } from "./cues";

/** 発声の種類 → 演出フェーズの長さ（ms）。今は和了のロンとツモの 2 つ */
export const SHOUT_PHASE_MS: Readonly<Partial<Record<ShoutKind, number>>> = { ron: 500, tsumo: 500 };

/** 発声の種類の演出フェーズの長さ（ms）。発声なし・表にない種類は 0 */
export const shoutPhaseMs = (kind: ShoutKind | null | undefined, table: Readonly<Partial<Record<ShoutKind, number>>> = SHOUT_PHASE_MS): number =>
  kind ? (table[kind] ?? 0) : 0;

/** 牌譜の行の種類 → 発声（和了の行は actor と target で分けるので shoutOfRow の中）。cues.ts の掛け声と同じ対応 */
const ROW_SHOUT: Readonly<Record<string, ShoutKind>> = { chi: "chi", pon: "pon", daiminkan: "kan", ankan: "kan", kakan: "kan", kita: "kita", reach: "reach" };

/**
 * 牌譜の 1 行の発声（対戦の局を進める側が、行から待ちを出すため）。`hora` は actor と target が同じならツモ、違えばロン。発声のない行は null
 */
export function shoutOfRow(row: Readonly<Record<string, unknown>> & { type?: unknown }): ShoutKind | null {
  if (row.type === "hora") return row.actor === row.target ? "tsumo" : "ron";
  return typeof row.type === "string" ? (ROW_SHOUT[row.type] ?? null) : null;
}

/** 牌譜の 1 行の後の演出フェーズの長さ（ms）：shoutPhaseMs(shoutOfRow(row)) */
export const rowPhaseMs = (row: Readonly<Record<string, unknown>> & { type?: unknown }, table: Readonly<Partial<Record<ShoutKind, number>>> = SHOUT_PHASE_MS): number =>
  shoutPhaseMs(shoutOfRow(row), table);

/**
 * 画面の側の待ち：ある結果（局・和了の番号などのキー）の演出フェーズが、いつ終わるか。start で始め、active の間は点数の窓を出さない。
 * 時刻は呼ぶ側が渡す（performance.now など。テストでは決めた値）
 */
export class ShoutPhase {
  private key: string | null = null;
  private until = 0;

  /** key の結果の演出フェーズを、now から ms の間にする（ms が 0 なら始めない） */
  start(key: string, ms: number, now: number): void {
    if (ms <= 0) return;
    this.key = key;
    this.until = now + ms;
  }

  /** key の結果が、今まだ演出フェーズの中か */
  active(key: string | null, now: number): boolean {
    return key !== null && key === this.key && now < this.until;
  }

  /** 終わるまでの残り（ms）。演出フェーズでなければ 0 */
  left(now: number): number {
    return this.key !== null && now < this.until ? this.until - now : 0;
  }

  /** 演出フェーズを終える（ほかの局へ移った・戻った時） */
  clear(): void {
    this.key = null;
    this.until = 0;
  }
}
