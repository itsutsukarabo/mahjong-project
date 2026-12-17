import type { Clock } from "../src/pacing";

/** 仮の時計：並んで眠る人が何人いてもよい。みんなが待ちに入ったら、次に起きる時刻まで進める */
export class VirtualClock implements Clock {
  t = 0;
  private q: { at: number; f: () => void }[] = [];
  now = () => this.t;
  sleep = (ms: number) => new Promise<void>((f) => this.q.push({ at: this.t + Math.max(0, ms), f }));
  async run<T>(p: Promise<T>): Promise<T> {
    let done = false;
    const end = p.finally(() => (done = true));
    end.catch(() => {});
    while (!done) {
      await new Promise((r) => setImmediate(r));
      if (done) break;
      if (this.q.length === 0) {
        await new Promise((r) => setImmediate(r));
        if (done) break;
        if (this.q.length === 0) throw new Error("stuck: nobody is waiting for the clock");
      }
      this.q.sort((a, b) => a.at - b.at);
      const x = this.q.shift()!;
      this.t = Math.max(this.t, x.at);
      x.f();
    }
    return end;
  }
  /** 残っている待ちを全部起こす（対局が止まった後に、だれかがまだ数えていないか） */
  async drain(): Promise<void> {
    for (let i = 0; i < 200 && this.q.length > 0; i++) {
      for (const x of this.q.splice(0)) ((this.t = Math.max(this.t, x.at)), x.f());
      await new Promise((r) => setImmediate(r));
    }
  }
}
