// テスト用の入口（window.__game・道具の __rebuild）の扱い（GAME_UI §9.24）
// 1. 配る版（MJ_TEST_HOOKS=0 で作る）には入口の中身が入らない。2. 自動の操作でない（navigator.webdriver が false）画面には置かない。入口なしでも打てる
// 3. 入口から読めるのは画面が持っているものだけ：席視点版の行・卓に、牌山・塩・他家の手牌・他家のツモ・種が入らない（config() の種は別：§9.24）
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, hang } from "./guard";
import { onFailure } from "./game-actions";

test.use(onFailure);

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で確かめる");
});

const assetsText = (dir: string) =>
  readdirSync(join(dir, "assets"))
    .filter((f) => f.endsWith(".js"))
    .map((f) => readFileSync(join(dir, "assets", f), "utf8"))
    .join("\n");

test("a build made with MJ_TEST_HOOKS=0 has no test hooks; the usual build has them", async () => {
  test.setTimeout(hang(180_000));
  const out = mkdtempSync(join(tmpdir(), "mj-nohooks-"));
  try {
    const vite = join(app, "node_modules", "vite", "bin", "vite.js");
    execFileSync(process.execPath, [vite, "build", "--outDir", out, "--emptyOutDir", "--logLevel", "error"], { cwd: app, env: { ...process.env, MJ_TEST_HOOKS: "0" }, stdio: "pipe" });
    const js = assetsText(out);
    for (const name of ["crashNow", "rawAct", "crashRecord", "__rebuild"]) expect(js, name).not.toContain(name);
    // 描くたびに読むだけの window.__game?.onDraw は残る（置く側がないので何もしない）
    expect(js).toContain("__game");
    const usual = assetsText(join(app, "dist"));
    for (const name of ["crashNow", "rawAct", "__rebuild"]) expect(usual, name).toContain(name);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("a page that is not driven by automation gets no hooks, and the game still plays", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false }));
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  // 種と席を決める：でたらめな種だと、最初の判断がポンの応答で、押せる牌が出ないことがある（CI の run 49467110785）。親なら最初の判断は必ず打牌
  await page.goto("/game.html?seed=0x5&seat=0&botdelay=0&anim=0");
  await expect(page.locator("#title")).toBeVisible({ timeout: hang(30_000) });
  expect(await page.evaluate(() => [navigator.webdriver, typeof window.__game])).toEqual([false, "undefined"]);
  await page.locator("#titleStart").click();
  await page.locator("#opp1").selectOption("rulebot");
  await page.locator("#opp2").selectOption("rulebot");
  await page.locator("#startBtn").click();
  // 入口がないので、画面の様子で見る：押せる牌が出たら押すと、手牌の数（押せる区画）が一度消え、卓の字（残りの枚数）が進む
  const slot = page.locator('#table .slot[data-enabled="1"]').last();
  await expect(slot).toBeVisible({ timeout: hang(30_000) });
  const tableText = () => page.locator("#table").innerText();
  const before = await tableText();
  await slot.click();
  await expect.poll(tableText, { timeout: hang(10_000) }).not.toBe(before);
  expect(await page.evaluate(() => typeof window.__game)).toBe("undefined");
  await page.goto("/rebuild.html");
  await expect(page.locator("h1")).toBeVisible();
  expect(await page.evaluate(() => typeof (window as unknown as { __rebuild?: unknown }).__rebuild)).toBe("undefined");
  expect(errors).toEqual([]);
});

test("what the hooks can read is only what the screen holds: no wall, salt, other hands or other draws", async ({ page }) => {
  test.setTimeout(hang(120_000));
  await page.addInitScript(() => {
    for (const k of ["autoWin", "noCalls", "autoNuki", "autoDiscard"]) localStorage.setItem(`game.${k}`, "1");
  });
  await page.goto("/game.html?seed=0x5&seat=1&botdelay=0&anim=0&opp1=rulebot&opp2=rulebot&autostart=1");
  await page.evaluate(() => window.__game.ready);
  await page.waitForFunction(() => window.__game.over(), null, { timeout: hang(60_000) });
  const got = await page.evaluate(() => ({ lines: window.__game.lines(), view: window.__game.view() }));
  const me = 1;
  const start = got.lines.find((l) => l.type === "game_start")!;
  expect(start.visibility).toBe(`seat:${me}`);
  expect((start.seed as Record<string, unknown>).game_seed).toBeUndefined();
  let tsumo = 0;
  for (const l of got.lines) {
    expect(l).not.toHaveProperty("wall");
    expect(l).not.toHaveProperty("wall_salt");
    if (l.type === "kyoku_start") (l.tehais as string[][]).forEach((h, seat) => expect(h.every((t) => t === "?"), `tehai ${seat}`).toBe(seat !== me));
    if (l.type === "tsumo" && l.actor !== me) {
      expect(l.pai).toBe("?");
      tsumo++;
    }
  }
  expect(tsumo).toBeGreaterThan(5);
  // 卓の状態（view）も同じ：他家の手牌は伏せたまま（局が終わった後でも、ロンなどで見せた手のほかは中身がない）
  const json = JSON.stringify(got.view);
  expect(json).not.toContain('"wall"');
  // 全情報版（牌山入り）は、終わった後にだけ局を進める側が渡す（途中は断る：GAME_PROTOCOL §3 の log）
  expect(await page.evaluate(() => window.__game.fullLog())).toContain('"wall"');
});
