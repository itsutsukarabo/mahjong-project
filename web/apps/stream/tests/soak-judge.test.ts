// 長く流したときのメモリの判定（scripts/soak-judge.ts、STREAM_UI §3.10）：作った値の列で、平らなら通る・増え続けるなら落とす・
// 温まる前の増えは数えない（オーナー 2026-12-15、D-145）。温まる時間より短い測りは「判定できない」（2026-12-15 オーナー）
import { describe, expect, it } from "vitest";
import { SOAK_LIMITS, type SoakPoint, judgeSoak, soakReport } from "../scripts/soak-judge.ts";

/** n 点（1 分ごと、min = i）の列。renderer(i)・heap(i) で値を決める */
const series = (n: number, renderer: (i: number) => number, heap: (i: number) => number = () => 12): SoakPoint[] =>
  Array.from({ length: n }, (_, i) => ({ min: i, heapMB: heap(i), nodes: 15_000 + (i % 3) * 1000, listeners: 230, byType: { renderer: renderer(i) } }));

describe("judgeSoak", () => {
  it("flat after warming up: passes (the 90-minute run of 2026-12-15: renderer 394 → 650 MB in 40 minutes, then flat)", () => {
    const warm = (i: number) => (i < 40 ? 394 + (650 - 394) * (i / 40) : 650 + (i % 5) * 5);
    const j = judgeSoak(series(90, warm));
    expect(j.verdict).toBe("pass");
    expect(j.bad).toEqual([]);
  });

  it("the growth while warming up is not counted, however large", () => {
    // 最初の 40 分で 300 → 1200 MB、その後は平ら
    expect(judgeSoak(series(90, (i) => (i < 40 ? 300 + i * 22 : 1200))).verdict).toBe("pass");
  });

  it("keeps growing after warming up: fails on the renderer", () => {
    // 1 分に 3 MB ずつ増え続ける（90 分で +270 MB）
    const j = judgeSoak(series(90, (i) => 400 + i * 3));
    expect(j.verdict).toBe("fail");
    expect(j.bad).toEqual(["renderer"]);
    expect(j.renderer.last! / j.renderer.mid!).toBeGreaterThan(SOAK_LIMITS.rendererRatio);
  });

  it("the JS heap growing (like the BGM leak of 2026-12-05, 0.35 MB a minute) fails on the heap", () => {
    expect(judgeSoak(series(90, () => 650, (i) => 7.8 + i * 0.35)).bad).toEqual(["heap"]);
    // GC の揺れ（±1 MB）は通る
    expect(judgeSoak(series(90, () => 650, (i) => 12 + ((i * 7) % 3) - 1)).verdict).toBe("pass");
  });

  it("too many DOM nodes or listeners, or page errors, fail", () => {
    const flat = series(90, () => 650);
    expect(judgeSoak(flat.map((p, i) => (i === 80 ? { ...p, nodes: 70_000 } : p))).bad).toEqual(["nodes"]);
    expect(judgeSoak(flat.map((p, i) => (i === 80 ? { ...p, listeners: 1_500 } : p))).bad).toEqual(["listeners"]);
    expect(judgeSoak(flat, 2).bad).toEqual(["errors"]);
  });

  it("a run shorter than the warm-up is neither passed nor failed: 'cannot judge (too short)'", () => {
    // 12 分の試し（run 49438530283 の固定レイアウト：温まる途中のレンダラー 376 → 418 MB で、前は「失敗」になった）
    const warming = series(13, (i) => 376 + i * 3.5);
    const j = judgeSoak(warming);
    expect(j.verdict).toBe("inconclusive");
    expect(j.bad).toEqual([]);
    expect(j.short).toContain("判定できない");
    // 平らでも、増えていても、温まった後が 20 分ない（55 分）なら判定しない
    expect(judgeSoak(series(55, () => 650)).verdict).toBe("inconclusive");
    expect(judgeSoak(series(55, (i) => 400 + i * 3)).verdict).toBe("inconclusive");
    // 60 分から判定する
    expect(judgeSoak(series(61, () => 650)).verdict).toBe("pass");
    // 短くても、エラー・数の上限は失敗にする（温まる前でも分かる）
    expect(judgeSoak(warming, 1).verdict).toBe("fail");
  });

  it("the report: pass and 'cannot judge' end with 0 (a warning on GitHub), a failure ends with 1", () => {
    expect(soakReport("fixed", judgeSoak(series(90, () => 650))).exitCode).toBe(0);
    const short = soakReport("fixed", judgeSoak(series(13, (i) => 376 + i * 3.5)));
    expect(short.exitCode).toBe(0);
    expect(short.line).toMatch(/^::warning::soak fixed：判定できない（短すぎる）/);
    const bad = soakReport("current", judgeSoak(series(90, (i) => 400 + i * 3)));
    expect(bad.exitCode).toBe(1);
    expect(bad.line).toMatch(/^::error::soak current：失敗（renderer）/);
  });
});
