// 重さの上限を守る（STREAM_UI §3.10）：配信画面を数分流して、コマの間隔と 50ms 以上止まる処理（long task）を測り、
// 上限を超えたら失敗にする。CPU を 4 倍遅くした条件でも測る。1920×1080 の project でだけ回す（CI の時間を抑える）。
// CI の機械（ヘッドレス・GPU なし）での上限で、実際の配信の PC の上限（§3.10 の表）より緩い。悪くなったことに気づくための見張り
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "@playwright/test";
import type { PerfSummary } from "../src/perf";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const fixtures = join(app, "..", "replay", "public", "fixtures");
const T0 = 1795860000;

/** 上限（docs/spec/STREAM_UI.md §3.10）。数字の根拠は §3.10 の実測 */
export const BUDGET = {
  normal: { p95: 20, over50PerMin: 1, longTasksPerMin: 1, longMax: 120 },
  slow4x: { p95: 34, over50PerMin: 6, longTasksPerMin: 12, longMax: 250 },
};

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  test.skip(info.project.name !== "stream", "1920×1080 の project でだけ測る");
  dist = join(app, `dist-test-perf-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-perf-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s1b5" }));
  const row = (u: number) => JSON.stringify({ update: u, time: T0 + u * 40, elapsed: u * 40, stage: "1b", totals: { kyokus: u * 1700 }, play: { latest: { hora_rate: 0.27 + (u % 7) / 300, deal_in_rate: 0.13, riichi_rate: 0.36, call_rate: 0.3, avg_hora_points: 8400 } } });
  writeFileSync(join(run, "stats.jsonl"), `${Array.from({ length: 1000 }, (_, i) => row(i + 1)).join("\n")}\n`);
  // RuleBot 同士の半荘（10 局）と学習の自己対戦（予測つきの注釈：AI の読みも描く。STREAM_UI §3.2.1）
  for (const [u, name, src] of [[999, "mjpy-777-100000001.fresh.greedy", "rulebot"], [1000, "mjpy-777-100000002.fresh.greedy", "rl-s2b-predict"]] as const) {
    const d = join(run, "samples", `u${String(u).padStart(7, "0")}`);
    mkdirSync(d, { recursive: true });
    copyFileSync(join(fixtures, `${src}.mjlog.jsonl`), join(d, `${name}.mjlog.jsonl`));
    copyFileSync(join(fixtures, `${src}.annot.jsonl`), join(d, `${name}.annot.jsonl`));
  }
  const port = 5790 + info.workerIndex;
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [join(app, "server", "main.ts"), "--gen", "none", "--run", run, "--port", String(port), "--dist", dist], { stdio: ["ignore", "pipe", "pipe"] });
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
  if (run) rmSync(run, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

/** 画面を流して seconds 秒測る（最初の warmup 秒は除く）。10 秒ごとのまとめを返す */
async function measure(page: Page, seconds: number, throttle = 1): Promise<{ windows: PerfSummary[]; minutes: number }> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  if (throttle > 1) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
  }
  // 牌の動きは入れたまま、速めに流す（1 手 150ms）。BGM は CI では切る（音の装置がない）
  await page.goto(`${base}/?speed=150&hold=600&bgm=0&perfsec=10&autolight=0`);
  await expect.poll(() => page.evaluate(() => window.__stream?.current() ?? null), { timeout: 30_000 }).not.toBeNull();
  await page.waitForTimeout(5000);
  await page.evaluate(() => (window as unknown as { __perf: { flush(): void } }).__perf.flush());
  const pos = () => page.evaluate(() => `${window.__stream.current()}#${window.__stream.event()}`);
  // 10 秒ごとの位置が、毎回その前と違う（止まった画面を測っていない）。牌譜は 2 つしかなく繰り返すので、
  // 「全部が違う」ではなく「続けて同じでない」で確かめる（同じ位置に 10 秒いたら止まっている）
  let prev = await pos();
  let same = 0;
  // AI の読み（予測つきの注釈の牌譜を流している時間）も測っていること
  const reads = () => page.evaluate(() => window.__stream.reads());
  let readsSeen = await reads();
  for (let t = 0; t < seconds; t += 10) {
    await page.waitForTimeout(10_000);
    const now = await pos();
    if (now === prev) same++;
    prev = now;
    readsSeen = Math.max(readsSeen, await reads());
  }
  expect(same, "playback advanced during every 10 seconds of the measurement").toBe(0);
  expect(readsSeen, "a log with the AI's reads was played during the measurement").toBeGreaterThan(0);
  const windows = await page.evaluate(() => {
    const p = (window as unknown as { __perf: { flush(): PerfSummary; history: PerfSummary[] } }).__perf;
    p.flush();
    return p.history.slice(1);
  });
  expect(errors).toEqual([]);
  return { windows: windows.filter((w) => !w.hidden && w.frames > 0), minutes: seconds / 60 };
}

/** 上限を超えたものの一覧（空なら合格） */
function problems(name: string, r: { windows: PerfSummary[]; minutes: number }, b: (typeof BUDGET)["normal"]): string[] {
  const w = r.windows;
  const p95 = Math.max(...w.map((x) => x.p95));
  const over50 = w.reduce((a, x) => a + x.over50, 0);
  const longs = w.reduce((a, x) => a + x.longTasks, 0);
  const longMax = Math.max(0, ...w.map((x) => x.longMax));
  console.log(`${name}: windows ${w.length}, worst p95 ${p95}ms, over50 ${over50}, long tasks ${longs} (max ${longMax}ms), heap ${w[0]?.heapMB}→${w.at(-1)?.heapMB}MB, dom ${w[0]?.nodes}→${w.at(-1)?.nodes}`);
  const out: string[] = [];
  if (w.length === 0) out.push("no windows");
  if (p95 > b.p95) out.push(`worst 10s-window p95 frame time ${p95} > ${b.p95}`);
  if (over50 / r.minutes > b.over50PerMin) out.push(`frames over 50ms per minute ${over50 / r.minutes} > ${b.over50PerMin}`);
  if (longs / r.minutes > b.longTasksPerMin) out.push(`long tasks per minute ${longs / r.minutes} > ${b.longTasksPerMin}`);
  if (longMax > b.longMax) out.push(`longest task ${longMax} > ${b.longMax}`);
  return out;
}

/**
 * 測って上限と比べる。超えたら、新しいページでもう 1 回だけ測り、2 回とも超えたときだけ失敗にする。
 * CI の機械のぶれで、1 分のうちの 10 秒の 1 つだけがコマ 1 枚ぶん（16.7ms → 33.3ms → 50ms と飛ぶ）遅れて落ちることがあるため
 * （STREAM_UI §3.10.1）。上限そのものは緩めない：本当に重くなったら 2 回とも超えて落ちる。測り直したことは結果に残す
 */
async function checkWithRetry(name: string, page: Page, seconds: number, throttle: number, b: (typeof BUDGET)["normal"]): Promise<void> {
  const first = problems(name, await measure(page, seconds, throttle), b);
  if (first.length === 0) return;
  test.info().annotations.push({ type: "perf-retry", description: `${name}: ${first.join("; ")}` });
  console.log(`${name}: over the budget once (${first.join("; ")}), measuring again`);
  const again = await page.context().newPage();
  try {
    const second = problems(`${name} (again)`, await measure(again, seconds, throttle), b);
    expect(second, `${name}: over the budget twice in a row (first: ${first.join("; ")})`).toEqual([]);
  } finally {
    await again.close();
  }
}

test("stays within the frame budget while playing (2 minutes)", async ({ page }) => {
  test.setTimeout(480_000);
  await checkWithRetry("normal", page, 120, 1, BUDGET.normal);
});

test("stays within the frame budget with the CPU 4x slower (1 minute)", async ({ page }) => {
  test.setTimeout(360_000);
  await checkWithRetry("slow4x", page, 60, 4, BUDGET.slow4x);
});
