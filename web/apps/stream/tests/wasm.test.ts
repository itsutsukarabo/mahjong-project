import { describe, expect, it } from "vitest";
import { hourTicks } from "../src/charts";
import { compareWasm } from "../server/wasm-check";

describe("WASM build check at startup", () => {
  const info = { sources_commit: "aaaaaaa1111", dirty: false };
  it("is quiet when the WASM was built from the current sources", () => {
    expect(compareWasm(info, { head: "aaaaaaa1111", main: "aaaaaaa1111" }, true)).toEqual([]);
  });
  it("warns when the sources moved on, locally or on main", () => {
    expect(compareWasm(info, { head: "bbbbbbb2222", main: "bbbbbbb2222" }, true)[0]).toContain("WASM が古い可能性があります");
    const onlyMain = compareWasm(info, { head: "aaaaaaa1111", main: "ccccccc3333" }, true);
    expect(onlyMain).toHaveLength(1);
    expect(onlyMain[0]).toContain("main にもっと新しい mj-core");
  });
  it("tells how to check when there is no build info, and when the page has another WASM", () => {
    expect(compareWasm(null, { head: "a", main: "a" }, null)[0]).toContain("build-info.json");
    expect(compareWasm(info, { head: "aaaaaaa1111", main: "aaaaaaa1111" }, false)[0]).toContain("pnpm --filter @mj/stream build");
  });
});

describe("hour ticks", () => {
  it("thins ticks so their labels do not overlap on a narrow chart", () => {
    // 0〜0.9 時間：広ければ 0.25 時間ごと、狭ければ間引く
    expect(hourTicks(0, 0.9, 600, 10)).toEqual([0, 0.25, 0.5, 0.75]);
    const narrow = hourTicks(0, 0.9, 90, 10);
    expect(narrow.length).toBeLessThan(4);
    const labelW = 5 * 10 * 0.9 * 0.62 + 10; // 「0.75h」の幅の見積もり
    for (let i = 1; i < narrow.length; i++) expect(((narrow[i]! - narrow[i - 1]!) / 0.9) * 90).toBeGreaterThanOrEqual(labelW - 1e-9);
    expect(hourTicks(0, 10, 400, 10)).toEqual([0, 3, 6, 9]);
  });
});
