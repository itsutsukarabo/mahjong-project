// フィーバーの部品（GAME_UI §10.1.8、段 A1）：見本のページ（fever.html。手で作った卓の状態に案の名前でフィーバーの欄を入れたもの）で、
// 帯・札の印・小さな知らせ・アリスの並び・まとめの結果の窓が出ること、欄のない卓では何も出ないこと、置き場所がほかの部品に重ならないこと、
// 字の下限（§9.22）。対局（GameSession）でフィーバーを打つのは A2 から
import type { Page } from "@playwright/test";
import { expect, test, hang } from "./guard";
import { expectUnder } from "./fever-stack";
import { onFailure } from "./game-actions";

test.use(onFailure);

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で確かめる（窓の大きさはテストの中で決める）");
});

type R = { x: number; y: number; w: number; h: number };
const hit = (a: R, b: R) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const inside = (a: R, b: R) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;

async function open(page: Page, q: string): Promise<void> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`/fever.html?${q}`);
  // 頁が例外で止まったら、待つ上限まで待たずに落とす
  await expect.poll(async () => errors.length > 0 || (await page.locator("body[data-ready='1']").count()) > 0).toBe(true);
  expect(errors).toEqual([]);
}

/** 部品の矩形（1920×1080 の座標。zoom の中の offset で測る） */
const boxOf = (page: Page, sel: string) =>
  page.$$eval(sel, (es) => es.map((e) => { const h = e as HTMLElement; return { id: h.id || h.dataset.seat || "", x: h.offsetLeft - (h.id === "fever-band" ? h.offsetWidth / 2 : 0), y: h.offsetTop - (h.id === "fever-band" ? h.offsetHeight / 2 : 0), w: h.offsetWidth, h: h.offsetHeight }; }));

for (const view of [0, 1, 2]) {
  test(`fever band, plate marks and notices (view ${view}) sit clear of the plates, hands, rivers and buttons`, async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await open(page, `scene=band&view=${view}`);
    await expect(page.locator("#fever-band")).toHaveText("ダブルフィーバー");
    // 席 1 がダブル、ほかの 2 人はツモ切りだけ（字で分かる。枠の形も違う）
    const marks = await page.$$eval(".fv-mark", (es) => es.map((e) => [Number((e as HTMLElement).dataset.seat), (e as HTMLElement).dataset.kind, e.textContent]));
    expect(marks.sort()).toEqual([[0, "tsumogiri", "ツモ切りだけ"], [1, "double", "ダブル"], [2, "tsumogiri", "ツモ切りだけ"]]);
    expect(await page.$$eval(".fv-note", (es) => es.map((e) => e.textContent))).toEqual(
      ["ロン 34 点", "ロン 4 点", "ツモ 14 点"].map((w) => `${["あなた", "AI（s3c u150）", "RuleBot"][(1 - view + 3) % 3]}${w}`),
    );
    const { rects, pushed, fixed } = await page.evaluate(() => window.__fever.layout());
    expect(pushed).toEqual([]);
    const others: [string, R][] = [
      ...Object.entries(rects).filter(([id]) => /^(plate-|auto-|settings|exit|clock|dora|sticks)/.test(id)),
      ...Object.entries(fixed.hand).map(([p, r]) => [`hand-${p}`, r] as [string, R]),
      ...Object.entries(fixed.river).map(([p, r]) => [`river-${p}`, r] as [string, R]),
      ...Object.entries(fixed.riverExt).map(([p, r]) => [`riverExt-${p}`, r] as [string, R]),
      ["drawn", fixed.drawn],
      // 描いた牌と、抜いた牌の 8 枚の欄（REPLAY_UI §3.1.1。窓が 1920×1080 なので倍率は 1）
      ...(await page.$$eval("#screen [data-part=nuki], #screen .tile", (es) =>
        es.filter((e) => !e.closest(".fv-layer")).map((e): [string, R] => {
          const r = e.getBoundingClientRect();
          return [e.matches(".tile") ? `tile-${(e as HTMLElement).dataset.tile}` : "nuki", { x: r.x, y: r.y, w: r.width, h: r.height }];
        }),
      )),
    ];
    expect(others.filter(([id]) => id === "nuki").length).toBe(3);
    const mine = [...(await boxOf(page, ".fv-mark")), ...(await boxOf(page, "#fever-notices"))];
    expect(mine.length).toBe(4);
    const screen = { x: 0, y: 0, w: 1920, h: 1080 };
    for (const m of mine) {
      expect(inside(m, screen), `${m.id} on screen`).toBe(true);
      expect(others.filter(([, r]) => hit(m, r)).map(([id]) => id), `${m.id} overlaps`).toEqual([]);
    }
    expect(mine.filter((a, i) => mine.some((b, j) => i !== j && hit(a, b))).map((m) => m.id), "fever parts overlap each other").toEqual([]);
    // 帯は中央の板の中
    const [band] = await boxOf(page, "#fever-band");
    expect(inside(band!, fixed.center), JSON.stringify(band)).toBe(true);
  });
}

test("the notices of fever reach declarations: newest first among the wins, the double one in two lines, all inside their box", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await open(page, "scene=declared");
  expect(await page.$$eval(".fv-note", (es) => es.map((e) => [(e as HTMLElement).dataset.kind, e.textContent]))).toEqual([
    ["reach", "RuleBotフィーバーリーチ"],
    ["hora", "AI（s3c u150）ロン 34 点"],
    ["reach", "AI（s3c u150）ダブルフィーバーリーチ"],
  ]);
  const lines = await page.$$eval(".fv-note[data-kind=reach] .fv-note-what", (es) => es.map((e) => Math.round(e.getBoundingClientRect().height / 26)));
  expect(lines).toEqual([1, 2]);
  const [box] = await boxOf(page, "#fever-notices");
  const last = await page.$eval(".fv-note:last-child", (e) => (e as HTMLElement).offsetTop + (e as HTMLElement).offsetHeight);
  expect(last).toBeLessThanOrEqual(box!.h);
});

test("a table without fever fields shows nothing new", async ({ page }) => {
  await open(page, "scene=none");
  expect(await page.locator("#fever").count()).toBe(0);
  expect(await page.locator(".fv-band, .fv-mark, .fv-note, .result, .fv-summary").count()).toBe(0);
});

test("the window of a win: the largest one (15 alice tiles, 9 yaku, 2 melds) with the confirm button stays inside the smallest screen, over the band and the marks", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, "scene=win");
  const box = page.locator("#table .result, #screen .result").first();
  await expect(box.locator(".alice-cell")).toHaveCount(7);
  await page.screenshot({ path: test.info().outputPath("win.png") });
  // 窓もボタンも画面の中で、窓の中に巻き物（はみ出し）がない
  const r = (await box.boundingBox())!;
  const b = (await page.locator("#winOk").boundingBox())!;
  for (const x of [r, b]) expect([x.x >= 0, x.y >= 0, x.x + x.width <= 1280, x.y + x.height <= 720]).toEqual([true, true, true, true]);
  expect(await box.evaluate((e) => [e.scrollHeight <= e.clientHeight + 1, e.scrollWidth <= e.clientWidth + 1])).toEqual([true, true]);
  await expectUnder(page, "#screen .result", { parts: 4, overlaps: 0 });
});

test("the summary window lists the wins with the han_linear text, the rake and score changes", async ({ page }) => {
  await open(page, "scene=summary");
  expect(await page.$$eval("#fever-summary li", (es) => es.map((e) => [(e as HTMLElement).dataset.kind, e.textContent]))).toEqual([
    ["hora", "1. AI（s3c u150） ツモ　立直（1 翻）・赤 7（2 翻）　3 翻 × 1 点 ＋ ヒット 2 × 2 点、2 人から ＝ 14 点"],
    ["hora", "2. AI（s3c u150） ロン（← あなた）　立直（1 翻）・赤 7（2 翻）　2 翻 × 2 点 ＝ 4 点"],
    ["hora", "3. AI（s3c u150） ロン（← RuleBot）　立直（1 翻）・赤 7（2 翻）　13 翻 × 2 点 ＋ ヒット 4 × 2 点 ＝ 34 点"],
    ["rake", "レーキ AI（s3c u150） −5 点"],
    ["score", "あなた 0 → 62（+62）"],
    ["score", "AI（s3c u150） 0 → −20（−20）"],
    ["score", "RuleBot 0 → −42（−42）"],
  ]);
  const [box] = await boxOf(page, "#fever-summary");
  // 中身の大きさで決まる窓も画面の中（transform で真ん中に合わせるので、ここでは画面の上での矩形で見る）
  const r = await page.locator("#fever-summary").boundingBox();
  const vp = page.viewportSize()!;
  expect(box!.w).toBeGreaterThan(0);
  expect(r!.x >= 0 && r!.y >= 0 && r!.x + r!.width <= vp.width && r!.y + r!.height <= vp.height).toBe(true);
});

for (const [w, h, dpr] of [[1280, 720, 1], [1920, 1080, 1]] as const) {
  test(`fever text is at least 12 real px and not cut at ${w}×${h}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
    const page = await ctx.newPage();
    for (const scene of ["band", "win", "summary", "declared"]) {
      await open(page, `scene=${scene}`);
      const all = await page.evaluate(() => {
        const scale = window.__fever.scale();
        const out: { text: string; real: number; cut: boolean }[] = [];
        const walker = document.createTreeWalker(document.getElementById("fever")!, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const t = (n.textContent ?? "").trim();
          const el = n.parentElement!;
          if (!t || !el.checkVisibility({ checkVisibilityCSS: true })) continue;
          const box = el.closest<HTMLElement>(".fv-mark, .fv-note-what, .fv-note, .fv-band, li") ?? el;
          out.push({ text: t, real: parseFloat(getComputedStyle(el).fontSize) * scale * window.devicePixelRatio, cut: box.scrollWidth > box.clientWidth + 1 });
        }
        return out;
      });
      expect(all.length, scene).toBeGreaterThan(0);
      expect(all.filter((x) => x.real < 12 - 0.01).map((x) => `${x.text} ${x.real.toFixed(2)}`), scene).toEqual([]);
      expect(all.filter((x) => x.cut).map((x) => x.text), scene).toEqual([]);
    }
    await ctx.close();
  });
}
