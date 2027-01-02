// 3D の卓の測りの頁（第三段階の S8、オーナー 2027-01-02 18:25）：決まった卓を描き終えると、1 行（GPU の名前・画面の大きさ・秒数・コマ数・中央・95% 点・落ちたコマ）を出す。
// 描けない所（WebGL なし）では webgl=none の 1 行。数の良し悪しはここでは見ない（表を決めるのはオーナーが手元の端末で測った後）
import { expect, test } from "./guard";

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で確かめる");
});

test("bench3d: draws the fixed table for the given seconds and prints one line", async ({ page }) => {
  await page.goto("bench3d.html?s=1");
  await expect(page.locator("body")).toHaveAttribute("data-bench", "done", { timeout: 20_000 });
  const line = (await page.locator("#out").textContent()) ?? "";
  console.log(`bench3d: ${line}`);
  expect(line).toMatch(/^bench3d v1 \| gpu=[^|]+ \| screen=\d+x\d+@[\d.]+ \| (webgl=none|seconds=1 \| frames=\d+ \| median_ms=[\d.]+ \| p95_ms=[\d.]+ \| dropped=\d+)$/);
});
