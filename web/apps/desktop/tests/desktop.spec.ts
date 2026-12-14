// 対戦の画面を Electron で包んだとき、作りの土台（独自のスキーム・module の Worker・WASM・ONNX・待ち・全体の倍率の元になる窓の大きさ）が
// ブラウザと同じに動くか（GAME_UI §8.5 の S1-7）。手元でだけ回す。学習したモデルの写し（pnpm models）がなければ、その対局は飛ばす
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type ElectronApplication, type Page, _electron, expect, test } from "@playwright/test";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");
/** Node から読む electron の既定の中身は、実行ファイルの道 */
const electron = createRequire(import.meta.url)("electron") as unknown as string;
const exe = process.env.MJ_DESKTOP_EXE;
const models = exe ? join(dirname(exe), "resources", "models") : join(here, "..", "replay", "public", "models");
const s3 = existsSync(join(models, "index.json")) ? (JSON.parse(readFileSync(join(models, "index.json"), "utf8")) as { models: { id: string }[] }).models.map((m) => m.id).filter((id) => /^s3c?@/.test(id)) : [];

// 画面が置くテスト用の入口（web/apps/replay/src/game/main.ts の window.__game）のうち、ここで使う所
interface Game {
  ready: Promise<void>;
  over(): boolean;
  lines(): { type: string }[];
  timing(): Promise<{ count: number; mean: number; p95: number; max: number; pacing: { waits: number; late: number; late_max_ms: number } }>;
  fullLog(): Promise<string>;
  choices(): string[] | null;
  scale(): number;
  sent(): string[];
  config(): { game_id: string } | null;
  crashNow(message: string): void;
  crashRecord(): unknown;
}
declare global {
  interface Window {
    __game: Game;
  }
}

async function launch(query: string, extra: string[] = []): Promise<{ app: ElectronApplication; page: Page; errors: string[] }> {
  // 設定（localStorage）は毎回新しい所へ
  const profile = `--user-data-dir=${mkdtempSync(join(tmpdir(), "mj-desktop-"))}`;
  const args = [profile, ...extra, `--query=${query}`];
  const app = await _electron.launch(exe ? { executablePath: exe, args } : { executablePath: electron, args: [here, ...args] });
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.waitForFunction(() => "__game" in window);
  await page.evaluate(() => window.__game.ready);
  return { app, page, errors };
}

/** 自動の設定（自動和了・鳴きなし・ツモ切り）で 1 局を最後まで打ち、update の届いた時刻を返す */
async function playOut(page: Page, query: string) {
  await page.evaluate(() => {
    for (const k of ["autoWin", "noCalls", "autoDiscard"]) localStorage.setItem(`game.${k}`, "1");
  });
  await page.addInitScript(() => {
    const w = window as unknown as { __at: { t: number; last: string; asked: boolean }[] };
    w.__at = [];
    const W = window.Worker;
    window.Worker = class extends W {
      constructor(u: string | URL, o?: WorkerOptions) {
        super(u, o);
        this.addEventListener("message", (e) => {
          if (e.data.type === "update") w.__at.push({ t: performance.now(), last: e.data.events.at(-1).type, asked: !!e.data.choices });
        });
      }
    };
  });
  await page.goto(`app://mj/game.html?${query}`);
  await page.waitForFunction(() => window.__game.over(), null, { timeout: 150_000 });
  return page.evaluate(() => (window as unknown as { __at: { t: number; last: string; asked: boolean }[] }).__at);
}

test("a game against the RuleBots, the waits, and the log", async () => {
  const { app, page, errors } = await launch("");
  expect(await page.evaluate(() => [location.origin, isSecureContext, typeof (globalThis as { require?: unknown }).require])).toEqual(["app://mj", true, "undefined"]);
  const at = await playOut(page, "autostart=1&seed=0x5&seat=0");
  const gaps = at.slice(1).flatMap((x, i) => (at[i]!.last === "dahai" && !at[i]!.asked ? [x.t - at[i]!.t] : []));
  console.log(`after a discard: ${gaps.length} gaps, ${Math.min(...gaps).toFixed(0)}-${Math.max(...gaps).toFixed(0)} ms`);
  expect(gaps.length).toBeGreaterThan(5);
  for (const g of gaps) {
    expect(g).toBeGreaterThanOrEqual(370);
    expect(g).toBeLessThan(1300);
  }
  const log = await page.evaluate(() => window.__game.fullLog());
  expect(JSON.parse(log.split("\n")[0]!)).toMatchObject({ type: "game_start", visibility: "full" });
  // 牌譜再生で開く：同じアプリの別の窓（blob: の牌譜を読む）。ボタンは対局の終わりの窓の中（GAME_UI §9.22、#end をまとめた）
  await expect(page.locator("#table .result").first()).toBeVisible();
  if ((await page.locator("#table [data-part=game-end]").count()) === 0) await page.locator("#table .result .result-close").first().click();
  const open = page.locator("#table [data-part=game-end] .result-buttons > button", { hasText: "牌譜再生で開く" });
  const [replay] = await Promise.all([app.waitForEvent("window"), open.click()]);
  await replay.waitForFunction(() => "__replay" in window);
  await replay.waitForFunction(() => (window as unknown as { __replay: { view(): { kyoku_idx: number } | null } }).__replay.view()?.kyoku_idx === 0);
  // 外のページへは行けない・開けない
  await page.evaluate(() => void window.open("https://example.com/"));
  expect(await page.evaluate(() => fetch("https://example.com/").then(() => "fetched", () => "refused"))).toBe("refused");
  expect(app.windows().length).toBe(2);
  errors.splice(0, errors.length, ...errors.filter((e) => !e.includes("https://example.com/")));
  expect(errors).toEqual([]);
  await app.close();
});

test("a hanchan-model game: two learned models decide in the worker (ONNX, WASM)", async () => {
  test.skip(s3.length === 0, "モデルの写しがない（pnpm models）");
  const { app, page, errors } = await launch("");
  // 半荘のモデルなので半荘。最初の局が終わるまで（「次の局へ」が出るまで）
  await page.evaluate(() => {
    for (const k of ["autoWin", "noCalls", "autoDiscard"]) localStorage.setItem(`game.${k}`, "1");
  });
  await page.goto(`app://mj/game.html?autostart=1&length=hanchan&seed=0x33&seat=0&opp1=${s3[0]}&opp2=${s3.at(-1)}`);
  await page.locator("#nextKyoku").waitFor({ timeout: 150_000 });
  const lines = (await page.evaluate(() => window.__game.lines())) as { type: string; players?: { name: string }[] }[];
  expect(lines[0]!.players!.map((p) => p.name)).toEqual(["あなた", s3[0], s3.at(-1)]);
  expect(lines.filter((l) => l.type === "dahai").length).toBeGreaterThan(5);
  expect(errors).toEqual([]);
  await app.close();
});

test("the window size and full screen: the whole 1920x1080 screen is scaled to fit and centred", async () => {
  const { app, page } = await launch("autostart=1&seed=0x5&seat=0&botdelay=0&anim=0");
  await page.waitForFunction(() => window.__game.choices() !== null);
  // 窓の大きさが画面にそのまま届き、全体の倍率（@mj/table-overlay の screenFit）がかかる
  const fitted = async (w: number, h: number) => {
    await page.waitForFunction(([x, y]) => innerWidth === x && innerHeight === y, [w, h]);
    const k = Math.min(w / 1920, h / 1080);
    await page.waitForFunction((s) => Math.abs(window.__game.scale() - s) < 1e-9, k);
    // 置き直しは窓の変化が止まって 60 ms 後（倍率が同じで位置だけ変わることもある）
    const want = [(w - 1920 * k) / 2, (h - 1080 * k) / 2, 1920 * k, 1080 * k];
    const off = () =>
      page.locator("#screen").evaluate((e, want) => {
        const b = e.getBoundingClientRect();
        return Math.max(...[b.left, b.top, b.width, b.height].map((v, i) => Math.abs(v - want[i]!)));
      }, want);
    await expect.poll(off, { message: `${w}x${h}` }).toBeLessThanOrEqual(1);
  };
  const bw = await app.browserWindow(page);
  const got: string[] = [];
  for (const [w, h] of [[1280, 720], [1600, 900], [1600, 1000]] as const) {
    await bw.evaluate((b, [x, y]) => b.setContentSize(x!, y!), [w, h]);
    await fitted(w, h);
    got.push(`${w}x${h}`);
  }
  // 最小の窓（実際の画素で 1280×720、GAME_UI §9.22。拡大なしなので DIP も 1280×720）：それより小さくしようとしても 1280×720 で止まる
  await bw.evaluate((b) => b.setContentSize(1000, 560));
  await fitted(1280, 720);
  expect(await bw.evaluate((b) => b.getContentSize())).toEqual([1280, 720]);
  await bw.evaluate((b) => b.setFullScreen(true));
  const [sw, sh] = await page.evaluate(() => [screen.width, screen.height]);
  await fitted(sw!, sh!);
  await page.locator('#table .slot[data-enabled="1"]').last().click();
  const dpr = await page.evaluate(() => devicePixelRatio);
  console.log(`windows ${got.join(", ")}; full screen ${sw}x${sh} at ${dpr}`);
  await app.close();
});

test("a crash keeps its record in the app's crash folder without asking, and the rebuild tool rebuilds it (GAME_UI §9.23, plan A)", async () => {
  const { app, page, errors } = await launch("autostart=1&seed=0x5&seat=0&botdelay=0&anim=0");
  await page.waitForFunction(() => window.__game.choices() !== null);
  await page.locator('#table .slot[data-enabled="1"]').last().click();
  await page.waitForFunction(() => window.__game.choices() !== null);
  await page.evaluate(() => window.__game.crashNow("the test says it broke here"));
  await expect(page.locator("#crash")).toBeVisible();
  await expect(page.locator("#crashSave")).toBeHidden();
  const id = (await page.evaluate(() => window.__game.config()!.game_id))!;
  await expect(page.locator("#crashSaved")).toContainText(`crash の中の mj-crash-${id}.json`);
  const dir = await app.evaluate(({ app: a }) => a.getPath("userData"));
  const file = join(dir, "crash", `mj-crash-${id}.json`);
  await expect.poll(() => existsSync(file)).toBe(true);
  await expect.poll(() => readFileSync(file, "utf8").length).toBeGreaterThan(100);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(await page.evaluate(() => window.__game.crashRecord()));
  const opened = app.waitForEvent("window");
  await page.locator("#crashRebuild").click();
  const tool = await opened;
  await tool.waitForLoadState();
  expect(tool.url()).toBe("app://mj/rebuild.html");
  await tool.locator("#stored").click();
  await expect(tool.locator("#result")).toHaveAttribute("data-ok", "true", { timeout: 60_000 });
  await expect(tool.locator("#check")).toContainText("通った");
  console.log(`crash record ${file}; ${await tool.locator("#summary").textContent()} ${await tool.locator("#check").textContent()}`);
  expect(errors.filter((e) => !e.startsWith("game stopped"))).toEqual([]);
  await app.close();
});

/** アプリが終わるのを待つ（窓が全部閉じると main.mjs が app.quit） */
const closed = (app: ElectronApplication) => new Promise<void>((resolve) => app.process().once("exit", () => resolve()));

test("'quit' on the title closes the app (app:// only)", async () => {
  const { app, page, errors } = await launch("");
  await expect(page.locator("#title")).toBeVisible();
  await expect(page.locator("#titleQuit")).toBeVisible();
  await expect(page.locator("#title .menu button:visible")).toHaveText(["対局を始める", "設定", "終わる"]);
  expect(errors).toEqual([]);
  const done = closed(app);
  await page.locator("#titleQuit").click();
  await done;
});

test("'close the app' from the pause asks first: 'continue' keeps the game, 'close' closes the app", async () => {
  const { app, page, errors } = await launch("autostart=1&seed=0x5&seat=0&botdelay=0&anim=0");
  await page.waitForFunction(() => window.__game.choices() !== null);
  await page.keyboard.press("Escape");
  await expect(page.locator("#menu")).toBeVisible();
  await expect(page.locator("#closeApp")).toBeVisible();
  await page.locator("#closeApp").click();
  await expect(page.locator("#closeAsk")).toBeVisible();
  await page.locator("#closeStay").click();
  await expect(page.locator("#closeAsk")).toBeHidden();
  expect(app.windows().length).toBe(1);
  await page.locator("#closeApp").click();
  expect(errors).toEqual([]);
  const done = closed(app);
  await page.locator("#closeOk").click();
  await done;
});

// Windows の表示の拡大（125%・150%）のまね（GAME_UI §9.23）：--force-device-scale-factor。窓の大きさは DIP（CSS の px）で決まり、
// 実際の画素は × 倍率。screenFit の矩形が計算と ±1px、牌を押せる、対戦の字が実際の画素で 12px 以上（§9.22）
for (const factor of [1.25, 1.5]) {
  test(`display scale ${factor * 100}%: the screen fits within 1px, a tile can be clicked, the own text is at least 12 real px, and the minimum window is 1280x720 real px`, async () => {
    const { app, page, errors } = await launch("autostart=1&seed=0x5&seat=0&botdelay=0&anim=0", [`--force-device-scale-factor=${factor}`]);
    expect(await page.evaluate(() => devicePixelRatio)).toBe(factor);
    expect(await page.evaluate(() => document.body.dataset.font)).toBe("true");
    await page.waitForFunction(() => window.__game.choices() !== null);
    const bw = await app.browserWindow(page);
    // 置ける大きさは、画面の仕事の場所（タスクバーを除く。DIP）で決める。--force-device-scale-factor のとき、画面の側の
    // screen.width・Electron の display.size は倍率で 2 回割った値になる（2560 → 1.25 で 1638、1.5 で 1138。2026-12-14 に測った）ので使わない
    const work = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workAreaSize);
    const sizes = ([[1280, 720], [1600, 900]] as const).filter(([w, h]) => w <= work.width && h + 40 <= work.height);
    expect(sizes.length).toBeGreaterThan(0);
    const report: string[] = [];
    const check = async (w0: number, h0: number) => {
      // DIP と実際の画素の丸めで 1〜2 px ずれることがある（1.25 で 1280×722）。実際の窓の大きさで計算と比べる
      const gap = () => page.evaluate(([x, y]) => `${innerWidth}x${innerHeight} (want ${x}x${y})`, [w0, h0]);
      await expect.poll(() => page.evaluate(([x, y]) => Math.max(Math.abs(innerWidth - x!), Math.abs(innerHeight - y!)), [w0, h0]), { message: `inner size at ${factor}` }).toBeLessThanOrEqual(2).catch(async (e: unknown) => {
        throw new Error(`${String(e)}; got ${await gap()}`);
      });
      await page.waitForTimeout(200);
      const [w, h] = (await page.evaluate(() => [innerWidth, innerHeight])) as [number, number];
      const k = Math.min(w / 1920, h / 1080);
      await page.waitForFunction((s) => Math.abs(window.__game.scale() - s) < 1e-9, k);
      const want = [(w - 1920 * k) / 2, (h - 1080 * k) / 2, 1920 * k, 1080 * k];
      const off = () =>
        page.locator("#screen").evaluate((e, want) => {
          const b = e.getBoundingClientRect();
          return Math.max(...[b.left, b.top, b.width, b.height].map((v, i) => Math.abs(v - want[i]!)));
        }, want);
      await expect.poll(off, { message: `${w}x${h} at ${factor}` }).toBeLessThanOrEqual(1);
      // 字の下限：変数の値と、見えている対戦の字（卓の外。卓の字は §8.4-13 の依頼）
      const fit = await page.evaluate(() => parseFloat(getComputedStyle(document.getElementById("screen")!).getPropertyValue("--mj-fit-px")));
      expect(fit).toBeCloseTo(12 / (k * factor), 2);
      const small = await page.evaluate(() => {
        const s = window.__game.scale() * devicePixelRatio;
        const out: string[] = [];
        const walker = document.createTreeWalker(document.getElementById("screen")!, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const el = n.parentElement!;
          if (!(n.textContent ?? "").trim() || el.closest("#table, option, .sr") || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
          const px = parseFloat(getComputedStyle(el).fontSize) * s;
          if (px < 11.99) out.push(`${el.id || el.className} ${px.toFixed(2)}`);
        }
        return out;
      });
      expect(small, `${w}x${h}`).toEqual([]);
      report.push(`${w}x${h} (scale ${k.toFixed(3)}, real ${Math.round(w * factor)}x${Math.round(h * factor)})`);
      return [w, h] as const;
    };
    for (const [w0, h0] of sizes) {
      await bw.evaluate((b, [x, y]) => b.setContentSize(x!, y!), [w0, h0]);
      await check(w0, h0);
    }
    // 最小の窓（オーナーの決定 2026-12-14）：実際の画素で 1280×720（±2px）。拡大をかける前の大きさでは 1280/倍率 × 720/倍率。
    // それより小さくしようとしても止まり、使える場所に枠ごと入る
    await bw.evaluate((b) => b.setContentSize(300, 200));
    const [mw, mh] = await check(Math.ceil(1280 / factor - 1e-9), Math.ceil(720 / factor - 1e-9));
    expect(Math.abs(mw * factor - 1280), `real width ${mw * factor}`).toBeLessThanOrEqual(2);
    expect(Math.abs(mh * factor - 720), `real height ${mh * factor}`).toBeLessThanOrEqual(2);
    const outer = await bw.evaluate((b) => b.getSize());
    expect(outer[0]!).toBeLessThanOrEqual(work.width);
    expect(outer[1]!).toBeLessThanOrEqual(work.height);
    report.push(`minimum window ${outer[0]}x${outer[1]} DIP`);
    // 牌を押す：打牌が送られて、次の人の番が来る
    const before = await page.evaluate(() => window.__game.sent().length);
    await page.locator('#table .slot[data-enabled="1"]').last().click();
    await page.waitForFunction((n) => window.__game.sent().length > n, before);
    await page.waitForFunction(() => window.__game.over() || window.__game.choices() !== null);
    await page.screenshot({ path: join(here, "test-results", `scale-${factor * 100}-min.png`) });
    console.log(`scale ${factor}: ${report.join(", ")}; work area ${work.width}x${work.height}`);
    expect(errors).toEqual([]);
    await app.close();
  });
}
