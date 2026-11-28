// 配信画面のテスト（docs/spec/STREAM_UI.md §5）。テスト用の一時フォルダに学習の runs/<実験名>/ の形を作り、
// サーバーを起動して、ファイルが後から足される・書き足される・書きかけで止まる・切り詰められる状況に画面が付いていくかを確かめる。
// 牌譜は牌譜再生画面の試験用の牌譜（学習の自己対戦 rl-u157）を写して使う。スナップショットは ubuntu の CI でだけ比べる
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

const T0 = 1795860000; // 学習の時刻（秒）。スナップショットのために固定する
const statsRow = (u: number) =>
  JSON.stringify({
    update: u, time: T0 + u * 10, elapsed: u * 10.5, stage: "1a",
    totals: { games: u * 1600, kyokus: u * 1600, decisions: u * 64000 },
    throughput: { kyokus_per_s: 150 + (u % 7) },
    play: { latest: { hora_rate: 0.1 + 0.18 * (1 - Math.exp(-u / 30)), deal_in_rate: 0.25 - 0.08 * (1 - Math.exp(-u / 40)), riichi_rate: 0.5 * (1 - Math.exp(-u / 25)), call_rate: 0.6 * Math.exp(-u / 20) + 0.01, avg_hora_points: 7000 + 2000 * (1 - Math.exp(-u / 50)) } },
    train: { entropy: 1 },
  });
const vs = (a: number, b: number) => ({
  metrics: {
    hora_rate: { a, b, diff: a - b, ci95: [a - b - 0.01, a - b + 0.01] },
    deal_in_rate: { a: 0.2, b: 0.1, diff: 0.1, ci95: [0.09, 0.11] },
    riichi_rate: { a: 0.5, b: 0.44, diff: 0.06, ci95: [0.05, 0.07] },
    call_rate: { a: 0.01, b: 0.22, diff: -0.21, ci95: [-0.22, -0.2] },
    avg_rank: { a: 2.15, b: 1.9, diff: 0.25, ci95: [0.2, 0.3] },
  },
  counts: { a: { hora: 100, hora_points: 900000 }, b: { hora: 100, hora_points: 780000 } },
});
const evalRow = (u: number) =>
  JSON.stringify({
    update: u, candidate: `u${String(u).padStart(7, "0")}`, time: T0 + u * 10 + 60, walls: 1000, mode: "sample",
    best_before: "u0000000", became_best: u % 50 === 0,
    results: { rulebot: vs(0.15 + u / 2000, 0.36), u0000000: vs(0.15 + u / 2000, 0.1) },
    results_by_mode: { greedy: { rulebot: vs(0.16 + u / 2000, 0.36), u0000000: vs(0.16 + u / 2000, 0.1) } },
  });
const ratingRow = (u: number) => {
  const r = (k: number) => Object.fromEntries([["rulebot", 1000], ...Array.from({ length: u / 25 + 1 }, (_, i) => [`u${String(i * 25).padStart(7, "0")}`, 690 + k + 240 * (1 - Math.exp(-i / 2))])]);
  return JSON.stringify({ update: u, time: T0 + u * 10 + 61, mode: "sample", ratings: r(0), by_mode: { sample: r(0), greedy: r(8) } });
};

/** samples/u<更新>/<名前>.<選び方>.mjlog.jsonl と注釈を置く */
function putSample(run: string, update: number, name: string, mode: "greedy" | "sample"): void {
  const d = join(run, "samples", `u${String(update).padStart(7, "0")}`);
  mkdirSync(d, { recursive: true });
  copyFileSync(join(fixtures, "rl-u157.mjlog.jsonl"), join(d, `${name}.${mode}.mjlog.jsonl`));
  copyFileSync(join(fixtures, "rl-u157.annot.jsonl"), join(d, `${name}.${mode}.annot.jsonl`));
}

let run = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  execSync("pnpm exec vite build", { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-run-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s1a", purpose: "テスト" }));
  writeFileSync(join(run, "stats.jsonl"), `${[1, 2, 3, 4, 5].map(statsRow).join("\n")}\n{"update": 6, "time"`); // 最後の行は書きかけ
  putSample(run, 5, "mjpy-777-1", "greedy");
  putSample(run, 5, "mjpy-777-2", "sample");
  const port = 5190 + info.workerIndex;
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [join(app, "server", "main.ts"), "--run", run, "--port", String(port), "--poll", "150"], { stdio: ["ignore", "pipe", "pipe"] });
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
});

async function open(page: Page, query = ""): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto(`${base}/?anim=0${query}`);
  return errors;
}

test("follows the training files as they are added, appended, cut mid-line and truncated", async ({ page }) => {
  const errors = await open(page, "&speed=80&hold=300");
  // 書きかけの行は読み飛ばす：5 行
  await expect(page.locator("body")).toHaveAttribute("data-stats", "5");
  await expect(page.locator("#stageBadge")).toHaveText("①-a");
  await expect(page.locator("#runName")).toHaveText("実験 s1a");
  // 既定は一番確率の高い行動の牌譜
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe("u0000005/mjpy-777-1.greedy");
  // 書きかけの行の続きと、新しい行
  appendFileSync(join(run, "stats.jsonl"), `: ${T0}, "stage": "1a", "elapsed": 63, "play": {"latest": {"hora_rate": 0.2}}}\n${[7, 8, 9, 10].map(statsRow).join("\n")}\n`);
  await expect(page.locator("body")).toHaveAttribute("data-stats", "10");
  await expect(page.locator("#sUpdate")).toHaveText("10");
  await expect(page.locator("#chart-hora_rate")).toHaveAttribute("data-points", "10");
  // 壊れた行（途中で切れて改行が入った）も読み飛ばす
  appendFileSync(join(run, "stats.jsonl"), `{"update": 11, "pla\n${statsRow(12)}\n`);
  await expect(page.locator("body")).toHaveAttribute("data-stats", "11");
  // 評価とレーティングが後から現れる
  writeFileSync(join(run, "eval.jsonl"), `${evalRow(25)}\n`);
  writeFileSync(join(run, "rating.jsonl"), `${ratingRow(25)}\n`);
  writeFileSync(join(run, "curriculum.jsonl"), `${JSON.stringify({ update: 25, stage: "1a", target: "1b", reached: false })}\n`);
  await expect(page.locator("#eval")).toContainText("最新の評価（一番確率の高い行動で対局）");
  await expect(page.locator("#eval")).toContainText("RuleBot");
  await expect(page.locator("#sCurriculum")).toContainText("まだ");
  // 新しい牌譜：書きかけ（game_end がない）のうちは一覧に出ない
  const d = join(run, "samples", "u0000010");
  mkdirSync(d, { recursive: true });
  const full = (await import("node:fs")).readFileSync(join(fixtures, "rl-u157.mjlog.jsonl"), "utf8");
  writeFileSync(join(d, "mjpy-777-3.greedy.mjlog.jsonl"), full.slice(0, Math.floor(full.length / 2)));
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => window.__stream.samples())).not.toContain("u0000010/mjpy-777-3.greedy");
  writeFileSync(join(d, "mjpy-777-3.greedy.mjlog.jsonl"), full);
  copyFileSync(join(fixtures, "rl-u157.annot.jsonl"), join(d, "mjpy-777-3.greedy.annot.jsonl"));
  await expect.poll(() => page.evaluate(() => window.__stream.samples())).toContain("u0000010/mjpy-777-3.greedy");
  // 今の牌譜が終わったら、新しい牌譜に進む
  await page.evaluate(() => window.__stream.finish());
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 15_000 }).toBe("u0000010/mjpy-777-3.greedy");
  await expect.poll(() => page.evaluate(() => window.__stream.event())).toBeGreaterThan(0);
  // 学習の再開で stats.jsonl が切り詰められた → 最初から読み直す
  writeFileSync(join(run, "stats.jsonl"), `${[1, 2, 3].map(statsRow).join("\n")}\n`);
  await expect(page.locator("body")).toHaveAttribute("data-stats", "3");
  expect(errors).toEqual([]);
});

test("plays sampled logs when asked and keeps paths off the screen", async ({ page }) => {
  const errors = await open(page, "&mode=sample&speed=100000");
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe("u0000005/mjpy-777-2.sample");
  await expect(page.locator("#now")).toContainText("確率どおりに抽選");
  const text = await page.locator("body").innerText();
  expect(text).not.toContain(run);
  expect(text).not.toMatch(/[A-Za-z]:\\|\/tmp\/|Users|runs\//);
  // 牌譜は一覧にある名前でしか読めない
  expect((await page.request.get(`${base}/api/log?id=..%2Fconfig`)).status()).toBe(404);
  expect((await page.request.get(`${base}/api/log?id=u0000005%2Fmjpy-777-2.sample`)).status()).toBe(200);
  expect((await page.request.get(`${base}/../package.json`)).status()).toBe(404);
  expect((await page.request.get(`${base}/`, { headers: { host: "example.com" } })).status()).toBe(403);
  expect(errors).toEqual([]);
});

const compare = !!process.env.CI && process.platform === "linux";
for (const [name, query] of [
  ["start", "&speed=100000"],
  ["transparent", "&speed=100000&bg=transparent"],
] as const) {
  test(`screenshot ${name}`, async ({ page }) => {
    test.skip(!compare && !process.env.UPDATE_SNAPSHOTS, "スナップショットは ubuntu の CI でだけ比べる");
    test.skip(!process.env.UPDATE_SNAPSHOTS && !existsSync(join(shots, `stream-${name}-stream.png`)), "まだスナップショットがない");
    // 決まった状態：統計 120 行・評価 4 行（前のテストの後の状態に関係なく書き直す）
    writeFileSync(join(run, "stats.jsonl"), `${Array.from({ length: 120 }, (_, i) => statsRow(i + 1)).join("\n")}\n`);
    writeFileSync(join(run, "eval.jsonl"), `${[25, 50, 75, 100].map(evalRow).join("\n")}\n`);
    writeFileSync(join(run, "rating.jsonl"), `${ratingRow(100)}\n`);
    // 前のテストが足したものも、このテストだけを回したときも、同じ状態にする（一番新しい牌譜 u0000010、カリキュラム）
    writeFileSync(join(run, "curriculum.jsonl"), `${JSON.stringify({ update: 100, stage: "1a", target: "1b", reached: false })}\n`);
    putSample(run, 10, "mjpy-777-3", "greedy");
    await page.clock.setFixedTime(new Date((T0 + 1300) * 1000));
    await open(page, query);
    await expect(page.locator("body")).toHaveAttribute("data-stats", "120");
    await expect(page.locator("body")).toHaveAttribute("data-evals", "4");
    await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe("u0000010/mjpy-777-3.greedy");
    await page.evaluate(() => window.__stream.hold(59));
    await expect(page).toHaveScreenshot(`${name}.png`);
  });
}
