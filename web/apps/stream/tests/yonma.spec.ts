// 天鳳四麻の牌譜を配信の画面で流す（S-1、オーナー 2026-12-27）。牌譜は tests/logs/tenhou-yonma/ の 6 つ（RuleBot・混ぜた打ち手の半荘。西入・飛び・同時のロン・チー・大明槓）。
// ・同時のロンの窓（rulebot-double-ron-21 の 3 局目、112 番目の出来事）：1280×720・1920×1080・2560×1440・決まった配置のどれでも窓に入りきる。
//   入りきらない時だけ、前の方の和了を 1 行（人・点）にする（render-2d の result.ts の fitEarlierHoras。オーナーの案 A）
// ・和了の窓のドラは、どのルールでも「ドラ」（裏ドラのほかのドラの類の合計）と「裏ドラ」の 2 つ（オーナー 2026-12-31。前は抜きドラのない卓だけ抜きドラの行を出さなかった）
// ・和了の窓の和了形に、和了した人が抜いた牌を並べる（オーナー 2026-12-31。抜きのないルール・流局の窓には出さない）
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./fixture";
import { testPort } from "./ports";
import { SHOUT_PHASE_MS } from "../../../packages/table-model/src/shout-phase";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const repo = join(app, "..", "..", "..");
const NL = String.fromCharCode(10);
type Ev = Record<string, unknown> & { type: string; game_id: string; kyoku_idx: number; event_idx: number; actor: number; pai: string };
const YONMA = ["rulebot-west-1", "rulebot-tobi-3", "rulebot-double-ron-21", "rulebot-hanchan-2", "mixed-chi-daiminkan-5", "mixed-west-chi-daiminkan-35"];
const LOGS: Record<string, string> = {
  ...Object.fromEntries(YONMA.map((n) => [n, join(here, "logs", "tenhou-yonma", `${n}.mjlog.jsonl`)])),
  // 抜きドラのある卓：天鳳三麻（牌譜再生の見本）・フィーバー三麻（LOG_FORMAT の見本）
  sanma: join(repo, "web", "apps", "replay", "public", "fixtures", "rulebot.mjlog.jsonl"),
  fever: join(repo, "docs", "spec", "samples", "fever_full.jsonl"),
};
const NAMES = Object.keys(LOGS);
const idOf = (name: string) => `u0000010/mjpy-1-${NAMES.indexOf(name) + 1}.fresh.sample`;
const events = (name: string) => readFileSync(LOGS[name]!, "utf8").trim().split(NL).map((l) => JSON.parse(l) as Ev);
const DOUBLE = { log: "rulebot-double-ron-21", kyoku: 3, event: 112 };

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-yonma-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-yonma-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s3" }));
  writeFileSync(join(run, "stats.jsonl"), `${JSON.stringify({ update: 10, time: 1795860000, elapsed: 600, stage: "3", totals: { kyokus: 1000 }, play: { latest: { hora_rate: 0.2 } } })}${NL}`);
  for (const name of NAMES) {
    const p = join(run, "samples", idOf(name));
    mkdirSync(dirname(p), { recursive: true });
    const evs = events(name);
    writeFileSync(`${p}.mjlog.jsonl`, `${evs.map((e) => JSON.stringify(e)).join(NL)}${NL}`);
    // 配信は注釈のある牌譜だけを流す。最初の打牌に 1 行付ける
    const cut = evs.find((e) => e.type === "dahai")!;
    const act = `dahai:${cut.pai}`;
    writeFileSync(`${p}.annot.jsonl`, JSON.stringify({ game_id: cut.game_id, kyoku_idx: cut.kyoku_idx, event_idx: cut.event_idx - 1, seat: cut.actor, decision: act, choices: [act], policy: [[act, 1]], model: "s3@u10" }) + NL);
  }
  const port = testPort(7600, info.workerIndex);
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

const open = async (page: import("@playwright/test").Page, w: number, h: number, layout = "") => {
  await page.setViewportSize({ width: w, height: h });
  await page.goto(`${base}/?bgm=0&se=0&speed=2000&hold=100000&anim=0&credits=0${layout}`);
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).not.toBeNull();
};
const pick = async (page: import("@playwright/test").Page, name: string) => {
  await page.evaluate((id) => window.__stream.pick(id), idOf(name));
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(idOf(name));
};

// 再生の操作の部品をたたむかは、空いている幅と高さだけで決める（STREAM_UI §3.8、Q-配信-16 の答え A、オーナー 2027-01-02 15:40）：北抜きのない卓（天鳳四麻）の
// 1920×1080 は開いたまま、北抜きのある卓（天鳳三麻）は右の席の抜いた牌の欄の列の分だけ空きが狭く、幅 150px 未満でたたむ
test("the replay controls fold by the free width only: open at 1920×1080 on a table without north pulls, folded where the north column narrows it", async ({ page }, info) => {
  test.skip(info.project.name !== "stream", "大きさはこのテストの中で変える");
  await open(page, 1920, 1080);
  const bar = page.locator("#controls");
  const look = () =>
    page.evaluate(() => {
      (window as unknown as { __showControls: () => void }).__showControls();
      const b = document.querySelector<HTMLElement>("#controls")!;
      return { folds: b.classList.contains("ctl-collapsible"), w: b.getBoundingClientRect().width };
    });
  await pick(page, DOUBLE.log);
  await expect(bar).toHaveCount(1);
  await expect.poll(async () => (await look()).w).toBeGreaterThan(0);
  const yonma = await look();
  expect(yonma.folds, `yonma ${yonma.w}px`).toBe(false);
  expect(yonma.w).toBeGreaterThanOrEqual(150);
  await page.goto("about:blank");
  await open(page, 1920, 1080);
  await pick(page, "sanma");
  await expect.poll(async () => (await look()).folds).toBe(true);
  expect((await look()).w).toBeLessThan(150);
});

for (const layout of ["", "&layout=fixed"])
  test(`after a hora the shout shows and the result window waits for the shout phase (SHOUT_PHASE_MS)${layout ? " (fixed layout)" : ""}`, async ({ page }, info) => {
    // 演出フェーズ（@mj/table-model の SHOUT_PHASE_MS、ロンは 1000 ms〔オーナー 2027-01-02 15:35〕。REPLAY_UI §5.2）：同時のロンの 1 人目（111）に 1 手進んで来たら、
    // 発声を出し、その長さだけ点数の窓を出さない。2 人目（112）も同じ。時計を止めて前と後を見る
    test.skip(info.project.name !== "stream", "大きさはこのテストの中で変える");
    // install だけでは時計が本当の時間で進む（CI の遅い時に、確かめの間に 500 ms を越えた。run 52936509484）。1 手進める前に止める
    await page.clock.install({ time: new Date("2026-12-31T00:00:00Z") });
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(`${base}/?bgm=0&se=0&speed=2000&hold=100000&credits=0${layout}`);
    await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).not.toBeNull();
    await pick(page, DOUBLE.log);
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
    const win = page.locator("[data-part=result]");
    for (const n of [DOUBLE.event - 1, DOUBLE.event]) {
      await page.evaluate(({ n, k }) => window.__stream.stepTo(n, k), { n, k: DOUBLE.kyoku });
      await expect(page.locator(".shout.shout-ron")).toHaveCount(1);
      await expect(win).toHaveCount(0);
      await page.clock.runFor(SHOUT_PHASE_MS.ron! - 50);
      await expect(win).toHaveCount(0);
      await page.clock.runFor(100);
      await expect(win.locator(".result-hora")).toHaveCount(n - DOUBLE.event + 2);
    }
  });

for (const [w, h, layout] of [[1280, 720, ""], [1920, 1080, ""], [2560, 1440, ""], [1920, 1080, "&layout=fixed"]] as const)
  test(`two wins at once in tenhou yonma fit in the window at ${w}×${h}${layout ? " (fixed layout)" : ""}`, async ({ page }, info) => {
    test.skip(info.project.name !== "stream", "大きさはこのテストの中で変える");
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await open(page, w, h, layout);
    await pick(page, DOUBLE.log);
    await page.evaluate(({ n, k }) => window.__stream.stepTo(n, k), { n: DOUBLE.event, k: DOUBLE.kyoku });
    const win = page.locator("[data-part=result]");
    await expect(win.locator(".result-hora")).toHaveCount(2);
    // 後の和了（112）は全部、前の和了（111）は入りきれば全部、入りきらなければ 1 行
    await expect(win.locator(".result-hora").last()).toHaveAttribute("data-actor", "0");
    await expect(win.locator(".result-hora").last().locator(".result-points")).toHaveText("1,500点");
    const got = await win.evaluate((r) => {
      const b = r.getBoundingClientRect();
      const first = r.querySelector(".result-hora")!;
      return { over: [r.scrollWidth - r.clientWidth, r.scrollHeight - r.clientHeight], screen: b.top >= 0 && b.left >= 0 && b.bottom <= innerHeight && b.right <= innerWidth, brief: first.getAttribute("data-brief"), firstText: first.textContent };
    });
    expect(got.over.every((x) => x <= 1), JSON.stringify(got)).toBe(true);
    expect(got.screen, JSON.stringify(got)).toBe(true);
    // 1280×720 は前の和了も全部並べると 49px はみ出した（2026-12-27 の S-1）ので、1 行になる
    if (w === 1280) {
      expect(got.brief).toBe("fit");
      expect(got.firstText).toContain("2,600点");
      expect(got.firstText).toContain("ロン ←");
    }
    expect(errors).toEqual([]);
  });

test("the win windows show only ドラ (every dora kind but ura added up: dora, red 5, red 7, rainbow 7, nuki dora) and 裏ドラ, in every rule", async ({ page }, info) => {
  // オーナー 2026-12-31：ドラの欄は「ドラ」と「裏ドラ」の 2 つだけ（全部のルール）。「ドラ」は裏ドラのほかのドラの類の翻の合計（render-2d の DORA_KINDS）。
  // 足す類はテストの中に別に書く（エンジンの Yaku::is_dora と同じ）。フィーバー三麻の見本には赤 5・赤 7・虹 7・抜きドラのある和了がある
  test.skip(info.project.name !== "stream", "大きさはこのテストの中で変える");
  test.setTimeout(240_000);
  const DORA_LIKE = ["dora", "aka", "kita", "red_seven", "rainbow_seven"];
  await open(page, 1920, 1080);
  const seen: Record<string, number> = {};
  for (const name of NAMES) {
    await pick(page, name);
    const wins = events(name).filter((e) => e.type === "hora");
    expect(wins.length, name).toBeGreaterThan(0);
    for (const e of name === "sanma" || name === "fever" ? wins.slice(0, 2) : wins) {
      await page.evaluate(({ n, k }) => window.__stream.stepTo(n, k), { n: e.event_idx, k: e.kyoku_idx });
      await expect(page.locator("[data-part=result] .result-hora").first()).toBeVisible();
      const items = await page.locator("[data-part=result] .result-hora:last-of-type .dora-item").allTextContents();
      const yaku = (e.yaku ?? []) as { id: string; han?: number }[];
      const sum = (ids: string[]) => yaku.filter((y) => ids.includes(y.id)).reduce((a, y) => a + (y.han ?? 0), 0);
      expect(items, `${name} ${e.kyoku_idx}:${e.event_idx}`).toEqual([`ドラ ${sum(DORA_LIKE)}`, `裏ドラ ${sum(["ura"])}`]);
      for (const y of yaku) if (DORA_LIKE.includes(y.id)) seen[y.id] = (seen[y.id] ?? 0) + 1;
    }
  }
  // 足し合わせた類が全部、少なくとも 1 回は出ている
  expect(Object.keys(seen).sort()).toEqual([...DORA_LIKE].sort());
});

test("the win window's hand shows the tiles the winner pulled (nuki), in the order of the log; none without nuki and none in the ryukyoku window", async ({ page }, info) => {
  // オーナー 2026-12-31 の割り込みの 3：点数の窓の和了形に、和了した人が抜いた牌を並べる。抜きのないルール・流局の聴牌の画面には出さない
  test.skip(info.project.name !== "stream", "大きさによらない");
  test.setTimeout(240_000);
  await open(page, 1920, 1080);
  const tiles = () => page.locator("[data-part=result] .result-hora:last-of-type .result-kita [data-tile]").evaluateAll((x) => x.map((t) => (t as HTMLElement).dataset.tile));
  let pulled = 0;
  for (const name of NAMES) {
    await pick(page, name);
    const ev = events(name);
    const pulls = (k: number, seat: number, before: number) => ev.filter((x) => x.type === "kita" && x.kyoku_idx === k && x.actor === seat && x.event_idx < before).map((x) => x.pai);
    const wins = ev.filter((e) => e.type === "hora");
    // 抜いてから和了したものを 2 つまでと、最初の和了
    const pick2 = [...new Set([...wins.filter((h) => pulls(h.kyoku_idx, h.actor, h.event_idx).length > 0).slice(0, 2), wins[0]!])];
    for (const h of pick2) {
      await page.evaluate(({ n, k }) => window.__stream.stepTo(n, k), { n: h.event_idx, k: h.kyoku_idx });
      await expect(page.locator("[data-part=result] .result-hora").first()).toBeVisible();
      const want = pulls(h.kyoku_idx, h.actor, h.event_idx);
      expect(await tiles(), `${name} ${h.kyoku_idx}:${h.event_idx}`).toEqual(want);
      if (want.length > 0) pulled++;
    }
    if (YONMA.includes(name)) expect(ev.some((x) => x.type === "kita"), name).toBe(false);
    // 流局の窓：抜いた人がいても出さない
    const ry = ev.find((x) => x.type === "ryukyoku" && ev.some((y) => y.type === "kita" && y.kyoku_idx === x.kyoku_idx));
    if (ry) {
      await page.evaluate(({ n, k }) => window.__stream.stepTo(n, k), { n: ry.event_idx, k: ry.kyoku_idx });
      await expect(page.locator("[data-part=result]")).toBeVisible();
      await expect(page.locator("[data-part=result] .result-kita")).toHaveCount(0);
    }
  }
  expect(pulled).toBeGreaterThan(0);
});
