// 配信画面：--gen none で、保存した牌譜の新しい更新の局だけを流し、古い更新へ戻っていかないこと（STREAM_UI §2.3。
// 2026-12-06 のオーナーの報告「更新 400 → 260 → 250 → 240」の直し）。配信のサーバーのコンソールに 1 局ごとに
// 「どこから取ったか・モデル名・更新の番号」の 1 行が出ること、--gen の付け忘れを起動のときに知らせること。
// あわせて、配信画面でもツモった牌でした暗槓の表の 1 枚がツモった牌になり、その牌の色だけが変わること（REPLAY_UI §5.4）
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "@playwright/test";
import { testPort } from "./ports";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const fixtures = join(app, "..", "replay", "public", "fixtures");
const T0 = 1795860000;

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";
const out: string[] = [];

/** samples/u<更新>/<名前>.greedy.mjlog.jsonl（席の名前を s2c@u<更新> に） */
function putSample(update: number, name: string, fixture = "rl-u157"): void {
  const d = join(run, "samples", `u${String(update).padStart(7, "0")}`);
  mkdirSync(d, { recursive: true });
  let log = readFileSync(join(fixtures, `${fixture}.mjlog.jsonl`), "utf8");
  for (let i = 0; i < 3; i++) log = log.replace(new RegExp(`\\{"seat":${i},"name":"[^"]*"\\}`), `{"seat":${i},"name":"s2c@u${update}"}`);
  writeFileSync(join(d, `${name}.greedy.mjlog.jsonl`), log);
  writeFileSync(join(d, `${name}.greedy.annot.jsonl`), fixture === "rl-u157" ? readFileSync(join(fixtures, "rl-u157.annot.jsonl"), "utf8") : " "); // 空のファイルは書きかけとして扱われる
}

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-fallback-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-fallback-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s2c" }));
  const row = (u: number) => JSON.stringify({ update: u, time: T0 + u * 40, elapsed: u * 40, stage: "2c", totals: { kyokus: u * 1700 }, play: { latest: { hora_rate: 0.27, deal_in_rate: 0.13, riichi_rate: 0.36, call_rate: 0.3, avg_hora_points: 8400 } } });
  writeFileSync(join(run, "stats.jsonl"), `${Array.from({ length: 120 }, (_, i) => row(i + 1)).join("\n")}\n`);
  // 更新 10〜120 に 2 局ずつ（新しい牌山）。更新 5 に固定の牌山の暗槓の局（予備の牌譜には選ばれない。手で選んで見る）
  for (let u = 10; u <= 120; u += 10) for (const g of [0, 1]) putSample(u, `mjpy-777-1${String(u * 10 + g).padStart(8, "0")}.fresh`);
  putSample(5, "mjpy-777-5.fixed", "rl-ankan-normal5");
  // 6000 番は Chrome が通さない（ERR_UNSAFE_PORT）ので、5990 番台から移した
  const port = testPort(6290, info.workerIndex);
  base = `http://127.0.0.1:${port}`;
  // --gen none（保存した牌譜だけ。既定でつなぐ場合は defaultgen.spec.ts）
  server = spawn(process.execPath, [join(app, "server", "main.ts"), "--gen", "none", "--run", run, "--port", String(port), "--poll", "150", "--dist", dist], { stdio: ["ignore", "pipe", "pipe"] });
  const keep = (d: Buffer) => out.push(...String(d).split(/\r?\n/).filter((l) => l.trim()));
  server.stdout!.on("data", keep);
  server.stderr!.on("data", keep);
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
  await page.goto(`${base}/?bgm=0&speed=100000${query.includes("anim=") ? "" : "&anim=0"}${query}`);
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).not.toBeNull();
  return errors;
}

const cur = (page: Page) => page.evaluate(() => window.__stream.current());

test("--gen none: plays only the newest updates' saved games and never walks back; one console line per game", async ({ page }) => {
  test.setTimeout(180_000);
  // 起動のときに --gen none（今打った局を流さない）ことを知らせる
  expect(out.some((l) => l.includes("--gen none") && l.includes("--gen http://127.0.0.1:8790"))).toBe(true);
  const errors = await open(page);
  const seen: string[] = [(await cur(page))!];
  // 最初は一番新しい更新
  expect(seen[0]).toMatch(/^u0000120\//);
  for (let i = 0; i < 20; i++) {
    const before = await cur(page);
    await page.evaluate(() => window.__stream.finish());
    await expect.poll(() => cur(page), { timeout: 15_000 }).not.toBe(before);
    seen.push((await cur(page))!);
  }
  const updates = seen.map((id) => Number(/^u(\d+)\//.exec(id)![1]));
  // 新しい 4 更新（8 局）の中だけで回す。古い更新（80 以下）・固定の牌山の局には戻らない
  expect(Math.min(...updates)).toBe(90);
  expect(new Set(seen).size).toBe(8);
  for (let i = 1; i < seen.length; i++) expect(seen[i]).not.toBe(seen[i - 1]);
  // コンソールに 1 局ごとに 1 行：どこから（保存した牌譜・--gen none）・モデル名・更新の番号
  const p = await page.evaluate(() => window.__stream.playing());
  expect(p).toMatchObject({ source: "samples", reason: "no-gen", update: updates.at(-1), model: `s2c@u${updates.at(-1)}` });
  await expect
    .poll(() => out.filter((l) => l.startsWith("play ")).length, { timeout: 5000 })
    .toBeGreaterThanOrEqual(seen.length);
  const lines = out.filter((l) => l.startsWith("play "));
  expect(lines.at(-1)).toMatch(new RegExp(`^play \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\d from=samples \\(--gen none\\) model=s2c@u${updates.at(-1)} update=${updates.at(-1)} game=u0+${updates.at(-1)}/`));
  // パス・ユーザー名は出さない
  expect(lines.join("\n")).not.toContain(run);
  expect(errors).toEqual([]);
});

test("ankan with the drawn normal five and a red five in hand: the drawn tile is the left face-up one and only it darkens (REPLAY_UI 5.4)", async ({ page }) => {
  const errors = await open(page, "&anim=1");
  await page.evaluate(() => window.__stream.pick("u0000005/mjpy-777-5.fixed.greedy"));
  await expect.poll(() => cur(page)).toBe("u0000005/mjpy-777-5.fixed.greedy");
  await page.evaluate(() => window.__stream.stepTo(42));
  const shape = await page.locator('[data-key="m:1:1"]').evaluate((m) =>
    [...m.querySelectorAll<HTMLElement>(".tile")].map((t) => (t.dataset.meldTile === "down" ? `#${t.dataset.hidden}` : `${t.dataset.tile}${t.dataset.drawnTile ? "*" : ""}`)).join(" "),
  );
  expect(shape).toBe("#5s 5s* 5sr #5s");
  const flashed = page.locator("[data-flash]");
  await expect(flashed).toHaveCount(1);
  expect(await flashed.evaluate((e) => [e.dataset.meldTile, e.dataset.tile, e.dataset.drawnTile])).toEqual(["up", "5s", "1"]);
  expect(await page.locator('[data-key="m:1:1"] [data-meld-tile="down"]').evaluateAll((ts) => ts.map((t) => t.getAnimations().length))).toEqual([0, 0]);
  // 2.2 秒で戻る（本当の時間で待つ）
  await expect(flashed).toHaveCount(0, { timeout: 5000 });
  expect(errors).toEqual([]);
});
