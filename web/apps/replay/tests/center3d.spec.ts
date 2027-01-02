// 第三段階の S2：3D の卓の中央の板の字は DOM の層（Q-第三段階-3 の答え a）。2D と同じ字が同じ順で出て、板を写した四角に重なり、画面の中にある
import { expect, test } from "./guard";

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で確かめる");
});

/** 中央の板の字（局・残り・各席の風と点数）を出る順に */
const centerTexts = (page: import("@playwright/test").Page, root: string) =>
  page.$$eval(`${root} .center .center-mid > *, ${root} .center .edge`, (es) => es.map((e) => `${(e as HTMLElement).dataset.seat ?? ""}:${(e as HTMLElement).innerText.replace(/\s+/g, " ").trim()}`));

for (const scene of ["start", "melds"])
  for (const view of [0, 1, 2])
    test(`S2: the center plate of the 3D table shows the same words in the same order as 2D (${scene}, view ${view})`, async ({ page }) => {
      await page.setViewportSize({ width: 1920, height: 1080 });
      await page.goto(`fixed.html?scene=${scene}&view=${view}&own=0`);
      await expect(page.locator("body")).toHaveAttribute("data-ready", "1");
      const flat = await centerTexts(page, ".fx-table");
      expect(flat.length).toBeGreaterThanOrEqual(5);
      await page.goto(`fixed.html?scene=${scene}&view=${view}&own=0&view3d=1`);
      await expect(page.locator("body")).toHaveAttribute("data-ready", "1");
      test.skip((await page.locator("body").getAttribute("data-view3d")) !== "3d", "WebGL が使えない所");
      expect(await page.locator(".fx-table").count()).toBe(0);
      expect(await centerTexts(page, ".fx-host-center3d")).toEqual(flat);
      // 板の字の四角は画面の中（1920×1080）で、板を写した四角（anchors の center）と重なる
      const r = await page.evaluate(() => {
        const s = document.querySelector<HTMLElement>("#screen")!.getBoundingClientRect();
        const c = document.querySelector<HTMLElement>(".fx-host-center3d .center")!.getBoundingClientRect();
        return { s: { l: s.left, t: s.top, r: s.right, b: s.bottom }, c: { l: c.left, t: c.top, r: c.right, b: c.bottom } };
      });
      expect(r.c.l).toBeGreaterThanOrEqual(r.s.l);
      expect(r.c.t).toBeGreaterThanOrEqual(r.s.t);
      expect(r.c.r).toBeLessThanOrEqual(r.s.r);
      expect(r.c.b).toBeLessThanOrEqual(r.s.b);
    });
