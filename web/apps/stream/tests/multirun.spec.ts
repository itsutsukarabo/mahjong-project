// 配信画面：複数の実験をつなげて見せる（docs/spec/STREAM_UI.md §2.2・§4）。テスト用の一時フォルダに2つの実験（①-a の s1a、①-b の s1b）を作り、
// 設定ファイルの run に順に並べてサーバーを起動する。グラフ・更新の回数・経過時間・出来事が実験をまたいでつながること、
// 2つ目の実験に記録が増えると付いていくこと、牌譜は今の実験（最後）から流すこと、レーティングは実験ごとに分けて描くことを確かめる。
// 引数で --run を2回書く起動もここで確かめる。実験が1つのときの動きは stream.spec.ts
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const fixtures = join(app, "..", "replay", "public", "fixtures");
const shots = join(app, "..", "replay", "tests", "__screenshots__");

const T0 = 1795860000;
/** 実験 1（s1a）は 60 更新 × 300 秒 = 5 時間、実験 2（s1b）は T0 + 6 時間から始まる */
const T1 = T0 + 6 * 3600;
const statsRow = (u: number, t0: number, stage: string) =>
  JSON.stringify({
    update: u, time: t0 + u * 300, elapsed: u * 300, stage,
    totals: { kyokus: u * 1000 }, throughput: { kyokus_per_s: 160 },
    play: { latest: { hora_rate: stage === "1a" ? 0.2 + u / 1000 : 0.3 + u / 2000, deal_in_rate: 0.18, riichi_rate: 0.5, call_rate: 0.02, avg_hora_points: 9000 } },
  });
const vs = (a: number, b: number) => ({
  metrics: { hora_rate: { a, b, diff: a - b, ci95: [a - b - 0.01, a - b + 0.01] }, avg_rank: { a: 2.1, b: 1.9, diff: 0.2, ci95: [0.1, 0.3] }, score_delta: { a: 100, b: -100, diff: 200, ci95: [50, 350] } },
  counts: { a: { hora: 10, hora_points: 90000 }, b: { hora: 10, hora_points: 78000 } },
});
const evalRow = (u: number, t0: number) =>
  JSON.stringify({ update: u, candidate: `u${String(u).padStart(7, "0")}`, time: t0 + u * 300 + 30, mode: "sample", best_before: "u0000000", became_best: true, results: { rulebot: vs(0.25, 0.36), u0000000: vs(0.25, 0.2) }, results_by_mode: {} });
/** 実験ごとに別に解いたレーティング（その実験のチェックポイントと RuleBot だけ） */
const ratingRow = (u: number, t0: number, base: number) => {
  const r = Object.fromEntries([["rulebot", 1000], ...Array.from({ length: u / 10 + 1 }, (_, i) => [`u${String(i * 10).padStart(7, "0")}`, base + i * 5])]);
  return JSON.stringify({ update: u, time: t0 + u * 300 + 31, mode: "sample", ratings: r, by_mode: { sample: r, greedy: r } });
};

function makeRun(root: string, dir: string, name: string, stage: string, t0: number, updates: number, sample: [number, string]): string {
  const run = join(root, dir);
  mkdirSync(run, { recursive: true });
  writeFileSync(join(run, "config.json"), JSON.stringify({ name }));
  writeFileSync(join(run, "stats.jsonl"), `${Array.from({ length: updates }, (_, i) => statsRow(i + 1, t0, stage)).join("\n")}\n`);
  writeFileSync(join(run, "eval.jsonl"), `${[10, 20].filter((u) => u <= updates).map((u) => evalRow(u, t0)).join("\n")}\n`);
  writeFileSync(join(run, "rating.jsonl"), `${ratingRow(Math.floor(updates / 10) * 10, t0, stage === "1a" ? 700 : 900)}\n`);
  writeFileSync(join(run, "events.jsonl"), `${JSON.stringify({ event: "start", update: 0, time: t0 })}\n`);
  const d = join(run, "samples", `u${String(sample[0]).padStart(7, "0")}`);
  mkdirSync(d, { recursive: true });
  copyFileSync(join(fixtures, "rl-u157.mjlog.jsonl"), join(d, `${sample[1]}.greedy.mjlog.jsonl`));
  copyFileSync(join(fixtures, "rl-u157.annot.jsonl"), join(d, `${sample[1]}.greedy.annot.jsonl`));
  return run;
}

let root = "";
let dist = "";
let run2 = "";
let server: ChildProcess | null = null;
let base = "";

function startServer(args: string[]): Promise<{ proc: ChildProcess; out: string }> {
  const proc = spawn(process.execPath, [join(app, "server", "main.ts"), ...args, "--dist", dist], { stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start")), 20_000);
    proc.stdout!.on("data", (d: Buffer) => {
      const s = String(d);
      if (s.includes("stream: http")) {
        clearTimeout(t);
        resolve({ proc, out: s });
      }
    });
    proc.on("exit", (c) => reject(new Error(`server exited ${c}`)));
  });
}

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-multi-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  root = mkdtempSync(join(tmpdir(), "mj-stream-runs-"));
  makeRun(root, "s1a-night1", "s1a", "1a", T0, 60, [50, "mjpy-777-1"]);
  run2 = makeRun(root, "s1b-test", "s1b", "1b", T1, 20, [10, "mjpy-777-7"]);
  // 設定ファイル：run に実験のフォルダを段の順に（相対パスは設定ファイルの場所から）
  writeFileSync(join(root, "stream.config.json"), JSON.stringify({ run: ["s1a-night1", "s1b-test"], poll: 150 }));
  const port = 5290 + info.workerIndex;
  base = `http://127.0.0.1:${port}`;
  server = (await startServer(["--config", join(root, "stream.config.json"), "--port", String(port)])).proc;
});

test.afterAll(() => {
  server?.kill();
  if (root) rmSync(root, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

async function open(page: Page, query = ""): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto(`${base}/?anim=0&speed=100000${query}`);
  return errors;
}

test("the server takes --run more than once", async ({}, info) => {
  const { proc, out } = await startServer(["--run", join(root, "s1a-night1"), "--run", run2, "--port", String(5390 + info.workerIndex)]);
  proc.kill();
  expect(out).toContain("runs 2");
});

test("joins two experiments into one timeline and follows the second one", async ({ page }) => {
  await page.clock.setFixedTime(new Date((T1 + 20 * 300 + 60) * 1000));
  const errors = await open(page, "&range=all");
  await expect(page.locator("body")).toHaveAttribute("data-runs", "2");
  await expect(page.locator("body")).toHaveAttribute("data-stats", "80");
  await expect(page.locator("#runName")).toHaveText("実験 s1a → s1b");
  await expect(page.locator("#stageBadge")).toHaveText("①-b");
  // 更新の回数：今の段（①-b）の 20 回と、通算 80 回
  await expect(page.locator("#sUpdateK")).toHaveText("①-b の更新の回数");
  await expect.poll(() => page.evaluate(() => document.querySelector("#sUpdate")?.firstChild?.textContent)).toBe("20");
  await expect(page.locator("#sUpdate")).toContainText("通算 80 回");
  // 経過時間は足し合わせる：5 時間 + 1 時間 40 分
  await expect(page.locator("#sElapsed")).toHaveText("6:40:00");
  await expect(page.locator("#sKyokus")).toHaveText("80,000");
  // グラフは1本につながる（0〜6.667 時間）。実験の切れ目（5 時間）に段の切り替えの印
  const svg = page.locator("#chart-hora_rate svg");
  await expect(svg).toHaveAttribute("data-x0", "0.000");
  await expect(svg).toHaveAttribute("data-x1", "6.667");
  await expect(svg.locator("path[stroke-width='2.5']")).toHaveCount(1);
  await expect(svg.locator("[data-mark=stage]")).toHaveCount(1);
  await expect(page.locator("#ratingBox [data-mark=stage]")).toHaveCount(1);
  // レーティングは実験ごとに別の線（つながない）：2 つの実験 × 2 つの選び方
  await expect(page.locator("#ratingBox path[stroke-width='2.5']")).toHaveCount(4);
  await expect(page.locator("#ratingBox .title")).toContainText("つないでいない");
  // 牌譜は今の実験（s1b）から
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe("u0000010/mjpy-777-7.greedy");
  expect(await page.evaluate(() => window.__stream.samples())).toEqual(["u0000010/mjpy-777-7.greedy"]);
  // 出来事は実験をまたいで並ぶ（どの実験かを頭に付ける）
  // （1280×720 では欄に入る 1 件だけ：一番新しいもの）
  await expect(page.locator("[data-part=happening]").first()).toContainText("最良のモデルが s1b u20 に更新された");
  if (page.viewportSize()!.height >= 1000) {
    const text = (await page.locator("[data-part=happening]").allInnerTexts()).join("\n");
    expect(text).toContain("s1b：学習を開始した");
  }
  // 評価は今の実験の最新。打ち手の名前に実験の名前を付ける
  await expect(page.locator("#eval")).toContainText("AI（s1b u20）");
  // 2つ目の実験に記録が増える → 付いていく
  appendFileSync(join(run2, "stats.jsonl"), `${Array.from({ length: 10 }, (_, i) => statsRow(i + 21, T1, "1b")).join("\n")}\n`);
  await expect(page.locator("body")).toHaveAttribute("data-stats", "90");
  await expect.poll(() => page.evaluate(() => document.querySelector("#sUpdate")?.firstChild?.textContent)).toBe("30");
  await expect(page.locator("#sUpdate")).toContainText("通算 90 回");
  await expect(svg).toHaveAttribute("data-x1", "7.500");
  expect(errors).toEqual([]);
});

test("screenshot multirun", async ({ page }, info) => {
  const compare = !!process.env.CI && process.platform === "linux";
  test.skip(!compare && !process.env.UPDATE_SNAPSHOTS, "スナップショットは ubuntu の CI でだけ比べる");
  test.skip(!process.env.UPDATE_SNAPSHOTS && !existsSync(join(shots, `stream-multirun-${info.project.name}.png`)), "まだスナップショットがない");
  // 前のテストで足した行を戻す（このテストだけを回しても同じ状態）
  writeFileSync(join(run2, "stats.jsonl"), `${Array.from({ length: 20 }, (_, i) => statsRow(i + 1, T1, "1b")).join("\n")}\n`);
  await page.clock.setFixedTime(new Date((T1 + 20 * 300 + 60) * 1000));
  await open(page, "&range=all");
  await expect(page.locator("body")).toHaveAttribute("data-stats", "80");
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe("u0000010/mjpy-777-7.greedy");
  await page.evaluate(() => window.__stream.hold(59));
  await page.evaluate(() => window.__stream.tip(0));
  await expect(page).toHaveScreenshot("multirun.png");
});

