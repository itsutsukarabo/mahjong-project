// 学習の欄の「和了局の収支」（2026-12-30 オーナー）：和了した局の、レーキを引いた後の点の平均（学習の対局）。
// 値は stats.jsonl の reward.terminal_by_outcome.hora.mean × config.json の reward.score_scale（server/watch.ts の horaNet）。
// 出すのは報酬が点の差 ÷ score_scale の段（reward.stage が "f2"、HORA_NET_BY_STAGE）の run だけ。
// 見本は runs/fever2b の stats.jsonl の更新 545〜550 の 6 行を、画面が読む欄だけにして写したもの（tests/logs/hora-net/stats-f2.jsonl、score_scale 20）。
// ・f2 の run：グラフ「和了局の収支」が「平均打点」の隣に出て、見出しの値が最後の行の hora.mean × 20 を丸めたもの。固定レイアウトでは
//   「グラフ 3」のページ（和了局の収支だけ。グラフ 1 → グラフ 2 → グラフ 3 → 最新の評価 の順、2026-12-30 オーナーの案 A）。欄からはみ出さず、説明は 1 行
// ・ほかの段の run（同じ行で reward.stage だけ "1b"）：欄がない、言葉の説明にも出ない、固定レイアウトにグラフ 3 のページがない
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixture";
import { KITA_LOG } from "./kita-walk";
import { testPort } from "./ports";
import { tipWidths } from "./tip-lines";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const NL = String.fromCharCode(10);
const STATS = readFileSync(join(here, "logs", "hora-net", "stats-f2.jsonl"), "utf8");
const rows = STATS.trim()
  .split(NL)
  .map((l) => JSON.parse(l) as { update: number; reward: { terminal_by_outcome: { hora: { mean: number; n: number } } }; play: { latest: { avg_hora_points: number } } });
const SCALE = 20;

let dist = "";
const dirs: string[] = [];
const servers: ChildProcess[] = [];
const bases: Record<string, string> = {};

/** 1 つの run（config.json の reward.stage・score_scale と stats の行、牌譜 1 本）を作ってサーバーを起こす */
async function serve(name: "f2" | "1b", port: number, log: string = fileURLToPath(KITA_LOG)): Promise<string> {
  const run = mkdtempSync(join(tmpdir(), `mj-stream-hnet-${name}-`));
  dirs.push(run);
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: `hnet-${name}`, reward: { stage: name, score_scale: SCALE } }));
  writeFileSync(join(run, "stats.jsonl"), STATS);
  const p = join(run, "samples", "u0000550", "mjpy-1-1.fresh.sample");
  mkdirSync(dirname(p), { recursive: true });
  const text = readFileSync(log, "utf8");
  writeFileSync(`${p}.mjlog.jsonl`, text);
  const cut = text.trim().split(NL).map((l) => JSON.parse(l) as { type: string; game_id: string; kyoku_idx: number; event_idx: number; actor: number; pai: string }).find((e) => e.type === "dahai")!;
  const act = `dahai:${cut.pai}`;
  writeFileSync(`${p}.annot.jsonl`, JSON.stringify({ game_id: cut.game_id, kyoku_idx: cut.kyoku_idx, event_idx: cut.event_idx - 1, seat: cut.actor, decision: act, choices: [act], policy: [[act, 1]], model: "s3@u550" }) + NL);
  const server = spawn(process.execPath, [join(app, "server", "main.ts"), "--gen", "none", "--run", run, "--port", String(port), "--poll", "150", "--dist", dist], { stdio: ["ignore", "pipe", "pipe"] });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start")), 20_000);
    server.stdout!.on("data", (b: Buffer) => {
      if (String(b).includes("stream: http")) {
        clearTimeout(t);
        resolve();
      }
    });
    server.on("exit", (c) => reject(new Error(`server exited ${c}`)));
  });
  return `http://127.0.0.1:${port}`;
}

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-hnet-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  bases.f2 = await serve("f2", testPort(7700, info.workerIndex));
  bases["1b"] = await serve("1b", testPort(7740, info.workerIndex));
  // フィーバー三麻の牌譜（北以外も抜く卓：学習の欄が 60px 低い。STREAM_UI §3.12）。フィーバーの ② の配信はこの卓
  bases.f2fever = await serve("f2", testPort(7780, info.workerIndex), join(app, "..", "..", "..", "docs", "spec", "samples", "fever_full.jsonl"));
});

test.afterAll(() => {
  for (const s of servers) s.kill();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "stream", "大きさはこのテストの中で決める");
});

const open = async (page: Page, name: "f2" | "1b" | "f2fever", layout = "", pages = "&page=charts") => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`${bases[name]}/?bgm=0&se=0&speed=2000&hold=100000&anim=0${pages}${layout}`);
  await expect(page.locator("body")).toHaveAttribute("data-stats", "6", { timeout: 30_000 });
};
const shownCharts = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#charts .chart")].filter((e) => e.offsetHeight > 0).map((e) => e.id));
/** 言葉の説明を一回り出して、出た言葉の名前を集める */
const tipWords = (page: Page) =>
  page.evaluate(async () => {
    const words = new Set<string>();
    for (let i = 0; i < 40; i++) {
      window.__stream.tip(i);
      words.add(document.querySelector("#tip b")?.textContent ?? "");
    }
    return [...words];
  });

test("a run of the f2 stage shows 和了局の収支 next to 平均打点: hora.mean × config.json's score_scale, in the graph and its latest value", async ({ page }) => {
  await open(page, "f2");
  expect(await shownCharts(page)).toEqual(["chart-hora_rate", "chart-deal_in_rate", "chart-riichi_rate", "chart-call_rate", "chart-avg_hora_points", "chart-hora_net"]);
  const box = page.locator("#chart-hora_net");
  await expect(box.locator(".title span")).toHaveText("和了局の収支");
  const last = rows.at(-1)!;
  // 最後の行：1.321236559139785 × 20 = 26.42… → 26（平均打点と同じ丸め）
  await expect(box.locator(".title b")).toHaveText(String(Math.round(last.reward.terminal_by_outcome.hora.mean * SCALE)));
  await expect(page.locator("#chart-avg_hora_points .title b")).toHaveText(String(Math.round(last.play.latest.avg_hora_points)));
  expect(Math.round(last.reward.terminal_by_outcome.hora.mean * SCALE)).toBe(26);
  // グラフを描いた（大きさ 0 の空のグラフでない）、平均打点と同じ大きさ
  const size = (id: string) => page.evaluate((x) => { const b = document.querySelector(`#${x} svg`)!.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; }, id);
  expect(await size("chart-hora_net")).toEqual(await size("chart-avg_hora_points"));
  // 学習の値：サーバーが送った行の hora_net が、行ごとに hora.mean × 20
  const sent = await page.evaluate(() => window.__stream.statsRows().map((r) => [r.update, r.play.hora_net ?? null]));
  expect(sent).toEqual(rows.map((r) => [r.update, r.reward.terminal_by_outcome.hora.mean * SCALE]));
  // 言葉の説明：「和了局の収支」と、違いのわかる「平均打点」
  expect(await tipWords(page)).toContain("和了局の収支");
  await page.evaluate(() => window.__stream.tip(4));
  await expect(page.locator("#tip")).toHaveText("平均打点：和了したときの手の点数の平均（レーキの前）");
});

/** ページが回る順（1 秒ごとに替わる形で、9 回見る） */
const turns = (page: Page) =>
  page.evaluate(async () => {
    const seen: string[] = [document.body.dataset.page ?? ""];
    while (seen.length < 9) {
      await new Promise((r) => setTimeout(r, 100));
      const p = document.body.dataset.page ?? "";
      if (p !== seen.at(-1)) seen.push(p);
    }
    return seen;
  });
/** 欄に収まり、素材の出どころが欄の中にある（fixed-layout.spec.ts の panelFits と同じ見方） */
const fits = (page: Page) =>
  page.evaluate(() => {
    const panel = document.getElementById("panel")!;
    const a = panel.getBoundingClientRect();
    const c = document.getElementById("credits")!.getBoundingClientRect();
    return { over: panel.scrollHeight - panel.clientHeight, credits: c.height > 0 && c.top >= a.top && c.bottom <= a.bottom + 0.5 };
  });

test("the fixed layout shows 和了局の収支 alone on a graphs 3 page after graphs 2; the page fits and every explanation is one line", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, "f2", "&layout=fixed&seat=0&tip=1");
  await page.evaluate(() => window.__stream.page("charts"));
  expect(await shownCharts(page)).toEqual(["chart-hora_rate", "chart-deal_in_rate", "chart-riichi_rate"]);
  await page.evaluate(() => window.__stream.page("charts2"));
  expect(await shownCharts(page)).toEqual(["chart-call_rate", "chart-avg_hora_points"]);
  await page.evaluate(() => window.__stream.page("charts3"));
  expect(await shownCharts(page)).toEqual(["chart-hora_net"]);
  await expect(page.locator("#pagetabs span[aria-selected=true]")).toHaveText("グラフ 3");
  expect(await page.evaluate(() => (document.getElementById("ratingWrap")?.offsetHeight ?? 0) > 0)).toBe(false);
  expect(await page.evaluate(() => Number(document.querySelector("#chart-hora_net svg")!.getAttribute("width")) > 100)).toBe(true);
  // 説明を一回り出す間、どの説明でもグラフ 3 のページは欄に収まり、素材の出どころが欄の外に出ない
  for (let i = 0; i < 23; i++) {
    await page.evaluate((n) => window.__stream.tip(n), i);
    expect(await fits(page), `tip ${i}`).toEqual({ over: 0, credits: true });
  }
  // 説明は 23（和了局の収支を含む）で、全部 1 行
  const res = await tipWidths(page);
  expect(res.texts.length).toBe(23);
  expect(res.texts).toContain("和了局の収支：和了した局の、レーキを引いた後の点の平均");
  expect(res.over, JSON.stringify(res)).toEqual([]);
  // フィーバーの卓（学習の欄が 60px 低い）でも、グラフ 3 のページは欄に収まる
  await open(page, "f2fever", "&layout=fixed&seat=0&tip=1");
  await expect(page.locator("body")).toHaveAttribute("data-nuki", "1", { timeout: 30_000 });
  await page.evaluate(() => window.__stream.page("charts3"));
  expect(await shownCharts(page)).toEqual(["chart-hora_net"]);
  expect(await fits(page)).toEqual({ over: 0, credits: true });
  // 回る順：グラフ 1 → グラフ 2 → グラフ 3 → 最新の評価 → グラフ 1
  // 見始めた所から 9 ページが、どこから始まってもこの輪の順（重い時は開いてから見始めるまでに 1 ページ目が過ぎていることがある：
  // 2026-12-31 23:3x 手元で ["charts2", …] から見えて落ちた。見始めを 1.5 秒遅らせた 2 回目で、その形をいつも確かめる）
  const ring = ["charts", "charts2", "charts3", "eval"];
  const inRing = (seen: string[]) => seen.length === 9 && ring.includes(seen[0]!) && seen.every((p, i) => p === ring[(ring.indexOf(seen[0]!) + i) % ring.length]);
  await open(page, "f2", "&layout=fixed&seat=0&pagesec=1", "");
  const first = await turns(page);
  expect(inRing(first), JSON.stringify(first)).toBe(true);
  await open(page, "f2", "&layout=fixed&seat=0&pagesec=1", "");
  await page.waitForTimeout(1500);
  const late = await turns(page);
  expect(inRing(late), JSON.stringify(late)).toBe(true);
});

test("a run of another stage (1b) has no 和了局の収支: no graph, no word in the tips", async ({ page }) => {
  await open(page, "1b");
  expect(await shownCharts(page)).toEqual(["chart-hora_rate", "chart-deal_in_rate", "chart-riichi_rate", "chart-call_rate", "chart-avg_hora_points"]);
  await expect(page.locator("#chart-hora_net")).toHaveCount(0);
  expect(await tipWords(page)).not.toContain("和了局の収支");
  // 固定レイアウト：グラフ 3 のページはなく、今までどおり グラフ 1 → グラフ 2 → 最新の評価
  await open(page, "1b", "&layout=fixed&seat=0&pagesec=1", "");
  expect((await turns(page)).slice(0, 7)).toEqual(["charts", "charts2", "eval", "charts", "charts2", "eval", "charts"]);
});
