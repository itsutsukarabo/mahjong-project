// 配信画面：--gen を付けなくても、既定の牌譜を作るサーバー（127.0.0.1:8790）に頼むこと（STREAM_UI §1・§2.3。2026-12-06 オーナーの決定）。
// 本物の 8790 番（学習のセッションのサーバー）には触らないように、テストでは既定の先を環境変数 MJ_STREAM_DEFAULT_GEN で
// 試験用のサーバーに替える（--gen は渡さない）。試験用のサーバーが止まっている（ポートが閉じている）間は保存した牌譜の
// 新しい更新の局を流し、コンソールの 1 行に「つながらない」が出ること、動き出したら今打った局に戻り、また止まったら予備に戻ることを確かめる。
// --gen none は fallback.spec.ts、--gen <URL> は live.spec.ts
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { type Server, createServer } from "node:http";
import { type AddressInfo, createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Page, expect, test } from "@playwright/test";
import { testPort } from "./ports";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const fixtures = join(app, "..", "replay", "public", "fixtures");
const LOG = readFileSync(join(fixtures, "rl-u157.mjlog.jsonl"), "utf8");
const ANNOT = readFileSync(join(fixtures, "rl-u157.annot.jsonl"), "utf8");
const T0 = 1795860000;

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";
let gen: Server | null = null;
let genPort = 0;
let genSeed = 5000;
const out: string[] = [];

/** 空いているポートを 1 つ（閉じたままにしておき、後でそこに試験用のサーバーを立てる） */
async function freePort(): Promise<number> {
  const s = netServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const p = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return p;
}

/** 試験用の牌譜を作るサーバーを動かす（STREAM_GEN.md §4 の形） */
async function startGen(): Promise<void> {
  const rows = (t: string) =>
    t
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  gen = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url === "/api/status") return res.end(JSON.stringify({ model: "s2c@u419", model_update: 419, stage: "2c", stage_label: "②-c", ready: 2, generated: 1, last_generated_at: null, last_error: null }));
    const seed = genSeed++;
    res.end(
      JSON.stringify({
        game_id: `mjpy-9090-${seed}`,
        counter: seed,
        wall_seed: `0x${seed.toString(16).padStart(16, "0")}`,
        selection: "greedy",
        model: "s2c@u419",
        players: ["s2c@u419", "s2c@u419", "s2c@u419"],
        stage: "2c",
        stage_label: "②-c",
        created_at: "2026-12-06T00:53:21+00:00",
        mjlog: rows(LOG),
        annot: rows(ANNOT),
      }),
    );
  });
  await new Promise<void>((r) => gen!.listen(genPort, "127.0.0.1", r));
}

async function stopGen(): Promise<void> {
  const g = gen;
  gen = null;
  if (!g) return;
  g.closeAllConnections();
  await new Promise<void>((r) => g.close(() => r()));
}

test.beforeAll(async ({}, info) => {
  genPort = await freePort();
  dist = join(app, `dist-test-defaultgen-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-defaultgen-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s2c" }));
  const row = (u: number) => JSON.stringify({ update: u, time: T0 + u * 40, elapsed: u * 40, stage: "2c", totals: { kyokus: u * 1700 }, play: { latest: { hora_rate: 0.27, deal_in_rate: 0.13, riichi_rate: 0.36, call_rate: 0.3, avg_hora_points: 8400 } } });
  writeFileSync(join(run, "stats.jsonl"), `${Array.from({ length: 40 }, (_, i) => row(i + 1)).join("\n")}\n`);
  for (const u of [10, 20, 30, 40]) {
    for (const g of [0, 1]) {
      const d = join(run, "samples", `u${String(u).padStart(7, "0")}`);
      mkdirSync(d, { recursive: true });
      const name = `mjpy-777-1${String(u * 10 + g).padStart(8, "0")}.fresh.greedy`;
      writeFileSync(join(d, `${name}.mjlog.jsonl`), LOG);
      writeFileSync(join(d, `${name}.annot.jsonl`), ANNOT);
    }
  }
  const port = testPort(6090, info.workerIndex);
  base = `http://127.0.0.1:${port}`;
  // --gen は渡さない（既定でつなぐ）。既定の先だけを試験用のポートに替える
  server = spawn(process.execPath, [join(app, "server", "main.ts"), "--run", run, "--port", String(port), "--poll", "150", "--dist", dist, "--gen-timeout", "1500"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, MJ_STREAM_DEFAULT_GEN: `http://127.0.0.1:${genPort}` },
  });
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

test.afterAll(async () => {
  server?.kill();
  await stopGen();
  if (run) rmSync(run, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

const cur = (page: Page) => page.evaluate(() => window.__stream.current());

/** 次の局に進め続けて、条件に合う局になるのを待つ */
async function playUntil(page: Page, want: RegExp, timeout = 30_000): Promise<string> {
  await expect
    .poll(
      async () => {
        const c = (await cur(page)) ?? "";
        if (want.test(c)) return c;
        await page.evaluate(() => window.__stream.finish());
        await page.waitForTimeout(300);
        return (await cur(page)) ?? "";
      },
      { timeout, intervals: [1200] },
    )
    .toMatch(want);
  return (await cur(page))!;
}

test("without --gen it asks the default generator: saved newest games while it is down, live games once it runs, and back", async ({ page }) => {
  test.setTimeout(180_000);
  // 起動のときに既定の先を知らせ、--gen none の注意は出さない
  expect(out.some((l) => l.startsWith(`gen: http://127.0.0.1:${genPort} (default`))).toBe(true);
  expect(out.some((l) => l.includes("注意：--gen none"))).toBe(false);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${base}/?anim=0&bgm=0&speed=40&hold=100&genretry=1000`);
  // 1) 止まっている：保存した牌譜の一番新しい更新から。画面は止まらない。コンソールの理由は「つながらない」
  await expect.poll(() => cur(page), { timeout: 15_000 }).toMatch(/^u0000040\//);
  const saved = [(await cur(page))!];
  for (let i = 0; i < 3; i++) {
    const before = await cur(page);
    await page.evaluate(() => window.__stream.finish());
    await expect.poll(() => cur(page), { timeout: 15_000 }).not.toBe(before);
    saved.push((await cur(page))!);
  }
  // 同じ局を続けない（新しい更新の中だけから選ぶことは fallback.spec.ts で確かめる）
  for (let i = 1; i < saved.length; i++) expect(saved[i]).not.toBe(saved[i - 1]);
  await expect.poll(() => out.some((l) => l.includes("from=samples (generator unreachable) model="))).toBe(true);
  await expect(page.locator("#liveBadge")).toHaveAttribute("data-kind", "saved");
  // 2) 動き出した：自動で今打った局に戻る。コンソールは from=gen とモデル名・更新の番号
  await startGen();
  await playUntil(page, /^live-/);
  await expect(page.locator("#liveBadge")).toHaveAttribute("data-kind", "live");
  await expect.poll(() => out.some((l) => l.includes("from=gen (latest model, just played) model=s2c@u419 update=419 game=mjpy-9090-"))).toBe(true);
  // 3) また止まった：予備の牌譜に戻る
  await stopGen();
  await playUntil(page, /^u0000/);
  expect(errors).toEqual([]);
});
