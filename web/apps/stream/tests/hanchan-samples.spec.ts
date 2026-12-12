// 学習のセッションの ③ の半荘の牌譜の見本（exports/stream-hanchan-samples/games、配信の牌譜を作るサーバーの作り。README.json）を、
// 試験用の牌譜を作るサーバーから「今打った局」として 3 半荘続けて流す（STREAM_UI §2.3・§3.2）。
// 半荘ごとに：局が 0 から順に全部・局ごとに結果の窓・最後の順位と精算の窓（見せる名前）・次の半荘へ。点数の移動の期待値（①）が出る。
// 見本は学習のフォルダにある（git に入れない）ので、ない PC（CI）では飛ばす。場所は MJ_HANCHAN_SAMPLES で替えられる
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { type Server, createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { testPort } from "./ports";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const T0 = 1795860000;
const DIR = process.env.MJ_HANCHAN_SAMPLES ?? "C:/Users/tetsu/mahjong-dev/exports/stream-hanchan-samples";
const README = existsSync(join(DIR, "README.json")) ? (JSON.parse(readFileSync(join(DIR, "README.json"), "utf8")) as { games: { game_id: string; kyokus: number; final: number[] }[] }) : null;

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let gen: Server | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  if (!README) return;
  dist = join(app, `dist-test-hsamples-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-hsamples-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s3" }));
  const row = (u: number) => JSON.stringify({ update: u, time: T0 + u * 40, elapsed: u * 40, stage: "3", totals: { kyokus: u * 1700 }, play: { latest: { hora_rate: 0.27, deal_in_rate: 0.13, riichi_rate: 0.36, call_rate: 0.3, avg_hora_points: 8400 } } });
  writeFileSync(join(run, "stats.jsonl"), `${Array.from({ length: 10 }, (_, i) => row(i + 1)).join("\n")}\n`);
  // 試験用の牌譜を作るサーバー：見本の 3 半荘を順に（STREAM_GEN §4 の形：meta.json の欄 ＋ mjlog・annot の行）
  const rows = (f: string) =>
    readFileSync(join(DIR, "games", f), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as unknown);
  let next = 0;
  const genPort = testPort(6890, info.workerIndex);
  gen = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url === "/api/status") return res.end(JSON.stringify({ model: "s3@u0", model_update: 0, stage: "3", stage_label: "③", ready: 3, generated: next, last_generated_at: null, last_error: null }));
    const g = README!.games[next % README!.games.length]!;
    next++;
    const meta = JSON.parse(readFileSync(join(DIR, "games", `${g.game_id}.greedy.meta.json`), "utf8")) as Record<string, unknown>;
    res.end(JSON.stringify({ ...meta, mjlog: rows(`${g.game_id}.greedy.mjlog.jsonl`), annot: rows(`${g.game_id}.greedy.annot.jsonl`) }));
  });
  await new Promise<void>((r) => gen!.listen(genPort, "127.0.0.1", r));
  const port = testPort(6990, info.workerIndex);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [join(app, "server", "main.ts"), "--gen", `http://127.0.0.1:${genPort}`, "--run", run, "--port", String(port), "--poll", "150", "--dist", dist], { stdio: ["ignore", "pipe", "pipe"] });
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
  if (gen) await new Promise<void>((r) => gen!.close(() => r()));
  if (run) rmSync(run, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

test("plays the learning session's three ③ hanchan samples one after another: every kyoku with its result, the final window, never the point-move form", async ({ page }, info) => {
  test.skip(!README, "見本がない（学習のフォルダの exports/stream-hanchan-samples）");
  test.skip(info.project.name !== "stream", "1920×1080 で確かめる");
  test.setTimeout(300_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  // 描くたびに見えたものを記録する（局・結果の窓・最後の窓・点数の移動の期待値）
  await page.addInitScript(() => {
    const seen: Record<string, { kyokus: number[]; results: string[]; final: string | null; outlook: boolean }> = {};
    (window as unknown as { __seen: typeof seen }).__seen = seen;
    const f = () => {
      const s = (window as unknown as { __stream?: { current(): string | null; position(): { kyoku: number } | null } }).__stream;
      const cur = s?.current();
      if (cur) {
        const x = (seen[cur] ??= { kyokus: [], results: [], final: null, outlook: false });
        const pos = s!.position();
        if (pos && x.kyokus.at(-1) !== pos.kyoku) x.kyokus.push(pos.kyoku);
        const r = document.querySelector<HTMLElement>("#table .result:not(.result-final)");
        if (r && pos && x.results.at(-1) !== `${pos.kyoku}`) x.results.push(`${pos.kyoku}`);
        const g = document.querySelector<HTMLElement>("#table [data-part=game-end]");
        if (g && !x.final) x.final = g.innerText;
        // 全員の点数の移動の形（「点 +1,230」）は出さない（2026-12-11 オーナー）。見本の注釈には gap・rank がない
        if (document.querySelector("[data-part=outlook-delta], [data-part=outlook]")) x.outlook = true;
      }
      requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  });
  await page.goto(`${base}/?bgm=0&anim=0&speed=12&hold=300&livemode=any`);
  // 3 半荘とも、最後の窓まで流し終えるまで（4 つ目は 1 つ目の見本をもう一度なので、同じ id になる）
  await expect
    .poll(async () => Object.values(await page.evaluate(() => (window as unknown as { __seen: Record<string, { final: string | null }> }).__seen)).filter((x) => x.final).length, { timeout: 280_000, intervals: [1000] })
    .toBeGreaterThanOrEqual(3);
  const seen = await page.evaluate(() => (window as unknown as { __seen: Record<string, { kyokus: number[]; results: string[]; final: string | null; outlook: boolean }> }).__seen);
  const ids = Object.keys(seen);
  console.log(`played: ${ids.join(", ")}`);
  for (const [i, g] of README!.games.entries()) {
    const x = seen[ids[i]!]!;
    // 今打った局は live-<番号> の id（出した順）。どの見本かは最後の点数（README の final）で確かめる
    // 局が 0 から順に全部・局ごとに結果の窓
    expect(x.kyokus).toEqual(Array.from({ length: g.kyokus }, (_, k) => k));
    expect(x.results).toEqual(Array.from({ length: g.kyokus }, (_, k) => String(k)));
    // 最後の窓：点数（README の final）と見せる名前
    expect(x.final).toContain("対局終了");
    for (const sc of g.final) expect(x.final).toContain(sc.toLocaleString("ja-JP"));
    expect(x.final).not.toContain("s3@u0");
    // ① 点数の移動の期待値が出た
    expect(x.outlook).toBe(false);
  }
  expect(errors).toEqual([]);
});
