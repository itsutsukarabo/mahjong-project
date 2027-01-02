// 演出フェーズ（オーナー 2026-12-31）：発声（「ロン」「ツモ」「ポン」など）の演出を見せるための、決まった長さの間。その間は次の画面（点数の窓など）を出さない。
// 長さは発声の種類ごとに、この表だけに置く。配信・牌譜の再生（render-2d を使う画面）と、対戦の局を進める側（web/packages/engine の Pacer・game-server）が
// 同じ表を読む。種類の名前で分かれ道を書かず、表を引く（表にない種類は 0 ＝ 待たない）。
// 既定の値（オーナー 2027-01-02 15:35）：立直の宣言・フィーバーリーチ・フィーバーに入る時 500 ms、和了（ロン・ツモ）1000 ms、ほか（ポン・チー・カン・抜き）300 ms。
// 注：演出の待ちは、申し出の窓（鳴き・ロンの受け付け）・受け付けの順・持ち時間の数え方に混ぜない（スピードアップモードの設計は、フィーバー・対戦がこの前提で作る）。
// 待つのは発声を見せる間だけで、その間に何を受け付けるか・持ち時間をどう数えるかは、局を進める側が決める
// 画面だけの決まり：牌譜・観測・エンジンの動きは変えない。DOM は使わない（Node で読める）
import type { ShoutKind } from "./cues";

/** 発声の種類 → 演出フェーズの長さ（ms） */
export const SHOUT_PHASE_MS: Readonly<Partial<Record<ShoutKind, number>>> = { reach: 500, ron: 1000, tsumo: 1000, chi: 300, pon: 300, kan: 300, kita: 300 };

/**
 * 演出フェーズの長さを出す発声：種類 1 つか、続けて出す掛け声（cues の shout.then。抜きでフィーバーに入る・ダブルに上がる行の「抜き」→「フィーバーリーチ」）を持つ形。
 * 続けて出す時は、その中の一番長い種類の長さ（抜きでフィーバーに入る時も、立直の行の長さ）
 */
export type PhaseShout = ShoutKind | { kind: ShoutKind; then?: { kind: ShoutKind } | undefined };

/** 発声の演出フェーズの長さ（ms）。発声なし・表にない種類は 0 */
export const shoutPhaseMs = (shout: PhaseShout | null | undefined, table: Readonly<Partial<Record<ShoutKind, number>>> = SHOUT_PHASE_MS): number => {
  if (!shout) return 0;
  const kinds = typeof shout === "string" ? [shout] : [shout.kind, ...(shout.then ? [shout.then.kind] : [])];
  return Math.max(0, ...kinds.map((k) => table[k] ?? 0));
};

/** 牌譜の行の種類 → 発声（和了の行は actor と target で分けるので shoutOfRow の中）。cues.ts の掛け声と同じ対応 */
const ROW_SHOUT: Readonly<Record<string, ShoutKind>> = { chi: "chi", pon: "pon", daiminkan: "kan", ankan: "kan", kakan: "kan", kita: "kita", reach: "reach" };

/**
 * 牌譜の 1 行の発声（対戦の局を進める側が、行から待ちを出すため）。`hora` は actor と target が同じならツモ、違えばロン。発声のない行は null
 */
export function shoutOfRow(row: Readonly<Record<string, unknown>> & { type?: unknown }): ShoutKind | null {
  if (row.type === "hora") return row.actor === row.target ? "tsumo" : "ron";
  return typeof row.type === "string" ? (ROW_SHOUT[row.type] ?? null) : null;
}

/**
 * 牌譜の 1 行の発声を、続けて出す掛け声まで（cues の shout と同じ形）。抜きの行に fever（牌譜 0.9 の kita.fever：抜きでフィーバーに入る・ダブルに上がる）が
 * あれば、続けて立直の掛け声（フィーバーリーチ）。発声のない行は null
 */
export function phaseShoutOfRow(row: Readonly<Record<string, unknown>> & { type?: unknown }): PhaseShout | null {
  const kind = shoutOfRow(row);
  if (!kind) return null;
  return row.fever != null ? { kind, then: { kind: "reach" } } : kind;
}

/** 牌譜の 1 行の後の演出フェーズの長さ（ms）：shoutPhaseMs(phaseShoutOfRow(row)) */
export const rowPhaseMs = (row: Readonly<Record<string, unknown>> & { type?: unknown }, table: Readonly<Partial<Record<ShoutKind, number>>> = SHOUT_PHASE_MS): number =>
  shoutPhaseMs(phaseShoutOfRow(row), table);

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
