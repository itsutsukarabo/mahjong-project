// テストが進める時計（GAME_UI §8.5）：実時間では進まない。局を進める側の待ち・持ち時間・和了の窓を、PC の忙しさに左右されずに確かめる。
// 対局の画面は使わない（頼むのは、テスト用の入口 window.__game の下の testclock=1 だけ）
import type { Clock } from "./pacing";

/** 起こした後に続く処理（Promise の続き・届いている画面の知らせ）を先に済ませる */
const settle = () => new Promise<void>((r) => setTimeout(r, 0));

export class ManualClock implements Clock {
  private t = 0;
  private sleepers: { at: number; wake: () => void }[] = [];

  now(): number {
    return this.t;
  }
  /** 起きる時刻は ms に切り上げる（時刻はいつも整数。0.1 秒の区切りを端数で外さない） */
  sleep(ms: number): Promise<void> {
    return new Promise((wake) => this.sleepers.push({ at: Math.ceil(this.t + Math.max(0, ms)), wake }));
  }
  /** ms だけ進める。眠っているものは起きる時刻の順に 1 つずつ起こし、その続きが済んでから次へ（続きが足した眠りも、間に入っていれば起こす） */
  async advance(ms: number): Promise<void> {
    const end = this.t + ms;
    await settle();
    while (this.wakeFirst(end)) await settle();
    this.t = end;
  }
  /** 次に起きる時刻まで進めて、1 つだけ起こす（眠っているものがなければ、進まない） */
  async next(): Promise<void> {
    await settle();
    if (this.wakeFirst(Infinity)) await settle();
  }
  private wakeFirst(end: number): boolean {
    let first: { at: number; wake: () => void } | null = null;
    for (const s of this.sleepers) if (s.at <= end && (first === null || s.at < first.at)) first = s;
    if (first === null) return false;
    this.sleepers.splice(this.sleepers.indexOf(first), 1);
    this.t = Math.max(this.t, first.at);
    first.wake();
    return true;
  }
}
