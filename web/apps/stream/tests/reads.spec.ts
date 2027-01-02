// AI の読み（STREAM_UI §3.2.1）と、低い画面の他家の手牌（REPLAY_UI §7.3）のテスト。予測の付いた注釈（s2b-A u300 の
// rl-s2b-predict、LOG_FORMAT §6.1 の predict.candidates・reads）を流し、名前の行の聴牌・和了の確率と、判断カードの候補ごとの
// 放銃の確率が注釈の値のとおりに出ること、どの時点でもはみ出さないこと、reads=0 で出ないことを確かめる。
// 予測のない注釈で何も出ないことは stream.spec.ts（rl-u157）で確かめる。deal_in_by のない注釈で相手ごとの内訳が出ないこともここ
// （ある注釈は dealinby.spec.ts）。
// あわせて、ツモった北を抜いたときの色（REPLAY_UI §5.4）が配信画面でも出ることを確かめる
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "./fixture";
import { testPort } from "./ports";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const fixtures = join(app, "..", "replay", "public", "fixtures");
const shots = join(app, "..", "replay", "tests", "__screenshots__");
const T0 = 1795860000;
const SAMPLE = "u0000300/mjpy-777-100000060.fresh.greedy";

interface Row {
  kyoku_idx: number;
  event_idx: number;
  seat: number;
  predict?: { winner?: number[]; reads?: { seat_rel: number; tenpai?: number }[]; candidates?: { action: string; deal_in?: number }[] };
}
const annot: Row[] = readFileSync(join(fixtures, "rl-s2b-predict.annot.jsonl"), "utf8")
  .split("\n")
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l) as Row);
const pc = (p: number) => (p >= 0.995 ? "100%" : p < 0.005 ? "<1%" : `${Math.round(p * 100)}%`);

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-reads-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-reads-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s2b-A" }));
  const row = (u: number) => JSON.stringify({ update: u, time: T0 + u * 40, elapsed: u * 40, stage: "2b", totals: { kyokus: u * 1700 }, play: { latest: { hora_rate: 0.27, deal_in_rate: 0.13, riichi_rate: 0.36, call_rate: 0.3, avg_hora_points: 8400 } } });
  writeFileSync(join(run, "stats.jsonl"), `${Array.from({ length: 300 }, (_, i) => row(i + 1)).join("\n")}\n`);
  const d = join(run, "samples", "u0000300");
  mkdirSync(d, { recursive: true });
  for (const x of ["mjlog", "annot"]) copyFileSync(join(fixtures, `rl-s2b-predict.${x}.jsonl`), join(d, `mjpy-777-100000060.fresh.greedy.${x}.jsonl`));
  const port = testPort(5890, info.workerIndex);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [join(app, "server", "main.ts"), "--gen", "none", "--run", run, "--port", String(port), "--poll", "150", "--dist", dist], { stdio: ["ignore", "pipe", "pipe"] });
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start")), 20_000);
    server!.stdout!.on("data", (b: Buffer) => {
      if (String(b).includes("stream: http")) {
        clearTimeout(t);
        resolve();
      }
    });
    server!.on("exit", (c) => reject(new Error(`server exited ${c}`)));
  });
});

test.afterAll(() => {
  server?.kill();
  if (run) rmSync(run, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

async function open(page: Page, query = ""): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto(`${base}/?bgm=0&speed=100000${query.includes("anim=") ? "" : "&anim=0"}${query}`);
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).toBe(SAMPLE);
  return errors;
}

/** はみ出し：名前の行が切れる・カードの中身が切れる・カードが卓に重なる・他家の牌が帯の外に出る */
const layoutProblems = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    const table = document.querySelector(".stage")!.getBoundingClientRect();
    for (const h of document.querySelectorAll<HTMLElement>(".seatp-head")) if (h.scrollWidth > h.clientWidth + 1) out.push("a name line is cut");
    for (const c of document.querySelectorAll<HTMLElement>("[data-part=decision-card]")) {
      const r = c.getBoundingClientRect();
      if (c.scrollHeight > c.clientHeight + 1) out.push(`card ${c.dataset.seat} clipped`);
      if (r.bottom > table.top + 0.5) out.push(`card ${c.dataset.seat} overlaps the table`);
      for (const row of c.querySelectorAll<HTMLElement>(".drow3")) {
        if (row.scrollWidth > row.clientWidth + 1) out.push(`card ${c.dataset.seat}: a row overflows`);
        const rr = row.getBoundingClientRect();
        if (rr.bottom > r.bottom + 0.5 || rr.right > r.right + 0.5) out.push(`card ${c.dataset.seat}: a row is cut`);
      }
    }
    for (const s of document.querySelectorAll<HTMLElement>("#table .strip")) {
      const sr = s.getBoundingClientRect();
      for (const t of s.querySelectorAll<HTMLElement>(".tile")) {
        // 抜いた牌の欄（帯の外の側の列、nuki-beside）は、わざと帯の外に置く（REPLAY_UI §3.1.1。北抜きのある卓は全部、2027-01-02）
        if (t.closest(".nuki-beside")) continue;
        const b = t.getBoundingClientRect();
        if (b.width > 0 && (b.top < sr.top - 1 || b.bottom > sr.bottom + 1 || b.left < sr.left - 1 || b.right > sr.right + 1)) out.push(`seat ${s.dataset.seat}: a tile is outside the strip`);
      }
    }
    return [...new Set(out)];
  });

test("shows each seat's AI reads inside its own card (tenpai and win chances), deal-in chance for each candidate, as in the annotation", async ({ page }) => {
  const errors = await open(page);
  expect(await page.evaluate(() => window.__stream.reads())).toBe(annot.filter((a) => a.predict?.reads || a.predict?.candidates).length);
  const decisions = await page.evaluate(() => window.__stream.decisions());
  const seat = await page.evaluate(() => window.__stream.seat());
  expect(seat).toBe(0);
  let checked = 0;
  for (const d of decisions) {
    await page.evaluate((e) => window.__stream.hold(e), d.event);
    expect(await layoutProblems(page), `event ${d.event}`).toEqual([]);
    // 各席のカードの中：その席の今までの最後の判断の読み（2026-12-11 オーナー：推測の値はその席のカードの中に。名前の行には出さない）
    await expect(page.locator("[data-part=reads]")).toHaveCount(0);
    await expect(page.locator(".seatp-head")).not.toContainText(["%"]);
    for (const s of [0, 1, 2]) {
      const last = annot.filter((x) => x.kyoku_idx === 0 && x.seat === s && x.event_idx <= d.event).at(-1);
      const ol = page.locator(`.dcard[data-seat="${s}"] [data-part=seat-outlook]`);
      if (!last || !(last.predict?.reads || last.predict?.winner)) {
        await expect(ol).toHaveCount(0);
        continue;
      }
      for (const rel of [1, 2]) {
        const t = last.predict!.reads!.find((r) => r.seat_rel === rel)!.tenpai!;
        await expect(ol.locator(`.vw-row[data-seat="${(s + rel) % 3}"] [data-part=read-tenpai]`)).toHaveText(pc(t));
      }
      for (const rel of [0, 1, 2]) await expect(ol.locator(`.vw-row[data-seat="${(s + rel) % 3}"] [data-part=read-win]`)).toHaveText(pc(last.predict!.winner![rel]!));
      await expect(ol.locator("[data-part=read-ryukyoku]")).toHaveText(`流局 ${pc(last.predict!.winner![3]!)}`);
      await expect(ol.locator(`.vw-row[data-seat="${s}"] [data-part=read-tenpai]`)).toHaveCount(0); // 自分の聴牌は出さない
      // 表の行ごとに、どのセルも同じ 1 行に並ぶ（列の数と行の中の数が合っている。CI の写しで、見立てのない注釈の表がずれていた）
      const lines = await ol.evaluate((e) => [...e.querySelectorAll(".vw-row")].map((r) => new Set([...r.children].map((c) => Math.round(c.getBoundingClientRect().top))).size));
      expect(lines.every((x) => x === 1), `event ${d.event} seat ${s}`).toBe(true);
    }
    // 判断カード：候補ごとの放銃の確率（打牌の候補）
    const a = annot.find((x) => x.kyoku_idx === 0 && x.event_idx === d.event && x.seat === d.seat)!;
    const card = page.locator(`[data-part=decision-card][data-seat="${d.seat}"]`);
    const rows = await card.locator(".drow3:not(.drow3-cols)").evaluateAll((els) =>
      els.map((r) => ({ act: (r as HTMLElement).innerText, deal: r.querySelector("[data-part=deal-in]")?.textContent ?? null })),
    );
    // この注釈（s2b-A、予測の作りを直す前のモデル）には deal_in_by がないので、相手ごとの内訳は出ない（合計だけ）
    await expect(page.locator("[data-part=deal-in-by]")).toHaveCount(0);
    const withDeal = (a.predict?.candidates ?? []).filter((c) => typeof c.deal_in === "number");
    if (withDeal.length > 0) {
      expect(rows.some((r) => r.deal !== null), `event ${d.event}`).toBe(true);
      for (const r of rows.filter((x) => x.deal !== null)) expect(withDeal.map((c) => pc(c.deal_in!))).toContain(r.deal);
      checked++;
    }
  }
  expect(checked).toBeGreaterThan(10);
  expect(errors).toEqual([]);
});

test("reads=0 shows none of the reads", async ({ page }) => {
  const errors = await open(page, "&reads=0");
  expect(await page.evaluate(() => window.__stream.reads())).toBe(0);
  await page.evaluate(() => window.__stream.hold(49));
  await expect(page.locator("[data-part=decision-card]")).toHaveCount(3);
  await expect(page.locator("[data-part=reads], [data-part=deal-in], .drow-reads, [data-part=seat-outlook]")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("opponents' sideways tiles are larger on 1280×720 and never leave their strip", async ({ page }, info) => {
  await open(page);
  const sizes = new Set<number>();
  const decisions = await page.evaluate(() => window.__stream.decisions());
  for (const e of [0, ...decisions.map((d) => d.event), 200]) {
    await page.evaluate((x) => window.__stream.hold(x), e);
    expect(await layoutProblems(page), `event ${e}`).toEqual([]);
    const w = await page.locator("#table .strip .hand .tile").evaluateAll((els) => els.map((t) => Math.round(Math.min(t.getBoundingClientRect().width, t.getBoundingClientRect().height))));
    for (const x of w) sizes.add(x);
  }
  // 横向きの牌の短い辺：1280×720 は前の 18px から 22px 以上（REPLAY_UI §7.3）、1920×1080 は前と同じ 29px
  if (info.project.name === "stream-720") expect(Math.min(...sizes)).toBeGreaterThanOrEqual(22);
  else expect([...sizes]).toEqual([29]);
});

test("kita with the drawn north darkens that north for 2 s (REPLAY_UI §5.4); kita from the hand does not", async ({ page }) => {
  const errors = await open(page, "&anim=1");
  const uses = await page.evaluate(() => window.__stream.drawnUses(0));
  expect(uses).toEqual([
    { event: 4, kind: "kita", used: "hand" },
    { event: 14, kind: "kita", used: "hand" },
    { event: 90, kind: "kita", used: "drawn" },
  ]);
  await page.evaluate(() => window.__stream.stepTo(90));
  const f = page.locator("[data-flash]");
  await expect(f).toHaveCount(1);
  expect(await f.evaluate((e) => [e.dataset.key, e.dataset.tile, e.getAnimations().some((a) => (a.effect as KeyframeEffect).getKeyframes().some((k) => k.filter === "brightness(0.86)"))])).toEqual(["k:1:1", "N", true]);
  // 2.2 秒たつと消える（本当の時間で待つ）
  await expect(f).toHaveCount(0, { timeout: 5000 });
  await page.evaluate(() => window.__stream.stepTo(4));
  await expect(page.locator("[data-flash]")).toHaveCount(0);
  expect(await page.evaluate(() => window.__stream.flashes())).toBe(0);
  expect(errors).toEqual([]);
});

const compare = !!process.env.CI && process.platform === "linux";
test("screenshot reads", async ({ page }, info) => {
  test.skip(!compare && !process.env.UPDATE_SNAPSHOTS, "スナップショットは ubuntu の CI でだけ比べる");
  test.skip(!process.env.UPDATE_SNAPSHOTS && !existsSync(join(shots, `stream-reads-${info.project.name}.png`)), "まだスナップショットがない");
  await page.clock.setFixedTime(new Date((T0 + 300 * 40 + 60) * 1000));
  await open(page, "&controls=0");
  await page.evaluate(() => window.__stream.hold(49));
  await page.evaluate(() => window.__stream.tip(0));
  await expect(page).toHaveScreenshot("reads.png");
});
