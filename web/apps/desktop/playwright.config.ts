import { defineConfig } from "@playwright/test";

// Electron の窓を出すので、手元でだけ回す（CI は回さない）。先に pnpm --filter @mj/replay build。
// 包んだものを確かめるとき：MJ_DESKTOP_EXE=<out/mj-win/mj.exe の道>
export default defineConfig({ testDir: "tests", testMatch: "*.spec.ts", workers: 1, timeout: 180_000, outputDir: "test-results" });
