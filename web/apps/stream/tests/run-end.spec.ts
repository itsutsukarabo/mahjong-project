// 学習の run が終わった時・止めている時の配信の見え方（2026-12-30・31 オーナー：フィーバーの ② の run〔runs/fever2b〕が 12/31 の午前に終わる見込み）。
// run の終わりに学習が書くもの（前の run の記録を読んだ形。runs/fever2/events.jsonl の最後の行など）：
// - events.jsonl に {"event": "stop", "update": …, "checkpoint": …, "reason": …, "by": …, "stop_text": …}
//   （reason は length_end・pillar2_plateau・gate・stop_rule・manual・error。python/mjrl/src/mjrl/train.py）
// - watchdog.jsonl に train_finished・stop_eval・watchdog_end（status は done・interrupted など。python/mjrl/src/mjrl/watchdog.py。行には time と at〔日本時間の字〕が付く）
// 本物の ② の run（runs/fever2b、12/31 10:13 JST に u800 で止まった）の stop・watchdog_end の行と、同じ欄の形にしてある（run-end.test.ts にその行の写し）
// - stats.jsonl は止めた更新で終わる（後の行が来ない）
// 画面：学習の出来事に「学習を止めた（更新 N）」。最後の統計から idle 秒（既定 600）たつと帯が出て、その言葉は src/run-end.ts で決める
// （STREAM_UI §3.4）：本当の終わり（stop_at_update・柱 2 の傾き・門）→ 「学習は終わりました（更新 N）」、時間の枠・手で止めた → 「⏸ 止めています（更新 N）」、
// 止めた後に再開した・知らない理由 → 今までの「⏸ 学習は休止中」
// 見本：hora-net と同じ fever2b の 6 行の stats（更新 545〜550）と、前の run の形の events の行。見本ごとに配信のサーバーを 1 つ起動する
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

const S545 = JSON.parse(STATS.trim().split(NL)[0]!) as { update: number; time: number };

type Sample = { name: string; port: number; events: object[]; watchdog: object[]; bar: string; kind: string | null };
const SAMPLES: Sample[] = [
  {
    // 本当の終わり：決めた更新で止まった（stop_at_update。② は u1050 の見込み）。見張りは done で終わる
    name: "ended",
    port: 7820,
    events: [
      { event: "start", update: 0, time: LAST.time - 50_000 },
      { event: "stop_at_update", update: LAST.update, time: STOP_AT - 1 },
      { event: "stop", update: LAST.update, checkpoint: `runs\\runend\\ckpt\\u0000${LAST.update}.pt`, time: STOP_AT, reason: "length_end", by: "stop_at_update" },
    ],
    watchdog: [{ time: STOP_AT + 20, at: "2026-12-31 11:53:03", event: "watchdog_end", status: "done", train_restarts: 0, eval_restarts: 0 }],
    bar: `学習は終わりました（更新 ${LAST.update}）`,
    kind: "ended",
  },
  {
    // 本当の終わり：柱 2 の傾きで止めた（pillar2_plateau、STOP の書き出し "pillar 2 plateau"。② の見込みのもう 1 つ）
    name: "plateau",
    port: 7900,
    events: [
      { event: "start", update: 0, time: LAST.time - 50_000 },
      { event: "stop", update: LAST.update, checkpoint: `runs\\runend\\ckpt\\u0000${LAST.update}.pt`, time: STOP_AT, reason: "pillar2_plateau", by: "STOP", stop_text: "pillar 2 plateau: 見本" },
    ],
    watchdog: [{ time: STOP_AT + 20, at: "2026-12-31 11:53:03", event: "watchdog_end", status: "done", train_restarts: 0, eval_restarts: 0 }],
    bar: `学習は終わりました（更新 ${LAST.update}）`,
    kind: "ended",
  },
  {
    // 時間の枠（--hours → --max-minutes）で止まった（length_end・max_seconds）：後で再開することがあるので、止めています
    name: "timeframe",
    port: 7920,
    events: [
      { event: "start", update: 0, time: LAST.time - 50_000 },
      { event: "stop", update: LAST.update, checkpoint: `runs\\runend\\ckpt\\u0000${LAST.update}.pt`, time: STOP_AT, reason: "length_end", by: "max_seconds" },
    ],
    watchdog: [{ time: STOP_AT + 20, at: "2026-12-31 11:53:03", event: "watchdog_end", status: "done", train_restarts: 0, eval_restarts: 0 }],
    bar: `⏸ 止めています（更新 ${LAST.update}）`,
    kind: "halted",
  },
  {
    // 手で STOP を置いて止めた（前の run の fever2 の終わりと同じ形。見張りは学習が終わったので done）
    name: "manual",
    port: 7840,
    events: [
      { event: "start", update: 0, time: LAST.time - 50_000 },
      { event: "resume", update: 100, time: LAST.time - 40_000 },
      { event: "stop", update: LAST.update, checkpoint: `runs\\runend\\ckpt\\u0000${LAST.update}.pt`, time: STOP_AT, reason: "manual", by: "STOP", stop_text: "manual: 見本" },
    ],
    watchdog: [{ time: STOP_AT + 20, at: "2026-12-31 11:53:03", event: "watchdog_end", status: "done", train_restarts: 0, eval_restarts: 0 }],
    bar: `⏸ 止めています（更新 ${LAST.update}）`,
    kind: "halted",
  },
  {
    // 手で止めた後に再開した（② の u401 の形）：止めていないので、今までの休止中
    name: "resumed",
    port: 7860,
    events: [
      { event: "start", update: 0, time: LAST.time - 50_000 },
      { event: "stop", update: S545.update, time: S545.time + 1, reason: "manual", by: "STOP", stop_text: "manual: 見本" },
      { event: "resume", update: S545.update, time: S545.time + 2 },
    ],
    watchdog: [],
    bar: "⏸ 学習は休止中",
    kind: null,
  },
  {
    // 知らない理由（学習が後で足した値など）：決めないので、今までの休止中
    name: "unknown",
    port: 7880,
    events: [
      { event: "start", update: 0, time: LAST.time - 50_000 },
      { event: "stop", update: LAST.update, time: STOP_AT, reason: "some_new_reason", by: "STOP" },
    ],
    watchdog: [{ time: STOP_AT + 20, at: "2026-12-31 11:53:03", event: "watchdog_end", status: "done", train_restarts: 0, eval_restarts: 0 }],
    bar: "⏸ 学習は休止中",
    kind: null,
  },
];

let dist = "";
const runs: string[] = [];
const servers: ChildProcess[] = [];
const bases = new Map<string, string>();

const startServer = (run: string, port: number) => {
  const server = spawn(process.execPath, [join(app, "server", "main.ts"), "--gen", "none", "--run", run, "--port", String(port), "--poll", "150", "--dist", dist], { stdio: ["ignore", "pipe", "pipe"] });
  servers.push(server);
  return new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start")), 20_000);
    server.stdout!.on("data", (b: Buffer) => {
      if (String(b).includes("stream: http")) {
        clearTimeout(t);
        resolve();
      }
    });
    server.on("exit", (c) => reject(new Error(`server exited ${c}`)));
  });
};

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-runend-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  for (const sm of SAMPLES) {
    const run = mkdtempSync(join(tmpdir(), `mj-stream-runend-${sm.name}-`));
    runs.push(run);
    writeFileSync(join(run, "config.json"), JSON.stringify({ name: `runend-${sm.name}`, reward: { stage: "f2", score_scale: 20 } }));
    writeFileSync(join(run, "stats.jsonl"), STATS);
    writeFileSync(join(run, "events.jsonl"), sm.events.map((e) => JSON.stringify(e)).join(NL) + NL);
    if (sm.watchdog.length > 0) writeFileSync(join(run, "watchdog.jsonl"), sm.watchdog.map((e) => JSON.stringify(e)).join(NL) + NL);
    const p = join(run, "samples", "u0000550", "mjpy-1-1.fresh.sample");
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(`${p}.mjlog.jsonl`, readFileSync(fileURLToPath(KITA_LOG), "utf8"));
    const port = testPort(sm.port, info.workerIndex);
    await startServer(run, port);
    bases.set(sm.name, `http://127.0.0.1:${port}`);
  }
});

test.afterAll(() => {
  for (const s of servers) s.kill();
  for (const r of runs) rmSync(r, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "stream", "大きさはこのテストの中で決める");
});

/** 欄に収まり、素材の出どころが欄の中にある（fixed-layout.spec.ts の panelFits と同じ見方） */
const fits = (page: Page) =>
  page.evaluate(() => {
    const panel = document.getElementById("panel")!;
    const a = panel.getBoundingClientRect();
    const c = document.getElementById("credits")!.getBoundingClientRect();
    return { over: panel.scrollHeight - panel.clientHeight, credits: c.height > 0 && c.top >= a.top && c.bottom <= a.bottom + 0.5 };
  });

const open = async (page: Page, sample: string, now: number, layout = "") => {
  await page.clock.setFixedTime(new Date(now * 1000));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`${bases.get(sample)}/?bgm=0&se=0&speed=2000&hold=100000&anim=0&page=charts${layout}`);
  await expect(page.locator("body")).toHaveAttribute("data-stats", "6", { timeout: 30_000 });
};

for (const layout of ["", "&layout=fixed&seat=0"])
  for (const sm of SAMPLES)
    test(`after the run stops (${sm.name}): the bar after idle seconds says ${sm.bar} (${layout ? "fixed layout" : "today's layout"})`, async ({ page }) => {
      // 止めた直後（最後の統計から 2 分）：帯はまだ出ない
      await open(page, sm.name, STOP_AT + 60, layout);
      if (sm.name !== "resumed") await expect(page.locator("#ticker")).toContainText(`学習を止めた（更新 ${LAST.update}）`);
      await expect(page.locator("#idle")).toBeHidden();
      // 最後の統計から 600 秒より後：帯の言葉は見本ごと
      await open(page, sm.name, STOP_AT + 3600, layout);
      await expect(page.locator("#idle")).toBeVisible({ timeout: 30_000 });
      await expect(page.locator("#idleText")).toHaveText(sm.bar);
      if (sm.kind) await expect(page.locator("body")).toHaveAttribute("data-run-end", sm.kind);
      else await expect(page.locator("body")).not.toHaveAttribute("data-run-end", /./);
      // グラフは止めた更新までの線のまま（和了局の収支も出る）。固定レイアウトでは帯が出ても欄に収まる
      await expect(page.locator("#chart-avg_hora_points .title b")).toHaveText(/\d/);
      if (layout) expect(await fits(page)).toEqual({ over: 0, credits: true });
    });
