// 長く流したときのメモリが増え続けていないかの判定（scripts/soak-mem.mjs の --judge、STREAM_UI §3.10）。
// 温まった後（真ん中の 2 割）と最後の 2 割の中央値を比べる。最初の 4 割（温まる間の増え）は比べない。
// 上限は §3.10 の実測（90 分：ヒープ +0.3 MB、レンダラー +3%、DOM 最大 26,277、受け手 最大 386）に余裕を見たもの。tests/soak-judge.test.ts

export interface SoakPoint {
  heapMB: number;
  nodes: number;
  listeners: number;
  byType?: { renderer?: number };
}

export interface SoakJudge {
  heap: { mid: number | null; last: number | null };
  renderer: { mid: number | null; last: number | null };
  nodesMax: number;
  listenersMax: number;
  errors: number;
  /** 上限を超えたもの（空なら平ら） */
  bad: ("heap" | "renderer" | "nodes" | "listeners" | "errors" | "short")[];
}

export const SOAK_LIMITS = { heapRatio: 1.25, heapPlusMB: 2, rendererRatio: 1.1, nodes: 60_000, listeners: 1_000, minPoints: 10 } as const;

const median = (xs: (number | null | undefined)[]): number | null => {
  const s = xs.filter((x): x is number => typeof x === "number").sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : null;
};

export function judgeSoak(points: SoakPoint[], errors = 0): SoakJudge {
  const k = Math.max(1, Math.floor(points.length / 5));
  const mid = points.slice(Math.floor(points.length * 0.4), Math.floor(points.length * 0.6));
  const tail = points.slice(-k);
  const j: SoakJudge = {
    heap: { mid: median(mid.map((p) => p.heapMB)), last: median(tail.map((p) => p.heapMB)) },
    renderer: { mid: median(mid.map((p) => p.byType?.renderer)), last: median(tail.map((p) => p.byType?.renderer)) },
    nodesMax: Math.max(0, ...points.map((p) => p.nodes)),
    listenersMax: Math.max(0, ...points.map((p) => p.listeners)),
    errors,
    bad: [],
  };
  // 点が少ないと温まった後を取れない（判定しない＝見張りとしては失敗にする）
  if (points.length < SOAK_LIMITS.minPoints) j.bad.push("short");
  if (j.heap.mid !== null && j.heap.last !== null && j.heap.last > j.heap.mid * SOAK_LIMITS.heapRatio + SOAK_LIMITS.heapPlusMB) j.bad.push("heap");
  if (j.renderer.mid !== null && j.renderer.last !== null && j.renderer.last > j.renderer.mid * SOAK_LIMITS.rendererRatio) j.bad.push("renderer");
  if (j.nodesMax > SOAK_LIMITS.nodes) j.bad.push("nodes");
  if (j.listenersMax > SOAK_LIMITS.listeners) j.bad.push("listeners");
  if (errors > 0) j.bad.push("errors");
  return j;
}
