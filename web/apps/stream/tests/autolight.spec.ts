// 重いときの手当て（STREAM_UI §3.10、src/autolight.ts。オーナー 2026-12-21 の案 1）を、本物の配信画面で確かめる：
// - 30 fps で描くページ（OBS のブラウザソースの「カスタムフレームレート 30」の代わりに、requestAnimationFrame を 1 コマ遅らせて 30 fps にする）
//   では、重くなければ入らない（2026-12-20 の OBS では、前の決め打ちが 2 区間目から入って戻らなかった）
// - 30 fps で本当に重くする（500ms ごとに 150ms 止める）と入る
// - 60 fps で描けているページを重くする（コマごとに 30ms）と入り、重さを外すと戻る
// 重くする処理はテストの側から差し込む（画面のコードは変えない）。まとめの区間は 5 秒（perfsec=5。本番は 10 秒。2 秒では 60 コマの中の 3 コマで
// p95 が決まり、PC が混んでいる時に重くないページも重いと判断した：2026-12-21 の手元）。わざと CPU を回すテストと重ならないように、このファイルは 1 本ずつ。
// このファイルは project「stream-light」で、project「stream」のテストが終わってから一人で回す（playwright.project.ts、オーナー 2026-12-23 の案 1-1）。
// 前は stream の中でほかのテストと 2 並びで回り、CI 50958928735（2026-12-22 11:59 JST）・50976206568（同 13:55 JST）で、同時に動いた
// cards.spec.ts のために 30 fps のページが 20 fps（3 区間目の p50 50ms）に落ち、下の 30 fps のテストの前提の確かめで落ちた。
// 判断そのものは正しかった（30 fps の基準で悪い区間が 2 つ続いて入った。STREAM_UI §3.10）
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LightJudge } from "../src/autolight";
import type { PerfSummary } from "../src/perf";
import { type Page, expect, test } from "./fixture";
import { testPort } from "./ports";

test.describe.configure({ mode: "serial" });

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const fixtures = join(app, "..", "replay", "public", "fixtures");

let root = "";
let dist = "";
let server: ChildProcess | null = null;
let base = "";

test.beforeAll(async ({}, info) => {
  dist = join(app, `dist-test-light-${info.workerIndex}`);
  execSync(`pnpm exec vite build --outDir ${dist} --emptyOutDir`, { cwd: app, stdio: "ignore" });
  root = mkdtempSync(join(tmpdir(), "mj-stream-light-"));
  writeFileSync(join(root, "config.json"), JSON.stringify({ name: "s1a3" }));
  writeFileSync(join(root, "stats.jsonl"), `${JSON.stringify({ update: 20, time: 1795860000, elapsed: 600, stage: "1a", play: { latest: { hora_rate: 0.2 } } })}\n`);
  const d = join(root, "samples", "u0000020");
  mkdirSync(d, { recursive: true });
  copyFileSync(join(fixtures, "rulebot.mjlog.jsonl"), join(d, "mjpy-777-20.greedy.mjlog.jsonl"));
  copyFileSync(join(fixtures, "rulebot.annot.jsonl"), join(d, "mjpy-777-20.greedy.annot.jsonl"));
  const port = testPort(6190, info.workerIndex);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [join(app, "server", "main.ts"), "--gen", "none", "--run", root, "--port", String(port), "--poll", "150", "--dist", dist], { stdio: ["ignore", "pipe", "pipe"] });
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
  if (root) rmSync(root, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

interface Slow {
  /** コマごとに止める ms（60 fps のコマに差し込む） */
  burn: number;
  /** every ms ごとに止める ms */
  stop: number;
  every: number;
}

/** ページを開く。fps30 なら requestAnimationFrame を 1 コマ遅らせて、画面の rAF をすべて 30 fps にする */
async function open(page: Page, fps30: boolean, slow: Partial<Slow> = {}): Promise<void> {
  await page.addInitScript(
    ([fps30, s]) => {
      const w = window as unknown as { __slow: Slow };
      w.__slow = { burn: 0, stop: 0, every: 500, ...s };
      const raf = window.requestAnimationFrame.bind(window);
      const spin = (ms: number) => {
        const t = performance.now();
        while (performance.now() - t < ms) {
          // わざと止める
        }
      };
      const tick = () => {
        if (w.__slow.burn > 0) spin(w.__slow.burn);
        raf(tick);
      };
      raf(tick);
      const stopLoop = () => {
        if (w.__slow.stop > 0) spin(w.__slow.stop);
        setTimeout(stopLoop, w.__slow.every);
      };
      setTimeout(stopLoop, w.__slow.every);
      // cancelAnimationFrame は 1 コマ目の予約しか取り消せないが、配信画面は使っていない（src を見て確かめた。2026-12-21）
      if (fps30) window.requestAnimationFrame = (cb) => raf(() => raf(cb));
    },
    [fps30, slow] as const,
  );
  await page.goto(`${base}/?speed=150&hold=600&bgm=0&se=0&perfsec=5`);
  await expect.poll(() => page.evaluate(() => window.__stream?.current() ?? null), { timeout: 30_000 }).not.toBeNull();
}

type Win = Pick<PerfSummary, "hidden" | "frames" | "p50" | "p95" | "over50" | "over100" | "degraded">;

/** 10 秒（ここでは 5 秒）ごとのまとめと、今軽くしているか（同じ時に読む） */
const state = (page: Page) =>
  page.evaluate(() => ({
    h: (window as unknown as { __perf: { history: PerfSummary[] } }).__perf.history.map((s) => ({ hidden: s.hidden, frames: s.frames, p50: s.p50, p95: s.p95, over50: s.over50, over100: s.over100, degraded: s.degraded })),
    light: document.body.dataset.light === "1",
  }));
const light = async (page: Page) => (await state(page)).light;

/**
 * ページが本物のコマで出した判断が、同じまとめを src/autolight.ts の判断に通したものと同じか。
 * まとめの degraded は、その区間をまとめた時（判断の前）の状態なので、1 つ前の区間までの判断の結果と比べる。最後の区間の後の状態は body の印と比べる
 */
function expectSameJudgment(h: Win[], lightNow: boolean): void {
  const j = new LightJudge();
  const after = h.map((s) => {
    j.next(s);
    return j.light;
  });
  expect(h.map((s) => s.degraded).slice(1), JSON.stringify(h)).toEqual(after.slice(0, -1));
  expect(lightNow, JSON.stringify(h)).toBe(after[after.length - 1]);
}

/** 前の決め打ち（2026-12-20 までの main.ts）なら、各区間の後に軽くしていたか */
function oldRule(h: Win[]): boolean[] {
  let badRun = 0;
  let goodRun = 0;
  let on = false;
  return h.map((s) => {
    if (!s.hidden && s.frames > 0) {
      badRun = s.p95 > 25 || s.over50 >= 3 ? badRun + 1 : 0;
      goodRun = s.p95 <= 18 && s.over50 === 0 ? goodRun + 1 : 0;
      if (!on && badRun >= 2) on = true;
      else if (on && goodRun >= 3) on = false;
    }
    return on;
  });
}

// 30 fps のページで「入らない」を、本物のコマの間隔のまま確かめると、PC の混み具合で結果が変わる（学習で混んだ手元では、
// 30 fps のページにも 100ms を超えるコマが 5 秒に 3〜5 回出て、判断はそのとおり重いと出した。2026-12-21）。
// そこで、(1) 30 fps で描けていること、(2) ページの判断が src/autolight.ts の判断と同じこと（30 fps のコマ 33ms だけでは悪いに数えないことは
// 単体テスト tests/autolight.test.ts で確かめる）、(3) 同じまとめを前の決め打ちに通すと 2 区間目から軽くする（30 fps では p95 が必ず 25ms を超える）
// ことを確かめる
test("a page drawn at 30 fps is judged by the 30 fps base (the old fixed rule would have turned light from the 2nd window)", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, true);
  // 読み込みの区間の後に 6 区間（30 秒）
  await expect.poll(async () => (await state(page)).h.length, { timeout: 60_000 }).toBeGreaterThanOrEqual(7);
  const { h, light: now } = await state(page);
  // 30 fps で描けている（読み込みの区間の後の p50 が 25ms を超え、33ms 前後）
  expect(h.slice(1).every((s) => s.p50 > 25 && s.p50 < 40), JSON.stringify(h)).toBe(true);
  expectSameJudgment(h, now);
  expect(oldRule(h).slice(1).every(Boolean), JSON.stringify(h)).toBe(true);
});

test("a page drawn at 30 fps that is really heavy turns light", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, true, { stop: 150, every: 500 });
  await expect.poll(() => light(page), { timeout: 60_000 }).toBe(true);
  const { h, light: now } = await state(page);
  expect(h.slice(1).every((s) => s.p50 > 25), JSON.stringify(h)).toBe(true);
  expectSameJudgment(h, now);
});

test("a page drawn at 60 fps turns light when heavy and back when the weight is taken off", async ({ page }) => {
  test.setTimeout(240_000);
  // ふだん 60 fps で描けているページが、後で重くなる（本番の起き方）。最初から重いと、一度も 60 fps で描けず 30 fps の基準で
  // 判断する（src/autolight.ts の「弱いところ」。2026-12-21 に、最初から重くした形でこのテストが落ちて分かった）
  await open(page, false);
  await expect.poll(async () => (await state(page)).h.slice(1).some((s) => s.p50 <= 25), { timeout: 60_000 }).toBe(true);
  await page.evaluate(() => {
    (window as unknown as { __slow: Slow }).__slow.burn = 30;
  });
  await expect.poll(() => light(page), { timeout: 60_000 }).toBe(true);
  await page.evaluate(() => {
    (window as unknown as { __slow: Slow }).__slow.burn = 0;
  });
  await expect.poll(() => light(page), { timeout: 90_000 }).toBe(false);
  const { h, light: now } = await state(page);
  // 戻る前の 3 区間は 60 fps の良い区間（p95 18ms 以下）
  expect(h.slice(-3).every((s) => s.p95 <= 18 && s.over50 === 0), JSON.stringify(h)).toBe(true);
  expectSameJudgment(h, now);
});
