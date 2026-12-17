// フィーバーの和了の窓（STREAM_UI §3.8・REPLAY_UI §5.3、オーナー 2026-12-17）：配信の 3 つの大きさ × 今の形・固定レイアウトで、一番長い中身でも
// 窓の中が切れない（配信ではスクロールできない）。固定レイアウトでは字も 12px 以上。めくりは 1.2 秒で終わり、窓は今と同じ長さ（hold）で閉じる
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./fixture";
import { testPort } from "./ports";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const NL = String.fromCharCode(10);
type Ev = Record<string, unknown> & { type: string; game_id: string; kyoku_idx: number; event_idx: number; actor: number; pai: string };
const EVENTS = readFileSync(join(app, "..", "..", "..", "docs", "spec", "samples", "fever_full.jsonl"), "utf8").trim().split(NL).map((l) => JSON.parse(l) as Ev);
const WIN = EVENTS.find((e) => e.type === "hora")!;
const IDS = ["riichi", "ippatsu", "menzen_tsumo", "pinfu", "tanyao", "iipeikou", "haitei", "chiitoi_quads", "red_seven", "rainbow_seven", "dora", "aka", "ura", "kita"];
const flips = (n: number) => ({ alice_flipped: Array.from({ length: n }, (_, i) => ["7pr", "9p", "Fm", "E", "7sn"][i % 5]), alice_steps: Array.from({ length: n }, (_, i) => ({ hits: 1, fall: i === n - 1 })), alice_hits: n });
/** 最初の和了の欄を替える。twice なら、すぐ後に同じ和了をもう 1 つ（同時のロン）。後の行の event_idx はずらす */
const change = (more: object, twice = false): string =>
  EVENTS.flatMap((e) => {
    if (e !== WIN) return [twice && e.kyoku_idx === WIN.kyoku_idx && e.event_idx > WIN.event_idx ? { ...e, event_idx: e.event_idx + 1 } : e];
    const h = { ...e, ...more };
    return twice ? [h, { ...h, actor: 1, event_idx: e.event_idx + 1 }] : [h];
  }).map((e) => JSON.stringify(e)).join(NL) + NL;
const LOGS = {
  plain: change({}),
  // 役が一番多く、ツモの長い点の字、めくった牌 15 枚
  long: change({ ...flips(15), target: 0, yaku: IDS.map((id) => ({ id, han: 4 })), han: 56, points: 172, deltas: [172, -86, -86] }),
  // 同時のロン：役 8 つずつ、7 枚ずつ（全部が並ぶ一番長い形）
  double_ron: change({ ...flips(7), yaku: IDS.slice(0, 8).map((id) => ({ id, han: 2 })), han: 16, points: 46, deltas: [46, 0, -46] }, true),
} as const;
const NAMES = Object.keys(LOGS) as (keyof typeof LOGS)[];
const idOf = (name: keyof typeof LOGS) => `u0000010/mjpy-1-${NAMES.indexOf(name) + 1}.fresh.sample`;

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-fw-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-fw-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s3" }));
  writeFileSync(join(run, "stats.jsonl"), `${JSON.stringify({ update: 10, time: 1795860000, elapsed: 600, stage: "3", totals: { kyokus: 1000 }, play: { latest: { hora_rate: 0.2 } } })}${NL}`);
  for (const name of NAMES) {
    const p = join(run, "samples", idOf(name));
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(`${p}.mjlog.jsonl`, LOGS[name]);
    // 配信は注釈のある牌譜だけを流す。最初の打牌に 1 行付ける
    const cut = EVENTS.find((e) => e.type === "dahai")!;
    const act = `dahai:${cut.pai}`;
    writeFileSync(`${p}.annot.jsonl`, JSON.stringify({ game_id: cut.game_id, kyoku_idx: cut.kyoku_idx, event_idx: cut.event_idx - 1, seat: cut.actor, decision: act, choices: [act], policy: [[act, 1]], model: "s3@u10" }) + NL);
  }
  const port = testPort(7380, info.workerIndex);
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

for (const layout of ["", "&layout=fixed"])
  for (const [w, h] of [[1920, 1080], [2560, 1440], [1280, 720]] as const)
    test(`a fever window is whole at ${w}×${h}${layout ? " (fixed layout)" : ""}: the longest win, two wins at once`, async ({ page }, info) => {
      test.skip(info.project.name !== "stream", "大きさはこのテストの中で変える");
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      await page.setViewportSize({ width: w, height: h });
      await page.goto(`${base}/?bgm=0&se=0&speed=2000&hold=100000&anim=0${layout}`);
      await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).not.toBeNull();
      const bad: string[] = [];
      for (const name of NAMES) {
        await page.evaluate((id) => window.__stream.pick(id), idOf(name));
        await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(idOf(name));
        await page.evaluate((n) => window.__stream.stepTo(n), WIN.event_idx + (name === "double_ron" ? 1 : 0));
        await expect(page.locator(".result-hora")).toHaveCount(name === "double_ron" ? 2 : 1);
        // 同時のロン：前の和了は人と点だけ（中身は 1 つ前の窓で出した）、最後の和了は全部
        await expect(page.locator(".result-linear")).toHaveCount(name === "double_ron" ? 2 : 1);
        await expect(page.locator(".result-alice")).toHaveCount(1);
        if (process.env.MJ_SHOTS) await page.screenshot({ path: join(process.env.MJ_SHOTS, `stream-${name}-${w}${layout ? "-fixed" : ""}.png`) });
        const got = await page.locator("[data-part=result]").evaluate((r) => {
          const b = r.getBoundingClientRect();
          const small = [...r.querySelectorAll<HTMLElement>("*")].filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()) && e.getBoundingClientRect().height > 0 && document.body.dataset.layout === "fixed" && parseFloat(getComputedStyle(e).fontSize) < 12); // 12px は 1920×1080 の座標（§3.13）
          return { over: [r.scrollWidth - r.clientWidth, r.scrollHeight - r.clientHeight], screen: b.top >= 0 && b.left >= 0 && b.bottom <= innerHeight && b.right <= innerWidth, small: small.map((e) => e.className) };
        });
        if (got.over.some((x) => x > 1) || !got.screen || got.small.length) bad.push(`${name}: ${JSON.stringify(got)}`);
      }
      expect(bad).toEqual([]);
      expect(errors).toEqual([]);
    });

for (const layout of ["", "&layout=fixed"])
  test(`the stream flips the tiles when it steps to a win, and then shows the points${layout ? " (fixed layout)" : ""}`, async ({ page }) => {
    await page.goto(`${base}/?bgm=0&se=0&speed=2000&hold=100000&anim=1${layout}`);
    await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).not.toBeNull();
    await page.evaluate((id) => window.__stream.pick(id), idOf("plain"));
    await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(idOf("plain"));
    await page.evaluate((n) => window.__stream.stepTo(n), WIN.event_idx);
    const win = page.locator("[data-part=result]");
    await expect(win).toHaveAttribute("data-alice", "flipping");
    await expect(win.locator(".result-linear")).toBeHidden();
    await expect(win).toHaveAttribute("data-alice", "done", { timeout: 5000 });
    await expect(win.locator(".result-linear")).toHaveText("13 翻 × 2 点 ＋ ヒット 3 × 2 点 ＝ 32 点");
    await expect(win.locator(".result-linear")).toBeVisible();
    // 飛んだときはめくらない
    await page.evaluate((n) => window.__stream.hold(n), WIN.event_idx - 1);
    // 描いたその場で読む（後から読むと、めくり終わっただけの done と見分けられない）
    expect(await page.evaluate(async (n) => {
      await window.__stream.hold(n);
      return document.querySelector("[data-part=result]")?.getAttribute("data-alice");
    }, WIN.event_idx)).toBe("done");
  });

test("the stream opens a window at every win of a fever kyoku, also the second and later ones", async ({ page }) => {
  test.setTimeout(120_000);
  const wins = EVENTS.filter((e) => e.type === "hora").map((e) => e.event_idx);
  expect(wins.length).toBeGreaterThanOrEqual(3);
  await page.addInitScript(() => {
    const w = window as unknown as { __wins: number[] };
    w.__wins = [];
    new MutationObserver(() => {
      const v = window.__stream?.view();
      if (v?.event_type === "hora" && document.querySelector("#table [data-part=result]") && !w.__wins.includes(v.event_idx)) w.__wins.push(v.event_idx);
    }).observe(document, { childList: true, subtree: true });
  });
  await page.goto(`${base}/?bgm=0&se=0&speed=5&hold=60&anim=0`);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __wins: number[] }).__wins), { timeout: 60_000 }).toEqual(wins);
});
