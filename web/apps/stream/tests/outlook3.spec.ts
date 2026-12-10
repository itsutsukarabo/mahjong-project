// ③ の点の予測の見せ方（2026-12-10・11 オーナー。STREAM_UI §3.2.1）。本物の配信の牌譜（s3@u560 の半荘、rl-s3-u560：
// 配信の牌譜を作るサーバーが作った局。注釈は画面で使う欄だけに削ったもの。gap・rank・value_outlook は LOG_FORMAT §6.1 のまま）で確かめる。
// ・席の帯の上に 1 行：誰の見立てか、各相手と何点詰まる・開くか（gap と今の持ち点の上下で言い方を決める）、全員の 1〜3 位の確率
// ・今判断している席のカードは詳しく、左右は簡易に。どのカードも候補ごとに放銃・点差・自分の期待の着順を 1 行で
// ・全員の点数の移動をそのまま並べる形（「点 +16,758」）は、どの注釈でも出さない。欄のない注釈では放銃だけ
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
const REAL = "u0000560/mjpy-9090-5268.fresh.greedy";
const OLD = "u0000100/mjpy-777-1100000060.fresh.greedy";
const WIND: Record<string, string> = { E: "東", S: "南", W: "西", N: "北" };
const ARROW: Record<number, string> = { 0: "↓", 1: "→", 2: "↑", 3: "←" };

interface Cand {
  action: string;
  deal_in?: number;
  gap?: number[];
  rank?: { probs: number[][]; expected: number[] };
  value_outlook?: { expected: number; change: number };
}
interface Row {
  kyoku_idx: number;
  event_idx: number;
  seat: number;
  decision: string;
  policy?: [string, number][];
  predict?: { candidates?: Cand[] };
}
const real: Row[] = readFileSync(join(fixtures, "rl-s3-u560.annot.jsonl"), "utf8").trim().split(NL).map((l) => JSON.parse(l) as Row);

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-outlook3-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-outlook3-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s3" }));
  writeFileSync(join(run, "stats.jsonl"), JSON.stringify({ update: 560, time: T0, elapsed: 100, stage: "3", totals: { kyokus: 1000 }, play: { latest: { hora_rate: 0.27 } } }) + NL);
  for (const [id, fx] of [[REAL, "rl-s3-u560"], [OLD, "rl-s3-hanchan"]] as const) {
    const [u, name] = id.split("/") as [string, string];
    mkdirSync(join(run, "samples", u), { recursive: true });
    for (const x of ["mjlog", "annot"]) copyFileSync(join(fixtures, `${fx}.${x}.jsonl`), join(run, "samples", u, `${name}.${x}.jsonl`));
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

async function open(page: Page, sample: string): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${base}/?bgm=0&speed=100000&hold=100000&anim=0`);
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).not.toBeNull();
  await page.evaluate((id) => window.__stream.pick(id), sample);
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(sample);
  return errors;
}

/** その局で、3 席とも候補のある判断がすでにあり、一番新しい判断に候補が 3 つ以上ある時点（局の後ろの方） */
function moment(rows: Row[], kyoku: number): { kyoku: number; event: number; last: Row } {
  for (const a of [...rows].reverse()) {
    if (a.kyoku_idx !== kyoku || !a.predict?.candidates || (a.policy?.length ?? 0) < 3) continue;
    const before = rows.filter((b) => b.kyoku_idx === kyoku && b.event_idx <= a.event_idx && b.predict?.candidates);
    if (new Set(before.map((b) => b.seat)).size === 3) return { kyoku, event: a.event_idx, last: a };
  }
  throw new Error(`no moment in kyoku ${kyoku}`);
}
const LAST_KYOKU = Math.max(...real.map((r) => r.kyoku_idx));
const num = (v: number) => Math.round(Math.abs(v)).toLocaleString("ja-JP");

async function hold(page: Page, rows: Row[], kyoku: number) {
  const m = moment(rows, kyoku);
  await page.evaluate(([e, k]) => window.__stream.hold(e!, k), [m.event, m.kyoku]);
  const view = await page.evaluate(() => window.__stream.view()!);
  const viewSeat = (await page.evaluate(() => window.__stream.seat()))!;
  const tag = (s: number) => `${ARROW[(s - viewSeat + 3) % 3 === 0 ? 0 : (s - viewSeat + 3) % 3 === 1 ? 1 : 3]}${WIND[view.seats[s]!.wind]}`;
  const score = (s: number) => view.seats[s]!.score;
  return { ...m, view, tag, score, chosen: m.last.predict!.candidates!.find((c) => c.action === m.last.decision)! };
}

/** 言い方（オーナーの 4 つと、同じ持ち点・0 の案） */
function phrase(opp: string, gap: number, me: number, them: number): string {
  if (Math.round(gap) === 0) return `${opp}との差は変わらない`;
  const n = `${num(gap)} 点`;
  const st = me > them ? "above" : me < them ? "below" : "even";
  if (gap > 0) return st === "below" ? `${opp}に ${n}詰める` : st === "above" ? `${opp}を ${n}引き離す` : `${opp}から ${n}抜け出す`;
  return st === "below" ? `${opp}に ${n}離される` : st === "above" ? `${opp}に ${n}詰められる` : `${opp}に ${n}抜け出される`;
}

for (const which of ["first kyoku", "oorasu"] as const) {
  test(`the strip (${which}): whose forecast, how many points each gap closes or opens, everyone's rank probabilities`, async ({ page }) => {
    const errors = await open(page, REAL);
    const { last, tag, score, chosen } = await hold(page, real, which === "oorasu" ? LAST_KYOKU : 0);
    const strip = page.locator("[data-part=outlook-strip]");
    await expect(strip.locator("[data-part=viewer]")).toHaveText(`${tag(last.seat).slice(1)}の見立て`);
    const opp = strip.locator("[data-part=gap] .gp-opp");
    await expect(opp).toHaveCount(2);
    for (let i = 0; i < 2; i++) {
      const t = (last.seat + i + 1) % 3;
      await expect(opp.nth(i)).toHaveText(phrase(tag(t), chosen.gap![i]!, score(last.seat), score(t)));
    }
    for (let s = 0; s < 3; s++) {
      const rel = (s - last.seat + 3) % 3;
      const el = page.locator(`.olstrip-seat[data-seat="${s}"] [data-part=rank-dist]`);
      await expect(el).toHaveText(chosen.rank!.probs[rel]!.map((p, i) => `${i + 1}位 ${p >= 0.995 ? "100%" : p < 0.005 ? "<1%" : `${Math.round(p * 100)}%`}`).join(""));
      expect(await el.getAttribute("title")).toContain(`期待の着順 ${chosen.rank!.expected[rel]!.toFixed(2)}`);
    }
    // 全員の点数の移動の形（「点 +16,758」）は出さない
    await expect(page.locator("[data-part=outlook-delta], [data-part=outlook]")).toHaveCount(0);
    await expect(page.locator(".seatp-head")).not.toContainText(["点"]);
    expect(errors).toEqual([]);
  });
}

test("cards: the deciding seat's card is full, the others simple; each candidate shows deal-in, the gap per opponent (− closes, + opens) and my expected rank on one line", async ({ page }) => {
  const errors = await open(page, REAL);
  // CI（Linux）の字は Windows より幅がある（2026-12-11 にここで落ちた）。手元でも同じ所を確かめるため、カードの字を 6% 広げて確かめる
  await page.addStyleTag({ content: ".dcard3 { letter-spacing: 0.06em; }" });
  const { last, kyoku, tag, score } = await hold(page, real, LAST_KYOKU);
  const full = page.locator(`[data-part=decision-card][data-view=full]`);
  await expect(full).toHaveCount(1);
  await expect(full).toHaveAttribute("data-seat", String(last.seat));
  await expect(page.locator(`[data-part=decision-card][data-view=simple]`)).toHaveCount(2);
  for (const card of await page.locator(".dcard3").all()) {
    const simple = (await card.getAttribute("data-view")) === "simple";
    const seat = Number(await card.getAttribute("data-seat"));
    const a = [...real].reverse().find((r) => r.seat === seat && r.predict?.candidates && r.event_idx <= last.event_idx && r.kyoku_idx === kyoku)!;
    const rows = card.locator(".drow3:not(.drow3-cols)");
    await expect(rows).toHaveCount(Math.min(simple ? 3 : 4, a.policy!.length));
    await expect(card.locator(".drow-bar")).toHaveCount(simple ? 0 : await rows.count());
    if (simple) await expect(card.locator(".drow-by, .dcard-foot, .drow-rank, .dcard-value")).toHaveCount(0);
    const inCard = await card.evaluate((c) => [...c.querySelectorAll(".drow3")].every((r) => r.getBoundingClientRect().bottom <= c.getBoundingClientRect().bottom + 0.5));
    expect(inCard).toBe(true);
    await expect(rows.filter({ visible: true })).toHaveCount(Math.min(simple ? 3 : page.viewportSize()!.height >= 1080 ? 4 : 3, a.policy!.length));
    for (const r of await rows.filter({ visible: true }).all()) {
      const act = (await r.getAttribute("data-action"))!;
      const c = a.predict!.candidates!.find((x) => x.action === act);
      if (!c) continue;
      // 自分の期待の着順（rank.expected[0]）、指を合わせると value_outlook.change
      const rk = r.locator("[data-part=rank-exp]");
      await expect(rk).toHaveText(c.rank!.expected[0]!.toFixed(2));
      expect(await rk.getAttribute("title")).toContain(Math.abs(c.value_outlook!.change).toFixed(4));
      // 点差：相手ごと、「←東 −1,200」（− 詰まる・＋ 開く）、指を合わせると言い方の文
      const g = r.locator("[data-part=gap] .gp-opp");
      for (let i = 0; i < 2; i++) {
        const t = (seat + i + 1) % 3;
        const v = c.gap![i]!;
        const closes = (score(seat) < score(t) && v > 0) || (score(seat) > score(t) && v < 0);
        await expect(g.nth(i)).toHaveText(`${tag(t).slice(1)} ${Math.round(v) === 0 ? "±0" : `${closes ? "−" : "+"}${num(v)}`}`);
        expect(await g.nth(i).getAttribute("title")).toBe(phrase(tag(t), v, score(seat), score(t)));
      }
      // 1 行で、カードの中に収まる
      // 中身のあるセルだけ（ツモ・北抜きなどの候補は放銃が空）
      const boxes = await r.locator(".drow3-deal, .drow3-gap, .drow3-rank").evaluateAll((es) => es.filter((e) => e.textContent).map((e) => e.getBoundingClientRect()).map((b) => [b.top, b.height]));
      expect(Math.max(...boxes.map((b) => b[0]!)) - Math.min(...boxes.map((b) => b[0]!))).toBeLessThan(4);
      expect(Math.max(...boxes.map((b) => b[1]!))).toBeLessThan(24);
      const fits = await r.evaluate((e) => {
        const rb = e.getBoundingClientRect();
        return rb.right <= e.closest(".dcard")!.getBoundingClientRect().right + 0.5 && [...e.children].every((c) => {
          const cb = c.getBoundingClientRect();
          return c.scrollWidth <= c.clientWidth + 1 && cb.right <= rb.right + 0.5 && [...c.querySelectorAll("*")].every((d) => d.getBoundingClientRect().left >= cb.left - 0.5);
        });
      });
      expect(fits).toBe(true);
    }
  }
  expect(errors).toEqual([]);
});

test("annotations without gap/rank show only the deal-in, never the everyone's-point-move form", async ({ page }) => {
  const errors = await open(page, OLD);
  await page.evaluate(() => window.__stream.hold(60, 0));
  await expect(page.locator("[data-part=decision-card]").first()).toBeVisible();
  await expect(page.locator(".dcard3, [data-part=viewer], [data-part=outlook-strip], [data-part=outlook-delta], [data-part=outlook]")).toHaveCount(0);
  await expect(page.locator(".seatp-head")).not.toContainText(["点"]);
  expect(errors).toEqual([]);
});

test("screenshots on the real stream log (1920×1080 and 2560×1440, first kyoku and oorasu)", async ({ page }, info) => {
  test.skip(info.project.name !== "stream", "写しは 1 つの project で撮る（比べない）");
  for (const [w, h] of [[1920, 1080], [2560, 1440]] as const) {
    for (const [tag, k] of [["k0", 0], ["oorasu", LAST_KYOKU]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await open(page, REAL);
      await hold(page, real, k);
      await page.screenshot({ path: info.outputPath(`real-${tag}-${w}.png`) });
      await page.locator("#seatband").screenshot({ path: info.outputPath(`real-band-${tag}-${w}.png`) });
    }
  }
});
