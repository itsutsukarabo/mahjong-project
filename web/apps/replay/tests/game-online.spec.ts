// オンライン対戦の骨組み（GAME_UI §10.2.12）：本物のサーバー（web/apps/game-server）を起動し、別々のブラウザの文脈で 2〜3 人の画面を同時に動かす。
// 見るのは、つながって最後まで打てること、各画面が受けた WebSocket の中身そのものに、ほかの人の牌・鍵・種・待ちの範囲がないこと、切れた席。
// サーバーは空いている番号で待ち受ける（ほかのセッションの番号を使わない）。番号は起動の行から読む
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, type BrowserContext, expect, type Page, test } from "@playwright/test";

const server = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "game-server");
let child: ChildProcess;
let port = 0;

test.describe.configure({ mode: "serial" });

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "pc", "PC の横画面で確かめる");
});

test.beforeAll(async ({}, info) => {
  if (info.project.name !== "pc") return;
  execFileSync(process.execPath, [join(server, "node_modules", "vite", "bin", "vite.js"), "build", "--logLevel", "error"], { cwd: server, stdio: "pipe" });
  // 待ちなし（サーバーの側の設定。この PC だけで待ち受けるときにだけ効く）
  child = spawn(process.execPath, [join(server, "dist", "main.js")], { env: { ...process.env, MJ_GS_HOST: "127.0.0.1", MJ_GS_PORT: "0", MJ_GS_HOST_PASSWORD: "", MJ_GS_TEST_NO_WAIT: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  port = await new Promise<number>((resolve, reject) => {
    let err = "";
    child.stderr!.on("data", (d) => (err += String(d)));
    child.stdout!.on("data", (d) => {
      const m = String(d).match(/127\.0\.0\.1:(\d+)\/health/);
      if (m) resolve(Number(m[1]));
    });
    child.on("exit", (c) => reject(new Error(`the server stopped (${c}): ${err}`)));
  });
});

// 自分が起動した子だけを止める
test.afterAll(() => void child?.kill());

interface Screen {
  ctx: BrowserContext;
  page: Page;
  frames: string[];
  errors: string[];
}

async function open(browser: Browser, query: string): Promise<Screen> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  const frames: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("websocket", (ws) => ws.on("framereceived", (f) => void frames.push(String(f.payload))));
  await page.goto(`/online.html?port=${port}&${query}`);
  await expect(page.locator("#room")).not.toBeEmpty();
  return { ctx, page, frames, errors };
}

/** 選択肢のボタンを押し続ける（ツモ切り・見送り・最初のもの）。until が true になるか、対局が終わるまで */
async function playOn(s: Screen, until: () => boolean = () => false): Promise<number> {
  let n = 0;
  for (;;) {
    const state = s.page.locator("#state");
    const any = s.page.locator("#choices button").first();
    await expect(state.filter({ hasText: /終わり|続けられません/ }).or(any).first()).toBeVisible({ timeout: 60_000 });
    if ((await state.textContent()) !== "対局中" || until()) return n;
    const cut = s.page.locator('#choices button[data-action^="dahai:"][data-action$=":tsumogiri"], #choices button[data-action="pass"]').first();
    await ((await cut.count()) > 0 ? cut : any).click();
    n++;
  }
}

const parse = (s: Screen) => s.frames.map((f) => JSON.parse(f) as Record<string, unknown>);
const lines = (s: Screen) => parse(s).flatMap((m) => (m.type === "update" ? (m.events as Record<string, unknown>[]) : []));
const mine = (s: Screen) => parse(s).find((m) => m.type === "created" || m.type === "joined") as { room: string; seat: number; seat_key: string };

function checkFrames(all: Screen[]): void {
  for (const s of all) {
    const me = mine(s);
    const raw = s.frames.join("\n");
    for (const bad of ['"pile"', "wall_salt", "game_seed", '"pacing"', "afterDiscard"]) expect(raw).not.toContain(bad);
    for (const o of all) if (o !== s) expect(raw).not.toContain(mine(o).seat_key);
    const ls = lines(s);
    expect(ls[0]!.visibility).toBe(`seat:${me.seat}`);
    for (const e of ls) {
      expect(e).not.toHaveProperty("wall");
      if (e.type === "kyoku_start") (e.tehais as string[][]).forEach((h, x) => expect(h.every((t) => t === "?")).toBe(x !== me.seat));
      if (e.type === "tsumo") expect(e.pai === "?").toBe(e.actor !== me.seat);
    }
    expect(s.errors).toEqual([]);
  }
}

test("2 people and an AI: two screens play one kyoku to the end at the same time, each with its own view only", async ({ browser }) => {
  const a = await open(browser, "name=主&ai=2");
  const b = await open(browser, `name=友人&room=${mine(a).room}`);
  await expect(a.page.locator("#seats")).toHaveText("主・友人・RuleBot");
  await expect(b.page.locator("#start")).toBeHidden();
  await a.page.locator("#start").click();
  const [na, nb] = await Promise.all([playOn(a), playOn(b)]);
  // 種は決めていない（サーバーが乱数で作る）ので、どの対局でも成り立つことだけを見る：親は必ず 1 回は選ぶ
  expect(na + nb).toBeGreaterThan(0);
  for (const s of [a, b]) await expect(s.page.locator("#state")).toHaveText("終わり");
  expect(lines(a).length).toBe(lines(b).length);
  expect(lines(a).at(-1)!.type).toBe("game_end");
  // 卓が描かれている（席の札に 2 人の名前）
  for (const s of [a, b]) await expect(s.page.locator("#screen")).toContainText("友人");
  checkFrames([a, b]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

test("3 people: one screen closes in the middle; the others see it and play to the end", async ({ browser }) => {
  const a = await open(browser, "name=A");
  const b = await open(browser, `name=B&room=${mine(a).room}`);
  const c = await open(browser, `name=C&room=${mine(a).room}`);
  await a.page.locator("#start").click();
  await expect(b.page.locator("#state")).toHaveText("対局中");
  // 親（A）の判断で止まっている間に C が閉じる
  await expect(a.page.locator("#choices button").first()).toBeVisible();
  const held = [...c.frames];
  await c.ctx.close();
  await expect(a.page.locator("#seats")).toHaveText("A・B・C〔切断中〕");
  await Promise.all([playOn(a), playOn(b)]);
  for (const s of [a, b]) await expect(s.page.locator("#state")).toHaveText("終わり");
  expect(lines(a).length).toBe(lines(b).length);
  checkFrames([a, b, { ...c, frames: held }]);
  await Promise.all([a, b].map((s) => s.ctx.close()));
});

test("a wrong invite is refused, and a full room takes nobody else", async ({ browser }) => {
  const a = await open(browser, "name=主&ai=1,2");
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`/online.html?port=${port}&name=x&room=0000000000000000`);
  await expect(page.locator("#note")).toHaveText("no_room");
  await page.goto(`/online.html?port=${port}&name=x&room=${mine(a).room}`);
  await expect(page.locator("#note")).toHaveText("full");
  await ctx.close();
  await a.ctx.close();
});
