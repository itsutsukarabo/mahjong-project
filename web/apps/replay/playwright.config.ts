import { defineConfig, devices } from "@playwright/test";
import { streamProjects } from "../stream/playwright.project";
import { pwPort } from "../stream/tests/ports";

// 牌譜再生・対戦の画面を出すサーバーの番号（GAME_UI §8.5 S1-0）。既定は 4173 番。2 つの作業フォルダから同時に回すときは
// MJ_PW_PORT で変える（対戦のセッションは 4192 番）。配信のテストが起動するサーバーは MJ_PW_PORT_OFFSET でずらす（tests/ports.ts）
const port = pwPort();
const base = `http://localhost:${port}`;

// 2つの画面の大きさで回す（docs/spec/REPLAY_UI.md §9）：PC の横画面 1440×900 と、スマホの縦画面 390×844（devicePixelRatio 2、タッチ）。
// 画面のスナップショット（tests/__screenshots__/<名前>-<project>.png）は CI の ubuntu-24.04 で撮ったものを正とする
// （フォントで画素が変わるため、ほかの OS ではスナップショットの比較を飛ばす。tests/replay.spec.ts）。作り直しは docs/research/DEV_SETUP.md
// 手元（学習が GPU を使っている PC）では GPU を使わずに回す。
export default defineConfig({
  testDir: "tests",
  snapshotPathTemplate: "{testDir}/__screenshots__/{arg}-{projectName}{ext}",
  timeout: 180_000,
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.002, animations: "disabled" } },
  reporter: [["list"], ["html", { open: "never" }], ["../stream/tests/keep-failures.ts"]],
  use: {
    baseURL: base,
    launchOptions: { args: process.env.CI ? [] : ["--disable-gpu"] },
  },
  projects: [
    { name: "pc", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } },
    {
      name: "phone",
      use: { ...devices["Desktop Chrome"], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
    },
    // 配信画面（web/apps/stream、1920×1080）も CI の同じ Playwright で回す。サーバーはそのテストが自分で起動する。
    // 重さのテスト（stream-perf）は pc・phone・配信画面のテストが全部終わってから一人で回す
    ...streamProjects("replay", ["pc", "phone"]),
  ],
  // 出ているサーバーが、この作業フォルダの dist を出しているか（別の作業フォルダの画面を拾っていないか）を最初に確かめる
  globalSetup: "./tests/global-setup.ts",
  webServer: {
    command: port === 4173 ? "pnpm preview" : `pnpm exec vite preview --port ${port} --strictPort`,
    url: base,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
