// 配信画面：最新のモデルで今打った局を流す（STREAM_UI §2.3）と、放置して何時間も流すこと（作業 1）。
// 牌譜を作るサーバーの代わりに、このテストの中で試験用のサーバーを立て、正常・遅い・止まっている・エラーを返す・同じ牌山の局を返す、
// の各場合に、画面が止まらず流れ続けること、予備の牌譜に切り替わったときに固定の牌山の局（.fixed.）を流さないこと、
// つながったら自動で戻ることを確かめる。グラフは、学習の統計が何時間ぶんも書き足され、ファイルが一時的に読めなくなっても、
// 打ち方のグラフと指標のページを切り替えながら一度も空にならないことを確かめる
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { type Server, createServer } from "node:http";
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

/** 試験用の「牌譜を作るサーバー」の振る舞い */
type GenMode = "ok" | "slow" | "down" | "error" | "busy" | "dup" | "mixed";
let genMode: GenMode = "ok";
let genSeed = 1000;
let genCalls = 0;
let gen: Server | null = null;
let genPort = 0;

let root = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";
/** 配信のサーバーのコンソールの行 */
const out: string[] = [];
const T0 = 1795860000;
const statsRow = (u: number) =>
  JSON.stringify({ update: u, time: T0 + u * 10, elapsed: u * 600, stage: "1a", totals: { kyokus: u * 1000 }, play: { latest: { hora_rate: 0.2 + (u % 10) / 200, deal_in_rate: 0.18, riichi_rate: 0.5, call_rate: 0.02, avg_hora_points: 9000 } } });

function putSample(update: number, name: string): void {
  const d = join(root, "samples", `u${String(update).padStart(7, "0")}`);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, `${name}.greedy.mjlog.jsonl`), LOG);
  copyFileSync(join(fixtures, "rl-u157.annot.jsonl"), join(d, `${name}.greedy.annot.jsonl`));
}

test.beforeAll(async ({}, info) => {
  // 試験用の牌譜を作るサーバー
  gen = createServer((req, res) => {
    genCalls++;
    if (genMode === "down") {
      req.socket.destroy();
      return;
    }
    if (genMode === "busy") {
      // 作り置きがない（STREAM_GEN.md §4 の 503）
      res.writeHead(503, { "content-type": "application/json", "retry-after": "1" }).end(JSON.stringify({ status: "not_ready", retry_after: 1 }));
      return;
    }
    if (genMode === "error") {
      res.writeHead(500).end("boom");
      return;
    }
    const reply = () => {
      // STREAM_GEN.md §4 の形（牌譜・注釈は行の配列、牌山の種は 16 進の文字列、時刻は ISO）
      if (req.url === "/api/status")
        return res.end(JSON.stringify({ model: "s1a6@u230", model_update: 230, stage: "1a", stage_label: "①-a", ready: 2, generated: genSeed - 1000, last_generated_at: "2026-12-05T00:53:21+00:00", last_error: null }));
      const seed = genMode === "dup" ? 7 : genSeed++;
      const rows = (t: string) => t.trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
      // 注釈の任意の欄 predict（LOG_FORMAT §6、D-100）：モデルの席の注釈に入れる。画面はまだ使わないが、入っていても崩れないこと
      const annot = rows(ANNOT).map((a) => (a.policy ? { ...a, predict: { winner: [0.31, 0.12, 0.07, 0.5], deal_in: 0.04 } } : a));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          game_id: `mjpy-9090-${seed}`,
          counter: seed,
          wall_seed: `0x${seed.toString(16).padStart(16, "0")}`,
          // mixed：最大確率と抽選を交互に返す（学習の側の --modes greedy,sample のまま）
          selection: genMode === "mixed" && seed % 2 === 1 ? "sample" : "greedy",
          model: "s1a6@u230",
          players: ["s1a6@u230", "s1a6@u230", "s1a6@u230"],
          stage: "1a",
          stage_label: "①-a",
          created_at: "2026-12-05T00:53:21+00:00",
          served_at: "2026-12-05T00:55:02+00:00",
          mjlog: rows(LOG),
          annot,
        }),
      );
    };
    if (genMode === "slow") setTimeout(reply, 4000);
    else reply();
  });
  await new Promise<void>((r) => gen!.listen(0, "127.0.0.1", r));
  genPort = (gen.address() as { port: number }).port;

  dist = join(app, `dist-test-live-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  root = mkdtempSync(join(tmpdir(), "mj-stream-live-"));
  writeFileSync(join(root, "config.json"), JSON.stringify({ name: "s1a6" }));
  writeFileSync(join(root, "stats.jsonl"), `${Array.from({ length: 30 }, (_, i) => statsRow(i + 1)).join("\n")}\n`);
  writeFileSync(join(root, "behavior.jsonl"), `${JSON.stringify({ update: 25, time: T0 + 300, riichi: { p_riichi: 0.9 }, tenpai_max_wait: 0.5, pon: {}, defense: {} })}\n`);
  // 予備の牌譜：新しい牌山（.fresh.）と固定の牌山（.fixed.）
  putSample(10, "mjpy-777-100000000.fresh");
  putSample(10, "mjpy-777-0.fixed");
  putSample(20, "mjpy-777-100000002.fresh");
  putSample(20, "mjpy-777-0.fixed");
  putSample(20, "mjpy-777-100000003.fresh");
  const port = testPort(5690, info.workerIndex);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [join(app, "server", "main.ts"), "--run", root, "--port", String(port), "--poll", "150", "--dist", dist, "--gen", `http://127.0.0.1:${genPort}`, "--gen-timeout", "1500"], { stdio: ["ignore", "pipe", "pipe"] });
  server.stdout!.on("data", (d: Buffer) => out.push(...String(d).split(/\r?\n/).filter((l) => l.trim())));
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
  await new Promise<void>((r) => (gen ? gen.close(() => r()) : r()));
  if (root) rmSync(root, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

const cur = (page: Page) => page.evaluate(() => window.__stream.current());
const ev = (page: Page) => page.evaluate(() => window.__stream.event());

/** 今の局を終わりまで飛ばし、次の局に替わるのを待つ。替わった局の id を返す */
async function nextGame(page: Page): Promise<string> {
  const before = await cur(page);
  await page.evaluate(() => window.__stream.finish());
  await expect.poll(() => cur(page), { timeout: 15_000 }).not.toBe(before);
  return (await cur(page))!;
}

/** 流れ続けている（event_idx が進む）か */
async function expectFlowing(page: Page): Promise<void> {
  const e0 = (await ev(page)) ?? -1;
  await expect.poll(async () => (await ev(page)) ?? -1, { timeout: 8000 }).not.toBe(e0);
}

test("plays games the generator just played, asking for the next one while the current one plays", async ({ page }) => {
  genMode = "ok";
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${base}/?anim=0&speed=40&hold=100&genretry=1000`);
  await expect.poll(() => cur(page), { timeout: 15_000 }).toMatch(/^live-/);
  await expect(page.locator("#liveBadge")).toHaveAttribute("data-kind", "live");
  await expect(page.locator("#liveBadge")).toContainText("最新のモデルで今打った局");
  await expect(page.locator("#liveBadge")).toContainText("最新の AI（u230）");
  await expect(page.locator("#now")).toContainText("最新のモデルで今打った局");
  await expect(page.locator("#now")).not.toContainText("更新 -1");
  await expectFlowing(page);
  // 次の局は先に頼んである：終わったらすぐ次の今打った局に替わる。同じ牌山は続かない
  const ids: string[] = [(await cur(page))!];
  // 「次は先に頼んである」は、かかった時間でなく、今の局の間に次の局がもう作るサーバーから渡っていることで見る（混んだ PC で時間がずれても同じ）
  for (let i = 0; i < 3; i++) {
    const seedNow = Number(ids.at(-1)!.split("-").at(-1));
    expect(Number.isInteger(seedNow), ids.at(-1)).toBe(true);
    await expect.poll(() => genSeed - 1, { timeout: 15_000 }).toBeGreaterThan(seedNow);
    ids.push(await nextGame(page));
  }
  expect(ids.every((x) => x.startsWith("live-"))).toBe(true);
  expect(new Set(ids).size).toBe(ids.length);
  // 今打った局も、牌譜再生画面のリンクで開ける（配信のサーバーが直近の局を覚えている）
  const id = (await cur(page))!;
  expect((await page.request.get(`${base}/api/log?id=${id}`)).status()).toBe(200);
  // 画面に出るのはモデル名だけ（パス・ユーザー名なし）
  expect(await page.locator("body").innerText()).not.toMatch(/[A-Za-z]:\\|Users|runs\//);
  // 配信のサーバーのコンソールに 1 局ごとに 1 行：牌譜を作るサーバーの局・モデル名・更新の番号（STREAM_UI §2.3）
  expect(await page.evaluate(() => window.__stream.playing())).toMatchObject({ source: "gen", reason: null, model: "s1a6@u230", update: 230 });
  await expect.poll(() => out.filter((l) => l.includes("from=gen (latest model, just played) model=s1a6@u230 update=230")).length).toBeGreaterThanOrEqual(ids.length);
  // --gen を付けたときは、付け忘れの知らせは出ない
  expect(out.some((l) => l.includes("--gen none"))).toBe(false);
  expect(errors).toEqual([]);
});

for (const bad of ["down", "slow", "error", "busy"] as const) {
  test(`keeps playing saved fresh-wall games when the generator is ${bad}, and comes back when it recovers`, async ({ page }) => {
    genMode = bad;
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${base}/?anim=0&speed=40&hold=100&genretry=1000`);
    // 画面は止まらない：予備の牌譜（新しい牌山）を流す
    await expect.poll(() => cur(page), { timeout: 15_000 }).toMatch(/^u00000[12]0\//);
    await expectFlowing(page);
    await expect(page.locator("#liveBadge")).toHaveAttribute("data-kind", "saved");
    const ids: string[] = [(await cur(page))!];
    for (let i = 0; i < 5; i++) ids.push(await nextGame(page));
    // 固定の牌山の局は流さない。同じ局を続けて流さない。3 局をまんべんなく
    expect(ids.some((x) => x.includes(".fixed."))).toBe(false);
    for (let i = 1; i < ids.length; i++) expect(ids[i]).not.toBe(ids[i - 1]);
    expect(new Set(ids).size).toBe(3);
    // 予備の牌譜でも一番新しい更新（20）から。コンソールの 1 行に理由が出る
    expect(ids[0]).toMatch(/^u0000020\//);
    const why = { down: "generator unreachable", slow: "generator unreachable", error: "generator unreachable", busy: "generator has no game ready" }[bad];
    await expect.poll(() => out.some((l) => l.includes(`from=samples (${why}) model=`))).toBe(true);
    if (bad === "down") await expect(page.locator("#liveBadge")).toContainText("つながらない");
    if (bad === "busy") await expect(page.locator("#liveBadge")).toContainText("作り置きを待っている");
    // 直ったら自動で戻る（次の局から今打った局）
    genMode = "ok";
    await expect
      .poll(
        async () => {
          await page.evaluate(() => window.__stream.finish());
          await page.waitForTimeout(300);
          return cur(page);
        },
        { timeout: 20_000, intervals: [1500] },
      )
      .toMatch(/^live-/);
    await expectFlowing(page);
    expect(errors).toEqual([]);
  });
}

test("never plays two games with the same wall in a row even if the generator returns one", async ({ page }) => {
  genMode = "dup";
  await page.goto(`${base}/?anim=0&speed=40&hold=100&genretry=1000`);
  await expect.poll(() => cur(page), { timeout: 15_000 }).not.toBeNull();
  const seen: { id: string; live: boolean }[] = [];
  for (let i = 0; i < 5; i++) {
    const id = await nextGame(page);
    seen.push({ id, live: id.startsWith("live-") });
  }
  // 牌山の種 7 の局は、続けて流れない（同じ種の局を受け取ったら流さずに次を頼み、その間は予備の牌譜）
  for (let i = 1; i < seen.length; i++) expect(seen[i]!.live && seen[i - 1]!.live).toBe(false);
  await expectFlowing(page);
  genMode = "ok";
});

test("plays only greedy live games by default (D-127), and both with livemode=any; the predict field does not break anything", async ({ page }) => {
  genMode = "mixed";
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto(`${base}/?anim=0&speed=40&hold=100&genretry=1000`);
  await expect.poll(() => cur(page), { timeout: 15_000 }).toMatch(/^live-/);
  for (let i = 0; i < 3; i++) await nextGame(page);
  // 抽選の局は流さずに次を頼んでいる。隅の表示は最大確率だけ
  expect((await page.evaluate(() => window.__stream.liveCounts())).skipped).toBeGreaterThan(0);
  await expect(page.locator("#liveBadge")).toContainText("最大確率");
  // 注釈に predict があっても、判断カードと手牌の下の帯は今までどおり
  await expect(page.locator("#seatband .dcard").first()).toBeVisible();
  await expectFlowing(page);

  await page.goto(`${base}/?anim=0&speed=40&hold=100&genretry=1000&livemode=any`);
  await expect.poll(() => cur(page), { timeout: 15_000 }).toMatch(/^live-/);
  for (let i = 0; i < 3; i++) await nextGame(page);
  expect((await page.evaluate(() => window.__stream.liveCounts())).skipped).toBe(0);
  expect(errors).toEqual([]);
  genMode = "ok";
});

test("charts never go blank over hours of statistics, page switches and an unreadable file", async ({ page }) => {
  genMode = "ok";
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  // 1 秒ごとに打ち方のグラフと指標のページを切り替える。統計は 1 行 10 分ぶんで、何時間ぶんも書き足す（直近 3 時間の切れ目もまたぐ）
  await page.goto(`${base}/?anim=0&speed=40&hold=100&pagesec=1&genretry=1000`);
  await expect(page.locator("body")).toHaveAttribute("data-stats", "30");
  let u = 31;
  let shown = 0;
  let blank = 0;
  const statsFile = join(root, "stats.jsonl");
  for (let i = 0; i < 80; i++) {
    // 学習が書き換えの途中で、統計のファイルが一時的に読めない（そのあいだは書き足さない）
    if (i === 30) renameSync(statsFile, `${statsFile}.moving`);
    if (i === 34) renameSync(`${statsFile}.moving`, statsFile);
    if (i < 30 || i >= 34) appendFileSync(statsFile, `${statsRow(u++)}\n`);
    await page.waitForTimeout(120);
    const r = await page.evaluate(() => ({
      page: document.body.dataset.page,
      sizes: [...document.querySelectorAll("#charts .plot svg")].map((s) => Number(s.getAttribute("width"))),
      lines: [...document.querySelectorAll("#charts .plot svg")].map((s) => s.querySelectorAll("path").length),
      stats: Number(document.body.dataset.stats),
    }));
    if (r.page === "charts") {
      shown++;
      if (r.sizes.some((w) => !(w > 0)) || r.lines.some((n) => n === 0)) blank++;
    }
    expect(r.stats).toBeGreaterThanOrEqual(30); // 読めないあいだも、前の統計を出し続ける
  }
  expect(shown).toBeGreaterThan(10);
  expect(blank).toBe(0);
  await expect.poll(() => page.evaluate(() => Number(document.body.dataset.stats))).toBe(u - 1);
  expect(errors).toEqual([]);
});
