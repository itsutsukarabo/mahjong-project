// 配信の e2e の共通の test（2026-12-16 オーナー：落ちたときだけ、原因を追える記録を残す）。trace・画面の写しは playwright.project.ts の use、
// ここでは落ちたときに「測った枠の値」（boxes.json）を足す。次の回が test-results/ を消しても残るように写すのは tests/keep-failures.ts
import { type Page, test as base } from "@playwright/test";

export { chromium, expect, type Page } from "@playwright/test";

/** 今の画面の主な部品の枠・中身の大きさ・字の大きさ（id・data-box・data-part・data-key・data-seat のあるもの） */
const boxes = (page: Page) =>
  page.evaluate(() => ({
    url: location.href,
    window: [innerWidth, innerHeight, devicePixelRatio],
    fonts: [...document.fonts].map((f) => `${f.family} ${f.weight} ${f.status}`),
    body: { ...document.body.dataset },
    boxes: [...document.querySelectorAll<HTMLElement>("body [id], body [data-box], body [data-part], body [data-key], body [data-seat]")].map((e) => {
      const b = e.getBoundingClientRect();
      return {
        at: [e.id && `#${e.id}`, e.getAttribute("class") && `.${e.getAttribute("class")}`, ...["box", "part", "key", "seat"].map((k) => e.dataset[k] !== undefined && `${k}=${e.dataset[k]}`)].filter(Boolean).join(" "),
        rect: [b.x, b.y, b.width, b.height],
        client: [e.clientWidth, e.clientHeight],
        scroll: [e.scrollWidth, e.scrollHeight],
        font: getComputedStyle(e).fontSize,
      };
    }),
  }));

export const test = base.extend({
  page: async ({ page }, use, info) => {
    await use(page);
    if (info.status === info.expectedStatus || page.isClosed()) return;
    // 画面が固まって落ちたときに、ここで待ち続けない
    const got = await Promise.race([boxes(page).catch((e: unknown) => ({ error: String(e) })), new Promise((r) => setTimeout(() => r({ error: "timeout" }), 5000))]);
    await info.attach("boxes.json", { body: JSON.stringify(got, null, 1), contentType: "application/json" });
  },
});
