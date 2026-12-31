// 字の下限（GAME_UI §9.22、オーナーの決定 2026-12-14）：対戦の持ち物の字は、描かれる大きさ（CSS の px × 全体の倍率 × devicePixelRatio）が
// 12px（MIN_TEXT_PX）より小さくならない。卓（#table、共通の部品）の字は配信のセッションへの依頼（§8.4-13）なので、ここでは数えない
import type { Page } from "@playwright/test";
import { expect, test } from "./guard";
import { readFileSync } from "node:fs";
import { onFailure } from "./game-actions";
import { OPEN } from "./game-windows";

test.use(onFailure);

const ALL = JSON.parse(readFileSync("tests/game-scenarios.json", "utf8")) as { name: string; seed: string; seat: number }[];
const kita = ALL.find((s) => s.name === "kita_drawn")!;
const MIN = 12;

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "窓の大きさと devicePixelRatio はテストの中で決める（phone の isMobile・hasTouch を持ち込まない）");
});

type Text = { where: string; text: string; real: number; css: number; cut: boolean };
/** 見えている対戦の持ち物の字（#table の外）と、ボタンの隅のキー（::after）の、描かれる大きさ */
async function texts(page: Page, root = "#screen"): Promise<Text[]> {
  return page.evaluate((root) => {
    const scale = window.__game.scale();
    const dpr = window.devicePixelRatio;
    const out: Text[] = [];
    const walker = document.createTreeWalker(document.querySelector(root)!, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = (n.textContent ?? "").trim();
      const el = n.parentElement!;
      if (!t || el.closest("#table, option, .sr") || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const r = document.createRange();
      r.selectNodeContents(n);
      if (![...r.getClientRects()].some((x) => x.width > 0)) continue;
      const css = parseFloat(getComputedStyle(el).fontSize);
      const box = el.closest("button") ?? el;
      out.push({ where: el.id || box.id || el.className || el.tagName, text: t.slice(0, 20), css, real: css * scale * dpr, cut: box.scrollWidth > box.clientWidth + 1 });
    }
    for (const b of document.querySelectorAll<HTMLElement>(`${root} #controls > button[data-key]`)) {
      if (!b.checkVisibility()) continue;
      const css = parseFloat(getComputedStyle(b, "::after").fontSize);
      out.push({ where: "key hint", text: b.dataset.key!, css, real: css * scale * dpr, cut: false });
    }
    return out;
  }, root);
}

function check(all: Text[], where: string) {
  expect(all.length, where).toBeGreaterThan(0);
  const small = all.filter((x) => x.real < MIN - 0.01).map((x) => `${x.where} 「${x.text}」 ${x.real.toFixed(2)}px`);
  expect(small, where).toEqual([]);
  const cut = all.filter((x) => x.cut).map((x) => `${x.where} 「${x.text}」`);
  expect(cut, where).toEqual([]);
}

for (const [w, h, dpr] of [[1280, 720, 1], [1280, 720, 1.25], [1920, 1080, 1]] as const) {
  test(`own text is at least ${MIN} real px at ${w}×${h}, devicePixelRatio ${dpr}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto("/game.html?botdelay=0");
    await page.evaluate(() => window.__game.ready);
    // 同梱の字体（@mj/fonts）で測る（§9.22：PC に Noto がなくても同じ字）
    expect(await page.evaluate(() => document.body.dataset.font)).toBe("true");
    const scale = await page.evaluate(() => window.__game.scale());
    // 変数の値：下限 ÷（倍率 × dpr）
    const fit = await page.evaluate(() => getComputedStyle(document.getElementById("screen")!).getPropertyValue("--mj-fit-px"));
    expect(parseFloat(fit)).toBeCloseTo(MIN / (scale * dpr), 2);
    check(await texts(page), "title");
    await page.locator("#titleStart").click();
    check(await texts(page), "setup");
    await page.locator("#setupBack").click();
    await page.locator("#titlePrefs").click();
    check(await texts(page), "prefs");
    await page.locator("#prefsClose").click();
    await page.goto(`/game.html?autostart=1&seed=${kita.seed}&seat=${kita.seat}&botdelay=0&anim=0&hideseed=1&time=30.0,20.0`);
    await page.evaluate(() => window.__game.ready);
    await page.waitForFunction(() => window.__game.choices() !== null);
    const game = await texts(page);
    expect(game.filter((x) => x.where === "key hint").map((x) => x.text)).toEqual(["N", "⇧N"]);
    check(game, "game");
    await page.locator('#controls button[data-kind="nuki"]').click();
    check(await texts(page), "pick mode");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    check(await texts(page), "pause");
    await page.locator("#quit").click();
    check(await texts(page), "leave");
    // 1920×1080・拡大なしでは、対戦の字は元の大きさのまま（下限 12px より大きい）
    if (w === 1920 && dpr === 1) {
      await page.locator("#stay").click();
      await page.keyboard.press("Escape");
      const hint = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector("#controls > button[data-key]")!, "::after").fontSize));
      expect(hint).toBe(13);
    }
    expect(errors).toEqual([]);
    await ctx.close();
  });
}

test("a new devicePixelRatio re-computes the floor on resize", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.goto("/game.html?botdelay=0");
  await page.evaluate(() => window.__game.ready);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1.5, mobile: false });
  // 頭のない Chromium のなりすましでは matchMedia の change が来ないので、窓の大きさが変わったときの道（resize）で確かめる
  await page.evaluate(() => window.dispatchEvent(new Event("resize")));
  await expect.poll(() => page.evaluate(() => parseFloat(getComputedStyle(document.getElementById("screen")!).getPropertyValue("--mj-fit-px")))).toBeCloseTo(12 / ((720 / 1080) * 1.5), 2);
  await ctx.close();
});

// 窓の中の字（札・名前・選択の欄・数と文字の欄・成績の表）もスマホの大きさで下限より小さくならない（Q-対戦-3 の答え a、オーナー 2026-12-31。
// 前は大きさを書いていない字が body の 20px のままで、844×390 で 7〜8px ほどだった）。選択の欄の字は option の中なので、欄そのものの字の大きさで数える
for (const [w, h] of [[844, 390], [667, 375]] as const) {
  for (const id of ["lobby", "online", "rulesEdit", "rulesNotice", "setup"]) {
    test(`text in the window ${id} is at least ${MIN} real px at ${w}×${h} (a phone on its side)`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: { width: w, height: h } });
      const page = await ctx.newPage();
      const root = await OPEN[id]!(page, "&time=none");
      await expect(page.locator(root)).toBeVisible();
      // 窓の中の字だけ（窓の外の上のボタン 3 つは game-rules-panel.spec.ts の「the three top buttons keep the text floor…」。Q-対戦-6）
      const all = await texts(page, root);
      expect(all.length, id).toBeGreaterThan(3);
      const fields = await page.evaluate((r) => {
        const scale = window.__game.scale();
        return [...document.querySelectorAll<HTMLElement>(`${r} select, ${r} input`)]
          .filter((e) => e.checkVisibility())
          .map((e) => ({ where: e.id || e.getAttribute("aria-label") || e.tagName, text: e.tagName, css: parseFloat(getComputedStyle(e).fontSize), real: parseFloat(getComputedStyle(e).fontSize) * scale * window.devicePixelRatio, cut: false }));
      }, root);
      if (id !== "rulesNotice") expect(fields.length, id).toBeGreaterThan(0);
      const small = [...all, ...fields].filter((x) => x.real < MIN - 0.01).map((x) => `${x.where} 「${x.text}」 ${x.real.toFixed(2)}px`);
      expect(small, id).toEqual([]);
      await ctx.close();
    });
  }
}
