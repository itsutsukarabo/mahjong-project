// フィーバーリーチの掛け声（オーナー 2026-12-16、STREAM_UI §3.2.4）：宣言の印（牌譜の reach.fever ＝ 卓の fever_reach）があれば「フィーバーリーチ」、
// double なら「ダブルフィーバーリーチ」。今の形と固定レイアウトの両方で、どの席から見ても卓の枠（固定レイアウトは横のカードの内側）に収まる。
// 宣言牌にロンされた局でも掛け声は出て、フィーバーの帯・席の印は出ない。牌譜は本物のエンジンで作ったもの（web/apps/replay/tests/logs）
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { outside, watchShouts } from "../../replay/tests/shouts";
import { expect, test } from "./fixture";
import { testPort } from "./ports";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const NL = String.fromCharCode(10);
type Ev = { type: string; game_id: string; kyoku_idx: number; event_idx: number; actor: number; pai: string; fever?: { double: boolean } };
const LOGS = { declared_ron: "fever-declared-ron", double: "fever-double" } as const;
const text = (f: string) => readFileSync(join(app, "..", "replay", "tests", "logs", `${f}.mjlog.jsonl`), "utf8");
const events = (f: string) => text(f).trim().split(NL).map((l) => JSON.parse(l) as Ev);
const idOf = (name: keyof typeof LOGS) => `u0000010/mjpy-1-${name === "double" ? 2 : 1}.fresh.sample`;

let run = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-fr-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-fr-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "s3" }));
  writeFileSync(join(run, "stats.jsonl"), `${JSON.stringify({ update: 10, time: 1795860000, elapsed: 600, stage: "3", totals: { kyokus: 1000 }, play: { latest: { hora_rate: 0.2 } } })}${NL}`);
  for (const name of Object.keys(LOGS) as (keyof typeof LOGS)[]) {
    const p = join(run, "samples", idOf(name));
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(`${p}.mjlog.jsonl`, text(LOGS[name]));
    // 配信は注釈のある牌譜だけを流す。最初の打牌に 1 行付ける
    const cut = events(LOGS[name]).find((e) => e.type === "dahai")!;
    const act = `dahai:${cut.pai}`;
    writeFileSync(`${p}.annot.jsonl`, JSON.stringify({ game_id: cut.game_id, kyoku_idx: cut.kyoku_idx, event_idx: cut.event_idx - 1, seat: cut.actor, decision: act, choices: [act], policy: [[act, 1]], model: "s3@u10" }) + NL);
  }
  const port = testPort(7340, info.workerIndex);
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

for (const layout of ["", "&layout=fixed"]) {
  test(`every reach is called as its mark says and the fever calls fit from any seat${layout ? " (fixed layout)" : ""}`, async ({ page }, info) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    const shouts = await watchShouts(page);
    let seen = 0;
    for (const seat of [0, 1, 2]) {
      await page.goto(`${base}/?bgm=0&se=0&speed=2000&hold=100000&anim=1&seat=${seat}${layout}`);
      await expect.poll(() => page.evaluate(() => window.__stream.current()), { timeout: 30_000 }).not.toBeNull();
      for (const [name, file] of Object.entries(LOGS) as [keyof typeof LOGS, string][]) {
        await page.evaluate((id) => window.__stream.pick(id), idOf(name));
        await expect.poll(() => page.evaluate(() => window.__stream.current())).toBe(idOf(name));
        for (const e of events(file).filter((x) => x.type === "reach")) {
          const word = e.fever ? (e.fever.double ? "ダブルフィーバーリーチ" : "フィーバーリーチ") : "リーチ";
          await shouts(true);
          await page.evaluate(([n, k]) => window.__stream.stepTo(n!, k), [e.event_idx, e.kyoku_idx]);
          const got = (await shouts(true)).filter((s) => s.text.includes("リーチ"));
          expect(got.map((s) => [s.seat, s.text])).toEqual([[e.actor, word]]);
          if (!e.fever) continue;
          seen++;
          expect(outside(got), `${name} seat ${seat}`).toEqual([]);
          if (process.env.MJ_SHOTS) {
            await page.evaluate(() => document.getAnimations().forEach((a) => (a.pause(), (a.currentTime = 250))));
            await page.screenshot({ path: join(process.env.MJ_SHOTS, `stream-${name}-${info.project.name}-${seat}${layout ? "-fixed" : ""}.png`) });
          }
          if (name !== "declared_ron") continue;
          // 宣言牌にロンされた：宣言の印は残り、フィーバーには入っていない。帯・席の印も出ない
          await page.evaluate(([n, k]) => window.__stream.stepTo(n!, k), [e.event_idx + 2, e.kyoku_idx]);
          const v = await page.evaluate((a) => ({ type: window.__stream.view()!.event_type, reach: window.__stream.view()!.seats[a]!.fever_reach, on: window.__stream.view()!.seats.some((s) => !!s.fever) }), e.actor);
          expect(v).toEqual({ type: "hora", reach: { double: false }, on: false });
          await expect(page.locator(".fv-band, .fv-mark")).toHaveCount(0);
        }
      }
    }
    expect(seen).toBe(6);
    expect(errors).toEqual([]);
  });
}
