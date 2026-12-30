// 学習の run が終わった時の配信の見え方（2026-12-30 オーナー：フィーバーの ② の run〔runs/fever2b〕が 12/31 の午前に終わる見込み）。
// run の終わりに学習が書くもの（前の run の記録を読んだ形。runs/fever2/events.jsonl の最後の行など）：
// - events.jsonl に {"event": "stop", "update": …, "checkpoint": …, "reason": "manual", "by": "STOP", "stop_text": …}
// - watchdog.jsonl に train_finished・stop_eval・watchdog_end（配信のサーバーは watchdog.jsonl を読まない）
// - stats.jsonl は止めた更新で終わる（後の行が来ない）
// 今の画面（このテストが確かめる形）：学習の出来事に「学習を止めた（更新 N）」、最後の統計から idle 秒（既定 600）たつと「⏸ 学習は休止中」の帯。
// 終わったことを言う表示（「学習は終わりました」など）は今はない（STREAM_UI §3.4 の休止中の帯）
// 見本：hora-net と同じ fever2b の 6 行の stats（更新 545〜550）と、前の run の形の events の行
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixture";
import { KITA_LOG } from "./kita-walk";
import { testPort } from "./ports";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const NL = String.fromCharCode(10);
const STATS = readFileSync(join(here, "logs", "hora-net", "stats-f2.jsonl"), "utf8");
const LAST = JSON.parse(STATS.trim().split(NL).at(-1)!) as { update: number; time: number };
const STOP_AT = LAST.time + 60;

let dist = "";
let run = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-runend-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  run = mkdtempSync(join(tmpdir(), "mj-stream-runend-"));
  writeFileSync(join(run, "config.json"), JSON.stringify({ name: "runend", reward: { stage: "f2", score_scale: 20 } }));
  writeFileSync(join(run, "stats.jsonl"), STATS);
  // 前の run（fever2）の events の形：start → … → stop（手で止めた形）
  const events = [
    { event: "start", update: 0, time: LAST.time - 50_000 },
    { event: "resume", update: 100, time: LAST.time - 40_000 },
    { event: "stop", update: LAST.update, checkpoint: `runs\\runend\\ckpt\\u0000${LAST.update}.pt`, time: STOP_AT, reason: "manual", by: "STOP", stop_text: "manual: 見本" },
  ];
  writeFileSync(join(run, "events.jsonl"), events.map((e) => JSON.stringify(e)).join(NL) + NL);
  writeFileSync(join(run, "watchdog.jsonl"), JSON.stringify({ time: STOP_AT + 20, event: "watchdog_end", status: "done", train_restarts: 0, eval_restarts: 0 }) + NL);
  const p = join(run, "samples", "u0000550", "mjpy-1-1.fresh.sample");
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(`${p}.mjlog.jsonl`, readFileSync(fileURLToPath(KITA_LOG), "utf8"));
  const port = testPort(7820, info.workerIndex);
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
  base = `http://127.0.0.1:${port}`;
});

test.afterAll(() => {
  server?.kill();
  if (run) rmSync(run, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "stream", "大きさはこのテストの中で決める");
});

const open = async (page: Page, now: number, layout = "") => {
  await page.clock.setFixedTime(new Date(now * 1000));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`${base}/?bgm=0&se=0&speed=2000&hold=100000&anim=0&page=charts${layout}`);
  await expect(page.locator("body")).toHaveAttribute("data-stats", "6", { timeout: 30_000 });
};

for (const layout of ["", "&layout=fixed&seat=0"]) {
  test(`after the run stops: the events say 学習を止めた with the update, and the paused bar comes after idle seconds (${layout ? "fixed layout" : "today's layout"})`, async ({ page }) => {
    // 止めた直後（最後の統計から 2 分）：出来事に止めた行、休止中の帯はまだ出ない
    await open(page, STOP_AT + 60, layout);
    await expect(page.locator("#ticker")).toContainText(`学習を止めた（更新 ${LAST.update}）`);
    await expect(page.locator("#idle")).toBeHidden();
    // 最後の統計から 600 秒より後：休止中の帯（終わったことを言う表示は今はない）
    await open(page, STOP_AT + 3600, layout);
    await expect(page.locator("#idle")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("#idle")).toContainText("学習は休止中");
    await expect(page.locator("#idle")).not.toContainText("終わ");
    // グラフは止めた更新までの線のまま（和了局の収支も出る）、学習の出来事は止めた行が一番新しい
    await expect(page.locator("#chart-avg_hora_points .title b")).toHaveText(/\d/);
    await expect(page.locator("#ticker")).toContainText("学習を止めた");
  });
}
