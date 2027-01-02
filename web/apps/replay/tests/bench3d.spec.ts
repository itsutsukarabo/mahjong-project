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

/** 描き終えた canvas の赤い画素（萬子・中の字の赤。卓・牌の地・裏の色〔COLORS_3D〕には赤がない）の数 */
const redPixels = async (page: import("@playwright/test").Page) =>
  page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>("#stage canvas")!;
    const t = document.createElement("canvas");
    t.width = c.width;
    t.height = c.height;
    const x = t.getContext("2d")!;
    x.drawImage(c, 0, 0);
    const d = x.getImageData(0, 0, t.width, t.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i]! > 150 && d[i + 1]! < 90 && d[i + 2]! < 90) n++;
    return n;
  });

test("S1: the lying tiles wear the faces of the 2D atlas (red ink appears only with the faces)", async ({ page }) => {
  await page.goto("bench3d.html?s=1");
  await expect(page.locator("body")).toHaveAttribute("data-bench", "done", { timeout: 20_000 });
  test.skip((await page.locator("#out").textContent())!.includes("webgl=none"), "WebGL が使えない所");
  const withFaces = await redPixels(page);
  await page.goto("bench3d.html?s=1&faces=0");
  await expect(page.locator("body")).toHaveAttribute("data-bench", "done", { timeout: 20_000 });
  const without = await redPixels(page);
  console.log(`S1 faces: red pixels ${withFaces} with the faces, ${without} without`);
  expect(without).toBe(0);
  expect(withFaces).toBeGreaterThan(200);
});
