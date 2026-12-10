// ③ の点の予測の見せ方（2026-12-10 オーナー。STREAM_UI §3.2.1）：注釈の候補に各相手との点差の変化の期待値（margin_by）と
// 着順への寄与（rank_gain）があるとき、
// ・誰の見立てかを書く（「西の見立て」）。点数は「どの相手と何点差がつくか・縮まるか」、着順は全員の 1 位〜3 位の確率（期待の着順は補助）
// ・今判断している席のカードは詳しく、左右のカードは簡易に。どのカードも候補ごとに「放銃」「点差への寄与」「着順」を 1 行で
// ・値は注釈のまま（画面で計算しない）。欄のない注釈では今までどおり
// 欄の名前と形は学習のセッションが決める（まだ）。ここでは仮の名前 margin_by・rank_gain の見本の値で作って確かめる
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const fixtures = join(app, "..", "replay", "public", "fixtures");
const T0 = 1795860000;
const NL = String.fromCharCode(10);
const PLAIN = "u0000100/mjpy-777-1100000050.fresh.greedy";
const V3 = "u0000080/mjpy-777-1100000051.fresh.greedy";
const WIND: Record<string, string> = { E: "東", S: "南", W: "西", N: "北" };

interface Cand {
  action: string;
  deal_in?: number;
  margin_by?: number[];
  rank_gain?: number;
  rank?: { probs: number[][]; expected: number[] };
}
interface Row {
  kyoku_idx: number;
  event_idx: number;
  seat: number;
  decision: string;
  policy?: [string, number][];
  predict?: { candidates?: Cand[] };
}
const annot: Row[] = readFileSync(join(fixtures, "rl-s3-hanchan.annot.jsonl"), "utf8").trim().split(NL).map((l) => JSON.parse(l) as Row);

// 見本の値（意味はない）：候補の順 j と判断した席で変える
const PROBS = [[0.45, 0.35, 0.2], [0.3, 0.4, 0.3], [0.25, 0.25, 0.5]];
const EXP = [1.75, 2.0, 2.25];
const mock = (a: Row, j: number): Partial<Cand> => ({
  margin_by: [1200 - 400 * j + 100 * a.seat, -300 + 250 * j],
  rank_gain: Math.round((0.04 - 0.03 * j) * 1000) / 1000,
  rank: { probs: PROBS, expected: EXP },
});
const v3annot: Row[] = annot.map((a) => (a.predict?.candidates ? { ...a, predict: { ...a.predict, candidates: a.predict.candidates.map((c, j) => ({ ...c, ...mock(a, j) })) } } : a));

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-outlook3-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-outlook3-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s3" }));
  writeFileSync(join(run, "stats.jsonl"), JSON.stringify({ update: 100, time: T0, elapsed: 100, stage: "3", totals: { kyokus: 1000 }, play: { latest: { hora_rate: 0.27 } } }) + NL);
  for (const [id, rows] of [[PLAIN, annot], [V3, v3annot]] as const) {
    const [u, name] = id.split("/") as [string, string];
    mkdirSync(join(run, "samples", u), { recursive: true });
    copyFileSync(join(fixtures, "rl-s3-hanchan.mjlog.jsonl"), join(run, "samples", u, `${name}.mjlog.jsonl`));
    writeFileSync(join(run, "samples", u, `${name}.annot.jsonl`), rows.map((r) => JSON.stringify(r)).join(NL) + NL);
  }
  // 7390 番台（Chrome が通さない番号・配信の 5180・8790 を避ける）
  const port = 7390 + info.workerIndex;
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

async function open(page: Page, sample: string, query = ""): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${base}/?bgm=0&speed=100000&hold=100000&anim=0${query}`);
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).not.toBeNull();
  await page.evaluate((id) => window.__stream.pick(id), sample);
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(sample);
  return errors;
}

/** 3 席とも候補のある判断がすでにある時点（局の後ろの方）と、そこで一番新しい判断 */
function moment(): { kyoku: number; event: number; last: Row } {
  for (const a of [...annot].reverse()) {
    if (!a.predict?.candidates || (a.policy?.length ?? 0) < 3) continue;
    const before = annot.filter((b) => b.kyoku_idx === a.kyoku_idx && b.event_idx <= a.event_idx && b.predict?.candidates);
    if (new Set(before.map((b) => b.seat)).size === 3) return { kyoku: a.kyoku_idx, event: a.event_idx, last: a };
  }
  throw new Error("no moment");
}
const pts = (v: number) => (Math.round(v) === 0 ? "±0" : v > 0 ? `+${Math.round(v).toLocaleString("ja-JP")}` : `−${Math.round(-v).toLocaleString("ja-JP")}`);
const pcs = (p: number[]) => p.map((x, i) => `${i + 1}位 ${Math.round(x * 100)}%`).join("");

async function hold(page: Page) {
  const m = moment();
  await page.evaluate(([e, k]) => window.__stream.hold(e!, k), [m.event, m.kyoku]);
  const view = await page.evaluate(() => window.__stream.view()!);
  const wind = (s: number) => WIND[view.seats[s]!.wind]!;
  return { ...m, wind, chosen: m.last.predict!.candidates!.find((c) => c.action === m.last.decision)! };
}

for (const layout of ["seat", "strip"] as const) {
  test(`whose forecast, the point gap against each opponent and everyone's rank probabilities (${layout})`, async ({ page }) => {
    const errors = await open(page, V3, `&outlook=${layout}`);
    const { last, wind, chosen } = await hold(page);
    const j = last.predict!.candidates!.indexOf(chosen);
    const by = mock(last, j).margin_by!;
    const scope = layout === "strip" ? page.locator("[data-part=outlook-strip]") : page.locator(`[data-part=outlook][data-seat="${last.seat}"]`);
    await expect(scope.locator("[data-part=viewer]")).toHaveText(`${wind(last.seat)}の見立て`);
    const opp = scope.locator("[data-part=margin] .mg-opp");
    await expect(opp).toHaveCount(2);
    for (let i = 0; i < 2; i++) await expect(opp.nth(i)).toContainText(`${wind((last.seat + i + 1) % 3)} ${pts(by[i]!)}`);
    // 全員の着順の確率（判断した席から見た並びを画面の席に直したもの）
    for (let s = 0; s < 3; s++) {
      const rel = (s - last.seat + 3) % 3;
      const el = layout === "strip" ? page.locator(`.olstrip-seat[data-seat="${s}"] [data-part=rank-dist]`) : page.locator(`[data-part=outlook][data-seat="${s}"] [data-part=rank-dist]`);
      await expect(el).toHaveText(pcs(PROBS[rel]!));
      expect(await el.getAttribute("title")).toContain(`期待の着順 ${EXP[rel]!.toFixed(2)}`);
    }
    // 今までの「点 +2,966」（全員の点数の移動）は出さない
    await expect(page.locator("[data-part=outlook-delta]")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test("the deciding seat's card is full, the other two are simple; every candidate shows deal-in, point gap and rank contribution on one line", async ({ page }) => {
  const errors = await open(page, V3);
  const { last } = await hold(page);
  const full = page.locator(`[data-part=decision-card][data-view=full]`);
  await expect(full).toHaveCount(1);
  await expect(full).toHaveAttribute("data-seat", String(last.seat));
  await expect(page.locator(`[data-part=decision-card][data-view=simple]`)).toHaveCount(2);
  for (const card of await page.locator(".dcard3").all()) {
    const simple = (await card.getAttribute("data-view")) === "simple";
    const seat = Number(await card.getAttribute("data-seat"));
    const a = [...annot].reverse().find((r) => r.seat === seat && r.predict?.candidates && r.event_idx <= last.event_idx && r.kyoku_idx === last.kyoku_idx)!;
    const rows = card.locator(".drow3:not(.drow3-cols)");
    await expect(rows).toHaveCount(Math.min(simple ? 3 : 4, a.policy!.length));
    // 簡易：棒・順番の数字・内訳・価値の行を省く
    await expect(card.locator(".drow-bar")).toHaveCount(simple ? 0 : await rows.count());
    if (simple) await expect(card.locator(".drow-by, .dcard-foot, .drow-rank, .dcard-value")).toHaveCount(0);
    // カードの中に候補の行が全部収まる（見立ての帯の下でも、下が切れない）
    const inCard = await card.evaluate((c) => [...c.querySelectorAll(".drow3")].every((r) => r.getBoundingClientRect().bottom <= c.getBoundingClientRect().bottom + 0.5));
    expect(inCard).toBe(true);
    // 詳しいカードは 1920・2560 で候補 4 つ、1280×720 では 3 つ（高さが足りない）
    await expect(rows.filter({ visible: true })).toHaveCount(Math.min(simple ? 3 : page.viewportSize()!.height >= 1080 ? 4 : 3, a.policy!.length));
    for (const r of await rows.all()) {
      const act = (await r.getAttribute("data-action"))!;
      const j = v3annot.find((x) => x === v3annot[annot.indexOf(a)])!.predict!.candidates!.findIndex((c) => c.action === act);
      if (j < 0) continue;
      const mk = mock(a, j);
      const g = r.locator("[data-part=rank-gain]");
      await expect(g).toHaveText(mk.rank_gain! === 0 ? "±0.00" : `${mk.rank_gain! > 0 ? "+" : "−"}${Math.abs(mk.rank_gain!).toFixed(2)}`);
      await expect(r.locator("[data-part=margin] .mg-opp").first()).toContainText(pts(mk.margin_by![0]!));
      // 1 行：放銃・点差・着順が同じ高さに並ぶ（折り返さない）
      const boxes = await r.locator(".drow3-deal, .drow3-margin, .drow3-gain").evaluateAll((es) => es.map((e) => e.getBoundingClientRect()).map((b) => [b.top, b.height]));
      const tops = boxes.map((b) => b[0]!);
      expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(4);
      expect(Math.max(...boxes.map((b) => b[1]!))).toBeLessThan(24);
      // カードの中に収まる
      const fits = await r.evaluate(
        (e) =>
          e.getBoundingClientRect().right <= e.closest(".dcard")!.getBoundingClientRect().right + 0.5 &&
          e.scrollWidth <= e.clientWidth + 1 &&
          [...e.children].every((c) => {
            // セルの中身がセルの左右にはみ出さない（右そろえの中身は左にはみ出すので、中の要素の左端も見る）
            const cb = c.getBoundingClientRect();
            return c.scrollWidth <= c.clientWidth + 1 && cb.right <= e.getBoundingClientRect().right + 0.5 && [...c.querySelectorAll("*")].every((d) => d.getBoundingClientRect().left >= cb.left - 0.5);
          }),
      );
      expect(fits).toBe(true);
    }
  }
  expect(errors).toEqual([]);
});

test("annotations without the new fields keep the previous look", async ({ page }) => {
  const errors = await open(page, PLAIN);
  await hold(page);
  await expect(page.locator(".dcard3, [data-part=viewer], [data-part=outlook-strip]")).toHaveCount(0);
  await expect(page.locator("[data-part=outlook-delta]").first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("screenshots of the two layouts (1920×1080 and 2560×1440)", async ({ page }, info) => {
  test.skip(info.project.name !== "stream", "写しは 1 つの project で撮る（比べない）");
  for (const layout of ["seat", "strip"] as const) {
    for (const [w, h] of [[1920, 1080], [2560, 1440]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await open(page, V3, `&outlook=${layout}`);
      await hold(page);
      await page.screenshot({ path: info.outputPath(`outlook3-${layout}-${w}.png`) });
      await page.locator("#seatband").screenshot({ path: info.outputPath(`outlook3-band-${layout}-${w}.png`) });
    }
  }
});
