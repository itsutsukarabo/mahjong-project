// 長く流したときのメモリが増え続けていないかの判定（scripts/soak-mem.mjs の --judge、STREAM_UI §3.10）。
// 温まる時間（WARMUP_MIN 分。2026-12-15 の 90 分の実測で、レンダラーは最初の約 40 分増えてから平ら）の後だけを見て、
// その前の 3 分の 1 と後ろの 3 分の 1 の中央値を比べる。温まる前の増えは比べない。
// 温まった後の測りが短すぎる（COMPARE_MIN 分より短い・点が少ない）ときは、合格とも失敗とも言わず「判定できない」を返す
// （2026-12-15 オーナー：12 分の試しで固定レイアウトが温まる前の増えで「失敗」になったため。上限は変えない）。
// 上限は §3.10 の実測（90 分：ヒープ +0.3 MB、レンダラー +3%、DOM 最大 26,277、受け手 最大 386）に余裕を見たもの。tests/soak-judge.test.ts

export interface SoakPoint {
  /** 流し始めてからの分 */
  min: number;
  heapMB: number;
  nodes: number;
  listeners: number;
  byType?: { renderer?: number };
}

export type SoakVerdict = "pass" | "fail" | "inconclusive";

export interface SoakJudge {
  /** pass：平ら、fail：上限を超えた（bad）、inconclusive：短すぎて判定できない（short） */
  verdict: SoakVerdict;
  heap: { mid: number | null; last: number | null };
  renderer: { mid: number | null; last: number | null };
  nodesMax: number;
  listenersMax: number;
  errors: number;
  /** 上限を超えたもの（verdict が fail のとき。空なら平ら） */
  bad: ("heap" | "renderer" | "nodes" | "listeners" | "errors")[];
  /** 判定できない理由（verdict が inconclusive のとき） */
  short?: string;
}

export const SOAK_LIMITS = {
  heapRatio: 1.25,
  heapPlusMB: 2,
  rendererRatio: 1.1,
  nodes: 60_000,
  listeners: 1_000,
  /** 温まる時間（分）。これより前の点は比べない */
  warmupMin: 40,
  /** 温まった後に、少なくともこれだけ（分）測っていないと判定しない（→ 流す時間は 60 分以上） */
  compareMin: 20,
  /** 温まった後の点の数の下限 */
  minPoints: 10,
} as const;

const median = (xs: (number | null | undefined)[]): number | null => {
  const s = xs.filter((x): x is number => typeof x === "number").sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : null;
};

export function judgeSoak(points: SoakPoint[], errors = 0): SoakJudge {
  const after = points.filter((p) => p.min >= SOAK_LIMITS.warmupMin);
  const k = Math.max(1, Math.floor(after.length / 3));
  const mid = after.slice(0, k);
  const tail = after.slice(-k);
  const j: SoakJudge = {
    verdict: "pass",
    heap: { mid: median(mid.map((p) => p.heapMB)), last: median(tail.map((p) => p.heapMB)) },
    renderer: { mid: median(mid.map((p) => p.byType?.renderer)), last: median(tail.map((p) => p.byType?.renderer)) },
    nodesMax: Math.max(0, ...points.map((p) => p.nodes)),
    listenersMax: Math.max(0, ...points.map((p) => p.listeners)),
    errors,
    bad: [],
  };
  // 温まる前でも見られるもの（数の上限・ページのエラー）は、短い測りでも失敗にする
  if (j.nodesMax > SOAK_LIMITS.nodes) j.bad.push("nodes");
  if (j.listenersMax > SOAK_LIMITS.listeners) j.bad.push("listeners");
  if (errors > 0) j.bad.push("errors");
  const span = after.length ? after.at(-1)!.min - after[0]!.min : 0;
  if (after.length < SOAK_LIMITS.minPoints || span < SOAK_LIMITS.compareMin) {
    const total = points.length ? points.at(-1)!.min : 0;
    j.short = `温まった後（${SOAK_LIMITS.warmupMin} 分より後）の測りが ${Math.round(span)} 分・${after.length} 点（全体 ${Math.round(total)} 分）。増え続けているかは、温まった後に ${SOAK_LIMITS.compareMin} 分・${SOAK_LIMITS.minPoints} 点以上（流す時間 ${SOAK_LIMITS.warmupMin + SOAK_LIMITS.compareMin} 分以上）でないと判定できない`;
    j.verdict = j.bad.length ? "fail" : "inconclusive";
    return j;
  }
  if (j.heap.mid !== null && j.heap.last !== null && j.heap.last > j.heap.mid * SOAK_LIMITS.heapRatio + SOAK_LIMITS.heapPlusMB) j.bad.push("heap");
  if (j.renderer.mid !== null && j.renderer.last !== null && j.renderer.last > j.renderer.mid * SOAK_LIMITS.rendererRatio) j.bad.push("renderer");
  j.verdict = j.bad.length ? "fail" : "pass";
  return j;
}

/**
 * 判定を、終わりのコードと 1 行の文にする（soak-mem.mjs の --judge）。判定できないときは 0 で終わり（赤にしない）、
 * GitHub の注（::warning::）で「判定できない（短すぎる）」と出す。失敗は 1
 */
export function soakReport(layout: string, j: SoakJudge): { exitCode: number; line: string } {
  if (j.verdict === "pass") return { exitCode: 0, line: `soak ${layout}：合格（温まった後のレンダラー ${j.renderer.mid}→${j.renderer.last} MB、ヒープ ${j.heap.mid}→${j.heap.last} MB）` };
  if (j.verdict === "fail") return { exitCode: 1, line: `::error::soak ${layout}：失敗（${j.bad.join("・")}）${j.short ? `。${j.short}` : ""}` };
  return { exitCode: 0, line: `::warning::soak ${layout}：判定できない（短すぎる）。${j.short}` };
}
