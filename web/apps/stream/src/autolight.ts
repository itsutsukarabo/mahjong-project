// 重いときの手当て（STREAM_UI §3.10）の判断：10 秒ごとの重さのまとめ（perf.ts の PerfSummary）から、軽くするか・戻すかを決める。
// 前は 60 fps を前提にした決め打ち（p95 25ms・18ms、50ms 超のコマ）で、OBS のブラウザソースを 30 fps にすると、
// 重くなくても 1 コマ 33ms を「重い」と見て軽くし、二度と戻さなかった（2026-12-20 の OBS の中の測り）。
// 今は、そのページのふだんのコマの間隔（60 fps の 16.7ms か 30 fps の 33.3ms の 2 つに丸める）を基準にする（オーナー 2026-12-21 の案 1）。
//
// ふだんの間隔の決め方：
// - 区間の p50（コマの間隔の中央値）が 25ms 以下なら、その区間は 60 fps の間隔で描けている
// - どれか 1 区間でも 60 fps の間隔で描けたら、そのページは 60 fps と決めて、以後は戻さない
//   （60 fps のページが後で重くなって p50 が伸びても、30 fps と取り違えない）
// - ページを開いてから最初の区間（読み込みの区間）の p50 が 25ms を超えていても、30 fps とは決めない（読み込みで重い間を
//   30 fps と取り違えない）。その区間は判断しない（悪いにも良いにも数えない）
// - まだ 60 fps の区間を見ていない間（2 区間目からずっと p50 が 25ms を超えている）は 30 fps の基準で判断する
// 弱いところ：60 fps のページが最初からずっと重く、2 区間目から一度も 60 fps の間隔で描けないと、30 fps の基準（緩い方）で判断する。
// その時も、本当に重い（p95 50ms 超、または 100ms 超のコマが 3 つ以上）なら軽くする
//
// 60 fps の基準は前の決め打ちと同じ値（p95 25ms 超・50ms 超のコマ 3 つ以上で悪い、p95 18ms 以下・50ms 超なしで良い）。
// 30 fps の基準は同じ割合で 2 倍（50ms・36ms・100ms 超のコマ）
import type { PerfSummary } from "./perf";

export type LightInput = Pick<PerfSummary, "hidden" | "frames" | "p50" | "p95" | "over50" | "over100">;

export interface LightBase {
  fps: 60 | 30;
  /** p95 がこれを超えたら悪い */
  bad: number;
  /** p95 がこれ以下で、長いコマがなければ良い */
  good: number;
  /** 長いコマ（1 コマの間隔の 3 倍を超えたもの）の数 */
  spikes: (s: LightInput) => number;
}

export const BASE_60: LightBase = { fps: 60, bad: 25, good: 18, spikes: (s) => s.over50 };
export const BASE_30: LightBase = { fps: 30, bad: 50, good: 36, spikes: (s) => s.over100 };

/** 区間の p50 がこれ以下なら、60 fps の間隔で描けている */
export const P50_60FPS = 25;

/** 2 回続けて悪いと軽くし、3 回続けて良いと戻す（前と同じ） */
export const BAD_RUN = 2;
export const GOOD_RUN = 3;

export class LightJudge {
  light = false;
  private windows = 0;
  private seen60 = false;
  private badRun = 0;
  private goodRun = 0;

  /** 今の基準（まだ決められない時は null） */
  base(): LightBase | null {
    if (this.seen60) return BASE_60;
    return this.windows > 1 ? BASE_30 : null;
  }

  /** 10 秒のまとめを 1 つ入れる。軽くする・戻すが変わった時だけ、新しい状態を返す */
  next(s: LightInput): boolean | null {
    // 画面が隠れていた区間・コマのない区間は数えない（前と同じ）
    if (s.hidden || s.frames === 0) return null;
    this.windows++;
    if (s.p50 <= P50_60FPS) this.seen60 = true;
    const b = this.base();
    if (!b) return null;
    const spikes = b.spikes(s);
    const bad = s.p95 > b.bad || spikes >= 3;
    const good = s.p95 <= b.good && spikes === 0;
    this.badRun = bad ? this.badRun + 1 : 0;
    this.goodRun = good ? this.goodRun + 1 : 0;
    if (!this.light && this.badRun >= BAD_RUN) return (this.light = true);
    if (this.light && this.goodRun >= GOOD_RUN) {
      this.light = false;
      return false;
    }
    return null;
  }
}
