// 予備の牌譜を流している間に、牌譜を作るサーバーの今打った局が届いたら、半荘の終わりまで待たずに、今の局の終わり（結果の窓を出した後）で
// 今打った局に切り替える。予備の半荘は途中で切れてよい（オーナー 2026-12-19、STREAM_UI §2.3）。
// 前は、予備の半荘（数分）が終わるまでページの中で待っていて、その間にページを閉じると、受け取った局は流れずになくなっていた（STREAM_UI §3.15）。
// 予備の牌譜は 8 局の半荘（牌譜再生の試験用の rl-s3-hanchan）。今打った局は 1 局の牌譜（rl-u157）
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { type Server, createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./fixture";
import { testPort } from "./ports";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const fixtures = join(app, "..", "replay", "public", "fixtures");
const NL = String.fromCharCode(10);
const read = (f: string) => readFileSync(join(fixtures, f), "utf8");
const HANCHAN = read("rl-s3-hanchan.mjlog.jsonl");
const LIVE = read("rl-u157.mjlog.jsonl");
const LIVE_ANNOT = read("rl-u157.annot.jsonl");
const rows = (t: string) => t.trim().split(NL).map((l) => JSON.parse(l) as Record<string, unknown>);
const SAVED = "u0000020/mjpy-777-1100000040.fresh.greedy";

let genUp = false;
let genSeed = 5000;
let gen: Server | null = null;
let root = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  gen = createServer((req, res) => {
    if (!genUp) {
      req.socket.destroy();
      return;
    }
    if (req.url === "/api/status") return res.end(JSON.stringify({ model: "n1@u75", model_update: 75, stage: "1a", stage_label: "新①", ready: 1, generated: 1, last_generated_at: null, last_error: null }));
    const seed = genSeed++;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ game_id: `mjpy-9090-${seed}`, counter: seed, wall_seed: `0x${seed.toString(16).padStart(16, "0")}`, selection: "greedy", model: "n1@u75", players: ["n1@u75", "n1@u75", "n1@u75"], stage: "1a", stage_label: "新①", created_at: "2026-12-19T06:00:00+00:00", mjlog: rows(LIVE), annot: rows(LIVE_ANNOT) }));
  });
  await new Promise<void>((r) => gen!.listen(0, "127.0.0.1", r));
  const genPort = (gen.address() as { port: number }).port;
  dist = join(app, `dist-test-lsw-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  root = mkdtempSync(join(tmpdir(), "mj-stream-lsw-"));
  writeFileSync(join(root, "config.json"), JSON.stringify({ name: "n1" }));
  writeFileSync(join(root, "stats.jsonl"), `${JSON.stringify({ update: 20, time: 1795860000, elapsed: 600, stage: "1a", totals: { kyokus: 1000 }, play: { latest: { hora_rate: 0.2 } } })}${NL}`);
  // 予備の牌譜：8 局の半荘（新しい牌山）。配信は注釈のある牌譜だけを流すので、最初の打牌に 1 行付ける
  const d = join(root, "samples", "u0000020");
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "mjpy-777-1100000040.fresh.greedy.mjlog.jsonl"), HANCHAN);
  const cut = rows(HANCHAN).find((e) => e.type === "dahai")!;
  const act = `dahai:${cut.pai as string}`;
  writeFileSync(join(d, "mjpy-777-1100000040.fresh.greedy.annot.jsonl"), JSON.stringify({ game_id: cut.game_id, kyoku_idx: cut.kyoku_idx, event_idx: (cut.event_idx as number) - 1, seat: cut.actor, decision: act, choices: [act], policy: [[act, 1]], model: "n1@u20" }) + NL);
  const port = testPort(6690, info.workerIndex);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [join(app, "server", "main.ts"), "--run", root, "--port", String(port), "--poll", "150", "--dist", dist, "--gen", `http://127.0.0.1:${genPort}`, "--gen-timeout", "1500"], { stdio: ["ignore", "pipe", "pipe"] });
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

test.afterAll(async () => {
  server?.kill();
  await new Promise<void>((r) => (gen ? gen.close(() => r()) : r()));
  if (root) rmSync(root, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

test("a live game that arrives while a saved hanchan plays takes over at the end of that kyoku, after its result window", async ({ page }) => {
  test.setTimeout(120_000);
  genUp = false;
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  // 25 ms ごとに、今の局・何局目・結果の窓が出ているかを控える
  await page.addInitScript(() => {
    const seen: { id: string | null; kyoku: number | null; result: boolean }[] = [];
    (window as unknown as { __seen: typeof seen }).__seen = seen;
    window.setInterval(() => {
      const s = window.__stream;
      if (!s) return;
      seen.push({ id: s.current(), kyoku: s.position()?.kyoku ?? null, result: !!document.querySelector("[data-part=result]") });
    }, 25);
  });
  await page.goto(`${base}/?anim=0&bgm=0&se=0&speed=60&hold=800&genretry=1000`);
  // 牌譜を作るサーバーにつながらない間は、予備の半荘
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 15_000 }).toBe(SAVED);
  expect(await page.evaluate(() => window.__stream.kyokus())).toBe(8);
  // つながった：受け取った局は、予備の半荘の今の局が終わったところで流れる（半荘の終わりまで待たない）
  genUp = true;
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).toMatch(/^live-/);
  const sw = await page.evaluate(() => window.__stream.liveSwitches());
  expect(sw).toHaveLength(1);
  expect(sw[0]!.from).toBe(SAVED);
  expect(sw[0]!.kyokus).toBe(8);
  expect(sw[0]!.kyoku).toBeLessThan(7);
  const k = sw[0]!.kyoku;
  const seen = await page.evaluate(() => (window as unknown as { __seen: { id: string | null; kyoku: number | null; result: boolean }[] }).__seen);
  const saved = seen.filter((x) => x.id === SAVED);
  // 切り替えた局の結果の窓は出した（窓を出さずに切っていない）。その次の局には進んでいない
  expect(saved.some((x) => x.kyoku === k && x.result)).toBe(true);
  expect(saved.some((x) => x.kyoku !== null && x.kyoku > k)).toBe(false);
  // 今打った局は始めの局から。画面の隅も「最新のモデルで今打った局」
  expect(seen.find((x) => x.id?.startsWith("live-"))?.kyoku).toBe(0);
  await expect(page.locator("#liveBadge")).toHaveAttribute("data-kind", "live");
  expect(errors).toEqual([]);
});
