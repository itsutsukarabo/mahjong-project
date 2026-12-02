// 配信画面の再生の操作（STREAM_UI §3.8）。テスト用の一時フォルダに 2 つの牌譜を置く：
// 一番新しい u0000020（RuleBot 同士の半荘 10 局、注釈あり）と、前の u0000010（学習の自己対戦 1 局）。
// 一時停止・1手進む・1手戻る・局の移動・飛ぶ・過去の牌譜・止めているあいだ次へ進まない・最新に戻る・速さで、
// 表示（位置・手牌の下の帯の AI の判断・全席の判断カード・隅の表示）が正しく変わること、
// ?controls=0 で部品が出ないこと、部品がマウスで出て隠れること、局面の写しと牌譜再生画面のリンクを確かめる
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const fixtures = join(app, "..", "replay", "public", "fixtures");
const shots = join(app, "..", "replay", "tests", "__screenshots__");
const NEW = "u0000020/mjpy-777-20.greedy";
const OLD = "u0000010/mjpy-777-10.greedy";

let root = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

function put(update: number, name: string, log: string, annot: string): void {
  const d = join(root, "samples", `u${String(update).padStart(7, "0")}`);
  mkdirSync(d, { recursive: true });
  copyFileSync(join(fixtures, log), join(d, `${name}.greedy.mjlog.jsonl`));
  copyFileSync(join(fixtures, annot), join(d, `${name}.greedy.annot.jsonl`));
}

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-ctl-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  root = mkdtempSync(join(tmpdir(), "mj-stream-ctl-"));
  writeFileSync(join(root, "config.json"), JSON.stringify({ name: "s1a3" }));
  const stats = Array.from({ length: 5 }, (_, i) => JSON.stringify({ update: i + 1, time: 1795860000 + i * 10, elapsed: (i + 1) * 300, stage: "1a", play: { latest: { hora_rate: 0.2 } } }));
  writeFileSync(join(root, "stats.jsonl"), `${stats.join("\n")}\n`);
  put(10, "mjpy-777-10", "rl-u157.mjlog.jsonl", "rl-u157.annot.jsonl");
  put(20, "mjpy-777-20", "rulebot.mjlog.jsonl", "rulebot.annot.jsonl");
  const port = 5590 + info.workerIndex;
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [join(app, "server", "main.ts"), "--run", root, "--port", String(port), "--poll", "150", "--dist", dist], { stdio: ["ignore", "pipe", "pipe"] });
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start")), 20_000);
    server!.stdout!.on("data", (d: Buffer) => {
      if (String(d).includes("stream: http")) {
        clearTimeout(t);
        resolve();
      }
    });
    server!.on("exit", (c) => reject(new Error(`server exited ${c}`)));
  });
});

test.afterAll(() => {
  server?.kill();
  if (root) rmSync(root, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

async function open(page: Page, query = ""): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${base}/?anim=0&speed=200${query}`);
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(NEW);
  return errors;
}

const pos = (page: Page) => page.evaluate(() => window.__stream.position());

/**
 * 今の時点で、表示が注釈どおりか：判断カード（全席）はその局の今までの最後の判断、手牌の下の帯は下の席の今の時点の判断があるときだけ確率が出る
 */
async function expectDecisionsShown(page: Page): Promise<void> {
  const r = await page.evaluate(() => {
    const p = window.__stream.position()!;
    const seat = window.__stream.seat()!;
    const ds = window.__stream.decisions();
    const out: string[] = [];
    for (const card of document.querySelectorAll<HTMLElement>("#seatband .seatp")) {
      const s = Number(card.dataset.seat);
      const mine = ds.filter((d) => d.seat === s && d.event <= p.event).map((d) => d.event);
      const want = mine.length > 0 ? Math.max(...mine) : null;
      const c = card.querySelector<HTMLElement>("[data-part=decision-card]");
      const got = c ? Number(c.dataset.event) : null;
      if (want !== got) out.push(`seat ${s}: card for event ${got}, want ${want}`);
      if (c && (want === p.event) !== c.classList.contains("dcard-fresh")) out.push(`seat ${s}: fresh mark wrong`);
    }
    const bandHas = document.querySelectorAll(".self .band-p").length > 0;
    const wantBand = ds.some((d) => d.seat === seat && d.event === p.event);
    if (bandHas !== wantBand) out.push(`band: shown ${bandHas}, want ${wantBand} at event ${p.event}`);
    return out;
  });
  expect(r).toEqual([]);
}

test("pauses, steps, moves between kyoku, jumps, picks a past log and returns to the latest", async ({ page }) => {
  const errors = await open(page);
  // 一時停止（スペース）：隅に「一時停止中」、止めているあいだは進まない
  await page.keyboard.press(" ");
  await expect(page.locator("#modeBadge")).toHaveText("⏸ 一時停止中");
  const p0 = (await pos(page))!;
  expect(p0).toMatchObject({ manual: true, paused: true });
  await page.waitForTimeout(800);
  expect((await pos(page))!.event).toBe(p0.event);
  // 下の席の判断の時点へ飛ぶ（局と手を選ぶ）→ 帯に確率、その席のカードが「いまの判断」
  const seat = (await page.evaluate(() => window.__stream.seat()))!;
  const d = (await page.evaluate(() => window.__stream.decisions())).filter((x) => x.seat === seat)[3]!;
  await page.evaluate(() => (window as unknown as { __showControls: () => void }).__showControls());
  await page.locator("[data-ctl=event]").fill(String(d.event));
  await page.locator("[data-ctl=event]").press("Enter");
  await expect.poll(async () => (await pos(page))!.event).toBe(d.event);
  await expectDecisionsShown(page);
  // 1手戻る（←）：巻き戻し中。帯とカードがその時点のものに戻る
  await page.keyboard.press("ArrowLeft");
  await expect.poll(async () => (await pos(page))!.event).toBe(d.event - 1);
  await expect(page.locator("#modeBadge")).toHaveText("⏪ 巻き戻し中");
  await expectDecisionsShown(page);
  await page.keyboard.press("ArrowLeft");
  await expectDecisionsShown(page);
  // 1手進む（→）
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await pos(page))!.event).toBe(d.event);
  await expect(page.locator("#modeBadge")).toHaveText("⏸ 一時停止中");
  await expectDecisionsShown(page);
  // 局の移動（↓ 次の局・↑ 前の局）と局の頭（Home）
  await page.keyboard.press("ArrowDown");
  await expect.poll(async () => await pos(page)).toMatchObject({ kyoku: 1, event: 0 });
  await expectDecisionsShown(page);
  await page.keyboard.press("ArrowDown");
  await expect.poll(async () => (await pos(page))!.kyoku).toBe(2);
  await page.keyboard.press("ArrowUp");
  await expect.poll(async () => (await pos(page))!.kyoku).toBe(1);
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await pos(page))!.event).toBe(5);
  await page.keyboard.press("Home");
  await expect.poll(async () => await pos(page)).toMatchObject({ kyoku: 1, event: 0 });
  // 局の一覧から選ぶ
  await page.evaluate(() => (window as unknown as { __showControls: () => void }).__showControls());
  await page.locator("[data-ctl=kyoku]").selectOption("4");
  await expect.poll(async () => await pos(page)).toMatchObject({ kyoku: 4, event: 0 });
  await expectDecisionsShown(page);
  // 速さを変える（画面から）
  await page.locator("[data-ctl=speed]").selectOption("100");
  // 再開：手で操作しているあいだは、牌譜の終わりで止まり、次の牌譜へ進まない
  await page.locator("[data-ctl=kyoku]").selectOption("9");
  const len = await page.evaluate(() => Number((document.querySelector("[data-ctl=event]") as HTMLInputElement).max));
  await page.locator("[data-ctl=event]").fill(String(len - 3));
  await page.locator("[data-ctl=event]").press("Enter");
  await page.keyboard.press(" ");
  await expect(page.locator("#modeBadge")).toHaveText("▶ 手動で再生中");
  // （和了の結果の窓はいつもどおり hold の 5 秒出してから進むので、待つのは長めに）
  await expect.poll(async () => (await pos(page))!.paused, { timeout: 15_000 }).toBe(true);
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => window.__stream.current())).toBe(NEW);
  await expect(page.locator("[data-part=game-end]")).toBeVisible();
  // 過去の牌譜を選ぶ：止まった状態で読み込み、隅に「過去の牌譜」
  await page.locator("[data-ctl=sample]").selectOption(OLD);
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(OLD);
  await expect(page.locator("#modeBadge")).toContainText("過去の牌譜");
  await expectDecisionsShown(page);
  // 最新に戻る（L）：いつもの自動再生（一番新しい牌譜から）
  await page.keyboard.press("l");
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(NEW);
  await expect.poll(async () => (await pos(page))!.manual).toBe(false);
  await expect(page.locator("#modeBadge")).toBeHidden();
  const e1 = (await pos(page))!.event;
  await expect.poll(async () => (await pos(page))!.event, { timeout: 5000 }).toBeGreaterThan(e1);
  // 名札に「段位 —」を出さない（AI・ボットの席）
  await expect(page.locator(".plate-rank")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("shows the controls only while the mouse moves, and not at all with controls=0", async ({ page }) => {
  await open(page);
  const bar = page.locator("#controls");
  await expect(bar).not.toHaveClass(/ctl-on/);
  await page.mouse.move(300, 600);
  await page.mouse.move(320, 620);
  await expect(bar).toHaveClass(/ctl-on/);
  await page.mouse.move(page.viewportSize()!.width - 5, 5); // 卓の外（右の欄）へ
  await expect(bar).not.toHaveClass(/ctl-on/, { timeout: 5000 });
  // ?controls=0：部品を作らない
  await page.goto(`${base}/?anim=0&speed=200&controls=0`);
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(NEW);
  await page.mouse.move(300, 600);
  await page.mouse.move(320, 620);
  await expect(page.locator("#controls")).toHaveCount(0);
  await expect(page.locator("[data-ctl]")).toHaveCount(0);
});

test("copies the position and links to the same position in the replay screen", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page);
  await page.keyboard.press(" ");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  for (let i = 0; i < 7; i++) await page.keyboard.press("ArrowRight");
  await expect.poll(async () => await pos(page)).toMatchObject({ kyoku: 2, event: 7 });
  await page.keyboard.press("c");
  await expect(page.locator("#toast")).toContainText("局面を写しました");
  // （Windows のクリップボードは改行を CRLF にして返す）
  const text = (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n");
  const meta = await page.evaluate(() => ({ seat: window.__stream.seat(), id: window.__stream.current() }));
  const gameId = JSON.parse(
    (await (await page.request.get(`${base}/api/log?id=${encodeURIComponent(NEW)}`)).text()).split("\n")[0]!,
  ).game_id as string;
  expect(text).toContain(`牌譜: ${NEW}（実験 s1a3）`);
  expect(text).toContain(`game_id: ${gameId}`);
  expect(text).toMatch(/局: [東南西北]\d局 \d+本場（kyoku_idx 2、局の一覧の 3 番目）/);
  expect(text).toMatch(/event_idx: 7（\w+）/);
  expect(text).toContain(`席: ${meta.seat}（下の席`);
  expect(await page.evaluate(() => window.__stream.copied())).toBe(text);
  // 牌譜再生画面のリンク：同じ局面（局の一覧の番号・event_idx・席）が開く
  const url = /牌譜再生画面: (\S+)/.exec(text)![1]!;
  expect(url).toBe(await page.locator("[data-ctl=replay]").getAttribute("href"));
  test.skip(!existsSync(join(app, "..", "replay", "dist", "index.html")), "牌譜再生画面が作られていない（pnpm build）");
  const r = await context.newPage();
  await r.goto(url);
  // 牌譜再生画面のテスト用の入口（apps/replay の window.__replay）
  type ReplayHook = { __replay: { ready: Promise<void>; position(): { kyoku: number; event: number } | null } };
  await r.evaluate(() => (window as unknown as ReplayHook).__replay.ready);
  expect(await r.evaluate(() => (window as unknown as ReplayHook).__replay.position())).toEqual({ kyoku: 2, event: 7 });
  expect(await r.locator("#viewSeat").inputValue()).toBe(String(meta.seat));
  await expect(r.locator("#error")).toHaveText("");
});

test("screenshot controls", async ({ page }, info) => {
  const compare = !!process.env.CI && process.platform === "linux";
  test.skip(!compare && !process.env.UPDATE_SNAPSHOTS, "スナップショットは ubuntu の CI でだけ比べる");
  test.skip(!process.env.UPDATE_SNAPSHOTS && !existsSync(join(shots, `stream-controls-${info.project.name}.png`)), "まだスナップショットがない");
  await page.clock.setFixedTime(new Date((1795860000 + 100) * 1000));
  await open(page);
  await page.keyboard.press(" ");
  await page.keyboard.press("ArrowDown");
  for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowLeft");
  await expect.poll(async () => await pos(page)).toMatchObject({ kyoku: 1, event: 11 });
  await page.evaluate(() => window.__stream.tip(0));
  await page.mouse.move(300, 600);
  await page.mouse.move(320, 620);
  await expect(page.locator("#controls")).toHaveClass(/ctl-on/);
  await expect(page).toHaveScreenshot("controls.png");
});
