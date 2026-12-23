// 配信画面のテスト（docs/spec/STREAM_UI.md §4）。テスト用の一時フォルダに学習の runs/<実験名>/ の形を作り、
// サーバーを起動して、ファイルが後から足される・書き足される・書きかけで止まる・切り詰められる状況に画面が付いていくかを確かめる。
// 判断カード（どの席の判断でも出る・はみ出さない・重ならない）、グラフ（目盛り・期間の切り替え・ラベルが重ならない）、
// 学習の出来事、休止中の表示、言葉の説明、席ごとのモデルの名前も確かめる。
// 牌譜は牌譜再生画面の試験用の牌譜（学習の自己対戦 rl-u157）を写して使う。スナップショットは ubuntu の CI でだけ比べる
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "./fixture";
import { testPort } from "./ports";
import { tipWidths } from "./tip-lines";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const fixtures = join(app, "..", "replay", "public", "fixtures");
const shots = join(app, "..", "replay", "tests", "__screenshots__");

const T0 = 1795860000; // 学習の時刻（秒）。スナップショットのために固定する
/** stats.jsonl の1行。step は1更新あたりの経過時間（秒）。既定 300 秒（120 行で 10 時間） */
const statsRow = (u: number, step = 300, stage = "1a") =>
  JSON.stringify({
    update: u, time: T0 + u * 10, elapsed: u * step, stage,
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

/** samples/u<更新>/<名前>.<選び方>.mjlog.jsonl と注釈を置く。players を渡すと牌譜の players の name を書き換える */
function putSample(run: string, update: number, name: string, mode: "greedy" | "sample", players?: string[]): void {
  const d = join(run, "samples", `u${String(update).padStart(7, "0")}`);
  mkdirSync(d, { recursive: true });
  let log = readFileSync(join(fixtures, "rl-u157.mjlog.jsonl"), "utf8");
  // 学習のセッションが書く予定の、席ごとのモデルの名前
  if (players) players.forEach((p, i) => (log = log.replace(`{"seat":${i},"name":"seat${i}"}`, `{"seat":${i},"name":"${p}"}`)));
  writeFileSync(join(d, `${name}.${mode}.mjlog.jsonl`), log);
  copyFileSync(join(fixtures, "rl-u157.annot.jsonl"), join(d, `${name}.${mode}.annot.jsonl`));
}

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  // 画面は worker ごとの場所に作る（2つの project が同時に作っても壊れないように）
  dist = join(app, `dist-test-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-run-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s1a", purpose: "テスト" }));
  writeFileSync(join(run, "stats.jsonl"), `${[1, 2, 3, 4, 5].map((u) => statsRow(u)).join("\n")}\n{"update": 6, "time"`); // 最後の行は書きかけ
  putSample(run, 5, "mjpy-777-1", "greedy");
  putSample(run, 5, "mjpy-777-2", "sample");
  const port = testPort(5190, info.workerIndex);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [join(app, "server", "main.ts"), "--gen", "none", "--run", run, "--port", String(port), "--poll", "150", "--dist", dist], { stdio: ["ignore", "pipe", "pipe"] });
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
  await expect(page.locator("#sUpdateK")).toHaveText("更新の回数"); // 実験が1つなら今までどおり（通算は出さない）
  await expect(page.locator("#runName")).toHaveText("実験 s1a");
  // 既定は一番確率の高い行動の牌譜
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe("u0000005/mjpy-777-1.greedy");
  // 書きかけの行の続きと、新しい行
  appendFileSync(join(run, "stats.jsonl"), `: ${T0}, "stage": "1a", "elapsed": 63, "play": {"latest": {"hora_rate": 0.2}}}\n${[7, 8, 9, 10].map((u) => statsRow(u)).join("\n")}\n`);
  await expect(page.locator("body")).toHaveAttribute("data-stats", "10");
  await expect.poll(() => page.evaluate(() => document.querySelector("#sUpdate")?.firstChild?.textContent)).toBe("10");
  await expect(page.locator("#chart-hora_rate")).toHaveAttribute("data-points", "10");
  // 壊れた行（途中で切れて改行が入った）も読み飛ばす
  appendFileSync(join(run, "stats.jsonl"), `{"update": 11, "pla\n${statsRow(12)}\n`);
  await expect(page.locator("body")).toHaveAttribute("data-stats", "11");
  // 評価とレーティングが後から現れる
  writeFileSync(join(run, "eval.jsonl"), `${evalRow(25)}\n`);
  writeFileSync(join(run, "rating.jsonl"), `${ratingRow(25)}\n`);
  writeFileSync(join(run, "curriculum.jsonl"), `${JSON.stringify({ update: 25, stage: "1a", target: "1b", reached: false })}\n`);
  await expect(page.locator("#eval")).toContainText("最新の評価（一番確率の高い行動で対局）");
  await expect(page.locator("#eval")).toContainText("ボット");
  await expect(page.locator("#sCurriculum")).toContainText("まだ");
  // 新しい牌譜：書きかけ（game_end がない）のうちは一覧に出ない
  const d = join(run, "samples", "u0000010");
  mkdirSync(d, { recursive: true });
  const full = readFileSync(join(fixtures, "rl-u157.mjlog.jsonl"), "utf8");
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
  writeFileSync(join(run, "stats.jsonl"), `${[1, 2, 3].map((u) => statsRow(u)).join("\n")}\n`);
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

/** 決まった状態にする：統計 120 行（10 時間、91 行目から ①-b）・評価 4 行・レーティング・カリキュラム・出来事、一番新しい牌譜 u0000010 */
function fixedState(): void {
  writeFileSync(join(run, "stats.jsonl"), `${Array.from({ length: 120 }, (_, i) => statsRow(i + 1, 300, i + 1 > 90 ? "1b" : "1a")).join("\n")}\n`);
  writeFileSync(join(run, "eval.jsonl"), `${[25, 50, 75, 100].map(evalRow).join("\n")}\n`);
  writeFileSync(join(run, "rating.jsonl"), `${ratingRow(100)}\n`);
  const cur = [
    { update: 80, stage: "1a", target: "1b", reached: true, time: T0 + 800 },
    { update: 100, stage: "1b", target: "2", reached: false, time: T0 + 1000 },
  ];
  writeFileSync(join(run, "curriculum.jsonl"), `${cur.map((c) => JSON.stringify(c)).join("\n")}\n`);
  const events = [
    { event: "start", update: 0, time: T0 },
    { event: "resume", update: 60, from: "C:\\secret\\path\\ckpt.pt", time: T0 + 610 },
    { event: "memorial", update: 100, reason: "interval", time: T0 + 1001 },
  ];
  writeFileSync(join(run, "events.jsonl"), `${events.map((e) => JSON.stringify(e)).join("\n")}\n`);
  putSample(run, 10, "mjpy-777-3", "greedy");
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
/** 2つの箱が重なるか */
const overlap = (a: Box, b: Box) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

test("shows a decision card for every seat's decision, without clipping or overlap", async ({ page }) => {
  fixedState();
  const errors = await open(page, "&speed=100000");
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe("u0000010/mjpy-777-3.greedy");
  const decisions = await page.evaluate(() => window.__stream.decisions());
  expect(new Set(decisions.map((d) => d.seat)).size).toBe(3); // 3 席とも判断がある
  let differs = 0;
  for (const d of decisions) {
    await page.evaluate((e) => window.__stream.hold(e), d.event);
    const card = page.locator(`[data-part=decision-card][data-seat="${d.seat}"]`);
    await expect(card).toHaveAttribute("data-event", String(d.event));
    await expect(card).toHaveClass(/dcard-fresh/);
    const bad = await page.evaluate(() => {
      const out: string[] = [];
      const vw = document.documentElement.clientWidth;
      const vh = document.documentElement.clientHeight;
      const table = document.querySelector(".stage")!.getBoundingClientRect();
      for (const c of document.querySelectorAll<HTMLElement>("[data-part=decision-card]")) {
        const r = c.getBoundingClientRect();
        // 中身が箱からはみ出していない（読めなくならない）、画面の中、卓と重ならない
        if (c.scrollHeight > c.clientHeight + 1) out.push(`card ${c.dataset.seat} clipped (${c.scrollHeight} > ${c.clientHeight})`);
        if (r.left < 0 || r.top < 0 || r.right > vw || r.bottom > vh) out.push(`card ${c.dataset.seat} outside the screen`);
        if (r.bottom > table.top + 0.5) out.push(`card ${c.dataset.seat} overlaps the table`);
        for (const row of c.querySelectorAll<HTMLElement>(".drow3, .dcard-head")) {
          const rr = row.getBoundingClientRect();
          if (rr.bottom > r.bottom + 0.5 || rr.right > r.right + 0.5) out.push(`card ${c.dataset.seat}: a row is cut`);
        }
      }
      return out;
    });
    expect(bad, `event ${d.event} seat ${d.seat}`).toEqual([]);
    differs += await card.locator("[data-part=differs]").count();
  }
  // 抽選の牌譜（rl-u157）なので、最大確率でない手を選んだ判断がある
  expect(differs).toBeGreaterThan(0);
  // 予測（predict.candidates・reads）のない注釈：AI の読みは何も出さない（STREAM_UI §3.2.1。出るほうは reads.spec.ts）
  expect(await page.evaluate(() => window.__stream.reads())).toBe(0);
  await expect(page.locator("[data-part=reads], [data-part=deal-in], .drow-reads")).toHaveCount(0);
  // カードどうしは重ならない（横に並ぶ）
  const boxes = await page.locator("[data-part=decision-card]").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON() as Box));
  expect(boxes.length).toBe(3);
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlap(boxes[i]!, boxes[j]!)).toBe(false);
  expect(errors).toEqual([]);
});

test("shows the model names from players when the log has them, and the old names otherwise", async ({ page }) => {
  putSample(run, 30, "mjpy-777-9", "sample", ["s1a@u2066", "pool@u1700", "rulebot"]);
  const errors = await open(page, "&mode=sample&speed=100000");
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe("u0000030/mjpy-777-9.sample");
  await page.evaluate(() => window.__stream.hold(10));
  expect((await page.locator("[data-part=seat-name]").allInnerTexts()).sort()).toEqual(["ルールベースのボット", "最新の AI（u2066）", "過去の AI（u1700）"].sort());
  const plates = (await page.locator(".board .plate").allInnerTexts()).join("|");
  for (const short of ["AI（u2066）", "AI（u1700）", "ボット"]) expect(plates).toContain(short);
  // 名前のない古い牌譜は今までどおり
  await page.goto(`${base}/?anim=0&speed=100000`);
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe("u0000010/mjpy-777-3.greedy");
  await expect.poll(async () => (await page.locator("[data-part=seat-name]").allInnerTexts()).sort().join(",")).toBe("seat0,seat1,seat2");
  expect(errors).toEqual([]);
});

test("names on the plates and card headers use the decided form: with an experiment, without one, and sampled (GAME_UI 8.6-5)", async ({ page }) => {
  // 今の実験は s1a（config.json）。s1a は実験の名前を書かず、ほかの実験は書く。抽選は「・抽選」
  putSample(run, 31, "mjpy-777-8", "sample", ["s1a@u2066（抽選）", "s3c@u150", "s3c@u150（抽選）"]);
  for (const layout of ["", "&layout=fixed"]) {
    const errors = await open(page, `&mode=sample&speed=100000${layout}`);
    await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe("u0000031/mjpy-777-8.sample");
    await page.evaluate(() => window.__stream.hold(10));
    expect((await page.locator("[data-part=seat-name]:visible").allInnerTexts()).sort(), layout).toEqual(["最新の AI（u2066・抽選）", "AI（s3c u150）", "AI（s3c u150・抽選）"].sort());
    const plates = await page.locator(".plate-name:visible").evaluateAll((es) => es.map((e) => e.getAttribute("title") ?? e.textContent));
    expect(plates.sort(), layout).toEqual(["AI（u2066・抽選）", "AI（s3c u150）", "AI（s3c u150・抽選）"].sort());
    expect(errors).toEqual([]);
  }
});

test("pool@u0 of a run started from another run's model is named by that run and update (2026-12-15)", async ({ page }) => {
  // 学習のセッションの events.jsonl の init_from（ここでは checkpoint を直に指す形。横の .json をたどる形は tests/origin.test.ts）
  appendFileSync(join(run, "events.jsonl"), `${JSON.stringify({ event: "init_from", path: "runs/s3/ckpt/u0000560.pt", source_update: 0, time: 1 })}\n`);
  putSample(run, 32, "mjpy-777-6", "sample", ["s1a@u2066", "pool@u0", "rulebot"]);
  const errors = await open(page, "&mode=sample&speed=100000");
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe("u0000032/mjpy-777-6.sample");
  await page.evaluate(() => window.__stream.hold(10));
  await expect.poll(async () => (await page.locator("[data-part=seat-name]").allInnerTexts()).sort()).toEqual(["ルールベースのボット", "最新の AI（u2066）", "過去の AI（s3 u560）"].sort());
  expect(await page.locator(".plate-name").allInnerTexts()).toContain("AI（s3 u560）");
  expect(errors).toEqual([]);
});

test("charts have axes, switch between the recent hours and the whole run, and labels do not overlap", async ({ page }) => {
  fixedState();
  await page.clock.setFixedTime(new Date((T0 + 1300) * 1000));
  const errors = await open(page, "&speed=100000");
  await expect(page.locator("body")).toHaveAttribute("data-stats", "120");
  await expect(page.locator("body")).toHaveAttribute("data-range", "3");
  const svg = page.locator("#chart-hora_rate svg");
  // 既定は直近 3 時間：10 時間の学習なら 7〜10 時間
  await expect(svg).toHaveAttribute("data-x0", "7.000");
  await expect(svg).toHaveAttribute("data-x1", "10.000");
  expect(await svg.locator("[data-tick=x]").count()).toBeGreaterThanOrEqual(2);
  expect(await svg.locator("[data-tick=y]").count()).toBeGreaterThanOrEqual(2);
  const noOverlap = () =>
    page.evaluate(() => {
      const bad: string[] = [];
      for (const s of document.querySelectorAll<SVGSVGElement>("#charts svg")) {
        const id = s.parentElement?.parentElement?.id;
        const box = s.getBoundingClientRect();
        const labels = [...s.querySelectorAll<SVGTextElement>("[data-label=end]")].map((t) => t.getBoundingClientRect());
        const ticks = [...s.querySelectorAll<SVGTextElement>("[data-tick]")].map((t) => t.getBoundingClientRect());
        for (const l of labels) if (l.top < box.top - 0.5 || l.bottom > box.bottom + 0.5 || l.right > box.right + 0.5) bad.push(`${id}: label outside`);
        // 値のラベルと目盛りの文字も重ならない
        for (const l of labels) for (const t of ticks) if (l.left < t.right - 0.5 && t.left < l.right - 0.5 && l.top < t.bottom - 0.5 && t.top < l.bottom - 0.5) bad.push(`${id}: label on a tick`);
        for (let i = 0; i < labels.length; i++)
          for (let j = i + 1; j < labels.length; j++) {
            const a = labels[i]!;
            const b = labels[j]!;
            if (a.left < b.right && b.left < a.right && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) bad.push(`${id}: labels overlap`);
          }
      }
      return bad;
    });
  expect(await noOverlap()).toEqual([]);
  // 全期間に切り替える（OBS の「操作」でボタンを押す、または r）
  await page.locator('#range button[data-range="all"]').click();
  await expect(page.locator("body")).toHaveAttribute("data-range", "all");
  await expect(svg).toHaveAttribute("data-x0", "0.000");
  expect(await noOverlap()).toEqual([]);
  await page.keyboard.press("r");
  await expect(svg).toHaveAttribute("data-x0", "7.000");
  // レーティングに段の切り替え（①-b）と最良のモデルの更新の印
  await expect(page.locator("#ratingBox [data-mark=stage]")).toHaveCount(1);
  expect(await page.locator("#ratingBox [data-mark=best]").count()).toBeGreaterThan(0);
  // 横軸の目盛りの文字どうしが重ならない：1920×1080・1280×720・OBS で幅を狭めたとき（960・800 幅）、直近と全期間、短い学習（1 時間未満）
  const tickOverlaps = () =>
    page.evaluate(() => {
      const bad: string[] = [];
      for (const s of document.querySelectorAll<SVGSVGElement>("#charts svg, #ratingWrap svg")) {
        const t = [...s.querySelectorAll<SVGTextElement>("[data-tick=x]")].map((e) => e.getBoundingClientRect()).sort((a, b) => a.left - b.left);
        for (let i = 1; i < t.length; i++) if (t[i]!.left < t[i - 1]!.right + 2) bad.push(`${s.parentElement?.parentElement?.id}: x ticks overlap`);
        // 1280 幅以上では 2 本以上。それより狭いときは間引いて 1 本（今）まで
        if (t.length < (document.documentElement.clientWidth >= 1280 ? 2 : 1)) bad.push(`${s.parentElement?.parentElement?.id}: too few x ticks (${t.length})`);
      }
      return bad;
    });
  for (const [w, h] of [[1920, 1080], [1280, 720], [960, 1080], [800, 600]] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const r of ["all", "3"]) {
      await page.locator(`#range button[data-range="${r}"]`).click();
      await expect(page.locator("body")).toHaveAttribute("data-range", r);
      await page.waitForTimeout(150);
      expect(await tickOverlaps(), `${w}x${h} range ${r}`).toEqual([]);
    }
  }
  // 短い学習（0.9 時間）：0.25 時間ごとの目盛りが入るか、狭ければ間引かれる
  writeFileSync(join(run, "stats.jsonl"), `${Array.from({ length: 30 }, (_, i) => statsRow(i + 1, 108)).join("\n")}\n`);
  await expect(page.locator("body")).toHaveAttribute("data-stats", "30");
  for (const [w, h] of [[1920, 1080], [1280, 720], [800, 600]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(150);
    expect(await tickOverlaps(), `short run ${w}x${h}`).toEqual([]);
  }
  expect(errors).toEqual([]);
});

test("lists training happenings and never shows the checkpoint path", async ({ page }) => {
  fixedState();
  await page.clock.setFixedTime(new Date((T0 + 1300) * 1000));
  await open(page, "&speed=100000");
  await expect(page.locator("body")).toHaveAttribute("data-stats", "120");
  const items = page.locator("[data-part=happening]");
  await expect(items.first()).toBeVisible();
  // 新しい順：最初は最良のモデルの更新（T0 + 1060）
  await expect(items.first()).toContainText("最良のモデルが u100 に更新された");
  const n = await items.count();
  expect(n).toBeGreaterThanOrEqual(1);
  expect(n).toBeLessThanOrEqual(4);
  const text = (await items.allInnerTexts()).join("\n");
  expect(text).not.toContain("secret");
  if (page.viewportSize()!.height >= 1000) {
    // 1920×1080 は 3 件（2026-12-11 から右の欄の一番下に素材の出どころを出すので、前の 4 件から 1 件減った。STREAM_UI §3.12）
    expect(n).toBeGreaterThanOrEqual(3);
    expect(text).toContain("節目のモデルを保存した（u100）");
  }
  // 素材の出どころは欄の中に全部見える（出来事の行の方を減らす）
  const cr = await page.locator("#credits").evaluate((e) => {
    const p = document.querySelector("#panel")!.getBoundingClientRect();
    const b = e.getBoundingClientRect();
    return { inside: b.top >= p.top && b.bottom <= p.bottom + 0.5 && b.bottom <= window.innerHeight + 0.5, cut: [...e.querySelectorAll<HTMLElement>(".cr-item")].filter((x) => x.scrollWidth > x.clientWidth + 1).length };
  });
  expect(cr).toEqual({ inside: true, cut: 0 });
  // 右の欄は画面に収まる（出来事の行が途中で切れない）。休止中の表示が出て欄が詰まっても同じ
  const fits = () => page.evaluate(() => {
    const p = document.querySelector<HTMLElement>("#panel")!;
    return p.scrollHeight <= p.clientHeight + 1;
  });
  // 欄の中身は ResizeObserver の後に詰める（描いた直後の 1 コマはあふれていてよい）ので、待って測る
  await expect.poll(fits).toBe(true);
  // 欄のどの子が後から大きくなっても詰める（前は決まった 7 つの子だけを見ていて、素材の表記・凡例などが後から伸びると
  // 次に何かが動くまであふれたままだった：CI の stream-720 でたまに落ちた。run 49340946687・49376395341）
  // （伸ばすのは出来事の最後の 1 行の高さだけ。その 1 行を消せば入る。行が 1 行しかなければ試さない）。
  // 手が進むと見ている子（#now）も伸び縮みして、そのついでに詰まってしまうので、止めてから伸ばし、短い時間で確かめる
  await page.keyboard.press(" ");
  await expect(page.locator("#modeBadge")).toHaveText("⏸ 一時停止中");
  await expect.poll(fits).toBe(true);
  for (const id of ["credits", "legend", "head"]) {
    const grew = await page.evaluate((id) => {
      const rows = document.querySelectorAll<HTMLElement>("#ticker .tk");
      if (rows.length < 2) return false;
      const e = document.getElementById(id)!;
      e.style.minHeight = `${e.offsetHeight + rows[rows.length - 1]!.offsetHeight}px`;
      return true;
    }, id);
    if (!grew) continue;
    await expect.poll(fits, { message: id, timeout: 1500 }).toBe(true);
    await page.evaluate((id) => (document.getElementById(id)!.style.minHeight = ""), id);
  }
  await page.clock.setFixedTime(new Date((T0 + 1200 + 7980) * 1000));
  await page.reload();
  await expect(page.locator("body")).toHaveAttribute("data-idle", "1");
  await expect(items.first()).toBeVisible();
  await expect.poll(fits).toBe(true);
});

test("shows that training is paused when no new statistics come for a while", async ({ page }) => {
  fixedState();
  // 最後の統計（T0 + 1200）から 100 秒：休止中ではない
  await page.clock.setFixedTime(new Date((T0 + 1300) * 1000));
  await open(page, "&speed=100000");
  await expect(page.locator("body")).toHaveAttribute("data-stats", "120");
  await expect(page.locator("body")).not.toHaveAttribute("data-idle", "1");
  await expect(page.locator("#idle")).toBeHidden();
  // 2 時間 13 分たった：休止中と、最後の更新からの時間
  await page.clock.setFixedTime(new Date((T0 + 1200 + 7980) * 1000));
  await page.reload();
  await expect(page.locator("body")).toHaveAttribute("data-stats", "120");
  await expect(page.locator("body")).toHaveAttribute("data-idle", "1");
  await expect(page.locator("#idle")).toBeVisible();
  await expect(page.locator("#idleFor")).toContainText("最後の更新から 2時間（");
  // 新しい統計が来たら消える
  await page.clock.setFixedTime(new Date((T0 + 1210 + 30) * 1000));
  appendFileSync(join(run, "stats.jsonl"), `${statsRow(121)}\n`);
  await expect(page.locator("body")).toHaveAttribute("data-stats", "121");
  await expect(page.locator("body")).not.toHaveAttribute("data-idle", "1");
});

test("rotates short explanations of the words", async ({ page }) => {
  await open(page, "&speed=100000&tip=1");
  const tip = page.locator("#tip");
  await expect(tip).toContainText("和了率");
  await expect(tip).not.toHaveAttribute("data-tip", "0", { timeout: 3000 });
  const words: [number, string][] = [
    [0, "和了率"],
    [1, "放銃率"],
    [2, "立直率"],
    [3, "副露率"],
    [5, "レーティング"],
  ];
  for (const [i, word] of words) {
    await page.evaluate((n) => window.__stream.tip(n), i);
    await expect(tip).toContainText(word);
  }
  // 第23版（2026-12-12 オーナー）の「想定pt差」。2026-12-18 から 1 行の説明（オーナー）
  let found = "";
  for (let n = 0; n < 60 && !found; n++) {
    await page.evaluate((x) => window.__stream.tip(x), n);
    const t = await tip.innerText();
    if (t.startsWith("想定pt差")) found = t;
  }
  expect(found).toBe("想定pt差：選んだ手との想定ptの差");
});

// 言葉の説明は全部 1 行（2026-12-18 オーナー、STREAM_UI §3.4）。折り返さずに並べた幅が欄の幅に収まる
test("every explanation of the words fits in one line", async ({ page }) => {
  await open(page, "&speed=100000&tip=1");
  const res = await tipWidths(page);
  expect(res.texts.length).toBe(22);
  expect(new Set(res.texts).size).toBe(22);
  expect(res.texts).toContain("点差：相手との差の動き。得・損は自分から見て");
  expect(res.over, JSON.stringify(res)).toEqual([]);
});

const compare = !!process.env.CI && process.platform === "linux";
const SHOTS: [string, string, number][] = [
  ["start", "&speed=100000", 1300],
  ["transparent", "&speed=100000&bg=transparent", 1300],
  ["idle", "&speed=100000", 1200 + 7980],
];
for (const [name, query, at] of SHOTS) {
  test(`screenshot ${name}`, async ({ page }, info) => {
    test.skip(!compare && !process.env.UPDATE_SNAPSHOTS, "スナップショットは ubuntu の CI でだけ比べる");
    test.skip(!process.env.UPDATE_SNAPSHOTS && !existsSync(join(shots, `stream-${name}-${info.project.name}.png`)), "まだスナップショットがない");
    fixedState();
    await page.clock.setFixedTime(new Date((T0 + at) * 1000));
    await open(page, query);
    await expect(page.locator("body")).toHaveAttribute("data-stats", "120");
    await expect(page.locator("body")).toHaveAttribute("data-evals", "4");
    await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe("u0000010/mjpy-777-3.greedy");
    // 席0 の判断の時点（判断カードが光る）。言葉の説明は最初のもの
    await page.evaluate(() => window.__stream.hold(59));
    await page.evaluate(() => window.__stream.tip(0));
    await expect(page).toHaveScreenshot(`${name}.png`);
  });
}

test("BGM: bgm=synth keeps the previous synth voice and loads no recordings", async ({ page }) => {
  const requested: string[] = [];
  page.on("request", (r) => requested.push(r.url()));
  const errors = await open(page, "&bgm=synth&bgmvol=20&bgmseed=3");
  await expect.poll(() => page.evaluate(() => (window as unknown as { __bgm?: { info: { state: string } } }).__bgm?.info.state)).toMatch(/blocked|playing/);
  await page.mouse.click(5, 5);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __bgm: { info: { bar: number } } }).__bgm.info.bar), { timeout: 15_000 }).toBeGreaterThan(1);
  expect(await page.evaluate(() => (window as unknown as { __bgm: { info: { voice: string } } }).__bgm.info.voice)).toBe("synth");
  // BGM の録音は読まない（効果音の録音は効果音の設定しだい：se.spec 相当は下の SE のテスト）
  expect(requested.filter((u) => /assets\/(piano_\w+|glock_\w+|kick|snare|hat)-[^/]+\.ogg$/.test(u))).toEqual([]);
  expect(errors).toEqual([]);
});

test("BGM: off with bgm=0 (neither the library nor the recordings are loaded); otherwise starts on the first click and keeps composing with the recorded instruments", async ({ page }) => {
  const requested: string[] = [];
  page.on("request", (r) => requested.push(r.url()));
  // 効果音も消す（効果音も Tone.js を使うので、音を何も使わないときに Tone.js を読まないことを確かめる）
  const errors = await open(page, "&bgm=0&se=0");
  await expect(page.locator("#table .board")).toBeVisible();
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => "__bgm" in window)).toBe(false);
  await expect(page.locator("#bgmBox")).toBeHidden();
  const withoutBgm = new Set(requested);
  // 楽器の録音も読まない（2026-12-11。効果音の録音は別：SE のテスト）
  expect(requested.filter((u) => /assets\/(piano_\w+|glock_\w+|kick|snare|hat)-[^/]+\.ogg$/.test(u))).toEqual([]);

  await open(page, "&bgmvol=20&bgmseed=3&bgmrebuild=4");
  await expect.poll(() => page.evaluate(() => (window as unknown as { __bgm?: { info: { state: string } } }).__bgm?.info.state)).toMatch(/blocked|playing/);
  // Tone.js は BGM を使うときだけ別のファイルで読む
  expect(requested.filter((u) => u.endsWith(".js") && !withoutBgm.has(u)).length).toBeGreaterThan(0);
  // 既定の音色は楽器の録音（VCSL）：読み込んで sampled で鳴らす
  await expect.poll(() => page.evaluate(() => (window as unknown as { __bgm: { info: { voice: string } } }).__bgm.info.voice)).toBe("sampled");
  expect(requested.filter((u) => /assets\/piano_C4-[^/]+\.ogg$/.test(u)).length).toBe(1);
  expect(requested.filter((u) => /assets\/(piano_\w+|glock_\w+|kick|snare|hat)-[^/]+\.ogg$/.test(u)).length).toBe(13 + 6 + 3);
  // 普通のブラウザは操作の後で鳴らし始める
  await page.mouse.click(5, 5);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __bgm: { info: { state: string } } }).__bgm.info.state)).toBe("playing");
  await expect.poll(() => page.evaluate(() => (window as unknown as { __bgm: { info: { bar: number } } }).__bgm.info.bar), { timeout: 15_000 }).toBeGreaterThan(1);
  // 音量の部品はマウスを動かしたときだけ見える
  await page.mouse.move(300, 300);
  await expect(page.locator("#bgmBox")).toHaveClass(/on/);
  await expect(page.locator("#bgmBox input")).toHaveValue("20");
  await page.locator("#bgmBox input").fill("50");
  expect(await page.evaluate(() => (window as unknown as { __bgm: { info: { volume: number } } }).__bgm.info.volume)).toBe(0.5);
  // 楽器の組み直し（STREAM_UI §3.10）：4 小節ごとに組み直しても、鳴り続ける。新しい組の部品は小節の予約の外で 1 つずつ作る
  // （measure の名前 bgm-build。2026-12-23 から。前は組み直す小節の bgm-bar の中で一度に作っていた）
  await page.evaluate(() => {
    const b = (window as unknown as { __bgm: { measure: <T>(n: string, f: () => T) => T }; __names: string[] }).__bgm;
    const w = window as unknown as { __names: string[] };
    w.__names = [];
    const m = b.measure;
    b.measure = <T,>(n: string, f: () => T): T => {
      w.__names.push(n);
      return m.call(b, n, f) as T;
    };
  });
  await expect.poll(() => page.evaluate(() => (window as unknown as { __bgm: { info: { bar: number } } }).__bgm.info.bar), { timeout: 40_000 }).toBeGreaterThan(5);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __bgm: { rebuilds: number } }).__bgm.rebuilds), { timeout: 40_000 }).toBeGreaterThanOrEqual(1);
  // 録音の組の部品は 15 個（作る手は 1 つ以上ずつ。最後の 1 回で組を返す）
  await expect
    .poll(async () => (await page.evaluate(() => (window as unknown as { __names: string[] }).__names)).filter((n) => n === "bgm-build").length, { timeout: 60_000 })
    .toBeGreaterThanOrEqual(15);
  expect(await page.evaluate(() => (window as unknown as { __bgm: { info: { state: string } } }).__bgm.info.state)).toBe("playing");
  expect(errors).toEqual([]);
});

// ---- 効果音（STREAM_UI §3.11。2026-12-11 オーナー） ----
type SeWin = { __se?: { info: { state: string; voice: string; volume: number; played: Record<string, number> }; play(k: string): void } };

test("SE: se=0 loads neither the library nor the recordings; with bgm=0 too, the page loads no .ogg at all", async ({ page }) => {
  const requested: string[] = [];
  page.on("request", (r) => requested.push(r.url()));
  const errors = await open(page, "&bgm=0&se=0");
  await expect(page.locator("#table .board")).toBeVisible();
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => "__se" in window)).toBe(false);
  expect(requested.filter((u) => u.endsWith(".ogg"))).toEqual([]);
  expect(errors).toEqual([]);
});

test("SE: by default loads the 9 recordings once (sampled); se=synth loads none; the volume is separate from the BGM (sevol)", async ({ page }) => {
  const requested: string[] = [];
  page.on("request", (r) => requested.push(r.url()));
  const errors = await open(page, "&bgm=0&sevol=20");
  await expect.poll(() => page.evaluate(() => (window as unknown as SeWin).__se?.info.state)).toBe("ready");
  expect(await page.evaluate(() => (window as unknown as SeWin).__se!.info.voice)).toBe("sampled");
  expect(await page.evaluate(() => (window as unknown as SeWin).__se!.info.volume)).toBe(0.2);
  const se = requested.filter((u) => /assets\/(wood|logdrum_lo|chime_\w+)-[^/]+\.ogg$/.test(u));
  expect(se.length).toBe(9);
  expect(new Set(se).size).toBe(9);
  expect(requested.filter((u) => /assets\/(piano_\w+|glock_\w+|kick|snare|hat)-[^/]+\.ogg$/.test(u))).toEqual([]);
  requested.length = 0;
  await open(page, "&bgm=0&se=synth");
  await expect.poll(() => page.evaluate(() => (window as unknown as SeWin).__se?.info.state)).toBe("ready");
  expect(await page.evaluate(() => (window as unknown as SeWin).__se!.info.voice)).toBe("synth");
  expect(requested.filter((u) => u.endsWith(".ogg"))).toEqual([]);
  expect(errors).toEqual([]);
});

test("SE: plays on discards and on calls/riichi/kita/win/draw as the stream steps on by itself (not when holding a moment)", async ({ page }) => {
  // 自動で 1 手ずつ進める（1 手 60ms）。止めた時点を出す hold では鳴らさない
  const errors = await open(page, "&bgm=0&speed=60");
  await expect.poll(() => page.evaluate(() => (window as unknown as SeWin).__se?.info.state)).toBe("ready");
  // 普通のブラウザは操作の後で鳴らせる（BGM がないときは効果音の側が音の土台を動かす）
  await page.mouse.click(5, 5);
  await expect.poll(() => page.evaluate(() => (window as unknown as SeWin).__se!.info.played.dahai), { timeout: 20_000 }).toBeGreaterThan(10);
  const played = await page.evaluate(() => ({ ...(window as unknown as SeWin).__se!.info.played }));
  console.log("se played", JSON.stringify(played));
  // 打牌が一番多い（ツモでは鳴らさない）
  expect(played.dahai).toBeGreaterThan(played.naki! + played.riichi! + played.kita! + played.hora! + played.ryukyoku!);
  expect(errors).toEqual([]);
});

// ---- 音の設定の口（@mj/audio、GAME_UI §8.6-2）：配信のつまみも同じ口を使い、この PC に覚える ----
type SoundWin = {
  __sound: { settings: { set(c: "bgm" | "se", p: { on?: boolean; volume?: number }): void } };
  __bgm: { info: { state: string; bar: number; volume: number }; connectRecorder(d: AudioNode): void; recordingStream(): MediaStream };
  __se: { info: { played: Record<string, number> }; play(k: string): void; recordingStream(): MediaStream };
};
/** その音の出口の、ms のあいだの一番大きい振れ（0 なら無音） */
const peak = (page: Page, which: "__bgm" | "__se", ms: number) =>
  page.evaluate(
    async ([w, d]) => {
      const x = window as unknown as SoundWin;
      const ctx = new AudioContext();
      const an = ctx.createAnalyser();
      an.fftSize = 8192;
      ctx.createMediaStreamSource(x[w].recordingStream()).connect(an);
      const buf = new Float32Array(an.fftSize);
      let m = 0;
      const t0 = performance.now();
      let hit = 0;
      while (performance.now() - t0 < d) {
        if (w === "__se" && performance.now() - t0 > hit) {
          x.__se.play("naki");
          hit += 400;
        }
        await new Promise((r) => setTimeout(r, 50));
        an.getFloatTimeDomainData(buf);
        for (const v of buf) m = Math.max(m, Math.abs(v));
      }
      await ctx.close();
      return m;
    },
    [which, ms] as const,
  );

test("sound settings: the slider is remembered on this PC, the URL wins over it; BGM and SE are muted separately and really go silent", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await open(page, "&speed=100000&bgmseed=3");
  // 覚えた値がなければ今までと同じ 35
  await expect(page.locator("#bgmBox input")).toHaveValue("35");
  expect(await page.evaluate(() => (window as unknown as SoundWin).__bgm.info.volume)).toBe(0.35);
  await page.mouse.move(300, 300);
  await page.locator("#bgmBox input").fill("60");
  await open(page, "&speed=100000&bgmseed=3");
  await expect(page.locator("#bgmBox input")).toHaveValue("60");
  expect(await page.evaluate(() => (window as unknown as SoundWin).__bgm.info.volume)).toBe(0.6);
  await open(page, "&speed=100000&bgmseed=3&bgmvol=20");
  await expect(page.locator("#bgmBox input")).toHaveValue("20");
  await open(page, "&speed=100000&bgmseed=3");
  await expect(page.locator("#bgmBox input")).toHaveValue("60");

  const state = () => page.evaluate(() => (window as unknown as SoundWin).__bgm.info.state);
  const bar = () => page.evaluate(() => (window as unknown as SoundWin).__bgm.info.bar);
  const set = (c: "bgm" | "se", on: boolean) => page.evaluate(([x, o]) => (window as unknown as SoundWin).__sound.settings.set(x, { on: o }), [c, on] as const);
  await expect.poll(state).toMatch(/blocked|playing/);
  await page.mouse.click(5, 5);
  await expect.poll(state).toBe("playing");
  await expect.poll(bar, { timeout: 15_000 }).toBeGreaterThan(1);
  expect(await peak(page, "__bgm", 2500)).toBeGreaterThan(0.001);
  expect(await peak(page, "__se", 1200)).toBeGreaterThan(0.001);

  // BGM だけ消す：無音になり、小節も作らない。効果音は鳴る。音量を変えても無音のまま
  await set("bgm", false);
  expect(await state()).toBe("off");
  await page.waitForTimeout(600);
  const at = await bar();
  await page.evaluate(() => (window as unknown as SoundWin).__sound.settings.set("bgm", { volume: 70 }));
  expect(await peak(page, "__bgm", 2500)).toBeLessThan(0.0001);
  expect(await bar()).toBe(at);
  expect(await peak(page, "__se", 1200)).toBeGreaterThan(0.001);

  // 戻すと続きから、変えた音量で鳴る。効果音だけ消す
  await set("bgm", true);
  await set("se", false);
  await expect.poll(state).toBe("playing");
  await expect.poll(bar, { timeout: 15_000 }).toBeGreaterThan(at);
  expect(await page.evaluate(() => (window as unknown as SoundWin).__bgm.info.volume)).toBe(0.7);
  expect(await peak(page, "__bgm", 2500)).toBeGreaterThan(0.001);
  await page.waitForTimeout(600);
  expect(await peak(page, "__se", 1200)).toBeLessThan(0.0001);
  expect(errors).toEqual([]);
});

// ---- 素材の出どころ（STREAM_UI §3.12。2026-12-11 オーナー） ----
test("credits: the materials in use are named at the bottom right (tiles, the VCSL recordings for the BGM and SE, the font); credits=rotate shows one at a time; credits=0 none", async ({ page }) => {
  // 既定は 800px より高い画面で全部を常に、低い画面では 1 つずつ入れ替える。ここでは line を指定して中身を確かめる
  const errors = await open(page, "&speed=100000&credits=line");
  const items = page.locator("#credits .cr-item");
  await expect(items).toHaveText([
    "牌の絵：riichi-mahjong-tiles（FluffyStuff、CC0 1.0）",
    "BGM の楽器の録音・効果音：Versilian Community Sample Library（Versilian Studios、CC0 1.0）",
    "字体：Noto Sans JP（Google、SIL Open Font License 1.1）",
  ]);
  await open(page, "&speed=100000&bgm=0&se=synth&credits=line");
  await expect(items).toHaveText(["牌の絵：riichi-mahjong-tiles（FluffyStuff、CC0 1.0）", "字体：Noto Sans JP（Google、SIL Open Font License 1.1）"]);
  await open(page, "&speed=100000&bgm=0&se=0&credits=rotate&creditsec=3");
  await expect(items).toHaveCount(1);
  const first = await items.textContent();
  await expect.poll(() => items.textContent(), { timeout: 8000 }).not.toBe(first);
  // 既定の形：800px より高ければ全部、低ければ 1 つ
  await open(page, "&speed=100000");
  await expect(items).toHaveCount(page.viewportSize()!.height > 800 ? 3 : 1);
  await open(page, "&speed=100000&credits=0");
  await expect(page.locator("#credits")).toBeHidden();
  expect(errors).toEqual([]);
});
