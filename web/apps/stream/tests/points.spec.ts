// フィーバーの② の判断カードの点の見込み（2026-12-26 オーナー、学習の 30b4cd48。STREAM_UI §3.2.3）。本物の配信の局
// （tests/logs/fever2-points：stream_fever2b の fever2@u323 の 1 局戦、2026-12-26。注釈の value_outlook に unit "points"・expected_pt・change_pt・
// vs_chosen_pt、選んだ行に確かめの value_points）で確かめる：
// ・見出しは「想定 ○点」（③ と同じく負だけ符号）、候補の表の最後の列は「想定点差」（単位なしの数、選んだ行は 0.0）
// ・指を合わせると「これからの見込み ±○点」（change_pt：見込み − この局で今までに動いた点。③ の「局の始まりとの差」ではない）。着順の予測はないので期待の着順は出さない
// ・選んだ行の value_points は出さない（table-model が読まない）。③ の行（unit なし）は pt のまま（pt.spec.ts）
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "./fixture";
import { testPort } from "./ports";
import { tipWidths } from "./tip-lines";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const T0 = 1798240000;
const NL = String.fromCharCode(10);
const ID = "u0000323/mjpy-9090-790843493151.greedy";

interface Cand {
  action: string;
  value_outlook?: { unit?: string; expected_pt?: number; change_pt?: number | null; vs_chosen_pt?: number; value_points?: number };
}
interface Row {
  kyoku_idx: number;
  event_idx: number;
  seat: number;
  decision: string;
  policy?: [string, number][];
  predict?: { candidates?: Cand[]; value_outlook?: Cand["value_outlook"] };
}
const rows: Row[] = readFileSync(join(here, "logs", "fever2-points.annot.jsonl"), "utf8").trim().split(NL).map((l) => JSON.parse(l) as Row);

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-points-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-points-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "fever2", env: { rules: "fever-sanma" } }));
  writeFileSync(join(run, "stats.jsonl"), JSON.stringify({ update: 323, time: T0, elapsed: 100, stage: "f2", totals: { kyokus: 1000 }, play: { latest: { hora_rate: 0.27 } } }) + NL);
  const [u, name] = ID.split("/") as [string, string];
  mkdirSync(join(run, "samples", u), { recursive: true });
  copyFileSync(join(here, "logs", "fever2-points.mjlog.jsonl"), join(run, "samples", u, `${name}.mjlog.jsonl`));
  copyFileSync(join(here, "logs", "fever2-points.annot.jsonl"), join(run, "samples", u, `${name}.annot.jsonl`));
  // 7270 番台（ほかのテストの番号・配信の 5180・8790〜8793・対戦の 4190〜4193 を避ける）
  const port = testPort(7270, info.workerIndex);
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

async function open(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${base}/?bgm=0&speed=100000&hold=100000&anim=0`);
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).not.toBeNull();
  await page.evaluate((id) => window.__stream.pick(id), ID);
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(ID);
  return errors;
}

const pointsText = (v: number) => (Math.abs(v) < 0.05 ? "0.0点" : `${v > 0 ? "" : "−"}${Math.abs(v).toFixed(1)}点`);
const signed = (v: number) => (Math.abs(v) < 0.05 ? "±0.0点" : `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}点`);
const vsText = (v: number) => (Math.abs(v) < 0.05 ? "0.0" : `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}`);

test("fever stage 2 cards show the points outlook: the head in 点, the last column 想定点差, the hover これからの見込み, no expected rank and no value_points", async ({ page }) => {
  const errors = await open(page);
  // 局の後ろの方で、3 席とも候補のある判断がそろい、一番新しい判断に候補が 2 つ以上ある時点を、いくつか止めて見る
  const moments = rows.filter((a) => (a.policy?.length ?? 0) >= 2 && new Set(rows.filter((b) => b.event_idx <= a.event_idx).map((b) => b.seat)).size === 3);
  expect(moments.length).toBeGreaterThan(5);
  let checked = 0;
  let hovers = 0;
  for (const m of [moments[0]!, moments[Math.floor(moments.length / 2)]!, moments[moments.length - 1]!]) {
    await page.evaluate(([e, k]) => window.__stream.hold(e!, k), [m.event_idx, m.kyoku_idx]);
    await expect(page.locator(`.dcard[data-seat="${m.seat}"]`)).toHaveAttribute("data-event", String(m.event_idx));
    for (const card of await page.locator("[data-part=decision-card]").all()) {
      const seat = Number(await card.getAttribute("data-seat"));
      const a = [...rows].reverse().find((r) => r.seat === seat && r.event_idx <= m.event_idx)!;
      const chosen = a.predict!.candidates!.find((c) => c.action === a.decision)!;
      expect(chosen.value_outlook?.unit).toBe("points");
      await expect(card.locator(".dcard-head [data-part=expected-pt]")).toHaveText(`想定 ${pointsText(chosen.value_outlook!.expected_pt!)}`);
      await expect(card.locator(".drow3-cols span").last()).toHaveText("想定点差");
      // 選んだ行の確かめの欄（value_points）は出さない
      const vp = a.predict!.value_outlook?.value_points;
      expect(typeof vp).toBe("number");
      // 「○点」と出るのは見出しの想定だけ（候補の列は単位なしの数）なので、value_points の値の「○点」はカードのどこにもない
      if (Math.abs(vp! - chosen.value_outlook!.expected_pt!) >= 0.05) await expect(card).not.toContainText(pointsText(vp!));
      for (const r of await card.locator(".drow3:not(.drow3-cols)").filter({ visible: true }).all()) {
        const act = (await r.getAttribute("data-action"))!;
        const vo = a.predict!.candidates!.find((x) => x.action === act)?.value_outlook;
        const el = r.locator(".drow3-rank");
        const title = (await el.getAttribute("title")) ?? "";
        // 着順の予測はない：期待の着順・局の始まりとの差・pt は出さない
        expect(title).not.toContain("期待の着順");
        expect(title).not.toContain("局の始まり");
        expect(title).not.toContain("pt");
        if (typeof vo?.vs_chosen_pt !== "number") continue;
        await expect(r.locator("[data-part=vs-chosen-pt]")).toHaveText(act === a.decision ? "0.0" : vsText(vo.vs_chosen_pt));
        if (typeof vo.change_pt === "number") {
          expect(title).toContain(`これからの見込み ${signed(vo.change_pt)}`);
          hovers++;
        }
        checked++;
      }
    }
  }
  expect(checked).toBeGreaterThanOrEqual(9);
  expect(hovers).toBeGreaterThanOrEqual(9);
  // 読みの表に着順の確率は出ない（予測がない）。ページのどこにも pt の見出し・想定pt差は出ない
  await expect(page.locator("[data-part=rank-prob]")).toHaveCount(0);
  await expect(page.locator(".drow3-cols", { hasText: "想定pt差" })).toHaveCount(0);
  // 着順の予測（rank）が 1 つもない牌譜なので、読みの表に 1位〜3位の列の見出しも出ない（2026-12-26 オーナー）。聴牌・和了の列は出る
  expect(rows.some((r) => r.predict?.candidates?.some((c) => "rank" in c))).toBe(false);
  for (const card of await page.locator("[data-part=decision-card]").all()) {
    await expect(card.locator(".vw-head .vw-r")).toHaveCount(0);
    await expect(card.locator(".vw-head .vw-t")).toHaveText("聴牌");
    await expect(card.locator(".vw-head .vw-w")).toHaveText("和了");
    expect(await card.locator("[data-part=seat-outlook]").evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(" ").length)).toBe(3);
  }
  expect(errors).toEqual([]);
});

test("the tip line says 想定点差 (not 想定pt差) on a points log, and every tip still fits on one line", async ({ page }) => {
  const errors = await open(page);
  const res = await tipWidths(page);
  expect(res.texts).toContain("想定点差：その手を選んだ時の、この局の点の見込みと、選んだ手との差（点）");
  expect(res.texts.filter((t) => t.startsWith("想定pt差"))).toEqual([]);
  expect(res.texts.length).toBe(22);
  expect(res.over, JSON.stringify(res)).toEqual([]);
  expect(errors).toEqual([]);
});
