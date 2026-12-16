import { defineConfig } from "@playwright/test";
import { streamProjects } from "./playwright.project";

// 配信画面だけを回す（手元用）。CI では web/apps/replay の playwright.config.ts が同じ project を含めて回す。
// サーバーはテストが一時フォルダを作ってから自分で起動する（tests/stream.spec.ts）。手元では GPU を使わない
export default defineConfig({
  timeout: 120_000,
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.002, animations: "disabled" } },
  reporter: [["list"], ["./tests/keep-failures.ts"]],
  use: { launchOptions: { args: process.env.CI ? [] : ["--disable-gpu"] } },
  projects: streamProjects("stream"),
});
