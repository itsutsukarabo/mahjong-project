// 重さの上限を守る（STREAM_UI §3.10）：配信画面を数分流して、コマの間隔と 50ms 以上止まる処理（long task）を測り、
// 上限を超えたら失敗にする。CPU を 4 倍遅くした条件でも測る。1920×1080 の project でだけ回す（CI の時間を抑える）。
// CI の機械（ヘッドレス・GPU なし）での上限で、実際の配信の PC の上限（§3.10 の表）より緩い。悪くなったことに気づくための見張り。
// ほかのテストが全部終わってから、この file だけを一人で回す（project「stream-perf」、playwright.project.ts。2026-12-06 オーナーの判断：案 B）。
// わざと遅くした確かめ（MJ_PERF_SELFCHECK=1 のときだけ。夜間）：本当に重くなったら今の判定で必ず落ちること
// 固定レイアウト（?layout=fixed、STREAM_UI §3.13）は MJ_PERF_FIXED=1 のときだけ同じ上限で測る（CI の時間を増やさない。2026-12-14）
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "./fixture";
import type { PerfSummary } from "../src/perf";
import { testPort } from "./ports";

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
  test.skip(info.project.name !== "stream-perf", "性能の project（stream-perf、1920×1080、ほかのテストの後に一人で）でだけ測る");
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
  const port = testPort(5790, info.workerIndex);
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

/** わざと重くする（テストの側から差し込む。画面のコードは変えない）：コマごとに burn ms、every ms ごとに stop ms 止める */
interface Slow {
  burn?: number;
  stop?: number;
  every?: number;
}

/**
 * その回の機械の速さ（記録だけ。判定には使わない：2026-12-06 オーナーの判断）。CPU を遅くする前の同じページで、
 * 決まった計算（数の並べ替え・文字列・DOM を作って測る）を、1 回の慣らしの後に 7 回して中央値の ms を返す
 */
async function machineBench(page: Page): Promise<number> {
  return page.evaluate(() => {
    const once = () => {
      const t = performance.now();
      const a: number[] = [];
      for (let i = 0; i < 200_000; i++) a.push((i * 7919) % 100_003);
      a.sort((x, y) => x - y);
      let s = "";
      for (let i = 0; i < 20_000; i++) s += String.fromCharCode(48 + (a[i]! % 40));
      const box = document.createElement("div");
      for (let i = 0; i < 2000; i++) {
        const d = document.createElement("div");
        d.textContent = s.slice(i, i + 8);
        box.appendChild(d);
      }
      document.body.appendChild(box);
      const h = box.offsetHeight;
      box.remove();
      return performance.now() - t + (h < 0 ? 1 : 0);
    };
    once(); // 1 回目は JIT の準備で遅い（手元で 27〜44ms とぶれた）ので数えない。数えると 29.5〜32.9ms（8 回）
    const ms = Array.from({ length: 7 }, once).sort((x, y) => x - y);
    return Math.round(ms[3]! * 10) / 10;
  });
}

/**
 * CI の機械のふだんの machineBench（ms。記録だけ、判定には使わない）。§3.10「CI の見張り」。
 * CI の perf の組の 145 回（run 50069…〜50512277291、2026-12-15〜12-20）の、回ごとの中央値の中央値 44.25ms（行の全部 580 行では 43.85ms、範囲 31.1〜57.6ms）
 */
export const CI_BENCH_MS: number | null = 44;

const benchText = (ms: number) => (CI_BENCH_MS ? `${ms}ms = x${(ms / CI_BENCH_MS).toFixed(2)} of the usual CI machine (${CI_BENCH_MS}ms)` : `${ms}ms`);

interface Measured {
  windows: PerfSummary[];
  minutes: number;
  /** 測っている間に、この browser context で開いていたページの数の最大（測り直しで前のページが残っていないこと） */
  pages: number;
  bench: number;
  /**
   * 1 手あたりの処理時間（ms、記録だけ）：main はメインスレッドの仕事の全部（CDP の TaskDuration）、draw は卓と席の帯を描き直す関数。
   * layouts・styles はレイアウト・スタイルの計算の回数（CDP の LayoutCount・RecalcStyleCount）、layoutMs・styleMs はその時間（記録だけ。§3.10 の案 B）
   */
  perMove: { moves: number; main: number; draw: number; layouts: number; styles: number; layoutMs: number; styleMs: number };
}

/** 画面を流して seconds 秒測る（最初の warmup 秒は除く）。10 秒ごとのまとめを返す */
async function measure(page: Page, seconds: number, throttle = 1, slow: Slow = {}, checkReads = true, query = ""): Promise<Measured> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const ctx = page.context();
  let pages = ctx.pages().length;
  // 機械の速さ（新しいページの about:blank で、CPU を遅くする前に。記録だけ）
  const bench = await machineBench(page);
  if (slow.burn || slow.stop) {
    await page.addInitScript(([burn, stop, every]) => {
      const spin = (ms: number) => {
        const t = performance.now();
        while (performance.now() - t < ms) {
          // わざと CPU を使う
        }
      };
      if (burn > 0) {
        const f = () => {
          spin(burn);
          requestAnimationFrame(f);
        };
        requestAnimationFrame(f);
      }
      if (stop > 0) setInterval(() => spin(stop), every);
    }, [slow.burn ?? 0, slow.stop ?? 0, slow.every ?? 2000] as const);
  }
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Performance.enable");
  const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
  if (throttle > 1) {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
  }
  // 牌の動きは入れたまま、速めに流す（1 手 150ms）。BGM は CI では切る（音の装置がない）
  await page.goto(`${base}/?speed=150&hold=600&bgm=0&perfsec=10&autolight=0${query}`);
  await expect.poll(() => page.evaluate(() => window.__stream?.current() ?? null), { timeout: 30_000 }).not.toBeNull();
  await page.waitForTimeout(5000);
  await page.evaluate(() => (window as unknown as { __perf: { flush(): void } }).__perf.flush());
  const m0 = await metrics();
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
    pages = Math.max(pages, ctx.pages().length);
    const now = await pos();
    if (now === prev) same++;
    prev = now;
    readsSeen = Math.max(readsSeen, await reads());
  }
  expect(same, "playback advanced during every 10 seconds of the measurement").toBe(0);
  if (checkReads) expect(readsSeen, "a log with the AI's reads was played during the measurement").toBeGreaterThan(0);
  const m1 = await metrics();
  const delta = (k: string) => (m1[k] ?? 0) - (m0[k] ?? 0);
  const windows = await page.evaluate(() => {
    const p = (window as unknown as { __perf: { flush(): PerfSummary; history: PerfSummary[] } }).__perf;
    p.flush();
    return p.history.slice(1);
  });
  expect(errors).toEqual([]);
  const moves = windows.reduce((a, w) => a + w.moves, 0);
  expect(moves, "moves were counted").toBeGreaterThan(0);
  const per = (ms: number) => Math.round((ms / moves) * 10) / 10;
  const perMove = {
    moves,
    main: per(delta("TaskDuration") * 1000),
    draw: per(windows.reduce((a, w) => a + w.drawTotal, 0)),
    layouts: per(delta("LayoutCount")),
    styles: per(delta("RecalcStyleCount")),
    layoutMs: per(delta("LayoutDuration") * 1000),
    styleMs: per(delta("RecalcStyleDuration") * 1000),
  };
  expect(perMove.draw, "the time to draw one move was measured").toBeGreaterThan(0);
  expect(perMove.main, "the main thread did at least the drawing").toBeGreaterThan(perMove.draw);
  return { windows: windows.filter((w) => !w.hidden && w.frames > 0), minutes: seconds / 60, pages, bench, perMove };
}

/** 上限を超えたものの一覧（空なら合格） */
function problems(name: string, r: Measured, b: (typeof BUDGET)["normal"]): string[] {
  const w = r.windows;
  const p95 = Math.max(...w.map((x) => x.p95));
  const over50 = w.reduce((a, x) => a + x.over50, 0);
  const longs = w.reduce((a, x) => a + x.longTasks, 0);
  const longMax = Math.max(0, ...w.map((x) => x.longMax));
  console.log(`${name}: windows ${w.length}, worst p95 ${p95}ms, over50 ${over50}, long tasks ${longs} (max ${longMax}ms), heap ${w[0]?.heapMB}→${w.at(-1)?.heapMB}MB, dom ${w[0]?.nodes}→${w.at(-1)?.nodes}, per move: main thread ${r.perMove.main}ms, draw ${r.perMove.draw}ms (${r.perMove.moves} moves), layout ${r.perMove.layouts} (${r.perMove.layoutMs}ms), style ${r.perMove.styles} (${r.perMove.styleMs}ms), machine bench ${benchText(r.bench)}`);
  const out: string[] = [];
  if (w.length === 0) out.push("no windows");
  if (p95 > b.p95) out.push(`worst 10s-window p95 frame time ${p95} > ${b.p95}`);
  if (over50 / r.minutes > b.over50PerMin) out.push(`frames over 50ms per minute ${over50 / r.minutes} > ${b.over50PerMin}`);
  if (longs / r.minutes > b.longTasksPerMin) out.push(`long tasks per minute ${longs / r.minutes} > ${b.longTasksPerMin}`);
  if (longMax > b.longMax) out.push(`longest task ${longMax} > ${b.longMax}`);
  return out;
}

interface Judged {
  first: { problems: string[]; pages: number; bench: number };
  second?: { problems: string[]; pages: number; bench: number };
  /** 測り直しの前に閉じた 1 回目のページ */
  firstPage: Page;
}

/**
 * 測って上限と比べる。超えたら、1 回目のページを閉じてから新しいページでもう 1 回だけ測る。2 回とも超えたときだけ失敗（呼ぶ側）。
 * CI の機械のぶれで、1 分のうちの 10 秒の 1 つだけがコマ 1 枚ぶん遅れて落ちることがあるため（STREAM_UI §3.10）。
 * 1 回目のページを閉じるのは、閉じないと CPU を遅くしたまま配信画面を流し続け、2 回目が CPU を取り合って不利になるため
 * （2026-12-06 の調べ：run 47582353140 の 1 回目は 50ms 超のコマ 36、2 回目は 129。案 A）
 */
async function judge(name: string, page: Page, seconds: number, throttle: number, b: (typeof BUDGET)["normal"], slow: Slow = {}, checkReads = true, query = ""): Promise<Judged> {
  const r1 = await measure(page, seconds, throttle, slow, checkReads, query);
  const first = { problems: problems(name, r1, b), pages: r1.pages, bench: r1.bench };
  if (first.problems.length === 0) return { first, firstPage: page };
  test.info().annotations.push({ type: "perf-retry", description: `${name}: ${first.problems.join("; ")} (machine bench ${benchText(first.bench)})` });
  console.log(`${name}: over the budget once (${first.problems.join("; ")}), measuring again on a new page after closing the first one`);
  const ctx = page.context();
  await page.close();
  const again = await ctx.newPage();
  const r2 = await measure(again, seconds, throttle, slow, checkReads, query);
  return { first, second: { problems: problems(`${name} (again)`, r2, b), pages: r2.pages, bench: r2.bench }, firstPage: page };
}

/** 合格の判定：2 回続けて超えたら失敗。失敗のメッセージにその回の機械の速さを書く（判定には使わない） */
function expectWithinBudget(name: string, j: Judged): void {
  expect(j.first.pages, `${name}: only one page was open while measuring`).toBe(1);
  if (!j.second) return;
  expect(j.second.pages, `${name} (again): only one page was open while measuring (the first page was closed)`).toBe(1);
  expect(j.second.problems, `${name}: over the budget twice in a row (first: ${j.first.problems.join("; ")}). Machine bench: first ${benchText(j.first.bench)}, again ${benchText(j.second.bench)}`).toEqual([]);
}

test("stays within the frame budget while playing (2 minutes)", async ({ page }) => {
  test.setTimeout(480_000);
  expectWithinBudget("normal", await judge("normal", page, 120, 1, BUDGET.normal));
});

test("stays within the frame budget with the CPU 4x slower (1 minute)", async ({ page }) => {
  test.setTimeout(360_000);
  expectWithinBudget("slow4x", await judge("slow4x", page, 60, 4, BUDGET.slow4x));
});

// 固定レイアウト（1920×1080 の固定の卓・判断のカード 3 枚・学習の欄・手牌ごとの確率。STREAM_UI §3.13）：同じ上限
for (const [name, seconds, throttle, b] of [["fixed normal", 120, 1, BUDGET.normal], ["fixed slow4x", 60, 4, BUDGET.slow4x]] as const) {
  test(`?layout=fixed ${name}: stays within the same frame budget`, async ({ page }) => {
    test.skip(process.env.MJ_PERF_FIXED !== "1", "MJ_PERF_FIXED=1 のときだけ");
    test.setTimeout(480_000);
    expectWithinBudget(name, await judge(name, page, seconds, throttle, b, {}, true, "&layout=fixed"));
  });
}

test("measuring again closes the first page: only one page is open during the second measurement", async ({ page }) => {
  test.setTimeout(180_000);
  // 上限を 0 にして、必ず測り直させる（10 秒ずつ）
  const zero = { p95: 0, over50PerMin: -1, longTasksPerMin: -1, longMax: -1 };
  const j = await judge("forced-retry", page, 10, 1, zero, {}, false);
  expect(j.second, "measured again").toBeDefined();
  expect(j.first.pages).toBe(1);
  expect(j.firstPage.isClosed(), "the first page was closed before measuring again").toBe(true);
  expect(j.second!.pages).toBe(1);
  expect(j.first.bench).toBeGreaterThan(0);
  expect(j.second!.bench).toBeGreaterThan(0);
  test.info().annotations.length = 0; // 測り直しの注（perf-retry）は、わざと起こしたものなので残さない
});

// わざと遅くした確かめ（2026-12-06 オーナーの判断）。今の判定（上限と比べ、超えたら 1 回だけ測り直す）でも、本当に重くなったら
// 毎回落ちること。2026-12-06 の手元の実測では、どちらも 3 回とも上限を超えた（§3.10「CI の見張り」）。夜間だけ（MJ_PERF_SELFCHECK=1）。
// 向き：判定が遅さを見つけた（2 回とも上限を超えた）らこのテストは合格、見逃したら失敗（夜間が赤になるのは見逃したときだけ）。
// MJ_PERF_SELFCHECK_NOSLOW=1 では遅くする処理を差し込まない：このテストが失敗する（見逃しを検出できる）ことを確かめる用
// コマごとの量（SELFCHECK_BURN_MS）：コマの時間は画面の書き替えの間隔 16.7ms の倍数に丸まり、CPU 4 倍遅くの上限 p95 34ms は
// コマ 2 枚ぶん（33.3ms、30 コマ/秒）まで許す。差し込む量は「画面自身の仕事が 0 でもコマ 2 枚ぶんに収まらない」33.4ms より多くして、
// どのコマも 3 枚ぶん（50ms）以上にする。前の +14ms は 2 枚ぶんにちょうど収まり、見つけるかが描き替えのコマのはみ出しの運で決まっていた
// （夜間 9 回中 4 回、1 回目で見逃し：run 49234668262 ほか。STREAM_UI §3.10）
export const SELFCHECK_BURN_MS = 35;
for (const [label, slow] of [
  [`+${SELFCHECK_BURN_MS}ms on every frame`, { burn: SELFCHECK_BURN_MS }],
  ["an 80ms stop every 2 seconds", { stop: 80, every: 2000 }],
] as const) {
  test(`deliberately slow (${label}, CPU 4x slower): the judgment catches it (over the budget twice in a row)`, async ({ page }) => {
    test.skip(process.env.MJ_PERF_SELFCHECK !== "1", "夜間だけ（MJ_PERF_SELFCHECK=1）");
    test.setTimeout(360_000);
    const j = await judge(`selfcheck ${label}`, page, 60, 4, BUDGET.slow4x, process.env.MJ_PERF_SELFCHECK_NOSLOW === "1" ? {} : slow);
    expect(j.first.problems.length, "the judgment missed the deliberate slowness on the first measurement (expected over the budget)").toBeGreaterThan(0);
    expect(j.second?.problems.length ?? 0, "the judgment missed the deliberate slowness on the second measurement (expected over the budget again)").toBeGreaterThan(0);
    expect(j.second!.pages).toBe(1);
    test.info().annotations.length = 0;
  });
}
