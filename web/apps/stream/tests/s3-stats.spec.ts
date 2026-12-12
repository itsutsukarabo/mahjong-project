// 配信画面の ③ の学習統計（2026-12-10 オーナーの決定 A・C・D・E）：
// A 評価の結果に平均着順の差（対ボット・対 ③ の出発点、95% の区間）、C・D・E 打ち方の指標の続きのページ「③ の見張り」に
// 着順の予測の当たり・親の第 1 ツモの北抜き・大明槓を評価ごとの推移で（打ち方の指標のページには入りきらないため）。
// 値は jsonl のまま。値がある実験とない実験の両方で確かめる
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "@playwright/test";
import { testPort } from "./ports";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const T0 = 1795860000;
const NL = String.fromCharCode(10);

let dist = "";
const roots: string[] = [];
const servers: ChildProcess[] = [];
const bases: Record<"with" | "without", string> = { with: "", without: "" };

const vs = (a: number, b: number, d: number, ci: [number, number]) => ({
  pairs: 1950,
  metrics: { avg_rank: { a, b, diff: d, ci95: ci }, hora_rate: { a: 0.2, b: 0.19, diff: 0.01, ci95: [0, 0.02] }, deal_in_rate: { a: 0.1, b: 0.12 } },
});
// runs/s3 の u300・u350・u400 の値（eval.jsonl・stage3_watch.jsonl）をもとにした見本
const evalRow = (u: number, stage3: boolean) =>
  JSON.stringify({
    update: u,
    time: T0 + u * 10,
    candidate: `u${String(u).padStart(7, "0")}`,
    mode: "greedy",
    best_before: "u0000300",
    became_best: false,
    results: {
      u0000300: vs(2.007, 1.993, 0.014, [-0.018, 0.047]),
      rulebot: vs(1.946, 2.054, -0.107, [-0.14, -0.075]),
      ...(stage3 ? { "s3_init/s2d_u1087": vs(1.929, 2.071, -0.141, [-0.175, -0.107]) } : {}),
    },
  });
const watchRow = (u: number, brier: number, kita: number, dmk: number) =>
  JSON.stringify({
    update: u,
    candidate: `u${String(u).padStart(7, "0")}`,
    time: T0 + u * 10,
    kita_first: { n: 1320, p_kita_mean: kita, share_argmax_kita: kita + 0.002 },
    calls: { daiminkan_legal: { n: 204, p_mean: 0.05, chosen_share: dmk }, daiminkan_per_kyoku: 0.0125, kyokus: 3000 },
    rank: { predictor_version: 15, last_retrain: { version: 15, val_brier: brier, rule_brier: 1.1988, val_accuracy: 0.4048, rule_accuracy: 0.4006 } },
  });
const statsRow = (u: number, stage: string) => JSON.stringify({ update: u, time: T0 + u * 10, elapsed: u * 60, stage, totals: { kyokus: u * 1000 }, play: { latest: { hora_rate: 0.2, deal_in_rate: 0.1 } } });
const behaviorRow = (u: number) => JSON.stringify({ update: u, time: T0 + u * 10, riichi: { p_riichi: 0.9 }, tenpai_max_wait: 0.5, pon: {}, defense: { deal_in_to_riichi: 0.2 } });

async function start(kind: "with" | "without", port: number): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), `mj-stream-s3stats-${kind}-`));
  roots.push(root);
  const s3 = kind === "with";
  const ups = [300, 350, 400];
  writeFileSync(join(root, "config.json"), JSON.stringify({ name: s3 ? "s3" : "s2d" }));
  writeFileSync(join(root, "stats.jsonl"), ups.map((u) => statsRow(u, s3 ? "3" : "2")).join(NL) + NL);
  writeFileSync(join(root, "eval.jsonl"), ups.map((u) => evalRow(u, s3)).join(NL) + NL);
  writeFileSync(join(root, "behavior.jsonl"), ups.map(behaviorRow).join(NL) + NL);
  if (s3) writeFileSync(join(root, "stage3_watch.jsonl"), [watchRow(300, 0.7012, 0.1695, 0.069), watchRow(350, 0.6955, 0.1503, 0.0621), watchRow(400, 0.6925, 0.1696, 0.0539)].join(NL) + NL);
  const server = spawn(process.execPath, [join(app, "server", "main.ts"), "--run", root, "--port", String(port), "--poll", "150", "--dist", dist], { stdio: ["ignore", "pipe", "pipe"] });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start")), 20_000);
    server.stdout!.on("data", (d: Buffer) => {
      if (String(d).includes("stream: http")) {
        clearTimeout(t);
        resolve();
      }
    });
    server.on("exit", (c) => reject(new Error(`server exited ${c}`)));
  });
  bases[kind] = `http://127.0.0.1:${port}`;
}

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-s3stats-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  // 7090 番台・7190 番台（Chrome が通さない番号・配信の 5180・8790 を避ける）
  await start("with", testPort(7090, info.workerIndex));
  await start("without", testPort(7190, info.workerIndex));
});

test.afterAll(() => {
  for (const s of servers) s.kill();
  for (const r of roots) rmSync(r, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

async function open(page: Page, kind: "with" | "without", query = ""): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${bases[kind]}/?mode=greedy${query}`);
  await expect(page.locator("#eval .ehead b")).toContainText("最新の評価");
  return errors;
}

test("A: in stage ③ the eval box shows the average-rank difference against the bot and against ③'s starting point, with the 95% interval", async ({ page }) => {
  const errors = await open(page, "with");
  const line = page.locator("#eval [data-part=eval-rank]");
  await expect(line).toContainText("平均着順の差");
  const items = line.locator("[data-part=rank-diff]");
  await expect(items).toHaveText(["対ボット −0.107［−0.140, −0.075］", "対③ の出発点 −0.141［−0.175, −0.107］"]);
  expect(errors).toEqual([]);
});

test("A: without ③ (stage ②, no other opponent) the eval box has no average-rank line, as before", async ({ page }) => {
  const errors = await open(page, "without");
  await expect(page.locator("#eval table")).toBeVisible();
  await expect(page.locator("#eval [data-part=eval-rank]")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("C·D·E: the ③ watch page shows the values as written, the change since the last eval and a trend line, and fits in the page", async ({ page }) => {
  const errors = await open(page, "with", "&page=stage3");
  await expect(page.locator("#pagetabs [data-page=stage3]")).toBeVisible();
  const sec = page.locator("#behavior [data-part=stage3]");
  await expect(sec).toContainText("③ の見張り");
  await expect(sec).toContainText("更新 400");
  const row = (k: string) => page.locator(`#behavior [data-metric=${k}]`);
  const val = (k: string) => row(k).locator("xpath=following-sibling::span[1]");
  const diff = (k: string) => row(k).locator("xpath=following-sibling::span[2]");
  const trend = (k: string) => row(k).locator("xpath=following-sibling::span[3]").locator("path");
  await expect(val("s3_rank_brier")).toHaveText("0.693");
  await expect(diff("s3_rank_brier")).toHaveText("▼ −0.003");
  await expect(diff("s3_rank_brier")).toHaveClass(/bd-good/);
  await expect(row("s3_rank_brier_sub")).toHaveText("点数の順位だけで当てると 1.199・正解率 40%（点数の順位だけ 40%）・予測の版 15");
  await expect(val("s3_kita_first")).toHaveText("17%");
  await expect(diff("s3_kita_first")).toHaveText("▲ +1.9pt");
  await expect(row("s3_kita_first_sub")).toHaveText("一番確率の高い手が北抜きの割合 17%");
  await expect(val("s3_daiminkan")).toHaveText("5%");
  await expect(diff("s3_daiminkan")).toHaveText("▼ −0.8pt");
  await expect(row("s3_daiminkan_sub")).toHaveText("1 局あたり 0.013 回");
  for (const k of ["s3_rank_brier", "s3_kita_first", "s3_daiminkan"]) await expect(trend(k)).toHaveCount(1);
  // ページの中に収まる（はみ出して切れない）
  const fits = await page.evaluate(() => {
    const host = document.querySelector("#behavior")!.getBoundingClientRect();
    const last = [...document.querySelectorAll("#behavior .bh-sub")].at(-1)!.getBoundingClientRect();
    return last.bottom <= host.bottom + 0.5;
  });
  expect(fits).toBe(true);
  expect(errors).toEqual([]);
});

test("C·D·E: the behaviour page itself is unchanged in ③, and the page goes graphs → behaviour → ③ watch → graphs", async ({ page }) => {
  const errors = await open(page, "with", "&page=behavior");
  await expect(page.locator("#behavior [data-metric=riichi]")).toBeVisible();
  await expect(page.locator("#behavior [data-part=stage3]")).toHaveCount(0);
  for (const [p, sel] of [["stage3", "[data-part=stage3]"], ["behavior", "[data-metric=riichi]"], ["charts", null]] as const) {
    await page.click(`#pagetabs [data-page=${p}]`);
    await expect(page.locator("body")).toHaveAttribute("data-page", p);
    if (sel) await expect(page.locator(`#behavior ${sel}`)).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test("C·D·E: without stage3_watch.jsonl there is no ③ watch tab and the behaviour page is as before", async ({ page }) => {
  const errors = await open(page, "without", "&page=behavior");
  await expect(page.locator("#behavior [data-metric=riichi]")).toBeVisible();
  await expect(page.locator("#behavior [data-part=stage3]")).toHaveCount(0);
  await expect(page.locator("#pagetabs [data-page=stage3]")).toBeHidden();
  expect(errors).toEqual([]);
});
