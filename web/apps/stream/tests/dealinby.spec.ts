// 判断カードの放銃の予測の、相手ごとの内訳（STREAM_UI §3.2.1、LOG_FORMAT §6.1 の deal_in_by、D-151）。
// s2d（予測の作りを直したモデル）の注釈（rl-s2d-dealinby：runs/s2d の u1010 の自己対戦の 1 局を写したもの）を流し、
// 候補ごとに合計（deal_in）と、相手ごとの値（deal_in_by、判断した席から見た相対の席 1〜の順）が注釈の値のとおりに出ること、
// 相対の席 r の相手が絶対席 (判断した席 + r) mod 3 で、画面の矢印・風がその席の札と同じこと（三麻の空いた位置〔上〕は出てこない）を、
// 下の席を 3 通りに替えて確かめる。合計が 1% 未満の候補には内訳を出さない。どの時点でもはみ出さない。
// deal_in_by のない注釈（s2b-A）で内訳が出ないことは reads.spec.ts
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "@playwright/test";
import { testPort } from "./ports";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const fixtures = join(app, "..", "replay", "public", "fixtures");
const T0 = 1795860000;
const SAMPLE = "u0001010/mjpy-777-1100000404.fresh.greedy";

interface Cand {
  action: string;
  deal_in?: number;
  deal_in_by?: number[];
}
interface Row {
  kyoku_idx: number;
  event_idx: number;
  seat: number;
  predict?: { candidates?: Cand[] };
}
const annot: Row[] = readFileSync(join(fixtures, "rl-s2d-dealinby.annot.jsonl"), "utf8")
  .split("\n")
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l) as Row);
const log = readFileSync(join(fixtures, "rl-s2d-dealinby.mjlog.jsonl"), "utf8")
  .split("\n")
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l) as Record<string, unknown>);
const pc = (p: number) => (p >= 0.995 ? "100%" : p < 0.005 ? "<1%" : `${Math.round(p * 100)}%`);
const WIND_JA: Record<string, string> = { E: "東", S: "南", W: "西", N: "北" };
/** 画面の位置（下 0・右 1・上 2・左 3）の矢印（cards.ts の席の札と同じ） */
const ARROW: Record<number, string> = { 0: "↓", 1: "→", 2: "↑", 3: "←" };
/** 三麻の画面の位置：下の席から見て次の席が右、その次が左（上は空き。render-2d の relPos） */
const pos3 = (seat: number, view: number) => ({ 0: 0, 1: 1, 2: 3 })[((seat - view) % 3 + 3) % 3]!;
const oya = (log.find((e) => e.type === "kyoku_start") as { oya: number }).oya;
const windOf = (seat: number) => WIND_JA[["E", "S", "W"][((seat - oya) % 3 + 3) % 3]!]!;

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-dealinby-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-dealinby-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s2d" }));
  const row = (u: number) => JSON.stringify({ update: u, time: T0 + u * 40, elapsed: u * 40, stage: "2d", totals: { kyokus: u * 1700 }, play: { latest: { hora_rate: 0.27, deal_in_rate: 0.13, riichi_rate: 0.36, call_rate: 0.3, avg_hora_points: 8400 } } });
  writeFileSync(join(run, "stats.jsonl"), `${Array.from({ length: 1010 }, (_, i) => row(i + 1)).join("\n")}\n`);
  const d = join(run, "samples", "u0001010");
  mkdirSync(d, { recursive: true });
  for (const x of ["mjlog", "annot"]) copyFileSync(join(fixtures, `rl-s2d-dealinby.${x}.jsonl`), join(d, `mjpy-777-1100000404.fresh.greedy.${x}.jsonl`));
  const port = testPort(6390, info.workerIndex);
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

async function open(page: Page, query = ""): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto(`${base}/?bgm=0&speed=100000&anim=0${query}`);
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).toBe(SAMPLE);
  return errors;
}

/** カードの中身が切れる・行がはみ出す・カードが卓に重なる（reads.spec.ts と同じ見方） */
const clipped = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    const table = document.querySelector(".stage")!.getBoundingClientRect();
    for (const c of document.querySelectorAll<HTMLElement>("[data-part=decision-card]")) {
      const r = c.getBoundingClientRect();
      if (c.scrollHeight > c.clientHeight + 1) out.push(`card ${c.dataset.seat} clipped`);
      if (r.bottom > table.top + 0.5) out.push(`card ${c.dataset.seat} overlaps the table`);
      for (const row of c.querySelectorAll<HTMLElement>(".drow3, .drow-by")) {
        if (row.scrollWidth > row.clientWidth + 1) out.push(`card ${c.dataset.seat}: a row overflows`);
        const rr = row.getBoundingClientRect();
        if (rr.bottom > r.bottom + 0.5 || rr.right > r.right + 0.5) out.push(`card ${c.dataset.seat}: a row is cut`);
      }
    }
    return [...new Set(out)];
  });

test("the fixture has deal_in_by that joins into deal_in", () => {
  let n = 0;
  for (const a of annot) {
    for (const c of a.predict?.candidates ?? []) {
      if (!c.deal_in_by) continue;
      expect(c.deal_in_by.length).toBe(2);
      // 合計は 1 − Π(1 − p)（書き出す側の合わせ方。画面は計算しないので、注釈が合っていることだけ確かめる）
      expect(Math.abs(1 - c.deal_in_by.reduce((p, x) => p * (1 - x), 1) - c.deal_in!)).toBeLessThan(1e-3);
      n++;
    }
  }
  expect(n).toBeGreaterThan(100);
});

for (const view of [0, 1, 2]) {
  test(`each candidate shows the deal-in chance per opponent with the opponent's arrow and wind (bottom seat ${view})`, async ({ page }) => {
    test.setTimeout(180_000);
    const errors = await open(page, `&seat=${view}`);
    expect(await page.evaluate(() => window.__stream.seat())).toBe(view);
    const decisions = await page.evaluate(() => window.__stream.decisions());
    let shown = 0;
    for (const d of decisions) {
      await page.evaluate((e) => window.__stream.hold(e), d.event);
      expect(await clipped(page), `event ${d.event}`).toEqual([]);
      const a = annot.find((x) => x.kyoku_idx === 0 && x.event_idx === d.event && x.seat === d.seat)!;
      const card = page.locator(`[data-part=decision-card][data-seat="${d.seat}"]`);
      const rows = await card.locator(".drow-reads").evaluateAll((els) =>
        els.map((r) => {
          const cell = r.querySelector<HTMLElement>("[data-part=deal-in-by]");
          const by = cell ? [...cell.querySelectorAll<HTMLElement>(".drow-by-seat")].map((x) => ({ seat: Number(x.dataset.seat), rel: Number(x.dataset.rel), pos: Number(x.dataset.pos), text: x.textContent })) : null;
          return { action: (r as HTMLElement).dataset.action!, deal: r.querySelector("[data-part=deal-in] .drow-deal-total")?.textContent ?? null, by };
        }),
      );
      for (const r of rows) {
        const c = a.predict?.candidates?.find((x) => x.action === r.action);
        if (typeof c?.deal_in !== "number") {
          expect(r.deal, `${d.event} ${r.action}`).toBeNull();
          expect(r.by).toBeNull();
          continue;
        }
        // 合計は今までどおり
        // 「放銃」は列の見出し（2026-12-12：どのカードも同じ列の表）
        expect(r.deal).toBe(pc(c.deal_in));
        if (c.deal_in < 0.005) {
          expect(r.by, `${d.event} ${r.action}: no breakdown under 1%`).toBeNull();
          continue;
        }
        // 相手ごと：相対の席 1・2 の順に、(判断した席 + r) mod 3 の席の矢印・風と、注釈の値
        expect(r.by, `${d.event} ${r.action}`).not.toBeNull();
        expect(r.by!.map((x) => x.rel)).toEqual([1, 2]);
        for (const x of r.by!) {
          const target = (d.seat + x.rel) % 3;
          expect(x.seat).toBe(target);
          expect(x.pos).toBe(pos3(target, view));
          expect(x.pos).not.toBe(2); // 三麻の空いた位置（上）の席はない
          // カードの中は風と値を詰める（「南<1%」。2026-12-12 から矢印は省く：点差の欄と同じ。矢印は data-pos と相手の札）
          expect(x.text).toBe(`${windOf(target)}${pc(c.deal_in_by![x.rel - 1]!)}`);
          // 画面の席の札の矢印・風と同じ
          const head = await page.locator(`.seatp[data-seat="${target}"] .seatp-head`).innerText();
          expect(head.replace(/\s/g, "")).toContain(`${ARROW[x.pos]}${windOf(target)}`);
        }
        shown++;
      }
    }
    expect(shown, "breakdowns were checked").toBeGreaterThan(5);
    expect(errors).toEqual([]);
  });
}

test("screenshot dealinby", async ({ page }, info) => {
  test.skip(info.project.name !== "stream", "1920×1080 で撮る（報告用。比べない）");
  await open(page);
  const decisions = await page.evaluate(() => window.__stream.decisions());
  // 内訳が一番多く出る時点
  let best = { event: decisions[0]!.event, n: -1 };
  for (const d of decisions) {
    await page.evaluate((e) => window.__stream.hold(e), d.event);
    const n = await page.locator("[data-part=deal-in-by]").count();
    if (n > best.n) best = { event: d.event, n };
  }
  await page.evaluate((e) => window.__stream.hold(e), best.event);
  await page.screenshot({ path: info.outputPath("dealinby.png") });
});
