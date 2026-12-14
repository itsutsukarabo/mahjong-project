// 長く流したときのメモリの判定（scripts/soak-judge.ts、STREAM_UI §3.10）：作った値の列で、平らなら通る・増え続けるなら落とす・
// 温まる前の増えは数えない（オーナー 2026-12-15、D-145）
import { describe, expect, it } from "vitest";
import { type SoakPoint, judgeSoak } from "../scripts/soak-judge.ts";

/** n 点（60 秒ごと）の列。renderer(i)・heap(i) で値を決める */
const series = (n: number, renderer: (i: number) => number, heap: (i: number) => number = () => 12): SoakPoint[] =>
  Array.from({ length: n }, (_, i) => ({ heapMB: heap(i), nodes: 15_000 + (i % 3) * 1000, listeners: 230, byType: { renderer: renderer(i) } }));

describe("judgeSoak", () => {
  it("flat after warming up: passes (the 90-minute run of 2026-12-15: renderer 394 → 650 MB in 40 minutes, then flat)", () => {
    const warm = (i: number) => (i < 40 ? 394 + (650 - 394) * (i / 40) : 650 + (i % 5) * 5);
    expect(judgeSoak(series(90, warm)).bad).toEqual([]);
  });

  it("the growth while warming up is not counted, however large", () => {
    // 最初の 3 割で 300 → 1200 MB、その後は平ら
    expect(judgeSoak(series(90, (i) => (i < 27 ? 300 + i * 33 : 1200))).bad).toEqual([]);
  });

  it("keeps growing after warming up: fails on the renderer", () => {
    // 1 分に 3 MB ずつ増え続ける（90 分で +270 MB）
    const j = judgeSoak(series(90, (i) => 400 + i * 3));
    expect(j.bad).toEqual(["renderer"]);
    expect(j.renderer.last! / j.renderer.mid!).toBeGreaterThan(1.1);
  });

  it("the JS heap growing (like the BGM leak of 2026-12-05, 0.35 MB a minute) fails on the heap", () => {
    expect(judgeSoak(series(90, () => 650, (i) => 7.8 + i * 0.35)).bad).toEqual(["heap"]);
    // GC の揺れ（±1 MB）は通る
    expect(judgeSoak(series(90, () => 650, (i) => 12 + ((i * 7) % 3) - 1)).bad).toEqual([]);
  });

  it("too many DOM nodes or listeners, page errors, or too few points fail", () => {
    const flat = series(90, () => 650);
    expect(judgeSoak(flat.map((p, i) => (i === 80 ? { ...p, nodes: 70_000 } : p))).bad).toEqual(["nodes"]);
    expect(judgeSoak(flat.map((p, i) => (i === 80 ? { ...p, listeners: 1_500 } : p))).bad).toEqual(["listeners"]);
    expect(judgeSoak(flat, 2).bad).toEqual(["errors"]);
    expect(judgeSoak(flat.slice(0, 5)).bad).toEqual(["short"]);
  });
});
