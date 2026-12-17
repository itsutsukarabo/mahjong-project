// 配信画面の ③ の学習統計（2026-12-10 オーナーの決定 A・C・D・E）：
// A 評価の結果に平均着順の差（対ボット・対 ③ の出発点、95% の区間）、C・D・E 打ち方の指標の続きのページ「③ の見張り」に
// 着順の予測の当たり・親の第 1 ツモの北抜き・字牌の暗刻で 4 枚目が出たとき（ポン・大明槓・見送り。2026-12-16 に大明槓の割合から替えた）を評価ごとの推移で（打ち方の指標のページには入りきらないため）。
// 値は jsonl のまま。値がある実験とない実験の両方で確かめる
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "./fixture";
import { testPort } from "./ports";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const T0 = 1795860000;
const NL = String.fromCharCode(10);

type Kind = "with" | "without" | "old" | "mixed";
let dist = "";
const roots: string[] = [];
const servers: ChildProcess[] = [];
const bases: Record<Kind, string> = { with: "", without: "", old: "", mixed: "" };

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
const watchRow = (u: number, brier: number, kita: number, split: [number, number, number] | null) =>
  JSON.stringify({
    update: u,
    candidate: `u${String(u).padStart(7, "0")}`,
    time: T0 + u * 10,
    kita_first: { n: 1320, p_kita_mean: kita, share_argmax_kita: kita + 0.002 },
    yardsticks: {
      items: [
        { key: "oorasu_first_riichi", n: 151, share: 0.7616 },
        { key: "honor_triplet_pon", n: 237, share: 0.5907, ...(split && { split: { pon: { share: split[0] }, daiminkan: { share: split[1] }, pass: { share: split[2] } } }) },
      ],
    },
    rank: { predictor_version: 15, last_retrain: { version: 15, val_brier: brier, rule_brier: 1.1988, val_accuracy: 0.4048, rule_accuracy: 0.4006 } },
  });
const statsRow = (u: number, stage: string) => JSON.stringify({ update: u, time: T0 + u * 10, elapsed: u * 60, stage, totals: { kyokus: u * 1000 }, play: { latest: { hora_rate: 0.2, deal_in_rate: 0.1 } } });
const behaviorRow = (u: number) => JSON.stringify({ update: u, time: T0 + u * 10, riichi: { p_riichi: 0.9 }, tenpai_max_wait: 0.5, pon: {}, defense: { deal_in_to_riichi: 0.2 } });

async function start(kind: Kind, port: number): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), `mj-stream-s3stats-${kind}-`));
  roots.push(root);
  const s3 = kind !== "without";
  const cut = { with: 0, without: 0, mixed: 2, old: 3 }[kind]; // 内訳（split）のない古い記録の行の数（頭から）
  const ups = [300, 350, 400];
  writeFileSync(join(root, "config.json"), JSON.stringify({ name: s3 ? "s3" : "s2d" }));
  writeFileSync(join(root, "stats.jsonl"), ups.map((u) => statsRow(u, s3 ? "3" : "2")).join(NL) + NL);
  writeFileSync(join(root, "eval.jsonl"), ups.map((u) => evalRow(u, s3)).join(NL) + NL);
  writeFileSync(join(root, "behavior.jsonl"), ups.map(behaviorRow).join(NL) + NL);
  if (s3) writeFileSync(join(root, "stage3_watch.jsonl"), ([[300, 0.7012, 0.1695, [0.62, 0.1, 0.28]], [350, 0.6955, 0.1503, [0.6118, 0.0802, 0.308]], [400, 0.6925, 0.1696, [0.5907, 0.1139, 0.2954]]] as const).map(([u, b, k, sp], i) => watchRow(u, b, k, i < cut ? null : [...sp])).join(NL) + NL);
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
  await start("old", testPort(7240, info.workerIndex));
  await start("mixed", testPort(7290, info.workerIndex));
});

test.afterAll(() => {
  for (const s of servers) s.kill();
  for (const r of roots) rmSync(r, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

async function open(page: Page, kind: Kind, query = ""): Promise<string[]> {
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

test("the eval table has the measures across and the AI and the bot down in the current form (3 rows); the fixed layout keeps the measures down (5 rows); the same numbers", async ({ page }) => {
  const cells = () => page.locator("#eval table tr").evaluateAll((es) => es.map((r) => [...r.children].map((c) => c.textContent!)));
  const errors = await open(page, "with");
  const now = await cells();
  expect(now).toHaveLength(3);
  expect(now[0]).toEqual(["", "平均順位", "和了率", "放銃率", "平均打点"]);
  expect(now[1]![0]).toMatch(/^AI（.+）$/);
  expect(now[2]![0]).toBe("ボット");
  expect(now.slice(1).flatMap((r) => r.slice(1)).filter((x) => !/\d|^—$/.test(x))).toEqual([]); // この記録には平均打点がない（—）
  // 3 つの大きさで、欄の右にはみ出さず、どの行も折り返さない
  for (const [w, h] of [[1920, 1080], [2560, 1440], [1280, 720]] as const) {
    await page.setViewportSize({ width: w, height: h });
    const bad = await page.locator("#eval").evaluate((e) => {
      const right = e.getBoundingClientRect().right - parseFloat(getComputedStyle(e).paddingRight) + 0.6;
      return [...e.querySelectorAll("th, td")].filter((c) => c.getBoundingClientRect().right > right || c.getBoundingClientRect().height > 2 * parseFloat(getComputedStyle(c).fontSize)).map((c) => c.textContent);
    });
    expect(bad, `${w}×${h}`).toEqual([]);
  }
  errors.push(...(await open(page, "with", "&layout=fixed&page=eval")));
  const fixed = await cells();
  expect(fixed).toEqual(now[0]!.map((_, i) => now.map((r) => r[i]!)));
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
  await expect(row("s3_honor_triplet")).toHaveText("字牌の暗刻で 4 枚目が出たとき：ポン");
  await expect(val("s3_honor_triplet")).toHaveText("59%");
  await expect(diff("s3_honor_triplet")).toHaveText("▼ −2.1pt");
  await expect(diff("s3_honor_triplet")).toHaveClass(/bd-good/);
  await expect(row("s3_honor_triplet_sub")).toHaveText("ポン 59%・大明槓 11%・見送り 30%（237 場面）");
  await expect(page.locator("#behavior")).not.toContainText("大明槓ができるとき");
  for (const k of ["s3_rank_brier", "s3_kita_first", "s3_honor_triplet"]) await expect(trend(k)).toHaveCount(1);
  await expectFits(page);
  expect(errors).toEqual([]);
});

/** ページの中に収まる（はみ出して切れない）。行の名前・補足も「…」にならない */
async function expectFits(page: Page): Promise<void> {
  const bad = await page.evaluate(() => {
    const host = document.querySelector("#behavior")!.getBoundingClientRect();
    return [...document.querySelectorAll<HTMLElement>("#behavior .bh-l, #behavior .bh-sub")].filter((e) => e.getBoundingClientRect().bottom > host.bottom + 0.5 || e.scrollWidth > e.clientWidth).map((e) => `${e.scrollWidth}/${e.clientWidth} ${e.textContent}`);
  });
  expect(bad).toEqual([]);
}

for (const layout of ["", "&layout=fixed"]) {
  test(`the honor-triplet row says 記録なし (not 0%) when the records have no breakdown, and starts from the first one that has it${layout ? " (fixed layout)" : ""}`, async ({ page }) => {
    const row = (k: string) => page.locator(`#behavior [data-metric=${k}]`);
    const cell = (i: number) => row("s3_honor_triplet").locator(`xpath=following-sibling::span[${i}]`);
    let errors = await open(page, "old", `&page=stage3${layout}`);
    if (layout) await page.evaluate(() => window.__stream.page("stage3"));
    await expect(cell(1)).toHaveText("記録なし");
    await expect(cell(2).locator("path")).toHaveCount(0); // 「記録なし」は差の列まで使うので、次は推移
    await expect(cell(2)).toHaveClass(/bh-s/);
    await expect(row("s3_honor_triplet_sub")).toHaveText("ポン・大明槓・見送りの内訳は、この評価の記録にありません");
    await expect(row("s3_kita_first").locator("xpath=following-sibling::span[1]")).toHaveText("17%"); // ほかの行は今までどおり
    await expectFits(page);
    expect(errors).toEqual([]);
    // 前の評価に内訳がない：今の値は出し、差は「—」、線は引かない
    errors = await open(page, "mixed", `&page=stage3${layout}`);
    if (layout) await page.evaluate(() => window.__stream.page("stage3"));
    await expect(cell(1)).toHaveText("59%");
    await expect(cell(2)).toHaveText("—");
    await expect(cell(3).locator("path")).toHaveCount(0);
    await expect(row("s3_honor_triplet_sub")).toHaveText("ポン 59%・大明槓 11%・見送り 30%（237 場面）");
    await expectFits(page);
    expect(errors).toEqual([]);
  });
}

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
