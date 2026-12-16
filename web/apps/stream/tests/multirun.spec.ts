// 配信画面：複数の実験をつなげて見せる（docs/spec/STREAM_UI.md §2.2・§3.5・§4）。テスト用の一時フォルダに、配信の本線と同じ
// 2つの実験（①-a の s1a3、①-b の s1b3）を作り、設定ファイルの run に順に並べてサーバーを起動する。
// - グラフ・更新の回数・経過時間・出来事が実験をまたいでつながる、2つ目の実験に記録が増えると付いていく、牌譜は今の実験から
// - レーティング：rating_lineage.jsonl がなければ実験ごとに別の線、あれば（学習の側でつないだ計算）1本につなぐ
// - 打ち方の指標（behavior.jsonl）：表・前回との差・推移の線、グラフとの切り替え、右の欄からはみ出さない
// - 牌譜の players の name から、学習している席を下に置く。ルールベースのボットの判断カード（確率なし）
// 引数で --run を2回書く起動もここで確かめる。実験が1つのときの動きは stream.spec.ts
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect as baseExpect, test } from "@playwright/test";
import { testPort } from "./ports";

// 待つのは「その形になる」ことだけで、速さは見ない。混んだ PC・CI では開くのに 5 秒を超えることがあるので、上限を長く（条件が満たされたらすぐ進む）
const expect = baseExpect.configure({ timeout: 30_000 });
test.describe.configure({ timeout: 120_000 });

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const fixtures = join(app, "..", "replay", "public", "fixtures");
const shots = join(app, "..", "replay", "tests", "__screenshots__");

const T0 = 1795860000;
/** 実験 1（s1a3）は 60 更新 × 300 秒 = 5 時間、実験 2（s1b3）は T0 + 6 時間から始まる */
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
/** 実験をつないだレーティング（RL_TRAINING §12.1 の形）。s1b3 の u0 は s1a3 の u60 と同じ打ち手 */
const lineageRow = () => {
  const r: Record<string, number> = { rulebot: 1000 };
  for (let u = 0; u <= 60; u += 10) r[`s1a3/u${String(u).padStart(7, "0")}`] = 700 + u * 4;
  for (let u = 10; u <= 20; u += 10) r[`s1b3/u${String(u).padStart(7, "0")}`] = 940 + u;
  return JSON.stringify({ update: 20, time: T1 + 20 * 300 + 40, candidate: "s1b3/u0000020", mode: "sample", runs: ["s1a3", "s1b3"], links: { "s1b3/u0000000": "s1a3/u0000060" }, ratings: r, by_mode: { sample: r, greedy: r } });
};
/** 打ち方の指標（RL_TRAINING §14.1 の形）。k が大きいほど後の評価 */
const behaviorRow = (u: number, t0: number, k: number) =>
  JSON.stringify({
    update: u, candidate: `u${String(u).padStart(7, "0")}`, time: t0 + u * 300 + 50, seconds: 41.2, games: 600, mode: "sample",
    riichi: { p_riichi: 0.9 + k * 0.01, decisions: 700, by_wait: { "0-2": 0.85, "3-4": 0.93, "5-8": 0.95, "9+": null }, by_dama_yaku: { yes: 0.9, no: 0.95 }, dama_kyokus: 12 },
    tenpai_max_wait: 0.45 + k * 0.03, tenpai_max_wait_given_tenpai: 0.55,
    pon: { p_pon_yaku_fixed: 0.7, p_pon_no_yaku_fixed: 0.2 - k * 0.02, after_pon_best_discard: 0.74, yakuless_end_other: 0.4 - k * 0.03 },
    defense: { p_not_genbutsu: 0.7 - k * 0.04, deal_in_to_riichi: 0.21 + k * 0.01 },
  });

function makeRun(root: string, dir: string, name: string, stage: string, t0: number, updates: number, sample: [number, string], players: string[]): string {
  const run = join(root, dir);
  mkdirSync(run, { recursive: true });
  writeFileSync(join(run, "config.json"), JSON.stringify({ name }));
  writeFileSync(join(run, "stats.jsonl"), `${Array.from({ length: updates }, (_, i) => statsRow(i + 1, t0, stage)).join("\n")}\n`);
  writeFileSync(join(run, "eval.jsonl"), `${[10, 20].filter((u) => u <= updates).map((u) => evalRow(u, t0)).join("\n")}\n`);
  writeFileSync(join(run, "rating.jsonl"), `${ratingRow(Math.floor(updates / 10) * 10, t0, stage === "1a" ? 700 : 900)}\n`);
  writeFileSync(join(run, "events.jsonl"), `${JSON.stringify({ event: "start", update: 0, time: t0 })}\n`);
  const d = join(run, "samples", `u${String(sample[0]).padStart(7, "0")}`);
  mkdirSync(d, { recursive: true });
  // 牌譜の players の name に席の打ち手（学習のセッションの書き方：<実験>@u…・pool@u…・rulebot）
  let log = readFileSync(join(fixtures, "rl-u157.mjlog.jsonl"), "utf8");
  players.forEach((p, i) => (log = log.replace(`{"seat":${i},"name":"seat${i}"}`, `{"seat":${i},"name":"${p}"}`)));
  writeFileSync(join(d, `${sample[1]}.greedy.mjlog.jsonl`), log);
  // ルールベースのボットの席の注釈は、選んだ行動と選択肢だけ（確率・価値なし）
  const bot = players.indexOf("rulebot");
  const annot = readFileSync(join(fixtures, "rl-u157.annot.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => {
      const a = JSON.parse(l) as Record<string, unknown>;
      if (a.seat === bot) {
        delete a.policy;
        delete a.value;
        a.model = "rulebot";
      }
      return JSON.stringify(a);
    });
  writeFileSync(join(d, `${sample[1]}.greedy.annot.jsonl`), `${annot.join("\n")}\n`);
  return run;
}

let root = "";
let dist = "";
let run1 = "";
let run2 = "";
let server: ChildProcess | null = null;
let base = "";

function startServer(args: string[]): Promise<{ proc: ChildProcess; out: string }> {
  const proc = spawn(process.execPath, [join(app, "server", "main.ts"), "--gen", "none", ...args, "--dist", dist], { stdio: ["ignore", "pipe", "pipe"] });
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
  run1 = makeRun(root, "s1a3", "s1a3", "1a", T0, 60, [50, "mjpy-777-1"], ["s1a3@u50", "s1a3@u50", "s1a3@u50"]);
  run2 = makeRun(root, "s1b3", "s1b3", "1b", T1, 20, [10, "mjpy-777-7"], ["pool@u5", "s1b3@u10", "rulebot"]);
  // 設定ファイル：run に実験のフォルダを段の順に（相対パスは設定ファイルの場所から）
  writeFileSync(join(root, "stream.config.json"), JSON.stringify({ run: ["s1a3", "s1b3"], poll: 150 }));
  const port = testPort(5290, info.workerIndex);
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

/**
 * 右の欄が画面に収まる。牌譜が始まって「再生中：…」の行が 2 行になったときなど、欄の中身が伸びた直後は、次に描く前に
 * 出来事の行を削る（main.ts の ResizeObserver → trimTicker）まであふれている。描いた後の形を待って見る（run 49708861022）
 */
const expectPanelFits = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(() => {
        const p = document.querySelector<HTMLElement>("#panel")!;
        return p.scrollHeight - p.clientHeight;
      }),
    )
    .toBeLessThanOrEqual(1);

/** 打ち方の指標の行（実験 1 に 2 回・実験 2 に 1 回）。使うテストが自分で書く（落ちた後は新しい worker が空の実験から始めるので、前のテストに頼らない） */
function writeBehavior(): void {
  writeFileSync(join(run1, "behavior.jsonl"), `${[behaviorRow(30, T0, 0), behaviorRow(60, T0, 1)].join("\n")}\n`);
  writeFileSync(join(run2, "behavior.jsonl"), `${behaviorRow(10, T1, 2)}\n`);
}

test("the server takes --run more than once", async ({}, info) => {
  const { proc, out } = await startServer(["--run", run1, "--run", run2, "--port", String(testPort(5390, info.workerIndex))]);
  proc.kill();
  expect(out).toContain("runs 2");
});

test("joins s1a3 and s1b3 into one timeline and follows the second one", async ({ page }) => {
  rmSync(join(run2, "rating_lineage.jsonl"), { force: true });
  await page.clock.setFixedTime(new Date((T1 + 20 * 300 + 60) * 1000));
  const errors = await open(page, "&range=all&page=charts");
  await expect(page.locator("body")).toHaveAttribute("data-runs", "2");
  await expect(page.locator("body")).toHaveAttribute("data-stats", "80");
  await expect(page.locator("#runName")).toHaveText("実験 s1a3 → s1b3");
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
  // レーティング：rating_lineage.jsonl がないうちは実験ごとに別の線（2 つの実験 × 2 つの選び方）
  await expect(page.locator("#ratingBox path[stroke-width='2.5']")).toHaveCount(4);
  await expect(page.locator("#ratingBox .title")).toContainText("つないでいない");
  // 学習の側がつないだ計算を書いたら、1本につなぐ（2 つの選び方）
  writeFileSync(join(run2, "rating_lineage.jsonl"), `${lineageRow()}\n`);
  await expect(page.locator("#ratingBox")).toHaveAttribute("data-joined", "true");
  await expect(page.locator("#ratingBox .title")).toContainText("実験をつないだ計算");
  await expect(page.locator("#ratingBox path[stroke-width='2.5']")).toHaveCount(2);
  // 牌譜は今の実験（s1b3）から
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe("u0000010/mjpy-777-7.greedy");
  expect(await page.evaluate(() => window.__stream.samples())).toEqual(["u0000010/mjpy-777-7.greedy"]);
  // 出来事は実験をまたいで並ぶ（どの実験かを頭に付ける）。1280×720 では入る件数だけ（一番新しいものから）
  await expect(page.locator("[data-part=happening]").first()).toContainText("最良のモデルが s1b3 u20 に更新された");
  if (page.viewportSize()!.height >= 1000) {
    // 2026-12-12 から右の欄の一番下に素材の出どころを出すので、一番古い「学習を開始した」は入らないことがある（STREAM_UI §3.12。件数は下の 2 件以上）
    const text = (await page.locator("[data-part=happening]").allInnerTexts()).join(String.fromCharCode(10));
    expect(text).toContain("s1b3");
  }
  // 1280×720 でも出来事は 2 件以上（前は 1 件しか入らなかった）
  expect(await page.locator("[data-part=happening]").count()).toBeGreaterThanOrEqual(2);
  await expectPanelFits(page);
  // 評価は今の実験の最新。打ち手の名前に実験の名前を付ける
  await expect(page.locator("#eval")).toContainText("AI（s1b3 u20）");
  // 2つ目の実験に記録が増える → 付いていく
  appendFileSync(join(run2, "stats.jsonl"), `${Array.from({ length: 10 }, (_, i) => statsRow(i + 21, T1, "1b")).join("\n")}\n`);
  await expect(page.locator("body")).toHaveAttribute("data-stats", "90");
  await expect.poll(() => page.evaluate(() => document.querySelector("#sUpdate")?.firstChild?.textContent)).toBe("30");
  await expect(page.locator("#sUpdate")).toContainText("通算 90 回");
  await expect(svg).toHaveAttribute("data-x1", "7.500");
  // 戻す（後のテストのため）
  writeFileSync(join(run2, "stats.jsonl"), `${Array.from({ length: 20 }, (_, i) => statsRow(i + 1, T1, "1b")).join("\n")}\n`);
  expect(errors).toEqual([]);
});

test("puts the learning seat at the bottom and shows the RuleBot card without probabilities", async ({ page }) => {
  const errors = await open(page, "&page=charts");
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe("u0000010/mjpy-777-7.greedy");
  // players：席0 = pool@u5、席1 = s1b3@u10（学習している席）、席2 = rulebot → 下は席1
  expect(await page.evaluate(() => window.__stream.seat())).toBe(1);
  await expect(page.locator(".seatp-0 [data-part=seat-name]")).toHaveText("最新の AI（u10）");
  const names = (await page.locator("[data-part=seat-name]").allInnerTexts()).sort();
  expect(names).toEqual(["ルールベースのボット", "最新の AI（u10）", "過去の AI（u5）"].sort());
  // URL で席を決めたらそれに従う
  await page.goto(`${base}/?anim=0&speed=100000&page=charts&seat=0`);
  await expect.poll(() => page.evaluate(() => window.__stream.seat())).toBe(0);
  await page.goto(`${base}/?anim=0&speed=100000&page=charts`);
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe("u0000010/mjpy-777-7.greedy");
  // ボットの判断：選んだ行動と選択肢（確率の棒はない）
  const d = (await page.evaluate(() => window.__stream.decisions())).find((x) => x.seat === 2)!;
  await page.evaluate((e) => window.__stream.hold(e), d.event);
  const card = page.locator('[data-part=decision-card][data-seat="2"]');
  // 2026-12-12：どのカードも同じ列の表。ボットの棒・放銃・点差の欄は空欄（「ボットは確率を出さない」は確率の欄の title）
  await expect(card.locator("[data-part=choices]")).toBeVisible();
  await expect(card.locator(".dcard-p")).toHaveAttribute("title", "ボットは確率を出さない");
  await expect(card.locator(".drow-bar i")).toHaveCount(0);
  await expect(card.locator(".drow-chosen")).toHaveCount(1);
  const clipped = await card.evaluate((c) => c.scrollHeight > c.clientHeight + 1);
  expect(clipped).toBe(false);
  expect(errors).toEqual([]);
});

test("shows the behavior metrics page with the change from the last evaluation", async ({ page }) => {
  writeBehavior();
  await page.clock.setFixedTime(new Date((T1 + 20 * 300 + 60) * 1000));
  const errors = await open(page, "&page=behavior");
  await expect(page.locator("body")).toHaveAttribute("data-behavior", "3");
  await page.evaluate(() => window.__stream.page("behavior"));
  await expect(page.locator("body")).toHaveAttribute("data-page", "behavior");
  const b = page.locator("#behavior");
  await expect(b).toBeVisible();
  await expect(page.locator("#charts")).toBeHidden();
  // 8 つの指標と、立直の 2 つの内訳
  await expect(b.locator(".bh-l")).toHaveCount(8);
  await expect(b.locator('[data-metric="riichi_wait"]')).toContainText("待ちの残り 0〜2 枚 85%");
  await expect(b.locator('[data-metric="riichi_wait"]')).toContainText("9 枚以上 —"); // null はその判断がなかった
  await expect(b.locator('[data-metric="riichi_yaku"]')).toContainText("ダマでも役がある 90%・役がない 95%");
  // 今の値と前回の評価からの差（実験をまたいで前回 = s1a3 の u60）。望ましい向きなら良い色、逆なら悪い色
  const row = (key: string) => b.locator(`[data-metric="${key}"]`);
  await expect(row("deal_in_riichi").locator("xpath=following-sibling::span[1]")).toHaveText("23%");
  await expect(row("deal_in_riichi").locator("xpath=following-sibling::span[2]")).toHaveText("▲ +1.0pt");
  await expect(row("deal_in_riichi").locator("xpath=following-sibling::span[2]")).toHaveClass(/bd-bad/);
  await expect(row("max_wait").locator("xpath=following-sibling::span[2]")).toHaveText("▲ +3.0pt");
  await expect(row("max_wait").locator("xpath=following-sibling::span[2]")).toHaveClass(/bd-good/);
  await expect(row("not_genbutsu").locator("xpath=following-sibling::span[2]")).toHaveClass(/bd-good/);
  await expect(row("after_pon").locator("xpath=following-sibling::span[2]")).toHaveText("→ ±0");
  // 推移の小さな線（3 回分）
  expect(await b.locator(".bh-s svg path").count()).toBe(8);
  // 右の欄からはみ出さない・表が欄の中に収まる
  await expectPanelFits(page);
  const inside = await b.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return [...el.querySelectorAll(".bh-l, .bh-v, .bd, .bh-sub")].every((c) => c.getBoundingClientRect().bottom <= r.bottom + 0.5);
  });
  expect(inside).toBe(true);
  // 言葉の説明に、指標の意味がある
  const tips = await page.evaluate(() => {
    const out: string[] = [];
    for (let i = 10; i < 19; i++) {
      window.__stream.tip(i);
      out.push(document.querySelector("#tip")!.textContent ?? "");
    }
    return out.join("\n");
  });
  for (const w of ["打ち方の指標", "立直の確率", "一番広い待ちを選ぶ", "ポン（役が確定する・しない）", "ポンの後に一番良い打牌", "役のないポンが役なしで終わる", "立直に現物があるのに危ない牌", "立直への放銃率"]) expect(tips).toContain(w);
  expect(errors).toEqual([]);
});

test("alternates the charts and the behavior metrics", async ({ page }) => {
  writeBehavior();
  // ページは 1 秒ごとに替わる。外から見に行く間隔より短いことがあるので、替わった順をページの中で控える
  await page.addInitScript(() => {
    const seen: string[] = ((window as unknown as { __pages: string[] }).__pages = []);
    new MutationObserver(() => {
      const p = document.body?.dataset.page;
      if (p && p !== seen.at(-1)) seen.push(p);
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-page"] });
  });
  await open(page, "&pagesec=1");
  await expect.poll(() => page.evaluate(() => (window as unknown as { __pages: string[] }).__pages.slice(0, 3))).toEqual(["charts", "behavior", "charts"]);
});

const SHOTS: [string, string][] = [
  ["multirun", "&range=all&page=charts"],
  ["behavior", "&range=all&page=behavior"],
];
for (const [name, query] of SHOTS) {
  test(`screenshot ${name}`, async ({ page }, info) => {
    const compare = !!process.env.CI && process.platform === "linux";
    test.skip(!compare && !process.env.UPDATE_SNAPSHOTS, "スナップショットは ubuntu の CI でだけ比べる");
    test.skip(!process.env.UPDATE_SNAPSHOTS && !existsSync(join(shots, `stream-${name}-${info.project.name}.png`)), "まだスナップショットがない");
    // 決まった状態（このテストだけを回しても同じ）
    writeFileSync(join(run2, "stats.jsonl"), `${Array.from({ length: 20 }, (_, i) => statsRow(i + 1, T1, "1b")).join("\n")}\n`);
    writeFileSync(join(run2, "rating_lineage.jsonl"), `${lineageRow()}\n`);
    writeBehavior();
    await page.clock.setFixedTime(new Date((T1 + 20 * 300 + 60) * 1000));
    await open(page, query);
    await expect(page.locator("body")).toHaveAttribute("data-stats", "80");
    await expect(page.locator("body")).toHaveAttribute("data-behavior", "3");
    await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe("u0000010/mjpy-777-7.greedy");
    await page.evaluate(() => window.__stream.hold(59));
    await page.evaluate(() => window.__stream.tip(0));
    await expect(page).toHaveScreenshot(`${name}.png`);
  });
}
