// 四麻の北抜き（R15 を外した f4b4743 の後、オーナー 2026-12-30）を配信の画面（今の形と固定レイアウト）で 1 手ずつ見る。牌譜の再生の同じ確かめは
// web/apps/replay/tests/yonma-kita.spec.ts。牌譜は tests/logs/yonma-kita/（天鳳四麻のプリセットに kita.mode = "nukidora"・wall.rinshan_max = 8 を
// 足したルールで、RuleBot の自己対戦。crates/mj-log/tests/f20_yonma_kita_logs.rs）。測りと決まりは tests/kita-walk.ts
// ・北を抜く前から、4 席とも北の置き場がある（天鳳四麻〔北抜きなし〕の牌譜では置き場がない）
// ・北を抜いても、手牌の抜けた所より前の牌・今ある副露・ほかの席の牌が動かない（2026-12-10 オーナー）
// ・牌の大きさが天鳳四麻と同じ、牌が画面からはみ出さない
// 写し（ubuntu の CI でだけ比べる）：固定レイアウトの、上の席が副露と北抜きをした時点 1 枚
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixture";
import { checkWalk, KITA_LOG, measure, moments, PLAIN_YONMA_LOG, SHOT, walk } from "./kita-walk";
import { testPort } from "./ports";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const shots = join(app, "..", "replay", "tests", "__screenshots__");
const NL = String.fromCharCode(10);
const LOGS = { kita: KITA_LOG, plain: PLAIN_YONMA_LOG };
const idOf = (name: keyof typeof LOGS) => `u0000010/mjpy-1-${name === "kita" ? 1 : 2}.fresh.sample`;

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-kita-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-kita-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s3" }));
  writeFileSync(join(run, "stats.jsonl"), `${JSON.stringify({ update: 10, time: 1795860000, elapsed: 600, stage: "3", totals: { kyokus: 1000 }, play: { latest: { hora_rate: 0.2 } } })}${NL}`);
  for (const name of ["kita", "plain"] as const) {
    const p = join(run, "samples", idOf(name));
    mkdirSync(dirname(p), { recursive: true });
    const text = readFileSync(LOGS[name], "utf8");
    writeFileSync(`${p}.mjlog.jsonl`, text);
    // 配信は注釈のある牌譜だけを流す。最初の打牌に 1 行付ける
    const cut = text.trim().split(NL).map((l) => JSON.parse(l) as { type: string; game_id: string; kyoku_idx: number; event_idx: number; actor: number; pai: string }).find((e) => e.type === "dahai")!;
    const act = `dahai:${cut.pai}`;
    writeFileSync(`${p}.annot.jsonl`, JSON.stringify({ game_id: cut.game_id, kyoku_idx: cut.kyoku_idx, event_idx: cut.event_idx - 1, seat: cut.actor, decision: act, choices: [act], policy: [[act, 1]], model: "s3@u10" }) + NL);
  }
  const port = testPort(7660, info.workerIndex);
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

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "stream", "大きさはこのテストの中で決める");
});

const open = async (page: Page, layout = "", w = 1920, h = 1080) => {
  await page.setViewportSize({ width: w, height: h });
  await page.goto(`${base}/?bgm=0&se=0&speed=2000&hold=100000&anim=0&credits=0&seat=0${layout}`);
  await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).not.toBeNull();
};
const pick = async (page: Page, name: keyof typeof LOGS) => {
  await page.evaluate((id) => window.__stream.pick(id), idOf(name));
  await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(idOf(name));
};
const hold = (page: Page, m: { kyoku: number; event: number }) => page.evaluate(({ e, k }) => window.__stream.hold(e, k), { e: m.event, k: m.kyoku });

// 2560×1440 と固定レイアウトの 1280×720 は 2026-12-30 に足した（オーナー：まだ見ていない形）
for (const [layout, w, h] of [["", 1920, 1080], ["", 1280, 720], ["", 2560, 1440], ["&layout=fixed", 1920, 1080], ["&layout=fixed", 1280, 720]] as const)
  test(`yonma with the north pulled: the slot is kept from the start, pulling moves nothing before it, the tiles are as big as tenhou yonma and stay on the screen (${layout ? `fixed layout ${w}×${h}` : `${w}×${h}`})`, async ({ page }) => {
    // 固定レイアウトの 1280×720 は、止まった時の打ち切りだけ（速さは確かめない）：1 つの時点は 1 本だけなら約 18 ms（1,120 の時点で 30 秒）だが、
    // 重い時に 300 秒を越えて落ちた（2026-12-30 22:25 ごろ、workers 2・Idle）。1,200 秒（オーナー 2026-12-31）
    test.setTimeout(layout && w === 1280 ? 1_200_000 : 300_000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await open(page, layout, w, h);
    await pick(page, "plain");
    await hold(page, { kyoku: 0, event: 0 });
    const plain = await page.evaluate(measure, {});
    // 北抜きのない天鳳四麻は、置き場を取らない（今のまま）
    expect(plain.slots).toBe(0);
    await pick(page, "kita");
    const seen = await walk(page, moments(readFileSync(KITA_LOG, "utf8")), hold);
    const r = checkWalk(seen, plain);
    expect(r.pulls).toBe(31);
    expect(r.noSlot).toEqual([]);
    expect(r.moved).toEqual([]);
    expect(r.over).toEqual([]);
    for (const [seat, w] of Object.entries(r.widths)) expect(w, `seat ${seat}`).toEqual([plain.width[Number(seat)]]);
    expect(errors).toEqual([]);
  });

const compare = !!process.env.CI && process.platform === "linux";
test("screenshot fixed yonma-kita", async ({ page }) => {
  test.skip(!compare && !process.env.UPDATE_SNAPSHOTS, "スナップショットは ubuntu の CI でだけ比べる");
  test.skip(!process.env.UPDATE_SNAPSHOTS && !existsSync(join(shots, "stream-fixed-yonma-kita-stream.png")), "まだスナップショットがない");
  // 時計の字が揺れないように止める（fixed-layout.spec.ts と同じ時刻）
  await page.clock.setFixedTime(new Date((1795860000 + 5700) * 1000));
  await open(page, "&layout=fixed");
  await pick(page, "kita");
  await hold(page, SHOT);
  await expect(page).toHaveScreenshot("fixed-yonma-kita.png");
});
