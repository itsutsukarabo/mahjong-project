import { describe, expect, it } from "vitest";
import { lineChart, niceTicks, spreadLabels } from "../src/charts";

describe("chart helpers", () => {
  it("spreads end labels so they keep a gap and stay inside", () => {
    const pos = spreadLabels([50, 51, 52], 10, 5, 60);
    const sorted = [...pos].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i++) expect(sorted[i]! - sorted[i - 1]!).toBeGreaterThanOrEqual(10 - 1e-9);
    expect(Math.max(...pos)).toBeLessThanOrEqual(60);
    expect(Math.min(...pos)).toBeGreaterThanOrEqual(5);
    // 元の上下の順は保つ
    expect(pos[0]!).toBeLessThan(pos[1]!);
    expect(pos[1]!).toBeLessThan(pos[2]!);
  });

  it("makes round ticks", () => {
    expect(niceTicks(0.18, 0.31, 3)).toEqual([0.2, 0.25, 0.3]);
    expect(niceTicks(7600, 9300, 3)).toEqual([8000, 9000]);
    // 刻み 500 では 1 本（8000）しかない → 細かくして 2 本以上
    expect(niceTicks(7600, 8400, 3)).toEqual([7750, 8000, 8250]);
  });

  it("draws only the chosen time range and marks an off-scale baseline at the edge", () => {
    const svg = lineChart({
      width: 300, height: 80, x0: 7, x1: 10, format: (v) => v.toFixed(1),
      series: [{ name: "a", color: "#000", points: [[1, 50], [8, 1], [9, 1.2], [10, 1.1]] }],
      baseline: { value: 22, label: "22.0" },
    });
    expect(svg).toContain('data-x0="7.000"');
    expect(svg).toContain("↑22.0"); // 範囲から遠い基準線は矢印のラベルだけ
    expect(svg).not.toContain(">50.0<"); // 期間の外の点（1 時間目の 50）は縦の範囲に入れない
  });
});
