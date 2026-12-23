// 配信画面で半荘（東南戦）の牌譜を流す（③ の準備。STREAM_UI §2.3・§3.2）。
// 対戦モードのエンジンで作った RuleBot 同士の半荘（game-hanchan：種 0x1f、9 局。西入・連荘・荒牌流局がある。注釈は判断ごとの選んだ行動と選択肢）と、
// 1 局戦の牌譜（rl-u157）を保存した牌譜に混ぜ、--gen none で流す。
// 1. 早回しで半荘を最初から最後まで流す：局ごとに結果の窓（点数の移動）、最後に順位・精算の窓、そのあと次の牌譜（1 局戦）へ切り替わる
// 2. 局の間の窓の点数・次の局の始まりの点数が牌譜の値のとおり。最後の順位・点数・精算が game_end のとおり
// 3. 判断カードが局をまたいで前の局のものを出さない（局の始まりは「まだ判断なし」、判断の時点ではその局のその判断）
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "./fixture";
import { testPort } from "./ports";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const fixtures = join(app, "..", "replay", "public", "fixtures");
const T0 = 1795860000;
const HANCHAN = "u0000020/mjpy-777-1000000020.fresh.greedy";
const SINGLE = "u0000010/mjpy-777-1000000010.fresh.greedy";

type Line = Record<string, unknown> & { type: string; kyoku_idx: number; event_idx: number };
const log = readFileSync(join(fixtures, "game-hanchan.mjlog.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Line);
const kyokuStarts = log.filter((l) => l.type === "kyoku_start") as (Line & { bakaze: string; kyoku: number; honba: number; scores: number[] })[];
const ends = log.filter((l) => l.type === "hora" || l.type === "ryukyoku") as (Line & { scores: number[] })[];
const gameEnd = log.find((l) => l.type === "game_end") as unknown as { scores: number[]; ranks: number[]; settlement: number[] };
const annot = readFileSync(join(fixtures, "game-hanchan.annot.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { kyoku_idx: number; event_idx: number; seat: number });
const WIND: Record<string, string> = { E: "東", S: "南", W: "西" };
const signed = (v: number) => (v > 0 ? `+${v.toLocaleString("ja-JP")}` : v.toLocaleString("ja-JP"));

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-hanchan-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-hanchan-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s3" }));
  const row = (u: number) => JSON.stringify({ update: u, time: T0 + u * 40, elapsed: u * 40, stage: "3", totals: { kyokus: u * 1700 }, play: { latest: { hora_rate: 0.27, deal_in_rate: 0.13, riichi_rate: 0.36, call_rate: 0.3, avg_hora_points: 8400 } } });
  writeFileSync(join(run, "stats.jsonl"), `${Array.from({ length: 20 }, (_, i) => row(i + 1)).join("\n")}\n`);
  for (const [id, src] of [[HANCHAN, "game-hanchan"], [SINGLE, "rl-u157"]] as const) {
    const [u, name] = id.split("/");
    mkdirSync(join(run, "samples", u!), { recursive: true });
    for (const x of ["mjlog", "annot"]) copyFileSync(join(fixtures, `${src}.${x}.jsonl`), join(run, "samples", u!, `${name}.${x}.jsonl`));
  }
  const port = testPort(6490, info.workerIndex);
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

async function open(page: Page, query: string): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto(`${base}/?bgm=0&anim=0${query}`);
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).not.toBeNull();
  return errors;
}

test("plays a whole hanchan: a result window at every kyoku end, the final standings, then the next (single-kyoku) log", async ({ page }) => {
  test.setTimeout(240_000);
  // 描くたびに見えたものを記録する（結果の窓は早回しでは短いので、コマごとに見る）
  await page.addInitScript(() => {
    const seen: { results: string[]; final: string | null; kyokus: number[]; logs: string[] } = { results: [], final: null, kyokus: [], logs: [] };
    (window as unknown as { __seen: typeof seen }).__seen = seen;
    const f = () => {
      const s = (window as unknown as { __stream?: { current(): string | null; position(): { kyoku: number } | null } }).__stream;
      const cur = s?.current() ?? null;
      if (cur && seen.logs.at(-1) !== cur) seen.logs.push(cur);
      const pos = s?.position();
      if (pos && seen.kyokus.at(-1) !== pos.kyoku && cur?.startsWith("u0000020")) seen.kyokus.push(pos.kyoku);
      const r = document.querySelector<HTMLElement>("#table .result:not(.result-final)");
      if (r && cur?.startsWith("u0000020")) {
        const key = `${pos?.kyoku}:${r.dataset.kind}`;
        if (seen.results.at(-1) !== key) seen.results.push(key);
      }
      const g = document.querySelector<HTMLElement>("#table [data-part=game-end]");
      if (g && cur?.startsWith("u0000020") && !seen.final) seen.final = g.innerText;
      requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  });
  const errors = await open(page, "&speed=12&hold=300");
  // 一番新しい更新（20）の半荘から
  expect(await page.evaluate(() => window.__stream.current())).toBe(HANCHAN);
  expect(await page.evaluate(() => window.__stream.kyokus())).toBe(kyokuStarts.length);
  // 半荘が終わって次の牌譜（1 局戦）に切り替わるまで
  // 待つのは、テストの記録（__seen.logs）に 1 局戦の牌譜が入ること。前は __stream.current() が 1 局戦に変わるのを待ち、すぐに記録を読んでいた。
  // 記録はコマごと（requestAnimationFrame）に current() を書き足すので、current() が変われば記録も済んでいると考えていたが、
  // 切り替わってから次のコマが来るまでの間に読むと、まだ入っていない（CI 50700340770、12/21 09:21 JST：記録は半荘の牌譜だけだった）。
  // 上限は前と同じ 200 秒・0.5 秒ごと。並び（半荘の次が 1 局戦）は下の確かめで見る
  await expect
    .poll(() => page.evaluate((single) => (window as unknown as { __seen: { logs: string[] } }).__seen.logs.includes(single), SINGLE), { timeout: 200_000, intervals: [500] })
    .toBe(true);
  const seen = await page.evaluate(() => (window as unknown as { __seen: { results: string[]; final: string | null; kyokus: number[]; logs: string[] } }).__seen);
  // 局は 0 から順に全部
  expect(seen.kyokus).toEqual(kyokuStarts.map((_, i) => i));
  // 局ごとに結果の窓（和了・流局の種類は牌譜のとおり）
  expect(seen.results).toEqual(kyokuStarts.map((ks) => `${ks.kyoku_idx}:${ends.find((e) => e.kyoku_idx === ks.kyoku_idx)!.type}`));
  // 最後に順位・精算の窓
  expect(seen.final).not.toBeNull();
  expect(seen.final).toContain("対局終了");
  for (let s = 0; s < 3; s++) expect(seen.final!).toContain(signed(gameEnd.settlement[s]!));
  // 名前は席の札と同じ見せる名前（牌譜の rulebot・s3@u100 のままにしない）
  expect(seen.final).toContain("AI（u100）");
  expect(seen.final).toContain("ボット");
  expect(seen.final).not.toContain("rulebot");
  // 1 局戦の牌譜も流れる（予備の牌譜に半荘と 1 局戦が混ざっていても）
  expect(seen.logs.slice(0, 2)).toEqual([HANCHAN, SINGLE]);
  await expect.poll(() => page.evaluate(() => window.__stream.kyokus())).toBe(1);
  expect(errors).toEqual([]);
});

test("between kyoku: the result window's scores, the next kyoku's name and scores, and the final window follow the log", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await open(page, "&speed=100000&hold=100000");
  await page.evaluate((id) => window.__stream.pick(id), HANCHAN);
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(HANCHAN);
  for (const [i, ks] of kyokuStarts.entries()) {
    // 局の始まり：局の名前と持ち点（牌譜の kyoku_start のまま）
    await page.evaluate((k) => window.__stream.hold(0, k), i);
    await expect(page.locator("#table")).toContainText(`${WIND[ks.bakaze]}${ks.kyoku}局`);
    for (const sc of ks.scores) await expect(page.locator("#table")).toContainText(sc.toLocaleString("ja-JP"));
    // 局の始まりの判断カードは、前の局のものを出さない
    await expect(page.locator("[data-part=decision-card]")).toHaveCount(0);
    // 局の終わり：結果の窓の今の点数は牌譜の hora・ryukyoku の scores のまま
    const end = ends.find((e) => e.kyoku_idx === ks.kyoku_idx)!;
    await page.evaluate(([e, k]) => window.__stream.hold(e!, k), [end.event_idx, i]);
    const result = page.locator("#table .result");
    await expect(result).toBeVisible();
    for (let s = 0; s < 3; s++) await expect(result.locator(`.delta-row[data-seat="${s}"] .delta-after`).last()).toHaveText(end.scores[s]!.toLocaleString("ja-JP"));
    // 判断カード：その局のその席の最後の判断（局をまたがない）
    const last = new Map<number, number>();
    for (const a of annot) if (a.kyoku_idx === ks.kyoku_idx && a.event_idx <= end.event_idx) last.set(a.seat, a.event_idx);
    for (const [seat, ev] of last) await expect(page.locator(`[data-part=decision-card][data-seat="${seat}"]`)).toHaveAttribute("data-event", String(ev));
  }
  expect(errors).toEqual([]);
});

test("screenshots of a hanchan on the stream (between kyoku, the final standings)", async ({ page }, info) => {
  test.skip(info.project.name !== "stream", "1920×1080 で撮る（報告用。比べない）");
  await open(page, "&speed=100000&hold=100000");
  await page.evaluate((id) => window.__stream.pick(id), HANCHAN);
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(HANCHAN);
  // 流局の局の終わり（連荘につながる）と、最後の窓
  const draw = ends.find((e) => e.type === "ryukyoku")!;
  await page.evaluate(([e, k]) => window.__stream.hold(e!, k), [draw.event_idx, kyokuStarts.findIndex((k) => k.kyoku_idx === draw.kyoku_idx)]);
  await page.screenshot({ path: info.outputPath("stream-hanchan-draw.png") });
  const hora = ends.find((e) => e.type === "hora" && e.kyoku_idx > 0)!;
  await page.evaluate(([e, k]) => window.__stream.hold(e!, k), [hora.event_idx, kyokuStarts.findIndex((k) => k.kyoku_idx === hora.kyoku_idx)]);
  await page.screenshot({ path: info.outputPath("stream-hanchan-between.png") });
  // 止めたまま最後へ（次の牌譜へは進まない）
  await page.evaluate(() => window.__stream.finish());
  await expect(page.locator("#table [data-part=game-end]")).toBeVisible();
  await page.screenshot({ path: info.outputPath("stream-hanchan-final.png") });
});
