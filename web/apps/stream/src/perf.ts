// 配信画面の重さを測る（STREAM_UI §3.10）：コマの間隔（requestAnimationFrame）・50ms 以上止まる処理（long task）・
// メモリ（JS のヒープ、Chromium だけ）・DOM の要素の数を、10 秒ごとにまとめる。
// ?perf=1 で隅に出す（配信中にオーナーが確かめる用）。?perflog=1 でまとめを配信のサーバーへ送る（--perf-log のファイルに1行ずつ。
// OBS のブラウザソースの中は開発者ツールで見られないので、こうして測る）。window.__perf でテストからも読む。

export interface PerfSummary {
  /** まとめた時刻（ms、Date.now） */
  t: number;
  /** まとめた区間の長さ（ms） */
  span: number;
  frames: number;
  fps: number;
  /** コマの間隔（ms） */
  p50: number;
  p95: number;
  p99: number;
  max: number;
  /** 間隔が 25ms を超えたコマ（60 fps で1コマ以上落ちた）・50ms を超えたコマ・100ms を超えたコマ（30 fps で描くページの長いコマ。重いときの手当ての判断に使う、src/autolight.ts）の数 */
  over25: number;
  over50: number;
  over100: number;
  /** long task の数・合計の時間・一番長いもの（ms） */
  longTasks: number;
  longTotal: number;
  longMax: number;
  /** JS のヒープ（MB。測れなければ null）・DOM の要素の数 */
  heapMB: number | null;
  nodes: number;
  /** 画面が隠れていた（document.hidden）区間か */
  hidden: boolean;
  /** 軽くする手当てが入っているか（STREAM_UI §3.10） */
  degraded: boolean;
  /** 進めた手の数と、その卓・席の帯を描き直す処理（draw）の合計の時間（ms）。1 手あたりの重さを知るため（§3.10、判定には使わない） */
  moves: number;
  drawTotal: number;
  /** 30ms 以上かかった画面の仕事（timed で測ったもの） */
  slow: Record<string, { n: number; max: number }>;
}

/** 30ms 以上かかった画面の仕事（名前 → 回数・一番長い ms）。long task がどの仕事かを知るため */
let slowNow: Record<string, { n: number; max: number }> = {};

let moves = 0;
let drawTotal = 0;
/** 1 手進めた描き直し（ms）を数える */
export function countMove(ms: number): void {
  moves++;
  drawTotal += ms;
}

/** 画面の仕事を測って実行する。30ms 以上かかったら記録する */
export function timed<T>(name: string, fn: () => T): T {
  const t0 = performance.now();
  try {
    return fn();
  } finally {
    const ms = performance.now() - t0;
    if (ms >= 30) {
      const e = (slowNow[name] ??= { n: 0, max: 0 });
      e.n++;
      e.max = Math.max(e.max, Math.round(ms));
    }
  }
}

const pct = (sorted: number[], q: number): number => (sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!);
const r1 = (v: number) => Math.round(v * 10) / 10;

export class PerfMonitor {
  private intervals: number[] = [];
  private last = 0;
  private longs: number[] = [];
  private start = performance.now();
  private hiddenSeen = false;
  readonly history: PerfSummary[] = [];
  onSummary: (s: PerfSummary) => void = () => {};
  degraded = false;

  constructor(private periodMs = 10_000) {
    const loop = (t: number) => {
      if (this.last > 0) this.intervals.push(t - this.last);
      this.last = t;
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) this.longs.push(e.duration);
      }).observe({ type: "longtask", buffered: false });
    } catch {
      // long task を測れないブラウザ（Chromium 以外）は数えない
    }
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.hiddenSeen = true;
      // 隠れている間は rAF が止まる：戻ったときの長い間隔を数えない
      this.last = 0;
    });
    window.setInterval(() => this.flush(), periodMs);
  }

  /** 今までの分をまとめる（テストからも呼ぶ） */
  flush(): PerfSummary {
    const now = performance.now();
    const iv = this.intervals.splice(0);
    const lg = this.longs.splice(0);
    const sorted = [...iv].sort((a, b) => a - b);
    const span = now - this.start;
    this.start = now;
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    const s: PerfSummary = {
      t: Date.now(),
      span: Math.round(span),
      frames: iv.length,
      fps: r1((iv.length * 1000) / Math.max(1, span)),
      p50: r1(pct(sorted, 0.5)),
      p95: r1(pct(sorted, 0.95)),
      p99: r1(pct(sorted, 0.99)),
      max: r1(sorted[sorted.length - 1] ?? 0),
      over25: iv.filter((x) => x > 25).length,
      over50: iv.filter((x) => x > 50).length,
      over100: iv.filter((x) => x > 100).length,
      longTasks: lg.length,
      longTotal: Math.round(lg.reduce((a, b) => a + b, 0)),
      longMax: Math.round(Math.max(0, ...lg)),
      heapMB: mem ? r1(mem.usedJSHeapSize / 1048576) : null,
      nodes: document.getElementsByTagName("*").length,
      hidden: this.hiddenSeen || document.hidden,
      degraded: this.degraded,
      moves,
      drawTotal: r1(drawTotal),
      slow: slowNow,
    };
    slowNow = {};
    moves = 0;
    drawTotal = 0;
    this.hiddenSeen = false;
    this.history.push(s);
    if (this.history.length > 360) this.history.shift();
    this.onSummary(s);
    return s;
  }
}

/** 隅の表示（?perf=1） */
export function perfOverlay(m: PerfMonitor): void {
  const box = document.createElement("div");
  box.id = "perfBox";
  box.setAttribute("style", "position:fixed;right:4px;bottom:4px;z-index:50;padding:2px 6px;border-radius:4px;background:rgba(0,0,0,.75);color:#9fe;font:11px/1.35 ui-monospace,monospace;white-space:pre;pointer-events:none");
  document.body.append(box);
  const show = (s: PerfSummary) => {
    box.textContent = `${s.fps.toFixed(1)} fps  p95 ${s.p95}ms  max ${s.max}ms\nlong ${s.longTasks} (${s.longTotal}ms)  heap ${s.heapMB ?? "—"}MB  dom ${s.nodes}${s.degraded ? "\n軽くしている" : ""}`;
  };
  const prev = m.onSummary;
  m.onSummary = (s) => {
    prev(s);
    show(s);
  };
  box.textContent = "測っています…";
}

/** まとめを配信のサーバーへ送る（?perflog=1。サーバーが --perf-log なしなら捨てられる） */
export function perfLog(m: PerfMonitor, label: string): void {
  const prev = m.onSummary;
  m.onSummary = (s) => {
    prev(s);
    void fetch("api/perf", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ label, ...s }) }).catch(() => {});
  };
}
